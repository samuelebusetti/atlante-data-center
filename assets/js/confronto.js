import { COOLING, localClock, monthOfEachHour, simulate } from './modello.js';
import { cityColor as color, compact, element, format, niceStep } from './utili.js';

const METRICS = {
  cost: { title: "Costo dell'energia", unit: 'milioni di € l’anno', short: 'milioni di €', show: compact, floor: 0 },
  co2: { title: 'Emissioni di CO₂', unit: 'migliaia di tonnellate l’anno', short: 'migliaia di t', show: compact, floor: 0 },
  // Il PUE parte da 1: la barra mostra solo l'energia in più rispetto ai computer.
  pue: { title: 'PUE medio', unit: 'la barra mostra la parte oltre 1', short: 'energia totale / computer', show: (value) => format(value, 2), floor: 1 },
};

const MONTHS = ['gen', 'feb', 'mar', 'apr', 'mag', 'giu', 'lug', 'ago', 'set', 'ott', 'nov', 'dic'];

export function createComparison({ data, onCity }) {
  const monthOfHour = monthOfEachHour(localClock(data.inizio, data.citta[0].prezzo.length), data.mesi);
  const monthNames = data.mesi.map((month) => MONTHS[Number(month.slice(5)) - 1]);
  let metric = 'cost';
  let results = [];

  element('pue-note').textContent = 'Il modello del PUE è un’ipotesi dimostrativa: '
    + Object.values(COOLING).map((option) =>
      `${option.name} parte da ${format(1 + option.fixed + option.minimum, 2)} e sale di `
      + `${format(option.slope, 3)} per ogni grado sopra ${option.threshold} °C`).join('; ') + '.';

  const metricsRoot = element('metrics');
  metricsRoot.innerHTML = Object.entries(METRICS).map(([key, { title, unit }]) => `
    <div class="metric">
      <h3>${title} <span>${unit}</span></h3>
      ${data.citta.map((city) => `
        <button type="button" class="bar" data-metric="${key}" data-city="${city.id}" title="Mostra ${city.nome} sul globo">
          <span class="bar-name">${city.nome}</span>
          <span class="bar-track"><span class="bar-fill" style="background:${color(city.id)}"></span></span>
          <span class="bar-value"></span>
        </button>`).join('')}
    </div>`).join('');
  metricsRoot.addEventListener('click', (event) => {
    const button = event.target.closest('.bar');
    if (button) onCity(data.citta.find((city) => city.id === button.dataset.city));
  });

  function drawBars() {
    for (const [key, { show, floor }] of Object.entries(METRICS)) {
      const max = Math.max(...results.map((result) => result[key] - floor));
      for (const result of results) {
        const bar = metricsRoot.querySelector(`[data-metric="${key}"][data-city="${result.city.id}"]`);
        bar.querySelector('.bar-fill').style.width = `${(result[key] - floor) / max * 100}%`;
        bar.querySelector('.bar-value').textContent = show(result[key]);
      }
    }
  }

  function drawVerdict() {
    const byCost = [...results].sort((a, b) => a.cost - b.cost);
    const byCarbon = [...results].sort((a, b) => a.co2 - b.co2);
    const [cheapest, , dearest] = byCost;
    const saving = compact(dearest.cost - cheapest.cost);
    const carbon = byCarbon[0].city === cheapest.city
      ? 'ed è anche la scelta con meno CO₂'
      : `mentre quella con meno CO₂ è ${byCarbon[0].city.nome}`;
    element('verdict').innerHTML = `<b>${cheapest.city.nome}</b> è la più economica: `
      + `<b>${saving} milioni di € in meno</b> all’anno rispetto a ${dearest.city.nome}, ${carbon}. `
      + `Consumerebbe ${format(cheapest.energy)} GWh.`;
  }

  function drawChart() {
    const { title, short, show, floor } = METRICS[metric];
    element('chart-title').innerHTML = `${title} per mese`;
    const box = { width: 460, height: 210, left: 34, right: 84, top: 24, bottom: 24 };
    const peak = Math.max(...results.flatMap((result) => result.months.map((month) => month[metric])));
    const step = niceStep(peak - floor);
    const top = floor + Math.ceil((peak - floor) / step) * step;
    const x = (index) => box.left + index / 11 * (box.width - box.left - box.right);
    const y = (value) => box.height - box.bottom
      - (value - floor) / (top - floor) * (box.height - box.top - box.bottom);

    const digits = Math.max(0, -Math.floor(Math.log10(step) + 1e-9));
    const grid = [];
    for (let value = floor; value <= top + step / 2; value += step) {
      grid.push(`<line class="grid" x1="${box.left}" x2="${x(11)}" y1="${y(value)}" y2="${y(value)}"/>`
        + `<text x="${box.left - 6}" y="${y(value) + 4}" text-anchor="end">${format(value, digits)}</text>`);
    }

    const ends = results
      .map((result) => ({ city: result.city, y: y(result.months[11][metric]) + 4 }))
      .sort((a, b) => a.y - b.y);
    ends.forEach((end, index) => {
      if (index && end.y < ends[index - 1].y + 14) end.y = ends[index - 1].y + 14;
    });
    const overflow = ends[2].y - (box.height - box.bottom + 4);
    if (overflow > 0) ends.forEach((end) => { end.y -= overflow; });

    element('chart').innerHTML = `
      <svg viewBox="0 0 ${box.width} ${box.height}" role="img" aria-label="${title} per mese nelle tre città">
        <text x="0" y="11" class="readout">${short}</text>
        ${grid.join('')}
        ${monthNames.map((name, index) => (index % 2 ? '' : `<text x="${x(index)}" y="${box.height - 6}" text-anchor="middle">${name}</text>`)).join('')}
        <line class="cursor" y1="${box.top}" y2="${box.height - box.bottom}" visibility="hidden"/>
        ${results.map((result) => `<polyline style="stroke:${color(result.city.id)}" points="${result.months.map((month, index) => `${x(index)},${y(month[metric])}`).join(' ')}"/>`).join('')}
        ${ends.map((end) => `<text class="end" x="${x(11) + 8}" y="${end.y}" style="fill:${color(end.city.id)}">${end.city.nome}</text>`).join('')}
      </svg>`;

    const svg = element('chart').firstElementChild;
    const cursor = svg.querySelector('.cursor');
    const readout = svg.querySelector('.readout');
    svg.addEventListener('pointermove', (event) => {
      const position = (event.clientX - svg.getBoundingClientRect().left) / svg.clientWidth * box.width;
      const index = Math.min(11, Math.max(0, Math.round((position - box.left) / (x(11) - box.left) * 11)));
      cursor.setAttribute('x1', x(index));
      cursor.setAttribute('x2', x(index));
      cursor.setAttribute('visibility', 'visible');
      readout.textContent = `${monthNames[index]} ${data.mesi[index].slice(0, 4)}: `
        + results.map((result) => `${result.city.nome} ${show(result.months[index][metric])}`).join(', ');
    });
    svg.addEventListener('pointerleave', () => {
      cursor.setAttribute('visibility', 'hidden');
      readout.textContent = short;
    });
  }

  function update(settings) {
    results = data.citta.map((city) => ({ city, ...simulate(city, monthOfHour, settings) }));
    drawBars();
    drawVerdict();
    drawChart();
  }

  element('metric-switch').addEventListener('click', (event) => {
    const button = event.target.closest('button');
    if (!button) return;
    metric = button.dataset.metric;
    for (const other of button.parentElement.children) {
      other.setAttribute('aria-pressed', String(other === button));
    }
    drawChart();
  });

  return { update };
}
