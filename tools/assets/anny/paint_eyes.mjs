// Eyes for a reference whose model has none (The Sims bodies: the eyes are a separate mesh; the skin has blank
// sockets, their uvs fanned into a few texels, so nothing painted there in place would read). Each eye is placed by
// the handoff's landmarks (appearance.json: eye_inner_* / eye_outer_*): the socket's triangles (inside an almond
// between the corners) get their own vertices, uv'd flat by position onto a tile added under the colour map, where
// an eye is painted: sclera, an iris, a pupil, the lids' shadow and a catchlight, round it the skin's own colour.
//
//   node tools/assets/anny/paint_eyes.mjs <handoff dir> [iris colour hex, default 5a3e2a]
import fs from 'node:fs';
import path from 'node:path';
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import sharp from 'sharp';

const [dir, irisHex = '5a3e2a'] = process.argv.slice(2);
const lm = JSON.parse(fs.readFileSync(path.join(dir, 'appearance.json'), 'utf8')).landmarks;
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS);
const file = path.join(dir, 'replica.glb');
const doc = await io.read(file);
const p = doc.getRoot().listMeshes()[0].listPrimitives()[0];
const tex = p.getMaterial().getBaseColorTexture();
const img = await sharp(Buffer.from(tex.getImage())).removeAlpha().raw().toBuffer({ resolveWithObject: true });
const { width: W, height: H } = img.info;
const iris = [0, 2, 4].map((i) => parseInt(irisHex.slice(i, i + 2), 16));
const eyes = ['l', 'r'].map((s) => {
  const a = lm[`eye_inner_${s}`], b = lm[`eye_outer_${s}`];
  const hw = Math.abs(b[0] - a[0]) / 2;
  return { s, c: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, Math.max(a[2], b[2])], hw, hh: hw * 0.31, inward: Math.sign(a[0] - b[0]) };
});
const ss = (e0, e1, x) => { const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0))); return t * t * (3 - 2 * t); };
const pos = p.getAttribute('POSITION'), nor = p.getAttribute('NORMAL'), uv = p.getAttribute('TEXCOORD_0'), idx = p.getIndices();
const ix = Array.from(idx.getArray());
const P = (i) => pos.getElement(i, [0, 0, 0]);
// Almond coordinates of a point: u across (-1 inner .. 1 outer is not needed: -1..1 left to right), v up.
const almond = (e, q) => [(q[0] - e.c[0]) / e.hw, (q[1] - e.c[1]) / e.hh];

// The socket triangles: centroid inside its almond, in front of the skull.
const sock = new Map(); // triangle start -> eye
for (let t = 0; t < ix.length; t += 3) {
  const a = P(ix[t]), b = P(ix[t + 1]), c = P(ix[t + 2]), m = [(a[0] + b[0] + c[0]) / 3, (a[1] + b[1] + c[1]) / 3, (a[2] + b[2] + c[2]) / 3];
  // (Or any corner well inside: a triangle across the rim with the socket's fanned uvs smeared them over the lid.)
  for (const e of eyes) {
    const r2 = (q) => { const [u, v] = almond(e, q); return u * u + v * v; };
    if ((r2(m) < 1.0 || Math.min(r2(a), r2(b), r2(c)) < 0.85) && m[2] > e.c[2] - 0.03) sock.set(t, e);
  }
}
if (!sock.size) throw new Error('no socket triangles inside the eye almonds: check the landmarks');

// The tile: under the map, as tall as a quarter of its width; the two eyes side by side, each in a square of the
// tile's height (almond -1.25..1.25 across it).
const T = Math.round(W / 4), H2 = H + T, S = T, K = 1.25;
const cell = { l: 0, r: S };
// Skin round each eye (the mean of the map under the almond's ring): the tile's ground, so the seam doesn't show.
const ring = { l: [0, 0, 0, 0], r: [0, 0, 0, 0] };
for (let t = 0; t < ix.length; t += 3) for (let k = 0; k < 3; k++) {
  const q = P(ix[t + k]);
  for (const e of eyes) {
    const [u, v] = almond(e, q), r2 = u * u + v * v;
    if (r2 < 1.4 || r2 > 2.6 || q[2] < e.c[2] - 0.03) continue;
    const w = uv.getElement(ix[t + k], [0, 0]), x = Math.min(W - 1, Math.floor((w[0] - Math.floor(w[0])) * W)), y = Math.min(H - 1, Math.floor((w[1] - Math.floor(w[1])) * H)), o = (y * W + x) * 3;
    const g = ring[e.s]; g[0] += img.data[o]; g[1] += img.data[o + 1]; g[2] += img.data[o + 2]; g[3]++;
  }
}
const tile = Buffer.alloc(W * T * 3);
for (const e of eyes) {
  const g = ring[e.s], skin = g[3] ? [g[0] / g[3], g[1] / g[3], g[2] / g[3]] : [150, 110, 90];
  // (The iris a touch toward the nose: eyes look ahead, the outer corner sits deeper.)
  const ic = [-e.inward * -0.06, 0.06], ri = Math.min(0.0056, e.hw * 0.37) / e.hw; // in almond u units
  for (let y = 0; y < T; y++) for (let x = 0; x < S; x++) {
    const u = ((x + 0.5) / S) * 2 * K - K, v = (1 - (y + 0.5) / T) * 2 * K - K; // (v up: the tile's rows go down)
    // In almond units v is in hh: the iris is round in metres, so its v radius is ri * hw / hh.
    const r2 = u * u + v * v;
    const inside = 1 - ss(0.8, 1.0, r2);
    const du = u - ic[0] * e.inward, dv = (v - ic[1]) * (e.hh / e.hw);
    const rr = Math.hypot(du, dv) / ri;
    let col;
    if (rr < 1) {
      const ang = Math.atan2(dv, du), fib = 0.85 + 0.15 * Math.sin(ang * 23 + rr * 7);
      const k = (0.7 + 0.4 * rr) * fib * (1 - 0.5 * ss(0.82, 1, rr));
      col = iris.map((c) => c * k);
      col = col.map((c) => c + (14 - c) * ss(0.4, 0.32, rr));
    } else col = [184, 176, 166];
    // The lids' shadow, deepest under the upper lid; the corners darker.
    const sh = 1 - 0.35 * ss(0.4, 1, r2) - (v > 0 ? 0.12 * ss(0.2, 0.9, v) : 0) - 0.12 * ss(0.6, 1, Math.abs(u));
    col = col.map((c) => c * sh);
    const hl = Math.hypot(du - ri * 0.35, dv - ri * 0.35) / (ri * 0.22);
    if (hl < 1) col = col.map((c) => c + (240 - c) * (1 - hl) * 0.8);
    const o = (y * W + cell[e.s] + x) * 3;
    for (let k = 0; k < 3; k++) tile[o + k] = Math.round(skin[k] + (col[k] - skin[k]) * inside);
  }
}
// The map with the tile under it; the old uvs squeezed into the top H rows.
const px = Buffer.concat([img.data, tile]);
const vScale = H / H2;
const n0 = pos.getCount();
const POS = Array.from(pos.getArray()), NOR = nor ? Array.from(nor.getArray()) : null, UV = Array.from(uv.getArray());
for (let i = 0; i < n0; i++) { const w = [UV[i * 2], UV[i * 2 + 1]]; UV[i * 2] = w[0]; UV[i * 2 + 1] = (w[1] - Math.floor(w[1])) * vScale; }
// The lids' depth round each almond (the ring just outside it): the socket was made for an eyeball standing in it,
// some 5 mm deep, so the upper lid hid the painted eye from any view but straight on. Its surface is brought up to
// an eyeball's curve just under the lids.
const lid = {};
for (const e of eyes) {
  let z = 0, c = 0;
  for (let i = 0; i < n0; i++) { const q = P(i), [u, v] = almond(e, q), r2 = u * u + v * v; if (r2 > 1.0 && r2 < 1.6 && q[2] > e.c[2] - 0.03) (z += q[2]), c++; }
  lid[e.s] = c ? z / c : e.c[2];
}
let n = n0, lifted = 0;
for (const [t, e] of sock) for (let k = 0; k < 3; k++) {
  const i = ix[t + k], q = P(i), [u, v] = almond(e, q), r2 = Math.min(1, u * u + v * v);
  // (An eyeball 3.5 mm proud of the lids' mean at the middle (less, under the brow it hid), falling to the lids at the rim.)
  const target = lid[e.s] + 0.0035 - 0.004 * r2, f = Math.sqrt(1 - r2);
  if (target > q[2]) (q[2] += (target - q[2]) * f), lifted++;
  POS.push(q[0], q[1], q[2]);
  if (NOR) NOR.push(NOR[i * 3], NOR[i * 3 + 1], NOR[i * 3 + 2]);
  UV.push((cell[e.s] + ((Math.max(-K, Math.min(K, u)) + K) / (2 * K)) * S) / W, (H + (1 - (Math.max(-K, Math.min(K, v)) + K) / (2 * K)) * T) / H2);
  ix[t + k] = n++;
}
pos.setArray(new Float32Array(POS));
if (NOR) nor.setArray(new Float32Array(NOR));
uv.setArray(new Float32Array(UV));
idx.setArray(new Uint32Array(ix));
for (const s of p.listSemantics()) if (!['POSITION', 'NORMAL', 'TEXCOORD_0'].includes(s)) p.setAttribute(s, null);
tex.setImage(new Uint8Array(await sharp(px, { raw: { width: W, height: H2, channels: 3 } }).png().toBuffer())).setMimeType('image/png');
await io.write(file, doc);
console.log(`${file}: eyes on ${sock.size} socket triangles (lids at ${eyes.map((e) => (lid[e.s] * 1000).toFixed(1)).join('/')} mm deep, ${lifted} corners lifted), map ${W}x${H} -> ${W}x${H2}`);
