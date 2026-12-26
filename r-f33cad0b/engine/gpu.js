// Small GPU helpers shared by light.js, post.js and the specialists' modules.
import * as THREE from 'three';

const tri = new THREE.BufferGeometry();
tri.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3));
const cam = new THREE.Camera(), mesh = new THREE.Mesh(tri), scene = new THREE.Scene();
mesh.frustumCulled = false; mesh.matrixAutoUpdate = false; scene.matrixWorldAutoUpdate = false; scene.add(mesh);

/** Draw a full-screen pass. target null = the canvas. view [x,y,w,h] in target pixels (default: all of it). geometry: something else than the one big triangle. */
export function pass(renderer, material, target = null, view = null, geometry = tri) {
  if (target) {
    const v = view || [0, 0, target.width, target.height];
    target.viewport.set(...v); target.scissor.set(...v); target.scissorTest = !!view;
  }
  mesh.material = material; mesh.geometry = geometry;
  renderer.setRenderTarget(target);
  renderer.render(scene, cam);
  if (target && view) { target.viewport.set(0, 0, target.width, target.height); target.scissor.copy(target.viewport); target.scissorTest = false; }
}

/** Material for pass(): GLSL ES 3.00 fragment source; vUv is 0..1 with v = 0 at the first row of the target. extra may bring its own vertexShader. */
export function passMaterial(fragment, uniforms = {}, extra = {}) {
  return new THREE.RawShaderMaterial({
    glslVersion: THREE.GLSL3, depthTest: false, depthWrite: false, uniforms,
    vertexShader: 'in vec3 position; out vec2 vUv; void main(){ vUv = position.xy*.5+.5; gl_Position = vec4(position.xy, 0., 1.); }',
    fragmentShader: 'precision highp float; precision highp sampler2D; precision highp sampler3D; in vec2 vUv; layout(location=0) out vec4 o;\n' + fragment, ...extra
  });
}

export const ADD = { transparent: true, blending: THREE.CustomBlending, blendEquation: THREE.AddEquation, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor, blendSrcAlpha: THREE.OneFactor, blendDstAlpha: THREE.OneFactor };

/** Colour target. opt: {type, format, internalFormat, filter, depth, samples} */
export function target(w, h, opt = {}) {
  const f = opt.filter || THREE.LinearFilter;
  const rt = new THREE.WebGLRenderTarget(Math.max(1, w), Math.max(1, h), {
    type: opt.type || THREE.HalfFloatType, format: opt.format || THREE.RGBAFormat, minFilter: f, magFilter: f, depthBuffer: !!opt.depth, stencilBuffer: false, samples: opt.samples || 0, generateMipmaps: false, colorSpace: THREE.NoColorSpace
  });
  if (opt.internalFormat) rt.texture.internalFormat = opt.internalFormat;
  return rt;
}

/** What this device can render to. Throws when half-float targets are impossible: nothing here works without them. */
export function checkTargets(renderer) {
  const gl = renderer.getContext(), float = !!gl.getExtension('EXT_color_buffer_float'), half = !!gl.getExtension('EXT_color_buffer_half_float');
  gl.getExtension('OES_texture_float_linear');
  const ok = (internal, format, type) => {
    const t = gl.createTexture(), f = gl.createFramebuffer();
    gl.bindTexture(gl.TEXTURE_2D, t); gl.texImage2D(gl.TEXTURE_2D, 0, internal, 4, 4, 0, format, type, null);
    gl.bindFramebuffer(gl.FRAMEBUFFER, f); gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t, 0);
    const r = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.bindTexture(gl.TEXTURE_2D, null); gl.deleteFramebuffer(f); gl.deleteTexture(t); gl.getError();
    return r;
  };
  const caps = { float, half, rgba16f: ok(gl.RGBA16F, gl.RGBA, gl.HALF_FLOAT), packed: ok(gl.R11F_G11F_B10F, gl.RGB, gl.HALF_FLOAT) };
  renderer.resetState();
  if (!caps.rgba16f) throw new Error('This device cannot draw to half-float targets');
  return caps;
}
/** Options for a compact HDR target without alpha: 4 bytes per pixel where the device can draw to it, else 8. */
export const packed = caps => caps.packed ? { format: THREE.RGBFormat, internalFormat: 'R11F_G11F_B10F' } : {};
