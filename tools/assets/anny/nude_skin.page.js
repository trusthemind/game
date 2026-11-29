// Page half of nude_skin.mjs (runs in headless Chromium with three.js). See nude_skin.mjs.
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';

const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
const [anny, mpfb] = await Promise.all([loader.loadAsync('/anny.glb'), loader.loadAsync('/mpfb.glb')]);
const meshes = (scene) => { const out = []; scene.traverse((o) => o.isSkinnedMesh && out.push(o)); return out; };
const A = meshes(anny.scene).find((m) => m.material.name === 'skin');
const M = meshes(mpfb.scene).find((m) => m.name === 'body' || m.parent?.name === 'body');
const anat = meshes(mpfb.scene).filter((m) => m.name === 'anatomy' || m.parent?.name === 'anatomy');
if (!A || !M) throw new Error('bodies not found');

// ── Raw (bind) space: the geometry as stored; joints there as measureBody (gearFit.ts) takes them.
const joint = (m, name) => {
  const i = m.skeleton.bones.findIndex((b) => b.name === name);
  if (i < 0) throw new Error(`no ${name}`);
  return new THREE.Vector3().setFromMatrixPosition(m.bindMatrix.clone().invert().multiply(m.skeleton.boneInverses[i].clone().invert()));
};
const mid = (m, a) => joint(m, a + '_l').add(joint(m, a + '_r')).multiplyScalar(0.5);
const marks = (m) => [mid(m, 'calf').y, mid(m, 'thigh').y, joint(m, 'pelvis').y, joint(m, 'spine_01').y, joint(m, 'spine_02').y, joint(m, 'spine_03').y, joint(m, 'neck_01').y];
const yA = marks(A), yM = marks(M);
const pw = (y, from, to) => {
  let i = 0;
  while (i < from.length - 2 && y > from[i + 1]) i++;
  return to[i] + ((y - from[i]) / (from[i + 1] - from[i])) * (to[i + 1] - to[i]);
};
const ARM = /arm|hand|thumb|index|middle|ring|pinky|clavicle_out|Head|neck|jaw|tongue|eye/i;
const verts = (m) => {
  const p = m.geometry.attributes.position, si = m.geometry.attributes.skinIndex, sw = m.geometry.attributes.skinWeight;
  const pos = new Float32Array(p.count * 3), body = new Uint8Array(p.count);
  for (let i = 0; i < p.count; i++) {
    pos[i * 3] = p.getX(i); pos[i * 3 + 1] = p.getY(i); pos[i * 3 + 2] = p.getZ(i);
    let best = 0, bw = -1;
    for (let c = 0; c < 4; c++) if (sw.getComponent(i, c) > bw) (bw = sw.getComponent(i, c)), (best = si.getComponent(i, c));
    body[i] = ARM.test(m.skeleton.bones[best].name) ? 0 : 1;
  }
  return { pos, body, n: p.count };
};
const VA = verts(A), VM = verts(M);
// Per height (the landmark parameter, 0..6, in steps of 0.1): the trunk and legs' x centre and half width, z back
// and front (2nd-98th percentiles; arms and head left out).
const H = 61;
const slices = (V, ys) => {
  const bins = Array.from({ length: H }, () => ({ x: [], z: [] }));
  for (let i = 0; i < V.n; i++) {
    if (!V.body[i]) continue;
    const y = V.pos[i * 3 + 1];
    if (y < ys[0] || y > ys[6]) continue;
    const h = pw(y, ys, [0, 1, 2, 3, 4, 5, 6]);
    const b = bins[Math.min(H - 1, Math.max(0, Math.round(h * 10)))];
    b.x.push(V.pos[i * 3]); b.z.push(V.pos[i * 3 + 2]);
  }
  const pct = (a, f) => a[Math.max(0, Math.min(a.length - 1, Math.round(f * (a.length - 1))))];
  const out = bins.map((b) => {
    if (b.x.length < 8) return null;
    b.x.sort((p, q) => p - q); b.z.sort((p, q) => p - q);
    const x0 = pct(b.x, 0.02), x1 = pct(b.x, 0.98);
    return { xc: (x0 + x1) / 2, xh: (x1 - x0) / 2, z0: pct(b.z, 0.02), z1: pct(b.z, 0.98) };
  });
  for (let i = 0; i < H; i++) if (!out[i]) out[i] = out.slice(0, i).reverse().find(Boolean) ?? out.slice(i).find(Boolean);
  return out;
};
const SA = slices(VA, yA), SM = slices(VM, yM);
const at = (S, h) => {
  const f = Math.max(0, Math.min(H - 1, h * 10)), i = Math.min(H - 2, Math.floor(f)), t = f - i, a = S[i], b = S[i + 1];
  const l = (k) => a[k] + (b[k] - a[k]) * t;
  return { xc: l('xc'), xh: l('xh'), z0: l('z0'), z1: l('z1') };
};
const STEPS = [0, 1, 2, 3, 4, 5, 6];
/** Anny raw → MPFB raw (and back): height by the landmarks, x and z by the slice's extents there. */
const toM = (x, y, z) => {
  const h = pw(y, yA, STEPS), a = at(SA, h), m = at(SM, h);
  return [m.xc + ((x - a.xc) * m.xh) / a.xh, pw(h, STEPS, yM), m.z0 + ((z - a.z0) * (m.z1 - m.z0)) / (a.z1 - a.z0)];
};
const toA = (x, y, z) => {
  const h = pw(y, yM, STEPS), a = at(SA, h), m = at(SM, h);
  return [a.xc + ((x - m.xc) * a.xh) / m.xh, pw(h, STEPS, yA), a.z0 + ((z - m.z0) * (a.z1 - a.z0)) / (m.z1 - m.z0)];
};

// ── Nearest point on the MPFB body (a grid over its vertices, then their triangles).
const G = 0.03;
const grid = new Map();
const key = (x, y, z) => `${Math.floor(x / G)},${Math.floor(y / G)},${Math.floor(z / G)}`;
for (let i = 0; i < VM.n; i++) {
  const k = key(VM.pos[i * 3], VM.pos[i * 3 + 1], VM.pos[i * 3 + 2]);
  (grid.get(k) ?? grid.set(k, []).get(k)).push(i);
}
const idxM = M.geometry.index.array;
const tris = Array.from({ length: VM.n }, () => []);
for (let t = 0; t < idxM.length; t += 3) for (let c = 0; c < 3; c++) tris[idxM[t + c]].push(t);
const uvM = M.geometry.attributes.uv;
M.material.map.updateMatrix();
const uvMat = M.material.map.matrix;
const P = new THREE.Vector3(), tri = new THREE.Triangle(), cp = new THREE.Vector3(), bc = new THREE.Vector3();
const va = new THREE.Vector3(), vb = new THREE.Vector3(), vc = new THREE.Vector3();
const vM = (i, v) => v.set(VM.pos[i * 3], VM.pos[i * 3 + 1], VM.pos[i * 3 + 2]);
/** MPFB texture uv at the body point nearest p (MPFB raw), or null. */
const uvAt = (x, y, z) => {
  P.set(x, y, z);
  let best = -1, bd = Infinity;
  const cx = Math.floor(x / G), cy = Math.floor(y / G), cz = Math.floor(z / G);
  // (Wider until something is found: between the legs a mapped point can be several cells from the surface.)
  for (let r = 1; r <= 5 && best < 0; r++)
    for (let dx = -r; dx <= r; dx++) for (let dy = -r; dy <= r; dy++) for (let dz = -r; dz <= r; dz++)
      for (const i of grid.get(`${cx + dx},${cy + dy},${cz + dz}`) ?? []) {
        const d = (VM.pos[i * 3] - x) ** 2 + (VM.pos[i * 3 + 1] - y) ** 2 + (VM.pos[i * 3 + 2] - z) ** 2;
        if (d < bd) (bd = d), (best = i);
      }
  if (best < 0) return null;
  let bt = -1, btd = Infinity;
  for (const t of tris[best]) {
    tri.set(vM(idxM[t], va), vM(idxM[t + 1], vb), vM(idxM[t + 2], vc));
    tri.closestPointToPoint(P, cp);
    const d = cp.distanceToSquared(P);
    if (d < btd) (btd = d), (bt = t);
  }
  tri.set(vM(idxM[bt], va), vM(idxM[bt + 1], vb), vM(idxM[bt + 2], vc));
  tri.closestPointToPoint(P, cp);
  tri.getBarycoord(cp, bc);
  const u = [0, 1, 2].reduce((s, c) => s + uvM.getX(idxM[bt + c]) * bc.getComponent(c), 0);
  const v = [0, 1, 2].reduce((s, c) => s + uvM.getY(idxM[bt + c]) * bc.getComponent(c), 0);
  const w = new THREE.Vector3(u, v, 1).applyMatrix3(uvMat);
  return [w.x, w.y];
};

// ── Images.
const pixels = (tex, size) => {
  const c = new OffscreenCanvas(size, size), g = c.getContext('2d');
  g.drawImage(tex.image, 0, 0, size, size);
  return g.getImageData(0, 0, size, size);
};
const S = A.material.map.image.width;
const imA = pixels(A.material.map, S);
const SMp = M.material.map.image.width;
const imM = pixels(M.material.map, SMp);
const sampleM = (u, v) => {
  const x = Math.min(SMp - 1.001, Math.max(0, u * SMp - 0.5)), y = Math.min(SMp - 1.001, Math.max(0, v * SMp - 0.5));
  const x0 = Math.floor(x), y0 = Math.floor(y), tx = x - x0, ty = y - y0, d = imM.data;
  const px = (xx, yy, c) => d[(yy * SMp + xx) * 4 + c];
  return [0, 1, 2].map((c) => (px(x0, y0, c) * (1 - tx) + px(x0 + 1, y0, c) * tx) * (1 - ty) + (px(x0, y0 + 1, c) * (1 - tx) + px(x0 + 1, y0 + 1, c) * tx) * ty);
};

// ── Which texels: the grey cloth (low saturation) on the trunk and thighs, grown a little.
const uvA = A.geometry.attributes.uv;
A.material.map.updateMatrix();
const uvMatA = A.material.map.matrix;
const idxA = A.geometry.index.array;
const cloth = new Uint8Array(S * S);
for (let i = 0; i < S * S; i++) {
  const r = imA.data[i * 4], g = imA.data[i * 4 + 1], b = imA.data[i * 4 + 2];
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
  cloth[i] = mx > 40 && (mx - mn) / mx < 0.16 ? 1 : 0;
}
// Texel → raw position, over the trunk's and thighs' triangles (its own position on each texel they cover).
const posAt = new Float32Array(S * S * 3).fill(NaN);
const uvPx = (i) => { const w = new THREE.Vector3(uvA.getX(i), uvA.getY(i), 1).applyMatrix3(uvMatA); return [w.x * S, w.y * S]; };
for (let t = 0; t < idxA.length; t += 3) {
  const ids = [idxA[t], idxA[t + 1], idxA[t + 2]];
  // (Arm triangles too: the bra's straps run over the shoulders, onto skin weighted to the arms.)
  const ys = ids.map((i) => VA.pos[i * 3 + 1]);
  if (Math.min(...ys) < yA[0] || Math.max(...ys) > yA[6] + (yA[6] - yA[5]) * 0.6) continue;
  const q = ids.map(uvPx);
  const x0 = Math.max(0, Math.floor(Math.min(q[0][0], q[1][0], q[2][0]))), x1 = Math.min(S - 1, Math.ceil(Math.max(q[0][0], q[1][0], q[2][0])));
  const y0 = Math.max(0, Math.floor(Math.min(q[0][1], q[1][1], q[2][1]))), y1 = Math.min(S - 1, Math.ceil(Math.max(q[0][1], q[1][1], q[2][1])));
  const den = (q[1][1] - q[2][1]) * (q[0][0] - q[2][0]) + (q[2][0] - q[1][0]) * (q[0][1] - q[2][1]);
  if (Math.abs(den) < 1e-9) continue;
  for (let py = y0; py <= y1; py++)
    for (let px = x0; px <= x1; px++) {
      const X = px + 0.5, Y = py + 0.5;
      const l0 = ((q[1][1] - q[2][1]) * (X - q[2][0]) + (q[2][0] - q[1][0]) * (Y - q[2][1])) / den;
      const l1 = ((q[2][1] - q[0][1]) * (X - q[2][0]) + (q[0][0] - q[2][0]) * (Y - q[2][1])) / den;
      const l2 = 1 - l0 - l1;
      if (l0 < -0.02 || l1 < -0.02 || l2 < -0.02) continue;
      const o = (py * S + px) * 3;
      for (let c = 0; c < 3; c++) posAt[o + c] = VA.pos[ids[0] * 3 + c] * l0 + VA.pos[ids[1] * 3 + c] * l1 + VA.pos[ids[2] * 3 + c] * l2;
    }
}
const grow = (m, r) => {
  let cur = m;
  for (let k = 0; k < r; k++) {
    const nx = cur.slice();
    for (let y = 1; y < S - 1; y++) for (let x = 1; x < S - 1; x++) { const i = y * S + x; if (!cur[i] && (cur[i - 1] || cur[i + 1] || cur[i - S] || cur[i + S])) nx[i] = 1; }
    cur = nx;
  }
  return cur;
};
const onBody = (i) => !Number.isNaN(posAt[i * 3]);
const core = new Uint8Array(S * S);
for (let i = 0; i < S * S; i++) core[i] = cloth[i] && onBody(i) ? 1 : 0;
// Distance from the cloth (texels, over the body's texels), up to 80.
const dc = new Int16Array(S * S).fill(999);
{
  let q = [];
  for (let i = 0; i < S * S; i++) if (core[i]) (dc[i] = 0), q.push(i);
  for (let d = 1; d <= 80 && q.length; d++) {
    const nq = [];
    for (const i of q) for (const j of [i - 1, i + 1, i - S, i + S]) if (j >= 0 && j < S * S && dc[j] === 999 && onBody(j)) (dc[j] = d), nq.push(j);
    q = nq;
  }
}
const lum = (i) => imA.data[i * 4] * 0.3 + imA.data[i * 4 + 1] * 0.59 + imA.data[i * 4 + 2] * 0.11;
// The bake's pale halo round the underwear (the reference's skin lit off the cloth's edge, and underwear_fill's
// padding): within 40 texels of it, lighter than the skin further out (40-70 texels) by over 6 %; within 10, darker
// by over 15 % (the shadow under a bra's band); and the first few texels of the edge whatever they are (the ragged
// line of the cloth's border).
const far = [];
for (let i = 0; i < S * S; i++) if (dc[i] >= 40 && dc[i] <= 70 && !cloth[i]) far.push(lum(i));
far.sort((a, b) => a - b);
const Lf = far.length ? far[far.length >> 1] : 255;
let halo = new Uint8Array(S * S);
for (let i = 0; i < S * S; i++) if (dc[i] >= 1 && dc[i] <= 40 && !cloth[i] && (dc[i] <= 4 || lum(i) > Lf * 1.06 || (dc[i] <= 10 && lum(i) < Lf * 0.85))) halo[i] = 1;
halo = grow(halo, 2);
for (let i = 0; i < S * S; i++) if (dc[i] > 42 || dc[i] === 0) halo[i] = 0;

// ── The MPFB skin for those texels, tone-matched on Anny's own skin further out (not the halo).
const take = new Float32Array(S * S * 3).fill(NaN);
let sA = [0, 0, 0], sM = [0, 0, 0], nR = 0;
for (let i = 0; i < S * S; i++) {
  if (dc[i] > 70 || !onBody(i)) continue;
  const m = toM(posAt[i * 3], posAt[i * 3 + 1], posAt[i * 3 + 2]);
  const uv = uvAt(m[0], m[1], m[2]);
  if (!uv) continue;
  const c = sampleM(uv[0], uv[1]);
  take.set(c, i * 3);
  if (dc[i] >= 40 && !cloth[i]) { for (let k = 0; k < 3; k++) (sA[k] += imA.data[i * 4 + k]), (sM[k] += c[k]); nR++; }
}
const ratio = sA.map((v, k) => (nR ? v / Math.max(1, sM[k]) : 1));
// Only the MPFB skin's fine detail is taken (pores, creases, the nipples: it minus itself blurred over 12 texels); the
// broad colour is Anny's own, filled in smoothly from her skin round the area (push-pull). Its broad features (the
// pubic hair painted over the lower belly, the other body's tone) don't come over, and a sample from an empty corner
// of its atlas (a uv seam) is dropped as an outlier. (`fill` below, a push-pull from round the area, is kept for a
// try: it smeared the bake's patches next to the area over it.)
const blurTake = (() => {
  const R = 12, sum = new Float32Array(S * S * 3), cnt = new Float32Array(S * S);
  const tmp = new Float32Array(S * S * 3), tc = new Float32Array(S * S);
  for (let y = 0; y < S; y++) {
    let acc = [0, 0, 0], c = 0;
    for (let x = -R; x < S; x++) {
      const add = x + R, rem = x - R - 1;
      if (add < S) { const i = y * S + add; if (!Number.isNaN(take[i * 3])) { for (let k = 0; k < 3; k++) acc[k] += take[i * 3 + k]; c++; } }
      if (rem >= 0) { const i = y * S + rem; if (!Number.isNaN(take[i * 3])) { for (let k = 0; k < 3; k++) acc[k] -= take[i * 3 + k]; c--; } }
      if (x >= 0) { const i = y * S + x; for (let k = 0; k < 3; k++) tmp[i * 3 + k] = acc[k]; tc[i] = c; }
    }
  }
  for (let x = 0; x < S; x++) {
    let acc = [0, 0, 0], c = 0;
    for (let y = -R; y < S; y++) {
      const add = y + R, rem = y - R - 1;
      if (add < S) { const i = add * S + x; for (let k = 0; k < 3; k++) acc[k] += tmp[i * 3 + k]; c += tc[i]; }
      if (rem >= 0) { const i = rem * S + x; for (let k = 0; k < 3; k++) acc[k] -= tmp[i * 3 + k]; c -= tc[i]; }
      if (y >= 0) { const i = y * S + x; for (let k = 0; k < 3; k++) sum[i * 3 + k] = c > 0 ? acc[k] / c : NaN; cnt[i] = c; }
    }
  }
  return sum;
})();
/** Anny's colour filled into `mask` from round it (push-pull over the atlas). */
const fill = (mask) => {
  const lv = [{ n: S, c: new Float32Array(S * S * 3), w: new Float32Array(S * S) }];
  // (From skin of the usual tone only: a dark line down from the navel spread over the whole belly.)
  for (let i = 0; i < S * S; i++) if (onBody(i) && !mask[i] && !cloth[i] && Math.abs(lum(i) - Lf) < Lf * 0.12) { for (let k = 0; k < 3; k++) lv[0].c[i * 3 + k] = imA.data[i * 4 + k]; lv[0].w[i] = 1; }
  while (lv[lv.length - 1].n > 4) {
    const a = lv[lv.length - 1], n = a.n >> 1, c = new Float32Array(n * n * 3), w = new Float32Array(n * n);
    for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
      let ws = 0; const cs = [0, 0, 0];
      for (const [dx, dy] of [[0, 0], [1, 0], [0, 1], [1, 1]]) { const j = (y * 2 + dy) * a.n + x * 2 + dx; ws += a.w[j]; for (let k = 0; k < 3; k++) cs[k] += a.c[j * 3 + k] * a.w[j]; }
      const o = y * n + x; w[o] = Math.min(1, ws); if (ws > 0) for (let k = 0; k < 3; k++) c[o * 3 + k] = cs[k] / ws;
    }
    lv.push({ n, c, w });
  }
  for (let l = lv.length - 2; l >= 0; l--) {
    const a = lv[l], b = lv[l + 1];
    for (let y = 0; y < a.n; y++) for (let x = 0; x < a.n; x++) {
      const o = y * a.n + x; if (a.w[o] >= 1) continue;
      const fx = Math.min(b.n - 1.001, Math.max(0, x / 2 - 0.25)), fy = Math.min(b.n - 1.001, Math.max(0, y / 2 - 0.25));
      const x0 = Math.floor(fx), y0 = Math.floor(fy), tx = fx - x0, ty = fy - y0;
      for (let k = 0; k < 3; k++) {
        const q = (xx, yy) => b.c[(yy * b.n + xx) * 3 + k];
        const v = (q(x0, y0) * (1 - tx) + q(x0 + 1, y0) * tx) * (1 - ty) + (q(x0, y0 + 1) * (1 - tx) + q(x0 + 1, y0 + 1) * tx) * ty;
        a.c[o * 3 + k] = a.c[o * 3 + k] * a.w[o] + v * (1 - a.w[o]);
      }
    }
  }
  return lv[0].c;
};
/** The texels in `mask` (grown 3) repainted, feathered over the next 10; `keep`: never touched. */
const repaint = (mask, keep) => {
  const inner = grow(mask, 3);
  const dist = new Float32Array(S * S).fill(99);
  let cur = inner;
  for (let i = 0; i < S * S; i++) if (inner[i]) dist[i] = 0;
  for (let k = 1; k <= 10; k++) {
    const nx = cur.slice();
    for (let y = 1; y < S - 1; y++) for (let x = 1; x < S - 1; x++) { const i = y * S + x; if (!cur[i] && (cur[i - 1] || cur[i + 1] || cur[i - S] || cur[i + S])) (nx[i] = 1), (dist[i] = k); }
    cur = nx;
  }
  const o = new ImageData(new Uint8ClampedArray(imA.data), S, S);
  // The broad colour: one tone, the mean of the usual-tone skin further out (a fill from round the area picked up the
  // bake's darker and lighter patches next to it and smeared them over the belly).
  const base = (() => { const m = [0, 0, 0]; let c = 0; for (let i = 0; i < S * S; i++) if (dc[i] >= 40 && dc[i] <= 70 && !cloth[i] && Math.abs(lum(i) - Lf) < Lf * 0.08) { for (let k = 0; k < 3; k++) m[k] += imA.data[i * 4 + k]; c++; } const t = m.map((v) => v / Math.max(1, c)); return { length: 0, at: (i, k) => t[k] }; })();
  let n = 0;
  for (let i = 0; i < S * S; i++) {
    if (dist[i] > 10 || (keep && keep[i]) || !onBody(i)) continue;
    const a = dist[i] === 0 ? 1 : 1 - dist[i] / 11;
    const hp = [0, 1, 2].map((k) => (Number.isNaN(take[i * 3]) || Number.isNaN(blurTake[i * 3]) ? 0 : (take[i * 3 + k] - blurTake[i * 3 + k]) * ratio[k]));
    const hl = hp[0] * 0.3 + hp[1] * 0.59 + hp[2] * 0.11;
    // (Below the navel the MPFB man's skin is painted with pubic hair: its detail darkens nothing there.)
    if (hl < 0 && posAt[i * 3 + 1] < yA[3]) for (let k = 0; k < 3; k++) hp[k] = 0;
    const ok = Math.abs(hl) < 45;
    for (let k = 0; k < 3; k++) o.data[i * 4 + k] = imA.data[i * 4 + k] * (1 - a) + Math.max(0, Math.min(255, base.at(i, k) + (ok ? hp[k] : 0))) * a;
    n++;
  }
  return [o, n, dist];
};
const nudeMask = new Uint8Array(S * S);
for (let i = 0; i < S * S; i++) nudeMask[i] = core[i] || halo[i] ? 1 : 0;
const [out, changed, dist] = repaint(nudeMask, null);
// The everyday skin (the underwear on): only the halo, the cloth kept.
const [dressed, haloN] = repaint(halo, cloth);
// Distance from the cloth (grown 3), feathered over 30: where the normal and roughness maps are made skin's.
const clothDist = (() => { const dd = new Float32Array(S * S).fill(99); let cur = grow(core, 3); for (let i = 0; i < S * S; i++) if (cur[i]) dd[i] = 0; for (let k = 1; k <= 30; k++) { const nx = cur.slice(); for (let y = 1; y < S - 1; y++) for (let x = 1; x < S - 1; x++) { const i = y * S + x; if (!cur[i] && (cur[i - 1] || cur[i + 1] || cur[i - S] || cur[i + S])) (nx[i] = 1), (dd[i] = k); } cur = nx; } return dd; })();
const inner = grow(core, 5);
// Cloth texels no trunk triangle reached (the atlas's padding round them): the skin next to them, outwards.
for (let pass = 0; pass < 64; pass++) {
  const src = new Uint8ClampedArray(out.data);
  for (let y = 1; y < S - 1; y++) for (let x = 1; x < S - 1; x++) {
    const i = y * S + x;
    if (!cloth[i] || inner[i] && !Number.isNaN(take[i * 3])) continue;
    const r = imA.data[i * 4], g = imA.data[i * 4 + 1], b = imA.data[i * 4 + 2];
    const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
    if (!((out.data[i * 4] - out.data[i * 4 + 2]) < 12 && mx > 40 && (mx - mn) / mx < 0.16)) continue;
    for (const j of [i - 1, i + 1, i - S, i + S]) {
      const rr = src[j * 4], bb = src[j * 4 + 2];
      if (rr - bb > 12) { for (let k = 0; k < 3; k++) out.data[i * 4 + k] = src[j * 4 + k]; break; }
    }
  }
}
const b64 = async (im) => {
  const c = new OffscreenCanvas(im.width, im.height);
  c.getContext('2d').putImageData(im, 0, 0);
  const png = new Uint8Array(await (await c.convertToBlob({ type: 'image/png' })).arrayBuffer());
  let str = '';
  for (let i = 0; i < png.length; i += 0x8000) str += String.fromCharCode(...png.subarray(i, i + 0x8000));
  return btoa(str);
};
// The normal and roughness / metalness maps over the same texels (they had the cloth's: flat and matte): the
// normal flat, the others the mean of the skin round it, feathered the same way.
const variant = (tex, target) => {
  const n = tex.image.width, im = pixels(tex, n), o = new ImageData(new Uint8ClampedArray(im.data), n, n), f = S / n;
  // (Over the cloth only: above the waistband the halo keeps its own relief, which lights it as the underwear-on
  // skin is lit; flattened, the lower belly fell into the shade of its own curve.)
  const d = (x, y) => { let m = 99; for (let yy = 0; yy < f; yy++) for (let xx = 0; xx < f; xx++) m = Math.min(m, clothDist[(y * f + yy) * S + x * f + xx]); return m; };
  let ring = [0, 0, 0], nr = 0;
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    const i = (y * f) * S + x * f;
    if (dc[i] >= 40 && dc[i] <= 70 && !cloth[i]) { for (let k = 0; k < 3; k++) ring[k] += im.data[(y * n + x) * 4 + k]; nr++; }
  }
  const t = target ?? ring.map((v) => v / Math.max(1, nr));
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    const dd = d(x, y);
    if (dd > 30) continue;
    const a = dd === 0 ? 1 : 1 - dd / 31, j = (y * n + x) * 4;
    for (let k = 0; k < 3; k++) o.data[j + k] = im.data[j + k] * (1 - a) + t[k] * a;
  }
  return o;
};
const normal = A.material.normalMap ? await b64(variant(A.material.normalMap, [128, 128, 255])) : null;
const orm = A.material.roughnessMap ? await b64(variant(A.material.roughnessMap, null)) : null;
const colour = await b64(out);
const dressedPng = await b64(dressed);

// ── The anatomy pieces, carried to Anny: positions by the same map back, uv and weights from the nearest body
// vertex there (the body's skin is what they are drawn in).
const gridA = new Map();
for (let i = 0; i < VA.n; i++) {
  if (!VA.body[i]) continue;
  const k = key(VA.pos[i * 3], VA.pos[i * 3 + 1], VA.pos[i * 3 + 2]);
  (gridA.get(k) ?? gridA.set(k, []).get(k)).push(i);
}
const nearA = (x, y, z) => {
  let best = -1, bd = Infinity;
  for (let r = 1; r <= 3 && best < 0; r++) {
    const cx = Math.floor(x / G), cy = Math.floor(y / G), cz = Math.floor(z / G);
    for (let dx = -r; dx <= r; dx++) for (let dy = -r; dy <= r; dy++) for (let dz = -r; dz <= r; dz++)
      for (const i of gridA.get(`${cx + dx},${cy + dy},${cz + dz}`) ?? []) {
        const d = (VA.pos[i * 3] - x) ** 2 + (VA.pos[i * 3 + 1] - y) ** 2 + (VA.pos[i * 3 + 2] - z) ** 2;
        if (d < bd) (bd = d), (best = i);
      }
  }
  return best;
};
const siA = A.geometry.attributes.skinIndex, swA = A.geometry.attributes.skinWeight;
const pieces = anat.map((m) => {
  // Its raw space → the MPFB body's (the same joint bound twice: gearFit.ts bindVerts).
  const j = m.skeleton.bones.findIndex((b) => b.name === 'pelvis'), jb = M.skeleton.bones.findIndex((b) => b.name === 'pelvis');
  const T = M.bindMatrix.clone().invert().multiply(M.skeleton.boneInverses[jb].clone().invert()).multiply(m.skeleton.boneInverses[j]).multiply(m.bindMatrix);
  const p = m.geometry.attributes.position;
  const pos = [], uv = [], bones = [], weights = [];
  const v = new THREE.Vector3();
  for (let i = 0; i < p.count; i++) {
    v.fromBufferAttribute(p, i).applyMatrix4(T);
    const a = toA(v.x, v.y, v.z);
    pos.push(...a.map((x) => +x.toFixed(5)));
    const n = nearA(a[0], a[1], a[2]);
    const w = new THREE.Vector3(uvA.getX(n), uvA.getY(n), 1).applyMatrix3(uvMatA);
    uv.push(+w.x.toFixed(5), +w.y.toFixed(5));
    for (let c = 0; c < 4; c++) { bones.push(A.skeleton.bones[siA.getComponent(n, c)].name); weights.push(+swA.getComponent(n, c).toFixed(4)); }
  }
  return { name: m.name, pos, uv, bones, weights, index: Array.from(m.geometry.index.array) };
});
let left = 0, noPos = 0, noUv = 0;
for (let i = 0; i < S * S; i++) {
  if (!cloth[i]) continue;
  const r = out.data[i * 4], g = out.data[i * 4 + 1], bl = out.data[i * 4 + 2], mx = Math.max(r, g, bl), mn = Math.min(r, g, bl);
  if (mx > 40 && (mx - mn) / mx < 0.16) { left++; if (!onBody(i)) noPos++; else if (Number.isNaN(take[i * 3])) noUv++; }
}
window.__out = { left, noPos, noUv, haloN, Lf: Math.round(Lf), dressed: dressedPng, png: colour, normal, orm, size: S, changed, ratio: ratio.map((r) => +r.toFixed(3)), pieces, verts: pieces.map((p) => p.pos.length / 3) };
