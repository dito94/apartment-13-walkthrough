// Where a person can stand, and the way from one spot to another. Works on nav.bin (distance to the nearest obstacle, one grid per dining variant). Used by movement.js only.
export const BODY = .16, SOFT = .27;                           // nobody gets closer to an obstacle than BODY; between SOFT and BODY walking towards it slows down (metres)
const MIN = BODY * 100, STEP = .06;                            // smallest clearance of a cell on a route (cm); spacing of route points (m)

export function createNav(ctx) {
  const { J, nav } = ctx, C = nav.cell / 100, ox = J.map.x / 100, oz = J.map.y / 100, W = nav.w, H = nav.h, N = W * H, made = {};
  let F = null;                                                // the field of the variant shown: raw, plan (raw and open door leaves), ok (1 = can be reached)
  const col = x => Math.floor((x - ox) / C), row = z => Math.floor((z - oz) / C), X = i => (i + .5) * C + ox, Z = j => (j + .5) * C + oz;
  const inside = (i, j) => i >= 0 && j >= 0 && i < W && j < H;

  function sample(g, x, z) {                                   // metres, bilinear
    const u = (x - ox) / C - .5, v = (z - oz) / C - .5, i = Math.floor(u), j = Math.floor(v), f = u - i, k = v - j; if (i < 0 || j < 0 || i >= W - 1 || j >= H - 1) return 0;
    const c = j * W + i; return ((g[c] * (1 - f) + g[c + 1] * f) * (1 - k) + (g[c + W] * (1 - f) + g[c + W + 1] * f) * k) / 100;
  }

  /** doors: [{reach, pivot:[x,z], open, gap(angle,x,z)}]: routes keep clear of the open leaves */
  function build(doors) {
    const k = nav.grid[ctx.dining] ? ctx.dining : 'B'; if (made[k]) { F = made[k]; return; }
    const raw = nav.grid[k], plan = new Uint8Array(raw), ok = new Uint8Array(N);
    for (const d of doors) { const r = d.reach + .4, i1 = Math.min(W - 1, col(d.pivot[0] + r)), j1 = Math.min(H - 1, row(d.pivot[1] + r)); for (let j = Math.max(0, row(d.pivot[1] - r)); j <= j1; j++) for (let i = Math.max(0, col(d.pivot[0] - r)); i <= i1; i++) { const c = j * W + i; if (plan[c]) plan[c] = Math.min(plan[c], Math.max(0, d.gap(d.open, X(i), Z(j)) * 100)); } }
    const s = J.rooms[0].stand, q = [Math.floor(s[1] / nav.cell) * W + Math.floor(s[0] / nav.cell)]; ok[q[0]] = 1;
    while (q.length) { const c = q.pop(); for (const n of [c - 1, c + 1, c - W, c + W]) if (n >= 0 && n < N && !ok[n] && plan[n] >= MIN) { ok[n] = 1; q.push(n); } }
    F = made[k] = { raw, plan, ok };
  }

  /** closest spot where somebody can stand and walk away again; a spot in the same room is worth half a metre. null = none within 3 m */
  function nearest(x, z, r = SOFT) {
    const i0 = col(x), j0 = row(z), here = ctx.roomAt(x, z); if (inside(i0, j0) && F.ok[j0 * W + i0] && F.plan[j0 * W + i0] >= r * 100) return { x, z };
    let best = null, bd = 9; for (let j = Math.max(0, j0 - 75); j < Math.min(H, j0 + 76); j++) for (let i = Math.max(0, i0 - 75); i < Math.min(W, i0 + 76); i++) {
      const c = j * W + i, g = F.plan[c]; if (!F.ok[c] || g < MIN) continue; let d = Math.hypot(X(i) - x, Z(j) - z) + Math.max(0, r * 100 - g) * .02; if (d >= bd) continue; if (here && ctx.roomAt(X(i), Z(j)) !== here) d += .5; if (d < bd) { bd = d; best = c; }
    }
    return best === null ? null : { x: X(best % W), z: Z(Math.floor(best / W)) };
  }

  /* ---- A* ---- */
  const cost = new Float32Array(N), from = new Int32Array(N), mark = new Uint32Array(N); let stamp = 0, heap = new Int32Array(4096), keys = new Float32Array(4096), size = 0;
  function put(c, k) { if (size === heap.length) { const h = new Int32Array(size * 2), y = new Float32Array(size * 2); h.set(heap); y.set(keys); heap = h; keys = y; } let i = size++; while (i) { const p = (i - 1) >> 1; if (keys[p] <= k) break; heap[i] = heap[p]; keys[i] = keys[p]; i = p; } heap[i] = c; keys[i] = k; }
  function take() { const top = heap[0], k = keys[--size], c = heap[size]; let i = 0; for (;;) { let m = 2 * i + 1; if (m >= size) break; if (m + 1 < size && keys[m + 1] < keys[m]) m++; if (keys[m] >= k) break; heap[i] = heap[m]; keys[i] = keys[m]; i = m; } heap[i] = c; keys[i] = k; return top; }
  const NB = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]];
  function search(s, e) {
    const g = F.plan, ei = e % W, ej = Math.floor(e / W), far = c => { const a = Math.abs(c % W - ei), b = Math.abs(Math.floor(c / W) - ej); return Math.max(a, b) + .4142 * Math.min(a, b); };
    stamp += 2; size = 0; cost[s] = 0; from[s] = -1; mark[s] = stamp; put(s, far(s));
    while (size) {
      const c = take(); if (c === e) return true; if (mark[c] === stamp + 1) continue; mark[c] = stamp + 1; const i = c % W, j = Math.floor(c / W);
      for (const [dx, dz] of NB) {
        if (!inside(i + dx, j + dz)) continue; const n = c + dz * W + dx; if (mark[n] === stamp + 1 || g[n] < MIN && g[n] <= g[c]) continue;     // a start in a tight corner may climb out
        if (dx && dz && (g[c + dx] < MIN || g[c + dz * W] < MIN)) continue;
        const t = Math.max(0, 36 - g[n]) / 36, k = cost[c] + (dx && dz ? 1.4142 : 1) * (1 + 3 * t * t); if (mark[n] === stamp && k >= cost[n]) continue;
        cost[n] = k; from[n] = c; mark[n] = stamp; put(n, k + far(n));
      }
    }
    return false;
  }

  /** Smooth walk from a to b, or null. {n, x[], z[], s[] metres along, v[] highest comfortable speed there, length, at(s) -> {x, z, dx, dz, v}} */
  function route(a, b) {
    const c0 = row(a.z) * W + col(a.x), c1 = row(b.z) * W + col(b.x); if (!inside(col(a.x), row(a.z)) || !inside(col(b.x), row(b.z)) || !search(c0, c1)) return null;
    let P = []; for (let c = c1; c >= 0; c = from[c]) P.push([X(c % W), Z(Math.floor(c / W)), F.plan[c] / 100]); P.reverse(); P[0] = [a.x, a.z, 1]; if (P.length < 2) P.push([b.x, b.z, 1]); else P[P.length - 1] = [b.x, b.z, 1];
    // pull the string tight, but never closer to an obstacle than the cells it replaces
    const sees = (p, q, lim) => { const d = Math.hypot(q[0] - p[0], q[1] - p[1]), n = Math.ceil(d / .04); for (let i = 1; i < n; i++) if (sample(F.plan, p[0] + (q[0] - p[0]) * i / n, p[1] + (q[1] - p[1]) * i / n) < lim) return false; return true; };
    const T = [P[0]]; for (let i = 0; i < P.length - 1;) { let j = i + 1, lim = .3, best = i + 1; for (; j < P.length && j < i + 160; j++) { lim = Math.min(lim, P[j][2] - .02); if (sees(P[i], P[j], Math.max(lim, BODY))) best = j; else if (j > best + 25) break; } T.push(P[best]); i = best; }
    // even spacing, then round the corners
    const x = [T[0][0]], z = [T[0][1]]; let rest = STEP;
    for (let i = 1; i < T.length; i++) { const dx = T[i][0] - T[i - 1][0], dz = T[i][1] - T[i - 1][1], d = Math.hypot(dx, dz); let t = rest; for (; t < d; t += STEP) { x.push(T[i - 1][0] + dx * t / d); z.push(T[i - 1][1] + dz * t / d); } rest = t - d; }
    if (Math.hypot(b.x - x[x.length - 1], b.z - z[z.length - 1]) > .015 || x.length < 2) { x.push(b.x); z.push(b.z); }
    const n = x.length, room = Float32Array.from(x, (v, i) => sample(F.plan, v, z[i]));
    for (let k = 0; k < 90; k++) for (let q = 1; q < n - 1; q++) { const i = k & 1 ? n - 1 - q : q, nx = x[i] * .5 + (x[i - 1] + x[i + 1]) * .25, nz = z[i] * .5 + (z[i - 1] + z[i + 1]) * .25, c = sample(F.plan, nx, nz); if (c >= .3 || c >= room[i] - 1e-4) { x[i] = nx; z[i] = nz; room[i] = c; } }
    const s = new Float32Array(n), v = new Float32Array(n).fill(9); for (let i = 1; i < n; i++) s[i] = s[i - 1] + Math.hypot(x[i] - x[i - 1], z[i] - z[i - 1]);
    for (let i = 3; i < n - 3; i++) { const ax = x[i] - x[i - 3], az = z[i] - z[i - 3], bx = x[i + 3] - x[i], bz = z[i + 3] - z[i], k = Math.abs(Math.atan2(ax * bz - az * bx, ax * bx + az * bz)) / Math.max(.05, (s[i + 3] - s[i - 3]) / 2); v[i] = Math.max(1, Math.sqrt(2.1 / Math.max(k, .05))); }
    const L = s[n - 1], brake = (u, a) => { for (let i = n - 2; i >= 0; i--) u[i] = Math.min(u[i], Math.sqrt(u[i + 1] ** 2 + a * (s[i + 1] - s[i]))); for (let i = 1; i < n; i++) u[i] = Math.min(u[i], Math.sqrt(u[i - 1] ** 2 + a * (s[i] - s[i - 1]))); };
    brake(v, 1.6); const m = Float32Array.from(v); for (let i = 0; i < n; i++) { let t = 0, w = 0; for (let j = Math.max(0, i - 12); j <= Math.min(n - 1, i + 12); j++) { const k = Math.exp(-(((j - i) / 7) ** 2)); t += Math.min(m[j], m[i] * 1.25) * k; w += k; } v[i] = t / w; }      // no pumping between bends
    v[n - 1] = 0; for (let i = n - 2; i >= 0; i--) v[i] = Math.min(v[i], Math.sqrt(v[i + 1] ** 2 + 2.8 * (s[i + 1] - s[i])));      // brakes in time
    return { n, x, z, s, v, length: L, at(t) { t = Math.min(L, Math.max(0, t)); let lo = 0, hi = n - 1; while (hi - lo > 1) { const m = (lo + hi) >> 1; if (s[m] <= t) lo = m; else hi = m; } const d = Math.max(1e-6, s[hi] - s[lo]), f = (t - s[lo]) / d; return { x: x[lo] + (x[hi] - x[lo]) * f, z: z[lo] + (z[hi] - z[lo]) * f, dx: (x[hi] - x[lo]) / d, dz: (z[hi] - z[lo]) / d, v: v[lo] + (v[hi] - v[lo]) * f }; } };
  }
  return { build, nearest, route, clearance: (x, z) => sample(F.raw, x, z), planned: (x, z) => sample(F.plan, x, z) };
}
