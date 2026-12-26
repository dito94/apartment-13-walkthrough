// The character of the third person: web/assets/person.glb with person.json (made in person/, clip names and speeds are read from there), lit by the light of the place where it stands.
// How it moves is in gait.js. Until the file is there nothing is drawn; a quiet figure without a face takes its place only if the file cannot be loaded.
// Interface (used by movement.js):
//   createPerson(ctx) -> {
//     object                 THREE.Object3D, origin between the feet, facing +z, metres; movement.js adds it to the scene, moves and turns it
//     load(url) -> Promise   fetch and prepare the model (and the .json beside it); called whenever third person is entered. true = he is there, false = no connection, a plain figure stands in: ask again. Never rejects
//     update(dt, speed)      each frame while it is seen and until a few seconds after the last step. true = draw again although nobody moves
//     room(id)               it entered a room (light)
//     light(dt)              each frame while it is seen, also long after it stands still; true while its light, its feet or its fading still change
//     shadow                 true = draws its own shadow on the floor, else movement.js draws a soft one
//     debug                  {gait, soles, state, skins, glow (light), U (uniforms)} for tests
//   }
import * as THREE from 'three';
import { createGait, readFigure } from './gait.js';
import { createCaster } from './cast.js';
import { createPersonLight } from './person-light.js';

const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v)), step = (a, b, x) => { x = clamp((x - a) / (b - a)); return x * x * (3 - 2 * x); };

/** DEPTH: the plane that leaves out the wall behind him (follow.js) must never cut him open. His depth is therefore written pixel by pixel: normal beyond the plane, and what
    lies before it is squeezed into the last bit of depth in front of the room, near before far, smoothly. (Done at the corners of the triangles, skin came through the jumper.) */
const SKIN = `precision highp float; precision highp sampler2D;
in vec3 position, normal; in vec2 uv; in vec4 skinIndex, skinWeight; uniform sampler2D boneTexture; uniform mat4 viewMatrix, projectionMatrix; out vec3 vP, vN; out vec2 vUv, vD;
mat4 bone(float i){ int w = textureSize(boneTexture, 0).x, j = int(i + .5)*4; ivec2 q = ivec2(j % w, j / w); return mat4(texelFetch(boneTexture, q, 0), texelFetch(boneTexture, q + ivec2(1, 0), 0), texelFetch(boneTexture, q + ivec2(2, 0), 0), texelFetch(boneTexture, q + ivec2(3, 0), 0)); }
void main(){ mat4 m = bone(skinIndex.x)*skinWeight.x + bone(skinIndex.y)*skinWeight.y + bone(skinIndex.z)*skinWeight.z + bone(skinIndex.w)*skinWeight.w; vec4 p = m*vec4(position, 1.); vP = p.xyz/p.w; vN = mat3(m)*normal; vUv = uv; gl_Position = projectionMatrix*(viewMatrix*vec4(vP, 1.));
  vD = gl_Position.zw; gl_Position.z = max(gl_Position.z, -.9999*gl_Position.w); }`;      // see DEPTH
const BODY = `uniform sampler2D uMap, uNrm, uOrm; uniform float uLod, uFade, uSeed, uFloor, uSpec; in vec2 vD;
void main(){
  float z = vD.x/vD.y + 1.; gl_FragDepth = clamp(.5*(z > .02 ? z : 4e-4/(.04 - z)), 0., 1.);
  vec4 tx = texture(uMap, vUv, uLod); float a = uFade;
#ifdef HAIR
  a *= clamp((tx.a - .42)/max(fwidth(tx.a), 1e-3) + .5, 0., 1.);
#endif
  if (a < .999) { a = clamp(a + (fract(52.9829189*fract(dot(gl_FragCoord.xy + uSeed*vec2(47., 17.), vec2(.06711056, .00583715)))) - .5)*.25*step(uFade, .999), 0., 1.); if (a < .03) discard; }
  Surf s; s.P = vP; s.Ng = normalize(vN)*(gl_FrontFacing ? 1. : -1.); s.V = normalize(cameraPosition - vP); s.N = s.Ng;
  vec3 n = texture(uNrm, vUv, uLod).xyz*2. - 1., dx = dFdx(vP), dy = dFdy(vP); vec2 ux = dFdx(vUv), uy = dFdy(vUv);
  vec3 px = cross(s.Ng, dx), py = cross(dy, s.Ng), T = py*ux.x + px*uy.x, B = py*ux.y + px*uy.y; float sg = dot(cross(dx, dy), s.Ng) < 0. ? -1. : 1., k = max(dot(T,T), dot(B,B)); if (k > 0.) { k = sg*inversesqrt(k); s.N = normalize(mat3(T*k, -B*k, s.Ng)*vec3(n.xy, max(n.z, .05))); }
  float y = vP.y - uFloor, ao = 1., rough = .8;
#ifndef HAIR
  vec3 orm = texture(uOrm, vUv, uLod).rgb; ao = mix(1., orm.r, .75); rough = orm.g;
#endif
  s.rough = calm(clamp(rough, .25, 1.), s.N); s.NoV = clamp(dot(s.N, s.V), .02, 1.); s.R = reflect(-s.V, s.N); s.F0 = vec3(.04);
  vec3 lm = around(s.N, y); lm *= 1. - .8*(.5 - .5*s.N.y)*exp(-max(y, 0.)*3.6);                          // close to the floor he stands in his own shadow
  lm = lm*ao + (lamps(vP, s.N, y) + sun(vP, s.N, s.Ng))*mix(1., ao, .5);
  s.lm = lm; vec3 f = brdfEnv(s.F0, s.rough, s.NoV), base = tx.rgb;
  vec3 c = base*lm*(1. - f) + (envSpecular(s)*f*ao*.7 + base*lm*.2*pow(1. - s.NoV, 3.))*uSpec;               // and the soft rim of knitted things
  finish(c, a);
}`;
// the shadow on the floor: tight under the shoes, wide and faint around the body, longer on the side away from the light
const SHADE_V = 'precision highp float; in vec3 position; uniform mat4 modelMatrix, viewMatrix, projectionMatrix; out vec2 q; void main(){ vec4 p = modelMatrix*vec4(position, 1.); q = p.xz; gl_Position = projectionMatrix*(viewMatrix*p); }';
const SHADE_F = `precision highp float; in vec2 q; layout(location=0) out vec4 o; uniform vec4 uFoot[2]; uniform vec2 uTurn[2], uMid, uAway; uniform float uFade;
void main(){ float k = 1.; for (int i = 0; i < 2; i++) { vec2 f = uTurn[i], d = q - uFoot[i].xy; float h = max(uFoot[i].z, 0.), t = clamp(dot(d, f), -.045, .165), r = max(length(d - f*t) - .036, 0.), s = .02 + h*.9; k *= 1. - .8/(1. + h*16.)*exp(-r*r/(2.*s*s)); }
  vec2 d = q - uMid; float l = length(d), D = max(l, .15), a = asin(.15/D)*.318*2.9/(2.9 + D*D)*(1. + 1.1*dot(d/max(l, .05), uAway)*smoothstep(.02, .3, l)); k *= 1. - clamp(a*1.25, 0., .5);
  o = vec4(0., 0., 0., (1. - k)*uFade*smoothstep(1.3, .9, l)); }`;

export function createPerson(ctx) {
  const { J, renderer, light, materials, quality } = ctx, glow = createPersonLight(ctx), object = new THREE.Group(), cast = createCaster(ctx); object.name = 'person'; let state = 'none', info = null, gait = null, fig = null, rigNode = null, bones = null, skins = [], tex = {}, mats = [], at = ctx.room, updated = false, dt_ = 0;
  const U = { uFade: { value: 0 }, uSeed: { value: 0 }, uFloor: { value: 0 }, uSpec: { value: 1 } };
  const L = { first: true, dip: 1, now: null }, D = { uFoot: { value: [new THREE.Vector4(), new THREE.Vector4()] }, uTurn: { value: [new THREE.Vector2(), new THREE.Vector2()] }, uMid: { value: new THREE.Vector2() }, uAway: { value: new THREE.Vector2() }, uFade: U.uFade };
  let shade = null, shown = 0, away = false, last = { x: 0, z: 0, r: 0 };

  /* ---- the model ---- */
  const get = async (url, how) => { for (let i = 0; ; i++) try { const r = await fetch(url); if (!r.ok) throw new Error(url + ' ' + r.status); return await r[how](); } catch (e) { if (i > 1) throw e; await new Promise(s => setTimeout(s, 400 * (i + 1))); } };
  let files = null, from = ''; const fetchAll = url => from === url && files ? files : (from = url, files = Promise.all([get(url, 'arrayBuffer'), get(url.replace(/\.glb$/, '.json'), 'json')]).catch(e => { files = null; throw e; }));
  async function picture(i, max) { const opt = { premultiplyAlpha: 'none', colorSpaceConversion: 'none' }, b = fig.images[fig.tex(i)]; let im = await createImageBitmap(b, opt); if (im.width > max) { let s = null; try { s = await createImageBitmap(b, { ...opt, resizeWidth: max, resizeHeight: max, resizeQuality: 'high' }); } catch { /* older Safari: keep it large */ } if (s) { im.close(); im = s; } } return im; }
  function texture(i, colour) {
    if (tex[i]) return tex[i].t; const t = new THREE.Texture(); t.flipY = false; t.colorSpace = colour ? THREE.SRGBColorSpace : THREE.NoColorSpace; t.anisotropy = quality.aniso; t.minFilter = THREE.LinearMipmapLinearFilter; tex[i] = { t, fill: async () => { const im = await picture(i, colour ? Math.min(quality.tex, 1024) : quality.ntex); t.image = im; t.needsUpdate = true; t.onUpdate = () => { im.close(); t.onUpdate = null; }; renderer.initTexture(t); } }; return t;
  }
  function build() {
    const clips = fig.clips.filter(c => info.clips[c.name]).map(c => ({ ...c, speed: info.clips[c.name].speed_mps })); if (!clips.some(c => c.speed === 0) || !clips.some(c => c.speed > 0)) throw new Error('person.json has no clip to stand or walk'); gait = createGait(fig.rig, clips);
    const { names, parent, rest } = fig.rig; bones = names.map((n, i) => { const b = new THREE.Bone(); b.name = n; b.position.fromArray(rest, i * 3); return b; }); rigNode = new THREE.Group(); parent.forEach((p, i) => (p < 0 ? rigNode : bones[p]).add(bones[i])); object.add(rigNode);
    const skeleton = new THREE.Skeleton(bones, names.map((_, i) => new THREE.Matrix4().fromArray(fig.bind, i * 16)));
    const g = glow.setup()(at), shader = BODY.replace('void main(){', glow.glsl + 'void main(){');
    for (const p of fig.parts) {
      const geo = new THREE.BufferGeometry(), put = (n, a, k, norm) => geo.setAttribute(n, new THREE.BufferAttribute(a, k, norm)), q = p.mat.pbrMetallicRoughness, hair = p.mat.alphaMode === 'MASK'; put('position', p.position, 3); put('normal', p.normal, 3, true); put('uv', p.uv, 2, true); put('skinIndex', p.joints, 4); put('skinWeight', p.weights, 4, true); geo.setIndex(new THREE.BufferAttribute(p.index, 1));
      const m = materials.custom(g, shader, { ...U, ...glow.uniforms, uMap: { value: texture(q.baseColorTexture.index, true) }, uNrm: { value: p.mat.normalTexture ? texture(p.mat.normalTexture.index) : ctx.textures.flatNormal }, uOrm: { value: q.metallicRoughnessTexture ? texture(q.metallicRoughnessTexture.index) : ctx.textures.white } }, { vertexShader: SKIN, side: p.mat.doubleSided ? THREE.DoubleSide : THREE.FrontSide, defines: hair ? { HAIR: 1 } : {}, alphaToCoverage: hair }); m.name = p.mat.name; mats.push(m);
      const s = new THREE.SkinnedMesh(geo, m); s.bindMode = 'detached'; s.bind(skeleton, new THREE.Matrix4()); s.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, .93, 0), 1.25); s.boundingBox = new THREE.Box3(new THREE.Vector3(-1, 0, -1), new THREE.Vector3(1, 1.9, 1)); s.name = 'person ' + p.mat.name; skins.push(s); object.add(s);
    }
    shade = new THREE.Mesh(new THREE.PlaneGeometry(2.6, 2.6).rotateX(-Math.PI / 2), new THREE.RawShaderMaterial({ glslVersion: THREE.GLSL3, vertexShader: SHADE_V, fragmentShader: SHADE_F, uniforms: D, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2, blending: THREE.CustomBlending, blendSrc: THREE.ZeroFactor, blendDst: THREE.OneMinusSrcAlphaFactor })); shade.renderOrder = -1; shade.position.y = .004; object.add(shade);
    fig.parts = null;
  }
  function standIn() {                                          // turned on a lathe: a long coat, shoulders, a neck gap and a head
    const S = { uEnv0: { value: new THREE.Vector3() }, uEnv1: { value: new THREE.Matrix3() }, uRoomE: { value: 1 } }, m = new THREE.RawShaderMaterial({ glslVersion: THREE.GLSL3, uniforms: S,
      vertexShader: 'precision highp float; in vec3 position, normal; uniform mat4 modelMatrix, viewMatrix, projectionMatrix; out vec3 vP, vN; void main(){ vec4 p = modelMatrix*vec4(position, 1.); vP = p.xyz; vN = mat3(modelMatrix)*normal; gl_Position = projectionMatrix*(viewMatrix*p); }',
      fragmentShader: 'precision highp float; in vec3 vP, vN; layout(location=0) out vec4 o; uniform vec3 uEnv0; uniform mat3 uEnv1; uniform float uRoomE; void main(){ vec3 n = normalize(vN), c = max(uEnv0 + uEnv1*n, uEnv0*.25)/max(dot(uEnv0, vec3(.2126, .7152, .0722)), 1e-5); o = vec4(uRoomE*mix(.45, 1., smoothstep(0., .5, vP.y))*vec3(.5, .47, .43)*c*mix(.62, 1.12, .5 + .5*n.y), 1.); }' });
    const body = new THREE.LatheGeometry(new THREE.SplineCurve([[.001, .012], [.11, .014], [.125, .03], [.135, .3], [.15, .7], [.165, 1.02], [.195, 1.26], [.19, 1.36], [.13, 1.435], [.05, 1.465], [.001, 1.47]].map(p => new THREE.Vector2(...p))).getPoints(48), 40).scale(1.12, 1, .78); body.computeVertexNormals(); const head = new THREE.Mesh(new THREE.SphereGeometry(.105, 32, 24).scale(.92, 1.16, 1), m); head.position.y = 1.625; object.add(new THREE.Mesh(body, m), head);
    U.stand = dt => { const w = light.roomU[at] || light.roomU.all, k = U.stood ? 1 - Math.exp(-dt * 4) : 1; U.stood = true; S.uEnv0.value.lerp(w.uEnv0.value, k); S.uEnv1.value.elements.forEach((v, i, m) => { m[i] = v + (w.uEnv1.value.elements[i] - v) * k; }); const e = w.uRoomE.value - S.uRoomE.value; S.uRoomE.value += e * k; return Math.abs(e) > .01 * w.uRoomE.value; };
  }
  async function load(url) {
    if (state === 'ready' || state === 'loading') return state === 'ready' || undefined; state = 'loading';
    try {
      const [buf, json] = await fetchAll(url); info = json; fig = readFigure(buf); object.clear(); U.stand = null; build(); await Promise.all(Object.values(tex).map(t => t.fill())); await renderer.compileAsync(object, ctx.camera, ctx.scene).catch(() => {});
      gait.reset(); L.first = true; shown = 0; state = 'ready'; return true;
    } catch (e) { console.warn('person', e); object.clear(); skins = []; mats = []; standIn(); state = 'failed'; return false; }
  }
  // the file is fetched early, when the page has nothing else to do, so that the first look at him needs no wait
  const early = () => { if (state !== 'none') return; if (!ctx.started || ctx.busy() || !light.settled || document.hidden) setTimeout(early, 1500); else fetchAll(ctx.assets.base + 'person.glb').catch(() => {}); }; if (!navigator.connection?.saveData) setTimeout(early, 4000);
  ctx.canvas.addEventListener('webglcontextrestored', () => { if (state !== 'ready') return; L.first = true; glow.lost(); for (const t of Object.values(tex)) t.fill().then(() => ctx.invalidate('person')); });
  ctx.on('mode', m => { if (m === 'third') { gait?.reset(); shown = 0; away = false; L.first = true; } });

  /* ---- moving ---- */
  const solid = m => !m.userData.dyn && m.userData.atlas >= 0 && !/^glass/.test(J.mats[m.userData.mat]?.special || '');
  /** rugs: height of the floor there, seen from the floor he stands on */
  const ground = (x, z) => { const y = object.position.y, h = cast(x, y + .2, z, 0, -1, 0, .3, solid), d = h ? .2 - h.t : 0; return Math.abs(d) < .04 ? d : 0; }, space = (x, z) => ctx.movement?.clearance(x, z) ?? 1;
  function move(dt) {
    const o = object.position, th = object.rotation.y, on = gait.update(dt, o.x, o.z, th, ground, space); last = { x: o.x, z: o.z, r: th };
    bones.forEach((b, i) => b.quaternion.fromArray(gait.q, i * 4)); bones[0].position.fromArray(gait.hip); const c = Math.cos(th), s = Math.sin(th), dx = gait.x - o.x, dz = gait.z - o.z; rigNode.position.set(dx * c - dz * s, 0, dx * s + dz * c); rigNode.rotation.y = gait.th - th;
    gait.feet.forEach((f, i) => { const v = new THREE.Vector3(0, 0, 1).applyQuaternion(new THREE.Quaternion(...f.q)), l = Math.hypot(v.x, v.z) || 1; D.uFoot.value[i].set(f.p[0], f.p[2], Math.min(...f.s.map(p => p[1])) - f.base, 0); D.uTurn.value[i].set(v.x / l, v.z / l); }); const [a, b] = gait.feet; D.uMid.value.set(gait.x * .5 + (a.p[0] + b.p[0]) * .25, gait.z * .5 + (a.p[2] + b.p[2]) * .25);
    return on;
  }
  function lit(dt) {
    const o = object.position; if (L.first) { glow.enter(at, mats); L.now = at; L.first = false; L.dip = 1; glow.step(dt, o, at, true); D.uAway.value.set(...glow.away); U.uSpec.value = 1; return true; }
    if (at !== L.now) { L.dip -= dt / .1; if (L.dip <= 0) { glow.enter(at, mats); L.now = at; L.dip = 0; } } else if (L.dip < 1) L.dip = Math.min(1, L.dip + dt / .16); U.uSpec.value = L.dip;      // the reflections of the next room: out, over, in again; the light itself is eased anyway
    const on = glow.step(dt, o, L.now, false); D.uAway.value.set(...glow.away); return on || L.dip < 1;
  }
  return {
    object, load, room(id) { at = id; }, get shadow() { return state === 'ready'; }, debug: { get gait() { return gait; }, glow, U, get info() { return info; }, get state() { return state; }, get soles() { return fig?.rig.soles; }, get skins() { return skins; } },
    update(dt) { if (state !== 'ready') return false; updated = true; dt_ = dt; return move(dt); },
    light(dt) {
      if (state === 'failed') return U.stand(dt); if (state !== 'ready') return false; let on = false; const o = object.position;
      if (!updated && (Math.abs(o.x - last.x) + Math.abs(o.z - last.z) > 1e-4 || Math.abs(object.rotation.y - last.r) > 1e-4 || gait.state.still < 3.4)) on = move(dt); updated = false; U.uFloor.value = o.y;
      if (lit(dt)) on = true;
      const near = ctx.movement?.follow.near ?? 2; if (near < .76) away = true; else if (near > .84) away = false;      // the camera is right behind his head: he goes, quickly and wholly, never half
      shown = clamp(shown + (away ? -dt / .1 : dt / .22)); const f = step(0, 1, shown) * step(.61, .66, near); if (Math.abs(f - U.uFade.value) > .002) on = true; U.uFade.value = f; if (shown < 1 && !away || shown > 0 && away) on = true; const cover = f < 1; for (const m of mats) if (!m.defines.HAIR && m.alphaToCoverage !== cover) m.alphaToCoverage = cover; if (cover) U.uSeed.value = (U.uSeed.value + 1) % 16;
      return on;
    }
  };
}
