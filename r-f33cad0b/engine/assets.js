// Loads web/assets with progress and turns it into three.js objects. Knows the file format (web/ASSETS.md); nothing else does.
import * as THREE from 'three';

const BASE = new URL('../assets/', import.meta.url).href;
const LABELS = [[0, 'Opening the front door'], [.12, 'Hanging the oak fronts'], [.36, 'Laying the floor'], [.58, 'Placing the furniture'], [.8, 'Switching on the lamps'], [1, 'Welcome home']];

const WAITS = [400, 800, 1600, 3000, 5000, 9000], pause = ms => new Promise(done => { const go = () => { clearTimeout(t); removeEventListener('online', go); done(); }, t = setTimeout(go, ms); addEventListener('online', go); });

export function createAssets(onProgress) {
  const files = new Map();            // path -> {size, got}
  let top = 0;
  const report = (p = null) => {
    if (top >= 1) return;               // open: what loads from now on is nobody's concern
    let size = 0, got = 0; for (const f of files.values()) if (f.count) { size += f.size; got += f.got; }
    top = Math.max(top, p ?? (size ? got / size * .8 : 0));
    onProgress?.(top, LABELS.filter(l => top >= l[0]).pop()[1]);
  };
  /** files that will be fetched, with a guess of their size: the bar counts them from the beginning instead of growing longer on the way */
  const expect = (paths, guess) => { for (const p of paths) if (!files.has(p)) files.set(p, { size: guess, got: 0, count: true }); };
  const blobs = new Map();            // compressed files stay in memory: light-map refinement and context loss decode them again

  /** Fetch a file once. count: part of the loading bar. */
  function blob(path, count = false, guess = 120e3) {
    if (blobs.has(path)) return blobs.get(path);
    const f = files.get(path) || { size: guess, got: 0, count }; f.count ||= count; f.got = 0; files.set(path, f);
    const p = (async () => {
      // a download can break off halfway too, so the body is read inside the loop. What the first picture needs is worth a longer wait (about 20 s in all), unless the server says that it does not have it
      let r; for (let i = 0; ; i++) {
        try { f.got = 0; r = null; r = await fetch(BASE + path); if (!r.ok) throw new Error(path + ' ' + r.status); return await body(r); }
        catch (e) { if (i >= (count && (!r || r.ok) ? WAITS.length : 2)) throw Object.assign(new Error('Could not load ' + path + ': ' + (e.message || e)), { code: 'network' }); if (count && i > 1 && top < 1) onProgress?.(top, 'Waiting for the connection'); await pause(WAITS[i]); }
      }
      async function body(r) {
      f.size = +r.headers.get('content-length') || guess;
      if (!count || !r.body) { const b = await r.blob(); f.got = f.size = b.size; if (count) report(); return b; }
      const rd = r.body.getReader(), parts = [];
      for (;;) { const { done, value } = await rd.read(); if (done) break; parts.push(value); f.got += value.length; if (f.got > f.size) f.size = f.got; report(); }
      f.size = f.got; report();
      return new Blob(parts, { type: r.headers.get('content-type') || '' });
      }
    })();
    blobs.set(path, p); p.catch(() => blobs.delete(path));
    return p;
  }
  const json = async (path, count) => JSON.parse(await (await blob(path, count)).text());
  async function gunzip(path, count, guess) {
    if (typeof DecompressionStream === 'undefined') throw Object.assign(new Error('DecompressionStream is missing'), { code: 'old' });
    const b = await blob(path, count, guess), head = new Uint8Array(await b.slice(0, 2).arrayBuffer());
    if (head[0] !== 0x1f || head[1] !== 0x8b) return b.arrayBuffer();       // a server that already unpacked .gz
    return new Response(b.stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
  }

  /** Decode an image, optionally limited in size. Never converts colours or premultiplies. */
  async function bitmap(path, max = Infinity, count = false) {
    const b = await blob(path, count), opt = { premultiplyAlpha: 'none', colorSpaceConversion: 'none' };
    let im = await createImageBitmap(b, opt);
    if (Math.max(im.width, im.height) > max) {
      const k = max / Math.max(im.width, im.height), w = Math.round(im.width * k), h = Math.round(im.height * k);
      let s = null; try { s = await createImageBitmap(b, { ...opt, resizeWidth: w, resizeHeight: h, resizeQuality: 'high' }); } catch { /* older Safari */ }
      if (!s || s.width !== w) { s?.close(); const c = document.createElement('canvas'); c.width = w; c.height = h; const x = c.getContext('2d'); x.imageSmoothingQuality = 'high'; x.drawImage(im, 0, 0, w, h); s = await createImageBitmap(c, opt); }
      im.close(); im = s;
    }
    return im;
  }
  return { base: BASE, expect, blob, json, gunzip, bitmap, report, drop: path => blobs.delete(path) };
}

const lin = c => c <= .04045 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4;

/** Texture library: get(name, 'color'|'data') returns a THREE.Texture at once, a plain tone until its image is there; ready resolves when all requested ones have been tried. mean[name] = average linear colour.
 *  No picture stops the walkthrough: one that cannot be fetched is asked for again after growing pauses and as soon as the connection is back; late() tells that it has come. limit(name, kind) = longest side in pixels */
export function createTextures(assets, renderer, quality, { late = () => {}, limit = (n, kind) => kind === 'color' ? quality.tex : quality.ntex } = {}) {
  const all = new Map(), mean = {}, jobs = new Set(), PAUSE = [3, 8, 20, 60]; let ready = false, open = null; const gate = new Promise(r => { open = r; });
  const cv = document.createElement('canvas'); cv.width = cv.height = 16; const cx = cv.getContext('2d', { willReadFrequently: true });
  async function fill(e) {
    const im = await assets.bitmap(`tex/${e.name}.webp`, limit(e.name, e.kind), e.count);
    if (!mean[e.name]) {
      cx.clearRect(0, 0, 16, 16); cx.imageSmoothingQuality = 'high'; cx.drawImage(im, 0, 0, 16, 16);
      const d = cx.getImageData(0, 0, 16, 16).data, s = [0, 0, 0]; let n = 0;
      for (let i = 0; i < d.length; i += 4) if (d[i + 3] > 100) { n++; for (let k = 0; k < 3; k++) s[k] += e.kind === 'color' ? lin(d[i + k] / 255) : d[i + k] / 255; }
      mean[e.name] = s.map(v => v / Math.max(1, n));
    }
    if (e.plain) { e.tex.dispose(); e.plain = false; } clearTimeout(e.timer); e.fails = 0; e.w = im.width; e.h = im.height; e.tex.image = im; e.tex.needsUpdate = true;
    e.tex.onUpdate = () => { im.close(); e.tex.onUpdate = null; };   // the GPU has it; the pixels need not stay in memory twice
    renderer.initTexture(e.tex);
  }
  /** stands in for a missing picture: a calm middle tone, no relief */
  function tone(e) { const c = document.createElement('canvas'); c.width = c.height = 4; const x = c.getContext('2d'); x.fillStyle = e.kind === 'color' ? '#a89f94' : /_n$/.test(e.name) ? '#8080ff' : '#808080'; x.fillRect(0, 0, 4, 4); return c; }
  /** load it now; on failure keep the tone and try again later. true = it is there */
  async function load(e) {
    e.job ||= fill(e).then(() => true, err => {
      console.warn('texture', e.name, err); if (!e.w) { e.plain = true; e.tex.image = tone(e); e.tex.needsUpdate = true; } else e.gone = true;
      clearTimeout(e.timer); e.timer = setTimeout(() => again(e), PAUSE[Math.min(e.fails++, PAUSE.length - 1)] * 1000); return false;
    }).finally(() => { e.job = null; });
    return e.job;
  }
  const again = e => load(e).then(ok => { if (ok) { e.gone = false; late(e.name); } });
  addEventListener('online', () => { for (const e of all.values()) if (e.plain || e.gone) again(e); });
  function get(name, kind = 'color', count = false) {
    const key = name + kind; if (all.has(key)) return all.get(key).tex; count = count && !ready;
    const tex = new THREE.Texture(); tex.name = name; tex.flipY = false; tex.wrapS = tex.wrapT = THREE.RepeatWrapping; tex.anisotropy = quality.aniso;
    tex.minFilter = THREE.LinearMipmapLinearFilter; tex.colorSpace = kind === 'color' ? THREE.SRGBColorSpace : THREE.NoColorSpace;
    const e = { name, kind, tex, count, fails: 0, job: null }; all.set(key, e); if (!count) { e.plain = true; tex.image = tone(e); tex.needsUpdate = true; }      // after the first picture: a middle tone until it is there, not black
    const j = (count ? load(e) : gate.then(() => load(e))).then(ok => { if (ok && ready) late(name); }).finally(() => jobs.delete(j)); jobs.add(j);
    return tex;
  }
  const flat = (r, g, b, srgb) => { const t = new THREE.DataTexture(new Uint8Array([r, g, b, 255]), 1, 1); if (srgb) t.colorSpace = THREE.SRGBColorSpace; t.needsUpdate = true; return t; };
  return {
    get, mean, /** pictures that are not part of the first view are fetched from now on */ open, white: flat(255, 255, 255, true), flatNormal: flat(128, 128, 255),
    get ready() { return Promise.all([...jobs]).then(() => { ready = true; }); },
    /** a texture made at run time (finishes): get(name) returns it from now on; whoever made it also refills it after a lost context */
    add(name, kind, tex, w, h) { all.set(name + kind, { name, kind, tex, w, h, own: true }); },
    /** fetch one that is needed now: false = it cannot be had at the moment */
    async want(name, kind) { get(name, kind); const e = all.get(name + kind); return !!e.w || await load(e) && !!e.w; },
    list: () => [...all.values()].filter(e => e.w),
    restore: () => Promise.all([...all.values()].filter(e => !e.own).map(async e => { await e.job; return load(e); }))
  };
}

/** scene.json + geom.bin -> three.js meshes (without materials) */
export function buildWorld(J, buf) {
  const root = new THREE.Group(), meshes = [], doors = {}, { min, max } = J.q, s = max.map((v, i) => (v - min[i]) / 65535);
  root.name = 'apartment';
  for (const [id, d] of Object.entries(J.doors)) {
    const node = new THREE.Group(); node.name = 'door ' + id; node.position.set(d.pivot[0], 0, d.pivot[1]); root.add(node);
    doors[id] = { id, label: d.label, room: d.room, pivot: d.pivot, open: d.open, rest: d.rest, angle: 0, node, meshes: [], set(deg) { this.angle = deg; node.rotation.y = -deg * Math.PI / 180; node.updateMatrixWorld(true); },
      /** plan centimetres away from its hinge: only for the pose a render shows */ shift([x, y]) { node.position.set(d.pivot[0] + x / 100, 0, d.pivot[1] + y / 100); node.updateMatrixWorld(true); } };
  }
  for (const g of J.groups) {
    const P = new Uint16Array(buf, g.pos, g.nv * 4), p = new Float32Array(g.nv * 3), U = new Uint16Array(buf, g.uv0, g.nv * 2), u = new Float32Array(g.nv * 2), ku = g.uvs[0] / 65535, kv = g.uvs[1] / 65535;
    for (let i = 0, a = 0, b = 0; i < g.nv; i++, a += 4, b += 3) { p[b] = min[0] + P[a] * s[0]; p[b + 1] = min[1] + P[a + 1] * s[1]; p[b + 2] = min[2] + P[a + 2] * s[2]; u[i * 2] = U[i * 2] * ku; u[i * 2 + 1] = U[i * 2 + 1] * kv; }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(p, 3));
    geo.setAttribute('normal', new THREE.BufferAttribute(new Int8Array(buf, g.nrm, g.nv * 4), 4, true));
    geo.setAttribute('uv', new THREE.BufferAttribute(u, 2));
    geo.setAttribute('uv1', new THREE.BufferAttribute(new Uint16Array(buf, g.uv1, g.nv * 2), 2, true));
    geo.setIndex(new THREE.BufferAttribute(g.idx32 ? new Uint32Array(buf, g.idx, g.ni) : new Uint16Array(buf, g.idx, g.ni), 1));
    geo.boundingBox = new THREE.Box3(new THREE.Vector3(...g.min), new THREE.Vector3(...g.max)); geo.boundingSphere = geo.boundingBox.getBoundingSphere(new THREE.Sphere());
    const m = new THREE.Mesh(geo); m.name = `${g.room} ${g.mat}${g.var}${g.dyn ? ' ' + g.dyn : ''}`; m.userData = g; m.matrixAutoUpdate = false;
    if (g.dyn) { const d = doors[g.dyn]; m.position.set(-d.pivot[0], 0, -d.pivot[1]); m.updateMatrix(); d.node.add(m); d.meshes.push(m); } else root.add(m);
    meshes.push(m);
  }
  for (const d of Object.values(doors)) d.set(d.rest);
  root.updateMatrixWorld(true);
  return { root, meshes, doors, windows: findWindows(J, meshes) };
}

/** Panes of glass that look outdoors: {center, out (unit vector away from the room), right, w, h, room}. Glass in doors and between the small room and the terrace is left out. */
function findWindows(J, meshes) {
  const panes = [], inside = (x, z) => J.rooms.some(r => { const X = x * 100 - J.map.x, Y = z * 100 - J.map.y, p = r.poly; let c = false; for (let i = 0, j = p.length - 1; i < p.length; j = i++) if ((p[i][1] > Y) !== (p[j][1] > Y) && X < (p[j][0] - p[i][0]) * (Y - p[i][1]) / (p[j][1] - p[i][1]) + p[i][0]) c = !c; return c; });
  for (const m of meshes) {
    const g = m.userData; if (J.mats[g.mat]?.special !== 'glasswin' || g.dyn) continue;
    const P = m.geometry.attributes.position.array, N = m.geometry.attributes.normal.array, I = m.geometry.index.array, room = J.rooms.find(r => r.id === g.room), cx = (room.poly.reduce((s, p) => s + p[0], 0) / room.poly.length + J.map.x) / 100, cz = (room.poly.reduce((s, p) => s + p[1], 0) / room.poly.length + J.map.y) / 100;
    for (let i = 0; i < I.length; i += 3) {
      const a = I[i]; let nx = N[a * 4] / 127, nz = N[a * 4 + 2] / 127; if (Math.abs(N[a * 4 + 1]) > 30) continue; const l = Math.hypot(nx, nz); nx /= l; nz /= l;
      if ((P[a * 3] - cx) * nx + (P[a * 3 + 2] - cz) * nz < 0) { nx = -nx; nz = -nz; }
      const d = P[a * 3] * nx + P[a * 3 + 2] * nz, q = panes.find(q => q.room === g.room && q.nx * nx + q.nz * nz > .99 && Math.abs(q.d - d) < .12) || panes[panes.push({ room: g.room, nx, nz, d, u0: 1e9, u1: -1e9, y0: 1e9, y1: -1e9 }) - 1];
      for (const v of [I[i], I[i + 1], I[i + 2]]) { const u = -P[v * 3] * nz + P[v * 3 + 2] * nx, y = P[v * 3 + 1]; q.u0 = Math.min(q.u0, u); q.u1 = Math.max(q.u1, u); q.y0 = Math.min(q.y0, y); q.y1 = Math.max(q.y1, y); q.d = Math.max(q.d, P[v * 3] * nx + P[v * 3 + 2] * nz); }
    }
  }
  return panes.filter(q => (q.u1 - q.u0) * (q.y1 - q.y0) > .08).map(q => { const u = (q.u0 + q.u1) / 2; return { room: q.room, w: q.u1 - q.u0, h: q.y1 - q.y0, out: new THREE.Vector3(q.nx, 0, q.nz), right: new THREE.Vector3(-q.nz, 0, q.nx), center: new THREE.Vector3(q.nx * q.d - q.nz * u, (q.y0 + q.y1) / 2, q.nz * q.d + q.nx * u) }; })
    .filter(q => !inside(q.center.x + q.out.x * .45, q.center.z + q.out.z * .45));
}

/** nav.bin: distance in centimetres to the nearest obstacle, per dining variant */
export function buildNav(J, buf) {
  const { w, h, cell, order } = J.nav, a = new Uint8Array(buf);
  return { w, h, cell, grid: Object.fromEntries(order.map((k, i) => [k, a.subarray(i * w * h, (i + 1) * w * h)])) };
}
