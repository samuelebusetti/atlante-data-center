// Prezzo dell'energia in questo momento e ora meno cara della giornata.

import { localTime } from './modello.js';
import { cityColor, element, format } from './utili.js';

export function createLivePrices({ cities, prices }) {
  function draw() {
    const now = Date.now();
    const today = localTime(now).day;
    const cells = cities.map((city) => {
      const series = prices?.[city.id] ?? [];
      const step = series.length > 1 ? (series[1][0] - series[0][0]) * 1000 : 0;
      const current = series.find(([start]) => start * 1000 <= now && now < start * 1000 + step);
      if (!current) return null;
      const byHour = new Map();
      for (const [start, price] of series) {
        const { day, hour } = localTime(start * 1000);
        if (day === today) byHour.set(hour, [...(byHour.get(hour) ?? []), price]);
      }
      const means = [...byHour].map(([hour, values]) =>
        ({ hour, price: values.reduce((sum, value) => sum + value, 0) / values.length }));
      const lowest = means.reduce((best, item) => (item.price < best.price ? item : best));
      return `<li>
        <span style="color:${cityColor(city.id)}">${city.nome}</span>
        <strong>${format(current[1])}</strong>
        <span>Minimo oggi: ${format(lowest.price)}<br>tra le ${lowest.hour} e le ${lowest.hour + 1}</span>
      </li>`;
    });
    const complete = cells.every(Boolean);
    element('live-list').innerHTML = complete ? cells.join('') : '';
    element('live-missing').hidden = complete;
    element('live-time').textContent = complete
      ? `€/MWh, ore ${new Date(now).toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Rome' })}`
      : '';
  }
  draw();
  setInterval(draw, 60 * 1000);
}
