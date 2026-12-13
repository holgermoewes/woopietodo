// WoopieTodo – Oberfläche
import { avatar, miniIcon, ICON } from '/icons.js';

const $ = (sel) => document.querySelector(sel);
let state = null;
let pollTimer = null;
const openIds = new Set();
const flashIds = new Set();
const celebrating = new Set();
let edit = null; // { id, title, due, assignee, note, removeAtt:Set, confirmDelete }
const knownCaptureStatus = new Map();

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
const svg = (markup, cls) => h('span', { class: cls || 'ico', html: markup, 'aria-hidden': 'true' });

async function api(url, { method = 'GET', json, body, headers = {} } = {}) {
  const res = await fetch(url, {
    method,
    credentials: 'same-origin',
    headers: json ? { 'content-type': 'application/json', ...headers } : headers,
    body: json ? JSON.stringify(json) : body,
  });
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
  if (due < t) return { text: `überfällig seit ${fmtDay(due)}`, urgent: true };
  if (due === t) return { text: 'heute', urgent: true };
  if (due === addDays(t, 1)) return { text: 'morgen', urgent: true };
  const n = daysBetween(t, due);
  return { text: n <= 6 ? fmtDay(due) : `${fmtDay(due)}`, urgent: n <= 2 };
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
    : `Screenshot von ${att.addedBy || '?'}`;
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
  } else if (att.type === 'image') {
    visual = h('a', { class: 'att-thumb', href: `/api/files/${att.id}`, target: '_blank', rel: 'noopener', 'aria-label': 'Bild öffnen' },
      h('img', { src: `/api/files/${att.id}`, alt: att.kind || 'Unterlage', loading: 'lazy' }));
  } else {
    visual = h('span', { class: 'att-icon' }, svg(ICON.pdf));
    info.append(h('a', { href: `/api/files/${att.id}`, target: '_blank', rel: 'noopener' }, 'PDF öffnen'));
  }
  return h('div', { class: 'att' }, visual, info);
}

function metaLine(t) {
  const meta = h('span', { class: 'meta' }, userIcon(t.createdBy), t.createdBy);
  if (t.done) {
    meta.append(` · erledigt von ${t.doneBy || '?'}`);
  } else if (t.due) {
    const d = dueInfo(t.due);
    meta.append(h('span', { class: d.urgent ? 'urgent' : null }, ` · ${d.text}`));
  }
  return meta;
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
      if (isEditing) { edit = null; } else if (openIds.has(t.id)) openIds.delete(t.id); else openIds.add(t.id);
      render(true);
    },
  }, h('span', { class: 'ttl' }, t.title), metaLine(t));
  const row = h('div', { class: 'row' }, check, main);
  if (t.attachments.some((a) => a.qr)) row.append(h('span', { class: 'badge', 'aria-label': 'Mit QR-Code', html: ICON.qr }));
  else if (t.attachments.length) row.append(h('span', { class: 'badge', 'aria-label': 'Mit Unterlage', html: ICON.clip }));
  if (t.assignee) row.append(h('span', { 'aria-label': `${t.assignee} übernimmt`, html: avatar(t.assignee, state.users, 28), class: 'av-wrap' }));
  art.append(row);

  if (isOpen && !isEditing) {
    const details = h('div', { class: 'details' });
    if (t.note) details.append(h('p', { class: 'note' }, t.note));
    for (const att of t.attachments) details.append(attachmentBlock(att));
    if (t.audioCaptureId) {
      details.append(h('audio', { controls: true, preload: 'none', src: `/api/audio/${t.audioCaptureId}` }));
      if (!t.done && state.ai.voice) details.append(h('button', { class: 'btn secondary', type: 'button', onclick: () => retryCapture(t.audioCaptureId) }, 'Nochmal automatisch umwandeln'));
    }
    const actions = h('div', { class: 'actions' });
    if (!t.done) {
      if (t.assignee) {
        actions.append(h('span', { class: 'pill-who' }, userIcon(t.assignee), `${t.assignee} übernimmt`));
        if (t.assignee === state.me) actions.append(h('button', { class: 'link', type: 'button', onclick: () => patch(t.id, { assignee: null }) }, 'doch nicht'));
      } else {
        actions.append(h('button', { class: 'btn primary', type: 'button', onclick: () => patch(t.id, { assignee: state.me }, 'Ist jetzt bei dir.') }, 'Ich übernehme das'));
      }
    }
    actions.append(h('button', { class: 'btn secondary', type: 'button', onclick: () => startEdit(t) }, svg(ICON.pencil), 'Ändern'));
    details.append(actions);
    art.append(details);
  }
  if (isEditing) art.append(editEl(t));
  return art;
}

// ---------- Ändern ----------

function startEdit(t) {
  edit = { id: t.id, title: t.title, due: t.due || '', assignee: t.assignee || '', note: t.note || '', removeAtt: new Set(), confirmDelete: false };
  openIds.delete(t.id);
  render(true);
  setBackdrop(window.matchMedia('(max-width: 899px)').matches);
  setTimeout(() => document.querySelector('.task.editing .edit input')?.focus({ preventScroll: true }), 50);
}
function endEdit() {
  edit = null;
  setBackdrop(false);
  render(true);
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
    class: 'edit',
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
  const hour = Number(fmtHour.format(new Date()));
  if (hour < 11) return 'Guten Morgen';
  if (hour < 18) return 'Hallo';
  return 'Guten Abend';
}

function isBusy() {
  return Boolean(edit) || celebrating.size > 0 || ['type-text'].includes(document.activeElement?.id)
    || document.activeElement?.tagName === 'SELECT';
}

function render(force = false) {
  if (!state || (!force && isBusy())) return;

  const g = $('#greeting');
  g.replaceChildren(`${greeting()}, ${state.me}`, userAvatar(state.me, 30));
  const long = fmtLong.format(new Date());
  $('#sub').replaceChildren(long, state.doneToday ? ' · heute schon ' : '', state.doneToday ? h('b', null, `${state.doneToday} erledigt`) : '');

  const missing = [];
  if (!state.ai.voice) missing.push('Spracherkennung (OPENAI_API_KEY)');
  if (!state.ai.claude) missing.push('Claude (ANTHROPIC_API_KEY)');
  const problems = [];
  if (missing.length) problems.push(`Noch nicht eingerichtet: ${missing.join(' · ')}.`);
  if (state.ai.claude && state.ai.claudeError) problems.push(`Claude funktioniert gerade nicht: ${state.ai.claudeError}`);
  $('#banner').hidden = !problems.length;
  $('#banner').textContent = `${problems.join(' ')} Die App funktioniert, nur einfacher.`;

  const horizon = addDays(state.today, 7);
  const open = state.tasks.filter((t) => !t.done || celebrating.has(t.id));
  const now = open.filter((t) => !t.due || t.due <= horizon).sort((a, b) => {
    if (a.due && b.due) return a.due.localeCompare(b.due);
    if (a.due) return -1;
    if (b.due) return 1;
    return b.createdAt.localeCompare(a.createdAt);
  });
  const later = open.filter((t) => t.due && t.due > horizon).sort((a, b) => a.due.localeCompare(b.due));
  const done = state.tasks.filter((t) => t.done && !celebrating.has(t.id)).sort((a, b) => (b.doneAt || '').localeCompare(a.doneAt || ''));

  $('#open-count').textContent = `${open.length} offen`;
  $('#now').replaceChildren(...(now.length ? now.map(taskEl) : [h('p', { class: 'empty' }, 'Gerade steht nichts an. Neue Aufgabe? Einfach losreden.')]));

  const lt = $('#later-toggle');
  lt.hidden = !later.length;
  lt.replaceChildren(`Später · ${later.length}`, svg(ICON.chevron));
  $('#later').replaceChildren(...later.map(taskEl));
  $('#later').hidden = lt.getAttribute('aria-expanded') !== 'true' || !later.length;

  const dt = $('#done-toggle');
  dt.hidden = !done.length;
  dt.replaceChildren(`Erledigt in den letzten 7 Tagen · ${done.length}`, svg(ICON.chevron));
  $('#done').replaceChildren(...done.map(taskEl));
  $('#done').hidden = dt.getAttribute('aria-expanded') !== 'true' || !done.length;

  renderMail();
  renderImports();
  renderCaptures();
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
  last.hidden = !m.lastMail;
  if (m.lastMail) {
    last.textContent = `Letzte Mail${m.lastMail.subject ? ` „${m.lastMail.subject}“` : ''} (${fmtWhen(m.lastMail.at)}): ${m.lastMail.result}`;
  }
  $('#mail-check').hidden = !m.ready;
}

function renderImports() {
  const list = $('#imports');
  const items = state.imports || [];
  list.closest('.recent').hidden = !items.length;
  list.replaceChildren(...items.map((i) => h('li', null,
    h('b', null, i.label || 'Unterlage'),
    `${i.created ? 'neu angelegt: ' : 'zugeordnet zu '}„${i.taskTitle}“ · ${i.by}, ${fmtWhen(i.at)}`,
    i.details?.length ? h('span', { class: 'imp-details' }, i.details.join(' · ')) : null,
    i.aiError ? h('span', { class: 'imp-error' }, `Ohne KI zugeordnet: ${i.aiError}`) : null,
    state.ai.claude && !state.ai.claudeError ? h('button', { class: 'link small', type: 'button', onclick: (e) => retryImport(i.id, e.currentTarget) }, 'Nochmal zuordnen') : null)));
}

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
  if (!c) return;
  const body = $('#capture-body');
  let title;
  if (c.status === 'processing') title = h('p', { class: 'cap-title' }, h('span', { class: 'spinner' }), 'Wird sortiert …');
  else if (c.status === 'error') title = h('p', { class: 'cap-title' }, 'Gespeichert, nicht sortiert');
  else title = h('p', { class: 'cap-title' }, `${c.taskTitles.length} ${c.taskTitles.length === 1 ? 'Aufgabe' : 'Aufgaben'} notiert`);
  body.replaceChildren(
    title,
    h('p', { class: 'muted small' }, userIcon(c.user), ` ${c.user} · ${fmtWhen(c.createdAt)}`),
    c.taskTitles.length ? h('ol', null, c.taskTitles.map((t) => h('li', null, t))) : null,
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
    if (before === 'processing' && cap.status === 'done') {
      toast(`${cap.taskTitles.length} ${cap.taskTitles.length === 1 ? 'Aufgabe' : 'Aufgaben'} notiert.`);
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
  try {
    state = await api('/api/state');
    if (!silent) render(force);
  } catch (err) {
    if (!/anmelden/.test(err.message)) {
      $('#banner').hidden = false;
      $('#banner').textContent = 'Keine Verbindung zum Server. Ich versuche es gleich wieder.';
    }
  }
  const busy = state?.captures.some((c) => c.status === 'processing') || (state?.mail.enabled && !state?.mail.ready && !state?.mail.error);
  pollTimer = setTimeout(() => refresh(), busy ? 2000 : 15000);
}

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
    || document.body.classList.contains('show-import') || !$('#backdrop').hidden
    || document.querySelector('dialog[open]') || ['rec', 'paused', 'sending'].includes($('#composer').dataset.mode);

  const place = (y, opacity) => {
    el.style.transform = `translate(-50%, ${y}px)`;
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
  setMode('sending');
  for (let i = 0; i < 3; i++) {
    try {
      await api('/api/capture/audio', {
        method: 'POST',
        body: pendingUpload.blob,
        headers: { 'content-type': pendingUpload.blob.type.split(';')[0] || 'audio/webm', 'x-duration': String(pendingUpload.secs) },
      });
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
$('#type-start').replaceChildren(svg(ICON.keyboard), 'Tippen');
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
  try {
    await api('/api/capture/text', { method: 'POST', json: { text } });
    field.value = '';
    field.blur();
    setMode('idle');
    toast('Eingetragen. Wird gerade sortiert …');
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
  box.replaceChildren(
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
$('#copy-address').addEventListener('click', async () => {
  try { await navigator.clipboard.writeText(state.mail.address); toast('Adresse kopiert.'); } catch { toast('Kopieren ging nicht. Bitte von Hand markieren.'); }
});

$('#mail-check').addEventListener('click', async () => {
  const btn = $('#mail-check');
  btn.disabled = true;
  btn.textContent = 'Wird geprüft …';
  try {
    const r = await api('/api/mail/check', { method: 'POST' });
    toast(r.fresh ? `${r.fresh} neue Mail${r.fresh === 1 ? '' : 's'} verarbeitet.` : 'Keine neuen Mails im Postfach.');
  } catch (err) { toast(err.message); }
  btn.disabled = false;
  btn.textContent = 'Postfach jetzt prüfen';
  refresh(true);
});

function setBackdrop(on) {
  $('#backdrop').hidden = !on;
}
function openImport() {
  document.body.classList.add('show-import');
  setBackdrop(true);
}
function closeImport() {
  document.body.classList.remove('show-import');
  if (!edit) setBackdrop(false);
}
$('#open-import').replaceChildren(svg(ICON.clip), 'Unterlage');
$('#open-import').addEventListener('click', openImport);
$('#close-import').innerHTML = ICON.close;
$('#close-import').addEventListener('click', closeImport);
$('#backdrop').addEventListener('click', () => { closeImport(); if (edit) endEdit(); });

// ---------- Auf- und zuklappen ----------

for (const [btnSel, listSel] of [['#later-toggle', '#later'], ['#done-toggle', '#done']]) {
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
  document.body.classList.toggle('kitchen', on);
  for (const b of [$('#kitchen'), $('#kitchen-m')]) b.setAttribute('aria-pressed', String(on));
  if (on && 'wakeLock' in navigator && document.visibilityState === 'visible') {
    try { wakeLock = await navigator.wakeLock.request('screen'); } catch { /* nicht überall erlaubt */ }
  } else if (!on && wakeLock) {
    wakeLock.release(); wakeLock = null;
  }
}
for (const b of [$('#kitchen'), $('#kitchen-m')]) {
  b.addEventListener('click', () => {
    try { localStorage.setItem('wt-kitchen', kitchenOn() ? '0' : '1'); } catch { /* egal */ }
    applyKitchen();
    toast(kitchenOn() ? 'Bildschirm bleibt jetzt an.' : 'Bildschirm darf wieder ausgehen.');
  });
}
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') { applyKitchen(); refresh(); }
});
const loadedOn = fmtIso.format(new Date());
setInterval(() => {
  if (kitchenOn() && fmtIso.format(new Date()) !== loadedOn && !rec.recorder && !pendingUpload && !isBusy()) location.reload();
}, 10 * 60 * 1000);

async function logout() {
  await api('/api/logout', { method: 'POST' }).catch(() => {});
  location.href = '/login';
}
$('#logout').addEventListener('click', logout);
$('#logout-m').addEventListener('click', logout);

applyKitchen();
refresh(true);
