// Pack an auto-rigged hero body (hero_body.mjs, then Higgsfield 3D Rigging) for the game:
//  - joints renamed to the Mixamo names apps/web/src/render/rebind.ts maps (this rigger numbers the spine from
//    the top: Spine02 is the lowest, Spine the highest),
//  - the head cut away (the hero head, render/heroHead.ts, is worn in its place): triangles whose vertices are
//    led by the head joints,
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

await MeshoptEncoder.ready;
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'meshopt.decoder': MeshoptDecoder, 'meshopt.encoder': MeshoptEncoder });
const doc = await io.read(inPath);
const root = doc.getRoot();

// Joint names (two-step so Spine -> Spine2 doesn't collide with Spine02 -> Spine).
const nodes = root.listNodes();
for (const n of nodes) if (RENAME[n.getName()]) n.setName(`__${RENAME[n.getName()]}`);
for (const n of nodes) if (n.getName().startsWith('__')) n.setName(n.getName().slice(2));

let dropped = 0;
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
      const out = [];
      for (let t = 0; t < src.length; t += 3) {
        if (onHead[src[t]] && onHead[src[t + 1]] && onHead[src[t + 2]]) {
          dropped++;
          continue;
        }
        out.push(src[t], src[t + 1], src[t + 2]);
        kept++;
      }
      idx.setArray(new Uint32Array(out));
    }
}
console.log(`head cut: ${dropped} triangles dropped, ${kept} kept`);

await doc.transform(
  prune(),
  dedup(),
  textureCompress({ encoder: sharp, targetFormat: 'webp', resize: [2048, 2048], quality: 82 }),
  quantize(),
  meshopt({ encoder: MeshoptEncoder }),
);
await io.write(outPath, doc);
console.log(`wrote ${outPath}`);
