// Apartment 13: the engine behind web/CONTRACT.md. Glue only: state, events, the frame loop. The work is in engine/*.js (see engine/README.md).
import * as THREE from 'three';
import { pickQuality } from './engine/quality.js';
import { checkTargets } from './engine/gpu.js';
import { createAssets, createTextures, buildWorld, buildNav } from './engine/assets.js';
import { createLight, daylight, startLayers } from './engine/light.js';
import { createEye } from './engine/eye.js';
import { createMaterials } from './engine/materials.js';
import { createPost } from './engine/post.js';
import { createCam, viewCamera } from './engine/camera.js';
import { createInput } from './engine/input.js';
import { createCut } from './engine/cut.js';
import { createReflections } from './engine/reflections.js';
import { createMovement } from './engine/movement.js';
import { createPlan } from './engine/plan.js';
import { createOutside } from './engine/outside.js';
import { createFinishes } from './engine/finishes.js';

const VIEWS = [['livW', 'liv', 'Living room, towards the bedroom'], ['livN', 'liv', 'Living room, sofa wall'], ['kitB', 'kit', 'Kitchen, walnut table'], ['kitA', 'kit', 'Kitchen, marble table'], ['bed', 'bed', 'Bedroom'], ['guest', 'guest', 'Small room'], ['hall', 'hall', 'Hall'], ['bath', 'bath', 'Bathroom']];
const ASPECT = { livW: 1.383, livN: 1.34, kitB: 1.19, kitA: 1.338, bed: 1.34, guest: 1.19, hall: .418, bath: .494 };
/** the first picture: from the sofa through the oak portal to the table in the morning sun, a few lamps on. [map cm x, y, heading, pitch] for a wide and for an upright window; time as in setTime */
const START = { wide: [840, 335, 62, -4], tall: [840, 325, 68, -5], time: .17, spots: .15, lamps: .5 };
/** where the visitor stands to see what a render shows: [plan cm x, y, heading, pitch]. The cameras of the renders themselves stand behind walls or in furniture, with parts of the building cut away: they are for the comparison only */
const SPOT = { livW: [735, 190, 268, -4], livN: [520, 300, 20, -10], kitB: [690, 190, 104, -10], kitA: [650, 225, 80, -5], bed: [325, 262, 318, -12], guest: [181, 506, 283, -10], hall: [272, 530, 8, -9], bath: [385, 484, 162, -16] };
const FIRST = ['liv', 'kit', 'all'];                 // rooms that can be seen from the start: only their pictures are waited for
const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, +v || 0)), sleep = ms => new Promise(r => setTimeout(r, ms));

export async function createEngine(canvas, { onProgress } = {}) {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: false, alpha: false, depth: false, stencil: false, powerPreference: 'high-performance' });
  renderer.outputColorSpace = THREE.LinearSRGBColorSpace; renderer.toneMapping = THREE.NoToneMapping; renderer.autoClear = false; renderer.info.autoReset = false; renderer.setPixelRatio(1);
  const listeners = {}, state = { mode: 'first', look: 'designed', time: START.time, spots: START.spots, lamps: START.lamps, dining: 'B', finishes: {}, auto: false };
  const frameWaits = [], modules = [];
  let dirty = true, awake = 0, paused = false, moved = false, room = 'liv', booted = false, compareRect = null, cssW = 1, cssH = 1, resized = true, idle = 0;

  /* ---- what every module gets ---- */
  const ctx = {
    THREE, canvas, renderer, state, modes: {}, scene: new THREE.Scene(), started: false, lost: false, drawn: 0, dining: 'B', pending: 0, still: false, insets: { top: 0, right: 0, bottom: 0, left: 0 },
    quality: pickQuality(renderer), caps: checkTargets(renderer),
    on: (e, f) => { (listeners[e] ||= []).push(f); }, emit: (e, v) => { for (const f of listeners[e] || []) try { f(v); } catch (err) { console.error(err); } },
    /** the picture is out of date */
    invalidate() { dirty = true; },
    /** keep the loop at full speed for a moment (input arrived) */
    wake() { awake = .15; },
    /** something moves right now */
    busy: () => idle < .12,
    nextFrame: () => new Promise(r => { if (paused || document.hidden) setTimeout(r, 16); else frameWaits.push(r); }),
    firstMove() { if (!moved) { moved = true; ctx.emit('firstmove'); } },
    /** notify all modules that have such a method */
    call(name, ...a) { for (const m of modules) m[name]?.(...a); },
    css: () => [cssW, cssH], get room() { return room; }, homeAtlas: () => room === 'liv' || room === 'bed' ? '0' : room === 'kit' ? '1' : '2',
    /** room id at world metres, or null */
    roomAt(x, z) { const X = x * 100 - ctx.J.map.x, Y = z * 100 - ctx.J.map.y; for (const r of ctx.J.rooms) { let c = false; const p = r.poly; for (let i = 0, j = p.length - 1; i < p.length; j = i++) if ((p[i][1] > Y) !== (p[j][1] > Y) && X < (p[j][0] - p[i][0]) * (Y - p[i][1]) / (p[j][1] - p[i][1]) + p[i][0]) c = !c; if (c) return r.id; } return null; }
  };
  ctx.scene.matrixWorldAutoUpdate = false;

  /* ---- loading ---- */
  const assets = ctx.assets = createAssets(onProgress), geom = assets.gunzip('geom.bin.gz', true, 3.4e6), navb = assets.gunzip('nav.bin.gz', true, 2e4), lutb = assets.gunzip('lut.bin.gz', true, 1.6e5);
  const J = ctx.J = await assets.json('scene.json', true), lutj = await assets.json('lut.json', true);
  ctx.lut = { ...lutj, data: await lutb };
  const used = new Map();                                      // texture -> {kind, size, soon}: soon = needed for the first picture
  for (const g of J.groups) { const m = J.mats[g.mat]; if (!m) continue; for (const [n, kind] of [[m.tex, 'color'], [m.nrm, 'data'], [m.rtex, 'data']]) if (n) { const u = used.get(n) || { kind, size: 0, soon: false }; used.set(n, u); u.size = Math.max(u.size, ctx.quality.texOf?.(m, kind) || (kind === 'color' ? ctx.quality.tex : ctx.quality.ntex)); u.soon ||= FIRST.includes(g.room) && !(kind === 'data' && ctx.quality.tier === 'low'); } }      // a phone waits for the colours only, the fine relief follows
  let fresh = 0, lateAt = 0;                                   // pictures that came after the first view: probes, mirrors and the bounced light learn about them, a few at a time
  const textures = ctx.textures = createTextures(assets, renderer, ctx.quality, { limit: (n, kind) => used.get(n)?.size || (kind === 'color' ? ctx.quality.tex : ctx.quality.ntex), late: () => { fresh++; lateAt = performance.now(); dirty = true; } });
  assets.expect([...used].filter(u => u[1].soon).map(u => `tex/${u[0]}.webp`), 1.7e5); assets.expect(startLayers(J), 4.5e5);
  for (const [n, u] of used) if (u.soon) textures.get(n, u.kind, true);
  const world = ctx.world = buildWorld(J, await geom); ctx.scene.add(world.root);
  ctx.nav = buildNav(J, await navb);
  const light = ctx.light = createLight(ctx); await Promise.all([light.load(), textures.ready]);
  assets.report(.84);

  /* ---- modules ---- */
  const cam = ctx.cam = createCam(ctx); ctx.camera = cam.camera; ctx.input = createInput(ctx); ctx.cut = createCut(ctx);
  ctx.reflections = createReflections(ctx); ctx.materials = createMaterials(ctx);
  const post = ctx.post = createPost(ctx), outside = ctx.outside = createOutside(ctx), movement = ctx.movement = createMovement(ctx), plan = ctx.plan = createPlan(ctx), eye = ctx.eye = createEye(ctx);
  modules.push(ctx.materials, outside, movement, plan, ctx.reflections);
  for (const m of world.meshes) m.material = ctx.materials.of(m);
  light.start();
  const finishes = ctx.finishes = createFinishes(ctx); modules.push(finishes);
  for (const f of finishes.slots) state.finishes[f.slot] = f.options[0].id;

  /** which groups are drawn: dining variant, and ceilings or cut walls depending on the mode */
  function visibility() {
    const flat = state.mode === 'plan';
    for (const m of world.meshes) { const g = m.userData; m.visible = (!g.var || g.var === ctx.dining) && ((flat ? plan.show(g) : undefined) ?? (flat ? g.flag !== 1 : g.flag !== 2)); }
    dirty = true;
  }
  visibility();

  /* ---- size ---- */
  function measure() {
    cssW = Math.max(1, canvas.clientWidth); cssH = Math.max(1, canvas.clientHeight); let k = Math.min(devicePixelRatio || 1, ctx.quality.dpr); k = Math.min(k, Math.sqrt(ctx.quality.pixels / (cssW * cssH)));
    const w = Math.round(cssW * k), h = Math.round(cssH * k); if (w !== renderer.domElement.width || h !== renderer.domElement.height || !booted) { renderer.setSize(w, h, false); post.resize(w, h); ctx.call('resize', w, h); }
    cam.resize(cssW, cssH); resized = false; dirty = true;
  }
  new ResizeObserver(() => { resized = true; }).observe(canvas); addEventListener('resize', () => { resized = true; });

  /* ---- working resolution: drop when frames come late, try again when they come in time ---- */
  let scale = 1, slow = 0, quick = 0, hold = 0;
  let late = 21, was = 0, steps = 0, brisk = 0;                // late: longest frame that counts as in time | was: usual frame time before the first step down | steps down since then
  let times = [], since = 0, rest = 12000, trial = null;       // the last frame times: their median is not moved by a single long frame | after `rest` ms at a reduced size the full one is tried for a moment
  const usual = () => [...times].sort((a, b) => a - b)[times.length >> 1] || 16, size = (k, n = 6) => { scale = k; times = []; slow = quick = 0; hold = n; };
  function pace(ms) {
    if (ms > 120) return; if (hold > 0) { hold--; return; } times.push(ms); if (times.length > 15) times.shift();
    if (trial) {
      if (times.length < 15) return; const mid = usual(), back = trial.scale;
      if (mid < trial.mid * 1.12) { late = Math.max(21, Math.min(60, mid * 1.3)); steps = 0; rest = 12000; slow = quick = 0; } else { size(back); rest = Math.min(120000, rest * 2); } trial = null; since = 0; return;
    }
    if (ms > late) { slow++; quick = 0; } else { quick++; slow = Math.max(0, slow - .34); } since = scale < 1 ? since + ms : 0;
    if (late > 21) { brisk = ms < 21 ? brisk + 1 : Math.max(0, brisk - 2); if (brisk > 45) { late = 21; brisk = steps = 0; } }      // the screen is quicker after all
    if (slow > 9 && scale > .5) {
      const mid = usual(); if (!steps) was = mid; else if (steps > 1 && mid > was * .9) { late = Math.min(60, mid * 1.3); steps = 0; size(1); return; }      // two steps down and not one frame quicker: the screen shows no more pictures than this (30 a second, saving power) and the sharpness was given away for nothing
      steps++; size(Math.max(.5, scale * .86));
    } else if (quick > 240 && scale < 1) { steps = Math.max(0, steps - 1); size(Math.min(1, scale / .86)); }
    else if (since > rest && times.length === 15 && scale < .8) { const mid = usual(); if (Math.max(...times) < mid * 1.6) { trial = { scale, mid }; size(1); } }      // whatever made it slow then may be over
  }

  /** before something heavier than walking (the flight into and out of the floor plan): start at a lower working resolution instead of finding out through nine late frames. The picture at rest is always full size */
  function brace() { const px = renderer.domElement.width * renderer.domElement.height, k = Math.sqrt(2.2e6 / px); if (k < scale) { trial = null; size(Math.max(.5, k)); } }

  /* ---- the loop ---- */
  let last = 0, born = 0;
  function frame(now) {
    requestAnimationFrame(frame);
    for (const f of frameWaits.splice(0)) f();
    if (paused || ctx.lost || !booted) { last = now; return; }
    if (fresh && performance.now() - lateAt > 350 && !ctx.busy()) { fresh = 0; light.textures(); ctx.call('textures'); dirty = true; }
    const ms = now - last, dt = Math.min(.05, Math.max(0, ms / 1000)); last = now; if (resized) measure();
    if (awake > 0) awake -= dt;
    let live = movement.update(dt); live = plan.update(dt) || live; live = cam.update(dt) || live; outside.object.visible = state.mode !== 'plan' && cam.eye.y < 6;      // landing from the plan: from up there the city cannot be seen, but it would cost half of the frame
    live = light.update(dt) || live; where();
    if (now - born < 1200 && !moved) eye.snap();                                   // the interface may still set another light behind the loading screen
    const graded = eye.update(dt); post.grade(eye.now.ev, eye.now.wb); live = outside.update(dt, now / 1000) || live;
    const mixing = post.update(dt); live = ctx.reflections.update(dt, now / 1000) || live;
    if (live) { idle = 0; pace(ms); } else idle += dt;
    renderer.info.reset();
    if (live || awake > 0 && dirty) { post.frame(true, scale); dirty = true; ctx.drawn++; }
    else { if (dirty) { post.restart(); dirty = false; } if (!post.done || post.frames === 0) { post.frame(false); ctx.drawn++; } else if (graded || mixing) { post.present(); } }
  }

  /* ---- where are we ---- */
  const pose = { x: 0, y: 0, heading: 0, room: 'liv', mode: 'first' }; let poseKey = '';
  const stood = { x: 0, z: 0 };
  function where() {
    const p = movement.pos, jump = Math.hypot(p.x - stood.x, p.z - stood.z) > .6; stood.x = p.x; stood.z = p.z; pose.x = p.x * 100 - J.map.x; pose.y = p.z * 100 - J.map.y; pose.heading = ((movement.heading % 360) + 360) % 360; pose.mode = state.mode;
    let r = ctx.roomAt(p.x, p.z); if (!r && jump) for (const d of [.25, .5]) for (const a of [0, 1, 2, 3]) { const t = movement.heading / 180 * Math.PI + a * Math.PI / 2; r ||= ctx.roomAt(p.x + Math.sin(t) * d, p.z - Math.cos(t) * d); }      // put into a doorway: the room he looks into, not the one he came from
    if (r && r !== room) { room = r; ctx.call('room', r); ctx.emit('room', r); } pose.room = room;
    const k = `${pose.x.toFixed(1)},${pose.y.toFixed(1)},${pose.heading.toFixed(1)}`; if (k !== poseKey) { poseKey = k; ctx.emit('pose', pose); }
  }
  const changed = () => ctx.emit('state', state), settled = async ms => { const t = performance.now(); await ctx.nextFrame(); while (performance.now() - t < ms && (ctx.pending || !(light.settled && post.done))) await ctx.nextFrame(); };
  let shown = null;                                            // light of a render, while comparing
  const viewsLight = Object.fromEntries(VIEWS.map(([id]) => { const l = J.cams[id]?.light || {}; let best = 9, time = .33; for (let t = 0; t <= 1.001; t += .01) { const d = daylight(t), e = Math.abs(d.sky[1] - (l.sky || 0)) + Math.abs(d.am - (l.am || 0)) + Math.abs(d.pm[1] - (l.pm || 0)); if (e < best - 1e-6) { best = e; time = +t.toFixed(2); } } return [id, { time, spots: l.spots || 0, lamps: l.acc || 0 }]; }));
  const exact = id => { const l = J.cams[id]?.light; return l && { sky: l.sky || 0, am: l.am || 0, pm: l.pm || 0, spots: l.spots || 0, acc: l.acc || 0, ev: l.ev || 0, wb: l.wb || 6500 }; };

  /* ---- context loss ---- */
  let life = 0, gone = false, wake = 0;                        // life: number of the graphics context; work for an older one stops at its next step
  const stuck = b => { if (b !== gone) { gone = b; ctx.emit('lost', b); } };
  const waitFor = ms => { clearTimeout(wake); wake = setTimeout(() => { if (ctx.lost) stuck(true); }, ms); };      // usually it is back within a second: only a longer absence is worth a message
  canvas.addEventListener('webglcontextlost', e => { e.preventDefault(); life++; ctx.lost = true; waitFor(3000); });
  canvas.addEventListener('webglcontextrestored', async () => {
    const me = ++life; waitFor(15000);
    try {
      checkTargets(renderer); await textures.restore(); if (me !== life) return; await light.restore(); if (me !== life) return;
      ctx.lost = false; clearTimeout(wake); post.restore(); ctx.call('restore'); light.changed(); resized = true; dirty = true; stuck(false);
    } catch (e) { console.error(e); if (me === life) stuck(true); }
  });
  modules.push({ /** a finish whose picture could not be fetched: the old one is still on */ unfinished(slot, id, back) { state.finishes[slot] = back; changed(); ctx.emit('failed', { what: 'finish', slot, id, back }); } });

  /* ---- arriving ---- */
  const metres = (x, y) => [(x + J.map.x) / 100, (y + J.map.y) / 100], sight = r => r.pitch ?? -6;
  /** how far he looks down where he is: at the entry place of a room as planned there, elsewhere only a little */
  const nod = () => { const p = movement.pos, r = J.rooms.find(r => { const [x, z] = metres(...r.stand); return Math.hypot(p.x - x, p.z - z) < .3 && Math.abs(((movement.heading - r.heading + 540) % 360) - 180) < 12; }); return r ? sight(r) : -5; };
  let asked = null;                                            // render view he was sent to last: {id, x, z, yaw}; while he has not moved, a rectangle to compare in brings its exact camera
  function land(id) { const [x, y, h, p] = SPOT[id]; movement.teleport(x / 100, y / 100, h, p); asked = { id, x: movement.pos.x, z: movement.pos.z, yaw: cam.yaw }; }
  function enter(id) { movement.stop(); const [x, y, h] = SPOT[id]; cam.toView(id, viewCamera(J, id)); movement.teleport(x / 100, y / 100, h, 0); cam.setRect(compareRect); asked = null; eye.snap(); dirty = true; }

  let setting = null;
  async function switchDining(d) {
    state.dining = d; changed(); ctx.pending++; let ok = true;
    try { await light.prepare(d); } catch (e) { ok = false; console.warn('dining', d, e?.message || e); } finally { ctx.pending--; }
    if (state.dining !== d) { light.tidy(state.dining); return false; } if (!ok) { state.dining = ctx.dining; changed(); ctx.emit('failed', { what: 'dining', id: d, back: ctx.dining }); return false; } if (ctx.dining === d) return true;
    post.dissolve(.45); ctx.dining = d; visibility(); light.dining(); ctx.call('dining', d); if (!cam.view && state.mode !== 'plan') movement.settle(); return true;
  }

  const engine = ctx.engine = {
    rooms: J.rooms.map(r => { const p = r.poly; let A = 0, x = 0, y = 0; for (let i = 0; i < p.length; i++) { const [a, b] = p[i], [c, d] = p[(i + 1) % p.length], k = a * d - c * b; A += k; x += (a + c) * k; y += (b + d) * k; } return { id: r.id, name: r.name, area: r.area, x: Math.round(x / A / 3), y: Math.round(y / A / 3) }; }),
    views: VIEWS.map(([id, r, name]) => ({ id, room: r, name, aspect: J.cams[id]?.cam?.aspect || ASPECT[id], light: viewsLight[id] })),
    state, pose, map: { w: J.map.w, h: J.map.h, svg: J.map.svg }, finishes: finishes.slots, looks: finishes.looks, input: ctx.input.ui,
    on: ctx.on,
    setMode(m) {
      if (!['first', 'third', 'plan'].includes(m) || m === state.mode) return; const from = state.mode; post.dissolve(.4); if (from === 'plan') plan.leave(); state.mode = m; if (cam.view) cam.leave(0);
      if (m === 'plan' || from === 'plan') brace(); if (m === 'plan') plan.enter(); ctx.call('mode', m); if (from === 'plan') movement.teleport(movement.pos.x, movement.pos.z, movement.heading, nod()); visibility(); ctx.emit('mode', m); changed();
    },
    async goTo(id) {
      const r = J.rooms.find(r => r.id === id); if (!r) return; const [x, z] = metres(...r.stand);
      if (state.mode === 'plan') { movement.teleport(x, z, r.heading, sight(r)); engine.setMode('first'); return; }
      if (!await movement.walkTo(x, z, r.heading, { pitch: sight(r) }) && Math.hypot(movement.pos.x - x, movement.pos.z - z) > .3) {      // no way there (stopping him by hand counts as an answer, see walkTo): he still gets there
        post.dissolve(.4); movement.teleport(x, z, r.heading, sight(r)); }
    },
    async goView(id) {
      if (!SPOT[id]) return; if (state.mode !== 'first') engine.setMode('first'); else post.dissolve(.35); ctx.firstMove();
      if (compareRect) enter(id); else { if (cam.view) cam.leave(0); land(id); eye.snap(); } dirty = true; await settled(700);
    },
    setTime(t) { state.time = clamp(t); light.changed(); changed(); }, setSpots(v) { state.spots = clamp(v); light.changed(); changed(); }, setLamps(v) { state.lamps = clamp(v); light.changed(); changed(); },
    /** exact light, exposure and white balance of a render (null = the sliders again) */
    setViewLight(id) { const next = id && exact(id) ? id : null; if (next !== shown && !ctx.busy()) post.dissolve(.35); shown = next; light.override(shown ? exact(shown) : null); eye.snap(); },
    /** switches when the light of the other setup is ready; resolves then */
    setDining(d) {
      if (d !== 'A' && d !== 'B') return Promise.resolve(true); if (d === state.dining) return ctx.dining === d ? Promise.resolve(true) : setting;      // on its way already: the same promise
      return setting = switchDining(d);
    },
    setFinish(slot, id) { if (state.finishes[slot] === undefined || state.finishes[slot] === id) return; if (!ctx.busy()) post.dissolve(.35); if (finishes.set(slot, id) !== false) { state.finishes[slot] = id; ctx.call('finish', slot, id); changed(); } },
    applyLook(id) { const l = finishes.looks.find(l => l.id === id); if (!l) return; post.dissolve(.5); state.look = id; for (const f of finishes.slots) { const want = l.finishes[f.slot] || f.options[0].id; if (state.finishes[f.slot] !== want) { finishes.set(f.slot, want); state.finishes[f.slot] = want; ctx.call('finish', f.slot, want); } } if (l.dining) engine.setDining(l.dining); changed(); },
    /** rectangle in CSS pixels where the interface shows the render: the exact camera of the render, framed into it. null: he stands in the room again */
    setCompare(r) {
      compareRect = r && r.w ? { x: r.x, y: r.y, w: r.w, h: r.h } : null; const p = movement.pos;
      if (compareRect && !cam.view && asked && state.mode === 'first' && Math.hypot(p.x - asked.x, p.z - asked.z) < .05 && Math.abs(cam.yaw - asked.yaw) < 1) enter(asked.id);
      else if (!compareRect && cam.view && SPOT[cam.view]) { const id = cam.view; post.dissolve(.45); cam.leave(0); land(id); eye.snap(); }
      else cam.setRect(compareRect); dirty = true;
    },
    walkTo(x, y) { if (state.mode === 'plan') engine.setMode('first'); return movement.walkTo((x + J.map.x) / 100, (y + J.map.y) / 100); },
    /** CSS pixels of the picture covered by the interface */
    setInsets(i) { Object.assign(ctx.insets, { top: 0, right: 0, bottom: 0, left: 0 }, i); cam.insets(); ctx.call('insets', ctx.insets); dirty = true; },
    zoom(d) { if (state.mode === 'plan') plan.zoom(d); else if (state.mode === 'third') movement.zoom(d); }, setTopDown(b) { plan.topDown(!!b); },
    /** JPEG data URL, w pixels wide, less on a device with little memory. Throws while the graphics context is lost */
    capture(w = 1280) { if (ctx.lost) throw new Error('The graphics context is lost'); const o = cam.view || state.mode === 'plan' ? null : cam.walk(true);      // the open panel does not belong into the picture
      const k = Math.min(1, Math.sqrt({ low: 2.1e6, mid: 4e6, high: 9e6 }[ctx.quality.tier] / (w * w * cssH / cssW))), W = Math.max(2, Math.round(w * k)), H = Math.max(2, Math.round(W * cssH / cssW)); return post.picture(W, H, { frames: w > 600 ? 16 : 4, lens: o }).toDataURL('image/jpeg', w > 600 ? .92 : .72); },
    pause(b) { paused = !!b; if (!b) dirty = true; },
    /** for tests and web/dev only; not part of the contract */
    debug: {
      ctx, settled: (ms = 20000) => settled(ms), sizes: light.sizes,
      light(o) { light.override(o); eye.snap(); },
      /** any camera in the format of scene.json cams, framed on a w x h picture without the page around it; returns a PNG data URL. view: id of a render, for its door poses */
      async shot(c, w, h, { bloom = false, frames = 16, variant = 'B', room: at = null, doors = 'rest', view = null } = {}) {
        ctx.still = doors === 'rest'; await engine.setDining(variant); movement.teleport(c.eye[0] / 100, c.eye[1] / 100, c.yaw, 0); cam.toView(view || 'test', c); if (at) { const s = J.rooms.find(r => r.id === at); movement.teleport((s.stand[0] + J.map.x) / 100, (s.stand[1] + J.map.y) / 100, c.yaw, 0); }
        eye.snap(); dirty = true; await sleep(60); await settled(20000); const k = c.f, l = -(.5 + c.sx) / k, r = (.5 - c.sx) / k, a = h / w / 2; return post.picture(w, h, { frames, bloom, lens: { l, r, t: (a + c.sy) / k, b: -(a - c.sy) / k } }).toDataURL('image/png');
      },
      /** rough GPU memory in MB: targets, light maps, textures, geometry */
      get memory() {
        const q = ctx.quality, [w, h] = post.size, mp = w * h / 1e6, F = light.sizes.full ** 2 / 1e6, l = light.sizes.live ** 2 / 1e6, tex = textures.list().reduce((s, t) => s + t.w * t.h * 4 * 1.33 / 1e6, 0);
        const r = { screen: mp * (q.msaa * 12 + 8 + 8 + 2), lightmaps: F * (ctx.caps.packed ? 4 : 8) * (q.tier === 'low' ? 3 : 4), lightLayers: l * 4 * Object.entries(J.lm.atlases).reduce((s, [k, v]) => s + (k === '1' + ctx.dining || k.length === 1 ? Object.keys(v).length : 0), 0), reflections: (6 * q.probe ** 2 * 1.33 * (ctx.caps.packed ? 4 : 8) * (J.rooms.length + 3) + (1280 * q.mirrorScale) ** 2 * (q.msaa * 8 + 8) * q.mirrors) / 1e6, textures: tex, geometry: world.meshes.reduce((s, m) => s + m.userData.nv * 28 + m.userData.ni * 2, 0) / 1e6 };
        r.total = Object.values(r).reduce((a, b) => a + b, 0); for (const k in r) r[k] = Math.round(r[k]); return r;
      },
      get info() { const i = renderer.info; return { calls: i.render.calls, triangles: i.render.triangles, geometries: i.memory.geometries, textures: i.memory.textures, programs: i.programs.length, scale, frames: post.frames, size: post.size, tier: ctx.quality.tier, grade: { ...eye.now }, room }; }
    }
  };

  /* ---- first picture ---- */
  measure(); { const [x, y, h, p] = cssW < cssH ? START.tall : START.wide; movement.teleport((x + J.map.x) / 100, (y + J.map.y) / 100, h, p); } cam.update(0); movement.update(0); post.bind(); cam.project(cam.camera, ...post.size);
  assets.report(.88); await renderer.compileAsync(ctx.scene, cam.camera); assets.report(.97);
  booted = ctx.started = true; requestAnimationFrame(t => { last = born = t; frame(t); }); await ctx.nextFrame(); await ctx.nextFrame();
  // then the lamps of the inner rooms, then the pictures of the other rooms and the rest of the light
  for (const [n, u] of used) if (!u.soon) textures.get(n, u.kind); light.rest(textures.open).then(() => textures.ready).then(() => light.preload('A')).catch(() => {});
  assets.report(1);
  if (new URLSearchParams(location.search).has('debug') || /^(localhost|127\.0\.0\.1)$/.test(location.hostname)) window.engine = engine;
  return engine;
}
