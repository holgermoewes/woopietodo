// Anmeldung: ein gemeinsames Haushalts-Passwort, dazu wählt man seinen Namen.
// Die Anmeldung bleibt ein Jahr gespeichert, damit Tablet und Handys
// nicht ständig fragen.
import crypto from 'node:crypto';

export const USERS = (process.env.USERS || 'Wookie,Püppi')
  .split(',').map((s) => s.trim()).filter(Boolean);

const PASSWORD = (process.env.APP_PASSWORD || '').trim();
let SECRET = (process.env.SESSION_SECRET || '').trim();
if (!SECRET) {
  SECRET = crypto.randomBytes(32).toString('hex');
  console.warn('SESSION_SECRET fehlt: nach jedem Neustart muss man sich neu anmelden.');
}
if (!PASSWORD) {
  console.warn('APP_PASSWORD fehlt: niemand kann sich anmelden, bis es gesetzt ist.');
}

const COOKIE = 'kl_session';
const ONE_YEAR = 365 * 24 * 60 * 60 * 1000;

function sign(value) {
  return crypto.createHmac('sha256', SECRET).update(value).digest('base64url');
}

export function checkPassword(input) {
  if (!PASSWORD) return false;
  const a = crypto.createHash('sha256').update(String(input ?? '')).digest();
  const b = crypto.createHash('sha256').update(PASSWORD).digest();
  return crypto.timingSafeEqual(a, b);
}

export function setSession(req, res, user) {
  const value = `${encodeURIComponent(user)}.${Date.now()}`;
  res.cookie(COOKIE, `${value}.${sign(value)}`, {
    httpOnly: true,
    sameSite: 'lax',
    secure: req.secure,
    maxAge: ONE_YEAR,
    path: '/',
  });
}

export function clearSession(res) {
  res.clearCookie(COOKIE, { path: '/' });
}

export function readSession(req) {
  const raw = (req.headers.cookie || '')
    .split(';').map((s) => s.trim())
    .find((s) => s.startsWith(`${COOKIE}=`));
  if (!raw) return null;
  const token = decodeURIComponent(raw.slice(COOKIE.length + 1));
  const lastDot = token.lastIndexOf('.');
  if (lastDot < 0) return null;
  const value = token.slice(0, lastDot);
  const sig = token.slice(lastDot + 1);
  const expected = sign(value);
  if (sig.length !== expected.length) return null;
  if (!crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) return null;
  const user = decodeURIComponent(value.split('.')[0]);
  return USERS.includes(user) ? user : null;
}

// Bremse gegen Passwort-Raten: höchstens 10 Fehlversuche in 15 Minuten.
const attempts = new Map();
export function tooManyAttempts(ip) {
  const entry = attempts.get(ip);
  if (!entry) return false;
  if (Date.now() > entry.until) {
    attempts.delete(ip);
    return false;
  }
  return entry.count >= 10;
}
export function noteFailedAttempt(ip) {
  const entry = attempts.get(ip);
  if (!entry || Date.now() > entry.until) {
    attempts.set(ip, { count: 1, until: Date.now() + 15 * 60 * 1000 });
  } else {
    entry.count += 1;
  }
}
