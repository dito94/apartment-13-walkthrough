// The ring on the floor. Two of them: a light outline under the mouse pointer (an SVG over the canvas, so the finished picture need not be drawn again while the mouse moves),
// and the goal of a walk, drawn in the scene so that furniture can stand in front of it. Also the soft shadow under the person.
import * as THREE from 'three';

const VERT = 'precision highp float; in vec3 position; uniform mat4 modelMatrix, viewMatrix, projectionMatrix; out vec2 q; void main(){ q = position.xz; gl_Position = projectionMatrix*(viewMatrix*(modelMatrix*vec4(position, 1.))); }';
const decal = (size, frag, uniforms, src) => { const m = new THREE.Mesh(new THREE.PlaneGeometry(size, size).rotateX(-Math.PI / 2), new THREE.RawShaderMaterial({ glslVersion: THREE.GLSL3, vertexShader: VERT, fragmentShader: 'precision highp float; in vec2 q; layout(location=0) out vec4 o;\n' + frag, uniforms, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2, blending: THREE.CustomBlending, blendSrc: src, blendDst: THREE.OneMinusSrcAlphaFactor })); m.renderOrder = -1; m.visible = false; m.matrixAutoUpdate = false; return m; };
const put = (m, x, y, z, k = 1) => { m.position.set(x, y, z); m.scale.setScalar(k); m.updateMatrix(); m.updateMatrixWorld(true); };

export function createMarker(ctx) {
  const max = ctx.materials.shared.uMaxRad, U = { uMaxRad: max, uA: { value: 0 }, uT: { value: 0 } }, S = { uA: { value: .62 } };
  const goal = decal(.9, `uniform float uMaxRad, uA, uT;
    void main(){ float r = length(q), w = fwidth(r), ring = smoothstep(.022 + w, .012, abs(r - .15)), dot = smoothstep(.034 + w, .03 - w*.5, r), t = clamp(uT, 0., 1.), wave = smoothstep(.02 + w, 0., abs(r - mix(.15, .42, 1. - (1.-t)*(1.-t))))*(1.-t);
      float a = max(max(ring, dot), wave*.7)*uA, dark = smoothstep(.3, .1, r)*.22*uA; o = vec4(vec3(1., .985, .96)*uMaxRad/24.*.95*a, a + dark*(1.-a)); }`, U, THREE.OneFactor);
  const shade = decal(1.1, 'uniform float uA; void main(){ float d = length(q*vec2(1., 1.18)); o = vec4(0., 0., 0., uA*(.62*exp(-d*d*46.) + .38*exp(-d*d*13.))*smoothstep(.55, .35, d)); }', S, THREE.ZeroFactor);
  ctx.scene.add(goal, shade); let show = 0, age = 0;

  /* the outline under the pointer */
  let box = null, ring = null, shown = false; const SIDE = .5;
  function dom() {
    box = document.createElement('div'); box.setAttribute('aria-hidden', 'true'); box.style.cssText = 'position:absolute;overflow:hidden;pointer-events:none;contain:strict';
    box.innerHTML = '<svg viewBox="0 0 100 100" width="100" height="100" style="position:absolute;left:0;top:0;transform-origin:0 0;opacity:0;transition:opacity .16s;will-change:transform,opacity"><circle cx="50" cy="50" r="37" fill="none" stroke="#000" stroke-opacity=".28" stroke-width="9"/><circle cx="50" cy="50" r="37" fill="#fff" fill-opacity=".1" stroke="#fdfaf4" stroke-width="5"/></svg>';
    ring = box.firstChild; ctx.canvas.after(box);
  }
  /** unit square 0..100 -> the four picture points of its corners */
  function warp(p) {
    const [a, b, c, d] = p, x1 = b.x - c.x, x2 = d.x - c.x, x3 = a.x - b.x + c.x - d.x, y1 = b.y - c.y, y2 = d.y - c.y, y3 = a.y - b.y + c.y - d.y, k = x1 * y2 - x2 * y1; if (Math.abs(k) < 1e-6) return null;
    const g = (x3 * y2 - x2 * y3) / k, h = (x1 * y3 - x3 * y1) / k, s = .01; return `matrix3d(${[(b.x - a.x + g * b.x) * s, (b.y - a.y + g * b.y) * s, 0, g * s, (d.x - a.x + h * d.x) * s, (d.y - a.y + h * d.y) * s, 0, h * s, 0, 0, 1, 0, a.x, a.y, 0, 1].map(v => +v.toFixed(8)).join()})`;
  }
  return {
    goal, shade, get active() { return show > 0 || goal.visible; },
    /** the goal of a walk */
    set(x, y, z) { put(goal, x, y + .006, z); goal.visible = true; show = 1; age = 0; },
    clear() { show = 0; },
    update(dt) { if (!goal.visible) return false; age += dt; U.uT.value = age / .7; const a = U.uA.value, w = show ? .92 : 0; U.uA.value += (w - a) * (1 - Math.exp(-dt / (show ? .05 : .1))); if (!show && U.uA.value < .01) { goal.visible = false; U.uA.value = 0; } return true; },
    shadow(x, y, z, k) { shade.visible = k > 0; if (k > 0) { S.uA.value = .8 * k; put(shade, x, y + .004, z); } },
    /** outline at a point of the floor, or null */
    hover(p) {
      if (!p) { if (shown) { ring.style.opacity = 0; shown = false; } return; } if (!box) dom(); const c = ctx.canvas; box.style.left = c.offsetLeft + 'px'; box.style.top = c.offsetTop + 'px'; box.style.width = c.clientWidth + 'px'; box.style.height = c.clientHeight + 'px';
      const h = SIDE / 2, q = [[-h, -h], [h, -h], [h, h], [-h, h]].map(([dx, dz]) => ctx.cam.screen(new THREE.Vector3(p.x + dx, p.y, p.z + dz))), t = q.every(Boolean) && warp(q); if (!t) return this.hover(null); ring.style.transform = t; if (!shown) { ring.style.opacity = .95; shown = true; }
    }
  };
}
