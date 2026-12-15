// Abgleich mit der „Einkaufsliste“ in Google Keep.
// Was dort (z. B. per „Hey Google“) landet, holen wir in die Einkaufsliste
// und haken es in Keep ab.
//
// Google hat keine offizielle Keep-Schnittstelle für private Konten. Wir melden
// uns daher an wie die Keep-App auf Android (wie gkeepapi / superkeep-mcp).
// Dafür ein eigenes Hilfskonto nehmen, mit dem nur die Einkaufsliste geteilt ist.
import https from 'node:https';
import http from 'node:http';
import crypto from 'node:crypto';
import { getDb, save } from './store.js';
import { addItems, parseProduct } from './shop.js';

// Die beiden Adressen lassen sich nur für Tests umstellen.
const AUTH_URL = process.env.KEEP_AUTH_URL || 'https://android.clients.google.com/auth';
const CHANGES_URL = process.env.KEEP_CHANGES_URL || 'https://www.googleapis.com/notes/v1/changes';
const KEEP_APP = 'com.google.android.keep';
const CLIENT_SIG = '38918a453d07199354f8b19af05ec6562ced5788';
const SCOPES = 'oauth2:https://www.googleapis.com/auth/memento https://www.googleapis.com/auth/reminders';
const DEVICE = { device_country: 'de', operatorCountry: 'de', lang: 'de', sdk_version: 17, google_play_services_version: 240913000 };
const CAPS = ['NC', 'PI', 'LB', 'AN', 'SH', 'DR', 'TR', 'IN', 'SNB', 'MI', 'CO'];
const INTERVAL = 60_000;
const LIST_TITLE = (process.env.KEEP_LIST_TITLE || '').trim();

const cfg = () => (getDb().settings.keep ||= {});

let accessToken = null;
let accessUntil = 0;
let running = null;
let timer = null;

// ---------- Anmeldung ----------

function parseFields(text) {
  const out = {};
  for (const line of String(text).split('\n')) {
    if (!line) continue;
    const i = line.indexOf('=');
    out[i === -1 ? line : line.slice(0, i)] = i === -1 ? '' : line.slice(i + 1);
  }
  return out;
}

// Google lehnt hier Verbindungen mit ALPN ab, daher node:https statt fetch.
function postAuth(form) {
  const body = new URLSearchParams(Object.entries(form).map(([k, v]) => [k, String(v)])).toString();
  return new Promise((resolve, reject) => {
    const req = (AUTH_URL.startsWith('http:') ? http : https).request(AUTH_URL, {
      method: 'POST',
      agent: false,
      timeout: 30_000,
      headers: {
        'Accept-Encoding': 'identity',
        'Content-Type': 'application/x-www-form-urlencoded',
        'User-Agent': 'GoogleAuth/1.4',
        'Content-Length': Buffer.byteLength(body),
      },
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode || 0, fields: parseFields(Buffer.concat(chunks).toString('utf8')) }));
      res.on('error', reject);
    });
    req.on('timeout', () => req.destroy(new Error('Google antwortet nicht')));
    req.on('error', reject);
    req.end(body);
  });
}

function explain(fields) {
  switch (fields.Error) {
    case 'BadAuthentication': return 'Google hat die Anmeldung abgelehnt. Der Cookie war schon benutzt, abgelaufen oder das Passwort wurde geändert.';
    case 'NeedsBrowser': return 'Google verlangt eine neue Anmeldung im Browser.';
    case 'ServiceDisabled': return 'Google Keep ist für dieses Konto abgeschaltet.';
    default: return `Google meldet: ${fields.Error || 'unbekannter Fehler'}${fields.ErrorDetail ? ` (${fields.ErrorDetail})` : ''}`;
  }
}

async function getAccessToken() {
  if (accessToken && Date.now() < accessUntil - 60_000) return accessToken;
  const c = cfg();
  const res = await postAuth({
    accountType: 'HOSTED_OR_GOOGLE', Email: c.email, has_permission: 1, EncryptedPasswd: c.masterToken,
    service: SCOPES, source: 'android', androidId: c.androidId, app: KEEP_APP, client_sig: CLIENT_SIG, ...DEVICE,
  });
  if (!res.fields.Auth) {
    const err = new Error(explain(res.fields));
    err.auth = true;
    throw err;
  }
  accessToken = res.fields.Auth;
  const exp = Number(res.fields.Expiry);
  accessUntil = Number.isFinite(exp) && exp > 0 ? exp * 1000 : Date.now() + 3600_000;
  return accessToken;
}

/** Einmal-Cookie (oauth2_4/…) gegen einen dauerhaften Schlüssel tauschen. */
export async function connectKeep(email, cookie) {
  email = String(email || '').trim().toLowerCase();
  cookie = String(cookie || '').trim().replace(/^oauth_token=/, '');
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new Error('Bitte die E-Mail-Adresse des Hilfskontos eintragen.');
  if (!cookie.startsWith('oauth2_4/')) throw new Error('Das ist nicht der richtige Cookie. Er heißt oauth_token und sein Wert beginnt mit oauth2_4/.');
  const androidId = crypto.randomBytes(8).toString('hex');
  const res = await postAuth({
    accountType: 'HOSTED_OR_GOOGLE', Email: email, has_permission: 1, add_account: 1, ACCESS_TOKEN: 1,
    Token: cookie, service: 'ac2dm', source: 'android', androidId, ...DEVICE,
    client_sig: CLIENT_SIG, callerSig: CLIENT_SIG, droidguard_results: 'dummy123',
  });
  if (!res.fields.Token) throw new Error(explain(res.fields));
  const c = cfg();
  Object.assign(c, {
    email, masterToken: res.fields.Token, androidId, connectedAt: new Date().toISOString(),
    lastError: null, lastSync: null, imported: {}, lastImported: [], lists: [],
  });
  accessToken = null;
  save();
  startKeepSync();
  await syncKeep().catch(() => {});
  return keepStatus();
}

export function disconnectKeep() {
  getDb().settings.keep = {};
  accessToken = null;
  save();
  if (timer) { clearInterval(timer); timer = null; }
  return keepStatus();
}

// ---------- Abgleich ----------

const keepTime = (d = new Date()) => d.toISOString().replace(/\.(\d{3})Z$/, '.$1000Z');
const isSet = (ts) => typeof ts === 'string' && ts.length > 0 && !ts.startsWith('1970-01-01');
const sessionId = `s--${Date.now()}--${crypto.randomInt(1_000_000_000, 9_999_999_999)}`;

async function changes(targetVersion, nodes = []) {
  const body = {
    nodes,
    clientTimestamp: keepTime(),
    requestHeader: {
      clientSessionId: sessionId,
      clientPlatform: 'ANDROID',
      clientVersion: { major: '9', minor: '9', build: '9', revision: '9' },
      capabilities: CAPS.map((type) => ({ type })),
    },
  };
  if (targetVersion) body.targetVersion = targetVersion;
  for (let attempt = 0; ; attempt += 1) {
    const token = await getAccessToken();
    const res = await fetch(CHANGES_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `OAuth ${token}` },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(30_000),
    });
    if (res.status === 401 && attempt === 0) { accessToken = null; continue; }
    if (!res.ok) throw new Error(`Keep antwortet mit HTTP ${res.status}`);
    const json = await res.json();
    if (json.error) throw new Error(`Keep meldet: ${json.error.message || json.error.status || 'Fehler'}`);
    return json;
  }
}

/** Alle Notizen des Hilfskontos holen (es enthält nur die geteilte Liste, also wenig). */
async function fullSync() {
  const nodes = new Map();
  let version;
  for (let page = 0; page < 50; page += 1) {
    const res = await changes(version);
    for (const n of res.nodes || []) nodes.set(n.id, n);
    const next = res.toVersion || version;
    if (!res.truncated || next === version) return { nodes, version: next };
    version = next;
  }
  throw new Error('Keep liefert zu viele Seiten');
}

const alive = (n) => !isSet(n.timestamps?.deleted) && !isSet(n.timestamps?.trashed);

function pickLists(nodes) {
  const lists = [...nodes.values()].filter((n) => n.type === 'LIST' && n.parentId === 'root' && alive(n));
  const want = (n) => {
    const t = String(n.title || '').trim().toLowerCase();
    return LIST_TITLE ? t === LIST_TITLE.toLowerCase() : /^(einkaufsliste|einkauf|einkaufen|shopping list|shopping)$/.test(t);
  };
  return { all: lists, chosen: lists.filter(want) };
}

/** Ein Durchgang: neue Einträge übernehmen und in Keep abhaken. */
export function syncKeep() {
  if (running) return running;
  running = (async () => {
    const c = cfg();
    if (!c.masterToken) return keepStatus();
    try {
      const { nodes, version } = await fullSync();
      const { all, chosen } = pickLists(nodes);
      c.lists = all.map((n) => String(n.title || '(ohne Titel)')).slice(0, 12);
      if (!chosen.length) {
        c.lastError = all.length
          ? `Keine Liste namens „${LIST_TITLE || 'Einkaufsliste'}“ gefunden. Sichtbar: ${c.lists.join(', ')}`
          : 'Das Hilfskonto sieht noch keine Liste. Ist die Einkaufsliste in Keep mit ihm geteilt?';
        c.lastSync = new Date().toISOString();
        save();
        return keepStatus();
      }
      const listIds = new Set(chosen.map((n) => n.id));
      const open = [...nodes.values()].filter((n) => n.type === 'LIST_ITEM' && listIds.has(n.parentId)
        && !n.checked && alive(n) && String(n.text || '').trim());
      // Gemerkt wird je Eintrag, wann wir ihn übernommen haben. Hakt jemand in Keep
      // einen Eintrag später wieder auf (neu gebraucht), ist er danach geändert: wieder neu.
      if (!c.imported || Array.isArray(c.imported)) c.imported = {};
      const seenAt = (n) => c.imported[n.id];
      const fresh = open.filter((n) => !seenAt(n) || Date.parse(n.timestamps?.updated || 0) > Date.parse(seenAt(n)) + 5_000);
      const retry = open.filter((n) => seenAt(n) && !fresh.includes(n));
      if (fresh.length) {
        const products = fresh.map((n) => parseProduct(String(n.text).replace(/\s+/g, ' ').trim())).filter((p) => p.name);
        const { added, merged } = addItems(products, { user: 'Google Home' });
        const stamp = new Date(Date.now() + 2_000).toISOString();
        for (const n of fresh) c.imported[n.id] = stamp;
        const ids = Object.keys(c.imported);
        if (ids.length > 500) for (const id of ids.slice(0, ids.length - 500)) delete c.imported[id];
        c.lastImported = [...added, ...merged].map((p) => p.name).slice(0, 12);
        c.lastImportAt = new Date().toISOString();
        c.importedCount = (c.importedCount || 0) + fresh.length;
        save(); // erst merken, dann abhaken: so geht nichts verloren und nichts kommt doppelt
        console.log(`Keep: ${fresh.length} übernommen (${c.lastImported.join(', ')})`);
      }
      // Alles Übernommene in Keep abhaken (auch Reste aus einem früheren, abgebrochenen Durchgang).
      const toCheck = [...fresh, ...retry];
      if (toCheck.length) {
        const now = keepTime();
        const patches = toCheck.map((n) => {
          const copy = structuredClone(n);
          delete copy.shareRequests;
          copy.checked = true;
          copy.timestamps = { ...n.timestamps, updated: now };
          return copy;
        });
        await changes(version, patches);
      }
      c.lastError = null;
      c.lastSync = new Date().toISOString();
      save();
    } catch (err) {
      console.error('Keep-Abgleich:', err.message);
      c.lastError = err.message.slice(0, 300);
      c.lastSync = new Date().toISOString();
      save();
    }
    return keepStatus();
  })().finally(() => { running = null; });
  return running;
}

export function keepStatus() {
  const c = getDb().settings.keep || {};
  return {
    connected: Boolean(c.masterToken),
    email: c.email || null,
    connectedAt: c.connectedAt || null,
    lastSync: c.lastSync || null,
    lastError: c.lastError || null,
    lastImported: c.lastImported || [],
    lastImportAt: c.lastImportAt || null,
    importedCount: c.importedCount || 0,
    lists: c.lists || [],
    listTitle: LIST_TITLE || 'Einkaufsliste',
  };
}

export function startKeepSync() {
  if (timer || !cfg().masterToken) return;
  timer = setInterval(() => { syncKeep().catch(() => {}); }, INTERVAL);
  timer.unref?.();
  setTimeout(() => syncKeep().catch(() => {}), 5_000).unref?.();
}
