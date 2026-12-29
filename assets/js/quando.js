import { localClock, schedule } from './modello.js';
import { cityColor, compact, element, format, niceStep } from './utili.js';

const MONTHS = ['gen', 'feb', 'mar', 'apr', 'mag', 'giu', 'lug', 'ago', 'set', 'ott', 'nov', 'dic'];
// Dal prezzo basso a quello alto.
const SCALE = [[24, 52, 62], [96, 92, 84], [255, 176, 46], [255, 236, 196]];

const longDate = (day) => new Date(`${day}T12:00:00Z`).toLocaleDateString('it-IT', {
  weekday: 'long', day: 'numeric', month: 'long', year: 'numeric',
});

function scaleColor(share) {
  const position = Math.min(1, Math.max(0, share)) * (SCALE.length - 1);
  const index = Math.min(SCALE.length - 2, Math.floor(position));
  return SCALE[index].map((from, channel) =>
    Math.round(from + (SCALE[index + 1][channel] - from) * (position - index)));
}

export function createScheduler({ data, onCity }) {
  const clock = localClock(data.inizio, data.citta[0].prezzo.length);
  const dayNames = [...new Set(clock.map(({ day }) => day))];
  let cityId = data.citta[0].id;
  let dayIndex = null;
  let results = [];
  let settings = null;

  // Una sola scala di colori per le tre città, senza farsi schiacciare dai valori estremi.
  const sorted = data.citta.flatMap((city) => city.prezzo).sort((a, b) => a - b);
  const low = Math.round(sorted[Math.floor(sorted.length * 0.02)] / 10) * 10;
  const high = Math.round(sorted[Math.floor(sorted.length * 0.98)] / 10) * 10;
  element('scale-low').textContent = format(low || 0); // evita "-0"
  element('scale-high').textContent = `${format(high)} €/MWh`;
  element('scale-ramp').style.background = `linear-gradient(to right, ${SCALE.map((rgb) => `rgb(${rgb})`).join(', ')})`;

  const selected = () => results.find((result) => result.city.id === cityId);

  /* Risparmio per città */
  const savings = element('savings');
  savings.innerHTML = data.citta.map((city) => `
    <button type="button" class="bar" data-city="${city.id}">
      <span class="bar-name">${city.nome}</span>
      <span class="bar-track"><span class="bar-fill" style="background:${cityColor(city.id)}"></span></span>
      <span class="bar-value"></span>
    </button>`).join('');
  savings.addEventListener('click', (event) => {
    const button = event.target.closest('.bar');
    if (!button) return;
    cityId = button.dataset.city;
    draw();
    drawCalendar();
    onCity(selected().city);
  });

  function drawSavings() {
    const max = Math.max(...results.map((result) => result.before - result.after));
    for (const result of results) {
      const button = savings.querySelector(`[data-city="${result.city.id}"]`);
      const saved = result.before - result.after;
      button.setAttribute('aria-pressed', String(result.city.id === cityId));
      button.querySelector('.bar-fill').style.width = `${max > 1 ? saved / max * 100 : 0}%`;
      button.querySelector('.bar-value').innerHTML = `${format(saved / 1e6, 1)} `
        + `<span>${saved > 1 ? '−' : ''}${format(saved / result.before * 100, 1)}%</span>`;
    }
  }

  function drawVerdict() {
    const { city, before, after } = selected();
    const saved = before - after;
    element('when-verdict').innerHTML = settings.usage === 1
      ? '<b>Nessun risparmio possibile:</b> con i computer sempre al 100% non resta spazio per spostare i lavori. Abbassa l’utilizzo medio.'
      : `A <b>${city.nome}</b> risparmi <b>${format(saved / 1e6, 1)} milioni di € l’anno</b> `
        + `(${format(saved / before * 100, 1)}% in meno) spostando il ${format(settings.share * 100)}% dei calcoli `
        + 'nelle ore meno care, a parità di lavoro svolto.';
  }

  /* Calendario: una colonna per giorno, una riga per ora */
  const calendar = element('calendar');
  calendar.width = dayNames.length;
  calendar.height = 24;

  function drawCalendar() {
    const { city } = selected();
    const context = calendar.getContext('2d');
    const image = context.createImageData(calendar.width, 24);
    const paint = (column, hour, price) => {
      image.data.set([...scaleColor((price - low) / (high - low)), 255], (hour * calendar.width + column) * 4);
    };
    let column = -1;
    clock.forEach(({ day, hour }, index) => {
      if (index === 0 || day !== clock[index - 1].day) column += 1;
      paint(column, hour, city.prezzo[index]);
      // Quando scatta l'ora legale manca un'ora: si ripete il prezzo precedente.
      if (index && day === clock[index - 1].day && hour - clock[index - 1].hour === 2) {
        paint(column, hour - 1, city.prezzo[index - 1]);
      }
    });
    context.putImageData(image, 0, 0);
    calendar.setAttribute('aria-label', `Prezzo dell'energia a ${city.nome} per ogni ora dell'anno`);
    element('calendar-title').textContent = `Prezzo dell’energia a ${city.nome}, ora per ora`;
  }

  element('calendar-months').innerHTML = data.mesi.map((month, index) => {
    const position = dayNames.indexOf(`${month}-01`) / dayNames.length * 100;
    return index % 2 ? '' : `<span style="left:${position}%">${MONTHS[Number(month.slice(5)) - 1]}</span>`;
  }).join('');

  function pickFromPointer(event) {
    const bounds = calendar.getBoundingClientRect();
    const share = (event.clientX - bounds.left) / bounds.width;
    selectDay(Math.floor(share * dayNames.length));
  }
  calendar.addEventListener('pointerdown', (event) => {
    calendar.setPointerCapture(event.pointerId);
    pickFromPointer(event);
  });
  calendar.addEventListener('pointermove', (event) => {
    if (event.buttons) pickFromPointer(event);
  });

  /* Giorno scelto */
  const dateInput = element('day');
  dateInput.min = dayNames[0];
  dateInput.max = dayNames[dayNames.length - 1];
  dateInput.addEventListener('change', () => {
    const index = dayNames.indexOf(dateInput.value);
    if (index >= 0) selectDay(index);
    else dateInput.value = dayNames[dayIndex];
  });
  element('day-before').addEventListener('click', () => selectDay(dayIndex - 1));
  element('day-after').addEventListener('click', () => selectDay(dayIndex + 1));
  element('day-best').addEventListener('click', () => {
    const saved = selected().days.map((day) => day.before - day.after);
    selectDay(saved.indexOf(Math.max(...saved)));
  });

  function selectDay(index) {
    dayIndex = Math.min(dayNames.length - 1, Math.max(0, index));
    drawDay();
  }

  /** Il giorno mostrato all'inizio è quello con il risparmio mediano, non il più favorevole. */
  function typicalDay() {
    const ranked = selected().days
      .map((day, index) => ({ index, saved: day.before - day.after }))
      .sort((a, b) => a.saved - b.saved);
    return ranked[Math.floor(ranked.length / 2)].index;
  }

  function drawDay() {
    const { city, load, fixed, plan, days } = selected();
    const day = days[dayIndex];
    const saved = day.before - day.after;
    dateInput.value = day.day;
    element('day-before').disabled = dayIndex === 0;
    element('day-after').disabled = dayIndex === dayNames.length - 1;
    element('day-marker').style.left = `${(dayIndex + 0.5) / dayNames.length * 100}%`;
    element('day-title').textContent = longDate(day.day);
    element('day-saving').textContent = `${format(saved / 1000, saved < 10000 ? 1 : 0)} mila € in meno `
      + `(da ${format(day.before / 1000)} a ${format(day.after / 1000)})`;

    const width = 460;
    const left = 38;
    const price = { top: 22, bottom: 92 };
    const power = { top: 124, bottom: 210 };
    const count = day.hours.length;
    const slot = (width - left) / count;
    const x = (index) => left + index * slot;
    const prices = day.hours.map((hour) => city.prezzo[hour]);

    const minimum = Math.min(0, ...prices);
    const maximum = Math.max(20, ...prices);
    const step = niceStep(maximum - minimum, 2);
    const bottom = Math.floor(minimum / step) * step;
    const top = Math.ceil(maximum / step) * step;
    const priceY = (value) => price.bottom - (value - bottom) / (top - bottom) * (price.bottom - price.top);
    const powerY = (value) => power.bottom - value / settings.power * (power.bottom - power.top);

    const grid = [];
    for (let value = bottom; value <= top + step / 2; value += step) {
      grid.push(`<line class="grid" x1="${left}" x2="${width}" y1="${priceY(value)}" y2="${priceY(value)}"/>
        <text x="${left - 6}" y="${priceY(value) + 4}" text-anchor="end">${format(value)}</text>`);
    }
    for (const value of [0, settings.power]) {
      grid.push(`<line class="grid" x1="${left}" x2="${width}" y1="${powerY(value)}" y2="${powerY(value)}"/>
        <text x="${left - 6}" y="${powerY(value) + 4}" text-anchor="end">${format(value)}</text>`);
    }

    const line = prices.map((value, index) =>
      `${index ? 'L' : 'M'}${x(index)},${priceY(value)}H${x(index + 1)}`).join('');
    const columns = day.hours.map((hour, index) => {
      const moved = plan[hour] - fixed;
      const barWidth = slot - 2;
      return `<rect class="fixed" x="${x(index) + 1}" y="${powerY(fixed)}" width="${barWidth}" height="${power.bottom - powerY(fixed)}"/>`
        + (moved > 1e-6 ? `<rect x="${x(index) + 1}" y="${powerY(plan[hour])}" width="${barWidth}" height="${powerY(fixed) - powerY(plan[hour])}" style="fill:${cityColor(city.id)}"/>` : '');
    }).join('');
    const hourLabels = day.hours.map((hour, index) => (clock[hour].hour % 3 === 0
      && (index === 0 || clock[hour].hour !== clock[day.hours[index - 1]].hour)
      ? `<text x="${x(index) + slot / 2}" y="228" text-anchor="middle">${clock[hour].hour}</text>` : '')).join('');

    element('day-chart').innerHTML = `
      <svg viewBox="0 0 ${width} 234" role="img" aria-label="Prezzo e potenza usata per ogni ora del ${longDate(day.day)}">
        <rect class="cursor-band" y="${price.top}" height="${power.bottom - price.top}" width="${slot}" visibility="hidden"/>
        <text x="0" y="11" class="price-label">Prezzo, €/MWh</text>
        <text x="0" y="113" class="power-label">Potenza dei computer, MW</text>
        ${grid.join('')}
        ${columns}
        <line class="flat" x1="${left}" x2="${width}" y1="${powerY(load)}" y2="${powerY(load)}"/>
        <path class="price" d="${line}"/>
        ${hourLabels}
      </svg>`;

    const svg = element('day-chart').firstElementChild;
    const band = svg.querySelector('.cursor-band');
    const priceLabel = svg.querySelector('.price-label');
    const powerLabel = svg.querySelector('.power-label');
    svg.addEventListener('pointermove', (event) => {
      const position = (event.clientX - svg.getBoundingClientRect().left) / svg.clientWidth * width;
      const index = Math.min(count - 1, Math.max(0, Math.floor((position - left) / slot)));
      const hour = day.hours[index];
      band.setAttribute('x', x(index));
      band.setAttribute('visibility', 'visible');
      priceLabel.textContent = `Ore ${clock[hour].hour}: ${format(prices[index])} €/MWh`;
      powerLabel.textContent = `Ore ${clock[hour].hour}: ${compact(plan[hour])} MW, prima ${compact(load)}`;
    });
    svg.addEventListener('pointerleave', () => {
      band.setAttribute('visibility', 'hidden');
      priceLabel.textContent = 'Prezzo, €/MWh';
      powerLabel.textContent = 'Potenza dei computer, MW';
    });
  }

  function draw() {
    element('moved-swatch').style.background = cityColor(cityId);
    drawSavings();
    drawVerdict();
    drawDay();
  }

  let calendarReady = false;
  return {
    update(next) {
      settings = next;
      results = data.citta.map((city) => ({ city, ...schedule(city, clock, settings) }));
      dayIndex ??= typicalDay();
      draw();
      if (!calendarReady) drawCalendar();
      calendarReady = true;
    },
  };
}
