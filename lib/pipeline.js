// Verarbeitung einer Spracheingabe oder eines getippten Textes:
// Aufnahme → Text → einzelne Aufgaben.
// Grundregel: Es geht nie etwas verloren. Klappt ein Schritt nicht,
// bleibt die Aufnahme gespeichert und steht als „anhören“ auf der Liste.
import path from 'node:path';
import { getDb, save, newId, AUDIO_DIR } from './store.js';
import { transcribe, splitTasks, fallbackSplit } from './ai.js';
import { isIsoDate } from './dates.js';
import { addItems } from './shop.js';

export function createTask({ title, createdBy, captureId = null, due = null, note = '', someday = false }) {
  const task = {
    id: newId(),
    title: String(title).trim().slice(0, 200) || 'Ohne Titel',
    createdAt: new Date().toISOString(),
    createdBy,
    captureId,
    due: isIsoDate(due) ? due : null,
    assignee: null,
    note: String(note || '').slice(0, 2000),
    // „Irgendwann“: ohne Eile, steht eingeklappt unten. Mit Frist nie irgendwann.
    someday: Boolean(someday) && !isIsoDate(due),
    somedayAt: Boolean(someday) && !isIsoDate(due) ? new Date().toISOString() : null,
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

export async function processCapture(cap) {
  try {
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
      result = await splitTasks(cap.transcript, { user: cap.user });
      cap.method = 'ki';
    } catch (err) {
      if (!err.missingKey) console.error('Zerlegen:', err.message);
      result = fallbackSplit(cap.transcript);
      cap.method = 'einfach';
    }
    // Lieber eine Aufgabe zu viel als ein verlorener Gedanke.
    if (!result.tasks.length && !result.products.length && !result.memos?.length) result.tasks = [{ titel: cap.transcript.slice(0, 200), frist: '', notiz: '' }];

    const tasks = result.tasks.map((it) => createTask({
      title: it.titel, createdBy: cap.user, captureId: cap.id, due: it.frist, note: it.notiz, someday: it.irgendwann,
    }));
    const memos = (result.memos || []).map((text) => createMemo({ text, createdBy: cap.user, captureId: cap.id }));
    cap.memoIds = memos.map((m) => m.id);
    const shop = addItems(result.products, { user: cap.user, captureId: cap.id });
    cap.taskIds = tasks.map((t) => t.id);
    cap.sorted = {
      tasks: tasks.filter((t) => !t.someday).map((t) => t.title),
      later: tasks.filter((t) => t.someday).map((t) => t.title),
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
