// „Frag die App“: sucht in allem, was der Haushalt eingetragen hat, und lässt
// Claude daraus eine kurze Antwort mit Quellen formulieren.
import { getDb } from './store.js';
import { askEntries } from './ai.js';
import { berlinToday } from './dates.js';

const MAX_CHARS = 60_000; // reicht für viele Monate Haushalt, bleibt günstig

const day = (iso) => {
  if (!iso) return '';
  try {
    const d = new Date(iso);
    const sameYear = d.getFullYear() === new Date().getFullYear();
    return new Intl.DateTimeFormat('de-DE', { timeZone: 'Europe/Berlin', day: 'numeric', month: 'short', ...(sameYear ? {} : { year: 'numeric' }) }).format(d);
  } catch { return ''; }
};
const clip = (s, n) => {
  const t = String(s || '').replace(/\s+/g, ' ').trim();
  return t.length > n ? `${t.slice(0, n)} …` : t;
};

/** Alle Einträge, neueste zuerst, jeweils mit Text für Claude und Angaben für die Quellen-Anzeige. */
function collectEntries() {
  const db = getDb();
  const out = [];
  for (const m of db.memos || []) {
    out.push({ at: m.createdAt, kind: 'memo', id: m.id, said: m.text, who: m.createdBy, line: `Gemerkt | ${day(m.createdAt)} | ${m.createdBy} | ${clip(m.text, 600)}` });
  }
  for (const t of db.tasks) {
    const state = t.done ? 'erledigt' : t.starredAt ? 'offen, mit Stern in „Aktuell“' : 'offen';
    const bits = [t.title];
    if (t.due) bits.push(`Frist ${t.due}`);
    if (t.note) bits.push(`Notiz: ${clip(t.note, 400)}`);
    for (const a of t.attachments || []) {
      const what = [a.kind, a.label, a.summary, a.mailSubject && `Mail „${a.mailSubject}“`, a.type === 'mail' && a.text && clip(a.text, 300), a.qr && 'mit QR-Code'].filter(Boolean).join(', ');
      if (what) bits.push(`Unterlage: ${clip(what, 300)}`);
    }
    out.push({ at: t.createdAt, kind: 'task', id: t.id, said: t.title, who: t.createdBy, state, line: `Aufgabe (${state}) | ${day(t.createdAt)} | ${t.createdBy} | ${clip(bits.join(' · '), 900)}` });
  }
  for (const c of db.captures || []) {
    if (!c.transcript) continue;
    out.push({ at: c.createdAt, kind: 'capture', id: c.id, said: c.transcript, who: c.user, line: `Eingesprochen | ${day(c.createdAt)} | ${c.user} | ${clip(c.transcript, 900)}` });
  }
  out.sort((a, b) => Date.parse(b.at || 0) - Date.parse(a.at || 0));
  let used = 0;
  const kept = [];
  for (const e of out) {
    used += e.line.length + 8;
    if (used > MAX_CHARS) break;
    e.key = `e${kept.length + 1}`;
    kept.push(e);
  }
  return kept;
}

function describe(e) {
  const when = day(e.at);
  if (e.kind === 'task') return { said: clip(e.said, 200), meta: `Aufgabe von ${e.who} · ${e.state}${when ? ` · ${when}` : ''}`, who: e.who };
  if (e.kind === 'memo') return { said: clip(e.said, 240), meta: `${e.who} · gemerkt am ${when}`, who: e.who };
  return { said: clip(e.said, 240), meta: `${e.who} · eingesprochen am ${when}`, who: e.who };
}

/** Ohne Claude: einfache Wortsuche. */
function simpleSearch(question, entries) {
  const words = String(question).toLowerCase().match(/[a-zäöüß0-9]{4,}/g) || [];
  const stop = new Set(['wann', 'wollte', 'wollten', 'haben', 'hatte', 'hatten', 'welche', 'welcher', 'welches', 'warum', 'noch', 'eigentlich', 'nochmal']);
  const keys = words.filter((w) => !stop.has(w));
  const hits = entries
    .map((e) => ({ e, score: keys.filter((k) => e.line.toLowerCase().includes(k)).length }))
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, 4)
    .map((x) => x.e);
  return {
    answer: hits.length ? 'Ohne KI kann ich nur nach Wörtern suchen. Das hier passt am ehesten:' : 'Dazu habe ich nichts gefunden.',
    hits,
    task: '',
    simple: true,
  };
}

export async function ask(question, user) {
  const q = String(question || '').trim().slice(0, 500);
  if (!q) throw Object.assign(new Error('Bitte eine Frage stellen.'), { status: 400 });
  const entries = collectEntries();
  if (!entries.length) return { question: q, answer: 'Es ist noch nichts eingetragen, das ich durchsuchen könnte.', sources: [], task: '' };
  let r;
  try {
    const out = await askEntries(q, entries.map((e) => ({ key: e.key, text: e.line })), { user, today: berlinToday() });
    const byKey = new Map(entries.map((e) => [e.key, e]));
    r = { answer: out.answer, hits: out.sources.map((k) => byKey.get(k)).filter(Boolean), task: out.task };
  } catch (err) {
    if (!err.missingKey) console.error('Fragen:', err.message);
    r = simpleSearch(q, entries);
  }
  // Keine Aufgabe vorschlagen, die es offen schon gibt.
  const open = new Set(getDb().tasks.filter((t) => !t.done).map((t) => t.title.toLowerCase()));
  const task = r.task && !open.has(r.task.toLowerCase()) ? r.task : '';
  return { question: q, answer: r.answer || 'Dazu habe ich nichts gefunden.', sources: r.hits.map(describe), task, simple: Boolean(r.simple) };
}

/** Alles Gemerkte, neueste zuerst. */
export function memoList() {
  return (getDb().memos || []).slice().sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))
    .map((m) => ({ id: m.id, text: m.text, createdBy: m.createdBy, createdAt: m.createdAt }));
}
