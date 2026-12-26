// The camera: where it is, where it looks and through which lens. Movement and plan modules drive it; views of the renders use shifted lenses.
import * as THREE from 'three';

const RAD = Math.PI / 180, clamp = (v, a, b) => Math.min(b, Math.max(a, v)), ease = t => t * t * (3 - 2 * t), turn = d => ((d + 180) % 360 + 360) % 360 - 180;
/** cameras used by prev.py for views that have no solved camera yet: eye, target (plan cm), focal mm on 36 mm film, aspect */
const FALLBACK = { bed: [[205, 292, 168], [195, 60, 112], 23, 1.34], kitB: [[792, 64, 212], [975, 300, 92], 25, 1.19], kitA: [[600, 190, 150], [1000, 185, 120], 30, 1.34], hall: [[272, 548, 140], [290, 380, 128], 20, .418], livW: [[735, 205, 140], [420, 215, 128], 24, 1.34], livN: [[590, 330, 215], [560, 30, 95], 24, 1.34], bath: [[400, 470, 150], [418, 690, 118], 17, .4945], guest: [[205, 488, 150], [-90, 476, 110], 20, 1.19] };
export function viewCamera(J, id) {
  const c = J.cams[id]?.cam; if (c) return c;
  const [e, t, f, aspect] = FALLBACK[id] || FALLBACK.livW, d = t.map((v, i) => v - e[i]);
  return { eye: e, yaw: Math.atan2(d[0], -d[1]) / RAD, pitch: Math.atan2(d[2], Math.hypot(d[0], d[1])) / RAD, f: f / 36, sx: 0, sy: 0, aspect };
}

export function createCam(ctx) {
  const camera = new THREE.PerspectiveCamera(60, 1, .05, 600); camera.rotation.order = 'YXZ';
  const NEAR = .05, eye = new THREE.Vector3(9.5, 1.6, 2.7); let yaw = 0, pitch = 0, wantYaw = 0, wantPitch = 0, near = NEAR, W = 1, H = 1;
  let lens = { l: -1, r: 1, t: 1, b: -1 }, lensFrom = null, lensK = 1, lensLen = 1, custom = null;   // custom: function(W,H) -> lens, or null = walking lens
  let view = null, rect = null, move = null, level = null, slice = null;

  /** the part of the canvas that panels leave free. The top bar and the row of buttons float over the picture and do not count; a sheet or a side panel does */
  function open() { const i = ctx.insets, low = i.bottom > H * .24, side = i.right > W * .16 && i.right < W * .7, x1 = side ? W - i.right : W, y0 = low ? Math.min(i.top, H * .2) : 0, y1 = low ? H - i.bottom : H; return y1 - y0 < H * .22 ? { x: 0, y: 0, w: W, h: H } : { x: 0, y: y0, w: x1, h: y1 - y0 }; }
  /** walking lens: about 78 degrees wide on a desktop, tall on a phone. Beside or above a panel the middle of the picture moves to the middle of the free part, and it zooms out half the way that would show as much as before */
  function walk(bare = false) { const o = bare ? { x: 0, y: 0, w: W, h: H } : open(), per = (w, h) => clamp(.81 * h / w, .48, .84) * 2 / h, k = Math.sqrt(per(W, H) * per(o.w, o.h)), cx = o.x + o.w / 2, cy = o.y + o.h / 2; return { l: -cx * k, r: (W - cx) * k, t: cy * k, b: -(H - cy) * k }; }
  /** lens of a render camera so that its frame falls exactly on the CSS rectangle r of the canvas */
  function framed(c, r) { const k = r.w * c.f, cx = r.x + r.w * (.5 + c.sx), cy = r.y + r.h / 2 + r.w * c.sy; return { l: -cx / k, r: (W - cx) / k, t: cy / k, b: -(H - cy) / k }; }
  /** without a rectangle: the whole frame if that stays a natural lens, else a crop of it */
  function fit(c) { const a = c.aspect, o = open(); let w = Math.min(o.w, o.h * a); w = Math.max(w, o.w / 2 / Math.tan(47 * RAD) / c.f, o.h / 2 / Math.tan(41 * RAD) / c.f); return framed(c, { x: o.x + (o.w - w) / 2, y: o.y + (o.h - w / a) / 2, w, h: w / a }); }
  const goal = () => custom ? custom(W, H) : view ? (rect ? framed(view.cam, rect) : fit(view.cam)) : walk();
  function relens(sec) { if (sec > 0) { lensFrom = { ...lens }; lensK = 0; lensLen = sec; } else { lensK = 1; lens = goal(); } }

  /** near plane replaced by any plane (Lengyel's oblique clipping): works for every shader and needs no discard. n: the side that stays, d: metres from the plane to the eye along n, negative = the eye is on the side that goes */
  function slant(P, c, nx, ny, nz, d) {
    const n = new THREE.Vector3(nx, ny, nz), q = new THREE.Vector4(), C = new THREE.Vector4(); if (d > -.01) return; n.applyQuaternion(c.quaternion.clone().invert()); C.set(n.x, n.y, n.z, d);
    q.set(Math.sign(C.x), Math.sign(C.y), 1, 1).applyMatrix4(P.clone().invert()); C.multiplyScalar(2 / C.dot(q)); const e = P.elements; e[2] = C.x; e[6] = C.y; e[10] = C.z + 1; e[14] = C.w;
  }
  const api = {
    camera, eye, get yaw() { return yaw; }, get pitch() { return pitch; }, get view() { return view?.id || null; }, get lens() { return lens; }, get gliding() { return !!move; }, walk,
    get near() { return near; }, set near(v) { near = v; },
    /** metres: hides everything above this height while the eye is higher (plan mode), null = off */
    get level() { return level; }, set level(v) { level = v; },
    /** {x, z, at}: hides everything on the far side of the upright plane x*X + z*Z = at while the eye is there: the camera behind a person in a narrow room looks through the wall. Forgotten with every new place */
    get slice() { return slice; }, set slice(v) { slice = v; },
    resize(w, h) { W = w; H = h; lensK = 1; lens = goal(); },
    /** put it somewhere at once (metres, degrees; yaw clockwise from north) */
    place(p, y, pt = 0) { eye.copy(p); yaw = wantYaw = y; pitch = wantPitch = pt; move = slice = null; near = NEAR; },
    /** drag by CSS pixels: what was under the finger stays there. wide: how much further it turns to the sides, for the short way a thumb has on an upright phone */
    look(dx, dy, wide = 1) { const k = Math.atan((lens.t - lens.b) / 2) * 2 / RAD / H * 1.15; wantYaw -= dx * k * wide; wantPitch = clamp(wantPitch + dy * k, -80, 80); if (view) api.leave(); },
    turnTo(y, p = null) { wantYaw = yaw + turn(y - yaw); if (p !== null) wantPitch = p; },
    /** glide to a pose; resolves when there (or when another command takes over) */
    glide(p, y, pt, sec = .9) { return new Promise(done => { slice = null; move?.done(); move = { p0: eye.clone(), p1: p.clone(), y0: yaw, dy: y == null ? null : turn(y - yaw), q0: pitch, dq: pt == null ? null : pt - pitch, t: 0, len: sec, n0: near, done }; }); },
    /** exact camera of a render. The eye may stand in a wall: near (cm from the eye) hides what is in front of it, or cut_y (plan cm) hides the side of that line the eye stands on, or hide (boxes) removes what is inside them (cut.js) */
    toView(id, cam) { view = { id, cam }; ctx.cut?.set(cam.hide || null, ctx.J.cams[id]?.doors); const e = cam.eye; api.place(new THREE.Vector3(e[0] / 100, e[2] / 100, e[1] / 100), cam.yaw, cam.pitch); near = Math.max(.03, (cam.near || 3) / 100); custom = null; relens(0); },
    /** from a view back to walking: lens straightens, and the eye goes to the walker if it stands where nobody can stand */
    leave(sec = .7) { if (!view) return; view = null; rect = null; ctx.cut?.set(null); relens(sec); const p = ctx.movement.eyeOf(); if (near > NEAR * 1.5 || !ctx.movement.free(eye.x, eye.z) || Math.hypot(p.x - eye.x, p.z - eye.z) < .02) api.glide(p, null, null, sec); else ctx.movement.adopt(eye.x, eye.z); },
    setRect(r) { rect = r; if (view) relens(0); },
    /** panels opened or closed (ctx.insets): the picture slides into what they leave free */
    insets() { if (custom || view && rect) return; const g = goal(), from = lensK < 1 ? null : lens; if (from && Object.keys(g).every(e => Math.abs(g[e] - from[e]) < 1e-4)) return; relens(.4); },
    /** other modules' lens: fn(W,H) -> {l,r,t,b} tangents, null = walking lens */
    setLens(fn, sec = 0) { custom = fn; relens(sec); },
    /** true while anything moves */
    update(dt) {
      let on = false;
      if (move) {
        move.t = Math.min(1, move.t + dt / move.len); const k = ease(move.t); eye.lerpVectors(move.p0, move.p1, k); near = move.n0 + (NEAR - move.n0) * (view ? 0 : k);
        if (move.dy !== null) yaw = wantYaw = move.y0 + move.dy * k; if (move.dq !== null) pitch = wantPitch = move.q0 + move.dq * k;
        if (move.t >= 1) { const d = move.done; move = null; d(); } on = true;
      }
      const s = 1 - Math.exp(-dt / .045), dy = wantYaw - yaw, dp = wantPitch - pitch;
      if (Math.abs(dy) + Math.abs(dp) > .004) { yaw += dy * s; pitch += dp * s; on = true; } else { yaw = wantYaw; pitch = wantPitch; }
      if (lensK < 1) { lensK = Math.min(1, lensK + dt / lensLen); const g = goal(), k = ease(lensK); for (const e in g) lens[e] = lensFrom[e] + (g[e] - lensFrom[e]) * k; on = true; }
      if (Math.abs(yaw) > 720) { const t = Math.round(yaw / 360) * 360; yaw -= t; wantYaw -= t; if (move) move.y0 -= t; }
      return on;
    },
    /** write matrices for a w x h target; jitter in pixels */
    project(c, w, h, jx = 0, jy = 0, over = null) {
      const { l, r, t, b } = over || lens, f = c.far, n = near, P = c.projectionMatrix;
      c.position.copy(eye); c.rotation.set(pitch * RAD, -yaw * RAD, 0); c.near = n;
      P.set(2 / (r - l), 0, (r + l) / (r - l) - 2 * jx / w, 0, 0, 2 / (t - b), (t + b) / (t - b) - 2 * jy / h, 0, 0, 0, -(f + n) / (f - n), -2 * f * n / (f - n), 0, 0, -1, 0);
      c.updateMatrixWorld(true); if (view?.cam.cut_y != null) { const d = eye.z - view.cam.cut_y / 100, s = d > 0 ? -1 : 1; slant(P, c, 0, 0, s, s * d); } else if (level !== null) slant(P, c, 0, -1, 0, level - eye.y); else if (slice) slant(P, c, slice.x, 0, slice.z, eye.x * slice.x + eye.z * slice.z - slice.at); c.projectionMatrixInverse.copy(P).invert();
    },
    /** ray through a point of the canvas in CSS pixels */
    ray(x, y) { const X = lens.l + (lens.r - lens.l) * x / W, Y = lens.t + (lens.b - lens.t) * y / H, d = new THREE.Vector3(X, Y, -1).normalize().applyEuler(new THREE.Euler(pitch * RAD, -yaw * RAD, 0, 'YXZ')); return new THREE.Ray(eye.clone(), d); },
    /** world point -> {x, y} CSS pixels, null behind the camera */
    screen(p) { const v = p.clone().sub(eye).applyQuaternion(new THREE.Quaternion().setFromEuler(new THREE.Euler(pitch * RAD, -yaw * RAD, 0, 'YXZ')).invert()); if (v.z > -1e-3) return null; return { x: (v.x / -v.z - lens.l) / (lens.r - lens.l) * W, y: (lens.t - v.y / -v.z) / (lens.t - lens.b) * H }; }
  };
  return api;
}
