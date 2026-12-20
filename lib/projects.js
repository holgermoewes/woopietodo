// Projekte: wiederkehrende Listen zum Abhaken (z. B. „Fahrt in die Heimat“).
// Nur Text und Haken, kein Datum, keine Person. Einträge sind nach Räumen sortiert,
// in denen man packt. Ein Thema („Was müssen wir einpacken?“) füllt die Liste mit
// Vorschlägen von Claude, die man vor dem Übernehmen abwählen kann.
import { getDb, save, newId } from './store.js';
import { projectInput } from './ai.js';

// Reihenfolge wie ein Gang durch die Wohnung; „Vor der Abfahrt“ zum Schluss.
export const ROOMS = ['Schlafzimmer', 'Kinderzimmer', 'Bad', 'Küche', 'Wohnzimmer', 'Arbeitszimmer', 'Flur', 'Keller', 'Auto', 'Vor der Abfahrt'];
const LAST = ['Sonstiges', 'Vor der Abfahrt'];

// Einfaches Einsortieren ohne Claude.
const ROOM_WORDS = [
  ['Bad', /zahn|dusch|shampoo|seife|windel|creme|salbe|medizin|medikament|tablette|pflaster|thermometer|bürste|kamm|haargummi|deo|rasier|kosmetik|schmink|kontaktlinse|feuchttuch|wattest|nagel|föhn|handtuch/i],
  ['Küche', /flasche|fläschchen|milch|brei|löffel|lätzchen|snack|proviant|essen|brot|obst|thermos|becher|dose|kühlbox|teller|besteck/i],
  ['Kinderzimmer', /body|bodys|strampler|schnuller|kuschel|spielzeug|bücher|buch|schlafsack|reisebett|spieluhr|nachtlicht/i],
  ['Schlafzimmer', /socken|unterwäsche|unterhose|pullover|pulli|hose|hemd|bluse|kleid|schlafanzug|pyjama|jacke für|shirt|kleidung|ladekabel|ladegerät|powerbank|brille|schmuck/i],
  ['Flur', /jacke|mütze|handschuh|schal|schuh|stiefel|regenschirm|kinderwagen|trage|schlüssel|geschenk|tasche/i],
  ['Arbeitszimmer', /laptop|ausweis|pass|papiere|unterlagen|tickets|führerschein|krankenkassen|impfpass/i],
  ['Auto', /tanken|kindersitz|babyschale|auto|vignette|parkscheibe/i],
  ['Vor der Abfahrt', /heizung|fenster|müll|pflanzen|gießen|herd|stecker|abschließen|kühlschrank|licht aus|wasser ab/i],
];
export function guessRoom(title) {
  for (const [room, re] of ROOM_WORDS) if (re.test(title)) return room;
  return 'Sonstiges';
}

const cleanTitle = (t) => String(t || '').replace(/\s+/g, ' ').trim().replace(/^[-–•*]\s*/, '').replace(/[.,;]+$/, '').slice(0, 120);
const cleanRoom = (r) => String(r || '').replace(/\s+/g, ' ').trim().slice(0, 40) || 'Sonstiges';
const sameTitle = (a, b) => a.trim().toLowerCase() === b.trim().toLowerCase();

function projects() {
  const db = getDb();
  db.projects ||= [];
  return db.projects;
}

export function findProject(id) {
  return projects().find((p) => p.id === id) || null;
}

/** Räume in sinnvoller Reihenfolge: bekannte zuerst, eigene Gruppen danach, „Sonstiges“ und „Vor der Abfahrt“ zuletzt. */
export function roomOrder(items) {
  const seen = [];
  for (const it of items) if (!seen.includes(it.room)) seen.push(it.room);
  const rank = (r) => {
    if (LAST.includes(r)) return 1000 + LAST.indexOf(r);
    const i = ROOMS.indexOf(r);
    return i >= 0 ? i : 100 + seen.indexOf(r);
  };
  return seen.sort((a, b) => rank(a) - rank(b));
}

export function publicProject(p) {
  return {
    id: p.id, title: p.title, createdAt: p.createdAt, createdBy: p.createdBy, resetAt: p.resetAt || null,
    items: p.items.map((i) => ({ id: i.id, title: i.title, room: i.room, done: i.done, createdAt: i.createdAt })),
  };
}

export function projectsState() {
  return projects().map(publicProject);
}

export function createProject({ title, user }) {
  const p = { id: newId(), title: cleanTitle(title) || 'Neues Projekt', createdAt: new Date().toISOString(), createdBy: user, resetAt: null, items: [] };
  projects().push(p);
  save();
  return p;
}

export function renameProject(p, title) {
  const t = cleanTitle(title);
  if (t) { p.title = t; save(); }
  return p;
}

export function deleteProject(id) {
  const db = getDb();
  db.projects = projects().filter((p) => p.id !== id);
  save();
}

export function resetProject(p) {
  for (const it of p.items) { it.done = false; it.doneAt = null; it.doneBy = null; }
  p.resetAt = new Date().toISOString();
  save();
}

/** Fügt Einträge hinzu; schon vorhandene (gleicher Text) werden übersprungen. */
export function addProjectItems(p, list, user) {
  const added = [];
  for (const raw of list.slice(0, 80)) {
    const title = cleanTitle(raw.title);
    if (!title || p.items.some((i) => sameTitle(i.title, title)) || added.some((i) => sameTitle(i.title, title))) continue;
    const id = typeof raw.id === 'string' && /^[0-9a-f-]{36}$/i.test(raw.id) ? raw.id : newId();
    if (p.items.some((i) => i.id === id)) continue;
    added.push({ id, title, room: raw.room ? cleanRoom(raw.room) : guessRoom(title), done: false, doneAt: null, doneBy: null, createdAt: new Date().toISOString(), createdBy: user });
  }
  p.items.push(...added);
  if (added.length) save();
  return added;
}

export function updateProjectItem(p, itemId, changes, user) {
  const it = p.items.find((i) => i.id === itemId);
  if (!it) return null;
  if (typeof changes.done === 'boolean' && changes.done !== it.done) {
    it.done = changes.done;
    it.doneAt = changes.done ? new Date().toISOString() : null;
    it.doneBy = changes.done ? user : null;
  }
  if (typeof changes.title === 'string' && cleanTitle(changes.title)) it.title = cleanTitle(changes.title);
  if (typeof changes.room === 'string' && changes.room.trim()) it.room = cleanRoom(changes.room);
  save();
  return it;
}

export function deleteProjectItem(p, itemId) {
  const before = p.items.length;
  p.items = p.items.filter((i) => i.id !== itemId);
  if (p.items.length !== before) save();
}

// Ohne Claude: nach Komma, „und“, Zeilen trennen.
export function fallbackItems(text) {
  return String(text)
    .split(/\n+|;|,|\s+und\s+|\s+sowie\s+|(?<=[.!?])\s+/i)
    .map(cleanTitle)
    .filter((t) => t && t.length > 1)
    .map((t) => ({ title: t.charAt(0).toUpperCase() + t.slice(1), room: guessRoom(t) }));
}
const looksLikeTheme = (text) => /\?\s*$|^\s*(was|woran|welche|hilf|schlag|mach mir|erstell)/i.test(text);

/**
 * Verarbeitet, was im Projekt gesagt oder getippt wurde.
 * Einzelne Sachen werden sofort eingetragen. Ein Thema liefert Vorschläge, die erst
 * nach dem Abwählen im Fenster übernommen werden.
 */
export async function handleProjectInput(p, text, user) {
  const t = String(text || '').trim().slice(0, 3000);
  if (!t) throw Object.assign(new Error('Da war nichts zu verstehen.'), { status: 400 });
  const household = String(getDb().settings.household || '').trim();
  let result;
  try {
    result = await projectInput({ text: t, title: p.title, items: p.items, rooms: ROOMS, household, user });
  } catch (err) {
    if (!err.missingKey) console.error('Projekt-Eingabe:', err.message);
    if (looksLikeTheme(t)) {
      throw Object.assign(new Error(err.missingKey
        ? 'Für Vorschläge braucht die App Claude. Einzelne Sachen gehen trotzdem.'
        : 'Gerade kommen keine Vorschläge. Bitte gleich nochmal.'), { status: err.missingKey ? 409 : 502 });
    }
    result = { kind: 'einzeln', items: fallbackItems(t), considered: [] };
  }
  if (result.kind === 'thema') {
    const fresh = result.items.filter((s) => !p.items.some((i) => sameTitle(i.title, s.title)));
    return { kind: 'suggest', text: t, considered: result.considered, suggestions: fresh };
  }
  const added = addProjectItems(p, result.items, user);
  return { kind: 'items', text: t, added: added.map((i) => ({ id: i.id, title: i.title, room: i.room })) };
}
