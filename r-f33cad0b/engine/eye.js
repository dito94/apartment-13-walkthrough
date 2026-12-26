// The eye of the visitor: exposure and white balance where he stands and looks, and how they follow him. The level of a single room comes from light.js (eye(room)).
// Near a doorway he already sees a good part of the next room, so the levels of both are mixed over REACH metres of walking distance, more so when he looks that way: walking through is one slow change, not a jump at the threshold.
// Interface (used by engine.js and outside.js):
//   now {ev, wb, out}     what the picture is graded with at this moment; out: 0 = in the flat, 1 = on the terrace
//   aim {ev, wb, out}     where that is going
//   update(dt) -> bool    true while it changes
//   snap()                be there at once (new view, exact light of a render, first picture)
const REACH = 1.4, LEAN = .8, SMOOTH = .38;                  // metres | how much the direction of the look counts | seconds
const clamp = (v, a, b) => Math.min(b, Math.max(a, v)), smooth = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };

export function createEye(ctx) {
  const { J, nav, light } = ctx, W = nav.w, H = nav.h, C = nav.cell / 100, ox = J.map.x / 100, oz = J.map.y / 100, X = c => (c % W + .5) * C + ox, Z = c => (Math.floor(c / W) + .5) * C + oz;
  const now = { ev: 0, wb: 6500, out: 0 }, aim = { ev: 0, wb: 6500, out: 0 }, speed = { ev: 0, m: 0, out: 0 }, at = { x: 1e9, z: 0 }; let fresh = true, mode = '';

  /* walking distance to every other room, through its doorway: a flood from the room's own floor over the free cells of the grid */
  const near = {};
  {
    const grid = nav.grid.B || Object.values(nav.grid)[0], own = new Uint8Array(W * H); J.rooms.forEach((r, i) => { for (let c = 0; c < W * H; c++) if (!own[c] && inside(r.poly, (c % W + .5) * nav.cell, (Math.floor(c / W) + .5) * nav.cell)) own[c] = i + 1; });
    J.rooms.forEach((r, i) => {
      const d = new Float32Array(W * H).fill(9), from = new Int32Array(W * H).fill(-1); let q = []; for (let c = 0; c < W * H; c++) if (own[c] === i + 1) { d[c] = 0; from[c] = c; q.push(c); }
      while (q.length) { const n = []; for (const c of q) { const x = c % W; for (const [k, o] of [[-1, x > 0], [1, x < W - 1], [-W, c >= W], [W, c < W * (H - 1)]]) { const e = c + k; if (!o || own[e] !== i + 1 && !grid[e]) continue; const s = from[c], v = Math.hypot(X(e) - X(s), Z(e) - Z(s)); if (v < d[e] - 1e-4 && v < REACH + .5) { d[e] = v; from[e] = s; n.push(e); } } } q = n; }
      near[r.id] = { d, from };
    });
  }
  function inside(p, x, y) { let c = false; for (let i = 0, j = p.length - 1; i < p.length; j = i++) if ((p[i][1] > y) !== (p[j][1] > y) && x < (p[j][0] - p[i][0]) * (y - p[i][1]) / (p[j][1] - p[i][1]) + p[i][0]) c = !c; return c; }

  /** share of every room in what he sees from here: {room: weight}, sum 1 */
  function shares(x, z, yaw) {
    const i = Math.floor((x - ox) / C), j = Math.floor((z - oz) / C), here = ctx.room, w = { [here]: 1 }; if (i < 0 || j < 0 || i >= W || j >= H) return w; const c = j * W + i, a = yaw * Math.PI / 180;
    for (const r of J.rooms) {
      if (r.id === here) continue; const n = near[r.id], s = n.from[c]; if (s < 0) continue; const own = near[here], mine = own.from[c], b = mine < 0 ? c : mine;
      const d = Math.max(0, n.d[c] - (mine < 0 ? 0 : own.d[c])), ex = X(s) - X(b), ez = Z(s) - Z(b), m = Math.hypot(ex, ez) || 1, cos = (Math.sin(a) * ex - Math.cos(a) * ez) / m;      // the direction from his room to the other one; half way through a doorway both are equally far
      w[r.id] = .5 * (1 - smooth(0, REACH, d)) * (1 + LEAN * cos);
    }
    let t = 0; for (const k in w) if (k !== here) t += w[k]; if (t > .95) for (const k in w) if (k !== here) w[k] *= .95 / t; w[here] = 1 - Math.min(t, .95); return w;
  }

  function target() {
    if (ctx.state.mode === 'plan') return Object.assign(aim, light.eye('all'), { out: 0 }); const g = light.eye(ctx.room); if (light.raw) return Object.assign(aim, { ev: g.ev, wb: g.wb, out: ctx.room === 'terr' ? 1 : 0 });
    const p = ctx.movement.pos, w = shares(p.x, p.z, ctx.cam.yaw); let e = 0, m = 0, k = 0; for (const r in w) { const q = light.eye(r), b = 2 ** (-.4 * q.ev); e += w[r] * b; m += w[r] * b * 1e6 / q.wb; k += w[r] * b; }      // the brighter room counts more: the eye closes for it
    aim.ev = -Math.log2(e) / .4; aim.wb = 1e6 / (m / k); aim.out = smooth(.1, .8, w.terr || 0); return aim;
  }
  /** critically damped: starts and ends softly */
  function follow(key, from, to, dt, eps) { const o = 2 / SMOOTH, x = o * dt, k = 1 / (1 + x + .48 * x * x + .235 * x * x * x), d = from - to, t = (speed[key] + o * d) * dt; speed[key] = (speed[key] - o * t) * k; const v = to + (d + t) * k; if (Math.abs(v - to) < eps && Math.abs(speed[key]) < eps * 8) { speed[key] = 0; return to; } return v; }

  return {
    now, aim, shares, near, snap() { fresh = true; },
    update(dt) {
      target(); const p = ctx.movement.pos, jump = Math.hypot(p.x - at.x, p.z - at.z) > .9 && mode === ctx.state.mode; at.x = p.x; at.z = p.z; mode = ctx.state.mode;      // put somewhere else: a dissolve hides it
      if (fresh || jump) { Object.assign(now, { ev: aim.ev, wb: aim.wb, out: aim.out }); speed.ev = speed.m = speed.out = 0; const was = !fresh; fresh = false; return was; }
      const ev = now.ev, wb = now.wb, out = now.out; now.ev = follow('ev', ev, aim.ev, dt, .002); now.wb = 1e6 / follow('m', 1e6 / wb, 1e6 / aim.wb, dt, .1); now.out = follow('out', out, aim.out, dt, .002);
      return now.ev !== ev || Math.abs(now.wb - wb) > .01 || now.out !== out;
    }
  };
}
