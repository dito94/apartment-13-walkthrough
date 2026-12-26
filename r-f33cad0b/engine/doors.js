// Doors: they open for somebody who is about to pass, close behind him, answer to a click, and never touch the person: whoever stands in the way is asked to step back first. Used by movement.js only.
const RAD = Math.PI / 180, KEEP = .2;                          // KEEP: smallest distance between a leaf and the middle of a person (metres)

export function createDoors(ctx) {
  const { world, J } = ctx, list = Object.values(world.doors).map(leafOf);

  /** The leaf as a rectangle in the frame of its hinge (closed pose): u along the leaf, w across */
  function leafOf(d) {
    const [px, pz] = d.pivot; let far = 0, ux = 1, uz = 0; const each = f => { for (const m of d.meshes) { const p = m.geometry.attributes.position.array; for (let i = 0; i < p.length; i += 3) if (p[i + 1] < .8 || p[i + 1] > 1.3) f(p[i] - px, p[i + 2] - pz); } };      // without the handle
    each((x, z) => { const r = Math.hypot(x, z); if (r > far) { far = r; ux = x / r; uz = z / r; } });
    if (Math.abs(ux) > .97) { ux = Math.sign(ux); uz = 0; } else if (Math.abs(uz) > .97) { uz = Math.sign(uz); ux = 0; }
    let u0 = 9, u1 = -9; let w0 = 9, w1 = -9; each((x, z) => { const u = x * ux + z * uz, w = z * ux - x * uz; u0 = Math.min(u0, u); u1 = Math.max(u1, u); w0 = Math.min(w0, w); w1 = Math.max(w1, w); });
    const mid = (u0 + u1) / 2, wm = (w0 + w1) / 2;
    const leaf = Object.assign(d, {
      ux, uz, reach: far, half: (u1 - u0) / 2, x: px + ux * mid - uz * wm, z: pz + uz * mid + ux * wm, home: d.rest, want: d.rest, speed: 0, last: -9, stuck: 0, ghost: 0, swing: 0, sweep: false, forced: false, off: [0, 0],
      /** distance from a point to the leaf when it stands at that angle */
      gap(angle, x, z) { const a = angle * RAD, c = Math.cos(a), s = Math.sin(a), dx = x - px, dz = z - pz, qx = dx * c + dz * s, qz = dz * c - dx * s, u = qx * ux + qz * uz, w = qz * ux - qx * uz; return Math.hypot(Math.max(u0 - u, 0, u - u1), Math.max(w0 - w, 0, w - w1)); },
      /** closest approach of the leaf on its way between two angles */
      swept(a, b, x, z) { const n = Math.max(1, Math.ceil(Math.abs(b - a) / 11)); let m = 9; for (let i = 0; i <= n; i++) m = Math.min(m, this.gap(a + (b - a) * i / n, x, z)); return m; },
      /** where the line p-q crosses the doorway: 0..1 along p-q, or null */
      cross(ax, az, bx, bz) { const ex = bx - ax, ez = bz - az, k = ex * uz - ez * ux; if (Math.abs(k) < 1e-6) return null; const rx = this.x - ax, rz = this.z - az, t = (rx * uz - rz * ux) / k, o = (rx * ez - rz * ex) / k; return t >= 0 && t <= 1 && Math.abs(o) < this.half + .12 ? t : null; },
      /** place of a point relative to the doorway: along it from its middle, and in front of it */
      place(x, z) { const dx = x - this.x, dz = z - this.z; return [dx * ux + dz * uz, dz * ux - dx * uz]; }
    });
    const side = k => ctx.roomAt(leaf.x - uz * k, leaf.z + ux * k); leaf.inner = side(.4) !== null && side(.4) === side(-.4);        // a door within a room, like the shower's
    leaf.swing = Math.sign(d.open);                             // clockwise = towards +w, in front of the leaf
    return leaf;
  }

  /** Is somebody about to go through? who: {x, z, wx, wz (where he wants to go, m/s), route: {s, v, cross: [{door, s}]} | null} */
  function intent(d, who) {
    const [along, front] = d.place(who.x, who.z), a = Math.abs(front); if (Math.abs(along) < d.half + .1 && a < .34 && Math.abs(d.angle) > 4) return true;     // in the doorway
    if (who.route) { const c = who.route.cross.find(c => c.door === d); return !!c && c.s > who.route.s - .25 && c.s < who.route.s + 1.35 + who.route.v * .8 + (Math.sign(front) === d.swing ? .4 : 0); }
    const [vu, vw] = [who.wx * d.ux + who.wz * d.uz, who.wz * d.ux - who.wx * d.uz], v = Math.hypot(vu, vw), to = -Math.sign(front) * vw;
    if (v < .2 || a > (d.inner ? .45 : .7 + v * .55 + (Math.sign(front) === d.swing ? .25 : 0)) || to < v * .5) return false;      // earlier when the leaf comes towards him
    return Math.abs(along + vu * a / to) < d.half + .22;
  }

  /** the angle at which it lets people through: as it stands, if that is wide enough */
  const passable = d => Math.abs(d.home) > Math.abs(d.open) * .7 ? d.home : d.open;
  function step(d, a) { if (a === d.angle) return false; d.set(a); return true; }

  /** who as above, nudge(dx, dz) -> bool moves the person if there is room. Returns true while a leaf moves. */
  function update(dt, now, who, nudge) {
    let on = false; const pose = ctx.cam.view && J.cams[ctx.cam.view]?.doors;       // a render may show a leaf differently from the plan: cams[view].doors = {id: {angle, shift: [x, y]}}
    for (const d of list) {
      const q = pose?.[d.id], to = q?.shift || [0, 0], f = ctx.cam.view ? 1 : 1 - Math.exp(-dt * 9); if (d.off[0] !== to[0] || d.off[1] !== to[1]) { d.off = d.off.map((v, i) => Math.abs(to[i] - v) < .05 ? to[i] : v + (to[i] - v) * f); d.shift(d.off); on = true; }
      if (ctx.cam.view || ctx.still) { d.sweep = false; d.speed = 0; if (ctx.still) d.home = d.want = d.rest; d.shown = true; on = step(d, q ? q.angle : d.rest) || on; continue; }      // a view shows every door the way its render does
      if (d.shown) { d.shown = false; if (d.off[0] || d.off[1]) d.shift(d.off = [0, 0]); d.want = d.home; d.speed = 0; d.stuck = 0; on = step(d, d.home) || on; }      // out of the view: a cut, so the leaf is back at once and does not swing through the one who stands there now
      d.ghost = Math.max(0, d.ghost - dt); if (who && !d.ghost && d.gap(d.angle, who.x, who.z) < .1) { const a = passable(d); if (Math.abs(a - d.angle) > 20) ctx.post?.dissolve(.3); d.ghost = .6; d.last = now; d.want = a; d.speed = 0; on = step(d, a) || on; }      // he was put right into a leaf (out of a render view): it stands open, he can go on
      if (who && intent(d, who)) { d.last = now; d.want = passable(d); }
      else if (d.want !== d.home && now - d.last > .7 && (!who || clearFor(d, d.home, who, .06))) d.want = d.home;
      const e = d.want - d.angle; d.sweep = Math.abs(e) > 10; if (Math.abs(e) < .15 && Math.abs(d.speed) < 3) { on = step(d, d.want) || on; d.speed = 0; d.stuck = 0; d.forced = false; continue; }
      const w = d.want === d.home && !d.forced ? 4.2 : 6.6; d.speed += (e * w * w - 2 * w * d.speed) * dt; d.speed = Math.min(230, Math.max(-230, d.speed)); let a = d.angle + d.speed * dt; if ((d.want - a) * e < 0) { a = d.want; d.speed = 0; }
      if (who && !d.ghost && !clearFor(d, a, who, 0) && d.gap(a, who.x, who.z) <= d.gap(d.angle, who.x, who.z)) {
        if (d.want === d.home && !d.forced && passable(d) !== d.want) { d.want = passable(d); d.last = now; }                        // closing by itself: open again
        else if ((d.stuck += dt) > 2) { if (d.forced && Math.abs(d.want) < Math.abs(d.angle)) d.want = d.home = d.open; else d.ghost = 1.5; d.stuck = 0; }      // nobody gets locked in
        d.speed *= .5; a = d.angle; on = true;
      }
      on = step(d, a) || on || Math.abs(e) > .15;
      if (who && d.sweep && !d.ghost && nudge) stepBack(d, who, dt, nudge);
    }
    return on;
  }
  const clearFor = (d, to, who, more) => d.swept(d.angle, to, who.x, who.z) >= KEEP + more;
  /** in the way of a moving leaf: walk backwards out of its reach, seen from the hinge */
  function stepBack(d, who, dt, nudge) {
    if (d.want === d.home && !d.forced || d.swept(d.angle, d.want, who.x, who.z) > KEEP + .03) return;
    const dx = who.x - d.pivot[0], dz = who.z - d.pivot[1], r = Math.hypot(dx, dz) || 1, out = d.reach + KEEP + .05 - r; if (out <= 0) return; const v = Math.min(1.5, out * 7 + .15) * dt; nudge(dx / r * v, dz / r * v);
  }

  return {
    list, update, passable,
    /** distance to the nearest leaf as it stands now */
    gap(x, z) { let m = 9; for (const d of list) { if (d.ghost) continue; if (Math.hypot(x - d.pivot[0], z - d.pivot[1]) > d.reach + .6) continue; m = Math.min(m, d.gap(d.angle, x, z)); } return m; },
    /** distance to everything the moving leaves will still sweep over */
    sweeping(x, z) { let m = 9; for (const d of list) if (d.sweep && !d.ghost && Math.hypot(x - d.pivot[0], z - d.pivot[1]) < d.reach + .6) m = Math.min(m, d.swept(d.angle, d.want, x, z)); return m; },
    /** a wish to walk (m/s) without the part that leads further into the way of a moving leaf */
    yield(x, z, w) { for (const d of list) { if (!d.sweep || d.ghost || d.swept(d.angle, d.want, x, z) >= KEEP) continue; const dx = x - d.pivot[0], dz = z - d.pivot[1], r = Math.hypot(dx, dz) || 1, into = -(w.x * dx + w.z * dz) / r; if (into > 0) { w.x += dx / r * into; w.z += dz / r * into; } w.x *= .4; w.z *= .4; } },
    /** by hand; it stays that way until the next click */
    toggle(d) { d.home = Math.abs(d.want) > 1 ? 0 : d.open; d.want = d.home; d.last = -9; d.forced = true; d.stuck = 0; },
    isOpen: d => Math.abs(d.want) > 1, KEEP
  };
}
