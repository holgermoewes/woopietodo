// Schlüssel aus den Render-Einstellungen lesen und prüfen.
// Entfernt typische Kopierfehler (Leerzeichen, Zeilenumbrüche, Anführungszeichen,
// ein vorangestelltes „Bearer“) und meldet beim Start, was gefunden wurde,
// ohne den Schlüssel selbst preiszugeben.

export function cleanKey(value) {
  if (!value) return '';
  return String(value)
    .replace(/^\s*Bearer\s+/i, '')
    .replace(/^["'„“”‚‘’\s]+|["'„“”‚‘’\s]+$/g, '')
    .replace(/\s+/g, '');
}

const KEYS = {
  OPENAI_API_KEY: { label: 'Spracherkennung (OpenAI)', min: 21, looksRight: (k) => k.startsWith('sk-') && !k.startsWith('sk-ant-') },
  ANTHROPIC_API_KEY: { label: 'Claude', min: 21, looksRight: (k) => k.startsWith('sk-ant-') },
  MAILTRAP_API_TOKEN: { label: 'Mailtrap', min: 11, looksRight: (k) => !k.startsWith('sk-') },
};

/** Liefert den bereinigten Schlüssel oder null, wenn er fehlt oder ein Platzhalter ist. */
export function readKey(name) {
  const k = cleanKey(process.env[name]);
  return k.length >= KEYS[name].min ? k : null;
}

function guessOwner(k) {
  if (k.startsWith('sk-ant-')) return 'ein Claude-Schlüssel';
  if (k.startsWith('sk-')) return 'ein OpenAI-Schlüssel';
  if (/^[0-9a-f]{32}$/i.test(k)) return 'ein Mailtrap-Token';
  return null;
}

/** Schreibt beim Start eine kurze Übersicht ins Render-Log. */
export function logKeyStatus() {
  const raw = (name) => String(process.env[name] || '');
  for (const [name, info] of Object.entries(KEYS)) {
    const k = cleanKey(raw(name));
    let msg;
    if (!raw(name).trim()) msg = 'fehlt (nicht gesetzt)';
    else if (k.length < info.min) msg = `nicht gesetzt (Platzhalter mit ${k.length} Zeichen)`;
    else {
      msg = `gefunden (${k.length} Zeichen, beginnt mit „${k.slice(0, 4)}…“)`;
      if (cleanKey(raw(name)) !== raw(name).trim()) msg += ', Leerzeichen oder Anführungszeichen wurden entfernt';
      if (!info.looksRight(k)) {
        const owner = guessOwner(k);
        msg += owner ? ` – ACHTUNG: sieht aus wie ${owner}, vertauscht?` : ' – ACHTUNG: ungewöhnliches Format';
      }
    }
    console.log(`Einstellung ${name} (${info.label}): ${msg}`);
  }
}
