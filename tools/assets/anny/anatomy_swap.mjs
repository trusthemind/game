// The nude bodies made from the default ones (owner, 2026-11-30: "the first bodies are the best"): the reference body
// (refs/ai via Tripo, the default body, its underwear painted and modelled on) with its underwear taken off, by a
// downloaded nude model's anatomy (tools/assets/sketchfab.mjs, CC BY):
//  - the underwear (its grey texels, by the vertices' colour) is the region; within it the reference's surface is
//    drawn onto the nude model's (placed on it by a similarity fitted to the region's surroundings, iterated closest
//    points), and its colour map takes the model's skin there (texel by texel, toned to the reference's skin);
//  - a man's penis and scrotum (the model's, standing off the pelvis) are added as a piece of their own, their texels
//    on a tile under the map; the boxers' bulge under them is drawn onto the model's pelvis without them.
// The face, the body's shape outside the underwear and the skin are the reference's. The result is a handoff for
// ref_body.mjs --nude (with the reference's own OpenSculptBoy export).
//
//   node tools/assets/anny/anatomy_swap.mjs <reference handoff dir> <nude model handoff dir> <out handoff dir> <m|f>
import fs from 'node:fs';
import path from 'node:path';
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import sharp from 'sharp';

const [refDir, nudeDir, outDir, sex] = process.argv.slice(2);
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS);
const load = async (dir) => {
  const doc = await io.read(path.join(dir, 'replica.glb'));
  const p = doc.getRoot().listMeshes()[0].listPrimitives()[0];
  const tex = p.getMaterial().getBaseColorTexture();
  const img = await sharp(Buffer.from(tex.getImage())).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const app = JSON.parse(fs.readFileSync(path.join(dir, 'appearance.json'), 'utf8'));
  return { doc, p, tex, img, app, pos: Float32Array.from(p.getAttribute('POSITION').getArray()), uv: Float32Array.from(p.getAttribute('TEXCOORD_0').getArray()), ix: Uint32Array.from(p.getIndices().getArray()) };
};
const R = await load(refDir), N = await load(nudeDir);
const RW = R.img.info.width, RH = R.img.info.height, NW = N.img.info.width, NH = N.img.info.height;
const nR = R.pos.length / 3, nN = N.pos.length / 3;
const ss = (e0, e1, x) => { const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0))); return t * t * (3 - 2 * t); };
const texel = (img, W, H, u, v) => {
  const x = (u - Math.floor(u)) * W - 0.5, y = (v - Math.floor(v)) * H - 0.5, x0 = Math.max(0, Math.min(W - 1, Math.floor(x))), y0 = Math.max(0, Math.min(H - 1, Math.floor(y)));
  const x1 = Math.min(W - 1, x0 + 1), y1 = Math.min(H - 1, y0 + 1), fx = Math.min(1, Math.max(0, x - x0)), fy = Math.min(1, Math.max(0, y - y0));
  return [0, 1, 2].map((k) => img[(y0 * W + x0) * 3 + k] * (1 - fx) * (1 - fy) + img[(y0 * W + x1) * 3 + k] * fx * (1 - fy) + img[(y1 * W + x0) * 3 + k] * (1 - fx) * fy + img[(y1 * W + x1) * 3 + k] * fx * fy);
};
const grey = (c) => { const mx = Math.max(...c), mn = Math.min(...c); return mx > 50 && (mx - mn) / mx < 0.13; };

// 1. The underwear: the reference's vertices whose colour is the fabric's grey, grown three rings (its ragged hem),
// then a weight fading over four more (the region's edge blends).
const adj = Array.from({ length: nR }, () => new Set());
for (let t = 0; t < R.ix.length; t += 3) for (let e = 0; e < 3; e++) { const a = R.ix[t + e], b = R.ix[t + (e + 1) % 3]; adj[a].add(b); adj[b].add(a); }
// (Split vertices at the uv seams share a position: one mask for them.)
const posKey = (P, i) => [0, 1, 2].map((a) => Math.round(P[i * 3 + a] * 1e5)).join(',');
const same = new Map();
for (let i = 0; i < nR; i++) { const k = posKey(R.pos, i); (same.get(k) ?? same.set(k, []).get(k)).push(i); }
for (const g of same.values()) for (const i of g) for (const j of g) if (i !== j) for (const n of adj[j]) adj[i].add(n);
let cloth = new Uint8Array(nR);
for (let i = 0; i < nR; i++) cloth[i] = grey(texel(R.img.data, RW, RH, R.uv[i * 2], R.uv[i * 2 + 1])) ? 1 : 0;
// (Lone grey vertices elsewhere, the hair or a shadow, aren't underwear: only those with mostly grey neighbours.)
cloth = cloth.map((c, i) => (c && [...adj[i]].filter((j) => cloth[j]).length >= adj[i].size * 0.5 ? 1 : 0));
const W = new Float32Array(nR);
for (let i = 0; i < nR; i++) W[i] = cloth[i];
for (let ring = 0; ring < 7; ring++) {
  const next = Float32Array.from(W);
  for (let i = 0; i < nR; i++) if (W[i] < 1) { let m = 0; for (const j of adj[i]) m = Math.max(m, W[j]); next[i] = Math.max(W[i], ring < 3 ? (m >= 1 ? 1 : W[i]) : m * 0.6); }
  W.set(next);
}
let ys = [];
for (let i = 0; i < nR; i++) if (cloth[i]) ys.push(R.pos[i * 3 + 1]);
ys.sort((a, b) => a - b);
console.log(`underwear: ${ys.length} vertices, from ${ys[0]?.toFixed(2)} to ${ys.at(-1)?.toFixed(2)} m`);

// 2. The nude model placed on the reference: a similarity (its scale held within 3%), by iterated closest points between
// the reference's skin round the underwear (the trunk and thighs, not the underwear itself) and the model.
const G = 0.02;
function grid(P, tris) {
  const g = new Map();
  for (let t = 0; t < tris.length; t += 3) {
    const v = [0, 1, 2].map((k) => tris[t + k] * 3), lo = [0, 1, 2].map((a) => Math.min(...v.map((o) => P[o + a]))), hi = [0, 1, 2].map((a) => Math.max(...v.map((o) => P[o + a])));
    for (let x = Math.floor(lo[0] / G); x <= Math.floor(hi[0] / G); x++) for (let y = Math.floor(lo[1] / G); y <= Math.floor(hi[1] / G); y++) for (let z = Math.floor(lo[2] / G); z <= Math.floor(hi[2] / G); z++) { const k = `${x},${y},${z}`; (g.get(k) ?? g.set(k, []).get(k)).push(t); }
  }
  return g;
}
function closestTri(p, a, b, c) {
  const ab = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], ac = [c[0] - a[0], c[1] - a[1], c[2] - a[2]], ap = [p[0] - a[0], p[1] - a[1], p[2] - a[2]];
  const dot = (u, v) => u[0] * v[0] + u[1] * v[1] + u[2] * v[2];
  const d1 = dot(ab, ap), d2 = dot(ac, ap);
  if (d1 <= 0 && d2 <= 0) return [1, 0, 0];
  const bp = [p[0] - b[0], p[1] - b[1], p[2] - b[2]], d3 = dot(ab, bp), d4 = dot(ac, bp);
  if (d3 >= 0 && d4 <= d3) return [0, 1, 0];
  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) { const v = d1 / (d1 - d3); return [1 - v, v, 0]; }
  const cp = [p[0] - c[0], p[1] - c[1], p[2] - c[2]], d5 = dot(ab, cp), d6 = dot(ac, cp);
  if (d6 >= 0 && d5 <= d6) return [0, 0, 1];
  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) { const w = d2 / (d2 - d6); return [1 - w, 0, w]; }
  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) { const w = (d4 - d3) / (d4 - d3 + (d5 - d6)); return [0, 1 - w, w]; }
  const den = 1 / (va + vb + vc), v = vb * den, w = vc * den;
  return [1 - v - w, v, w];
}
function closest(P, tris, g, p, maxR = 6) {
  let best = null, bd = Infinity;
  const cx = Math.floor(p[0] / G), cy = Math.floor(p[1] / G), cz = Math.floor(p[2] / G);
  for (let r = 0; r <= maxR && (best === null || bd > ((r - 1) * G) ** 2); r++)
    for (let x = cx - r; x <= cx + r; x++) for (let y = cy - r; y <= cy + r; y++) for (let z = cz - r; z <= cz + r; z++) {
      if (Math.max(Math.abs(x - cx), Math.abs(y - cy), Math.abs(z - cz)) !== r) continue;
      for (const t of g.get(`${x},${y},${z}`) ?? []) {
        const V = (k) => { const o = tris[t + k] * 3; return [P[o], P[o + 1], P[o + 2]]; }, a = V(0), b = V(1), c = V(2), w = closestTri(p, a, b, c);
        const q = [0, 1, 2].map((k) => w[0] * a[k] + w[1] * b[k] + w[2] * c[k]), d = (q[0] - p[0]) ** 2 + (q[1] - p[1]) ** 2 + (q[2] - p[2]) ** 2;
        if (d < bd) (bd = d), (best = { t, w, q });
      }
    }
  return best && { ...best, d: Math.sqrt(bd) };
}
// (The region round the underwear on the reference: its skin within 12 cm of it, above the knees, the arms apart.)
const yLo = ys[0] - 0.12, yHi = ys.at(-1) + 0.12;
const xs = [];
for (let i = 0; i < nR; i++) if (cloth[i]) xs.push(Math.abs(R.pos[i * 3]));
xs.sort((a, b) => a - b);
const xMax = xs[Math.floor(xs.length * 0.98)] + 0.04;
const tgt = [];
for (let i = 0; i < nR; i += 2) { const y = R.pos[i * 3 + 1]; if (y > yLo && y < yHi && Math.abs(R.pos[i * 3]) < xMax && !W[i]) tgt.push(i); }
let NP = Float32Array.from(N.pos);
const total = { s: 1 };
// Umeyama on pairs.
function similarity(P, Q) {
  const n = P.length, mp = [0, 1, 2].map((a) => P.reduce((s, p) => s + p[a], 0) / n), mq = [0, 1, 2].map((a) => Q.reduce((s, p) => s + p[a], 0) / n);
  const C = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  let vp = 0;
  for (let i = 0; i < n; i++) for (let a = 0; a < 3; a++) { vp += (P[i][a] - mp[a]) ** 2; for (let b = 0; b < 3; b++) C[a][b] += (Q[i][a] - mq[a]) * (P[i][b] - mp[b]); }
  let Rm = C.map((r) => r.slice());
  const inv = (M) => { const [a, b, c] = M, d = a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0]) + a[2] * (b[0] * c[1] - b[1] * c[0]); return [[(b[1] * c[2] - b[2] * c[1]) / d, (a[2] * c[1] - a[1] * c[2]) / d, (a[1] * b[2] - a[2] * b[1]) / d], [(b[2] * c[0] - b[0] * c[2]) / d, (a[0] * c[2] - a[2] * c[0]) / d, (a[2] * b[0] - a[0] * b[2]) / d], [(b[0] * c[1] - b[1] * c[0]) / d, (a[1] * c[0] - a[0] * c[1]) / d, (a[0] * b[1] - a[1] * b[0]) / d]]; };
  for (let it = 0; it < 30; it++) { const I = inv(Rm); Rm = Rm.map((r, i) => r.map((v, j) => (v + I[j][i]) / 2)); }
  let tr = 0;
  for (let a = 0; a < 3; a++) for (let b = 0; b < 3; b++) tr += Rm[a][b] * C[a][b];
  // (Scale held within 3%: both are at their heights already, and free, the fit shrank or swelled the model.)
  const s = Math.min(1.03 / total.s, Math.max(0.97 / total.s, tr / vp)), t = [0, 1, 2].map((a) => mq[a] - s * (Rm[a][0] * mp[0] + Rm[a][1] * mp[1] + Rm[a][2] * mp[2]));
  return { s, Rm, t, f: (p) => [0, 1, 2].map((a) => s * (Rm[a][0] * p[0] + Rm[a][1] * p[1] + Rm[a][2] * p[2]) + t[a]) };
}
// The model's body alone: its largest connected piece (by position), not its hair (Gloria's long locks lie over
// her breasts and shoulders: dark streaks and a blond shoulder once drawn onto ours).
{
  const key = (i) => [0, 1, 2].map((a) => Math.round(N.pos[i * 3 + a] * 1e5)).join(','), id = new Map(), par = [];
  const node = (i) => { const k = key(i); if (!id.has(k)) { id.set(k, par.length); par.push(par.length); } return id.get(k); };
  const find = (a) => { while (par[a] !== a) { par[a] = par[par[a]]; a = par[a]; } return a; };
  for (let t = 0; t < N.ix.length; t += 3) { const a = find(node(N.ix[t])); for (const v of [N.ix[t + 1], N.ix[t + 2]]) { const b = find(node(v)); if (a !== b) par[b] = a; } }
  const size = new Map();
  for (let t = 0; t < N.ix.length; t += 3) { const r = find(node(N.ix[t])); size.set(r, (size.get(r) ?? 0) + 1); }
  const big = [...size.entries()].sort((a, b) => b[1] - a[1])[0][0], keep = [];
  for (let t = 0; t < N.ix.length; t += 3) if (find(node(N.ix[t])) === big) keep.push(N.ix[t], N.ix[t + 1], N.ix[t + 2]);
  console.log(`model: its body ${keep.length / 3} of ${N.ix.length / 3} triangles (${size.size} pieces; the rest, its hair and such, left out)`);
  // (Hair in one mesh with the body, as Gloria's: by its colour, measured on her: blue over red ~0.5 in the hair,
  // ~0.7-0.76 on the skin; green over red is the same in both.)
  // (Only over the bust's middle: her hair falls no lower; under it, the shaded skin reads as hair.)
  const hairY = (() => { let lo = Infinity, hi = -Infinity; for (let i = 0; i < nN; i++) { lo = Math.min(lo, N.pos[i * 3 + 1]); hi = Math.max(hi, N.pos[i * 3 + 1]); } return lo + (hi - lo) * 0.72; })();
  const hairy = (t) => { const c = [0, 1, 2].map((k) => keep[t + k]); let h = 0; for (const i of c) { const col = texel(N.img.data, NW, NH, N.uv[i * 2], N.uv[i * 2 + 1]); if (col[2] / Math.max(1, col[0]) < 0.55 && N.pos[i * 3 + 1] > hairY) h++; } return h >= 2; };
  const body = [];
  let hair = 0;
  for (let t = 0; t < keep.length; t += 3) { if (hairy(t)) { hair++; continue; } body.push(keep[t], keep[t + 1], keep[t + 2]); }
  console.log(`model: ${hair} triangles of hair left out by colour`);
  // (Not out of the mesh: the fit uses all of it, hair and all (left out, the shaded skin went with it and the fit
  // slipped 9 mm); only what is drawn and coloured from leaves it out.)
  N.hairFree = new Set();
  for (let t = 0; t < body.length; t += 3) N.hairFree.add(body[t] + '_' + body[t + 1] + '_' + body[t + 2]);
  N.ix = Uint32Array.from(keep);
}
// The model's triangles in the region (its arms apart: in a T pose they cross the trunk's level).
const nTris = [];
for (let t = 0; t < N.ix.length; t += 3) if ([0, 1, 2].every((k) => { const o = N.ix[t + k] * 3; return N.pos[o + 1] > yLo - 0.1 && N.pos[o + 1] < yHi + 0.1 && Math.abs(N.pos[o]) < xMax + 0.08; })) nTris.push(N.ix[t], N.ix[t + 1], N.ix[t + 2]);
for (let it = 0; it < 12; it++) {
  const g = grid(NP, nTris), P = [], Q = [];
  const ds = [];
  for (const i of tgt) { const p = [R.pos[i * 3], R.pos[i * 3 + 1], R.pos[i * 3 + 2]], c = closest(NP, nTris, g, p, 4); if (c) ds.push([c.d, c.q, p]); }
  ds.sort((a, b) => a[0] - b[0]);
  // (The closest 80%: the two bodies' own differences aside.)
  for (const [, q, p] of ds.slice(0, Math.floor(ds.length * 0.8))) (P.push(q), Q.push(p));
  const sm = similarity(P, Q);
  for (let i = 0; i < nN; i++) NP.set(sm.f([NP[i * 3], NP[i * 3 + 1], NP[i * 3 + 2]]), i * 3);
  total.s *= sm.s;
  if (it === 11) console.log(`placed: scale ${total.s.toFixed(3)}, the region's skin off the model by ${(ds[ds.length >> 1][0] * 1000).toFixed(1)} mm median`);
}

// 3. A man's penis and scrotum on the model: in front of the crotch, standing off the pelvis. The model's surface
// for the rest is without them (the boxers' bulge is drawn onto the pelvis under them).
// (The pants: the underwear's vertices under its widest gap in height, a woman's bra above it.)
const hipY = (() => {
  let gi = ys.length - 1, gap = 0;
  for (let k = 1; k < ys.length; k++) if (ys[k] - ys[k - 1] > gap) (gap = ys[k] - ys[k - 1]), (gi = k);
  const pants = gap > 0.05 ? ys.slice(0, gi) : ys;
  return pants[Math.floor(pants.length * 0.85)];
})();
// A woman's nipples on the placed model: on each side the breast's most forward point.
const nipples = [];
if (sex === 'f') {
  for (const side of [-1, 1]) {
    let best = -1, bz = -Infinity;
    for (let i = 0; i < nN; i++) { const x = NP[i * 3] * side, y = NP[i * 3 + 1], z = NP[i * 3 + 2]; if (x > 0.03 && x < 0.16 && y > hipY + 0.12 && y < hipY + 0.42 && z > bz) (bz = z), (best = i); }
    if (best >= 0) nipples.push([NP[best * 3], NP[best * 3 + 1], NP[best * 3 + 2]]);
  }
  console.log(`nipples: ${nipples.map((p) => p.map((v) => v.toFixed(3)).join(',')).join(' / ')}`);
}
const nearNipple = (p, r) => nipples.some((q) => Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]) < r);
const isGenital = (P, i) => { const x = P[i * 3], y = P[i * 3 + 1], z = P[i * 3 + 2]; return Math.abs(x) < 0.06 && y < hipY - 0.03 && y > hipY - 0.32 && z > 0.02; };
let gTris = [], baseTris = nTris;
if (sex === 'm') {
  // (The pelvis's front without them: its surface under the penis, by the triangles' depth: the penis stands out.)
  const zFront = (() => { const zs = []; for (let i = 0; i < nN; i++) { const y = NP[i * 3 + 1]; if (Math.abs(NP[i * 3]) > 0.07 && Math.abs(NP[i * 3]) < 0.1 && y < hipY - 0.03 && y > hipY - 0.12) zs.push(NP[i * 3 + 2]); } zs.sort((a, b) => a - b); return zs[Math.floor(zs.length * 0.9)] ?? 0.08; })();
  baseTris = [];
  for (let t = 0; t < nTris.length; t += 3) {
    const v = [nTris[t], nTris[t + 1], nTris[t + 2]];
    if (v.every((i) => isGenital(NP, i) && NP[i * 3 + 2] > zFront - 0.01)) gTris.push(...v);
    else baseTris.push(...v);
  }
  console.log(`genitals: ${gTris.length / 3} triangles of the model's penis and scrotum (in front of ${(zFront * 100).toFixed(1)} cm)`);
}
{
  const b2 = [];
  for (let t = 0; t < baseTris.length; t += 3) if (N.hairFree.has(baseTris[t] + '_' + baseTris[t + 1] + '_' + baseTris[t + 2])) b2.push(baseTris[t], baseTris[t + 1], baseTris[t + 2]);
  baseTris = b2;
}
const gBase = grid(NP, baseTris), gAll = grid(NP, nTris);

// (The reference's vertex normals, smooth, one per position.)
const RN = new Float32Array(R.pos.length);
for (let t = 0; t < R.ix.length; t += 3) {
  const [a, b, c] = [R.ix[t] * 3, R.ix[t + 1] * 3, R.ix[t + 2] * 3], P = R.pos;
  const u = [P[b] - P[a], P[b + 1] - P[a + 1], P[b + 2] - P[a + 2]], v = [P[c] - P[a], P[c + 1] - P[a + 1], P[c + 2] - P[a + 2]];
  const f = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
  for (const o of [a, b, c]) for (let k = 0; k < 3; k++) RN[o + k] += f[k];
}
for (const g of same.values()) { const sum = [0, 1, 2].map((k) => g.reduce((s2, i) => s2 + RN[i * 3 + k], 0)); for (const i of g) RN.set(sum, i * 3); }
const rN = (i) => { const n = [RN[i * 3], RN[i * 3 + 1], RN[i * 3 + 2]], l = Math.hypot(...n) || 1; return n.map((v) => v / l); };
// 4. The reference's underwear drawn onto the model's surface (by W, its edge blending).
// (Owner: stay with the reference. Its own shape, the fabric's thickness taken off (inward only); the model's shape
// all the way only with FULL=1.)
const FULL = process.env.FULL === '1', BREAST = Number(process.env.BREAST ?? 0.5), DETAIL = Number(process.env.DETAIL ?? 0.1), PORES = Number(process.env.PORES ?? 1), CLEFT = process.env.CLEFT === '1';
const OUT = Float32Array.from(R.pos);
let drawn = 0, cleft = 0;
// (A ray from 1 cm out along -n, the model's surface it first meets (Moller-Trumbore over its skin).)
const rayIn = (p, n) => {
  const o = p.map((v, k) => v + n[k] * 0.01), dir = n.map((v) => -v);
  let best = null;
  for (let t = 0; t < baseTris.length; t += 3) {
    const a = baseTris[t] * 3, b = baseTris[t + 1] * 3, c2 = baseTris[t + 2] * 3;
    if (Math.abs(NP[a] - p[0]) > 0.12 || Math.abs(NP[a + 1] - p[1]) > 0.12) continue;
    const e1 = [NP[b] - NP[a], NP[b + 1] - NP[a + 1], NP[b + 2] - NP[a + 2]], e2 = [NP[c2] - NP[a], NP[c2 + 1] - NP[a + 1], NP[c2 + 2] - NP[a + 2]];
    const pv = [dir[1] * e2[2] - dir[2] * e2[1], dir[2] * e2[0] - dir[0] * e2[2], dir[0] * e2[1] - dir[1] * e2[0]];
    const det = e1[0] * pv[0] + e1[1] * pv[1] + e1[2] * pv[2];
    if (Math.abs(det) < 1e-12) continue;
    const tv = [o[0] - NP[a], o[1] - NP[a + 1], o[2] - NP[a + 2]], u = (tv[0] * pv[0] + tv[1] * pv[1] + tv[2] * pv[2]) / det;
    if (u < 0 || u > 1) continue;
    const qv = [tv[1] * e1[2] - tv[2] * e1[1], tv[2] * e1[0] - tv[0] * e1[2], tv[0] * e1[1] - tv[1] * e1[0]], v = (dir[0] * qv[0] + dir[1] * qv[1] + dir[2] * qv[2]) / det;
    if (v < 0 || u + v > 1) continue;
    const d = (e2[0] * qv[0] + e2[1] * qv[1] + e2[2] * qv[2]) / det;
    if (d > 0 && (!best || d < best.d)) best = { d, q: o.map((x, k) => x + dir[k] * d) };
  }
  return best && { t: best.d - 0.01, q: best.q };
};
for (let i = 0; i < nR; i++) {
  if (!W[i]) continue;
  const p = [R.pos[i * 3], R.pos[i * 3 + 1], R.pos[i * 3 + 2]], c = closest(NP, baseTris, gBase, p, 4);
  if (!c || c.d > 0.05) continue;
  // (Between the breasts the bra's front bridged across, 2.7 cm proud of the sternum; the model's closest point there
  // was on a breast's side, and the bridge stayed, a ledge the light caught. There: the model's skin straight
  // in along the normal, on the midline alone (2 cm either side; wider, the inner breasts' normals went sideways,
  // lumps). Off by default (CLEFT=1): the model's breasts meet there, its skin as far forward, no gain.)
  if (CLEFT && sex === 'f' && Math.abs(p[0]) < 0.02 && nipples.length && p[1] > nipples[0][1] - 0.04 && p[1] < nipples[0][1] + 0.12 && p[2] > 0) {
    const h = rayIn(p, rN(i));
    if (h && h.t < 0.06) { c.q = h.q; cleft++; }
  }
  // (Inward only, the fabric's thickness taken off, but where the model's shape is the point: the breasts and the
  // crotch. Drawn out as well, the hips took the model's wider ones: a step at the hem.)
  // (All the way where the region is whole (W 1): the fabric's ragged hem is modelled, spikes that inward only left.)
  // (Otherwise our shape, the model's only over the vulva / crotch's middle: the breasts are ours, as the reference.)
  const shape = FULL ? W[i] >= 1 : Math.abs(p[0]) < 0.03 && p[1] < hipY - 0.02 && p[1] > hipY - 0.16;
  const d = [0, 1, 2].map((k) => c.q[k] - p[k]), n = rN(i), dn = d[0] * n[0] + d[1] * n[1] + d[2] * n[2];
  const mv = shape || dn < 0 ? d : d.map((v, k) => v - n[k] * dn);
  // (Owner: the shape good, the breasts want volume. Out as well over the breasts, part way (BREAST, 0.5) toward the
  // model's: the sports bra pressed ours flat. Full within 6 cm of a nipple, none past 11 cm, and down to the fold.)
  const dq = nipples.length ? Math.min(...nipples.map((q) => Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]))) : Infinity;
  const bw = BREAST * (1 - ss(0.06, 0.11, dq));
  const out = shape || dn < 0 ? 1 : bw;
  for (let k = 0; k < 3; k++) OUT[i * 3 + k] = p[k] + (shape || dn < 0 ? mv[k] : d[k]) * out * W[i];
  drawn++;
}
// (The displacement smoothed over the region, its shape kept: point by point onto a different mesh it came lumpy.)
{
  const D = new Float32Array(nR * 3);
  for (let i = 0; i < nR; i++) for (let k = 0; k < 3; k++) D[i * 3 + k] = OUT[i * 3 + k] - R.pos[i * 3 + k];
  for (let it = 0; it < 6; it++) {
    const next = Float32Array.from(D);
    for (let i = 0; i < nR; i++) { if (!W[i]) continue; const a = [D[i * 3], D[i * 3 + 1], D[i * 3 + 2]]; let n = 1; for (const j of adj[i]) { n++; for (let k = 0; k < 3; k++) a[k] += D[j * 3 + k]; } for (let k = 0; k < 3; k++) next[i * 3 + k] = a[k] / n; }
    D.set(next);
  }
  for (let i = 0; i < nR; i++) if (W[i]) for (let k = 0; k < 3; k++) OUT[i * 3 + k] = R.pos[i * 3 + k] + D[i * 3 + k];
}
// (The fabric's ledges at its hems, and the step to the model's surface, smoothed away: the surface relaxed, 8 rings
// round the region's edge.)
{
  const near = new Uint8Array(nR);
  for (let i = 0; i < nR; i++) if (W[i] > 0 && W[i] < 1) near[i] = 1;
  for (let r = 0; r < 8; r++) { const n2 = near.slice(); for (let i = 0; i < nR; i++) if (near[i]) for (const j of adj[i]) n2[j] = 1; near.set(n2); }
  for (let it = 0; it < 40; it++) {
    const next = Float32Array.from(OUT);
    for (let i = 0; i < nR; i++) { if (!near[i]) continue; const a = [0, 0, 0]; let n = 0; for (const j of adj[i]) { n++; for (let k = 0; k < 3; k++) a[k] += OUT[j * 3 + k]; } if (n) for (let k = 0; k < 3; k++) next[i * 3 + k] = OUT[i * 3 + k] * 0.5 + (a[k] / n) * 0.5; }
    OUT.set(next);
  }
}
// The region relaxed a little all over (the drawn skin's small lumps, the belly's waves), and hard where a triangle
// came out turned over (the hem's modelled fringe, folded: light specks in the game).
{
  const flip = new Uint8Array(nR);
  const fn = (P, t) => { const [a, b, c] = [R.ix[t] * 3, R.ix[t + 1] * 3, R.ix[t + 2] * 3]; const u = [P[b] - P[a], P[b + 1] - P[a + 1], P[b + 2] - P[a + 2]], v = [P[c] - P[a], P[c + 1] - P[a + 1], P[c + 2] - P[a + 2]]; return [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]]; };
  for (let pass = 0; pass < 3; pass++) {
    let nf = 0;
    for (let t = 0; t < R.ix.length; t += 3) {
      if (![0, 1, 2].some((k) => W[R.ix[t + k]])) continue;
      const a = fn(R.pos, t), b = fn(OUT, t);
      if (a[0] * b[0] + a[1] * b[1] + a[2] * b[2] < 0) { nf++; for (let k = 0; k < 3; k++) { flip[R.ix[t + k]] = 1; for (const j of adj[R.ix[t + k]]) flip[j] = 1; } }
    }
    console.log(`surface: pass ${pass}, ${nf} triangles turned over, smoothed out`);
    if (!nf) break;
    for (let it = 0; it < 30; it++) {
      const next = Float32Array.from(OUT);
      for (let i = 0; i < nR; i++) {
        if (!(flip[i] || (it < 4 && W[i] > 0))) continue;
        if (nearNipple([OUT[i * 3], OUT[i * 3 + 1], OUT[i * 3 + 2]], 0.03)) continue;
        const a = [0, 0, 0]; let n = 0;
        for (const j of adj[i]) { n++; for (let k = 0; k < 3; k++) a[k] += OUT[j * 3 + k]; }
        const lam = flip[i] ? 0.8 : 0.35;
        if (n) for (let k = 0; k < 3; k++) next[i * 3 + k] = OUT[i * 3 + k] * (1 - lam) + (a[k] / n) * lam;
      }
      OUT.set(next);
    }
  }
}
// (Any triangle still turned over is folded fringe: collapsed to its middle, its neighbours close over it. Turned
// round instead, they showed as holes and a dark wedge under the breast.)
{
  const grp = new Map(); for (const g of same.values()) for (const i of g) grp.set(i, g);
  const f = (P, t) => { const [a, b, c] = [R.ix[t] * 3, R.ix[t + 1] * 3, R.ix[t + 2] * 3]; const u = [P[b] - P[a], P[b + 1] - P[a + 1], P[b + 2] - P[a + 2]], v = [P[c] - P[a], P[c + 1] - P[a + 1], P[c + 2] - P[a + 2]]; return [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]]; };
  for (let pass = 0; pass < 4; pass++) {
    let nt = 0;
    const bins = new Map();
    for (let t = 0; t < R.ix.length; t += 3) {
      if (![0, 1, 2].some((k) => W[R.ix[t + k]])) continue;
      const a = f(R.pos, t), b = f(OUT, t);
      if (a[0] * b[0] + a[1] * b[1] + a[2] * b[2] >= 0) continue;
      if (Math.hypot(...b) < 1e-12) continue;
      const m = [0, 1, 2].map((k) => (OUT[R.ix[t] * 3 + k] + OUT[R.ix[t + 1] * 3 + k] + OUT[R.ix[t + 2] * 3 + k]) / 3);
      const key = m.map((v) => (Math.round(v * 25) / 25).toFixed(2)).join(','); bins.set(key, (bins.get(key) ?? 0) + 1);
      for (let j = 0; j < 3; j++) for (const i of grp.get(R.ix[t + j]) ?? [R.ix[t + j]]) OUT.set(m, i * 3);
      nt++;
    }
    console.log(`surface: pass ${pass}, ${nt} triangles still turned over, collapsed; front: ${[...bins.entries()].filter(([k]) => Number(k.split(',')[2]) > 0.06).sort((x, y) => y[1] - x[1]).slice(0, 5).map(([k, v]) => k + ':' + v).join(' ')}`);
    if (!nt) break;
  }
}
// (A seam's copies of one point moved apart by the smoothing (each had its own neighbours): cracks, the background
// through them as light slivers along the arms. Welded back to their middle.)
{
  let n = 0, worst = 0, where = null;
  for (const g of same.values()) {
    if (g.length < 2) continue;
    const m = [0, 1, 2].map((k) => g.reduce((s2, i) => s2 + OUT[i * 3 + k], 0) / g.length);
    const sp = Math.max(...g.map((i) => Math.hypot(OUT[i * 3] - m[0], OUT[i * 3 + 1] - m[1], OUT[i * 3 + 2] - m[2])));
    if (sp > 1e-4) { n++; if (sp > worst) (worst = sp), (where = m); }
    for (const i of g) OUT.set(m, i * 3);
  }
  console.log(`surface: ${n} seam points had come apart (worst ${(worst * 1000).toFixed(1)} mm at ${where ? where.map((v) => v.toFixed(2)).join(',') : '-'}), welded`);
}
console.log(`surface: ${drawn} vertices of the underwear drawn onto the model's skin (${cleft} between the breasts along their normal)`);

// 5. The colour: the reference's own skin tone (its mean round the region), the model's detail on it (its texel over
// its blurred map there: nipples, areolae, the vulva and the shading come over, its own tone doesn't), blended by W.
const ring = [0, 0, 0];
let nring = 0;
for (const i of tgt) { const c = texel(R.img.data, RW, RH, R.uv[i * 2], R.uv[i * 2 + 1]); if (!(c[0] > c[1] && c[1] > c[2] && c[2] > 20)) continue; for (let k = 0; k < 3; k++) ring[k] += c[k]; nring++; }
const skin = ring.map((v) => v / (nring || 1));
// (The model's tone at each of the region's vertices, smoothed over the reference's mesh: a blur of its map mixed its
// small uv islands, a noisy, dirty skin.)
const vCol = new Float32Array(nR * 3);
const sampleN = (c, tris) => { const uv = [0, 1].map((a) => [0, 1, 2].reduce((s2, k) => s2 + c.w[k] * N.uv[tris[c.t + k] * 2 + a], 0)); return texel(N.img.data, NW, NH, uv[0], uv[1]); };
// (The model's texel over the mean of a ring of its texels 6 round it: its grain alone, not its broad shading.)
const grainN = (c, tris) => {
  const uv = [0, 1].map((a) => [0, 1, 2].reduce((s2, k) => s2 + c.w[k] * N.uv[tris[c.t + k] * 2 + a], 0));
  const lm = (q) => 0.3 * q[0] + 0.59 * q[1] + 0.11 * q[2];
  let m = 0;
  for (let j = 0; j < 8; j++) m += lm(texel(N.img.data, NW, NH, uv[0] + (6 * Math.cos(j * Math.PI / 4)) / NW, uv[1] + (6 * Math.sin(j * Math.PI / 4)) / NH)) / 8;
  return lm(texel(N.img.data, NW, NH, uv[0], uv[1])) / Math.max(1, m);
};
for (let i = 0; i < nR; i++) {
  if (!W[i]) continue;
  const c = closest(NP, baseTris, gBase, [OUT[i * 3], OUT[i * 3 + 1], OUT[i * 3 + 2]], 3);
  if (c) vCol.set(sampleN(c, baseTris), i * 3);
}
// The reference's own skin under the underwear: its colour round the region filled in over the mesh (each vertex
// the mean of its neighbours, those outside held), the body as if the fabric weren't there.
const fill = new Float32Array(nR * 3);
for (let i = 0; i < nR; i++) {
  if (W[i] >= 1) continue;
  // (Outside, its texels round the vertex: one texel is noisy.)
  const a = [0, 0, 0];
  for (const [du, dv] of [[0, 0], [2, 0], [-2, 0], [0, 2], [0, -2]]) { const c = texel(R.img.data, RW, RH, R.uv[i * 2] + du / RW, R.uv[i * 2 + 1] + dv / RH); for (let k = 0; k < 3; k++) a[k] += c[k] / 5; }
  fill.set(a, i * 3);
}
{
  // (Seeded with the region's ring mean, then relaxed. Held only where outside and skin-coloured: the fabric's grey
  // just past the region (its shadowed hem) spread into the fill as light patches on the thighs.)
  const held = new Uint8Array(nR);
  for (let i = 0; i < nR; i++) { const c = [fill[i * 3], fill[i * 3 + 1], fill[i * 3 + 2]]; held[i] = W[i] < 1 && c[0] > c[1] && c[1] > c[2] && !grey(c) && (c[0] - c[2]) / Math.max(1, c[0]) > 0.18 ? 1 : 0; if (!held[i]) fill.set(skin, i * 3); }
  // (A seam's copies of one point are one point: held if any is, at their held mean, else relaxed together. Each on
  // its own, a copy held by its island's texel and one free in the next island drew the islands' outlines on the
  // breast as tone steps.)
  const groups = [...same.values()].filter((g) => g.length > 1);
  for (const g of groups) {
    const h = g.filter((i) => held[i]);
    if (!h.length) continue;
    const m = [0, 1, 2].map((k) => h.reduce((s2, i) => s2 + fill[i * 3 + k], 0) / h.length);
    for (const i of g) { held[i] = 1; fill.set(m, i * 3); }
  }
  const gOf = new Int32Array(nR).fill(-1);
  groups.forEach((g, gi) => { for (const i of g) gOf[i] = gi; });
  // (Relaxed till it settles: 400 sweeps left the breast's middle at the seed's mean tone, a patch.)
  let it = 0, last = 0;
  for (; it < 6000; it++) {
    let ch = 0;
    for (let i = 0; i < nR; i++) {
      if (held[i]) continue;
      const a = [0, 0, 0];
      let n = 0;
      for (const j of adj[i]) { for (let k = 0; k < 3; k++) a[k] += fill[j * 3 + k]; n++; }
      if (n) for (let k = 0; k < 3; k++) { const v = a[k] / n; ch = Math.max(ch, Math.abs(v - fill[i * 3 + k])); fill[i * 3 + k] = v; }
    }
    for (const g of groups) { if (held[g[0]]) continue; const m = [0, 1, 2].map((k) => g.reduce((s2, i) => s2 + fill[i * 3 + k], 0) / g.length); for (const i of g) fill.set(m, i * 3); }
    last = ch;
    if (ch < 0.01) break;
  }
  console.log(`fill: settled after ${it} sweeps (last change ${last.toFixed(3)} of 255)`);
}
const vLow = Float32Array.from(vCol);
// DIRECT (a model with a whole, good map: Gloria): its own texels, their mean and spread per channel brought to the
// reference's skin's (both measured on the ring of skin round the underwear, the same places).
const DIRECT = process.env.DETAIL !== '1';
const stats = (L) => { const m = [0, 0, 0], q = [0, 0, 0]; for (const c of L) for (let k = 0; k < 3; k++) (m[k] += c[k]), (q[k] += c[k] * c[k]); const n = L.length || 1; return { m: m.map((v) => v / n), s: q.map((v, k) => Math.sqrt(Math.max(0, v / n - (m[k] / n) ** 2))) }; };
const rs = [], ns = [];
for (const i of tgt) {
  const rc = texel(R.img.data, RW, RH, R.uv[i * 2], R.uv[i * 2 + 1]), c = closest(NP, baseTris, gBase, [R.pos[i * 3], R.pos[i * 3 + 1], R.pos[i * 3 + 2]], 2);
  if (!c || c.d > 0.015) continue;
  const nc = sampleN(c, baseTris);
  if (!(rc[0] > rc[1] && rc[1] > rc[2] && nc[0] > nc[1] && nc[1] > nc[2])) continue;
  rs.push(rc); ns.push(nc);
}
const tR = stats(rs), tN = stats(ns);
if (DIRECT) console.log(`tone: the model's map, mean and spread to the reference's skin (${rs.length} pairs): ${tN.m.map((v) => v.toFixed(0))} -> ${tR.m.map((v) => v.toFixed(0))}`);
for (let it = 0; it < 120; it++) {
  const next = Float32Array.from(vLow);
  for (let i = 0; i < nR; i++) { if (!W[i]) continue; let n = 1; const a = [vLow[i * 3], vLow[i * 3 + 1], vLow[i * 3 + 2]]; for (const j of adj[i]) if (W[j]) { n++; for (let k = 0; k < 3; k++) a[k] += vLow[j * 3 + k]; } for (let k = 0; k < 3; k++) next[i * 3 + k] = a[k] / n; }
  vLow.set(next);
}
console.log(`tone: the reference's skin #${skin.map((v) => Math.round(v).toString(16).padStart(2, '0')).join('')} with the model's detail (${nring} samples)`);
const nodeCol = (c, tris, low) => {
  const col = sampleN(c, tris);
  // (Detail as a ratio to the surroundings, its strength in light only: a hue of the model's own would come back.)
  const l = (col[0] + col[1] + col[2]) / Math.max(1, low[0] + low[1] + low[2]);
  // (Darker only, and not far: the anatomy's shading and colour, the nipples, areolae, lips; the model's lighter
  // patches and its own baked light stay out.)
  return [0, 1, 2].map((k) => Math.min(1.04, Math.max(0.55, 0.7 * l + 0.3 * (col[k] / Math.max(1, low[k])))));
};
const px = Buffer.from(R.img.data), done = new Uint8Array(RW * RH), wtMap = new Float32Array(RW * RH);
let baked = 0;
for (let t = 0; t < R.ix.length; t += 3) {
  const ids = [R.ix[t], R.ix[t + 1], R.ix[t + 2]];
  if (!ids.some((i) => W[i] > 0)) continue;
  const T = ids.map((i) => [(R.uv[i * 2] - Math.floor(R.uv[i * 2])) * RW, (R.uv[i * 2 + 1] - Math.floor(R.uv[i * 2 + 1])) * RH]);
  if (Math.max(...T.map((q) => q[0])) - Math.min(...T.map((q) => q[0])) > RW / 4) continue;
  const d = (T[1][0] - T[0][0]) * (T[2][1] - T[0][1]) - (T[1][1] - T[0][1]) * (T[2][0] - T[0][0]);
  if (Math.abs(d) < 1e-9) continue;
  const m = 1.5 / Math.sqrt(Math.abs(d));
  const x0 = Math.max(0, Math.floor(Math.min(...T.map((q) => q[0])) - 1)), x1 = Math.min(RW - 1, Math.ceil(Math.max(...T.map((q) => q[0])) + 1));
  const y0 = Math.max(0, Math.floor(Math.min(...T.map((q) => q[1])) - 1)), y1 = Math.min(RH - 1, Math.ceil(Math.max(...T.map((q) => q[1])) + 1));
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
    if (done[y * RW + x]) continue;
    const X = x + 0.5, Y = y + 0.5, w0 = ((T[1][0] - X) * (T[2][1] - Y) - (T[1][1] - Y) * (T[2][0] - X)) / d, w1 = ((T[2][0] - X) * (T[0][1] - Y) - (T[2][1] - Y) * (T[0][0] - X)) / d, w2 = 1 - w0 - w1;
    if (w0 < -m || w1 < -m || w2 < -m) continue;
    const bw = [w0, w1, w2].map((w) => Math.max(0, w)), sw = bw[0] + bw[1] + bw[2] || 1;
    // (A texel of the fabric's own grey, there, all the way: its hem's grey half kept drew light lines round it.)
    const p = [0, 1, 2].map((k) => (bw[0] * OUT[ids[0] * 3 + k] + bw[1] * OUT[ids[1] * 3 + k] + bw[2] * OUT[ids[2] * 3 + k]) / sw), wt = grey([R.img.data[(y * RW + x) * 3], R.img.data[(y * RW + x) * 3 + 1], R.img.data[(y * RW + x) * 3 + 2]]) ? 1 : (bw[0] * W[ids[0]] + bw[1] * W[ids[1]] + bw[2] * W[ids[2]]) / sw;
    if (wt <= 0) continue;
    // (No model point near (her hands lie on her thighs, left out): our skin all the same; skipped, the fabric's grey
    // stayed and the game tinted it a light patch.)
    const c = closest(NP, baseTris, gBase, p, 3);
    const low = [0, 1, 2].map((k) => (bw[0] * vLow[ids[0] * 3 + k] + bw[1] * vLow[ids[1] * 3 + k] + bw[2] * vLow[ids[2] * 3 + k]) / sw);
    const o = (y * RW + x) * 3;
    let col;
    // (The model's texel over its own tone there, on ours there: its detail, the nipples, navel and vulva, with the
    // skin round it in our tone at every point, not one tone for the whole patch, which showed as a patch.)
    if (DIRECT && !c) col = [0, 1, 2].map((k) => (bw[0] * fill[ids[0] * 3 + k] + bw[1] * fill[ids[1] * 3 + k] + bw[2] * fill[ids[2] * 3 + k]) / sw);
    else if (DIRECT) {
      // (A texel of the model's hair painted over its skin (her locks on her chest, blue over red under 0.55): our skin.)
      let nc = sampleN(c, baseTris);
      if (nc[2] / Math.max(1, nc[0]) < 0.55 || nc[0] > 235) nc = low.slice();
      const base = [0, 1, 2].map((k) => (bw[0] * fill[ids[0] * 3 + k] + bw[1] * fill[ids[1] * 3 + k] + bw[2] * fill[ids[2] * 3 + k]) / sw);
      // (Owner: stay with the reference. The model's detail only round the nipples and over the vulva; elsewhere
      // the skin is ours alone: its mottling and its hair's strands came along with it.)
      // (Round a nipple: full over the areola, fading out to 3 cm, and past the areola only darker, never lighter: the
      // model's breast skin is lighter than ours, a light disc round each.)
      const dn = nipples.length ? Math.min(...nipples.map((q) => Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]))) : Infinity;
      // (The vulva alone: 3 cm either side of the middle, 2 to 15 cm under the hip joints' level. Wider, it took the
      // insides of the thighs, where the model's lighter skin, made up to 1.6x, showed as a white strip.)
      const vulva = (1 - ss(0.02, 0.032, Math.abs(p[0]))) * ss(hipY - 0.16, hipY - 0.13, p[1]) * (1 - ss(hipY - 0.04, hipY - 0.01, p[1]));
      const kD = Math.max(vulva, 1 - ss(0.016, 0.03, dn)), cap = dn < 0.014 ? 1.6 : vulva > 0 ? 1.15 : 1.0;
      // (Owner: the skin's detail. Elsewhere the model's fine grain, its brightness alone and within DETAIL (10%):
      // its colour and its mottling stay out, the skin isn't flat.)
      const hairy = nc[0] === low[0] && nc[1] === low[1] && nc[2] === low[2];
      const gl = hairy ? 0 : Math.min(1 + DETAIL, Math.max(1 - DETAIL, grainN(c, baseTris))) - 1;
      col = base.map((v, k) => Math.max(0, Math.min(255, v * (1 + (Math.min(cap, Math.max(0.45, nc[k] / Math.max(1, low[k]))) - 1) * kD + gl * (1 - kD)))));
    }
    else { const det = nodeCol(c, baseTris, low), base = [0, 1, 2].map((k) => (bw[0] * fill[ids[0] * 3 + k] + bw[1] * fill[ids[1] * 3 + k] + bw[2] * fill[ids[2] * 3 + k]) / sw); col = base.map((v, k) => Math.min(255, v * det[k])); }
    for (let k = 0; k < 3; k++) px[o + k] = Math.round(px[o + k] + (col[k] - px[o + k]) * wt);
    done[y * RW + x] = 1;
    wtMap[y * RW + x] = wt;
    baked++;
  }
}
console.log(`map: ${baked} texels of the underwear taken from the model's skin`);

// The normal map (the reference's) flattened under the old underwear, by the same weight: it carries the fabric's
// relief, its hems and folds, which the game's light drew as ridges across the bare skin.
{
  const nt = R.p.getMaterial().getNormalTexture();
  if (nt) {
    const ni = await sharp(Buffer.from(nt.getImage())).removeAlpha().raw().toBuffer({ resolveWithObject: true });
    const NWx = ni.info.width, NHx = ni.info.height, nd = ni.data;
    let flat = 0;
    const wAt = (x, y) => wtMap[Math.min(RH - 1, Math.floor(((y + 0.5) / NHx) * RH)) * RW + Math.min(RW - 1, Math.floor(((x + 0.5) / NWx) * RW))];
    const skinAt = (x, y) => { const X = Math.min(RW - 1, Math.floor(((x + 0.5) / NWx) * RW)), Y = Math.min(RH - 1, Math.floor(((y + 0.5) / NHx) * RH)), o = (Y * RW + X) * 3, c = [R.img.data[o], R.img.data[o + 1], R.img.data[o + 2]]; return !grey(c) && c[0] > 60 && c[0] > c[1] && c[1] > c[2]; };
    // (Owner: the detail. The skin's pores, from a block of clean skin elsewhere on the same map (no fabric, no
    // gutter), its relief only, tiled mirrored over the old underwear: flat there, it read smoother and lighter, a patch.)
    const B = Math.max(32, Math.round(NWx / 16));
    let donor = null;
    for (let by = 0; by + B <= NHx && !donor; by += B / 2) for (let bx = 0; bx + B <= NWx && !donor; bx += B / 2) {
      let ok = true;
      for (let y = by; y < by + B && ok; y += 4) for (let x = bx; x < bx + B && ok; x += 4) if (wAt(x, y) || !skinAt(x, y)) ok = false;
      if (ok) donor = [bx, by];
    }
    // (Its mean taken off: the pores alone, not the block's own slope.)
    let dm = [0, 0];
    if (donor) { for (let y = 0; y < B; y++) for (let x = 0; x < B; x++) { const o = ((donor[1] + y) * NWx + donor[0] + x) * 3; dm[0] += nd[o]; dm[1] += nd[o + 1]; } dm = dm.map((v) => v / (B * B)); }
    const src = Buffer.from(nd);
    console.log(`normal map: pores from ${donor ? `the block at ${donor.join(',')} (${B} px)` : 'nowhere, no clean block'}`);
    for (let y = 0; y < NHx; y++) for (let x = 0; x < NWx; x++) {
      const w = wAt(x, y);
      if (!w) continue;
      const o = (y * NWx + x) * 3;
      let t = [128, 128, 255];
      if (donor) {
        const m = (v) => { const q = v % (2 * B); return q < B ? q : 2 * B - 1 - q; };
        const od = ((donor[1] + m(y)) * NWx + donor[0] + m(x)) * 3;
        const dx = (src[od] - dm[0]) * PORES, dy = (src[od + 1] - dm[1]) * PORES;
        t = [128 + dx, 128 + dy, 128 + 127 * Math.sqrt(Math.max(0, 1 - ((dx / 127) ** 2 + (dy / 127) ** 2)))];
      }
      for (let k = 0; k < 3; k++) nd[o + k] = Math.max(0, Math.min(255, Math.round(nd[o + k] + (t[k] - nd[o + k]) * w)));
      flat++;
    }
    // (The map's own size; a penis tile is added under the colour map only: the normal map's v is rescaled with it.)
    R.normalFlat = { data: nd, w: NWx, h: NHx };
    console.log(`normal map: ${flat} texels flattened under the old underwear`);
  }
}
// The roughness map (and metalness) under the old underwear: the fabric's, matte. Lit, the bare skin there read as
// a duller, darker patch outlined by the bra's edge. Brought to the skin's own round it (its median, clean skin
// texels only), by the same weight.
{
  const mt = R.p.getMaterial().getMetallicRoughnessTexture();
  if (mt) {
    const mi = await sharp(Buffer.from(mt.getImage())).removeAlpha().raw().toBuffer({ resolveWithObject: true });
    const MW = mi.info.width, MH = mi.info.height, md = mi.data;
    const at = (x, y) => Math.min(RH - 1, Math.floor(((y + 0.5) / MH) * RH)) * RW + Math.min(RW - 1, Math.floor(((x + 0.5) / MW) * RW));
    const G = [], B = [];
    for (let y = 0; y < MH; y += 2) for (let x = 0; x < MW; x += 2) {
      const t = at(x, y); if (wtMap[t]) continue;
      const c = [R.img.data[t * 3], R.img.data[t * 3 + 1], R.img.data[t * 3 + 2]];
      if (grey(c) || !(c[0] > 60 && c[0] > c[1] && c[1] > c[2])) continue;
      const o = (y * MW + x) * 3; G.push(md[o + 1]); B.push(md[o + 2]);
    }
    G.sort((a, b) => a - b); B.sort((a, b) => a - b);
    const g0 = G[G.length >> 1] ?? 200, b0 = B[B.length >> 1] ?? 0;
    let inG = 0, nIn = 0, done2 = 0;
    for (let y = 0; y < MH; y++) for (let x = 0; x < MW; x++) {
      const w = wtMap[at(x, y)]; if (!w) continue;
      const o = (y * MW + x) * 3;
      if (w >= 1) { inG += md[o + 1]; nIn++; }
      md[o + 1] = Math.round(md[o + 1] + (g0 - md[o + 1]) * w); md[o + 2] = Math.round(md[o + 2] + (b0 - md[o + 2]) * w);
      done2++;
    }
    R.mrFix = { data: md, w: MW, h: MH };
    console.log(`roughness map: skin's median ${g0} (metal ${b0}), the fabric's was ${(inG / Math.max(1, nIn)).toFixed(0)}; ${done2} texels brought to the skin's`);
  }
}
// The map's gutters (between its uv islands: the old fabric's grey and black there) filled from the islands' edges:
// the game's smaller mips pulled them in as light lines along the old hems, where the islands meet.
{
  const cov = new Uint8Array(RW * RH);
  for (let t = 0; t < R.ix.length; t += 3) {
    const T = [0, 1, 2].map((k) => { const i = R.ix[t + k]; return [(R.uv[i * 2] - Math.floor(R.uv[i * 2])) * RW, (R.uv[i * 2 + 1] - Math.floor(R.uv[i * 2 + 1])) * RH]; });
    if (Math.max(...T.map((q) => q[0])) - Math.min(...T.map((q) => q[0])) > RW / 4) continue;
    const d = (T[1][0] - T[0][0]) * (T[2][1] - T[0][1]) - (T[1][1] - T[0][1]) * (T[2][0] - T[0][0]);
    if (Math.abs(d) < 1e-9) continue;
    const m = 1 / Math.sqrt(Math.abs(d));
    const x0 = Math.max(0, Math.floor(Math.min(...T.map((q) => q[0])))), x1 = Math.min(RW - 1, Math.ceil(Math.max(...T.map((q) => q[0]))));
    const y0 = Math.max(0, Math.floor(Math.min(...T.map((q) => q[1])))), y1 = Math.min(RH - 1, Math.ceil(Math.max(...T.map((q) => q[1]))));
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
      const X = x + 0.5, Y = y + 0.5, w0 = ((T[1][0] - X) * (T[2][1] - Y) - (T[1][1] - Y) * (T[2][0] - X)) / d, w1 = ((T[2][0] - X) * (T[0][1] - Y) - (T[2][1] - Y) * (T[0][0] - X)) / d;
      if (w0 >= -m && w1 >= -m && 1 - w0 - w1 >= -m) cov[y * RW + x] = 1;
    }
  }
  let filled = 0;
  for (let pass = 0; pass < 48; pass++) {
    const add = [];
    for (let y = 0; y < RH; y++) for (let x = 0; x < RW; x++) {
      if (cov[y * RW + x]) continue;
      let r = 0, g = 0, b = 0, n = 0;
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { const X = x + dx, Y = y + dy; if (X < 0 || Y < 0 || X >= RW || Y >= RH || !cov[Y * RW + X]) continue; const j = (Y * RW + X) * 3; r += px[j]; g += px[j + 1]; b += px[j + 2]; n++; }
      if (n) add.push(y * RW + x, r / n, g / n, b / n);
    }
    if (!add.length) break;
    for (let k = 0; k < add.length; k += 4) { const i = add[k]; px[i * 3] = add[k + 1]; px[i * 3 + 1] = add[k + 2]; px[i * 3 + 2] = add[k + 3]; cov[i] = 1; }
    filled += add.length / 4;
  }
  console.log(`map: ${filled} gutter texels filled from the islands' edges`);
}

// (Measured: the tone step across the uv seams, in the region and outside it (the reference's own, the norm).)
{
  const lumAt = (i) => { const x = Math.min(RW - 1, Math.max(0, Math.floor((R.uv[i * 2] - Math.floor(R.uv[i * 2])) * RW))), y = Math.min(RH - 1, Math.max(0, Math.floor((R.uv[i * 2 + 1] - Math.floor(R.uv[i * 2 + 1])) * RH))), o = (y * RW + x) * 3; return 0.3 * px[o] + 0.59 * px[o + 1] + 0.11 * px[o + 2]; };
  const st = { in: [], out: [] };
  for (const g of same.values()) { if (g.length < 2) continue; const L = g.map(lumAt); st[W[g[0]] > 0 ? 'in' : 'out'].push(Math.max(...L) - Math.min(...L)); }
  for (const k of ['in', 'out']) { const a = st[k].sort((x, y) => x - y); console.log(`seams ${k}: ${a.length}, step median ${a[a.length >> 1]?.toFixed(1)}, p95 ${a[Math.floor(a.length * 0.95)]?.toFixed(1)} of 255`); }
  // (And the region's tone against the skin round it, near its edge: inside (W 1, within 6 rings of outside) less
  // outside (W 0, within 4 rings), chest and hips apart. A patch shows as a step here.)
  const dist = new Int32Array(nR).fill(99);
  let front = []; for (let i = 0; i < nR; i++) if (W[i] > 0 && W[i] < 1) { dist[i] = 0; front.push(i); }
  for (let r = 1; r <= 6; r++) { const nx = []; for (const i of front) for (const j of adj[i]) if (dist[j] > r) { dist[j] = r; nx.push(j); } front = nx; }
  for (const [name, yl, yh] of [['chest', hipY + 0.15, 9], ['hips', -9, hipY + 0.15]]) {
    let a = 0, na = 0, b = 0, nb = 0;
    for (let i = 0; i < nR; i++) { const y = R.pos[i * 3 + 1]; if (y < yl || y >= yh || dist[i] > 6) continue; if (W[i] >= 1) { a += lumAt(i); na++; } else if (!W[i] && dist[i] <= 4) { b += lumAt(i); nb++; } }
    console.log(`edge ${name}: inside ${(a / na).toFixed(1)} (${na}), outside ${(b / nb).toFixed(1)} (${nb}), step ${(a / na - b / nb).toFixed(1)} of 255`);
  }
}
// 6. A man's penis piece: the model's triangles, their own vertices, their texels packed into a tile under the map.
const POS = Array.from(OUT), UVS = Array.from(R.uv), IX = Array.from(R.ix);
let TH = 0, tileBuf = null;
// The nipples and areolae in relief (owner: fuller, living): on each, a low dome over the areola (3 mm, 2 cm
// across its radius) and the nipple on it (6 mm out, 5.5 mm round, its flank flowing into the areola; smaller, the
// game's skin shading and simplification flattened them), a piece of their own over the
// skin, sunk 1.8 mm into it at its rim so it grows out of it; its uvs the skin's under each point (the same texels).
if (nipples.length) {
  // (Each at its areola's middle: the pinkest of the placed model's vertices on that breast's front (its own map,
  // whole and sharp), their centroid. The breast's most forward point missed it by 3-4 cm, and our own map, read
  // at the vertices, caught the shadow in the crease.)
  for (const q of nipples) {
    const side = Math.sign(q[0]), L = [];
    let zMax = -Infinity;
    for (let i = 0; i < nN; i++) { const x = NP[i * 3] * side, y = NP[i * 3 + 1]; if (x > 0.02 && x < 0.18 && Math.abs(y - q[1]) < 0.08) zMax = Math.max(zMax, NP[i * 3 + 2]); }
    for (let i = 0; i < nN; i++) {
      const x = NP[i * 3] * side, y = NP[i * 3 + 1], z = NP[i * 3 + 2];
      if (!(x > 0.02 && x < 0.18 && Math.abs(y - q[1]) < 0.08 && z > zMax - 0.02)) continue;
      const c = texel(N.img.data, NW, NH, N.uv[i * 2], N.uv[i * 2 + 1]);
      L.push([(c[0] - c[1]) / Math.max(1, c[0]), [NP[i * 3], y, z], c[0] + c[1] + c[2]]);
    }
    // (Pink, not dark: the shade under the breast is reddish too. The lighter half only.)
    const lum = L.map((e) => e[2]).sort((a, b) => a - b), mid = lum[lum.length >> 1] ?? 0;
    L.splice(0, L.length, ...L.filter((e) => e[2] >= mid * 0.85));
    L.sort((a, b) => b[0] - a[0]);
    const top = L.slice(0, Math.max(3, Math.floor(L.length * 0.03)));
    if (top.length) for (let k = 0; k < 3; k++) q[k] = top.reduce((s2, e) => s2 + e[1][k], 0) / top.length;
  }
  console.log(`nipples at the areolae: ${nipples.map((p) => p.map((v) => v.toFixed(3)).join(',')).join(' / ')}`);
  const gR = grid(OUT, Array.from(R.ix));
  const RA = 0.02, HA = 0.003, RN = 0.0055, HN = 0.006, NRG = 16, NSEG = 32;
  // (A soft profile: the nipple's flank flows into the areola, no step at its foot.)
  const height = (r) => { const a = HA * (1 - (r / RA) ** 2) ** 2, nip = HN * Math.exp(-((r / RN) ** 2.6)); return a + nip - 0.0018 * (r / RA) ** 4; };
  for (const q of nipples) {
    const c0 = closest(OUT, Array.from(R.ix), gR, q, 3);
    if (!c0) continue;
    const t0 = c0.t, P0 = c0.q;
    // (The skin's normal there, and two directions on it.)
    const fnrm = (() => { const [a, b, c] = [R.ix[t0] * 3, R.ix[t0 + 1] * 3, R.ix[t0 + 2] * 3]; const u = [OUT[b] - OUT[a], OUT[b + 1] - OUT[a + 1], OUT[b + 2] - OUT[a + 2]], v = [OUT[c] - OUT[a], OUT[c + 1] - OUT[a + 1], OUT[c + 2] - OUT[a + 2]]; const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]], l = Math.hypot(...n) || 1; return n.map((x) => x / l); })();
    const nz = fnrm[2] < 0 ? fnrm.map((x) => -x) : fnrm;
    const e1 = (() => { const up = [0, 1, 0], d = up[0] * nz[0] + up[1] * nz[1] + up[2] * nz[2], v = up.map((x, k) => x - nz[k] * d), l = Math.hypot(...v); return v.map((x) => x / l); })();
    const e2 = [nz[1] * e1[2] - nz[2] * e1[1], nz[2] * e1[0] - nz[0] * e1[2], nz[0] * e1[1] - nz[1] * e1[0]];
    const base = POS.length / 3, ringR = (k) => RA * (k / NRG) ** 1.6;
    // (The centre, then rings out to the rim, each point on the skin under it, raised along the normal.)
    const vert = (r, a) => {
      const p = [0, 1, 2].map((k) => P0[k] + (e1[k] * Math.cos(a) + e2[k] * Math.sin(a)) * r);
      const c = closest(OUT, Array.from(R.ix), gR, p, 2), s0 = c ? c.q : p, h = height(r);
      const uv = c ? [0, 1].map((ax) => [0, 1, 2].reduce((s2, k) => s2 + c.w[k] * R.uv[R.ix[c.t + k] * 2 + ax], 0)) : [R.uv[R.ix[t0] * 2], R.uv[R.ix[t0] * 2 + 1]];
      POS.push(s0[0] + nz[0] * h, s0[1] + nz[1] * h, s0[2] + nz[2] * h);
      UVS.push(uv[0], uv[1]);
    };
    vert(0, 0);
    for (let k = 1; k <= NRG; k++) for (let j = 0; j < NSEG; j++) vert(ringR(k), (j / NSEG) * 2 * Math.PI);
    const id = (k, j) => (k === 0 ? base : base + 1 + (k - 1) * NSEG + (j % NSEG));
    for (let j = 0; j < NSEG; j++) IX.push(id(0, 0), id(1, j), id(1, j + 1));
    for (let k = 1; k < NRG; k++) for (let j = 0; j < NSEG; j++) IX.push(id(k, j), id(k + 1, j), id(k + 1, j + 1), id(k, j), id(k + 1, j + 1), id(k, j + 1));
  }
  // (Their winding outward: flipped if the first faces point into the body.)
  console.log(`nipples: ${nipples.length} in relief, ${(1 + NRG * NSEG) * nipples.length} vertices`);
}
if (gTris.length) {
  const used = [...new Set(gTris)];
  // (Its tone against the model's skin round it: the mean of the region's smoothed tone.)
  const gLow = [0, 0, 0];
  let gn = 0;
  for (let i = 0; i < nR; i++) if (W[i] && Math.abs(R.pos[i * 3]) < 0.1 && R.pos[i * 3 + 1] < hipY && R.pos[i * 3 + 1] > hipY - 0.15) { for (let k = 0; k < 3; k++) gLow[k] += vLow[i * 3 + k]; gn++; }
  for (let k = 0; k < 3; k++) gLow[k] /= gn || 1;
  const par = new Map(used.map((i) => [i, i])), find = (i) => { while (par.get(i) !== i) { par.set(i, par.get(par.get(i))); i = par.get(i); } return i; };
  for (let t = 0; t < gTris.length; t += 3) { const a = find(gTris[t]); for (const v of [gTris[t + 1], gTris[t + 2]]) { const b = find(v); if (a !== b) par.set(b, a); } }
  const isl = new Map();
  for (const i of used) { const r = find(i), u = (N.uv[i * 2] - Math.floor(N.uv[i * 2])) * NW, v = (N.uv[i * 2 + 1] - Math.floor(N.uv[i * 2 + 1])) * NH; const b = isl.get(r) ?? isl.set(r, { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity }).get(r); b.x0 = Math.min(b.x0, u); b.y0 = Math.min(b.y0, v); b.x1 = Math.max(b.x1, u); b.y1 = Math.max(b.y1, v); }
  const rects = [...isl.entries()].map(([r, b]) => ({ r, x0: Math.max(0, Math.floor(b.x0) - 3), y0: Math.max(0, Math.floor(b.y0) - 3), x1: Math.min(NW, Math.ceil(b.x1) + 3), y1: Math.min(NH, Math.ceil(b.y1) + 3) })).map((q) => ({ ...q, w: Math.max(1, q.x1 - q.x0), h: Math.max(1, q.y1 - q.y0) }));
  let scale = 1;
  for (let tries = 0; tries < 40; tries++) {
    rects.sort((a, b) => b.h - a.h);
    let x = 0, y = 0, rowH = 0;
    for (const q of rects) { const w = Math.ceil(q.w * scale) + 2, h = Math.ceil(q.h * scale) + 2; if (x + w > RW) { x = 0; y += rowH; rowH = 0; } q.px = x + 1; q.py = y + 1; x += w; rowH = Math.max(rowH, h); }
    TH = y + rowH;
    if (TH <= RW / 4) break;
    scale *= 0.93;
  }
  TH = Math.ceil(TH / 4) * 4;
  const comps = [];
  for (const q of rects) {
    const w = Math.max(1, Math.round(q.w * scale)), h = Math.max(1, Math.round(q.h * scale));
    // (Toned as the underwear's texels: the reference's skin, the model's detail on it.)
    const src = await sharp(N.img.data, { raw: { width: NW, height: NH, channels: 3 } }).extract({ left: q.x0, top: q.y0, width: q.w, height: q.h }).resize(w, h).raw().toBuffer();
    const buf = Buffer.alloc(src.length);
    for (let j = 0; j < src.length; j += 3) {
      const l = (src[j] + src[j + 1] + src[j + 2]) / Math.max(1, gLow[0] + gLow[1] + gLow[2]);
      for (let k = 0; k < 3; k++) buf[j + k] = Math.min(255, Math.round(skin[k] * Math.min(2, 0.65 * l + 0.35 * (src[j + k] / Math.max(1, gLow[k])))));
    }
    comps.push({ input: buf, raw: { width: w, height: h, channels: 3 }, left: q.px, top: q.py });
  }
  tileBuf = await sharp({ create: { width: RW, height: TH, channels: 3, background: { r: 128, g: 100, b: 85 } } }).composite(comps).removeAlpha().raw().toBuffer();
  const rect = new Map(rects.map((q) => [q.r, q]));
  const H2 = RH + TH;
  for (let i = 0; i < UVS.length; i += 2) UVS[i + 1] = (UVS[i + 1] - Math.floor(UVS[i + 1])) * (RH / H2);
  const map = new Map();
  for (const i of used) {
    const q = rect.get(find(i)), u = (N.uv[i * 2] - Math.floor(N.uv[i * 2])) * NW, v = (N.uv[i * 2 + 1] - Math.floor(N.uv[i * 2 + 1])) * NH;
    map.set(i, POS.length / 3);
    POS.push(NP[i * 3], NP[i * 3 + 1], NP[i * 3 + 2]);
    UVS.push((q.px + (u - q.x0) * scale) / RW, (RH + q.py + (v - q.y0) * scale) / H2);
  }
  for (const i of gTris) IX.push(map.get(i));
  console.log(`penis: ${gTris.length / 3} triangles added, their texels on a ${RW}x${TH} tile under the map (${(scale * 100).toFixed(0)}%)`);
}

// 7. Out: smooth normals (one per position), the map, the handoff (the reference's appearance).
const P2 = Float32Array.from(POS), nA = P2.length / 3, nrm = new Float32Array(P2.length), byPos = new Map();
for (let t = 0; t < IX.length; t += 3) {
  const [a, b, c] = [IX[t] * 3, IX[t + 1] * 3, IX[t + 2] * 3];
  const u = [P2[b] - P2[a], P2[b + 1] - P2[a + 1], P2[b + 2] - P2[a + 2]], v = [P2[c] - P2[a], P2[c + 1] - P2[a + 1], P2[c + 2] - P2[a + 2]];
  const f = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
  for (const o of [a, b, c]) for (let k = 0; k < 3; k++) nrm[o + k] += f[k];
}
for (let i = 0; i < nA; i++) { const k = [0, 1, 2].map((a) => Math.round(P2[i * 3 + a] * 1e5)).join(','); (byPos.get(k) ?? byPos.set(k, []).get(k)).push(i); }
for (const g of byPos.values()) { if (g.length < 2) continue; const sum = [0, 1, 2].map((k) => g.reduce((s, i) => s + nrm[i * 3 + k], 0)); for (const i of g) nrm.set(sum, i * 3); }
for (let i = 0; i < nrm.length; i += 3) { const l = Math.hypot(nrm[i], nrm[i + 1], nrm[i + 2]) || 1; nrm[i] /= l; nrm[i + 1] /= l; nrm[i + 2] /= l; }
const acc = (type, arr) => R.doc.createAccessor().setType(type).setArray(arr).setBuffer(R.p.getAttribute('POSITION').getBuffer());
R.p.setAttribute('POSITION', acc('VEC3', P2));
R.p.setAttribute('NORMAL', acc('VEC3', nrm));
R.p.setAttribute('TEXCOORD_0', acc('VEC2', Float32Array.from(UVS)));
for (const sem of R.p.listSemantics()) if (!['POSITION', 'NORMAL', 'TEXCOORD_0'].includes(sem)) R.p.setAttribute(sem, null);
R.p.setIndices(R.doc.createAccessor().setType('SCALAR').setArray(Uint32Array.from(IX)).setBuffer(R.p.getAttribute('POSITION').getBuffer()));
const all = tileBuf ? Buffer.concat([px, tileBuf]) : px;
R.tex.setImage(new Uint8Array(await sharp(all, { raw: { width: RW, height: RH + TH, channels: 3 } }).png().toBuffer())).setMimeType('image/png');
if (R.normalFlat) {
  const { data, w, h } = R.normalFlat, extra = Math.round((TH / RH) * h), ext = Buffer.alloc(w * extra * 3);
  for (let k = 0; k < ext.length; k += 3) (ext[k] = 128), (ext[k + 1] = 128), (ext[k + 2] = 255);
  R.p.getMaterial().getNormalTexture().setImage(new Uint8Array(await sharp(Buffer.concat([data, ext]), { raw: { width: w, height: h + extra, channels: 3 } }).png().toBuffer())).setMimeType('image/png');
}
if (R.mrFix) {
  const { data, w, h } = R.mrFix, extra = Math.round((TH / RH) * h), ext = Buffer.alloc(w * extra * 3);
  for (let k = 0; k < ext.length; k += 3) (ext[k] = data[0]), (ext[k + 1] = data[1]), (ext[k + 2] = data[2]);
  R.p.getMaterial().getMetallicRoughnessTexture().setImage(new Uint8Array(await sharp(Buffer.concat([data, ext]), { raw: { width: w, height: h + extra, channels: 3 } }).png().toBuffer())).setMimeType('image/png');
}
fs.mkdirSync(outDir, { recursive: true });
await io.write(path.join(outDir, 'replica.glb'), R.doc);
fs.writeFileSync(path.join(outDir, 'appearance.json'), JSON.stringify(R.app));
console.log(`${outDir}: replica.glb + appearance.json`);
