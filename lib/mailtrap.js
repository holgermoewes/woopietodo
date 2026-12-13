// Mailtrap: Empfangsadresse für weitergeleitete Mails.
// Mit MAILTRAP_API_TOKEN richtet die App beim Start alles selbst ein:
// Ordner „WoopieTodo“, Postfach „Unterlagen“ und den Webhook zur App.
// Kommt eine Mail an, meldet Mailtrap das per Webhook; die App holt die
// Mail samt Anhängen ab und ordnet sie einer Aufgabe zu.
import crypto from 'node:crypto';
import { getDb, save } from './store.js';
import { handleMail } from './docs.js';
import { USERS } from './auth.js';
import { readKey } from './keys.js';

const TOKEN = readKey('MAILTRAP_API_TOKEN');
// Konten in der EU-Region nutzen eu.mailtrap.io, alle anderen mailtrap.io.
// Ohne Angabe probiert die App beides und merkt sich, was funktioniert.
const REGION = String(process.env.MAILTRAP_REGION || '').trim().toLowerCase();
const BASES = process.env.MAILTRAP_API_BASE
  ? [process.env.MAILTRAP_API_BASE.replace(/\/$/, '')]
  : REGION === 'eu' ? ['https://eu.mailtrap.io']
    : REGION === 'global' ? ['https://mailtrap.io']
      : ['https://mailtrap.io', 'https://eu.mailtrap.io'];
const PUBLIC_URL = (process.env.PUBLIC_URL || process.env.RENDER_EXTERNAL_URL || '').replace(/\/$/, '');
const FOLDER_NAME = 'WoopieTodo';
const INBOX_NAME = process.env.MAILTRAP_INBOX_NAME || 'WoopieTodo Unterlagen';
export const WEBHOOK_PATH = '/api/inbound/mailtrap';

// Erlaubte Absender: eure eigenen Adressen, kommagetrennt. Leer = alle.
const ALLOWED = (process.env.ALLOWED_SENDERS || '')
  .split(',').map((s) => s.trim().toLowerCase()).filter((s) => s.includes('@'));
// Optional: welche Adresse zu wem gehört, z. B. „holger@gmx.de=Wookie,loreen@icloud.com=Püppi“.
const SENDER_NAMES = Object.fromEntries((process.env.SENDER_NAMES || '')
  .split(',').map((p) => p.split('=').map((s) => s.trim())).filter((p) => p.length === 2 && p[0].includes('@'))
  .map(([mail, name]) => [mail.toLowerCase(), name]));

function settings() {
  const db = getDb();
  db.settings.mailtrap ||= {};
  return db.settings.mailtrap;
}

export function mailStatus() {
  const s = settings();
  return {
    enabled: Boolean(TOKEN),
    address: s.address || null,
    ready: Boolean(TOKEN && s.address && s.webhookId),
    error: s.error || null,
  };
}

// Mailtrap nimmt den Token je nach Endpunkt als „Api-Token“ oder als „Bearer“.
// Wir probieren beides und merken uns, was funktioniert.
let authStyle = 'api-token';
const authHeaders = (style) => (style === 'api-token' ? { 'Api-Token': TOKEN } : { Authorization: `Bearer ${TOKEN}` });

async function api(method, path, body) {
  const s = settings();
  const attempt = async (base, style) => {
    const res = await fetch(`${base}${path}`, {
      method,
      headers: { ...authHeaders(style), 'Content-Type': 'application/json', 'User-Agent': 'WoopieTodo/0.2' },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(30_000),
    });
    return { res, text: await res.text(), base, style };
  };
  // Zuerst die zuletzt erfolgreiche Kombination, dann alle anderen.
  const combos = [];
  const bases = s.apiBase && BASES.includes(s.apiBase) ? [s.apiBase, ...BASES.filter((b) => b !== s.apiBase)] : BASES;
  for (const base of bases) for (const style of [authStyle, authStyle === 'api-token' ? 'bearer' : 'api-token']) combos.push([base, style]);
  let r;
  for (const [base, style] of combos) {
    r = await attempt(base, style);
    if (r.res.status !== 401) break;
  }
  if (r.res.ok && (r.base !== s.apiBase || r.style !== authStyle)) {
    authStyle = r.style;
    s.apiBase = r.base;
    console.log(`Mailtrap: verbunden über ${r.base}`);
  }
  if (!r.res.ok) {
    const hint = r.res.status === 401
      ? ' – Mailtrap lehnt den Token ab (geprüft für mailtrap.io und eu.mailtrap.io). Bitte in Mailtrap unter Settings → API Tokens einen Token mit Account-Admin-Zugriff anlegen und den kompletten Wert bei Render als MAILTRAP_API_TOKEN eintragen.'
      : '';
    throw new Error(`Mailtrap ${method} ${path}: HTTP ${r.res.status} ${r.text.slice(0, 200)}${hint}`);
  }
  return r.text ? JSON.parse(r.text) : null;
}

// Antworten kommen mal direkt, mal in „data“ verpackt.
const unwrap = (j) => (j && typeof j === 'object' && 'data' in j ? j.data : j);
const asList = (j) => {
  const v = unwrap(j);
  if (Array.isArray(v)) return v;
  if (v && Array.isArray(v.items)) return v.items;
  if (v && Array.isArray(v.folders)) return v.folders;
  if (v && Array.isArray(v.inboxes)) return v.inboxes;
  if (v && Array.isArray(v.webhooks)) return v.webhooks;
  return [];
};

/** Beim Start: Ordner, Postfach und Webhook anlegen, falls nötig. */
export async function ensureMailtrapSetup() {
  if (!TOKEN) return;
  const s = settings();
  try {
    if (!PUBLIC_URL) throw new Error('Die öffentliche Adresse der App ist unbekannt (RENDER_EXTERNAL_URL oder PUBLIC_URL fehlt).');

    // 1. Ordner
    if (!s.folderId) {
      const folders = asList(await api('GET', '/api/inbound/folders'));
      let folder = folders.find((f) => f.name === FOLDER_NAME);
      if (!folder) folder = unwrap(await api('POST', '/api/inbound/folders', { name: FOLDER_NAME }));
      s.folderId = folder.id;
      save();
    }

    // 2. Postfach
    if (!s.inboxId) {
      const inboxes = asList(await api('GET', `/api/inbound/folders/${s.folderId}/inboxes`));
      let inbox = inboxes.find((i) => i.name === INBOX_NAME);
      if (!inbox) inbox = unwrap(await api('POST', `/api/inbound/folders/${s.folderId}/inboxes`, { name: INBOX_NAME }));
      s.inboxId = inbox.id;
      s.address = inbox.address;
      save();
    }

    // 3. Webhook zur App
    const url = `${PUBLIC_URL}${WEBHOOK_PATH}`;
    const hooks = asList(await api('GET', '/api/webhooks'));
    const existing = hooks.find((h) => h.url === url && (h.webhook_type || h.type) === 'inbound_receiving');
    const envSecret = (process.env.MAILTRAP_WEBHOOK_SECRET || '').trim();
    const ours = existing && String(existing.id) === String(s.webhookId) && s.signingSecret;
    if (existing && (envSecret || ours)) {
      s.webhookId = existing.id; // vorhanden, und wir kennen den Signatur-Schlüssel
    } else {
      // Den Signatur-Schlüssel gibt Mailtrap nur beim Anlegen heraus,
      // deshalb einen fremden oder alten Webhook ersetzen.
      if (existing) await api('DELETE', `/api/webhooks/${existing.id}`).catch((e) => console.warn(e.message));
      const created = unwrap(await api('POST', '/api/webhooks', {
        webhook: { url, webhook_type: 'inbound_receiving', inbound_inbox_id: s.inboxId },
      }));
      s.webhookId = created.id;
      s.signingSecret = created.signing_secret || null;
      if (!s.signingSecret) throw new Error('Mailtrap hat keinen Signatur-Schlüssel geliefert.');
    }
    s.error = null;
    save();
    console.log(`Mailtrap bereit: Weiterleitungen an ${s.address}`);
  } catch (err) {
    s.error = err.message;
    save();
    console.error('Mailtrap-Einrichtung:', err.message);
    setTimeout(ensureMailtrapSetup, 10 * 60 * 1000);
  }
}

/** Prüft die Signatur einer Webhook-Anfrage. */
export function verifySignature(rawBody, header) {
  const secret = (process.env.MAILTRAP_WEBHOOK_SECRET || '').trim() || settings().signingSecret;
  if (!secret || !header) return false;
  const expected = crypto.createHmac('sha256', secret).update(rawBody).digest('hex');
  const given = String(header).trim().toLowerCase();
  if (given.length !== expected.length) return false;
  return crypto.timingSafeEqual(Buffer.from(given), Buffer.from(expected));
}

function senderAddress(from) {
  if (!from) return '';
  if (typeof from === 'object') return String(from.email || from.address || '').toLowerCase();
  const m = String(from).match(/<([^>]+)>/);
  return (m ? m[1] : String(from)).trim().toLowerCase();
}

function userFor(address) {
  if (SENDER_NAMES[address]) return SENDER_NAMES[address];
  return USERS[0] || 'Mail';
}

const seen = new Set();

/** Verarbeitet ein Ereignis „inbound.message_received“. */
export async function processEvent(event) {
  const messageId = event.message_id || event.inbound_message_id || event.id_message || event.message?.id;
  const inboxId = event.inbox_id || event.inbound_inbox_id || settings().inboxId;
  if (!messageId || seen.has(messageId)) return;
  seen.add(messageId);

  const msg = unwrap(await api('GET', `/api/inbound/inboxes/${inboxId}/messages/${messageId}`));
  const address = senderAddress(msg.from);
  if (ALLOWED.length && !ALLOWED.includes(address)) {
    console.warn(`Mail von ${address} ignoriert (nicht in ALLOWED_SENDERS).`);
    return;
  }

  const files = [];
  for (const a of msg.attachments || []) {
    const mime = String(a.content_type || '').split(';')[0].toLowerCase();
    const isPdf = mime === 'application/pdf';
    const isImage = mime.startsWith('image/');
    if (!isPdf && !isImage) continue;
    if (isImage && (a.size || 0) < 15_000) continue; // Logos und Signaturbildchen überspringen
    if ((a.size || 0) > 15_000_000) continue;
    try {
      const res = await fetch(a.download_url, { signal: AbortSignal.timeout(60_000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      files.push({ buffer: Buffer.from(await res.arrayBuffer()), mime, name: a.filename || 'anhang' });
    } catch (err) {
      console.error(`Anhang ${a.filename}:`, err.message);
    }
  }

  await handleMail({
    user: userFor(address),
    from: typeof msg.from === 'object' ? (msg.from.name || address) : String(msg.from || address),
    subject: String(msg.subject || '(ohne Betreff)'),
    text: msg.text_body || stripHtml(msg.html_body || ''),
    files,
  });
}

function stripHtml(html) {
  return String(html)
    .replace(/<style[\s\S]*?<\/style>|<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<br\s*\/?>|<\/p>|<\/div>|<\/tr>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/[ \t]+/g, ' ').replace(/\n\s*\n+/g, '\n').trim();
}
