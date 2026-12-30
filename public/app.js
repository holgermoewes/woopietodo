// WoopieTodo – Oberfläche
import { avatar, miniIcon, pillColors, ICON } from '/icons.js';
import { updateSky } from '/sky.js';

const $ = (sel) => document.querySelector(sel);
let state = null;
let pollTimer = null;
const openIds = new Set();
const flashIds = new Set();
const celebrating = new Set();
let edit = null; // { id, title, due, assignee, note, removeAtt:Set, confirmDelete }
const knownCaptureStatus = new Map();
const mineSent = new Set(); // eigene Eingaben, deren Ergebnis gleich gezeigt werden soll

// ---------- Helfer ----------

function h(tag, attrs, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'html') el.innerHTML = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat()) {
    if (kid == null || kid === false) continue;
    el.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
  }
  return el;
}
/** Wie replaceChildren, lässt aber leere Teile (null, false) weg. */
const fill = (el, ...kids) => el.replaceChildren(...kids.flat().filter((k) => k != null && k !== false));
const svg = (markup, cls) => h('span', { class: cls || 'ico', html: markup, 'aria-hidden': 'true' });

async function api(url, { method = 'GET', json, body, headers = {}, timeout } = {}) {
  let res;
  try {
    res = await fetch(url, {
      method,
      credentials: 'same-origin',
      headers: json ? { 'content-type': 'application/json', ...headers } : headers,
      body: json ? JSON.stringify(json) : body,
      // Schwaches Netz (z. B. im Supermarkt): lieber abbrechen und später nachholen als hängen.
      signal: AbortSignal.timeout ? AbortSignal.timeout(timeout || (body instanceof Blob ? 180000 : 12000)) : undefined,
    });
  } catch {
    throw Object.assign(new Error('Keine Verbindung.'), { network: true });
  }
  if (res.status === 401) {
    location.href = '/login';
    throw new Error('Bitte anmelden.');
  }
  if (!res.ok) {
    let msg = `Fehler ${res.status}`;
    try { msg = (await res.json()).error || msg; } catch { /* egal */ }
    throw new Error(msg);
  }
  return res.json();
}

let toastTimer;
function toast(text) {
  const el = $('#toast');
  el.textContent = text;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 3000);
}

const TZ = 'Europe/Berlin';
const fmtDayShort = new Intl.DateTimeFormat('de-DE', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
const fmtClock = new Intl.DateTimeFormat('de-DE', { hour: '2-digit', minute: '2-digit', timeZone: TZ });
const fmtIso = new Intl.DateTimeFormat('sv-SE', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' });
const fmtLong = new Intl.DateTimeFormat('de-DE', { weekday: 'long', day: 'numeric', month: 'long', timeZone: TZ });
const fmtHour = new Intl.DateTimeFormat('de-DE', { hour: 'numeric', hour12: false, timeZone: TZ });

function addDays(iso, n) {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}
const weekday = (iso) => new Date(iso + 'T12:00:00Z').getUTCDay(); // 0 = Sonntag
const daysBetween = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 86400000);
const fmtDay = (iso) => fmtDayShort.format(new Date(iso + 'T12:00:00Z'));

function fmtWhen(ts) {
  const d = new Date(ts);
  const day = fmtIso.format(d);
  const clock = fmtClock.format(d);
  if (day === state.today) return clock;
  if (day === addDays(state.today, -1)) return `gestern ${clock}`;
  return `${fmtDay(day)}, ${clock}`;
}
function dueInfo(due) {
  const t = state.today;
  if (due < t) return { text: 'überfällig', urgent: true };
  if (due === t) return { text: 'heute', urgent: true };
  if (due === addDays(t, 1)) return { text: 'morgen', urgent: true };
  const n = daysBetween(t, due);
  // Rot nur für Überfälliges, heute und morgen; diese Woche reicht der Wochentag.
  return { text: n <= 6 ? fmtDay(due).split(',')[0] : fmtDay(due), urgent: false };
}
function quickDates() {
  const t = state.today;
  const wd = weekday(t);
  const weekend = wd === 6 || wd === 0 ? t : addDays(t, 6 - wd);
  const nextWeek = addDays(t, ((8 - wd) % 7) || 7);
  return [['', 'Keine'], [t, 'Heute'], [addDays(t, 1), 'Morgen'], [weekend, 'Wochenende'], [nextWeek, 'Nächste Woche']];
}
const userIcon = (name) => svg(miniIcon(name, state.users), 'mini');
const userAvatar = (name, size) => h('span', { html: avatar(name, state.users, size), title: name, class: 'av-wrap' });

// ---------- Aktionen ----------

// Stern sofort umschalten (ohne auf den Server zu warten), danach abgleichen.
async function toggleStar(t) {
  const on = !t.starredAt;
  t.starredAt = on ? new Date().toISOString() : null;
  flash(t.id);
  render(true);
  try {
    await api(`/api/tasks/${t.id}`, { method: 'PATCH', json: { starred: on } });
  } catch (err) {
    t.starredAt = on ? null : new Date().toISOString();
    toast(err.network ? 'Gerade keine Verbindung. Der Stern hat nicht geklappt.' : err.message);
  }
  refresh(true);
}

async function patch(id, changes, message) {
  try {
    await api(`/api/tasks/${id}`, { method: 'PATCH', json: changes });
    if (message) toast(message);
  } catch (err) {
    toast(err.message);
  }
  await refresh(true);
}

let tuschCtx = null;
function tusch() {
  try {
    const C = window.AudioContext || window.webkitAudioContext;
    if (!C) return;
    tuschCtx ||= new C();
    const ac = tuschCtx;
    const t = ac.currentTime;
    [[784, 0], [1175, 0.07]].forEach(([f, d]) => {
      const o = ac.createOscillator();
      const g = ac.createGain();
      o.type = 'triangle';
      o.frequency.value = f;
      g.gain.setValueAtTime(0.0001, t + d);
      g.gain.exponentialRampToValueAtTime(0.06, t + d + 0.01);
      g.gain.exponentialRampToValueAtTime(0.0001, t + d + 0.2);
      o.connect(g); g.connect(ac.destination);
      o.start(t + d); o.stop(t + d + 0.22);
    });
  } catch { /* ohne Ton weiter */ }
}

const CONFETTI = [[-24, -6, '#F6C77D'], [-16, -20, '#93AFA3'], [0, -25, '#C25B42'], [16, -20, '#45596E'],
  [24, -6, '#F6C77D'], [18, 14, '#D3907A'], [-18, 14, '#45596E'], [0, 20, '#93AFA3']];

function markDone(t, articleEl, checkEl) {
  if (celebrating.has(t.id)) return;
  celebrating.add(t.id);
  openIds.delete(t.id);
  if (edit?.id === t.id) edit = null;
  tusch();
  for (const [dx, dy, color] of CONFETTI) {
    checkEl.append(h('span', { class: 'cf', style: `--dx:${dx}px;--dy:${dy}px;background:${color}` }));
  }
  articleEl.classList.add('celebrate');
  const req = api(`/api/tasks/${t.id}`, { method: 'PATCH', json: { done: true } }).catch((err) => toast(err.message));
  setTimeout(async () => {
    await req;
    celebrating.delete(t.id);
    refresh(true);
  }, 650);
}

function openQr(src, att) {
  $('#qr-big').src = src;
  $('#qr-cap').textContent = att.kind || 'QR-Code';
  const orig = $('#qr-original');
  orig.hidden = !att.hasFile;
  if (att.hasFile) orig.href = `/api/files/${att.id}`;
  $('#qr-dialog').showModal();
}

// ---------- Aufgaben darstellen ----------

function attachmentBlock(att) {
  const where = att.source === 'mail'
    ? `aus der Mail „${att.mailSubject || ''}“`
    : `${att.type === 'pdf' ? 'PDF' : 'Screenshot'} von ${att.addedBy || '?'}`;
  const when = att.addedAt ? ` · ${fmtWhen(att.addedAt)}` : '';
  if (att.type === 'mail') {
    return h('div', { class: 'att' },
      h('span', { class: 'att-icon' }, svg(ICON.mail)),
      h('div', { class: 'att-info' },
        h('span', { class: 'att-kind' }, att.mailSubject || 'Weitergeleitete Mail'),
        h('span', { class: 'muted' }, `von ${att.mailFrom || '?'}${when}`),
        att.text ? h('details', null, h('summary', null, 'Mail lesen'), h('div', { class: 'mail-text' }, att.text)) : null));
  }
  const info = h('div', { class: 'att-info' },
    h('span', { class: 'att-kind' }, att.kind || (att.qr ? 'QR-Code' : 'Unterlage')),
    h('span', { class: 'muted' }, `${att.summary ? `${att.summary} · ` : ''}${where}${when}`));
  let visual;
  if (att.qr) {
    const src = `/api/qr.svg?d=${encodeURIComponent(att.qr)}`;
    visual = h('button', { class: 'att-qr', type: 'button', 'aria-label': 'QR-Code groß anzeigen', onclick: () => openQr(src, att) },
      h('img', { src, alt: att.kind || 'QR-Code', width: 92, height: 92 }));
    info.append(h('a', { href: '#', onclick: (e) => { e.preventDefault(); openQr(src, att); } }, 'Groß anzeigen'));
    if (att.type === 'pdf' && att.hasFile) info.append(h('a', { href: `/api/files/${att.id}`, target: '_blank', rel: 'noopener' }, 'PDF öffnen'));
  } else if (att.type === 'image') {
    visual = h('a', { class: 'att-thumb', href: `/api/files/${att.id}`, target: '_blank', rel: 'noopener', 'aria-label': 'Bild öffnen' },
      h('img', { src: `/api/files/${att.id}`, alt: att.kind || 'Unterlage', loading: 'lazy' }));
  } else if (att.type === 'pdf' && att.hasPreview) {
    visual = h('a', { class: 'att-thumb att-page', href: `/api/files/${att.id}`, target: '_blank', rel: 'noopener', 'aria-label': 'PDF öffnen' },
      h('img', { src: `/api/files/${att.id}/preview`, alt: 'Erste Seite des PDFs', loading: 'lazy' }));
    info.append(h('a', { class: 'att-open', href: `/api/files/${att.id}`, target: '_blank', rel: 'noopener' }, svg(ICON.pdf), 'PDF öffnen'));
  } else {
    visual = h('span', { class: 'att-icon' }, svg(ICON.pdf));
    info.append(h('a', { class: 'att-open', href: `/api/files/${att.id}`, target: '_blank', rel: 'noopener' }, svg(ICON.pdf), 'PDF öffnen'));
  }
  return h('div', { class: 'att' }, visual, info);
}

function metaLine(t) {
  // Zweite Zeile nur, wenn es etwas zu sagen gibt: Frist, wer übernimmt, wer erledigt hat.
  const parts = [];
  if (t.done) {
    parts.push(h('span', null, `erledigt von ${t.doneBy || '?'}`));
  } else if (t.due) {
    const d = dueInfo(t.due);
    parts.push(h('span', { class: d.urgent ? 'urgent' : null }, d.text));
  }
  if (!t.done && t.assignee) {
    const c = pillColors(t.assignee);
    parts.push(h('span', { class: 'who-pill', style: `background:${c.bg};color:${c.ink}` },
      svg(miniIcon(t.assignee, state.users, c.ink), 'mini'), `${t.assignee} übernimmt`));
  }
  return parts.length ? h('span', { class: 'meta' }, parts) : null;
}

function taskEl(t) {
  const isOpen = openIds.has(t.id);
  const isEditing = edit?.id === t.id;
  const art = h('article', {
    class: `task${t.done ? ' done' : ''}${isOpen ? ' open' : ''}${isEditing ? ' editing' : ''}${flashIds.has(t.id) ? ' flash' : ''}`,
    'data-id': t.id,
  });
  const check = h('button', {
    class: 'check',
    type: 'button',
    'aria-label': t.done ? `Wieder öffnen: ${t.title}` : `Erledigt: ${t.title}`,
    onclick: () => (t.done ? patch(t.id, { done: false }, 'Wieder offen.') : markDone(t, art, check)),
  }, h('span', { class: 'box', html: ICON.check }));
  const main = h('button', {
    class: 'main', type: 'button', 'aria-expanded': String(isOpen || isEditing),
    onclick: () => {
      if (cardAnim) return;
      if (isEditing) { edit = null; render(true); return; }
      if (openIds.has(t.id)) collapseCard(t.id);
      else expandCard(t.id);
    },
  }, h('span', { class: 'ttl' }, t.title), metaLine(t));
  const row = h('div', { class: 'row' }, check, main);
  if (t.attachments.some((a) => a.qr)) row.append(h('span', { class: 'badge', role: 'img', 'aria-label': 'Mit QR-Code', html: ICON.qr }));
  else if (t.attachments.length) row.append(h('span', { class: 'badge', role: 'img', 'aria-label': 'Mit Unterlage', html: ICON.clip }));
  if (!t.done) {
    const on = Boolean(t.starredAt);
    row.append(h('button', {
      class: 'star-btn', type: 'button', 'aria-pressed': String(on),
      'aria-label': on ? `Aus „Aktuell“ nehmen: ${t.title}` : `Nach „Aktuell“: ${t.title}`,
      html: ICON.star,
      onclick: (e) => { e.stopPropagation(); toggleStar(t); },
    }));
  }
  art.append(row);

  if (isOpen && !isEditing) {
    // Auf eine freie Stelle der offenen Karte tippen klappt sie wieder zu (nicht auf Knöpfe, Links, Audio).
    const details = h('div', {
      class: 'details',
      onclick: (e) => {
        if (cardAnim || e.target.closest('button, a, audio, video, details, summary, input, textarea, select, label')) return;
        if (window.getSelection?.().toString()) return; // Text markiert, nicht zuklappen
        collapseCard(t.id);
      },
    });
    if (t.note) details.append(h('p', { class: 'note' }, t.note));
    details.append(h('p', { class: 'by-line' }, `Eingetragen von ${t.createdBy} · ${fmtWhen(t.createdAt)}`));
    for (const att of t.attachments) details.append(attachmentBlock(att));
    if (t.audioCaptureId) {
      details.append(h('audio', { controls: true, preload: 'none', src: `/api/audio/${t.audioCaptureId}` }));
      if (!t.done && state.ai.voice) details.append(h('button', { class: 'btn secondary', type: 'button', onclick: () => retryCapture(t.audioCaptureId) }, 'Nochmal automatisch umwandeln'));
    }
    const actions = h('div', { class: 'actions' });
    if (!t.done) {
      // Übernehmen oder Abgeben klappt die Karte gleich wieder zu, die Änderung steht sofort auf der Karte.
      const assign = (who, message) => {
        if (cardAnim) return;
        t.assignee = who;
        collapseCard(t.id, () => patch(t.id, { assignee: who }, message)); // erst nach dem Zuklappen neu laden
      };
      if (t.assignee === state.me) {
        actions.append(h('button', { class: 'text-btn accent', type: 'button', onclick: () => assign(null) }, 'Abgeben'));
      } else {
        actions.append(h('button', { class: 'text-btn accent', type: 'button', onclick: () => assign(state.me, 'Ist jetzt bei dir.') }, t.assignee ? 'Übernehmen' : 'Ich übernehme das'));
      }
    }
    actions.append(h('button', { class: 'text-btn', type: 'button', onclick: () => startEdit(t) }, 'Ändern'));
    details.append(actions);
    art.append(details);
  }
  if (isEditing) art.append(editEl(t));
  return art;
}

// ---------- Kurze Animationen: Karte auf- und zuklappen ----------

let cardAnim = false;
const reduceMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const isPhone = () => window.matchMedia('(max-width: 899px)').matches;
const liveCard = (id) => [...document.querySelectorAll('.task')].find((e) => e.dataset.id === id);

function growIn(el) {
  if (!el || !el.animate || reduceMotion()) return;
  const cs = getComputedStyle(el);
  el.style.overflow = 'hidden';
  el.animate([
    { height: '0px', paddingTop: '0px', paddingBottom: '0px', opacity: 0 },
    { height: `${el.offsetHeight}px`, paddingTop: cs.paddingTop, paddingBottom: cs.paddingBottom, opacity: 1 },
  ], { duration: 170, easing: 'cubic-bezier(.2, .8, .2, 1)' }).onfinish = () => { el.style.overflow = ''; };
}
// Auf- und Zuklappen bewegt die ganze Karte in einem Zug (auch den Titel, der offen mehrzeilig ist)
// und zeichnet nur diese eine Karte neu, nicht die ganze Seite. Die Bewegung startet sofort und läuft weich aus.
const CARD_OPEN = { duration: 160, easing: 'cubic-bezier(.25, .8, .25, 1)' };
const CARD_CLOSE = { duration: 130, easing: 'cubic-bezier(.25, .8, .25, 1)' };
function swapCard(old, id) {
  const t = state.tasks.find((x) => x.id === id);
  if (!old || !t) return null;
  const fresh = taskEl(t);
  replaceCard(old, fresh);
  return fresh;
}
function replaceCard(old, fresh) {
  const hadFocus = old.contains(document.activeElement);
  old.replaceWith(fresh);
  if (hadFocus) fresh.querySelector('.main')?.focus({ preventScroll: true });
}
function animateCard(card, from, to, opts, fade, onEnd) {
  cardAnim = true;
  let ended = false;
  const end = () => {
    if (ended) return;
    ended = true;
    card.style.overflow = '';
    cardAnim = false;
    onEnd?.();
  };
  card.style.overflow = 'hidden';
  card.animate([{ height: `${from}px` }, { height: `${to}px` }], opts).onfinish = end;
  if (fade) fade.animate(fade.dataset.dir === 'out' ? [{ opacity: 1 }, { opacity: 0 }] : [{ opacity: 0 }, { opacity: 1 }],
    { duration: fade.dataset.dir === 'out' ? opts.duration * 0.6 : opts.duration, easing: 'ease-out', fill: 'forwards' });
  setTimeout(end, opts.duration + 250); // falls das Ende der Animation nie gemeldet wird
}
function expandCard(id) {
  const old = liveCard(id);
  const from = old?.offsetHeight;
  openIds.add(id);
  const card = swapCard(old, id);
  if (!card) { render(true); return; }
  if (!card.animate || reduceMotion()) return;
  animateCard(card, from, card.offsetHeight, CARD_OPEN, card.querySelector('.details'));
}
function collapseCard(id, after) {
  const old = liveCard(id);
  openIds.delete(id);
  const t = state.tasks.find((x) => x.id === id);
  if (!old || !t) { render(true); after?.(); return; }
  const fresh = taskEl(t); // zugeklappte Karte, so wie sie am Ende aussieht
  if (!old.animate || reduceMotion()) { replaceCard(old, fresh); after?.(); return; }
  const from = old.offsetHeight;
  old.after(fresh);
  const to = fresh.offsetHeight; // Endhöhe messen, bevor etwas gezeichnet wird
  fresh.remove();
  // Titel gleich einzeilig wie am Ende, Details blenden aus, während die Karte schrumpft
  old.classList.remove('open');
  const details = old.querySelector('.details');
  if (details) details.dataset.dir = 'out';
  animateCard(old, from, to, CARD_CLOSE, details, () => { replaceCard(old, fresh); after?.(); });
}

// ---------- Ändern ----------

let editLeaving = false;
function startEdit(t) {
  edit = { id: t.id, title: t.title, due: t.due || '', assignee: t.assignee || '', note: t.note || '', removeAtt: new Set(), confirmDelete: false };
  openIds.delete(t.id);
  render(true);
  const form = document.querySelector('.task.editing .edit');
  if (form && !reduceMotion()) {
    if (isPhone()) {
      form.classList.add('enter');
      form.addEventListener('animationend', () => form.classList.remove('enter'), { once: true });
    } else growIn(form);
  }
  setBackdrop(isPhone());
  setTimeout(() => document.querySelector('.task.editing .edit input')?.focus({ preventScroll: true }), 50);
}
function endEdit() {
  if (editLeaving) return;
  setBackdrop(false);
  const form = document.querySelector('.task.editing .edit');
  if (!form || !isPhone() || reduceMotion()) { edit = null; render(true); return; }
  // Fenster gleitet nach unten hinaus wie „Unterlagen“, erst danach wird neu gezeichnet
  editLeaving = true;
  if (form.contains(document.activeElement)) document.activeElement.blur();
  form.classList.remove('enter');
  form.classList.add('leave');
  setTimeout(() => { editLeaving = false; edit = null; render(true); }, 190);
}
function refreshEdit() {
  const t = state.tasks.find((x) => x.id === edit?.id);
  const old = document.querySelector('.task.editing .edit');
  if (t && old) old.replaceWith(editEl(t));
}

function editEl(t) {
  const titleIn = h('input', { class: 'field', id: 'edit-title', value: edit.title, maxlength: 200, oninput: (e) => { edit.title = e.target.value; } });

  const chips = h('div', { class: 'chips' });
  const quick = quickDates();
  for (const [date, label] of quick) {
    chips.append(h('button', {
      type: 'button', 'aria-pressed': String(edit.due === date),
      onclick: () => { edit.due = date; refreshEdit(); },
    }, label));
  }
  const isCustom = edit.due && !quick.some(([d]) => d === edit.due);
  const dateIn = h('input', {
    type: 'date', class: 'date-chip', value: edit.due || '', 'aria-label': 'Datum wählen',
    style: isCustom ? 'border-color: var(--sea); background: var(--sea-soft)' : null,
    onchange: (e) => { edit.due = e.target.value; refreshEdit(); },
  });
  chips.append(dateIn);


  const who = h('div', { class: 'who-chips' });
  for (const name of ['', ...state.users]) {
    who.append(h('button', {
      type: 'button', 'aria-pressed': String(edit.assignee === name),
      onclick: () => { edit.assignee = name; refreshEdit(); },
    }, name ? userIcon(name) : null, name || 'Niemand'));
  }

  const atts = h('div', { class: 'group' }, h('span', { class: 'label' }, 'Unterlage'));
  for (const a of t.attachments.filter((x) => !edit.removeAtt.has(x.id))) {
    atts.append(h('div', { class: 'edit-att' },
      h('span', null, a.type === 'mail' ? `Mail: ${a.mailSubject || ''}` : (a.kind || 'Unterlage')),
      h('button', { type: 'button', onclick: () => { edit.removeAtt.add(a.id); refreshEdit(); } }, 'Entfernen')));
  }
  const fileIn = h('input', {
    type: 'file', accept: 'image/*,application/pdf', hidden: true,
    onchange: async (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      toast('Wird angehängt …');
      try {
        await uploadFile(file, t.id);
        await refresh(true, true);
        refreshEdit();
        toast('Angehängt.');
      } catch (err) { toast(err.message); }
    },
  });
  atts.append(h('label', { class: 'attach-btn' }, 'Screenshot anhängen', fileIn));

  const noteIn = h('textarea', { id: 'edit-note', rows: 2, placeholder: 'z. B. Bon liegt in der Küchenschublade', oninput: (e) => { edit.note = e.target.value; } });
  noteIn.value = edit.note;

  const delBtn = h('button', {
    class: 'link danger', type: 'button',
    onclick: async () => {
      if (!edit.confirmDelete) { edit.confirmDelete = true; delBtn.textContent = 'Wirklich löschen?'; return; }
      try { await api(`/api/tasks/${t.id}`, { method: 'DELETE' }); toast('Gelöscht.'); } catch (err) { toast(err.message); }
      endEdit();
      refresh(true);
    },
  }, edit.confirmDelete ? 'Wirklich löschen?' : 'Löschen');

  return h('form', {
    class: editLeaving ? 'edit leave' : 'edit',
    onsubmit: async (e) => {
      e.preventDefault();
      const changes = { title: edit.title, due: edit.due || null, assignee: edit.assignee || null, note: edit.note };
      const removals = [...edit.removeAtt];
      try {
        await api(`/api/tasks/${t.id}`, { method: 'PATCH', json: changes });
        for (const attId of removals) await api(`/api/tasks/${t.id}/attachments/${attId}`, { method: 'DELETE' });
        toast('Gespeichert.');
        flash(t.id);
      } catch (err) { toast(err.message); }
      endEdit();
      refresh(true);
    },
  },
  h('div', { class: 'edit-head' }, h('h3', null, 'Aufgabe ändern'),
    h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Schließen', html: ICON.close, onclick: endEdit })),
  h('div', { class: 'group' }, h('label', { for: 'edit-title' }, 'Aufgabe'), titleIn),
  h('div', { class: 'group' }, h('span', { class: 'label' }, 'Frist'), chips),
  h('div', { class: 'group' }, h('span', { class: 'label' }, 'Wer kümmert sich?'), who),
  atts,
  h('div', { class: 'group' }, h('label', { for: 'edit-note' }, 'Notiz'), noteIn),
  h('div', { class: 'edit-foot' }, delBtn,
    h('button', { class: 'btn secondary push', type: 'button', onclick: endEdit }, 'Abbrechen'),
    h('button', { class: 'btn primary', type: 'submit' }, 'Speichern')));
}

function flash(id) {
  flashIds.add(id);
  setTimeout(() => flashIds.delete(id), 1500);
}

async function retryCapture(id) {
  try {
    await api(`/api/captures/${id}/retry`, { method: 'POST' });
    knownCaptureStatus.set(id, 'processing');
    toast('Wird nochmal verarbeitet …');
  } catch (err) { toast(err.message); }
  refresh(true);
}

// ---------- Gesamtbild ----------

function greeting() {
  const hour = parseInt(fmtHour.format(new Date()), 10);
  if (hour < 11) return 'Guten Morgen';
  if (hour < 18) return 'Hallo';
  return 'Guten Abend';
}

function isBusy() {
  return Boolean(edit) || cardAnim || celebrating.size > 0 || yay.size > 0 || pressing || $('#item-dialog').open || $('#imp-dialog').open || $('#pitem-dialog').open || $('#proj-dialog').open
    || ['type-text'].includes(document.activeElement?.id) || document.activeElement?.tagName === 'SELECT';
}

function render(force = false) {
  if (!state || (!force && isBusy())) return;

  const g = $('#greeting');
  g.textContent = `${greeting()}, ${state.me}`;
  $('#menu-btn').innerHTML = avatar(state.me, state.users, 34);
  const long = fmtLong.format(new Date());
  $('#sub').replaceChildren(long, state.doneToday ? ' · heute schon ' : '', state.doneToday ? h('b', null, `${state.doneToday} erledigt`) : '');

  const missing = [];
  if (!state.ai.voice) missing.push('Spracherkennung (OPENAI_API_KEY)');
  if (!state.ai.claude) missing.push('Claude (ANTHROPIC_API_KEY)');
  const problems = [];
  if (missing.length) problems.push(`Noch nicht eingerichtet: ${missing.join(' · ')}.`);
  if (state.ai.claude && state.ai.claudeError) problems.push(`Claude funktioniert gerade nicht: ${state.ai.claudeError}`);
  const cal = state.calendar || {};
  if (cal.error) problems.push(`Google Kalender: ${cal.error}`);
  const mc = $('#menu-gcal');
  mc.hidden = !cal.started;
  mc.classList.toggle('bad', Boolean(cal.error));
  mc.textContent = cal.error ? 'Google Kalender: Problem, siehe Hinweis oben'
    : cal.ok ? `Google Kalender verbunden · ${cal.count} ${cal.count === 1 ? 'Termin' : 'Termine'}`
      : 'Google Kalender: wird verbunden …';
  const banner = $('#banner');
  if (offline) {
    banner.hidden = false;
    banner.textContent = 'Gerade keine Verbindung. Abhaken klappt trotzdem, die App holt es nach.';
  } else {
    banner.hidden = !problems.length;
    banner.textContent = `${problems.join(' ')} Die App funktioniert, nur einfacher.`;
  }

  // Gruppen: „Aktuell“ (mit Stern), „Mit Termin“ (nächster zuerst) und „Alles andere“ (neueste zuerst).
  const open = state.tasks.filter((t) => !t.done || celebrating.has(t.id));
  // Mit Stern: oben in „Aktuell“, in der Reihenfolge des Markierens
  // In „Aktuell“ und „Alles andere“ zuerst nach Person: Wookie übernimmt, Püppi übernimmt, keiner
  // (Reihenfolge wie in state.users). Innerhalb bleibt die bisherige Sortierung. „Mit Termin“ bleibt nach Frist.
  const whoRank = (t) => { const i = t.assignee ? state.users.indexOf(t.assignee) : -1; return i < 0 ? state.users.length : i; };
  const starred = open.filter((t) => t.starredAt && !t.done).sort((a, b) => whoRank(a) - whoRank(b) || a.starredAt.localeCompare(b.starredAt));
  const unstarred = open.filter((t) => !(t.starredAt && !t.done));
  const dated = unstarred.filter((t) => t.due).sort((a, b) => a.due.localeCompare(b.due) || a.createdAt.localeCompare(b.createdAt));
  const rest = unstarred.filter((t) => !t.due).sort((a, b) => whoRank(a) - whoRank(b) || b.createdAt.localeCompare(a.createdAt));
  const done = state.tasks.filter((t) => t.done && !celebrating.has(t.id)).sort((a, b) => (b.doneAt || '').localeCompare(a.doneAt || ''));
  const group = (title, list, icon) => (list.length ? h('section', { class: `tgroup${icon ? ' star-group' : ''}`, 'aria-label': title },
    h('h2', { class: 'group-title' }, icon ? h('span', { class: 'group-star', html: ICON.star }) : null, title), h('div', { class: 'group' }, list.map(taskEl))) : null);
  fill($('#now'), open.length
    ? [group('Aktuell', starred, true), group('Mit Termin', dated), group('Alles andere', rest)]
    : [h('p', { class: 'empty' }, 'Gerade steht nichts an. Neue Aufgabe? Einfach losreden.')]);

  const dt = $('#done-toggle');
  dt.hidden = !done.length;
  dt.replaceChildren(`Erledigt in den letzten 7 Tagen · ${done.length}`, svg(ICON.chevron));
  $('#done').replaceChildren(...done.map(taskEl));
  $('#done').hidden = dt.getAttribute('aria-expanded') !== 'true' || !done.length;

  renderMail();
  if (document.getElementById("keep-dialog")?.open) renderKeep();
  renderImports();
  renderCaptures();
  renderTabs();
  if (tab === 'shop') renderShop();
  if (tab === 'proj') renderProjects();
}

function renderMail() {
  const m = state.mail;
  const code = $('#mail-address');
  const note = $('#mail-note');
  code.textContent = m.address || '–';
  $('#copy-address').disabled = !m.address;
  note.hidden = false;
  if (!m.enabled) note.textContent = 'Die Mail-Weiterleitung ist noch nicht eingerichtet (MAILTRAP_API_TOKEN fehlt).';
  else if (m.error) note.textContent = `Einrichtung bei Mailtrap hat nicht geklappt: ${m.error}`;
  else if (!m.ready) note.textContent = 'Wird gerade bei Mailtrap eingerichtet …';
  else note.hidden = true;
  const last = $('#mail-last');
  // Nur zeigen, wenn bei der letzten Mail etwas nicht geklappt hat.
  last.hidden = !m.lastMail || !/ohne KI|ignoriert|Fehler|keine lesbaren/i.test(m.lastMail.result || '');
  if (m.lastMail) {
    last.textContent = `Letzte Mail${m.lastMail.subject ? ` „${m.lastMail.subject}“` : ''} (${fmtWhen(m.lastMail.at)}): ${m.lastMail.result}`;
  }
  $('#mail-check').hidden = true; // steht jetzt oben rechts über der Liste
  const side = $('#side-mail');
  side.hidden = !m.address;
  if (m.address) fill(side, 'Unterlagen per Mail an', h('br'), h('b', null, m.address), ' ',
    h('button', { class: 'link small', type: 'button', onclick: () => copyAddress() }, 'Kopieren'));
}

const IMP_MAIL = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="5" width="18" height="14" rx="2"/><path d="M3 7l9 6 9-6"/></svg>';
const IMP_DOTS = '<svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor"><circle cx="5" cy="12" r="1.8"/><circle cx="12" cy="12" r="1.8"/><circle cx="19" cy="12" r="1.8"/></svg>';

function renderImports() {
  const list = $('#imports');
  const items = (state.imports || []).slice(0, 5);
  list.closest('.recent').hidden = !items.length;
  list.replaceChildren(...items.map((i) => {
    const icon = i.source === 'mail' ? IMP_MAIL : /QR/.test(i.label || '') ? ICON.qr : ICON.clip;
    const where = i.source === 'mail' ? 'aus Mail' : 'Screenshot';
    return h('div', { class: 'imp-row' },
      h('span', { class: 'imp-icon', html: icon, 'aria-hidden': 'true' }),
      h('span', { class: 'imp-text' },
        h('span', { class: 'imp-title' }, i.taskTitle),
        h('span', { class: 'imp-meta' }, `${where} · ${fmtWhen(i.at)}`, i.aiError ? h('span', { class: 'imp-flag' }, ' · ohne KI') : null)),
      h('button', { class: 'imp-more', type: 'button', 'aria-label': `Mehr zu „${i.taskTitle}“`, html: IMP_DOTS, onclick: () => openImportItem(i) }));
  }));
  $('#mail-check-2').hidden = !state.mail.ready;
}

// Kleines Fenster mit den Aktionen zu einer Zuordnung
let impItem = null;
function openImportItem(i) {
  impItem = i;
  const task = state.tasks.find((t) => t.id === i.taskId);
  const atts = (task?.attachments || []).filter((a) => (i.attachmentIds || []).includes(a.id));
  const file = atts.find((a) => a.hasFile);
  $('#imp-h').textContent = i.taskTitle;
  $('#imp-sub').textContent = `${i.label || 'Unterlage'} · ${i.created ? 'neu angelegt' : 'zugeordnet'} von ${i.by}, ${fmtWhen(i.at)}`;
  $('#imp-details').hidden = !i.details?.length;
  $('#imp-details').textContent = (i.details || []).join(' · ');
  $('#imp-error').hidden = !i.aiError;
  $('#imp-error').textContent = i.aiError ? `Ohne KI zugeordnet: ${i.aiError}` : '';
  $('#imp-retry').hidden = !(state.ai.claude && !state.ai.claudeError);
  $('#imp-retry').disabled = false;
  $('#imp-retry').textContent = 'Nochmal zuordnen';
  $('#imp-move').hidden = !atts.length;
  $('#imp-move-row').hidden = true;
  $('#imp-target').replaceChildren(
    h('option', { value: '' }, 'Als neue Aufgabe'),
    state.tasks.filter((t) => !t.done && t.id !== i.taskId).map((t) => h('option', { value: t.id }, t.title)));
  const orig = $('#imp-original');
  orig.hidden = !file;
  if (file) orig.href = `/api/files/${file.id}`;
  $('#imp-dialog').showModal();
}
$('#imp-close').addEventListener('click', () => $('#imp-dialog').close());
$('#imp-retry').addEventListener('click', async (e) => {
  if (!impItem) return;
  await retryImport(impItem.id, e.currentTarget);
  $('#imp-dialog').close();
});
$('#imp-move').addEventListener('click', () => { $('#imp-move-row').hidden = false; $('#imp-target').focus(); });
$('#imp-move-go').addEventListener('click', async () => {
  if (!impItem) return;
  const task = state.tasks.find((t) => t.id === impItem.taskId);
  const ids = (task?.attachments || []).filter((a) => (impItem.attachmentIds || []).includes(a.id)).map((a) => a.id);
  if (!ids.length) return;
  try {
    // Die erste Unterlage legt bei Bedarf die neue Aufgabe an, die übrigen folgen ihr.
    const first = await api(`/api/attachments/${ids[0]}/move`, { method: 'POST', json: { taskId: $('#imp-target').value || null } });
    for (const id of ids.slice(1)) await api(`/api/attachments/${id}/move`, { method: 'POST', json: { taskId: first.taskId } });
    $('#imp-dialog').close();
    toast(`Verschoben zu „${first.taskTitle}“.`);
    flash(first.taskId);
  } catch (err) { toast(err.message); }
  refresh(true);
});
$('#imp-dialog').addEventListener('close', () => { impItem = null; });

async function retryImport(id, btn) {
  btn.disabled = true;
  btn.textContent = 'Claude schaut es sich an …';
  try {
    const r = await api(`/api/imports/${id}/retry`, { method: 'POST' });
    toast(r.moved ? `Zugeordnet zu „${r.taskTitle}“` : `Aufgabe heißt jetzt „${r.taskTitle}“`);
    flash(r.taskId);
  } catch (err) { toast(err.message); }
  refresh(true);
}

function renderCaptures() {
  const panel = $('#captures');
  const c = state.captures[0];
  panel.hidden = !c;
  $('#menu-captures').hidden = !c;
  if (!c) { $('#side-last').hidden = true; return; }
  const lastInfo = $('#side-last');
  lastInfo.hidden = false;
  fill(lastInfo, `Zuletzt eingesprochen, ${fmtWhen(c.createdAt)}`, h('br'), h('b', null, c.status === 'processing' ? 'Wird sortiert …' : sortedSummary(c)), ' ',
    h('button', { class: 'link small', type: 'button', onclick: () => openSheet('captures') }, 'Ansehen'));
  $('#menu-captures').hidden = false;
  const body = $('#capture-body');
  let title;
  if (c.status === 'processing') title = h('p', { class: 'cap-title' }, h('span', { class: 'spinner' }), 'Wird sortiert …');
  else if (c.status === 'error') title = h('p', { class: 'cap-title' }, 'Gespeichert, nicht sortiert');
  else title = h('p', { class: 'cap-title' }, sortedSummary(c));
  const bought = c.sorted ? [...c.sorted.added, ...c.sorted.merged] : [];
  fill(body, 
    title,
    h('p', { class: 'muted small' }, userIcon(c.user), ` ${c.user} · ${fmtWhen(c.createdAt)}`),
    c.taskTitles.length ? h('ol', null, c.taskTitles.map((t) => h('li', null, t))) : null,
    bought.length ? h('p', { class: 'small soft' }, h('b', null, 'Einkauf: '), bought.join(', ')) : null,
    c.note ? h('p', { class: 'cap-note' }, c.note) : null,
    c.hasAudio ? h('audio', { controls: true, preload: 'none', src: `/api/audio/${c.id}`, 'aria-label': 'Originalaufnahme' }) : null,
    c.transcript && c.kind === 'audio' ? h('details', null, h('summary', { class: 'small' }, 'Was verstanden wurde'), h('p', { class: 'small soft' }, c.transcript)) : null,
    c.canRetry ? h('button', { class: 'btn secondary', type: 'button', onclick: () => retryCapture(c.id) }, 'Nochmal verarbeiten') : null,
  );
  const older = state.captures.slice(1).filter((x) => x.canRetry);
  if (older.length) {
    body.append(h('div', { class: 'older-errors' },
      h('p', { class: 'small strong' }, 'Nicht verarbeitet:'),
      older.map((x) => h('div', { class: 'older-row' },
        h('span', { class: 'small' }, `${x.user} · ${fmtWhen(x.createdAt)}`),
        h('button', { class: 'link small', type: 'button', onclick: () => retryCapture(x.id) }, 'Nochmal verarbeiten')))));
  }
  // kleine Bestätigung, wenn eine Eingabe fertig sortiert ist
  for (const cap of state.captures) {
    const before = knownCaptureStatus.get(cap.id);
    const mine = mineSent.has(cap.id);
    if (cap.status !== 'processing') mineSent.delete(cap.id);
    const quiet = cap.verbatim && cap.user === state.me; // eigene getippte Aufgaben: nichts sortiert, nichts zu melden
    if (!quiet && cap.status === 'done' && (before === 'processing' || (mine && before !== 'done'))) {
      if (cap.user === state.me && cap.sorted) showSorted(cap);
      else toast(`${sortedSummary(cap)}.`);
      for (const title of cap.taskTitles) {
        const t = state.tasks.find((x) => x.title === title && !x.done);
        if (t) flash(t.id);
      }
    }
    knownCaptureStatus.set(cap.id, cap.status);
  }
}

async function refresh(force = false, silent = false) {
  clearTimeout(pollTimer);
  await flushQueue();
  try {
    const fresh = await api('/api/state');
    for (const op of queue) applyOpTo(fresh, op); // noch nicht Abgeschicktes obendrauf
    state = fresh;
    if (!queue.length) setOffline(false);
    cacheState();
    updateSky(state);
    applySkyToggle();
    if (!silent) render(force);
  } catch (err) {
    if (err.network) {
      setOffline(true);
      if (!state) { state = cachedState(); if (state) { updateSky(state); applySkyToggle(); render(true); } }
      else if (!silent) render(force);
    } else if (!/anmelden/.test(err.message)) {
      $('#banner').hidden = false;
      $('#banner').textContent = 'Der Server hat gerade ein Problem. Ich versuche es gleich wieder.';
    }
  }
  const busy = state?.captures.some((c) => c.status === 'processing') || (state?.mail.enabled && !state?.mail.ready && !state?.mail.error);
  const shopping = (tab === 'shop' || tab === 'proj') && document.visibilityState === 'visible';
  pollTimer = setTimeout(() => refresh(), busy ? 2000 : offline ? 8000 : shopping ? 5000 : 15000);
}

// ---------- Einkaufsliste ----------

const store = {
  get(key, fallback = null) { try { const v = localStorage.getItem(key); return v == null ? fallback : JSON.parse(v); } catch { return fallback; } },
  set(key, value) { try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* voll oder gesperrt */ } },
};
let tab = ['shop', 'proj'].includes(store.get('wt-tab', 'todo')) ? store.get('wt-tab', 'todo') : 'todo';
let offline = false;
let pressing = false;
const yay = new Set();
const flashItems = new Set();
const knownItems = new Set();
let itemsSeenOnce = false;
let arrivedId = null;
let queue = store.get('wt-queue', []);
if (!Array.isArray(queue)) queue = [];
const seen = { shop: store.get('wt-seen-shop'), todo: store.get('wt-seen-todo') };
const nowIso = () => new Date().toISOString();
if (!seen.shop) seen.shop = nowIso();
if (!seen.todo) seen.todo = nowIso();

const CHECK_SVG = '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="3.4" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12l5 5 9-10"/></svg>';
const TILE_CONFETTI = [[-30, -10, '#F6C77D'], [-20, -28, '#93AFA3'], [0, -34, '#C25B42'], [20, -28, '#45596E'],
  [30, -10, '#F6C77D'], [24, 18, '#D3907A'], [-24, 18, '#45596E'], [0, 26, '#93AFA3']];
const newUuid = () => (crypto.randomUUID ? crypto.randomUUID()
  : 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => { const r = Math.random() * 16 | 0; return (c === 'x' ? r : (r & 3 | 8)).toString(16); }));
const sameName = (a, b) => a.trim().toLowerCase() === b.trim().toLowerCase();

function cacheState() { store.set('wt-state', state); }
function cachedState() { return store.get('wt-state'); }

function setOffline(on) {
  if (offline === on) return;
  offline = on;
  $('#offline').hidden = !on;
  if (state) render(true);
}

// Jede Änderung wird sofort angezeigt und in eine Warteschlange gelegt.
// Ohne Netz bleibt sie dort, bis das Handy wieder Verbindung hat.
function applyOpTo(st, op) {
  if (op.type !== 'pcheck') { applyOp(st?.shop, op); return; }
  const it = (st?.projects || []).find((p) => p.id === op.pid)?.items.find((x) => x.id === op.id);
  if (it) Object.assign(it, { done: op.done, doneAt: op.done ? op.at : null });
}

function applyOp(shop, op) {
  if (!shop) return;
  const all = () => [...shop.items, ...shop.got];
  if (op.type === 'check') {
    const i = shop.items.findIndex((x) => x.id === op.id);
    if (i >= 0) { const [it] = shop.items.splice(i, 1); shop.got.unshift({ ...it, gotAt: op.at }); }
  } else if (op.type === 'undo') {
    const i = shop.got.findIndex((x) => x.id === op.id);
    if (i >= 0) { const [it] = shop.got.splice(i, 1); shop.items.push(it); }
  } else if (op.type === 'add') {
    for (const it of op.items) {
      if (all().some((x) => x.id === it.id) || shop.items.some((x) => sameName(x.name, it.name))) continue;
      shop.items.push({ ...it, addedBy: state?.me, addedAt: op.at });
    }
    shop.suggestions = (shop.suggestions || []).filter((sg) => !op.items.some((it) => sameName(it.name, sg.name)));
  } else if (op.type === 'patch') {
    const it = all().find((x) => x.id === op.id);
    if (it) Object.assign(it, op.changes);
  } else if (op.type === 'delete') {
    shop.items = shop.items.filter((x) => x.id !== op.id);
    shop.got = shop.got.filter((x) => x.id !== op.id);
  } else if (op.type === 'clear') {
    shop.got = [];
  }
}

function opRequest(op) {
  const base = `/api/shop/items/${op.id}`;
  switch (op.type) {
    case 'pcheck': return [`/api/projects/${op.pid}/items/${op.id}`, { method: 'PATCH', json: { done: op.done } }];
    case 'check': return [`${base}/check`, { method: 'POST' }];
    case 'undo': return [`${base}/undo`, { method: 'POST' }];
    case 'add': return ['/api/shop/items', { method: 'POST', json: { items: op.items } }];
    case 'patch': return [base, { method: 'PATCH', json: op.changes }];
    case 'delete': return [base, { method: 'DELETE' }];
    default: return ['/api/shop/clear', { method: 'POST' }];
  }
}

let flushing = null;
function flushQueue() {
  if (flushing) return flushing;
  flushing = (async () => {
    while (queue.length) {
      const op = queue[0];
      try {
        const [url, opts] = opRequest(op);
        await api(url, opts);
      } catch (err) {
        if (err.network) { setOffline(true); return false; }
        console.warn('Einkaufsliste: Aktion verworfen', op, err.message);
      }
      queue.shift();
      store.set('wt-queue', queue);
    }
    return true;
  })().finally(() => { flushing = null; });
  return flushing;
}

function shopDo(op) {
  op.at = nowIso();
  applyOpTo(state, op);
  queue.push(op);
  store.set('wt-queue', queue);
  cacheState();
  flushQueue().then((ok) => { if (ok && !queue.length) setOffline(false); });
}

// Kurz tippen = abhaken, lange drücken (oder Rechtsklick) = ändern.
function pressable(el, onTap, onLong) {
  let timer = null;
  let long = false;
  let sx = 0;
  let sy = 0;
  const cancel = () => { clearTimeout(timer); timer = null; pressing = false; };
  el.addEventListener('pointerdown', (e) => {
    if (e.button > 0) return;
    long = false;
    sx = e.clientX; sy = e.clientY;
    pressing = true;
    timer = setTimeout(() => {
      timer = null; long = true; pressing = false;
      if (navigator.vibrate) navigator.vibrate(15);
      onLong();
    }, 500);
  });
  el.addEventListener('pointermove', (e) => { if (timer && Math.hypot(e.clientX - sx, e.clientY - sy) > 10) cancel(); });
  for (const ev of ['pointerup', 'pointercancel', 'pointerleave']) el.addEventListener(ev, () => { if (timer) cancel(); });
  el.addEventListener('click', (e) => {
    if (long) { long = false; e.preventDefault(); return; }
    onTap();
  });
  el.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    if (long) return;
    cancel();
    long = true;
    onLong();
  });
}

function sortedItems() {
  const order = state.shop.sections.map((x) => x.key);
  const rank = (k) => { const i = order.indexOf(k); return i < 0 ? order.length : i; };
  return state.shop.items.slice().sort((a, b) => rank(a.sec) - rank(b.sec) || String(a.addedAt || '').localeCompare(String(b.addedAt || '')));
}

function tileEl(it) {
  const cls = ['tile'];
  if (yay.has(it.id)) cls.push('yay');
  if (flashItems.has(it.id)) cls.push('flash');
  const el = h('button', {
    class: cls.join(' '), type: 'button', 'data-id': it.id,
    'aria-label': `${it.name}${it.qty ? `, ${it.qty}` : ''}. Antippen zum Abhaken, lange drücken zum Ändern.`,
  },
  h('span', { class: 'tick', 'aria-hidden': 'true', html: CHECK_SVG }),
  h('span', { class: 'nm' }, it.name),
  it.qty ? h('span', { class: 'qty' }, it.qty.replace(/× /g, '×\u00a0')) : null);
  pressable(el, () => checkTile(it, el), () => openItem(it));
  return el;
}

function gotTileEl(it) {
  const el = h('button', {
    class: `tile${it.id === arrivedId ? ' arrive' : ''}`, type: 'button',
    'aria-label': `${it.name} ist im Wagen. Antippen holt es zurück auf die Liste.`,
  }, svg(CHECK_SVG.replace('width="13" height="13"', 'width="16" height="16"')), h('span', { class: 'nm' }, it.name));
  pressable(el, () => undoTile(it), () => openItem(it));
  return el;
}

function checkTile(it, el) {
  if (yay.has(it.id)) return;
  yay.add(it.id);
  tusch();
  for (const [dx, dy, color] of TILE_CONFETTI) {
    el.append(h('span', { class: 'cf', style: `--dx:${dx}px;--dy:${dy}px;background:${color}` }));
  }
  el.classList.add('yay');
  setTimeout(() => el.classList.add('gone'), 480);
  setTimeout(() => {
    yay.delete(it.id);
    el.remove(); // die anderen Kacheln rücken nach
    arrivedId = it.id;
    shopDo({ type: 'check', id: it.id });
    renderGot();
    renderShopCounts();
    if (!yay.size) renderTabs();
  }, 640);
}

function undoTile(it) {
  flashItems.add(it.id);
  setTimeout(() => flashItems.delete(it.id), 1700);
  shopDo({ type: 'undo', id: it.id });
  renderShop();
}

function fitNames(root) {
  // Name in höchstens zwei Zeilen: sonst Schrift schrittweise kleiner (bis 11 px).
  for (const nm of root.querySelectorAll('.nm')) {
    nm.style.fontSize = '';
    const base = parseFloat(getComputedStyle(nm).fontSize) || 15;
    nm.classList.add('measure');
    let fit = 0;
    for (let size = base; size >= 11; size -= 1) {
      nm.style.fontSize = `${size}px`;
      if (nm.scrollHeight <= size * 1.18 * 2 + 2 && nm.scrollWidth <= nm.clientWidth) { fit = size; break; }
    }
    nm.classList.remove('measure');
    nm.style.fontSize = fit ? `${fit}px` : '';
  }
}

function renderShopCounts() {
  const open = state.shop.items.length;
  const got = state.shop.got.length;
  $('#shop-line').replaceChildren(h('b', null, `${open} offen`), ` · ${got} im Wagen`);
  $('#shop-count').textContent = open;
  $('#shop-empty').hidden = open > 0;
}

function renderGot() {
  const got = state.shop.got;
  $('#got').hidden = !got.length;
  $('#got-count').textContent = got.length;
  $('#got-grid').replaceChildren(...got.map(gotTileEl));
  arrivedId = null;
}

function renderShop() {
  const sh = state.shop;
  for (const it of [...sh.items, ...sh.got]) {
    if (itemsSeenOnce && !knownItems.has(it.id) && sh.items.includes(it)) {
      flashItems.add(it.id);
      setTimeout(() => flashItems.delete(it.id), 1700);
    }
    knownItems.add(it.id);
  }
  itemsSeenOnce = true;
  const grid = $('#shop-grid');
  grid.replaceChildren(...sortedItems().map(tileEl));
  fitNames(grid);
  renderShopCounts();
  renderGot();
  const sugg = (sh.suggestions || []).slice(0, 8);
  $('#suggest').hidden = !sugg.length;
  $('#suggest-list').replaceChildren(...sugg.map((sg) => h('button', {
    type: 'button', onclick: () => {
      const id = newUuid();
      flashItems.add(id);
      setTimeout(() => flashItems.delete(id), 1700);
      shopDo({ type: 'add', items: [{ id, name: sg.name, qty: sg.qty || '', sec: sg.sec }] });
      renderShop();
    },
  }, `+ ${sg.name}`)));
}

function renderTabs() {
  if (!state) return;
  const openTasks = state.tasks.filter((t) => !t.done);
  seen[tab] = nowIso();
  store.set(`wt-seen-${tab}`, seen[tab]);
  const newShop = tab === 'shop' ? 0 : state.shop.items.filter((x) => String(x.addedAt) > seen.shop).length;
  const newTodo = tab === 'todo' ? 0 : openTasks.filter((t) => String(t.createdAt) > seen.todo).length;
  $('#todo-count').textContent = openTasks.length;
  $('#shop-count').textContent = state.shop.items.length;
  const tb = $('#todo-badge');
  tb.hidden = !newTodo;
  tb.textContent = `+${newTodo}`;
  const sb = $('#shop-badge');
  sb.hidden = !newShop;
  sb.textContent = `+${newShop}`;
}

function setTab(next, initial = false) {
  tab = next;
  store.set('wt-tab', tab);
  $('#tab-todo').setAttribute('aria-pressed', String(tab === 'todo'));
  $('#tab-shop').setAttribute('aria-pressed', String(tab === 'shop'));
  $('#tab-proj').setAttribute('aria-pressed', String(tab === 'proj'));
  $('#view-todo').hidden = tab !== 'todo';
  $('#view-shop').hidden = tab !== 'shop';
  $('#view-proj').hidden = tab !== 'proj';
  if (tab !== 'proj') document.body.classList.remove('proj-list');
  else document.body.classList.toggle('proj-list', !projId);
  setTypePlaceholder();
  if (!initial) {
    applyKitchen();
    if (state) render(true);
    refresh(false, true);
  }
}
if (document.fonts?.ready) document.fonts.ready.then(() => { if (tab === 'shop') fitNames($('#shop-grid')); });
$('#tab-todo').addEventListener('click', () => setTab('todo'));
$('#tab-shop').addEventListener('click', () => setTab('shop'));
$('#tab-proj').addEventListener('click', () => {
  if (tab === 'proj' && projId) { openProject(null); return; } // nochmal tippen: zurück zur Übersicht
  setTab('proj');
});
function setTypePlaceholder() {
  $('#type-label').textContent = tab === 'todo' ? 'Jede Zeile wird eine Aufgabe, genau so wie getippt.' : 'Was soll auf die Liste? Gern mehrere Dinge.';
  $('#type-text').placeholder = tab === 'shop' ? 'z. B. 600 g Hühnchen, 2 Paprika, Milch, Oma anrufen'
    : tab === 'proj' ? 'z. B. Ladekabel, Kuscheltier, oder: Was müssen wir einpacken?'
      : 'z. B. Oma anrufen bis Freitag';
}
$('#got-clear').addEventListener('click', () => {
  const n = state.shop.got.length;
  shopDo({ type: 'clear' });
  renderShop();
  toast(n === 1 ? '1 Sache aus dem Wagen geräumt.' : `${n} Sachen aus dem Wagen geräumt.`);
  setTimeout(() => refresh(true), 800); // Vorschläge vom Server holen
});

// Produkt ändern oder löschen
let editing = null;
function openItem(it) {
  editing = { id: it.id, confirm: false };
  $('#item-name').value = it.name;
  $('#item-qty').value = it.qty || '';
  $('#item-sec').replaceChildren(...state.shop.sections.map((sec) => h('option', { value: sec.key, selected: sec.key === it.sec }, sec.name)));
  $('#item-delete').textContent = 'Löschen';
  $('#item-dialog').showModal();
}
$('#item-cancel').addEventListener('click', () => $('#item-dialog').close());
$('#item-delete').addEventListener('click', () => {
  if (!editing) return;
  if (!editing.confirm) { editing.confirm = true; $('#item-delete').textContent = 'Wirklich löschen?'; return; }
  shopDo({ type: 'delete', id: editing.id });
  $('#item-dialog').close();
  renderShop();
  toast('Gelöscht.');
});
$('#item-form').addEventListener('submit', (e) => {
  e.preventDefault();
  if (!editing) return;
  const name = $('#item-name').value.trim();
  if (!name) return;
  const changes = { name: name.charAt(0).toUpperCase() + name.slice(1), qty: $('#item-qty').value.trim(), sec: $('#item-sec').value };
  shopDo({ type: 'patch', id: editing.id, changes });
  $('#item-dialog').close();
  renderShop();
  toast('Gespeichert.');
});
$('#item-dialog').addEventListener('close', () => { editing = null; });

// ---------- Google Keep ----------
function renderKeep(k = state?.keep) {
  if (!k) return;
  $('#keep-on').hidden = !k.connected;
  $('#keep-form').hidden = k.connected;
  if (!k.connected) return;
  $('#keep-status').textContent = `Verbunden mit ${k.email}`;
  const bits = [];
  if (k.lastSync) bits.push(`Zuletzt abgeglichen ${clock(k.lastSync)}`);
  if (k.lastImported?.length && k.lastImportAt) bits.push(`zuletzt übernommen (${clock(k.lastImportAt)}): ${k.lastImported.join(', ')}`);
  if (k.importedCount) bits.push(`bisher ${k.importedCount} Einträge`);
  $('#keep-last').textContent = bits.join(' · ') || 'Noch nicht abgeglichen.';
  $('#keep-error').hidden = !k.lastError;
  $('#keep-error').textContent = k.lastError || '';
}
const clock = (iso) => {
  const d = new Date(iso);
  const t = d.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });
  return d.toDateString() === new Date().toDateString() ? `um ${t}` : `am ${d.toLocaleDateString('de-DE', { day: 'numeric', month: 'short' })} ${t}`;
};
$('#menu-keep').addEventListener('click', () => {
  closeMenu();
  $('#keep-form-error').hidden = true;
  renderKeep();
  $('#keep-dialog').showModal();
});
for (const id of ['#keep-close-1', '#keep-close-2']) $(id).addEventListener('click', () => $('#keep-dialog').close());
$('#keep-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const btn = $('#keep-connect');
  btn.disabled = true;
  btn.textContent = 'Verbinde …';
  $('#keep-form-error').hidden = true;
  try {
    const k = await api('/api/keep/connect', { method: 'POST', json: { email: $('#keep-email').value, cookie: $('#keep-cookie').value }, timeout: 60000 });
    $('#keep-cookie').value = '';
    state.keep = k;
    renderKeep(k);
    toast('Google Keep ist verbunden.');
    refresh();
  } catch (err) {
    $('#keep-form-error').textContent = err.message || 'Hat nicht geklappt.';
    $('#keep-form-error').hidden = false;
  } finally {
    btn.disabled = false;
    btn.textContent = 'Verbinden';
  }
});
$('#keep-sync').addEventListener('click', async () => {
  const btn = $('#keep-sync');
  btn.disabled = true;
  btn.textContent = 'Gleiche ab …';
  try {
    const k = await api('/api/keep/sync', { method: 'POST', timeout: 60000 });
    state.keep = k;
    renderKeep(k);
    refresh();
  } catch { toast('Abgleich hat nicht geklappt.'); }
  btn.disabled = false;
  btn.textContent = 'Abgleichen';
});
let keepOffConfirm = false;
$('#keep-off').addEventListener('click', async () => {
  if (!keepOffConfirm) { keepOffConfirm = true; $('#keep-off').textContent = 'Wirklich trennen?'; return; }
  keepOffConfirm = false;
  $('#keep-off').textContent = 'Trennen';
  state.keep = await api('/api/keep', { method: 'DELETE' }).catch(() => state.keep);
  renderKeep();
});
$('#keep-dialog').addEventListener('close', () => { keepOffConfirm = false; $('#keep-off').textContent = 'Trennen'; });

// Übersicht nach dem Einsprechen: was landete wo?
function sortedSummary(c) {
  const s = c.sorted;
  if (!s) return `${c.taskTitles.length} ${c.taskTitles.length === 1 ? 'Aufgabe' : 'Aufgaben'} notiert`;
  const parts = [];
  if (s.tasks.length) parts.push(`${s.tasks.length} ${s.tasks.length === 1 ? 'Aufgabe' : 'Aufgaben'}`);
  if (s.memos?.length) parts.push(`${s.memos.length} gemerkt`);
  const shopN = s.added.length + s.merged.length;
  if (shopN) parts.push(`${shopN} ${shopN === 1 ? 'Einkauf' : 'Einkäufe'}`);
  return parts.length ? `${parts.join(' und ')} notiert` : 'Nichts erkannt';
}
let sortedTimer = null;
function showSorted(cap) {
  const s = cap.sorted;
  const body = $('#sorted-body');
  const group = (title, chips) => h('div', { class: 'sorted-group' }, h('p', { class: 'eyebrow small-eyebrow' }, title), h('div', { class: 'sorted-chips' }, chips));
  fill(body, 
    s.added.length || s.merged.length ? group('Einkauf', [
      ...s.added.map((x) => h('span', { class: 'chip-shop' }, `+ ${x}`)),
      s.merged.length ? h('span', { class: 'chip-same' }, `Stand schon drauf: ${s.merged.join(', ')}`) : null,
    ]) : null,
    s.tasks.length ? group('Aufgaben', s.tasks.map((x) => h('span', { class: 'chip-task' }, `+ ${x}`))) : null,
    s.memos?.length ? group('Gemerkt', s.memos.map((x) => h('span', { class: 'chip-memo' }, x))) : null,
  );
  const other = tab === 'shop' ? 'todo' : 'shop';
  const hasOther = other === 'shop' ? s.added.length + s.merged.length > 0 : s.tasks.length > 0;
  const btn = $('#sorted-other');
  btn.hidden = !hasOther;
  btn.textContent = other === 'shop' ? 'Zur Einkaufsliste' : 'Zu den Aufgaben';
  btn.onclick = () => { hideSorted(); setTab(other); };
  $('#sorted').hidden = false;
  $('#toast').classList.remove('show');
  clearTimeout(sortedTimer);
  sortedTimer = setTimeout(hideSorted, 15000);
}
function hideSorted() { $('#sorted').hidden = true; clearTimeout(sortedTimer); }
$('#sorted-ok').addEventListener('click', hideSorted);
$('#sorted-close').addEventListener('click', hideSorted);

// ---------- Zum Aktualisieren nach unten ziehen ----------

(function pullToRefresh() {
  if (!matchMedia('(pointer: coarse)').matches) return;
  const el = $('#ptr');
  const text = el.querySelector('.ptr-text');
  const TRIGGER = 70;
  let startY = null;
  let pull = 0;
  let loading = false;

  const blocked = () => loading || window.scrollY > 0 || Boolean(edit)
    || document.body.classList.contains('show-import') || document.body.classList.contains('show-ask') || backdropOn()
    || document.querySelector('dialog[open]') || ['rec', 'paused', 'sending'].includes($('#composer').dataset.mode);

  const place = (y, opacity) => {
    el.style.transform = `translateY(${y}px)`;
    el.style.opacity = String(opacity);
  };

  document.addEventListener('touchstart', (e) => {
    if (e.touches.length !== 1 || blocked()) { startY = null; return; }
    startY = e.touches[0].clientY;
    pull = 0;
    el.classList.remove('settle');
  }, { passive: true });

  document.addEventListener('touchmove', (e) => {
    if (startY === null) return;
    const dy = e.touches[0].clientY - startY;
    if (dy <= 0 || window.scrollY > 0) { pull = 0; place(-64, 0); return; }
    pull = Math.min(120, dy * 0.5); // gedämpft, fühlt sich wie Gummi an
    const ready = pull >= TRIGGER;
    el.classList.toggle('ready', ready);
    text.textContent = ready ? 'Loslassen zum Aktualisieren' : 'Zum Aktualisieren ziehen';
    place(pull - 54, Math.min(1, pull / 40));
  }, { passive: true });

  document.addEventListener('touchend', async () => {
    if (startY === null) return;
    startY = null;
    el.classList.add('settle');
    if (pull < TRIGGER) { place(-64, 0); return; }
    loading = true;
    el.classList.remove('ready');
    el.classList.add('loading');
    text.textContent = 'Wird aktualisiert …';
    place(14, 1);
    try {
      // Dabei auch gleich ins Mail-Postfach schauen.
      if (state?.mail?.ready) await api('/api/mail/check', { method: 'POST' }).catch(() => {});
      await refresh(true);
    } finally {
      loading = false;
      el.classList.remove('loading');
      place(-64, 0);
    }
  });
}());

// ---------- Aufnahme mit Pause ----------

const composer = $('#composer');
const rec = { recorder: null, stream: null, chunks: [], elapsed: 0, since: 0, timer: null, discard: false, ctx: null, analyser: null, raf: 0 };
const bars = $('.rec-bars');
for (let i = 0; i < 24; i++) bars.append(h('span'));

function setMode(mode) {
  composer.dataset.mode = mode;
  $('#rec-label').textContent = mode === 'paused' ? 'Pausiert' : 'Ich höre zu …';
  $('#rec-pause').replaceChildren(svg(mode === 'paused' ? ICON.mic : ICON.pause), mode === 'paused' ? 'Weiter' : 'Pause');
  $('#rec-start').disabled = mode === 'sending';
  $('#rec-start').replaceChildren(svg(ICON.mic), mode === 'sending' ? 'Wird gesendet …' : 'Einfach losreden');
}

function recSeconds() {
  return Math.round((rec.elapsed + (composer.dataset.mode === 'rec' ? Date.now() - rec.since : 0)) / 1000);
}
const fmtSecs = (s) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;

function drawBars() {
  if (!rec.analyser) return;
  const data = new Uint8Array(rec.analyser.frequencyBinCount);
  rec.analyser.getByteFrequencyData(data);
  const spans = bars.children;
  for (let i = 0; i < spans.length; i++) {
    const v = composer.dataset.mode === 'rec' ? data[Math.floor((i / spans.length) * data.length * 0.6)] / 255 : 0;
    spans[i].style.height = `${Math.max(4, Math.round(v * 22))}px`;
  }
  rec.raf = requestAnimationFrame(drawBars);
}

async function startRecording() {
  if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) {
    toast('Hier ist keine Aufnahme möglich. Tipp die Aufgaben einfach ein.');
    return;
  }
  try {
    rec.stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  } catch {
    toast('Kein Zugriff aufs Mikrofon. Bitte in den Browser-Einstellungen erlauben.');
    return;
  }
  const type = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus'].find((t) => MediaRecorder.isTypeSupported(t)) || '';
  rec.recorder = new MediaRecorder(rec.stream, type ? { mimeType: type } : undefined);
  rec.chunks = [];
  rec.elapsed = 0;
  rec.since = Date.now();
  rec.discard = false;
  rec.recorder.ondataavailable = (e) => { if (e.data.size) rec.chunks.push(e.data); };
  rec.recorder.onstop = onRecordingStopped;
  rec.recorder.start(1000);
  $('#rec-pause').hidden = typeof rec.recorder.pause !== 'function';
  try {
    const C = window.AudioContext || window.webkitAudioContext;
    rec.ctx = new C();
    rec.analyser = rec.ctx.createAnalyser();
    rec.analyser.fftSize = 128;
    rec.ctx.createMediaStreamSource(rec.stream).connect(rec.analyser);
    drawBars();
  } catch { /* ohne Pegelanzeige weiter */ }
  setMode('rec');
  rec.timer = setInterval(() => {
    const s = recSeconds();
    $('#rec-time').textContent = fmtSecs(s);
    if (s >= 900) stopRecording(false); // höchstens 15 Minuten
  }, 250);
}

function togglePause() {
  if (!rec.recorder) return;
  if (composer.dataset.mode === 'rec') {
    rec.recorder.pause();
    rec.elapsed += Date.now() - rec.since;
    setMode('paused');
  } else {
    rec.recorder.resume();
    rec.since = Date.now();
    setMode('rec');
  }
}

function stopRecording(discard) {
  if (!rec.recorder) return;
  if (composer.dataset.mode === 'rec') rec.elapsed += Date.now() - rec.since;
  rec.discard = discard;
  rec.recorder.stop();
}

let pendingUpload = null;
function onRecordingStopped() {
  rec.stream?.getTracks().forEach((t) => t.stop());
  clearInterval(rec.timer);
  cancelAnimationFrame(rec.raf);
  rec.ctx?.close().catch(() => {});
  rec.analyser = null;
  const secs = Math.round(rec.elapsed / 1000);
  const blob = new Blob(rec.chunks, { type: rec.recorder.mimeType || 'audio/webm' });
  rec.recorder = null;
  $('#rec-time').textContent = '0:00';
  if (rec.discard) { setMode('idle'); toast('Aufnahme verworfen.'); return; }
  if (secs < 1 || blob.size < 500) { setMode('idle'); toast('Das war zu kurz.'); return; }
  pendingUpload = { blob, secs };
  sendRecording();
}

async function sendRecording() {
  const proj = currentProject();
  if (proj) { sendProjectAudio(proj); return; }
  setMode('sending');
  for (let i = 0; i < 3; i++) {
    try {
      const r = await api('/api/capture/audio', {
        method: 'POST',
        body: pendingUpload.blob,
        headers: { 'content-type': pendingUpload.blob.type.split(';')[0] || 'audio/webm', 'x-duration': String(pendingUpload.secs) },
      });
      if (r?.id) mineSent.add(r.id);
      pendingUpload = null;
      setMode('idle');
      toast('Angekommen. Wird gerade sortiert …');
      refresh(true);
      return;
    } catch {
      await new Promise((r) => setTimeout(r, 1500 * (i + 1)));
    }
  }
  setMode('idle');
  $('#rec-start').replaceChildren(svg(ICON.mic), 'Erneut senden');
  toast('Senden hat nicht geklappt. Die Aufnahme ist noch da.');
}

$('#rec-start').addEventListener('click', () => (pendingUpload ? sendRecording() : startRecording()));
$('#rec-pause').addEventListener('click', togglePause);
$('#rec-discard').addEventListener('click', () => stopRecording(true));
$('#rec-send').addEventListener('click', () => stopRecording(false));
$('#rec-discard').replaceChildren(svg(ICON.trash), 'Verwerfen');
$('#rec-send').replaceChildren(svg(ICON.send), 'Senden');
$('#type-start').replaceChildren(svg(ICON.keyboard), h('span', { class: 'lbl' }, 'Tippen'));
$('#type-start').setAttribute('aria-label', 'Tippen');
setMode('idle');

window.addEventListener('beforeunload', (e) => {
  if (rec.recorder || pendingUpload) { e.preventDefault(); e.returnValue = ''; }
});

// ---------- Tippen ----------

$('#type-start').addEventListener('click', () => {
  setMode('type');
  $('#type-text').focus();
});
$('#type-cancel').addEventListener('click', () => {
  $('#type-text').value = '';
  setMode('idle');
});
$('#type-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const field = $('#type-text');
  const text = field.value.trim();
  if (!text) return;
  const proj = currentProject();
  if (proj) {
    field.blur();
    if (await sendProjectText(proj, text)) field.value = '';
    else setMode('type');
    return;
  }
  try {
    const r = await api('/api/capture/text', { method: 'POST', json: { text, list: tab === 'shop' ? 'shop' : 'todo' } });
    if (r?.id) mineSent.add(r.id);
    const typed = tab === 'shop' ? [] : r?.taskIds || []; // wörtlich übernommen, steht schon auf der Liste
    typed.forEach(flash);
    field.value = '';
    field.blur();
    setMode('idle');
    toast(typed.length > 1 ? `${typed.length} Aufgaben eingetragen.` : typed.length ? 'Eingetragen.' : 'Eingetragen. Wird gerade sortiert …');
    refresh(true);
  } catch (err) {
    toast(err.message);
  }
});

// ---------- Unterlagen ----------

async function prepareFile(file) {
  if (file.type === 'application/pdf') return file;
  try {
    const bmp = await createImageBitmap(file);
    const scale = Math.min(1, 2000 / Math.max(bmp.width, bmp.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(bmp.width * scale);
    canvas.height = Math.round(bmp.height * scale);
    canvas.getContext('2d').drawImage(bmp, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise((r) => canvas.toBlob(r, 'image/jpeg', 0.92));
    return blob || file;
  } catch {
    return file;
  }
}

async function uploadFile(file, taskId) {
  const prepared = await prepareFile(file);
  const type = prepared.type || file.type || 'image/jpeg';
  return api(`/api/upload${taskId ? `?taskId=${encodeURIComponent(taskId)}` : ''}`, {
    method: 'POST', body: prepared, headers: { 'content-type': type },
  });
}

async function importFile(file) {
  const status = $('#import-status');
  const result = $('#import-result');
  result.hidden = true;
  status.hidden = false;
  status.replaceChildren(h('span', { class: 'spinner' }), 'Wird erkannt und zugeordnet …');
  try {
    const r = await uploadFile(file);
    status.hidden = true;
    flash(r.taskId);
    await refresh(true);
    showImportResult(r);
  } catch (err) {
    status.textContent = err.message;
  }
}

function showImportResult(r) {
  const box = $('#import-result');
  const others = state.tasks.filter((t) => !t.done && t.id !== r.taskId);
  const select = h('select', { 'aria-label': 'Andere Aufgabe wählen' },
    h('option', { value: '' }, 'Als neue Aufgabe'),
    others.map((t) => h('option', { value: t.id }, t.title)));
  const moveRow = h('div', { class: 'row-actions', hidden: true }, select,
    h('button', {
      class: 'btn primary', type: 'button',
      onclick: async () => {
        try {
          const m = await api(`/api/attachments/${r.attachmentIds[0]}/move`, { method: 'POST', json: { taskId: select.value || null } });
          flash(m.taskId);
          toast(`Verschoben zu „${m.taskTitle}“.`);
          box.hidden = true;
          closeImport();
          refresh(true);
        } catch (err) { toast(err.message); }
      },
    }, 'Verschieben'));
  fill(box, 
    h('p', { class: 'title' }, r.qr ? 'QR-Code erkannt' : 'Unterlage gespeichert'),
    h('p', { class: 'small' }, r.created ? `Neue Aufgabe angelegt: „${r.taskTitle}“` : `Zugeordnet zu „${r.taskTitle}“`),
    r.aiError ? h('p', { class: 'small imp-error' }, `Ohne KI zugeordnet: ${r.aiError}`) : null,
    h('div', { class: 'row-actions' },
      h('button', { class: 'btn primary', type: 'button', onclick: () => { box.hidden = true; closeImport(); } }, 'Passt'),
      h('button', { class: 'btn secondary', type: 'button', onclick: () => { moveRow.hidden = false; select.focus(); } }, 'Andere Aufgabe')),
    moveRow);
  box.hidden = false;
}

$('#file-input').addEventListener('change', (e) => {
  const file = e.target.files?.[0];
  e.target.value = '';
  if (file) importFile(file);
});
const drop = $('#drop');
drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('over'); });
drop.addEventListener('dragleave', () => drop.classList.remove('over'));
drop.addEventListener('drop', (e) => {
  e.preventDefault();
  drop.classList.remove('over');
  const file = e.dataTransfer?.files?.[0];
  if (file) importFile(file);
});
$('.drop-icon').innerHTML = ICON.image;
async function copyAddress() {
  try { await navigator.clipboard.writeText(state.mail.address); toast('Adresse kopiert.'); } catch { toast('Kopieren ging nicht. Bitte von Hand markieren.'); }
}
$('#copy-address').addEventListener('click', copyAddress);

async function checkMail(btn) {
  const label = btn.textContent;
  btn.disabled = true;
  btn.textContent = 'Wird geprüft …';
  try {
    const r = await api('/api/mail/check', { method: 'POST' });
    toast(r.fresh ? `${r.fresh} neue Mail${r.fresh === 1 ? '' : 's'} verarbeitet.` : 'Keine neuen Mails im Postfach.');
  } catch (err) { toast(err.message); }
  btn.disabled = false;
  btn.textContent = label;
  refresh(true);
}
$('#mail-check').addEventListener('click', (e) => checkMail(e.currentTarget));
$('#mail-check-2').addEventListener('click', (e) => checkMail(e.currentTarget));

// Abdunkeln und Fenster bleiben immer vorbereitet und werden nur ein- und ausgeblendet
// bzw. verschoben. So muss Safari den Hintergrund nicht neu zeichnen (kein Flackern).
function setBackdrop(on) {
  $('#backdrop').classList.toggle('on', on);
}
const backdropOn = () => $('#backdrop').classList.contains('on');
function openSheet(which) {
  closeMenu();
  document.body.classList.remove('show-import', 'show-captures', 'show-ask', 'show-sugg');
  document.body.classList.add(`show-${which}`);
  setBackdrop(true);
}
function closeSheets() {
  if (document.body.classList.contains('show-ask')) stopAskRecording(true);
  document.body.classList.remove('show-import', 'show-captures', 'show-ask', 'show-sugg');
  if (!edit) setBackdrop(false);
}
const openImport = () => openSheet('import');
const closeImport = closeSheets;
$('#open-import').replaceChildren(svg(ICON.clip), h('span', { class: 'lbl' }, 'Unterlage'));
$('#open-import').setAttribute('aria-label', 'Unterlage hinzufügen');
$('#open-import').addEventListener('click', openImport);
$('#close-import').innerHTML = ICON.close;
$('#close-import').addEventListener('click', closeSheets);
$('#close-captures').innerHTML = ICON.close;
$('#close-captures').addEventListener('click', closeSheets);
$('#backdrop').addEventListener('click', () => { closeSheets(); if (edit) endEdit(); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') { closeSheets(); closeMenu(); } });

// Menü hinter dem Profilbild
function closeMenu() {
  $('#menu').hidden = true;
  $('#menu-btn').setAttribute('aria-expanded', 'false');
}
$('#menu-btn').addEventListener('click', (e) => {
  e.stopPropagation();
  const open = $('#menu').hidden;
  $('#menu').hidden = !open;
  $('#menu-btn').setAttribute('aria-expanded', String(open));
});
document.addEventListener('click', (e) => { if (!$('#menu').hidden && !e.target.closest('#menu')) closeMenu(); });
$('#menu-captures').addEventListener('click', () => openSheet('captures'));
$('#menu-memos').addEventListener('click', () => openAsk('memos'));

// ---------- Frag die App ----------
// Suchen in allem, was eingetragen wurde. Antwort mit Quellen, auf Wunsch gleich als Aufgabe.
const ask = { mode: 'start', busy: false, result: null, memos: null, rec: null, confirm: null };
$('#ask-btn').innerHTML = ICON.search;
$('#ask-btn').addEventListener('click', () => openAsk('start'));
$('#close-ask').innerHTML = ICON.close;
$('#close-ask').addEventListener('click', closeSheets);

function openAsk(mode) {
  ask.mode = mode;
  ask.confirm = null;
  if (mode === 'start') { ask.result = null; $('#ask-q').value = ''; }
  renderAsk();
  openSheet('ask');
  if (mode === 'memos') loadMemos();
  else if (window.matchMedia('(min-width: 900px)').matches) setTimeout(() => $('#ask-q').focus({ preventScroll: true }), 230);
}
function askGoButton() {
  const btn = $('#ask-go');
  const hasText = $('#ask-q').value.trim().length > 0;
  btn.classList.toggle('recording', Boolean(ask.rec));
  if (ask.rec) { btn.innerHTML = ICON.pause; btn.setAttribute('aria-label', 'Aufnahme beenden'); }
  else if (hasText) { btn.innerHTML = ICON.search; btn.setAttribute('aria-label', 'Fragen'); }
  else { btn.innerHTML = ICON.mic; btn.setAttribute('aria-label', 'Frage einsprechen'); }
}
$('#ask-q').addEventListener('input', askGoButton);
$('#ask-form').addEventListener('submit', (e) => { e.preventDefault(); runAsk($('#ask-q').value); });
$('#ask-go').addEventListener('click', () => {
  if (ask.rec) return stopAskRecording(false);
  if ($('#ask-q').value.trim()) return runAsk($('#ask-q').value);
  startAskRecording();
});

async function runAsk(q) {
  q = String(q || '').trim();
  if (!q || ask.busy) return;
  $('#ask-q').blur();
  ask.busy = true;
  ask.mode = 'answer';
  ask.result = null;
  renderAsk();
  try {
    ask.result = await api('/api/ask', { method: 'POST', json: { q }, timeout: 60000 });
  } catch (err) {
    ask.result = { question: q, answer: err.network ? 'Gerade keine Verbindung. Bitte gleich nochmal.' : err.message, sources: [], task: '' };
  }
  ask.busy = false;
  renderAsk();
}

async function startAskRecording() {
  if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) { toast('Hier geht keine Aufnahme. Bitte tippen.'); return; }
  let stream;
  try { stream = await navigator.mediaDevices.getUserMedia({ audio: true }); } catch { toast('Kein Zugriff aufs Mikrofon.'); return; }
  const type = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus'].find((t) => MediaRecorder.isTypeSupported(t)) || '';
  const recorder = new MediaRecorder(stream, type ? { mimeType: type } : undefined);
  const chunks = [];
  ask.rec = { stream, recorder, chunks, discard: false, timer: setTimeout(() => stopAskRecording(false), 30000) };
  recorder.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
  recorder.onstop = async () => {
    const r = ask.rec;
    ask.rec = null;
    stream.getTracks().forEach((t) => t.stop()); // Mikrofon sofort wieder freigeben
    clearTimeout(r?.timer);
    askGoButton();
    $('#ask-q').placeholder = 'z. B. Was wollte Oma zu Weihnachten?';
    if (!r || r.discard || !chunks.length) return;
    const blob = new Blob(chunks, { type: recorder.mimeType || type || 'audio/webm' });
    $('#ask-q').placeholder = 'Ich höre nach …';
    try {
      const { text } = await api('/api/transcribe', { method: 'POST', body: blob, headers: { 'content-type': blob.type.split(';')[0] } });
      $('#ask-q').placeholder = 'z. B. Was wollte Oma zu Weihnachten?';
      if (!text) { toast('Nichts verstanden. Bitte nochmal.'); return; }
      $('#ask-q').value = text;
      askGoButton();
      runAsk(text);
    } catch (err) {
      $('#ask-q').placeholder = 'z. B. Was wollte Oma zu Weihnachten?';
      toast(err.message);
    }
  };
  recorder.start();
  $('#ask-q').placeholder = 'Ich höre zu … zum Beenden antippen';
  askGoButton();
}
function stopAskRecording(discard) {
  if (!ask.rec) return;
  ask.rec.discard = discard;
  try { ask.rec.recorder.stop(); } catch { /* schon gestoppt */ }
}

async function loadMemos() {
  try { ask.memos = (await api('/api/memos')).memos; } catch (err) { ask.memos = []; toast(err.message); }
  if (ask.mode === 'memos') renderAsk();
}

function renderAsk() {
  askGoButton();
  const body = $('#ask-body');
  const memoCount = state?.memoCount || 0;
  const memoLink = memoCount ? h('button', { class: 'text-btn ask-memo-link', type: 'button', onclick: () => openAsk('memos') }, `Alles Gemerkte ansehen (${memoCount})`) : null;
  if (ask.mode === 'memos') {
    const list = ask.memos;
    let content;
    if (list == null) content = h('p', { class: 'ask-hint' }, 'Wird geladen …');
    else if (!list.length) content = h('p', { class: 'ask-empty' }, 'Noch nichts gemerkt. Sag zum Beispiel: „Oma wünscht sich übrigens einen Fotokalender.“');
    else content = h('div', { class: 'memo-list' }, list.map(memoEl));
    fill(body,
      h('p', { class: 'ask-hint' }, 'Infos, die beim Einsprechen nichts zu tun waren. Sie tauchen auf, wenn ihr danach fragt.'),
      content,
      h('button', { class: 'text-btn', type: 'button', onclick: () => openAsk('start') }, 'Eine Frage stellen'));
    return;
  }
  if (ask.mode === 'answer') {
    const r = ask.result;
    if (!r) { fill(body, h('div', { class: 'ask-dots', 'aria-label': 'Suche läuft' }, h('span'), h('span'), h('span'))); return; }
    const card = h('div', { class: 'ask-answer' }, h('p', { class: 'ask-a' }, r.answer));
    if (r.sources?.length) {
      card.append(h('div', { class: 'ask-sources' },
        h('span', { class: 'ask-src-title' }, 'Woher ich das weiß'),
        r.sources.map((x) => h('div', { class: 'ask-src' },
          h('span', { class: 'ask-av', html: x.who ? miniIcon(x.who, state.users) : '' }),
          h('span', { class: 'ask-src-text' }, h('span', null, `„${x.said}“`), h('span', { class: 'ask-src-meta' }, x.meta))))));
    }
    if (r.task) {
      const btn = h('button', {
        class: 'btn secondary ask-task', type: 'button',
        onclick: async () => {
          btn.disabled = true;
          try {
            await api('/api/tasks', { method: 'POST', json: { title: r.task } });
            btn.textContent = '✓ Als Aufgabe angelegt';
            refresh(true, true);
          } catch (err) { btn.disabled = false; toast(err.message); }
        },
      }, `Aufgabe: ${r.task}`);
      card.append(btn);
    }
    fill(body, card,
      h('div', { class: 'ask-more' },
        h('button', { class: 'text-btn', type: 'button', onclick: () => openAsk('start') }, 'Andere Frage'),
        memoLink));
    return;
  }
  fill(body,
    h('p', { class: 'ask-hint' }, 'Frag per Sprache oder tippe. Die App sucht in allem, was ihr eingesprochen, getippt oder als Unterlage abgelegt habt, auch in Erledigtem.'),
    h('div', { class: 'ask-examples' }, ['Was wollte Oma zu Weihnachten?', 'Wann haben wir zuletzt die Winterreifen gemacht?', 'Was steht noch für die Kita an?'].map((q) => h('button', {
      class: 'ask-ex', type: 'button', onclick: () => { $('#ask-q').value = q; runAsk(q); },
    }, q))),
    memoLink);
}
function memoEl(m) {
  const del = h('button', {
    class: 'text-btn soft', type: 'button',
    onclick: () => {
      if (ask.confirm !== m.id) { ask.confirm = m.id; del.textContent = 'Wirklich löschen?'; return; }
      memoDelete(m);
    },
  }, ask.confirm === m.id ? 'Wirklich löschen?' : 'Löschen');
  return h('div', { class: 'memo' },
    h('p', { class: 'memo-text' }, m.text),
    h('p', { class: 'memo-meta' }, `${m.createdBy} · ${fmtWhen(m.createdAt)}`),
    h('div', { class: 'memo-actions' },
      h('button', { class: 'text-btn accent', type: 'button', onclick: () => memoToTask(m) }, 'Zur Aufgabe'), del));
}
async function memoToTask(m) {
  try {
    await api(`/api/memos/${m.id}/task`, { method: 'POST', json: {} });
    toast('Steht jetzt bei den Aufgaben.');
    ask.memos = ask.memos.filter((x) => x.id !== m.id);
    renderAsk();
    refresh(true, true);
  } catch (err) { toast(err.message); }
}
async function memoDelete(m) {
  try {
    await api(`/api/memos/${m.id}`, { method: 'DELETE' });
    ask.memos = ask.memos.filter((x) => x.id !== m.id);
    ask.confirm = null;
    if (state) state.memoCount = Math.max(0, (state.memoCount || 1) - 1);
    renderAsk();
  } catch (err) { toast(err.message); }
}
$('#menu-import').addEventListener('click', () => openSheet('import'));

// ---------- Auf- und zuklappen ----------

for (const [btnSel, listSel] of [['#done-toggle', '#done']]) {
  $(btnSel).addEventListener('click', () => {
    const open = $(btnSel).getAttribute('aria-expanded') !== 'true';
    $(btnSel).setAttribute('aria-expanded', String(open));
    $(listSel).hidden = !open;
  });
}

// ---------- Küchen-Modus: Bildschirm bleibt an ----------

let wakeLock = null;
const kitchenOn = () => { try { return localStorage.getItem('wt-kitchen') === '1'; } catch { return false; } };
async function applyKitchen() {
  const on = kitchenOn();
  $('#kitchen').setAttribute('aria-pressed', String(on));
  $('#kitchen').textContent = on ? 'Bildschirm anlassen: an' : 'Bildschirm anlassen';
  // Im Einkauf-Reiter bleibt der Bildschirm ebenfalls an.
  const want = on || tab === 'shop';
  if (want && 'wakeLock' in navigator && document.visibilityState === 'visible') {
    if (!wakeLock || wakeLock.released) {
      try { wakeLock = await navigator.wakeLock.request('screen'); } catch { /* nicht überall erlaubt */ }
    }
  } else if (!want && wakeLock) {
    wakeLock.release(); wakeLock = null;
  }
}
for (const b of [$('#kitchen')]) {
  b.addEventListener('click', () => {
    try { localStorage.setItem('wt-kitchen', kitchenOn() ? '0' : '1'); } catch { /* egal */ }
    applyKitchen();
    toast(kitchenOn() ? 'Bildschirm bleibt jetzt an.' : 'Bildschirm darf wieder ausgehen.');
  });
}
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') { applyKitchen(); refresh(); }
});

// ---------- Himmel nach Tageszeit: je Person an oder aus ----------

function applySkyToggle() {
  const on = state?.prefs?.sky !== false;
  const b = $('#sky-toggle');
  b.setAttribute('aria-pressed', String(on));
  b.textContent = on ? 'Himmel nach Tageszeit: an' : 'Himmel nach Tageszeit: aus';
}
$('#sky-toggle').addEventListener('click', async () => {
  if (!state) return;
  const before = state.prefs?.sky !== false;
  state.prefs = { ...(state.prefs || {}), sky: !before };
  updateSky(state);
  applySkyToggle();
  try {
    const r = await api('/api/prefs', { method: 'POST', json: { sky: !before } });
    state.prefs = { ...state.prefs, sky: r.sky };
    cacheState();
    toast(r.sky ? 'Der Himmel folgt jetzt der Tageszeit.' : 'Wieder der ruhige Hintergrund.');
  } catch (err) {
    state.prefs = { ...state.prefs, sky: before };
    toast(err.network ? 'Gerade keine Verbindung. Bitte gleich nochmal.' : err.message);
  }
  updateSky(state);
  applySkyToggle();
});
const loadedOn = fmtIso.format(new Date());
setInterval(() => {
  if (kitchenOn() && fmtIso.format(new Date()) !== loadedOn && !rec.recorder && !pendingUpload && !isBusy()) location.reload();
}, 10 * 60 * 1000);

// ---------- Projekte: Listen zum Abhaken ----------
// Übersicht aller Projekte, im Projekt nur Kästchen und Text, nach Räumen sortiert.
// „Einfach losreden“ nimmt hier einzelne Sachen oder ein Thema; zu einem Thema kommt ein Vorschlag.

const ROOMS = ['Schlafzimmer', 'Kinderzimmer', 'Bad', 'Küche', 'Wohnzimmer', 'Arbeitszimmer', 'Flur', 'Keller', 'Auto', 'Vor der Abfahrt'];
const ROOMS_LAST = ['Sonstiges', 'Vor der Abfahrt'];
let projId = store.get('wt-proj', null);
const roomOpen = new Map(); // `${projektId}|${raum}` → auf/zu (sonst: zu, wenn alles erledigt)
const projFlash = new Set();
let sugg = null; // { pid, title, considered, suggestions, off:Set }

const currentProject = () => (tab === 'proj' && projId ? (state?.projects || []).find((p) => p.id === projId) || null : null);

function roomsOf(items) {
  const seenRooms = [];
  for (const it of items) if (!seenRooms.includes(it.room)) seenRooms.push(it.room);
  const rank = (r) => (ROOMS_LAST.includes(r) ? 1000 + ROOMS_LAST.indexOf(r) : ROOMS.includes(r) ? ROOMS.indexOf(r) : 100 + seenRooms.indexOf(r));
  return seenRooms.sort((a, b) => rank(a) - rank(b));
}

function openProject(id) {
  projId = id;
  store.set('wt-proj', projId);
  window.scrollTo(0, 0);
  renderProjects();
}

function renderProjects() {
  if (!state) return;
  const p = currentProject();
  if (projId && !p && state.projects) { projId = null; store.set('wt-proj', null); }
  document.body.classList.toggle('proj-list', tab === 'proj' && !p);
  $('#proj-count').textContent = (state.projects || []).length || '';
  if (p) renderProjectDetail(p);
  else renderProjectList();
}

function renderProjectList() {
  const list = (state.projects || []).slice().sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const cards = list.map((p) => {
    const total = p.items.length;
    const done = p.items.filter((i) => i.done).length;
    const sub = !total ? 'noch leer' : done === total ? `alles erledigt · ${total} ${total === 1 ? 'Sache' : 'Sachen'}` : done ? `${done} von ${total} erledigt` : `${total} ${total === 1 ? 'Sache' : 'Sachen'}`;
    return h('button', { class: 'proj-card', type: 'button', onclick: () => openProject(p.id) },
      h('span', { class: 'proj-card-main' },
        h('span', { class: 'proj-card-title' }, p.title),
        h('span', { class: 'proj-card-sub' }, sub),
        h('span', { class: 'proj-bar', 'aria-hidden': 'true' }, h('span', { style: `width:${total ? Math.round(100 * done / total) : 0}%` }))),
      svg(ICON.chevron, 'chev'));
  });
  fill($('#proj-body'),
    cards.length ? h('div', { class: 'group' }, cards)
      : h('div', { class: 'proj-empty' }, h('b', null, 'Noch keine Projekte'),
        h('span', null, 'Für Listen, die immer wiederkommen: Packliste für die Fahrt nach Hause, Kita-Tasche, Urlaub.')),
    cards.length ? h('p', { class: 'proj-hint' }, 'Listen, die immer wiederkommen. Danach einfach alles wieder auf offen stellen.') : null,
    h('div', { class: 'proj-new' }, h('button', { class: 'btn primary', type: 'button', onclick: () => openProjectDialog(null) },
      h('span', { class: 'ico', 'aria-hidden': 'true', html: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>' }), 'Neues Projekt')));
}

function renderProjectDetail(p) {
  const total = p.items.length;
  const done = p.items.filter((i) => i.done).length;
  const head = h('div', { class: 'proj-head' },
    h('button', { class: 'icon-btn proj-back', type: 'button', 'aria-label': 'Zurück zu allen Projekten', html: ICON.chevron, onclick: () => openProject(null) }),
    h('h2', { class: 'proj-title' }, p.title),
    h('button', { class: 'icon-btn proj-more', type: 'button', 'aria-label': 'Projekt umbenennen oder löschen', html: '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="5" cy="12" r="1.8"/><circle cx="12" cy="12" r="1.8"/><circle cx="19" cy="12" r="1.8"/></svg>', onclick: () => openProjectDialog(p) }));
  if (!total) {
    fill($('#proj-body'), head, h('div', { class: 'proj-empty' }, h('b', null, 'Noch leer'),
      h('span', null, 'Sag einzelne Sachen, oder einfach ein Thema: „Was müssen wir alles einpacken?“ Dann schlägt die App eine ganze Liste vor.')));
    return;
  }
  const progress = h('div', { class: 'proj-progress' }, h('span', null, `${done} von ${total} erledigt`),
    h('span', { class: 'proj-bar', 'aria-hidden': 'true' }, h('span', { style: `width:${Math.round(100 * done / total)}%` })));
  const rooms = roomsOf(p.items).map((room) => {
    const items = p.items.filter((i) => i.room === room);
    const d = items.filter((i) => i.done).length;
    const all = d === items.length;
    const key = `${p.id}|${room}`;
    const open = roomOpen.has(key) ? roomOpen.get(key) : !all;
    const list = open ? h('div', { class: 'room-list' }, items.map((it) => pitemEl(p, it))) : null;
    return h('section', { class: 'room', 'aria-label': room },
      h('button', {
        class: 'room-head', type: 'button', 'aria-expanded': String(open),
        onclick: () => {
          roomOpen.set(key, !open);
          renderProjects();
          if (!open) growIn([...document.querySelectorAll('.room')].find((s) => s.getAttribute('aria-label') === room)?.querySelector('.room-list'));
        },
      },
      h('span', { class: 'room-title' }, room),
      all ? h('span', { class: 'room-done' }, svg(ICON.check), 'alles erledigt') : h('span', { class: 'room-count' }, `${d} von ${items.length}`),
      svg(ICON.chevron, 'chev')),
      list);
  });
  fill($('#proj-body'), head, progress, rooms,
    h('p', { class: 'proj-hint' }, 'Einfach losreden geht hier auch mit einem Thema, zum Beispiel „Haben wir noch was vergessen?“ Lange drücken ändert einen Eintrag.'),
    done ? h('button', { class: 'proj-reset', type: 'button', onclick: () => resetProject(p) }, 'Alles wieder auf offen stellen') : null);
}

function pitemEl(p, it) {
  const el = h('button', {
    class: `pitem${it.done ? ' done' : ''}${projFlash.has(it.id) ? ' flash' : ''}`, type: 'button', 'aria-pressed': String(it.done),
    'aria-label': `${it.title}${it.done ? ', erledigt' : ''}. Antippen zum Abhaken, lange drücken zum Ändern.`,
  }, h('span', { class: 'pbox', html: CHECK_SVG }), h('span', { class: 'pitem-t' }, it.title));
  pressable(el, () => toggleProjectItem(p, it), () => openPitemDialog(p, it));
  return el;
}

function toggleProjectItem(p, it) {
  const done = !it.done;
  shopDo({ type: 'pcheck', pid: p.id, id: it.id, done });
  renderProjects();
  if (done && p.items.every((i) => i.done)) toast('Alles erledigt. Gute Fahrt!');
}

async function resetProject(p) {
  for (const it of p.items) it.done = false;
  for (const key of [...roomOpen.keys()]) if (key.startsWith(`${p.id}|`)) roomOpen.delete(key);
  renderProjects();
  try {
    await api(`/api/projects/${p.id}/reset`, { method: 'POST' });
    toast('Alles wieder offen. Bereit fürs nächste Mal.');
  } catch (err) { toast(err.network ? 'Gerade keine Verbindung. Bitte gleich nochmal.' : err.message); }
  refresh(true, true).then(renderProjects);
}

function flashNew(ids) {
  for (const id of ids) projFlash.add(id);
  setTimeout(() => { for (const id of ids) projFlash.delete(id); }, 1700);
}

// Antwort auf Gesprochenes oder Getipptes im Projekt
function handleProjectReply(p, r) {
  if (r.kind === 'suggest') {
    if (!r.suggestions.length) { toast('Es fehlt nichts mehr. Alles steht schon auf der Liste.'); return; }
    sugg = { pid: p.id, title: p.title, considered: r.considered || [], suggestions: r.suggestions, off: new Set(), had: p.items.length };
    renderSugg();
    openSheet('sugg');
    return;
  }
  const n = r.added?.length || 0;
  if (!n) { toast('Steht schon alles auf der Liste.'); return; }
  flashNew(r.added.map((a) => a.id));
  toast(n === 1 ? `„${r.added[0].title}“ eingetragen.` : `${n} Sachen eingetragen.`);
  refresh(true, true).then(renderProjects);
}

async function sendProjectText(p, text) {
  setMode('sending');
  try {
    const r = await api(`/api/projects/${p.id}/input`, { method: 'POST', json: { text }, timeout: 120000 });
    setMode('idle');
    handleProjectReply(p, r);
    return true;
  } catch (err) {
    setMode('idle');
    toast(err.network ? 'Gerade keine Verbindung. Bitte gleich nochmal.' : err.message);
    return false;
  }
}

async function sendProjectAudio(p) {
  setMode('sending');
  try {
    const r = await api(`/api/projects/${p.id}/audio`, {
      method: 'POST', body: pendingUpload.blob, timeout: 180000,
      headers: { 'content-type': pendingUpload.blob.type.split(';')[0] || 'audio/webm' },
    });
    pendingUpload = null;
    setMode('idle');
    handleProjectReply(p, r);
  } catch (err) {
    setMode('idle');
    if (err.network) {
      $('#rec-start').replaceChildren(svg(ICON.mic), 'Erneut senden');
      toast('Senden hat nicht geklappt. Die Aufnahme ist noch da.');
    } else {
      pendingUpload = null;
      toast(err.message);
    }
  }
}

function renderSugg() {
  if (!sugg) return;
  const picked = sugg.suggestions.filter((s) => !sugg.off.has(s.title)).length;
  $('#h-sugg').textContent = `Vorschlag für „${sugg.title}“`;
  const lead = sugg.had
    ? `${sugg.suggestions.length} ${sugg.suggestions.length === 1 ? 'Sache fehlt' : 'Sachen fehlen'} noch. Abwählen, was ihr nicht braucht.`
    : `${sugg.suggestions.length} Sachen, nach Räumen sortiert. Abwählen, was ihr nicht braucht.`;
  const rooms = roomsOf(sugg.suggestions.map((s) => ({ room: s.room || 'Sonstiges' })));
  fill($('#sugg-body'),
    h('p', { class: 'sugg-lead' }, lead),
    sugg.considered.length ? [h('p', { class: 'sugg-ctx-label' }, 'Daran hat die App gedacht'),
      h('div', { class: 'sugg-ctx' }, sugg.considered.map((c) => h('span', null, c)))] : null,
    !state.household ? h('p', { class: 'sugg-lead' }, 'Tipp: Im Menü unter „Unsere Familie“ eintragen, wer dazugehört. Dann passen die Vorschläge besser.') : null,
    rooms.flatMap((room) => [h('p', { class: 'sugg-room' }, room),
      ...sugg.suggestions.filter((s) => (s.room || 'Sonstiges') === room).map((s) => h('button', {
        class: 'sugg-item', type: 'button', 'aria-pressed': String(!sugg.off.has(s.title)),
        onclick: () => { if (sugg.off.has(s.title)) sugg.off.delete(s.title); else sugg.off.add(s.title); renderSugg(); },
      }, h('span', { class: 'pbox', html: CHECK_SVG }), h('span', { class: 'pitem-t' }, s.title)))]));
  const btn = $('#sugg-apply');
  btn.textContent = picked === 1 ? '1 Sache übernehmen' : `${picked} Sachen übernehmen`;
  btn.disabled = !picked;
}

$('#close-sugg').innerHTML = ICON.close;
$('#close-sugg').addEventListener('click', closeSheets);
$('#sugg-cancel').addEventListener('click', closeSheets);
$('#sugg-apply').addEventListener('click', async () => {
  if (!sugg) return;
  const items = sugg.suggestions.filter((s) => !sugg.off.has(s.title)).map((s) => ({ id: newUuid(), title: s.title, room: s.room }));
  const pid = sugg.pid;
  const btn = $('#sugg-apply');
  btn.disabled = true;
  try {
    await api(`/api/projects/${pid}/items`, { method: 'POST', json: { items } });
    flashNew(items.map((i) => i.id));
    for (const key of [...roomOpen.keys()]) if (key.startsWith(`${pid}|`)) roomOpen.delete(key);
    sugg = null;
    closeSheets();
    toast(items.length === 1 ? '1 Sache übernommen.' : `${items.length} Sachen übernommen, nach Räumen sortiert.`);
    refresh(true, true).then(renderProjects);
  } catch (err) {
    btn.disabled = false;
    toast(err.network ? 'Gerade keine Verbindung. Bitte gleich nochmal.' : err.message);
  }
});

// Projekt anlegen, umbenennen, löschen
let projDialogFor = null;
function openProjectDialog(p) {
  projDialogFor = p;
  $('#proj-h').textContent = p ? 'Projekt' : 'Neues Projekt';
  $('#proj-name').value = p ? p.title : '';
  $('#proj-hint').hidden = Boolean(p);
  const del = $('#proj-delete');
  del.hidden = !p;
  del.textContent = 'Löschen';
  delete del.dataset.confirm;
  $('#proj-dialog').showModal();
  setTimeout(() => $('#proj-name').focus(), 50);
}
$('#proj-cancel').addEventListener('click', () => $('#proj-dialog').close());
$('#proj-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const title = $('#proj-name').value.trim();
  if (!title) return;
  $('#proj-dialog').close();
  try {
    if (projDialogFor) {
      await api(`/api/projects/${projDialogFor.id}`, { method: 'PATCH', json: { title } });
    } else {
      const p = await api('/api/projects', { method: 'POST', json: { title } });
      projId = p.id;
      store.set('wt-proj', projId);
    }
  } catch (err) { toast(err.network ? 'Gerade keine Verbindung. Bitte gleich nochmal.' : err.message); }
  refresh(true, true).then(renderProjects);
});
$('#proj-delete').addEventListener('click', async () => {
  const del = $('#proj-delete');
  if (!del.dataset.confirm) { del.dataset.confirm = '1'; del.textContent = 'Wirklich löschen?'; return; }
  const p = projDialogFor;
  $('#proj-dialog').close();
  try {
    await api(`/api/projects/${p.id}`, { method: 'DELETE' });
    projId = null;
    store.set('wt-proj', null);
    toast(`„${p.title}“ gelöscht.`);
  } catch (err) { toast(err.network ? 'Gerade keine Verbindung. Bitte gleich nochmal.' : err.message); }
  refresh(true, true).then(renderProjects);
});

// Eintrag ändern (lange drücken)
let pitemFor = null;
function openPitemDialog(p, it) {
  pitemFor = { p, it };
  $('#pitem-name').value = it.title;
  const rooms = [...new Set([...roomsOf(p.items), ...ROOMS, 'Sonstiges'])];
  $('#pitem-room').replaceChildren(...rooms.map((r) => h('option', { value: r, selected: r === it.room }, r)));
  const del = $('#pitem-delete');
  del.textContent = 'Löschen';
  delete del.dataset.confirm;
  $('#pitem-dialog').showModal();
}
$('#pitem-cancel').addEventListener('click', () => $('#pitem-dialog').close());
$('#pitem-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const { p, it } = pitemFor;
  const changes = { title: $('#pitem-name').value.trim(), room: $('#pitem-room').value };
  $('#pitem-dialog').close();
  if (!changes.title) return;
  Object.assign(it, changes);
  renderProjects();
  try { await api(`/api/projects/${p.id}/items/${it.id}`, { method: 'PATCH', json: changes }); } catch (err) { toast(err.network ? 'Gerade keine Verbindung. Bitte gleich nochmal.' : err.message); }
  refresh(true, true).then(renderProjects);
});
$('#pitem-delete').addEventListener('click', async () => {
  const del = $('#pitem-delete');
  if (!del.dataset.confirm) { del.dataset.confirm = '1'; del.textContent = 'Wirklich?'; return; }
  const { p, it } = pitemFor;
  $('#pitem-dialog').close();
  p.items = p.items.filter((x) => x.id !== it.id);
  renderProjects();
  try { await api(`/api/projects/${p.id}/items/${it.id}`, { method: 'DELETE' }); } catch (err) { toast(err.network ? 'Gerade keine Verbindung. Bitte gleich nochmal.' : err.message); }
  refresh(true, true).then(renderProjects);
});

// Unsere Familie (für bessere Vorschläge)
$('#menu-house').addEventListener('click', () => {
  closeMenu();
  $('#house-text').value = state?.household || '';
  $('#house-dialog').showModal();
});
$('#house-cancel').addEventListener('click', () => $('#house-dialog').close());
$('#house-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const text = $('#house-text').value.trim();
  $('#house-dialog').close();
  try {
    const r = await api('/api/household', { method: 'PUT', json: { text } });
    if (state) state.household = r.household;
    toast('Gespeichert. Die Vorschläge berücksichtigen das jetzt.');
  } catch (err) { toast(err.network ? 'Gerade keine Verbindung. Bitte gleich nochmal.' : err.message); }
});

async function logout() {
  await api('/api/logout', { method: 'POST' }).catch(() => {});
  location.href = '/login';
}
$('#logout').addEventListener('click', logout);

setTab(tab, true);
applyKitchen();
refresh(true);
if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
window.addEventListener('online', () => refresh(true));
