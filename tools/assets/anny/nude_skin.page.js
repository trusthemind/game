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
const under = meshes(mpfb.scene).filter((m) => m.name === 'underwear' || m.parent?.name === 'underwear');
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
/** The texel's triangle is the trunk's or a leg's (no arm, hand or head bone among its vertices'). */
const bodyTex = new Uint8Array(S * S);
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
      bodyTex[py * S + px] = ids.every((i) => VA.body[i]) ? 1 : 0;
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

// ── The underwear by the body's shape, as the reference wears it (a matte grey sports set with straight edges):
// the bake's is ragged, and where the reference's boxer legs baked brown rather than grey it left dark blotches on
// the thighs. Waistband: round the trunk, at each angle the top of the cloth there (85th percentile), smoothed
// round; leg openings: per leg, one height, from the cloth and the dark blotches on it (10th percentile), held to
// the reference's (the man's boxer briefs 20-45 % of the way from hip to knee, the woman's shorts 5-25 %); the
// woman's bra: its lower edge the same way, its top and straps as baked.
const MALE = new URLSearchParams(location.search).get('sex') === 'm';
const P0 = joint(A, 'pelvis'), hipL = joint(A, 'thigh_l'), hipR = joint(A, 'thigh_r'), kneeL = joint(A, 'calf_l'), kneeR = joint(A, 'calf_r');
const hipY = (hipL.y + hipR.y) / 2, kneeY = (kneeL.y + kneeR.y) / 2, midTorso = (yA[3] + yA[4]) / 2, KK = yA[6] - yA[0];
const legAxis = (y, side) => { const h = side > 0 ? hipL : hipR, k = side > 0 ? kneeL : kneeR, t = (h.y - y) / Math.max(1e-6, h.y - k.y); return [h.x + (k.x - h.x) * t, h.z + (k.z - h.z) * t]; };
const NB = 24;
const part = new Int8Array(S * S); // 0 off, 1 trunk, 2 left leg, 3 right leg
const ang = new Float32Array(S * S);
for (let i = 0; i < S * S; i++) {
  if (!onBody(i)) continue;
  const x = posAt[i * 3], y = posAt[i * 3 + 1], z = posAt[i * 3 + 2];
  if (y < hipY) {
    const side = Math.sign(x - P0.x) || 1, [ax, az] = legAxis(y, side);
    if (Math.hypot(x - ax, z - az) < 0.16 * KK) { part[i] = side > 0 ? 2 : 3; ang[i] = Math.atan2(z - az, x - ax); continue; }
  }
  part[i] = 1; ang[i] = Math.atan2(z - P0.z, x - P0.x);
}
const bin = (a) => Math.min(NB - 1, Math.floor(((a + Math.PI) / (2 * Math.PI)) * NB));
const profile = (pick, q) => {
  const bins = Array.from({ length: NB }, () => []);
  for (let i = 0; i < S * S; i++) if (pick(i)) bins[bin(ang[i])].push(posAt[i * 3 + 1]);
  let v = bins.map((b) => (b.length > 20 ? (b.sort((x, y) => x - y), b[Math.floor(q * (b.length - 1))]) : NaN));
  for (let r = 0; r < NB; r++) if (Number.isNaN(v[r])) { for (let d = 1; d < NB; d++) { const a = v[(r + d) % NB], b = v[(r - d + NB) % NB]; if (!Number.isNaN(a) || !Number.isNaN(b)) { v[r] = Number.isNaN(a) ? b : Number.isNaN(b) ? a : (a + b) / 2; break; } } }
  for (let it = 0; it < 4; it++) v = v.map((x, r) => (v[(r + NB - 1) % NB] + 2 * x + v[(r + 1) % NB]) / 4);
  return (a) => { const f = ((a + Math.PI) / (2 * Math.PI)) * NB - 0.5, r0 = ((Math.floor(f) % NB) + NB) % NB, t = f - Math.floor(f); return v[r0] * (1 - t) + v[(r0 + 1) % NB] * t; };
};
const waist = profile((i) => core[i] && part[i] === 1 && posAt[i * 3 + 1] < midTorso, 0.85);
const legH = [2, 3].map((pp) => {
  const ys = [];
  for (let i = 0; i < S * S; i++) if (part[i] === pp && posAt[i * 3 + 1] > kneeY && (core[i] || lum(i) < Lf * 0.85)) ys.push(posAt[i * 3 + 1]);
  ys.sort((a, b) => a - b);
  const [f0, f1] = MALE ? [0.2, 0.45] : [0.05, 0.25];
  const y = ys.length ? ys[Math.floor(0.1 * (ys.length - 1))] : hipY - f0 * (hipY - kneeY);
  return Math.min(hipY - f0 * (hipY - kneeY), Math.max(hipY - f1 * (hipY - kneeY), y));
});
const upperCloth = (i) => core[i] && part[i] === 1 && posAt[i * 3 + 1] >= midTorso;
let nUpper = 0; for (let i = 0; i < S * S; i++) if (upperCloth(i)) nUpper++;
const braLow = nUpper > 500 ? profile(upperCloth, 0.1) : null;
const garment = new Uint8Array(S * S);
for (let i = 0; i < S * S; i++) {
  if (!part[i]) continue;
  const y = posAt[i * 3 + 1];
  if (part[i] === 1 && y < waist(ang[i])) garment[i] = 1;
  else if (part[i] >= 2 && y > legH[part[i] - 2]) garment[i] = 1;
  else if (braLow && part[i] === 1) { const lo = braLow(ang[i]); if ((upperCloth(i) && y >= lo) || (bodyTex[i] && y >= lo && y <= lo + 0.035 * KK)) garment[i] = 1; }
}
// Blotches the bake left on the belly and thighs (much darker or lighter than the skin), outside the underwear.
const blotch = new Uint8Array(S * S);
for (let i = 0; i < S * S; i++) if (part[i] && !garment[i] && posAt[i * 3 + 1] > kneeY && posAt[i * 3 + 1] < yA[4] && Math.abs(lum(i) - Lf) > Lf * 0.15) blotch[i] = 1;
// The lower belly between the waistband and the middle of the torso, all of it: the bake left a dark line and a
// dark patch from the navel down (its colour and its false slopes); the skin's tone and fine detail instead.
for (let i = 0; i < S * S; i++) if (part[i] === 1 && !garment[i] && posAt[i * 3 + 1] < midTorso) blotch[i] = 1;
const need = new Uint8Array(S * S);
for (let i = 0; i < S * S; i++) need[i] = garment[i] || core[i] || halo[i] || blotch[i] ? 1 : 0;
// The cloth's colour: the median of the baked cloth's.
const clothRGB = (() => { const c = [[], [], []]; for (let i = 0; i < S * S; i++) if (core[i] && garment[i]) for (let k = 0; k < 3; k++) c[k].push(imA.data[i * 4 + k]); return c.map((a) => (a.sort((x, y) => x - y), a[a.length >> 1] ?? 110)); })();

// ── The MPFB skin for those texels, tone-matched on Anny's own skin further out (not the halo).
const take = new Float32Array(S * S * 3).fill(NaN);
let sA = [0, 0, 0], sM = [0, 0, 0], nR = 0;
for (let i = 0; i < S * S; i++) {
  if ((dc[i] > 70 && !need[i]) || !onBody(i)) continue;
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
const [out, changed, dist] = repaint(need, null);
// The everyday skin (the underwear on): skin wherever it isn't (the halo, the blotches, the ragged cloth past the
// clean edges), and the underwear in one flat matte grey within them.
const skinFix = new Uint8Array(S * S);
for (let i = 0; i < S * S; i++) skinFix[i] = need[i] && !garment[i] ? 1 : 0;
const [dressed, haloN] = repaint(skinFix, garment);
// (A lighter grey than the baked cloth's median, as the reference's reads: that one is in its shadow.)
// Its alpha 128 marks it as cloth for the skin shader (render/character.ts: not tinted with the skin); the rest 255.
for (let i = 0; i < S * S; i++) {
  dressed.data[i * 4 + 3] = garment[i] ? 128 : 255;
  out.data[i * 4 + 3] = 255;
  if (garment[i]) for (let k = 0; k < 3; k++) dressed.data[i * 4 + k] = Math.min(255, clothRGB[k] * 1.25);
}
// The legs below the underwear: the bake's broad blotches out (the reference's thighs baked patchy where its
// surface and Anny's parted), its fine detail kept: each texel scaled by how far the skin round it (24 texels)
// is from the skin's tone.
{
  const R = 24, w = new Float32Array(S * S), acc = new Float32Array(S * S * 3);
  for (let i = 0; i < S * S; i++) if (part[i] >= 2 && !garment[i]) { w[i] = 1; for (let k = 0; k < 3; k++) acc[i * 3 + k] = imA.data[i * 4 + k]; }
  const box = (src, ch) => {
    const t = new Float32Array(S * S * ch), o2 = new Float32Array(S * S * ch);
    for (let y = 0; y < S; y++) { const a = new Float64Array(ch); for (let x = -R; x < S; x++) { if (x + R < S) for (let k = 0; k < ch; k++) a[k] += src[(y * S + x + R) * ch + k]; if (x - R - 1 >= 0) for (let k = 0; k < ch; k++) a[k] -= src[(y * S + x - R - 1) * ch + k]; if (x >= 0) for (let k = 0; k < ch; k++) t[(y * S + x) * ch + k] = a[k]; } }
    for (let x = 0; x < S; x++) { const a = new Float64Array(ch); for (let y = -R; y < S; y++) { if (y + R < S) for (let k = 0; k < ch; k++) a[k] += t[((y + R) * S + x) * ch + k]; if (y - R - 1 >= 0) for (let k = 0; k < ch; k++) a[k] -= t[((y - R - 1) * S + x) * ch + k]; if (y >= 0) for (let k = 0; k < ch; k++) o2[(y * S + x) * ch + k] = a[k]; } }
    return o2;
  };
  const bw = box(w, 1), bc = box(acc, 3);
  // (The legs' own tone, their blotches left out: the belly's made the thighs paler than the knees.)
  const tone = (() => {
    const ls = []; for (let i = 0; i < S * S; i++) if (w[i]) ls.push(lum(i));
    ls.sort((a, b) => a - b); const Lm = ls[ls.length >> 1] ?? Lf;
    const m = [0, 0, 0]; let c = 0; for (let i = 0; i < S * S; i++) if (w[i] && Math.abs(lum(i) - Lm) < Lm * 0.08) { for (let k = 0; k < 3; k++) m[k] += imA.data[i * 4 + k]; c++; }
    return m.map((v) => v / Math.max(1, c));
  })();
  for (const im of [dressed, out])
    for (let i = 0; i < S * S; i++) {
      if (!w[i] || bw[i] < 20) continue;
      // (Scaled, not shifted: a dark red blotch comes back to the skin's hue; shifted, it went grey-green.)
      for (let k = 0; k < 3; k++) { const f = Math.min(1.4, Math.max(0.7, tone[k] / Math.max(1, bc[i * 3 + k] / bw[i]))); im.data[i * 4 + k] = Math.max(0, Math.min(255, im.data[i * 4 + k] * (1 + (f - 1) * 0.85))); }
    }
}
// Distance from the cloth (grown 3), feathered over 30: where the normal and roughness maps are made skin's.
const clothDist = (() => { const dd = new Float32Array(S * S).fill(99); let cur = grow(need.map((v, i) => (v && (garment[i] || core[i]) ? 1 : 0)), 3); for (let i = 0; i < S * S; i++) if (cur[i]) dd[i] = 0; for (let k = 1; k <= 30; k++) { const nx = cur.slice(); for (let y = 1; y < S - 1; y++) for (let x = 1; x < S - 1; x++) { const i = y * S + x; if (!cur[i] && (cur[i - 1] || cur[i + 1] || cur[i - S] || cur[i + S])) (nx[i] = 1), (dd[i] = k); } cur = nx; } return dd; })();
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
// The woman's nipples and areolae: her bake has the reference's sports bra over them. At each breast's apex (the
// skin furthest forward, left and right, between spine_02 and the neck), an areola (~1.9 cm) and its nipple
// (~0.5 cm), the skin's own colour darkened, soft-edged, on the nude map by distance on the surface (3D).
if (!MALE) {
  const apex = [1, -1].map((side) => {
    let best = -1, bz = -Infinity;
    for (let i = 0; i < VA.n; i++) {
      if (!VA.body[i]) continue;
      const x = VA.pos[i * 3], y = VA.pos[i * 3 + 1], z = VA.pos[i * 3 + 2], dx = (x - P0.x) * side;
      if (y < yA[4] || y > yA[6] || dx < 0.03 * KK || dx > 0.2 * KK) continue;
      if (z > bz) (bz = z), (best = i);
    }
    return best >= 0 ? new THREE.Vector3(VA.pos[best * 3], VA.pos[best * 3 + 1], VA.pos[best * 3 + 2]) : null;
  });
  const rA = 0.019 * KK, rN = 0.005 * KK, q = new THREE.Vector3();
  for (let i = 0; i < S * S; i++) {
    if (!onBody(i)) continue;
    q.set(posAt[i * 3], posAt[i * 3 + 1], posAt[i * 3 + 2]);
    for (const a of apex) {
      if (!a) continue;
      const d = q.distanceTo(a);
      if (d > rA * 1.15) continue;
      const ka = 1 - THREE.MathUtils.smoothstep(d, rA * 0.75, rA * 1.15), kn = 1 - THREE.MathUtils.smoothstep(d, rN * 0.7, rN * 1.2);
      const f = [1 - ka * 0.24 - kn * 0.1, 1 - ka * 0.38 - kn * 0.12, 1 - ka * 0.4 - kn * 0.12];
      for (let k = 0; k < 3; k++) out.data[i * 4 + k] = out.data[i * 4 + k] * f[k];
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
// The normal map: the bake carries the reference's cloth there (its edges, folds, and where its surface and Anny's
// parted, broad false slopes: the thighs' blotches, the dark ragged line under the bra in the game's light). Flat
// (smooth skin) over the legs to the knee, the underwear and 30 texels round it, and the blotches, feathered over
// 20; the chest and the belly above keep their relief.
const flatN = new Uint8Array(S * S);
// (Above the waistband only the halo below the middle of the torso, where the bake's slopes made a dark patch: the
// belly's relief above it is kept; flattened 30 texels up, the man's lost it.)
for (let i = 0; i < S * S; i++) if (part[i] >= 2 || garment[i] || blotch[i] || core[i] || (part[i] === 1 && (dc[i] <= 8 || (halo[i] && posAt[i * 3 + 1] < midTorso)))) flatN[i] = 1;
const flatD = (() => { const dd = new Float32Array(S * S).fill(99); let cur = flatN; for (let i = 0; i < S * S; i++) if (cur[i]) dd[i] = 0; for (let k = 1; k <= 20; k++) { const nx = cur.slice(); for (let y = 1; y < S - 1; y++) for (let x = 1; x < S - 1; x++) { const i = y * S + x; if (!cur[i] && (cur[i - 1] || cur[i + 1] || cur[i - S] || cur[i + S])) (nx[i] = 1), (dd[i] = k); } cur = nx; } return dd; })();
const flatNormal = (tex) => {
  const n = tex.image.width, im = pixels(tex, n), f = S / n;
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    let d = 99; for (let yy = 0; yy < f; yy++) for (let xx = 0; xx < f; xx++) d = Math.min(d, flatD[(y * f + yy) * S + x * f + xx]);
    if (d > 20) continue;
    const a = d === 0 ? 1 : 1 - d / 21, j = (y * n + x) * 4, t = [128, 128, 255];
    for (let k = 0; k < 3; k++) im.data[j + k] = im.data[j + k] * (1 - a) + t[k] * a;
  }
  return im;
};
const normalIm = A.material.normalMap ? flatNormal(A.material.normalMap) : null;
const normal = normalIm ? await b64(normalIm) : null;
// Roughness: off the underwear, wherever it is far from the skin's (the bake left the reference's cloth's on the
// thighs where its boxer legs were: glossy patches that mirrored the ground pale green), the skin's.
const skinRM = (() => {
  const t = A.material.roughnessMap; if (!t) return null;
  const n = t.image.width, im = pixels(t, n), f = S / n, v = [];
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) { const i = (y * f) * S + x * f; if (dc[i] >= 40 && dc[i] <= 70 && !cloth[i]) v.push(im.data[(y * n + x) * 4 + 1]); }
  v.sort((a, b) => a - b); return v[v.length >> 1];
})();
const fixRM = (im) => {
  const n = im.width, f = S / n;
  let c = 0;
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    const i = (y * f) * S + x * f, j = (y * n + x) * 4;
    if (!part[i] || garment[i] || Math.abs(im.data[j + 1] - skinRM) < 26) continue;
    im.data[j + 1] = skinRM; c++;
  }
  return c;
};
let rmFixed = 0;
const ormIm = A.material.roughnessMap ? variant(A.material.roughnessMap, null) : null;
if (ormIm && skinRM != null) rmFixed = fixRM(ormIm);
const orm = ormIm ? await b64(ormIm) : null;
const dressedRM = A.material.roughnessMap && skinRM != null ? (() => { const n = A.material.roughnessMap.image.width, im = pixels(A.material.roughnessMap, n); fixRM(im); return im; })() : null;
const dressedRm = dressedRM ? await b64(dressedRM) : null;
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
const norA = A.geometry.attributes.normal;
/**
 * MPFB pieces carried onto Anny: positions by the body map back (toA), welded (one vertex per position: smooth
 * normals across their uv seams), skin weights of the nearest Anny body vertex.
 *  - anatomy: one even skin tone (the uv of the body where it attaches; per vertex, the body's atlas round it made
 *    it patchy), and the man's at an adult's usual size (about 9 % of the knee-to-neck height, scaled about where it
 *    attaches; carried by the map it came out small);
 *  - underwear: at least 2.5 mm off the skin (the map brings it close, and it z-fought), the woman's split into its
 *    top and its briefs (they go under different garments).
 */
const carry = (m, kind) => {
  const j = m.skeleton.bones.findIndex((b) => b.name === 'pelvis'), jb = M.skeleton.bones.findIndex((b) => b.name === 'pelvis');
  const T = M.bindMatrix.clone().invert().multiply(M.skeleton.boneInverses[jb].clone().invert()).multiply(m.skeleton.boneInverses[j]).multiply(m.bindMatrix);
  const p = m.geometry.attributes.position, v = new THREE.Vector3();
  const weld = new Map(), remap = new Int32Array(p.count), P = [];
  for (let i = 0; i < p.count; i++) {
    v.fromBufferAttribute(p, i).applyMatrix4(T);
    const a = toA(v.x, v.y, v.z), key = a.map((x) => Math.round(x * 1e5)).join(',');
    let w = weld.get(key);
    if (w === undefined) weld.set(key, (w = P.length)), P.push(a);
    remap[i] = w;
  }
  let index = Array.from(m.geometry.index.array, (i) => remap[i]);
  if (kind === 'anatomy') {
    // One subdivision (each triangle into four at its edges' midpoints) and Taubin smoothing (no shrinking), the
    // open edge where it meets the body held: the MPFB pieces are a few hundred faceted triangles.
    const mid = new Map(), ni = [];
    const m2 = (a, b) => { const k = a < b ? a + '|' + b : b + '|' + a; let v = mid.get(k); if (v === undefined) { v = P.length; P.push([0, 1, 2].map((c) => (P[a][c] + P[b][c]) / 2)); mid.set(k, v); } return v; };
    for (let t = 0; t < index.length; t += 3) { const [a, b, c] = [index[t], index[t + 1], index[t + 2]], ab = m2(a, b), bc = m2(b, c), ca = m2(c, a); ni.push(a, ab, ca, ab, b, bc, ca, bc, c, ab, bc, ca); }
    index = ni;
    const nb = Array.from({ length: P.length }, () => new Set()), edges = new Map();
    for (let t = 0; t < index.length; t += 3) for (let e = 0; e < 3; e++) { const a = index[t + e], b = index[t + (e + 1) % 3]; nb[a].add(b); nb[b].add(a); const k = a < b ? a + '|' + b : b + '|' + a; edges.set(k, (edges.get(k) ?? 0) + 1); }
    const fixed = new Uint8Array(P.length);
    for (const [k, n] of edges) if (n === 1) for (const v of k.split('|')) fixed[+v] = 1;
    for (let it = 0; it < 20; it++) {
      const f = it % 2 ? -0.53 : 0.5, next = P.map((p) => p.slice());
      for (let i = 0; i < P.length; i++) { if (fixed[i] || !nb[i].size) continue; const c = [0, 0, 0]; for (const j of nb[i]) for (let k = 0; k < 3; k++) c[k] += P[j][k] / nb[i].size; for (let k = 0; k < 3; k++) next[i][k] = P[i][k] + f * (c[k] - P[i][k]); }
      for (let i = 0; i < P.length; i++) P[i] = next[i];
    }
  }
  const near = P.map((a) => nearA(a[0], a[1], a[2]));
  const off = (a, n) => (a[0] - VA.pos[n * 3]) * norA.getX(n) + (a[1] - VA.pos[n * 3 + 1]) * norA.getY(n) + (a[2] - VA.pos[n * 3 + 2]) * norA.getZ(n);
  let scaled = 1;
  if (kind === 'anatomy') {
    // Where it attaches: its vertices nearest the skin (the closest tenth).
    const d = P.map((a, i) => Math.hypot(a[0] - VA.pos[near[i] * 3], a[1] - VA.pos[near[i] * 3 + 1], a[2] - VA.pos[near[i] * 3 + 2]));
    const order = d.map((x, i) => [x, i]).sort((x, y) => x[0] - y[0]).slice(0, Math.max(3, Math.ceil(P.length / 10)));
    const base = [0, 1, 2].map((k) => order.reduce((s2, [, i]) => s2 + P[i][k], 0) / order.length);
    const len = Math.max(...P.map((a) => Math.hypot(a[0] - base[0], a[1] - base[1], a[2] - base[2])));
    if (MALE) {
      scaled = Math.min(1.6, Math.max(1, (0.09 * KK) / len));
      for (const a of P) for (let k = 0; k < 3; k++) a[k] = base[k] + (a[k] - base[k]) * scaled;
    }
    const nb = nearA(base[0], base[1], base[2]);
    const w = new THREE.Vector3(uvA.getX(nb), uvA.getY(nb), 1).applyMatrix3(uvMatA);
    var uvAll = [w.x, w.y];
    // One set of weights for the whole piece, the skin's where it attaches: per vertex (the nearest skin) its tip
    // took the thigh's, and a strip of it stretched out to the leg as it moved.
    for (let i = 0; i < near.length; i++) near[i] = nb;
  } else {
    const gap = 0.0025 * KK;
    for (let i = 0; i < P.length; i++) {
      const o = off(P[i], near[i]);
      if (o < gap) for (let k = 0; k < 3; k++) P[i][k] += [norA.getX(near[i]), norA.getY(near[i]), norA.getZ(near[i])][k] * (gap - o);
    }
  }
  const out = { name: m.name, pos: P.flat().map((x) => +x.toFixed(4)), bones: [], weights: [], scaled: +scaled.toFixed(2) };
  if (uvAll) out.uv = P.flatMap(() => uvAll.map((x) => +x.toFixed(5)));
  // (Bones as a table of names and indices into it.)
  const table = [];
  for (const n of near) for (let c = 0; c < 4; c++) { const nm = A.skeleton.bones[siA.getComponent(n, c)].name; let t = table.indexOf(nm); if (t < 0) (t = table.length), table.push(nm); out.bones.push(t); out.weights.push(+swA.getComponent(n, c).toFixed(3)); }
  out.names = table;
  if (kind === 'anatomy') return [{ ...out, index }];
  // Underwear: by each triangle's height, the top (above the waist, between spine_01 and spine_02) and the briefs.
  const cut = (yA[3] + yA[4]) / 2, top = [], pants = [];
  for (let t = 0; t < index.length; t += 3) (P[index[t]][1] + P[index[t + 1]][1] + P[index[t + 2]][1]) / 3 > cut ? top.push(index[t], index[t + 1], index[t + 2]) : pants.push(index[t], index[t + 1], index[t + 2]);
  return [...(top.length ? [{ ...out, covers: 'top', index: top }] : []), ...(pants.length ? [{ ...out, covers: 'pants', index: pants }] : [])];
};
const pieces = anat.flatMap((m) => carry(m, 'anatomy'));
// The underwear: a shell over Anny's own skin where the reference wears it (the rules above: the waistband round
// the trunk, the leg openings, the bra's lower edge and its baked top), 4 mm out along the skin's normals, each
// vertex with its body vertex's own weights (it moves exactly as the skin under it). The MPFB pieces (loose boxer
// shorts, string briefs) were nothing like the reference's sports set.
const underwear = (() => {
  const vPart = (x, y, z) => {
    if (y < hipY) { const side = Math.sign(x - P0.x) || 1, [ax, az] = legAxis(y, side); if (Math.hypot(x - ax, z - az) < 0.16 * KK) return [side > 0 ? 2 : 3, Math.atan2(z - az, x - ax)]; }
    return [1, Math.atan2(z - P0.z, x - P0.x)];
  };
  const clothAt = (i) => { const [px, py] = uvPx(i); const j = Math.min(S - 1, Math.max(0, Math.floor(py))) * S + Math.min(S - 1, Math.max(0, Math.floor(px))); return core[j]; };
  // Signed distance-like fields per vertex, inside > 0: the briefs by the waistband and the leg openings, the bra by
  // its lower edge and its baked top (a blurred cloth mask, so the cut is smooth). Triangles are clipped along them:
  // straight edges, not the triangles' staircase.
  const soft = (() => { const R = 4, o = new Float32Array(S * S); const t = new Float32Array(S * S);
    for (let y = 0; y < S; y++) { let a = 0; for (let x = -R; x < S; x++) { if (x + R < S) a += core[y * S + x + R]; if (x - R - 1 >= 0) a -= core[y * S + x - R - 1]; if (x >= 0) t[y * S + x] = a; } }
    for (let x = 0; x < S; x++) { let a = 0; for (let y = -R; y < S; y++) { if (y + R < S) a += t[(y + R) * S + x]; if (y - R - 1 >= 0) a -= t[(y - R - 1) * S + x]; if (y >= 0) o[y * S + x] = a / ((2 * R + 1) ** 2); } }
    return o; })();
  const softAt = (i) => { const [px, py] = uvPx(i); const x = Math.min(S - 2, Math.max(0, px - 0.5)), y = Math.min(S - 2, Math.max(0, py - 0.5)), x0 = Math.floor(x), y0 = Math.floor(y), tx = x - x0, ty = y - y0; return (soft[y0 * S + x0] * (1 - tx) + soft[y0 * S + x0 + 1] * tx) * (1 - ty) + (soft[(y0 + 1) * S + x0] * (1 - tx) + soft[(y0 + 1) * S + x0 + 1] * tx) * ty; };
  const field = [new Float32Array(VA.n).fill(-1), new Float32Array(VA.n).fill(-1)]; // [briefs, bra]
  for (let i = 0; i < VA.n; i++) {
    if (!VA.body[i]) continue;
    const x = VA.pos[i * 3], y = VA.pos[i * 3 + 1], z = VA.pos[i * 3 + 2];
    const [pp, a] = vPart(x, y, z);
    field[0][i] = pp === 1 ? waist(a) - y : Math.min(y - legH[pp - 2], y - kneeY);
    if (braLow && pp === 1 && y >= midTorso - 0.05 * KK) { const lo = braLow(a); field[1][i] = Math.min(y - lo, (y <= lo + 0.035 * KK ? 1 : softAt(i) - 0.5) * 0.05 * KK); }
  }
  const gap = 0.004 * KK;
  const make = (k, covers) => {
    const f = field[k], pos = [], idx = [], bones = [], weights = [], names = [];
    const nameIdx = (nm) => { let t = names.indexOf(nm); if (t < 0) (t = names.length), names.push(nm); return t; };
    const cache = new Map();
    /** A vertex at t along body vertex a → b (t 0: a itself): position off the skin, blended weights. */
    const vert = (a, b, t) => {
      const key = t === 0 ? `${a}` : a < b ? `${a}|${b}|${t.toFixed(4)}` : `${b}|${a}|${(1 - t).toFixed(4)}`;
      let v = cache.get(key);
      if (v !== undefined) return v;
      cache.set(key, (v = cache.size));
      for (let c = 0; c < 3; c++) {
        const pa = VA.pos[a * 3 + c] + [norA.getX(a), norA.getY(a), norA.getZ(a)][c] * gap, pb = VA.pos[b * 3 + c] + [norA.getX(b), norA.getY(b), norA.getZ(b)][c] * gap;
        pos.push(+(pa + (pb - pa) * t).toFixed(4));
      }
      const w = new Map();
      for (const [i, s2] of [[a, 1 - t], [b, t]]) for (let c = 0; c < 4; c++) { const nm = A.skeleton.bones[siA.getComponent(i, c)].name; w.set(nm, (w.get(nm) ?? 0) + swA.getComponent(i, c) * s2); }
      const top = [...w].sort((p, q) => q[1] - p[1]).slice(0, 4), sum = top.reduce((s3, e) => s3 + e[1], 0) || 1;
      for (let c = 0; c < 4; c++) { bones.push(top[c] ? nameIdx(top[c][0]) : 0); weights.push(top[c] ? +(top[c][1] / sum).toFixed(3) : 0); }
      return v;
    };
    for (let t = 0; t < idxA.length; t += 3) {
      const tri = [idxA[t], idxA[t + 1], idxA[t + 2]], fv = tri.map((i) => f[i]);
      if (fv.every((x) => x < 0)) continue;
      if (fv.every((x) => x >= 0)) { idx.push(...tri.map((i) => vert(i, i, 0))); continue; }
      // Clip to f >= 0: the inside corners and the crossings on the edges, in order, as a fan.
      const poly = [];
      for (let e = 0; e < 3; e++) {
        const a = tri[e], b = tri[(e + 1) % 3], fa = fv[e], fb = fv[(e + 1) % 3];
        if (fa >= 0) poly.push(vert(a, a, 0));
        if ((fa >= 0) !== (fb >= 0)) poly.push(vert(a, b, fa / (fa - fb)));
      }
      for (let q = 1; q + 1 < poly.length; q++) idx.push(poly[0], poly[q], poly[q + 1]);
    }
    return idx.length ? [{ name: covers, covers, pos, names, bones, weights, index: idx }] : [];
  };
  return [...make(1, 'top'), ...make(0, 'pants')];
})();
let left = 0, noPos = 0, noUv = 0;
for (let i = 0; i < S * S; i++) {
  if (!cloth[i]) continue;
  const r = out.data[i * 4], g = out.data[i * 4 + 1], bl = out.data[i * 4 + 2], mx = Math.max(r, g, bl), mn = Math.min(r, g, bl);
  if (mx > 40 && (mx - mn) / mx < 0.16) { left++; if (!onBody(i)) noPos++; else if (Number.isNaN(take[i * 3])) noUv++; }
}
window.__out = { left, noPos, noUv, haloN, skinRM, rmFixed, dressedRm, dressedN: normal, Lf: Math.round(Lf), dressed: dressedPng, png: colour, normal, orm, size: S, changed, ratio: ratio.map((r) => +r.toFixed(3)), pieces, underwear, verts: pieces.map((p) => p.pos.length / 3), scaled: pieces.map((p) => p.scaled), underVerts: underwear.map((p) => `${p.covers}:${p.index.length / 3}`) };
