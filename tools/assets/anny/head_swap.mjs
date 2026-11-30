// Our reference head on a downloaded nude body (owner, 2026-11-30: the nude bodies' faces must be our references',
// the invented people of refs/ai made with Higgsfield, the same as the default bodies', one to one; not the
// downloaded model's). Both are OpenSculptBoy handoffs (replica.glb + appearance.json with face landmarks).
//  - The reference is placed on the body by the face landmarks (a similarity: turned, moved and scaled as one).
//  - Both are cut by a plane 1 cm under the chin (the triangles across it split): the body keeps what is under it,
//    the reference its head over it, as it is (its mesh, its texture). The body's neck is eased to the reference's
//    over the 5 cm under the cut, and the two cut rings are zipped by a band. (Drawing the body's own head onto the
//    reference's surface folded its lips, nostrils and lids inside out; laying one neck over the other, the two
//    crossed: flaps, gaps and a ragged collar in the game.)
//  - The reference head's uv islands are packed into a tile under the body's colour map at their size; the body's
//    map is toned to the reference's skin, and the reference's neck just over the cut fades to the body's colour.
// The result is a new handoff for ref_body.mjs, its face landmarks the reference's as placed. For a model with its
// own hair (Nora), the hair goes with its head.
//
//   node tools/assets/anny/head_swap.mjs <nude body handoff dir> <reference handoff dir> <out handoff dir>
import fs from 'node:fs';
import path from 'node:path';
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import sharp from 'sharp';

const [bodyDir, refDir, outDir] = process.argv.slice(2);
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS);
const FACE = ['eye_outer_r', 'eye_inner_r', 'eye_inner_l', 'eye_outer_l', 'nose_tip', 'mouth_corner_r', 'mouth_corner_l', 'chin'];
const load = async (dir) => {
  const doc = await io.read(path.join(dir, 'replica.glb'));
  const p = doc.getRoot().listMeshes()[0].listPrimitives()[0];
  const tex = p.getMaterial().getBaseColorTexture();
  const img = await sharp(Buffer.from(tex.getImage())).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const app = JSON.parse(fs.readFileSync(path.join(dir, 'appearance.json'), 'utf8'));
  return { doc, p, tex, img, app, lm: app.landmarks, pos: Float32Array.from(p.getAttribute('POSITION').getArray()), uv: Float32Array.from(p.getAttribute('TEXCOORD_0').getArray()), ix: Uint32Array.from(p.getIndices().getArray()) };
};
const B = await load(bodyDir), R = await load(refDir);
for (const k of FACE) if (!B.lm[k] || !R.lm[k]) throw new Error(`landmark ${k} missing`);

// 1. The similarity taking the reference's face landmarks onto the body's (Umeyama).
const sim = (() => {
  const P = FACE.map((k) => R.lm[k]), Q = FACE.map((k) => B.lm[k]), n = P.length;
  const mp = [0, 1, 2].map((a) => P.reduce((s, p) => s + p[a], 0) / n), mq = [0, 1, 2].map((a) => Q.reduce((s, p) => s + p[a], 0) / n);
  const C = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  let vp = 0;
  for (let i = 0; i < n; i++) for (let a = 0; a < 3; a++) { vp += (P[i][a] - mp[a]) ** 2; for (let b = 0; b < 3; b++) C[a][b] += (Q[i][a] - mq[a]) * (P[i][b] - mp[b]); }
  // Rotation from the cross-covariance by polar decomposition (Newton iterations of R = (R + R^-T) / 2).
  let Rm = C.map((r) => r.slice());
  const inv = (M) => { const [a, b, c] = M, d = a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0]) + a[2] * (b[0] * c[1] - b[1] * c[0]); return [[(b[1] * c[2] - b[2] * c[1]) / d, (a[2] * c[1] - a[1] * c[2]) / d, (a[1] * b[2] - a[2] * b[1]) / d], [(b[2] * c[0] - b[0] * c[2]) / d, (a[0] * c[2] - a[2] * c[0]) / d, (a[2] * b[0] - a[0] * b[2]) / d], [(b[0] * c[1] - b[1] * c[0]) / d, (a[1] * c[0] - a[0] * c[1]) / d, (a[0] * b[1] - a[1] * b[0]) / d]]; };
  for (let it = 0; it < 30; it++) { const I = inv(Rm); Rm = Rm.map((r, i) => r.map((v, j) => (v + I[j][i]) / 2)); }
  let tr = 0;
  for (let a = 0; a < 3; a++) for (let b = 0; b < 3; b++) tr += Rm[a][b] * C[a][b];
  const s = tr / vp;
  const t = [0, 1, 2].map((a) => mq[a] - s * (Rm[a][0] * mp[0] + Rm[a][1] * mp[1] + Rm[a][2] * mp[2]));
  const f = (p) => [0, 1, 2].map((a) => s * (Rm[a][0] * p[0] + Rm[a][1] * p[1] + Rm[a][2] * p[2]) + t[a]);
  const err = FACE.map((k) => Math.hypot(...f(R.lm[k]).map((v, a) => v - B.lm[k][a])) * 1000);
  return { f, s, err };
})();
console.log(`placed: scale ${sim.s.toFixed(3)}, landmarks off by ${sim.err.map((e) => e.toFixed(0)).join('/')} mm (the two faces' own differences)`);

const ss = (e0, e1, x) => { const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0))); return t * t * (3 - 2 * t); };

// 2. The cut: a plane 1 cm under the body's chin, where both are a plain tube of neck. Both meshes are cut exactly
// along it (the triangles across it split, new vertices on it), so each ends in a clean ring there, and the two rings
// are zipped. (Cut along whole triangles the edges were ragged, and laid one over the other, they crossed: flaps,
// gaps and a dark ragged collar in the game.)
const cutY = B.lm.chin[1] - Number(process.env.CUT ?? 0.01);
function clip(P0, UV0, ix, above) {
  const P = Array.from(P0), UV = Array.from(UV0), out = [], made = new Map();
  const side = (i) => (P[i * 3 + 1] >= cutY) === above;
  const at = (a, b) => {
    const k = a < b ? a + '_' + b : b + '_' + a;
    if (made.has(k)) return made.get(k);
    const f = (cutY - P[a * 3 + 1]) / (P[b * 3 + 1] - P[a * 3 + 1]), n = P.length / 3;
    P.push(P[a * 3] + (P[b * 3] - P[a * 3]) * f, cutY, P[a * 3 + 2] + (P[b * 3 + 2] - P[a * 3 + 2]) * f);
    UV.push(UV[a * 2] + (UV[b * 2] - UV[a * 2]) * f, UV[a * 2 + 1] + (UV[b * 2 + 1] - UV[a * 2 + 1]) * f);
    made.set(k, n);
    return n;
  };
  for (let t = 0; t < ix.length; t += 3) {
    const v = [ix[t], ix[t + 1], ix[t + 2]], s = v.map(side);
    if (s.every(Boolean)) { out.push(...v); continue; }
    if (!s.some(Boolean)) continue;
    // (Sutherland-Hodgman on the plane, then a fan: the winding kept.)
    const poly = [];
    for (let e = 0; e < 3; e++) {
      const a = v[e], b = v[(e + 1) % 3];
      if (s[e]) poly.push(a);
      if (s[e] !== s[(e + 1) % 3]) poly.push(at(a, b));
    }
    for (let k = 1; k + 1 < poly.length; k++) out.push(poly[0], poly[k], poly[k + 1]);
  }
  return { P: Float32Array.from(P), UV: Float32Array.from(UV), ix: out };
}
const RP0 = new Float32Array(R.pos.length);
for (let i = 0; i < R.pos.length; i += 3) RP0.set(sim.f([R.pos[i], R.pos[i + 1], R.pos[i + 2]]), i);
const bc = clip(B.pos, B.uv, B.ix, false), rc = clip(RP0, R.uv, R.ix, true);
const NP = bc.P, BUV = bc.UV, RP = rc.P, RUV = rc.UV;
let bTris = bc.ix;
const rTris = rc.ix;
const nB = NP.length / 3;
// The cut rings: the open edges' vertices on the plane, in each (by position: uv seams split vertices).
function ring(P, tris) {
  const key = (i) => [0, 1, 2].map((a) => Math.round(P[i * 3 + a] * 1e5)).join(','), rep = new Map(), id = (i) => { const k = key(i); if (!rep.has(k)) rep.set(k, i); return rep.get(k); };
  const ec = new Map();
  for (let t = 0; t < tris.length; t += 3) for (let e = 0; e < 3; e++) { const a = id(tris[t + e]), b = id(tris[t + (e + 1) % 3]), k = a < b ? a + '_' + b : b + '_' + a; ec.set(k, (ec.get(k) ?? 0) + 1); }
  const adj = new Map();
  for (const [k, c] of ec) {
    if (c !== 1) continue;
    const [a, b] = k.split('_').map(Number);
    if (Math.abs(P[a * 3 + 1] - cutY) > 1e-6 || Math.abs(P[b * 3 + 1] - cutY) > 1e-6) continue;
    (adj.get(a) ?? adj.set(a, []).get(a)).push(b);
    (adj.get(b) ?? adj.set(b, []).get(b)).push(a);
  }
  // (Every open-edge vertex on the plane round the neck, not one loop: a ring broken in pieces, as a mesh's seams
  // or folds leave it, gave a zip that stopped short, a hole under the jaw. The zip orders them by angle.)
  const c = [0, 2].map((a) => { const v = [...adj.keys()]; return v.reduce((s2, i) => s2 + P[i * 3 + a], 0) / (v.length || 1); });
  return [...adj.keys()].filter((i) => Math.hypot(P[i * 3] - c[0], P[i * 3 + 2] - c[1]) < 0.12);
}
const bRing = ring(NP, bTris), rRing = ring(RP, rTris);
if (bRing.length < 8 || rRing.length < 8) throw new Error(`cut rings not found (${bRing.length}, ${rRing.length} vertices)`);
const centre = (P, L) => [0, 2].map((a) => L.reduce((s2, i) => s2 + P[i * 3 + a], 0) / L.length);
const cB = centre(NP, bRing), cR = centre(RP, rRing);
const ang = (x, z, c) => Math.atan2(x - c[0], z - c[1]);
// (How much of the way round each ring goes: a ring broken in pieces left the zip short, a hole under the jaw.)
const gap = (P, L, c) => { const a = L.map((i) => ang(P[i * 3], P[i * 3 + 2], c)).sort((x, y) => x - y); let g = a[0] + 2 * Math.PI - a[a.length - 1]; for (let k = 1; k < a.length; k++) g = Math.max(g, a[k] - a[k - 1]); return (g * 180) / Math.PI; };
console.log(`rings: widest gap round them ${gap(NP, bRing, cB).toFixed(0)} / ${gap(RP, rRing, cR).toFixed(0)} degrees`);
const NS = 36, sector = (a) => ((Math.floor(((a + Math.PI) / (2 * Math.PI)) * NS) % NS) + NS) % NS;
function radii(P, L, c) {
  const s2 = new Array(NS).fill(0), n = new Array(NS).fill(0);
  for (const i of L) { const k = sector(ang(P[i * 3], P[i * 3 + 2], c)); s2[k] += Math.hypot(P[i * 3] - c[0], P[i * 3 + 2] - c[1]); n[k]++; }
  const r = s2.map((v, k) => (n[k] ? v / n[k] : NaN));
  for (let pass = 0; pass < NS; pass++) for (let k = 0; k < NS; k++) if (isNaN(r[k])) { const a = r[(k + NS - 1) % NS], b = r[(k + 1) % NS]; r[k] = !isNaN(a) && !isNaN(b) ? (a + b) / 2 : !isNaN(a) ? a : b; }
  return r;
}
const rAt = (r, a) => { const f = ((a + Math.PI) / (2 * Math.PI)) * NS - 0.5, k0 = ((Math.floor(f) % NS) + NS) % NS, k1 = (k0 + 1) % NS, w = f - Math.floor(f); return r[k0] * (1 - w) + r[k1] * w; };
const rB = radii(NP, bRing, cB), rR = radii(RP, rRing, cR);
const across = (r) => ((r.reduce((a, b) => a + b, 0) / NS) * 200).toFixed(1);
console.log(`neck: cut at ${cutY.toFixed(3)} m, the body's ${across(rB)} cm across, the reference's ${across(rR)} cm (rings of ${bRing.length}/${rRing.length} vertices)`);
// The body's neck eased to the reference's over the 5 cm under the cut (width and centre, round it; fading out from
// 1.2x its radius to 1.8x, so the shoulders keep theirs): its ring then meets the reference's.
for (let i = 0; i < nB; i++) {
  const y = NP[i * 3 + 1], t = ss(cutY - 0.05, cutY, y);
  if (!t) continue;
  const x = NP[i * 3], z = NP[i * 3 + 2], a = ang(x, z, cB), r = Math.hypot(x - cB[0], z - cB[1]), tr = t * (1 - ss(1.2, 1.8, r / rAt(rB, a)));
  if (!tr) continue;
  const k = 1 + (rAt(rR, a) / rAt(rB, a) - 1) * tr, c = [cB[0] + (cR[0] - cB[0]) * tr, cB[1] + (cR[1] - cB[1]) * tr];
  NP[i * 3] = c[0] + (x - cB[0]) * k;
  NP[i * 3 + 2] = c[1] + (z - cB[1]) * k;
}

// 3. The reference head's uv islands, packed into a tile under the body's map at their size (smaller if they
// wouldn't fit a tile as tall as the map is wide).
const BW = B.img.info.width, BH = B.img.info.height, RW = R.img.info.width, RH = R.img.info.height;
const rUsed = [...new Set(rTris)];
const parent = new Map(rUsed.map((i) => [i, i])), find = (i) => { while (parent.get(i) !== i) { parent.set(i, parent.get(parent.get(i))); i = parent.get(i); } return i; };
for (let t = 0; t < rTris.length; t += 3) { const a = find(rTris[t]); for (const v of [rTris[t + 1], rTris[t + 2]]) { const b = find(v); if (a !== b) parent.set(b, a); } }
const islands = new Map();
for (const i of rUsed) {
  const r = find(i), u = (RUV[i * 2] - Math.floor(RUV[i * 2])) * RW, v = (RUV[i * 2 + 1] - Math.floor(RUV[i * 2 + 1])) * RH;
  const b = islands.get(r) ?? islands.set(r, { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity }).get(r);
  b.x0 = Math.min(b.x0, u); b.y0 = Math.min(b.y0, v); b.x1 = Math.max(b.x1, u); b.y1 = Math.max(b.y1, v);
}
const rects = [...islands.entries()].map(([r, b]) => ({ r, x0: Math.max(0, Math.floor(b.x0) - 3), y0: Math.max(0, Math.floor(b.y0) - 3), x1: Math.min(RW, Math.ceil(b.x1) + 3), y1: Math.min(RH, Math.ceil(b.y1) + 3) })).map((q) => ({ ...q, w: Math.max(1, q.x1 - q.x0), h: Math.max(1, q.y1 - q.y0) }));
let scale = 1, TH = 0;
for (let tries = 0; tries < 40; tries++) {
  rects.sort((a, b) => b.h - a.h);
  let x = 0, y = 0, rowH = 0;
  for (const q of rects) { const w = Math.ceil(q.w * scale) + 2, h = Math.ceil(q.h * scale) + 2; if (x + w > BW) { x = 0; y += rowH; rowH = 0; } q.px = x + 1; q.py = y + 1; x += w; rowH = Math.max(rowH, h); }
  TH = y + rowH;
  if (TH <= BW) break;
  scale *= 0.93;
}
// (And 8 rows under it for the zip's band: see 5.)
const ZY = Math.ceil(TH / 4) * 4;
TH = ZY + 8;
const H2 = BH + TH;
console.log(`uv: ${rects.length} islands of the reference's head packed into ${BW}x${TH} under the map, at ${(scale * 100).toFixed(0)}% of their size`);
const comps = [];
for (const q of rects) {
  const w = Math.max(1, Math.round(q.w * scale)), h = Math.max(1, Math.round(q.h * scale));
  const buf = await sharp(R.img.data, { raw: { width: RW, height: RH, channels: 3 } }).extract({ left: q.x0, top: q.y0, width: q.w, height: q.h }).resize(w, h).raw().toBuffer();
  comps.push({ input: buf, raw: { width: w, height: h, channels: 3 }, left: q.px, top: q.py });
}
const rect = new Map(rects.map((q) => [q.r, q]));
const tilePx = (i) => { const q = rect.get(find(i)), u = (RUV[i * 2] - Math.floor(RUV[i * 2])) * RW, v = (RUV[i * 2 + 1] - Math.floor(RUV[i * 2 + 1])) * RH; return [q.px + (u - q.x0) * scale, q.py + (v - q.y0) * scale]; };
const tileUV = (i) => { const [x, y] = tilePx(i); return [x / BW, (BH + y) / H2]; };

// 4. The tone: the body's skin near the cut to the reference's near it (red over green over blue texels only).
const texel = (img, W2, H3, u, v) => { const x = Math.min(W2 - 1, Math.floor((u - Math.floor(u)) * W2)), y = Math.min(H3 - 1, Math.floor((v - Math.floor(v)) * H3)), o = (y * W2 + x) * 3; return [img[o], img[o + 1], img[o + 2]]; };
const skinMean = (L, img, W2, H3, uvs) => { const m = [0, 0, 0]; let n = 0; for (const i of L) { const c = texel(img, W2, H3, uvs[i * 2], uvs[i * 2 + 1]); if (!(c[0] > c[1] && c[1] > c[2] && c[2] > 20)) continue; for (let k = 0; k < 3; k++) m[k] += c[k]; n++; } return n ? m.map((v) => v / n) : null; };
const band = (P, n, lo, hi) => { const L = []; for (let i = 0; i < n; i++) if (P[i * 3 + 1] > lo && P[i * 3 + 1] < hi) L.push(i); return L; };
const mB = skinMean(band(NP, nB, cutY - 0.04, cutY), B.img.data, BW, BH, BUV), mR = skinMean(band(RP, RP.length / 3, cutY, cutY + 0.02), R.img.data, RW, RH, RUV);
const gain = mB && mR ? mR.map((v, k) => v / mB[k]) : [1, 1, 1];
console.log(`tone: the body x ${gain.map((g) => g.toFixed(2)).join(', ')} to meet the reference's skin at the neck`);
const bodyBuf = Buffer.from(B.img.data);
for (let o = 0; o < bodyBuf.length; o += 3) for (let k = 0; k < 3; k++) bodyBuf[o + k] = Math.min(255, Math.round(B.img.data[o + k] * gain[k]));
const ground = mR ?? [150, 120, 100];
const tileBuf = await sharp({ create: { width: BW, height: TH, channels: 3, background: { r: Math.round(ground[0]), g: Math.round(ground[1]), b: Math.round(ground[2]) } } }).composite(comps).removeAlpha().raw().toBuffer();
let neckCol = () => null;
// The reference's neck over the cut (2 cm of it, not the face) going over to the body's colour at the cut, by angle
// round it: its map bakes a shadow under the jaw, a dark collar on the lighter neck.
{
  const NA = 36, sum = Array.from({ length: NA }, () => [0, 0, 0, 0]);
  for (let i = 0; i < nB; i++) {
    const y = NP[i * 3 + 1];
    if (y < cutY - 0.025 || y > cutY) continue;
    const c = texel(bodyBuf, BW, BH, BUV[i * 2], BUV[i * 2 + 1]);
    if (!(c[0] > c[1] && c[1] > c[2])) continue;
    const k = Math.floor(((ang(NP[i * 3], NP[i * 3 + 2], cR) + Math.PI) / (2 * Math.PI)) * NA) % NA;
    for (let a = 0; a < 3; a++) sum[k][a] += c[a];
    sum[k][3]++;
  }
  const mean = sum.map((e) => (e[3] ? e.slice(0, 3).map((v) => v / e[3]) : null));
  for (let pass = 0; pass < NA; pass++) for (let k = 0; k < NA; k++) if (!mean[k]) mean[k] = mean[(k + 1) % NA] ?? mean[(k + NA - 1) % NA];
  const bodyCol = (neckCol = (a) => { const f = ((a + Math.PI) / (2 * Math.PI)) * NA - 0.5, k0 = ((Math.floor(f) % NA) + NA) % NA, k1 = (k0 + 1) % NA, w = f - Math.floor(f); return mean[k0] && mean[k1] ? [0, 1, 2].map((c) => mean[k0][c] * (1 - w) + mean[k1][c] * w) : null; });
  const done = new Uint8Array(BW * TH);
  let faded = 0;
  for (let t = 0; t < rTris.length; t += 3) {
    const ids = [rTris[t], rTris[t + 1], rTris[t + 2]];
    if (!ids.some((i) => RP[i * 3 + 1] < cutY + 0.02)) continue;
    const T = ids.map(tilePx), d = (T[1][0] - T[0][0]) * (T[2][1] - T[0][1]) - (T[1][1] - T[0][1]) * (T[2][0] - T[0][0]);
    if (Math.abs(d) < 1e-9) continue;
    const m = 1.5 / Math.sqrt(Math.abs(d));
    const x0 = Math.max(0, Math.floor(Math.min(...T.map((q) => q[0])) - 1)), x1 = Math.min(BW - 1, Math.ceil(Math.max(...T.map((q) => q[0])) + 1));
    const y0 = Math.max(0, Math.floor(Math.min(...T.map((q) => q[1])) - 1)), y1 = Math.min(TH - 1, Math.ceil(Math.max(...T.map((q) => q[1])) + 1));
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
      if (done[y * BW + x]) continue;
      const X = x + 0.5, Y = y + 0.5;
      const w0 = ((T[1][0] - X) * (T[2][1] - Y) - (T[1][1] - Y) * (T[2][0] - X)) / d, w1 = ((T[2][0] - X) * (T[0][1] - Y) - (T[2][1] - Y) * (T[0][0] - X)) / d, w2 = 1 - w0 - w1;
      if (w0 < -m || w1 < -m || w2 < -m) continue;
      const bw = [w0, w1, w2].map((w) => Math.max(0, w)), sw = bw[0] + bw[1] + bw[2] || 1;
      const p = [0, 1, 2].map((k) => (bw[0] * RP[ids[0] * 3 + k] + bw[1] * RP[ids[1] * 3 + k] + bw[2] * RP[ids[2] * 3 + k]) / sw);
      const wt = 1 - ss(cutY, cutY + 0.02, p[1]), col = wt > 0 ? bodyCol(ang(p[0], p[2], cR)) : null;
      if (!col) continue;
      const o = (y * BW + x) * 3;
      for (let k = 0; k < 3; k++) tileBuf[o + k] = Math.round(tileBuf[o + k] + (col[k] - tileBuf[o + k]) * wt);
      done[y * BW + x] = 1;
      faded++;
    }
  }
  console.log(`neck: ${faded} texels of the reference's neck over the cut going over to the body's colour`);
}

// The tile's gaps (between the islands, the reference map's own background in their boxes) filled from the
// islands' texels: in the smaller mips they bled in as light streaks on the scalp.
{
  const cov = new Uint8Array(BW * TH);
  for (let t = 0; t < rTris.length; t += 3) {
    const T = [rTris[t], rTris[t + 1], rTris[t + 2]].map(tilePx), d = (T[1][0] - T[0][0]) * (T[2][1] - T[0][1]) - (T[1][1] - T[0][1]) * (T[2][0] - T[0][0]);
    if (Math.abs(d) < 1e-9) continue;
    const m = 1.5 / Math.sqrt(Math.abs(d));
    const x0 = Math.max(0, Math.floor(Math.min(...T.map((q) => q[0])) - 1)), x1 = Math.min(BW - 1, Math.ceil(Math.max(...T.map((q) => q[0])) + 1));
    const y0 = Math.max(0, Math.floor(Math.min(...T.map((q) => q[1])) - 1)), y1 = Math.min(ZY - 1, Math.ceil(Math.max(...T.map((q) => q[1])) + 1));
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
      const X = x + 0.5, Y = y + 0.5, w0 = ((T[1][0] - X) * (T[2][1] - Y) - (T[1][1] - Y) * (T[2][0] - X)) / d, w1 = ((T[2][0] - X) * (T[0][1] - Y) - (T[2][1] - Y) * (T[0][0] - X)) / d;
      if (w0 >= -m && w1 >= -m && 1 - w0 - w1 >= -m) cov[y * BW + x] = 1;
    }
  }
  for (let pass = 0; pass < 64; pass++) {
    const add = [];
    for (let y = 0; y < ZY; y++) for (let x = 0; x < BW; x++) {
      if (cov[y * BW + x]) continue;
      let r = 0, g = 0, b = 0, n = 0;
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { const X = x + dx, Y = y + dy; if (X < 0 || Y < 0 || X >= BW || Y >= ZY || !cov[Y * BW + X]) continue; const j = (Y * BW + X) * 3; r += tileBuf[j]; g += tileBuf[j + 1]; b += tileBuf[j + 2]; n++; }
      if (n) add.push(y * BW + x, r / n, g / n, b / n);
    }
    if (!add.length) break;
    for (let k = 0; k < add.length; k += 4) { const i = add[k]; tileBuf[i * 3] = add[k + 1]; tileBuf[i * 3 + 1] = add[k + 2]; tileBuf[i * 3 + 2] = add[k + 3]; cov[i] = 1; }
  }
  // The zip's strip: the neck's colour at the cut by angle round it (u), as the reference's neck there was faded to.
  for (let x = 0; x < BW; x++) {
    const col = neckCol(((x + 0.5) / BW) * 2 * Math.PI - Math.PI) ?? ground;
    for (let y = ZY; y < TH; y++) for (let k = 0; k < 3; k++) tileBuf[(y * BW + x) * 3 + k] = Math.round(col[k]);
  }
}

// 5. The mesh: the body under the cut, the reference's head over it (its own vertices, its uvs in the tile), and a
// band zipping the two rings by angle round the neck (on the head's side of the map: each body ring vertex doubled,
// with the uv of the nearest head ring vertex).
const POS = Array.from(NP), UVS = [];
for (let i = 0; i < nB; i++) UVS.push(BUV[i * 2], (BUV[i * 2 + 1] - Math.floor(BUV[i * 2 + 1])) * (BH / H2));
const IX = process.env.ONLY === 'ref' ? [] : [...bTris];
const rMap = new Map();
for (const i of rUsed) { rMap.set(i, POS.length / 3); POS.push(RP[i * 3], RP[i * 3 + 1], RP[i * 3 + 2]); UVS.push(...tileUV(i)); }
if (process.env.ONLY !== 'body') for (const i of rTris) IX.push(rMap.get(i));
{
  const cN = cR;
  const order = (P, L) => [...L].sort((i, j) => ang(P[i * 3], P[i * 3 + 2], cN) - ang(P[j * 3], P[j * 3 + 2], cN));
  const unwrap = (P, L) => { const o = []; for (const i of L) { let v = ang(P[i * 3], P[i * 3 + 2], cN); if (o.length) { while (v < o[o.length - 1] - Math.PI) v += 2 * Math.PI; while (v > o[o.length - 1] + Math.PI) v -= 2 * Math.PI; } o.push(v); } return o; };
  const A = order(NP, bRing), Bq = order(RP, rRing), uA = unwrap(NP, A), uB = unwrap(RP, Bq);
  // (Both rings doubled for it, uv'd on the zip's strip by angle: a band across the head's islands smeared them.)
  const stripV = (P, i) => { const n = POS.length / 3, u = (ang(P[i * 3], P[i * 3 + 2], cR) + Math.PI) / (2 * Math.PI); POS.push(P[i * 3], P[i * 3 + 1], P[i * 3 + 2]); UVS.push(Math.min(1 - 0.5 / BW, Math.max(0.5 / BW, u)), (BH + ZY + 4) / H2); return n; };
  const dup = A.map((i) => stripV(NP, i)), headV = Bq.map((j) => stripV(RP, j)), nA = dup.length, nH = headV.length;
  const atA = (k) => (k < nA ? uA[k] : uA[k - nA] + 2 * Math.PI), atB = (k) => (k < nH ? uB[k] : uB[k - nH] + 2 * Math.PI);
  const zip = [];
  let ia = 0, ib = 0;
  while (ia < nA || ib < nH) {
    const a0 = dup[ia % nA], b0 = headV[ib % nH];
    if (ib >= nH || (ia < nA && atA(ia + 1) <= atB(ib + 1))) { zip.push(a0, dup[(ia + 1) % nA], b0); ia++; }
    else { zip.push(a0, headV[(ib + 1) % nH], b0); ib++; }
  }
  // (Outward: flipped if its faces point at the axis.)
  let outw = 0;
  for (let t = 0; t < zip.length; t += 3) {
    const f = (o) => [POS[o * 3], POS[o * 3 + 1], POS[o * 3 + 2]], [p0, p1, p2] = [f(zip[t]), f(zip[t + 1]), f(zip[t + 2])];
    const u = p1.map((v, k) => v - p0[k]), v = p2.map((w, k) => w - p0[k]), n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
    outw += Math.sign(n[0] * (p0[0] - cN[0]) + n[2] * (p0[2] - cN[1]));
  }
  if (outw < 0) for (let t = 0; t < zip.length; t += 3) [zip[t + 1], zip[t + 2]] = [zip[t + 2], zip[t + 1]];
  if (!process.env.ONLY) IX.push(...zip);
  console.log(`mesh: the body's ${bTris.length / 3} triangles under the cut, the head's ${rTris.length / 3} over it, zipped by ${zip.length / 3}`);
}

// 6. Out: the new handoff (smooth normals, one per position).
const NPA = Float32Array.from(POS), nAll = NPA.length / 3, nrm = new Float32Array(NPA.length), byPos = new Map();
for (let t = 0; t < IX.length; t += 3) {
  const [a, b, c] = [IX[t] * 3, IX[t + 1] * 3, IX[t + 2] * 3];
  const u = [NPA[b] - NPA[a], NPA[b + 1] - NPA[a + 1], NPA[b + 2] - NPA[a + 2]], v = [NPA[c] - NPA[a], NPA[c + 1] - NPA[a + 1], NPA[c + 2] - NPA[a + 2]];
  const f = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
  for (const o of [a, b, c]) for (let k = 0; k < 3; k++) nrm[o + k] += f[k];
}
for (let i = 0; i < nAll; i++) { const k = [0, 1, 2].map((a) => Math.round(NPA[i * 3 + a] * 1e5)).join(','); (byPos.get(k) ?? byPos.set(k, []).get(k)).push(i); }
for (const g of byPos.values()) { if (g.length < 2) continue; const sum = [0, 1, 2].map((k) => g.reduce((s2, i) => s2 + nrm[i * 3 + k], 0)); for (const i of g) nrm.set(sum, i * 3); }
for (let i = 0; i < nrm.length; i += 3) { const l = Math.hypot(nrm[i], nrm[i + 1], nrm[i + 2]) || 1; nrm[i] /= l; nrm[i + 1] /= l; nrm[i + 2] /= l; }
const acc = (type, arr) => B.doc.createAccessor().setType(type).setArray(arr).setBuffer(B.p.getAttribute('POSITION').getBuffer());
B.p.setAttribute('POSITION', acc('VEC3', NPA));
B.p.setAttribute('NORMAL', acc('VEC3', nrm));
B.p.setAttribute('TEXCOORD_0', acc('VEC2', Float32Array.from(UVS)));
for (const sem of B.p.listSemantics()) if (!['POSITION', 'NORMAL', 'TEXCOORD_0'].includes(sem)) B.p.setAttribute(sem, null);
B.p.setIndices(B.doc.createAccessor().setType('SCALAR').setArray(Uint32Array.from(IX)).setBuffer(B.p.getAttribute('POSITION').getBuffer()));
const px = Buffer.concat([bodyBuf, tileBuf]);
B.tex.setImage(new Uint8Array(await sharp(px, { raw: { width: BW, height: H2, channels: 3 } }).png().toBuffer())).setMimeType('image/png');
fs.mkdirSync(outDir, { recursive: true });
await io.write(path.join(outDir, 'replica.glb'), B.doc);
const lm = { ...B.lm };
for (const k of FACE) lm[k] = sim.f(R.lm[k]).map((v) => +v.toFixed(4));
fs.writeFileSync(path.join(outDir, 'appearance.json'), JSON.stringify({ ...B.app, landmarks: lm }));
console.log(`${outDir}: replica.glb + appearance.json`);
