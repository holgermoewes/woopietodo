// Datums-Helfer. Alles rechnet in deutscher Zeit, egal wo der Server steht.
const TZ = 'Europe/Berlin';

const isoFmt = new Intl.DateTimeFormat('sv-SE', {
  timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit',
});

/** Heutiges Datum in Berlin als YYYY-MM-DD */
export function berlinToday(d = new Date()) {
  return isoFmt.format(d);
}

/** Zählt n Tage auf ein YYYY-MM-DD-Datum */
export function addDays(iso, n) {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}

export function isIsoDate(s) {
  return typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s));
}

const weekdayFmt = new Intl.DateTimeFormat('de-DE', { weekday: 'long', timeZone: 'UTC' });

/** Die nächsten Tage als Kalenderliste, damit die KI „bis Montag“ richtig umrechnet */
export function calendarText(days = 15) {
  const today = berlinToday();
  const lines = [];
  for (let i = 0; i < days; i++) {
    const iso = addDays(today, i);
    const name = weekdayFmt.format(new Date(iso + 'T12:00:00Z'));
    const tag = i === 0 ? ' (heute)' : i === 1 ? ' (morgen)' : '';
    lines.push(`${name}, ${iso}${tag}`);
  }
  return lines.join('\n');
}
