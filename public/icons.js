// Kleine SVG-Icons, als Text, damit sie überall eingefügt werden können.

const PAW = (fill) => `<svg viewBox="0 0 24 24" fill="${fill}" aria-hidden="true"><ellipse cx="6.3" cy="9.6" rx="1.9" ry="2.4"/><ellipse cx="10" cy="6.4" rx="1.9" ry="2.4"/><ellipse cx="14" cy="6.4" rx="1.9" ry="2.4"/><ellipse cx="17.7" cy="9.6" rx="1.9" ry="2.4"/><path d="M12 11.5c-3 0-5.6 3.4-5.6 5.8 0 1.7 1.4 2.6 3 2.6 1.1 0 1.8-.5 2.6-.5s1.5.5 2.6.5c1.6 0 3-.9 3-2.6 0-2.4-2.6-5.8-5.6-5.8z"/></svg>`;
const FLOWER = (fill) => `<svg viewBox="0 0 24 24" aria-hidden="true"><g fill="${fill}"><circle cx="12" cy="6.8" r="3.3"/><circle cx="16.9" cy="10.4" r="3.3"/><circle cx="15.1" cy="16.2" r="3.3"/><circle cx="8.9" cy="16.2" r="3.3"/><circle cx="7.1" cy="10.4" r="3.3"/></g><circle cx="12" cy="12" r="2.4" fill="#F6C77D"/></svg>`;

const STYLES = {
  // pill: Farben für „… übernimmt“ auf der Karte (Wookie grün, Püppi Rosé)
  Wookie: { icon: PAW, small: '#8E8962', ink: '#6E6A45', bg: '#ECEAD9', pill: { bg: '#E5E8D5', ink: '#4E5A26' } },
  'Püppi': { icon: FLOWER, small: '#D3907A', ink: '#C9785F', bg: '#F7E3DA', pill: { bg: '#F8E1E7', ink: '#9A3456' } },
};
const FALLBACKS = [
  { bg: '#DCE3EA', ink: '#45596E' },
  { bg: '#F6E7C8', ink: '#7A5512' },
];

function styleFor(name, users = []) {
  if (STYLES[name]) return STYLES[name];
  const i = Math.max(0, users.indexOf(name)) % FALLBACKS.length;
  return { ...FALLBACKS[i], initial: (name || '?').charAt(0).toUpperCase() };
}

/** Farben für „… übernimmt“. Ohne eigene Farbe: das bisherige Grün. */
export function pillColors(name) {
  return STYLES[name]?.pill || { bg: '#E5E8D5', ink: '#4E5A26' };
}

/** Kleines Icon ohne Kreis, z. B. vor dem Namen in einer Zeile. */
export function miniIcon(name, users, fill) {
  const s = styleFor(name, users);
  if (s.icon) return s.icon(fill || s.small);
  return `<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="10" fill="${s.bg}"/><text x="12" y="16" text-anchor="middle" font-size="12" font-weight="700" fill="${s.ink}" font-family="Nunito, sans-serif">${s.initial}</text></svg>`;
}

/** Rundes Avatar-Icon mit Hintergrund. */
export function avatar(name, users, size = 28) {
  const s = styleFor(name, users);
  const inner = s.icon
    ? `<span style="width:${Math.round(size * 0.56)}px;height:${Math.round(size * 0.56)}px;display:block">${s.icon(s.ink)}</span>`
    : `<span style="font-weight:800;font-size:${Math.round(size * 0.45)}px;color:${s.ink}">${s.initial}</span>`;
  return `<span class="avatar" style="width:${size}px;height:${size}px;background:${s.bg}">${inner}</span>`;
}

export const ICON = {
  check: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12l5 5 9-10"/></svg>',
  mic: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/></svg>',
  keyboard: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><rect x="2" y="6" width="20" height="12" rx="2"/><path d="M6 10h.01M10 10h.01M14 10h.01M18 10h.01M7 14h10"/></svg>',
  clip: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 11l-8.5 8.5a5 5 0 0 1-7-7L14 4a3.5 3.5 0 0 1 5 5l-8.5 8.5a2 2 0 0 1-3-3L15 7"/></svg>',
  qr: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" aria-hidden="true"><rect x="3" y="3" width="7" height="7"/><rect x="14" y="3" width="7" height="7"/><rect x="3" y="14" width="7" height="7"/><path d="M14 14h3v3h-3zM20 14v.01M14 20h.01M17 20h4v-3"/></svg>',
  pencil: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 20h4L19 9l-4-4L4 16z"/></svg>',
  trash: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13"/></svg>',
  pause: '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><rect x="6" y="4" width="4" height="16" rx="1"/><rect x="14" y="4" width="4" height="16" rx="1"/></svg>',
  send: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 12l16-8-6 16-3-7z"/></svg>',
  image: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="9" cy="10" r="2"/><path d="M21 16l-5-5-9 9"/></svg>',
  pdf: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z"/><path d="M14 3v6h6M8 14h8M8 17h5"/></svg>',
  mail: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="2"/><path d="M3 7l9 6 9-6"/></svg>',
  close: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>',
  star: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linejoin="round" aria-hidden="true"><path d="M12 3.6l2.6 5.3 5.8.8-4.2 4.1 1 5.8L12 16.9l-5.2 2.7 1-5.8-4.2-4.1 5.8-.8z"/></svg>',
  search: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="6.5"/><path d="M20 20l-4-4"/></svg>',
  chevron: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M9 6l6 6-6 6"/></svg>',
};
