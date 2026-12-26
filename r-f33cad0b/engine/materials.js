// Every surface of the flat: one shader, a few variants. Diffuse light comes from the blended light maps, reflections from the function envSpecular() of reflections.js.
import * as THREE from 'three';
import { LAMPS } from './lamps.js';

const VERT = `precision highp float;
in vec3 position; in vec3 normal; in vec2 uv; in vec2 uv1;
uniform mat4 modelMatrix, viewMatrix, projectionMatrix;
out vec3 vP; out vec3 vN; out vec2 vUv; out vec2 vLm;
void main(){ vec4 p = modelMatrix*vec4(position, 1.); vP = p.xyz; vN = mat3(modelMatrix)*normal; vUv = uv; vLm = uv1; gl_Position = projectionMatrix*(viewMatrix*p); }`;

// Shared with the specialists' own materials: import { PARS } and call lightAt(uv1), brdfEnv(), finish().
export const PARS = `precision highp float; precision highp sampler2D; precision highp samplerCube;
in vec3 vP; in vec3 vN; in vec2 vUv; in vec2 vLm;
layout(location=0) out vec4 oC;
uniform vec3 cameraPosition; uniform mat4 viewMatrix;
uniform sampler2D uLm; uniform vec4 uLmK;      // blended light map; x = used part, y = size in texels, z = 1/size, w = 1: the small maps
uniform vec4 uAmb; uniform float uRoomE;             // the room's light as a direction field (luminance): E(n) ~ uRoomE*(1 + dot(uAmb.xyz, n)); uAmb.w = extra exposure of this room, set by plan.js only
uniform float uMaxRad;                         // brightest radiance written, keeps edges of lamps smooth
uniform vec3 uBnc0, uBncI; uniform mat3 uBnc1; // finishes: change of the light bounced around the room, uBnc0 + uBnc1*n, and the present level of that light
struct Surf { vec3 P; vec3 N; vec3 Ng; vec3 V; vec3 R; float rough; float NoV; vec3 F0; vec3 lm; };   // world space; R = reflect(-V,N); lm = irradiance/pi here
float lum(vec3 c){ return dot(c, vec3(.2126, .7152, .0722)); }
vec3 lightAt(vec2 uv){
#ifdef BICUBIC
  if (uLmK.w > .5) return textureLod(uLm, uv*uLmK.x, 0.).rgb;                             // while a slider moves: the wide lookup would reach into the neighbouring chart
  vec2 p = uv*uLmK.x*uLmK.y - .5, i = floor(p), f = p-i, g = 1.-f;                        // cubic B-spline from 4 bilinear reads: no diamonds on plain walls
  vec2 w0 = g*g*g/6., w1 = (4. + 3.*f*f*(f-2.))/6., w3 = f*f*f/6., w2 = 1.-w0-w1-w3, a = w0+w1, b = w2+w3;
  vec2 s0 = (i - .5 + w1/a)*uLmK.z, s1 = (i + 1.5 + w3/b)*uLmK.z;
  return (textureLod(uLm, s0, 0.).rgb*a.x + textureLod(uLm, vec2(s1.x, s0.y), 0.).rgb*b.x)*a.y + (textureLod(uLm, vec2(s0.x, s1.y), 0.).rgb*a.x + textureLod(uLm, s1, 0.).rgb*b.x)*b.y;
#else
  return textureLod(uLm, uv*uLmK.x, 0.).rgb;
#endif
}
/** baked light n receives, corrected for changed walls, floors and furniture: only its bounced part (about uBncI) changes, lit spots keep their light */
vec3 bounce(vec3 lm, vec3 n){ vec3 r = lm/uBncI; r *= r; return lm*max(1. + (uBnc0 + uBnc1*n)*inversesqrt(sqrt(1. + r*r)), .1); }
/** scale and bias for F0 (fit of the split-sum table), with the energy of repeated bounces given back like Blender's glossy lobe */
vec3 brdfEnv(vec3 F0, float rough, float NoV){
  const vec4 c0 = vec4(-1., -.0275, -.572, .022), c1 = vec4(1., .0425, 1.04, -.04);
  vec4 r = rough*c0 + c1; float a = min(r.x*r.x, exp2(-9.28*NoV))*r.x + r.y; vec2 ab = vec2(-1.04, 1.04)*a + r.zw; ab.y = max(ab.y, 0.);
  return (F0*ab.x + ab.y)*(1. + F0*(1./max(ab.x+ab.y, .1) - 1.));
}
/** wider lobe where the normal changes within a pixel: no sparkling */
float calm(float rough, vec3 N){ vec3 x = dFdx(N), y = dFdy(N); float k = min(.5*(dot(x,x)+dot(y,y)), .18), a = rough*rough; return sqrt(sqrt(min(a*a + k, 1.))); }
#ifdef NEXT
uniform vec4 uNext, uAmbN;                     // a floor that goes on in the next room without a door (reflections.js: nextTo): the plane where they meet, and that room's light
float nextShare(vec3 P){ return .5 - .5*smoothstep(0., 1.1, abs(dot(uNext.xyz, P) - uNext.w)); }
#endif
void finish(vec3 c, float a){
#ifdef NEXT
  c *= 1. + mix(uAmb.w, uAmbN.w, nextShare(vP));
#else
  c *= 1. + uAmb.w;
#endif
  float m = max(c.r, max(c.g, c.b)); oC = vec4(max(c, 0.)*min(1., uMaxRad/max(m, 1e-4)), a); }
`;

const FRAG = `
uniform vec3 uColor; uniform vec2 uInvTile; uniform float uRough, uMetal, uEnv, uF0, uLod, uMoved; uniform vec3 uLeaf;
uniform sampler2D uMap;
#ifdef NRM
uniform sampler2D uNrm; uniform float uNs; uniform vec2 uNRep;
#endif
#ifdef RTEX
uniform sampler2D uRtex;
#endif
#ifdef THRU
uniform float uThru;                           // the sky one sees is dimmed at night while the eye is wide open (outside.js); cloth and blinds that the same sky shines through follow it, or they outshine it
#endif
#ifdef EMIT
uniform vec3 uEmit, uLamp; uniform float uBare;  // uLamp: what the lamp inside really sends out. Only pictures that are blurred for satin things get it (uBare = 1), the eye sees the calm glow
#endif
#ifdef HID
uniform vec4 uHidA[4], uHidB[4]; uniform vec3 uHidP[4], uHidL[4], uHidM[4];
#endif
void main(){
  vec2 uv = vUv*uInvTile, st = vec2(uv.x, 1.-uv.y);
  vec4 tx = texture(uMap, st, uLod);
#ifdef CUT
  float a = clamp((tx.a-.5)/max(fwidth(tx.a), 1e-3) + .5, 0., 1.); if (a < .02) discard;
#else
  const float a = 1.;
#endif
  vec3 base = tx.rgb*uColor;
  Surf s; s.P = vP; s.Ng = normalize(vN); s.N = s.Ng; s.V = normalize(cameraPosition - vP);
  float bend = 1.;
#ifdef NRM
  vec3 n = texture(uNrm, st*uNRep, uLod).xyz*2.-1.; n = vec3(n.xy*uNs, 1.+(n.z-1.)*uNs);
  vec3 dx = dFdx(vP), dy = dFdy(vP); vec2 ux = dFdx(vUv), uy = dFdy(vUv);
  vec3 px = cross(s.Ng, dx), py = cross(dy, s.Ng), T = py*ux.x + px*uy.x, B = py*ux.y + px*uy.y; float sg = dot(cross(dx, dy), s.Ng) < 0. ? -1. : 1.;   // sg: also right in mirrored renders
  float k = max(dot(T,T), dot(B,B)); if (k > 0.) { k = sg*inversesqrt(k); s.N = normalize(mat3(T*k, B*k, s.Ng)*vec3(n.xy, max(n.z, .05))); }
  bend = clamp((1.+dot(uAmb.xyz, s.N))/max(1.+dot(uAmb.xyz, s.Ng), .15), .4, 1.7);            // relief in the baked light
#endif
  float rough = uRough;
#ifdef RTEX
  rough *= texture(uRtex, st, uLod).g;
#endif
  s.rough = calm(clamp(rough, .03, 1.), s.N); s.NoV = clamp(dot(s.N, s.V), .02, 1.); s.R = reflect(-s.V, s.N); s.F0 = mix(vec3(.04*uF0), base, uMetal);
#ifdef FLAT
  vec3 lm = vec3(uRoomE*(1.1 + .7*s.N.y + .25*s.N.x));                                          // faces without a light map (plan mode only)
#else
  vec3 lm = bounce(lightAt(vLm), s.Ng);
#ifdef HID
  for (int i = 0; i < 4; i++) if (uHidL[i].y + uHidM[i].y > 0.) {                                           // was behind a door leaf in the bake, which now stands somewhere else (light.js: covers)
    vec3 q = vP - uHidA[i].xyz; float cs = cos(uHidA[i].w), sn = sin(uHidA[i].w); q = vec3(q.x*cs + q.z*sn, q.y, q.z*cs - q.x*sn);
    lm = max(lm, mix(uHidM[i], uHidL[i], smoothstep(-.03, .03, dot(vP.xz + s.Ng.xz*.06, uHidP[i].xy) - uHidP[i].z))*(1. - smoothstep(.3, 1., length(max(abs(q) - uHidB[i].xyz, 0.)/uHidB[i].w*(uHidB[i].w > .1 ? (uHidB[i].x > uHidB[i].z ? vec3(4., 2., 1.) : vec3(1., 2., 4.)) : vec3(1.))))));      // an open leaf shades the wall behind it from far, but hardly more than its own length and height
  }
#endif
  if (uMoved > 0.) lm = mix(lm, uLeaf, uMoved);                                               // a door leaf away from the pose it was baked in: the light on the walls beside its doorway, on the viewer's side (set per leaf in reflections.js)
#endif
#ifdef THRU
  lm *= uThru;
#endif
  s.lm = lm;
  vec3 f = brdfEnv(s.F0, s.rough, s.NoV);
  vec3 c = base*(1.-uMetal)*lm*bend*(1. - f*step(uMetal, .99)) + envSpecular(s)*f*uEnv;
#ifdef EMIT
  c += uEmit + uLamp*uBare;
#endif
  finish(c, a);
}`;

const same = (m, sel, room) => (Array.isArray(sel) ? sel.includes(m) : sel instanceof RegExp ? sel.test(m) : sel === m) && (room == null || (Array.isArray(room) ? room : [room]));

export function createMaterials(ctx) {
  const { J, textures, light, quality } = ctx, shared = { uLod: { value: 0 }, uMaxRad: { value: 24 }, uBare: { value: 0 }, uThru: { value: 1 } }, list = new Map(), over = new Map(), bounced = {};
  /** per room, written by finishes.js; zero = as baked */
  const bounceOf = room => bounced[room] ||= { uBnc0: { value: new THREE.Vector3() }, uBnc1: { value: new THREE.Matrix3().set(0, 0, 0, 0, 0, 0, 0, 0, 0) }, uBncI: { value: new THREE.Vector3(1, 1, 1) } };
  const head = () => PARS + ctx.reflections.glsl;

  /** uniforms every surface shader needs: light map, room, reflections. For specialists' own materials too. */
  function surfaceUniforms(g) {
    const lm = light.U[g.atlas] || light.U['2'];
    return { uLm: lm.map, uLmK: lm.k, ...light.roomU[g.room] || light.roomU.all, ...bounceOf(g.room), ...shared, ...ctx.reflections.uniforms(g) };
  }
  /** RawShaderMaterial with the common vertex shader, PARS and envSpecular() in front of the given fragment source */
  function custom(g, fragment, uniforms = {}, opt = {}) {
    const { defines, ...rest } = opt;
    return new THREE.RawShaderMaterial({ glslVersion: THREE.GLSL3, vertexShader: VERT, fragmentShader: head() + fragment, uniforms: { ...surfaceUniforms(g), ...uniforms }, defines: { ...(quality.bicubic ? { BICUBIC: 1 } : {}), ...defines }, ...rest });
  }
  const props = e => ({ ...J.mats[e.mat], ...e.set });
  function apply(e) {
    const d = props(e), u = e.material.uniforms, def = {}, keep = d.fit || d.keepuv;
    u.uColor.value.set(...d.color); u.uInvTile.value.set(1 / d.tile[0], 1 / d.tile[1]); u.uRough.value = /^ceil/.test(e.mat) ? Math.max(d.rough, .82) : d.rough;      // satin ceilings see the room at a flat angle, where a probe's window lies far from its true place: a blurred room is closer to the path tracer than a bright patch
    u.uMetal.value = d.metal; { const e = d.env ?? 1, black = d.rough < .2 && !d.metal && e < 1; u.uEnv.value = black ? 1 : e; u.uF0.value = black ? e : 1; }      // as in Blender the share counts for the straight look only: at a flat angle a dark screen is a mirror like any other
    u.uMap.value = d.tex ? textures.get(d.tex, 'color', !ctx.started) : textures.white;
    if (d.nrm) { def.NRM = 1; u.uNrm.value = textures.get(d.nrm, 'data', !ctx.started); u.uNs.value = d.ns ?? 1; u.uNRep.value.set(...(keep && d.ntile || [1, 1])); }
    if (d.rtex) { def.RTEX = 1; u.uRtex.value = textures.get(d.rtex, 'data', !ctx.started); }
    if (d.alpha) def.CUT = 1;
    if (d.em) def.EMIT = 1; else if (d.tl) def.THRU = 1;
    if (u.uNext) def.NEXT = 1; if (u.uHidA) def.HID = 1;
    if (quality.bicubic) def.BICUBIC = 1;
    if (e.atlas < 0) def.FLAT = 1;
    e.material.alphaToCoverage = !!d.alpha;
    if (JSON.stringify(def) !== JSON.stringify(e.material.defines)) { e.material.defines = def; e.material.needsUpdate = true; }
    emit(e);
  }
  function emit(e) { const m = J.mats[e.mat].em; if (!m || !e.material.uniforms.uEmit) return; const w = !light.raw && Math.max(ctx.state.spots, ctx.state.lamps) < .005 ? [0, 0, 0] : light.weightsOf(e.room)[m[0] === 'spots' ? 'spots' : 'acc']; e.material.uniforms.uEmit.value.set(m[1] * w[0], m[2] * w[1], m[3] * w[2]); const l = e.lamp ||= bare(e); e.material.uniforms.uLamp.value.set(l[0] * w[0], l[1] * w[1], l[2] * w[2]); }
  /** radiance of the bake's lamp inside a glowing thing (sphere or flat face of its size), beyond its visible glow; [0,0,0] without one. Tiny spots stay out: no picture is fine enough for them */
  function bare(e) {
    const m = J.mats[e.mat].em, near = LAMPS.filter(l => l[3] && l[8] >= .05 && J.groups.some(g => g.mat === e.mat && g.room === e.room && [0, 1, 2].every(k => l[k] > g.min[k] - .04 && l[k] < g.max[k] + .04))); if (!near.length) return [0, 0, 0];
    return [0, 1, 2].map(k => Math.max(0, near.reduce((a, l) => a + l[4] * l[5][k] / ((l[3] === 1 ? 4 : 1) * (Math.PI * l[8]) ** 2), 0) / near.length - m[k + 1]));
  }
  function make(g) {
    const material = custom(g, FRAG, {
      uColor: { value: new THREE.Vector3(1, 1, 1) }, uInvTile: { value: new THREE.Vector2(1, 1) }, uRough: { value: .6 }, uMetal: { value: 0 }, uEnv: { value: 1 }, uF0: { value: 1 }, uMap: { value: textures.white },
      uNrm: { value: textures.flatNormal }, uNs: { value: 1 }, uNRep: { value: new THREE.Vector2(1, 1) }, uRtex: { value: textures.white }, uEmit: { value: new THREE.Vector3() }, uLamp: { value: new THREE.Vector3() }, uMoved: { value: 0 }, uLeaf: { value: new THREE.Vector3() }, ...g.atlas >= 0 && light.covered(g)
    });
    material.name = g.mat;
    const e = { mat: g.mat, room: g.room, atlas: g.atlas, material, set: null };
    apply(e); return e;
  }
  const api = {
    shared, custom, surfaceUniforms, bounceOf, PARS, VERT,
    /** the material for a mesh; one instance per material, room and atlas */
    of(mesh) {
      const g = mesh.userData, k = `${g.mat}|${g.room}|${g.atlas}`; if (list.has(k)) return list.get(k).material;
      const special = J.mats[g.mat]?.special, own = special && ctx.reflections.material(special, g, J.mats[g.mat]);
      const e = own ? { mat: g.mat, room: g.room, atlas: g.atlas, material: own, own: true } : make(g);
      list.set(k, e); return e.material;
    },
    /** Change a finish. sel: material name, list or RegExp; room: id, list or null (everywhere).
     *  set: any of {color:[r,g,b] linear multiplier, tex, tile:[w,h] metres, rough, metal, nrm, ns, rtex, env}, or null = as designed. */
    set(sel, room, set) {
      let n = 0; for (const e of list.values()) { const r = same(e.mat, sel, room); if (!r || (r !== true && !r.includes(e.room)) || e.own) continue; e.set = set; apply(e); n++; }
      ctx.invalidate('finish'); return n;
    },
    /** average linear colour of a material as it is now */
    average(mat, room) { const e = [...list.values()].find(e => e.mat === mat && (!room || e.room === room)), d = e ? props(e) : J.mats[mat], t = d.tex && textures.mean[d.tex]; return d.color.map((c, i) => c * (t ? t[i] : 1)); },
    light() { for (const e of list.values()) if (!e.own) emit(e); },
    list
  };
  // materials that are not in the table: the walls' cut tops and the outer faces, only seen in plan mode
  J.mats.cap ||= { color: [.045, .036, .03], tex: null, tile: [1, 1], rough: .9, metal: 0, nrm: null, rtex: null, em: null, env: 0 };
  J.mats.shell ||= { color: [.5, .47, .43], tex: null, tile: [1, 1], rough: .95, metal: 0, nrm: null, rtex: null, em: null, env: 0 };
  return api;
}
