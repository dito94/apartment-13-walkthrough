// Textures of the finishes that the design does not have: made on the GPU when an option is first chosen, never downloaded. Used by finishes.js only.
//   remap      an existing wood texture through a new colour ramp: grain, boards and knots stay, contrast and tint are those of the other wood
//   herring    oak blocks cut out of the veneer texture, with bevels (normal map) and their own sheen (roughness map)
//   trav, granite, green   procedural stones. All noise is periodic, so every texture tiles.
// Colours are linear in the shaders; colour targets are SRGB8, so the GPU encodes and filters them like the loaded pictures.
import * as THREE from 'three';
import { pass, passMaterial, target } from './gpu.js';

const lin = c => c.map(v => (v /= 255) <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4);

// uBand: the part of the texture drawn by one pass, so that costly ones spread over several frames
const NOISE = `uniform vec2 uBand;
#define vUv (vUv*vec2(1., uBand.y) + vec2(0., uBand.x))
uvec3 pcg(uvec3 v){ v = v*1664525u + 1013904223u; v.x += v.y*v.z; v.y += v.z*v.x; v.z += v.x*v.y; v ^= v>>16u; v.x += v.y*v.z; v.y += v.z*v.x; v.z += v.x*v.y; return v; }
vec3 rnd(ivec2 i, int s){ return vec3(pcg(uvec3(ivec3(i, s) + 32768)))/4294967295.; }
ivec2 wrap(ivec2 i, ivec2 n){ return ((i % n) + n) % n; }
/** gradient noise, about -1..1, n periods over 0..1 */
float gn(vec2 p, ivec2 n, int s){ p *= vec2(n); ivec2 i = ivec2(floor(p)); vec2 f = fract(p), u = f*f*f*(f*(f*6.-15.)+10.); float r[4];
  for (int k = 0; k < 4; k++) { ivec2 o = ivec2(k & 1, k >> 1); float a = rnd(wrap(i+o, n), s).x*6.2831853; r[k] = dot(f - vec2(o), vec2(cos(a), sin(a))); }
  return 1.5*mix(mix(r[0], r[1], u.x), mix(r[2], r[3], u.x), u.y); }
float fbm(vec2 p, ivec2 n, int oct, int s){ float a = .5, r = 0.; for (int i = 0; i < oct; i++) { r += a*gn(p, n, s+i); n *= 2; a *= .5; } return r; }
/** cells: distance to the nearest and second nearest point, and an id */
vec3 cells(vec2 p, ivec2 n, int s){ p *= vec2(n); ivec2 i = ivec2(floor(p)); vec3 b = vec3(9., 9., 0.);
  for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) { ivec2 c = i + ivec2(x, y); vec3 r = rnd(wrap(c, n), s); float d = length(vec2(c) + r.xy - p); if (d < b.x) b = vec3(d, b.x, r.z); else if (d < b.y) b.y = d; } return b; }
/** the same cells: true distance to the border between them (in cells), and the id */
vec2 borders(vec2 p, ivec2 n, int s){ p *= vec2(n); ivec2 i = ivec2(floor(p)); vec2 m = vec2(0.); float b = 9., id = 0., e = 9.;
  for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) { ivec2 c = i + ivec2(x, y); vec3 r = rnd(wrap(c, n), s); vec2 v = vec2(c) + r.xy - p; float d = dot(v, v); if (d < b) { b = d; m = v; id = r.z; } }
  for (int y = -2; y <= 2; y++) for (int x = -2; x <= 2; x++) { ivec2 c = i + ivec2(x, y); vec2 v = vec2(c) + rnd(wrap(c, n), s).xy - p, d = v - m; if (dot(d, d) > 1e-5) e = min(e, dot(.5*(m + v), normalize(d))); } return vec2(e, id); }
float lum(vec3 c){ return dot(c, vec3(.2126, .7152, .0722)); }
/** three colours, mixed in roughly even steps for the eye */
vec3 ramp(float t, vec3 a, vec3 b, vec3 c){ t = clamp(t, 0., 1.); vec3 r = t < .5 ? mix(sqrt(a), sqrt(b), t*2.) : mix(sqrt(b), sqrt(c), t*2.-1.); return r*r; }
`;
const REMAP = `uniform sampler2D uSrc; uniform vec3 uA, uB, uC, uSrcMean; uniform vec2 uStat; uniform float uCon, uChr;
void main(){ vec3 s = texture(uSrc, vUv).rgb; float l = lum(s), t = .5 + uCon*(log2(l + 1e-4) - uStat.x)/uStat.y;
  vec3 k = (s/max(l, 1e-4))/(uSrcMean/lum(uSrcMean)); o = vec4(ramp(t, uA, uB, uC)*pow(max(k, .05), vec3(uChr)), 1.); }`;
// Blocks 10 x 60 cm at 45 degrees. The tile is 24/sqrt(2) blocks wide = 1.697 m, both ways.
const HERRING = `uniform sampler2D uSrc; uniform vec3 uA, uB, uC; uniform vec2 uStat; uniform int uOut;
const float K = 6., W = .1, T = 16.970563;                                                            // T: tile in block widths
void block(vec2 p, out vec2 l, out ivec3 id){                                                         // l: along (0..K) and across (0..1) the block
  vec2 q = vec2(p.x + p.y, p.y - p.x)*T*.70710678; ivec2 c = ivec2(floor(q)); int d = ((c.x - c.y) % 12 + 12) % 12;
  if (d < 6) { ivec2 s = ivec2(c.x - d, c.y); l = vec2(q.x - float(s.x), q.y - float(s.y)); id = ivec3(wrap(ivec2(s.x - s.y, s.x + s.y), ivec2(24)), 0); }
  else { ivec2 s = ivec2(c.x, c.y - (11 - d)); l = vec2(q.y - float(s.y), q.x - float(s.x)); id = ivec3(wrap(ivec2(s.x - s.y, s.x + s.y), ivec2(24)), 1); } }
float edge(vec2 l){ return min(min(l.x, K - l.x), min(l.y, 1. - l.y))*W; }                             // metres to the joint
float wood(vec2 l, ivec3 id){ vec3 r = rnd(id.xy, id.z + 5); vec2 f = step(.5, rnd(id.xy, id.z + 9).xy)*2. - 1.;
  return (log2(lum(textureLod(uSrc, r.xy + vec2(f.x*l.y*W/1.2, f.y*l.x*W/2.4)*.92, 0.).rgb) + 1e-4) - uStat.x)/uStat.y; }
float height(vec2 p){ vec2 l; ivec3 id; block(p, l, id); return .0009*smoothstep(0., .0021, edge(l)) + .000035*clamp(wood(l, id), -2.5, 1.); }
void main(){ vec2 l; ivec3 id; block(vUv, l, id); vec3 r = rnd(id.xy, id.z + 21), r2 = rnd(id.xy, id.z + 33); float e = edge(l);
  if (uOut == 0) { float g = wood(l, id), tone = (r.x + r.y + r.z - 1.5)*.62;
    vec3 c = ramp(.5 + .105*g + .30*tone, uA, uB, uC)*mix(vec3(1.035, 1., .955), vec3(.975, 1., 1.03), r2.x); c *= 1. - .62*(1. - smoothstep(.0002, .0015, e)); o = vec4(c, 1.); }
  else if (uOut == 1) { float h = 1./1024., m = h*1.697, a = height(vUv), x = height(vUv + vec2(h, 0.)) - height(vUv - vec2(h, 0.)), y = height(vUv + vec2(0., h)) - height(vUv - vec2(0., h));
    vec3 n = normalize(vec3(-x/(2.*m) + (r2.y - .5)*.012, y/(2.*m) + (r2.z - .5)*.012, 1.)); o = vec4(n*.5 + .5, 1.); }
  else o = vec4(vec3(.47 + (r2.y - .5)*.09 - .02*wood(l, id) + .3*(1. - smoothstep(0., .0016, e))), 1.); }`;
// Vein-cut travertine, filled and honed: beds along u from hand-wide to hair-thin, rows of filled pores. Tile 1.8 m.
const TRAV = `uniform int uOut;
void main(){ vec2 p = vUv; float w = fbm(p, ivec2(1, 2), 4, 11)*.030 + fbm(p, ivec2(5, 11), 3, 17)*.0055; vec2 b = vec2(p.x, p.y + w);
  float broad = fbm(b, ivec2(1, 8), 3, 23), bed = fbm(b, ivec2(2, 34), 3, 27), lam = fbm(b, ivec2(3, 130), 3, 31), fine = fbm(b, ivec2(8, 460), 2, 41), cloud = fbm(p, ivec2(4, 7), 5, 53);
  float t = .50 + .50*broad + .52*bed + .40*lam*(.6 + broad) + .16*fine + .20*cloud;
  float rows = smoothstep(.02, .30, fbm(b, ivec2(2, 21), 3, 61)), h = fbm(b, ivec2(58, 210), 3, 71) + .45*gn(b, ivec2(140, 420), 79), pore = smoothstep(.33, .43, h*(.45 + .80*rows));
  float brown = smoothstep(.16, .42, fbm(b, ivec2(1, 27), 4, 83));
  if (uOut == 2) { o = vec4(vec3(.36 + .05*cloud + .22*pore), 1.); return; }
  vec3 c = ramp(t, vec3(.375, .250, .150), vec3(.630, .500, .355), vec3(.820, .740, .620)); c = mix(c, vec3(.395, .262, .155), brown*.38);
  c = mix(c, mix(vec3(.300, .215, .140), vec3(.50, .41, .31), smoothstep(-.3, .3, gn(p, ivec2(90), 89))), pore*.80); o = vec4(c*(1. + .05*gn(p, ivec2(520, 560), 97)), 1.); }`;
// Dark granite, fine crystals of 1 to 4 mm. Tile 0.9 m.
const GRANITE = `uniform int uOut;
void main(){ vec2 p = vUv; vec3 a = cells(p + .0011*vec2(gn(p, ivec2(310), 3), gn(p, ivec2(310), 4)), ivec2(300), 5), b = cells(p, ivec2(620), 6), g = cells(p, ivec2(170), 7);
  float cl = fbm(p, ivec2(5), 4, 13), grain = a.z; float grey = smoothstep(.80, 1., grain + .10*cl)*smoothstep(.62, .25, a.x), pale = step(.972, b.z)*smoothstep(.55, .28, b.x), mica = step(.955, g.z)*smoothstep(.34, .20, g.x);
  if (uOut == 2) { o = vec4(vec3(.20 + .10*grain*.5 + .10*mica), 1.); return; }
  vec3 c = mix(vec3(.0105, .0100, .0100), vec3(.0235, .0225, .0220), a.z*.6 + b.z*.4 + .5*cl); c = mix(c, vec3(.074, .072, .070), grey*.85); c = mix(c, vec3(.19, .185, .178), pale*.75); c = mix(c, vec3(.085, .072, .056), mica*.5); o = vec4(max(c, .004), 1.); }`;
// Green marble: dark cloudy fragments held by a net of pale veins, hair veins in places. Widths are real ones. Tile 1.7 m.
const GREEN = `uniform int uOut;
float stroke(float d, float mm){ float w = mm/1700./dFdx(vUv.x); return (1. - smoothstep(w*.35, w*.65 + .7, d/dFdx(vUv.x)))*min(1., w/.8); }     // d: distance in tiles
float line(float f, float mm){ return stroke(abs(f)/max(length(vec2(dFdx(f), dFdy(f)))/dFdx(vUv.x), 1e-5), mm); }
void main(){ vec2 p = vUv, q = p + .060*vec2(fbm(p, ivec2(3), 5, 101), fbm(p, ivec2(3), 5, 107)) + .008*vec2(fbm(p, ivec2(17), 3, 111), fbm(p, ivec2(17), 3, 113));
  float big = fbm(p, ivec2(3, 4), 3, 141), body = fbm(q, ivec2(5), 6, 121), small = fbm(q, ivec2(26), 4, 131), thick = fbm(p, ivec2(11), 3, 143);
  vec2 a = borders(q, ivec2(6, 5), 137), b = borders(q + .0045*vec2(gn(p, ivec2(47), 7), gn(p, ivec2(47), 8)), ivec2(12, 16), 139), h = borders(q*mat2(1., 1., -1., 1.) + .003*gn(p, ivec2(60), 9), ivec2(25, 22), 149);
  float v1 = stroke(a.x/5.5, max(0., 2.6 + 9.*thick)), v2 = stroke(b.x/14., max(0., .55 + 5.5*thick + 3.*big))*smoothstep(-.22, .12, thick + .5*big), v3 = line(fbm(q, ivec2(4, 5), 4, 151), 1.3)*smoothstep(-.05, .25, thick), v4 = stroke(h.x/33., max(0., .4 + 2.*big + 2.*small))*smoothstep(.0, .3, big);
  float haze = exp(-26.*a.x)*smoothstep(-.1, .4, thick);
  if (uOut == 2) { o = vec4(vec3(.15 + .03*small), 1.); return; }
  vec3 c = ramp(.40 + .70*body + .38*small + .34*(a.y - .5) + .16*(b.y - .5), vec3(.0125, .0215, .0170), vec3(.0360, .0600, .0470), vec3(.1000, .1480, .1200)); c = mix(c, vec3(.13, .19, .155), haze*.45);
  float v = clamp(v1*.80 + v2*.46 + v3*.50 + v4*.25, 0., 1.)*(.62 + .38*smoothstep(-.3, .25, small + thick)); c = mix(c, vec3(.46, .53, .47), v*.80); o = vec4(c, 1.); }`;

/** name -> how to make it. mean, dark, light: measured colours (web/dev/finishes.mjs checks the mean); for stones dark is the vein or speck. n: pixels at the highest tier, else as large as src */
const DEFS = {
  fin_ash: { mean: '#cebca0', dark: '#beac90', light: '#dac9ae', frag: REMAP, src: 'oak', ramp: [[172, 153, 128], [207, 189, 161], [230, 213, 185]], con: .17, chr: .15 },
  fin_smoked: { mean: '#68574a', dark: '#5a4a3e', light: '#736253', frag: REMAP, src: 'oak', ramp: [[76, 62, 52], [103, 86, 72], [124, 106, 90]], con: .21, chr: .3 },
  fin_walnut: { mean: '#745b49', dark: '#614b3c', light: '#836954', frag: REMAP, src: 'walnut', ramp: [[80, 60, 49], [117, 92, 73], [142, 114, 92]], con: .19, chr: .3 },
  fin_floor_pale: { mean: '#cab695', dark: '#b5a184', light: '#dbc7a3', frag: REMAP, src: 'floor', ramp: [[155, 137, 114], [204, 183, 149], [236, 214, 176]], con: .17, chr: .3 },
  fin_floor_dark: { mean: '#6a5749', dark: '#58473b', light: '#796555', frag: REMAP, src: 'floor', ramp: [[70, 55, 46], [106, 87, 72], [133, 111, 93]], con: .19, chr: .35 },
  fin_herring: { mean: '#b09574', dark: '#9e8467', light: '#bea380', frag: HERRING, src: 'oak', ramp: [[130, 106, 82], [178, 151, 118], [208, 180, 142]], n: 2048 },
  fin_herring_n: { frag: HERRING, src: 'oak', out: 1, n: 1024 }, fin_herring_r: { frag: HERRING, src: 'oak', out: 2, n: 512 },
  fin_trav: { mean: '#cebaa0', dark: '#c0a98e', light: '#dac9b2', frag: TRAV, n: 2048 }, fin_trav_r: { frag: TRAV, out: 2, n: 1024 },
  fin_granite: { mean: '#282727', dark: '#4a4947', light: '#1c1c1c', frag: GRANITE, n: 2048 }, fin_granite_r: { frag: GRANITE, out: 2, n: 1024 },
  fin_green: { mean: '#3b4941', dark: '#7f8d84', light: '#26322c', frag: GREEN, n: 2048 }, fin_green_r: { frag: GREEN, out: 2, n: 1024 }
};

export function createFinishTextures(ctx) {
  const { renderer, textures, quality } = ctx, made = new Map(), mats = new Map(), stats = {}; let clock = 0;
  const probe = passMaterial('uniform sampler2D uSrc; uniform float uLod; void main(){ vec3 c = textureLod(uSrc, vUv, uLod).rgb; o = vec4(sqrt(c), 1.); }', { uSrc: { value: null }, uLod: { value: 0 } });
  /** average and spread of a texture, read back from the GPU at 64 x 64: linear mean, body, dark and light parts, and mean and deviation of log2 brightness */
  function small(tex, w, n) { const rt = target(n, n, { type: THREE.UnsignedByteType }); probe.uniforms.uSrc.value = tex; probe.uniforms.uLod.value = Math.max(0, Math.log2(w / n) - 1.5); pass(renderer, probe, rt); renderer.setRenderTarget(null); return rt; }
  function reckon(px) {
    const N = px.length / 4, m = [0, 0, 0], L = []; for (let i = 0; i < px.length; i += 4) { const c = [0, 1, 2].map(k => (px[i + k] / 255) ** 2); c.forEach((v, k) => { m[k] += v; }); L.push([c[0] * .2126 + c[1] * .7152 + c[2] * .0722, c]); }
    const g = L.map(l => Math.log2(l[0] + 1e-4)), a = g.reduce((s, v) => s + v, 0) / N, sd = Math.sqrt(g.reduce((s, v) => s + (v - a) ** 2, 0) / N); L.sort((a, b) => a[0] - b[0]);
    const part = (u, v) => { const s = L.slice(N * u | 0, Math.ceil(N * v)); return [0, 1, 2].map(k => s.reduce((t, l) => t + l[1][k], 0) / s.length); };
    return { mean: m.map(v => v / N), log: [a, Math.max(sd, .03)], dark: part(0, .12), light: part(.88, 1), mid: part(.4, .6) };
  }
  function measure(tex, w, n = 64) { const rt = small(tex, w, n), px = new Uint8Array(n * n * 4); renderer.readRenderTargetPixels(rt, 0, 0, n, n, px); rt.dispose(); return reckon(px); }
  /** the same without waiting for the GPU */
  async function measureLater(tex, w, n = 64) { const rt = small(tex, w, n), px = new Uint8Array(n * n * 4); try { await renderer.readRenderTargetPixelsAsync(rt, 0, 0, n, n, px); } catch (e) { throw e || new Error('context lost'); } finally { rt.dispose(); } return reckon(px); }
  const loaded = n => textures.list().find(e => e.name === n);
  const wait3d = new THREE.Scene(), eye = new THREE.Camera();
  function material(d) {
    let mat = mats.get(d.frag); if (mat) return mat;
    mat = passMaterial(NOISE + d.frag, { uBand: { value: new THREE.Vector2(0, 1) }, uSrc: { value: null }, uA: { value: new THREE.Vector3() }, uB: { value: new THREE.Vector3() }, uC: { value: new THREE.Vector3() }, uSrcMean: { value: new THREE.Vector3(1, 1, 1) }, uStat: { value: new THREE.Vector2(0, 1) }, uCon: { value: 0 }, uChr: { value: 0 }, uOut: { value: 0 } });
    mats.set(d.frag, mat); return mat;
  }
  /** draw one of the parts of a texture; mipmaps are made with the last one */
  function draw(name, i = 0, parts = 1) {
    const d = DEFS[name], m = made.get(name), mat = material(d), u = mat.uniforms, h = m.rt.height, y0 = Math.round(h * i / parts), y1 = Math.round(h * (i + 1) / parts); u.uOut.value = d.out || 0; u.uCon.value = d.con || 0; u.uChr.value = d.chr || 0;
    if (d.src) { const s = loaded(d.src), st = stats[d.src] ||= measure(s.tex, Math.max(s.w, s.h)); u.uSrc.value = s.tex; u.uSrcMean.value.set(...st.mean); u.uStat.value.set(...st.log); }
    if (d.ramp) ['uA', 'uB', 'uC'].forEach((k, i) => u[k].value.set(...lin(d.ramp[i])));
    u.uBand.value.set(y0 / h, (y1 - y0) / h); m.rt.texture.generateMipmaps = i === parts - 1; pass(renderer, mat, m.rt, parts > 1 ? [0, y0, m.rt.width, y1 - y0] : null); renderer.setRenderTarget(null); m.live = i === parts - 1;
  }
  function make(name) {
    const d = DEFS[name], s = d.src && loaded(d.src), max = d.out === 1 ? quality.ntex : quality.tex, color = !d.out, w = d.n ? Math.min(d.n, max) : s.w, h = d.n ? w : s.h;
    const rt = new THREE.WebGLRenderTarget(w, h, { type: THREE.UnsignedByteType, format: THREE.RGBAFormat, depthBuffer: false, stencilBuffer: false, generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter, wrapS: THREE.RepeatWrapping, wrapT: THREE.RepeatWrapping, anisotropy: quality.aniso, colorSpace: color ? THREE.SRGBColorSpace : THREE.NoColorSpace });
    rt.texture.name = name; made.set(name, { rt, live: false, used: 0, mb: w * h * 4 * 1.33 / 1e6 }); if (color) textures.mean[name] = lin([1, 3, 5].map(i => parseInt(d.mean.slice(i, i + 2), 16)));
    textures.add(name, color ? 'color' : 'data', rt.texture, w, h);
  }
  const jobs = new Map();                                    // name -> promise: never the same texture twice
  async function slowly(n) {
    const mat = material(DEFS[n]), mesh = new THREE.Mesh(new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(new Float32Array(9), 3)), mat); wait3d.add(mesh);
    await renderer.compileAsync(mesh, eye, wait3d).catch(() => {}); wait3d.remove(mesh); mesh.geometry.dispose();
    const s = DEFS[n].src && loaded(DEFS[n].src); if (s && !stats[DEFS[n].src]) stats[DEFS[n].src] = await measureLater(s.tex, Math.max(s.w, s.h));
    const parts = { high: 4, mid: 6 }[quality.tier] || 8; if (!made.has(n)) make(n);
    for (let i = 0; i < parts; i++) { draw(n, i, parts); await ctx.nextFrame(); if (ctx.lost) throw new Error('context lost'); }
  }
  /** a loaded or made texture's body, dark and light parts as linear colours, for swatches */
  const colours = n => { const d = DEFS[n]; if (d) return [d.mean, d.dark, d.light].filter(Boolean).map(h => lin([1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16)))); const t = loaded(n); if (!t) return [[.8, .79, .77]]; const s = measure(t.tex, Math.max(t.w, t.h)); return [s.mid, s.dark, s.light]; };
  return {
    colours,
    /** made textures that are on the GPU now */ get live() { return [...made].filter(([, m]) => m.live).map(([n]) => n); },
    has: n => n in DEFS, defs: DEFS, measure, loaded,
    /** make what is missing. Returns null when all is ready now, or a promise when a picture must be fetched first; it fails when one cannot be fetched */
    need(names) {
      const wait = []; names = [...new Set(names.filter(Boolean))];
      for (const n of names) { const s = DEFS[n]?.src || (DEFS[n] ? null : n); if (s && !loaded(s)) wait.push(s); }
      if (wait.length) return Promise.all(wait.map(s => textures.want(s, /_[nr]$/.test(s) ? 'data' : 'color'))).then(ok => { if (ok.includes(false)) throw Object.assign(new Error('picture missing: ' + wait.filter((_, i) => !ok[i])), { code: 'network' }); return this.need(names); });
      const todo = []; for (const n of names) if (DEFS[n]) { const m = made.get(n); if (m?.live) m.used = ++clock; else todo.push(n); }
      if (!todo.length) return null;
      return (async () => { for (const n of todo) { if (!jobs.has(n)) { const j = slowly(n).finally(() => jobs.delete(n)); jobs.set(n, j); } await jobs.get(n); made.get(n).used = ++clock; } })();
    },
    /** give back the GPU memory of textures that no surface uses, oldest first; a few stay for going back and forth */
    trim(inUse) {
      const spare = [...made].filter(([n, m]) => m.live && !inUse.has(n)).sort((a, b) => b[1].used - a[1].used); let mb = quality.tier === 'low' ? 8 : quality.tier === 'mid' ? 24 : 110;
      for (const [, m] of spare) { mb -= m.mb; if (mb < 0) { m.rt.dispose(); m.live = false; } }
    },
    restore(inUse) { for (const [n, m] of made) { m.live = false; if (inUse.has(n)) draw(n); } },
    get memory() { return Math.round([...made.values()].reduce((s, m) => s + (m.live ? m.mb : 0), 0)); }
  };
}
