// Apartment 13: interface. Talks to the engine only through CONTRACT.md.
const $ = (s, r = document) => r.querySelector(s);
const REF = new URL('ref/', import.meta.url).href;                  // next to this file, wherever the page itself lies
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const body = document.body;
const reduceQuery = matchMedia('(prefers-reduced-motion: reduce)');
const reduced = () => reduceQuery.matches;
const touch = matchMedia('(pointer: coarse)').matches;
const isPhone = () => matchMedia('(max-width: 700px) and (min-height: 501px)').matches;   // portrait phone
const isShort = () => matchMedia('(max-height: 500px)').matches;                            // landscape phone
const isWide = () => matchMedia('(min-width: 1380px) and (min-height: 501px)').matches;     // room for a tray and the finishes panel
const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v));

function el(tag, props = {}, ...kids) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
    else if (k === 'text') n.textContent = v;
    else if (k === 'style') n.style.cssText = v;
    else if (v != null && (v !== false || k.startsWith('aria-'))) n.setAttribute(k, v);
  }
  n.append(...kids.filter(k => k != null));
  return n;
}
function icon(name, cls = '') {
  const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  s.setAttribute('class', 'i ' + cls); s.setAttribute('aria-hidden', 'true');
  s.innerHTML = `<use href="#i-${name}"/>`;
  return s;
}
const keys = (...k) => k.map(x => el('kbd', { text: x }));
/* Where a control stands, in CSS pixels, without the few pixels it still travels while it appears. null when it is not on the page. */
function box(s) {
  const n = $(s); if (!n?.offsetWidth) return null;
  let left = 0, top = 0; for (let e = n; e; e = e.offsetParent) { left += e.offsetLeft; top += e.offsetTop; }
  return { left, top, right: left + n.offsetWidth, bottom: top + n.offsetHeight };
}

/* Nearest slider light for each render, used while comparing when the engine has no exact light of its own
   (engine.setViewLight). A view may also carry {light:{time,spots,lamps}}. */
const RENDER_LIGHT = {
  livW: { time: .33, spots: .15, lamps: .5 }, livN: { time: .33, spots: .1, lamps: .15 }, kitB: { time: .12, spots: 0, lamps: .5 }, kitA: { time: .25, spots: .1, lamps: .5 },
  bed: { time: 1, spots: 1, lamps: .7 }, guest: { time: .33, spots: .05, lamps: 0 }, hall: { time: .66, spots: .5, lamps: .6 }, bath: { time: 1, spots: 1, lamps: 1 }
};
const RENDER_DINING = { kitA: 'A', kitB: 'B' };
const STOPS = [['Morning', 0, 510], ['Midday', .33, 780], ['Evening sun', .66, 1170], ['Night', 1, 1350]];

/* Stored state: hot-reload data first, then localStorage. Everything works without either. */
const KEY = 'apartment13.v1';
let canStore = true;
function readStored() {
  const hot = window.claude?.hot?.data;
  if (hot && hot.v === 1) return hot;
  try { return JSON.parse(localStorage.getItem(KEY)) || {}; } catch { canStore = false; return {}; }
}
const stored = readStored();
// a damaged entry must not take the whole list with it
const sound = v => v && typeof v === 'object' && v.design && typeof v.design === 'object' ? [{ id: String(v.id ?? ''), name: String(v.name || 'Version').slice(0, 40), thumb: /^data:image\//.test(v.thumb) ? v.thumb : '', design: { look: v.design.look, dining: v.design.dining, finishes: v.design.finishes && typeof v.design.finishes === 'object' ? v.design.finishes : {} } }] : [];
let engine, versions = Array.isArray(stored.versions) ? stored.versions.flatMap(sound) : [];
let hintSeen = !!stored.hintSeen;
const design = { look: '', dining: 'B', finishes: {} };
const light = { time: .33, spots: 0, lamps: 0 };
const lastOn = { spots: .8, lamps: .8 };
let defaults = {}, defaultDining = 'B', past = [], future = [];
let room = '', tray = null, finOpen = false, openSlot = null, cmp = null, booted = false;

const snapshotState = () => ({ v: 1, design, light, versions, hintSeen });
let saveTimer;
// Storage full: keep the choices and leave out the pictures. No storage at all: everything stays in memory.
function writeStored() {
  const s = snapshotState();
  for (const v of [versions, versions.map(v => ({ ...v, thumb: '' }))]) try { localStorage.setItem(KEY, JSON.stringify({ ...s, versions: v })); return canStore = true; } catch { /* try the smaller one */ }
  return canStore = false;
}
function persist() { if (!booted) return; clearTimeout(saveTimer); saveTimer = setTimeout(writeStored, 250); }

/* ---------- Page zoom: see ui.css, touch-action ---------- */
const zoomed = () => document.body.classList.toggle('zoomed', visualViewport.scale > 1.01);
if (window.visualViewport) { visualViewport.addEventListener('resize', zoomed); zoomed(); }

/* ---------- Loading ---------- */
const leaf = $('#ld-leaf');
let shown = 0, broken = false;
function progress(p, label) {
  if (broken || document.body.classList.contains('ready')) return; // files that were on their way still arrive after a failure
  p = shown = Math.max(shown, clamp(p || 0));                      // the door never swings back
  leaf.classList.add('live');
  leaf.style.transform = `rotateY(${5 + p * 67}deg)`;
  $('#ld-spill').style.opacity = p * .9;
  if (label) $('#ld-label').textContent = label;
  $('#ld-pct').textContent = Math.round(p * 100) + '%';
  $('#ld-line').setAttribute('aria-valuenow', Math.round(p * 100));
}
function reveal() {
  const l = $('#loader'), d = $('#ld-door').getBoundingClientRect();
  l.style.setProperty('--zx', d.left + d.width * .55 + 'px');
  l.style.setProperty('--zy', d.top + d.height * .5 + 'px');
  l.style.setProperty('--zoom', Math.max(innerWidth / d.width, innerHeight / d.height) * 2.1);
  leaf.style.transform = 'rotateY(86deg)';
  l.classList.add('leaving');
  setTimeout(() => { l.remove(); $('#app').inert = false; body.classList.add('ready'); if (!hintSeen) showHint(); }, reduced() ? 420 : 1650);
}
function failed(err) {
  broken = true; console.error(err);
  leaf.classList.add('live'); leaf.style.transform = 'rotateY(5deg)';
  $('#ld-spill').style.opacity = .1;
  const line = el('p', { role: 'alert' }), again = el('button', { text: 'Try again', onclick: () => location.reload() });
  $('#ld-line').replaceWith(line); $('#ld-actions').replaceChildren(again);
  line.textContent = err?.code === 'old' ? 'This browser is too old for the walkthrough. Please update it.' : err?.code === 'network' || /fetch|import/i.test(err?.message) || !navigator.onLine ? 'The connection was lost while the apartment was loading.' : /webgl|context/i.test(err?.message) ? 'The walkthrough could not start. It needs a browser with 3D graphics (WebGL).' : 'The walkthrough could not start. Please try again, or open it in another browser.';
  again.focus();                                                   // the controls behind stay inert
}

/* ---------- Finishes, looks, versions ---------- */
const copy = d => ({ look: d.look, dining: d.dining, finishes: { ...d.finishes } });
const same = (a, b) => a.look === b.look && a.dining === b.dining && Object.keys(defaults).every(s => a.finishes[s] === b.finishes[s]);
const lookOf = id => engine.looks.find(l => l.id === id);
const lookTarget = l => ({ ...defaults, ...l.finishes }), lookDining = l => l.dining || defaultDining;   // a look always gives the same flat, whatever came before it

function setSlot(slot, id) {
  const f = engine.finishes.find(f => f.slot === slot);
  if (!f || !f.options.some(o => o.id === id)) return;
  design.finishes[slot] = id;
  if (engine.state.finishes?.[slot] !== id) engine.setFinish(slot, id);
}
function setLook(id) {
  const l = lookOf(id); if (!l) return;
  engine.applyLook(id);
  design.look = id;
  const want = lookTarget(l);
  for (const s in want) setSlot(s, want[s]);           // the same result whether or not the engine clears unlisted slots
  setDining(lookDining(l));
}
function setDining(d) { design.dining = d; if (engine.state.dining !== d) engine.setDining(d); }
const isLook = l => { const want = lookTarget(l); return lookDining(l) === design.dining && Object.keys(want).every(s => want[s] === design.finishes[s]); };
function applyDesign(d) {
  if (d.look && d.look !== design.look && lookOf(d.look)) setLook(d.look);
  for (const s in defaults) if (d.finishes?.[s]) setSlot(s, d.finishes[s]);
  if (d.dining) setDining(d.dining);
}
/* The engine could not load something (no connection): it keeps showing what was there, and so do the controls */
function undone({ what, slot, id, back }) {
  const name = what === 'dining' ? DININGS.find(d => d[0] === id)?.[2] : engine.finishes.find(f => f.slot === slot)?.options.find(o => o.id === id)?.label;
  if (what === 'finish') design.finishes[slot] = back; else if (!cmp && design.dining === id) design.dining = back;
  design.look = engine.looks.find(isLook)?.id || design.look; if (past.length && same(past[past.length - 1], design)) past.pop();
  renderDesign(); persist(); toast(`${name ? `“${name}”` : 'This'} could not be loaded. Check the connection and try again.`);
}
function commit(fn) {
  const before = copy(design);
  fn();
  design.look = engine.looks.find(isLook)?.id || design.look;      // back to a look by hand counts as that look
  const changed = !same(before, design);
  if (changed) { past.push(before); if (past.length > 60) past.shift(); future = []; dropToast('design'); }
  renderDesign(); persist(); return changed;
}
function step(from, to) { if (!from.length) return false; dropToast('design'); to.push(copy(design)); applyDesign(from.pop()); renderDesign(); persist(); return true; }
const undo = () => step(past, future), redo = () => step(future, past);
const changesIn = d => (d.dining !== defaultDining) + Object.keys(defaults).filter(s => (d.finishes?.[s] ?? defaults[s]) !== defaults[s]).length;
const isChanged = () => changesIn(design) > 0;
const lookEdited = () => { const l = lookOf(design.look); return !!l && !isLook(l); };

/* Hold the button: the engine shows the original design, nothing is changed. A short tap says that it wants to be held. */
function peek(on) {
  if (peek.on === on || (on && !isChanged())) return;
  peek.on = on;
  const f = on ? defaults : design.finishes;
  for (const s in defaults) if (engine.state.finishes?.[s] !== f[s]) engine.setFinish(s, f[s]);
  const d = on ? defaultDining : design.dining; if (engine.state.dining !== d) engine.setDining(d);
  if (on) { peek.t = performance.now(); toast('The original design'); clearTimeout(toastTimer); }
  else if (performance.now() - peek.t < 350) toast('Hold the button to see the original design'); else dropToast('note');
}

peek.on = false;

/* Swatches drawn as the material they stand for: grain, boards, veins or weave from the option's own colours */
function kindOf(f) {
  const s = (f.slot + ' ' + f.label).toLowerCase();
  return /floor/.test(s) ? 'floor' : /wood|joinery/.test(s) ? 'wood' : /stone|worktop|counter|marble/.test(s) ? 'stone' : /sofa|curtain|rug|fabric|cushion|throw/.test(s) ? 'cloth' : 'flat';
}
function paint(f, o) {
  const kind = kindOf(f), sw = o.swatch || [], plain = /paint|white|linen|cement|concrete|grey|gray|lacquer/i.test(o.label);
  const [a = '#ccc', b = /wood|floor/.test(kind) && !plain ? `color-mix(in srgb, ${sw[0]} 84%, #2a1808)` : undefined, c = b] = sw;
  if (kind === 'cloth') return `repeating-linear-gradient(0deg, rgba(43,37,32,.09) 0 1px, transparent 1px 3px), repeating-linear-gradient(90deg, rgba(255,255,255,.1) 0 1px, transparent 1px 3px), ${a}`;
  if (!b) return a;
  const thin = `color-mix(in srgb, ${b} 55%, transparent)`;
  if (kind === 'wood') return `repeating-linear-gradient(90deg, transparent 0 4px, ${b} 4px 5px, transparent 5px 9px, ${thin} 9px 11px, transparent 11px 17px, ${b} 17px 18px, transparent 18px 23px), ${a}`;
  if (kind === 'floor' && /herring|chevron/i.test(o.label)) return ['', '-'].map((s, i) => `repeating-linear-gradient(${s}45deg, ${a} 0 5px, rgba(43,30,18,.3) 5px 6px, ${b} 6px 11px, rgba(43,30,18,.3) 11px 12px) ${i ? 100 : 0}% 0 / 50.5% 100% no-repeat`).join(',');
  if (kind === 'floor') return `repeating-linear-gradient(0deg, rgba(43,30,18,.3) 0 1px, transparent 1px 11px), repeating-linear-gradient(0deg, ${a} 0 11px, ${b} 11px 22px)`;
  if (kind === 'stone') return `linear-gradient(118deg, transparent 27%, ${b} 29% 30%, transparent 36%), linear-gradient(103deg, transparent 56%, ${c} 60%, transparent 68%), linear-gradient(141deg, transparent 74%, ${b} 75%, transparent 78%), ${a}`;
  return `linear-gradient(90deg, ${a} 60%, ${b} 60%)`;
}
const optOf = (f, id) => f.options.find(o => o.id === id) || f.options[0];
const DININGS = [['B', 'kitB', 'Walnut table, globe lights'], ['A', 'kitA', 'Marble table, cane chairs']];

function renderFinishes(toTop) {
  const list = $('#p-mat'), top = toTop ? 0 : list.scrollTop, kids = [], strip = $('.opts', list), was = strip && [strip.dataset.slot, strip.scrollLeft];
  for (const id of [room, null, ...engine.rooms.map(r => r.id).filter(id => id !== room)]) {
    const slots = engine.finishes.filter(f => (f.room ?? null) === id);
    if (!slots.length && id !== 'kit') continue;
    kids.push(el('div', { class: 'group' }, el('h3', { text: id === null ? 'Whole apartment' : roomName(id) }),
      id === null ? null : id === room ? el('span', { text: 'You are here' }) : el('button', { class: 'link', 'data-k': 'go' + id, 'aria-label': `Go to ${roomName(id)}`, text: 'Go there', onclick: () => engine.goTo(id) })));
    if (id === 'kit') kids.push(el('div', { class: 'dines', role: 'group', 'aria-label': 'Dining table' }, ...DININGS.map(([d, img, label]) =>
      el('button', { class: 'dine', 'aria-pressed': design.dining === d, 'data-k': 'dine' + d, onclick: () => commit(() => setDining(d)) }, el('img', { src: `${REF}${img}_s.webp`, alt: '' }), label))));
    for (const f of slots) {
      const cur = optOf(f, design.finishes[f.slot]), open = openSlot === f.slot;
      const head = el('button', { class: 'slot-head', 'aria-label': `${f.label}, ${id ? roomName(id) : 'whole apartment'}: ${cur.label}${cur.id !== defaults[f.slot] ? ', changed from the design' : ''}`, 'aria-expanded': open, 'data-k': 'slot' + f.slot, onclick: () => { openSlot = open ? null : f.slot; renderFinishes(); } },
        el('span', { class: 'sample', style: 'background:' + paint(f, cur) }),
        el('span', { class: 'txt' }, el('b', { text: f.label }), el('span', { text: cur.label })),
        cur.id !== defaults[f.slot] ? el('i', { class: 'mark' }) : null, icon('chev', 'chev'));
      kids.push(el('div', { class: 'slot' }, head, open ? el('div', { class: 'opts', role: 'group', 'data-slot': f.slot, 'aria-label': `${f.label}${id ? ', ' + roomName(id) : ''}` }, ...f.options.map((o, i) =>
        el('button', { class: 'opt', 'aria-pressed': o.id === cur.id, 'data-k': f.slot + o.id, onclick: () => commit(() => setSlot(f.slot, o.id)) },
          el('span', { class: 'sample', style: 'background:' + paint(f, o) }), o.label, i === 0 && !/as designed/i.test(o.label) ? el('small', { text: 'As designed' }) : null))) : null));
    }
  }
  const key = list.contains(document.activeElement) && document.activeElement.dataset.k;
  list.replaceChildren(...kids);
  list.scrollTop = top;
  const now = $('.opts', list), on = now && $('[aria-pressed="true"]', now);   // one row that scrolls sideways on portrait phones
  if (now) { const x = on.offsetLeft, pad = 18; now.scrollLeft = was && was[0] === now.dataset.slot ? clamp(was[1], x + on.offsetWidth + pad - now.clientWidth, x - pad) : x + on.offsetWidth / 2 - now.clientWidth / 2; }
  if (key) $(`[data-k="${CSS.escape(key)}"]`, list)?.focus({ preventScroll: true });
}
const noteOf = l => !l ? '' : l.dining && l.dining !== defaultDining && !/table/i.test(l.note) ? `${l.note}, ${l.dining === 'A' ? 'marble' : 'walnut'} table` : l.note || '';
const lookNote = () => { const l = lookOf(design.look); return lookEdited() ? `${l.label}, with your changes` : noteOf(l); };
function renderLooks() {
  const edited = lookEdited(), list = $('#looks'), left = list.scrollLeft, key = list.contains(document.activeElement) && document.activeElement.dataset.k;
  $('#look-note').textContent = lookNote();
  const pick = [/wall/i, /wood|joinery/i, /floor/i, /stone|worktop|counter/i, /sofa|curtain/i].map(re => engine.finishes.find(f => re.test(f.slot + ' ' + f.label))).filter(Boolean);
  const note = t => () => { $('#look-note').textContent = t ?? lookNote(); };
  list.replaceChildren(...engine.looks.map(l => {
    const want = lookTarget(l), on = l.id === design.look;
    return el('button', { class: 'look', 'aria-pressed': on, 'data-k': l.id, onclick: () => { commit(() => setLook(l.id)); $('#looks [aria-pressed="true"]')?.scrollIntoView({ block: 'nearest', inline: 'center', behavior: reduced() ? 'auto' : 'smooth' }); }, onpointerenter: note(on ? null : noteOf(l)), onfocus: note(on ? null : noteOf(l)), onpointerleave: note(), onblur: note() },
      el('span', { class: 'board', 'aria-hidden': 'true' }, ...pick.map(f => el('i', { style: 'background:' + paint(f, optOf(f, want[f.slot])) }))),
      el('span', { text: l.label }), on && edited ? el('small', { text: 'Edited' }) : null);
  }));
  list.scrollLeft = left;
  if (key) $(`[data-k="${CSS.escape(key)}"]`, list)?.focus({ preventScroll: true });
}
function renderVersions() {
  let n = versions.length + 1; while (versions.some(v => v.name === `Version ${n}`)) n++;
  const input = el('input', { type: 'text', id: 'ver-name', maxlength: '40', 'aria-label': 'Name of this version', placeholder: `Version ${n}`, autocomplete: 'off', enterkeyhint: 'done' });
  input.value = $('#ver-name')?.value || '';                       // a name being typed survives a change in the list
  const save = async () => {
    const name = input.value.trim() || input.placeholder;
    let thumb = '';
    try { thumb = await engine.capture(240) || ''; if (thumb.length > 60000) thumb = await shrink(thumb); } catch { /* a version without a picture is fine */ }
    versions.unshift({ id: Date.now().toString(36), name, thumb, design: copy(design) });
    input.value = ''; writeStored(); renderVersions(); toast(`Saved “${name}”`);
  };
  const form = el('form', { class: 'save-form', onsubmit: e => { e.preventDefault(); input.blur(); save(); } }, input, el('button', { class: 'btn', type: 'submit', text: 'Save' }));
  const describe = d => { const c = changesIn(d); return c ? `${c} ${c === 1 ? 'change' : 'changes'} from the design` : 'As designed'; };
  $('#p-ver').replaceChildren(el('div', { class: 'group' }, el('h3', { text: 'Save what you see now' })), form,
    el('p', { class: 'note', text: canStore ? 'A version keeps the finishes and the dining table, in this browser only.' : 'This browser is not keeping data, so versions last until you close the page.' }),
    ...(versions.length ? [el('div', { class: 'vers' }, ...versions.map(v => el('div', { class: 'ver' },
      el('button', { class: 'ver-load', 'aria-label': `Load ${v.name}, ${describe(v.design)}`, onclick: () => { const changed = commit(() => applyDesign(v.design)); toast(`Loaded “${v.name}”`, changed ? 'Undo' : null, undo, 'design'); } },
        v.thumb ? el('img', { src: v.thumb, alt: '' }) : el('span', { class: 'noimg' }), el('span', {}, el('b', { text: v.name }), el('em', { text: describe(v.design) }))),
      el('button', { class: 'mini', 'aria-label': `Delete ${v.name}`, onclick: () => { const i = versions.indexOf(v); versions.splice(i, 1); persist(); renderVersions(); toast(`Deleted “${v.name}”`, 'Undo', () => { versions.splice(i, 0, v); persist(); renderVersions(); }, 'version'); } }, icon('trash')))))] : []));
}
async function shrink(url) {
  const i = new Image(); i.src = url; await i.decode();
  const c = document.createElement('canvas'); c.width = 240; c.height = Math.round(240 * i.height / i.width);
  c.getContext('2d').drawImage(i, 0, 0, c.width, c.height);
  return c.toDataURL('image/jpeg', .7);
}
function renderDesign() {
  renderFinishes(); renderLooks();
  const c = isChanged();
  $('#b-undo').disabled = !past.length; $('#b-redo').disabled = !future.length;
  $('#b-reset').disabled = $('#b-peek').disabled = !c; $('#dot').hidden = !c;
}
function showTab(ver, focus) {
  for (const [id, on] of [['mat', !ver], ['ver', ver]]) { const t = $('#tab-' + id); t.setAttribute('aria-selected', on); t.tabIndex = on ? 0 : -1; $('#p-' + id).hidden = !on; if (on && focus) t.focus(); }
  $('#fin-foot').hidden = ver;
  if (ver) renderVersions();
}

/* ---------- Light ---------- */
function clockText(t) {
  let i = STOPS.findIndex((s, n) => n && t <= s[1]); if (i < 1) i = STOPS.length - 1;
  const a = STOPS[i - 1], b = STOPS[i], m = Math.round((a[2] + (b[2] - a[2]) * clamp((t - a[1]) / (b[1] - a[1]))) / 5) * 5;
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
}
let tween = 0;
function setTime(t, animate) {
  cancelAnimationFrame(tween);
  const from = light.time, t0 = performance.now();
  const put = v => { light.time = v; engine.setTime(v); renderLight(); };
  if (!animate || reduced()) { put(t); persist(); return; }
  (function run(now) { const k = clamp((now - t0) / 700), e = k * k * (3 - 2 * k); put(from + (t - from) * e); if (k < 1) tween = requestAnimationFrame(run); else persist(); })(t0);
}
function setLevel(kind, v) { light[kind] = v; if (v > 0) lastOn[kind] = v; engine[kind === 'spots' ? 'setSpots' : 'setLamps'](v); renderLight(); persist(); }
function nightLamps(t) { if (t > .88 && !light.spots && !light.lamps) { setLevel('lamps', lastOn.lamps); toast('It is dark, so the lamps are on'); } }
function applyLight(l) { engine.setTime(l.time); engine.setSpots(l.spots); engine.setLamps(l.lamps); }
function renderLight() {
  const r = $('#time'); r.value = light.time; r.setAttribute('aria-valuetext', clockText(light.time)); $('#clock').textContent = clockText(light.time);
  $$('#stops button').forEach((b, i) => b.setAttribute('aria-pressed', Math.abs(light.time - STOPS[i][1]) < .02));
  for (const k of ['spots', 'lamps']) {
    const s = $(`#d-${k} input`), w = $(`#d-${k} .switch`), pc = Math.round(light[k] * 100) + '%';
    s.value = light[k]; s.style.setProperty('--v', pc); s.setAttribute('aria-valuetext', pc); w.setAttribute('aria-checked', light[k] > 0);
  }
}
function buildLight() {
  $('#stops').append(...STOPS.map(([label, t]) => el('button', { text: label, style: `--t:${t}`, onclick: () => { setTime(t, true); nightLamps(t); } })));
  $('#time').addEventListener('input', e => setTime(+e.target.value));
  $('#time').addEventListener('change', e => nightLamps(+e.target.value));
  for (const [k, label, ic] of [['spots', 'Ceiling spots', 'spot'], ['lamps', 'Lamps and LED', 'lamp']]) {
    $('#d-' + k).append(icon(ic), el('span', { text: label, 'aria-hidden': 'true' }), el('input', { type: 'range', min: 0, max: 1, step: .05, 'aria-label': label + ', brightness', oninput: e => setLevel(k, +e.target.value) }),
      el('button', { class: 'switch', role: 'switch', 'aria-label': label, onclick: () => setLevel(k, light[k] > 0 ? 0 : lastOn[k]) }));
  }
}

/* ---------- Panels ---------- */
const trays = { rooms: ['#t-rooms', '#b-rooms'], more: ['#t-more', '#b-more'], light: ['#t-light', '[data-tray="light"]'], looks: ['#t-looks', '[data-tray="looks"]'] };
const firstIn = p => $('[aria-current="true"], [aria-pressed="true"], [aria-selected="true"]', p) || $('input, button:not([data-close]):not(:disabled)', p);
// kb: opened with the keyboard or a screen reader, so focus moves into the panel. Closing gives it back to the button.
function setTray(name, kb) {
  const old = tray && trays[tray], had = old && $(old[0]).contains(document.activeElement);
  tray = name;
  if (name && !isWide() && finOpen && name !== 'rooms' && name !== 'more') setFinishes(false);
  if (name) { dismissHint(); dropToast('note'); if (mapState === 'large') setMap(touch ? 'off' : 'small'); }
  for (const k in trays) $(trays[k][0]).hidden = k !== name;
  $('#b-rooms').setAttribute('aria-expanded', name === 'rooms'); $('#b-more').setAttribute('aria-expanded', name === 'more');
  syncPanels();
  if (name && kb) (name === 'light' ? $('#time') : firstIn($(trays[name][0])))?.focus({ preventScroll: true });
  else if (!name && had) $(old[1]).focus({ preventScroll: true });
}
function setFinishes(on, kb) {
  const had = $('#finishes').contains(document.activeElement);
  finOpen = on; peek(false);
  if (on) { dismissHint(); dropToast('note'); if (mapState === 'large') setMap(touch ? 'off' : 'small'); if (!isWide()) setTray(null); openSlot = engine.finishes.find(f => f.room === room)?.slot || openSlot; showTab(false); renderFinishes(true); }
  $('#finishes').hidden = !on;
  syncPanels();
  if (on && kb) $('#tab-mat').focus({ preventScroll: true });
  else if (!on && had) $('[data-tray="finishes"]').focus({ preventScroll: true });
}
function syncPanels() {
  for (const b of $$('[data-tray]')) b.setAttribute('aria-expanded', b.dataset.tray === 'finishes' ? finOpen : tray === b.dataset.tray);
  body.classList.toggle('sheet', finOpen || tray === 'light' || tray === 'looks');
  body.classList.toggle('fin', finOpen); body.classList.toggle('looking', tray === 'looks');
  arrange();
}
function arrange() { sendInsets(); placeToast(); }
/* Tells the engine how much of the picture the controls cover on each side, in CSS pixels, so that the floor plan can sit in what is left. Optional for the engine. */
function sendInsets() {
  if (!engine?.setInsets) return;
  const p = finOpen ? box('#finishes') : tray === 'light' || tray === 'looks' ? box(trays[tray][0]) : null, low = isPhone(), zoom = !low && box('#plan-tools'), side = p && !low && (finOpen || isShort());
  engine.setInsets({ top: box('#top')?.bottom || 0, right: zoom ? innerWidth - zoom.left : side ? innerWidth - p.left : 0, bottom: innerHeight - Math.min(p && !side ? p.top : innerHeight, box('#dock')?.top ?? innerHeight), left: 0 });
}
const toggleTray = (n, kb) => n === 'finishes' ? setFinishes(!finOpen, kb) : setTray(tray === n ? null : n, kb);

const say = text => { const s = $('#say'); s.textContent = ''; setTimeout(() => { s.textContent = text; }, 60); };
/* One message at a time. kind: 'note' = plain, leaves when a panel opens; 'lost' = the picture has stopped, stays until it is back; 'design' = its Undo is for the latest change, leaves with the next one; 'version' = its Undo stands on its own. */
let toastTimer, toastKind = '';
function toast(text, action, fn, kind) {
  if (toastKind === 'lost' && kind !== 'lost' && !$('#toast').hidden) return;
  const t = $('#toast'), b = action && el('button', { text: action, onclick: e => { hideToast(); fn(); if (!e.detail) (finOpen ? $('.tabs [aria-selected="true"]') : $('[data-tray="finishes"]')).focus({ preventScroll: true }); } });
  toastKind = action ? kind : 'note';
  t.replaceChildren(el('span', { text }), ...(b ? [b] : []));
  t.hidden = true; void t.offsetWidth; t.hidden = false; say(action ? `${text}. ${action} is available.` : text);
  placeToast(); armToast();
}
const hideToast = () => { clearTimeout(toastTimer); $('#toast').hidden = true; };
const dropToast = kind => { if (toastKind === kind) hideToast(); };
const armToast = () => { clearTimeout(toastTimer); if (toastKind !== 'lost') toastTimer = setTimeout(hideToast, $('#toast button') ? 7000 : 3000); };
// It waits for a mouse on its button and for keyboard focus. A touch leaves no such trace, so it can never keep a message on screen.
$('#toast').addEventListener('pointerover', e => { if (e.pointerType === 'mouse') clearTimeout(toastTimer); });
$('#toast').addEventListener('pointerout', armToast); $('#toast').addEventListener('focusout', armToast);
$('#toast').addEventListener('focusin', e => { if (e.target.matches(':focus-visible')) clearTimeout(toastTimer); });
/* Portrait phones: under the top row. Elsewhere: above the place of the dock, also while a panel hides the dock, and beside or above whatever stands there.
   Called again whenever a panel, the map, the mode or the window changes. */
function placeToast() {
  const t = $('#toast'); if (t.hidden) return;
  const gap = 12, W = innerWidth, H = innerHeight, bar = $('#place').offsetHeight, top = box('#top'), foot = box('#bottom').bottom;
  let lo = top.left, hi = top.right, y;
  t.style.maxWidth = hi - lo + 'px'; t.style.left = 0;
  const w = t.offsetWidth, h = t.offsetHeight;
  if (cmp) y = foot - h;
  else if (isPhone()) y = Math.min(Math.max(top.bottom, box('#t-rooms')?.bottom || 0, box('#t-more')?.bottom || 0) + 8, H - h - gap);
  else {
    const short = isShort(), has = l => l.map(box).filter(Boolean), over = has(short ? ['#hint', '#prompt'] : ['#hint', '#prompt', '#t-light', '#t-looks']);
    const beside = has(['#finishes', '#map', '#map-open', '#stick', '#t-rooms', '#t-more', ...(short ? ['#t-light', '#t-looks', '#plan-tools'] : [])]);
    y = Math.min(foot - bar, ...over.map(b => b.top)) - gap - h;
    for (let n = 0; n < 4; n++) {
      lo = top.left; hi = top.right;
      const near = beside.filter(b => b.bottom > y - gap && b.top < y + h + gap);
      for (const b of near) if (b.left + b.right < W) lo = Math.max(lo, b.right + gap); else hi = Math.min(hi, b.left - gap);
      const low = near.filter(b => b.top > top.bottom + h + 2 * gap);      // what it can climb over when there is no room beside it
      if (hi - lo >= w || !low.length) break;
      y = Math.min(...low.map(b => b.top)) - gap - h;
    }
    t.style.maxWidth = Math.max(hi - lo, 160) + 'px';
  }
  t.style.visibility = hi - lo < 160 ? 'hidden' : '';                   // only on the smallest phones, while a list is open
  const half = t.offsetWidth / 2;
  t.style.left = Math.max(lo, Math.min(W / 2, hi - half) - half, 0) + 'px'; t.style.top = y + h - t.offsetHeight + 'px';
}

/* Names and shortcuts of the icon buttons, on hover and on keyboard focus */
const tip = $('#tip'); let tipTimer;
function showTip(b) {
  if (!b.isConnected || b.closest('dialog') || !b.offsetWidth) return;
  tip.replaceChildren(b.getAttribute('aria-label'), ...(b.dataset.key && !touch ? keys(b.dataset.key) : []));
  tip.hidden = false;
  const r = b.getBoundingClientRect(), w = tip.offsetWidth, h = tip.offsetHeight, side = b.closest('.column'), up = r.top > innerHeight / 2;
  tip.style.left = Math.round(side ? r.left - w - 8 : clamp(r.left + r.width / 2 - w / 2, 8, innerWidth - w - 8)) + 'px';
  tip.style.top = Math.round(side ? r.top + r.height / 2 - h / 2 : up ? r.top - h - 8 : r.bottom + 8) + 'px';
}
function hideTip() { clearTimeout(tipTimer); tip.hidden = true; }
const tipFor = e => { const b = e.target.closest?.('button[aria-label]'); return b && b.getAttribute('role') !== 'switch' && (b.id === 'b-2d' || !b.innerText.trim()) ? b : null; };
document.addEventListener('pointerover', e => { if (e.pointerType !== 'mouse') return; const b = tipFor(e), was = !tip.hidden; hideTip(); if (b) tipTimer = setTimeout(showTip, was ? 0 : 450, b); });
document.addEventListener('focusin', e => { const b = tipFor(e); if (b?.matches(':focus-visible')) showTip(b); else hideTip(); });
for (const ev of ['focusout', 'pointerdown', 'wheel', 'click']) document.addEventListener(ev, hideTip, true);

/* ---------- Dialogs ---------- */
function openModal(id) {
  setTray(null); hideTip();
  const d = $(id); if (d.open) return;
  hideToast(); d.showModal(); engine.pause(true);
  d.tabIndex = -1; d.focus();
}
const modalOpen = () => !!$('dialog[open]');
for (const d of $$('dialog')) {
  d.addEventListener('close', () => engine?.pause(false));
  d.addEventListener('click', e => { if (e.target.closest('[data-dismiss]')) d.close(); });
  d.addEventListener('pointerdown', e => { if (e.target !== d) return; const r = d.getBoundingClientRect(); if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) d.close(); });
}

const roomName = id => engine.rooms.find(r => r.id === id)?.name || 'Apartment';
const viewName = v => v.name || roomName(v.room);
let galView;
function pickView(id, focus) {
  galView = engine.views.find(v => v.id === id) || engine.views[0];
  const i = $('#gal-img'); i.src = `${REF}${galView.id}.webp`; i.alt = 'Design render: ' + viewName(galView);
  $('#gal-name').textContent = viewName(galView);
  $$('#gal-strip button').forEach(b => { const on = b.dataset.view === galView.id; b.setAttribute('aria-pressed', on); if (on) { b.closest('.gal-room').scrollIntoView({ block: 'nearest', inline: 'nearest' }); if (focus) b.focus({ preventScroll: true }); } });
}
const stepView = d => { const vs = engine.views; pickView(vs[(vs.indexOf(galView) + d + vs.length) % vs.length].id, $('#gal-strip').contains(document.activeElement)); };
function openGallery() {
  if (!$('#gal-strip').children.length) $('#gal-strip').append(...engine.rooms.map(r => [r, engine.views.filter(v => v.room === r.id)]).filter(x => x[1].length).map(([r, vs]) =>
    el('div', { class: 'gal-room' }, el('div', {}, ...vs.map(v => el('button', { 'data-view': v.id, 'aria-label': viewName(v), onclick: () => pickView(v.id) }, el('img', { src: `${REF}${v.id}_s.webp`, alt: '' })))), el('p', { text: r.name, 'aria-hidden': 'true' }))));
  openModal('#m-gallery');
  pickView((galView?.room === room ? galView : engine.views.find(v => v.room === room) || galView || engine.views[0]).id);
}
async function snapshot() {
  setTray(null);
  try {
    $('#shot-img').src = await engine.capture(1920);
    $('#shot-note').textContent = touch ? 'Press and hold the picture to save it.' : 'Right-click the picture to save or copy it.';
    openModal('#m-shot');
  } catch (e) { console.error(e); toast('The picture could not be taken. Try again.'); }
}
const controls = () => touch
  ? [['Push the stick', ' to walk'], ['Drag', ' to look around'], ['Tap the floor', ' to walk there']]
  : [['Drag', ' to look around'], [keys('W', 'A', 'S', 'D'), ' to walk'], ['Click the floor', ' to walk there'], [keys('Shift'), ' to run'], [keys('1', '2', '3'), ' to change the view']];
const mac = /Mac|iP/.test(navigator.platform);
function openHelp() {
  const rows = touch
    ? [['Stick', 'Walk. Push it past the edge to run'], ['Drag', 'Look around'], ['Tap the floor', 'Walk to that spot'], ['Tap a door', 'Open or close it'], ['Floor plan', 'Drag to turn it, tap a room to go there']]
    : [['Drag', 'Look around'], [keys('W', 'A', 'S', 'D'), 'Walk. The arrow keys work too'], [keys('Shift'), 'Run'], ['Click the floor', 'Walk to that spot'], ['Click a door', 'Open or close it'],
      [keys('1', '2', '3'), 'First person, third person, floor plan'], ['Floor plan', 'Drag to turn it, click a room to go there'], ['Scroll', 'Come closer or go back, in third person and floor plan'], ['Click the map', 'Walk to that spot'], [keys('L', 'K', 'F', 'R'), 'Light, looks, finishes, renders'], [keys('M'), 'Map'], [keys(mac ? 'Cmd' : 'Ctrl', 'Z'), 'Undo a change. With Shift: redo it'], [keys('H'), 'Hide or show the controls'], [keys('Esc'), 'Close what is open']];
  $('#help').replaceChildren(...rows.flatMap(([a, b]) => [el('dt', {}, ...[a].flat()), el('dd', { text: b })]));
  openModal('#m-help');
}
function showHint() {
  $('#hint').replaceChildren(el('ul', { class: 'hint-list' }, ...controls().map(([a, b]) => el('li', {}, el('b', {}, ...[a].flat()), b))), el('button', { class: isPhone() ? 'link' : 'btn', text: 'Got it', onclick: dismissHint }));
  $('#hint').hidden = false; body.classList.add('hinting'); arrange();
}
function dismissHint() { if ($('#hint').hidden) return; $('#hint').hidden = true; body.classList.remove('hinting'); hintSeen = true; arrange(); persist(); }

/* ---------- Compare ---------- */
function frameRect() {
  const t = $('#cmp-top').getBoundingClientRect(), f = $('#cmp-foot').getBoundingClientRect(), short = isShort(), rem = parseFloat(getComputedStyle(document.documentElement).fontSize);
  const top = short ? 8 : t.bottom + 10, foot = short ? 8 : innerHeight - f.top + 10, left = short ? t.left + 8 * rem : isPhone() ? 0 : t.left, right = short ? innerWidth - t.right + 3.5 * rem : left;
  const a = cmp.view.aspect, W = innerWidth - left - right, H = innerHeight - top - foot, w = Math.min(W, H * a), h = w / a;
  return { x: clamp((innerWidth - w) / 2, left, innerWidth - right - w), y: top + (H - h) / 2, w, h };
}
function layoutCompare() {
  if (!cmp) return;
  const r = frameRect(), f = $('#cmp-frame');
  f.style.cssText = `left:${r.x}px;top:${r.y}px;width:${r.w}px;height:${r.h}px`;
  setDivider(cmp.x);
  engine.setCompare(r);
}
function setDivider(x) {
  cmp.x = clamp(x);
  const w = $('#cmp-frame').clientWidth, bar = $('#cmp-bar'), pc = Math.round(cmp.x * 100);
  $('#cmp-frame').style.setProperty('--x', cmp.x * 100 + '%'); bar.setAttribute('aria-valuenow', pc); bar.setAttribute('aria-valuetext', `${pc}% render, ${100 - pc}% walkthrough`);
  $('#tag-l').style.opacity = cmp.x * w > $('#tag-l').offsetWidth + 24 ? 1 : 0; $('#tag-r').style.opacity = (1 - cmp.x) * w > $('#tag-r').offsetWidth + 24 ? 1 : 0;
}
async function compare(view) {
  const match = cmp ? cmp.match : true, token = {}, first = !cmp;
  cmp = { view, x: 1, match, token };
  if (first) { setTray(null); setFinishes(false); dismissHint(); hideToast(); }
  body.classList.add('comparing'); $('#compare').hidden = false;
  $('#cmp-name').textContent = viewName(view);
  $('#tag-r').textContent = isChanged() ? 'Walkthrough, with your changes' : 'Walkthrough';
  $('#cmp-img').src = `${REF}${view.id}.webp`; $('#cmp-img').alt = 'Design render: ' + viewName(view);
  layoutCompare();
  engine.setDining(RENDER_DINING[view.id] || design.dining);
  compareLight();
  if (first) $('#cmp-bar').focus({ preventScroll: true }); else say(viewName(view));
  await engine.goView(view.id);
  if (cmp?.token !== token) return;
  layoutCompare();
  if (reduced()) return cmp.held || setDivider(.5);
  const t0 = performance.now();
  (function run(now) { if (cmp?.token !== token || cmp.held) return; const k = clamp((now - t0) / 800); setDivider(1 - .5 * (1 - (1 - k) ** 3)); if (k < 1) requestAnimationFrame(run); })(t0);
}
function compareLight() {
  const id = cmp.view.id, own = cmp.view.light;
  if (cmp.match && engine.setViewLight) engine.setViewLight(id);
  else { engine.setViewLight?.(null); applyLight(cmp.match ? (Number.isFinite(own?.time) ? own : RENDER_LIGHT[id] || light) : light); }
  $('#b-cmp-light').setAttribute('aria-pressed', cmp.match);
}
function endCompare(kb) {
  if (!cmp) return;
  cmp = null; engine.setCompare(null); engine.setViewLight?.(null);
  applyLight(light); engine.setDining(design.dining);
  $('#compare').hidden = true; body.classList.remove('comparing');
  if (kb) setTimeout(() => $('#view').focus({ preventScroll: true }), 30);      // to the picture: the walking keys work at once
}
function buildCompare() {
  const f = $('#cmp-frame'), at = e => { const r = f.getBoundingClientRect(); cmp.held = true; setDivider((e.clientX - r.left) / r.width); };
  f.addEventListener('pointerdown', e => { f.setPointerCapture(e.pointerId); at(e); });
  f.addEventListener('pointermove', e => { if (f.hasPointerCapture(e.pointerId)) at(e); });
  $('#cmp-bar').addEventListener('keydown', e => {
    const x = { ArrowLeft: cmp.x - .05, ArrowDown: cmp.x - .05, ArrowRight: cmp.x + .05, ArrowUp: cmp.x + .05, PageDown: cmp.x - .25, PageUp: cmp.x + .25, Home: 0, End: 1 }[e.key];
    if (x != null) { cmp.held = true; setDivider(x); e.preventDefault(); }
  });
  const go = d => { const vs = engine.views, i = vs.indexOf(cmp.view); compare(vs[(i + d + vs.length) % vs.length]); };
  $('#b-cmp-prev').onclick = () => go(-1); $('#b-cmp-next').onclick = () => go(1);
  $('#b-cmp-close').onclick = e => endCompare(!e.detail);
  $('#b-cmp-light').onclick = () => { cmp.match = !cmp.match; compareLight(); if (isShort()) toast(cmp.match ? 'Light as in the render' : 'Your own light'); };
  addEventListener('resize', layoutCompare);
}

/* ---------- Map ---------- */
let mapState = 'off', goal;
function setMap(s) {
  mapState = s; $('#map').hidden = s === 'off'; $('#map').classList.toggle('large', s === 'large');
  body.classList.toggle('map-on', s !== 'off'); body.classList.toggle('map-large', s === 'large');
  $('#b-map-size').setAttribute('aria-label', s === 'large' ? 'Shrink the map' : 'Enlarge the map');
  $('#b-map-size use').setAttribute('href', s === 'large' ? '#i-shrink' : '#i-expand');
  $('#map').classList.remove('named');
  if (s === 'large') { dropToast('note'); setTimeout(placeNames, reduced() ? 0 : 320); }        // when it has its size
  arrange(); setTimeout(placeToast, 340);
}
/* Room names on the large map. A name stands inside its room, in one line or two. If the room is too small for it, it stands in free space next to the plan, with a line to the room. */
let plots, names = [];
function plotRooms() {                                             // which part of a rectangle do these outlines cover? Counted once on a 5 cm grid
  const plan = $('#map-plan'), { w, h } = engine.map, S = 5, W = Math.ceil(w / S), H = Math.ceil(h / S);
  const cover = nodes => {
    const c = Object.assign(document.createElement('canvas'), { width: W, height: H }), g = c.getContext('2d', { willReadFrequently: true }), T = new Uint32Array((W + 1) * (H + 1));
    g.scale(1 / S, 1 / S); for (const n of nodes) g.fill(new Path2D(n.getAttribute('d')), 'evenodd');
    const px = g.getImageData(0, 0, W, H).data;
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) T[(y + 1) * (W + 1) + x + 1] = (px[(y * W + x) * 4 + 3] > 99) + T[y * (W + 1) + x + 1] + T[(y + 1) * (W + 1) + x] - T[y * (W + 1) + x];
    return b => { const [x0, x1] = [b.x0, b.x1].map(v => clamp(Math.round(v / S), 0, W)), [y0, y1] = [b.y0, b.y1].map(v => clamp(Math.round(v / S), 0, H)); return (T[y1 * (W + 1) + x1] - T[y0 * (W + 1) + x1] - T[y1 * (W + 1) + x0] + T[y0 * (W + 1) + x0]) / Math.max(1, (x1 - x0) * (y1 - y0)); };
  };
  plots = { any: cover($$('path.walls, path.windows, path.room', plan)), rooms: {} };
  for (const p of $$('path[data-room]', plan)) {
    const v = p.getAttribute('d').match(/-?[\d.]+/g).map(Number), xs = v.filter((_, i) => i % 2 === 0), ys = v.filter((_, i) => i % 2), x = Math.min(...xs), y = Math.min(...ys);
    plots.rooms[p.dataset.room] = { box: { x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y }, cover: cover([p]) };
  }
}
function placeNames() {
  const plan = $('#map-plan'), { w, h } = engine.map, k = plan.clientWidth / w, bar = $('.map-bar').getBoundingClientRect(), o = plan.getBoundingClientRect();
  if (mapState !== 'large' || !names.length) return;
  const rect = (x, y, W, H) => ({ x0: x - W / 2, x1: x + W / 2, y0: y - H / 2, y1: y + H / 2 }), cross = (a, b) => a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;
  const taken = [{ x0: (bar.left - o.left) / k, x1: 1e4, y0: (bar.top - o.top) / k, y1: 1e4 }]; let line = '', dots = '';
  // the free place with the lowest cost, on a 10 cm grid
  const search = (W, H, ok, cost) => { let best = null, low = 1e9; for (let y = H / 2; y <= h - H / 2; y += 10) for (let x = W / 2; x <= w - W / 2; x += 10) { const c = cost(x, y); if (c < low && ok(rect(x, y, W, H))) { low = c; best = { x, y }; } } return best; };
  const size = (n, two) => { n.classList.toggle('two', two); return [n.offsetWidth / k, n.offsetHeight / k]; };
  const put = (n, at) => { taken.push(rect(at.x, at.y, ...n.size)); n.at = { x: at.x * k, y: at.y * k }; n.style.left = n.at.x + 'px'; n.style.top = n.at.y + 'px'; };
  const out = [];
  for (const n of names) {
    n.classList.remove('out'); n.style.translate = '';
    const r = plots.rooms[n.dataset.room], m = r && { x: r.box.x + r.box.width / 2, y: r.box.y + r.box.height / 2 }; let at = null;
    if (!r) { const q = engine.rooms.find(q => q.id === n.dataset.room); n.size = size(n, false); put(n, q); continue; }
    for (const two of n.textContent.includes(' ') ? [false, true] : [false]) { n.size = size(n, two); at = search(n.size[0] + 8 / k, n.size[1], b => r.cover(b) === 1, (x, y) => Math.hypot(x - m.x, y - m.y)); if (at) break; }
    if (at) put(n, at); else out.push([n, r.box]);
  }
  for (const [n, b] of out) {
    n.classList.add('out'); n.size = size(n, false);
    const [W, H] = n.size, end = (x, y) => { const ax = clamp(x, b.x + 40, b.x + b.width - 40), ay = clamp(y, b.y + 40, b.y + b.height - 40); return [ax, ay, clamp(ax, x - W / 2, x + W / 2), clamp(ay, y - H / 2, y + H / 2)]; };
    const at = search(W + 12 / k, H + 6 / k, q => plots.any(q) === 0 && !taken.some(t => cross(t, q)), (x, y) => { const [ax, ay, bx, by] = end(x, y), dx = Math.abs(bx - ax), dy = Math.abs(by - ay); return Math.hypot(dx, dy) + 2 * Math.min(dx, dy); });
    n.classList.toggle('none', !at); if (!at) continue;            // no free place at all: rather no name than one on a wall
    put(n, at); const [ax, ay, bx, by] = end(at.x, at.y).map(v => v * k); line += `M${ax} ${ay}L${bx} ${by}`; dots += `<circle cx="${ax}" cy="${ay}" r="2.75"/>`;
  }
  $('#map-lines').innerHTML = `<path class="halo" d="${line}"/><path d="${line}"/>${dots}`;
  $('#map').classList.add('named'); dodge();
}
// Names step aside for the "you are here" dot
function dodge() {
  const p = engine.pose, k = $('#map-plan').clientWidth / engine.map.w;
  for (const n of names) if (n.at) {
    const hw = n.size[0] * k / 2 + 11, hh = n.size[1] * k / 2 + 11, dx = p.x * k - n.at.x, dy = p.y * k - n.at.y, r = plots.rooms[n.dataset.room];
    let go = 0; if (Math.abs(dx) < hw && Math.abs(dy) < hh) { const up = dy - hh, down = dy + hh, inside = v => r ? r.cover({ x0: n.at.x / k - n.size[0] / 2, x1: n.at.x / k + n.size[0] / 2, y0: (n.at.y + v) / k - n.size[1] / 2, y1: (n.at.y + v) / k + n.size[1] / 2 }) : 1; const a = inside(up), b = inside(down); go = Math.abs(a - b) > .05 ? (a > b ? up : down) : -up < down ? up : down; }
    n.style.translate = go ? `0 ${go.toFixed(1)}px` : '';
  }
}
function buildMap() {
  if (!engine.map?.svg) { $('#map-open').remove(); return; }
  const { w, h, svg } = engine.map, plan = $('#map-plan');
  plan.innerHTML = svg; plan.style.aspectRatio = `${w} / ${h}`; plan.firstElementChild.setAttribute('aria-hidden', 'true');
  goal = el('i', { class: 'map-goal', hidden: '' });
  const me = el('div', { class: 'map-me' });
  me.innerHTML = '<svg viewBox="-28 -28 56 56" aria-hidden="true"><path d="M0 0-14-24A28 28 0 0 1 14-24Z" fill="#a94a2a" opacity=".34"/><circle r="6" fill="#a94a2a" stroke="#fff" stroke-width="2"/></svg>';
  const lines = document.createElementNS('http://www.w3.org/2000/svg', 'svg'); lines.id = 'map-lines'; lines.setAttribute('aria-hidden', 'true');
  if (!svg.includes('<text')) names = engine.rooms.map(r => el('span', { class: 'map-name', text: r.name.replace('& ', '&\u00a0'), 'data-room': r.id }));
  plan.append(goal, me, lines, ...names); plotRooms();
  plan.addEventListener('click', e => { const n = e.target.closest('.map-name'); if (n) return engine.goTo(n.dataset.room); const r = plan.getBoundingClientRect(), x = (e.clientX - r.left) / r.width * w, y = (e.clientY - r.top) / r.height * h; engine.walkTo(x, y); goal.style.left = x / w * 100 + '%'; goal.style.top = y / h * 100 + '%'; goal.hidden = false; clearTimeout(goal.t); goal.t = setTimeout(() => { goal.hidden = true; }, 6000); });
  let key = '';
  (function tick() {
    requestAnimationFrame(tick);
    const p = engine.pose; if (!p || mapState === 'off') return;
    const k = `${(+p.x).toFixed(1)},${(+p.y).toFixed(1)},${(+p.heading || 0).toFixed(1)}`;
    if (k !== key) { key = k; me.style.left = p.x / w * 100 + '%'; me.style.top = p.y / h * 100 + '%'; me.firstChild.style.transform = `rotate(${p.heading || 0}deg)`; if ($('#map').classList.contains('named')) dodge(); }
  })();
  const kbd = (e, id) => { if (!e.detail) $(id).focus({ preventScroll: true }); };
  $('#b-map').onclick = e => { setMap('small'); kbd(e, '#b-map-size'); }; $('#b-map-off').onclick = e => { setMap('off'); kbd(e, '#b-map'); }; $('#b-map-size').onclick = () => setMap(mapState === 'large' ? 'small' : 'large');
  let turned; addEventListener('resize', () => { $('#map').classList.remove('named'); clearTimeout(turned); turned = setTimeout(placeNames, reduced() ? 0 : 340); });      // the map takes .3 s to its new size
  setMap(touch || isPhone() || isShort() ? 'off' : 'small');
}

/* ---------- Touch stick: up on the stick is dy = -1 ---------- */
function buildStick() {
  const s = $('#stick'), knob = $('#knob');
  const move = e => { const r = s.getBoundingClientRect(), R = r.width / 2; let x = (e.clientX - r.left - R) / (R * .72), y = (e.clientY - r.top - R) / (R * .72); const m = Math.hypot(x, y); engine.input.run(m > 1.45); if (m > 1) { x /= m; y /= m; } knob.style.transform = `translate(${x * R * .56}px,${y * R * .56}px)`; engine.input.joystick(m < .12 ? 0 : x, m < .12 ? 0 : y); };
  const end = () => { knob.style.transform = ''; engine.input.joystick(0, 0); engine.input.run(false); };
  s.addEventListener('pointerdown', e => { s.setPointerCapture(e.pointerId); move(e); });
  s.addEventListener('pointermove', e => { if (s.hasPointerCapture(e.pointerId)) move(e); });
  s.addEventListener('pointerup', end); s.addEventListener('pointercancel', end); s.addEventListener('lostpointercapture', end);
}

/* ---------- Actions and keys ---------- */
function setMode(m) { for (const k of ['first', 'third', 'plan']) body.classList.toggle('mode-' + k, m === k); $$('[data-mode]').forEach(b => b.setAttribute('aria-pressed', b.dataset.mode === m)); $('#prompt').hidden = true; if (m === 'plan') dismissHint(); arrange(); }
function setRoom(id) {
  if (!id || id === room) return;
  room = id; $('#room-name').textContent = roomName(id);
  $$('#t-rooms .row').forEach(b => b.setAttribute('aria-current', b.dataset.room === id));
  $$('#map-plan .room, .map-name').forEach(p => p.classList.toggle('here', p.dataset.room === id));
  $('#map').setAttribute('aria-label', `Map. You are in: ${roomName(id)}`);
  if (finOpen) renderFinishes(true);
  if (booted && !cmp) say(roomName(id));
}
function toggleUI(kb) {
  const off = body.classList.toggle('ui-off'); setTray(null); $('#unhide').hidden = !off;
  if (off && !touch) toast('Press H to bring the controls back');
  if (kb) (off ? $('#unhide button') : $('#tools [data-act="hide"]')).focus({ preventScroll: true });
}
const actions = {
  snapshot, hide: toggleUI, help: openHelp, gallery: openGallery,
  async fullscreen() { setTray(null); try { document.fullscreenElement ? await document.exitFullscreen() : await document.documentElement.requestFullscreen(); } catch { toast('Full screen is not available here'); } }
};
function closeTop() {
  if (!tip.hidden) hideTip();
  if (cmp) return endCompare(true);
  if (tray) return setTray(null);
  if (finOpen) return setFinishes(false);
  if (mapState === 'large') return setMap('small');
  if (!$('#hint').hidden) return dismissHint();
  if (body.classList.contains('ui-off')) toggleUI();
}
// Registered before the engine starts, so that typing, panels and dialogs never walk the visitor around.
document.addEventListener('keydown', e => {
  const t = e.target, typing = t.matches?.('input[type="text"], textarea'), nav = /^(Arrow|Home|End|Page|Space|Enter)/.test(e.code), press = /^(Space|Enter)$/.test(e.code), panel = t.closest?.('.menu, .tray, #finishes, #hint, #toast');
  if (typing || cmp || modalOpen() || (nav && (panel || t.matches?.('input, [role="slider"], [role="tab"]') || press && t.matches?.('button')))) e.stopImmediatePropagation();
  if (!booted || (e.altKey && !e.ctrlKey)) return;
  if ((e.ctrlKey || e.metaKey) && e.code === 'KeyZ' && !typing && !cmp && !modalOpen()) { e.preventDefault(); const ok = e.shiftKey ? redo() : undo(); if (ok) toast(e.shiftKey ? 'Change redone' : 'Change undone'); return; }
  if (e.ctrlKey || e.metaKey) return;
  if ($('#m-gallery').open && /^Arrow(Left|Right)$/.test(e.code)) { e.preventDefault(); return stepView(e.code === 'ArrowLeft' ? -1 : 1); }
  if (modalOpen()) return;
  if (e.code === 'Escape') return closeTop();
  if (panel && /^Arrow(Up|Down)$/.test(e.code) && t.closest('.menu')) { const rows = $$('.row:not([hidden])', panel); e.preventDefault(); return rows[(rows.indexOf(t) + (e.code === 'ArrowUp' ? -1 : 1) + rows.length) % rows.length].focus(); }
  if (/^Arrow(Left|Right)$/.test(e.code) && t.getAttribute?.('role') === 'tab') return showTab(t.id === 'tab-mat', true);
  if (typing || cmp || e.repeat) return;
  const run = { Digit1: () => engine.setMode('first'), Digit2: () => engine.setMode('third'), Digit3: () => engine.setMode('plan'), KeyH: () => toggleUI(), KeyL: () => toggleTray('light'), KeyK: () => toggleTray('looks'), KeyF: () => toggleTray('finishes'), KeyR: openGallery, KeyM: () => setMap(mapState === 'off' ? 'small' : 'off'), Slash: openHelp }[e.code];
  if (run && !(e.code === 'Slash' && !e.shiftKey)) { hideTip(); if (body.classList.contains('ui-off') && /^Key[LKFM]$/.test(e.code)) toggleUI(); run(); }
});
document.addEventListener('click', e => {
  const act = e.target.closest?.('[data-act]'); if (act) actions[act.dataset.act]?.(act.dataset.act === 'hide' && !e.detail);
  if (e.detail > 0 && !modalOpen()) document.activeElement?.closest?.('button')?.blur();   // hand the walking keys back
});
document.addEventListener('pointerup', () => setTimeout(() => { if (document.activeElement?.type === 'range') document.activeElement.blur(); }));
// A press beside an open Rooms or More list closes it and does nothing else: on the picture it would also send the visitor off
addEventListener('pointerdown', e => { if ((tray === 'rooms' || tray === 'more') && !e.target.closest?.('.menu, #b-rooms, #b-more')) { setTray(null); if (e.target.id === 'view') { e.stopPropagation(); e.preventDefault(); } } }, true);

function build() {
  defaults = Object.fromEntries(engine.finishes.map(f => [f.slot, f.options[0].id]));
  Object.assign(design, { look: engine.state.look || engine.looks[0]?.id, dining: engine.state.dining || 'B', finishes: { ...defaults, ...engine.state.finishes } });
  defaultDining = design.dining;
  for (const k of ['time', 'spots', 'lamps']) if (typeof engine.state[k] === 'number') light[k] = engine.state[k];

  $('#t-rooms').append(...engine.rooms.map(r => el('button', { class: 'row', 'data-room': r.id, onclick: e => { engine.goTo(r.id); setTray(null); if (e.detail) document.activeElement?.blur?.(); } }, el('span', { text: r.name }), el('span', { class: 'area', text: `${Number(r.area).toFixed(1)} m²` }))));
  $('#b-rooms').onclick = e => toggleTray('rooms', !e.detail); $('#b-more').onclick = e => toggleTray('more', !e.detail);
  $$('[data-mode]').forEach(b => { b.onclick = () => engine.setMode(b.dataset.mode); });
  $$('[data-tray]').forEach(b => { b.onclick = e => toggleTray(b.dataset.tray, !e.detail); });
  $$('[data-close]').forEach(b => { b.onclick = () => b.dataset.close === 'finishes' ? setFinishes(false) : setTray(null); });
  $$('[data-key]').forEach(b => b.setAttribute('aria-keyshortcuts', b.dataset.key));
  let top = false; $('#b-2d').onclick = e => { top = !top; engine.setTopDown(top); e.currentTarget.setAttribute('aria-pressed', top); };
  $('#b-in').onclick = () => engine.zoom(1); $('#b-out').onclick = () => engine.zoom(-1);
  $('#b-undo').onclick = undo; $('#b-redo').onclick = redo;
  $('#b-reset').onclick = () => { if (commit(() => setLook(engine.looks[0].id))) toast('Back to the design', 'Undo', undo, 'design'); };
  const eye = $('#b-peek'), hold = e => { if (e.type === 'keydown' && !/^(Space|Enter)$/.test(e.code)) return; e.preventDefault(); peek(true); };
  eye.addEventListener('pointerdown', e => { if (eye.disabled) return; eye.setPointerCapture(e.pointerId); hold(e); }); eye.addEventListener('keydown', hold);
  for (const ev of ['pointerup', 'pointercancel', 'lostpointercapture', 'keyup', 'blur']) eye.addEventListener(ev, () => peek(false));
  $('#tab-mat').onclick = () => showTab(false); $('#tab-ver').onclick = () => showTab(true);
  $('#b-save').onclick = () => { showTab(true); $('#ver-name').focus(); };
  $('#b-gal-go').onclick = () => {
    $('#m-gallery').close(); const d = RENDER_DINING[galView.id];
    if (d && d !== design.dining && commit(() => setDining(d))) toast(`${d === 'A' ? 'Marble' : 'Walnut'} table placed, as in the render`, 'Undo', undo, 'design');
    engine.goView(galView.id);
  };
  $('#b-gal-cmp').onclick = () => { $('#m-gallery').close(); compare(galView); };
  $('#gal-img').onclick = () => $('#b-gal-cmp').click();
  if (!document.fullscreenEnabled) $$('[data-act="fullscreen"]').forEach(b => { b.hidden = true; });
  document.addEventListener('fullscreenchange', () => $$('[data-act="fullscreen"]').forEach(b => { const on = !!document.fullscreenElement; $('use', b).setAttribute('href', on ? '#i-unfull' : '#i-full'); if (b.classList.contains('row')) $('span', b).textContent = on ? 'Leave full screen' : 'Full screen'; else b.setAttribute('aria-label', on ? 'Leave full screen' : 'Full screen'); }));
  if (touch) body.classList.add('touch');
  buildLight(); buildCompare(); buildMap(); buildStick();

  engine.on('room', setRoom); engine.on('mode', setMode);
  engine.on('firstmove', () => setTimeout(dismissHint, 2500));
  engine.on('door', d => { const p = $('#prompt'); p.hidden = !d; if (d) { $('#prompt-label').textContent = d.label; $('#prompt-act').textContent = `${touch ? 'Tap' : 'Click'} to ${d.open ? 'close' : 'open'}`; } placeToast(); });

  engine.on('failed', undone);
  engine.on('lost', gone => gone ? toast('The 3D view has stopped', 'Reload', () => location.reload(), 'lost') : dropToast('lost'));

  if (stored.design && typeof stored.design === 'object') applyDesign(stored.design);
  if (stored.light) { for (const k of ['time', 'spots', 'lamps']) if (Number.isFinite(stored.light[k])) light[k] = clamp(stored.light[k]); applyLight(light); }
  addEventListener('resize', () => { if (finOpen && (tray === 'light' || tray === 'looks') && !isWide()) setTray(null); else arrange(); });
  // The Rooms and More lists close when Tab leaves them
  for (const k of ['rooms', 'more']) for (const s of trays[k]) $(s).addEventListener('focusout', e => { if (tray === k && e.relatedTarget && !trays[k].some(s => $(s).contains(e.relatedTarget))) setTray(null); });
  setMode(engine.state.mode || 'first'); setRoom(engine.pose?.room || engine.rooms[0].id);
  renderLight(); renderDesign();
  booted = true;
  try { window.claude?.hot?.snapshot?.(snapshotState); } catch { /* not in a Claude host */ }
}

try {
  const mock = new URLSearchParams(location.search).has('mock');
  const { createEngine } = await import(mock ? './mock-engine.js' : './engine.js').catch(async e => { await window.loadAgain?.(); throw e; });      // index.html: a fresh page is the only second try
  engine = window.engine = await createEngine($('#view'), { onProgress: progress });
  build();
  progress(1);
  requestAnimationFrame(() => requestAnimationFrame(reveal));
} catch (err) { failed(err); }
