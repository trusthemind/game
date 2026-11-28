// Pack an OpenSculptBoy export (https://github.com/infinia-yzl/opensculptboy; `opensculptboy export … --eyes --lashes
// medium --teeth`) as a game body: its own clips dropped (ours drive it, render/rebind.ts maps its MakeHuman joints),
// the thickness and curvature maps dropped (nothing reads them), colour maps at 1024 and the others at 512 (WebP),
// the 52 ARKit face shapes kept as sparse morph targets (for a moving mouth later), meshopt.
//
//   node tools/assets/anny/pack.mjs <export.glb> apps/web/public/models/bodies/<id>.glb
import fs from 'node:fs';
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { dedup, meshopt, prune, quantize, sparse, textureCompress } from '@gltf-transform/functions';
import { MeshoptDecoder, MeshoptEncoder } from 'meshoptimizer';
import sharp from 'sharp';

const [inPath, outPath] = process.argv.slice(2);
await MeshoptEncoder.ready;
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'meshopt.decoder': MeshoptDecoder, 'meshopt.encoder': MeshoptEncoder });
const doc = await io.read(inPath);
const root = doc.getRoot();

for (const a of root.listAnimations()) a.dispose();
for (const t of root.listTextures()) if (/thickness|curvature/i.test(t.getName() ?? '')) t.dispose();
// Attributes only the exporter's tools read.
for (const m of root.listMeshes()) for (const p of m.listPrimitives()) for (const s of p.listSemantics()) if (s.startsWith('_')) p.setAttribute(s, null);

let tris = 0;
for (const m of root.listMeshes()) for (const p of m.listPrimitives()) tris += (p.getIndices()?.getCount() ?? 0) / 3;
await doc.transform(
  prune(),
  dedup(),
  textureCompress({ encoder: sharp, targetFormat: 'webp', slots: /^(normalTexture|metallicRoughnessTexture|occlusionTexture)$/, resize: [512, 512], quality: 85 }),
  textureCompress({ encoder: sharp, targetFormat: 'webp', resize: [1024, 1024], quality: 82 }),
  sparse({ ratio: 0.33 }),
  quantize(),
  meshopt({ encoder: MeshoptEncoder }),
);
await io.write(outPath, doc);
console.log(`wrote ${outPath}: ${Math.round(tris)} triangles (shared by its primitives), ${(fs.statSync(outPath).size / 1024).toFixed(0)} KB`);
