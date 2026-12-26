// Finishes: slots, options and looks. Interface (used by engine.js, see README.md):
//   slots                 engine.finishes: [{slot,label,room|null,options:[{id,label,swatch}]}], first option always "As designed"
//   looks                 engine.looks: [{id,label,note,finishes:{slot:option}, dining?}], first is 'designed'
//   set(slot, option)     apply one option; engine.js keeps state.finishes and starts the dissolve
//   light(), dining()     notifications: the bounced light of changed rooms is worked out again
//   restore()             new GPU context: make the textures in use again
// An option is a list of [material selector, properties]. Colours below are the sRGB albedo of the finished surface; they become linear multipliers of whatever texture lies under them.
// The display transform makes dim colours darker and stronger. The albedos allow for that (web/dev/finish-colours.py), and swatches are run through the same transform: they show what the room will show.
// The light maps are baked with the designed colours. Their bounced part is corrected per room (uniforms of materials.bounceOf): first order in the changed surfaces, plus the gain of repeated bounces.
import { createFinishTextures } from './finish-textures.js';

const lin = c => c.map(v => (v /= 255) <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4);
const hex = c => '#' + c.map(v => Math.round(255 * Math.min(1, Math.max(0, v <= .0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - .055))).toString(16).padStart(2, '0')).join('');
const rgb = h => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16));
const lum = c => .2126 * c[0] + .7152 * c[1] + .0722 * c[2], mix = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t);

export function createFinishes(ctx) {
  const { J, materials, textures } = ctx, tex = createFinishTextures(ctx), M = J.mats, used = new Set(J.groups.map(g => g.mat));
  /* ---- what a surface colour looks like in the rooms: the engine's own tone table, in light that shows the white wall at 180 of 255 ---- */
  const seen = (() => {
    const { n, lo, hi, data } = ctx.lut, T = new Uint16Array(data), H = ctx.THREE.DataUtils.fromHalfFloat;
    const show = c => { const q = c.map(v => Math.min(1, Math.max(0, (Math.log2(Math.max(v, 2 ** lo)) - lo) / (hi - lo))) * (n - 1)), i = q.map(v => Math.min(n - 2, Math.floor(v))), f = q.map((v, k) => v - i[k]), o = [0, 0, 0]; for (let c = 0; c < 8; c++) { const b = [c & 1, c >> 1 & 1, c >> 2], w = b.reduce((s, v, k) => s * (v ? f[k] : 1 - f[k]), 1), at = ((i[2] + b[2]) * n + i[1] + b[1]) * n + i[0] + b[0]; for (let k = 0; k < 3; k++) o[k] += w * H(T[at * 4 + k]); } return o; };
    const W = lin([222, 218, 213]); let a = .01, b = 20; for (let i = 0; i < 24; i++) { const m = Math.sqrt(a * b); if (show(W.map(v => v * m))[1] * 255 < 180) a = m; else b = m; }
    return c => '#' + show(c.map(v => v * a)).map(v => Math.round(Math.min(1, v * 218 / 180) * 255).toString(16).padStart(2, '0')).join('');
  })();
  const has = (room, m) => J.groups.some(g => g.room === room && g.mat === m), names = f => Object.keys(M).filter(n => used.has(n) && f(n, M[n]));
  /** designed colour of a material, linear */
  const base = n => { const d = M[n], t = d.tex && textures.mean[d.tex]; return d.color.map((c, i) => c * (t ? t[i] : 1)); };
  /** properties that give a material this colour (sRGB), keeping its own weave, plaster or grain */
  const paint = (n, c, more) => { const t = M[n].tex && textures.mean[M[n].tex]; return { color: lin(c).map((v, i) => v / (t ? Math.max(t[i], .02) : 1)), ...more }; };
  const mul = (c, k) => { const l = lin(c); return rgb(hex(l.map(v => Math.min(.9, v * k)))); };

  /* ---- walls: the main paint, and what belongs to it (the dark wall of the living room, the hall's ceiling) ---- */
  const WALL = [
    ['linen', 'Linen white', [240, 234, 220], null], ['greige', 'Greige', [195, 184, 166], [145, 136, 125]], ['taupe', 'Taupe', [136, 126, 115], [106, 97, 88]], ['sage', 'Dusty sage', [155, 163, 145], [119, 126, 111]],
    ['blue', 'Slate blue', [123, 141, 149], [92, 107, 116]], ['clay', 'Pale clay', [201, 165, 143], [155, 124, 109]], ['umber', 'Umber', [100, 87, 77], [78, 67, 59]]
  ];
  const ALSO = { wall_hall: ['hall', 'liv'] };                // paint of one room that shows inside another: the strips behind the hidden door
  const WALLS = { liv: ['wall_white', 'wall_taupe'], kit: ['wall_white'], bed: ['wall_white'], guest: ['wall_teal'], hall: ['wall_hall', null, 'wall_hall_c'] };
  const walls = Object.entries(WALLS).filter(([r, [m]]) => has(r, m)).map(([r, [main, accent, top]]) => ({
    slot: 'wall_' + r, label: 'Walls', room: r, options: [
      { id: 'designed', label: 'As designed', swatch: [seen(base(main))] },
      ...WALL.map(([id, label, c, dark]) => ({ id, label, swatch: [seen(lin(c))], set: () => [[main, paint(main, c), ALSO[main]], accent && has(r, accent) && dark && [accent, paint(accent, dark)], top && has(r, top) && [top, paint(top, rgb(hex(mix(lin(c), lin([240, 234, 220]), .5))))]] }))]
  }));

  /* ---- which materials belong to a slot. One rule: the tag of the material table wins (mats: fin = 'wood' | 'floor' | 'curtain' | 'stone' | 'none'); without a tag the shared textures 'oak' and 'floor' and the name curtain_* count. LOOSE is furniture made of the same wood: chairs, a picture frame, the side table, jar lids ---- */
  const LOOSE = /^(oak_c|frame_k|oak_h|liv_oak_h)$/, kind = (n, d) => d.fin || (LOOSE.test(n) || d.em ? 'none' : d.tex === 'oak' ? 'wood' : d.tex === 'floor' ? 'floor' : /^curtain_/.test(n) ? 'curtain' : n === 'viola' ? 'stone' : 'none');
  const of = k => names((n, d) => kind(n, d) === k), lead = (list, n) => list.includes(n) ? [n, ...list.filter(m => m !== n)] : list;      // lead: the material that speaks for the slot comes first
  /* ---- joinery: every oak veneer except loose furniture. Lighter and darker parts stay a little lighter and darker; the shadow gaps cut into it (no texture) follow its colour ---- */
  const JOINERY = lead(of('wood'), 'oak'), GROOVE = names(n => /^(slot_dk|oak_gd)$/.test(n)), oakL = JOINERY.length ? lum(base(JOINERY[0])) : .2;
  const grain = n => M[n].tex === 'oak' ? {} : { tile: M.oak?.tile || M[n].tile, nrm: M.oak?.nrm ?? M[n].nrm }, grooves = c => GROOVE.map(n => [n, { color: c.map(v => v * Math.min(.8, lum(base(n)) / oakL)) }]);
  const wood = (t, max, more = {}) => () => [...JOINERY.map(n => { const k = Math.min(max, Math.max(.72, (lum(base(n)) / oakL) ** .45)); return [n, { tex: t, color: [k, k, k], ...grain(n), ...(typeof more === 'function' ? more(M[n]) : more) }]; }), ...grooves(tex.colours(t)[0])];
  /* ---- one floor throughout (hall, utility room, bathroom and terrace keep their cement and tiles) ---- */
  const FLOOR = lead(of('floor'), 'floor'), floor = p => () => FLOOR.map(n => [n, { ...M[FLOOR[0]], ...p }]);
  const STONE = of('stone'), stone = p => () => STONE.map(n => [n, { color: [1, 1, 1], ns: 1, nrm: null, rtex: null, ...p }]);
  const cloth = (c, pipe, more, swap = {}) => () => [['sofa', paint('sofa', c, more)], used.has('sofa_pipe') && ['sofa_pipe', paint('sofa_pipe', mul(c, pipe), more)], ...Object.entries(swap).filter(([n]) => has('liv', n)).map(([n, c]) => [n, paint(n, c)])];
  const CURT = of('curtain'), curtain = c => () => CURT.map(n => [n, paint(n, c)]);

  const o = (id, label, c, set) => ({ id, label, swatch: (typeof c === 'string' ? tex.colours(c) : [lin(c)]).map(seen), set }), first = (...s) => ({ id: 'designed', label: 'As designed', swatch: s.map(seen) });
  const own = n => { const t = M[n]?.tex && tex.loaded(M[n].tex); if (!t) return [base(n)]; const s = tex.measure(t.tex, Math.max(t.w, t.h)), k = M[n].color; return [s.mid, s.dark, s.light].map(c => c.map((v, i) => v * k[i])); };
  const slots = [
    ...walls,
    JOINERY.length && { slot: 'wood', label: 'Joinery wood', room: null, options: [
      first(...own(JOINERY[0]).slice(0, 2)),
      o('pale', 'Pale ash', 'fin_ash', wood('fin_ash', 1.1, d => ({ ns: d.ns * .8, rough: .52 }))),
      o('smoked', 'Smoked oak', 'fin_smoked', wood('fin_smoked', 1.35, { rough: .46 })),
      o('walnut', 'Walnut', 'fin_walnut', wood('fin_walnut', 1.3, d => ({ rough: .42, ns: d.ns * .6 }))),
      o('white', 'Painted linen', [232, 224, 209], () => [...JOINERY.map(n => { const k = Math.min(1.04, Math.max(.9, (lum(base(n)) / oakL) ** .15)); return [n, { tex: null, color: lin([232, 224, 209]).map(v => v * k), ...grain(n), rough: .42, ns: .1 }]; }), ...grooves(lin([232, 224, 209]))])
    ] },
    FLOOR.length && { slot: 'floor', label: 'Floor', room: null, options: [
      first(...own(FLOOR[0]).slice(0, 2)),
      o('pale', 'Pale oak', 'fin_floor_pale', floor({ tex: 'fin_floor_pale', color: [1, 1, 1] })),
      o('dark', 'Dark oak', 'fin_floor_dark', floor({ tex: 'fin_floor_dark', color: [1, 1, 1], rough: .92 })),
      o('herring', 'Oak herringbone', 'fin_herring', floor({ tex: 'fin_herring', color: [1, 1, 1], tile: [1.697, 1.697], nrm: 'fin_herring_n', ns: 1, rtex: 'fin_herring_r', rough: 1 })),
      o('concrete', 'Micro-cement', [166, 159, 150], () => FLOOR.map(n => [n, { ...M.conc_floor, tex: 'conc', color: lin([166, 159, 150]).map((v, i) => v / (textures.mean.conc?.[i] || .38)), tile: [2.4, 2.4], nrm: 'plaster_n', ns: .12, rtex: 'conc_r', rough: M.conc_floor?.rough || .8 }]))
    ] },
    STONE.length && has('kit', STONE[0]) && { slot: 'stone', label: 'Worktop stone', room: 'kit', options: [
      first(...own(STONE[0])),
      o('white', 'White marble', 'marble', stone({ tex: 'marble', tile: [1.4, 1.4], rough: .16 })),
      o('trav', 'Travertine', 'fin_trav', stone({ tex: 'fin_trav', tile: [1.8, 1.8], rough: 1, rtex: 'fin_trav_r' })),
      o('black', 'Black granite', 'fin_granite', stone({ tex: 'fin_granite', tile: [.9, .9], rough: 1, rtex: 'fin_granite_r' })),
      o('green', 'Green marble', 'fin_green', stone({ tex: 'fin_green', tile: [1.7, 1.7], rough: 1, rtex: 'fin_green_r' }))
    ] },
    has('liv', 'sofa') && { slot: 'sofa', label: 'Sofa', room: 'liv', options: [
      first(base('sofa')),
      o('rust', 'Rust', [149, 91, 70], cloth([149, 91, 70], .72, {}, { cush_rust: [198, 184, 160] })),
      o('navy', 'Navy', [70, 77, 97], cloth([70, 77, 97], .7, {}, { cush_navy: [190, 176, 153] })),
      o('taupe', 'Taupe', [139, 130, 120], cloth([139, 130, 120], .8)),
      o('olive', 'Olive', [110, 110, 84], cloth([110, 110, 84], .74))
    ] },
    CURT.length && { slot: 'curtain', label: 'Curtains', room: null, options: [
      first(...CURT.filter(n => n !== 'curtain_tie').slice(0, 2).map(base)),
      ...[['linen', 'Linen', [238, 230, 212]], ['sand', 'Sand', [197, 176, 138]], ['rust', 'Rust', [155, 96, 75]], ['char', 'Charcoal', [85, 82, 79]]].map(([id, label, c]) => o(id, label, c, curtain(c)))
    ] }
  ].filter(Boolean);

  const looks = [
    { id: 'designed', label: 'As designed', note: 'Natural oak, greige and linen white', finishes: {} },
    { id: 'pale', label: 'Pale ash', note: 'Lighter wood and floors, linen walls', finishes: { wood: 'pale', floor: 'pale', wall_liv: 'linen', wall_bed: 'linen', curtain: 'linen' } },
    { id: 'smoked', label: 'Smoked oak', note: 'Dark wood, taupe walls, white marble', finishes: { wood: 'smoked', floor: 'dark', wall_liv: 'taupe', stone: 'white', curtain: 'char' } },
    { id: 'rust', label: 'Rust and clay', note: 'Warm clay walls with a rust sofa', finishes: { wall_liv: 'clay', wall_kit: 'clay', sofa: 'rust', stone: 'trav', curtain: 'sand' }, dining: 'A' },
    { id: 'cool', label: 'Slate', note: 'Slate blue walls, navy sofa', finishes: { wall_liv: 'blue', wall_bed: 'blue', sofa: 'navy', floor: 'concrete', stone: 'white' } }
  ];

  // The export moves the texture origin of every floor by whole tiles of the designed floor. Undone here, so that floors with other tiles also run on from room to room.
  for (const m of ctx.world.meshes) {
    const g = m.userData; if (!FLOOR.includes(g.mat)) continue; const P = m.geometry.attributes.position.array, U = m.geometry.attributes.uv, t = M[g.mat].tile, dx = Math.round((U.array[0] - P[0]) / t[0]) * t[0], dy = Math.round((U.array[1] + P[2]) / t[1]) * t[1];
    if (dx || dy) { for (let i = 0; i < U.array.length; i += 2) { U.array[i] -= dx; U.array[i + 1] -= dy; } U.needsUpdate = true; }
  }

  /* ---- applying ---- */
  const now = new Map(), touched = new Map(), good = new Map();                // slot -> list of [material, props] · slot -> option asked for · slot -> option that is really on
  const wanted = new Map(), texOf = list => list.flatMap(([, p]) => [p.tex, p.nrm, p.rtex]).filter(n => n && tex.has(n));      // wanted: slot -> textures being made for it
  const inUse = () => new Set([...[...now.values()].flatMap(texOf), ...[...wanted.values()].flat()]);
  function put(d, list) {
    const keep = new Set(list.map(l => l[0])); for (const [n, , at] of now.get(d.slot) || []) if (!keep.has(n)) materials.set(n, at || d.room, null);
    for (const [n, p, at] of list) materials.set(n, at || d.room, p);
    if (list.length) now.set(d.slot, list); else now.delete(d.slot);
    tex.trim(inUse()); albedo(); bounce();
  }
  function set(slot, id) {
    const d = slots.find(s => s.slot === slot), op = d?.options.find(p => p.id === id); if (!op) return false;
    const list = (op.set?.() || []).filter(Boolean), names = list.flatMap(([, p]) => [p.tex, p.nrm, p.rtex]); touched.set(slot, id); wanted.set(slot, texOf(list));
    const wait = tex.need(names), done = () => { if (touched.get(slot) === id) wanted.delete(slot); good.set(slot, id); }; if (!wait) { done(); put(d, list); return true; }
    ctx.pending++;                                           // its texture is not there yet (first use: some tenths of a second): keep the old finish until then
    wait.then(() => tex.need(names)).then(() => true, e => { console.warn('finish', slot, id, e?.message || e); return false; }).finally(() => { ctx.pending--; }).then(ok => { if (touched.get(slot) !== id || ctx.lost) return;      // after a lost context restore() asks again
      if (!ok) { const back = good.get(slot) || d.options[0].id; wanted.delete(slot); touched.set(slot, back); ctx.call('unfinished', slot, id, back); return; }      // the old finish stays, and engine and interface learn about it
      done(); if (!ctx.busy()) ctx.post.dissolve(.35); put(d, op.set().filter(Boolean)); ctx.call('finish', slot, id); });
    return true;
  }

  /* ---- bounced light ---- */
  const REC = .6;                                       // how much more a surface sees of what faces it than of what lies in its own plane
  const OPEN = 1.9;                                          // light between open surfaces against the average that includes niches and cupboards; fitted to path-traced pictures
  let parts = null;                                          // per room: [{mat, a, v:[3], t:[6], rho, was}] = area, area*n, area*n*n
  function collect() {
    parts = {}; const at = {};
    for (const m of ctx.world.meshes) {
      const g = m.userData, sp = M[g.mat]?.special; if (g.atlas < 0 || g.flag === 2 || sp === 'glass' || (g.var && g.var !== ctx.dining) || M[g.mat].em) continue;
      const q = at[g.room + '|' + g.mat] ||= (() => { const q = { mat: g.mat, a: 0, v: [0, 0, 0], t: [0, 0, 0, 0, 0, 0], rho: null, was: sp === 'glasswin' ? [.08, .08, .08] : base(g.mat), fixed: !!sp }; (parts[g.room] ||= []).push(q); return q; })();
      const P = m.geometry.attributes.position.array, N = m.geometry.attributes.normal.array, I = m.geometry.index.array;
      for (let i = 0; i < I.length; i += 3) {
        const a = I[i] * 3, b = I[i + 1] * 3, c = I[i + 2] * 3, ux = P[b] - P[a], uy = P[b + 1] - P[a + 1], uz = P[b + 2] - P[a + 2], vx = P[c] - P[a], vy = P[c + 1] - P[a + 1], vz = P[c + 2] - P[a + 2], s = Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx) / 2, n = I[i] * 4, x = N[n] / 127, y = N[n + 1] / 127, z = N[n + 2] / 127;
        q.a += s; q.v[0] += s * x; q.v[1] += s * y; q.v[2] += s * z; q.t[0] += s * x * x; q.t[1] += s * y * y; q.t[2] += s * z * z; q.t[3] += s * x * y; q.t[4] += s * x * z; q.t[5] += s * y * z;
      }
    }
  }
  function albedo() { if (!parts) collect(); for (const r in parts) for (const q of parts[r]) q.rho = q.fixed ? q.was : materials.average(q.mat, r); }
  function bounce() {
    if (!parts) return;
    for (const r in parts) {
      const u = materials.bounceOf(r), L = ctx.light.roomU[r]; if (!L) continue; const b = L.uAmb.value, T = [0, 0, 0], D = [0, 0, 0], V = [[0, 0, 0], [0, 0, 0], [0, 0, 0]]; let A = 0, on = false;
      for (const q of parts[r]) {
        const [xx, yy, zz, xy, xz, yz] = q.t, e = Math.max(q.a * .15, q.a + b.x * q.v[0] + b.y * q.v[1] + b.z * q.v[2]), v = [q.v[0] + b.x * xx + b.y * xy + b.z * xz, q.v[1] + b.x * xy + b.y * yy + b.z * yz, q.v[2] + b.x * xz + b.y * yz + b.z * zz]; A += e;
        for (let k = 0; k < 3; k++) { const d = q.rho[k] - q.was[k]; T[k] += q.was[k] * e; if (Math.abs(d) > 1e-4) { on = true; D[k] += d * e; for (let j = 0; j < 3; j++) V[k][j] -= REC * d * v[j]; } }
      }
      if (!on) { u.uBnc0.value.set(0, 0, 0); u.uBnc1.value.set(0, 0, 0, 0, 0, 0, 0, 0, 0); continue; }
      const g = T.map((t, k) => (1 - Math.min(.9, t / A)) / (1 - Math.min(.9, (t + D[k]) / A)));      // repeated bounces
      u.uBnc0.value.set(...T.map((t, k) => (1 + D[k] / t) * g[k] - 1)); u.uBnc1.value.set(...T.flatMap((t, k) => V[k].map(v => v / t * g[k])));
      const f = ctx.light.field[r], W = ctx.light.weightsOf(r), I = [0, 0, 0]; for (const l in f) for (let k = 0; k < 3; k++) I[k] += f[l].mean[k] * W[l][k];
      u.uBncI.value.set(...I.map(v => Math.max(v * OPEN, 1e-5)));
    }
  }

  return {
    slots: slots.map(d => ({ slot: d.slot, label: d.label, room: d.room, options: d.options.map(({ id, label, swatch }) => ({ id, label, swatch })) })), looks, set,
    light() { if (now.size) bounce(); },
    dining() { if (parts) { collect(); albedo(); if (now.size) bounce(); } },
    /** pictures of the designed materials have arrived late */
    textures() { if (!parts) return; collect(); albedo(); for (const slot of [...now.keys()]) { const d = slots.find(s => s.slot === slot), op = d?.options.find(o => o.id === good.get(slot)); if (op?.set) put(d, op.set().filter(Boolean)); } },
    restore() { tex.restore(new Set([...now.values()].flatMap(texOf))); for (const s of [...wanted.keys()]) set(s, touched.get(s)); },
    /** for tests: textures made here, their memory in MB, the parts of the light estimate */
    debug: { tex, get memory() { return tex.memory; }, get parts() { return parts; }, now, /** after materials.set by hand */ refresh() { albedo(); bounce(); ctx.invalidate(); }, bounce(on) { if (on) bounce(); else for (const r in parts) { const u = materials.bounceOf(r); u.uBnc0.value.set(0, 0, 0); u.uBnc1.value.multiplyScalar(0); } ctx.invalidate(); } }
  };
}
