// The person: walking with keys, stick, wheel, click and touch; doors; third person. Helpers: nav.js (free floor, routes), doors.js, follow.js (camera behind the person), marker.js (ring on the floor), cast.js (what is under the pointer), person.js (the figure).
// Interface (used by engine.js and camera.js, see README.md):
//   pos {x,z} metres, heading degrees        the person (also in third person)
//   eyeOf() -> Vector3                       where the first-person eye belongs now
//   free(x,z) -> bool, clearance(x,z) -> m   from nav.bin, dining variant respected (door leaves are not in it)
//   nearest(x,z) -> {x,z}                    closest spot where somebody can stand
//   adopt(x,z)                               the camera let go of a render view here: take over from this spot
//   teleport(x,z,yaw,pitch)                  stand there at once (nearest free spot)
//   walkTo(x,z,yaw?,{pitch}) -> Promise              true = arrived, 'stopped' = somebody else took over (also truthy: nothing left to do), false = no way there
//   settle()                                 the furniture has changed: step out of it
//   stop()                                   forget the walk
//   zoom(d)                                  third person: +1 closer, -1 further
//   update(dt) -> bool                       true while anything moves; in first and third person it also places ctx.cam
//   mode(m), dining(d), room(id)             notifications
//   doors                                    the leaves with angle, want, home (see doors.js); toggle(door)
// It registers its controllers in ctx.modes.first and ctx.modes.third (see input.js for the calls).
import * as THREE from 'three';
import { createNav, BODY, SOFT } from './nav.js';
import { createDoors } from './doors.js';
import { createCaster } from './cast.js';
import { createFollow } from './follow.js';
import { createMarker } from './marker.js';

const EYE = 1.65, WALK = 1.4, RUN = 2.8, REACH = 9, CUT = 9.5;     // metres, metres per second; how far away a click counts; longer walks are cut like a film
const RAD = Math.PI / 180, clamp = (v, a, b) => Math.min(b, Math.max(a, v)), turn = d => ((d + 180) % 360 + 360) % 360 - 180, smooth = t => (t = clamp(t, 0, 1), t * t * (3 - 2 * t)), course = (x, z) => Math.atan2(x, -z) / RAD, fall = (dt, t) => 1 - Math.exp(-dt / t);

export function createMovement(ctx) {
  const { J, cam, input } = ctx, start = J.rooms[0], ox = J.map.x / 100, oz = J.map.y / 100;
  const doors = createDoors(ctx), nav = createNav(ctx), cast = createCaster(ctx), follow = createFollow(ctx, doors), marker = createMarker(ctx); nav.build(doors.list);
  const pos = { x: start.stand[0] / 100 + ox, z: start.stand[1] / 100 + oz }, vel = { x: 0, z: 0 }, wish = { x: 0, z: 0 }, spin = { x: 0, y: 0 };
  let h = EYE, heading = start.heading, walk = null, roll = 0, spun = 0, aim = null, clock = 0, last = null, person = null, floor = 0, idle = 9, pace = 0, was = 'first', viewed = false, left = null, aloft = false, tilt = 0;      // aloft: the camera is still flying in from the floor plan, so it does not show where he looks
  const third = () => ctx.state.mode === 'third', calm = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

  /* ---- where the body fits ---- */
  let outside = true;                                          // not in the way of a moving leaf: then the area it sweeps is closed for now
  const room = (x, z) => { let c = Math.min(nav.clearance(x, z), doors.gap(x, z)); return outside ? Math.min(c, doors.sweeping(x, z) - (doors.KEEP - BODY)) : c; };
  function away(x, z) { const e = .03, gx = room(x + e, z) - room(x - e, z), gz = room(x, z + e) - room(x, z - e), m = Math.hypot(gx, gz); return m < 1e-4 ? null : [gx / m, gz / m]; }
  /** move by a small vector: slows down in front of an obstacle, slides along it */
  function slide(dx, dz) {
    const n = Math.max(1, Math.ceil(Math.hypot(dx, dz) / .02)); let done = false;
    for (let i = 0; i < n; i++) {
      let ux = dx / n, uz = dz / n; const d = room(pos.x, pos.z), g = d < SOFT && away(pos.x, pos.z); if (g) { const into = -(ux * g[0] + uz * g[1]); if (into > 0) { const f = into * (1 - clamp((d - BODY) / (SOFT - BODY), 0, 1)); ux += g[0] * f; uz += g[1] * f; } }
      let x = pos.x + ux, z = pos.z + uz, c = room(x, z); for (let k = 0; k < 4 && c < BODY; k++) { const g = away(x, z); if (!g) break; x += g[0] * (BODY - c + .001); z += g[1] * (BODY - c + .001); c = room(x, z); }
      if (c < BODY - .004 && c <= d) break; if (Math.hypot(x - pos.x, z - pos.z) > .08) break; pos.x = x; pos.z = z; done = true;
    }
    return done;
  }
  let nudged = 0; const nudge = (dx, dz) => { const x = pos.x, z = pos.z; outside = false; slide(dx, dz); const m = Math.hypot(pos.x - x, pos.z - z); nudged += m; return m > 1e-5; };
  const nearest = (x, z, r) => nav.nearest(x, z, r) || { x: pos.x, z: pos.z };

  /* ---- turning the head without a hand on the mouse ---- */
  function steer(dy, dp = 0) { aim ||= { yaw: cam.yaw, pitch: cam.pitch }; aim.yaw += dy; aim.pitch = clamp(aim.pitch + dp, -80, 80); cam.turnTo(aim.yaw, aim.pitch); }

  /* ---- walking to a goal ---- */
  function end(result) { if (!walk) return; const w = walk; walk = null; aim = null; marker.clear(); w.done(result); }
  function plot(goal, exact) {
    let r = nav.route(pos, goal); if (!r) return null;
    if (!exact) { const through = d => { for (let i = 1; i < r.n; i++) if (d.cross(r.x[i - 1], r.z[i - 1], r.x[i], r.z[i]) !== null) return true; return false; }, shut = doors.list.filter(d => d.home === 0 && !through(d)), near = s => { const p = r.at(s); return shut.some(d => d.gap(0, p.x, p.z) < .4); }; let s = r.length; if (near(s)) { while (s > .1 && near(s)) s -= .05; const p = r.at(s); if (s > .1) { Object.assign(goal, { x: p.x, z: p.z }); r = nav.route(pos, goal) || r; } } }      // not with the nose at a closed door; one he has just come through stays open while he stands there. exact: the entry place of a room is where it is
    r.cross = [];
    for (const d of doors.list) for (let i = 1; i < r.n; i++) { const t = d.cross(r.x[i - 1], r.z[i - 1], r.x[i], r.z[i]); if (t !== null) { r.cross.push({ door: d, s: r.s[i - 1] + t * (r.s[i] - r.s[i - 1]) }); break; } }
    return r;
  }
  /** how: {click} = the goal was picked in the picture */
  function walkTo(x, z, yaw = null, how = {}) {
    if (!Number.isFinite(x + z)) return Promise.resolve(false); end('stopped'); if (cam.view) cam.leave(); roll = 0; spin.x = spin.y = 0;
    const goal = nav.nearest(x, z, yaw === null ? undefined : BODY), route = goal && plot(goal, yaw !== null); if (!route) return Promise.resolve(false); const L = route.length;
    if (L < .04 && yaw === null) return Promise.resolve(true);
    return new Promise(done => {
      const straight = Math.hypot(goal.x - pos.x, goal.z - pos.z), side = Math.abs(turn(course(goal.x - pos.x, goal.z - pos.z) - cam.yaw));
      walk = { route, goal, yaw, pitch: how.pitch ?? -3, done, s: 0, v: 0, top: clamp(L / 3.1, WALK, 2.25), hold: !!how.click && L < straight * 1.3 + .3 && (L < 2.4 || side < 15), free: false, spin: 0, wait: 0, pushed: false, cut: null };
      if (yaw !== null && calm()) walk.cut = [0, L]; else if (L > CUT) walk.cut = [1.3, entry(route)];
      if (yaw === null) marker.set(goal.x, groundAt(goal.x, goal.z), goal.z); ctx.firstMove(); ctx.wake();
    });
  }
  /** where a long walk comes back into the picture: a good two metres before its end, not in a doorway */
  function entry(r) { let s = r.length - 2.3; for (const c of [...r.cross].reverse()) if (Math.abs(c.s - s) < .7 || c.s > s && c.s - s < .9) s = c.s - .9; return Math.max(1.4, s); }
  function cutTo(w) {
    ctx.post.dissolve(calm() ? .4 : .55); w.s = w.cut[1]; w.cut = null; const p = w.route.at(w.s), q = w.route.at(w.s + .8); pos.x = p.x; pos.z = p.z; marker.clear();
    for (const c of w.route.cross) if (c.s > w.s - .5) { const d = c.door; d.want = doors.passable(d); d.last = clock; d.speed = 0; d.set(d.want); }
    const left = w.route.length - w.s, yaw = left < .2 ? w.yaw ?? cam.yaw : course(q.x - p.x, q.z - p.z); w.v = Math.min(w.v, p.v); w.spin = 0; aim = null; heading = yaw; if (third()) follow.start(pos, yaw); else cam.place(eyeOf(), yaw, -3);
  }
  function stepWalk(dt) {
    let w = walk, r = w.route; if (w.cut && w.s >= w.cut[0]) cutTo(w); const L = r.length;
    // doors on the way: wait outside the reach of a leaf that is still moving
    let lim = Math.min(w.top, r.at(w.s).v + (L - w.s > .3 ? .02 : .004)), blocked = false;
    for (const c of r.cross) {
      if (c.s < w.s - .9 || c.s > w.s + 2.6) continue; const d = c.door, to = doors.passable(d); if (Math.abs(to - d.angle) < 9) continue;
      for (let s = w.s; s < Math.min(L, c.s + 1); s += .08) { const p = r.at(s); if (d.swept(d.angle, to, p.x, p.z) < doors.KEEP + .04) { lim = Math.min(lim, Math.sqrt(4 * Math.max(0, s - w.s - .02))); blocked ||= s - w.s < .1; break; } }
    }
    if (nudged > 0) w.pushed = true;
    if (w.pushed) { if (blocked || nudged > 0) { w.v = 0; w.wait += dt; if (w.wait < 5) return true; } const n = plot(w.goal, w.yaw !== null); if (!n) { end(false); return true; } Object.assign(w, { route: n, s: 0, v: 0, pushed: false, wait: 0, cut: null }); r = n; }
    const first = !third(); let e = 0, nod = 0;
    if (first && !w.free && (!w.hold || w.yaw !== null)) {       // the eyes go ahead of the feet, and end where the goal wants them
      const left = r.length - w.s, a = r.at(w.s + .5 + w.v * .4); let to = left > .25 ? course(a.x - pos.x, a.z - pos.z) : null; if (w.yaw !== null) { const k = smooth(1 - (left - .2) / 1.6); to = to === null ? w.yaw : to + turn(w.yaw - to) * k; }
      if (to !== null) { e = turn(to - (aim ? aim.yaw : cam.yaw)); w.spin += (e * 19 - 8.6 * w.spin) * dt; w.spin = clamp(w.spin, -135, 135); } else w.spin *= Math.exp(-dt * 8);
      const near = w.yaw !== null ? smooth(1 - (left - .2) / 1.6) : 0; nod = -3 + (w.pitch + 3) * near - (aim ? aim.pitch : cam.pitch); const pitch = w.yaw !== null || r.length > 2.4 ? nod * fall(dt, near ? .22 : .6) : 0; steer(w.spin * dt, pitch); if (left > .5) lim *= clamp(1.35 - Math.abs(e) / 75, .1, 1);
    }
    w.v += clamp(lim - w.v, -6 * dt, 2.6 * dt); w.s = Math.min(r.length, w.s + w.v * dt); w.wait = blocked ? w.wait + dt : 0; if (w.wait > 5) { end('stopped'); return true; }
    const p = r.at(w.s); vel.x = p.dx * w.v; vel.z = p.dz * w.v; pos.x = p.x; pos.z = p.z; if (r.length - w.s < .5) marker.clear();
    if (r.length - w.s < .008) { vel.x = vel.z = 0; w.v = 0; if (first) { if (w.free || w.yaw === null && Math.abs(w.spin) < 2 || w.yaw !== null && Math.abs(e) < .5 && Math.abs(w.spin) < 2.5 && Math.abs(nod) < .3) end(true); } else if (w.yaw === null || w.free || Math.abs(turn(w.yaw - heading)) < 1) end(true); }
    return true;
  }

  /* ---- what is under the pointer ---- */
  const seen = m => m.userData.dyn || !/^glass/.test(J.mats[m.userData.mat]?.special || '') && m.userData.room !== 'all';
  function pick(x, y) {
    const r = cam.ray(x, y), o = r.origin, d = r.direction, p0 = third() && cam.slice, into = p0 ? d.x * p0.x + d.z * p0.z : 0, t0 = third() ? Math.max(follow.near * .5, into > .05 ? (p0.at - o.x * p0.x - o.z * p0.z) / into + .01 : 0) : cam.near, hit = cast(o.x + d.x * t0, o.y + d.y * t0, o.z + d.z * t0, d.x, d.y, d.z, REACH + 3, seen); if (!hit) return null;
    const p = { x: o.x + d.x * (hit.t + t0), y: o.y + d.y * (hit.t + t0), z: o.z + d.z * (hit.t + t0), t: hit.t }; if (hit.mesh.userData.dyn) return hit.t < 6 ? { door: ctx.world.doors[hit.mesh.userData.dyn], at: p } : null;
    if (p.t > REACH || p.y > 2.2) return null; const flat = p.y < .09 && hit.ny > .8, to = nav.nearest(flat ? p.x : p.x + hit.nx * .3, flat ? p.z : p.z + hit.nz * .3); return to && { goal: to, at: p, flat, off: Math.hypot(to.x - p.x, to.z - p.z) };
  }
  /** the door that was opened by a click at this very place: its leaf has swung away from the pointer, but the same click again must close it. Not when he has moved or turned since, and not on the floor behind it: that means "go there" */
  let click = null;
  const again = (x, y, p) => click && doors.isOpen(click.d) && !walk && Math.hypot(x - click.x, y - click.y) < 12 && Math.abs(turn(cam.yaw - click.yaw)) < 1 && Math.hypot(pos.x - click.px, pos.z - click.pz) < 1 && (!p?.flat || performance.now() - click.t < 1500) ? click.d : null;
  const under = (x, y) => { const p = pick(x, y), d = p?.door ? null : again(x, y, p); return d ? { door: d, at: p?.at || { t: 1 } } : p; };
  function groundAt(x, z) { const d = cast(x, .5, z, 0, -1, 0, .7, m => !m.userData.dyn); return d && d.t > .4 ? .5 - d.t : 0; }
  let spot = null, asked = false, rest = 0, over = null, mouse = false, lit = 0, look0 = '', due = 0;
  /** once per frame at most, not per mouse event. While he walks or turns, the sign of a door is looked at again five times a second: it goes when the door is out of sight or out of reach */
  function point(dt) {
    const e = cam.eye, k0 = `${e.x.toFixed(3)},${e.z.toFixed(3)},${cam.yaw.toFixed(1)},${cam.pitch.toFixed(1)}`, moving = k0 !== look0 || cam.gliding || !!walk; look0 = k0; if (click && !click.old && performance.now() - click.t > 1500) click.old = asked = true;      // from now on the same click means something else
    if (moving && over !== null && (due -= dt) <= 0) { due = .2; const p = mouse ? spot && under(...spot) : pick(ctx.css()[0] / 2, ctx.css()[1] / 2); if (!p?.door || p.door.id + doors.isOpen(p.door) !== over || reachOf(p.door) > 2.4) { over = null; ctx.emit('door', null); } }
    rest = moving ? 0 : rest + dt; if (moving) { if (lit) { marker.hover(null); lit = 0; } } else if (lit > 0 && (lit -= dt) <= 0) marker.hover(null);
    const look = mouse ? spot : rest > .12 ? 'middle' : null; if (look === 'middle' && rest - dt <= .12) asked = true; if (!asked || moving && !mouse) return; asked = false;
    const off = cam.view && cam.near > .06 || ctx.state.mode === 'plan', [W, H] = ctx.css(), p = off || !look ? null : look === 'middle' ? pick(W / 2, H / 2) : under(...look), d = p?.door && (mouse || reachOf(p.door) < 2.4) ? p.door : null, k = d ? d.id + doors.isOpen(d) : null;
    if (k !== over) { over = k; ctx.emit('door', d ? { label: d.label, open: doors.isOpen(d) } : null); } if (!mouse) return;
    ctx.canvas.style.cursor = d ? 'pointer' : ''; const show = p?.flat && !moving && !walk && p.off < .5 && Math.hypot(p.goal.x - pos.x, p.goal.z - pos.z) > .45; marker.hover(show ? { x: p.goal.x, y: Math.max(0, p.at.y), z: p.goal.z } : null); lit = show ? 3 : 0;
  }

  const reachOf = d => Math.min(Math.hypot(d.x - pos.x, d.z - pos.z), Math.hypot(tip(d)[0] - pos.x, tip(d)[1] - pos.z));

  /* ---- gestures ---- */
  function toggle(d) { doors.toggle(d); asked = true; ctx.firstMove(); ctx.wake(); }
  function ahead() { let best = null, bd = 9; const seen = (x, z) => { const n = Math.max(1, Math.ceil(Math.hypot(x, z) / .06)); for (let i = 1; i < n; i++) { const k = i / n; if (Math.hypot(x, z) * (1 - k) > .3 && nav.clearance(pos.x + x * k, pos.z + z * k) < .02) return false; } return true; };      // the one he faces, not simply the nearest, and none behind a wall
    const a = (third() ? heading : cam.yaw) * RAD, dx = Math.sin(a), dz = -Math.cos(a); for (const d of doors.list) for (const [x, z] of [[d.x, d.z], tip(d)]) { const X = x - pos.x, Z = z - pos.z, r = Math.hypot(X, Z); const c = (X * dx + Z * dz) / (r || 1), s = r / Math.max(.01, c) ** 4; if (r < 1.9 && c > .5 && s < bd && seen(X, Z)) { bd = s; best = d; } } return best; }
  const tip = d => { const a = d.angle * RAD, x = d.x - d.pivot[0], z = d.z - d.pivot[1]; return [d.pivot[0] + x * Math.cos(a) - z * Math.sin(a), d.pivot[1] + x * Math.sin(a) + z * Math.cos(a)]; };
  const trail = []; let grip = 1;                            // grip: how far a finger turns him to the side; more on an upright phone, where a swipe is short
  const walker = {
    down() { spin.x = spin.y = 0; trail.length = 0; marker.hover(null); },
    drag(dx, dy, o) { if (o?.touch) mouse = false; const [W, H] = ctx.css(); grip = o?.touch && H > W ? 1.7 : 1; trail.push([performance.now(), dx, dy]); if (trail.length > 12) trail.shift(); aim = null; if (walk) walk.free = true; this.turn(dx, dy); ctx.canvas.style.cursor = 'grabbing'; ctx.firstMove(); ctx.wake(); },
    turn(dx, dy) { cam.look(dx, dy, grip); },
    dragEnd() { ctx.canvas.style.cursor = ''; const now = performance.now(), t = trail.filter(q => now - q[0] < 90); if (t.length < 3 || now - t[t.length - 1][0] > 45 || calm()) return; const len = Math.max(30, now - t[0][0]) / 1000; spin.x = clamp(t.reduce((s, q) => s + q[1], 0) / len, -2600, 2600) * .32; spin.y = clamp(t.reduce((s, q) => s + q[2], 0) / len, -1500, 1500) * .25; spun = 1; ctx.wake(); },
    tap(x, y, o) { if (o?.touch) mouse = false; const p = under(x, y); asked = true; if (!p) return; if (p.door) { toggle(p.door); click = { d: p.door, x, y, yaw: cam.yaw, px: pos.x, pz: pos.z, t: performance.now() }; return; } if (!p.flat && Math.hypot(p.goal.x - pos.x, p.goal.z - pos.z) < .5) return; walkTo(p.goal.x, p.goal.z, null, { click: true }); },
    hover(x, y) { if (x != null) mouse = true; spot = x == null ? null : [x, y]; asked = true; if (x == null) marker.hover(null); },
    wheel(dy, ctrl) { if (walk) end('stopped'); roll = clamp(roll - dy * (ctrl ? .012 : .0034), -2.6, 2.6); ctx.firstMove(); ctx.wake(); },
    pinch(k, dx, dy) { if (walk) end('stopped'); roll = clamp(roll + Math.log(k) * 2.4, -2.6, 2.6); this.turn(dx, dy); ctx.firstMove(); ctx.wake(); },
    key(code) { if (/^Shift/.test(code)) return; if (code === 'Space') { const d = ahead(); if (d) toggle(d); return; } mouse = false; marker.hover(null); if (walk) end('stopped'); if (cam.view) cam.leave(.6); ctx.firstMove(); ctx.wake(); }
  };
  ctx.modes.first = walker;
  ctx.modes.third = { ...walker, turn(dx, dy) { follow.look(-dx * .26, dy * .2); }, wheel(dy, ctrl) { follow.zoom(Math.exp(dy * (ctrl ? .008 : .0014))); ctx.wake(); }, pinch(k, dx, dy) { follow.zoom(1 / k); this.turn(dx, dy); ctx.wake(); } };

  /* ---- the figure ---- */
  const figure = import('./person.js').then(m => (m.createPerson || m.default)(ctx)).then(p => { p.object.visible = false; ctx.scene.add(p.object); person = p; return p; }).catch(e => { console.warn('person.js', e); return null; }); let tries = 0, later = 0;
  /** fetch him; without a connection a plain figure stands in and he is asked for again until he is there */
  const bring = () => { clearTimeout(later); figure.then(p => p?.load(ctx.assets.base + 'person.glb')).then(ok => { ctx.wake(); ctx.invalidate('person'); if (ok === false) later = setTimeout(bring, [3, 8, 20, 60][Math.min(tries++, 3)] * 1000); }, e => console.warn('person', e)); };
  addEventListener('online', () => { if (tries) bring(); });
  /** idle: seconds since the last step; 9 = he was just put here */
  function dress(dt, speed) {
    if (!person) return false; const seen = third() && !cam.view, o = person.object, was = o.visible; let more = false; if (seen) { const g = groundAt(pos.x, pos.z); floor += (g - floor) * (idle > 8 ? 1 : fall(dt, .07)); o.position.set(pos.x, floor, pos.z); o.rotation.y = Math.PI - heading * RAD; idle = speed > .02 || idle > 8 ? 0 : Math.min(6, idle + dt); if (idle < 4) more = person.update(dt, speed) === true; if (person.light?.(dt)) more = true; o.updateMatrixWorld(true); }
    o.visible = seen && follow.near > .62; const on = o.visible !== was; marker.shadow(pos.x, floor, pos.z, seen && !person.shadow ? 1 : 0); return on || more;
  }

  const eyeOf = () => new THREE.Vector3(pos.x, h, pos.z);
  const api = {
    pos, get heading() { return heading; }, eye: EYE, doors: doors.list, toggle, eyeOf, clearance: nav.clearance, free: (x, z) => nav.clearance(x, z) >= BODY * .95, nearest, walkTo, pick, nav, follow, marker, get walking() { return walk; }, get person() { return person; }, ready: figure,
    adopt(x, z) { pos.x = x; pos.z = z; h = cam.eye.y; heading = cam.yaw; if (nav.planned(x, z) < BODY) Object.assign(pos, nearest(x, z, BODY)); },
    teleport(x, z, yaw = heading, pitch = 0) {
      end('stopped'); vel.x = vel.z = roll = spin.x = spin.y = 0; aim = null; idle = 9; Object.assign(pos, nearest(x, z)); h = EYE; heading = yaw; tilt = pitch;
      if (!cam.view && ctx.state.mode !== 'plan') { if (third()) { follow.start(pos, yaw); follow.place(pos, yaw, 0, false, 0); } else cam.place(eyeOf(), yaw, pitch); } ctx.invalidate('teleport');
    },
    /** the furniture has changed: make room for him where he is, he keeps looking where he looks */
    settle() { end('stopped'); vel.x = vel.z = 0; Object.assign(pos, nearest(pos.x, pos.z)); idle = 9; ctx.invalidate('settle'); },
    stop() { end('stopped'); vel.x = vel.z = roll = 0; }, zoom(d) { if (third()) { follow.zoom(.82 ** d); ctx.wake(); } },
    dining() { nav.build(doors.list); follow.stale(); }, room(id) { person?.room?.(id); },
    mode(m) {
      const from = was; was = m; marker.hover(null); asked = true; if (m === 'plan' || from === 'plan' || !walk) api.stop(); aim = null; if (from === 'first' && !cam.view) { if (!aloft) heading = cam.yaw; if (m === 'third') left = { x: pos.x, z: pos.z, heading, pitch: aloft ? tilt : cam.pitch }; }      // the plan has its own camera: he still looks where he looked before
      const own = from === 'third' && follow.state.hand; if (own) heading = cam.yaw; const same = !own && left && Math.hypot(left.x - pos.x, left.z - pos.z) < .05 && Math.abs(turn(left.heading - heading)) < 2;      // back in his eyes he looks where the figure looks, unless the camera was turned by hand; and exactly as before if he has not moved
      if (m === 'third') { idle = 9; follow.start(pos, heading); bring(); ctx.wake(); }
      if (m === 'first' && !cam.view) cam.place(eyeOf(), heading, from !== 'third' ? 0 : same ? left.pitch : own ? clamp(cam.pitch - follow.state.climb, -12, 8) : -4); if (m !== 'third') { if (person) person.object.visible = false; marker.shadow(0, 0, 0, 0); }
    },
    update(dt) {
      clock += dt; aloft = !!ctx.plan?.landing; if (viewed && !cam.view && cam.gliding && Math.hypot(cam.eye.x - pos.x, cam.eye.z - pos.z) > 1.4) { ctx.post.dissolve(.45); cam.place(eyeOf(), cam.yaw, clamp(cam.pitch, -12, 8)); cam.near = .05; } viewed = !!cam.view;      // out of a render whose camera stands far off: fade, do not fly through the furniture
      const plan = ctx.state.mode === 'plan', held = plan || !!cam.view || cam.gliding, m = input.move, keys = !plan && (m.x || m.y); nudged = 0;
      if (keys && walk) end('stopped'); if ((keys || m.turn) && cam.view && !plan) cam.leave(.6);
      const y0 = (third() ? follow.yaw : cam.yaw) * RAD, x0 = pos.x, z0 = pos.z; wish.x = wish.z = 0;
      if (!held && !walk) {
        const v = input.running ? RUN : WALK, a = Math.hypot(m.x, m.y), k = a < .06 ? 0 : v * (a > .97 ? 1 : a * a * .55 + a * .42); if (k) { wish.x = (Math.sin(y0) * m.y + Math.cos(y0) * m.x) / a * k; wish.z = (-Math.cos(y0) * m.y + Math.sin(y0) * m.x) / a * k; }
        if (Math.abs(roll) > .004) { const u = clamp(roll / .3, -2.3, 2.3); wish.x += Math.sin(y0) * u; wish.z -= Math.cos(y0) * u; roll -= u * dt; } else roll = 0;
      }
      if (keys) roll = 0;
      outside = doors.sweeping(pos.x, pos.z) >= doors.KEEP;
      let on = doors.update(dt, clock, plan ? null : { x: pos.x, z: pos.z, wx: wish.x, wz: wish.z, route: walk && { s: walk.s, v: walk.v, cross: walk.route.cross } }, held ? null : nudge); if (on && mouse) asked = true;
      if (plan) { if (over !== null) { over = null; ctx.emit('door', null); } return on; }
      // turning with the keys
      const rate = held ? 0 : m.turn * 105; pace += (rate - pace) * fall(dt, .09); if (Math.abs(pace) > .3) { if (walk) walk.free = true; if (third()) follow.look(pace * dt, 0); else steer(pace * dt); on = true; } else { pace = 0; if (!walk) aim = null; }
      if (spun) { const k = Math.exp(-dt / .16); walker.turn.call(ctx.modes[ctx.state.mode], spin.x * dt, spin.y * dt); spin.x *= k; spin.y *= k; on = true; if (Math.hypot(spin.x, spin.y) < 6) spin.x = spin.y = spun = 0; }
      // the body
      if (!held) {
        outside = doors.sweeping(pos.x, pos.z) >= doors.KEEP;
        if (walk) on = stepWalk(dt) || on;
        else { if (!outside) doors.yield(pos.x, pos.z, wish); const k = fall(dt, Math.hypot(wish.x, wish.z) > .05 ? .1 : .13); vel.x += (wish.x - vel.x) * k; vel.z += (wish.z - vel.z) * k; if (Math.hypot(vel.x, vel.z) > .012) { const a = pos.x, b = pos.z; slide(vel.x * dt, vel.z * dt); if (dt > 0) { vel.x = (pos.x - a) / dt; vel.z = (pos.z - b) / dt; } } else vel.x = vel.z = 0; }
      }
      const step = Math.hypot(pos.x - x0, pos.z - z0), moved = step > 2e-5, speed = dt > 0 ? Math.min(3.4, step / dt) : 0; on = on || moved || !!walk;
      if (third()) { if (moved && nudged < step * .5) { const e = turn(course(pos.x - x0, pos.z - z0) - heading); heading += clamp(e * fall(dt, .1), -620 * dt, 620 * dt); } else if (walk?.yaw != null && walk.v < .05) heading += turn(walk.yaw - heading) * fall(dt, .15); } else if (!aloft) heading = cam.yaw;
      if (Math.abs(h - EYE) > .001 && !held && (moved || Math.abs(h - EYE) < .1)) { h += (EYE - h) * fall(dt, .45); on = true; }
      if (!held) { if (third()) on = follow.place(pos, heading, walk && walk.yaw !== null && walk.route.length - walk.s < .6 ? 1 : speed, !!walk && !walk.free, dt) || on; else cam.eye.copy(eyeOf()); }
      on = dress(dt, speed) || on; on = marker.update(dt) || on; point(dt); return on;
    }
  };
  return api;
}
