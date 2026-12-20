// WoopieTodo – Himmel nach Tageszeit (seit 0.7.0, Entwurf „Himmel C“ im Canvas)
// Der Hintergrund folgt dem Sonnenstand über Ingolstadt: Nacht mit Sternen und Mond, Dämmerung,
// Sonnenaufgang, blauer Tag mit wanderndem Sonnenschein, Abendrot. Dazu Jahreszeiten-Tönung,
// Schleierwolken und das Wetter, das der Server mitliefert (state.weather.kind).
// Alles wird im Browser aus der Uhrzeit berechnet, es geht also auch ohne Netz.
// Geht etwas schief, schaltet sich der Himmel ab und es bleibt der gewohnte Petrol-Hintergrund.

const LAT = 48.7665;
const LON = 11.4258;
const TZ = 'Europe/Berlin';

// Farben je Phase (oben, Mitte, unten), Sterne 0..1, Tageslicht 0..1. Werte wie im Entwurf.
const PHASES = [
  { name: 'Nacht', at: (sr) => sr - 100, c: ['#0A1330', '#132245', '#1C2D58'], stars: 1, day: 0 },
  { name: 'Morgendämmerung', at: (sr) => sr - 45, c: ['#0F1C42', '#2B3B6E', '#7D6A92'], stars: 0.55, day: 0.1 },
  { name: 'Sonnenaufgang', at: (sr) => sr, c: ['#1B2C60', '#B98472', '#F6C24F'], stars: 0.12, day: 0.35 },
  { name: 'Morgen', at: (sr) => sr + 60, c: ['#3D6EA8', '#A8C4DB', '#F6E3A4'], stars: 0, day: 0.75 },
  { name: 'Vormittag', at: (sr) => sr + 150, c: ['#4A8BCB', '#9DC7E7', '#E9F2EE'], stars: 0, day: 1 },
  { name: 'Mittag', at: (sr, ss) => (sr + ss) / 2, c: ['#2C7DD2', '#6CB0EA', '#CFE7F6'], stars: 0, day: 1 },
  { name: 'Nachmittag', at: (sr, ss) => ss - 90, c: ['#4A84C0', '#97BEDD', '#F2E5C4'], stars: 0, day: 0.9 },
  { name: 'Sonnenuntergang', at: (sr, ss) => ss, c: ['#30467A', '#B47F74', '#EE9C5C'], stars: 0, day: 0.45 },
  { name: 'Abendrot', at: (sr, ss) => ss + 20, c: ['#283263', '#A24E6C', '#E15B38'], stars: 0.1, day: 0.3 },
  { name: 'Abenddämmerung', at: (sr, ss) => ss + 50, c: ['#141D45', '#3A3166', '#74405F'], stars: 0.5, day: 0.1 },
  { name: 'Nacht', at: (sr, ss) => ss + 95, c: ['#0A1330', '#132245', '#1C2D58'], stars: 1, day: 0 },
];
const SOFT = ['#F5F2EA', '#E3E9E6', '#CCDADD']; // Petrol zart: Entwurf B mischt jede Phase damit
const SEASON_TINT = [[15, '#D2DFEA'], [105, '#DCEAD3'], [196, '#F6E5C4'], [288, '#F2D7A6'], [380, '#D2DFEA']];
const GREY_DAY = ['#C6D0D8', '#D1D8DD', '#D9DEE1'];
const GREY_NIGHT = ['#1D2430', '#252D39', '#2F3745'];
const WEATHER = {
  sonnig: { k: 0, starsK: 1, sunK: 1, moonK: 1, clouds: 2, cloudA: 0.5, precip: '' },
  wolkig: { k: 0.2, starsK: 0.5, sunK: 0.65, moonK: 0.7, clouds: 6, cloudA: 0.8, precip: '' },
  bedeckt: { k: 0.68, starsK: 0, sunK: 0.08, moonK: 0, clouds: 7, cloudA: 0.55, precip: '' },
  regen: { k: 0.8, dayG: ['#8D98A4', '#A3ACB5', '#B5BCC3'], nightG: ['#171C23', '#1F252D', '#293038'], starsK: 0, sunK: 0, moonK: 0, clouds: 7, cloudA: 0.42, precip: 'rain' },
  schnee: { k: 0.72, dayG: ['#CBD3DA', '#DADFE3', '#E7E9EB'], nightG: ['#232A34', '#2D3540', '#3A414C'], starsK: 0, sunK: 0.05, moonK: 0, clouds: 6, cloudA: 0.5, precip: 'snow' },
};
const CLOUDS = [
  { top: 13, w: 210, dur: 150, del: 20 }, { top: 46, w: 260, dur: 190, del: 120 },
  { top: 28, w: 180, dur: 130, del: 70 }, { top: 66, w: 240, dur: 170, del: 10 },
  { top: 8, w: 300, dur: 210, del: 160 }, { top: 37, w: 220, dur: 160, del: 40 }, { top: 56, w: 280, dur: 200, del: 95 },
];
const DARK = '#2C3440';
const LIGHT = '#F5F2EA';
// Texte, die direkt auf dem Himmel stehen: kräftig oder gedämpft
const STRONG = ['#greeting', '.group-title', '#h-got', '.tab[aria-pressed="true"]', '.proj-title', '.proj-head .icon-btn', '.room-title'];
const SOFTER = ['#sub', '.fold', '#shop-line', '.small-eyebrow', '.side-info p', '.tab[aria-pressed="false"]', '.ptr-text',
  '.proj-hint', '.proj-progress', '.room-count', '.room-head .chev'];

// ---------- Farben ----------
const hex = (c) => [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16));
const toHex = (a) => '#' + a.map((v) => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, '0')).join('');
const mix = (a, b, t) => { const x = hex(a), y = hex(b); return toHex(x.map((v, i) => v + (y[i] - v) * t)); };
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
function lum(c) {
  const [r, g, b] = hex(c).map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
const contrast = (a, b) => { const x = lum(a), y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
const bestInk = (bg) => (contrast(bg, DARK) >= contrast(bg, LIGHT) ? DARK : LIGHT);
const softInk = (bg) => (bestInk(bg) === DARK ? '#4A5059' : 'rgba(245,242,234,.85)');
const colorAt = (cols, f) => (f <= 0.55 ? mix(cols[0], cols[1], f / 0.55) : mix(cols[1], cols[2], (f - 0.55) / 0.45));
function soften(p) {
  const k = 0.12 + 0.46 * p.day;
  return p.c.map((c, i) => mix(c, p.day > 0.2 ? SOFT[i] : '#3A4D63', p.day > 0.2 ? k : 0.18));
}

// ---------- Sonne und Mond über Ingolstadt ----------
const minuteFmt = new Intl.DateTimeFormat('en-GB', { timeZone: TZ, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const dayFmt = new Intl.DateTimeFormat('sv-SE', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' });
function berlinMinutes(d) {
  const [h, m] = minuteFmt.format(d).split(':').map(Number);
  return h * 60 + m;
}
export function sunDay(d) {
  const [y, mo, da] = dayFmt.format(d).split('-').map(Number);
  const n = Math.round((Date.UTC(y, mo - 1, da) - Date.UTC(y, 0, 0)) / 864e5);
  const g = (2 * Math.PI / 365) * (n - 1);
  const eq = 229.18 * (0.000075 + 0.001868 * Math.cos(g) - 0.032077 * Math.sin(g) - 0.014615 * Math.cos(2 * g) - 0.040849 * Math.sin(2 * g));
  const dec = 0.006918 - 0.399912 * Math.cos(g) + 0.070257 * Math.sin(g) - 0.006758 * Math.cos(2 * g)
    + 0.000907 * Math.sin(2 * g) - 0.002697 * Math.cos(3 * g) + 0.00148 * Math.sin(3 * g);
  const lat = LAT * Math.PI / 180;
  const ha = Math.acos(Math.cos(90.833 * Math.PI / 180) / (Math.cos(lat) * Math.cos(dec)) - Math.tan(lat) * Math.tan(dec)) * 180 / Math.PI;
  // Abstand Berlin–UTC an diesem Tag (Winter 60, Sommer 120 Minuten)
  let off = berlinMinutes(d) - (d.getUTCHours() * 60 + d.getUTCMinutes());
  if (off > 720) off -= 1440;
  if (off < -720) off += 1440;
  let tint = SEASON_TINT[0][1];
  for (let i = 0; i < SEASON_TINT.length - 1; i++) {
    const [a, ca] = SEASON_TINT[i], [b, cb] = SEASON_TINT[i + 1];
    const day = n < 15 ? n + 365 : n;
    if (day >= a && day < b) { tint = mix(ca, cb, (day - a) / (b - a)); break; }
  }
  return { sr: 720 - 4 * (LON + ha) - eq + off, ss: 720 - 4 * (LON - ha) - eq + off, max: 90 - LAT + dec * 180 / Math.PI, tint };
}
export function moonPhase(d) {
  const ref = Date.UTC(2000, 0, 6, 18, 14) / 864e5; // ein Neumond
  const p = ((d.getTime() / 864e5 - ref) / 29.530588853) % 1;
  return p < 0 ? p + 1 : p;
}
function sunElev(m, s) {
  if (m >= s.sr && m <= s.ss) return s.max * Math.sin(Math.PI * (m - s.sr) / (s.ss - s.sr));
  return m < s.sr ? -(s.sr - m) / 5 : -(m - s.ss) / 5;
}

// Alles, was der Himmel zu einem Zeitpunkt zeigt
export function skyAt(d, kind) {
  const s = sunDay(d);
  const m = berlinMinutes(d);
  const W = WEATHER[kind] || WEATHER.sonnig;
  const ks = PHASES.map((p) => ({ ...p, t: p.at(s.sr, s.ss), cols: soften(p) }));
  let cols = ks[0].cols, stars = 1, day = 0, name = 'Nacht';
  if (m >= ks[0].t && m < ks[ks.length - 1].t) {
    for (let i = 0; i < ks.length - 1; i++) {
      const a = ks[i], b = ks[i + 1];
      if (m >= a.t && m < b.t) {
        const t = (m - a.t) / (b.t - a.t), q = t * t * (3 - 2 * t);
        cols = a.cols.map((c, j) => mix(c, b.cols[j], q));
        stars = a.stars + (b.stars - a.stars) * q;
        day = a.day + (b.day - a.day) * q;
        name = t < 0.5 ? a.name : b.name;
        break;
      }
    }
  }
  cols = cols.map((c) => mix(c, s.tint, 0.16 * day));
  if (W.k) {
    const dg = W.dayG || GREY_DAY, ng = W.nightG || GREY_NIGHT;
    cols = cols.map((c, i) => mix(c, mix(ng[i], dg[i], day), W.k));
  }
  // Sonnenschein: wandert von links nach rechts, im Winter tief, im Sommer hoch
  const e = sunElev(m, s);
  const warm = clamp(1 - e / 12, 0, 1);
  const sun = {
    x: 6 + 88 * clamp((m - s.sr) / (s.ss - s.sr), -0.06, 1.06),
    y: 90 - (e / 70) * 75,
    op: clamp((e + 3) / 8, 0, 1) * 0.9 * W.sunK,
    rgb: [255, Math.round(247 - 57 * warm), Math.round(226 - 116 * warm)].join(','),
  };
  // Mond: zieht nachts rechts oben vorbei, in seiner echten Phase
  const len = s.sr + 1440 - s.ss;
  const f = ((((m - s.ss) % 1440) + 1440) % 1440) / len;
  const moon = {
    x: 54 + 34 * clamp(f, 0, 1),
    y: 20 - 4 * Math.sin(Math.PI * clamp(f, 0, 1)),
    op: f <= 1 ? clamp(1.6 - day * 3.2, 0, 1) * W.moonK : 0,
    phase: moonPhase(d),
  };
  return { cols, stars: stars * W.starsK, day, name, sun, moon, W };
}

function moonPath(phase) {
  const r = 13, cx = 15, cy = 15, k = Math.cos(2 * Math.PI * phase), rx = Math.abs(k * r).toFixed(2);
  const top = `${cx} ${cy - r}`, bot = `${cx} ${cy + r}`;
  return phase <= 0.5
    ? `M ${top} A ${r} ${r} 0 0 1 ${bot} A ${rx} ${r} 0 0 ${k > 0 ? 0 : 1} ${top}`
    : `M ${top} A ${r} ${r} 0 0 0 ${bot} A ${rx} ${r} 0 0 ${k > 0 ? 1 : 0} ${top}`;
}

// ---------- Zeichnen ----------
let root = null;
let on = false;
let broken = false;
let kind = null;
let current = null;
let precipKind = '';
let timer = null;
let frame = 0;
const painted = new Set();

function el(tag, cls) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  return e;
}

function build() {
  root = el('div');
  root.id = 'sky';
  root.setAttribute('aria-hidden', 'true');
  const sun = el('div', 'sky-sun');
  const stars = el('div', 'sky-stars');
  let x = 7;
  const rnd = () => { x = (x * 16807) % 2147483647; return x / 2147483647; };
  for (let i = 0; i < 46; i++) {
    const s = el('span', 'sky-star');
    const size = rnd() < 0.15 ? 2.4 : rnd() < 0.5 ? 1.7 : 1.2;
    s.style.cssText = `left:${(rnd() * 100).toFixed(1)}%;top:${(rnd() * 62).toFixed(1)}%;width:${size}px;height:${size}px;animation-delay:-${(rnd() * 4).toFixed(2)}s;--o:${(0.55 + rnd() * 0.45).toFixed(2)}`;
    stars.append(s);
  }
  const ns = 'http://www.w3.org/2000/svg';
  const moon = document.createElementNS(ns, 'svg');
  moon.setAttribute('viewBox', '0 0 30 30');
  moon.setAttribute('class', 'sky-moon');
  const disc = document.createElementNS(ns, 'circle');
  disc.setAttribute('cx', '15'); disc.setAttribute('cy', '15'); disc.setAttribute('r', '13'); disc.setAttribute('fill', 'rgba(255,255,255,.10)');
  const lit = document.createElementNS(ns, 'path');
  lit.setAttribute('fill', '#F4F0E2');
  moon.append(disc, lit);
  const clouds = el('div', 'sky-clouds');
  for (const q of CLOUDS) {
    const c = el('span', 'sky-cloud');
    c.style.cssText = `top:${q.top}%;width:${q.w}px;height:${Math.round(q.w * 0.34)}px;animation-duration:${q.dur}s;animation-delay:-${q.del}s`;
    clouds.append(c);
  }
  const precip = el('div', 'sky-precip');
  root.append(sun, stars, moon, clouds, precip);
  document.body.prepend(root);
  root.parts = { sun, stars, moon, lit, clouds, precip };
}

function makePrecip(k) {
  const box = root.parts.precip;
  box.replaceChildren();
  precipKind = k;
  if (!k) return;
  const phone = innerWidth < 900;
  const n = k === 'rain' ? (phone ? 40 : 70) : (phone ? 30 : 46);
  let x = 11;
  const r = () => { x = (x * 16807) % 2147483647; return x / 2147483647; };
  for (let i = 0; i < n; i++) {
    const p = el('span', k === 'rain' ? 'sky-drop' : 'sky-flake');
    if (k === 'rain') {
      p.style.cssText = `left:${(r() * 100).toFixed(1)}%;animation-duration:${(0.75 + r() * 0.4).toFixed(2)}s;animation-delay:-${(r() * 1.2).toFixed(2)}s;opacity:${(0.35 + r() * 0.45).toFixed(2)}`;
    } else {
      const s = (3 + r() * 3).toFixed(1);
      p.style.cssText = `left:${(r() * 100).toFixed(1)}%;top:${(r() * 100 - 4).toFixed(1)}%;width:${s}px;height:${s}px;animation-duration:${(9 + r() * 7).toFixed(1)}s;animation-delay:-${(r() * 16).toFixed(1)}s;opacity:${(0.6 + r() * 0.4).toFixed(2)}`;
    }
    box.append(p);
  }
}

function setThemeColor(c) {
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', c);
}

function draw() {
  const sky = skyAt(new Date(), kind);
  current = sky;
  const [top, mid, bot] = sky.cols;
  const P = root.parts;
  root.style.background = `linear-gradient(180deg, ${top} 0%, ${mid} 55%, ${bot} 100%)`;
  const c = sky.sun.rgb;
  P.sun.style.cssText = `left:${sky.sun.x.toFixed(1)}%;top:${sky.sun.y.toFixed(1)}%;opacity:${sky.sun.op.toFixed(2)};`
    + `background:radial-gradient(circle, rgba(${c},1) 0%, rgba(${c},.6) 14%, rgba(${c},.2) 38%, rgba(${c},0) 68%)`;
  P.stars.style.opacity = sky.stars.toFixed(2);
  P.moon.style.cssText = `left:${sky.moon.x.toFixed(1)}%;top:${sky.moon.y.toFixed(1)}%;opacity:${sky.moon.op.toFixed(2)}`;
  P.lit.setAttribute('d', moonPath(sky.moon.phase));
  const grey = sky.W.k > 0.5;
  const cc = [0, 1, 2].map((i) => Math.round([150, 162, 182][i] + ((grey ? [232, 236, 240] : [255, 255, 255])[i] - [150, 162, 182][i]) * sky.day)).join(',');
  P.clouds.style.setProperty('--c', cc);
  P.clouds.style.setProperty('--a', (sky.W.cloudA * (0.35 + 0.65 * sky.day)).toFixed(2));
  [...P.clouds.children].forEach((e, i) => { e.hidden = i >= sky.W.clouds; });
  if (sky.W.precip !== precipKind) makePrecip(sky.W.precip);
  const body = document.body;
  body.style.backgroundColor = top;
  body.style.setProperty('--sky-bottom', colorAt(sky.cols, 0.97));
  setThemeColor(top);
  paint();
}

// Schrift auf dem Himmel: je nach Farbe genau dahinter dunkel oder hell
function paint() {
  frame = 0;
  if (!on || !current) return;
  const H = innerHeight || 1;
  const at = (e) => { const r = e.getBoundingClientRect(); return colorAt(current.cols, clamp((r.top + r.height / 2) / H, 0, 1)); };
  for (const sel of STRONG) for (const e of document.querySelectorAll(sel)) { e.style.color = bestInk(at(e)); painted.add(e); }
  for (const sel of SOFTER) for (const e of document.querySelectorAll(sel)) { e.style.color = softInk(at(e)); painted.add(e); }
  const tabs = document.querySelector('.tabs');
  if (tabs) {
    const r = tabs.getBoundingClientRect();
    const bar = colorAt(current.cols, clamp((r.top + r.height / 2) / H, 0, 1));
    document.body.style.setProperty('--sky-bar', bar);
    document.body.style.setProperty('--sky-line', bestInk(bar) === DARK ? '#E2DACB' : 'rgba(245,242,234,.22)');
    // Milchglas nur, wenn das Band klebt und Karten darunter liegen
    tabs.classList.toggle('sky-glass', scrollY > 0 && r.top <= 1);
  }
  const comp = document.querySelector('.composer');
  if (comp) {
    const below = document.documentElement.scrollHeight - (scrollY + innerHeight) > 2;
    comp.classList.toggle('sky-glass', below);
  }
  const pnew = document.querySelector('body.proj-list .proj-new');
  if (pnew) pnew.classList.toggle('sky-glass', getComputedStyle(pnew).position === 'fixed' && document.documentElement.scrollHeight - (scrollY + innerHeight) > 2);
}
const schedulePaint = () => { if (on && !frame) frame = requestAnimationFrame(paint); };

function clear() {
  for (const e of painted) e.style.color = '';
  painted.clear();
  const body = document.body;
  body.classList.remove('sky');
  body.style.backgroundColor = '';
  for (const v of ['--sky-bottom', '--sky-bar', '--sky-line']) body.style.removeProperty(v);
  for (const e of document.querySelectorAll('.sky-glass')) e.classList.remove('sky-glass');
  setThemeColor('#F5F2EA');
}

function safely(fn) {
  try { fn(); } catch (err) {
    broken = true;
    console.warn('Himmel abgeschaltet:', err);
    try { clear(); } catch { /* egal */ }
  }
}

function tick() { if (on) safely(draw); }

let watching = false;
function watch() {
  if (watching) return;
  watching = true;
  addEventListener('scroll', schedulePaint, { passive: true });
  addEventListener('resize', () => { if (on) { safely(() => { makePrecip(precipKind); draw(); }); } });
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') tick(); });
  const page = document.querySelector('.page');
  if (page && 'MutationObserver' in window) {
    new MutationObserver(schedulePaint).observe(page, { childList: true, subtree: true, attributes: true, attributeFilter: ['aria-pressed', 'hidden'] });
  }
  timer = setInterval(tick, 60 * 1000);
}

// Aus app.js nach jedem neuen Stand: an/aus je Person und das Wetter vom Server
export function updateSky(state) {
  if (broken || !state) return;
  const want = state.prefs?.sky !== false;
  const k = state.weather?.kind && WEATHER[state.weather.kind] ? state.weather.kind : null;
  if (want === on && k === kind && root) return;
  kind = k;
  safely(() => {
    if (want) {
      if (!root) build();
      on = true;
      document.body.classList.add('sky');
      watch();
      draw();
    } else {
      on = false;
      clear();
    }
  });
}

export function skyIsOn() { return on && !broken; }
