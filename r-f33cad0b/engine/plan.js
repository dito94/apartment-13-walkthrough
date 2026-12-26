// Floor plan: the flat as a model on a table, cut at breast height like an architect's plan, seen at an angle (dollhouse) or straight from above (2D).
// Interface (used by engine.js, see README.md):
//   enter() / leave()      the mode starts / ends. The camera flies up from the person and back down to the person; leave() returns at once and the flight goes on in update()
//   topDown(b), zoom(d)    from the interface; insets() when ctx.insets {top,right,bottom,left} changed (CSS pixels covered by panels)
//   update(dt) -> bool     true while anything moves; places ctx.cam while the mode is on or a flight runs
//   show(mesh.userData)    -> true/false/undefined: visibility of a group in plan mode (ceilings off, outer shell and flag 2 on, 'cap' replaced by the section below)
//   light(), dining(), resize(), restore(), mode()   notifications from the engine
// It registers its controller in ctx.modes.plan (see input.js for the calls).
//
// How it works
// - The cut: ctx.cam.level hides everything above a height, in hardware, for every material. The cut faces of walls, cabinets, doors and frames are found on the GPU:
//   the whole flat is drawn once from above into a small picture that counts faces looking up minus faces looking down above the cut. Where the count is positive the cut
//   goes through something solid. So any height works, open doors, windows and the dining variant come out right, and nothing has to be exported for it.
// - Background, shell, cut faces, name plates and marker have fixed screen colours: they are divided by the exposure and taken backwards through the tone table.
// - Rooms are exposed one by one (uAmb.w in materials.js), otherwise a sunny terrace burns out while the bathroom stays black.
import * as THREE from 'three';
import { pass, passMaterial, target } from './gpu.js';

const RAD = Math.PI / 180, clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v)), mix = (a, b, t) => a + (b - a) * t, step = (a, b, x) => { const t = clamp((x - a) / (b - a)); return t * t * (3 - 2 * t); }, soft = t => t * t * t * (t * (6 * t - 15) + 10), turn = d => ((d + 180) % 360 + 360) % 360 - 180;
const CUT = 1.18;                                             // height of the cut in metres: above worktops, sills, tables and beds, below hanging cabinets and the globes over the table
const WIDE = .3, LONG = .06;                                  // half height of the lens (tangent): dollhouse, straight down (almost parallel)
const NEAREST = 1.5;                                          // closest zoom: metres from the middle to the upper edge of the picture
const TILT = [24, 84], ANGLE = 57;                            // degrees above the horizon: limits, start
const LAYER = 5;                                              // only the main camera sees this module's own things: they do not belong in mirrors and probes
const EVEN = .55, GAIN = .55;                                 // how far rooms are brought to the same brightness, 0..1; stops brighter than the eye would see the flat
/** screen colours, day and night */
const INK = { back: ['#d6cfc5', '#4a433c'], edge: ['#b3a99c', '#282420'], wall: ['#352e28', '#15120f'], solid: ['#5b4b3d', '#2c241d'], lit: ['#e3dcd1', '#6b6157'], dim: ['#a59a8d', '#3b352f'], under: ['#3b2d22', '#1d1611'], plate: ['#f7f5f2', '#f1ede7'], text: ['#2b2520', '#2b2520'], here: ['#a94a2a', '#c25a35'] };

export function createPlan(ctx) {
  const { J, cam, renderer, world, quality, light } = ctx, U = ctx.post.U;

  /* ---- the building ---- */
  const caps = world.meshes.filter(m => m.userData.mat === 'cap'), shells = world.meshes.filter(m => m.userData.mat === 'shell'), box = new THREE.Box3();
  for (const m of caps.length ? caps : world.meshes) box.union(m.geometry.boundingBox);
  const TOP = box.max.y, HIGH = TOP - .03, size = box.getSize(new THREE.Vector3()), mid = box.getCenter(new THREE.Vector3());
  const corners = []; { const seen = new Set(); for (const m of caps) { const P = m.geometry.attributes.position.array; for (let i = 0; i < P.length; i += 3) { const k = P[i].toFixed(1) + P[i + 2].toFixed(1); if (!seen.has(k)) { seen.add(k); corners.push([P[i], P[i + 2]]); } } } }
  if (!corners.length) corners.push([box.min.x, box.min.z], [box.max.x, box.min.z], [box.min.x, box.max.z], [box.max.x, box.max.z]);
  const rooms = J.rooms.map(r => ({ id: r.id, name: r.name, poly: r.poly.map(([x, y]) => [(x + J.map.x) / 100, (y + J.map.y) / 100]), lift: 0, want: 0 }));
  for (const r of rooms) r.at = roomiest(r.poly);

  /** the point of an outline with the most space around it, a little more for width: names are wide */
  function roomiest(p) {
    const xs = p.map(q => q[0]), zs = p.map(q => q[1]), x0 = Math.min(...xs), x1 = Math.max(...xs), z0 = Math.min(...zs), z1 = Math.max(...zs); let best = [(x0 + x1) / 2, (z0 + z1) / 2], bd = -1;
    for (let i = 1; i < 24; i++) for (let j = 1; j < 24; j++) {
      const x = mix(x0, x1, i / 24), z = mix(z0, z1, j / 24); let inside = false, d = 9;
      for (let a = 0, b = p.length - 1; a < p.length; b = a++) { const [ax, az] = p[a], [bx, bz] = p[b]; if ((az > z) !== (bz > z) && x < (bx - ax) * (z - az) / (bz - az) + ax) inside = !inside; const t = clamp(((x - ax) * (bx - ax) + (z - az) * (bz - az)) / ((bx - ax) ** 2 + (bz - az) ** 2 || 1)); d = Math.min(d, Math.hypot((ax + (bx - ax) * t - x) * .7, az + (bz - az) * t - z)); }
      d -= Math.hypot(x - (x0 + x1) / 2, z - (z0 + z1) / 2) * .12; if (inside && d > bd) { bd = d; best = [x, z]; }
    }
    return best;
  }

  /* ---- fixed screen colours: the tone table backwards ---- */
  const table = (() => { const { n, lo, hi, data } = ctx.lut, a = new Uint16Array(data), f = i => THREE.DataUtils.fromHalfFloat(a[i]);
    const read = s => { const p = s.map(v => clamp(v) * (n - 1)), i = p.map(v => Math.min(n - 2, Math.floor(v))), g = p.map((v, k) => v - i[k]), o = [0, 0, 0]; for (let c = 0; c < 8; c++) { const b = [c & 1, c >> 1 & 1, c >> 2], w = b.reduce((s, v, k) => s * (v ? g[k] : 1 - g[k]), 1); if (w) { const at = ((i[2] + b[2]) * n * n + (i[1] + b[1]) * n + i[0] + b[0]) * 4; for (let k = 0; k < 3; k++) o[k] += w * f(at + k); } } return o; };
    return hex => { const want = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255); let s = [.6, .6, .6]; for (let i = 0; i < 90; i++) { const o = read(s); s = s.map((v, k) => clamp(v + (want[k] - o[k]) * .22)); } return new THREE.Vector3(...s.map(v => 2 ** (lo + v * (hi - lo)))); }; })();
  const ink = Object.fromEntries(Object.entries(INK).map(([k, v]) => { const [day, night] = v.map(table); return [k, { day, night, u: { value: day.clone() } }]; }));
  let day = 1;
  function dusk() { const w = light.weights, y = c => .2126 * c[0] + .7152 * c[1] + .0722 * c[2], d = day = clamp((Math.sqrt(Math.max(0, y(w.sky))) + .15 * y(w.pm) - .2) / .8); for (const c of Object.values(ink)) for (const a of 'xyz') c.u.value[a] = Math.exp(mix(Math.log(c.night[a]), Math.log(c.day[a]), d)); }

  /* ---- what is drawn besides the flat ---- */
  const HEAD = `precision highp float; precision highp sampler2D; uniform mat3 uWb; uniform float uExp;\n`, VS = `uniform mat4 viewMatrix, projectionMatrix; in vec3 position;\n`, SHOWN = `vec3 shown(vec3 c){ return max(inverse(uWb)*c, 0.)/uExp; }\n`;
  const base = { uWb: U.uWb, uExp: U.uExp }, group = new THREE.Group(); group.name = 'plan'; group.visible = false; group.matrixWorldAutoUpdate = false;
  const inks = (...n) => Object.fromEntries(n.map(k => ['c_' + k, ink[k].u]));
  /** in the vertex shader each colour is taken back through exposure and white balance once: v_<name> */
  function own(names, vertex, fragment, uniforms = {}, opt = {}) {
    const u = names.map(n => `uniform vec3 c_${n}; flat out vec3 v_${n};`).join('\n'), i = names.map(n => `flat in vec3 v_${n};`).join('\n'), set = names.map(n => `v_${n} = shown(c_${n});`).join(' ');
    return new THREE.RawShaderMaterial({ glslVersion: THREE.GLSL3, uniforms: { ...base, ...inks(...names), ...uniforms }, vertexShader: HEAD + VS + SHOWN + u + '\n' + vertex.replace('main(){', `main(){ ${set} `), fragmentShader: 'precision highp float; precision highp sampler2D; layout(location=0) out vec4 o;\n' + i + '\n' + fragment, ...opt });
  }
  function add(geo, material, order) { const m = new THREE.Mesh(geo, material); m.frustumCulled = false; m.matrixAutoUpdate = false; m.renderOrder = order; m.layers.set(LAYER); group.add(m); return m; }
  const level = (x0, x1, z0, z1) => { const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(new Float32Array([x0, 0, z0, x0, 0, z1, x1, 0, z1, x1, 0, z0]), 3)); g.setIndex([0, 1, 2, 0, 2, 3]); return g; };
  const quad = new THREE.BufferGeometry(); quad.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0]), 3)); quad.setIndex([0, 1, 2, 0, 2, 3]);
  const BLEND = { transparent: true, depthWrite: false }, FREE = { ...BLEND, depthTest: false };

  // the table: a calm pool of light behind the model
  const uPool = { value: new THREE.Vector4(0, 0, 1, 1) };
  add(quad, own(['back', 'edge'], 'out vec2 vP; void main(){ vP = position.xy; gl_Position = vec4(position.xy, 1., 1.); }', 'in vec2 vP; uniform vec4 uPool; void main(){ float d = length((vP - uPool.xy)*uPool.zw); o = vec4(mix(v_back, v_edge, smoothstep(.15, 1.5, d)), 1.); }', { uPool }, { depthTest: false, depthWrite: false }), -10);

  // soft shadow of the building on the table: a tight one where it stands and a wide one
  const SH = 3, RES = 16, tShadow = shadow();
  function shadow() {
    const w = Math.ceil((size.x + 2 * SH) * RES), h = Math.ceil((size.z + 2 * SH) * RES), c = document.createElement('canvas'); c.width = w; c.height = h; const x = c.getContext('2d', { willReadFrequently: true }); x.fillStyle = '#000'; x.fillRect(0, 0, w, h); x.fillStyle = x.strokeStyle = '#fff'; x.lineWidth = 2;
    const poly = p => { x.beginPath(); p.forEach(([a, b], i) => x[i ? 'lineTo' : 'moveTo']((a - box.min.x + SH) * RES, (b - box.min.z + SH) * RES)); x.closePath(); x.fill(); x.stroke(); };
    for (const m of caps) { const P = m.geometry.attributes.position.array, I = m.geometry.index.array; for (let i = 0; i < I.length; i += 3) poly([I[i], I[i + 1], I[i + 2]].map(v => [P[v * 3], P[v * 3 + 2]])); } for (const r of rooms) poly(r.poly);
    const px = x.getImageData(0, 0, w, h).data, src = new Float32Array(w * h).map((_, i) => px[i * 4] / 255);
    const blur = (a, r) => { const t = new Float32Array(a.length), n = 2 * r + 1; for (let k = 0; k < 3; k++) { for (let j = 0; j < h; j++) { let s = 0; for (let i = -r; i <= r; i++) s += a[j * w + clamp(i, 0, w - 1)]; for (let i = 0; i < w; i++) { t[j * w + i] = s / n; s += a[j * w + Math.min(w - 1, i + r + 1)] - a[j * w + Math.max(0, i - r)]; } } for (let i = 0; i < w; i++) { let s = 0; for (let j = -r; j <= r; j++) s += t[clamp(j, 0, h - 1) * w + i]; for (let j = 0; j < h; j++) { a[j * w + i] = s / n; s += t[Math.min(h - 1, j + r + 1) * w + i] - t[Math.max(0, j - r) * w + i]; } } } return a; };
    const near = blur(src.slice(), 2), far = blur(src.slice(), 13), d = new Uint8Array(w * h * 4); for (let i = 0; i < w * h; i++) { d[i * 4] = near[i] * 255; d[i * 4 + 1] = far[i] * 255; d[i * 4 + 3] = 255; }
    const t = new THREE.DataTexture(d, w, h); t.minFilter = t.magFilter = THREE.LinearFilter; t.needsUpdate = true; return t;
  }
  add(level(box.min.x - SH, box.max.x + SH, box.min.z - SH, box.max.z + SH), own([], 'uniform vec4 uBox; out vec2 vT; void main(){ vT = (position.xz - uBox.xy)*uBox.zw; gl_Position = projectionMatrix*(viewMatrix*vec4(position.x, -.012, position.z, 1.)); }',
    'in vec2 vT; uniform sampler2D t; void main(){ vec2 a = texture(t, vT).rg, b = texture(t, vT - vec2(.012, .02)).rg; o = vec4(0., 0., 0., min(.42*a.r + .34*b.g, .7)); }', { t: { value: tShadow }, uBox: { value: new THREE.Vector4(box.min.x - SH, box.min.z - SH, 1 / (size.x + 2 * SH), 1 / (size.z + 2 * SH)) } }, BLEND), -9);

  // under the walls: where a doorway has no floor of its own, this shows instead of the table
  for (const m of caps) add(m.geometry, own(['under'], 'void main(){ gl_Position = projectionMatrix*(viewMatrix*vec4(position.x, -.006, position.z, 1.)); }', 'void main(){ o = vec4(v_under, 1.); }'), -8);

  // outer faces of the building, with holes where the windows are
  const panes = world.windows.slice(0, 12), uPane = { value: panes.flatMap(w => [new THREE.Vector4(...w.center.toArray(), w.w / 2), new THREE.Vector4(w.out.x, w.out.z, w.h / 2, 0)]) };
  const shell = new THREE.RawShaderMaterial({
    glslVersion: THREE.GLSL3, uniforms: { ...base, ...inks('lit', 'dim'), uPane },
    vertexShader: HEAD + VS + SHOWN + 'in vec3 normal; uniform vec3 c_lit, c_dim; out vec3 vP; out vec3 vC; void main(){ vP = position; float s = .5 + .5*dot(normalize(normal), normalize(vec3(-.55, .1, .83))); vC = mix(shown(c_dim), shown(c_lit), s*s); gl_Position = projectionMatrix*(viewMatrix*vec4(position, 1.)); }',
    fragmentShader: `precision highp float; in vec3 vP; in vec3 vC; layout(location=0) out vec4 o; ${panes.length ? `uniform vec4 uPane[${panes.length * 2}];` : ''}
      void main(){ ${panes.length ? `for (int i = 0; i < ${panes.length}; i++) { vec4 a = uPane[i*2], b = uPane[i*2+1]; vec3 d = vP - a.xyz; if (abs(dot(d.xz, b.xy)) < .5 && abs(dot(d.xz, vec2(-b.y, b.x))) < a.w && abs(d.y) < b.z) discard; }` : ''} o = vec4(vC*(.72 + .28*smoothstep(0., .5, vP.y)), 1.); }`
  });

  /* ---- the cut faces ---- */
  const M = .1, cell = quality.tier === 'low' ? 60 : 100, mw = Math.min(2048, Math.ceil((size.x + 2 * M) * cell)), mh = Math.min(2048, Math.ceil((size.z + 2 * M) * cell)), uBox = { value: new THREE.Vector4(box.min.x - M, box.min.z - M, 1 / (size.x + 2 * M), 1 / (size.z + 2 * M)) };
  const uCut = { value: HIGH }, COUNT = `precision highp float; in vec3 vP; layout(location=0) out vec4 o; uniform float uCut, uCap;
    void main(){ const float s = 8./255.; bool up = !gl_FrontFacing; if (uCap > .5) o = vec4(0., 0., 0., s); else if (vP.y > uCut) o = up ? vec4(s, 0., 0., 0.) : vec4(0., s, 0., 0.); else o = vec4(0., 0., up && vP.y > .3 ? s : 0., 0.); }`;
  const counter = cap => new THREE.RawShaderMaterial({ glslVersion: THREE.GLSL3, side: THREE.DoubleSide, depthTest: false, depthWrite: false, transparent: true, blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor, blendSrcAlpha: THREE.OneFactor, blendDstAlpha: THREE.OneFactor, uniforms: { uBox, uCut, uCap: { value: cap ? 1 : 0 } },
    vertexShader: 'precision highp float; in vec3 position; uniform mat4 modelMatrix; uniform vec4 uBox; out vec3 vP; void main(){ vP = (modelMatrix*vec4(position, 1.)).xyz; gl_Position = vec4((vP.xz - uBox.xy)*uBox.zw*2. - 1., 0., 1.); }', fragmentShader: COUNT });
  const above = new THREE.Scene(), eyeless = new THREE.Camera(), cFace = counter(false), cCap = counter(true); above.matrixWorldAutoUpdate = false;
  for (const m of world.meshes) {
    const g = m.userData; if (g.mat === 'shell' || g.flag === 1 || /^glass/.test(J.mats[g.mat]?.special || '')) continue;
    const c = new THREE.Mesh(m.geometry, g.mat === 'cap' ? cCap : cFace); c.matrixWorld = m.matrixWorld; c.matrixAutoUpdate = c.matrixWorldAutoUpdate = c.frustumCulled = false; c.userData = g; above.add(c);
  }
  const raw = { type: THREE.UnsignedByteType }, rough = target(mw, mh, raw), mask = target(mw, mh, raw);
  Object.assign(mask.texture, { generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter, anisotropy: quality.aniso });
  const FETCH = 'uniform sampler2D t; vec4 at(int x, int y){ return texelFetch(t, clamp(ivec2(gl_FragCoord.xy) + ivec2(x, y), ivec2(0), textureSize(t, 0) - 1), 0); }\n';
  // walls: under a cap, unless something hangs above the cut (head of an opening), a sill lies below it or people can walk through. Everything else: more tops than undersides. b = cap
  const nav = ctx.nav, tNav = Object.fromEntries(Object.entries(nav.grid).map(([k, g]) => { const t = new THREE.DataTexture(g, nav.w, nav.h, THREE.RedFormat); t.unpackAlignment = 1; t.minFilter = t.magFilter = THREE.LinearFilter; t.needsUpdate = true; return [k, t]; }));
  const uNavBox = { value: new THREE.Vector4((box.min.x - M - J.map.x / 100) / (nav.w * nav.cell / 100), (box.min.z - M - J.map.y / 100) / (nav.h * nav.cell / 100), (size.x + 2 * M) / (nav.w * nav.cell / 100), (size.z + 2 * M) / (nav.h * nav.cell / 100)) };
  const sort = passMaterial(FETCH + 'uniform sampler2D tNav; uniform vec4 uNav; void main(){ vec4 c = at(0, 0)*255./8.; vec2 p = uNav.xy + vUv*uNav.zw; float walk = p.x > 0. && p.y > 0. && p.x < 1. && p.y < 1. ? step(.5/255., texture(tNav, p).r) : 0., n = c.r - c.g, w = c.a*(1.-clamp(c.b, 0., 1.))*(1.-walk)*step(-.5, n); o = vec4(clamp(w, 0., 1.), clamp(n, 0., 1.), clamp(c.a, 0., 1.), 1.); }', { t: { value: null }, tNav: { value: null }, uNav: uNavBox });
  const shrink = passMaterial(FETCH + 'uniform sampler2D tFill; void main(){ float w = 0., s = 1., fill = smoothstep(.3, .7, texture(tFill, vUv).r), cap = at(0, 0).b; for (int y = -2; y <= 2; y++) for (int x = -2; x <= 2; x++) { vec2 v = at(x, y).rg; if (x*x + y*y < 6) w = max(w, v.r); if (abs(x) + abs(y) < 2) s = min(s, v.g); } o = vec4(max(w, fill*cap), max(s, fill*(1.-cap)), 0., 1.); }', { t: { value: null }, tFill: { value: null } });
  /** Cabinets are often only a front and a side: what no air reaches from the rooms or from outdoors is inside something, so the cut goes through it. Every surface that crosses the cut is a border for the air. Found once per dining variant. */
  const hollow = {};
  function fill(d) {
    if (hollow[d]) return; const w = mw, h = mh, px = new Uint8Array(mw * mh * 4), a = new Uint8Array(w * h), line = new Int32Array(w * h); let n = 0; renderer.readRenderTargetPixels(rough, 0, 0, mw, mh, px);
    for (let i = 0; i < w * h; i++) if (px[i * 4] > 127 || px[i * 4 + 1] > 127) a[i] = 2;
    for (const m of world.meshes) {
      const u = m.userData, D = J.mats[u.mat]; if (u.dyn || u.room === 'all' || (u.var && u.var !== d) || u.min[1] > CUT || u.max[1] < CUT || D?.tl > 0 || /^glass/.test(D?.special || '')) continue;
      const P = m.geometry.attributes.position.array, I = m.geometry.index.array, at = (x, z) => { const i = Math.floor((x - uBox.value.x) * uBox.value.z * w), j = Math.floor((z - uBox.value.y) * uBox.value.w * h); if (i >= 0 && j >= 0 && i < w && j < h && !a[j * w + i]) a[j * w + i] = 3; };
      for (let i = 0; i < I.length; i += 3) {
        const e = []; for (let k = 0; k < 3; k++) { const p = I[i + k] * 3, r = I[i + (k + 1) % 3] * 3, y0 = P[p + 1] - CUT, y1 = P[r + 1] - CUT; if (y0 > 0 !== y1 > 0) { const t = y0 / (y0 - y1); e.push(mix(P[p], P[r], t), mix(P[p + 2], P[r + 2], t)); } }
        if (e.length === 4) for (let n = Math.ceil(Math.hypot(e[2] - e[0], e[3] - e[1]) * cell * 2.5) + 1, k = 0; k <= n; k++) at(mix(e[0], e[2], k / n), mix(e[1], e[3], k / n));
      }
    }
    const g = nav.grid[d] || nav.grid.B, seed = i => { if (!a[i]) { a[i] = 1; line[n++] = i; } }; for (let x = 0; x < w; x++) { seed(x); seed((h - 1) * w + x); } for (let y = 0; y < h; y++) { seed(y * w); seed(y * w + w - 1); }
    for (let j = 0; j < nav.h; j++) for (let i = 0; i < nav.w; i++) if (g[j * nav.w + i] > 8) { const x = Math.floor((((i + .5) * nav.cell + J.map.x) / 100 - uBox.value.x) * uBox.value.z * w), y = Math.floor((((j + .5) * nav.cell + J.map.y) / 100 - uBox.value.y) * uBox.value.w * h); if (x >= 0 && y >= 0 && x < w && y < h) seed(y * w + x); }
    for (let k = 0; k < n; k++) { const i = line[k], x = i % w; if (x > 0) seed(i - 1); if (x < w - 1) seed(i + 1); if (i >= w) seed(i - w); if (i < w * (h - 1)) seed(i + w); }
    const o = new Uint8Array(w * h); for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) { const i = y * w + x; if (!a[i] || !a[i - 1] || !a[i + 1] || !a[i - w] || !a[i + w]) o[i] = 255; }
    const t = hollow[d] = new THREE.DataTexture(o, w, h, THREE.RedFormat); t.unpackAlignment = 1; t.minFilter = t.magFilter = THREE.LinearFilter; t.needsUpdate = true;
  }
  const grow = passMaterial(FETCH + 'void main(){ float s = 0.; for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) s = max(s, at(x, y).g); o = vec4(at(0, 0).r, s, 0., 1.); }', { t: { value: null } });
  let cutKey = '', count = null;
  function section(h) {
    const key = h.toFixed(3) + ctx.dining + Object.values(world.doors).map(d => d.angle.toFixed(1)).join(); if (key === cutKey) return; cutKey = key; uCut.value = h;
    for (const c of above.children) c.visible = !c.userData.var || c.userData.var === ctx.dining;
    count ||= target(mw, mh, { ...raw, samples: Math.min(4, quality.msaa) }); const back = renderer.getClearColor(new THREE.Color()), alpha = renderer.getClearAlpha();
    renderer.setClearColor(0, 0); renderer.setRenderTarget(count); renderer.clear(true, false, false); renderer.render(above, eyeless); renderer.setClearColor(back, alpha);
    sort.uniforms.t.value = count.texture; sort.uniforms.tNav.value = tNav[ctx.dining] || tNav.B; pass(renderer, sort, rough); if (h === CUT) fill(ctx.dining); shrink.uniforms.tFill.value = hollow[ctx.dining]; shrink.uniforms.t.value = rough.texture; pass(renderer, shrink, mask); grow.uniforms.t.value = mask.texture; pass(renderer, grow, rough); pass(renderer, copy, mask); if (h === CUT) { count.dispose(); count = null; } renderer.setRenderTarget(null);      // kept only while the cut moves
  }
  const copy = passMaterial('uniform sampler2D t; void main(){ o = texelFetch(t, ivec2(gl_FragCoord.xy), 0); }', { t: { value: rough.texture } });
  const cutFace = add(level(box.min.x - M, box.max.x + M, box.min.z - M, box.max.z + M), own(['wall', 'solid'], 'uniform vec4 uBox; uniform float uCut; out vec2 vT; out vec3 vE; void main(){ vT = (position.xz - uBox.xy)*uBox.zw; vec4 e = viewMatrix*vec4(position.x, uCut, position.z, 1.); vE = e.xyz; gl_Position = projectionMatrix*e; }',
    'in vec2 vT; in vec3 vE; uniform sampler2D t; void main(){ vec2 v = texture(t, vT).rg, a = clamp((v - .5)/max(fwidth(v), .02) + .5, 0., 1.); float all = max(a.r, a.g)*smoothstep(.5, 1.7, length(vE)); if (all < .004) discard; o = vec4(mix(v_solid, v_wall, a.r), all); }', { t: { value: mask.texture }, uBox, uCut }, { transparent: true, depthWrite: true }), 5);

  /* ---- "you are here" ---- */
  const uHere = { value: new THREE.Vector4() }, uFade = { value: 0 };
  const marker = add(level(-1, 1, -1, 1), own(['here', 'plate'], 'uniform vec4 uHere; out vec2 vQ; void main(){ vQ = position.xz; float s = sin(uHere.z), c = cos(uHere.z); vec2 p = vec2(c*vQ.x - s*vQ.y, s*vQ.x + c*vQ.y)*uHere.w; gl_Position = projectionMatrix*(viewMatrix*vec4(uHere.x + p.x, .02, uHere.y + p.y, 1.)); }',
    `in vec2 vQ; uniform float uFade; void main(){ float r = length(vQ), w = fwidth(r), a = abs(atan(vQ.x, -vQ.y)); float dot_ = 1.-smoothstep(.2-w, .2+w, r), rim = 1.-smoothstep(.27-w, .27+w, r), beam = (1.-smoothstep(.5, .62, a))*(1.-smoothstep(.2, 1., r))*.75, halo = (1.-smoothstep(.25, .42, r))*.35;
      vec3 c = mix(v_here, v_plate, rim*(1.-dot_)); float k = max(rim, max(beam, 0.)); o = vec4(mix(vec3(0.), c, k/max(max(k, halo), 1e-3)), max(k, halo)*uFade); }`, { uHere, uFade }, FREE), 8);

  /* ---- names of the rooms: small plates like the interface's linen fronts, always upright and on whole pixels ---- */
  const plates = rooms.map(r => {
    const u = { t: { value: null }, uAt: { value: new THREE.Vector4() }, uA: { value: 0 }, uOn: { value: 0 } };
    const m = add(quad, own(['plate', 'text', 'here'], 'uniform vec4 uAt; out vec2 vT; void main(){ vT = position.xy*vec2(.5, -.5) + .5; gl_Position = vec4(uAt.xy + position.xy*uAt.zw, 0., 1.); }',
      'in vec2 vT; uniform sampler2D t; uniform float uA, uOn; vec3 blend(vec3 a, vec3 b, float k){ return pow(mix(pow(a, vec3(.3)), pow(b, vec3(.3)), k), vec3(1./.3)); } void main(){ vec3 v = texture(t, vT).rgb; vec3 c = blend(blend(v_plate, v_text, uOn), blend(v_text, v_plate, uOn), v.g); float a = max(v.r, v.b*.4*(1.-v.r)); if (a < .003) discard; o = vec4(c*v.r/max(a, 1e-3)*1., a*uA); }', u, FREE), 9);
    return { ...r, room: r, m, u, a: 0, w: 0, h: 0, x: 0, y: 0, dy: 0, on: 0 };
  });
  let inkedAt = '';
  function letter() {
    const [W, H] = ctx.css(), k = ctx.post.size[0] / W, small = Math.min(W, H) < 520, px = small ? 11 : 12.5, font = `500 ${px}px ${getComputedStyle(document.body).fontFamily || 'sans-serif'}`, ready = document.fonts?.check?.(font) ?? true, key = [k.toFixed(3), px, font, ready].join();
    if (key === inkedAt) return; inkedAt = key; if (!ready) document.fonts.load(font).then(() => { if (phase !== 'off') { letter(); ctx.invalidate(); } }).catch(() => {});
    const P = 8, padX = small ? 6 : 8, h = small ? 20 : 24, c = document.createElement('canvas'), x = c.getContext('2d', { willReadFrequently: true });
    for (const p of plates) {
      x.font = font; const tw = Math.ceil(x.measureText(p.name).width), w = tw + 2 * padX; c.width = Math.round((w + 2 * P) * k); c.height = Math.round((h + 2 * P) * k); p.w = w; p.h = h; p.W = c.width / k; p.H = c.height / k;
      x.scale(k, k); x.fillStyle = '#000'; x.fillRect(0, 0, p.W, p.H); x.globalCompositeOperation = 'lighter'; const plate = () => { x.beginPath(); if (x.roundRect) x.roundRect(P, P, w, h, 6); else x.rect(P, P, w, h); x.fill(); };
      x.save(); x.shadowColor = '#00f'; x.shadowBlur = 7 * k; x.shadowOffsetY = 1.5 * k; x.fillStyle = '#00f'; plate(); x.restore(); x.fillStyle = '#f00'; plate(); x.fillStyle = '#0f0'; x.font = font; x.textBaseline = 'alphabetic'; x.fillText(p.name, P + padX, P + h / 2 + px * .35);
      const d = new Uint8Array(x.getImageData(0, 0, c.width, c.height).data.buffer), t = new THREE.DataTexture(d, c.width, c.height); t.minFilter = t.magFilter = THREE.LinearFilter; t.needsUpdate = true; p.u.t.value?.dispose(); p.u.t.value = t;
    }
  }
  /** a place for a name that does not fit into its room: it starts in the room and ends outside the flat, where it covers no other room and no other name. [x, y] from the room's middle, or null */
  function beside(p, s, x0, x1, areas, used, W) {
    const over = (x, y) => areas.some((a, i) => { if (plates[i] === p || a.some(v => !v)) return false; for (const u of [-1, -.5, 0, .5, 1]) for (const v of [-1, 0, 1]) { const X = x + u * p.w / 2, Y = y + v * p.h / 2; let c = false; for (let k = 0, j = a.length - 1; k < a.length; j = k++) if ((a[k].y > Y) !== (a[j].y > Y) && X < (a[j].x - a[k].x) * (Y - a[k].y) / (a[j].y - a[k].y) + a[k].x) c = !c; if (c) return true; } return false; });
    for (const dy of [0, 8, 16, 24, 32]) for (const e of [1, -1]) for (const k of [0, .3, .6]) { const x = (e > 0 ? x0 + p.w / 2 + 3 : x1 - p.w / 2 - 3) + e * k * (x1 - x0), y = s.y + dy; if (x - p.w / 2 > 4 && x + p.w / 2 < W - 4 && !over(x, y) && !used.some(q => Math.abs(q.x - x) < (q.w + p.w) / 2 + 3 && Math.abs(q.y - y) < (q.h + p.h) / 2 + 3)) return [x - s.x, dy]; }
    return null;
  }
  /** where the plates go: at the middle of the room's opening in the cut, which is what one sees of it from every side; moved off the marker, dropped when they do not fit. instant: without fading */
  function arrange(dt, all) {
    const [W, H] = ctx.css(), k = ctx.post.size[0] / W, me = cam.screen(new THREE.Vector3(uHere.value.x, 0, uHere.value.y)), used = []; let on = false; const f = 1 - Math.exp(-dt * 12); let areas = null;
    for (const p of plates) {
      const s = cam.screen(new THREE.Vector3(p.at[0], CUT, p.at[1])), xs = [], ys = []; let ok = !!s;
      if (ok) { for (const [x, z] of p.poly) { const q = cam.screen(new THREE.Vector3(x, 0, z)); if (!q) { ok = false; break; } xs.push(q.x); ys.push(q.y); } }
      if (ok) {
        const rw = Math.max(...xs) - Math.min(...xs), rh = Math.max(...ys) - Math.min(...ys), lax = Math.min(W, H) < 520 ? 1.45 : 1, room = (p.a > .5 ? 1.18 : 1.08) * lax; ok = p.w < rw * room && p.h < rh * .8 * lax;
        // on a small screen a name may reach a little beyond its room, as long as it covers no other name; a longer one starts in its room and ends outside the flat, if there is nothing else
        const near = me && Math.abs(me.x - s.x) < p.w / 2 + 14, d = near ? me.y - s.y : 99, lift = p.h / 2 + 15; let dy = 0; if (Math.abs(d) < lift) dy = d >= 0 ? d - lift : d + lift;
        p.dy = p.a < .02 ? dy : p.dy + (dy - p.dy) * f; if (Math.abs(dy - p.dy) > .3) on = true; else p.dy = dy; p.x = s.x; p.y = s.y + p.dy;
        const clear = () => !used.some(q => Math.abs(q.x - p.x) < (q.w + p.w) / 2 + 3 && Math.abs(q.y - p.y) < (q.h + p.h) / 2 + 3); ok = ok && clear();
        if (!ok && lax > 1) { areas ||= plates.map(q => q.poly.map(([x, z]) => cam.screen(new THREE.Vector3(x, CUT, z)))); const at = beside(p, s, Math.min(...xs), Math.max(...xs), areas, used, W); if (at) { ok = true; p.x = s.x + at[0]; p.y = s.y + at[1]; } }
        if (ok) used.push(p);
      }
      const a = ok ? all : 0; if (Math.abs(a - p.a) > .01) { p.a += (a - p.a) * f; on = true; } else p.a = a; p.m.visible = p.a > .01; p.u.uA.value = p.a * .96;
      const o = p.room.want; if (Math.abs(o - p.on) > .01) { p.on += (o - p.on) * f; on = true; } else p.on = o; p.u.uOn.value = p.on;
      if (p.m.visible) { const l = Math.round((p.x - p.W / 2) * k) / k, t = Math.round((p.y - p.H / 2) * k) / k; p.u.uAt.value.set((l + p.W / 2) / W * 2 - 1, 1 - (t + p.H / 2) / H * 2, p.W / W, p.H / H); }
    }
    return on;
  }

  ctx.scene.add(group); ctx.camera.layers.enable(LAYER);

  /* ---- the camera: a point of the floor, looked at from an angle. s = metres from the middle to the upper edge of the picture, q = 0 dollhouse lens .. 1 almost parallel ---- */
  const now = { x: mid.x, z: mid.z, yaw: 0, tilt: ANGLE, s: 6, q: 0 }, want = { ...now }, pan = { top: 0, right: 0, bottom: 0, left: 0 };
  let phase = 'off', top = false, auto = true, turned = false, home = null, k = 0, len = 1, from = null, goal = null, held = false, up = 0, sized = '', still = 0;
  const throwV = { a: 0, b: 0, t: 0 }, lensOf = q => Math.exp(mix(Math.log(WIDE), Math.log(LONG), q));
  const pose = (p, q = p.q) => { const t = p.tilt * RAD, y = p.yaw * RAD, d = p.s / lensOf(q); return { x: p.x - Math.sin(y) * Math.cos(t) * d, y: Math.sin(t) * d, z: p.z + Math.cos(y) * Math.cos(t) * d }; };
  /** how far behind a point of the floor the eye stands at height y when it looks at that point */
  const back = (yaw, pitch, y) => { const d = y / Math.tan(Math.max(28, -pitch) * RAD); return { x: -Math.sin(yaw * RAD) * d, z: Math.cos(yaw * RAD) * d }; };
  /** lens: the looked-at point sits in the middle of what the interface leaves free */
  const frame = (W, H, q) => { const f = lensOf(q), n = 2 * f / H, cx = (W + pan.left - pan.right) / 2, cy = (H + pan.top - pan.bottom) / 2; return { l: -cx * n, r: (W - cx) * n, t: cy * n, b: -(H - cy) * n }; };
  const free = () => { const [W, H] = ctx.css(), i = ctx.insets; return [Math.max(120, W - i.left - i.right), Math.max(120, H - i.top - i.bottom), H]; };

  /** the closest view that shows the whole flat from this direction */
  function fit(yaw, tilt, q) {
    const [w, h, H] = free(), room = Math.min(w, h) < 520 ? .95 : .9, p = { x: mid.x, z: mid.z, yaw, tilt, s: 8, q }, f = lensOf(q), y = yaw * RAD, t = tilt * RAD, r = [Math.cos(y), 0, Math.sin(y)], u = [Math.sin(y) * Math.sin(t), Math.cos(t), -Math.cos(y) * Math.sin(t)], n = [Math.sin(y) * Math.cos(t), -Math.sin(t), -Math.cos(y) * Math.cos(t)];
    for (let i = 0; i < 14; i++) {
      const e = pose(p); let a0 = 1e9, a1 = -1e9, b0 = 1e9, b1 = -1e9;
      for (const [x, z] of corners) for (const v of [0, CUT]) { const d = [x - e.x, v - e.y, z - e.z], g = d[0] * n[0] + d[1] * n[1] + d[2] * n[2], a = (d[0] * r[0] + d[2] * r[2]) / g / f, b = (d[0] * u[0] + d[1] * u[1] + d[2] * u[2]) / g / f; a0 = Math.min(a0, a); a1 = Math.max(a1, a); b0 = Math.min(b0, b); b1 = Math.max(b1, b); }
      const cx = (a0 + a1) / 2 * p.s, cy = (b0 + b1) / 2 * p.s / Math.sin(t); p.x += r[0] * cx + Math.sin(y) * cy; p.z += r[2] * cx - Math.cos(y) * cy; p.s *= Math.max((a1 - a0) / 2 / (w / H * room), (b1 - b0) / 2 / (h / H * room));
    }
    return p;
  }
  /** start view: the long side of the flat along the long side of the picture, turned a little in the dollhouse */
  function start() {
    const list = top ? [0, 90].map(y => fit(y, 90, 1)) : [-22, 68].map(y => fit(y, ANGLE, 0)); return list[1].s < list[0].s * .86 ? list[1] : list[0];
  }
  function go(p) { Object.assign(want, p, { yaw: now.yaw + turn(p.yaw - now.yaw) }); }
  function refit(again = false) { if (again) { auto = true; turned = false; } home = turned ? fit(want.yaw, want.tilt, top ? 1 : 0) : start(); if (auto) go(home); }      // again: forget what the user did, e.g. when a phone is turned round
  function limit() {
    if (!top) want.tilt = clamp(want.tilt, ...TILT); home = fit(want.yaw, want.tilt, top ? 1 : 0); if (auto) { want.s = home.s; want.x = home.x; want.z = home.z; return; }      // nobody has zoomed or moved: turning keeps the whole flat in the picture
    want.s = clamp(want.s, NEAREST, home.s * 1.15);
    const r = clamp(1.12 - want.s / home.s, 0, 1), hx = size.x / 2 * Math.min(1, r * 1.6 + .12), hz = size.z / 2 * Math.min(1, r * 1.6 + .12), c = Math.min(1, r * 3); const cx = mix(home.x, mid.x, c), cz = mix(home.z, mid.z, c); want.x = clamp(want.x, cx - hx, cx + hx); want.z = clamp(want.z, cz - hz, cz + hz);
  }
  /** move over the floor so that the point under the finger stays there */
  function slide(dx, dy) { const [, H] = ctx.css(), n = 2 * want.s / H, a = want.yaw * RAD, b = dy / Math.sin(want.tilt * RAD); want.x -= (dx * Math.cos(a) - b * Math.sin(a)) * n; want.z -= (dx * Math.sin(a) + b * Math.cos(a)) * n; auto = false; limit(); }
  /** zoom about a point of the picture */
  function zoomAt(f, x = null, y = null) {
    const s0 = want.s; want.s = clamp(want.s * f, NEAREST, home.s * 1.15); const [W, H] = ctx.css(), i = ctx.insets;
    if (x !== null) { const n = 2 * (s0 - want.s) / H, dx = x - (W + i.left - i.right) / 2, dy = (y - (H + i.top - i.bottom) / 2) / Math.sin(want.tilt * RAD), a = want.yaw * RAD; want.x += (dx * Math.cos(a) - dy * Math.sin(a)) * n; want.z += (dx * Math.sin(a) + dy * Math.cos(a)) * n; }
    auto = false; limit(); ctx.wake();
  }

  /* ---- hands ---- */
  let over = null;
  function roomUnder(x, y) {
    for (const p of plates) if (p.a > .5 && Math.abs(x - p.x) < p.w / 2 + 6 && Math.abs(y - p.y) < p.h / 2 + 6) return p.id;
    const r = cam.ray(x, y); if (r.direction.y > -.02) return null;
    for (const h of [0, .5, CUT]) { const t = (h - r.origin.y) / r.direction.y, id = ctx.roomAt(r.origin.x + r.direction.x * t, r.origin.z + r.direction.z * t); if (id) return id; }
    return null;
  }
  function hover(id) { if (id === over) return; over = id; for (const r of rooms) r.want = r.id === id ? 1 : 0; ctx.canvas.style.cursor = id ? 'pointer' : 'grab'; ctx.wake(); }
  ctx.modes.plan = {
    down() { throwV.a = throwV.b = 0; },
    drag(dx, dy, e) {
      if (phase === 'off' || phase === 'land') return; held = true; ctx.canvas.style.cursor = 'grabbing'; const slides = top || e.alt, t = performance.now(), dt = Math.max(8, Math.min(60, t - throwV.t)); throwV.t = t; throwV.slides = slides;
      throwV.a = mix(throwV.a, dx / dt, .4); throwV.b = mix(throwV.b, dy / dt, .4); move(dx, dy, slides);
    },
    dragEnd() { held = false; ctx.canvas.style.cursor = 'grab'; if (performance.now() - throwV.t < 60) { const v = Math.hypot(throwV.a, throwV.b) || 1, n = Math.min(v * 110, 90) / v; move(throwV.a * n, throwV.b * n, throwV.slides); } },
    wheel(d, pinch, x, y) { if (phase === 'on' || phase === 'rise') zoomAt(Math.exp(clamp(d, -120, 120) * (pinch ? .01 : .0016)), x, y); },
    pinch(r, dx, dy, x, y) { if (phase === 'off' || phase === 'land') return; held = true; still = .1; slide(dx, dy); zoomAt(1 / r, x, y); },
    tap(x, y) { if (phase !== 'on') return; const id = roomUnder(x, y); if (id) { for (const r of rooms) r.want = 0; ctx.engine.goTo(id); } },
    hover(x, y) { if (phase === 'on') hover(x == null || held ? null : roomUnder(x, y)); },
    key() { ctx.wake(); }
  };
  function move(dx, dy, slides) { if (slides) slide(dx, dy); else { const [, H] = ctx.css(), n = 165 / Math.max(420, Math.min(H, 900)); want.yaw += dx * n; want.tilt += dy * n * .8; turned = true; limit(); } ctx.wake(); }

  /* ---- rooms, each with its own exposure ---- */
  function expose() {
    const all = light.eye('all').ev; for (const r of rooms) { const u = light.roomU[r.id]; if (u) u.uAmb.value.w = up <= 0 ? 0 : 2 ** (up * (GAIN * day + EVEN * clamp(light.eye(r.id).ev - all, -2.5, 2.5))) * (1 + .22 * r.lift * up) - 1; }
  }
  function off() { phase = 'off'; count?.dispose(); count = null; group.visible = false; cam.level = null; up = 0; expose(); for (const m of world.meshes) if (m.userData.flag === 2) m.visible = false; over = null; for (const r of rooms) r.want = r.lift = 0; ctx.invalidate('plan'); }

  const api = {
    enter() {
      const e = cam.eye; from = { x: e.x, y: Math.max(.5, e.y), z: e.z, yaw: cam.yaw, pitch: cam.pitch, lens: { ...cam.lens }, near: cam.near, up };
      Object.assign(pan, ctx.insets); sized = ''; auto = true; turned = false; home = start(); Object.assign(now, home, { yaw: from.yaw + turn(home.yaw - from.yaw) }); Object.assign(want, now); phase = 'rise'; k = 0; len = 1.5; held = false; still = 0;
      group.visible = true; dusk(); letter(); for (const p of plates) { p.a = 0; p.m.visible = false; } ctx.canvas.style.cursor = 'grab'; ctx.wake();
    },
    leave() {
      if (phase === 'off') return; const e = cam.eye; from = { x: e.x, y: e.y, z: e.z, yaw: cam.yaw, pitch: cam.pitch, lens: { ...cam.lens }, near: cam.near, up }; phase = 'land'; k = 0; len = 1.25; goal = null; hover(null);
    },
    topDown(b) { if (top === b) return; top = b; if (phase === 'off' || phase === 'land') return; refit(true); ctx.wake(); },
    zoom(d) { if (phase === 'on' || phase === 'rise') zoomAt(.76 ** d); },
    insets() { if (phase === 'on' || phase === 'rise') { refit(); ctx.wake(); } },
    show: g => g.mat === 'cap' ? false : undefined,
    light() { for (const m of shells) m.material = shell; if (phase === 'off') return; dusk(); expose(); },       // the first call comes after engine.js has given every mesh its common material
    dining() { cutKey = ''; }, restore() { cutKey = ''; inkedAt = ''; },
    update(dt) {
      if (phase === 'off') return false; const [W, H] = ctx.css(); let on = false;
      if (sized !== W + 'x' + H) { const [w, h] = sized.split('x').map(Number); sized = W + 'x' + H; letter(); if (w && phase !== 'land') { const other = W / H > w / h * 1.3 || W / H < w / h / 1.3; Object.assign(pan, ctx.insets); refit(other); if (auto && !other) Object.assign(now, want); } on = true; }
      if (phase === 'land' && (cam.view || ctx.state.mode === 'plan')) { off(); return true; }
      if (phase === 'land' && goal) { const q = ctx.movement.pos; if (Math.hypot(q.x - goal.px, q.z - goal.pz) > .6 || (ctx.state.mode === 'first' && Math.abs(turn(cam.yaw - goal.sy)) + Math.abs(cam.pitch - goal.sp) > .02)) { cam.setLens(null); cam.near = .05; off(); return true; } goal.px = q.x; goal.pz = q.z; }      // somebody put the person elsewhere (teleport): that counts, the flight ends

      /* keys: WASD and arrows move and turn */
      if (phase === 'on') { const m = ctx.input.move; if (m.x || m.y || m.turn) { if (m.x || m.y) slide(-m.x * dt * 620, m.y * dt * 620); if (!top && m.turn) { want.yaw += m.turn * dt * 75; turned = true; limit(); } on = true; } }
      /* follow */
      const f = 1 - Math.exp(-dt * (held ? 26 : 7.5)), scale = { x: want.s, z: want.s, yaw: 40, tilt: 40, s: want.s, q: 1 }; let rest = 0; if (still > 0 && (still -= dt) <= 0) held = false;
      for (const a in now) { const d = want[a] - now[a]; rest = Math.max(rest, Math.abs(d) / scale[a]); now[a] += d * f; } if (rest < 2e-4) Object.assign(now, want); else on = true;
      for (const a in pan) { const d = ctx.insets[a] - pan[a]; if (Math.abs(d) > .2) { pan[a] += d * f; on = true; } else pan[a] = ctx.insets[a]; }
      for (const r of rooms) { const d = r.want - r.lift; if (Math.abs(d) > .01) { r.lift += d * (1 - Math.exp(-dt * 14)); on = true; } else r.lift = r.want; }

      let cut = CUT, e, yaw = now.yaw, pitch = -now.tilt, near = .3, lens = frame(W, H, now.q), names = 1;
      if (phase === 'rise' || phase === 'land') {
        k = Math.min(1, k + dt / len); on = true; const rise = phase === 'rise', p = ctx.movement.pos;
        if (!rise && !goal) { ctx.post.update(9); goal = { yaw: from.yaw + turn(cam.yaw - from.yaw), pitch: cam.pitch, eye: cam.eye.clone(), x: p.x, z: p.z, px: p.x, pz: p.z }; }      // the picture goes on without a break, so the engine's dissolve is not wanted
        // near: beams and cupboards right at the eye are skipped while it passes the ceiling. r: 0 = with the person .. 1 = above the flat. Straight up out of the room first, then along with a point of the floor that wanders from the person to the middle of the flat
        const r = rise ? soft(k) : 1 - soft(k), A = rise ? from : { x: goal.eye.x + p.x - goal.x, y: goal.eye.y, z: goal.eye.z + p.z - goal.z, yaw: goal.yaw, pitch: goal.pitch, lens: cam.walk(), near: .05, up: 0 }, B = rise ? { ...pose(now), yaw: now.yaw, pitch: -now.tilt, lens, near: .3, up: 1 } : from;
        const y = Math.exp(mix(Math.log(A.y), Math.log(B.y), r)), l = y / B.y, h = step(.16, .62, r), w = step(.24, 1, r), f = step(.1, .9, r);
        yaw = mix(A.yaw, B.yaw, step(.05, .95, r)); pitch = mix(A.pitch, B.pitch, step(0, .75, r)); const b = back(yaw, pitch, y), c = back(B.yaw, B.pitch, B.y);
        e = { x: mix(A.x, mix(A.x, now.x, w) + b.x + (B.x - now.x - c.x) * l, h), y, z: mix(A.z, mix(A.z, now.z, w) + b.z + (B.z - now.z - c.z) * l, h) }; near = mix(A.near, B.near, step(.3, .9, r)) + .8 * step(0, .14, r) * (1 - step(.3, .55, r)); up = mix(A.up, B.up, r);
        const g = lens; lens = {}; for (const a in g) lens[a] = mix(A.lens[a], B.lens[a], f);
        cut = mix(CUT, HIGH, 1 - step(TOP + .2, TOP + 4.5, y)); names = rise ? step(.8, 1, k) : 0;
        if (!rise) for (const m of world.meshes) if (m.userData.flag === 2 && m.userData.mat !== 'cap') m.visible = !m.userData.var || m.userData.var === ctx.dining;
      } else { e = pose(now); up = 1; }
      cam.place(new THREE.Vector3(e.x, e.y, e.z), yaw, pitch); if (goal) { goal.sy = yaw; goal.sp = pitch; } cam.near = near; cam.level = cut + 2e-4; if (on) cam.setLens(() => lens); expose();
      if (phase === 'rise' && k >= 1) phase = 'on'; else if (phase === 'land' && k >= 1) { cam.setLens(null); cam.near = .05; off(); return true; }

      uCut.value = cut; section(cut); cutFace.visible = cam.eye.y > cut;
      const p = ctx.movement.pos; uHere.value.set(p.x, p.z, ctx.movement.heading * RAD, Math.max(.52, 44 / H * now.s)); uFade.value = step(.7, 1, up); marker.visible = uFade.value > 0;
      uPool.value.set((pan.left - pan.right) / W, (pan.bottom - pan.top) / H, W > H ? 1 : W / H * 1.3, W > H ? H / W * 1.5 : 1);
      if (arrange(dt, names)) on = true;
      return on;
    },
    /** the camera is still on its way down into his eyes */
    get landing() { return phase === 'land'; },
    /** for tests */ get debug() { return { phase, now: { ...now }, want: { ...want }, home: { ...home }, up, plates: plates.map(p => ({ id: p.id, x: Math.round(p.x), y: Math.round(p.y), a: +p.a.toFixed(2) })) }; }
  };
  section(CUT);
  return api;
}
