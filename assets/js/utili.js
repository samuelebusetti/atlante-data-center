// Funzioni condivise dalle viste.

export const element = (id) => document.getElementById(id);
export const cityColor = (id) => `var(--${id})`;

export const format = (value, digits = 0) => value.toLocaleString('it-IT', {
  minimumFractionDigits: digits, maximumFractionDigits: digits,
});

/** Una cifra decimale solo quando il numero è piccolo. */
export const compact = (value) => format(value, Math.abs(value) < 10 ? 1 : 0);

/** Passo "tondo" per la griglia di un grafico: 1, 2 o 5 per una potenza di dieci. */
export function niceStep(range, lines = 4) {
  const raw = range / lines;
  const power = 10 ** Math.floor(Math.log10(raw));
  return [1, 2, 5, 10].map((factor) => factor * power).find((step) => step >= raw);
}
