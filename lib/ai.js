// KI-Dienste: Spracherkennung (OpenAI Whisper) und Claude für das Zerlegen
// von Brain-Dumps und das Zuordnen von Unterlagen.
// Ohne Schlüssel läuft die App trotzdem, nur einfacher.
import fs from 'node:fs';
import path from 'node:path';
import { calendarText } from './dates.js';
import { readKey } from './keys.js';

// Platzhalter wie „-“ zählen als „kein Schlüssel“.
const ANTHROPIC_KEY = readKey('ANTHROPIC_API_KEY');
const OPENAI_KEY = readKey('OPENAI_API_KEY');
const CLAUDE_MODEL = process.env.CLAUDE_MODEL || 'claude-haiku-5-5';
const TRANSCRIBE_MODEL = process.env.TRANSCRIBE_MODEL || 'whisper-1';
const ANTHROPIC_BASE = process.env.ANTHROPIC_API_BASE || 'https://api.anthropic.com';
const OPENAI_BASE = process.env.OPENAI_API_BASE || 'https://api.openai.com';

// Letzter Fehler bei Claude, damit die App ihn anzeigen kann (statt still auszuweichen).
let claudeProblem = null;

export function aiStatus() {
  return { voice: Boolean(OPENAI_KEY), claude: Boolean(ANTHROPIC_KEY), claudeError: claudeProblem?.message || null };
}

/** Macht aus einer API-Fehlermeldung einen verständlichen Satz. */
export function explainClaudeError(err) {
  const m = String(err?.message || err || '');
  if (err?.missingKey) return 'Claude ist nicht eingerichtet (ANTHROPIC_API_KEY fehlt).';
  if (/credit balance|billing|purchase credits/i.test(m)) return 'Das Claude-API-Konto hat kein Guthaben. Bitte in der Claude Console unter Billing Guthaben aufladen.';
  if (/HTTP 401|authentication_error|invalid x-api-key/i.test(m)) return 'Claude lehnt den Schlüssel ab (ANTHROPIC_API_KEY prüfen).';
  if (/HTTP 403|permission_error/i.test(m)) return 'Der Claude-Schlüssel hat keine Berechtigung für dieses Modell.';
  if (/HTTP 404|not_found_error|model:/i.test(m)) return `Das Claude-Modell „${CLAUDE_MODEL}“ ist für diesen Schlüssel nicht verfügbar.`;
  if (/HTTP 429|rate_limit/i.test(m)) return 'Claude ist gerade überlastet (zu viele Anfragen). Später nochmal versuchen.';
  if (/HTTP 529|overloaded/i.test(m)) return 'Claude ist gerade überlastet. Später nochmal versuchen.';
  if (/timeout|aborted/i.test(m)) return 'Claude hat zu lange nicht geantwortet.';
  return `Claude-Fehler: ${m.slice(0, 200)}`;
}

/** Kurzer Test beim Start: Funktioniert der Claude-Schlüssel wirklich? */
export async function checkClaude() {
  if (!ANTHROPIC_KEY) return;
  try {
    const res = await fetch(`${ANTHROPIC_BASE}/v1/messages`, {
      method: 'POST',
      headers: { 'x-api-key': ANTHROPIC_KEY, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
      body: JSON.stringify({ model: CLAUDE_MODEL, max_tokens: 5, messages: [{ role: 'user', content: 'Sag nur: ok' }] }),
      signal: AbortSignal.timeout(30_000),
    });
    const body = await res.text();
    if (!res.ok) throw httpError('Claude', res, body);
    claudeProblem = null;
    console.log(`Claude: Schlüssel funktioniert (Modell ${CLAUDE_MODEL}).`);
  } catch (err) {
    claudeProblem = { message: explainClaudeError(err), at: new Date().toISOString() };
    console.error(`Claude-Test fehlgeschlagen: ${err.message}`);
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function withRetry(fn, tries = 3) {
  let last;
  for (let i = 0; i < tries; i++) {
    try {
      return await fn();
    } catch (err) {
      last = err;
      if (err.noRetry) break;
      await sleep(1500 * (i + 1));
    }
  }
  throw last;
}

function httpError(label, res, body) {
  const err = new Error(`${label}: HTTP ${res.status} ${body.slice(0, 300)}`);
  err.noRetry = res.status >= 400 && res.status < 500 && res.status !== 429;
  return err;
}

function missing(what) {
  const err = new Error(`${what} ist nicht eingerichtet.`);
  err.noRetry = true;
  err.missingKey = true;
  return err;
}

/** Wandelt eine Aufnahme in Text um. */
export async function transcribe(filePath, mime) {
  if (!OPENAI_KEY) throw missing('Die Spracherkennung (OPENAI_API_KEY)');
  const buf = await fs.promises.readFile(filePath);
  return withRetry(async () => {
    const form = new FormData();
    form.append('file', new Blob([buf], { type: mime }), path.basename(filePath));
    form.append('model', TRANSCRIBE_MODEL);
    form.append('language', 'de');
    form.append('prompt', 'Haushalt, To-do-Liste, Einkaufen, Kita, Rücksendung, Paket, Termin, Wookie, Püppi.');
    const res = await fetch(`${OPENAI_BASE}/v1/audio/transcriptions`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${OPENAI_KEY}` },
      body: form,
      signal: AbortSignal.timeout(180_000),
    });
    const body = await res.text();
    if (!res.ok) throw httpError('Spracherkennung', res, body);
    return String(JSON.parse(body).text || '').trim();
  });
}

/** Ruft Claude mit einem erzwungenen Werkzeug auf und liefert dessen Eingabe zurück. */
async function callClaude(args) {
  if (!ANTHROPIC_KEY) throw missing('Claude (ANTHROPIC_API_KEY)');
  try {
    const out = await callClaudeOnce(args);
    claudeProblem = null;
    return out;
  } catch (err) {
    claudeProblem = { message: explainClaudeError(err), at: new Date().toISOString() };
    throw err;
  }
}

async function callClaudeOnce({ system, content, tool, maxTokens = 2000 }) {
  return withRetry(async () => {
    const res = await fetch(`${ANTHROPIC_BASE}/v1/messages`, {
      method: 'POST',
      headers: {
        'x-api-key': ANTHROPIC_KEY,
        'anthropic-version': '2023-06-01',
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        model: CLAUDE_MODEL,
        max_tokens: maxTokens,
        system,
        tools: [tool],
        tool_choice: { type: 'tool', name: tool.name },
        messages: [{ role: 'user', content }],
      }),
      signal: AbortSignal.timeout(90_000),
    });
    const body = await res.text();
    if (!res.ok) throw httpError('Claude', res, body);
    const block = (JSON.parse(body).content || []).find((b) => b.type === 'tool_use');
    if (!block?.input) throw new Error('Claude hat keine verwertbare Antwort geliefert.');
    return block.input;
  });
}

// ---------- Brain-Dump zerlegen ----------

const SPLIT_TOOL = {
  name: 'aufgaben_speichern',
  description: 'Speichert alle Aufgaben, die in der Nachricht stecken.',
  input_schema: {
    type: 'object',
    properties: {
      aufgaben: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            titel: { type: 'string', description: 'Kurz und als Tätigkeit, z. B. „H&M-Paket zurückschicken“.' },
            frist: { type: 'string', description: 'Datum als YYYY-MM-DD, wenn eins genannt ist oder klar folgt. Sonst leerer String.' },
          },
          required: ['titel', 'frist'],
        },
      },
    },
    required: ['aufgaben'],
  },
};

export async function splitTasks(text, { user }) {
  const system = `Du bekommst eine Nachricht von ${user} für die gemeinsame To-do-Liste eines Haushalts (Wookie und Püppi).
Oft ist es ein gesprochener „Brain-Dump“ mit vielen Dingen durcheinander, mit Füllwörtern und Gedankensprüngen.

Mach daraus einzelne Aufgaben und speichere sie mit dem Werkzeug.
- Lass nichts weg. Wenn du unsicher bist, ob etwas eine Aufgabe ist, nimm es auf.
- Erfinde nichts dazu.
- Trenne verschiedene Dinge, fasse aber eine Einkaufsliste zu einer Aufgabe zusammen, z. B. „Einkaufen: Milch, Brot, Eier“.
- Titel kurz auf Deutsch, als Tätigkeit formuliert.
- Rechne Zeitangaben wie „morgen“, „bis Freitag“ oder „nächste Woche Montag“ mit diesem Kalender in ein Datum um:
${calendarText()}
- Wenn kein Zeitpunkt genannt ist, bleibt die Frist leer.`;
  const input = await callClaude({ system, content: text, tool: SPLIT_TOOL });
  if (!Array.isArray(input.aufgaben)) throw new Error('Claude hat keine Aufgabenliste geliefert.');
  return input.aufgaben
    .map((a) => ({ titel: String(a?.titel || '').trim().slice(0, 200), frist: String(a?.frist || '').trim() }))
    .filter((a) => a.titel);
}

/** Einfache Trennung ohne KI: nach Zeilen, Sätzen und „und dann“. */
export function fallbackSplit(text) {
  return String(text)
    .split(/\n+|;|(?<=[.!?])\s+|,?\s+(?:und dann noch|und dann|und außerdem|und ausserdem|außerdem|ausserdem|und noch|dann noch)\s+/i)
    .map((s) => s.replace(/^[\s,–-]+|[\s.,!?]+$/g, ''))
    .filter((s) => s.length > 3)
    .map((s) => ({ titel: (s.charAt(0).toUpperCase() + s.slice(1)).slice(0, 200), frist: '' }));
}

// ---------- Unterlagen zuordnen ----------

const DOC_TOOL = {
  name: 'unterlage_zuordnen',
  description: 'Ordnet eine Unterlage einer offenen Aufgabe zu oder schlägt eine neue Aufgabe vor.',
  input_schema: {
    type: 'object',
    properties: {
      aufgabe_id: { type: 'string', description: 'ID der passenden offenen Aufgabe. Leerer String, wenn keine wirklich passt.' },
      neue_aufgabe: { type: 'string', description: 'Titel für eine neue Aufgabe, falls keine passt, z. B. „Jacke an Zalando zurückschicken“. Sonst leerer String.' },
      art: { type: 'string', description: 'Was die Unterlage ist, 1–3 Wörter, z. B. „Rücksende-QR-Code“, „Rechnung“, „Terminbestätigung“, „Elternbrief“.' },
      frist: { type: 'string', description: 'Frist oder Termin aus der Unterlage als YYYY-MM-DD, sonst leerer String.' },
      kurz: { type: 'string', description: 'Ein kurzer Satz, was in der Unterlage steht.' },
    },
    required: ['aufgabe_id', 'neue_aufgabe', 'art', 'frist', 'kurz'],
  },
};

/**
 * Entscheidet, wozu eine Unterlage gehört.
 * parts: [{ type: 'text'|'image'|'pdf', text?, base64?, mediaType? }]
 */
export async function classifyDocument({ parts, openTasks, user }) {
  const taskList = openTasks.length
    ? openTasks.map((t) => `- ${t.id}: ${t.title}${t.due ? ` (Frist ${t.due})` : ''}`).join('\n')
    : '(keine offenen Aufgaben)';
  const system = `Du hilfst bei der gemeinsamen To-do-Liste von Wookie und Püppi. ${user} hat eine Unterlage geschickt (weitergeleitete Mail oder Screenshot), oft mit einem QR-Code für eine Rücksendung oder einem Termin.

Prüfe, ob sie zu einer dieser offenen Aufgaben gehört:
${taskList}

Regeln:
- Ordne nur zu, wenn es wirklich dieselbe Sache ist, z. B. gleicher Händler bei einer Rücksendung.
- Passt keine Aufgabe, schlag einen kurzen Titel für eine neue Aufgabe vor, als Tätigkeit formuliert.
- Heute und die nächsten Tage:
${calendarText()}`;
  const content = [];
  for (const p of parts) {
    if (p.type === 'text') content.push({ type: 'text', text: p.text.slice(0, 12000) });
    if (p.type === 'image') content.push({ type: 'image', source: { type: 'base64', media_type: p.mediaType, data: p.base64 } });
    if (p.type === 'pdf') content.push({ type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: p.base64 } });
  }
  content.push({ type: 'text', text: 'Ordne diese Unterlage mit dem Werkzeug zu.' });
  const r = await callClaude({ system, content, tool: DOC_TOOL, maxTokens: 800 });
  const known = openTasks.some((t) => t.id === r.aufgabe_id);
  return {
    taskId: known ? r.aufgabe_id : null,
    newTitle: String(r.neue_aufgabe || '').trim().slice(0, 200),
    kind: String(r.art || '').trim().slice(0, 40),
    due: String(r.frist || '').trim(),
    summary: String(r.kurz || '').trim().slice(0, 300),
  };
}

/** Einfache Zuordnung ohne KI: gemeinsame Wörter zwischen Betreff und Aufgabentitel. */
export function fallbackClassify({ text, openTasks }) {
  const norm = (s) => String(s).toLowerCase().replace(/ß/g, 'ss').normalize('NFD').replace(/[̀-ͯ]/g, '');
  const words = new Set(norm(text).split(/[^a-z0-9&]+/).filter((w) => w.length >= 4 || w.includes('&')));
  const GENERIC = new Set(['rucksendung', 'bestellung', 'paket', 'termin', 'rechnung', 'ihre', 'deine', 'unsere', 'heute', 'morgen', 'bitte', 'danke']);
  let best = null;
  for (const t of openTasks) {
    const hits = norm(t.title).split(/[^a-z0-9&]+/).filter((w) => words.has(w) && !GENERIC.has(w)).length;
    if (hits && (!best || hits > best.hits)) best = { id: t.id, hits };
  }
  return { taskId: best?.id || null, newTitle: '', kind: '', due: '', summary: '' };
}
