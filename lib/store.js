// Speicher: eine JSON-Datei plus Ordner für Aufnahmen und Unterlagen.
// Auf Render liegt alles auf der dauerhaften Festplatte (DATA_DIR=/var/data).
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { berlinToday } from './dates.js';

export const DATA_DIR = process.env.DATA_DIR || path.resolve('data');
export const AUDIO_DIR = path.join(DATA_DIR, 'audio');
export const FILES_DIR = path.join(DATA_DIR, 'files');
const BACKUP_DIR = path.join(DATA_DIR, 'backups');
const DB_FILE = path.join(DATA_DIR, 'db.json');

for (const dir of [AUDIO_DIR, FILES_DIR, BACKUP_DIR]) fs.mkdirSync(dir, { recursive: true });

let db = {};
if (fs.existsSync(DB_FILE)) {
  try {
    db = JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
  } catch (err) {
    const broken = `${DB_FILE}.kaputt-${Date.now()}`;
    fs.copyFileSync(DB_FILE, broken);
    console.error(`db.json war nicht lesbar und liegt jetzt unter ${broken}`, err);
    db = {};
  }
}
db.tasks ||= [];
db.captures ||= [];
db.imports ||= [];
db.memos ||= []; // „Gemerkt“: reine Infos, die man später erfragt
db.settings ||= {};

export function getDb() {
  return db;
}

export function newId() {
  return crypto.randomUUID();
}

const saveListeners = [];
/** Wird nach jedem Speichern aufgerufen (z. B. für den Kalender-Abgleich). */
export function onSave(fn) {
  saveListeners.push(fn);
}

/** Speichert sicher: erst in eine Hilfsdatei, dann umbenennen. */
export function save() {
  const tmp = `${DB_FILE}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(db, null, 1));
  fs.renameSync(tmp, DB_FILE);
  backupOncePerDay();
  for (const fn of saveListeners) {
    try { fn(); } catch (err) { console.error('Nach dem Speichern:', err.message); }
  }
}

// Einmal am Tag eine Kopie, die letzten 14 Tage werden behalten.
function backupOncePerDay() {
  const target = path.join(BACKUP_DIR, `db-${berlinToday()}.json`);
  if (fs.existsSync(target)) return;
  fs.copyFileSync(DB_FILE, target);
  const old = fs.readdirSync(BACKUP_DIR).filter((f) => f.startsWith('db-')).sort();
  for (const f of old.slice(0, Math.max(0, old.length - 14))) {
    fs.rmSync(path.join(BACKUP_DIR, f), { force: true });
  }
}
