// Modello energetico: funzioni pure, senza grafica.

// Ipotesi dimostrative, non dati di un produttore. Oltre la soglia di temperatura
// il raffreddamento gratuito non basta e il PUE cresce in modo lineare.
export const COOLING = {
  aria: { name: 'ad aria', fixed: 0.10, minimum: 0.06, threshold: 10, slope: 0.010 },
  liquido: { name: 'a liquido', fixed: 0.07, minimum: 0.03, threshold: 22, slope: 0.008 },
};

const HOUR = 3600 * 1000;

export function pueAt(temperature, cooling) {
  const extra = Math.max(0, temperature - cooling.threshold) * cooling.slope;
  return 1 + cooling.fixed + cooling.minimum + extra;
}

/** Indice del mese (0-11) di ogni ora dell'orologio locale. */
export function monthOfEachHour(clock, months) {
  return clock.map(({ day }) => months.indexOf(day.slice(0, 7)));
}

/** Costo (M€), CO2 (migliaia di t), energia (GWh) e PUE, per anno e per mese. */
export function simulate(city, monthOfHour, { power, usage, cooling }) {
  const load = power * usage;
  const months = Array.from({ length: 12 }, () => ({ energy: 0, cost: 0, co2: 0, hours: 0 }));

  city.prezzo.forEach((price, hour) => {
    const index = monthOfHour[hour];
    const energy = load * pueAt(city.temperatura[hour], COOLING[cooling]); // MWh in un'ora
    const month = months[index];
    month.energy += energy;
    month.cost += energy * price;
    month.co2 += energy * city.co2[index] / 1000; // g/kWh = kg/MWh, quindi tonnellate
    month.hours += 1;
  });

  const summarize = ({ energy, cost, co2, hours }) => ({
    energy: energy / 1000,
    cost: cost / 1e6,
    co2: co2 / 1000,
    pue: energy / (load * hours),
  });
  const year = months.reduce((sum, month) => ({
    energy: sum.energy + month.energy,
    cost: sum.cost + month.cost,
    co2: sum.co2 + month.co2,
    hours: sum.hours + month.hours,
  }));
  return { ...summarize(year), months: months.map(summarize) };
}

/** Potenza IT di un sito a una certa data: vale l'ultimo dato noto. */
export function powerAt(site, day) {
  let power = 0;
  for (const [date, value] of site.crescita) {
    if (date > day) break;
    power = value;
  }
  return power;
}

/** Ultima domenica del mese alle 01:00 UTC, quando in Europa cambia l'ora. */
function clockChange(year, month) {
  const lastDay = new Date(Date.UTC(year, month + 1, 0, 1));
  return lastDay.getTime() - lastDay.getUTCDay() * 24 * HOUR;
}

function isSummerTime(time) {
  const year = new Date(time).getUTCFullYear();
  return time >= clockChange(year, 2) && time < clockChange(year, 9);
}

/** Giorno e ora locali (CET/CEST) di un istante. */
export function localTime(time) {
  const local = new Date(time + (isSummerTime(time) ? 2 : 1) * HOUR);
  return { day: local.toISOString().slice(0, 10), hour: local.getUTCHours() };
}

/** Giorno e ora locali di ogni ora dei dati, che partono dalla mezzanotte locale. */
export function localClock(start, hours) {
  const winter = Date.parse(`${start}T00:00:00+01:00`);
  const origin = isSummerTime(winter) ? winter - HOUR : winter;
  return Array.from({ length: hours }, (_, index) => localTime(origin + index * HOUR));
}

/** Raggruppa le ore consecutive per cui key(orologio) non cambia. */
function consecutive(clock, key) {
  const groups = [];
  let previous = null;
  clock.forEach((moment, index) => {
    const current = key(moment);
    if (current !== previous) groups.push([]);
    groups[groups.length - 1].push(index);
    previous = current;
  });
  return groups;
}

/**
 * Sposta i lavori rimandabili nelle ore meno care della loro fascia (6, 12 o 24 ore).
 * Il lavoro totale di ogni fascia non cambia e la potenza installata non si supera mai.
 * Riempire le ore dalla meno cara è la soluzione ottima, perché il costo è lineare.
 */
export function schedule(city, clock, { power, usage, cooling, share, window }) {
  const load = power * usage;
  const flexible = load * share;
  const fixed = load - flexible;
  const room = power - fixed;
  // Euro per MWh consumato dai computer, raffreddamento compreso.
  const unitCost = city.prezzo.map((price, hour) =>
    price * pueAt(city.temperatura[hour], COOLING[cooling]));

  const plan = new Array(clock.length).fill(fixed);
  for (const hours of consecutive(clock, ({ day, hour }) => `${day}/${Math.floor(hour / window)}`)) {
    let remaining = flexible * hours.length;
    for (const hour of [...hours].sort((a, b) => unitCost[a] - unitCost[b])) {
      const amount = Math.min(room, remaining);
      plan[hour] += amount;
      remaining -= amount;
    }
  }

  const days = consecutive(clock, ({ day }) => day).map((hours) => ({
    day: clock[hours[0]].day,
    hours,
    before: hours.reduce((sum, hour) => sum + unitCost[hour] * load, 0),
    after: hours.reduce((sum, hour) => sum + unitCost[hour] * plan[hour], 0),
  }));
  const total = (key) => days.reduce((sum, day) => sum + day[key], 0);
  return { load, fixed, plan, days, before: total('before'), after: total('after') };
}
