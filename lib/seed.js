// Beim allerersten Start ein paar Beispielaufgaben anlegen.
// Sie erklären nebenbei, wie die App funktioniert, und lassen sich
// wie jede andere Aufgabe abhaken oder löschen.
import { getDb, save } from './store.js';
import { createTask } from './pipeline.js';
import { berlinToday, addDays } from './dates.js';
import { USERS } from './auth.js';

export function seedIfEmpty() {
  const db = getDb();
  if (db.settings.seeded || db.tasks.length) return;
  const a = USERS[0] || 'Wookie';
  const b = USERS[1] || a;
  const today = berlinToday();
  const examples = [
    { title: 'Kästchen links antippen – so fühlt sich „erledigt“ an', by: a },
    { title: 'Mich antippen, dann „Ändern“: Frist, Notiz und wer sich kümmert', by: a, note: 'Hier steht eine Notiz. Du kannst sie unter „Ändern“ anpassen oder löschen.' },
    { title: 'Einfach losreden: mehrere Dinge auf einmal erzählen', by: b, note: 'Unten auf „Einfach losreden“ tippen und alles erzählen, was dir im Kopf herumgeht. Mit Pause kannst du zwischendurch kurz unterbrechen.' },
    { title: 'Unterlage ausprobieren: Screenshot mit QR-Code hochladen', by: a, note: 'Oben auf „Unterlage“ tippen. Die App erkennt den QR-Code und hängt ihn an die passende Aufgabe.' },
    { title: 'Einkaufen: Milch, Eier, Backpapier', by: b, due: today },
    { title: 'Weihnachtskarten an die Familie schicken', by: b, due: addDays(today, 3) },
  ];
  for (const e of examples) {
    const t = createTask({ title: e.title, createdBy: e.by, due: e.due || null, note: e.note || '' });
    t.example = true;
  }
  db.settings.seeded = true;
  save();
}
