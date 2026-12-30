// WoopieTodo – Server
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import QRCode from 'qrcode';
import { getDb, save, newId, AUDIO_DIR, FILES_DIR } from './lib/store.js';
import {
  USERS, checkPassword, setSession, clearSession, readSession,
  tooManyAttempts, noteFailedAttempt,
} from './lib/auth.js';
import { aiStatus, checkClaude, transcribe } from './lib/ai.js';
import { processCapture, resumePending, createTask, retryCapture, createTypedTasks } from './lib/pipeline.js';
import { handleUpload, moveAttachment, removeAttachment, findAttachment, reassignImport, rescanStoredPdfs } from './lib/docs.js';
import { ensureMailtrapSetup, mailStatus, verifySignature, processEvent, checkInbox, WEBHOOK_PATH } from './lib/mailtrap.js';
import { seedIfEmpty } from './lib/seed.js';
import { shopState, addItems, checkItem, undoItem, updateItem, deleteItem, clearGot, findItem, migrateShoppingTasks } from './lib/shop.js';
import { logKeyStatus } from './lib/keys.js';
import { calendarStatus, logCalendarStatus, startCalendarSync, syncCalendar } from './lib/gcal.js';
import { cleanMailText } from './lib/mailtext.js';
import { ask, memoList } from './lib/ask.js';
import { keepStatus, connectKeep, disconnectKeep, syncKeep, startKeepSync } from './lib/keep.js';
import { berlinToday, isIsoDate } from './lib/dates.js';
import { weatherState, startWeatherSync } from './lib/weather.js';
import {
  projectsState, findProject, createProject, renameProject, deleteProject, resetProject,
  addProjectItems, updateProjectItem, deleteProjectItem, handleProjectInput, publicProject,
} from './lib/projects.js';

const PUBLIC = path.join(path.dirname(fileURLToPath(import.meta.url)), 'public');
const PORT = Number(process.env.PORT) || 3000;

const app = express();
app.set('trust proxy', 1);
app.disable('x-powered-by');

app.use((req, res, next) => {
  res.set({
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'same-origin',
    'X-Frame-Options': 'DENY',
  });
  next();
});

app.get('/healthz', (req, res) => res.type('text').send('ok'));

// --- Mail-Eingang von Mailtrap (vor dem JSON-Parser, wegen der Signatur) ---
app.post(WEBHOOK_PATH, express.raw({ type: () => true, limit: '2mb' }), (req, res) => {
  const raw = req.body?.length ? req.body : Buffer.alloc(0);
  const sig = req.get('mailtrap-signature');
  if (!verifySignature(raw, sig)) {
    console.warn(`Mailtrap-Webhook abgelehnt: Signatur ${sig ? 'passt nicht' : 'fehlt'} (${raw.length} Bytes).`);
    return res.status(401).json({ error: 'invalid signature' });
  }
  console.log(`Mailtrap-Webhook empfangen (${raw.length} Bytes).`);
  let payload;
  try { payload = JSON.parse(raw.toString('utf8')); } catch { return res.status(400).end(); }
  res.json({ ok: true });
  const events = Array.isArray(payload.events) ? payload.events : [payload];
  (async () => {
    for (const ev of events) {
      if (ev.event && ev.event !== 'inbound.message_received') continue;
      try { await processEvent(ev); } catch (err) { console.error('Mail verarbeiten:', err.message); }
    }
  })();
});

app.use(express.json({ limit: '100kb' }));

// --- Anmeldung -------------------------------------------------------------

const OPEN_PATHS = new Set([
  '/login', '/login.js', '/style.css', '/icon.svg', '/manifest.webmanifest', '/icons.js',
  '/apple-touch-icon.png', '/icon-192.png', '/icon-512.png',
  '/api/login', '/api/users', WEBHOOK_PATH,
]);

app.get('/api/users', (req, res) => res.json({ users: USERS }));

app.post('/api/login', (req, res) => {
  const ip = req.ip;
  if (tooManyAttempts(ip)) return res.status(429).json({ error: 'Zu viele Versuche. Bitte in 15 Minuten nochmal.' });
  const { user, password } = req.body || {};
  if (!USERS.includes(user) || !checkPassword(password)) {
    noteFailedAttempt(ip);
    return res.status(401).json({ error: 'Name oder Passwort stimmt nicht.' });
  }
  setSession(req, res, user);
  res.json({ ok: true });
});

app.post('/api/logout', (req, res) => {
  clearSession(res);
  res.json({ ok: true });
});

app.get('/login', (req, res) => res.sendFile(path.join(PUBLIC, 'login.html')));

app.use((req, res, next) => {
  if (OPEN_PATHS.has(req.path)) return next();
  const user = readSession(req);
  if (!user) {
    if (req.path.startsWith('/api/')) return res.status(401).json({ error: 'Bitte anmelden.' });
    return res.redirect('/login');
  }
  req.user = user;
  next();
});

// --- Zustand ---------------------------------------------------------------

function publicAttachment(a) {
  return {
    id: a.id, type: a.type, source: a.source, kind: a.kind || null, summary: a.summary || null,
    qr: a.qr || null, name: a.name || null, mime: a.mime || null,
    mailSubject: a.mailSubject || null, mailFrom: a.mailFrom || null, text: a.type === 'mail' ? (cleanMailText(a.text) || null) : (a.text || null),
    addedBy: a.addedBy || null, addedAt: a.addedAt || null, hasFile: Boolean(a.file), hasPreview: Boolean(a.previewFile),
  };
}

function publicTask(t) {
  return {
    id: t.id, title: t.title, createdAt: t.createdAt, createdBy: t.createdBy, due: t.due,
    assignee: t.assignee, note: t.note || '', done: t.done, doneAt: t.doneAt, doneBy: t.doneBy,
    starredAt: t.starredAt || null,
    audioCaptureId: t.audioCaptureId || null, example: Boolean(t.example),
    attachments: (t.attachments || []).map(publicAttachment),
  };
}

function publicCapture(cap) {
  const tasks = getDb().tasks;
  return {
    id: cap.id, user: cap.user, kind: cap.kind, createdAt: cap.createdAt, status: cap.status,
    note: cap.note || null, transcript: cap.transcript || null, hasAudio: Boolean(cap.audioFile),
    canRetry: cap.status === 'error',
    taskTitles: (cap.taskIds || []).map((id) => tasks.find((t) => t.id === id)?.title).filter(Boolean),
    sorted: cap.sorted || null, verbatim: Boolean(cap.verbatim),
  };
}

app.get('/api/state', (req, res) => {
  const db = getDb();
  const weekAgo = Date.now() - 7 * 24 * 60 * 60 * 1000;
  const today = berlinToday();
  const fmt = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Berlin' });
  res.json({
    me: req.user,
    users: USERS,
    today,
    ai: aiStatus(),
    mail: mailStatus(),
    keep: keepStatus(),
    calendar: calendarStatus(),
    doneToday: db.tasks.filter((t) => t.done && t.doneAt && fmt.format(new Date(t.doneAt)) === today).length,
    tasks: db.tasks.filter((t) => !t.done || Date.parse(t.doneAt) > weekAgo).map(publicTask),
    captures: db.captures.slice(-6).reverse().map(publicCapture),
    imports: db.imports.slice(0, 6),
    shop: shopState(),
    memoCount: (db.memos || []).length,
    weather: weatherState(),
    prefs: { sky: db.settings.sky?.[req.user] !== false },
    projects: projectsState(),
    household: String(db.settings.household || ''),
  });
});

// Einstellungen je Person (gelten auf allen Geräten dieser Person)
app.post('/api/prefs', (req, res) => {
  const db = getDb();
  if (typeof req.body?.sky === 'boolean') {
    db.settings.sky ||= {};
    db.settings.sky[req.user] = req.body.sky;
    save();
  }
  res.json({ sky: db.settings.sky?.[req.user] !== false });
});

// Unser Haushalt: wer mitfährt, wie alt die Kinder sind. Gilt für beide, hilft bei Vorschlägen.
app.put('/api/household', (req, res) => {
  const db = getDb();
  db.settings.household = String(req.body?.text || '').trim().slice(0, 1000);
  save();
  res.json({ household: db.settings.household });
});

// --- Eingaben --------------------------------------------------------------

const AUDIO_TYPES = {
  'audio/webm': 'webm', 'audio/mp4': 'mp4', 'audio/mpeg': 'mp3', 'audio/ogg': 'ogg',
  'audio/wav': 'wav', 'audio/x-m4a': 'm4a', 'audio/m4a': 'm4a',
};

app.post('/api/capture/audio', express.raw({ type: () => true, limit: '40mb' }), (req, res) => {
  if (!req.body?.length) return res.status(400).json({ error: 'Die Aufnahme ist leer.' });
  const mime = (req.get('content-type') || 'audio/webm').split(';')[0].trim().toLowerCase();
  const id = newId();
  const file = `${id}.${AUDIO_TYPES[mime] || 'webm'}`;
  fs.writeFileSync(path.join(AUDIO_DIR, file), req.body);
  const cap = {
    id, user: req.user, kind: 'audio', createdAt: new Date().toISOString(), status: 'processing',
    audioFile: file, mime: AUDIO_TYPES[mime] ? mime : 'audio/webm',
    durationSec: Number(req.get('x-duration')) || null, taskIds: [],
  };
  getDb().captures.push(cap);
  save();
  res.json({ id });
  processCapture(cap);
});

app.post('/api/capture/text', (req, res) => {
  const text = String(req.body?.text || '').trim().slice(0, 5000);
  if (!text) return res.status(400).json({ error: 'Bitte etwas eintippen.' });
  const cap = {
    id: newId(), user: req.user, kind: 'text', createdAt: new Date().toISOString(),
    status: 'processing', transcript: text, taskIds: [],
    // Im Reiter „Aufgaben“ getippt: wörtlich übernehmen. Nur der Einkauf wird noch zerlegt.
    verbatim: req.body?.list !== 'shop',
  };
  getDb().captures.push(cap);
  if (cap.verbatim) createTypedTasks(cap);
  save();
  res.json({ id: cap.id, taskIds: cap.taskIds });
  processCapture(cap);
});

app.post('/api/captures/:id/retry', (req, res) => {
  const cap = getDb().captures.find((c) => c.id === req.params.id);
  if (!cap) return res.status(404).json({ error: 'Diese Eingabe gibt es nicht mehr.' });
  if (!retryCapture(cap)) return res.status(409).json({ error: 'Wird gerade schon verarbeitet.' });
  res.json({ ok: true });
});

app.post('/api/mail/check', async (req, res) => {
  try {
    const r = await checkInbox();
    if (!r.checked) return res.status(409).json({ error: 'Der Mail-Eingang ist noch nicht eingerichtet.' });
    res.json(r);
  } catch (err) {
    res.status(502).json({ error: `Mailtrap ist gerade nicht erreichbar: ${err.message.slice(0, 160)}` });
  }
});

// --- Aufgaben --------------------------------------------------------------

function findTask(req, res) {
  const task = getDb().tasks.find((t) => t.id === req.params.id);
  if (!task) res.status(404).json({ error: 'Diese Aufgabe gibt es nicht mehr.' });
  return task;
}

app.post('/api/tasks', (req, res) => {
  const title = String(req.body?.title || '').trim();
  if (!title) return res.status(400).json({ error: 'Bitte einen Titel angeben.' });
  const t = createTask({ title, createdBy: req.user, due: req.body?.due });
  save();
  res.json(publicTask(t));
});

app.patch('/api/tasks/:id', (req, res) => {
  const task = findTask(req, res);
  if (!task) return;
  const b = req.body || {};
  if (typeof b.title === 'string' && b.title.trim()) task.title = b.title.trim().slice(0, 200);
  if ('due' in b) task.due = isIsoDate(b.due) ? b.due : null;
  // Stern: oben in „Aktuell“; die Zeit bestimmt die Reihenfolge dort
  if ('starred' in b) task.starredAt = b.starred ? (task.starredAt || new Date().toISOString()) : null;
  if ('assignee' in b) task.assignee = USERS.includes(b.assignee) ? b.assignee : null;
  if (typeof b.note === 'string') task.note = b.note.trim().slice(0, 2000);
  if ('done' in b) {
    task.done = Boolean(b.done);
    task.doneAt = task.done ? new Date().toISOString() : null;
    task.doneBy = task.done ? req.user : null;
  }
  task.autoFromImport = false;
  save();
  res.json(publicTask(task));
});

app.delete('/api/tasks/:id', (req, res) => {
  const db = getDb();
  const task = db.tasks.find((t) => t.id === req.params.id);
  if (!task) return res.status(404).json({ error: 'Diese Aufgabe gibt es nicht mehr.' });
  for (const a of task.attachments || []) {
    if (a.file) fs.rmSync(path.join(FILES_DIR, a.file), { force: true });
  }
  db.tasks.splice(db.tasks.indexOf(task), 1);
  save();
  res.json({ ok: true });
});

// --- Gemerktes und Fragen ---------------------------------------------------

app.get('/api/memos', (req, res) => res.json({ memos: memoList() }));
app.delete('/api/memos/:id', (req, res) => {
  const db = getDb();
  const i = db.memos.findIndex((m) => m.id === req.params.id);
  if (i !== -1) { db.memos.splice(i, 1); save(); }
  res.json({ ok: true });
});
app.post('/api/memos/:id/task', (req, res) => {
  const db = getDb();
  const m = db.memos.find((x) => x.id === req.params.id);
  if (!m) return res.status(404).json({ error: 'Das gibt es nicht mehr.' });
  const t = createTask({ title: String(req.body?.title || m.text).slice(0, 200), createdBy: req.user, note: m.text });
  db.memos.splice(db.memos.indexOf(m), 1);
  save();
  res.json(publicTask(t));
});

app.post('/api/ask', async (req, res) => {
  try {
    res.json(await ask(req.body?.q, req.user));
  } catch (err) {
    res.status(err.status || 500).json({ error: err.status ? err.message : 'Die Suche hat gerade nicht geklappt.' });
  }
});

// Nur in Text umwandeln, nichts eintragen (für Fragen per Sprache).
app.post('/api/transcribe', express.raw({ type: () => true, limit: '20mb' }), async (req, res) => {
  if (!req.body?.length) return res.status(400).json({ error: 'Die Aufnahme ist leer.' });
  const mime = (req.get('content-type') || 'audio/webm').split(';')[0].trim().toLowerCase();
  const file = path.join(AUDIO_DIR, `frage-${newId()}.${AUDIO_TYPES[mime] || 'webm'}`);
  fs.writeFileSync(file, req.body);
  try {
    res.json({ text: await transcribe(file, AUDIO_TYPES[mime] ? mime : 'audio/webm') });
  } catch (err) {
    res.status(err.missingKey ? 409 : 502).json({ error: err.missingKey ? 'Die Spracherkennung ist noch nicht eingerichtet. Bitte tippen.' : 'Die Frage war nicht zu verstehen. Bitte nochmal oder tippen.' });
  } finally {
    fs.rmSync(file, { force: true });
  }
});

// --- Projekte: Listen zum Abhaken -----------------------------------------

function withProject(req, res) {
  const p = findProject(req.params.id);
  if (!p) res.status(404).json({ error: 'Dieses Projekt gibt es nicht mehr.' });
  return p;
}

app.post('/api/projects', (req, res) => {
  const title = String(req.body?.title || '').trim();
  if (!title) return res.status(400).json({ error: 'Bitte einen Namen angeben.' });
  res.json(publicProject(createProject({ title, user: req.user })));
});
app.patch('/api/projects/:id', (req, res) => {
  const p = withProject(req, res);
  if (p) res.json(publicProject(renameProject(p, req.body?.title)));
});
app.delete('/api/projects/:id', (req, res) => {
  deleteProject(req.params.id);
  res.json({ ok: true });
});
app.post('/api/projects/:id/reset', (req, res) => {
  const p = withProject(req, res);
  if (p) { resetProject(p); res.json(publicProject(p)); }
});
app.post('/api/projects/:id/items', (req, res) => {
  const p = withProject(req, res);
  if (!p) return;
  const list = Array.isArray(req.body?.items) ? req.body.items : [];
  const added = addProjectItems(p, list.map((i) => ({ id: i?.id, title: String(i?.title || ''), room: String(i?.room || '') })), req.user);
  res.json({ added: added.length });
});
app.patch('/api/projects/:id/items/:itemId', (req, res) => {
  const p = withProject(req, res);
  if (!p) return;
  // Unbekannter Eintrag (z. B. schon gelöscht): kein Fehler, damit nachgeholte Haken nicht hängen bleiben.
  updateProjectItem(p, req.params.itemId, req.body || {}, req.user);
  res.json({ ok: true });
});
app.delete('/api/projects/:id/items/:itemId', (req, res) => {
  const p = withProject(req, res);
  if (p) { deleteProjectItem(p, req.params.itemId); res.json({ ok: true }); }
});
async function projectReply(p, text, user, res) {
  try {
    res.json(await handleProjectInput(p, text, user));
  } catch (err) {
    res.status(err.status || 500).json({ error: err.status ? err.message : 'Das hat gerade nicht geklappt. Bitte nochmal.' });
  }
}
app.post('/api/projects/:id/input', async (req, res) => {
  const p = withProject(req, res);
  if (p) await projectReply(p, req.body?.text, req.user, res);
});
app.post('/api/projects/:id/audio', express.raw({ type: () => true, limit: '20mb' }), async (req, res) => {
  const p = withProject(req, res);
  if (!p) return;
  if (!req.body?.length) return res.status(400).json({ error: 'Die Aufnahme ist leer.' });
  const mime = (req.get('content-type') || 'audio/webm').split(';')[0].trim().toLowerCase();
  const file = path.join(AUDIO_DIR, `projekt-${newId()}.${AUDIO_TYPES[mime] || 'webm'}`);
  fs.writeFileSync(file, req.body);
  let text;
  try {
    text = await transcribe(file, AUDIO_TYPES[mime] ? mime : 'audio/webm');
  } catch (err) {
    return res.status(err.missingKey ? 409 : 502).json({ error: err.missingKey ? 'Die Spracherkennung ist noch nicht eingerichtet. Bitte tippen.' : 'Das war nicht zu verstehen. Bitte nochmal oder tippen.' });
  } finally {
    fs.rmSync(file, { force: true });
  }
  await projectReply(p, text, req.user, res);
});

// --- Einkaufsliste ---------------------------------------------------------
// Alle Aktionen vertragen Wiederholung: Das Handy schickt sie nach, wenn es im
// Laden kurz kein Netz hatte.

const isUuid = (v) => typeof v === 'string' && /^[0-9a-f-]{36}$/i.test(v);

app.post('/api/shop/items', (req, res) => {
  const list = Array.isArray(req.body?.items) ? req.body.items.slice(0, 50) : [];
  const fresh = list.filter((x) => !(isUuid(x?.id) && findItem(x.id)));
  const r = addItems(fresh.map((x) => ({ name: x?.name, qty: x?.qty, sec: x?.sec, id: isUuid(x?.id) ? x.id : null })), { user: req.user });
  save();
  res.json({ added: r.added.map((x) => x.id), merged: r.merged.map((x) => x.name) });
});

app.post('/api/shop/items/:id/check', (req, res) => {
  const ok = checkItem(req.params.id, req.user);
  save();
  res.json({ ok });
});

app.post('/api/shop/items/:id/undo', (req, res) => {
  const ok = undoItem(req.params.id);
  save();
  res.json({ ok });
});

app.patch('/api/shop/items/:id', (req, res) => {
  const item = updateItem(req.params.id, req.body || {});
  if (!item) return res.json({ ok: false });
  save();
  res.json({ ok: true, item });
});

app.delete('/api/shop/items/:id', (req, res) => {
  const ok = deleteItem(req.params.id);
  save();
  res.json({ ok });
});

app.post('/api/shop/clear', (req, res) => {
  const n = clearGot();
  save();
  res.json({ cleared: n });
});

// --- Unterlagen ------------------------------------------------------------

const UPLOAD_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/heic', 'image/heif', 'application/pdf']);

app.post('/api/upload', express.raw({ type: () => true, limit: '20mb' }), async (req, res) => {
  if (!req.body?.length) return res.status(400).json({ error: 'Die Datei ist leer.' });
  const mime = (req.get('content-type') || '').split(';')[0].trim().toLowerCase();
  if (!UPLOAD_TYPES.has(mime)) return res.status(415).json({ error: 'Bitte ein Bild oder eine PDF-Datei hochladen.' });
  const taskId = req.query.taskId ? String(req.query.taskId) : null;
  try {
    const r = await handleUpload({ buffer: req.body, mime, user: req.user, taskId });
    res.json({
      taskId: r.task.id, taskTitle: r.task.title, created: r.created, attachmentIds: r.attachmentIds, aiError: r.aiError,
      qr: r.task.attachments.find((a) => a.id === r.attachmentIds[0])?.qr || null,
    });
  } catch (err) {
    console.error('Upload:', err);
    res.status(500).json({ error: 'Die Unterlage konnte nicht verarbeitet werden.' });
  }
});

app.post('/api/imports/:id/retry', async (req, res) => {
  try {
    const r = await reassignImport(String(req.params.id), req.user);
    if (r.error) return res.status(r.status || 500).json({ error: r.error });
    res.json({ taskId: r.task.id, taskTitle: r.task.title, moved: r.moved });
  } catch (err) {
    console.error('Nochmal zuordnen:', err);
    res.status(500).json({ error: 'Das hat nicht geklappt.' });
  }
});

app.post('/api/attachments/:id/move', (req, res) => {
  const target = moveAttachment({ attachmentId: req.params.id, toTaskId: req.body?.taskId || null, user: req.user });
  if (!target) return res.status(404).json({ error: 'Unterlage oder Aufgabe nicht gefunden.' });
  res.json({ taskId: target.id, taskTitle: target.title });
});

app.delete('/api/tasks/:id/attachments/:attId', (req, res) => {
  const task = findTask(req, res);
  if (!task) return;
  if (!removeAttachment(task, req.params.attId)) return res.status(404).json({ error: 'Unterlage nicht gefunden.' });
  res.json({ ok: true });
});

app.get('/api/files/:id', (req, res) => {
  const att = findAttachment(req.params.id);
  if (!att?.file) return res.status(404).end();
  res.type(att.mime || 'application/octet-stream');
  res.set('Content-Disposition', `inline; filename="${encodeURIComponent(att.name || att.file)}"`);
  res.sendFile(path.join(FILES_DIR, att.file));
});

app.post('/api/calendar/sync', async (req, res) => res.json(await syncCalendar()));
app.get('/api/keep', (req, res) => res.json(keepStatus()));
app.post('/api/keep/connect', async (req, res) => {
  try {
    res.json(await connectKeep(req.body?.email, req.body?.cookie));
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});
app.post('/api/keep/sync', async (req, res) => res.json(await syncKeep()));
app.delete('/api/keep', (req, res) => res.json(disconnectKeep()));

app.get('/api/files/:id/preview', (req, res) => {
  const att = findAttachment(req.params.id);
  if (!att?.previewFile) return res.status(404).end();
  res.type('image/jpeg').set('Cache-Control', 'private, max-age=86400');
  res.sendFile(path.join(FILES_DIR, att.previewFile));
});

app.get('/api/audio/:id', (req, res) => {
  const cap = getDb().captures.find((c) => c.id === req.params.id);
  if (!cap?.audioFile) return res.status(404).end();
  res.type(cap.mime || 'audio/webm');
  res.sendFile(path.join(AUDIO_DIR, cap.audioFile));
});

app.get('/api/qr.svg', async (req, res) => {
  const data = String(req.query.d || '').slice(0, 1000);
  if (!data) return res.status(400).end();
  const svg = await QRCode.toString(data, { type: 'svg', margin: 1, errorCorrectionLevel: 'M' });
  res.type('image/svg+xml').set('Cache-Control', 'private, max-age=86400').send(svg);
});

app.use(express.static(PUBLIC, { index: 'index.html' }));

seedIfEmpty();
migrateShoppingTasks();
// „Irgendwann“ gab es nur in 0.5.0: solche Aufgaben stehen wieder ganz normal in der Liste.
{
  let n = 0;
  for (const t of getDb().tasks) if ('someday' in t || 'somedayAt' in t) { delete t.someday; delete t.somedayAt; n += 1; }
  if (n) { save(); console.log(`Irgendwann aufgelöst: ${n} Aufgabe(n) wieder normal.`); }
}
startKeepSync();
startCalendarSync();
startWeatherSync();
setTimeout(() => rescanStoredPdfs().catch((err) => console.error('PDFs durchsuchen:', err.message)), 3000);

app.listen(PORT, () => {
  console.log(`WoopieTodo läuft auf Port ${PORT}`);
  logKeyStatus();
  logCalendarStatus();
  checkClaude();
  resumePending();
  ensureMailtrapSetup();
});
