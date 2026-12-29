import { createLivePrices } from './adesso.js';
import { createComparison } from './confronto.js';
import { createGlobe } from './globo.js';
import { powerAt } from './modello.js';
import { createNews, isRecent, watchForUpdates } from './novita.js';
import { createScheduler } from './quando.js';
import { element, format as number } from './utili.js';

const FIRST_YEAR = 2023;
const COUNTRIES = {
  'United States': 'Stati Uniti', China: 'Cina', Malaysia: 'Malesia', Norway: 'Norvegia',
  'United Arab Emirates': 'Emirati Arabi Uniti', 'United Kingdom': 'Regno Unito', Finland: 'Finlandia',
  France: 'Francia', Portugal: 'Portogallo', Iceland: 'Islanda', Sweden: 'Svezia',
};

async function loadJson(path) {
  const response = await fetch(path);
  if (!response.ok) throw new Error(`${path}: ${response.status}`);
  return response.json();
}

const longDate = (value) => new Date(value).toLocaleDateString('it-IT', { day: 'numeric', month: 'long', year: 'numeric' });

function startTimeline({ sites, updated, globe, newsSites }) {
  const slider = element('time');
  const play = element('play');
  const [year, month] = updated.split('-').map(Number);
  const today = (year - FIRST_YEAR) * 12 + month - 1;
  slider.min = 0;
  // Fino all'ultima previsione, arrotondata alla fine del semestre.
  const lastDate = sites.flatMap((site) => site.crescita.map(([day]) => day)).reduce((a, b) => (a > b ? a : b));
  const lastMonth = (Number(lastDate.slice(0, 4)) - FIRST_YEAR) * 12 + Number(lastDate.slice(5, 7)) - 1;
  slider.max = Math.max(today, Math.floor(lastMonth / 6) * 6 + 5);
  slider.value = today;

  const share = (value) => `${value / slider.max * 100}%`;
  element('ticks').innerHTML = Array.from({ length: Math.floor(slider.max / 12) + 1 }, (_, index) => index * 12)
    .filter((value) => Math.abs(value - today) > 4)
    .map((value) => `<span style="left:${share(value)}">${FIRST_YEAR + value / 12}</span>`)
    .join('') + `<span class="today" style="left:${share(today)}">oggi</span>`;

  let current = [];
  let highlighted = false;

  /** Ultimo giorno del mese scelto; per il mese corrente, la data dei dati. */
  function selectedDay(value) {
    if (value === today) return updated;
    return new Date(Date.UTC(FIRST_YEAR, value + 1, 0)).toISOString().slice(0, 10);
  }

  function update() {
    const value = Number(slider.value);
    const day = selectedDay(value);
    const future = value > today;
    current = sites.map((site) => {
      const total = powerAt(site, day);
      const active = future ? Math.min(total, powerAt(site, updated)) : total;
      return { site, total, now: active, planned: total - active };
    });
    globe?.setPower(current);
    if (highlighted !== (value === today)) {
      highlighted = value === today;
      globe?.highlight(highlighted ? newsSites : []);
    }

    const total = current.reduce((sum, item) => sum + item.total, 0);
    const active = current.filter((item) => item.total > 0).length;
    element('total-value').textContent = number(total / 1000, 1);
    document.querySelector('.total').classList.toggle('future', future);
    element('total-note').textContent = future
      ? `di potenza per i computer prevista in ${active} siti, secondo Epoch AI`
      : `di potenza per i computer in ${active} grandi data center AI`;
    const label = new Date(`${day}T12:00:00Z`).toLocaleDateString('it-IT', { month: 'long', year: 'numeric' });
    element('time-label').textContent = label;
    slider.setAttribute('aria-valuetext', label);

    element('ranking').innerHTML = [...current]
      .sort((a, b) => b.total - a.total)
      .slice(0, 6)
      .filter((item) => item.total > 0)
      .map(({ site, total: power }) => `<li><button type="button" data-site="${sites.indexOf(site)}">
        <span></span><span>${number(power)} MW</span></button></li>`)
      .join('');
    for (const button of element('ranking').querySelectorAll('button')) {
      button.firstElementChild.textContent = sites[button.dataset.site].nome;
    }
  }

  let timer = null;
  function stop() {
    clearInterval(timer);
    timer = null;
    play.classList.remove('playing');
    play.setAttribute('aria-label', "Avvia l'animazione nel tempo");
  }
  play.addEventListener('click', () => {
    if (timer) {
      stop();
      return;
    }
    if (Number(slider.value) >= Number(slider.max) || Number(slider.value) === today) slider.value = 0;
    update();
    play.classList.add('playing');
    play.setAttribute('aria-label', "Metti in pausa l'animazione");
    timer = setInterval(() => {
      slider.value = Number(slider.value) + 1;
      update();
      if (Number(slider.value) >= Number(slider.max)) stop();
    }, 130);
  });
  slider.addEventListener('input', () => {
    stop();
    update();
  });
  element('ranking').addEventListener('click', (event) => {
    const button = event.target.closest('button');
    if (!button) return;
    const site = sites[button.dataset.site];
    globe?.flyTo(site.lat, site.lon, 0.7);
  });
  update();
  return {
    powerOf: (site) => current[sites.indexOf(site)],
    goToToday() {
      stop();
      slider.value = today;
      update();
    },
  };
}

function createTooltip() {
  const tooltip = element('tooltip');
  const stage = document.querySelector('.stage');
  return {
    hide() {
      tooltip.hidden = true;
    },
    show(site, { total, planned }, x, y) {
      const lines = [
        `${number(total)} MW per i computer` + (planned > 0 ? `, di cui ${number(planned)} previsti` : ''),
        (COUNTRIES[site.paese] ?? site.paese) + (site.precisione === 'paese' ? ' (posizione esatta non nota)' : ''),
      ];
      if (site.proprietario) {
        const doubt = site.proprietario_certezza && site.proprietario_certezza !== 'confident' ? ' (non confermato)' : '';
        lines.push(`Proprietario: ${site.proprietario}${doubt}`);
      }
      if (site.utilizzatori) lines.push(`Usato da: ${site.utilizzatori}`);
      const title = document.createElement('strong');
      title.textContent = site.nome;
      tooltip.replaceChildren(title, ...lines.map((line) => {
        const row = document.createElement('span');
        row.textContent = line;
        return row;
      }));
      tooltip.hidden = false;
      const left = Math.min(x + 16, stage.clientWidth - tooltip.offsetWidth - 12);
      const top = Math.min(y + 16, stage.clientHeight - tooltip.offsetHeight - 12);
      tooltip.style.transform = `translate(${Math.max(12, left)}px, ${Math.max(12, top)}px)`;
    },
  };
}

/** Collega i comandi condivisi alle due viste, "dove" e "quando". */
function startPanel(views) {
  const form = element('controls');
  const tabs = document.querySelector('.tabs');
  let view = 'dove';

  function readSettings() {
    const values = new FormData(form);
    for (const name of ['usage', 'share']) element(`${name}-out`).textContent = `${values.get(name)}%`;
    element('power-out').textContent = `${values.get('power')} MW`;
    return {
      power: Number(values.get('power')),
      usage: Number(values.get('usage')) / 100,
      cooling: values.get('cooling'),
      share: Number(values.get('share')) / 100,
      window: Number(values.get('window')),
    };
  }
  const update = () => views[view].update(readSettings());

  function show(next) {
    view = next in views ? next : 'dove';
    for (const part of document.querySelectorAll('.panel [data-view]')) part.hidden = part.dataset.view !== view;
    for (const tab of tabs.children) {
      if (tab.hash === `#${view}`) tab.setAttribute('aria-current', 'true');
      else tab.removeAttribute('aria-current');
    }
    update();
  }

  form.addEventListener('input', update);
  form.addEventListener('submit', (event) => event.preventDefault());
  tabs.addEventListener('click', (event) => {
    const tab = event.target.closest('a');
    if (!tab) return;
    event.preventDefault();
    history.replaceState(null, '', tab.hash);
    show(tab.hash.slice(1));
  });
  addEventListener('hashchange', () => show(location.hash.slice(1)));
  show(location.hash.slice(1));
}

async function start() {
  const state = await loadJson('data/stato.json');
  // La versione nell'indirizzo evita che il browser riusi i dati vecchi.
  const load = (name) => loadJson(`data/${name}.json?v=${state.versione}`);
  const [centers, cities, news, prices, topology] = await Promise.all([
    load('data-center'),
    load('citta'),
    load('novita'),
    load('prezzi-recenti'),
    loadJson('data/countries-110m.json'),
  ]);
  const sites = centers.siti;
  const updated = state.data_center.controllato.slice(0, 10);
  const checked = longDate(state.data_center.controllato);
  const siteByName = new Map(sites.map((site) => [site.nome, site]));
  const newsSites = [...new Set(news.filter((item) => isRecent(item, updated)).map((item) => siteByName.get(item.sito)))];
  element('checked').textContent = `ultimo controllo: ${checked}`;
  element('period').textContent = `${number(cities.citta[0].prezzo.length)} ore tra il ${longDate(cities.inizio)} e il ${longDate(cities.fine)}`;
  const tooltip = createTooltip();
  let timeline = null;
  let globe = null;
  try {
    globe = createGlobe({
      canvas: element('globe'),
      labels: element('labels'),
      topology,
      sites,
      cities: cities.citta,
      maxPower: Math.max(...sites.flatMap((site) => site.crescita.map(([, power]) => power))),
      margins: () => (matchMedia('(max-width: 900px)').matches
        ? { left: 0, right: 0, top: 190, bottom: 90 }
        : { left: 270, right: 0, top: 0, bottom: 84 }),
      onHover: (site, x, y) => (site ? tooltip.show(site, timeline.powerOf(site), x, y) : tooltip.hide()),
      onSelect: (site) => globe.flyTo(site.lat, site.lon, 0.7),
    });
  } catch (error) {
    // Senza WebGL restano utilizzabili classifica, linea del tempo e confronto.
    console.error('Globo 3D non disponibile', error);
  }
  timeline = startTimeline({ sites, updated, globe, newsSites });
  const showCity = (city) => globe?.flyTo(city.lat, city.lon, 0.7);
  startPanel({
    dove: createComparison({
      data: cities,
      onCity: (city) => {
        showCity(city);
        if (matchMedia('(max-width: 900px)').matches) document.querySelector('.stage').scrollIntoView({ behavior: 'smooth' });
      },
    }),
    quando: createScheduler({ data: cities, onCity: showCity }),
  });
  createLivePrices({ cities: cities.citta, prices });
  createNews({
    news,
    today: updated,
    checked,
    onSelect: (name) => {
      const site = siteByName.get(name);
      timeline.goToToday();
      globe?.flyTo(site.lat, site.lon, 0.7);
      globe?.pulse(site);
    },
  });
  watchForUpdates(state.versione);
}

start().catch((error) => {
  console.error(error);
  element('verdict').textContent = 'Non riesco a caricare i dati. Apri il sito con avvia.bat, non con un doppio clic su index.html.';
});
