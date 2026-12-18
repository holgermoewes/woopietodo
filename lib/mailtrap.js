// Mailtrap: Empfangsadresse für weitergeleitete Mails.
// Mit MAILTRAP_API_TOKEN richtet die App beim Start alles selbst ein:
// Ordner „WoopieTodo“, Postfach „Unterlagen“ und den Webhook zur App.
// Kommt eine Mail an, meldet Mailtrap das per Webhook; die App holt die
// Mail samt Anhängen ab und ordnet sie einer Aufgabe zu.
import crypto from 'node:crypto';
import { simpleParser } from 'mailparser';
import sharp from 'sharp';
import { getDb, save } from './store.js';
import { handleMail, findQr, inspectFile } from './docs.js';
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
    ready: Boolean(TOKEN && s.address && s.inboxId),
    error: s.error || null,
    lastMail: s.lastMail || null,
    lastCheck: s.lastCheck || null,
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
  if (v && Array.isArray(v.messages)) return v.messages;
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
    startPolling();
  } catch (err) {
    s.error = err.message;
    save();
    console.error('Mailtrap-Einrichtung:', err.message);
    setTimeout(ensureMailtrapSetup, 10 * 60 * 1000);
  }
}

/** Prüft die Signatur einer Webhook-Anfrage (verträgt kleine Formatunterschiede). */
export function verifySignature(rawBody, header) {
  const secret = (process.env.MAILTRAP_WEBHOOK_SECRET || '').trim() || settings().signingSecret;
  if (!secret || !header) return false;
  const given = String(header).trim().replace(/^(sha256|v1)=/i, '');
  const keys = [Buffer.from(secret, 'utf8')];
  if (/^[0-9a-f]+$/i.test(secret) && secret.length % 2 === 0) keys.push(Buffer.from(secret, 'hex'));
  for (const key of keys) {
    const mac = crypto.createHmac('sha256', key).update(rawBody).digest();
    for (const candidate of [mac.toString('hex'), mac.toString('base64')]) {
      const a = Buffer.from(candidate);
      const b = Buffer.from(candidate.length === 64 ? given.toLowerCase() : given);
      if (a.length === b.length && crypto.timingSafeEqual(a, b)) return true;
    }
  }
  return false;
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

// Bereits verarbeitete Mails merken, damit Webhook und Abruf nichts doppelt anlegen.
function alreadyDone(id) {
  const s = settings();
  s.processed ||= [];
  return s.processed.includes(String(id));
}
function markDone(id) {
  const s = settings();
  s.processed ||= [];
  s.processed.unshift(String(id));
  s.processed = s.processed.slice(0, 300);
  save();
}
function noteResult(info) {
  settings().lastMail = { at: new Date().toISOString(), ...info };
  save();
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Anhangsliste finden, auch wenn Mailtrap sie anders verpackt. */
function findAttachmentList(msg) {
  for (const k of ['attachments', 'files', 'parts']) if (Array.isArray(msg?.[k]) && msg[k].length) return msg[k];
  // Tiefer suchen: eine Liste von Objekten mit Download-Link oder Dateiname
  const stack = [[msg, 0]];
  while (stack.length) {
    const [v, d] = stack.pop();
    if (!v || typeof v !== 'object' || d > 4) continue;
    if (Array.isArray(v)) {
      if (v.length && v.every((x) => x && typeof x === 'object' && (x.download_url || x.url || x.filename || x.file_name))) return v;
      v.forEach((x) => stack.push([x, d + 1]));
    } else Object.values(v).forEach((x) => stack.push([x, d + 1]));
  }
  return [];
}

/** Link zur Originalmail (.eml), wo auch immer er steht. */
function findRawUrl(msg) {
  if (msg?.raw_message_url) return msg.raw_message_url;
  for (const [k, v] of Object.entries(msg || {})) {
    if (typeof v === 'string' && /^https?:\/\//.test(v) && /raw|eml|source|mime/i.test(k)) return v;
  }
  return null;
}

/**
 * Holt eine Mail. Kommt der Webhook sehr schnell, sind die Anhänge bei Mailtrap
 * manchmal noch nicht fertig: dann kurz warten und nochmal fragen.
 */
async function fetchMessage(inboxId, messageId) {
  let msg = null;
  for (const wait of [0, 5_000, 20_000, 45_000]) {
    if (wait) await sleep(wait);
    msg = unwrap(await api('GET', `/api/inbound/inboxes/${inboxId}/messages/${messageId}`));
    if (msg?.message && typeof msg.message === 'object' && !msg.subject && !msg.text_body) msg = msg.message;
    const bodySize = (msg.html_size || 0) + (msg.text_size || 0);
    const looksLikeMore = msg.size ? msg.size > bodySize + 30_000 : true;
    if (findAttachmentList(msg).length || findRawUrl(msg) || !looksLikeMore) return msg;
    console.log(`Mail ${messageId}: noch keine Anhänge, frage gleich nochmal.`);
  }
  return msg;
}

/** Verarbeitet ein Ereignis „inbound.message_received“ aus dem Webhook. */
export async function processEvent(event) {
  const messageId = event.message_id || event.inbound_message_id || event.id_message || event.message?.id || event.data?.message_id;
  const inboxId = event.inbox_id || event.inbound_inbox_id || event.data?.inbox_id || settings().inboxId;
  if (!messageId) {
    console.warn('Mailtrap-Webhook ohne Nachrichten-ID:', JSON.stringify(event).slice(0, 300));
    return;
  }
  await processMessage(messageId, inboxId, 'webhook');
}

/** Holt eine Mail samt Anhängen von Mailtrap und ordnet sie zu. */
async function processMessage(messageId, inboxId, via) {
  if (alreadyDone(messageId)) return;
  markDone(messageId);
  let msg;
  try {
    msg = await fetchMessage(inboxId, messageId);
  } catch (err) {
    noteResult({ via, subject: null, result: `Fehler beim Abholen: ${err.message.slice(0, 160)}` });
    throw err;
  }
  const subject = String(msg.subject || msg.headers?.subject || msg.headers?.Subject || '(ohne Betreff)');
  const address = senderAddress(msg.from);
  console.log(`Mail empfangen (${via}): „${subject}“ von ${address}`);
  if (ALLOWED.length && !ALLOWED.includes(address)) {
    console.warn(`Mail von ${address} ignoriert (nicht in ALLOWED_SENDERS).`);
    noteResult({ via, subject, from: address, result: `ignoriert: ${address} steht nicht in ALLOWED_SENDERS` });
    return;
  }

  // Die Originalmail holen: Mailtrap listet nicht jeden Teil als Anhang.
  const rawUrl = findRawUrl(msg);
  const attList = findAttachmentList(msg);
  let raw = null;
  if (rawUrl) {
    try { raw = await download(rawUrl); } catch (err) { console.error('Originalmail laden:', err.message); }
  }
  const diag = `Mailtrap: ${attList.length} ${attList.length === 1 ? 'Anhang' : 'Anhänge'}`
    + `${msg.size ? `, Mail ${Math.round(msg.size / 1024)} KB` : ''}`
    + ` · Originalmail ${raw ? `${Math.round(raw.length / 1024)} KB` : rawUrl ? 'nicht ladbar' : 'fehlt'}`
    + ` · Felder: ${Object.keys(msg).join(', ')}`
    + (attList[0] ? ` · Anhang-Felder: ${Object.keys(attList[0]).join(', ')}` : '');
  console.log(diag);
  const collected = await collectAttachments(attList, raw);
  const { details, extraText, innerHtml, parsed } = collected;
  let { files } = collected;
  details.unshift(diag.slice(0, 400));
  // Regel (Holger): Hat die Mail ein PDF, hängt nur das PDF an der Aufgabe.
  // Ohne PDF wird die Mail nach einem QR-Code durchsucht und der QR-Code als Bild angehängt.
  // Bilder aus dem Mailtext (Logos, Produktfotos) ohne QR-Code kommen dann nicht mit.
  const dropInline = (keep, why) => {
    const before = files.length;
    files = files.filter((f) => keep(f) || !f.inline);
    if (files.length < before) details.push(`${before - files.length} ${before - files.length === 1 ? 'Bild' : 'Bilder'} aus dem Mailtext nicht angehängt (${why})`);
  };
  if (files.some((f) => f.mime === 'application/pdf')) {
    dropInline((f) => f.mime === 'application/pdf', 'PDF vorhanden');
  } else {
    if (!files.some((f) => f.qr)) {
      const remote = await qrFromMailImages([msg.html_body || parsed?.html, ...innerHtml]);
      files.push(...remote.files);
      details.push(...remote.details);
    }
    if (files.some((f) => f.qr)) dropInline((f) => f.qr, 'kein QR-Code');
  }
  console.log(`Mail-Anhänge: ${details.length ? details.join(' · ') : 'keine'}`);
  const bodyText = msg.text_body || stripHtml(msg.html_body || '') || parsed?.text || stripHtml(parsed?.html || '');

  try {
    const r = await handleMail({
      user: userFor(address),
      from: typeof msg.from === 'object' ? (msg.from.name || address) : String(msg.from || address),
      subject,
      text: [bodyText, extraText].filter(Boolean).join('\n\n'),
      files,
      details,
    });
    const what = r.created ? `neu angelegt: „${r.task.title}“` : `zugeordnet zu „${r.task.title}“`;
    const used = files.length ? ` · ${files.length} ${files.length === 1 ? 'Anhang' : 'Anhänge'} gelesen` : ' · keine lesbaren Anhänge';
    noteResult({ via, subject, from: address, result: `${what}${used}${r.aiError ? ` · ohne KI: ${r.aiError}` : ''}` });
  } catch (err) {
    noteResult({ via, subject, from: address, result: `Fehler: ${err.message.slice(0, 160)}` });
    throw err;
  }
}

/** Sicherheitsnetz: schaut selbst ins Postfach, falls ein Webhook ausbleibt. */
export async function checkInbox() {
  const s = settings();
  if (!TOKEN || !s.inboxId) return { checked: false };
  const list = asList(await api('GET', `/api/inbound/inboxes/${s.inboxId}/messages`));
  const msgs = Array.isArray(list) && list.length ? list : asList(unwrap(list)?.messages || []);
  const weekAgo = Date.now() - 7 * 24 * 60 * 60 * 1000;
  let fresh = 0;
  for (const m of msgs) {
    const id = m.id || m.message_id;
    if (!id || alreadyDone(id)) continue;
    const when = Date.parse(m.received_at || m.created_at || '') || Date.now();
    if (when < weekAgo) { markDone(id); continue; }
    fresh += 1;
    try { await processMessage(id, s.inboxId, 'abruf'); } catch (err) { console.error('Mail abrufen:', err.message); }
  }
  s.lastCheck = new Date().toISOString();
  save();
  return { checked: true, fresh };
}

let pollTimer = null;
function startPolling() {
  if (pollTimer) return;
  const run = () => checkInbox().catch((err) => console.error('Postfach prüfen:', err.message));
  setTimeout(run, 5_000);
  pollTimer = setInterval(run, 2 * 60 * 1000);
}

// ---------- Anhänge ----------

const BY_EXT = { pdf: 'application/pdf', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif', heic: 'image/heic', heif: 'image/heif', eml: 'message/rfc822' };

/** Dateityp aus Angabe, Dateiname und notfalls den ersten Bytes. */
function guessMime(contentType, filename, buffer) {
  const given = String(contentType || '').split(';')[0].trim().toLowerCase();
  if (given === 'application/pdf' || given.startsWith('image/') || given === 'message/rfc822') return given;
  const ext = String(filename || '').toLowerCase().match(/\.([a-z0-9]+)$/)?.[1];
  if (ext && BY_EXT[ext]) return BY_EXT[ext];
  if (buffer?.length > 8) {
    if (buffer.subarray(0, 4).toString('latin1') === '%PDF') return 'application/pdf';
    if (buffer[0] === 0x89 && buffer.subarray(1, 4).toString('latin1') === 'PNG') return 'image/png';
    if (buffer[0] === 0xff && buffer[1] === 0xd8) return 'image/jpeg';
  }
  return given || 'application/octet-stream';
}

const wanted = (mime) => mime === 'application/pdf' || mime.startsWith('image/');

/** Kleine Bildchen (Logos, Signaturen) überspringen, echte Dokumente behalten. */
function tooSmall(mime, size, inline) {
  if (!mime.startsWith('image/')) return false;
  return size < (inline ? 15_000 : 4_000);
}

/**
 * Sammelt die Anhänge einer Mail.
 * Am zuverlässigsten ist die Originalmail (raw): Dort steckt jeder Teil drin,
 * auch PDFs, die Apple Mail beim Weiterleiten „inline“ einbettet.
 * Ohne Originalmail nehmen wir die Anhangsliste von Mailtrap.
 * Als Anhang weitergeleitete Mails (.eml) werden geöffnet und deren Anhänge mitgenommen.
 */
async function collectAttachments(list, raw) {
  const files = [];
  const details = [];
  const extraText = [];
  const innerHtml = [];
  const seen = new Set();
  let smallChecked = 0;
  let smallSkipped = 0;
  const add = async (buffer, mime, name, inline) => {
    if (!wanted(mime)) { details.push(`${name} übersprungen (Dateityp)`); return; }
    if (buffer.length > 15_000_000) { details.push(`${name} übersprungen (zu groß)`); return; }
    const hash = crypto.createHash('sha1').update(buffer).digest('hex');
    if (seen.has(hash)) return; // dieselbe Datei doppelt (z. B. Original und Weiterleitung)
    seen.add(hash);
    if (tooSmall(mime, buffer.length, inline)) {
      // Kleine Bilder sind meist Logos – aber ein QR-Code ist oft genauso klein.
      const qr = smallChecked++ < 30 ? await findQr(buffer) : null;
      if (!qr) { smallSkipped += 1; return; }
      const img = (await storableImage(buffer, mime)) || { buffer, mime };
      files.push({ ...img, name: img.mime !== mime ? name.replace(/\.[a-z0-9]+$/i, '') + '.png' : name, qr, inline });
      details.push(`${name}: QR-Code erkannt`);
      return;
    }
    if (mime === 'application/pdf') {
      const { qr, previewFile } = await inspectFile(buffer, mime);
      files.push({ buffer, mime, name, qr, previewFile, inline });
      details.push(qr ? `${name} gelesen · QR-Code erkannt` : `${name} gelesen`);
      return;
    }
    const qr = await findQr(buffer);
    const img = mime.startsWith('image/') && !mime.startsWith('image/hei') ? await storableImage(buffer, mime) : { buffer, mime };
    if (!img) { details.push(`${name} übersprungen (Bild nicht lesbar)`); return; }
    files.push({ ...img, name: img.mime !== mime ? name.replace(/\.[a-z0-9]+$/i, '') + '.png' : name, qr, inline });
    details.push(qr ? `${name}: QR-Code erkannt` : `${name} gelesen`);
  };
  const finish = (p) => {
    if (smallSkipped) details.push(`${smallSkipped} kleine ${smallSkipped === 1 ? 'Bild' : 'Bilder'} ohne QR-Code übersprungen`);
    return { files, details, extraText: extraText.join('\n\n'), innerHtml, parsed: p };
  };

  // Teile einer geparsten Mail durchgehen; weitergeleitete Mails darin ebenfalls.
  const addParsed = async (parsed, depth) => {
    for (const ia of parsed.attachments || []) {
      const iname = ia.filename || (String(ia.contentType).startsWith('image/') ? 'Bild' : 'anhang');
      const imime = guessMime(ia.contentType, ia.filename, ia.content);
      if (imime === 'message/rfc822' && depth < 3) {
        await openEml(ia.content, iname, depth + 1);
        continue;
      }
      await add(ia.content, imime, iname, ia.contentDisposition === 'inline' || Boolean(ia.related));
    }
  };
  const openEml = async (buffer, name, depth) => {
    try {
      const inner = await simpleParser(buffer);
      if (inner.html) innerHtml.push(inner.html);
      extraText.push(`--- Weitergeleitete Mail: „${inner.subject || ''}“ von ${inner.from?.text || ''} ---\n${(inner.text || stripHtml(inner.html || '')).slice(0, 4000)}`);
      await addParsed(inner, depth);
      details.push(`${name} geöffnet`);
    } catch {
      details.push(`${name} nicht lesbar`);
    }
  };

  if (raw) {
    let parsed = null;
    try { parsed = await simpleParser(raw); } catch (err) { console.error('Originalmail lesen:', err.message); }
    if (parsed) {
      await addParsed(parsed, 0);
      if (!parsed.attachments?.length) details.push('Originalmail ohne Anhänge');
      return finish(parsed);
    }
    details.push('Originalmail nicht lesbar, nehme die Anhangsliste');
  }

  for (const a of list) {
    const name = a.filename || a.file_name || a.name || 'anhang';
    const inline = String(a.content_disposition || a.disposition || '').toLowerCase() === 'inline';
    const url = a.download_url || a.url || a.download_path || null;
    let mime = guessMime(a.content_type || a.mime_type || a.type, name);
    // Bekannt unpassend und kein Ausweichen über die Bytes nötig: gar nicht erst laden.
    if (!wanted(mime) && mime !== 'message/rfc822' && mime !== 'application/octet-stream') {
      details.push(`${name} übersprungen (Dateityp)`);
      continue;
    }
    if (!url) { details.push(`${name}: kein Download-Link`); continue; }
    let buffer;
    try {
      buffer = await download(url);
    } catch (err) {
      console.error(`Anhang ${name}:`, err.message);
      details.push(`${name} nicht ladbar`);
      continue;
    }
    mime = guessMime(mime === 'application/octet-stream' ? '' : mime, name, buffer);
    if (mime === 'message/rfc822') { await openEml(buffer, name, 1); continue; }
    await add(buffer, mime, name, inline);
  }
  return finish(null);
}

async function download(url, limit = 40_000_000) {
  const res = await fetch(url, { signal: AbortSignal.timeout(60_000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const buffer = Buffer.from(await res.arrayBuffer());
  if (buffer.length > limit) throw new Error('zu groß');
  return buffer;
}

// ---------- Bilder aus dem Mailtext ----------
// Viele Händler zeigen den QR-Code als Bild im Mailtext: entweder aus dem Internet
// nachgeladen, als Hintergrundbild oder direkt in der Mail eingebettet („data:“).
// Diese Bilder holen wir und suchen darin. Jeder Fehlschlag wird gezählt,
// damit die Diagnose-Zeile sagt, woran es lag.

const MAX_REMOTE = 25;
const REMOTE_BUDGET_MS = 45_000;
// Manche Bild-Server lehnen Abrufe ab, die nicht nach Browser aussehen.
const BROWSER_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';

function safeImageUrl(raw) {
  let u;
  try { u = new URL(String(raw).replace(/&amp;/g, '&').trim()); } catch { return null; }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
  const host = u.hostname.toLowerCase();
  // Nur echte Internet-Adressen, nichts aus dem eigenen Netz.
  if (!host.includes('.') || host === 'localhost' || host.endsWith('.local') || host.endsWith('.internal')) return null;
  if (/^[\d.]+$/.test(host) || host.includes(':') || host.startsWith('[')) return null;
  return u.toString();
}

const QR_HINT = /qr|barcode|bar-code|ticket|scan|code|pass|return|retour|label|voucher|gutschein/i;

/**
 * Alle Bilder im HTML einer Mail: <img src/srcset>, background="…", CSS-Hintergründe,
 * eingebettete data:-Bilder. Bilder, die nach QR-Code aussehen, kommen zuerst.
 */
export function mailImageSources(htmls) {
  const found = [];
  const seen = new Set();
  const stats = { tiny: 0, unusable: 0 };
  const push = (raw, context, w, h) => {
    const value = String(raw || '').trim();
    if (!value || value.startsWith('cid:')) return;
    if ((w && w < 40) || (h && h < 40)) { stats.tiny += 1; return; } // Zählpixel, Symbole
    let src;
    if (/^data:image\//i.test(value)) {
      const m = value.match(/^data:(image\/[a-z0-9.+-]+)(;[^,]*)?,(.*)$/is);
      if (!m) { stats.unusable += 1; return; }
      const base64 = /;base64/i.test(m[2] || '');
      let buffer;
      try { buffer = base64 ? Buffer.from(m[3].replace(/\s+/g, ''), 'base64') : Buffer.from(decodeURIComponent(m[3])); } catch { stats.unusable += 1; return; }
      if (buffer.length < 100) { stats.tiny += 1; return; }
      const key = crypto.createHash('sha1').update(buffer).digest('hex');
      if (seen.has(key)) return;
      seen.add(key);
      src = { kind: 'data', buffer, mime: m[1].toLowerCase() };
    } else {
      const url = safeImageUrl(value);
      if (!url) { stats.unusable += 1; return; }
      if (seen.has(url)) return;
      seen.add(url);
      src = { kind: 'url', url };
    }
    src.hint = QR_HINT.test(context);
    found.push(src);
  };
  const attr = (tag, name) => {
    const m = tag.match(new RegExp(`\\s${name}\\s*=\\s*("([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i'));
    return m ? (m[2] ?? m[3] ?? m[4]) : null;
  };
  for (const html of htmls) {
    const text = String(html || '');
    for (const m of text.matchAll(/<img\b[^>]*>/gi)) {
      const tag = m[0];
      const w = Number(attr(tag, 'width')?.match(/^\d+/)?.[0] || 0);
      const h = Number(attr(tag, 'height')?.match(/^\d+/)?.[0] || 0);
      const src = attr(tag, 'src') || attr(tag, 'data-src');
      if (src) push(src, tag.slice(0, 600), w, h);
      const srcset = attr(tag, 'srcset');
      if (srcset) for (const part of srcset.split(',')) push(part.trim().split(/\s+/)[0], tag.slice(0, 600), w, h);
    }
    for (const m of text.matchAll(/<(?:td|table|div|th|body)\b[^>]*\sbackground\s*=\s*["']([^"']+)["'][^>]*>/gi)) push(m[1], m[0], 0, 0);
    for (const m of text.matchAll(/background(?:-image)?\s*:[^;"'<>]*?url\(\s*(?:&quot;|["'])?([^"')&]+(?:&amp;[^"')&]+)*)/gi)) push(m[1], m[0], 0, 0);
  }
  // Stabil sortieren: Hinweis auf QR-Code zuerst, sonst Reihenfolge in der Mail.
  const ordered = [...found.filter((f) => f.hint), ...found.filter((f) => !f.hint)];
  return { sources: ordered, stats };
}

async function fetchImage(url) {
  const res = await fetch(url, {
    signal: AbortSignal.timeout(10_000),
    headers: { 'User-Agent': BROWSER_UA, Accept: 'image/avif,image/webp,image/png,image/svg+xml,image/*;q=0.8,*/*;q=0.5', 'Accept-Language': 'de-DE,de;q=0.9' },
  });
  if (!res.ok) return { fail: `HTTP ${res.status}`, host: new URL(url).hostname };
  if (res.url && !safeImageUrl(res.url)) return { fail: 'umgeleitet', host: new URL(url).hostname };
  const type = String(res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
  // „application/octet-stream“ und Ähnliches kommt bei Bildern oft vor: die Bytes entscheiden.
  if (type.startsWith('text/') || type.includes('json') || type.includes('html')) return { fail: `kein Bild (${type})`, host: new URL(url).hostname };
  const len = Number(res.headers.get('content-length') || 0);
  if (len > 8_000_000) return { fail: 'zu groß', host: new URL(url).hostname };
  const buffer = Buffer.from(await res.arrayBuffer());
  if (buffer.length > 8_000_000) return { fail: 'zu groß', host: new URL(url).hostname };
  if (buffer.length < 100) return { fail: 'leer', host: new URL(url).hostname };
  return { buffer, type };
}

const PLAIN_IMAGES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);

/** SVG, AVIF & Co. als PNG speichern: SVG aus fremden Mails könnte Skripte enthalten. */
async function storableImage(buffer, mime) {
  if (PLAIN_IMAGES.has(mime)) return { buffer, mime };
  try {
    const png = await sharp(buffer, { failOn: 'none' }).flatten({ background: '#FFFFFF' }).png().toBuffer();
    return { buffer: png, mime: 'image/png' };
  } catch {
    return null;
  }
}

async function imageMime(buffer, given) {
  try {
    const { format } = await sharp(buffer, { failOn: 'none' }).metadata();
    const map = { jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif', svg: 'image/svg+xml', avif: 'image/avif', heif: 'image/heif', tiff: 'image/tiff' };
    if (map[format]) return map[format];
  } catch { /* unbekannt */ }
  return given && given.startsWith('image/') ? given : null;
}

/** Holt die Bilder aus dem Mailtext und behält die mit QR-Code. */
export async function qrFromMailImages(htmls) {
  const { sources, stats } = mailImageSources(htmls);
  const files = [];
  const fails = {};
  const failHosts = new Set();
  let loaded = 0;
  let embedded = 0;
  let notImage = 0;
  const started = Date.now();
  const list = sources.slice(0, MAX_REMOTE);
  const check = async (src) => {
    let buffer;
    let type = '';
    if (src.kind === 'data') {
      buffer = src.buffer; type = src.mime; embedded += 1;
    } else {
      try {
        const r = await fetchImage(src.url);
        if (r.fail) { fails[r.fail] = (fails[r.fail] || 0) + 1; failHosts.add(r.host); return; }
        ({ buffer, type } = r);
      } catch (err) {
        const why = err.name === 'TimeoutError' ? 'Zeitüberschreitung' : 'nicht erreichbar';
        fails[why] = (fails[why] || 0) + 1;
        try { failHosts.add(new URL(src.url).hostname); } catch { /* egal */ }
        return;
      }
      loaded += 1;
    }
    const mime = await imageMime(buffer, type);
    if (!mime) { notImage += 1; return; }
    const qr = await findQr(buffer);
    if (!qr) return;
    const img = await storableImage(buffer, mime);
    if (img) files.push({ ...img, qr, order: list.indexOf(src) });
  };
  // In kleinen Gruppen parallel laden, mit Zeitlimit für alles zusammen.
  for (let i = 0; i < list.length && files.length < 2; i += 5) {
    if (Date.now() - started > REMOTE_BUDGET_MS) { fails['Zeitlimit'] = (fails['Zeitlimit'] || 0) + (list.length - i); break; }
    await Promise.all(list.slice(i, i + 5).map(check));
  }
  files.sort((a, b) => a.order - b.order);
  const out = files.slice(0, 2).map((f, i) => {
    const ext = f.mime === 'image/jpeg' ? 'jpg' : f.mime.split('/')[1];
    return { buffer: f.buffer, mime: f.mime, qr: f.qr, inline: false, name: `QR-Code aus der Mail${i ? ` ${i + 1}` : ''}.${ext}` };
  });

  // Diagnose: was gefunden, was geladen, woran es scheiterte.
  const parts = [];
  const total = sources.length;
  if (!total) parts.push('keine Bilder im Mailtext gefunden');
  else {
    parts.push(`${total} ${total === 1 ? 'Bild' : 'Bilder'} im Mailtext${sources.length > MAX_REMOTE ? `, ${MAX_REMOTE} geprüft` : ''}`);
    if (loaded) parts.push(`${loaded} geladen`);
    if (embedded) parts.push(`${embedded} eingebettet`);
    for (const [why, n] of Object.entries(fails)) parts.push(`${n}× ${why}`);
    if (failHosts.size) parts.push(`von ${[...failHosts].slice(0, 3).join(', ')}`);
    if (notImage) parts.push(`${notImage}× kein lesbares Bild`);
  }
  if (stats.tiny) parts.push(`${stats.tiny} Mini-Bilder übersprungen`);
  if (stats.unusable) parts.push(`${stats.unusable} unbrauchbare Adressen`);
  parts.push(out.length ? 'QR-Code erkannt' : 'kein QR-Code');
  return { files: out, details: [`Bilder: ${parts.join(', ')}`] };
}

function stripHtml(html) {
  return String(html)
    .replace(/<style[\s\S]*?<\/style>|<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<br\s*\/?>|<\/p>|<\/div>|<\/tr>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/[ \t]+/g, ' ').replace(/\n\s*\n+/g, '\n').trim();
}
