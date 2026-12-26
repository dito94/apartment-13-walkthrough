// Hides what lies inside boxes from the camera: some renders were taken through a wall (cams[view].cam.hide). The surfaces are really cut, once per view, so no shader has to test anything.
// Mirrors and probes still see the whole flat, and its light and shadow stay as they are.
//   set(boxes | null, doors)   boxes [[x0,x1,y0,y1,z0,z1], ..] in plan cm; doors = {id: {angle, shift}} poses of the leaves in that view
//   whole(fn)                  run fn (a drawing for a reflection) with nothing hidden
import * as THREE from 'three';

export function createCut(ctx) {
  const { world } = ctx; let list = [], key = '';            // [{mesh, full, cut}]
  const put = which => { for (const e of list) e.mesh.geometry = e[which]; };

  /** the part of a geometry outside all boxes, or null when nothing changes */
  function carve(geo, boxes) {
    const A = ['position', 'normal', 'uv', 'uv1'].map(n => geo.attributes[n]), I = geo.index.array, P = A[0].array, extra = [], index = [], base = A[0].count; let changed = false;
    // a vertex is an index (< base = as it is, else extra[index - base] = [i, j, t] between two others, resolved to numbers at once)
    const at = v => v < base ? [P[v * 3], P[v * 3 + 1], P[v * 3 + 2]] : extra[v - base][0];
    const between = (a, b, t) => { const n = A.map((q, k) => { const g = (v, e) => v < base ? q.array[v * q.itemSize + e] : extra[v - base][k][e]; return Array.from({ length: q.itemSize }, (_, e) => g(a, e) + (g(b, e) - g(a, e)) * t); }); extra.push(n); return base + extra.length - 1; };
    const fan = p => { for (let i = 2; i < p.length; i++) index.push(p[0], p[i - 1], p[i]); };
    for (let i = 0; i < I.length; i += 3) {
      let parts = [[I[i], I[i + 1], I[i + 2]]], hit = false;
      for (const b of boxes) {
        const next = [];
        for (const poly of parts) {
          const v = poly.map(at); let out = false; for (let e = 0; e < 3 && !out; e++) out = v.every(p => p[e] <= b[0][e] + 1e-4) || v.every(p => p[e] >= b[1][e] - 1e-4);
          if (out) { next.push(poly); continue; }
          let rest = poly; const kept = [];
          for (let e = 0; e < 3 && rest.length; e++) for (const s of [0, 1]) {
            const d = rest.map(q => (at(q)[e] - b[s][e]) * (s ? 1 : -1)), o = [], n = [];                // d > 0: outside this side of the box
            for (let k = 0; k < rest.length; k++) { const m = (k + 1) % rest.length, a = rest[k], c = rest[m]; if (d[k] >= 0) o.push(a); if (d[k] <= 0) n.push(a); if (d[k] > 0 !== d[m] > 0 && Math.abs(d[k] - d[m]) > 1e-9 && d[k] !== 0 && d[m] !== 0) { const x = between(a, c, d[k] / (d[k] - d[m])); o.push(x); n.push(x); } }
            if (o.length > 2 && d.some(q => q > 1e-6)) kept.push(o); rest = n.length > 2 && d.some(q => q < -1e-6) ? n : []; if (!rest.length) break;
          }
          if (rest.length) { hit = true; next.push(...kept); } else next.push(poly);
        }
        parts = next;
      }
      if (hit) changed = true; for (const p of parts) fan(p);
    }
    if (!changed) return null;
    const out = new THREE.BufferGeometry();
    A.forEach((q, k) => { const a = new q.array.constructor((base + extra.length) * q.itemSize), whole = !(q.array instanceof Float32Array); a.set(q.array); extra.forEach((n, i) => { for (let e = 0; e < q.itemSize; e++) a[(base + i) * q.itemSize + e] = whole ? Math.round(n[k][e]) : n[k][e]; }); out.setAttribute(['position', 'normal', 'uv', 'uv1'][k], new THREE.BufferAttribute(a, q.itemSize, q.normalized)); });
    out.setIndex(base + extra.length > 65535 ? new THREE.BufferAttribute(new Uint32Array(index), 1) : new THREE.BufferAttribute(new Uint16Array(index), 1)); out.boundingBox = geo.boundingBox; out.boundingSphere = geo.boundingSphere;
    return out;
  }

  return {
    set(boxes, doors = null) {
      const k = boxes?.length ? JSON.stringify([boxes, doors, ctx.dining]) : ''; if (k === key) return; key = k; put('full'); for (const e of list) e.cut.dispose(); list = []; if (!k) return;
      const B = boxes.map(([x0, x1, y0, y1, z0, z1]) => [[x0 / 100, z0 / 100, y0 / 100], [x1 / 100, z1 / 100, y1 / 100]]);
      for (const m of world.meshes) {
        const g = m.userData, bb = m.geometry.boundingBox; if (g.var && g.var !== ctx.dining) continue; let cut = null;
        if (g.dyn) {                                             // a leaf goes as a whole, when the middle of it is inside
          const d = world.doors[g.dyn], q = doors?.[g.dyn], a = (q ? q.angle : d.rest) * Math.PI / 180, x = (bb.min.x + bb.max.x) / 2 - d.pivot[0], z = (bb.min.z + bb.max.z) / 2 - d.pivot[1], c = [d.pivot[0] + (q?.shift?.[0] || 0) / 100 + x * Math.cos(a) - z * Math.sin(a), (bb.min.y + bb.max.y) / 2, d.pivot[1] + (q?.shift?.[1] || 0) / 100 + x * Math.sin(a) + z * Math.cos(a)];
          if (B.some(b => c.every((v, e) => v > b[0][e] && v < b[1][e]))) { cut = new THREE.BufferGeometry(); for (const n in m.geometry.attributes) cut.setAttribute(n, m.geometry.attributes[n]); cut.setIndex([]); cut.boundingBox = bb; cut.boundingSphere = m.geometry.boundingSphere; }
        } else { const near = B.filter(b => bb.max.x > b[0][0] && bb.min.x < b[1][0] && bb.max.y > b[0][1] && bb.min.y < b[1][1] && bb.max.z > b[0][2] && bb.min.z < b[1][2]); if (near.length) cut = carve(m.geometry, near); }
        if (cut) list.push({ mesh: m, full: m.geometry, cut });
      }
      put('cut'); ctx.invalidate('cut');
    },
    whole(fn) { if (!list.length) return fn(); put('full'); try { return fn(); } finally { put('cut'); } },
    get size() { return list.length; }
  };
}
