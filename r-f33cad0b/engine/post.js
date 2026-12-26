// From the HDR scene to the screen: MSAA target, accumulation while everything rests, bloom, exposure, white balance, the previews' own tone curve (3D table), dither, dissolves, pictures.
import * as THREE from 'three';
import { pass, passMaterial, target, packed, ADD } from './gpu.js';
import { whiteBalance } from './light.js';

const halton = (i, b) => { let f = 1, r = 0; while (i > 0) { f /= b; r += f * (i % b); i = Math.floor(i / b); } return r; };

export function createPost(ctx) {
  const { renderer, quality, caps, lut } = ctx, small = packed(caps);
  const tLut = new THREE.Data3DTexture(new Uint16Array(lut.data), lut.n, lut.n, lut.n);
  Object.assign(tLut, { format: THREE.RGBAFormat, type: THREE.HalfFloatType, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, unpackAlignment: 1 }); tLut.wrapR = tLut.wrapS = tLut.wrapT = THREE.ClampToEdgeWrapping; tLut.needsUpdate = true;
  let W = 1, H = 1, hdr = null, sum = null, bloom = [], prev = null, fade = 0, fadeLen = 1, n = 0, scale = 1, sample = null;

  // each frame counts less the brighter it is, pixel by pixel; the weights add up in alpha. So the edge of a frame before a bright window is smoothed as the eye sees it, not as a camera would (there one frame of sixteen with sky in it makes the pixel white)
  const add = passMaterial('uniform sampler2D t; uniform float uE; void main(){ vec3 c = texelFetch(t, ivec2(gl_FragCoord.xy), 0).rgb; float w = 1./(1. + max(c.r, max(c.g, c.b))*uE); o = vec4(c*w, w); }', { t: { value: null }, uE: { value: 1 } }, ADD);
  // 13-tap reduction; the first step weighs by brightness so that a tiny lamp does not flicker
  const down = passMaterial(`uniform sampler2D t; uniform vec2 px, uvs; uniform float uFirst, uK;
    vec3 g(vec2 d){ vec4 c = texture(t, min(vUv*uvs + d*px, uvs - .5*px)); return uK > 0. ? c.rgb*uK : c.rgb/max(c.a, 1e-5); } float w(vec3 c){ return uFirst > .5 ? 1./(1.+max(c.r, max(c.g, c.b))) : 1.; }
    void main(){ vec3 a=g(vec2(-2,-2)), b=g(vec2(0,-2)), c=g(vec2(2,-2)), d=g(vec2(-2,0)), e=g(vec2(0)), f=g(vec2(2,0)), h=g(vec2(-2,2)), i=g(vec2(0,2)), j=g(vec2(2,2)), k=g(vec2(-1,-1)), l=g(vec2(1,-1)), m=g(vec2(-1,1)), q=g(vec2(1,1));
      vec3 s0=(k+l+m+q)*.25, s1=(a+b+d+e)*.25, s2=(b+c+e+f)*.25, s3=(d+e+h+i)*.25, s4=(e+f+i+j)*.25; float w0=.5*w(s0), w1=.125*w(s1), w2=.125*w(s2), w3=.125*w(s3), w4=.125*w(s4);
      o = vec4((s0*w0+s1*w1+s2*w2+s3*w3+s4*w4)/(w0+w1+w2+w3+w4), 1.); }`, { t: { value: null }, px: { value: new THREE.Vector2() }, uvs: { value: new THREE.Vector2(1, 1) }, uFirst: { value: 0 }, uK: { value: 1 } });
  const up = passMaterial(`uniform sampler2D t; uniform vec2 px; uniform float uK;
    void main(){ vec3 s = texture(t, vUv).rgb*4.; for (int x=-1;x<=1;x++) for (int y=-1;y<=1;y++) if (x!=0||y!=0) s += texture(t, vUv + vec2(x,y)*px).rgb*(x==0||y==0 ? 2. : 1.); o = vec4(s/16.*uK, 1.); }`, { t: { value: null }, px: { value: new THREE.Vector2() }, uK: { value: 1 } }, ADD);
  const U = {
    t: { value: null }, uUv: { value: new THREE.Vector4(1, 1, 1, 1) }, uK: { value: 1 }, tB: { value: null }, uB: { value: .035 }, uBn: { value: 1 / quality.bloom }, uExp: { value: 1 }, uWb: { value: new THREE.Matrix3() },
    tLut: { value: tLut }, uL: { value: new THREE.Vector4(lut.lo, 1 / (lut.hi - lut.lo), (lut.n - 1) / lut.n, .5 / lut.n) }, tP: { value: null }, uP: { value: 0 }, uFlip: { value: 0 }
  };
  const final = passMaterial(`uniform sampler2D t, tB, tP; uniform sampler3D tLut; uniform vec4 uUv, uL; uniform float uK, uB, uBn, uExp, uP, uFlip; uniform mat3 uWb;
    float h(vec2 p){ vec3 q = fract(vec3(p.xyx)*.1031); q += dot(q, q.yzx+33.33); return fract((q.x+q.y)*q.z); }
    void main(){ vec2 uv = uFlip > .5 ? vec2(vUv.x, 1.-vUv.y) : vUv; vec4 q = texture(t, min(uv*uUv.xy, uUv.zw)); vec3 c = uK > 0. ? q.rgb*uK : q.rgb/max(q.a, 1e-5); c += (texture(tB, uv).rgb*uBn - c)*uB;
      c = max(uWb*(c*uExp), 0.); vec3 d = texture(tLut, clamp((log2(max(c, exp2(uL.x)))-uL.x)*uL.y, 0., 1.)*uL.z + uL.w).rgb;
      if (uP > 0.) d = mix(d, texture(tP, uv).rgb, uP);
      vec2 f = gl_FragCoord.xy; o = vec4(d + (vec3(h(f), h(f+17.3), h(f+41.9)) + vec3(h(f+71.7), h(f+113.1), h(f+151.3)) - 1.)/255., 1.); }`, U);

  function free() { for (const r of [hdr, sum, prev, ...bloom]) r?.dispose(); bloom = []; prev = null; }
  function build(w, h, msaa = quality.msaa) {
    const depth = { depth: true, samples: msaa };
    const o = { hdr: target(w, h, { ...depth }), sum: target(w, h, { filter: THREE.LinearFilter }), bloom: [] };
    let bw = w, bh = h; for (let i = 0; i < quality.bloom; i++) { bw = Math.max(2, bw >> 1); bh = Math.max(2, bh >> 1); o.bloom.push(target(bw, bh, small)); }
    return o;
  }
  function runBloom(src, k, uvs, list) {
    let t = src.texture; down.uniforms.px.value.set(1 / src.width, 1 / src.height); down.uniforms.uvs.value.copy(uvs); down.uniforms.uFirst.value = 1; down.uniforms.uK.value = k;
    for (const b of list) { down.uniforms.t.value = t; pass(renderer, down, b); t = b.texture; down.uniforms.px.value.set(1 / b.width, 1 / b.height); down.uniforms.uvs.value.set(1, 1); down.uniforms.uFirst.value = 0; down.uniforms.uK.value = 1; }
    for (let i = list.length - 1; i > 0; i--) { up.uniforms.t.value = list[i].texture; up.uniforms.px.value.set(1 / list[i].width, 1 / list[i].height); up.uniforms.uK.value = 1; pass(renderer, up, list[i - 1]); }
    U.tB.value = list[0].texture;
  }
  const uvs = new THREE.Vector2(1, 1);
  /** k: factor for a single frame; 0 = the sum of many, divided by its weights */
  function show(src, k, to, list, flip) {
    if (U.uB.value > 0) runBloom(src, k, uvs, list);
    U.t.value = src.texture; U.uK.value = k; U.uUv.value.set(uvs.x, uvs.y, uvs.x - .5 / src.width, uvs.y - .5 / src.height); U.uFlip.value = flip ? 1 : 0;
    pass(renderer, final, to);
  }
  const bloomGain = .035, VOID = new THREE.Color(), TONE = [.085, .072, .060], back = new THREE.Matrix3();
  /** where a wall is left out for the camera behind the person one may look past the flat into nothing: a quiet wall tone, always the same on screen. Alpha 1, or three.js multiplies the colour away */
  function clean() { if (!ctx.cam.slice) { renderer.setClearColor(0, 0); renderer.clear(true, true, false); return; } const v = new THREE.Vector3(...TONE).multiplyScalar(1 / U.uExp.value).applyMatrix3(back.copy(U.uWb.value).invert()); renderer.setClearColor(VOID.setRGB(Math.max(v.x, 0), Math.max(v.y, 0), Math.max(v.z, 0)), 1); renderer.clear(true, true, false); renderer.setClearColor(0, 0); }

  const api = {
    get size() { return [W, H]; }, get frames() { return n; },
    /** number of the frame being drawn within a picture, on the screen or off it: reflections draw anew and change their noise with it */
    get sample() { return sample ?? n; }, get scale() { return scale; }, U,
    get done() { return n >= quality.accum && fade <= 0; },
    resize(w, h) { if (w === W && h === H && hdr) return; free(); W = w; H = h; ({ hdr, sum, bloom } = build(w, h)); n = 0; },
    /** exposure in stops, white point in kelvin */
    grade(ev, wb) { U.uExp.value = 2 ** ev; whiteBalance(wb, U.uWb.value); ctx.materials.shared.uMaxRad.value = 24 / 2 ** ev; ctx.materials.shared.uThru.value = 2 ** (-.55 * Math.max(0, ev - 3.4) * ctx.light.night); },
    bloom(on) { U.uB.value = on ? bloomGain : 0; },
    /** sub-pixel offset of the next frame, in pixels */
    jitter: (i = n) => i ? [halton(i, 2) - .5, halton(i, 3) - .5] : [0, 0],
    /** Draw one frame. moving: show it alone (at the working resolution); else add it to the picture so far. */
    frame(moving, s = 1) {
      if (moving) n = 0; else if (n === 0) s = 1;
      scale = moving ? s : 1; const w = Math.round(W * scale), h = Math.round(H * scale), view = [0, 0, w, h];
      const [jx, jy] = moving ? [0, 0] : api.jitter(n); ctx.cam.project(ctx.camera, w, h, jx, jy);
      ctx.materials.shared.uLod.value = moving || n === 0 ? 0 : -.6;
      hdr.viewport.set(...view); hdr.scissor.set(...view); hdr.scissorTest = scale < 1;
      renderer.setRenderTarget(hdr); clean(); renderer.render(ctx.scene, ctx.camera);
      uvs.set(w / W, h / H);
      if (moving) { show(hdr, 1, null, bloom); return; }
      add.uniforms.t.value = hdr.texture; add.uniforms.uE.value = U.uExp.value * .7; if (n === 0) { renderer.setRenderTarget(sum); renderer.clear(true, false, false); }
      pass(renderer, add, sum); n++; show(sum, 0, null, bloom);
    },
    /** same picture again: only exposure, white balance or a dissolve changed */
    present() { if (n > 0) { uvs.set(1, 1); show(sum, 0, null, bloom); } else api.frame(false); },
    restart() { n = 0; },
    /** Blend from what is on screen now to whatever comes next. Call it before the change. */
    dissolve(sec = .35) {
      if (!hdr || ctx.lost || !(n > 0 || ctx.drawn)) return;
      const keep = target(W, H, { type: THREE.UnsignedByteType }), src = n > 0 ? sum : hdr, k = n > 0 ? 0 : 1;
      if (n > 0) uvs.set(1, 1); show(src, k, keep, bloom); prev?.dispose(); prev = keep; U.tP.value = prev.texture; fade = fadeLen = sec; U.uP.value = 1;
    },
    /** true while a dissolve runs */
    update(dt) { if (fade <= 0) return false; fade -= dt; const x = Math.max(0, fade / fadeLen); U.uP.value = x * x * (3 - 2 * x); if (fade <= 0) { U.uP.value = 0; prev?.dispose(); prev = null; U.tP.value = null; } return true; },
    /** A finished picture off screen. On a phone its many shifted frames do the smoothing alone, without the four-fold target. lens: tangents of the frame or null = the present camera refitted. Returns a canvas. */
    picture(w, h, { frames = 16, lens = null, bloom: withBloom = true } = {}) {
      const t = build(w, h, quality.tier === 'low' && frames > 8 ? 0 : quality.msaa), out = target(w, h, { type: THREE.UnsignedByteType }), keepB = U.uB.value, keepP = U.uP.value, px = new Uint8Array(w * h * 4); if (!withBloom) U.uB.value = 0; U.uP.value = 0;
      renderer.setRenderTarget(t.sum); renderer.clear(true, false, false);
      for (let i = 0; i < frames; i++) {
        sample = i; const [jx, jy] = api.jitter(i); ctx.cam.project(ctx.camera, w, h, jx, jy, lens); ctx.materials.shared.uLod.value = i ? -.6 : 0;
        renderer.setRenderTarget(t.hdr); clean(); renderer.render(ctx.scene, ctx.camera); add.uniforms.t.value = t.hdr.texture; add.uniforms.uE.value = U.uExp.value * .7; pass(renderer, add, t.sum);
      }
      sample = null; uvs.set(1, 1); show(t.sum, 0, out, t.bloom, true); renderer.readRenderTargetPixels(out, 0, 0, w, h, px);
      const c = document.createElement('canvas'); c.width = w; c.height = h; c.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(px.buffer), w, h), 0, 0);
      for (const r of [t.hdr, t.sum, out, ...t.bloom]) r.dispose(); U.uB.value = keepB; U.uP.value = keepP; ctx.invalidate('picture');
      return c;
    },
    /** target layout for shader compilation */
    bind() { renderer.setRenderTarget(hdr); },
    restore() { n = 0; fade = 0; U.uP.value = 0; }
  };
  api.bloom(true);
  return api;
}
