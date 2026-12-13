// Unterlagen: Screenshots und weitergeleitete Mails.
// Jede Unterlage wird gespeichert, ein QR-Code darin wird ausgelesen,
// und Claude entscheidet, zu welcher offenen Aufgabe sie gehört.
// Passt keine, entsteht eine neue Aufgabe.
import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import jsQR from 'jsqr';
import { getDb, save, newId, FILES_DIR } from './store.js';
import { classifyDocument, fallbackClassify } from './ai.js';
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

/**
 * Hängt Unterlagen an eine Aufgabe (bestehend oder neu).
 * attachments: bereits gespeicherte Dateien/Mail-Infos
 * forcedTaskId: wenn der Nutzer die Aufgabe schon gewählt hat
 */
async function assign({ user, source, parts, fallbackText, attachments, forcedTaskId, label }) {
  const db = getDb();
  let decision = null;
  let task = forcedTaskId ? db.tasks.find((t) => t.id === forcedTaskId) : null;

  if (!task) {
    const openTasks = openTasksForMatching();
    try {
      decision = await classifyDocument({ parts, openTasks, user });
    } catch (err) {
      if (!err.missingKey) console.error('Zuordnen:', err.message);
      decision = fallbackClassify({ text: fallbackText, openTasks });
    }
    task = decision.taskId ? db.tasks.find((t) => t.id === decision.taskId) : null;
  }

  let created = false;
  if (!task) {
    const title = decision?.newTitle || (source === 'mail' ? `Unterlage: ${fallbackText.split('\n')[0]}` : 'Unterlage aus Screenshot zuordnen');
    task = createTask({ title, createdBy: user });
    task.autoFromImport = true;
    created = true;
  }

  for (const att of attachments) {
    att.kind = att.kind || decision?.kind || (att.qr ? 'QR-Code' : 'Unterlage');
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
  });
  save();
  return { task, created, attachmentIds: attachments.map((a) => a.id) };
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
  const parts = [];
  if (att.type === 'image') {
    const b64 = await imageForClaude(buffer);
    if (b64) parts.push({ type: 'image', base64: b64, mediaType: 'image/jpeg' });
  } else if (buffer.length < 4_500_000) {
    parts.push({ type: 'pdf', base64: buffer.toString('base64') });
  }
  if (qr) parts.push({ type: 'text', text: `Inhalt des QR-Codes: ${qr}` });
  if (!parts.length) parts.push({ type: 'text', text: 'Ein Bild ohne lesbaren Inhalt.' });
  return assign({
    user, source: 'upload', parts, fallbackText: qr || '', attachments: [att],
    forcedTaskId: taskId, label: qr ? 'Screenshot · QR-Code erkannt' : 'Screenshot',
  });
}

/** Weitergeleitete Mail, bereits von Mailtrap abgeholt. */
export async function handleMail({ user, from, subject, text, files }) {
  const attachments = [];
  const parts = [{ type: 'text', text: `Betreff: ${subject}\nVon: ${from}\n\n${text || ''}` }];
  for (const f of files) {
    const stored = storeFile(f.buffer, f.mime, f.name);
    const isImage = f.mime.startsWith('image/');
    const qr = isImage ? await findQr(f.buffer) : null;
    attachments.push({
      ...stored, type: isImage ? 'image' : f.mime === 'application/pdf' ? 'pdf' : 'file',
      source: 'mail', qr, mailSubject: subject, mailFrom: from,
      addedBy: user, addedAt: new Date().toISOString(),
    });
    if (isImage && parts.length < 4) {
      const b64 = await imageForClaude(f.buffer);
      if (b64) parts.push({ type: 'image', base64: b64, mediaType: 'image/jpeg' });
    }
    if (f.mime === 'application/pdf' && f.buffer.length < 4_500_000 && parts.length < 4) {
      parts.push({ type: 'pdf', base64: f.buffer.toString('base64') });
    }
    if (qr) parts.push({ type: 'text', text: `QR-Code im Anhang ${f.name}: ${qr}` });
  }
  // Ohne passenden Anhang die Mail selbst als Unterlage behalten.
  attachments.push({
    id: newId(), type: 'mail', source: 'mail', mailSubject: subject, mailFrom: from,
    text: String(text || '').slice(0, 6000), addedBy: user, addedAt: new Date().toISOString(),
  });
  return assign({
    user, source: 'mail', parts, fallbackText: `${subject}\n${text || ''}`, attachments,
    label: `Mail: ${subject}`.slice(0, 120),
  });
}

/** Unterlage zu einer anderen (oder neuen) Aufgabe verschieben. */
export function moveAttachment({ attachmentId, toTaskId, user }) {
  const db = getDb();
  const from = db.tasks.find((t) => t.attachments.some((a) => a.id === attachmentId));
  if (!from) return null;
  const att = from.attachments.find((a) => a.id === attachmentId);
  let target = toTaskId ? db.tasks.find((t) => t.id === toTaskId) : null;
  if (toTaskId && !target) return null;
  if (!target) target = createTask({ title: att.mailSubject || att.kind || 'Neue Aufgabe mit Unterlage', createdBy: user });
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
