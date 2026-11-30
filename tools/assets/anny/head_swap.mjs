// Our reference head on a downloaded nude body (owner, 2026-11-30: the nude bodies' faces must be our references',
// the invented people of refs/ai made with Higgsfield, the same as the default bodies'; not the downloaded model's).
// Both are OpenSculptBoy handoffs (replica.glb + appearance.json with face landmarks). The reference head is placed
// on the body's by the face landmarks (a similarity: turned, moved and scaled as one, its shape kept), the body's
// head mesh is drawn onto its surface (closest points, fading out down the neck), and the body's colour map takes
// the reference's skin there, baked texel by texel from the reference's map; the rest of the body is toned to the
// reference's skin (the face stays as it is). The result is a new handoff for ref_body.mjs, its face landmarks the
// reference's as placed.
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

// 2. The reference's head, placed (its triangles from above the chin's level less 9 cm: the head and upper neck).
const rChinY = R.lm.chin[1];
const RP = new Float32Array(R.pos.length);
for (let i = 0; i < R.pos.length; i += 3) RP.set(sim.f([R.pos[i], R.pos[i + 1], R.pos[i + 2]]), i);
const tris = [];
for (let t = 0; t < R.ix.length; t += 3) if ([0, 1, 2].some((k) => R.pos[R.ix[t + k] * 3 + 1] > rChinY - 0.09)) tris.push(t);
// A grid of them (2 cm cells) for closest-point queries.
const G = 0.02, grid = new Map(), key = (x, y, z) => `${Math.floor(x / G)},${Math.floor(y / G)},${Math.floor(z / G)}`;
for (const t of tris) {
  const v = [0, 1, 2].map((k) => R.ix[t + k] * 3), lo = [0, 1, 2].map((a) => Math.min(...v.map((o) => RP[o + a]))), hi = [0, 1, 2].map((a) => Math.max(...v.map((o) => RP[o + a])));
  for (let x = Math.floor(lo[0] / G); x <= Math.floor(hi[0] / G); x++) for (let y = Math.floor(lo[1] / G); y <= Math.floor(hi[1] / G); y++) for (let z = Math.floor(lo[2] / G); z <= Math.floor(hi[2] / G); z++) {
    const k = `${x},${y},${z}`;
    (grid.get(k) ?? grid.set(k, []).get(k)).push(t);
  }
}
// Closest point on a triangle (Ericson), as barycentrics.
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
const V = (o) => [RP[o], RP[o + 1], RP[o + 2]];
function closest(p) {
  let best = null, bd = Infinity;
  const cx = Math.floor(p[0] / G), cy = Math.floor(p[1] / G), cz = Math.floor(p[2] / G);
  for (let r = 0; r <= 6 && (best === null || bd > ((r - 1) * G) ** 2); r++) {
    for (let x = cx - r; x <= cx + r; x++) for (let y = cy - r; y <= cy + r; y++) for (let z = cz - r; z <= cz + r; z++) {
      if (Math.max(Math.abs(x - cx), Math.abs(y - cy), Math.abs(z - cz)) !== r) continue;
      for (const t of grid.get(`${x},${y},${z}`) ?? []) {
        const a = V(R.ix[t] * 3), b = V(R.ix[t + 1] * 3), c = V(R.ix[t + 2] * 3), w = closestTri(p, a, b, c);
        const q = [0, 1, 2].map((k) => w[0] * a[k] + w[1] * b[k] + w[2] * c[k]), d = (q[0] - p[0]) ** 2 + (q[1] - p[1]) ** 2 + (q[2] - p[2]) ** 2;
        if (d < bd) (bd = d), (best = { t, w, q });
      }
    }
  }
  return best && { ...best, d: Math.sqrt(bd) };
}

// 3. The body's head drawn onto the reference's: full above the chin's level less 3 cm, fading out to 8 cm below
// it (the neck), along the body's own surface.
const bChinY = B.lm.chin[1], ss = (e0, e1, x) => { const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0))); return t * t * (3 - 2 * t); };
const nV = B.pos.length / 3, W = new Float32Array(nV), NP = Float32Array.from(B.pos), hit = new Array(nV);
let moved = 0, far = 0, hair = 0;
const HAIR = Number(process.env.HAIR ?? 0.012);
for (let i = 0; i < nV; i++) {
  const y = B.pos[i * 3 + 1];
  W[i] = ss(bChinY - 0.08, bChinY - 0.03, y);
  if (!W[i]) continue;
  const p = [B.pos[i * 3], y, B.pos[i * 3 + 2]], c = closest(p);
  if (!c) { W[i] = 0; continue; }
  hit[i] = c;
  if (c.d > 0.04) far++;
  // Standing off the head (the model's own hair: cards and locks over 1.2 cm off it): drawn all the way, 2 mm under
  // the reference's skin, so the skin's layer covers it (drawn part way it lay over the face as a creased second
  // layer: a fringe over an eye, locks along the jaw; taken out, the model's scalp under it was missing).
  if (c.d > HAIR && W[i] > 0.5) {
    const o = [0, 1, 2].map((k) => R.ix[c.t + k] * 3), a = V(o[0]), b = V(o[1]), cc = V(o[2]);
    const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], v = [cc[0] - a[0], cc[1] - a[1], cc[2] - a[2]];
    const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]], l = Math.hypot(...n) || 1;
    W[i] = 1;
    for (let k = 0; k < 3; k++) NP[i * 3 + k] = c.q[k] - (n[k] / l) * 0.002;
    hair++;
  } else for (let k = 0; k < 3; k++) NP[i * 3 + k] = p[k] + (c.q[k] - p[k]) * W[i];
  moved++;
}
console.log(`head: ${moved} body vertices drawn onto the reference's head (${hair} of them standing off it, the model's hair, drawn under its skin; ${far} over 4 cm off)`);


// 4. The colour map: the head's texels from the reference's map (closest point of the drawn surface), blended by W;
// first the tone, so the body meets the head: the gain that brings the body's neck to the reference's there.
const bi = B.img, ri = R.img, BW = bi.info.width, BH = bi.info.height, RW = ri.info.width, RH = ri.info.height;
const sampleR = (u, v) => {
  const x = (u - Math.floor(u)) * RW - 0.5, y = (v - Math.floor(v)) * RH - 0.5, x0 = Math.max(0, Math.min(RW - 1, Math.floor(x))), y0 = Math.max(0, Math.min(RH - 1, Math.floor(y)));
  const x1 = Math.min(RW - 1, x0 + 1), y1 = Math.min(RH - 1, y0 + 1), fx = Math.min(1, Math.max(0, x - x0)), fy = Math.min(1, Math.max(0, y - y0));
  const g = (xx, yy, k) => ri.data[(yy * RW + xx) * 3 + k];
  return [0, 1, 2].map((k) => g(x0, y0, k) * (1 - fx) * (1 - fy) + g(x1, y0, k) * fx * (1 - fy) + g(x0, y1, k) * (1 - fx) * fy + g(x1, y1, k) * fx * fy);
};
const refUV = (c) => { const o = [0, 1, 2].map((k) => R.ix[c.t + k] * 2); return [0, 1].map((a) => c.w[0] * R.uv[o[0] + a] + c.w[1] * R.uv[o[1] + a] + c.w[2] * R.uv[o[2] + a]); };
// (The tone: the neck ring, where both are skin (red over green over blue: not the model's hair), each channel by
// the median of the ratios.)
const ratios = [[], [], []];
let nr = 0;
for (let i = 0; i < nV; i++) {
  if (!(W[i] > 0.15 && W[i] < 0.85) || !hit[i] || hit[i].d > 0.01) continue;
  const u = B.uv[i * 2], v = B.uv[i * 2 + 1], x = Math.min(BW - 1, Math.floor((u - Math.floor(u)) * BW)), y = Math.min(BH - 1, Math.floor((v - Math.floor(v)) * BH));
  const b = [0, 1, 2].map((k) => bi.data[(y * BW + x) * 3 + k]), r = sampleR(...refUV(hit[i]));
  if (!(b[0] > b[1] && b[1] > b[2] && r[0] > r[1] && r[1] > r[2] && b[2] > 20)) continue;
  for (let k = 0; k < 3; k++) ratios[k].push(r[k] / b[k]);
  nr++;
}
const gain = ratios.map((a) => (a.length ? a.sort((x, y) => x - y)[a.length >> 1] : 1));
console.log(`tone: body x ${gain.map((g) => g.toFixed(2)).join(', ')} to meet the reference's neck (${nr} samples)`);
const body = Buffer.from(bi.data);
for (let o = 0; o < body.length; o += 3) for (let k = 0; k < 3; k++) body[o + k] = Math.min(255, Math.round(bi.data[o + k] * gain[k]));
const sampleB = (u, v) => {
  const x = (u - Math.floor(u)) * BW - 0.5, y = (v - Math.floor(v)) * BH - 0.5, x0 = Math.max(0, Math.min(BW - 1, Math.floor(x))), y0 = Math.max(0, Math.min(BH - 1, Math.floor(y)));
  const x1 = Math.min(BW - 1, x0 + 1), y1 = Math.min(BH - 1, y0 + 1), fx = Math.min(1, Math.max(0, x - x0)), fy = Math.min(1, Math.max(0, y - y0));
  const g = (xx, yy, k) => body[(yy * BW + xx) * 3 + k];
  return [0, 1, 2].map((k) => g(x0, y0, k) * (1 - fx) * (1 - fy) + g(x1, y0, k) * fx * (1 - fy) + g(x0, y1, k) * (1 - fx) * fy + g(x1, y1, k) * fx * fy);
};
// The head gets its own tile under the map, unwrapped round the head's axis (a model's head and body may share
// texels: The Sims bodies mirror and overlap their islands, and the face baked into them spread over the chest).
// Its triangles (any corner drawn) take their own corners, uv'd onto the tile; the tile is baked from the
// reference's map, blended to the body's own colour (from its old uvs) down the neck by W.
const headT = [];
for (let t = 0; t < B.ix.length; t += 3) if ([0, 1, 2].some((k) => W[B.ix[t + k]] > 0)) headT.push(t);
let ax = 0, az = 0, na = 0, yLo = Infinity, yHi = -Infinity;
for (const t of headT) for (let k = 0; k < 3; k++) { const i = B.ix[t + k]; yLo = Math.min(yLo, NP[i * 3 + 1]); yHi = Math.max(yHi, NP[i * 3 + 1]); if (W[i] > 0.9) (ax += NP[i * 3]), (az += NP[i * 3 + 2]), na++; }
ax /= na || 1; az /= na || 1;
const TH = Math.round(BW / 2), H2 = BH + TH, U0 = -0.125, US = 1.25;
const tile = Buffer.alloc(BW * TH * 3), cov = new Uint8Array(BW * TH);
const POS = Array.from(NP), UVS = [], IX = Array.from(B.ix);
for (let i = 0; i < nV; i++) UVS.push(B.uv[i * 2], (B.uv[i * 2 + 1] - Math.floor(B.uv[i * 2 + 1])) * (BH / H2));
let nNew = nV, baked = 0;
for (const t of headT) {
  const ids = [B.ix[t], B.ix[t + 1], B.ix[t + 2]];
  let us = ids.map((i) => Math.atan2(NP[i * 3] - ax, NP[i * 3 + 2] - az) / (2 * Math.PI) + 0.5);
  if (Math.max(...us) - Math.min(...us) > 0.5) us = us.map((u) => (u < 0.5 ? u + 1 : u));
  if (Math.max(...us) > 1 - U0) us = us.map((u) => u - 1);
  const T = ids.map((i, k) => [((us[k] - U0) / US) * BW, (1 - (NP[i * 3 + 1] - yLo) / (yHi - yLo)) * (TH - 4) + 2]);
  for (let k = 0; k < 3; k++) {
    const i = ids[k];
    POS.push(NP[i * 3], NP[i * 3 + 1], NP[i * 3 + 2]);
    UVS.push(T[k][0] / BW, (BH + T[k][1]) / H2);
    IX[t + k] = nNew++;
  }
  const d = (T[1][0] - T[0][0]) * (T[2][1] - T[0][1]) - (T[1][1] - T[0][1]) * (T[2][0] - T[0][0]);
  if (Math.abs(d) < 1e-9) continue;
  const m = 1.5 / Math.sqrt(Math.abs(d));
  const x0 = Math.max(0, Math.floor(Math.min(...T.map((q) => q[0])) - 1)), x1 = Math.min(BW - 1, Math.ceil(Math.max(...T.map((q) => q[0])) + 1));
  const y0 = Math.max(0, Math.floor(Math.min(...T.map((q) => q[1])) - 1)), y1 = Math.min(TH - 1, Math.ceil(Math.max(...T.map((q) => q[1])) + 1));
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
    if (cov[y * BW + x]) continue;
    const X = x + 0.5, Y = y + 0.5;
    const w0 = ((T[1][0] - X) * (T[2][1] - Y) - (T[1][1] - Y) * (T[2][0] - X)) / d, w1 = ((T[2][0] - X) * (T[0][1] - Y) - (T[2][1] - Y) * (T[0][0] - X)) / d, w2 = 1 - w0 - w1;
    if (w0 < -m || w1 < -m || w2 < -m) continue;
    const bw = [w0, w1, w2].map((w) => Math.max(0, w)), sw = bw[0] + bw[1] + bw[2] || 1;
    const at = (arr, n, k) => (bw[0] * arr[ids[0] * n + k] + bw[1] * arr[ids[1] * n + k] + bw[2] * arr[ids[2] * n + k]) / sw;
    const p = [0, 1, 2].map((k) => at(NP, 3, k)), wt = (bw[0] * W[ids[0]] + bw[1] * W[ids[1]] + bw[2] * W[ids[2]]) / sw;
    // (The body's own colour here, from its old uvs: the triangle's own corners, not across a wrap.)
    const ou = ids.map((i) => [B.uv[i * 2], B.uv[i * 2 + 1]]);
    const own = Math.max(...ou.map((q) => q[0])) - Math.min(...ou.map((q) => q[0])) < 0.25 ? sampleB((bw[0] * ou[0][0] + bw[1] * ou[1][0] + bw[2] * ou[2][0]) / sw, (bw[0] * ou[0][1] + bw[1] * ou[1][1] + bw[2] * ou[2][1]) / sw) : sampleB(ou[0][0], ou[0][1]);
    const c = wt > 0 ? closest(p) : null;
    const col = c ? sampleR(...refUV(c)) : own;
    const o = (y * BW + x) * 3;
    for (let k = 0; k < 3; k++) tile[o + k] = Math.round(own[k] + (col[k] - own[k]) * (c ? wt : 0));
    cov[y * BW + x] = 1;
    baked++;
  }
}
// (The tile's gaps filled from its edges: the mips, and seams, take skin, not black.)
for (let pass = 0; pass < 24; pass++) {
  const add = [];
  for (let y = 0; y < TH; y++) for (let x = 0; x < BW; x++) {
    if (cov[y * BW + x]) continue;
    let r = 0, g = 0, b = 0, n = 0;
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { const X = x + dx, Y = y + dy; if (X < 0 || Y < 0 || X >= BW || Y >= TH || !cov[Y * BW + X]) continue; const j = (Y * BW + X) * 3; r += tile[j]; g += tile[j + 1]; b += tile[j + 2]; n++; }
    if (n) add.push(y * BW + x, r / n, g / n, b / n);
  }
  if (!add.length) break;
  for (let k = 0; k < add.length; k += 4) { const i = add[k]; tile[i * 3] = add[k + 1]; tile[i * 3 + 1] = add[k + 2]; tile[i * 3 + 2] = add[k + 3]; cov[i] = 1; }
}
const px = Buffer.concat([body, tile]);
console.log(`map: the head on its own tile (${BW}x${TH} under the ${BW}x${BH} map, ${headT.length} triangles), ${baked} texels baked from the reference's`);

// 5. Out: the new handoff.
const NPA = Float32Array.from(POS), nA = NPA.length / 3;
// (Smooth normals again, one per position: the uv seams and the head's own corners split the vertices.)
const nrm = new Float32Array(NPA.length), byPos = new Map();
for (let t = 0; t < IX.length; t += 3) {
  const [a, b, c] = [IX[t] * 3, IX[t + 1] * 3, IX[t + 2] * 3];
  const u = [NPA[b] - NPA[a], NPA[b + 1] - NPA[a + 1], NPA[b + 2] - NPA[a + 2]], v = [NPA[c] - NPA[a], NPA[c + 1] - NPA[a + 1], NPA[c + 2] - NPA[a + 2]];
  const f = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
  for (const o of [a, b, c]) for (let k = 0; k < 3; k++) nrm[o + k] += f[k];
}
for (let i = 0; i < nA; i++) { const k = [0, 1, 2].map((a) => Math.round(NPA[i * 3 + a] * 1e5)).join(','); (byPos.get(k) ?? byPos.set(k, []).get(k)).push(i); }
for (const g of byPos.values()) {
  if (g.length < 2) continue;
  const sum = [0, 1, 2].map((k) => g.reduce((s2, i) => s2 + nrm[i * 3 + k], 0));
  for (const i of g) nrm.set(sum, i * 3);
}
for (let i = 0; i < nrm.length; i += 3) { const l = Math.hypot(nrm[i], nrm[i + 1], nrm[i + 2]) || 1; nrm[i] /= l; nrm[i + 1] /= l; nrm[i + 2] /= l; }
const acc = (type, arr) => B.doc.createAccessor().setType(type).setArray(arr).setBuffer(B.p.getAttribute('POSITION').getBuffer());
B.p.setAttribute('POSITION', acc('VEC3', NPA));
B.p.setAttribute('NORMAL', acc('VEC3', nrm));
B.p.setAttribute('TEXCOORD_0', acc('VEC2', Float32Array.from(UVS)));
for (const sem of B.p.listSemantics()) if (!['POSITION', 'NORMAL', 'TEXCOORD_0'].includes(sem)) B.p.setAttribute(sem, null);
B.p.setIndices(B.doc.createAccessor().setType('SCALAR').setArray(Uint32Array.from(IX)).setBuffer(B.p.getAttribute('POSITION').getBuffer()));
B.tex.setImage(new Uint8Array(await sharp(px, { raw: { width: BW, height: H2, channels: 3 } }).png().toBuffer())).setMimeType('image/png');
fs.mkdirSync(outDir, { recursive: true });
await io.write(path.join(outDir, 'replica.glb'), B.doc);
const lm = { ...B.lm };
for (const k of FACE) lm[k] = sim.f(R.lm[k]).map((v) => +v.toFixed(4));
fs.writeFileSync(path.join(outDir, 'appearance.json'), JSON.stringify({ ...B.app, landmarks: lm }));
console.log(`${outDir}: replica.glb + appearance.json`);
