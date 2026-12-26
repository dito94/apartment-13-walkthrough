// What is under the pointer, and how high the floor is: rays against the triangles of the flat. Meshes are cut into chunks of neighbouring triangles with a box each, so a ray costs well under a millisecond.
// createCaster(ctx) -> cast(ox,oy,oz, dx,dy,dz, far, keep(mesh)) -> {t, mesh, nx,ny,nz} | null. Front faces only; door leaves in their present pose.
const SIZE = 96;

export function createCaster(ctx) {
  const boxes = new WeakMap();                               // by geometry: a render view swaps some of them for cut ones (cut.js)
  function chunks(m) {
    const g = m.geometry; let b = boxes.get(g); if (b) return b; const P = g.attributes.position.array, I = g.index.array, n = Math.ceil(I.length / 3 / SIZE); b = new Float32Array(n * 6);
    for (let c = 0; c < n; c++) { let x0 = 1e9, y0 = 1e9, z0 = 1e9, x1 = -1e9, y1 = -1e9, z1 = -1e9; for (let i = c * SIZE * 3, e = Math.min(I.length, i + SIZE * 3); i < e; i++) { const k = I[i] * 3, x = P[k], y = P[k + 1], z = P[k + 2]; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; if (z < z0) z0 = z; if (z > z1) z1 = z; } b.set([x0 - 1e-4, y0 - 1e-4, z0 - 1e-4, x1 + 1e-4, y1 + 1e-4, z1 + 1e-4], c * 6); }
    boxes.set(g, b); return b;
  }
  const enters = (b, k, ox, oy, oz, ix, iy, iz, far) => {
    let a = (b[k] - ox) * ix, c = (b[k + 3] - ox) * ix, lo = Math.min(a, c), hi = Math.max(a, c); a = (b[k + 1] - oy) * iy; c = (b[k + 4] - oy) * iy; lo = Math.max(lo, Math.min(a, c)); hi = Math.min(hi, Math.max(a, c));
    a = (b[k + 2] - oz) * iz; c = (b[k + 5] - oz) * iz; lo = Math.max(lo, Math.min(a, c)); hi = Math.min(hi, Math.max(a, c)); return hi >= Math.max(lo, 0) && lo <= far;
  };
  return function cast(ox, oy, oz, dx, dy, dz, far = 20, keep = null) {
    let hit = null; const safe = v => Math.abs(v) < 1e-7 ? (v < 0 ? -1e-7 : 1e-7) : v, whole = new Float32Array(6);
    for (const m of ctx.world.meshes) {
      if (!m.visible || keep && !keep(m)) continue; const g = m.geometry, B = g.boundingBox; let X = ox, Y = oy, Z = oz, DX = dx, DZ = dz;
      if (m.userData.dyn) { const d = ctx.world.doors[m.userData.dyn], a = d.angle * Math.PI / 180, c = Math.cos(a), s = Math.sin(a), px = d.pivot[0], pz = d.pivot[1], qx = ox - px, qz = oz - pz; X = qx * c + qz * s + px; Z = qz * c - qx * s + pz; DX = dx * c + dz * s; DZ = dz * c - dx * s; }
      DX = safe(DX); const DY = safe(dy); DZ = safe(DZ); const ix = 1 / DX, iy = 1 / DY, iz = 1 / DZ; whole.set([B.min.x - 1e-3, B.min.y - 1e-3, B.min.z - 1e-3, B.max.x + 1e-3, B.max.y + 1e-3, B.max.z + 1e-3]); if (!enters(whole, 0, X, Y, Z, ix, iy, iz, far)) continue;
      const b = chunks(m), P = g.attributes.position.array, I = g.index.array;
      for (let c = 0, k = 0; k < b.length; c++, k += 6) {
        if (!enters(b, k, X, Y, Z, ix, iy, iz, far)) continue;
        for (let i = c * SIZE * 3, e = Math.min(I.length, i + SIZE * 3); i < e; i += 3) {
          const p = I[i] * 3, q = I[i + 1] * 3, r = I[i + 2] * 3, ax = P[p], ay = P[p + 1], az = P[p + 2], ux = P[q] - ax, uy = P[q + 1] - ay, uz = P[q + 2] - az, vx = P[r] - ax, vy = P[r + 1] - ay, vz = P[r + 2] - az;
          const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx, det = -(DX * nx + DY * ny + DZ * nz); if (det < 1e-12) continue;      // seen from behind
          const sx = X - ax, sy = Y - ay, sz = Z - az, t = (sx * nx + sy * ny + sz * nz) / det; if (t < 0 || t >= far) continue;
          const wx = sy * DZ - sz * DY, wy = sz * DX - sx * DZ, wz = sx * DY - sy * DX, u = (vx * wx + vy * wy + vz * wz) / det, v = -(ux * wx + uy * wy + uz * wz) / det; if (u < -1e-5 || v < -1e-5 || u + v > 1.00001) continue;
          far = t; const l = Math.hypot(nx, ny, nz); hit = { t, mesh: m, nx: nx / l, ny: ny / l, nz: nz / l };
        }
      }
    }
    return hit;
  };
}
