// The light on the character: what comes from the room around him (its probe, looked up for every direction from where he stands), the nearest lamps one by one, and the low sun.
// Checked against path-traced pictures of the same figure at the same place, eight cases, by head, chest and legs. Living room by day and night, kitchen by day, bathroom: within 0.3 stop. Bedroom in the evening sun: head 0.4 too bright.
// With every lamp off it is weaker: kitchen up to 0.8 too bright on the side of the window, small room 0.7 to 1.5 too dark. Lamps and outer walls come from lamps.js: run web/dev/lamps.py again when they change in scene.py.
// createPersonLight(ctx) -> {
//   glsl                 GLSL: uniforms and  vec3 around(n, y)  lamps(P, n, y)  sun(P, N, Ng)  = light arriving there, as radiance of a white surface; y = height over his floor
//   uniforms             values for them, to be spread into a material made with ctx.materials.custom
//   setup(make)          makes the pass that needs the uniforms of a room
//   enter(id, mats)      the materials follow him into a room
//   step(dt, p, whole)   p = place of his feet. whole = everything at once (he has just appeared). true while something still changes
//   away                 [x, z]: where his shadow leans to
// }
import * as THREE from 'three';
import { LAMPS, SHELL } from './lamps.js';
import { createCaster } from './cast.js';
import { pass, target } from './gpu.js';

const N = 8, SPAN = 16, LEVELS = [.35, 1.05, 1.58], clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v)), fall = (dt, t) => 1 - Math.exp(-dt / t), step3 = x => { x = clamp(x); return x * x * (3 - 2 * x); };
const FLAT = 'in vec3 position; void main(){ gl_Position = vec4(position.xy, 0., 1.); }';
// 16 x 8 directions at two heights. Every direction of the half sphere is corrected for the shape of the room on its own, and lobes this narrow also see through doorways to what is really there; one wide lookup does neither
const GATHER = `uniform vec4 uAt;
void main(){ ivec2 q = ivec2(gl_FragCoord.xy); float az = (float(q.x) + .5)/${SPAN}.*6.2831853 - 3.1415927, po = float(q.y % 8)/7.*3.1415927; vec3 n = vec3(cos(az)*sin(po), cos(po), sin(az)*sin(po)), P = uAt.xyz + vec3(0., q.y < 8 ? .5 : 1.45, 0.) + n*.1, c = vec3(0.);
  vec3 t = normalize(abs(n.y) < .9 ? cross(n, vec3(0., 1., 0.)) : cross(n, vec3(1., 0., 0.))), b = cross(n, t); for (int i = 0; i < 64; i++) { float u = (float(i) + .5)/64., f = float(i)*2.3999632, r = sqrt(u); c += roomLight(P, normalize(t*(r*cos(f)) + b*(r*sin(f)) + n*sqrt(1. - u)), .28); }
  oC = vec4(c/64., uAt.w); }`;
const GLSL = `uniform sampler2D uAround; uniform highp sampler2D uSunMap; uniform mat4 uSunM; uniform vec4 uSunI, uLp[${N}], uLc[${N}], uLd[${N}]; uniform vec3 uLv[${N}];
vec3 around(vec3 n, float y){ vec2 q = vec2(atan(n.z, n.x)*.15915494 + .5, (acos(clamp(n.y, -1., 1.))*.31830989*7. + .5)/16.); return mix(textureLod(uAround, q, 0.).rgb, textureLod(uAround, q + vec2(0., .5), 0.).rgb, smoothstep(.4, 1.5, y)); }
vec3 lamps(vec3 P, vec3 n, float y){ vec3 c = vec3(0.); for (int i = 0; i < ${N}; i++) { vec4 l = uLc[i]; if (l.r <= 0.) continue; vec3 d = uLp[i].xyz - P; float q = dot(d, d); d *= inversesqrt(q); float nl = dot(n, d); if (nl <= 0.) continue; float g = -dot(d, uLd[i].xyz), a = uLd[i].w < .5 ? smoothstep(0., 1., (g - l.a)/((1. - l.a)*.75)) : uLd[i].w < 1.5 ? 1. : 4.*max(g, 0.);
  vec3 v = uLv[i]; c += l.rgb*(a*nl/max(q, uLp[i].w)*(y < ${LEVELS[1]} ? mix(v.x, v.y, smoothstep(${LEVELS[0]}, ${LEVELS[1]}, y)) : mix(v.y, v.z, smoothstep(${LEVELS[1]}, ${LEVELS[2]}, y)))); } return c; }
vec3 sun(vec3 P, vec3 N, vec3 Ng){ if (uSunI.w < 0.) return vec3(0.); vec3 to = uSunDir[int(uSunI.w)]; float nl = dot(N, to); if (nl <= 0. || dot(Ng, to) <= 0.) return vec3(0.); vec3 q = (uSunM*vec4(P + Ng*.012, 1.)).xyz; vec2 px = 1./vec2(textureSize(uSunMap, 0)); float v = 0., w = 0.;
  vec2 f = fract(q.xy/px - .5), o = (floor(q.xy/px - .5) + .5)*px; for (int j = -1; j <= 2; j++) for (int i = -1; i <= 2; i++) { vec2 k = vec2(i, j) - f, h = max(1. - abs(k)*.5, 0.); float a = h.x*h.y; v += a*step(q.z - .0008, textureLod(uSunMap, o + vec2(i, j)*px, 0.).r); w += a; } return uSunI.rgb*(nl*.31830989*v/w); }
`;

export function createPersonLight(ctx) {
  const { J, renderer, light, materials, quality, world } = ctx, cast = createCaster(ctx), v4 = () => Array.from({ length: N }, () => new THREE.Vector4()), rt = target(SPAN, 16); rt.texture.wrapS = THREE.RepeatWrapping;
  const U = { uAround: { value: rt.texture }, uSunMap: { value: null }, uSunM: { value: new THREE.Matrix4() }, uSunI: { value: new THREE.Vector4(0, 0, 0, -1) }, uLp: { value: v4() }, uLc: { value: v4() }, uLd: { value: v4() }, uLv: { value: Array.from({ length: N }, () => new THREE.Vector3()) } }, away = [0, 0]; let gather = null, now = null, left = 0, key = '', kept = null, turn = 0;

  /* ---- the room ---- */
  const atlasOf = id => { const m = world.meshes.find(m => m.userData.room === id && m.userData.atlas >= 0 && !m.userData.dyn); return m ? m.userData.atlas : 2; }, group = id => ({ room: id, atlas: atlasOf(id), mat: 'person', dyn: '' });
  function enter(id, mats) { now = materials.surfaceUniforms(group(id)); for (const m of [...mats, gather]) { Object.assign(m.uniforms, now); m.uniformsNeedUpdate = true; } }
  function look(p, k) { gather.uniforms.uAt.value.set(p.x, p.y, p.z, k); gather.uniformsNeedUpdate = true; pass(renderer, gather, rt); renderer.setRenderTarget(null); }

  /* ---- the lamps ---- */
  const all = LAMPS.filter(l => J.lights.some(j => Math.hypot(j.pos[0] - l[0], j.pos[1] - l[1], j.pos[2] - l[2]) < .05)).map(l => { const j = J.lights.find(j => Math.hypot(j.pos[0] - l[0], j.pos[1] - l[1], j.pos[2] - l[2]) < .05); return { p: l, layer: j.layer === 'spots' ? 'spots' : 'acc', var: j.var, cos: Math.cos(l[7] * Math.PI / 360), room: null, gain: 0, seen: [0, 0, 0], ray: [0, 0, 0], est: 0, slot: -1, fresh: true }; }), slots = Array(N).fill(null);
  const thin = m => { const d = J.mats[m.userData.mat]; return !d.em && !d.tl && !/^glass/.test(d.special || '') && m.userData.flag !== 2; };
  function lamps(dt, o, whole) {
    let more = false; for (const l of all) {
      const [x, y, z, kind, W, , d] = l.p; l.room ??= ctx.roomAt(x, z) || 'liv'; const dx = x - o.x, dy = y - o.y - 1.2, dz = z - o.z, q = Math.max(dx * dx + dy * dy + dz * dz, .05), r = Math.sqrt(q), g = -(dx * d[0] + dy * d[1] + dz * d[2]) / r, w = light.weightsOf(l.room)[l.layer], a = kind === 0 ? step3((g + .25 - l.cos) / ((1 - l.cos) * .75)) : kind === 1 ? 1 : 4 * Math.max(g, .1);      // the cone a little wider: parts of him may be in it
      l.w = w; l.est = l.var && l.var !== ctx.dining ? 0 : W * Math.max(...w) * a / q;
    }
    const best = all.filter(l => l.est > .02).sort((a, b) => b.est * (b.slot >= 0 ? 1.3 : 1) - a.est * (a.slot >= 0 ? 1.3 : 1)).slice(0, N), rays = [];
    for (const l of best) { if (l.slot < 0) { const s = slots.indexOf(null); if (s < 0) continue; slots[s] = l; l.slot = s; l.fresh = true; } for (let k = 0; k < 3; k++) rays.push([l, k]); }
    const see = ([l, k]) => { const x = o.x, y = o.y + LEVELS[k], z = o.z, dx = l.p[0] - x, dy = l.p[1] - y, dz = l.p[2] - z, r = Math.hypot(dx, dy, dz), far = r - .14; l.ray[k] = far <= .1 || !cast(x, y, z, dx / r, dy / r, dz / r, far, thin) ? 1 : 0; };
    if (whole) rays.forEach(see); else { for (const q of rays) if (q[0].fresh) see(q); for (let i = Math.min(6, rays.length); i > 0; i--) see(rays[turn = (turn + 1) % rays.length]); } for (const [l] of rays) l.fresh = false;
    let X = 0, Z = 0, sum = 0; slots.forEach((l, i) => {
      if (!l) return; const on = best.includes(l) ? 1 : 0, k = whole ? 1 : fall(dt, .12); if (Math.abs(on - l.gain) > .01) more = true; l.gain += (on - l.gain) * k; l.ray.forEach((v, j) => { if (Math.abs(v - l.seen[j]) > .01) more = true; l.seen[j] += (v - l.seen[j]) * k; });
      if (!on && l.gain < .02) { slots[i] = null; l.slot = -1; l.gain = 0; l.seen = [0, 0, 0]; U.uLc.value[i].set(0, 0, 0, 0); return; }
      const [x, y, z, kind, W, c, d, , r] = l.p, e = W * l.gain / (4 * Math.PI ** 2); U.uLp.value[i].set(x, y, z, Math.max(r * r, .02)); U.uLc.value[i].set(c[0] * l.w[0] * e, c[1] * l.w[1] * e, c[2] * l.w[2] * e, l.cos); U.uLd.value[i].set(d[0], d[1], d[2], kind); U.uLv.value[i].fromArray(l.seen);
      const q = l.est * l.seen[1] * l.gain, h = Math.hypot(x - o.x, z - o.z, 1.2); X += (x - o.x) / h * q; Z += (z - o.z) / h * q; sum += q;
    }); lamps.dir = [X, Z, sum * .02]; return more;
  }

  /* ---- the low sun: a depth picture of the whole flat, seen from the sun; made again only when a door or the dining corner has moved ---- */
  let sunCam = null, sunRt = null, sunScene = null, sunKey = ''; const cover = m => { const d = J.mats[m.userData.mat]; return !/^glass/.test(d.special || '') && m.userData.flag !== 2; };
  function sunlight() {
    const E = now.uSunE.value, i = E[0].x > E[1].x ? 0 : 1, on = E[i].x + E[i].y > .02; if (!on) { U.uSunI.value.w = -1; return; } U.uSunI.value.set(E[i].x, E[i].y, E[i].z, i);
    const k = [i, ctx.dining, ...Object.values(world.doors).map(d => d.angle.toFixed(1))].join(); if (k === sunKey) return; sunKey = k; const to = now.uSunDir.value[i];
    if (!sunRt) {
      const w = quality.tier === 'high' ? 2048 : 1024; sunRt = new THREE.WebGLRenderTarget(w, w / 2, { minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter }); sunRt.depthTexture = new THREE.DepthTexture(w, w / 2, THREE.UnsignedIntType); sunRt.depthTexture.minFilter = sunRt.depthTexture.magFilter = THREE.NearestFilter; U.uSunMap.value = sunRt.depthTexture; sunScene = new THREE.Scene(); sunScene.matrixWorldAutoUpdate = false;
      const mat = new THREE.RawShaderMaterial({ glslVersion: THREE.GLSL3, side: THREE.DoubleSide, colorWrite: false, vertexShader: 'precision highp float; in vec3 position; uniform mat4 modelMatrix, viewMatrix, projectionMatrix; void main(){ gl_Position = projectionMatrix*(viewMatrix*(modelMatrix*vec4(position, 1.))); }', fragmentShader: 'precision mediump float; out vec4 o; void main(){ o = vec4(1.); }' });
      for (const m of world.meshes) if (cover(m)) { const q = new THREE.Mesh(m.geometry, mat); q.matrixAutoUpdate = q.matrixWorldAutoUpdate = false; q.userData.of = m; sunScene.add(q); }
      const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(SHELL.p.map(v => v / 100)), 3)); g.setIndex(SHELL.i); sunScene.add(new THREE.Mesh(g, mat));
    }
    const c = sunCam = new THREE.OrthographicCamera(), [x0, , z0] = J.q.min, [x1, y1, z1] = J.q.max; c.position.copy(to).multiplyScalar(30); c.up.set(0, 1, 0); c.lookAt(0, 0, 0); c.updateMatrixWorld(); const I = c.matrixWorld.clone().invert(), box = new THREE.Box3(), v = new THREE.Vector3(); for (const x of [x0, x1]) for (const y of [0, y1]) for (const z of [z0, z1]) box.expandByPoint(v.set(x, y, z).applyMatrix4(I)); Object.assign(c, { left: box.min.x, right: box.max.x, bottom: box.min.y, top: box.max.y, near: -box.max.z - .1, far: -box.min.z + .1 }); c.updateProjectionMatrix();
    for (const q of sunScene.children) { const m = q.userData.of; if (!m) continue; q.visible = !m.userData.var || m.userData.var === ctx.dining; q.matrixWorld.copy(m.matrixWorld); }
    const was = renderer.getRenderTarget(), auto = renderer.autoClear; renderer.autoClear = true; renderer.setRenderTarget(sunRt); renderer.clear(); renderer.render(sunScene, c); renderer.autoClear = auto; renderer.setRenderTarget(was); U.uSunM.value.set(.5, 0, 0, .5, 0, .5, 0, .5, 0, 0, .5, .5, 0, 0, 0, 1).multiply(c.projectionMatrix).multiply(c.matrixWorldInverse);
  }

  return {
    glsl: GLSL, uniforms: U, away, enter, slots, lost() { sunKey = ''; key = ''; }, get now() { return now; },
    setup() { gather = materials.custom(group(ctx.room || 'liv'), GATHER, { uAt: { value: new THREE.Vector4() } }, { vertexShader: FLAT, depthTest: false, depthWrite: false, transparent: true, blending: THREE.CustomBlending, blendSrc: THREE.SrcAlphaFactor, blendDst: THREE.OneMinusSrcAlphaFactor }); return group; },
    step(dt, o, id, whole) {
      const w = light.weightsOf(id), k = [o.x.toFixed(3), o.z.toFixed(3), id, ctx.dining, w.spots.map(v => v.toPrecision(3)), w.acc.map(v => v.toPrecision(3)), light.roomU[id]?.uRoomE.value.toPrecision(4), now.uPrG.value.x.toPrecision(3), now.uPrK.value.x.toFixed(2), Object.values(world.doors).reduce((s, d) => s + d.angle, 0).toFixed(0)].join(), pr = now.uPr.value, a = light.roomU[id].uAmb.value; sunlight();
      if (k !== key) { key = k; left = .8; } else if (left <= 0 && pr !== kept && !whole) { kept = pr; look(o, 1); ctx.invalidate('person'); return false; } kept = pr; if (whole) left = Math.max(left, .2); else if (left <= 0) return false;
      left -= dt; look(o, whole || left <= 0 ? 1 : fall(dt, .11)); const more = lamps(dt, o, whole); if (more) left = Math.max(left, .05);
      const h = Math.hypot(a.x, a.z), m = Math.min(1, h) / (h || 1), [X, Z, S] = lamps.dir, e = light.roomU[id].uRoomE.value, t = S / (S + e + 1e-6), L = Math.hypot(X, Z) || 1, K = Math.min(1, L / (S / .02 + 1e-6)), f = whole ? 1 : fall(dt, .2); away[0] += (-a.x * m * (1 - t) - X / L * K * t - away[0]) * f; away[1] += (-a.z * m * (1 - t) - Z / L * K * t - away[1]) * f; return true;
    }
  };
}
