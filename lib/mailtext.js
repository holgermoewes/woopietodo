// Mailtext zum Anzeigen kürzen: ohne Links, Bildplatzhalter, Weiterleitungs-Köpfe und Fußzeilen.
// Claude bekommt weiterhin den vollen Text; das hier ist nur für „Mail lesen“.

const HEADER = /^(von|from|an|to|cc|bcc|betreff|subject|datum|date|gesendet|sent|antwort an|reply-to)\s*:/i;
const FORWARD = /^(-{2,}\s*)?(anfang der weitergeleiteten (nachricht|e-mail)|begin forwarded message|forwarded message|weitergeleitete nachricht|original message|ursprüngliche nachricht)\b.*$/i;
const FOOTER = /^(impressum|datenschutz|datenschutzerklärung|abmelden|abbestellen|newsletter abbestellen|folge uns|follow us|©|\(c\)|copyright|alle rechte vorbehalten|diese (e-)?mail wurde automatisch|bitte antworte(n sie)? nicht|this (e-)?mail was sent|you are receiving|du erhältst diese|sie erhalten diese|wenn du keine e-mails|unsubscribe|handelsregister|geschäftsführ|amtsgericht|ust-?id)/i;
const MARKER = /^--- Weitergeleitete Mail: .*---$/;

export function cleanMailText(text, max = 1200) {
  let t = String(text || '')
    .replace(/\r\n?/g, '\n')
    .replace(/[​-‏⁠﻿­]/g, '')
    .replace(/<(https?:|mailto:)[^>\s]*>/gi, '') // „Rücksendung starten <https://…>“
    .replace(/\[(image|bild|cid):[^\]]*\]/gi, '')
    .replace(/\(\s*https?:\/\/[^)\s]+\s*\)/gi, '');
  const out = [];
  let chars = 0;
  for (const raw of t.split('\n')) {
    const line = raw.replace(/[ \t ]+/g, ' ').trim();
    if (!line) { if (out.length && out[out.length - 1] !== '') out.push(''); continue; }
    if (/^(https?:\/\/|www\.)\S+$/i.test(line)) continue; // nur ein Link
    if (/^[\W_]+$/.test(line)) continue; // nur Striche, Punkte, Sternchen
    if (FORWARD.test(line) || HEADER.test(line) || MARKER.test(line)) continue;
    if (FOOTER.test(line) && chars > 150) break;
    out.push(line);
    chars += line.length;
  }
  while (out.length && out[out.length - 1] === '') out.pop();
  let result = out.join('\n');
  if (result.length > max) {
    const cut = result.slice(0, max);
    const nl = cut.lastIndexOf('\n');
    result = `${(nl > max * 0.6 ? cut.slice(0, nl) : cut).trimEnd()} …`;
  }
  return result;
}
