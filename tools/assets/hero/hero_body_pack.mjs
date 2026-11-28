// Pack an auto-rigged hero body (hero_body.mjs, then Higgsfield 3D Rigging) for the game:
//  - joints renamed to the Mixamo names apps/web/src/render/rebind.ts maps (this rigger numbers the spine from
//    the top: Spine02 is the lowest, Spine the highest),
//  - the head cut away (the hero head, render/heroHead.ts, is worn in its place): triangles led by the head joints,
//    everything round the neck above a smooth neckline (where its skin starts above the top, per direction round the
//    neck; the edge is snapped to it), and hair standing up above the shoulders,
//  - meshopt + WebP like the other bodies (tools/assets/build.mjs).
//
//   node tools/assets/hero/hero_body_pack.mjs <rigged.glb> apps/web/public/models/bodies/hero_<id>.glb
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { dedup, meshopt, prune, quantize, textureCompress } from '@gltf-transform/functions';
import { MeshoptDecoder, MeshoptEncoder } from 'meshoptimizer';
import sharp from 'sharp';

const [inPath, outPath] = process.argv.slice(2);
const RENAME = { Spine02: 'Spine', Spine01: 'Spine1', Spine: 'Spine2', neck: 'Neck' };
const HEAD = /^(Head|head_end|headfront)$/;
/** Round the neck's axis within this (m), everything above the neckline goes. */
const NECK_R = 0.12;

await MeshoptEncoder.ready;
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'meshopt.decoder': MeshoptDecoder, 'meshopt.encoder': MeshoptEncoder });
const doc = await io.read(inPath);
const root = doc.getRoot();

// Joint names (two-step so Spine -> Spine2 doesn't collide with Spine02 -> Spine).
// Only for that rigger's skeleton (mhr_skin_glb.mjs already writes the Mixamo names).
const nodes = root.listNodes();
if (nodes.some((n) => n.getName() === 'Spine02'))
  for (const n of nodes) if (RENAME[n.getName()]) n.setName(`__${RENAME[n.getName()]}`);
for (const n of nodes) if (n.getName().startsWith('__')) n.setName(n.getName().slice(2));

/** Base colour texels of a primitive's material, for the hair test. */
async function texels(p) {
  const img = p.getMaterial()?.getBaseColorTexture()?.getImage();
  if (!img) return null;
  const { data, info } = await sharp(img).raw().toBuffer({ resolveWithObject: true });
  return (u, v) => {
    const x = Math.min(info.width - 1, Math.max(0, Math.floor(u * info.width)));
    const y = Math.min(info.height - 1, Math.max(0, Math.floor(v * info.height)));
    const o = (y * info.width + x) * info.channels;
    return { lum: (0.299 * data[o] + 0.587 * data[o + 1] + 0.114 * data[o + 2]) / 255, warm: (data[o] - data[o + 2]) / 255 > 0.12 };
  };
}

let dropped = 0;
let hair = 0;
let kept = 0;
for (const skin of root.listSkins()) {
  const joints = skin.listJoints();
  const headIdx = new Set(joints.map((j, i) => (HEAD.test(j.getName()) ? i : -1)).filter((i) => i >= 0));
  for (const node of root.listNodes().filter((n) => n.getSkin() === skin && n.getMesh()))
    for (const p of node.getMesh().listPrimitives()) {
      const J = p.getAttribute('JOINTS_0');
      const W = p.getAttribute('WEIGHTS_0');
      const idx = p.getIndices();
      if (!J || !W || !idx) continue;
      const j = [0, 0, 0, 0];
      const w = [0, 0, 0, 0];
      const onHead = new Uint8Array(J.getCount());
      for (let i = 0; i < J.getCount(); i++) {
        J.getElement(i, j);
        W.getElement(i, w);
        let h = 0;
        for (let k = 0; k < 4; k++) if (headIdx.has(j[k])) h += w[k];
        onHead[i] = h > 0.5 ? 1 : 0;
      }
      const src = idx.getArray();
      const pos = p.getAttribute('POSITION');
      const uv = p.getAttribute('TEXCOORD_0');
      const lum = uv ? await texels(p) : null;
      let top = -Infinity;
      for (let i = 0; i < pos.getCount(); i++) top = Math.max(top, pos.getElement(i, [0, 0, 0])[1]);
      const hairY = top * 0.78;
      // The neck's axis: under the head's vertices.
      let nx = 0;
      let nz = 0;
      let nn = 0;
      for (let i = 0; i < pos.getCount(); i++)
        if (onHead[i]) {
          const q = pos.getElement(i, [0, 0, 0]);
          nx += q[0];
          nz += q[2];
          nn++;
        }
      nx /= nn || 1;
      nz /= nn || 1;
      const v = [0, 0, 0];
      const t2 = [0, 0];
      // Per triangle: centroid, distance from the neck's axis, texel character.
      const tri = [];
      for (let t = 0; t < src.length; t += 3) {
        let x = 0;
        let y = 0;
        let z = 0;
        let u = 0;
        let w = 0;
        for (let k = 0; k < 3; k++) {
          pos.getElement(src[t + k], v);
          x += v[0] / 3;
          y += v[1] / 3;
          z += v[2] / 3;
          if (uv) {
            uv.getElement(src[t + k], t2);
            u += t2[0] / 3;
            w += t2[1] / 3;
          }
        }
        const c = lum ? lum(u, w) : { lum: 0, warm: false };
        tri.push({ t, x, y, z, r: Math.hypot(x - nx, z - nz), head: onHead[src[t]] && onHead[src[t + 1]] && onHead[src[t + 2]], ...c });
      }
      // The neckline, all round the neck: per direction about the neck's axis, where its skin starts above the top
      // (the lowest warm triangle near the axis), filled in where hair hides it and smoothed. Cutting each triangle
      // on its own left a saw-toothed edge and, where the texture had hair or seams above the shoulders, holes.
      const BINS = 36;
      const bin = (x, z) => ((Math.floor(((Math.atan2(x - nx, z - nz) + Math.PI) / (2 * Math.PI)) * BINS) % BINS) + BINS) % BINS;
      const line = new Array(BINS).fill(Infinity);
      for (const q of tri) if (!q.head && q.warm && q.r < 0.065 && q.y > hairY) line[bin(q.x, q.z)] = Math.min(line[bin(q.x, q.z)], q.y);
      const known = line.map((y, i) => (Number.isFinite(y) ? i : -1)).filter((i) => i >= 0);
      let collar = known.length ? Math.min(...known.map((i) => line[i])) : hairY;
      if (!known.length) line.fill(collar);
      else
        for (let i = 0; i < BINS; i++) {
          if (Number.isFinite(line[i])) continue;
          // Between the nearest known directions either side (round the circle).
          let a = 1;
          while (!Number.isFinite(line[(i - a + BINS) % BINS])) a++;
          let c = 1;
          while (!Number.isFinite(line[(i + c) % BINS])) c++;
          line[i] = (line[(i - a + BINS) % BINS] * c + line[(i + c) % BINS] * a) / (a + c);
        }
      for (let pass = 0; pass < 4; pass++) {
        const prev = line.slice();
        for (let i = 0; i < BINS; i++) line[i] = (prev[(i + BINS - 1) % BINS] + 2 * prev[i] + prev[(i + 1) % BINS]) / 4;
      }
      // The cut at a point: the neckline between bin centres, a touch above the skin's start.
      const cut = (x, z) => {
        const f = ((Math.atan2(x - nx, z - nz) + Math.PI) / (2 * Math.PI)) * BINS - 0.5;
        const i = Math.floor(f);
        const t = f - i;
        return line[((i % BINS) + BINS) % BINS] * (1 - t) + line[(((i + 1) % BINS) + BINS) % BINS] * t + 0.005;
      };
      collar = Math.min(...line);
      console.log(`neckline ${Math.min(...line).toFixed(3)}..${Math.max(...line).toFixed(3)} m (of ${top.toFixed(3)})`);
      const out = [];
      const edge = new Set();
      for (const q of tri) {
        if (q.head) {
          dropped++;
          continue;
        }
        // Round the neck, above the neckline: the neck and the hair on it (the hero head's neck takes its place).
        // Anywhere, higher than the shoulders' top: hair standing up off them.
        if ((q.r < NECK_R && q.y > cut(q.x, q.z)) || q.y > collar + 0.045) {
          hair++;
          continue;
        }
        out.push(src[q.t], src[q.t + 1], src[q.t + 2]);
        if (q.r < NECK_R + 0.03) for (let k = 0; k < 3; k++) edge.add(src[q.t + k]);
        kept++;
      }
      // A clean edge: what stays round the neck reaches no higher than the neckline.
      for (const i of edge) {
        pos.getElement(i, v);
        if (Math.hypot(v[0] - nx, v[2] - nz) >= NECK_R + 0.03) continue;
        const c = cut(v[0], v[2]);
        if (v[1] > c) pos.setElement(i, [v[0], c, v[2]]);
      }
      idx.setArray(new Uint32Array(out));
    }
}
console.log(`head cut: ${dropped} triangles, hair: ${hair}, kept ${kept}`);

await doc.transform(
  prune(),
  dedup(),
  textureCompress({ encoder: sharp, targetFormat: 'webp', resize: [2048, 2048], quality: 82 }),
  quantize(),
  meshopt({ encoder: MeshoptEncoder }),
);
await io.write(outPath, doc);
console.log(`wrote ${outPath}`);
