// Wetter für den Himmel im Hintergrund: Ingolstadt, fester Ort.
// Der Server fragt etwa alle 30 Minuten bei Open-Meteo nach (kostenlos, ohne Schlüssel).
// Die Handys bekommen nur das Ergebnis mit /api/state, kein Handy schickt seinen Standort.
// Das Wetter liegt nur im Speicher: Nach einem Neustart ist es nach wenigen Sekunden wieder da.

const API = (process.env.WEATHER_API_BASE || 'https://api.open-meteo.com').replace(/\/+$/, '');
const LAT = 48.7665;
const LON = 11.4258;
const EVERY = 30 * 60 * 1000;
const STALE = 3 * 60 * 60 * 1000; // älter als drei Stunden: lieber kein Wetter zeigen

let current = null; // { kind, code, cloud, at }
let lastError = '';

// WMO-Wettercodes, wie Open-Meteo sie liefert, auf die fünf Himmel der App
export function weatherKind(code, cloud) {
  const c = Number(code);
  if ([71, 73, 75, 77, 85, 86].includes(c)) return 'schnee';
  if ((c >= 51 && c <= 67) || (c >= 80 && c <= 82) || c >= 95) return 'regen';
  if (c === 3 || c === 45 || c === 48) return 'bedeckt';
  if (c === 2) return 'wolkig';
  if (c === 0 || c === 1) return Number(cloud) >= 60 ? 'wolkig' : 'sonnig';
  return 'sonnig';
}

export async function fetchWeather() {
  const url = `${API}/v1/forecast?latitude=${LAT}&longitude=${LON}&current=weather_code,cloud_cover&timezone=Europe%2FBerlin`;
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(10000), headers: { 'User-Agent': 'WoopieTodo' } });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    const code = data?.current?.weather_code;
    if (code === undefined || code === null) throw new Error('keine Wetterdaten in der Antwort');
    const cloud = data.current.cloud_cover;
    current = { kind: weatherKind(code, cloud), code: Number(code), cloud: Number(cloud) || 0, at: new Date().toISOString() };
    lastError = '';
  } catch (err) {
    lastError = err?.name === 'TimeoutError' ? 'Zeitüberschreitung' : String(err?.message || err).slice(0, 120);
    console.log(`Wetter: nicht abrufbar (${lastError}), der Himmel zeigt schönes Wetter.`);
  }
  return weatherState();
}

// Für /api/state: nur was der Himmel braucht
export function weatherState() {
  if (!current || Date.now() - Date.parse(current.at) > STALE) return { kind: null, error: lastError || null };
  return { kind: current.kind, at: current.at };
}

export function startWeatherSync() {
  if (process.env.WEATHER_OFF === '1') return;
  setTimeout(fetchWeather, 4000);
  setInterval(fetchWeather, EVERY).unref?.();
}
