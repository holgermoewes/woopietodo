// KI-Dienste: Spracherkennung (OpenAI Whisper) und Claude für das Zerlegen
// von Brain-Dumps und das Zuordnen von Unterlagen.
// Ohne Schlüssel läuft die App trotzdem, nur einfacher.
import fs from 'node:fs';
import path from 'node:path';
import { calendarText } from './dates.js';
import { SECTIONS, SECTION_KEYS, looksLikeShopping, splitProducts } from './shop.js';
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
  name: 'eintraege_speichern',
  description: 'Speichert alle Aufgaben, alle Einkäufe und alle Infos zum Merken, die in der Nachricht stecken.',
  input_schema: {
    type: 'object',
    properties: {
      aufgaben: {
        type: 'array',
        description: 'Alles, was zu tun ist, außer etwas einzukaufen.',
        items: {
          type: 'object',
          properties: {
            titel: { type: 'string', description: 'Kurz und als Tätigkeit, z. B. „H&M-Paket zurückschicken“.' },
            frist: { type: 'string', description: 'Datum als YYYY-MM-DD, wenn eins genannt ist oder klar folgt. Sonst leerer String.' },
            notiz: { type: 'string', description: 'Zusatzinfo zu genau dieser Aufgabe: wie, womit oder wo sie erledigt wird, z. B. „Rotes Geschenkband verwenden“. Sonst leerer String.' },
          },
          required: ['titel', 'frist', 'notiz'],
        },
      },
      einkauf: {
        type: 'array',
        description: 'Jedes Produkt einzeln, das gekauft werden soll.',
        items: {
          type: 'object',
          properties: {
            produkt: { type: 'string', description: 'Nur das Produkt, kurz, z. B. „Hühnchen“, „Paprika“, „Riegel“.' },
            menge: { type: 'string', description: 'Menge oder Hinweis, z. B. „600 g“, „2 Stück“, „Bio“. Bei Bestellungen die Liste, z. B. „3× Wasser, 2× Limo“. Sonst leerer String.' },
            abteilung: { type: 'string', enum: SECTION_KEYS, description: 'Abteilung im Supermarkt.' },
          },
          required: ['produkt', 'menge', 'abteilung'],
        },
      },
      merken: {
        type: 'array',
        description: 'Reine Infos zum Merken, die nichts zu tun sind und zu keiner Aufgabe gehören.',
        items: {
          type: 'object',
          properties: {
            text: { type: 'string', description: 'Die Info als kurzer, vollständiger Satz, z. B. „Oma wünscht sich einen Fotokalender mit den Sommerbildern.“' },
          },
          required: ['text'],
        },
      },
    },
    required: ['aufgaben', 'einkauf', 'merken'],
  },
};

export async function splitTasks(text, { user, typed = false }) {
  const sections = SECTIONS.map((x) => `${x.key} = ${x.name}`).join(', ');
  const system = `Du bekommst eine Nachricht von ${user} für die gemeinsame App eines Haushalts (Wookie und Püppi).
Die App hat eine To-do-Liste, eine Einkaufsliste und einen Merkzettel für reine Infos.
Oft ist die Nachricht ein gesprochener „Brain-Dump“ mit vielen Dingen durcheinander, mit Füllwörtern und Gedankensprüngen.

Sortiere alles mit dem Werkzeug ein:
- Was gekauft werden soll, kommt als einzelne Produkte in „einkauf“, nie in die Aufgaben. „Wir brauchen Milch und Eier“ sind zwei Produkte.
- Trenne Produkt und Menge: „600 Gramm Hühnchen“ → Produkt „Hühnchen“, Menge „600 g“. „Zwei Paprika“ → „Paprika“, „2 Stück“.
- Ordne jedes Produkt einer Abteilung zu: ${sections}.
- Ausnahme Bestellungen: Soll etwas bei einem bestimmten Händler, Lieferdienst oder Online-Shop bestellt werden, wird daraus EIN Eintrag in „einkauf“. Produkt ist die Bestellung, die einzelnen Sachen mit Anzahl stehen in der Menge.
  Beispiel: „Schöttel bestellen, dreimal Wasser, zweimal Limo“ → Produkt „Schöttel bestellen“, Menge „3× Wasser, 2× Limo“, Abteilung passend (hier getraenke).
  Beispiel: „Bei Amazon Druckerpatronen und Batterien bestellen“ → Produkt „Amazon bestellen“, Menge „Druckerpatronen, Batterien“.
  Zerlege eine solche Bestellung nie in einzelne Produkte.
- Alles andere ist eine Aufgabe, auch wenn ein Geschäft vorkommt („Paket bei der Post abholen“, „Termin beim Friseur machen“).
- Lass nichts weg. Wenn du unsicher bist, nimm es als Aufgabe auf. Erfinde nichts dazu.
- Aufgaben-Titel kurz auf Deutsch, als Tätigkeit formuliert.
- Rechne Zeitangaben wie „morgen“, „bis Freitag“ oder „nächste Woche Montag“ mit diesem Kalender in ein Datum um:
${calendarText()}
- Wenn kein Zeitpunkt genannt ist, bleibt die Frist leer.
- Notizen: Sagt jemand „Notiz“, „Info dazu“, „Hinweis“ oder „Anmerkung“, gehört alles danach bis zur nächsten Aufgabe in die Notiz der Aufgabe direkt davor, nie in eine eigene Aufgabe.
  Beispiel: „Geschenke für die Kita-Leitung verpacken, Notiz: rotes Geschenkband verwenden“ → Titel „Geschenke für die Kita-Leitung verpacken“, Notiz „Rotes Geschenkband verwenden“.
  Auch ohne solches Wort: Was nur genauer beschreibt, wie, womit, wo oder für wen eine Aufgabe erledigt wird, kommt in deren Notiz, z. B. „das Band liegt im Flurschrank“ oder „der Bon ist in der Küchenschublade“.
  Ist etwas selbst etwas zu tun, ist es eine eigene Aufgabe. Im Zweifel lieber eine eigene Aufgabe.
  Schreib die Notiz kurz und sauber, aber ohne etwas wegzulassen. Ohne Zusatzinfo bleibt die Notiz leer.
- Merken: Reine Infos, die nichts zu tun sind und zu keiner genannten Aufgabe gehören, kommen in „merken“, z. B. „Oma wünscht sich übrigens einen Fotokalender“, „Schulzes hatten Elektro Maier, die waren gut“, „das Sommerfest ist am 27. Juni“.
  Steckt darin etwas zu tun („wir sollen einen Kuchen mitbringen“), ist das eine Aufgabe. Im Zweifel lieber eine Aufgabe. Gehört die Info zu einer Aufgabe aus derselben Nachricht, kommt sie in deren Notiz.${typed ? `
- Diese Nachricht ist getippt, nicht gesprochen. Aufgaben-Titel deshalb Wort für Wort so übernehmen, wie sie dastehen: nicht kürzen, nicht umformulieren, nichts verbessern, auch die Zeitangabe bleibt im Titel. Die Notiz bleibt leer.` : ''}`;
  const input = await callClaude({ system, content: text, tool: SPLIT_TOOL });
  if (!Array.isArray(input.aufgaben) && !Array.isArray(input.einkauf)) throw new Error('Claude hat keine Liste geliefert.');
  return {
    tasks: (input.aufgaben || [])
      .map((a) => ({ titel: String(a?.titel || '').trim().slice(0, 200), frist: String(a?.frist || '').trim(), notiz: String(a?.notiz || '').trim().slice(0, 2000) }))
      .filter((a) => a.titel),
    memos: (input.merken || [])
      .map((m) => String(m?.text || '').trim().slice(0, 1000))
      .filter(Boolean),
    products: (input.einkauf || [])
      .map((p) => ({ name: String(p?.produkt || '').trim(), qty: String(p?.menge || '').trim(), sec: String(p?.abteilung || '') }))
      .filter((p) => p.name),
  };
}

const DUE_TOOL = {
  name: 'fristen_speichern',
  description: 'Speichert zu jeder Zeile, die einen Zeitpunkt nennt, das Datum.',
  input_schema: {
    type: 'object',
    properties: {
      fristen: {
        type: 'array',
        description: 'Nur Zeilen mit einem Zeitpunkt. Leer, wenn keine Zeile einen nennt.',
        items: {
          type: 'object',
          properties: {
            zeile: { type: 'integer', description: 'Nummer der Zeile.' },
            frist: { type: 'string', description: 'Datum als YYYY-MM-DD.' },
          },
          required: ['zeile', 'frist'],
        },
      },
    },
    required: ['fristen'],
  },
};

/**
 * Sucht in getippten Aufgaben nur nach dem Datum. Der Text selbst kommt nie von hier zurück,
 * deshalb kann Claude ihn auch nicht verändern. Liefert je Zeile ein Datum oder ''.
 */
export async function findDueDates(lines) {
  const system = `Du bekommst nummerierte Aufgaben aus einer To-do-Liste. Finde nur heraus, welche davon einen Zeitpunkt nennt („morgen“, „bis Freitag“, „am 12. März“), und rechne ihn mit diesem Kalender in ein Datum um:
${calendarText()}
Nennt eine Zeile keinen Zeitpunkt, lass sie weg. Rate nicht.`;
  const input = await callClaude({ system, content: lines.map((l, i) => `${i + 1}. ${l}`).join('\n'), tool: DUE_TOOL });
  const dues = lines.map(() => '');
  for (const f of Array.isArray(input.fristen) ? input.fristen : []) {
    if (Number.isInteger(f?.zeile) && f.zeile >= 1 && f.zeile <= lines.length) dues[f.zeile - 1] = String(f.frist || '').trim();
  }
  return dues;
}

// Signalwörter für Notizen beim einfachen Zerlegen ohne KI.
const NOTE_WORD = '(?:notiz|info dazu|hinweis|anmerkung)';
const NOTE_LEAD = new RegExp(`^${NOTE_WORD}\\b\\s*[:,.–-]?\\s*(.*)$`, 'i');
const NOTE_MID = new RegExp(`^(.+?)[\\s,;.–-]+${NOTE_WORD}\\b\\s*[:,.–-]?\\s*(.*)$`, 'i');

/** Einfache Trennung ohne KI: nach Zeilen, Sätzen und „und dann“. */
export function fallbackSplit(text) {
  const parts = String(text)
    .split(/\n+|;|(?<=[.!?])\s+|,?\s+(?:und dann noch|und dann|und außerdem|und ausserdem|außerdem|ausserdem|und noch|dann noch|ach ja,? und|ach ja)\s+/i)
    .map((s) => s.replace(/^[\s,–-]+|[\s.,!?]+$/g, ''))
    .filter((s) => s.length > 2);
  const tasks = [];
  const products = [];
  let noteNext = false; // „…, Notiz.“ am Satzende: der nächste Satz ist die Notiz.
  const addNote = (t, text) => {
    const n = text.replace(/^[\s,:–-]+|[\s,]+$/g, '');
    if (!n) return;
    const nice = n.charAt(0).toUpperCase() + n.slice(1);
    t.notiz = (t.notiz ? `${t.notiz} ${nice}` : nice).slice(0, 2000);
  };
  for (let part of parts) {
    const last = tasks[tasks.length - 1];
    if (noteNext && last) { noteNext = false; addNote(last, part); continue; }
    noteNext = false;
    // Satz, der mit dem Signalwort beginnt: gehört zur Aufgabe davor.
    const lead = part.match(NOTE_LEAD);
    if (lead && last) {
      if (lead[1].trim()) addNote(last, lead[1]); else noteNext = true;
      continue;
    }
    // Signalwort mitten im Satz: „Geschenke verpacken, Notiz: rotes Band“.
    let note = '';
    const mid = part.match(NOTE_MID);
    if (mid) {
      part = mid[1];
      if (mid[2].trim()) note = mid[2]; else noteNext = true;
    }
    const order = part.match(/^\s*(?:bei\s+)?([\wäöüÄÖÜß.&-]+)\s+bestellen\s*[:,]?\s+(.{3,})$/i);
    if (order) {
      const qty = order[2].replace(/\b(ein|zwei|drei|vier|fünf|sechs|sieben|acht|neun|zehn)mal\b/gi, (m, n) => `${['ein', 'zwei', 'drei', 'vier', 'fünf', 'sechs', 'sieben', 'acht', 'neun', 'zehn'].indexOf(n.toLowerCase()) + 1}×`)
        .replace(/\s+und\s+/gi, ', ').replace(/(\d+×)\s+/g, '$1 ').replace(/\s*,\s*/g, ', ').replace(/(\S)\s+(\d+×)/g, '$1, $2')
        .replace(/(^|, |× )(\p{Ll})/gu, (m, pre, c) => pre + c.toUpperCase());
      products.push({ name: `${order[1].charAt(0).toUpperCase()}${order[1].slice(1)} bestellen`, qty: qty.slice(0, 80) });
      continue;
    }
    const shopping = part.match(/^\s*(einkaufen|einkauf|kaufen|besorgen)\s*[:\-–]\s*(.+)$/i);
    if (shopping) { products.push(...splitProducts(shopping[2])); continue; }
    if (looksLikeShopping(part)) { products.push(...splitProducts(part)); continue; }
    if (part.length > 3) {
      const t = { titel: (part.charAt(0).toUpperCase() + part.slice(1)).slice(0, 200), frist: '', notiz: '' };
      if (note) addNote(t, note);
      tasks.push(t);
    }
  }
  return { tasks, products, memos: [] };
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

// ---------- Fragen an alles Eingetragene ----------

const ASK_TOOL = {
  name: 'antwort_geben',
  description: 'Beantwortet die Frage nur aus den gegebenen Einträgen.',
  input_schema: {
    type: 'object',
    properties: {
      antwort: { type: 'string', description: 'Kurze Antwort auf Deutsch, 1 bis 3 Sätze. Steht nichts dazu in den Einträgen, sag das ehrlich.' },
      quellen: { type: 'array', items: { type: 'string' }, description: 'Kennungen (z. B. „e12“) der Einträge, auf die sich die Antwort stützt, die wichtigste zuerst. Höchstens 4. Leer, wenn nichts passt.' },
      aufgabe: { type: 'string', description: 'Nur wenn sich aus der Antwort klar etwas zu tun ergibt, das noch nicht als offene Aufgabe existiert: ein kurzer Aufgaben-Titel, z. B. „Fotokalender für Oma bestellen“. Sonst leerer String.' },
    },
    required: ['antwort', 'quellen', 'aufgabe'],
  },
};

/** Beantwortet eine Frage aus den Einträgen des Haushalts. entries: [{ key, text }] */
export async function askEntries(question, entries, { user, today }) {
  const system = `Du bist das Gedächtnis der Haushalts-App von Wookie und Püppi. ${user} stellt eine Frage.
Beantworte sie nur aus den Einträgen unten: Aufgaben (offen oder erledigt), gemerkte Infos, Eingesprochenes und Unterlagen.
Heute ist ${today}. Sprich ${user} mit „du“ an, die beiden zusammen mit „ihr“.
Nenne Datum, Namen und Zahlen genau so, wie sie in den Einträgen stehen. Erfinde nichts dazu.
Steht nichts Passendes in den Einträgen, antworte: „Dazu habe ich nichts gefunden.“ und lass die Quellen leer.

Einträge (Kennung | Art | Datum | Wer | Inhalt):
${entries.map((e) => `${e.key} | ${e.text}`).join('\n')}`;
  const input = await callClaude({ system, content: question, tool: ASK_TOOL, maxTokens: 800 });
  return {
    answer: String(input.antwort || '').trim().slice(0, 1500),
    sources: (Array.isArray(input.quellen) ? input.quellen : []).map(String).slice(0, 4),
    task: String(input.aufgabe || '').trim().slice(0, 200),
  };
}

// ---------- Projekte: Listen zum Abhaken ----------

const PROJECT_TOOL = {
  name: 'projekt_eintraege',
  description: 'Trägt einzelne genannte Sachen in die Liste ein oder schlägt zu einem Thema eine Liste vor.',
  input_schema: {
    type: 'object',
    properties: {
      art: { type: 'string', enum: ['einzeln', 'thema'], description: '„einzeln“, wenn konkrete Sachen genannt sind. „thema“, wenn ein Thema, eine Frage oder ein Auftrag genannt ist, zu dem du eine Liste vorschlagen sollst.' },
      eintraege: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            text: { type: 'string', description: 'Kurz und allgemein, z. B. „Wechselkleidung für Max“, „Zahnbürsten und Zahnpasta“. Keine erfundenen Mengen oder Anzahlen.' },
            raum: { type: 'string', description: 'Raum, in dem man die Sache packt oder erledigt, bzw. eine kurze Gruppe.' },
          },
          required: ['text', 'raum'],
        },
      },
      beruecksichtigt: { type: 'array', items: { type: 'string' }, description: 'Nur bei „thema“: 3 bis 7 kurze Stichworte, woran du gedacht hast, z. B. „Baby“, „mit dem Auto“, „Winter“. Sonst leer.' },
    },
    required: ['art', 'eintraege', 'beruecksichtigt'],
  },
};

/** Was in einem Projekt gesagt oder getippt wurde: einzelne Sachen oder ein Thema für Vorschläge. */
export async function projectInput({ text, title, items, rooms, household, user }) {
  const today = new Intl.DateTimeFormat('de-DE', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Europe/Berlin' }).format(new Date());
  const have = items.length ? items.map((i) => `- ${i.title} (${i.room})`).join('\n') : '(noch leer)';
  const system = `Du hilfst in der Haushalts-App von Wookie und Püppi bei einer Liste zum Abhaken. ${user} spricht oder tippt im Projekt „${title}“.
Heute ist ${today}.
Haushalt: ${household || 'nicht angegeben'}

Auf der Liste steht schon:
${have}

Entscheide, was gemeint ist:
- Nennt die Nachricht konkrete Sachen („Windeln, Schnuller und das Reisebett“), ist die Art „einzeln“: jede genannte Sache ein Eintrag, nichts dazuerfinden, nichts weglassen.
- Ist sie ein Thema, eine Frage oder ein Auftrag („Was müssen wir für die Fahrt nach Hause einpacken?“, „Haben wir noch was vergessen?“), ist die Art „thema“: Schlag eine vollständige, praktische Liste vor, passend zum Haushalt, zur Jahreszeit, zum Anlass und zum Namen des Projekts. Nur, was noch nicht auf der Liste steht, auch nicht mit anderen Worten.

Für alle Einträge:
- Kurz und allgemein. Keine erfundenen Mengen, Anzahlen oder Tage: „Wechselkleidung für Max“, nicht „Wechselkleidung, 3×“. Eine Menge nur, wenn die Nachricht sie selbst nennt.
- Betrifft etwas nur eine Person aus dem Haushalt, nenn sie beim Namen. Rechne Alter aus Geburtsdaten selbst aus.
- Zusammengehöriges in einen Eintrag („Zahnbürsten und Zahnpasta“). Nichts doppelt.
- Raum: Bei Packlisten der Raum, in dem man die Sache packt: ${rooms.join(', ')}. „Vor der Abfahrt“ für Dinge, die man vor dem Losfahren erledigt (Heizung runter, Fenster zu). Passt die Liste nicht zu Räumen (z. B. „Weihnachten vorbereiten“), nimm wenige kurze Gruppen wie „Einkaufen“ oder „Basteln“.
- Bei „thema“ höchstens 60 Einträge.`;
  const input = await callClaude({ system, content: text, tool: PROJECT_TOOL, maxTokens: 3000 });
  const kind = input.art === 'thema' ? 'thema' : 'einzeln';
  return {
    kind,
    items: (Array.isArray(input.eintraege) ? input.eintraege : [])
      .map((e) => ({ title: String(e?.text || '').trim().slice(0, 120), room: String(e?.raum || '').trim().slice(0, 40) }))
      .filter((e) => e.title)
      .slice(0, 80),
    considered: kind === 'thema' ? (Array.isArray(input.beruecksichtigt) ? input.beruecksichtigt : []).map((s) => String(s).trim().slice(0, 40)).filter(Boolean).slice(0, 8) : [],
  };
}
