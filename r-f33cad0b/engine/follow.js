// The camera behind the person (third person). It keeps out of walls and furniture with a stack of distance fields, one per slice of height, made from the geometry when it is first needed.
// createFollow(ctx, doors) -> {yaw, dist (asked for), near (what there is room for), look(dYaw, dPitch), zoom(k), start(pos, yaw), place(pos, heading, speed, auto, dt) -> bool, build(), stale(), state}
const RAD = Math.PI / 180, clamp = (v, a, b) => Math.min(b, Math.max(a, v)), turn = d => ((d + 180) % 360 + 360) % 360 - 180;
import { createCaster } from './cast.js';
const LEAST = 1.15, TIGHT = .84, OWN = -25;                   // the camera is never closer than LEAST (metres): where there is no room for it, it looks through what stands behind it (cam.slice). Down to TIGHT only where that view would run past the flat | steepest look down it takes by itself, degrees
const CUTS = [.05, .5, .95, 1.35, 1.7, 2.05, 2.4], BALL = .13, HEAD = 1.52;      // slices in metres; radius kept free around the camera; what the camera circles

export function createFollow(ctx, doors) {
  const { J, nav, world, cam } = ctx, C = nav.cell / 100, ox = J.map.x / 100 - .4, oz = J.map.y / 100 - .4, W = nav.w + 20, H = nav.h + 20, N = W * H; let F = null, madeFor = null; const cast = createCaster(ctx);

  /** distance (metres) to the nearest surface within each slice */
  function build() {
    if (madeFor === ctx.dining) return; madeFor = ctx.dining; const solid = CUTS.slice(1).map(() => new Uint8Array(N));
    for (const m of world.meshes) {
      const g = m.userData; if (g.dyn || g.room === 'all' || g.flag === 2 || g.var && g.var !== ctx.dining) continue;
      const P = m.geometry.attributes.position.array, I = m.geometry.index.array;
      for (let t = 0; t < I.length; t += 3) {
        const a = I[t] * 3, b = I[t + 1] * 3, c = I[t + 2] * 3, y0 = Math.min(P[a + 1], P[b + 1], P[c + 1]), y1 = Math.max(P[a + 1], P[b + 1], P[c + 1]); if (y1 < CUTS[0] || y0 > CUTS[CUTS.length - 1]) continue;
        const ax = (P[a] - ox) / C, az = (P[a + 2] - oz) / C, bx = (P[b] - ox) / C, bz = (P[b + 2] - oz) / C, cx = (P[c] - ox) / C, cz = (P[c + 2] - oz) / C, x0 = Math.floor(Math.min(ax, bx, cx)), x1 = Math.floor(Math.max(ax, bx, cx)), z0 = Math.floor(Math.min(az, bz, cz)), z1 = Math.floor(Math.max(az, bz, cz)); if (x0 < 0 || z0 < 0 || x1 >= W || z1 >= H) continue;
        const cells = []; if (x1 - x0 < 2 && z1 - z0 < 2) { for (let j = z0; j <= z1; j++) for (let i = x0; i <= x1; i++) cells.push(j * W + i); }
        else {
          for (const [px, pz, qx, qz] of [[ax, az, bx, bz], [bx, bz, cx, cz], [cx, cz, ax, az]]) { const n = Math.ceil(Math.max(Math.abs(qx - px), Math.abs(qz - pz)) * 1.5) + 1; for (let k = 0; k <= n; k++) cells.push(Math.floor(pz + (qz - pz) * k / n) * W + Math.floor(px + (qx - px) * k / n)); }
          const det = (bz - cz) * (ax - cx) + (cx - bx) * (az - cz); if (Math.abs(det) > .5) for (let j = z0; j <= z1; j++) for (let i = x0; i <= x1; i++) { const u = ((bz - cz) * (i + .5 - cx) + (cx - bx) * (j + .5 - cz)) / det, v = ((cz - az) * (i + .5 - cx) + (ax - cx) * (j + .5 - cz)) / det; if (u >= 0 && v >= 0 && u + v <= 1) cells.push(j * W + i); }
        }
        for (let s = 0; s < solid.length; s++) if (y1 >= CUTS[s] && y0 <= CUTS[s + 1]) for (const k of cells) solid[s][k] = 1;
      }
    }
    F = solid.map(distance);
  }
  /** exact distance transform, two passes of parabolas; centimetres in a byte */
  function distance(m) {
    const f = new Float32Array(N), n = Math.max(W, H), v = new Int32Array(n), z = new Float32Array(n + 1), r = new Float32Array(n), q = new Float32Array(n), out = new Uint8Array(N);
    const line = (at, len) => { let k = 0; for (let i = 0; i < len; i++) q[i] = f[at(i)]; v[0] = 0; z[0] = -1e20; z[1] = 1e20; for (let i = 1; i < len; i++) { let s; do { const p = v[k]; s = (q[i] + i * i - q[p] - p * p) / (2 * i - 2 * p); } while (s <= z[k] && --k >= 0); k++; v[k] = i; z[k] = s; z[k + 1] = 1e20; } k = 0; for (let i = 0; i < len; i++) { while (z[k + 1] < i) k++; r[i] = (i - v[k]) ** 2 + q[v[k]]; } for (let i = 0; i < len; i++) f[at(i)] = r[i]; };
    for (let i = 0; i < N; i++) f[i] = m[i] ? 0 : 1e6; for (let i = 0; i < W; i++) line(j => j * W + i, H); for (let j = 0; j < H; j++) line(i => j * W + i, W);
    for (let i = 0; i < N; i++) out[i] = Math.min(255, Math.max(0, Math.sqrt(f[i]) - .5) * C * 100); return out;
  }
  function free(x, y, z) {
    const s = y < CUTS[0] ? 0 : y > CUTS[CUTS.length - 1] ? F.length - 1 : CUTS.findIndex(c => c > y) - 1, u = (x - ox) / C - .5, w = (z - oz) / C - .5, i = Math.floor(u), j = Math.floor(w), f = u - i, k = w - j; if (i < 0 || j < 0 || i >= W - 1 || j >= H - 1) return 0;
    const g = F[Math.max(0, s)], c = j * W + i; return Math.min(((g[c] * (1 - f) + g[c + 1] * f) * (1 - k) + (g[c + W] * (1 - f) + g[c + W + 1] * f) * k) / 100, doors.gap(x, z));
  }
  const TOP = J.q.max[1] - .36;                                // under the ceiling
  /** how far the camera may go from p in a direction: slides in smoothly when something comes near the line. Close to his head it may pass nearer to things: he can stand beside a lamp or a door leaf */
  function reach(px, py, pz, dx, dy, dz, far) {
    if (dy > .001) far = Math.min(far, Math.max(.1, (TOP - py) / dy)); else if (dy < -.001) far = Math.min(far, Math.max(.1, (.3 - py) / dy));
    let t = .12, best = far; while (t < best) { const d = free(px + dx * t, py + dy * t, pz + dz * t) - BALL * clamp(t / .45, .15, 1); if (d <= .005) return Math.min(best, Math.max(0, t - .02)); if (t > .4) best = Math.min(best, t + d * 6); t += Math.max(.025, Math.min(d * .8, .2)); } return best;
  }

  const look = new ctx.THREE.Vector3(), s = { yaw: 0, pitch: -9, wy: 0, wp: -9, want: 2.6, d: 2.6, side: .2, lift: 0, climb: 0, x: 0, z: 0, vx: 0, vz: 0, touched: 0, still: 0, own: 0, ask: 0, swing: 0, steep: 0, room: 2.6, least: LEAST, hand: false }, REST = -9;
  /** room behind him when the camera looks along yaw/pitch; also asks a little to the sides and a little ahead in time, so that it comes closer before a wall is in between */
  function behind(yaw, pitch, far, wide) {
    const at = (dy, ahead) => { const y = (yaw + dy) * RAD, p = pitch * RAD, side = s.side; return reach(s.x + Math.cos(yaw * RAD) * side + s.vx * ahead, HEAD + s.lift, s.z + Math.sin(yaw * RAD) * side + s.vz * ahead, -Math.sin(y) * Math.cos(p), -Math.sin(p), Math.cos(y) * Math.cos(p), far); };
    const now = at(0, 0); return wide ? Math.min(now, at(9, 0) + .3, at(-9, 0) + .3, at(18, 0) + .8, at(-18, 0) + .8, at(0, .22) + .25, at(0, .45) + .7) : now;
  }
  /** towards a goal: fast at first (time constant tau), and never slower than min per second, so that it really arrives instead of creeping for seconds */
  const go = (e, tau, min, dt) => { const v = e * (1 - Math.exp(-dt / tau)); return Math.abs(v) >= min * dt ? v : Math.sign(e) * Math.min(Math.abs(e), min * dt); };
  const api = {
    get yaw() { return s.yaw; }, get near() { return s.d; }, get dist() { return s.want; }, build, reach, state: s,
    look(dy, dp) { s.wy += dy; s.wp = clamp(s.wp + dp, -58, 28); s.touched = 2.2; s.own = 1; s.hand = true; },
    zoom(k) { s.want = clamp(s.want * k, 1.1, 4.6); },
    /** the dining corner has changed */
    stale() { madeFor = null; if (F) build(); },
    /** begin behind somebody */
    start(pos, yaw) { build(); Object.assign(s, { yaw, wy: yaw, pitch: REST, wp: REST, x: pos.x, z: pos.z, vx: 0, vz: 0, touched: 0, still: 0, own: 0, lift: 0, side: .15, climb: 0, swing: 0, steep: 0, seek: false, hand: false }); s.least = LEAST; vantage(false); s.climb = s.steep; s.room = behind(yaw, REST + s.climb, s.want); if (s.room < .95 || strays(yaw) > .03) { vantage(true, yaw); s.yaw = s.wy = yaw + s.swing; s.climb = s.steep; s.room = behind(s.yaw, REST + s.climb, s.want); } s.least = nearest(s.yaw); s.d = Math.max(s.room, least(REST + s.climb)); },
    /** speed in m/s, heading in degrees; auto: somebody else steers (click-to-walk), so the camera swings behind him. true while it moves */
    place(pos, heading, speed, auto, dt) {
      s.touched = Math.max(0, s.touched - dt); if (speed > .25) { s.still = 0; s.own = s.touched ? 1 : 0; } else s.still += dt;
      const loose = auto || s.still > .45 && !s.own || s.still > 3 && s.room < .95; if ((s.ask -= dt) <= 0) { s.ask = .12; if (!loose || auto || s.still < 1.2 || s.room < .72 && s.still < 2.2) vantage(loose, heading, loose && !auto); if (loose && !auto) s.own = 0; }      // nobody steers: the camera may look for a better place itself
      if (loose && !s.touched) { const e = turn(heading + s.swing - s.wy); if (s.room < .95) s.seek = true; if (auto || s.seek || Math.abs(s.swing) > 0) s.hand = false; if (auto || s.seek || Math.abs(s.swing) > 0) s.wy += auto ? e * (1 - Math.exp(-dt * 2)) : go(e, .42, 7, dt); if (Math.abs(e) < .5) s.seek = false; } else s.seek = false;
      if (!loose && speed > .25 && !s.touched) { const e = turn(heading - s.wy); s.hand = false; if (Math.abs(e) < 165) s.wy += e * (1 - Math.exp(-dt * Math.min(1, speed))) * (Math.abs(e) < 120 ? 1 : .25); }
      if (speed > .25 && !s.touched) s.wp += (REST - s.wp) * (1 - Math.exp(-dt * .7));
      const a = 1 - Math.exp(-dt / .06), old = { ...s }; s.yaw += (s.wy - s.yaw) * a; s.pitch += (s.wp - s.pitch) * a; const b = 1 - Math.exp(-dt / .07), px = s.x, pz = s.z; s.x += (pos.x - s.x) * b; s.z += (pos.z - s.z) * b; if (dt > 0) { const c = 1 - Math.exp(-dt / .12); s.vx += ((s.x - px) / dt - s.vx) * c; s.vz += ((s.z - pz) / dt - s.vz) * c; }
      // over the shoulder: further to the side when the camera has to come close; in a narrow place it climbs and looks down on him
      const y = s.yaw * RAD, rx = Math.cos(y), rz = Math.sin(y), close = clamp((1.9 - s.d) / 1.2, 0, 1), side = beside(s.yaw, s.d); s.side += (side - s.side) * (1 - Math.exp(-dt / .16)); s.lift += (.12 * close - s.lift) * (1 - Math.exp(-dt / .2));
      s.climb += go(s.steep - s.climb, .3, 5, dt); if (Math.abs(s.climb - old.climb) < .003) s.climb = old.climb;
      s.least += (nearest(s.yaw) - s.least) * (1 - Math.exp(-dt / .2)); const pitch = s.pitch + s.climb, p = pitch * RAD, ok = behind(s.yaw, pitch, s.want, true), low = least(pitch), hard = Math.max(low, behind(s.yaw, pitch, s.want)), e = Math.max(low, ok) - s.d; s.room = ok; s.d += Math.abs(e) < .004 ? e : e < 0 ? e * (1 - Math.exp(-dt / .11)) : go(e, .36, .1, dt); if (s.d > hard + .12) s.d = Math.max(hard + .12, s.d - dt * 16);
      const h = Math.cos(p) * s.d; look.set(s.x + rx * s.side - Math.sin(y) * h, HEAD + s.lift - Math.sin(p) * s.d, s.z + rz * s.side + Math.cos(y) * h); cam.place(look, s.yaw, pitch); cam.slice = through(look, s.x + rx * s.side, HEAD + s.lift, s.z + rz * s.side);
      const moves = ['yaw', 'pitch', 'climb'].some(k => Math.abs(s[k] - old[k]) > .004) || ['d', 'x', 'z', 'lift', 'side'].some(k => Math.abs(s[k] - old[k]) > 4e-4); if (Math.abs(s.yaw) > 720) { const t = Math.round(s.yaw / 360) * 360; s.yaw -= t; s.wy -= t; } return moves;
    }
  };
  /** how far to the side of him the camera stands */
  const beside = (yaw, d) => Math.min(.12 + .2 * clamp((1.9 - d) / 1.2, 0, 1), reach(s.x, HEAD, s.z, Math.cos(yaw * RAD), 0, Math.sin(yaw * RAD), .5));
  /** as near as it may come when it looks down by that much, without going through ceiling or floor */
  const least = pitch => { const y = -Math.sin(pitch * RAD), far = Math.min(s.least, s.want); return y > .001 ? Math.min(far, Math.max(.6, (TOP - HEAD - s.lift) / y)) : y < -.001 ? Math.min(far, Math.max(.6, (.3 - HEAD) / y)) : far; };
  /** What stands between him and the camera: the plane of the first surface behind him, square to the rooms (a door leaf: its own plane). Everything beyond is left out of the picture, so the walls beside him stay whole */
  let key = '', plane = null;
  function through(e, x, y, z) {
    const l = Math.hypot(e.x - x, e.y - y, e.z - z); if (l <= Math.max(s.room, 0) + .015 || l < .2) { key = ''; return plane = null; }
    const k = [e.x, e.y, e.z, x, z].map(v => v.toFixed(3)) + doors.list.map(d => d.angle.toFixed(0)); if (k === key) return plane; key = k; plane = section(e.x - x, e.y - y, e.z - z, x, y, z); if (plane && clear(plane, e.x, e.z)) plane = null; return plane;
  }
  function section(dx, dy, dz, x, y, z) {
    const l = Math.hypot(dx, dy, dz), ux = dx / l, uy = dy / l, uz = dz / l, hit = cast(x, y, z, ux, uy, uz, l + .06, m => m.userData.room !== 'all'); if (!hit) return null;
    const [nx, nz] = facing(hit, ux, uz), hx = x + ux * hit.t, hz = z + uz * hit.t, at = s.x * nx + s.z * nz, gap = at - hx * nx - hz * nz; if (gap < 0) return null;
    return { x: nx, z: nz, wall: hx * nx + hz * nz, at: at - Math.min(gap - .006, Math.max(gap - .12, .3)) };      // what hangs on that wall goes with it; always on his side of the surface, or a door right at his back stays and hides him. He himself is never cut (person.js)
  }
  /** still in front of that surface, with room for the near edge of the picture: then nothing has to go */
  const clear = (p, x, z) => x * p.x + z * p.z - p.wall > .045;
  /** Share of the picture (0..1) that shows nothing of the place he is in, because the wall behind him is left out: lines of sight that run past the flat, or come out behind a wall he cannot look through. The camera looks along yaw from `far` metres behind him */
  const COLS = 14;
  function astray(yaw, far, p) {
    const fx = Math.sin(yaw * RAD), fz = -Math.cos(yaw * RAD), side = beside(yaw, far), ex = s.x - fx * far - fz * side, ez = s.z - fz * far + fx * side, q = p && !clear(p, ex, ez) ? ex * p.x + ez * p.z - p.at : 1; if (q >= 0 && open(ex, ez)) return 0;
    const { l, r } = cam.lens; let lost = 0;
    for (let i = 0; i < COLS; i++) { const u = l + (r - l) * (i + .5) / COLS, dx = fx - fz * u, dz = fz + fx * u; if (q >= 0) { if (!open(ex + dx * .25, ez + dz * .25)) lost++; continue; } const into = dx * p.x + dz * p.z, t = -q / into; if (into < .02 || !open(ex + dx * t + p.x * .12, ez + dz * t + p.z * .12)) lost++; } return lost / COLS;
  }
  /** can he look over to that place at the height of his eyes? */
  function open(x, z) { const dx = x - s.x, dz = z - s.z, l = Math.hypot(dx, dz) || 1; for (let t = 0; ;) { const d = free(s.x + dx * t / l, HEAD, s.z + dz * t / l); if (d <= .015 && t > .12) return false; if (t >= l) return true; t = Math.min(l, t + Math.max(.02, d * .9)); } }
  /** the surface that place() will leave out when the camera stands there */
  const back = (yaw, far = LEAST) => { const sn = Math.sin(yaw * RAD), cs = Math.cos(yaw * RAD), side = beside(yaw, far), p = (s.pitch + s.steep) * RAD, h = Math.cos(p) * far; return section(-sn * h, -Math.sin(p) * far, cs * h, s.x + cs * side, HEAD + .12 * clamp((1.9 - far) / 1.2, 0, 1), s.z + sn * side); };
  /** the same from the usual distance, only where the camera has to go through something */
  const strays = yaw => behind(yaw, s.pitch, LEAST) >= LEAST - .02 ? 0 : astray(yaw, LEAST, back(yaw));
  /** how near the camera has to come so that (nearly) nothing of the picture is empty */
  let asked = '', answer = LEAST;
  function nearest(yaw) {
    const k = [s.x, s.z].map(v => v.toFixed(2)) + yaw.toFixed(1) + cam.lens.r.toFixed(2) + doors.list.map(d => d.angle.toFixed(0)); if (k === asked) return answer; asked = k; if (behind(yaw, s.pitch, LEAST) >= LEAST - .02) return answer = LEAST;
    const p = back(yaw); if (astray(yaw, LEAST, p) < .04) return answer = LEAST; let best = LEAST, b = 9; for (const d of [LEAST, 1.04, .94, TIGHT]) { const v = astray(yaw, d, back(yaw, d)) + (LEAST - d) * .12; if (v < b - 1e-6) { b = v; best = d; } } return answer = best;
  }
  function facing(hit, ux, uz) {
    let nx = hit.nx, nz = hit.nz; const m = Math.hypot(nx, nz); if (hit.mesh.userData.dyn && m > .7) return [nx / m, nz / m];
    const a = Math.max(m > .3 ? Math.abs(nx) : 1, .05) * Math.abs(ux), b = Math.max(m > .3 ? Math.abs(nz) : 1, .05) * Math.abs(uz); return a > b ? [-Math.sign(ux), 0] : [0, -Math.sign(uz)];
  }
  /** Behind a corner two walls are in the way and only one can be left out: how far (metres) the camera would stand outside the second one */
  function corner(yaw) {
    const ux = -Math.sin(yaw * RAD), uz = Math.cos(yaw * RAD), hit = cast(s.x, HEAD, s.z, ux, 0, uz, LEAST + .06, m => m.userData.room !== 'all'); if (!hit) return 0; const [nx, nz] = facing(hit, ux, uz), out = LEAST - hit.t;
    const k = (ux * nx + uz * nz) * out, qx = ux * LEAST + nx * (.14 - k), qz = uz * LEAST + nz * (.14 - k), l = Math.hypot(qx, qz); return l < .1 ? 0 : Math.max(0, l - .05 - reach(s.x, HEAD, s.z, qx / l, 0, qz / l, l));
  }
  /** where he is seen from a natural distance: how much steeper to look and, if the camera is free to turn, how far around him. rest: he stands still, then a small gain is not worth a move */
  function vantage(loose, heading = s.yaw, rest = false) {
    let bc = 9, bs = 0, bq = 0; const need = Math.min(1.6, s.want), base = loose ? heading : s.yaw;
    for (const y of loose ? [0, 25, -25, 50, -50, 75, -75] : [0]) {
      const away = Math.abs(y) * .0085 + (Math.abs(y) > 60 ? .15 : 0) + (y ? .4 * (1 - Math.min(1, reach(s.x, HEAD, s.z, Math.sin((base + y) * RAD), 0, -Math.cos((base + y) * RAD), 1.5) / 1.5)) : 0);      // seen from the side is the last resort, and never with the camera looking at a wall right before him
      let lost = 0, far = .5;                                  // no room behind him: seen through the wall, from LEAST or, if that leaves much of the picture empty, from nearer
      if (behind(base + y, s.pitch, LEAST) < LEAST - .05) { const p = back(base + y), a = astray(base + y, LEAST, p), b = a < .04 ? 1 : astray(base + y, TIGHT, back(base + y, TIGHT)) + .04; far = a <= b ? LEAST : TIGHT; lost = .2 + Math.min(.9, corner(base + y)) + 6 * Math.min(a, b); }
      for (const q of [0, -8, -16]) { if (q && s.pitch + q < OWN - .5) break; const d = behind(base + y, s.pitch + q, s.want), c = Math.max(0, need - Math.max(d, far)) - q * .011 + lost + away - (q === s.steep ? .05 : 0) - (Math.abs(turn(base + y - s.wy)) < 8 ? .12 + (rest ? .14 : 0) : 0); if (c < bc) { bc = c; bs = y; bq = q; } }
    }
    if (loose) s.swing = bs; s.steep = bq;
  }
  /** for tests: what vantage() weighs */
  api.weigh = (yaw, far = LEAST) => { const p = back(yaw, far); return { far: nearest(yaw), room: behind(yaw, s.pitch, LEAST), wide: behind(yaw, s.pitch, s.want), corner: corner(yaw), empty: astray(yaw, far, p), near: astray(yaw, TIGHT, back(yaw, TIGHT)), plane: p }; };
  return api;
}
