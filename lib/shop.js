// Einkaufsliste: Produkte mit Menge, sortiert wie ein typischer Supermarkt.
// Abgehakte Produkte liegen „im Wagen“, bis jemand den Wagen leert.
// Beim Leeren merkt sich die App, was gekauft wurde (für Vorschläge).
import { getDb, save, newId } from './store.js';

/** Reihenfolge wie im typischen Supermarkt. */
export const SECTIONS = [
  { key: 'obst', name: 'Obst & Gemüse' },
  { key: 'brot', name: 'Brot & Backwaren' },
  { key: 'milch', name: 'Milch, Käse & Eier' },
  { key: 'fleisch', name: 'Fleisch & Fisch' },
  { key: 'nudeln', name: 'Nudeln, Reis & Co.' },
  { key: 'konserven', name: 'Konserven' },
  { key: 'backen', name: 'Backen, Öl & Gewürze' },
  { key: 'kaffee', name: 'Kaffee & Frühstück' },
  { key: 'suess', name: 'Süßes & Snacks' },
  { key: 'getraenke', name: 'Getränke' },
  { key: 'tk', name: 'Tiefkühl' },
  { key: 'drogerie', name: 'Drogerie & Haushalt' },
  { key: 'sonst', name: 'Sonstiges' },
];
export const SECTION_KEYS = SECTIONS.map((s) => s.key);

// Stichwörter für die Zuordnung ohne KI. Reihenfolge zählt: Konserven zuerst,
// damit „passierte Tomaten“ nicht beim Gemüse landet.
const WORDS = {
  konserven: 'passierte tomatenmark konserve konserven dose dosen mais kichererbsen bohnen thunfisch kokosmilch brühe gewürzgurken oliven',
  obst: 'apfel äpfel banane bananen birne birnen paprika tomate tomaten gurke gurken salat zwiebel zwiebeln kartoffel kartoffeln karotte karotten möhren möhre zucchini brokkoli blumenkohl avocado zitrone zitronen limette beeren erdbeeren himbeeren heidelbeeren trauben knoblauch ingwer kräuter petersilie basilikum schnittlauch pilze champignons spinat lauch obst gemüse mandarinen orangen clementinen kiwi mango ananas melone radieschen sellerie kohlrabi kürbis süßkartoffel',
  brot: 'brot brötchen semmeln toast toastbrot brezel brezeln baguette croissant croissants laugen kuchen wraps tortillas knäckebrot zwieback',
  milch: 'milch hafermilch vollmilch butter joghurt quark sahne schmand käse gouda emmentaler feta mozzarella parmesan eier ei frischkäse margarine pudding skyr kefir buttermilch',
  fleisch: 'hühnchen hähnchen huhn hähnchenbrust putenbrust pute hack hackfleisch rind rinderhack schwein schnitzel wurst salami schinken lachs fisch garnelen speck würstchen aufschnitt bratwurst steak',
  nudeln: 'nudeln spaghetti penne fusilli lasagne reis basmati couscous bulgur linsen quinoa gnocchi',
  backen: 'mehl zucker puderzucker salz pfeffer öl olivenöl rapsöl essig backpapier backpulver hefe gewürze paprikapulver zimt senf ketchup mayo mayonnaise vanillezucker speisestärke soße sauce',
  kaffee: 'erdnussbutter müsli haferflocken cornflakes marmelade konfitüre honig nutella kaffee kaffeebohnen espresso tee kakao',
  suess: 'riegel müsliriegel schokolade kekse chips gummibärchen nüsse erdnüsse salzstangen bonbons kaugummi',
  getraenke: 'wasser sprudel mineralwasser saft orangensaft apfelsaft apfelschorle schorle bier wein sekt cola limo limonade',
  tk: 'tiefkühl tk pizza pommes eis erbsen fischstäbchen tiefkühlgemüse',
  drogerie: 'zahnpasta zahnbürste zahnseide shampoo duschgel seife klopapier toilettenpapier küchenrolle taschentücher spülmittel spülmaschinentabs tabs waschmittel weichspüler müllbeutel schwämme deo windeln feuchttücher creme sonnencreme rasierer batterien alufolie frischhaltefolie gefrierbeutel',
};
const WORD_SETS = Object.entries(WORDS).map(([key, list]) => [key, list.split(' ')]);

function shop() {
  const db = getDb();
  db.shop ||= {};
  db.shop.items ||= [];
  db.shop.got ||= [];
  db.shop.history ||= {};
  db.shop.learned ||= {};
  return db.shop;
}

const keyOf = (name) => String(name || '').trim().toLowerCase().replace(/\s+/g, ' ');

export function cleanName(name) {
  const s = String(name || '').replace(/\s+/g, ' ').trim().slice(0, 80);
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/** Abteilung raten: erst das Gelernte, dann Stichwörter. */
export function guessSection(name) {
  const learned = shop().learned[keyOf(name)];
  if (learned) return learned;
  const words = keyOf(name).split(/[\s-]+/);
  // erst genaue Treffer, dann Wortenden („Hafermilch“ → Milch)
  for (const [key, set] of WORD_SETS) if (words.some((w) => set.includes(w))) return key;
  for (const [key, set] of WORD_SETS) if (words.some((w) => set.some((s) => s.length > 4 && w.endsWith(s)))) return key;
  return 'sonst';
}

function pickSection(name, suggested) {
  const learned = shop().learned[keyOf(name)];
  if (learned) return learned;
  if (SECTION_KEYS.includes(suggested) && suggested !== 'sonst') return suggested;
  return guessSection(name);
}

/**
 * Produkte hinzufügen. Steht ein Produkt schon auf der Liste, wird es nicht doppelt
 * angelegt; eine neue Menge ersetzt die alte.
 * Rückgabe: { added: [item], merged: [item] }
 */
export function addItems(list, { user, captureId = null }) {
  const s = shop();
  const added = [];
  const merged = [];
  for (const raw of list) {
    const name = cleanName(raw.name);
    if (!name) continue;
    const qty = String(raw.qty || '').replace(/\s+/g, ' ').trim().slice(0, 40);
    const same = s.items.find((x) => keyOf(x.name) === keyOf(name));
    if (same) {
      if (qty && qty !== same.qty) { same.qty = qty; same.changedAt = new Date().toISOString(); }
      merged.push(same);
      continue;
    }
    const item = {
      id: raw.id || newId(), name, qty, sec: pickSection(name, raw.sec),
      addedBy: user, addedAt: new Date().toISOString(), captureId,
    };
    s.items.push(item);
    added.push(item);
  }
  return { added, merged };
}

/** Abhaken: kommt in den Wagen. Doppelt abhaken schadet nicht. */
export function checkItem(id, user) {
  const s = shop();
  const i = s.items.findIndex((x) => x.id === id);
  if (i < 0) return s.got.some((x) => x.id === id);
  const [item] = s.items.splice(i, 1);
  s.got.unshift({ ...item, gotAt: new Date().toISOString(), gotBy: user });
  return true;
}

/** Aus dem Wagen zurück auf die Liste. */
export function undoItem(id) {
  const s = shop();
  const i = s.got.findIndex((x) => x.id === id);
  if (i < 0) return s.items.some((x) => x.id === id);
  const [item] = s.got.splice(i, 1);
  delete item.gotAt;
  delete item.gotBy;
  s.items.push(item);
  return true;
}

export function findItem(id) {
  const s = shop();
  return s.items.find((x) => x.id === id) || s.got.find((x) => x.id === id) || null;
}

/** Name, Menge oder Abteilung ändern. Eine geänderte Abteilung merkt sich die App. */
export function updateItem(id, changes) {
  const item = findItem(id);
  if (!item) return null;
  if (typeof changes.name === 'string' && cleanName(changes.name)) item.name = cleanName(changes.name);
  if (typeof changes.qty === 'string') item.qty = changes.qty.replace(/\s+/g, ' ').trim().slice(0, 40);
  if (typeof changes.sec === 'string' && SECTION_KEYS.includes(changes.sec)) {
    if (changes.sec !== item.sec) shop().learned[keyOf(item.name)] = changes.sec;
    item.sec = changes.sec;
  }
  item.changedAt = new Date().toISOString();
  return item;
}

export function deleteItem(id) {
  const s = shop();
  const before = s.items.length + s.got.length;
  s.items = s.items.filter((x) => x.id !== id);
  s.got = s.got.filter((x) => x.id !== id);
  return s.items.length + s.got.length < before;
}

/** Wagen leeren und dabei merken, was gekauft wurde. */
export function clearGot() {
  const s = shop();
  const n = s.got.length;
  for (const it of s.got) {
    const k = keyOf(it.name);
    const h = s.history[k] || { name: it.name, count: 0 };
    h.name = it.name;
    h.sec = it.sec;
    h.qty = it.qty || h.qty || '';
    h.count += 1;
    h.lastAt = it.gotAt || new Date().toISOString();
    s.history[k] = h;
  }
  s.got = [];
  // Verlauf begrenzen: die 150 häufigsten behalten.
  const keys = Object.keys(s.history);
  if (keys.length > 150) {
    keys.sort((a, b) => s.history[a].count - s.history[b].count || String(s.history[a].lastAt).localeCompare(String(s.history[b].lastAt)));
    for (const k of keys.slice(0, keys.length - 150)) delete s.history[k];
  }
  return n;
}

/** Vorschläge: oft gekaufte Produkte, die gerade nicht auf der Liste stehen. */
export function suggestions(limit = 8) {
  const s = shop();
  const onList = new Set([...s.items, ...s.got].map((x) => keyOf(x.name)));
  return Object.entries(s.history)
    .filter(([k]) => !onList.has(k))
    .sort(([, a], [, b]) => b.count - a.count || String(b.lastAt).localeCompare(String(a.lastAt)))
    .slice(0, limit)
    .map(([, h]) => ({ name: h.name, qty: h.qty || '', sec: h.sec || guessSection(h.name) }));
}

export function shopState() {
  const s = shop();
  return {
    sections: SECTIONS,
    items: s.items,
    got: s.got,
    suggestions: suggestions(),
  };
}

// ---------- Zerlegen ohne KI ----------

const NUM = { ein: '1', eine: '1', einen: '1', zwei: '2', drei: '3', vier: '4', fünf: '5', sechs: '6', sieben: '7', acht: '8', neun: '9', zehn: '10', zwölf: '12' };
const UNIT = {
  g: 'g', gr: 'g', gramm: 'g', kg: 'kg', kilo: 'kg', kilogramm: 'kg', l: 'l', liter: 'l', ml: 'ml',
  stück: 'Stück', stk: 'Stück', packung: 'Packung', packungen: 'Packungen', pck: 'Packung', päckchen: 'Päckchen',
  dose: 'Dose', dosen: 'Dosen', flasche: 'Flasche', flaschen: 'Flaschen', kiste: 'Kiste', kisten: 'Kisten',
  bund: 'Bund', becher: 'Becher', glas: 'Glas', gläser: 'Gläser', tüte: 'Tüte', tüten: 'Tüten', netz: 'Netz',
};

/** „600 Gramm Hühnchen“ → { name: 'Hühnchen', qty: '600 g' } */
export function parseProduct(raw) {
  let text = String(raw)
    .replace(/^(\s*(ach ja|achso|und|also|ähm|äh|ok|okay|dann)\b[,\s]*)+/i, '')
    .replace(/\b(ist|sind) (alle|leer)\b|\b(ist|sind) aus\b/gi, ' ')
    .replace(/\b(wir brauchen( noch)?|ich brauche( noch)?|brauchen( noch)?|bitte|noch|kaufen|besorgen|mitbringen|einkaufen)\b/gi, ' ')
    .replace(/\s+/g, ' ').trim();
  let qty = '';
  const m = text.match(/^(\d+(?:[.,]\d+)?|ein|eine|einen|zwei|drei|vier|fünf|sechs|sieben|acht|neun|zehn|zwölf)\s*(g|gr|gramm|kg|kilo|kilogramm|l|liter|ml|stück|stk|packungen?|pck\.?|päckchen|dosen?|flaschen?|kisten?|bund|becher|gläser|glas|tüten?|netz)?\.?\s+(.+)$/i);
  if (m) {
    const n = NUM[m[1].toLowerCase()] || m[1];
    const u = m[2] ? (UNIT[m[2].toLowerCase().replace('.', '')] || m[2]) : (n === '1' ? '' : 'Stück');
    qty = u ? `${n} ${u}` : '';
    text = m[3];
  }
  text = text.replace(/^(eine?n?|der|die|das|etwas|paar|ein paar)\s+/i, '').trim();
  return { name: cleanName(text), qty };
}

const TASK_WORDS = /(anrufen|termin|zurückschicken|zurückbringen|abholen|abgeben|bezahlen|überweisen|schicken|reparieren|buchen|kündigen|erledigen|aufräumen|rausstellen|rausbringen|putzen|waschen|bestellen|mitgeben|vereinbaren|nachfragen|fragen|arzt|ausfüllen|unterschreiben|beantragen|zahlen|einpacken|vorbereiten)/i;
const SHOP_HINT = /(kaufen|besorgen|einkaufen|wir brauchen|ich brauche|ist alle|sind alle|leer)/i;

/** Ohne KI: Ist das eher ein Einkauf? Im Zweifel eine Aufgabe, damit nichts untergeht. */
export function looksLikeShopping(text) {
  if (TASK_WORDS.test(text)) return false;
  const products = splitProducts(text);
  if (!products.length || products.some((p) => p.name.split(' ').length > 4)) return false;
  if (SHOP_HINT.test(text)) return true;
  const known = products.filter((p) => guessSection(p.name) !== 'sonst').length;
  return known >= Math.ceil(products.length / 2);
}

/** Teilt „Milch, Eier und Backpapier“ in einzelne Produkte. */
export function splitProducts(text) {
  return String(text)
    .split(/\s*(?:,|;|\n|\s\+\s|\bund\b|\bsowie\b)\s*/i)
    .map((x) => x.trim().replace(/[.!?]+$/, ''))
    .filter((x) => x.length > 1 && !/^(ach ja|achso|also|ähm|äh|ok|okay)$/i.test(x))
    .map(parseProduct)
    .filter((p) => p.name);
}

const SHOPPING_TASK = /^\s*(einkaufen|einkauf|einkaufsliste|kaufen|besorgen)\s*[:\-–]\s*(.+)$/i;

/** Einmalig: alte Aufgaben wie „Einkaufen: Milch, Eier“ in Kacheln umwandeln. */
export function migrateShoppingTasks() {
  const db = getDb();
  if (db.settings.shopMigrated) return;
  let moved = 0;
  for (const t of db.tasks.filter((x) => !x.done && SHOPPING_TASK.test(x.title))) {
    if (t.attachments?.length || (t.note && !t.example)) continue;
    const products = splitProducts(t.title.match(SHOPPING_TASK)[2]);
    if (!products.length) continue;
    addItems(products, { user: t.createdBy });
    db.tasks.splice(db.tasks.indexOf(t), 1);
    moved += 1;
  }
  db.settings.shopMigrated = true;
  save();
  if (moved) console.log(`Einkaufsliste: ${moved} Einkaufs-Aufgabe(n) in Kacheln umgewandelt.`);
}
