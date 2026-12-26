// What one sees through the windows: an invented city seen from above (outside/*.webp, made by outside_city.py), sky, sun, clouds, haze and city lights for every hour. Indicative, not the real view.
// Four layers of a panorama (courtyard, near houses, blocks, horizon with hills) hold colour and light apart; each is hung on a ground plane and an upright cylinder at its own distance, so it shifts rightly
// when one walks. The light of sky, morning, noon and evening sun and of the lamps at night is mixed in the shader: moving a slider only changes uniforms.
// Everything is drawn on panels just outside the panes (ctx.world.windows), as a function of position and direction. A free dome would shine through every hairline gap of the model.
// Interface (used by engine.js and reflections.js, see README.md):
//   object            THREE.Object3D in the scene, hidden in plan mode
//   light(light)      the light changed: light.weights = {sky, am, pm, spots, acc} as rgb
//   update(dt, t)     -> true while something moves (the picture fades in once loaded; brightness follows the room like exposure)
//   radiance(dir)     -> [r,g,b] towards a unit vector, for the reflections of windows
//   restore()         after a lost context
import * as THREE from 'three';

const DIR = new URL('./outside/', import.meta.url).href, RAD = Math.PI / 180, NORTH = 11.31;       // plan-up is 11.31 degrees east of true north
const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v)), mix = (a, b, t) => a + (b - a) * t, smooth = (a, b, x) => { const t = clamp((x - a) / (b - a)); return t * t * (3 - 2 * t); }, lum = c => .2126 * c[0] + .7152 * c[1] + .0722 * c[2];
const toward = (az, el, v) => { const a = (az - NORTH) * RAD, e = el * RAD; return v.set(Math.sin(a) * Math.cos(e), Math.sin(e), -Math.cos(a) * Math.cos(e)); };       // true azimuth -> world
const HANG = [26, 70, 260, 6000];                                                                    // metres: where the four layers hang (courtyard, near, blocks, horizon)

const GLSL = `
uniform sampler2D tC, tA, tL, tN, tCloud; uniform vec4 uTex;             // sheet: width, height, pixels per degree, padding
uniform vec4 uBand[4]; uniform float uHang[4]; uniform vec4 uCen, uDist;  // band: first row, rows per degree, lowest, highest degree | cen: x, z, first heading, first column | dist: log scale, floor below, eye above
uniform vec4 uScale; uniform float uScaleN;
uniform vec3 uSky, uZen, uHor, uAm, uPm, uNoon, uNight, uGlow, uSunA, uSunP, uAmCol, uPmCol, uCloudCol; uniform float uDusk, uCloud, uGain, uVeil, uReady, uMaxRad, uHaze;
float luma(vec3 c){ return dot(c, vec3(.2126, .7152, .0722)); }
vec4 tap(sampler2D t, vec2 p){                                           // p in sheet pixels
#ifdef BICUBIC
  vec2 s = vec2(textureSize(t, 0)), q = p/uTex.xy*s - .5, i = floor(q), f = q-i, g = 1.-f;
  vec2 w0 = g*g*g/6., w1 = (4. + 3.*f*f*(f-2.))/6., w3 = f*f*f/6., w2 = 1.-w0-w1-w3, a = w0+w1, b = w2+w3, s0 = (i - .5 + w1/a)/s, s1 = (i + 1.5 + w3/b)/s;
  return (textureLod(t, s0, 0.)*a.x + textureLod(t, vec2(s1.x, s0.y), 0.)*b.x)*a.y + (textureLod(t, vec2(s0.x, s1.y), 0.)*a.x + textureLod(t, s1, 0.)*b.x)*b.y;
#else
  return textureLod(t, p/uTex.xy, 0.);
#endif
}
vec3 toLinear(vec3 c){ return mix(c/12.92, pow((c + .055)/1.055, vec3(2.4)), step(.04045, c)); }
/** clear sky without sun disc and clouds */
vec3 air(vec3 d){
  float h = max(d.y, 0.), k = 1.-exp(-h*3.6), a = max(dot(d, uSunA), 0.), p = max(dot(d, uSunP), 0.);
  vec3 c = mix(uHor, uZen, k);
  float low = exp(-h*7.); vec2 f = normalize(d.xz + 1e-5), s = normalize(uSunP.xz + 1e-5); float w = .5 + .5*dot(f, s);
  c += uAm*uAmCol*(.10*pow(a, 6.) + .35*pow(a, 60.)) + uPm*uPmCol*(vec3(1., .86, .66)*(.10*pow(p, 5.) + .45*pow(p, 60.)) + vec3(1., .60, .28)*.34*low*w*w*w);      // light scattered around the sun
  c += uDusk*(vec3(1., .42, .20)*exp(-h*11.)*pow(w, 3.) + vec3(.55, .26, .42)*exp(-h*5.)*w*w*.45);                         // after sunset
  return c + uGlow*exp(-h*9.);
}
vec3 heaven(vec3 d){
  vec3 c = air(d); float h = max(d.y, 0.);
  if (uCloud > 0.) { vec2 q = d.xz/(h + .16); float n = textureLod(tCloud, q*.085 + .13, 0.).r*.62 + textureLod(tCloud, q.yx*.21 + .4, 0.).r*.38, m = smoothstep(.47, .74, n)*smoothstep(.0, .12, h)*uCloud; float p = pow(max(dot(d, uSunP), 0.), 4.);
    c = mix(c, uCloudCol + uPm*uPmCol*(.10 + .30*p), m*.75); }
  float a = dot(d, uSunA), p = dot(d, uSunP);
  c += uAm*uAmCol*60.*smoothstep(.99988, .99998, a);                                                                    // out of focus like the rest; the low sun is a dim orange ball
  float low = smoothstep(.02, .22, uSunP.y); c += uPm*uPmCol*mix(vec3(1., .55, .22), vec3(1.), low)*mix(1.6, 60., low*low)*smoothstep(.99984, .99998, p)*smoothstep(-.012, .012, d.y);
  return c;
}
/** radiance along a ray that starts at o (world) */
vec3 outdoors(vec3 o, vec3 d){
  vec4 sum = vec4(0.); vec3 hz = air(normalize(vec3(d.x, .015, d.z)));
  if (uReady > 0. && d.y < .19) {
    vec2 e = o.xz - uCen.xy, dir = d.xz; float A = max(dot(dir, dir), 1e-6), B = dot(e, dir), ground = d.y < -1e-4 ? (o.y + uDist.y)/-d.y : 1e9;
    for (int i = 0; i < 4; i++) {
      float R = uHang[i], t = min(ground, (-B + sqrt(max(B*B - A*(dot(e, e) - R*R), 0.)))/A);
      vec3 P = o + d*t - vec3(uCen.x, uDist.z, uCen.y); float az = degrees(atan(P.x, -P.z)), el = degrees(atan(P.y, length(P.xz))); if (az < uCen.z - 90.) az += 360.;
      vec4 b = uBand[i]; if (el > b.w - .1) continue;
      vec2 p = vec2(uCen.w + max((az - uCen.z)*uTex.z, -2.), b.x + min((b.w - el)*b.y, (b.w - b.z)*b.y + 1.));
      vec3 a = tap(tA, p).rgb; float cov = a.g; if (cov < .006) continue;
      vec3 c = toLinear(tap(tC, p).rgb), l = vec3(0.), n = l; if (uNoon.g + uAm.r + uPm.r > 0.) { l = tap(tL, p).rgb; l *= l; } if (uNight.r > 0.) n = tap(tN, p).rgb; float sky = a.b*a.b*uScale.x;
      vec3 q = c*(uSky*sky + uNoon*(l.g*uScale.y) + uAm*(l.r*uScale.z) + uPm*(l.b*uScale.w)) + n*n*uScaleN*uNight;
      float far = 8.*exp(a.r*uDist.x), fog = 1.-exp(-far/uHaze);
      q = q*(1.-fog) + hz*fog*cov;
      sum += vec4(q, cov)*(1.-sum.a); if (sum.a > .995) break;
    }
  }
  vec3 far = heaven(d); if (d.y < .002) far = mix(far, mix(uHor*.42, hz, exp(d.y*16.)), smoothstep(.002, -.004, d.y));                    // ground of the plain gradient: until the pictures are here, and under their lower edge
  vec3 c = mix(far, sum.rgb + far*(1.-sum.a), uReady);
  return mix(c, hz, uVeil)*uGain;
}
vec4 cap(vec3 c, float a){ return vec4(max(c, 0.)*min(1., uMaxRad/max(max(c.r, max(c.g, c.b)), 1e-4)), a); }
`;
const HEAD = 'precision highp float; precision highp sampler2D; layout(location=0) out vec4 oC; uniform vec3 cameraPosition;\n';

export function createOutside(ctx) {
  const { world, quality } = ctx, V3 = (...a) => ({ value: new THREE.Vector3(...a) }), V4 = (...a) => ({ value: new THREE.Vector4(...a) }), blank = new THREE.DataTexture(new Uint8Array([0, 0, 0, 255]), 1, 1); blank.needsUpdate = true;
  const U = {
    tC: { value: blank }, tA: { value: blank }, tL: { value: blank }, tN: { value: blank }, tCloud: { value: clouds() }, uTex: V4(1, 1, 9, 4), uBand: { value: [0, 1, 2, 3].map(() => new THREE.Vector4(0, 1, 0, -90)) }, uHang: { value: HANG }, uDist: V4(1, 18, 1.6, 0), uScale: V4(1, 1, 1, 1), uScaleN: { value: 1 },
    uSky: V3(1, 1, 1), uZen: V3(1, 1, 1), uHor: V3(1, 1, 1), uAm: V3(), uPm: V3(), uNoon: V3(), uNight: V3(), uGlow: V3(), uSunA: V3(0, 1, 0), uSunP: V3(0, 1, 0), uAmCol: V3(9.5, 8.6, 7), uPmCol: V3(7.6, 5.3, 3.2), uCloudCol: V3(1, 1, 1),
    uDusk: { value: 0 }, uCloud: { value: 1 }, uGain: { value: 1 }, uVeil: { value: 0 }, uReady: { value: 0 }, uHaze: { value: 20000 }, uMaxRad: ctx.materials.shared.uMaxRad
  };
  const sides = { W: V4(-1.6, 3.2, 170, 4), E: V4(10.6, 1.9, 10, 1812) }, defines = quality.bicubic ? { BICUBIC: 1 } : {}, group = new THREE.Group(); group.name = 'outside';
  const material = (vertex, fragment, uniforms, rest = {}) => new THREE.RawShaderMaterial({ glslVersion: THREE.GLSL3, defines: { ...defines }, uniforms: { ...U, ...uniforms }, vertexShader: vertex, fragmentShader: HEAD + GLSL + fragment, ...rest });

  /* ---- panels: 4 cm behind each pane and larger, so that no slanted look past the frame ends in black. The outer half of the wall (reveal, sill) and the house's own front beside the terrace are worked out per pixel ---- */
  const VP = 'precision highp float; in vec3 position; uniform mat4 modelMatrix, viewMatrix, projectionMatrix; out vec3 vP; out vec2 vQ; void main(){ vec4 p = modelMatrix*vec4(position, 1.); vP = p.xyz; vQ = position.xy; gl_Position = projectionMatrix*(viewMatrix*p); }';
  const FP = `in vec3 vP; in vec2 vQ; uniform vec4 uOpen; uniform vec3 uOut, uRight; uniform vec4 uFront;      // open: half width, half height, depth of the reveal | front: x of the house front, first z, last z, on
vec3 lit(vec3 n, float ao){                                                                                     // plaster: sky from the open side, sun where it can reach
  float s = dot(uSunP, uOut) > 0. ? max(dot(n, uSunP), 0.) : 0., m = dot(uSunA, uOut) > 0. ? max(dot(n, uSunA), 0.) : 0.;
  return mix(uHor, uZen, .4)*(.44 + .16*n.y)*ao + uPm*uPmCol*s*smoothstep(-.02, .05, uSunP.y) + uAm*uAmCol*m + uNoon*(.10 + .25*max(n.y, 0.))*3. + uGlow*.6; }
void main(){
  vec3 d = normalize(vP - cameraPosition), up = vec3(0., 1., 0.); float z = max(dot(d, uOut), 1e-3); vec2 s = vec2(dot(d, uRight), d.y)/z;
  vec2 q = vQ + s*uOpen.z, over = abs(q) - uOpen.xy, w = max(fwidth(q), 1e-4); vec3 c;
  float hit = max(smoothstep(-w.x, w.x, over.x), smoothstep(-w.y, w.y, over.y));
  if (hit < .999) {
    float front = 0.; c = vec3(0.);
    if (uFront.w > .5) {                                                                           // the front of this house, seen sideways from the terrace and the small room
      float t = (uFront.x - vP.x)/max(d.x, 1e-3); vec3 p = vP + d*t; vec2 g = vec2(p.z - 1.70, p.y - 1.79), aa = max(fwidth(g), .002);
      front = d.x < 1e-3 || t < 0. ? 0. : (1.-smoothstep(-aa.y, aa.y, p.y - 6.3))*smoothstep(-aa.x, aa.x, p.z - uFront.y)*(1.-smoothstep(-aa.x, aa.x, p.z - uFront.z));      // soft edges: the eaves run slantwise through the picture
      if (front > 0.) {
        vec2 k = vec2(5.9, 3.12), e = abs(g - k*floor(g/k + .5)), f = aa;                   // windows like the bedroom's, floor by floor
        float a = 1.-max(smoothstep(-f.x, f.x, e.x - 1.02), smoothstep(-f.y, f.y, e.y - .80)), b = 1.-max(smoothstep(-f.x, f.x, abs(e.x - .5) - .43), smoothstep(-f.y, f.y, e.y - .70));
        vec2 id = floor(g/k + .5); float lamp = fract(sin(dot(id, vec2(12.99, 78.23)))*43758.5); vec2 in2 = g - k*id; lamp = id == vec2(0.) || lamp > .34 ? 0. : (.10 + lamp)*(fract(lamp*37.) > .5 == in2.x > 0. ? .35 : 1.)*(.75 + .35*in2.y);      // some neighbours are at home, half a curtain drawn
        vec3 n = vec3(-1., 0., 0.), wall = vec3(.55, .48, .37)*(.94 + .06*sin(p.y*2.01 + 1.)*sin(p.z*.7))*lit(n, 1.); vec3 r = reflect(d, n);
        wall *= 1.-.45*smoothstep(6.02, 6.10, p.y); c = mix(wall, vec3(.72)*lit(n, .8), a); c = mix(c, vec3(.03)*lit(n, .6) + air(vec3(r.x, abs(r.y) + .05, r.z))*(.05 + .8*pow(1.-abs(d.x), 5.)) + uNight*vec3(1., .60, .30)*lamp, b); c = mix(c, air(vec3(d.x, .02, d.z)), uVeil)*uGain;
      }
    }
    if (front < .999) c = mix(outdoors(vP, d), c, front);
  }
  if (hit > .001) {
    bool side = over.x > over.y; float edge = side ? (uOpen.x - abs(vQ.x))/max(abs(s.x), 1e-4) : (uOpen.y - abs(vQ.y))/max(abs(s.y), 1e-4), k = clamp(edge/max(uOpen.z, .01), 0., 1.);        // 0 at the frame, 1 at the front
    vec3 n = side ? -sign(q.x)*uRight : -sign(q.y)*up, r = vec3(side ? .62 : q.y < 0. ? .55 : .5)*lit(n, .45 + .55*k)*mix(1., uGain, .5);
    c = hit > .999 ? r : mix(c, r, hit);
  }
  oC = cap(c, 1.);
}`;
  for (const w of world.windows) {
    const side = w.out.x > .5 ? 'E' : 'W', terr = w.room === 'terr', north = w.out.z < -.3, south = w.out.z > .3;
    const mat = material(VP, FP, { uCen: sides[side], uOut: { value: w.out }, uRight: { value: w.right }, uOpen: V4(w.w / 2 + .07, w.h / 2 + .075, terr ? .13 : .085, 0), uFront: V4(south ? -1.55 : -.30, south ? w.center.z + .15 : -38, south ? 46 : 3.27, north || south ? 1 : 0) }, { side: THREE.DoubleSide });
    const m = new THREE.Mesh(new THREE.PlaneGeometry(w.w + .5, w.h + .5), mat); m.position.copy(w.center).addScaledVector(w.out, .04); m.name = 'view ' + w.room;
    m.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(w.right, new THREE.Vector3(0, 1, 0), w.right.clone().cross(new THREE.Vector3(0, 1, 0)))); m.updateMatrix(); m.matrixAutoUpdate = false; group.add(m);
  }

  /* ---- sheer blinds: a few percent of what is behind passes straight through the weave. Added on top of the blind's own baked glow ---- */
  const VB = 'precision highp float; in vec3 position; uniform mat4 modelMatrix, viewMatrix, projectionMatrix; out vec3 vP; void main(){ vec4 p = modelMatrix*vec4(position, 1.); vP = p.xyz; gl_Position = projectionMatrix*(viewMatrix*p); }';
  const FB = `in vec3 vP; uniform vec3 uOut, uRight, uAt; uniform vec4 uOpen; uniform float uThin;
void main(){ vec3 d = normalize(vP - cameraPosition); float z = dot(d, uOut); if (z < .05) discard;
  vec3 g = vP + d*(dot(uAt - vP, uOut)/z) - uAt; vec2 q = vec2(dot(g, uRight), g.y), e = uOpen.xy - abs(q); float bar = smoothstep(.0, .05, abs(q.x) - .03), a = smoothstep(.02, .07, e.x)*smoothstep(.02, .07, e.y)*bar;      // panes only: frame and middle post stay dark
  oC = cap(outdoors(vP, d)*uThin*a*smoothstep(.05, .5, z), 0.); }`;
  const veils = [];
  for (const [name, thin] of [['blind_white', .10], ['blind_linen', .06]]) for (const src of world.meshes.filter(m => m.userData.mat === name)) {
    const b = src.geometry.boundingBox, mid = b.getCenter(new THREE.Vector3()), w = world.windows.filter(w => w.room === src.userData.room).sort((p, q) => p.center.distanceTo(mid) - q.center.distanceTo(mid))[0]; if (!w) continue;
    const m = new THREE.Mesh(src.geometry, material(VB, FB, { uCen: sides[w.out.x > .5 ? 'E' : 'W'], uOut: { value: w.out }, uRight: { value: w.right }, uAt: { value: w.center }, uOpen: V4(w.w / 2, w.h / 2, 0, 0), uThin: { value: thin } }, { transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -2, blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor }));
    m.name = 'through ' + name; m.matrixAutoUpdate = false; m.renderOrder = 1; m.visible = src.visible; veils.push([m, src]); group.add(m);
  }
  group.updateMatrixWorld(true); ctx.scene.add(group);

  /* ---- pictures ---- */
  const size = { tC: quality.tier === 'low' ? 'l' : 'h', tA: quality.tier === 'low' ? 'l' : 'h', tL: quality.tier === 'high' ? 'h' : 'l', tN: quality.tier === 'high' ? 'h' : 'l' }, file = { tC: 'c', tA: 'a', tL: 'l', tN: 'n' }, blobs = {};
  let fade = 0, loaded = false;
  async function fill() {
    const get = async f => { for (let i = 0; ; i++) try { const r = await fetch(DIR + f); if (!r.ok) throw new Error(f + ' ' + r.status); return r; } catch (e) { if (i >= 2) throw e; await new Promise(s => setTimeout(s, 500 * (i + 1))); } };
    const info = blobs.info ||= await (await get('outside.json')).json();
    const im = await Promise.all(Object.keys(file).map(async k => { blobs[k] ||= await (await get(`${file[k]}_${size[k]}.webp`)).blob(); return [k, await createImageBitmap(blobs[k], { premultiplyAlpha: 'none', colorSpaceConversion: 'none' })]; }));
    for (const [k, bitmap] of im) {
      const old = U[k].value, t = new THREE.Texture(bitmap); t.flipY = false; t.generateMipmaps = false; t.minFilter = t.magFilter = THREE.LinearFilter; t.colorSpace = THREE.NoColorSpace; t.needsUpdate = true;
      if (!ctx.lost) await ctx.nextFrame(); ctx.renderer.initTexture(t); bitmap.close(); U[k].value = t; if (old !== blank) old.dispose();
    }
    U.uTex.value.set(info.w, info.h, info.ppd, info.pad); U.uDist.value.set(Math.log(info.dist[1] / info.dist[0]), info.floor, info.eye, 0); const s = info.scale; U.uScale.value.set(s.sky / 3.2, s.noon, s.am, s.pm); U.uScaleN.value = s.n;
    ['close', 'near', 'mid', 'far'].forEach((n, i) => { const b = info.bands[n]; U.uBand.value[i].set(b.y, b.rows, b.e0, b.e1); });
    let x = info.pad; for (const k of ['W', 'E']) { const [a, b] = info.head[k]; sides[k].value.set(info.cen[k][0], info.cen[k][1], a, x); x += (b - a) * info.ppd + 2 * info.pad; }
    loaded = true; ctx.invalidate();
  }
  // the pixels of the sheets are not kept: once the context is gone, show the plain sky until they are back
  function drop() { for (const k in file) U[k].value = blank; U.tCloud.value.needsUpdate = blank.needsUpdate = true; fade = 0; U.uReady.value = 0; loaded = false; }
  ctx.canvas.addEventListener('webglcontextlost', drop);
  let fails = 0, timer = 0, filling = null;
  /** one try, then again after growing pauses and as soon as the connection is back */
  const ask = () => filling ||= fill().then(() => { fails = 0; }, e => { console.warn('view from the windows:', e); clearTimeout(timer); timer = setTimeout(() => { if (!loaded) ask(); }, [3, 8, 20, 60][Math.min(fails++, 3)] * 1000); }).finally(() => { filling = null; });
  addEventListener('online', () => { if (!loaded) { clearTimeout(timer); ask(); } });
  ctx.pending++; ask().finally(() => { ctx.pending--; });

  /* ---- light ---- */
  const want = { gain: 1, veil: 0 }, sky = [0, 0, 0]; let last = null, day = 1;
  const set = (u, c, k = 1) => u.value.set(c[0] * k, c[1] * k, c[2] * k);
  function light(l) {
    const w = l.weights, y = lum(w.sky), t = l.raw ? null : ctx.state.time, dim = .12 + .88 * smooth(.03, .16, y), am = lum(w.am), pm = Math.max(...w.pm);       // after dusk the baked sky light is kept a little brighter than nature, so that dark rooms stay readable; the sky one sees is not
    for (let k = 0; k < 3; k++) sky[k] = w.sky[k] * dim * 3.2;
    const dark = 1 - smooth(.04, .3, y + pm * .3), clear = 1 - .5 * smooth(.2, 1, am);
    set(U.uSky, sky); U.uHor.value.set(sky[0] * .90, sky[1] * .95, sky[2] * 1.03); U.uZen.value.set(sky[0] * .30, sky[1] * .50, sky[2] * .92);
    U.uCloudCol.value.set(sky[0] * 1.06, sky[1] * 1.06, sky[2] * 1.08); U.uCloud.value = .85 * clear * (1 - .5 * dark);
    U.uAm.value.set(...w.am); U.uPm.value.set(...w.pm); const noon = smooth(.55, 1, y) * (1 - smooth(0, .8, am)) * (1 - smooth(0, .7, pm)) * .62; U.uNoon.value.setScalar(noon);
    U.uGlow.value.set(.030, .017, .009).multiplyScalar(dark); U.uNight.value.set(1, .86, .72).multiplyScalar(dark * .9); if (dark > 0) { U.uZen.value.x += .0012 * dark; U.uZen.value.y += .0022 * dark; U.uZen.value.z += .0065 * dark; }
    // the discs follow the clock; the baked patches of sun in the rooms stand still at 08:30 and 19:30
    if (t === null) { toward(82.4, 26.7, U.uSunA.value); toward(287.6, 15.2, U.uSunP.value); U.uDusk.value = 0; }
    else { const a = clamp(t / .3), p = clamp((t - .36) / .3), s = clamp((t - .66) / .16); toward(82.4 + 24 * a, 26.7 + 26 * a, U.uSunA.value); toward(mix(262, 287.6, p) + 9 * s, mix(44, 15.2, p) - 17.5 * s, U.uSunP.value); U.uDusk.value = .5 * smooth(.64, .76, t) * (1 - smooth(.82, .97, t)); }
    day = 1 - dark; last = l;
  }
  /** A camera set for the room burns the view out by day; on the terrace it is set for the view. At night in a dark room it is not opened as far for the city's lights as for the walls. */
  function aim() {
    if (!last) return; const { ev, out } = ctx.eye.now, y = lum(sky) * .95, white = 6.5 / Math.max(y * 2 ** ev, 1e-3), pm = Math.max(...last.weights.pm), low = Math.sqrt(pm);
    want.gain = mix(2 ** (-.8 * Math.max(0, ev - 3.2)), mix(mix(clamp(white, 1, 2.6), .62, low), .44, out), day); want.veil = mix(mix(.25, .07, low), .03, out) * day;      // towards the evening sun the colours count more than the burnt-out look
    if (ctx.cam.view) return; const e = ctx.cam.eye; let n = 9; for (const w of ctx.world.windows) { const c = w.box ? w.box.getCenter(new THREE.Vector3()) : w.at || w.center; if (c) n = Math.min(n, Math.hypot(c.x - e.x, c.z - e.z)); }
    const near = 1 - smooth(.9, 2.6, n); want.gain *= 1 - .45 * near * day; want.veil *= 1 - .75 * near;      // right at the pane one sees the city, not a white window
  }

  return {
    object: group, light, U,
    radiance(d) {
      const h = Math.max(d.y, 0), k = 1 - Math.exp(-h * 3.6), v = (u, i) => u.value.getComponent(i), p = Math.max(0, d.x * v(U.uSunP, 0) + d.y * v(U.uSunP, 1) + d.z * v(U.uSunP, 2)), a = Math.max(0, d.x * v(U.uSunA, 0) + d.y * v(U.uSunA, 1) + d.z * v(U.uSunA, 2)), g = U.uGain.value, city = smooth(.01, -.12, d.y);
      return [0, 1, 2].map(i => { const s = mix(v(U.uHor, i), v(U.uZen, i), k) + v(U.uAm, i) * v(U.uAmCol, i) * .10 * a ** 6 + v(U.uPm, i) * v(U.uPmCol, i) * .12 * p ** 5 + v(U.uGlow, i) * Math.exp(-h * 9), c = [.13, .13, .09][i] * (v(U.uSky, i) + 3 * v(U.uNoon, i) * 3 + 2 * (v(U.uAm, i) + v(U.uPm, i))) + .02 * v(U.uNight, i); return mix(mix(s, c, city), v(U.uHor, i), U.uVeil.value) * g; });
    },
    update(dt) {
      let on = false; for (const [m, src] of veils) m.visible = src.visible;
      aim(); for (const [u, v] of [[U.uGain, want.gain], [U.uVeil, want.veil]]) if (Math.abs(v - u.value) > .002) { u.value = v; on = true; }      // follows ctx.eye, which is smooth already
      if (loaded && fade < 1) { fade = Math.min(1, fade + dt / .6); U.uReady.value = fade * fade * (3 - 2 * fade); on = true; if (fade === 1) ctx.reflections.light?.(ctx.light); }      // polished floors mirror the real view now, not the plain sky
      return on;
    },
    async restore() { drop(); await filling; await ask(); if (last) light(last); }
  };
}

/** tileable soft noise for thin clouds */
function clouds() {
  const N = 256, a = new Float32Array(N * N); let seed = 7; const rnd = () => (seed = seed * 16807 % 2147483647) / 2147483647;
  for (let o = 0, f = 4, k = 1; o < 6; o++, f *= 2, k *= .55) { const g = Float32Array.from({ length: f * f }, rnd), s = f / N; for (let y = 0; y < N; y++) { const Y = y * s, j = Y | 0, v = Y - j, V = v * v * (3 - 2 * v), r0 = j * f, r1 = (j + 1) % f * f; for (let x = 0; x < N; x++) { const X = x * s, i = X | 0, u = X - i, T = u * u * (3 - 2 * u), i1 = (i + 1) % f; a[y * N + x] += k * ((g[r0 + i] * (1 - T) + g[r0 + i1] * T) * (1 - V) + (g[r1 + i] * (1 - T) + g[r1 + i1] * T) * V); } } }
  let lo = 1e9, hi = -1e9; for (const v of a) { lo = Math.min(lo, v); hi = Math.max(hi, v); }
  const d = new Uint8Array(N * N); for (let i = 0; i < d.length; i++) d[i] = (a[i] - lo) / (hi - lo) * 255;
  const t = new THREE.DataTexture(d, N, N, THREE.RedFormat); t.wrapS = t.wrapT = THREE.RepeatWrapping; t.minFilter = t.magFilter = THREE.LinearFilter; t.needsUpdate = true; return t;
}
