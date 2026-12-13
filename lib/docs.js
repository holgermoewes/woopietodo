// Unterlagen: Screenshots und weitergeleitete Mails.
// Jede Unterlage wird gespeichert, ein QR-Code darin wird ausgelesen,
// und Claude entscheidet, zu welcher offenen Aufgabe sie gehört.
// Passt keine, entsteht eine neue Aufgabe.
import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import jsQR from 'jsqr';
import { getDb, save, newId, FILES_DIR } from './store.js';
import { classifyDocument, fallbackClassify, explainClaudeError } from './ai.js';
import { createTask } from './pipeline.js';
import { isIsoDate } from './dates.js';

const EXT = {
  'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif',
  'image/heic': 'heic', 'image/heif': 'heif', 'application/pdf': 'pdf',
};

export function storeFile(buffer, mime, originalName = '') {
  const id = newId();
  const ext = EXT[mime] || (path.extname(originalName).slice(1).toLowerCase() || 'bin');
  const file = `${id}.${ext}`;
  fs.writeFileSync(path.join(FILES_DIR, file), buffer);
  return { id, file, mime, name: originalName || file, size: buffer.length };
}

/** Sucht einen QR-Code im Bild. Liefert den Inhalt oder null. */
export async function findQr(buffer) {
  for (const width of [null, 1400, 900]) {
    try {
      let img = sharp(buffer, { failOn: 'none' }).rotate();
      if (width) img = img.resize({ width, withoutEnlargement: true });
      const { data, info } = await img.ensureAlpha().raw().toBuffer({ resolveWithObject: true });
      const code = jsQR(new Uint8ClampedArray(data.buffer, data.byteOffset, data.length), info.width, info.height);
      if (code?.data) return code.data;
    } catch {
      return null; // Format nicht lesbar, z. B. HEIC
    }
  }
  return null;
}

/** Verkleinertes JPEG für Claude (spart Kosten und Zeit). */
async function imageForClaude(buffer) {
  try {
    const out = await sharp(buffer, { failOn: 'none' }).rotate()
      .resize({ width: 1400, height: 1400, fit: 'inside', withoutEnlargement: true })
      .jpeg({ quality: 82 }).toBuffer();
    return out.toString('base64');
  } catch {
    return null;
  }
}

function openTasksForMatching() {
  return getDb().tasks.filter((t) => !t.done).map((t) => ({ id: t.id, title: t.title, due: t.due }));
}

function logImport(entry) {
  const db = getDb();
  db.imports.unshift({ id: newId(), at: new Date().toISOString(), ...entry });
  db.imports = db.imports.slice(0, 30);
}

const MAX_FILES_FOR_CLAUDE = 5;

/** Baut aus gespeicherten Unterlagen die Teile, die Claude zu sehen bekommt. */
async function buildParts(attachments) {
  const parts = [];
  let files = 0;
  for (const att of attachments) {
    if (att.type === 'mail') {
      parts.unshift({ type: 'text', text: `Betreff: ${att.mailSubject || '(ohne Betreff)'}\nVon: ${att.mailFrom || ''}\n\n${att.text || ''}` });
      continue;
    }
    const label = att.name ? `Anhang „${att.name}“` : 'Unterlage';
    if (att.file && files < MAX_FILES_FOR_CLAUDE) {
      let buffer = null;
      try { buffer = fs.readFileSync(path.join(FILES_DIR, att.file)); } catch { /* Datei fehlt */ }
      if (buffer && att.type === 'image') {
        const b64 = await imageForClaude(buffer);
        if (b64) {
          parts.push({ type: 'text', text: `${label}:` });
          parts.push({ type: 'image', base64: b64, mediaType: 'image/jpeg' });
          files += 1;
        } else parts.push({ type: 'text', text: `${label}: Bild in einem Format, das nicht gelesen werden kann.` });
      } else if (buffer && att.type === 'pdf') {
        if (buffer.length < 4_500_000) {
          parts.push({ type: 'text', text: `${label} (PDF):` });
          parts.push({ type: 'pdf', base64: buffer.toString('base64') });
          files += 1;
        } else parts.push({ type: 'text', text: `${label}: PDF ist zu groß zum Lesen.` });
      }
    }
    if (att.qr) parts.push({ type: 'text', text: `Inhalt des QR-Codes in ${label}: ${att.qr}` });
  }
  if (!parts.length) parts.push({ type: 'text', text: 'Eine Unterlage ohne lesbaren Inhalt.' });
  return parts;
}

/** Text für die Zuordnung ohne KI: Betreff, Mailtext, Dateinamen, QR-Inhalt. */
function plainText(attachments) {
  return attachments.map((a) => [a.mailSubject, a.text, a.name, a.qr].filter(Boolean).join('\n')).join('\n');
}

/** Ein brauchbarer Titel, wenn Claude nicht hilft. */
function fallbackTitle(source, attachments) {
  const mail = attachments.find((a) => a.type === 'mail');
  const subject = String(mail?.mailSubject || '').replace(/^(fwd?|wg|aw|re)\s*:\s*/gi, '').trim();
  if (subject && subject !== '(ohne Betreff)') return `Unterlage: ${subject}`.slice(0, 120);
  const file = attachments.find((a) => a.name && a.file && !/^(image|img|anhang|attachment|dokument|document|scan)[\s_-]*\d*\./i.test(a.name));
  if (file) return `Unterlage: ${file.name.replace(/\.[a-z0-9]+$/i, '').replace(/[_-]+/g, ' ')}`.slice(0, 120);
  const line = String(mail?.text || '').split('\n').map((l) => l.trim()).find((l) => l.length > 5 && !/^(von|from|gesendet|sent|an|to|betreff|subject|datum|date)\s*:/i.test(l));
  if (line) return `Unterlage: ${line}`.slice(0, 80);
  return source === 'mail' ? 'Weitergeleitete Mail zuordnen' : 'Unterlage aus Screenshot zuordnen';
}

/** Fragt Claude; bei Fehlern einfache Zuordnung über Wörter, mit Fehlerhinweis. */
async function decide(attachments, user) {
  const openTasks = openTasksForMatching();
  try {
    const parts = await buildParts(attachments);
    return { decision: await classifyDocument({ parts, openTasks, user }), aiError: null };
  } catch (err) {
    console.error('Zuordnen:', err.message);
    return { decision: fallbackClassify({ text: plainText(attachments), openTasks }), aiError: explainClaudeError(err) };
  }
}

/**
 * Hängt Unterlagen an eine Aufgabe (bestehend oder neu).
 * attachments: bereits gespeicherte Dateien/Mail-Infos
 * forcedTaskId: wenn der Nutzer die Aufgabe schon gewählt hat
 */
async function assign({ user, source, attachments, forcedTaskId, label, details = [] }) {
  const db = getDb();
  let decision = null;
  let aiError = null;
  let task = forcedTaskId ? db.tasks.find((t) => t.id === forcedTaskId) : null;

  if (!task) {
    ({ decision, aiError } = await decide(attachments, user));
    task = decision.taskId ? db.tasks.find((t) => t.id === decision.taskId) : null;
  }

  let created = false;
  if (!task) {
    task = createTask({ title: decision?.newTitle || fallbackTitle(source, attachments), createdBy: user });
    task.autoFromImport = true;
    created = true;
  }

  for (const att of attachments) {
    att.kind = att.kind || decision?.kind || (att.qr ? 'QR-Code' : att.type === 'mail' ? 'Mail' : 'Unterlage');
    att.summary = att.summary || decision?.summary || '';
    task.attachments.push(att);
  }
  if (!task.due && decision?.due && isIsoDate(decision.due)) task.due = decision.due;

  logImport({
    by: user,
    source,
    label,
    taskId: task.id,
    taskTitle: task.title,
    created,
    attachmentIds: attachments.map((a) => a.id),
    aiError,
    details: details.slice(0, 8),
  });
  save();
  return { task, created, aiError, attachmentIds: attachments.map((a) => a.id) };
}

/** Screenshot (oder Foto) hochgeladen. */
export async function handleUpload({ buffer, mime, user, taskId }) {
  const stored = storeFile(buffer, mime);
  const qr = mime.startsWith('image/') ? await findQr(buffer) : null;
  const att = {
    ...stored,
    type: mime === 'application/pdf' ? 'pdf' : 'image',
    source: 'upload',
    qr,
    addedBy: user,
    addedAt: new Date().toISOString(),
  };
  return assign({
    user, source: 'upload', attachments: [att],
    forcedTaskId: taskId, label: qr ? 'Screenshot · QR-Code erkannt' : 'Screenshot',
  });
}

/** Weitergeleitete Mail, bereits von Mailtrap abgeholt. */
export async function handleMail({ user, from, subject, text, files, details = [] }) {
  const attachments = [];
  const addedAt = new Date().toISOString();
  for (const f of files) {
    const stored = storeFile(f.buffer, f.mime, f.name);
    const isImage = f.mime.startsWith('image/');
    const qr = isImage ? await findQr(f.buffer) : null;
    attachments.push({
      ...stored, type: isImage ? 'image' : f.mime === 'application/pdf' ? 'pdf' : 'file',
      source: 'mail', qr, mailSubject: subject, mailFrom: from, addedBy: user, addedAt,
    });
  }
  // Die Mail selbst immer als Unterlage behalten (Text, Absender).
  attachments.push({
    id: newId(), type: 'mail', source: 'mail', mailSubject: subject, mailFrom: from,
    text: String(text || '').slice(0, 6000), addedBy: user, addedAt,
  });
  return assign({
    user, source: 'mail', attachments, details,
    label: `Mail: ${subject}`.slice(0, 120),
  });
}

/**
 * Lässt Claude eine Unterlage nochmal zuordnen, z. B. nachdem der Schlüssel repariert ist.
 * Verschiebt die Unterlagen bei Bedarf und benennt eine automatisch angelegte Aufgabe um.
 */
export async function reassignImport(importId, user) {
  const db = getDb();
  const log = db.imports.find((i) => i.id === importId);
  if (!log) return { error: 'Eintrag nicht gefunden.', status: 404 };
  const ids = new Set(log.attachmentIds || []);
  const current = db.tasks.find((t) => t.attachments.some((a) => ids.has(a.id)));
  if (!current) return { error: 'Die Unterlage gibt es nicht mehr.', status: 404 };
  const atts = current.attachments.filter((a) => ids.has(a.id));

  const openTasks = openTasksForMatching();
  let decision;
  try {
    decision = await classifyDocument({ parts: await buildParts(atts), openTasks, user });
  } catch (err) {
    console.error('Nochmal zuordnen:', err.message);
    log.aiError = explainClaudeError(err);
    save();
    return { error: log.aiError, status: 502 };
  }

  for (const a of atts) {
    if (decision.kind) a.kind = decision.kind;
    if (decision.summary) a.summary = decision.summary;
  }
  let target = decision.taskId ? db.tasks.find((t) => t.id === decision.taskId) : null;
  let created = false;
  if (!target && current.autoFromImport) {
    // Die automatisch angelegte Aufgabe behalten, nur besser benennen.
    target = current;
    if (decision.newTitle) current.title = decision.newTitle;
  } else if (!target) {
    target = createTask({ title: decision.newTitle || fallbackTitle(log.source, atts), createdBy: user });
    target.autoFromImport = true;
    created = true;
  }
  if (target !== current) {
    current.attachments = current.attachments.filter((a) => !ids.has(a.id));
    target.attachments.push(...atts);
    if (!current.attachments.length && current.autoFromImport) db.tasks.splice(db.tasks.indexOf(current), 1);
  }
  if (!target.due && decision.due && isIsoDate(decision.due)) target.due = decision.due;
  log.taskId = target.id;
  log.taskTitle = target.title;
  log.created = created || (target === current && current.autoFromImport);
  log.aiError = null;
  log.retriedAt = new Date().toISOString();
  const last = db.settings.mailtrap?.lastMail;
  if (log.source === 'mail' && last && /ohne KI/.test(last.result || '')) last.result = `nachträglich zugeordnet zu „${target.title}“`;
  save();
  return { task: target, moved: target !== current };
}

/** Unterlage zu einer anderen (oder neuen) Aufgabe verschieben. */
export function moveAttachment({ attachmentId, toTaskId, user }) {
  const db = getDb();
  const from = db.tasks.find((t) => t.attachments.some((a) => a.id === attachmentId));
  if (!from) return null;
  const att = from.attachments.find((a) => a.id === attachmentId);
  let target = toTaskId ? db.tasks.find((t) => t.id === toTaskId) : null;
  if (toTaskId && !target) return null;
  if (!target) {
    const subject = att.mailSubject && att.mailSubject !== '(ohne Betreff)' ? att.mailSubject : '';
    target = createTask({ title: subject || att.kind || 'Neue Aufgabe mit Unterlage', createdBy: user });
    target.autoFromImport = true;
  }
  // Begleitende Mail-Infos mitnehmen, wenn sie zur selben Mail gehören.
  const moving = from.attachments.filter((a) => a.id === attachmentId
    || (att.source === 'mail' && a.source === 'mail' && a.mailSubject === att.mailSubject && a.addedAt === att.addedAt));
  from.attachments = from.attachments.filter((a) => !moving.includes(a));
  target.attachments.push(...moving);
  // Eine automatisch angelegte, jetzt leere Aufgabe wieder entfernen.
  if (!from.attachments.length && from.autoFromImport) db.tasks.splice(db.tasks.indexOf(from), 1);
  const log = db.imports.find((i) => i.attachmentIds?.includes(attachmentId));
  if (log) { log.taskId = target.id; log.taskTitle = target.title; log.created = false; }
  save();
  return target;
}

export function removeAttachment(task, attachmentId) {
  const att = task.attachments.find((a) => a.id === attachmentId);
  if (!att) return false;
  task.attachments = task.attachments.filter((a) => a !== att);
  if (att.file) fs.rmSync(path.join(FILES_DIR, att.file), { force: true });
  save();
  return true;
}

export function findAttachment(attachmentId) {
  for (const t of getDb().tasks) {
    const a = t.attachments.find((x) => x.id === attachmentId);
    if (a) return a;
  }
  return null;
}
