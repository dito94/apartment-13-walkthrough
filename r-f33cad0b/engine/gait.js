// How the figure moves: clips by speed, and feet that stay where they are put. Used by person.js only. No three.js in here: plain numbers, so it can be tested without a browser (web/dev/gait.mjs).
//   createGait(rig, clips) -> {q, hip, th, moving, update(...), reset(...), feet, info}
//     rig    {names[], parent[], rest: Float32Array(3 per bone), soles: [left, right] lists of {toe: bool, p: [x, y, z]} in the space of the foot or toe bone}
//     clips  [{name, length (s), speed (m/s), n (keys, evenly spaced, last = first), q: Float32Array(n * bones * 4), hip: Float32Array(n * 3)}], any names; the slowest is standing, the others are gaits in order of speed that share one phase
//   update(dt, x, z, th, ground, room) once per frame: where the body is (metres), which way it faces (rotation about y, 0 = +z), height of the floor at a point relative to the body's own floor, free space (metres) around a point. true while something still moves
//   q, hip: local rotations of all bones and the place of the hips, in the frame of (api.x, api.z, api.th): the figure turns a little later than the body, and when it stops with a foot far ahead it comes to stand up to AHEAD metres further on
// The clips only propose where a foot goes. A foot on the floor is held there (its sole may roll, not slide), a foot in the air makes up for the difference before it lands, and the legs are bent to fit.
// Standing: when the body has turned or stopped in mid-stride, the feet step to their places one after the other.
const RAD = Math.PI / 180, PI = Math.PI, clamp = (v, a, b) => Math.min(b, Math.max(a, v)), fall = (dt, t) => 1 - Math.exp(-dt / t), ease = t => t * t * (3 - 2 * t), wrap = a => a - 2 * PI * Math.round(a / (2 * PI)), frac = v => v - Math.floor(v);
const mul = (a, b) => [a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1], a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0], a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3], a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2]];
const inv = q => [-q[0], -q[1], -q[2], q[3]], unit = v => { const l = Math.hypot(...v) || 1; return v.map(c => c / l); }, dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2], cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const add = (a, b, k = 1) => [a[0] + b[0] * k, a[1] + b[1] * k, a[2] + b[2] * k], rot = (q, v) => { const t = cross(q, v).map(c => 2 * c), u = cross(q, t); return [v[0] + q[3] * t[0] + u[0], v[1] + q[3] * t[1] + u[1], v[2] + q[3] * t[2] + u[2]]; };
const about = (axis, a) => { const s = Math.sin(a / 2), q = [0, 0, 0, Math.cos(a / 2)]; q[axis] = s; return q; }, Y = a => about(1, a), smooth = (o, k, to, t, dt) => { const w = 2 / t, e = o[k] - to, x = w * dt, d = 1 / (1 + x + .48 * x * x + .235 * x * x * x), v = o.vel[k] || 0, m = (v + w * e) * dt; o.vel[k] = (v - w * m) * d; o[k] = to + (e + m) * d; }, near = (q, k) => unit([q[0] * k, q[1] * k, q[2] * k, 1 + (Math.abs(q[3]) - 1) * k].map((c, i) => i < 3 && q[3] < 0 ? -c : c));      // near: part k of a rotation
/** rotation that takes the frame (u, n) to (v, m); u, n and v, m are unit vectors at right angles */
function reframe(u, n, v, m) {
  const a = [u, n, cross(u, n)], b = [v, m, cross(v, m)], M = [0, 1, 2].map(i => [0, 1, 2].map(j => b[0][i] * a[0][j] + b[1][i] * a[1][j] + b[2][i] * a[2][j])), t = M[0][0] + M[1][1] + M[2][2];
  if (t > 0) { const s = Math.sqrt(t + 1) * 2; return [(M[2][1] - M[1][2]) / s, (M[0][2] - M[2][0]) / s, (M[1][0] - M[0][1]) / s, s / 4]; }
  const i = M[0][0] > M[1][1] ? (M[0][0] > M[2][2] ? 0 : 2) : M[1][1] > M[2][2] ? 1 : 2, j = (i + 1) % 3, k = (i + 2) % 3, s = Math.sqrt(Math.max(1e-12, 1 + M[i][i] - M[j][j] - M[k][k])) * 2, q = [0, 0, 0, (M[k][j] - M[j][k]) / s]; q[i] = s / 4; q[j] = (M[j][i] + M[i][j]) / s; q[k] = (M[k][i] + M[i][k]) / s; return q;
}

const AHEAD = .13;

export function createGait(rig, clips) {
  const N = rig.names.length, id = n => rig.names.indexOf(n), LEG = ['L', 'R'].map(s => ({ thigh: id('thigh' + s), shin: id('shin' + s), foot: id('foot' + s), toe: id('toe' + s), hipH: id('hipH' + s), knH: id('knH' + s) })), SPINE = ['spine1', 'spine2', 'chest', 'neck', 'head'].map(id);
  const rest = b => [rig.rest[b * 3], rig.rest[b * 3 + 1], rig.rest[b * 3 + 2]], [stand, ...gaits] = [...clips].sort((a, b) => a.speed - b.speed), walk = gaits[0], run = gaits[1] || walk;
  const pose = () => ({ q: new Float32Array(N * 4), hip: new Float32Array(3), Q: Array.from({ length: N }, () => [0, 0, 0, 1]), P: Array.from({ length: N }, () => [0, 0, 0]) });

  function sample(c, ph, o) {
    const x = frac(ph) * (c.n - 1), i = Math.min(c.n - 2, Math.floor(x)), f = x - i; let a = i * N * 4, b = a + N * 4;
    for (let k = 0; k < N * 4; k += 4, a += 4, b += 4) { const s = c.q[a] * c.q[b] + c.q[a + 1] * c.q[b + 1] + c.q[a + 2] * c.q[b + 2] + c.q[a + 3] * c.q[b + 3] < 0 ? -f : f; let l = 0; for (let e = 0; e < 4; e++) { const v = o.q[k + e] = c.q[a + e] * (1 - f) + c.q[b + e] * s; l += v * v; } l = 1 / Math.sqrt(l); for (let e = 0; e < 4; e++) o.q[k + e] *= l; }
    for (let e = 0; e < 3; e++) o.hip[e] = c.hip[i * 3 + e] * (1 - f) + c.hip[i * 3 + 3 + e] * f; return o;
  }
  /** o = a and k of b */
  function mix(a, b, k, o) { for (let i = 0; i < N * 4; i += 4) { let d = 0, l = 0; for (let e = 0; e < 4; e++) d += a.q[i + e] * b.q[i + e]; const s = d < 0 ? -k : k; for (let e = 0; e < 4; e++) { const v = o.q[i + e] = a.q[i + e] * (1 - k) + b.q[i + e] * s; l += v * v; } l = 1 / Math.sqrt(l); for (let e = 0; e < 4; e++) o.q[i + e] *= l; } for (let e = 0; e < 3; e++) o.hip[e] = a.hip[e] * (1 - k) + b.hip[e] * k; return o; }
  const local = (o, b) => [o.q[b * 4], o.q[b * 4 + 1], o.q[b * 4 + 2], o.q[b * 4 + 3]], setLocal = (o, b, q) => { for (let e = 0; e < 4; e++) o.q[b * 4 + e] = q[e]; };
  function fk(o) { for (let b = 0; b < N; b++) { const p = rig.parent[b]; if (p < 0) { o.Q[b] = local(o, b); o.P[b] = [...o.hip]; } else { o.Q[b] = mul(o.Q[p], local(o, b)); o.P[b] = add(o.P[p], rot(o.Q[p], rest(b))); } } return o; }
  /** points of the sole: ankle at p, foot turned by q, toes bent by t */
  const sole = (i, p, q, t) => rig.soles[i].map(s => add(p, rot(q, s.toe ? add(rest(LEG[i].toe), rot(t, s.p)) : s.p)));

  /* ---- what the clips do with the feet ---- */
  const STEPS = 160, tmp = pose();
  function study(c) {
    const raw = Array.from({ length: STEPS }, (_, k) => { fk(sample(c, k / STEPS, tmp)); return [0, 1].map(i => ({ s: sole(i, tmp.P[LEG[i].foot], tmp.Q[LEG[i].foot], local(tmp, LEG[i].toe)), z: tmp.P[LEG[i].foot][2] })); });
    const down = [0, 1].map(i => { const r = raw.map((f, k) => { const g = raw[(k + 1) % STEPS][i].s, s = f[i].s; let lo = 0; s.forEach((p, j) => { if (p[1] < s[lo][1]) lo = j; }); return c === stand || s[lo][1] < .014 && Math.abs((g[lo][2] - s[lo][2]) * STEPS / c.length + c.speed) < .45; }); for (let k = 0; k < STEPS; k++) { const a = r[(k + STEPS - 3) % STEPS], b = r[(k + 3) % STEPS]; if (a && b) r[k] = true; } return r; });
    const zs = [0, 1].map(i => raw.map(f => f[i].z)), mid = (Math.min(...zs[0], ...zs[1]) + Math.max(...zs[0], ...zs[1])) / 2;
    // phase at which foot i, in the air, passes the other one: there both stand side by side as they do at rest
    const pass = [0, 1].map(i => { let best = 0, e = 9; for (let k = 0; k < STEPS; k++) if (!down[i][k]) { const d = Math.abs(zs[i][k] - zs[1 - i][k]); if (d < e) { e = d; best = k; } } return best / STEPS; });
    const middle = i => { let x = 0, y = 0; down[i].forEach((d, k) => { if (d) { x += Math.cos(k / STEPS * 2 * PI); y += Math.sin(k / STEPS * 2 * PI); } }); return frac(Math.atan2(y, x) / (2 * PI)); };
    return { down, mid, pass, stride: c.speed * c.length, middle: middle(0), land: (i, ph) => { let k = Math.floor(frac(ph) * STEPS), n = 0; while (n < STEPS && !down[i][(k + n) % STEPS]) n++; return n / STEPS; } };
  }
  for (const c of [stand, ...gaits]) c.f = study(c); const d0 = wrap((run.f.middle - walk.f.middle) * 2 * PI) / (2 * PI), shift = Math.abs(d0) > .08 ? d0 : 0;      // gaits that are not lined up already: bring the standing foot together
  const down = (i, ph, r) => { const c = r > .5 ? run : walk; return c.f.down[i][Math.floor(frac(ph + (r > .5 ? shift : 0)) * STEPS)]; };

  /* ---- state ---- */
  const RUN = [2.32, 2.46], S = { x: 0, z: 0, th: 0, root: 0, vx: 0, vz: 0, v: 0, v0: 0, a: 0, w: 0, run: 0, fast: false, ph: walk.f.pass[1], rate: 0, t: 0, still: 9, walking: false, drop: 0, lead: 0, lean: 0, bank: 0, fx: 0, fz: 0, ax: 0, az: 0, bx: 0, bz: 0, sx: 0, sz: 0, vel: {}, fresh: true }, A = pose(), W = pose(), R = pose(), O = pose();
  const F = [0, 1].map(() => ({ held: true, p: [0, 0, 0], q: [0, 0, 0, 1], dx: 0, dy: 0, dz: 0, yaw: 0, tilt: [0, 0, 0, 1], step: null, base: 0, swing: 0, s: null, raw: null, pulled: false, early: false }));
  const flat = q => { const f = rot(q, [0, 0, 1]); return Math.atan2(f[0], f[2]); }, world = (p, base = 0) => { const s = Math.sin(S.th), c = Math.cos(S.th); return [S.fx + p[0] * c + p[2] * s, p[1] + base, S.fz - p[0] * s + p[2] * c]; };
  /** the difference between where a foot is and where the clip would have it */
  function rebase(f, D) { f.dx = f.p[0] - D.p[0]; f.dy = f.p[1] - D.p[1]; f.dz = f.p[2] - D.p[2]; f.yaw = wrap(flat(f.q) - flat(D.q)); f.tilt = mul(mul(Y(-f.yaw), f.q), inv(D.q)); }
  const place = (f, D) => { f.p = [D.p[0] + f.dx, D.p[1] + f.dy, D.p[2] + f.dz]; f.q = unit(mul(Y(f.yaw), mul(f.tilt, D.q))); };

  function update(dt, x, z, th, ground = () => 0, room = () => 1) {
    const jump = S.fresh || Math.hypot(x - S.x, z - S.z) > Math.max(.22, dt * 5);
    if (jump) {                                                // put somewhere else: the feet come along as they are
      const a = S.fresh ? 0 : wrap(th - S.root), c = Math.cos(a), s = Math.sin(a), X = S.x, Z = S.z; const go = p => { const u = p[0] - X, w = p[2] - Z; return [x + u * c + w * s, p[1], z - u * s + w * c]; };
      for (const f of F) { f.p = go(f.p); f.s = f.s?.map(go) || null; f.raw = f.raw?.map(go) || null; f.q = mul(Y(a), f.q); const u = f.dx; f.dx = u * c + f.dz * s; f.dz = f.dz * c - u * s; } const v = S.vx; S.vx = v * c + S.vz * s; S.vz = S.vz * c - v * s; for (const [i, j] of [['ax', 'az'], ['bx', 'bz'], ['sx', 'sz']]) { const u = S[i]; S[i] = u * c + S[j] * s; S[j] = S[j] * c - u * s; } S.th = S.fresh ? th : S.th + a; S.x = x; S.z = z; S.root = th; if (S.fresh) { S.vx = S.vz = S.v = S.w = S.run = S.rate = S.lead = S.lean = S.bank = S.drop = S.ax = S.az = S.bx = S.bz = S.sx = S.sz = 0; S.vel = {}; S.walking = false; S.still = 0; }
    }
    const vx = dt > 0 ? (x - S.x) / dt : 0, vz = dt > 0 ? (z - S.z) / dt : 0, turning = dt > 0 ? wrap(th - S.root) / dt : 0; if (dt > 0 && !jump) { const k = fall(dt, .04); S.vx += (vx - S.vx) * k; S.vz += (vz - S.vz) * k; } S.x = x; S.z = z; S.root = th;
    // the figure turns after the body, slower when it stands: the feet have to come along
    { const e = wrap(th - S.th), slow = S.walking ? ease(clamp((S.v0 - .3) / .8, 0, 1)) : 0, m = (300 + 260 * slow) * RAD * dt; S.th += clamp(e * fall(dt, .13 - .06 * slow), -m, m); } const off = wrap(th - S.th);
    const v0 = S.v; S.v = S.vx * Math.sin(S.th) + S.vz * Math.cos(S.th); const speed = S.v0 = Math.hypot(S.vx, S.vz); if (dt > 0) S.a += ((S.v - v0) / dt - S.a) * fall(dt, .05);

    /* which gait, how much of it */
    const go = S.walking ? !(S.v < .1 || S.v < .55 && S.a < -2) : S.v > .16 && S.a > -1; const change = go !== S.walking || S.fresh; S.walking = go;
    if (go && change) { const f = F.map((q, i) => (q.step ? -9 : 0) + (q.p[0] - x) * Math.sin(th) + (q.p[2] - z) * Math.cos(th) - (i ? -1 : 1) * clamp(off + turning * .1, -1, 1) * .12), i = f[0] < f[1] ? 0 : 1; S.ph = frac(walk.f.pass[i] - .05); S.fast = S.v > RUN[1]; }      // the foot that is behind goes first, in a turn the one on the inside
    if (S.v > RUN[1]) S.fast = true; else if (S.v < RUN[0]) S.fast = false; S.run += clamp((S.fast && go ? 1 : 0) - S.run, -dt / .3, dt / .3); const r = ease(S.run);
    const want = go ? clamp((S.v / walk.speed) ** .45, .34, 1) : 0; smooth(S, 'w', want, go ? .15 : .24, dt); S.w = clamp(S.w, 0, 1); if (!go && S.w < .002) S.w = S.vel.w = 0;
    if (go) { S.bx *= Math.exp(-dt / .35); S.bz *= Math.exp(-dt / .35); } else if (change && !S.fresh) { let far = Math.max(...F.map(f => (f.p[0] - x) * Math.sin(S.th) + (f.p[2] - z) * Math.cos(S.th))); far = clamp(far * .6, 0, AHEAD); while (far > .01 && room(x + Math.sin(S.th) * far, z + Math.cos(S.th) * far) < .19) far -= .02; S.bx = Math.sin(S.th) * Math.max(0, far); S.bz = Math.cos(S.th) * Math.max(0, far); }
    smooth(S, 'ax', S.bx, .3, dt); smooth(S, 'az', S.bz, .3, dt); S.fx = x + S.ax; S.fz = z + S.az;
    const kw = clamp((S.v / walk.speed) ** .5, 1, 1.2), kr = clamp((S.v / run.speed) ** .5, .8, 1.1), stride = ((1 - r) * walk.f.stride * kw + r * run.f.stride * kr) * Math.max(S.w, .4); S.turn = (S.turn || 0) + (Math.abs(turning) - (S.turn || 0)) * fall(dt, .05); S.rate = go ? clamp(S.v / stride + Math.min(.9, S.turn * .16), 0, 2) : S.rate * Math.exp(-dt / .08); if (go) S.ph = frac(S.ph + S.rate * dt);
    S.still = go || speed > .03 || Math.abs(off) > .02 || F.some(f => f.step) ? 0 : S.still + dt; S.t += dt * clamp((3.4 - S.still) / 1.2, 0, 1);      // breathing comes to rest: then the picture can get sharp

    /* the pose the clips propose */
    sample(stand, S.t / stand.length, A); const lead = clamp(off * .9 + turning * .05, -.7, .7); S.lead += (lead - S.lead) * fall(dt, .1); S.lean += (clamp(S.a * .012, -.05, .07) + .035 * r - S.lean) * fall(dt, .12); S.bank += (clamp(turning * S.v * .012, -.09, .09) - S.bank) * fall(dt, .14);
    if (S.w > 0) { sample(walk, S.ph, W); if (r > 0) mix(W, sample(run, S.ph + shift, R), r, W); mix(A, W, S.w, O); } else mix(A, A, 0, O);
    SPINE.forEach((b, i) => { let q = local(O, b); if (i < 2) q = mul(about(0, S.lean * .5), q); q = mul(Y(S.lead * [.12, .16, .2, .2, .24][i]), q); setLocal(O, b, q); });
    if (S.bank) setLocal(O, 0, mul(about(2, -S.bank), local(O, 0))); fk(O); if (!go) fk(A);

    /* the feet */
    const T = [0, 1].map(i => { const src = go ? O : A, L = LEG[i], p = [...src.P[L.foot]]; if (go) { const m = (1 - r) * walk.f.mid + r * run.f.mid; p[2] = m + (p[2] - m) * ((1 - r) * kw + r * kr); } return { p: world(p), q: mul(Y(S.th), src.Q[L.foot]) }; }), toes = LEG.map(L => local(O, L.toe));
    if (S.fresh) F.forEach((f, i) => { Object.assign(f, { p: T[i].p, q: T[i].q, held: true, step: null, s: null, raw: null }); f.base = ground(f.p[0], f.p[2]); f.p[1] += f.base; });
    const ahead = clamp(off * .75, -.75, .75);                    // in a turn a foot is set down turned further than the body is yet
    F.forEach((f, i) => {
      const left = () => f.early ? .3 : (r > .5 ? run : walk).f.land(i, S.ph + (r > .5 ? shift : 0)) / Math.max(S.rate, .3), D = T[i], air = () => { f.held = false; f.swing = 0; }, land = () => { f.held = true; f.step = null; };
      if (change || S.fresh) { D.p[1] += f.base; rebase(f, D); D.p[1] -= f.base; if (!go && !S.fresh) { const h = f.s ? Math.min(...f.s.map(p => p[1])) - f.base : 0; if (h > .012) { const d = Math.hypot(f.dx, f.dz); f.held = false; f.step = { t: 0, T: clamp(.16 + d * .35, .18, .34), k: 1, h: .012, from: [f.dx, f.dy, f.dz, f.yaw] }; } else { land(); } } else if (go) { f.step = null; f.early = false; if (down(i, S.ph, r)) land(); else air(); } }
      else if (go) { const d = down(i, S.ph, r), o = F[1 - i]; if (!d) f.early = false; else if (f.held && (o.held || f.pulled && o.swing > .16) && (f.pulled || Math.abs(f.yaw) > 34 * RAD)) f.early = true; const c = d && !f.early; if (c && !f.held) { const h = f.s ? Math.min(...f.s.map(p => p[1])) - f.base : 0; if (h < .03) land(); } else if (!c && f.held) air(); }
      if (!go && f.step) {                                     // a step to where the foot belongs
        const s = f.step; s.t += dt * (F[1 - i].held && Math.hypot(F[1 - i].dx, F[1 - i].dz) > .3 ? 1.35 : 1); const u = Math.min(1, s.t / s.T), k = 1 - ease(u); f.dx = s.from[0] * k; f.dz = s.from[2] * k; f.yaw = s.from[3] * k + ahead * (1 - k); f.dy = s.from[1] * (1 - u) ** 2 + s.h * Math.sin(PI * u) ** 1.3; if (u >= 1) { f.dy = 0; land(); }
      } else if (!f.held) {                                     // in the air: be back at the clip's place before landing
        const k = Math.exp(-dt / clamp(left() * .33, .07, .16)); f.dx *= k; f.dz *= k; f.yaw = ahead + (f.yaw - ahead) * k; f.dy *= Math.exp(-dt / .06); f.swing += dt;
      } else f.dy *= Math.exp(-dt / .05);
      f.tilt = near(f.tilt, Math.exp(-dt / .07));
      const lift = 0;
      if (!f.held || S.fresh) { const g = ground(D.p[0] + f.dx, D.p[2] + f.dz); f.base += (g - f.base) * (S.fresh ? 1 : fall(dt, .05)); } D.p[1] += f.base + lift; place(f, D);
      let s = sole(i, f.p, f.q, toes[i]);
      if (f.held && f.raw && dt > 0) {                            // no sliding: the part of the sole that carries stays where it was
        let lo = 9; const h = s.map((p, k) => { const y = (p[1] + f.raw[k][1]) / 2; lo = Math.min(lo, y); return y; }), g = h.map(y => Math.exp(-(y - lo) / .005)); let G = g.reduce((a, b) => a + b, 0); const at = (l, e) => l.reduce((a, p, k) => a + p[e] * g[k], 0) / G;
        let cx = at(f.raw, 0), cz = at(f.raw, 2); const nx = at(s, 0), nz = at(s, 2); let m = 0, n = 0; s.forEach((p, k) => { const ax = f.raw[k][0] - cx, az = f.raw[k][2] - cz, bx = p[0] - nx, bz = p[2] - nz; m += g[k] * (az * bx - ax * bz); n += g[k] * (ax * ax + az * az); }); const twist = m / (n + G * 4e-4), y1 = clamp(f.yaw - twist, -55 * RAD, 55 * RAD);
        if (Math.abs(f.yaw - twist) > 55 * RAD && h.some((y, k) => rig.soles[i][k].toe && y < lo + .004)) { rig.soles[i].forEach((q, k) => { if (!q.toe) g[k] *= .01; }); G = g.reduce((a, b) => a + b, 0); cx = at(f.raw, 0); cz = at(f.raw, 2); }      // the hip cannot turn further: he turns on the ball of the foot
        f.yaw = y1; place(f, D); s = sole(i, f.p, f.q, toes[i]); f.dx -= at(s, 0) - cx; f.dz -= at(s, 2) - cz; const d = Math.hypot(f.dx, f.dz), far = .68; if (d > far) { f.dx *= far / d; f.dz *= far / d; } place(f, D); s = sole(i, f.p, f.q, toes[i]);
      }
      let y = Math.min(...s.map(p => p[1])) - f.base; if (!f.held && !f.step) { const up = .014 * ease(clamp(left() / .07, 0, 1)) * ease(clamp(f.swing / .05, 0, 1)); if (y < up) y -= up; }      // clear of the floor until just before landing
      if (y < 0 || f.held) { const e = y < 0 ? -y : -y * fall(dt, .04); f.dy += e; f.p[1] += e; for (const p of s) p[1] += e; } f.s = f.raw = s;
    });
    if (!go) {                                                 // which foot has to step next
      const need = F.map((f, i) => f.held ? Math.hypot(f.dx, f.dz) / .05 + Math.abs(f.yaw) / (13 * RAD) + (Math.sign(off) === (i ? -1 : 1) ? .2 : 0) + ((f.p[0] - S.fx) * Math.sin(S.th) + (f.p[2] - S.fz) * Math.cos(S.th) < -.08 ? .6 : 0) : 0), i = need[0] > need[1] ? 0 : 1, f = F[i], o = F[1 - i];
      if (need[i] > (Math.abs(off) > .15 ? 1.9 : 1.3) && (!o.step || o.step.t > o.step.T * .8 || f.pulled)) { const d = Math.hypot(f.dx, f.dz) + Math.abs(f.yaw) * .1; f.held = false; f.step = { t: 0, T: clamp(.24 + d * .3, .24, .38), h: clamp(.022 + d * .1, .022, .07), from: [f.dx, 0, f.dz, f.yaw] }; }
    }

    /* the hips: a little towards the feet, over the one that carries, and low enough for both legs */
    { let sx = 0, sz = 0; for (const f of F) { sx += f.dx * .22; sz += f.dz * .22; } F.forEach((f, i) => { if (!go && f.step) { const o = F[1 - i], k = Math.sin(PI * Math.min(1, f.step.t / f.step.T)) * .16; sx += (o.p[0] - S.fx) * k; sz += (o.p[2] - S.fz) * k; } }); const l = Math.hypot(sx, sz), m = l > .09 ? .09 / l : 1; smooth(S, 'sx', sx * m, .16, dt); smooth(S, 'sz', sz * m, .16, dt); }
    const c = Math.cos(S.th), s = Math.sin(S.th), hx = S.sx * c - S.sz * s, hz = S.sx * s + S.sz * c, toRig = p => { const u = p[0] - S.fx, w = p[2] - S.fz; return [u * c - w * s, p[1], u * s + w * c]; }, ankle = F.map(f => toRig(f.p)), hip = LEG.map(L => add(O.P[L.thigh], [hx, 0, hz])), len = LEG.map(L => [Math.hypot(...rest(L.shin)), Math.hypot(...rest(L.foot))]);
    // a leg that is too short: the hips go down a little, then its heel comes up while the ball stays
    let low = 0; hip.forEach((h, i) => { const l = (len[i][0] + len[i][1]) * .997, d = Math.hypot(ankle[i][0] - h[0], ankle[i][2] - h[2]); low = Math.max(low, h[1] - ankle[i][1] - Math.sqrt(Math.max(.04, l * l - d * d))); }); low = Math.min(low, .055); if (S.fresh) S.drop = low; else smooth(S, 'drop', low, low > S.drop ? .08 : .2, dt);
    ankle.forEach((a, i) => {
      const over = Math.hypot(a[0] - hip[i][0], a[1] - hip[i][1] + S.drop, a[2] - hip[i][2]) - (len[i][0] + len[i][1]) * .998; if (over <= 0) return; const f = F[i], up = Math.min(.8, over / .08), side = rot(f.q, [1, 0, 0]), h = unit([side[0], 0, side[2]]), tip = [h[0] * Math.sin(up / 2), 0, h[2] * Math.sin(up / 2), Math.cos(up / 2)], ball = rot(f.q, rest(LEG[i].toe));
      f.p = add(add(f.p, ball), rot(tip, ball), -1); f.q = unit(mul(tip, f.q)); toes[i] = unit(mul(about(0, -up), toes[i])); setLocal(O, LEG[i].toe, toes[i]); f.s = sole(i, f.p, f.q, toes[i]); ankle[i] = toRig(f.p);
    });
    O.hip[0] += hx; O.hip[1] -= S.drop; O.hip[2] += hz; const move = [hx, -S.drop, hz];

    /* bend the legs so that the ankles are there */
    LEG.forEach((L, i) => {
      F[i].pulled = false; const a = add(O.P[L.thigh], move), b = add(O.P[L.shin], move), e = add(O.P[L.foot], move), [l1, l2] = len[i], face = rot(O.Q[0], [0, 0, 1]); let t = ankle[i], d = Math.hypot(t[0] - a[0], t[1] - a[1], t[2] - a[2]); const max = (l1 + l2) * .9992;
      if (d > max) { const y = clamp(a[1] - t[1], 0, max), h = Math.hypot(t[0] - a[0], t[2] - a[2]), k = Math.sqrt(max * max - y * y) / (h || 1); if (h > 1e-6 && k < 1) { t = [a[0] + (t[0] - a[0]) * k, t[1], a[2] + (t[2] - a[2]) * k]; const w = world(t), f = F[i]; f.pulled = true; const ux = w[0] - f.p[0], uz = w[2] - f.p[2]; f.p[0] = w[0]; f.p[2] = w[2]; f.dx += ux; f.dz += uz; for (const l of f.s === f.raw ? [f.s] : [f.s, f.raw]) for (const p of l) { p[0] += ux; p[2] += uz; } } d = Math.min(max, Math.hypot(t[0] - a[0], t[1] - a[1], t[2] - a[2])); }      // out of reach: the foot is pulled along
      const u0 = unit(add(e, a, -1)), u1 = unit(add(t, a, -1)), pole = (u, q) => { const v = add(q, u, -dot(q, u)); return unit(v); }, p0 = pole(u0, add(add(b, a, -1), pole(u0, face), .02)); let p1 = pole(u1, rot(reframeDir(u0, u1), p0)); p1 = pole(u1, rot([...u1.map(v => v * Math.sin(-F[i].yaw * .2)), Math.cos(F[i].yaw * .2)], p1));
      const n0 = cross(u0, p0), n1 = cross(u1, p1), g = (l1 * l1 - l2 * l2 + d * d) / (2 * d), k = add(add(a, u1, g), p1, Math.sqrt(Math.max(0, l1 * l1 - g * g))), end = add(a, u1, d);
      const flatten = (v, n) => unit(add(v, n, -dot(v, n))), q1 = mul(reframe(flatten(add(b, a, -1), n0), n0, flatten(add(k, a, -1), n1), n1), O.Q[L.thigh]), q2 = mul(reframe(flatten(add(e, b, -1), n0), n0, flatten(add(end, k, -1), n1), n1), O.Q[L.shin]);
      const th = unit(mul(inv(O.Q[0]), q1)), sh = unit(mul(inv(q1), q2)); setLocal(O, L.thigh, th); setLocal(O, L.shin, sh); setLocal(O, L.foot, unit(mul(inv(q2), mul(Y(-S.th), F[i].q)))); if (L.hipH >= 0) setLocal(O, L.hipH, near(th, .5)); if (L.knH >= 0) setLocal(O, L.knH, near(sh, .5));
    });
    S.fresh = false; return go || S.w > 0 || S.still < 3.45;
  }
  const reframeDir = (a, b) => { const c = cross(a, b), w = 1 + dot(a, b); return w < 1e-6 ? [1, 0, 0, 0] : unit([...c, w]); };

  return {
    q: O.q, hip: O.hip, get th() { return S.th; }, get x() { return S.fx; }, get z() { return S.fz; }, get moving() { return S.walking; }, update, state: S,
    /** stand still at the next update, wherever that is */
    reset() { S.fresh = true; S.t = 0; },
    /** ankles, held or not, soles (world, relative to the floor of the body) */ feet: F, info: { stand: stand.name, walk: walk.name, run: run.name, shift, clips: Object.fromEntries([stand, ...gaits].map(c => [c.name, c.f])) }
  };
}

/** person.glb -> {rig, clips (without speeds), parts: [{mat, position, normal, uv, joints, weights, index}], bind: Float32Array(16 per bone), images: [Blob], mats}. Only what person/src/export.py writes: one skin, evenly spaced keys, bones without a rest rotation */
export function readFigure(buf) {
  const D = new DataView(buf); if (D.getUint32(0, true) !== 0x46546c67) throw new Error('not a glb file'); const len = D.getUint32(12, true), J = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 20, len))), at = 28 + len;
  const TYPES = { 5120: Int8Array, 5121: Uint8Array, 5122: Int16Array, 5123: Uint16Array, 5125: Uint32Array, 5126: Float32Array }, SIZE = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 };
  /** tight copy of an accessor */
  const read = i => { const a = J.accessors[i], v = J.bufferViews[a.bufferView], T = TYPES[a.componentType], n = SIZE[a.type], o = at + (v.byteOffset || 0) + (a.byteOffset || 0), step = v.byteStride || n * T.BYTES_PER_ELEMENT; if (step === n * T.BYTES_PER_ELEMENT) return new T(buf.slice(o, o + a.count * step)); const out = new T(a.count * n), src = new T(buf.slice(o, o + (a.count - 1) * step + n * T.BYTES_PER_ELEMENT)), k = step / T.BYTES_PER_ELEMENT; for (let j = 0; j < a.count; j++) for (let e = 0; e < n; e++) out[j * n + e] = src[j * k + e]; return out; };
  const skin = J.skins[0], bones = skin.joints, names = bones.map(b => J.nodes[b].name), up = new Map(); J.nodes.forEach((n, i) => n.children?.forEach(c => up.set(c, i))); const parent = bones.map(b => bones.indexOf(up.get(b))), rest = new Float32Array(bones.flatMap(b => J.nodes[b].translation || [0, 0, 0]));
  if (parent.some((p, i) => p >= i)) throw new Error('bones are not in order');
  const bind = read(skin.inverseBindMatrices), mesh = J.meshes[J.nodes.find(n => n.skin !== undefined).mesh], parts = mesh.primitives.map(p => ({ mat: J.materials[p.material], position: read(p.attributes.POSITION), normal: read(p.attributes.NORMAL), uv: read(p.attributes.TEXCOORD_0), joints: read(p.attributes.JOINTS_0), weights: read(p.attributes.WEIGHTS_0), index: read(p.indices) }));
  const clips = J.animations.map(a => {
    const t = read(a.samplers[0].input), n = t.length, q = new Float32Array(n * bones.length * 4), hip = new Float32Array(n * 3); for (let i = 0; i < n * bones.length; i++) q[i * 4 + 3] = 1; for (let i = 0; i < n; i++) hip.set(rest.subarray(0, 3), i * 3);
    for (const c of a.channels) { const b = bones.indexOf(c.target.node), v = read(a.samplers[c.sampler].output); if (c.target.path === 'rotation') for (let i = 0; i < n; i++) q.set(v.subarray(i * 4, i * 4 + 4), (i * bones.length + b) * 4); else if (c.target.path === 'translation' && b === 0) hip.set(v); }
    return { name: a.name, length: t[n - 1], n, q, hip };
  });
  // the shoes' soles: their outermost low points, in the space of the foot and the toe bone
  const soles = ['L', 'R'].map(s => ['foot', 'toe'].flatMap(k => {
    const b = names.indexOf(k + s), L = []; for (const p of parts) for (let i = 0; i < p.position.length / 3; i++) { let w = 0; for (let e = 0; e < 4; e++) if (p.joints[i * 4 + e] === b) w += p.weights[i * 4 + e] / 255; const v = [...p.position.subarray(i * 3, i * 3 + 3)]; if (w > .6 && v[1] < .03) L.push(v); }
    if (!L.length) return []; const y = Math.min(...L.map(v => v[1])) + .009, low = L.filter(v => v[1] < y), out = new Set(); for (let a = 0; a < 8; a++) { const x = Math.cos(a * Math.PI / 4), z = Math.sin(a * Math.PI / 4); out.add(low.reduce((m, v) => v[0] * x + v[2] * z > m[0] * x + m[2] * z ? v : m)); }
    return [...out].map(v => ({ toe: k === 'toe', p: [0, 1, 2].map(r => bind[b * 16 + r] * v[0] + bind[b * 16 + 4 + r] * v[1] + bind[b * 16 + 8 + r] * v[2] + bind[b * 16 + 12 + r]) }));
  }));
  return { rig: { names, parent, rest, soles }, clips, parts, bind, images: J.images.map(im => { const v = J.bufferViews[im.bufferView]; return new Blob([new Uint8Array(buf, at + (v.byteOffset || 0), v.byteLength)], { type: im.mimeType }); }), tex: i => { const t = J.textures[i]; return t.extensions?.EXT_texture_webp?.source ?? t.source; } };
}
