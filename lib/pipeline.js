// Verarbeitung einer Spracheingabe oder eines getippten Textes:
// Aufnahme → Text → einzelne Aufgaben.
// Grundregel: Es geht nie etwas verloren. Klappt ein Schritt nicht,
// bleibt die Aufnahme gespeichert und steht als „anhören“ auf der Liste.
import path from 'node:path';
import { getDb, save, newId, AUDIO_DIR } from './store.js';
import { transcribe, splitTasks, fallbackSplit, findDueDates } from './ai.js';
import { isIsoDate } from './dates.js';
import { addItems } from './shop.js';

const TITLE_MAX = 200;

export function createTask({ title, createdBy, captureId = null, due = null, note = '' }) {
  const task = {
    id: newId(),
    title: String(title).trim().slice(0, TITLE_MAX) || 'Ohne Titel',
    createdAt: new Date().toISOString(),
    createdBy,
    captureId,
    due: isIsoDate(due) ? due : null,
    assignee: null,
    note: String(note || '').slice(0, 2000),
    done: false,
    doneAt: null,
    doneBy: null,
    attachments: [],
  };
  getDb().tasks.push(task);
  return task;
}

function keepRecordingAsTask(cap, note) {
  cap.status = 'error';
  cap.note = note;
  const t = createTask({ title: PLACEHOLDER, createdBy: cap.user, captureId: cap.id });
  t.audioCaptureId = cap.id;
  cap.taskIds = [t.id];
  save();
}

/** Eine reine Info zum Merken ablegen. */
export function createMemo({ text, createdBy, captureId = null }) {
  const memo = { id: newId(), text: String(text).trim().slice(0, 1000), createdAt: new Date().toISOString(), createdBy, captureId };
  getDb().memos.push(memo);
  return memo;
}

/**
 * Getippte Aufgaben: jede Zeile wird genau so, wie sie dasteht, eine Aufgabe.
 * Sie stehen sofort auf der Liste, Claude sucht danach nur noch die Frist.
 */
export function createTypedTasks(cap) {
  const lines = cap.transcript.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const tasks = lines.map((line) => createTask({
    title: line, createdBy: cap.user, captureId: cap.id,
    note: line.length > TITLE_MAX ? line : '', // zu lang für den Titel: ganzer Text in die Notiz
  }));
  cap.method = 'woertlich';
  cap.taskIds = tasks.map((t) => t.id);
  cap.sorted = { tasks: tasks.map((t) => t.title), memos: [], added: [], merged: [] };
  save();
}

async function addTypedDues(cap) {
  const open = () => getDb().tasks.filter((t) => cap.taskIds.includes(t.id) && !t.done && !t.due);
  const asked = open().map((t) => ({ id: t.id, text: t.note || t.title, title: t.title }));
  try {
    const dues = asked.length ? await findDueDates(asked.map((a) => a.text)) : [];
    const now = open(); // inzwischen erledigt, gelöscht oder geändert: in Ruhe lassen
    asked.forEach((a, i) => {
      const t = now.find((x) => x.id === a.id && x.title === a.title);
      if (t && isIsoDate(dues[i])) t.due = dues[i];
    });
  } catch (err) {
    if (!err.missingKey) console.error('Fristen suchen:', err.message);
  }
  cap.status = 'done';
  save();
}

export async function processCapture(cap) {
  try {
    if (cap.verbatim) return await addTypedDues(cap);

    if (cap.kind === 'audio' && !cap.transcript) {
      try {
        cap.transcript = await transcribe(path.join(AUDIO_DIR, cap.audioFile), cap.mime);
        save();
      } catch (err) {
        if (!err.missingKey) console.error('Transkription:', err.message);
        return keepRecordingAsTask(cap, err.missingKey
          ? 'Die Spracherkennung ist noch nicht eingerichtet. Die Aufnahme ist gespeichert.'
          : 'Die Aufnahme ist gespeichert, konnte aber nicht automatisch in Text umgewandelt werden.');
      }
      if (!cap.transcript) {
        return keepRecordingAsTask(cap, 'Auf der Aufnahme war nichts zu verstehen. Sie ist trotzdem gespeichert.');
      }
    }

    let result;
    try {
      result = await splitTasks(cap.transcript, { user: cap.user, typed: cap.kind === 'text' });
      cap.method = 'ki';
    } catch (err) {
      if (!err.missingKey) console.error('Zerlegen:', err.message);
      result = fallbackSplit(cap.transcript);
      cap.method = 'einfach';
    }
    // Lieber eine Aufgabe zu viel als ein verlorener Gedanke.
    if (!result.tasks.length && !result.products.length && !result.memos?.length) result.tasks = [{ titel: cap.transcript.slice(0, 200), frist: '', notiz: '' }];

    const tasks = result.tasks.map((it) => createTask({
      title: it.titel, createdBy: cap.user, captureId: cap.id, due: it.frist, note: it.notiz,
    }));
    const memos = (result.memos || []).map((text) => createMemo({ text, createdBy: cap.user, captureId: cap.id }));
    cap.memoIds = memos.map((m) => m.id);
    const shop = addItems(result.products, { user: cap.user, captureId: cap.id });
    cap.taskIds = tasks.map((t) => t.id);
    cap.sorted = {
      tasks: tasks.map((t) => t.title),
      memos: memos.map((m) => m.text),
      added: shop.added.map((x) => (x.qty ? `${x.name} · ${x.qty}` : x.name)),
      merged: shop.merged.map((x) => x.name),
    };
    cap.status = 'done';
    save();
  } catch (err) {
    console.error('Verarbeitung:', err);
    cap.status = 'error';
    cap.note = 'Bei der Verarbeitung ist etwas schiefgegangen. Der Text ist gespeichert.';
    save();
  }
}

const PLACEHOLDER = 'Sprachnachricht anhören und eintragen';

/** Eine Eingabe nochmals verarbeiten, z. B. nachdem die Spracherkennung eingerichtet wurde. */
export function retryCapture(cap) {
  if (cap.status === 'processing') return false;
  const db = getDb();
  // Platzhalter „anhören“ entfernen, solange niemand ihn angefasst hat.
  db.tasks = db.tasks.filter((t) => !(t.audioCaptureId === cap.id && !t.done && t.title === PLACEHOLDER));
  if (cap.kind === 'audio' && cap.status === 'error') cap.transcript = null;
  cap.status = 'processing';
  cap.note = null;
  db.memos = db.memos.filter((m) => m.captureId !== cap.id);
  cap.taskIds = [];
  cap.memoIds = [];
  cap.sorted = null;
  save();
  processCapture(cap);
  return true;
}

/** Nach einem Neustart: angefangene Verarbeitungen fortsetzen. */
export function resumePending() {
  for (const cap of getDb().captures) {
    if (cap.status === 'processing') processCapture(cap);
  }
}
