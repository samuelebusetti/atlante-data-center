// Novità sulla mappa: elenco, contatore e avvisi.

import { element, format } from './utili.js';

const SEEN_KEY = 'atlante-novita-viste';
const RECENT_DAYS = 30;
const FIRST_ROWS = 7;

const shortDate = (day) => new Date(`${day}T12:00:00Z`).toLocaleDateString('it-IT', { day: 'numeric', month: 'short' });

function describe({ tipo, da, a }) {
  if (tipo === 'nuovo') return a ? `Aggiunto alla mappa, ${format(a)} MW` : 'Aggiunto alla mappa, in costruzione';
  if (tipo === 'acceso') return `Entrato in funzione con ${format(a)} MW`;
  return `Ampliato da ${format(da)} a ${format(a)} MW`;
}

/** Novità già viste su questo browser; null alla prima visita. */
function readSeen() {
  try {
    const saved = JSON.parse(localStorage.getItem(SEEN_KEY));
    return Array.isArray(saved) ? new Set(saved) : null;
  } catch {
    return null;
  }
}

function saveSeen(news) {
  try {
    localStorage.setItem(SEEN_KEY, JSON.stringify(news.map((item) => item.id)));
  } catch {
    // Navigazione privata: le novità risulteranno nuove anche la prossima volta.
  }
}

let hideTimer = null;
export function showToast(text, action, onAction, seconds = 0) {
  const toast = element('toast');
  clearTimeout(hideTimer);
  element('toast-text').textContent = text;
  const button = element('toast-action');
  button.textContent = action;
  button.onclick = () => {
    toast.hidden = true;
    onAction();
  };
  element('toast-close').onclick = () => { toast.hidden = true; };
  toast.hidden = false;
  if (seconds) hideTimer = setTimeout(() => { toast.hidden = true; }, seconds * 1000);
}

export function isRecent(item, today) {
  return Date.parse(today) - Date.parse(item.data) <= RECENT_DAYS * 24 * 3600 * 1000;
}

export function createNews({ news, today, checked, onSelect }) {
  const toggle = element('news-toggle');
  const panel = element('news-panel');
  const count = element('news-count');
  const seen = readSeen();
  // Alla prima visita contano le novità dell'ultimo mese, poi solo quelle mai viste.
  const fresh = new Set(news
    .filter((item) => (seen ? !seen.has(item.id) : isRecent(item, today)))
    .map((item) => item.id));
  let showAll = false;

  count.textContent = fresh.size || '';
  count.hidden = fresh.size === 0;
  element('news-checked').textContent = `Dati controllati il ${checked}. Le date sono stime di Epoch AI.`;

  function draw() {
    const rows = showAll ? news : news.slice(0, FIRST_ROWS);
    element('news-list').replaceChildren(...rows.map((item) => {
      const row = document.createElement('li');
      const button = document.createElement('button');
      button.type = 'button';
      button.classList.toggle('fresh', fresh.has(item.id));
      const name = document.createElement('strong');
      name.textContent = item.sito;
      const day = document.createElement('time');
      day.dateTime = item.data;
      day.textContent = shortDate(item.data);
      const text = document.createElement('span');
      text.textContent = describe(item);
      button.append(name, day, text);
      button.addEventListener('click', () => {
        if (matchMedia('(max-width: 900px)').matches) setOpen(false);
        onSelect(item.sito);
      });
      row.append(button);
      return row;
    }));
    const more = element('news-more');
    more.hidden = showAll || news.length <= FIRST_ROWS;
    more.textContent = `Mostra tutte (${news.length})`;
  }

  function setOpen(open) {
    panel.hidden = !open;
    toggle.setAttribute('aria-expanded', String(open));
    if (!open) return;
    element('toast').hidden = true;
    count.hidden = true;
    saveSeen(news);
  }

  toggle.addEventListener('click', () => setOpen(panel.hidden));
  element('news-more').addEventListener('click', () => {
    showAll = true;
    draw();
  });
  addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || panel.hidden) return;
    setOpen(false);
    toggle.focus();
  });
  draw();

  if (fresh.size) {
    const amount = fresh.size === 1 ? '1 novità' : `${fresh.size} novità`;
    showToast(
      seen ? `${amount} sulla mappa dalla tua ultima visita` : `${amount} sulla mappa nell’ultimo mese`,
      'Mostra', () => setOpen(true), 15,
    );
  }
}

/** Controlla ogni tanto se sono usciti dati nuovi mentre la pagina è aperta. */
export function watchForUpdates(version) {
  const local = ['localhost', '127.0.0.1'].includes(location.hostname);
  const timer = setInterval(async () => {
    try {
      const response = await fetch('data/stato.json', { cache: 'no-store' });
      const state = await response.json();
      if (state.versione === version) return;
      clearInterval(timer);
      showToast('Sono arrivati dati nuovi', 'Aggiorna la pagina', () => location.reload());
    } catch {
      // Senza rete si riprova al giro successivo.
    }
  }, (local ? 1 : 10) * 60 * 1000);
}
