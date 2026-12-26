// Light: which baked layers shine how much, their blend into one texture per atlas, and what the eye makes of it (exposure, white balance).
import * as THREE from 'three';
import { pass, passMaterial, target, packed, ADD } from './gpu.js';

export const LAYERS = ['sky', 'am', 'pm', 'spots', 'acc'];
/** The first picture is a morning in the living room: the evening sun, and in the rooms behind closed doors everything but the sky, follow after it (rest()) */
const LATER = { 0: ['pm'], 1: ['pm'], 2: ['am', 'pm', 'spots', 'acc'] };
/** files of the light that is waited for */
export const startLayers = J => ['0', '1B', '2'].flatMap(a => Object.keys(J.lm.atlases[a] || {}).filter(l => !LATER[a[0]].includes(l)).map(l => `lm/${a}_${l}_l.webp`));
const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v)), mix = (a, b, t) => a + (b - a) * t, smooth = (a, b, x) => { const t = clamp((x - a) / (b - a)); return t * t * (3 - 2 * t); };
const lum = c => .2126 * c[0] + .7152 * c[1] + .0722 * c[2];

/* ---- time of day -> daylight layers. 0 morning sun, .33 soft midday, .66 evening sun, 1 night ---- */
const SKY = [[0, 1, [1, 1, 1]], [.33, 1, [1, 1, 1]], [.66, .5, [1, .985, .97]], [.8, .15, [.68, .81, 1.12]], [.92, .06, [.48, .67, 1.13]], [1, .045, [.45, .65, 1.14]]];
export function daylight(t) {
  let i = 1; while (i < SKY.length - 1 && t > SKY[i][0]) i++;
  const [a, b] = [SKY[i - 1], SKY[i]], k = smooth(a[0], b[0], t), lvl = Math.exp(mix(Math.log(a[1]), Math.log(b[1]), k));
  const low = smooth(.67, .82, t), pm = smooth(.37, .6, t) * (1 - smooth(.7, .83, t));
  return { sky: a[2].map((v, j) => lvl * mix(v, b[2][j], k)), am: 1 - smooth(.05, .3, t), pm: [pm, pm * mix(1, .74, low), pm * mix(1, .5, low)] };
}

/* ---- Blender's white balance (tint 10) measured from its output: rows of the matrix at 100, 125 ... 350 mired ---- */
const WB = [[1.0722, .0975, .0154, -.0048, .9838, .0052, -.0069, -.0242, .7352], [1.0393, .0552, .009, -.0026, .9893, .003, -.004, -.014, .845], [1.0058, .0085, .0012, -.0004, .998, .0002, -.0006, -.002, .979], [.9722, -.0413, -.0075, .002, 1.0095, -.0028, .0035, .0125, 1.1406], [.9397, -.0933, -.0175, .0045, 1.024, -.0065, .0083, .0299, 1.3356], [.9076, -.1476, -.0292, .007, 1.0409, -.0111, .0137, .0501, 1.5697], [.877, -.2035, -.0426, .0094, 1.0602, -.017, .0205, .075, 1.852], [.8477, -.2609, -.0585, .0122, 1.0821, -.0236, .0284, .1048, 2.1929], [.8192, -.3201, -.0772, .0149, 1.1062, -.0321, .0374, .1404, 2.6064], [.792, -.3806, -.0994, .0176, 1.1327, -.0424, .0486, .1846, 3.1107], [.7658, -.443, -.1261, .0203, 1.1611, -.0552, .0629, .239, 3.7325]];
/** Matrix3 for a white point in kelvin; exactly the identity at 6500 like the previews. */
export function whiteBalance(kelvin, out = new THREE.Matrix3()) {
  const x = clamp((1e6 / kelvin - 100) / 25, 0, WB.length - 1.001), i = Math.floor(x), f = x - i, m = WB[i].map((v, j) => mix(v, WB[i + 1][j], f));
  if (Math.abs(kelvin - 6500) < 1) return out.identity();
  return out.set(...m);
}

/** Rooms without a window keep at least this much of their lamps burning by day, whatever the sliders of the other rooms say. Both sliders at zero = switched off on purpose: then only a glimmer stays. */
const DARK = { spots: .4, acc: .5, glimmer: .012 };

export function createLight(ctx) {
  const { J, renderer, quality, caps, assets, textures, world } = ctx, size = J.lm.size, half = size / 2, N = LAYERS.length;
  const fullSize = size <= quality.lmFull ? size : half <= quality.lmFull ? half : quality.lmFull, fullTag = size <= quality.lmFull ? 'h' : 'l', liveSize = Math.min(half, quality.lmLive, fullSize);
  const fmt = quality.lmPacked ? packed(caps) : {}, ATL = ['0', '1', '2'];
  const rts = {}, U = {}; let spare = null, scratch = null;
  const make = () => target(fullSize, fullSize, fmt);
  for (const a of ATL) { rts[a] = make(); U[a] = { map: { value: rts[a].texture }, k: { value: new THREE.Vector4(1, fullSize, 1 / fullSize, 0) } }; }      // k.w = 1 while the small maps are shown
  const key = a => a === '1' ? '1' + ctx.dining : a, has = (at, l) => J.lm.atlases[at]?.[l] !== undefined;

  /* ---- charts: every surface is a rectangle of its atlas with a scale of its own in each layer (web/ASSETS.md) ---- */
  const RS = J.lm.rects.size, PAD = 2, BIN = 64, books = {}; let file = null;
  /** charts of an atlas ('0', '1A', '1B', '2'): rec = x, y, w, h, room, var per chart; scale[layer][chart]; ids = those of this dining variant */
  function book(at) {
    if (books[at]) return books[at]; const a = at[0], R = J.lm.rects; let o = 0; for (const q of ATL) { if (q === a) break; o += R.count[q] * 12; }
    const n = R.count[a], rec = new Uint16Array(file, o, n * 6), v = at[1] === 'A' ? 1 : at[1] === 'B' ? 2 : 0, ids = [], G = Math.ceil(RS / BIN), bins = Array.from({ length: G * G }, () => []);
    for (let i = 0; i < n; i++) { const [x, y, w, h, , q] = rec.subarray(i * 6, i * 6 + 6); if (q && q !== v) continue; ids.push(i); for (let j = y / BIN | 0; j <= (y + h - 1) / BIN; j++) for (let k = x / BIN | 0; k <= (x + w - 1) / BIN; k++) bins[j * G + k].push(i); }
    const scale = {}; for (const l of LAYERS) if (has(at, l)) scale[l] = new Float32Array(file, J.lm.atlases[at][l], n);
    return books[at] = { at, n, size: RS, rec, ids, scale, top: Object.fromEntries(Object.entries(scale).map(([l, s]) => [l, s.reduce((m, v) => Math.max(m, v), 0)])), mean: {}, geo: null,
      /** chart at a light-map coordinate (texels of the list), -1 = none */
      at_(x, y) { for (const i of bins[Math.min(G - 1, y / BIN | 0) * G + Math.min(G - 1, x / BIN | 0)]) { const o = i * 6; if (x >= rec[o] && y >= rec[o + 1] && x < rec[o] + rec[o + 2] && y < rec[o + 1] + rec[o + 3]) return i; } return -1; } };
  }
  /** which chart each triangle belongs to */
  const owner = new Map();
  function chartsOf(m) {
    if (owner.has(m)) return owner.get(m); const b = book(m.userData.atlas === 1 ? '1' + (m.userData.var || ctx.dining) : String(m.userData.atlas)), V = m.geometry.attributes.uv1.array, I = m.geometry.index.array, c = new Int16Array(I.length / 3), k = RS / 65535 / 3;
    for (let i = 0; i < I.length; i += 3) c[i / 3] = b.at_((V[I[i] * 2] + V[I[i + 1] * 2] + V[I[i + 2] * 2]) * k, (V[I[i] * 2 + 1] + V[I[i + 1] * 2 + 1] + V[I[i + 2] * 2 + 1]) * k);
    owner.set(m, c); return c;
  }
  const inAtlas = m => m.userData.atlas >= 0 && (!m.userData.var || m.userData.var === ctx.dining);

  /* ---- rooms without daylight, and the doorways where their lamps meet the daylight rooms. Only doors that stood open in the bake: behind a closed one no light of the other room is in the maps ---- */
  const dark = {}, gates = [], common = { uGate: { value: [new THREE.Vector4()] }, uGates: { value: 0 } };
  /** dark: no window of its own and next to nothing of the sky's light through open doorways (of what falls into the brightest room the living room gets .096, the hall .038). Light that arrives, not light that is reflected: at the start most pictures of materials are still on their way, and with them the colour of the surfaces */
  function sortRooms() {
    const sky = r => lum(field[r].sky.light), top = Math.max(...J.rooms.filter(r => world.windows.some(w => w.room === r.id) && r.id !== 'terr').map(r => sky(r.id)));
    for (const r of J.rooms) dark[r.id] = !world.windows.some(w => w.room === r.id) && sky(r.id) < .06 * top;
    for (const d of Object.values(world.doors)) {
      const b = new THREE.Box3(); for (const m of d.meshes) b.union(m.geometry.boundingBox); const c = b.getCenter(new THREE.Vector3()), s = b.getSize(new THREE.Vector3()), x = s.x > s.z, A = ctx.roomAt(c.x + (x ? 0 : .4), c.z + (x ? .4 : 0)), B = ctx.roomAt(c.x - (x ? 0 : .4), c.z - (x ? .4 : 0));
      if (Math.abs(d.rest) > 1 && A && B && dark[A] !== dark[B] && gates.length < 4) gates.push({ door: d, rooms: [A, B], v: new THREE.Vector4(...x ? [b.min.x, c.z, b.max.x, c.z] : [c.x, b.min.z, c.x, b.max.z]) });
    }
    common.uGate.value = [0, 1, 2, 3].map(i => gates[i]?.v || new THREE.Vector4()); common.uGates.value = gates.length;
  }
  const GATE = [.22, 1.5];                                  // metres from the doorway: up to the first both rooms' lamps are mixed half and half, beyond the second each room has its own

  /** The bake is noisy on narrow charts (its denoiser has no neighbours there: neighbouring texels differ by 20-80 %, on wide charts by 2-3 %). They are averaged along their length while blending: [direction x, y, sigma in texels]; 0 = left as it is */
  const calm = (w, h) => { const k = Math.min(w, h), s = k <= 4 ? 7 : k <= 24 ? 6 : k <= 48 ? 6 * (48 - k) / 24 : 0; return [w >= h ? 1 : 0, w >= h ? 0 : 1, s]; };
  /** A few very bright texels (the ceiling above a lamp's disc) can set the scale of a large chart so high that the rest of it lives in the lowest codes of the file: steps of 15 % and coloured blocks. Such charts are averaged over a wide disc; their scale goes to the shader negative. Nothing is caught once the export limits the scale */
  const coarse = (b, l, i) => { const m = b.mean[l], s = b.scale[l]?.[i], w = b.rec[i * 6 + 2] - 2 * PAD, h = b.rec[i * 6 + 3] - 2 * PAD; return !!m && s > 0 && Math.min(w, h) > 48 && w * h > 4000 && lum(m.subarray(i * 3, i * 3 + 3)) < .015 * s; };
  /** The two sides of a door leaf face two rooms, whatever room the door belongs to: the lamps that shine on a side are those of the room it faced in the bake. chart -> room */
  function sides(at) {
    const out = new Map();
    for (const d of Object.values(world.doors)) {
      const a = d.rest * Math.PI / 180, cs = Math.cos(a), sn = Math.sin(a), sum = new Map();
      for (const m of d.meshes) {
        if (!inAtlas(m) || key(String(m.userData.atlas)) !== at) continue; const C = chartsOf(m), P = m.geometry.attributes.position.array, I = m.geometry.index.array;
        for (let i = 0; i < I.length; i += 3) {
          const c = C[i / 3]; if (c < 0) continue; const [a, b, e] = [I[i] * 3, I[i + 1] * 3, I[i + 2] * 3], ux = P[b] - P[a], uy = P[b + 1] - P[a + 1], uz = P[b + 2] - P[a + 2], vx = P[e] - P[a], vy = P[e + 1] - P[a + 1], vz = P[e + 2] - P[a + 2], nx = uy * vz - uz * vy, nz = ux * vy - uy * vx, w = Math.hypot(nx, uz * vx - ux * vz, nz);
          let q = sum.get(c); if (!q) sum.set(c, q = [0, 0, 0, 0, 0]); q[0] += w; q[1] += w * (P[a] + P[b] + P[e]) / 3; q[2] += w * (P[a + 2] + P[b + 2] + P[e + 2]) / 3; q[3] += nx; q[4] += nz;
        }
      }
      for (const [c, q] of sum) {
        const dx = q[1] / q[0] - d.pivot[0], dz = q[2] / q[0] - d.pivot[1], x = d.pivot[0] + dx * cs - dz * sn, z = d.pivot[1] + dx * sn + dz * cs, l = Math.hypot(q[3], q[4]); if (l < .3 * q[0]) continue; const nx = (q[3] * cs - q[4] * sn) / l, nz = (q[3] * sn + q[4] * cs) / l;
        for (const k of [.1, .2, .35]) { const r = ctx.roomAt(x + nx * k, z + nz * k); if (r) { out.set(c, r); break; } }
      }
    }
    return out;
  }
  /** one quad per chart: its rectangle, its room, its scales, and for charts near such a doorway where they are in the world */
  function quads(at) {
    const b = book(at); if (b.geo) return b.geo; const n = b.ids.length, R = new Uint16Array(n * 4), M = new Float32Array(n * 2), S = new Float32Array(n * 4), T = new Float32Array(n), O = new Float32Array(n * 9), N = new Float32Array(n * 3), slot = new Int32Array(b.n).fill(-1), names = J.lm.rects.rooms, side = sides(at);
    b.ids.forEach((i, j) => { slot[i] = j; R.set(b.rec.subarray(i * 6, i * 6 + 4), j * 4); N.set(calm(b.rec[i * 6 + 2] - 2 * PAD, b.rec[i * 6 + 3] - 2 * PAD), j * 3); M[j * 2] = dark[side.get(i) || names[b.rec[i * 6 + 4]]] ? 1 : 0; LAYERS.forEach((l, k) => { const v = (b.scale[l]?.[i] || 0) * (coarse(b, l, i) ? -1 : 1); if (k < 4) S[j * 4 + k] = v; else T[j] = v; }); });
    for (const m of world.meshes) if (m.userData.mat === 'bed_spot' && inAtlas(m) && key(String(m.userData.atlas)) === at && b.mean.spots) for (const c of new Set(chartsOf(m))) { const y = c < 0 ? 0 : lum(b.mean.spots.subarray(c * 3, c * 3 + 3)); if (y > .12) S[slot[c] * 4 + 3] *= .12 / y; }      // the bedroom spots' pivots reach into their own beam and would glow in daylight colours
    // place in the world: least squares of position over light-map coordinate, from the corners of the chart's triangles
    const near = new Set(gates.flatMap(g => g.rooms)), fit = new Map();
    for (const m of world.meshes) {
      const g = m.userData; if (!inAtlas(m) || key(String(g.atlas)) !== at || !near.has(g.room)) continue; const bb = m.geometry.boundingBox; if (!gates.some(q => bb.max.x > Math.min(q.v.x, q.v.z) - GATE[1] && bb.min.x < Math.max(q.v.x, q.v.z) + GATE[1] && bb.max.z > Math.min(q.v.y, q.v.w) - GATE[1] && bb.min.z < Math.max(q.v.y, q.v.w) + GATE[1])) continue;
      const P = m.geometry.attributes.position.array, V = m.geometry.attributes.uv1.array, I = m.geometry.index.array, c = chartsOf(m);
      for (let i = 0; i < I.length; i++) { const q = c[i / 3 | 0]; if (q < 0) continue; let f = fit.get(q); if (!f) fit.set(q, f = new Float64Array(15)); const v = I[i], a = [1, V[v * 2] / 65535, V[v * 2 + 1] / 65535]; f[0]++; f[1] += a[1]; f[2] += a[2]; f[3] += a[1] * a[1]; f[4] += a[1] * a[2]; f[5] += a[2] * a[2]; for (let k = 0; k < 3; k++) for (let e = 0; e < 3; e++) f[6 + k * 3 + e] += a[k] * P[v * 3 + e]; }
    }
    for (const [i, f] of fit) {
      const j = slot[i]; if (j < 0) continue; const n = f[0], mu = f[1] / n, mv = f[2] / n, uu = f[3] / n - mu * mu + 1e-12, uv = f[4] / n - mu * mv, vv = f[5] / n - mv * mv + 1e-12, det = uu * vv - uv * uv; if (det < 1e-22) continue; let d = 9;
      for (let e = 0; e < 3; e++) { const c = f[6 + e] / n, cu = f[9 + e] / n - mu * c, cv = f[12 + e] / n - mv * c, gu = (cu * vv - cv * uv) / det, gv = (cv * uu - cu * uv) / det; O[j * 9 + e] = c - gu * mu - gv * mv; O[j * 9 + 3 + e] = gu; O[j * 9 + 6 + e] = gv; }
      const at = (x, y, e) => O[j * 9 + e] + O[j * 9 + 3 + e] * x / RS + O[j * 9 + 6 + e] * y / RS, [X, Y, w, h] = b.rec.subarray(i * 6, i * 6 + 4);
      for (let y = 0; y <= 4; y++) for (let x = 0; x <= 4; x++) for (const g of gates) d = Math.min(d, off(g.v, at(X + w * x / 4, Y + h * y / 4, 0), at(X + w * x / 4, Y + h * y / 4, 2)));
      M[j * 2 + 1] = d < GATE[1] + Math.max(w, h) / RS * 1.5 ? 1 : 0;
    }
    const geo = new THREE.InstancedBufferGeometry(), I = (name, a, k) => geo.setAttribute(name, new THREE.InstancedBufferAttribute(a, k)); geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 1, 1, 0]), 3)); geo.setIndex([0, 1, 2, 2, 1, 3]);
    I('aR', R, 4); I('aM', M, 2); I('aS', S, 4); I('aT', T, 1); I('aN', N, 3); const buf = new THREE.InstancedInterleavedBuffer(O, 9); ['aO', 'aU', 'aV'].forEach((k, i) => geo.setAttribute(k, new THREE.InterleavedBufferAttribute(buf, 3, i * 3))); geo.instanceCount = n; return b.geo = geo;
  }
  const off = (g, x, z) => { const ex = g.z - g.x, ez = g.w - g.y, t = clamp(((x - g.x) * ex + (z - g.y) * ez) / (ex * ex + ez * ez)); return Math.hypot(x - g.x - ex * t, z - g.y - ez * t); };

  // Decode ((texel/255)^gamma * scale of the chart), weigh, add. uSoft > 0: colour (not brightness) is averaged over that many texels, because lossy WebP keeps colour at half
  // resolution in blocks. Lookups never leave the chart. Packed targets (6 bits of mantissa, 5 for blue) get a step of noise so that plain walls do not band.
  const VERT = `in vec3 position; in vec4 aR; in vec2 aM; in vec4 aS; in float aT; in vec3 aN, aO, aU, aV; uniform float uSize; out vec2 vUv; out vec3 vP; flat out vec4 vR, vS; flat out vec3 vM, vN;
    void main(){ vec2 t = (aR.xy + position.xy*aR.zw)/uSize; vUv = t; vR = vec4(aR.xy, aR.xy + aR.zw)/uSize; vS = aS; vM = vec3(aM, aT); vN = aN; vP = aO + aU*t.x + aV*t.y; gl_Position = vec4(t*2.-1., 0., 1.); }`;
  const HEAD = `in vec3 vP; flat in vec4 vR, vS; flat in vec3 vM, vN; uniform vec3 uW[5], uD[2]; uniform float uDay; uniform vec4 uGate[4]; uniform int uGates; uniform vec2 uReach; uniform float uNoise, uSoft, uGamma, uSize; uniform vec2 uPx;
    float h(vec2 p){ vec3 q = fract(vec3(p.xyx)*.1031); q += dot(q, q.yzx+33.33); return fract((q.x+q.y)*q.z); }
    vec3 dec(sampler2D t, vec2 uv){ return pow(texture(t, clamp(uv, vR.xy + .5*uPx, vR.zw - .5*uPx)).rgb, vec3(uGamma)); }
    float lum(vec3 c){ return dot(c, vec3(.2126, .7152, .0722)); }
    /** light of a texel; on narrow charts the average along the chart, mirrored at its ends so that the chart's mean stays. sun: the chart's scale in the sun layers, else 0; texels in direct sun (1-10 in the bake, all other light is below .3) and texels in shade are not mixed, so the edges of sun patches stay */
    vec2 fold(vec2 p, vec2 n){ p = mod(p, 2.*n); return mix(p, 2.*n - p, step(n, p)); }
    vec3 wide(sampler2D t, vec2 uv){ vec3 c = dec(t, uv), s = c; float a = 1., m = lum(c), l = m; for (int i = 0; i < 6; i++) l += min(lum(dec(t, uv + vec2(cos(float(i)*1.0472), sin(float(i)*1.0472))*9./uSize)), 1.6*m + 3e-4); l = l/7. + 1e-6;
      for (int i = 0; i < 40; i++) { float k = sqrt((float(i) + .5)/40.), f = float(i)*2.39996; vec3 q = dec(t, uv + vec2(cos(f), sin(f))*k*22./uSize); float w = exp(-1.6*k*k)*smoothstep(1.3, .6, abs(log2((lum(q) + 1e-6)/l))); s += q*w; a += w; }
      return mix(s/a, c, smoothstep(.02, .06, m)); }                                       // brighter parts of the chart have enough codes of their own
    /** The outermost texels of a wide chart lie half inside the thing that touches it there: how much of them the bake saw as black changes from one to the next, a dashed line along every joint. They are averaged along that border */
    vec3 rim(sampler2D t, vec2 uv, float sun){ vec3 c = dec(t, uv); vec2 lo = vR.xy*uSize + ${PAD}., n = max(vR.zw*uSize - ${PAD}. - lo, vec2(1.)), p = clamp(uv*uSize - lo, vec2(.5), n - .5), e = min(p, n - p); float d = min(e.x, e.y); if (d > 2.5) return c; vec2 dir = e.x < e.y ? vec2(0., 1.) : vec2(1., 0.);
      vec3 s = vec3(0.); float a = 0., l = smoothstep(.35, .9, lum(c)*sun); for (int i = -10; i <= 10; i++) { float f = float(i)/4.5; vec3 q = dec(t, (lo + fold(p + dir*float(i), n))/uSize); float w = exp(-.5*f*f); if (sun > 0.) w *= 1.01 - abs(smoothstep(.35, .9, lum(q)*sun) - l); s += q*w; a += w; } return mix(s/a, c, smoothstep(1.5, 2.5, d)); }
    vec3 get(sampler2D t, vec2 uv, float sun, float sc){ if (vN.z <= 0.) return sc < 0. ? wide(t, uv) : rim(t, uv, sun); vec2 lo = vR.xy*uSize + ${PAD}., n = max(vR.zw*uSize - ${PAD}. - lo, vec2(1.)), p = clamp(uv*uSize - lo, vec2(.5), max(n - .5, vec2(.5))), side = vN.yx*2.; vec3 s = vec3(0.); float a = 0., l = smoothstep(.35, .9, lum(dec(t, (lo + p)/uSize))*sun);
      for (int j = -1; j <= 1; j++) for (int i = -12; i <= 12; i++) { float f = float(i)/vN.z; if (abs(f) > 2.2) continue; vec3 q = dec(t, (lo + fold(p + vN.xy*float(i) + side*float(j), n))/uSize); float w = exp(-.5*f*f)*(j == 0 ? 1. : .5); if (sun > 0.) w *= 1.01 - abs(smoothstep(.35, .9, lum(q)*sun) - l); s += q*w; a += w; }
      return s/max(a, 1e-6); }
    /** 0 = lamps of the daylight rooms, 1 = lamps of the rooms without a window, and a soft change through the doorways between them */
    float inner(){ float d = 9.; if (vM.y > .5) for (int i = 0; i < uGates; i++) { vec2 a = uGate[i].xy, e = uGate[i].zw - a, p = vP.xz - a; d = min(d, length(p - e*clamp(dot(p, e)/dot(e, e), 0., 1.))); } return mix(.5, vM.x, smoothstep(uReach.x, uReach.y, d)); }
    void put(vec3 v){ float n = h(gl_FragCoord.xy)-.5; o = vec4(v*(1.+vec3(n, n, n*1.8)*uNoise), 1.); }\n`;
  const uniforms = () => ({ ...common, uW: { value: LAYERS.map(() => new THREE.Vector3()) }, uD: { value: [new THREE.Vector3(), new THREE.Vector3()] }, uDay: { value: 1 }, uReach: { value: new THREE.Vector2(...GATE) }, uNoise: { value: fmt.internalFormat ? .02 : 0 }, uSoft: { value: 0 }, uGamma: { value: J.lm.gamma || 2 }, uPx: { value: new THREE.Vector2() }, uSize: { value: RS } });
  // all layers at once, from the small maps
  const quick = passMaterial(HEAD + `uniform sampler2D t0, t1, t2, t3, t4;
    void main(){ float k = inner(); put((get(t0, vUv, 0., vS.x)*uW[0]*abs(vS.x) + get(t1, vUv, abs(vS.y), vS.y)*uW[1]*abs(vS.y) + get(t2, vUv, abs(vS.z), vS.z)*uW[2]*abs(vS.z))*mix(1., uDay, vM.x) + get(t3, vUv, 0., vS.w)*mix(uW[3], uD[0], k)*abs(vS.w) + get(t4, vUv, 0., vM.z)*mix(uW[4], uD[1], k)*abs(vM.z)); }`,
    { ...uniforms(), ...Object.fromEntries(LAYERS.map((_, i) => ['t' + i, { value: null }])) }, { vertexShader: VERT, blending: THREE.NoBlending });
  // one full-size layer, added to those before it
  const exact = passMaterial(HEAD + `uniform sampler2D tL; uniform int uI;
    void main(){ float k = inner(), sc = uI < 4 ? vS[uI] : vM.z; vec3 w = uI < 3 ? uW[uI]*mix(1., uDay, vM.x) : mix(uW[uI], uD[uI-3], k), v = get(tL, vUv, uI == 1 || uI == 2 ? abs(sc) : 0., sc); float l = lum(v);
      if (uSoft > 0. && vN.z <= 0. && sc > 0.) { vec3 s = v; float a = l, e = 1e-5; for (int i = 0; i < 8; i++) { float t = float(i)*2.39996 + .5; vec3 q = dec(tL, vUv + vec2(cos(t), sin(t))*uPx*uSoft*(i < 4 ? .5 : 1.)); float k = lum(q), w = min(k, l)/(max(k, l)+e); w *= w*w; s += q*w; a += k*w; } v = s*(l/max(a, 1e-7)); }
      put(v*w*abs(sc)); }`, { ...uniforms(), tL: { value: null }, uI: { value: 0 } }, { vertexShader: VERT, ...ADD });
  const black = passMaterial('void main(){ o = vec4(0.); }'); black.blending = THREE.NoBlending;

  /* live layers: small, always on the GPU, used while something moves */
  const live = new Map(); let whole = false, inner = false;               // '1B_sky' -> texture
  const texOf = im => { const t = new THREE.Texture(im); t.flipY = false; t.generateMipmaps = false; t.minFilter = t.magFilter = THREE.LinearFilter; t.colorSpace = THREE.NoColorSpace; t.needsUpdate = true; return t; };
  const loading = new Map(); let epoch = 0;                // name -> promise: whoever asks again waits for the same picture | counts graphics contexts
  async function loadLive(atlas, count, want = LAYERS) {
    await Promise.all(want.filter(l => has(atlas, l)).map(l => {
      const k = `${atlas}_${l}`; if (live.has(k)) return; if (loading.has(k)) return loading.get(k); const my = epoch;
      const j = (async () => { const im = await assets.bitmap(`lm/${k}_l.webp`, liveSize, count); average(atlas, l, im); if (my !== epoch) return im.close(); const t = texOf(im); renderer.initTexture(t); im.close(); live.set(k, t); })().finally(() => { if (loading.get(k) === j) loading.delete(k); });
      loading.set(k, j); return j;
    }));
  }
  /** give back the light of a dining variant that is neither shown nor asked for */
  function tidy(want = ctx.dining) { for (const [k, t] of live) if (k[0] === '1' && k[1] !== ctx.dining && k[1] !== want) { t.dispose(); live.delete(k); } }

  /* ---- what each room gets from each layer: used for eye adaptation, the soft part of normal maps and the simplest reflections ---- */
  const cv = document.createElement('canvas'), cx = cv.getContext('2d', { willReadFrequently: true }), DEC = Float32Array.from({ length: 256 }, (_, i) => (i / 255) ** (J.lm.gamma || 2));
  /** mean light of every chart in one layer */
  function average(at, l, im) {
    const b = book(at), sc = b.scale[l]; if (b.mean[l]) return; const S = im.width, k = S / RS; if (cv.width !== S) cv.width = cv.height = S; cx.globalCompositeOperation = 'copy'; cx.drawImage(im, 0, 0); const d = cx.getImageData(0, 0, S, S).data, out = b.mean[l] = new Float32Array(b.n * 3);
    for (const i of b.ids) {
      if (!sc[i]) continue; const o = i * 6, x = b.rec[o] + PAD, y = b.rec[o + 1] + PAD, w = b.rec[o + 2] - 2 * PAD, h = b.rec[o + 3] - 2 * PAD; let x0 = Math.ceil(x * k - .5), x1 = Math.ceil((x + w) * k - .5), y0 = Math.ceil(y * k - .5), y1 = Math.ceil((y + h) * k - .5);
      if (x1 <= x0) x1 = (x0 = Math.min(S - 1, (x + w / 2) * k | 0)) + 1; if (y1 <= y0) y1 = (y0 = Math.min(S - 1, (y + h / 2) * k | 0)) + 1; let R = 0, G = 0, B = 0;
      for (let j = y0; j < y1; j++) for (let p = (j * S + x0) * 4, e = (j * S + x1) * 4; p < e; p += 4) { R += DEC[d[p]]; G += DEC[d[p + 1]]; B += DEC[d[p + 2]]; }
      const q = sc[i] / ((x1 - x0) * (y1 - y0)); out[i * 3] = R * q; out[i * 3 + 1] = G * q; out[i * 3 + 2] = B * q;
      if ((b.beside ||= doorways(at)).has(i)) { const c = new Uint8Array((x1 - x0) * (y1 - y0) * 3); for (let j = y0, o = 0; j < y1; j++) for (let p = x0; p < x1; p++) { const e = (j * S + p) * 4; c[o++] = d[e]; c[o++] = d[e + 1]; c[o++] = d[e + 2]; } (b.cut ||= {})[l + i] = { x: x0, y: y0, w: x1 - x0, h: y1 - y0, S, c }; }
    }
  }
  /** charts of the walls around a doorway: their light is kept texel by texel for leafLight() */
  function doorways(at) {
    const out = new Set(); if (at[0] === '1') return out; const D = Object.values(world.doors).map(d => { const b = new THREE.Box3(); for (const m of d.meshes) b.union(m.geometry.boundingBox); return b.expandByScalar(1); });
    for (const m of world.meshes) { const g = m.userData, bb = m.geometry.boundingBox; if (String(g.atlas) !== at || g.dyn || !D.some(b => b.intersectsBox(bb))) continue; const C = chartsOf(m), P = m.geometry.attributes.position.array, I = m.geometry.index.array, t = new THREE.Box3();
      for (let i = 0; i < I.length; i += 3) { if (C[i / 3] < 0 || out.has(C[i / 3])) continue; t.makeEmpty(); for (let j = 0; j < 3; j++) { const v = I[i + j] * 3; t.min.x = Math.min(t.min.x, P[v]); t.max.x = Math.max(t.max.x, P[v]); t.min.y = Math.min(t.min.y, P[v + 1]); t.max.y = Math.max(t.max.y, P[v + 1]); t.min.z = Math.min(t.min.z, P[v + 2]); t.max.z = Math.max(t.max.z, P[v + 2]); } if (D.some(b => b.intersectsBox(t))) out.add(C[i / 3]); } }
    return out;
  }
  const albedo = name => { const m = J.mats[name], t = m?.tex && textures.mean[m.tex]; return m ? m.color.map((c, i) => c * (t ? t[i] : 1)) : [.5, .5, .5]; };
  const field = {};                                         // room -> layer -> {mean:[rgb] radiance, light:[rgb] what falls on the surfaces, E:[a,bx,by,bz] luminance of the irradiance, L:[[a,b..]x3] radiance}; field[room].area in square metres
  function measure() {
    const rooms = [...J.rooms.map(r => r.id), 'all'], acc = {}, zero = () => ({ e: new Float64Array(4), c: [0, 1, 2].map(() => new Float64Array(4)), s: [0, 0, 0], i: [0, 0, 0] });
    for (const r of rooms) { acc[r] = { w: 0, A: new Float64Array(16) }; for (const l of LAYERS) acc[r][l] = zero(); }
    for (const m of world.meshes) {
      const g = m.userData; if (!inAtlas(m) || g.dyn || g.flag === 2 || J.mats[g.mat].em) continue; const b = book(key(String(g.atlas))), C = chartsOf(m), q = acc[g.room], sum = new Map();
      const P = m.geometry.attributes.position.array, V = m.geometry.attributes.normal.array, I = m.geometry.index.array, al = albedo(g.mat);
      for (let i = 0; i < I.length; i += 3) {
        const a = I[i], c1 = I[i + 1], c2 = I[i + 2], ux = P[c1 * 3] - P[a * 3], uy = P[c1 * 3 + 1] - P[a * 3 + 1], uz = P[c1 * 3 + 2] - P[a * 3 + 2], vx = P[c2 * 3] - P[a * 3], vy = P[c2 * 3 + 1] - P[a * 3 + 1], vz = P[c2 * 3 + 2] - P[a * 3 + 2];
        const area = Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx) / 2, n = [1, V[a * 4] / 127, V[a * 4 + 1] / 127, V[a * 4 + 2] / 127], c = C[i / 3]; q.w += area; for (let j = 0; j < 4; j++) for (let k = 0; k < 4; k++) q.A[j * 4 + k] += area * n[j] * n[k];
        if (c < 0) continue; let s = sum.get(c); if (!s) sum.set(c, s = [0, 0, 0, 0]); for (let j = 0; j < 4; j++) s[j] += area * n[j];
      }
      for (const [c, s] of sum) for (const l of LAYERS) { const M = b.mean[l]; if (!M) continue; const E = [M[c * 3], M[c * 3 + 1], M[c * 3 + 2]], y = lum(E), t = q[l]; if (!y) continue; for (let j = 0; j < 4; j++) { t.e[j] += s[j] * y; for (let k = 0; k < 3; k++) t.c[k][j] += s[j] * E[k] * al[k]; } for (let k = 0; k < 3; k++) { t.s[k] += s[0] * E[k] * al[k]; t.i[k] += s[0] * E[k]; } }
    }
    const all = acc.all; for (const r of rooms) if (r !== 'all') { const q = acc[r]; all.w += q.w; for (let i = 0; i < 16; i++) all.A[i] += q.A[i]; for (const l of LAYERS) for (let j = 0; j < 4; j++) { all[l].e[j] += q[l].e[j]; for (let k = 0; k < 3; k++) { all[l].c[k][j] += q[l].c[k][j]; if (!j) { all[l].s[k] += q[l].s[k]; all[l].i[k] += q[l].i[k]; } } } }
    for (const r of rooms) { const q = acc[r]; field[r] = {}; Object.defineProperty(field[r], 'area', { value: q.w }); for (const l of LAYERS) field[r][l] = { mean: q[l].s.map(v => v / Math.max(q.w, 1e-6)), light: q[l].i.map(v => v / Math.max(q.w, 1e-6)), E: solve(q.A, q[l].e), L: q[l].c.map(c => solve(q.A, c)) }; }
  }
  function solve(A, b) {                                     // 4x4 symmetric, lightly damped
    const M = [0, 1, 2, 3].map(i => [...A.slice(i * 4, i * 4 + 4), b[i]]); for (let i = 1; i < 4; i++) M[i][i] += A[0] * .02 + 1e-9;
    for (let i = 0; i < 4; i++) { const p = M[i][i] || 1e-9; for (let j = i + 1; j < 4; j++) { const f = M[j][i] / p; for (let k = i; k < 5; k++) M[j][k] -= f * M[i][k]; } }
    const x = [0, 0, 0, 0]; for (let i = 3; i >= 0; i--) { let s = M[i][4]; for (let k = i + 1; k < 4; k++) s -= M[i][k] * x[k]; x[i] = s / (M[i][i] || 1e-9); }
    return x;
  }
  const roomU = {};                                         // uniforms per room, shared by all of its materials
  for (const r of [...J.rooms.map(r => r.id), 'all']) roomU[r] = { uAmb: { value: new THREE.Vector4(1, 0, 0, 0) }, uEnv0: { value: new THREE.Vector3() }, uEnv1: { value: new THREE.Matrix3() }, uRoomE: { value: 1 } };

  /** Light on the walls close beside a doorway, on the side of one room: rgb under the present weights. A leaf that has left the pose it was baked in takes it (reflections.js). Not from the probe: that sees the calm glow of the lamps, not their light. What the open leaf stood before in the bake does not count, it lay in its shadow */
  const beside = new Map();
  function leafLight(d, room, out) {
    const k = `${d.id}|${room}`; let f = beside.get(k);
    if (!f) {
      let area = 0; const cx = d.x ?? d.pivot[0], cz = d.z ?? d.pivot[1];
      for (const [reach, along] of [[.85, .5], [1.4, .5], [2.2, 2]]) {      // first the walls in the plane of the closed leaf, right beside it
        const all = []; area = 0;      // samples: [luminance under usual light, area, r, g, b of each layer]
        for (const m of world.meshes) {
          const g = m.userData, bb = m.geometry.boundingBox; if (g.room !== room || !inAtlas(m) || g.dyn || g.flag === 2 || J.mats[g.mat].em || J.mats[g.mat].special || bb.min.x > cx + reach || bb.max.x < cx - reach || bb.min.z > cz + reach || bb.max.z < cz - reach) continue;
          const b = book(key(String(g.atlas))), C = chartsOf(m), P = m.geometry.attributes.position.array, V = m.geometry.attributes.uv1.array, N = m.geometry.attributes.normal.array, I = m.geometry.index.array;
          for (let i = 0; i < I.length; i += 3) {
            const c = C[i / 3], v = [I[i], I[i + 1], I[i + 2]]; if (c < 0 || Math.abs(N[v[0] * 4 + 1]) > 40 || Math.abs(N[v[0] * 4] * (d.ux || 0) + N[v[0] * 4 + 2] * (d.uz || 0)) / 127 > along) continue;
            const A = [0, 1, 2].map(e => P[v[0] * 3 + e]), U = [0, 1, 2].map(e => P[v[1] * 3 + e] - A[e]), W = [0, 1, 2].map(e => P[v[2] * 3 + e] - A[e]), a = Math.hypot(U[1] * W[2] - U[2] * W[1], U[2] * W[0] - U[0] * W[2], U[0] * W[1] - U[1] * W[0]) / 2; if (a < .004) continue;
            const n = Math.min(32, Math.ceil(Math.max(Math.hypot(...U), Math.hypot(...W)) / .1));
            for (let p = 0; p < n; p++) for (let q = 0; q < n - p; q++) for (const h of p + q < n - 1 ? [1 / 3, 2 / 3] : [1 / 3]) {
              const s = (p + h) / n, t = (q + h) / n, x = A[0] + U[0] * s + W[0] * t, y = A[1] + U[1] * s + W[1] * t, z = A[2] + U[2] * s + W[2] * t; if (y < .3 || y > 2.1 || Math.hypot(x - cx, z - cz) > reach || Math.abs(d.rest) > 1 && d.gap?.(d.rest, x, z) < .4) continue; const o = [0, a / n / n]; area += o[1];
              for (const l of LAYERS) { const M = b.mean[l], T = b.cut?.[l + c]; let v3 = [0, 0, 0];
                if (T) { const u = [0, 1].map(e => (V[v[0] * 2 + e] * (1 - s - t) + V[v[1] * 2 + e] * s + V[v[2] * 2 + e] * t) / 65535 * T.S), at = (clamp(Math.floor(u[1]) - T.y, 0, T.h - 1) * T.w + clamp(Math.floor(u[0]) - T.x, 0, T.w - 1)) * 3; v3 = [0, 1, 2].map(e => DEC[T.c[at + e]] * b.scale[l][c]); } else if (M) v3 = [M[c * 3], M[c * 3 + 1], M[c * 3 + 2]];
                o[0] += lum(v3) * (l === 'sky' ? 1 : l === 'am' || l === 'pm' ? .05 : .4); o.push(...v3); }
              all.push(o);
            }
          }
        }
        // hidden wall behind furniture and frames is nearly black, wall right beside a lamp far too bright: only what is lit counts, and of that not the brightest fifth
        all.sort((a, b) => a[0] - b[0]); f = Object.fromEntries(LAYERS.map(l => [l, [0, 0, 0]])); let past = 0, got = 0, lit = 0; const top = all.find(o => (past += o[1]) >= area * .9)?.[0] || 0, seen = all.filter(o => o[0] > top * .2); for (const o of seen) lit += o[1]; past = 0;
        for (const o of seen) { past += o[1]; if (past > lit * .8 && got) break; got += o[1]; LAYERS.forEach((l, i) => { for (let e = 0; e < 3; e++) f[l][e] += o[1] * o[2 + i * 3 + e]; }); } for (const l of LAYERS) f[l] = f[l].map(v => v / Math.max(got, 1e-6)); area = lit;
        if (area > .25) break;
      }
      if (area < .05) for (const l of LAYERS) f[l] = field[room]?.[l].light || [0, 0, 0]; beside.set(k, f);
    }
    const S = weightsOf(room), o = [0, 0, 0]; for (const l of LAYERS) for (let e = 0; e < 3; e++) o[e] += f[l][e] * S[l][e]; return out.set(...o);
  }

  /* ---- What a closed leaf covers (rebates, the edge of the frame, the threshold) or an open one hides (the wall behind it) is black in the bake, and somebody who opens or closes that door sees it. There the light on the walls beside the doorway is the least there is, on either side of the closed leaf's plane that of its room ---- */
  const covers = []; for (const d of Object.values(world.doors)) {
    if (d.meshes.some(m => J.mats[m.userData.mat].special === 'glass')) continue; const b = new THREE.Box3(), v = new THREE.Vector3();
    for (const m of d.meshes) { const p = m.geometry.attributes.position.array; for (let i = 0; i < p.length; i += 3) if (p[i + 1] < .8 || p[i + 1] > 1.3) b.expandByPoint(v.set(p[i], p[i + 1], p[i + 2])); }
    const c = b.getCenter(new THREE.Vector3()), h = b.getSize(new THREE.Vector3()).multiplyScalar(.5), a = d.rest * Math.PI / 180, dx = c.x - d.pivot[0], dz = c.z - d.pivot[1];      // the leaf in the pose it was baked in: middle, half size, direction
    const x = h.x > h.z, side = k => ctx.roomAt(c.x + (x ? 0 : k), c.z + (x ? k : 0)); covers.push({ door: d, was: -1, rooms: [side(.35), side(-.35)], light: [new THREE.Vector3(), new THREE.Vector3()], plane: x ? new THREE.Vector3(0, 1, c.z) : new THREE.Vector3(1, 0, c.x), at: new THREE.Vector4(d.pivot[0] + dx * Math.cos(a) - dz * Math.sin(a), c.y, d.pivot[1] + dx * Math.sin(a) + dz * Math.cos(a), a), half: new THREE.Vector4(h.x, h.y, h.z, Math.abs(d.rest) > 1 ? .5 : .05) });
  }
  const HIDE = 4, none4 = new THREE.Vector4(0, -9, 0, 0), none3 = new THREE.Vector3();
  /** uniforms for the surfaces of one material and room that lie so close to a leaf's baked pose; null = none do */
  function covered(g) {
    const t = new THREE.Box3(), v = new THREE.Vector3(), on = covers.filter(c => { const cs = Math.cos(c.at.w), sn = Math.sin(c.at.w), r = c.half.w; return world.meshes.some(m => { const q = m.userData; if (q.mat !== g.mat || q.room !== g.room || q.atlas !== g.atlas || q.dyn || q.flag === 2) return false; const P = m.geometry.attributes.position.array, I = m.geometry.index.array;
      for (let i = 0; i < I.length; i += 3) { t.makeEmpty(); for (let k = 0; k < 3; k++) { const o = I[i + k] * 3, dx = P[o] - c.at.x, dz = P[o + 2] - c.at.z; t.expandByPoint(v.set(dx * cs + dz * sn, P[o + 1] - c.at.y, dz * cs - dx * sn)); } if (t.min.x < c.half.x + r && t.max.x > -c.half.x - r && t.min.y < c.half.y + r && t.max.y > -c.half.y - r && t.min.z < c.half.z + r && t.max.z > -c.half.z - r) return true; } return false; }); }).slice(0, HIDE);
    if (!on.length) return null; const four = f => Array.from({ length: HIDE }, (_, i) => on[i] ? f(on[i]) : null);
    return { uHidA: { value: four(c => c.at).map(v => v || none4) }, uHidB: { value: four(c => c.half).map(v => v || none4) }, uHidP: { value: four(c => c.plane).map(v => v || none3) }, uHidL: { value: four(c => c.light[0]).map(v => v || none3) }, uHidM: { value: four(c => c.light[1]).map(v => v || none3) } };
  }
  /** how far a leaf is from the pose its light was baked in: 0 = there, 1 = somewhere else */
  const moved = d => smooth(.1, 1, Math.max(Math.abs(d.angle - d.rest) / 45, d.off ? Math.hypot(...d.off) / 40 : 0));
  function uncover() { for (const c of covers) { const m = moved(c.door), k = m ? m + version * 2 : 0; if (k === c.was) continue; c.was = k; c.light.forEach((v, i) => m && c.rooms[i] ? leafLight(c.door, c.rooms[i], v).multiplyScalar(m * .8) : v.set(0, 0, 0)); } }

  /* ---- weights ---- */
  const zero = () => Object.fromEntries(LAYERS.map(l => [l, [0, 0, 0]]));
  let W = zero(), D = W, raw = null, dirty = true, stale = true, since = 0, job = 0, busy = false, version = 0;      // W: daylight rooms, D: rooms without a window
  const v3 = v => typeof v === 'number' ? [v, v, v] : v || [0, 0, 0], weightsOf = room => dark[room] ? D : W;
  /** Rooms without a window have their daylight from the one door that stands open in the bake: while somebody has it closed they get none, and the evening sun is gone from their floor. Views show the light of their render */
  let day = 1; const daytime = () => ctx.cam?.view || !gates.length ? 1 : Math.max(...gates.map(g => smooth(3, 45, Math.abs(g.door.angle))));
  function weigh() {
    const s = ctx.state, d = raw || { ...daylight(s.time), spots: s.spots, acc: s.lamps };
    W = Object.fromEntries(LAYERS.map(l => [l, v3(d[l])])); day = daytime(); const in_ = Object.fromEntries(['sky', 'am', 'pm'].map(l => [l, W[l].map(v => v * day)])); if (raw) D = { ...W, ...in_ }; else { const on = smooth(0, .04, Math.max(s.spots, s.lamps)); D = { ...W, ...in_, spots: v3(Math.max(s.spots, DARK.spots * on, DARK.glimmer)), acc: v3(Math.max(s.lamps, DARK.acc * on, DARK.glimmer)) }; }
    version++; seen.clear(); refreshRooms(); ctx.call('light', api);
  }
  function refreshRooms() {
    for (const r in roomU) {
      if (!field[r]) continue;
      const u = roomU[r], e = [0, 0, 0, 0], c = [0, 1, 2].map(() => [0, 0, 0, 0]), S = weightsOf(r);
      for (const l of LAYERS) { const f = field[r][l], w = S[l], y = lum(w); for (let j = 0; j < 4; j++) { e[j] += f.E[j] * y; for (let k = 0; k < 3; k++) c[k][j] += f.L[k][j] * w[k]; } }
      const a = Math.max(e[0], 1e-5); u.uAmb.value.set(e[1] / a, e[2] / a, e[3] / a, 0); u.uRoomE.value = a;
      u.uEnv0.value.set(c[0][0], c[1][0], c[2][0]); u.uEnv1.value.set(-c[0][1], -c[0][2], -c[0][3], -c[1][1], -c[1][2], -c[1][3], -c[2][1], -c[2][2], -c[2][3]);
    }
  }

  /* ---- the eye: every room is shown at a pleasant level for its usual light (daylight of the hour + USUAL lamps); what the sliders add or take away is followed only in part, so it stays visible ---- */
  // Fitted to the exposures and white points of the design views (views/*.json) with the bake of 26 December, then by eye on contact sheets (web/dev/mood.mjs).
  const EYE = { key: .95, full: .95, night: .4, sun: .4, open: .35, min: -.6, max: 7,        // night: stops darker than by day | sun: patches of sunlight are small and bright, the eye does not close for them | open: the terrace is shown a little brighter, like outdoors
      part: .62, far: 2, most: .88,                       // how much of a change of the sliders is followed; beyond `far` stops of darkness more of it, so that a room without lamps stays readable at night
      keep: { day: .42, sun: .34, lamp: .44, blue: .8 },     // how much of the light's own colour stays after white balance: bounced daylight, evening sun, lamps, moonlight
      film: 5350, trust: .6 },                                // the design views were all taken near this white point, whatever the room: it counts for that much, less on the terrace and where the light has a strong colour (bathroom)
    USUAL = { day: { spots: .2, acc: .5 }, night: { spots: .6, acc: .7 } };
  const seen = new Map();                                   // one result per room until the light changes
  function level(room, of) {                                 // mean radiance L; colour of the light on the surfaces C = [r,g,b] and how much of it comes from day, low sun, lamps
    let L = 0, area = 0; const C = [0, 0, 0], part = { day: 0, sun: 0, lamp: 0 };
    for (const r of field[room] && room !== 'all' ? [room] : J.rooms.map(r => r.id)) { const f = field[r], S = of(r), a = f.area; area += a; for (const l of LAYERS) { const k = a * (l === 'am' || l === 'pm' ? EYE.sun : 1), c = f[l].light.map((v, i) => v * S[l][i] * k); L += lum(f[l].mean.map((v, i) => v * S[l][i])) * k; for (let i = 0; i < 3; i++) C[i] += c[i]; part[l === 'pm' ? 'sun' : l === 'spots' || l === 'acc' ? 'lamp' : 'day'] += lum(c); } }
    const all = Math.max(part.day + part.sun + part.lamp, 1e-9); for (const k in part) part[k] /= all; return { L: Math.max(L / Math.max(area, 1e-6), 1e-5), C, part };
  }
  /** white point in kelvin that leaves `keep` of a colour cast (red over blue, in stops) */
  function balance(C, keep) {
    const x = Math.log2(Math.max(C[0], 1e-9) / Math.max(C[2], 1e-9)), m = new THREE.Matrix3(), e = m.elements, left = mired => { whiteBalance(1e6 / mired, m); return Math.log2(Math.max(e[0] * C[0] + e[3] * C[1] + e[6] * C[2], 1e-9) / Math.max(e[2] * C[0] + e[5] * C[1] + e[8] * C[2], 1e-9)); };
    let a = 105, b = 245; for (let i = 0; i < 14; i++) { const k = (a + b) / 2; if (left(k) > x * keep(x)) a = k; else b = k; } return 2e6 / (a + b);
  }
  /** {ev, wb, L, warm} for a room ('all' = the whole flat) under the present light */
  function eye(room) {
    if (raw && raw.ev !== undefined) return { ev: raw.ev, wb: raw.wb || 6500 }; if (seen.has(room)) return seen.get(room);
    const night = 1 - smooth(.02, .3, lum(W.sky) + lum(W.pm)), use = k => v3(mix(USUAL.day[k], USUAL.night[k], night)), U = { ...W, spots: use('spots'), acc: use('acc') }, V = { ...W, spots: v3(DARK.spots), acc: v3(DARK.acc) };
    const now = level(room, weightsOf), L0 = level(room, r => dark[r] ? V : U).L, d = Math.log2(now.L / L0), follow = EYE.part * Math.max(d, -EYE.far) + (dark[room] && Math.max(ctx.state.spots, ctx.state.lamps) < .005 ? .2 : EYE.most) * Math.min(0, d + EYE.far), k = EYE.keep, p = now.part;
    const o = { ev: clamp(EYE.key - EYE.full * Math.log2(L0 / .1) - follow - (dark[room] ? 0 : EYE.night * night) + (room === 'terr' ? EYE.open : 0), EYE.min, EYE.max), wb: 1e6 / mix(1e6 / balance(now.C, x => x < 0 ? k.blue : k.day * p.day + k.sun * p.sun + k.lamp * p.lamp), 1e6 / EYE.film, EYE.trust * (1 - .7 * p.sun) * (room === 'terr' ? .4 : 1 - smooth(1.1, 1.7, Math.log2(now.C[0] / Math.max(now.C[2], 1e-9))))), L: now.L, warm: p.lamp };
    seen.set(room, o); return o;
  }

  /* ---- blending ---- */
  const none = new THREE.DataTexture(new Uint8Array([0, 0, 0, 255]), 1, 1); none.needsUpdate = true;
  function clear(rt, view) { pass(renderer, black, rt, view); }
  function weights(m, rt, view) { const u = m.uniforms; LAYERS.forEach((l, i) => u.uW.value[i].set(...W[l])); u.uD.value[0].set(...D.spots); u.uD.value[1].set(...D.acc); u.uDay.value = day; u.uPx.value.setScalar(1 / (view ? view[2] : rt.width)); return u; }
  const lit = (at, l) => has(at, l) && book(at).top[l] * Math.max(...W[l], ...D[l]) > 1e-4, there = (at, l) => whole || live.has(`${at}_${l}`);
  const todo = new Set();                                    // atlases that show their small maps and wait for refine()
  function blendLive(which = ATL) {
    const view = liveSize < fullSize ? [0, 0, liveSize, liveSize] : null, k = liveSize / fullSize;
    for (const a of which) { const at = key(a), u = weights(quick, rts[a], view); clear(rts[a], view); LAYERS.forEach((l, i) => { u['t' + i].value = lit(at, l) && live.get(`${at}_${l}`) || none; }); pass(renderer, quick, rts[a], view, quads(at)); U[a].k.value.x = k; U[a].k.value.w = view ? 1 : 0; }
    if (liveSize < fullSize) for (const a of which) todo.add(a); stale = todo.size > 0;
  }
  // without a connection the picture keeps the light it has, counts as finished, and the fine light is asked for again after growing pauses
  const PAUSE = [2, 5, 15, 60]; let fails = 0, again = 0; addEventListener('online', () => { again = 0; });
  /** At rest: decode the full-size layers one by one, add them into the spare target, swap. Never more than one upload per frame. */
  async function refine() {
    const order = [...todo].filter(a => whole || inner && a !== '2').sort((a, b) => (b === ctx.homeAtlas()) - (a === ctx.homeAtlas())); if (!order.length) return;      // atlas 2 waits for rest()
    const me = ++job, v = version, ok = () => me === job && v === version && !ctx.lost; busy = true;
    try {
      spare ||= make(); scratch ||= texOf(null);
      for (const a of order) {
        const at = key(a); let first = true;
        for (const l of LAYERS) {
          if (!lit(at, l) || !there(at, l)) continue;
          const im = await assets.bitmap(`lm/${at}_${l}_${fullTag}.webp`, fullSize); await ctx.nextFrame();
          if (!ok()) { im.close(); return; }
          if (first) { clear(spare); first = false; }
          scratch.image = im; scratch.needsUpdate = true; renderer.initTexture(scratch); im.close(); const u = weights(exact, spare); u.tL.value = scratch; u.uI.value = LAYERS.indexOf(l); u.uSoft.value = 6; pass(renderer, exact, spare, null, quads(at));
        }
        if (first) clear(spare);
        if (!ok()) return;
        [rts[a], spare] = [spare, rts[a]]; U[a].map.value = rts[a].texture; U[a].k.value.x = 1; U[a].k.value.w = 0; todo.delete(a); ctx.invalidate('light');
      }
      stale = todo.size > 0; if (scratch) scratch.dispose(); scratch = null;
      if (quality.tier === 'low') { spare.dispose(); spare = null; }
    } finally { if (me === job) busy = false; }
  }

  const api = {
    U, roomU, field, eye, EYE, USUAL, sizes: { full: fullSize, live: liveSize, fullTag },
    get weights() { return W; }, /** 0 = daylight, 1 = night */ get night() { return 1 - smooth(.02, .3, lum(W.sky) + lum(W.pm)); }, /** the lamps of rooms without a window are not those of the sliders */ weightsOf, leafLight, moved, covered, dark, gates, book, get raw() { return raw; }, rts, get settled() { return !dirty && !busy && (!stale || performance.now() < again); }, tidy,
    async load() { file = await assets.gunzip(J.lm.rects.file, true, 2e5); const now = a => LAYERS.filter(l => !LATER[a[0]].includes(l)); await loadLive('0', true, now('0')); await Promise.all([key('1'), '2'].map(a => loadLive(a, true, now(a)))); },
    /** the layers load() has left out, asked for again until they are there: first the lamps of the rooms without a window, which are dark without them (then, or after 4 s, `lamps` is called and the large files may follow), then the others */
    async rest(lamps = () => {}) {
      const wait = i => new Promise(r => { const t = setTimeout(r, [3, 8, 20, 60][Math.min(i, 3)] * 1000); addEventListener('online', () => { clearTimeout(t); r(); }, { once: true }); });
      const fetchAll = async jobs => { for (let i = 0; ; i++) try { return await Promise.all(jobs().map(([a, l]) => loadLive(a, false, l))); } catch (e) { console.warn('light', e?.message || e); await wait(i); } };
      const show = () => { measure(); beside.clear(); seen.clear(); for (const b of Object.values(books)) { b.geo?.dispose(); b.geo = null; } job++; busy = false; if (whole && lum(W.pm) > 1e-4) api.changed(); else { weigh(); blendLive(['2']); since = 0; ctx.invalidate('light'); } ctx.reflections?.refresh(); };
      const go = () => { inner = true; lamps(); }; setTimeout(go, 4000); await fetchAll(() => [['2', ['spots', 'acc']]]); show(); go(); await fetchAll(() => ['2', '0', key('1')].map(a => [a, LAYERS])); whole = true; show();
    },
    /** false until rest() is done */ get whole() { return whole; },
    /** after textures are in: measure the rooms, first blend */
    start() { measure(); sortRooms(); weigh(); blendLive(); dirty = false; since = 0; },
    /** exact layer weights and exposure instead of the sliders: {sky,am,pm,spots,acc (number or rgb), ev, wb} or null */
    override(o) { if (JSON.stringify(o) === JSON.stringify(raw)) return; raw = o; seen.clear(); api.changed(); },
    changed() { dirty = true; },
    /** fetch and decode the kitchen's light for a dining variant; afterwards dining() may switch to it */
    prepare: d => loadLive('1' + d),
    /** ctx.dining has changed */
    dining() { const other = '1' + (ctx.dining === 'A' ? 'B' : 'A') + '_'; for (const [k, t] of live) if (k.startsWith(other)) { t.dispose(); live.delete(k); } books[other.slice(0, 2)]?.geo?.dispose(); if (books[other.slice(0, 2)]) books[other.slice(0, 2)].geo = null; measure(); beside.clear(); seen.clear(); api.changed(); },
    /** only fetch the files, so that the switch is quick later */
    preload: d => Promise.all(LAYERS.filter(l => has('1' + d, l)).map(l => assets.blob(`lm/1${d}_${l}_l.webp`))),
    /** once per frame. true while the light is changing */
    update(dt) {
      if (Math.abs(daytime() - day) > .015 && lum(W.sky) + lum(W.pm) + lum(W.am) > .001) dirty = true; uncover();
      if (dirty) { weigh(); job++; busy = false; blendLive(); dirty = false; since = 0; return true; }
      since += dt; if (stale && !busy && since > (ctx.busy() ? 1 : .18)) { if (performance.now() >= again) refine().then(() => { fails = 0; }, e => { again = performance.now() + PAUSE[Math.min(fails, PAUSE.length - 1)] * 1000; if (!fails++) console.warn('light refinement', e.message || e); }); }
      return false;
    },
    /** pictures of materials have arrived after the start: their mean colour is known now */
    textures() { measure(); seen.clear(); api.changed(); },
    dayOf: daylight,
    /** new GPU context: decode everything again */
    async restore() { epoch++; loading.clear(); live.clear(); job++; busy = false; again = fails = 0; spare = scratch = null; await Promise.all(ATL.map(a => loadLive(key(a)))); api.changed(); }
  };
  return api;
}
