// Reflections: what is seen in polished things. Specular only, the light maps already hold all diffuse light.
//  - every room has a cube probe, captured from the real scene and filtered for all roughnesses (GGX); reflections are corrected for the shape of the room
//  - mirrors (and windows at night) that are really visible get their own mirrored picture; the floor and the largest polished tops and screens get a small one that is blurred like the material
//  - the sun itself is added as a glint, where the light map says that it shines
// The pictures are drawn just before the main one (scene.onBeforeRender for ctx.camera only); doors and panes get the probe of the room on the viewer's side (mesh.onBeforeRender)
// Interface (used by materials.js and engine.js, see README.md):
//   glsl                        GLSL that declares its own uniforms and defines  vec3 envSpecular(Surf s)  = prefiltered radiance arriving from s.R (without the BRDF factor)
//   uniforms(group)             -> {name: {value}} for that GLSL, per mesh group {room, mat, atlas, dyn, ...}; shared {value} objects, so later changes reach all materials
//   material(special, group, d) -> material for 'mirror' | 'glass' | 'glasswin', or null to use the normal surface shader
//   update(dt, t)               before the main render; true while a visible reflection fades to a new state
//   light(), dining(d), finish(), mode(m), restore()   notifications
//   refresh()                   something else visible has changed (scenery loaded): capture the probes again. Doors that come to rest in another pose are noticed here (leavesAtRest)
//   debug                       {probes, slots, gloss, planes, stats, G, sees} for tests; quality.mirrors, mirrorScale and probe set the size (quality.js)
import * as THREE from 'three';
import { target, packed, pass, passMaterial } from './gpu.js';

const V3 = THREE.Vector3, clamp = (v, a, b) => Math.min(b, Math.max(a, v));
// GL cube faces: right, up, forward of each picture (row 0 of a face = first row of the framebuffer)
const FACES = [[[0, 0, -1], [0, -1, 0], [1, 0, 0]], [[0, 0, 1], [0, -1, 0], [-1, 0, 0]], [[1, 0, 0], [0, 0, 1], [0, 1, 0]], [[1, 0, 0], [0, 0, -1], [0, -1, 0]], [[1, 0, 0], [0, -1, 0], [0, 0, 1]], [[-1, 0, 0], [0, -1, 0], [0, 0, -1]]].map(f => f.map(v => new V3(...v)));

// the two suns of the bake (bl.py: day()): true azimuth and elevation, plan-up is 11.31 degrees off north, irradiance and colour
const SUNS = [['am', 82.4, 26.7, 30, [1, .9, .74]], ['pm', 287.6, 15.2, 24, [1, .7, .42]]].map(([layer, az, el, E, c]) => { const a = (az - 11.31) * Math.PI / 180, e = el * Math.PI / 180; return { layer, to: new V3(Math.sin(a) * Math.cos(e), Math.sin(e), -Math.cos(a) * Math.cos(e)), E: c.map(v => v * E) }; });

/** how a surface looks up its room's probe */
const ROOM = `/** direction from the probe's centre to where the ray from P meets the room (near: also what lies behind its doorways); w = distance from P over distance from the centre */
vec4 aim(vec3 P, vec3 r, float near){
  r = mix(r, vec3(1e-4), lessThan(abs(r), vec3(1e-4))); bool second = uPrK.z > .5 && any(notEqual(clamp(P, uBox[0], uBox[1]), P)) && distance(clamp(P, uBox[2], uBox[3]), P) < distance(clamp(P, uBox[0], uBox[1]), P);
  vec3 a0 = second ? uBox[2] : uBox[0], a1 = second ? uBox[3] : uBox[1], p = clamp(P, a0 + .01, a1 - .01); float t = leave(p, r, a0, a1);
  if (uPrK.z > .5) { vec3 b0 = second ? uBox[0] : uBox[2], b1 = second ? uBox[1] : uBox[3], q = p + r*(t + .02); if (all(greaterThan(q, b0)) && all(lessThan(q, b1))) t = max(t, leave(p, r, b0, b1)); }
  vec3 o = p - uPrC.xyz, d = o + r*t;
  if (near >= 0. && near < .34) {                                                       // behind an opening of the wall: go on to what is really there. Everything here changes smoothly, a jump would show as an edge; soft reflections do without
    float L = length(d), lod = near*10., D = textureLod(uPd, d, lod).r, k = smoothstep(.12, .6, 1. - L/max(D, .1))*smoothstep(.34, .3, near);
    if (k > 0.) { float b = dot(o, r), c = b*b - dot(o, o), far = sqrt(max(c + D*D, 0.)) - b; D = textureLod(uPd, o + r*far, lod).r; far = max(sqrt(max(c + D*D, 0.)) - b, t); t = mix(t, far, k); d = o + r*t; }
  }
  return vec4(d, t/max(length(d), .05));
}
vec3 probe(vec3 d, float lod){ vec3 c = textureLod(uPr, d, lod).rgb*uPrG; if (uPrK.x < 1.) c = mix(textureLod(uPrB, d, lod).rgb*uPrGB, c, uPrK.x); return c; }
/** the room as seen from P towards r through a lobe of that roughness */
vec3 roomLight(vec3 P, vec3 r, float rough){
  if (uPrC.w < .5) return max(uEnv0 + uEnv1*r, uEnv0*.2);
  vec4 d = aim(P, r, rough); return probe(d.xyz, clamp(rough*clamp(d.w, .6, 1.6), 0., 1.)*uPrK.y);
}
/** what a clear pane reflects: sharp, so the room is taken as a plain box here; the distance picture is too coarse for it and tore small lamps apart */
vec3 roomPane(vec3 P, vec3 r, float lod){ if (uPrC.w < .5) return max(uEnv0 + uEnv1*r, uEnv0*.2); return probe(aim(P, r, -1.).xyz, lod); }
/** the same for a surface seen at a slant: the lobe gets narrow sideways and stays long upwards, which gives the streaks on satin wood and metal */
vec3 roomLobe(Surf s, vec3 r){
  float thin = clamp(s.NoV*1.25, .32, 1.); if (thin > .97 || s.rough < .06 || s.rough > .7 || uPrC.w < .5) return roomLight(s.P, r, s.rough);
  float a = s.rough*s.rough, fine = s.rough*sqrt(thin); vec4 d = aim(s.P, r, s.rough); float len = length(d.xyz), lod = clamp(fine*clamp(d.w, .6, 1.6), 0., 1.)*uPrK.y, k = 2.*a*sqrt(1.-thin*thin)*min(d.w, 1.6), ws = 0.;
  vec3 up = normalize(s.N - r*dot(s.N, r)), c = vec3(0.), n = d.xyz/len; up = normalize(up - n*dot(up, n)); float room = dot(r, s.Ng);
  for (int i = 0; i < 4; i++) { float x = float(i)*.8 - 1.2, w = i == 0 || i == 3 ? .3 : .75; w *= smoothstep(-.02, .06, room + 2.*a*x*.9); c += probe(n + up*(k*x), lod)*w; ws += w; }
  return c/max(ws, 1e-3);
}
/** how much of the room's light arrives here: keeps cupboards and corners from glowing. Sharp reflections do not care */
float shade(Surf s){
  float e = uPrC.w < .5 ? uRoomE : lum(probe(aim(s.P, s.Ng, -1.).xyz, uPrK.y)), k = clamp(lum(s.lm)/max(e, 1e-4), .04, 1.15);
  return mix(1., k, smoothstep(.04, .45, s.rough));
}
`;
const GLSL = `
uniform vec3 uEnv0; uniform mat3 uEnv1;                                  // soft light field of the room (light.js): stands in until the probe is there
uniform samplerCube uPr, uPrB, uPd; uniform vec4 uPrC, uPrK; uniform vec3 uPrG, uPrGB; uniform vec3 uBox[4];   // probe and the one before, distances from its centre; centre, 1 = there is one; mix, last level, 1 = two boxes; brightness since the capture; room as one or two boxes
uniform sampler2D uS0, uS1, uGl0, uGl1, uGl2; uniform mat4 uSm[2], uGm[3]; uniform vec4 uSp[2], uGp[3]; uniform vec2 uSw; uniform vec3 uGw; uniform float uPlan; uniform vec3 uSunDir[2], uSunE[2]; uniform vec2 uSunK;
float leave(vec3 p, vec3 r, vec3 lo, vec3 hi){ vec3 t = (mix(lo, hi, step(0., r)) - p)/r; return min(t.x, min(t.y, t.z)); }
${ROOM}#ifdef NEXT
// two rooms with one floor and no door between them: near the line where they meet the floor takes a part of the other room's picture, or the reflection has an edge there
uniform samplerCube uPrN, uPrBN, uPdN; uniform vec4 uPrCN, uPrKN; uniform vec3 uPrGN, uPrGBN, uBoxN[4], uEnv0N; uniform mat3 uEnv1N; uniform float uRoomEN;
${ROOM.replace(/\b(uPrGB|uPrG|uPrB|uPrC|uPrK|uPr|uPd|uBox|uEnv0|uEnv1|uRoomE|aim|probe|roomLight|roomPane|roomLobe|shade)\b/g, '$1N')}
#endif
/** a flat mirror with its own picture; a = how much of it to use */
vec4 flatMirror(vec3 P, vec3 N){
  vec4 c = vec4(0.);
  if (uSw.x > 0. && abs(dot(uSp[0].xyz, P) - uSp[0].w) < .006 && dot(uSp[0].xyz, N) > .98) { vec4 q = uSm[0]*vec4(P, 1.); c = vec4(textureLod(uS0, q.xy/q.w, 0.).rgb, uSw.x); }
  else if (uSw.y > 0. && abs(dot(uSp[1].xyz, P) - uSp[1].w) < .006 && dot(uSp[1].xyz, N) > .98) { vec4 q = uSm[1]*vec4(P, 1.); c = vec4(textureLod(uS1, q.xy/q.w, 0.).rgb, uSw.y); }
  return c;
}
/** the glint of the sun itself, which no probe can hold. Whether the sun gets here is read from the baked light: it must be brighter than the room's soft light, or a bright sky passes for sun */
vec3 glint(Surf s){
  vec3 c = vec3(0.); float a = max(s.rough*s.rough, .012), a2 = a*a;
  for (int i = 0; i < 2; i++) {
    vec3 E = uSunE[i], L = uSunDir[i]; float e = lum(E), nl = dot(s.N, L), g = dot(s.Ng, L); if (e < .05 || nl <= 0. || g <= 0.) continue;
    float open = smoothstep(.7, 1.05, (lum(s.lm) - max(uRoomE*(1. + dot(uAmb.xyz, s.Ng)), 0.))*3.1416/(e*max(g, .2))); vec3 h = normalize(s.V + L); float n = max(dot(s.N, h), 0.), d = n*n*(a2-1.) + 1.;
    c += E*(uSunK[i]*min(a2/(3.1416*d*d), 40.)*nl*open*.5/(nl*sqrt(s.NoV*s.NoV*(1.-a2) + a2) + s.NoV*sqrt(nl*nl*(1.-a2) + a2)));
  }
  return c;
}
vec3 envSpecular(Surf s){
  vec3 k = vec3(1.); float slant = dot(s.Ng, s.V);
  if (slant < .95 && s.rough < .8) {                                       // seen at a slant, the slopes of a relief that face away are hidden behind the others: calm it, or satin wood looks wet
    vec3 f0 = brdfEnv(s.F0, s.rough, s.NoV); s.N = normalize(mix(s.Ng, s.N, .1 + .9*smoothstep(.1, .95, slant))); s.NoV = clamp(dot(s.N, s.V), .02, 1.); s.R = reflect(-s.V, s.N); k = brdfEnv(s.F0, s.rough, s.NoV)/max(f0, 1e-3);
  }
  float a = s.rough*s.rough; vec3 R = normalize(mix(s.N, s.R, (1.-a)*(sqrt(1.-a)+a))); float up = dot(R, s.Ng); if (up < .02) R = normalize(R + s.Ng*(.02-up));    // the lobe leans to the normal; never look into the surface
  vec3 c = roomLobe(s, R)*shade(s);
#ifdef NEXT
  float other = nextShare(s.P);
  if (other > 0.) c = mix(c, roomLobeN(s, R)*shadeN(s), other);
#endif
#if GLOSS > 0
  if (uPlan > .5) {                                                      // polished floor, stone, screens: the mirrored picture, already blurred for their roughness; its alpha = how much of the lobe it covers
    if (uGw.x > 0. && s.Ng.y > .98 && abs(s.P.y - uGp[0].w) < .012) { vec4 q = uGm[0]*vec4(s.P, 1.), g = textureLod(uGl0, q.xy/q.w, 0.)*uGw.x; c = g.rgb + c*(1.-g.a); }
    else if (uGw.y > 0. && dot(uGp[1].xyz, s.Ng) > .98 && abs(dot(uGp[1].xyz, s.P) - uGp[1].w) < .006) { vec4 q = uGm[1]*vec4(s.P, 1.), g = textureLod(uGl1, q.xy/q.w, 0.)*uGw.y; c = g.rgb + c*(1.-g.a); }
#if PLANES > 2
    else if (uGw.z > 0. && dot(uGp[2].xyz, s.Ng) > .98 && abs(dot(uGp[2].xyz, s.P) - uGp[2].w) < .006) { vec4 q = uGm[2]*vec4(s.P, 1.), g = textureLod(uGl2, q.xy/q.w, 0.)*uGw.z; c = g.rgb + c*(1.-g.a); }
#endif
  }
#endif
  return (c + glint(s))*k;
}
`;
const SURF = `Surf s; s.P = vP; s.Ng = normalize(vN); s.V = normalize(cameraPosition - vP);`;
const GLASS = `uniform vec3 uTint, uAxis[4]; uniform float uKeep, uPanes, uSoft, uDim;        // uSoft: level of the probe; in the small bathroom a plain box puts the lit shelf at the wrong place, so its glass shows it softer. uDim: on the terrace the view outside is shown darker than it is, and what the panes reflect with it
void main(){ ${SURF} if (dot(s.Ng, s.V) < 0.) s.Ng = -s.Ng; s.N = s.Ng; s.R = reflect(-s.V, s.N); s.rough = .02; s.NoV = clamp(dot(s.N, s.V), .02, 1.);
  float f = .04 + .96*pow(1.-s.NoV, 5.);
  float face = 0.; for (int i = 0; i < 4; i++) face = max(face, abs(dot(s.Ng, uAxis[i])));
  if (face < .97) { vec3 e = roomLight(s.P, -s.V, .5)*vec3(.42, .66, .58) + roomLight(s.P, s.R, .1)*f; finish(e*.85, .85); return; }    // the cut edge: light that has travelled along the pane
  f = uPanes*f/(1. + (uPanes-1.)*f); vec4 m = flatMirror(s.P, s.Ng); vec3 c = m.a < 1. ? roomPane(s.P, s.R, uSoft)*uDim : vec3(0.); c = mix(c, m.rgb, m.a);
  finish(c*f, f + (1.-f)*(1.-uKeep)); }`;
const MIRROR = `uniform vec3 uTint;
void main(){ ${SURF} s.N = s.Ng; s.R = reflect(-s.V, s.N); s.NoV = clamp(dot(s.N, s.V), .02, 1.);
  vec4 m = flatMirror(s.P, s.Ng); vec3 c = m.a < 1. ? roomLight(s.P, s.R, .02) : vec3(0.); finish(mix(c, m.rgb, m.a)*(uTint + (1.-uTint)*pow(1.-s.NoV, 5.)), 1.); }`;

export function createReflections(ctx) {
  const { J, renderer, scene, world, light, quality, caps } = ctx, small = packed(caps), low = quality.tier === 'low';
  const SIZE = quality.probe, LAST = Math.round(Math.log2(SIZE / 8)), SLOTS = Math.min(2, quality.mirrors), GLOSS = low ? 0 : quality.tier === 'mid' ? 8 : 14, PLANES = low ? 0 : quality.tier === 'mid' ? 2 : 3, SIDE = Math.round(1280 * quality.mirrorScale / 16) * 16;
  const BURN = 60;                                          // brightest light in a picture that is blurred afterwards: a lamp keeps nearly all of it (materials.js: uLamp), or its sheen on satin wood is lost
  const stats = { captures: 0, captureMs: 0, mirrorPasses: 0, glossPasses: 0 };

  /* ---- a full-screen triangle that can draw into a face and level of a cube ---- */
  const tri = new THREE.Mesh(new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3))), flat = new THREE.Scene(), eye0 = new THREE.Camera();
  tri.frustumCulled = false; flat.add(tri); flat.matrixWorldAutoUpdate = false;
  function into(rt, face, level, material) {
    const s = Math.max(1, rt.width >> level); rt.viewport.set(0, 0, s, s); rt.scissor.set(0, 0, s, s); tri.material = material; renderer.setRenderTarget(rt, face, 0);
    if (level) { const gl = renderer.getContext(); gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_CUBE_MAP_POSITIVE_X + face, renderer.properties.get(rt.texture).__webglTexture, level); }   // by hand: three's own frame buffer for lower levels does not survive a lost context
    renderer.render(flat, eye0);
  }

  const cube = (size, opt) => { const c = new THREE.WebGLCubeRenderTarget(size, { type: THREE.HalfFloatType, format: opt.format || THREE.RGBAFormat, minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter, generateMipmaps: false, depthBuffer: !!opt.depth, colorSpace: THREE.NoColorSpace }); if (opt.internalFormat) c.texture.internalFormat = opt.internalFormat; return c; };
  function filtered() { const c = cube(SIZE, small); for (let s = SIZE; s >= 1; s >>= 1) c.texture.mipmaps.push({}); return c; }
  const src = cube(SIZE, { depth: true });
  const blackCube = cube(1, {}), black = new THREE.DataTexture(new Uint8Array([0, 0, 0, 255]), 1, 1); black.needsUpdate = true;
  const FAR = 40, gauge = new THREE.RawShaderMaterial({ glslVersion: THREE.GLSL3, vertexShader: 'precision highp float; in vec3 position; uniform mat4 modelMatrix, viewMatrix, projectionMatrix; out vec3 vP; void main(){ vec4 p = modelMatrix*vec4(position, 1.); vP = p.xyz; gl_Position = projectionMatrix*(viewMatrix*p); }', fragmentShader: 'precision highp float; in vec3 vP; uniform vec3 cameraPosition; layout(location=0) out vec4 o; void main(){ o = vec4(distance(vP, cameraPosition)); }' });
  const filter = passMaterial(`uniform samplerCube tSrc; uniform mat3 uFace; uniform float uA, uN, uTexel;
    float rev(uint b){ b = (b<<16u)|(b>>16u); b = ((b&0x55555555u)<<1u)|((b&0xAAAAAAAAu)>>1u); b = ((b&0x33333333u)<<2u)|((b&0xCCCCCCCCu)>>2u); b = ((b&0x0F0F0F0Fu)<<4u)|((b&0xF0F0F0F0u)>>4u); b = ((b&0x00FF00FFu)<<8u)|((b&0xFF00FF00u)>>8u); return float(b)*2.3283064365386963e-10; }
    void main(){ vec3 n = normalize(uFace*vec3(vUv*2.-1., 1.)); if (uA <= 0.) { o = vec4(textureLod(tSrc, n, 0.).rgb, 1.); return; }
      vec3 t = normalize(cross(abs(n.y) < .9 ? vec3(0., 1., 0.) : vec3(1., 0., 0.), n)), b = cross(n, t), s = vec3(0.); float w = 0., a2 = uA*uA; uint N = uint(uN);
      for (uint i = 0u; i < N; i++) { float u = (float(i)+.5)/uN, f = 6.2831853*rev(i), c2 = (1.-u)/(1.+(a2-1.)*u), c = sqrt(c2), q = sqrt(max(1.-c2, 0.)); vec3 h = t*(q*cos(f)) + b*(q*sin(f)) + n*c, l = 2.*c*h - n; float nl = dot(n, l); if (nl <= 0.) continue;
        float d = c2*(a2-1.)+1., pdf = a2/(3.14159*d*d)*.25; s += textureLod(tSrc, l, max(0., .5*log2(1./(uN*pdf*uTexel)) + 1.)).rgb*nl; w += nl; }
      o = vec4(s/max(w, 1e-4), 1.); }`, { tSrc: { value: src.texture }, uFace: { value: new THREE.Matrix3() }, uA: { value: 0 }, uN: { value: low ? 32 : 64 }, uTexel: { value: 4 * Math.PI / (6 * SIZE * SIZE) } });

  // The light a polished plane sends to the eye: rays of the material's lobe are followed through the mirrored picture and its depth, so near things stay sharp and far ones melt
  const lobe = GLOSS ? passMaterial(`uniform sampler2D tCol, tDep; uniform mat4 uM, uI; uniform vec3 uE, uF, uN; uniform vec4 uK; uniform float uD, uRough; uniform vec2 uSeed;
    float ign(vec2 p){ return fract(52.9829189*fract(dot(p, vec2(.06711056, .00583715)))); }
    void main(){ vec4 first = uI*vec4(vUv*2.-1., -.999, 1.); vec3 dir = normalize(first.xyz/first.w - uF); float up = dot(uN, dir); if (up < 1e-3) { o = vec4(0.); return; }
      vec3 P = uF + dir*((uD - dot(uN, uF))/up), V = normalize(uE - P), T = normalize(cross(uN, abs(uN.y) > .9 ? vec3(0., 0., 1.) : vec3(0., 1., 0.))), B = cross(uN, T); float a = uRough*uRough, z0 = fract(ign(gl_FragCoord.xy) + uSeed.x), z1 = fract(ign(gl_FragCoord.yx + 31.7) + uSeed.y);
      vec4 sum = vec4(0.); float ws = 1e-4;
      for (int i = 0; i < RAYS; i++) {
        float u = (float(i) + z0)/float(RAYS)*.96, f = 2.39996*float(i) + 6.2832*z1, c2 = (1.-u)/(1. + (a*a-1.)*u), sn = sqrt(max(1.-c2, 0.)); vec3 h = T*(sn*cos(f)) + B*(sn*sin(f)) + uN*sqrt(c2), r = reflect(-V, h); float nl = dot(r, uN); if (nl <= .001) continue; ws += nl;
        float t = 0., tp = 0., k = 1.7 + .5*z1; vec2 uv = vUv; bool out_ = false; t = .025*(1. + z0);
        for (int j = 0; j < STEPS; j++) {
          vec4 q = uM*vec4(P + r*t, 1.); vec2 v = q.xy/q.w; if (q.w <= 0. || any(lessThan(v, vec2(0.))) || any(greaterThan(v, vec2(1.)))) { out_ = true; break; }
          uv = v; float z = textureLod(tDep, v, 0.).r*2.-1.;
          if (q.z/q.w > z) {
            vec4 X = uI*vec4(v*2.-1., z, 1.); if (distance(P + r*t, uF) - distance(X.xyz/X.w, uF) < .12 + .6*(t-tp)) { float lo = tp, hi = t; for (int b = 0; b < 3; b++) { float m = (lo+hi)*.5; vec4 p = uM*vec4(P + r*m, 1.); vec2 w = p.xy/p.w; if (p.z/p.w > textureLod(tDep, w, 0.).r*2.-1.) { hi = m; uv = w; } else lo = m; } t = hi; break; }
          }
          tp = t; t *= k; }
        if (out_) continue;
        float b = c2*(a*a-1.)+1., pdf = a*a/(3.14159*b*b)*sqrt(c2)/max(4.*dot(V, h), .05), e = distance(P + r*t, uF); vec2 g = smoothstep(vec2(0.), vec2(.05), min(uv, 1.-uv)); float in_ = g.x*g.y;
        sum += vec4(min(textureLod(tCol, uv, clamp(.5*log2(t*t/(e*e*pdf*float(RAYS)*uK.x) + 1e-6), 0., uK.y)).rgb, vec3(uK.z)), 1.)*nl*in_; }
      o = sum/ws; }`, { tCol: { value: null }, tDep: { value: null }, uM: { value: new THREE.Matrix4() }, uI: { value: new THREE.Matrix4() }, uE: { value: new V3() }, uF: { value: new V3() }, uN: { value: new V3() }, uD: { value: 0 }, uK: { value: new THREE.Vector4() }, uRough: { value: .4 }, uSeed: { value: new THREE.Vector2() } }, { defines: { RAYS: GLOSS, STEPS: quality.tier === 'mid' ? 9 : 11 } }) : null;
  const melt = GLOSS ? passMaterial('uniform sampler2D t; uniform vec2 px; void main(){ vec4 s = vec4(0.); for (int x = -2; x <= 2; x++) for (int y = -2; y <= 2; y++) { float w = (3.-abs(float(x)))*(3.-abs(float(y))); s += textureLod(t, vUv + vec2(x, y)*px, 0.)*w; } o = s/81.; }', { t: { value: null }, px: { value: new THREE.Vector2() } }) : null;

  /* ---- shape of the rooms ---- */
  const inside = (poly, x, z) => { let c = false; for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) if ((poly[i][1] > z) !== (poly[j][1] > z) && x < (poly[j][0] - poly[i][0]) * (z - poly[i][1]) / (poly[j][1] - poly[i][1]) + poly[i][0]) c = !c; return c; };
  function shape(r) {
    const P = r.poly.map(p => [(p[0] + J.map.x) / 100, (p[1] + J.map.y) / 100]), X = [...new Set(P.map(p => p[0]))].sort((a, b) => a - b), Z = [...new Set(P.map(p => p[1]))].sort((a, b) => a - b), N = 48, x0 = X[0], x1 = X[X.length - 1], z0 = Z[0], z1 = Z[Z.length - 1];
    const cell = []; let total = 0; for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) { const c = [x0 + (i + .5) / N * (x1 - x0), z0 + (j + .5) / N * (z1 - z0)]; if (inside(P, ...c)) { total++; cell.push([...c, 1]); } else cell.push([...c, 0]); }
    const rects = []; for (const a of X) for (const b of X) if (b > a + .3) for (const c of Z) for (const d of Z) if (d > c + .3) { let n = 0, q = 0; for (const [x, z, k] of cell) if (x > a && x < b && z > c && z < d) { n++; q += k; } if (n && q / n > .93) rects.push({ a, b, c, d, q }); }
    rects.sort((s, t) => t.q - s.q); const A = rects[0]; let B = null;
    if (!A || A.q / total > .86) B = null; else { let best = 0; for (const t of rects) { let k = 0; for (const [x, z, i] of cell) if (i && x > t.a && x < t.b && z > t.c && z < t.d && !(x > A.a && x < A.b && z > A.c && z < A.d)) k++; const touch = Math.min(A.b, t.b) - Math.max(A.a, t.a) > -.01 && Math.min(A.d, t.d) - Math.max(A.c, t.c) > -.01; if (touch && k > best) { best = k; B = t; } } }
    const ceil = J.groups.filter(g => g.room === r.id && g.mat.startsWith('ceil')).map(g => g.max[1]), top = ceil.length ? Math.max(...ceil) : 2.6;
    const box = t => [new V3(t.a, 0, t.c), new V3(t.b, top, t.d)], all = { a: x0, b: x1, c: z0, d: z1 };
    return { P, top, two: !!B, boxes: B ? [...box(A), ...box(B)] : [...box(all), ...box(all)], mid: B ? [(A.a + A.b) / 2, (A.c + A.d) / 2] : [(x0 + x1) / 2, (z0 + z1) / 2] };
  }
  /** where the probe hangs: near the middle, but with air around it (never in a table or lampshade) */
  function hang(s) {
    const g = ctx.nav.grid[ctx.dining] || Object.values(ctx.nav.grid)[0], { w, h, cell } = ctx.nav; let best = -1e9, p = s.mid;
    for (let j = 0; j < h; j += 2) for (let i = 0; i < w; i += 2) { const x = ((i + .5) * cell + J.map.x) / 100, z = ((j + .5) * cell + J.map.y) / 100; if (!inside(s.P, x, z)) continue; const v = Math.min(g[j * w + i], 55) - 14 * Math.hypot(x - s.mid[0], z - s.mid[1]); if (v > best) { best = v; p = [x, z]; } }
    return new V3(p[0], Math.min(1.4, s.top * .52), p[1]);
  }

  /* ---- probes ---- */
  const probes = {}; let version = 1, geo = 1, lightAt = -9, now = 0, spare = null, job = null; const pool = [];
  for (const r of J.rooms) {
    const s = shape(r), rt = { value: blackCube.texture }, at = hang(s);
    probes[r.id] = { id: r.id, shape: s, at, rt: null, next: null, old: null, dist: null, geo: 0, ver: 0, mix: 1, ref: new V3(1, 1, 1), refB: new V3(1, 1, 1), U: { uPr: rt, uPrB: { value: blackCube.texture }, uPd: { value: blackCube.texture }, uPrC: { value: new THREE.Vector4(...at, 0) }, uPrK: { value: new THREE.Vector4(1, LAST, s.two ? 1 : 0, 0) }, uPrG: { value: new V3(1, 1, 1) }, uPrGB: { value: new V3(1, 1, 1) }, uBox: { value: s.boxes } } };
  }
  const list = Object.values(probes), cubeCam = new THREE.PerspectiveCamera(90, 1, .04, 60); cubeCam.matrixAutoUpdate = cubeCam.matrixWorldAutoUpdate = false;
  cubeCam.projectionMatrix.set(1, 0, 0, 0, 0, 1, 0, 0, 0, 0, -(60 + .04) / (60 - .04), -2 * 60 * .04 / (60 - .04), 0, 0, -1, 0); cubeCam.projectionMatrixInverse.copy(cubeCam.projectionMatrix).invert();
  const mean = id => light.roomU[id].uEnv0.value;
  /** the floor that goes on in the next room without a door: {id, plane}. The floor's shader mixes both rooms' reflection and, in the plan, exposure there */
  function nextTo(g) {
    if (!/floor/.test(g.mat)) return null; const a = J.groups.find(o => o.mat === g.mat && o.room === g.room && !o.dyn);
    for (const o of a ? J.groups : []) {
      if (o.mat !== a.mat || o.room === a.room || o.dyn || !probes[o.room]) continue;
      for (const [k, q] of [[0, 2], [2, 0]]) for (const at of [a.min[k], a.max[k]]) {
        const lo = Math.max(a.min[q], o.min[q]), hi = Math.min(a.max[q], o.max[q]); if (Math.min(Math.abs(at - o.min[k]), Math.abs(at - o.max[k])) > .02 || hi - lo < 1.5) continue;
        if (Object.values(world.doors).some(d => { const p = [d.pivot[0], 0, d.pivot[1]]; return Math.abs(p[k] - at) < .3 && p[q] > lo - .1 && p[q] < hi + .1; })) continue;
        return { id: o.room, plane: new THREE.Vector4(k ? 0 : 1, 0, k ? 1 : 0, at) };
      }
    }
    return null;
  }
  function nextU(g) { const n = nextTo(g), u = {}; if (n) { for (const [k, v] of Object.entries(probes[n.id].U)) u[k + 'N'] = v; for (const k of ['uEnv0', 'uEnv1', 'uRoomE', 'uAmb']) u[k + 'N'] = light.roomU[n.id][k]; u.uNext = { value: n.plane }; } return u; }
  function gains() { for (const p of list) { const m = mean(p.id), g = (o, r) => o.set(...['x', 'y', 'z'].map(k => clamp(m[k] / Math.max(r[k], 1e-4), 0, 20))); g(p.U.uPrG.value, p.ref); g(p.U.uPrGB.value, p.refB); } }

  /** draw the scene for a reflection: no mirrors in mirrors, everything else as it is */
  let nested = false;
  function quietly(f) {
    const was = nested, w = [G.uSw.value.clone(), G.uGw.value.clone()], names = ['uS0', 'uS1', 'uGl0', 'uGl1', 'uGl2'], t = names.map(n => G[n].value); nested = true; G.uSw.value.set(0, 0); G.uGw.value.set(0, 0, 0); for (const n of names) G[n].value = black;
    try { ctx.cut ? ctx.cut.whole(f) : f(); } finally { nested = was; G.uSw.value.copy(w[0]); G.uGw.value.copy(w[1]); names.forEach((n, i) => { G[n].value = t[i]; }); }
  }
  /** the view outside as bright as its light really is: for the eye it is burnt out by day, polished things must not repeat that */
  function plainly(f) { const u = ctx.outside?.U, g = u?.uGain?.value, v = u?.uVeil?.value; if (g !== undefined) u.uGain.value = 1; if (v !== undefined) u.uVeil.value = 0; try { f(); } finally { if (g !== undefined) u.uGain.value = g; if (v !== undefined) u.uVeil.value = v; } }
  /** the whole flat without the walker, whatever the mode hides */
  function complete(f, solidOnly) {
    const v = world.meshes.map(m => m.visible), kids = scene.children.map(c => c.visible); for (const m of world.meshes) { const g = m.userData; m.visible = g.flag !== 2 && g.atlas >= 0 && (!g.var || g.var === ctx.dining) && !(solidOnly && /^glass/.test(J.mats[g.mat].special)); }
    for (const c of scene.children) c.visible = c === world.root || c === ctx.outside?.object; const rad = ctx.materials.shared.uMaxRad.value, lod = ctx.materials.shared.uLod.value; ctx.materials.shared.uMaxRad.value = 200; ctx.materials.shared.uLod.value = 1;
    try { plainly(f); } finally { world.meshes.forEach((m, i) => { m.visible = v[i]; }); scene.children.forEach((c, i) => { c.visible = kids[i]; }); ctx.materials.shared.uMaxRad.value = rad; ctx.materials.shared.uLod.value = lod; }
  }
  /** distances from the probe's centre to everything around it, through clear glass; a window counts as a bright wall */
  function measure(p) {
    const s = low ? 64 : 128, c = p.at, k = renderer.getClearColor(new THREE.Color()), a = renderer.getClearAlpha(); p.dist ||= cube(s, { depth: true }); p.dist.viewport.set(0, 0, s, s); p.dist.scissor.copy(p.dist.viewport);
    renderer.setClearColor(new THREE.Color(FAR, FAR, FAR), 1); scene.overrideMaterial = gauge;
    try { quietly(() => complete(() => { for (let i = 0; i < 6; i++) { aimAt(i, c); p.dist.texture.generateMipmaps = i === 5; renderer.setRenderTarget(p.dist, i); renderer.clear(true, true, false); renderer.render(scene, cubeCam); } }, true)); } finally { scene.overrideMaterial = null; renderer.setClearColor(k, a); }
    p.U.uPd.value = p.dist.texture; p.geo = geo;
  }
  function aimAt(i, c) { const [r, u, f] = FACES[i]; cubeCam.matrixWorld.makeBasis(r, u, f.clone().negate()).setPosition(c.x, c.y, c.z); cubeCam.matrixWorldInverse.copy(cubeCam.matrixWorld).invert(); }
  /** one step of a capture: a face or one level of the filtered cube. true when the new cube is ready */
  function step() {
    const p = job.p, i = job.i++;
    if (i < 6) {
      if (i === 0 && p.geo !== geo) measure(p); aimAt(i, p.at);
      src.viewport.set(0, 0, SIZE, SIZE); src.scissor.copy(src.viewport); src.texture.generateMipmaps = i === 5; quietly(() => complete(() => { renderer.setRenderTarget(src, i); renderer.clear(true, true, false); renderer.render(scene, cubeCam); })); src.texture.generateMipmaps = false;
      return false;
    }
    const l = i - 6; filter.uniforms.uA.value = (l / LAST) ** 2; for (let f = 0; f < 6; f++) { const [r, u, w] = FACES[f]; filter.uniforms.uFace.value.set(r.x, u.x, w.x, r.y, u.y, w.y, r.z, u.z, w.z); into(spare, f, l, filter); }
    return l === LAST;
  }
  /** put a finished capture into use, faded in where it can be seen */
  function swap(p, soft) {
    const { rt, ref } = p.next, k = p.rt; p.next = null; p.rt = rt; p.U.uPr.value = rt.texture; p.refB.copy(p.ref); p.ref.copy(ref); p.U.uPrC.value.set(...p.at, 1); if (p.old) pool.push(p.old); p.old = null;
    if (soft && k) { p.old = k; p.U.uPrB.value = k.texture; p.mix = 0; } else { p.mix = 1; p.U.uPrB.value = blackCube.texture; if (k) pool.push(k); } p.U.uPrK.value.x = p.mix; stats.captures++; gains();
  }
  const start = p => { spare = pool.pop() || filtered(); job = { p, i: 0, ver: version, ref: mean(p.id).clone() }; };
  const finished = () => { const p = job.p; if (p.next) pool.push(p.next.rt); p.next = { rt: spare, ref: job.ref }; p.ver = job.ver; spare = job = null; return p; };

  /* ---- who can be seen: a coarse plan of everything solid, one bit per height ---- */
  const CELL = .05, LAY = [.35, .7, 1.05, 1.4, 1.75, 2.1, 2.45], GW = Math.ceil(J.map.w / 100 / CELL) + 2, GH = Math.ceil(J.map.h / 100 / CELL) + 2, X0 = J.map.x / 100 - CELL, Z0 = J.map.y / 100 - CELL; let solid = null, leaves = [];
  function plot() {
    solid = new Uint8Array(GW * GH);
    for (const m of world.meshes) {
      const g = m.userData; if (g.dyn || g.var || g.flag === 2 || g.atlas < 0 || g.max[1] < LAY[0] || J.mats[g.mat].special || J.mats[g.mat].em || J.mats[g.mat].alpha) continue; const P = m.geometry.attributes.position.array, I = m.geometry.index.array;
      for (let t = 0; t < I.length; t += 3) {
        const a = I[t] * 3, b = I[t + 1] * 3, c = I[t + 2] * 3, lo = Math.min(P[a + 1], P[b + 1], P[c + 1]), hi = Math.max(P[a + 1], P[b + 1], P[c + 1]); if (hi - lo < .02) continue;
        for (let k = 0; k < LAY.length; k++) {
          const h = LAY[k]; if (h <= lo || h >= hi) continue; const q = []; for (const [u, v] of [[a, b], [b, c], [c, a]]) { const ya = P[u + 1] - h, yb = P[v + 1] - h; if ((ya > 0) !== (yb > 0)) { const f = ya / (ya - yb); q.push(P[u] + (P[v] - P[u]) * f, P[u + 2] + (P[v + 2] - P[u + 2]) * f); } }
          const n = Math.ceil(Math.hypot(q[2] - q[0], q[3] - q[1]) / CELL * 2) + 1; for (let i = 0; i <= n; i++) { const x = (q[0] + (q[2] - q[0]) * i / n - X0) / CELL | 0, z = (q[1] + (q[3] - q[1]) * i / n - Z0) / CELL | 0; if (x >= 0 && z >= 0 && x < GW && z < GH) solid[z * GW + x] |= 1 << k; }
        }
      }
    }
    leaves = Object.values(world.doors).filter(d => !d.meshes.some(m => J.mats[m.userData.mat].special)).map(d => { const b = new THREE.Box3(); for (const m of d.meshes) b.union(m.geometry.boundingBox); const s = b.getSize(new V3()), far = (lo, hi, c) => Math.abs(hi - c) > Math.abs(lo - c) ? hi - c : lo - c; return { d, tip: s.x > s.z ? [far(b.min.x, b.max.x, d.pivot[0]), 0] : [0, far(b.min.z, b.max.z, d.pivot[1])] }; });
  }
  const cross = (ax, az, bx, bz, cx, cz) => (bx - ax) * (cz - az) - (bz - az) * (cx - ax);
  /** is the line from a to b free? Solid means: at both of the heights next to the line, so a doubtful case counts as free */
  function sees(ax, ay, az, bx, by, bz) {
    if (!solid) plot(); const L = Math.hypot(bx - ax, bz - az), n = Math.ceil(L / CELL * 1.6);
    for (let i = 1; i < n; i++) { const f = i / n, d = f * L; if (d < .08 || L - d < .14) continue; const x = (ax + (bx - ax) * f - X0) / CELL | 0, z = (az + (bz - az) * f - Z0) / CELL | 0; if (x < 0 || z < 0 || x >= GW || z >= GH) continue; const k = clamp((ay + (by - ay) * f - LAY[0]) / .35 | 0, 0, LAY.length - 2), m = 3 << k; if ((solid[z * GW + x] & m) === m) return false; }
    for (const { d, tip } of leaves) { const a = -d.angle * Math.PI / 180, c = Math.cos(a), s = Math.sin(a), px = d.pivot[0], pz = d.pivot[1], qx = px + tip[0] * c + tip[1] * s, qz = pz - tip[0] * s + tip[1] * c; if (cross(ax, az, bx, bz, px, pz) * cross(ax, az, bx, bz, qx, qz) < 0 && cross(px, pz, qx, qz, ax, az) * cross(px, pz, qx, qz, bx, bz) < 0) return false; }
    return true;
  }
  /** may something of this room be on the screen? */
  function inView(p, e) { if (p.id === ctx.room || inside(p.shape.P, e.x, e.z)) return true; p.pts ||= (() => { const b = p.shape.boxes, o = []; for (let q = 0; q < (p.shape.two ? 2 : 1); q++) for (const u of [.12, .5, .88]) for (const v of [.12, .5, .88]) { const x = b[q * 2].x + (b[q * 2 + 1].x - b[q * 2].x) * u, z = b[q * 2].z + (b[q * 2 + 1].z - b[q * 2].z) * v; if (inside(p.shape.P, x, z)) o.push([x, z]); } return o; })(); return p.pts.some(q => sees(e.x, 1.6, e.z, q[0], 1.6, q[1])); }

  /* ---- flat reflectors, found in the geometry ---- */
  const planes = [], glossy = n => { const d = J.mats[n]; return !!d && !d.special && (!!d.planar || n === 'walnut_t' || n === 'steel_br' || d.rough < .15 && !d.metal && !d.tex && !d.em && Math.max(...d.color) < .02); };   // floors, stone, table tops; screens and dark glass: smooth, black and not metal
  function findPlanes() {
    for (const m of world.meshes) {
      const g = m.userData, d = J.mats[g.mat], kind = d?.special === 'mirror' ? 'mirror' : d?.special === 'glasswin' ? 'window' : glossy(g.mat) ? 'gloss' : null; if (!kind || g.dyn || g.flag === 2 || g.atlas < 0) continue;
      const P = m.geometry.attributes.position.array, N = m.geometry.attributes.normal.array, I = m.geometry.index.array;
      for (let t = 0; t < I.length; t += 3) {
        const a = I[t], n = new V3(N[a * 4], N[a * 4 + 1], N[a * 4 + 2]).normalize(), v = [0, 1, 2].map(k => new V3(P[I[t + k] * 3], P[I[t + k] * 3 + 1], P[I[t + k] * 3 + 2])), area = v[1].clone().sub(v[0]).cross(v[2].clone().sub(v[0])).length() / 2, w = n.dot(v[0]); if (area < 1e-4 || kind === 'gloss' && v[0].y < .05 && n.y > .9) continue;
        let q = planes.find(q => q.kind === kind && q.room === g.room && q.v === g.var && q.n.dot(n) > .999 && Math.abs(q.d - w) < .004);
        if (!q) { const u = Math.abs(n.y) > .9 ? new V3(1, 0, 0) : new V3(-n.z, 0, n.x).normalize(); planes.push(q = { kind, room: g.room, v: g.var, mat: g.mat, n, d: w, u, w: n.clone().cross(u), area: 0, lo: [1e9, 1e9], hi: [-1e9, -1e9], seen: false }); }
        q.area += area; for (const p of v) { const s = [p.dot(q.u), p.dot(q.w)]; for (const k of [0, 1]) { q.lo[k] = Math.min(q.lo[k], s[k]); q.hi[k] = Math.max(q.hi[k], s[k]); } }
      }
    }
    for (let i = planes.length - 1; i >= 0; i--) if (planes[i].area < (planes[i].kind === 'gloss' && !J.mats[planes[i].mat].metal ? .25 : .1)) planes.splice(i, 1);
    for (const q of planes) { const at = (a, b) => q.n.clone().multiplyScalar(q.d).addScaledVector(q.u, a).addScaledVector(q.w, b); q.corners = [at(q.lo[0], q.lo[1]), at(q.hi[0], q.lo[1]), at(q.hi[0], q.hi[1]), at(q.lo[0], q.hi[1])]; q.rough = J.mats[q.mat].rough; q.spots = [.06, .3, .5, .7, .94].flatMap(f => (Math.abs(q.n.y) > .9 ? [.2, .8] : [.5]).map(k => at(q.lo[0] + (q.hi[0] - q.lo[0]) * f, q.lo[1] + (q.hi[1] - q.lo[1]) * k).addScaledVector(q.n, .03))); }
  }
  const clip = new THREE.Vector4(), VP = new THREE.Matrix4();
  /** rectangle [x0, y0, x1, y1] of a plane on the screen (-1..1), or null */
  function frame(q, cam) {
    const e = cam.matrixWorld.elements, side = q.n.x * e[12] + q.n.y * e[13] + q.n.z * e[14] - q.d; if (side < .004) return null;
    VP.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse); const c = q.corners.map(p => clip.set(p.x, p.y, p.z, 1).applyMatrix4(VP).clone()), r = [9, 9, -9, -9], put = p => { const x = p.x / p.w, y = p.y / p.w; r[0] = Math.min(r[0], x); r[1] = Math.min(r[1], y); r[2] = Math.max(r[2], x); r[3] = Math.max(r[3], y); };
    for (let i = 0; i < 4; i++) { const a = c[i], b = c[(i + 1) % 4], W = .02; if (a.w > W) put(a); if ((a.w > W) !== (b.w > W)) put(a.clone().lerp(b, (a.w - W) / (a.w - b.w))); }
    r[0] = Math.max(r[0], -1); r[1] = Math.max(r[1], -1); r[2] = Math.min(r[2], 1); r[3] = Math.min(r[3], 1); return r[2] - r[0] > .004 && r[3] - r[1] > .004 ? r : null;
  }

  /* ---- pictures of the mirrored scene ---- */
  const G = {
    uS0: { value: black }, uS1: { value: black }, uGl0: { value: black }, uGl1: { value: black }, uGl2: { value: black }, uSm: { value: [new THREE.Matrix4(), new THREE.Matrix4()] }, uGm: { value: [new THREE.Matrix4(), new THREE.Matrix4(), new THREE.Matrix4()] },
    uSp: { value: [new THREE.Vector4(), new THREE.Vector4()] }, uGp: { value: [new THREE.Vector4(), new THREE.Vector4(), new THREE.Vector4()] }, uSw: { value: new THREE.Vector2() }, uGw: { value: new V3() }, uSunDir: { value: SUNS.map(s => s.to) }, uSunE: { value: [new V3(), new V3()] }, uSunK: { value: new THREE.Vector2() }
  };
  const slots = [0, 1].slice(0, SLOTS).map(i => ({ i, q: null, w: 0, go: true, rt: null })), floor = { kind: 'gloss', n: new V3(0, 1, 0), d: 0 }, gloss = [0, 1, 2].slice(0, PLANES).map(i => ({ i, q: i ? null : floor, w: i ? 0 : 1, go: true, rt: null }));
  const mirrorCam = new THREE.PerspectiveCamera(); mirrorCam.matrixAutoUpdate = mirrorCam.matrixWorldAutoUpdate = false;
  const M = new THREE.Matrix4(), K = new THREE.Matrix4(), FX = new THREE.Matrix4().makeScale(-1, 1, 1), BIAS = new THREE.Matrix4().set(.5, 0, 0, .5, 0, .5, 0, .5, 0, 0, 1, 0, 0, 0, 0, 1), Pi = new THREE.Matrix4(), pl = new THREE.Vector4(), qv = new THREE.Vector4(), nrm = new V3();
  /** camera behind the mirror: position and axes mirrored, left and right swapped back so that front faces stay front faces; r = the part of the screen it has to fill */
  function mirrored(cam, q, r, slanted) {
    const { n, d } = q; M.set(1 - 2 * n.x * n.x, -2 * n.x * n.y, -2 * n.x * n.z, 2 * d * n.x, -2 * n.x * n.y, 1 - 2 * n.y * n.y, -2 * n.y * n.z, 2 * d * n.y, -2 * n.x * n.z, -2 * n.y * n.z, 1 - 2 * n.z * n.z, 2 * d * n.z, 0, 0, 0, 1);
    const c = mirrorCam; c.matrixWorld.multiplyMatrices(M, cam.matrixWorld).multiply(FX); c.matrixWorldInverse.copy(c.matrixWorld).invert();
    const p = cam.projectionMatrix.elements, near = .03, far = 80, P = c.projectionMatrix; P.set(p[0], 0, -p[8], 0, 0, p[5], p[9], 0, 0, 0, -(far + near) / (far - near), -2 * far * near / (far - near), 0, 0, -1, 0);
    const x0 = -r[2], x1 = -r[0], sx = 2 / (x1 - x0), sy = 2 / (r[3] - r[1]); K.set(sx, 0, 0, -sx * (x0 + x1) / 2, 0, sy, 0, -sy * (r[1] + r[3]) / 2, 0, 0, 1, 0, 0, 0, 0, 1); P.premultiply(K);
    if (slanted) { nrm.copy(n).transformDirection(c.matrixWorldInverse); const e = c.matrixWorld.elements; pl.set(nrm.x, nrm.y, nrm.z, n.x * e[12] + n.y * e[13] + n.z * e[14] - d + .001); qv.set(Math.sign(pl.x), Math.sign(pl.y), 1, 1).applyMatrix4(Pi.copy(P).invert()); pl.multiplyScalar(2 / pl.dot(qv)); const m = P.elements; m[2] = pl.x; m[6] = pl.y; m[10] = pl.z + 1; m[14] = pl.w; }
    c.projectionMatrixInverse.copy(P).invert(); return c;
  }
  function shoot(rt, w, h, cam) { rt.viewport.set(0, 0, w, h); rt.scissor.set(0, 0, w, h); rt.scissorTest = w < rt.width || h < rt.height; renderer.setRenderTarget(rt); renderer.clear(true, true, false); renderer.render(scene, cam); }

  /** side of a gloss picture: in coarse steps, and the one at hand stays while it is not far too large. New targets while somebody turns cost late frames */
  const room = (need, have) => have >= need && have <= need * 2.4 ? have : [64, 96, 144, 208, 304, 448].find(s => s >= need) || 640;
  let W = 1, H = 1, tick = 0, scenery = false;
  const made = { tick: -1, cam: new THREE.Matrix4(), P: new THREE.Matrix4(), ver: -1, w: 0, sample: -1 }; let content = 0;
  function sizes() { const r = renderer.getRenderTarget(); return r ? [r.viewport.z, r.viewport.w] : [W, H]; }
  const near = (a, b, e) => { for (let i = 0; i < 16; i++) if (Math.abs(a.elements[i] - b.elements[i]) > e) return false; return true; };

  const drop = s => { if (s.rt) { s.rt.depthTexture.dispose(); s.rt.dispose(); s.a.dispose(); s.b.dispose(); s.rt = null; } };
  function floorRough() { const m = world.meshes.find(m => m.userData.room === ctx.room && J.mats[m.userData.mat]?.planar && m.userData.max[1] < .1), d = m && J.mats[m.userData.mat]; return d ? d.rough * (d.rtex ? ctx.textures.mean[d.rtex]?.[1] ?? .45 : 1) : .45; }
  function blur(s) {
    const u = lobe.uniforms, n = ctx.post.sample; u.tCol.value = s.rt.texture; u.tDep.value = s.rt.depthTexture; u.uM.value.copy(s.M); u.uI.value.copy(s.I); u.uE.value.copy(s.E); u.uF.value.copy(s.F); u.uN.value.copy(s.q.n); u.uD.value = s.q.d; u.uRough.value = clamp(s.q === floor ? floorRough() : s.q.rough, .08, .6); u.uSeed.value.set((n * .7548777) % 1, (n * .5698403) % 1); u.uK.value.set(s.k, Math.log2(Math.min(s.rt.width, s.rt.height)) - 2, BURN, 0);
    pass(renderer, lobe, s.a); melt.uniforms.t.value = s.a.texture; melt.uniforms.px.value.set(1 / s.a.width, 1 / s.a.height); pass(renderer, melt, s.b);
  }

  function assign(slots, want, face, soft) {
    for (const s of slots) { if (s.q && !face.includes(s.q)) { s.q = null; s.w = 0; } s.go = want.includes(s.q); if (s.q && !s.go && (!soft || s.w <= 0)) { s.q = null; s.w = 0; } }
    for (const q of want) if (!slots.some(s => s.q === q)) { const s = slots.find(s => !s.q); if (s) { s.q = q; s.go = true; s.w = q.seen && soft ? .01 : 1; } }
  }
  /** choose the reflectors that matter for this camera and draw their pictures */
  function draw(cam, w, h, soft, onlyMirrors) {
    const e = new V3().setFromMatrixPosition(cam.matrixWorld), plan = ctx.state.mode === 'plan', face = [];
    if (!plan) for (const q of planes) {
      q.rect = null; if (q.v && q.v !== ctx.dining) { q.seen = false; continue; } if (q.kind === 'gloss' && !GLOSS) continue;
      const r = frame(q, cam); if (!r || !ctx.cam.view && !q.spots.some(p => sees(e.x, e.y, e.z, p.x, p.y, p.z))) { q.seen = false; continue; }
      let k = (r[2] - r[0]) * (r[3] - r[1]) / 4; if (q.kind === 'window') { const o = ctx.outside?.radiance?.(new V3(0, .05, 0).add(q.n).normalize().negate()) || [1, 1, 1], m = mean(q.room); if (o[1] > m.y * 1.2) continue; k *= .3; } if (q.kind === 'gloss') { const v = !!ctx.cam.view, m = J.mats[q.mat]; k *= m.metal ? v && Math.abs(q.n.y) < .9 ? 0 : 8 : Math.abs(q.n.y) > .9 ? 2.5 : q.rough < .15 && !m.planar ? v ? 1 : .5 : 1; if (k < (v ? .0015 : .004)) k = 0; }      // table and worktops matter most: they are seen at a slant. Beside a render a small screen counts too, and upright brass takes the calm probe: its picture shows the steps of the few rays
      if (!k) continue; q.rect = r; q.score = k; face.push(q);
    }
    const best = (list, held) => list.map(q => [q, q.score * (held.some(s => s.q === q) ? 1.3 : 1)]).sort((a, b) => b[1] - a[1]).map(v => v[0]);
    // mirrors, and the polished planes that matter most besides the floor. A picture that loses its place fades out before the next one fades in; what was not on the screen before is simply there
    assign(slots, best(face.filter(q => q.kind !== 'gloss'), slots).slice(0, SLOTS), face, soft); assign(gloss.slice(1), best(face.filter(q => q.kind === 'gloss'), gloss).slice(0, PLANES - 1), face, soft);
    for (const q of face) q.seen = true;
    quietly(() => {
      for (const s of slots) {
        if (!s.q) continue; const on = (v, n, d) => (d < 0 ? Math.floor((clamp(v, -1.02, 1.02) + 1) / 2 * n) - 2 : Math.ceil((clamp(v, -1.02, 1.02) + 1) / 2 * n) + 2) / n * 2 - 1, r = [on(s.q.rect[0], w, -1), on(s.q.rect[1], h, -1), on(s.q.rect[2], w, 1), on(s.q.rect[3], h, 1)];      // on the pixels of the main picture: then the shifts of the frames at rest smooth the edges in the mirror too
        s.rt ||= target(SIDE, SIDE, { ...small, depth: true, samples: quality.msaa }); const pw = (r[2] - r[0]) / 2 * w, ph = (r[3] - r[1]) / 2 * h, k = Math.min(1, SIDE / Math.max(pw, ph)) * (low ? .8 : 1), tw = clamp(Math.round(pw * k), 8, SIDE), th = clamp(Math.round(ph * k), 8, SIDE);
        const c = mirrored(cam, s.q, r, true); shoot(s.rt, tw, th, c); stats.mirrorPasses++; G.uSm.value[s.i].makeScale(tw / SIDE, th / SIDE, 1).multiply(BIAS).multiply(c.projectionMatrix).multiply(c.matrixWorldInverse); G.uSp.value[s.i].set(s.q.n.x, s.q.n.y, s.q.n.z, s.q.d);
      }
      for (const s of gloss) {
        if (onlyMirrors && s.shot === s.q) continue; s.shot = s.q; s.on = false; if (!s.q || plan) continue; const isFloor = s.q === floor; let r = s.q.rect; if (isFloor) { if (e.y < .1) continue; r = [-1, -1, 1, 1]; }
        const m = isFloor ? .2 : .1 + (Math.abs(s.q.n.y) > .9 ? s.q.rough * .6 : 0), r2 = [r[0] - m, r[1] - m, r[2] + m, r[3] + m], pw = (r2[2] - r2[0]) / 2 * w * (isFloor ? .24 : .5), ph = (r2[3] - r2[1]) / 2 * h * (isFloor ? .24 : .5), k = Math.min(1, 640 / Math.max(pw, ph)), tw = room(pw * k, s.rt?.width), th = room(ph * k, s.rt?.height);
        if (!s.rt || s.rt.width !== tw || s.rt.height !== th) { drop(s); s.rt = new THREE.WebGLRenderTarget(tw, th, { type: THREE.HalfFloatType, format: small.format || THREE.RGBAFormat, minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter, generateMipmaps: true, colorSpace: THREE.NoColorSpace, depthTexture: new THREE.DepthTexture(tw, th, THREE.UnsignedIntType) }); if (small.internalFormat) s.rt.texture.internalFormat = small.internalFormat; s.a = target(tw, th); s.b = target(tw, th); }
        const c = mirrored(cam, s.q, r2, !isFloor), S = ctx.materials.shared, lod = S.uLod.value, rad = S.uMaxRad.value; S.uLod.value = 1.5; S.uMaxRad.value = BURN; S.uBare.value = 1; plainly(() => shoot(s.rt, tw, th, c)); S.uLod.value = lod; S.uMaxRad.value = rad; S.uBare.value = 0; stats.glossPasses++;
        s.M ||= new THREE.Matrix4(); s.I ||= new THREE.Matrix4(); s.F ||= new V3(); s.E ||= new V3(); s.M.copy(BIAS).multiply(c.projectionMatrix).multiply(c.matrixWorldInverse); s.I.multiplyMatrices(c.projectionMatrix, c.matrixWorldInverse).invert(); s.F.setFromMatrixPosition(c.matrixWorld); s.E.copy(e);
        G.uGm.value[s.i].copy(s.M); G.uGp.value[s.i].set(s.q.n.x, s.q.n.y, s.q.n.z, s.q.d); const P = c.projectionMatrix.elements; s.k = 4 / (P[0] * P[5] * tw * th); s.on = true;
      }
      for (const s of gloss) if (s.on) blur(s);
    });
    G.uSw.value.set(slots[0]?.q ? slots[0].w : 0, slots[1]?.q ? slots[1].w : 0); G.uGw.value.set(...[0, 1, 2].map(i => gloss[i]?.on ? gloss[i].w : 0));
    G.uS0.value = slots[0]?.q ? slots[0].rt.texture : black; G.uS1.value = slots[1]?.q ? slots[1].rt.texture : black;
    for (const s of gloss) { G['uGl' + s.i].value = s.on ? s.b.texture : black; }
  }
  /** pictures for this camera, unless they are fresh */
  function ready(cam, w, h) {
    const same = near(made.cam, cam.matrixWorld, 1e-6) && near(made.P, cam.projectionMatrix, 3 / w) && made.ver === content && made.w === w, still = same && ctx.post.frames > 0;
    if (same && made.tick === tick && made.sample === ctx.post.sample) return;
    const rt = renderer.getRenderTarget(), f = renderer.getActiveCubeFace(), l = renderer.getActiveMipmapLevel(); draw(cam, w, h, made.tick >= tick - 1, still); made.tick = tick; made.cam.copy(cam.matrixWorld); made.P.copy(cam.projectionMatrix); made.ver = content; made.w = w; made.sample = ctx.post.sample; renderer.setRenderTarget(rt, f, l);
  }
  scene.onBeforeRender = (_, s, cam) => { if (nested || cam !== ctx.camera) return; ready(cam, ...sizes()); };

  /* ---- materials with their own shader ---- */
  const Y = new V3(0, 1, 0), hooks = [], dim = { value: 1 };
  /** Door leaves and panes stand between rooms and share their material with others: just before such a mesh is drawn it gets the probe of the room on the viewer's side */
  function hook(m) {
    const g = m.userData, door = g.dyn ? world.doors[g.dyn] : null, clear = /^glass/.test(J.mats[g.mat].special || ''), box = new THREE.Box3(); for (const o of door ? door.meshes : [m]) box.union(o.geometry.boundingBox); const size = box.getSize(new V3()), mid = box.getCenter(new V3());
    const axes = clear ? axesOf(m) : [], n = clear && axes[0] ? axes[0].clone() : size.x < size.z ? new V3(1, 0, 0) : new V3(0, 0, 1), h = { m, tick: -1, eye: new V3(1e9), room: g.room }, c = new V3(), nn = new V3(), e = new V3();
    const put = (mat, id) => { Object.assign(mat.uniforms, probes[id].U, ctx.materials.bounceOf(id)); for (const k of ['uEnv0', 'uEnv1', 'uRoomE', 'uAmb']) mat.uniforms[k] = light.roomU[id][k]; mat.uniformsNeedUpdate = true; };
    m.onBeforeRender = (_, s, cam, geo, mat) => {
      if (!mat.uniforms?.uPr) return; e.setFromMatrixPosition(cam.matrixWorld);
      if (h.tick !== tick || !h.eye.equals(e)) {
        h.tick = tick; h.eye.copy(e); const a = door ? -door.angle * Math.PI / 180 : 0; c.copy(mid); nn.copy(n); if (door) { c.sub(e.set(door.pivot[0], 0, door.pivot[1])).applyAxisAngle(Y, a).add(door.node.position); nn.applyAxisAngle(Y, a); e.copy(h.eye); }
        const f = e.sub(c).dot(nn) < 0 ? -1 : 1; h.room = null; for (const d of [.1, .25, .45]) if ((h.room = ctx.roomAt(c.x + nn.x * f * d, c.z + nn.z * f * d))) break; if (!probes[h.room]) h.room = g.room;
        h.axes = axes.map(v => v.clone().applyAxisAngle(Y, a));
      }
      put(mat, h.room); if (door && mat.uniforms.uMoved && (mat.uniforms.uMoved.value = light.moved(door)) > 0) light.leafLight(door, h.room, mat.uniforms.uLeaf.value); if (clear) for (let i = 0; i < 4; i++) mat.uniforms.uAxis.value[i].copy(h.axes[i] || h.axes[0] || nn);
    };
    m.onAfterRender = (_, s, cam, geo, mat) => { if (mat.uniforms?.uMoved) mat.uniforms.uMoved.value = 0; if (mat.uniforms?.uPr) put(mat, probes[g.room] ? g.room : list[0].id); };
    hooks.push(h);
  }
  /** upright directions of the large faces of a pane: everything else is a cut edge */
  function axesOf(m) {
    const N = m.geometry.attributes.normal.array, P = m.geometry.attributes.position.array, I = m.geometry.index.array, w = new Map(), v = [new V3(), new V3(), new V3()]; let all = 0;
    for (let t = 0; t < I.length; t += 3) { v.forEach((p, k) => p.fromArray(P, I[t + k] * 3)); const ar = v[1].sub(v[0]).cross(v[2].sub(v[0])).length(), i = I[t] * 4, sg = N[i] + N[i + 2] * 1.01 < 0 ? -1 : 1, k = [N[i] * sg, N[i + 1] * sg, N[i + 2] * sg].join(); w.set(k, (w.get(k) || 0) + ar); all += ar; }
    return [...w].filter(([, ar]) => ar > all * .08).sort((a, b) => b[1] - a[1]).slice(0, 4).map(([k]) => new V3(...k.split(',').map(Number)).normalize());
  }

  /** a leaf that has come to rest in another pose than its rooms were captured with: those two rooms are captured again. A door somebody just walks through is back in its old pose before that */
  function leavesAtRest() {
    for (const d of Object.values(world.doors)) {
      if (d.ux === undefined) continue; if (d.angle !== d.at1) { d.at1 = d.angle; d.since = now; } if (ctx.cam.view || ctx.still || now - d.since < .6 || Math.abs(d.angle - (d.shot ?? d.rest)) < 20) continue;
      d.shot = d.angle; const rooms = [-.45, .45].map(k => ctx.roomAt(d.x - d.uz * k, d.z + d.ux * k)); for (const p of list) if (rooms.includes(p.id)) { p.ver = p.geo = -1; if (job?.p === p) { pool.push(spare); job = spare = null; } } content++; stats.doors = (stats.doors || 0) + 1;
    }
  }

  const api = {
    glsl: `#define GLOSS ${GLOSS}\n#define PLANES ${PLANES}\n` + GLSL,
    uniforms: g => ({ ...(probes[g.room] || list[0]).U, ...nextU(g), ...G, uPlan: { value: glossy(g.mat) ? 1 : 0 } }),
    material(special, g, d) {
      const uTint = { value: new V3(...d.color) };
      if (special === 'mirror') return ctx.materials.custom(g, MIRROR, { uTint });
      return ctx.materials.custom(g, GLASS, { uTint, uAxis: { value: [0, 1, 2, 3].map(() => new V3(0, 0, 1)) }, uPanes: { value: special === 'glasswin' ? 4 : 2 }, uKeep: { value: special === 'glasswin' ? .985 : .94 }, uSoft: { value: g.room === 'bath' ? 1.7 : .35 }, uDim: special === 'glasswin' ? dim : { value: g.room === 'bath' ? .7 : 1 } }, { transparent: true, depthWrite: false, side: THREE.DoubleSide, blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor });
    },
    update(dt) {
      now += dt; tick++; if (!planes.length) { findPlanes(); for (const m of world.meshes) if (m.userData.dyn || /^glass/.test(J.mats[m.userData.mat]?.special || '')) hook(m); } [W, H] = ctx.post.size; const there = ctx.outside?.U?.uReady?.value === 1; if (there && !scenery) { version++; content++; } scenery = there;      // the city has come into view
      let live = false; const e = ctx.cam.eye; leavesAtRest(); dim.value = 1 - .56 * (ctx.eye?.now.out || 0) * (1 - light.night);
      // first picture: the room one stands in must be right at once
      if (!list.some(p => p.ver)) { start(probes[ctx.room] || list[0]); while (!step()); swap(finished(), false); content++; }
      if (job) { const t = performance.now(); for (let n = ctx.busy() ? 1 : 2; n > 0 && job; n--) if (step()) { const p = finished(); if (!inView(p, e)) { swap(p, false); content++; } } stats.captureMs = performance.now() - t; }
      else if (now - lightAt > .12) { let best = null, b = 1e9; for (const p of list) if (p.ver !== version) { const c = p.U.uPrC.value, s = Math.hypot(c.x - e.x, c.z - e.z) + (inView(p, e) ? 0 : 100); if (s < b) { b = s; best = p; } } if (best && (b < 100 || !ctx.busy())) start(best); }
      // rooms that can be seen change together, once all of them are ready: one short fade instead of several
      if (list.some(p => p.next) && !list.some(p => p.old) && !(job && inView(job.p, e)) && !list.some(p => p.ver !== version && now - lightAt < 1.5 && inView(p, e))) { for (const p of list) if (p.next) swap(p, inView(p, e)); content++; live = true; }
      for (const p of list) if (p.old) { p.mix = Math.min(1, p.mix + dt / .3); p.U.uPrK.value.x = p.mix * p.mix * (3 - 2 * p.mix); live = true; if (p.mix >= 1) { pool.push(p.old); p.old = null; p.U.uPrB.value = blackCube.texture; } }
      while (pool.length > 2) pool.pop().dispose();
      for (const s of [...slots, ...gloss]) if (s.q && (s.go ? s.w < 1 : s.w > 0)) { s.w = clamp(s.w + (s.go ? dt : -dt) / .2, 0, 1); live = true; }
      return live;
    },
    light() { version++; lightAt = now; content++; gains(); SUNS.forEach((s, i) => { const w = light.weights[s.layer], k = clamp((Math.max(...w) - .3) / .2, 0, 1); G.uSunE.value[i].set(...s.E.map((v, j) => v * w[j])); G.uSunK.value.setComponent(i, k * k * (3 - 2 * k)); }); }, finish() { version++; content++; lightAt = now; }, textures() { this.finish(); }, dining() { for (const p of list) p.at = hang(p.shape); geo++; version++; content++; }, mode() { content++; },
    refresh() { geo++; version++; content++; },
    restore() { for (const s of [...slots, ...gloss]) { s.rt = null; s.shot = null; s.on = false; } made.tick = -9; for (const p of list) { p.ver = p.geo = 0; p.mix = 1; p.rt = p.old = p.next = p.dist = null; p.U.uPr.value = p.U.uPrB.value = p.U.uPd.value = blackCube.texture; p.U.uPrC.value.w = 0; p.U.uPrK.value.x = 1; } job = spare = null; pool.length = 0; content++; },
    debug: { probes, slots, gloss, planes, stats, G, sees, src, ctx }
  };
  return api;
}
