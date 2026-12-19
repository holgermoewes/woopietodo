// Google Kalender: Aufgaben mit Frist erscheinen als ganztägige Termine
// im gemeinsamen Kalender „WoopieTodo“.
// Zugang über ein Dienstkonto, dem nur dieser eine Kalender freigegeben ist
// (Freigabe „Änderungen an Terminen vornehmen“). Kein Zugriff auf andere Kalender.
//
// Abgleich statt Einzelaufrufe: Die App merkt sich je Aufgabe, was zuletzt im
// Kalender stand, und gleicht nach jeder Änderung (und alle 5 Minuten) ab.
// Neu → anlegen, geändert → aktualisieren, erledigt/gelöscht/ohne Frist → löschen.
// Die Termin-Kennung wird aus der Aufgaben-Kennung errechnet, so entsteht nie
// ein Termin doppelt, auch wenn ein Abgleich mittendrin abbricht.
import crypto from 'node:crypto';
import { getDb, save, onSave } from './store.js';
import { isIsoDate, addDays } from './dates.js';

/** Kalender-ID aus dem Render-Eintrag, verzeiht Kopierfehler (Anführungszeichen, Leerzeichen, ganzer Link). */
function readCalendarId(raw) {
  let v = String(raw || '').trim().replace(/^['"„“]+|['"“”]+$/g, '').trim();
  // Ganzer Link kopiert, z. B. …/embed?src=…%40group.calendar.google.com oder …/ical/…/basic.ics
  const src = v.match(/[?&](?:src|cid)=([^&#\s]+)/);
  if (src) v = src[1];
  const ical = v.match(/\/ical\/([^/]+)\//);
  if (ical) v = ical[1];
  try { v = decodeURIComponent(v); } catch { /* bleibt */ }
  return v.replace(/\s+/g, '');
}
const CALENDAR_ID = readCalendarId(process.env.GOOGLE_CALENDAR_ID);
const TOKEN_URL = process.env.GCAL_TOKEN_URL || 'https://oauth2.googleapis.com/token';
const API_BASE = (process.env.GCAL_API_BASE || 'https://www.googleapis.com/calendar/v3').replace(/\/$/, '');
const PUBLIC_URL = (process.env.PUBLIC_URL || process.env.RENDER_EXTERNAL_URL || '').replace(/\/$/, '');
const SCOPE = 'https://www.googleapis.com/auth/calendar.events';
const INTERVAL = 5 * 60 * 1000;

/** Den Schlüssel aus GOOGLE_SERVICE_ACCOUNT_JSON lesen, verzeiht typische Kopierfehler. */
function readServiceAccount() {
  let raw = String(process.env.GOOGLE_SERVICE_ACCOUNT_JSON || '').trim();
  if (!raw) return { account: null, problem: null };
  raw = raw.replace(/^['"„“]+|['"“”]+$/g, '');
  if (!raw.startsWith('{')) {
    try { raw = Buffer.from(raw, 'base64').toString('utf8'); } catch { /* bleibt */ }
  }
  let j;
  try { j = JSON.parse(raw); } catch {
    return { account: null, problem: 'GOOGLE_SERVICE_ACCOUNT_JSON ist kein gültiger Inhalt. Bitte die JSON-Datei komplett kopieren, inklusive der geschweiften Klammern.' };
  }
  if (!j.client_email || !j.private_key) {
    return { account: null, problem: 'In GOOGLE_SERVICE_ACCOUNT_JSON fehlen „client_email“ oder „private_key“. Ist es die Schlüssel-Datei des Dienstkontos?' };
  }
  return { account: { email: j.client_email, key: String(j.private_key).replace(/\\n/g, '\n'), tokenUri: j.token_uri || TOKEN_URL }, problem: null };
}

const { account: ACCOUNT, problem: SETUP_PROBLEM } = readServiceAccount();

function cfg() {
  const db = getDb();
  db.settings.gcal ||= {};
  db.settings.gcal.events ||= {};
  return db.settings.gcal;
}

export function calendarStatus() {
  const c = cfg();
  const configured = Boolean(ACCOUNT && CALENDAR_ID);
  let error = c.error || null;
  if (!configured && (process.env.GOOGLE_SERVICE_ACCOUNT_JSON || CALENDAR_ID)) {
    error = SETUP_PROBLEM || (!CALENDAR_ID ? 'GOOGLE_CALENDAR_ID fehlt bei Render.' : 'GOOGLE_SERVICE_ACCOUNT_JSON fehlt bei Render.');
  }
  return {
    enabled: configured,
    started: Boolean(process.env.GOOGLE_SERVICE_ACCOUNT_JSON || CALENDAR_ID),
    ok: configured && !error && Boolean(c.lastSync),
    error,
    lastSync: c.lastSync || null,
    count: Object.keys(c.events).length,
  };
}

/** Kurzer Hinweis fürs Render-Log beim Start, ohne Geheimnisse. */
export function logCalendarStatus() {
  if (ACCOUNT && CALENDAR_ID) console.log(`Einstellung Google Kalender: eingerichtet (Dienstkonto ${ACCOUNT.email})`);
  else if (SETUP_PROBLEM) console.log(`Einstellung Google Kalender: ${SETUP_PROBLEM}`);
  else if (ACCOUNT || CALENDAR_ID) console.log(`Einstellung Google Kalender: ${CALENDAR_ID ? 'GOOGLE_SERVICE_ACCOUNT_JSON' : 'GOOGLE_CALENDAR_ID'} fehlt`);
  else console.log('Einstellung Google Kalender: nicht eingerichtet');
}

// ---------- Anmeldung ----------

let token = null; // { value, until }

const b64url = (v) => Buffer.from(typeof v === 'string' ? v : JSON.stringify(v)).toString('base64url');

async function accessToken() {
  if (token && token.until > Date.now() + 60_000) return token.value;
  const now = Math.floor(Date.now() / 1000);
  const head = b64url({ alg: 'RS256', typ: 'JWT' });
  const body = b64url({ iss: ACCOUNT.email, scope: SCOPE, aud: ACCOUNT.tokenUri, iat: now, exp: now + 3600 });
  let sig;
  try {
    sig = crypto.createSign('RSA-SHA256').update(`${head}.${body}`).sign(ACCOUNT.key).toString('base64url');
  } catch {
    throw new CalendarError('Der Schlüssel in GOOGLE_SERVICE_ACCOUNT_JSON ist beschädigt. Bitte die JSON-Datei neu kopieren.');
  }
  const res = await fetch(TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: `${head}.${body}.${sig}` }),
    signal: AbortSignal.timeout(20_000),
  });
  const j = await res.json().catch(() => ({}));
  if (!res.ok || !j.access_token) {
    throw new CalendarError(`Google nimmt den Schlüssel nicht an (${j.error || `HTTP ${res.status}`}). Wurde der Schlüssel im Dienstkonto gelöscht? Dann einen neuen erstellen und bei Render eintragen.`);
  }
  token = { value: j.access_token, until: Date.now() + (Number(j.expires_in) || 3600) * 1000 };
  return token.value;
}

class CalendarError extends Error {}

/** Google-Fehler in einen Satz übersetzen, der sagt, was zu tun ist. */
function explain(status, j) {
  const reason = j?.error?.errors?.[0]?.reason || j?.error?.status || '';
  const msg = String(j?.error?.message || '');
  if (status === 403 && /accessNotConfigured|SERVICE_DISABLED/i.test(`${reason} ${msg}`)) {
    return 'Die „Google Calendar API“ ist im Google-Projekt noch nicht aktiviert (Schritt 3 der Anleitung).';
  }
  if (status === 404) {
    const hint = /@group\.calendar\.google\.com$/.test(CALENDAR_ID) ? '' : ' Eine Kalender-ID endet normalerweise auf „@group.calendar.google.com“.';
    return `Kalender nicht gefunden. Die App sucht „${CALENDAR_ID}“.${hint} Stimmt das mit der Kalender-ID unter „Kalender integrieren“ überein, und steht ${ACCOUNT.email} unter „Geteilt mit“?`;
  }
  if (status === 403) {
    return `Die App darf nicht in den Kalender schreiben. Bitte die Freigabe für ${ACCOUNT.email} auf „Änderungen an Terminen vornehmen“ stellen.`;
  }
  if (status === 401) return 'Google hat die Anmeldung abgelehnt. Bitte den Schlüssel bei Render prüfen.';
  return `Google Kalender antwortet mit Fehler ${status}${msg ? `: ${msg.slice(0, 120)}` : ''}`;
}

async function call(method, path, body) {
  const t = await accessToken();
  const res = await fetch(`${API_BASE}/calendars/${encodeURIComponent(CALENDAR_ID)}${path}`, {
    method,
    headers: { Authorization: `Bearer ${t}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(20_000),
  });
  const text = await res.text();
  let j = null;
  try { j = text ? JSON.parse(text) : null; } catch { /* kein JSON */ }
  return { status: res.status, ok: res.ok, j };
}

// ---------- Termine ----------

/** Feste Termin-Kennung je Aufgabe (Google erlaubt Ziffern und a–v). */
const eventId = (taskId) => `todo${crypto.createHash('sha1').update(String(taskId)).digest('hex')}`;

function eventFor(task) {
  const lines = [];
  if (task.assignee) lines.push(`${task.assignee} übernimmt`);
  if (task.note) lines.push(task.note);
  lines.push(PUBLIC_URL ? `Aus WoopieTodo: ${PUBLIC_URL}` : 'Aus WoopieTodo');
  return {
    id: eventId(task.id),
    summary: task.title,
    description: lines.join('\n\n'),
    start: { date: task.due },
    end: { date: addDays(task.due, 1) },
    transparency: 'transparent', // blockiert keine Zeit im Kalender
    status: 'confirmed',
  };
}

const hashOf = (ev) => crypto.createHash('sha1').update(JSON.stringify([ev.summary, ev.description, ev.start.date])).digest('hex').slice(0, 16);

async function upsert(ev) {
  // Erst aktualisieren (holt auch einen früher gelöschten Termin zurück), sonst neu anlegen.
  let r = await call('PUT', `/events/${ev.id}`, ev);
  if (r.status === 404) {
    r = await call('POST', '/events', ev);
    if (r.status === 409) r = await call('PUT', `/events/${ev.id}`, ev);
  }
  if (!r.ok) throw new CalendarError(explain(r.status, r.j));
}

async function remove(id) {
  const r = await call('DELETE', `/events/${id}`);
  if (!r.ok && r.status !== 404 && r.status !== 410) throw new CalendarError(explain(r.status, r.j));
}

let running = false;
let again = false;
let selfSave = false;

/** Gleicht den Kalender mit den Aufgaben ab. */
export async function syncCalendar() {
  if (!ACCOUNT || !CALENDAR_ID) return calendarStatus();
  if (running) { again = true; return calendarStatus(); }
  running = true;
  const c = cfg();
  let changed = false;
  try {
    const want = new Map();
    for (const t of getDb().tasks) {
      if (!t.done && !t.example && isIsoDate(t.due)) want.set(t.id, eventFor(t));
    }
    for (const id of Object.keys(c.events)) {
      if (want.has(id)) continue;
      await remove(eventId(id));
      delete c.events[id];
      changed = true;
    }
    for (const [id, ev] of want) {
      const h = hashOf(ev);
      if (c.events[id] === h) continue;
      await upsert(ev);
      c.events[id] = h;
      changed = true;
    }
    if (c.error) changed = true;
    c.error = null;
    if (!c.lastSync) changed = true;
    c.lastSync = new Date().toISOString();
  } catch (err) {
    const text = err instanceof CalendarError ? err.message
      : err.name === 'TimeoutError' ? 'Google Kalender antwortet gerade nicht.' : `Google Kalender: ${String(err.message).slice(0, 120)}`;
    if (c.error !== text) { c.error = text; changed = true; console.error('Kalender:', text); }
  } finally {
    running = false;
  }
  if (changed) { selfSave = true; try { save(); } finally { selfSave = false; } }
  if (again) { again = false; setTimeout(() => syncCalendar().catch(() => {}), 1_000).unref?.(); }
  return calendarStatus();
}

let timer = null;
let soon = null;

export function startCalendarSync() {
  if (timer || !ACCOUNT || !CALENDAR_ID) return;
  timer = setInterval(() => { syncCalendar().catch(() => {}); }, INTERVAL);
  timer.unref?.();
  setTimeout(() => syncCalendar().catch(() => {}), 5_000).unref?.();
  // Nach jeder gespeicherten Änderung kurz warten, dann abgleichen.
  onSave(() => {
    if (selfSave) return; // der Abgleich hat selbst gespeichert
    clearTimeout(soon);
    soon = setTimeout(() => syncCalendar().catch(() => {}), 2_000);
    soon.unref?.();
  });
}
