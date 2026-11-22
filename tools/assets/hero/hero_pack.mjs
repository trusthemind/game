// node hero_pack.mjs <bust.glb from hero_bust.py> <out.glb>: webp textures + quantize + meshopt (the hero bust).
import fs from 'node:fs';
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { dedup, prune, weld, reorder, quantize, meshopt, simplify, textureCompress } from '@gltf-transform/functions';
import { MeshoptDecoder, MeshoptEncoder, MeshoptSimplifier } from 'meshoptimizer';
import sharp from 'sharp';

const [input, output] = process.argv.slice(2);
await MeshoptEncoder.ready;
await MeshoptSimplifier.ready;
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'meshopt.decoder': MeshoptDecoder, 'meshopt.encoder': MeshoptEncoder });
const doc = await io.read(input);
const q = Number(process.env.HERO_Q ?? 92);
// Tripo's roughness reads as wet plastic under our sun (the sheet is matte): lifted toward 1 (ORM green)
const RMIN = Number(process.env.HERO_ROUGH_MIN ?? 0.45);
// HERO_ALBEDO / HERO_ORM: the sheet-painted maps from hero_project.py (same UVs) in place of Tripo's; that ORM has
// its roughness set already (matte skin, glossy lips)
for (const m of doc.getRoot().listMaterials()) {
  if (process.env.HERO_ALBEDO) m.getBaseColorTexture().setImage(new Uint8Array(fs.readFileSync(process.env.HERO_ALBEDO))).setMimeType('image/png');
  if (process.env.HERO_NORMAL) m.getNormalTexture().setImage(new Uint8Array(fs.readFileSync(process.env.HERO_NORMAL))).setMimeType('image/png');
  if (process.env.HERO_ORM) m.getMetallicRoughnessTexture().setImage(new Uint8Array(fs.readFileSync(process.env.HERO_ORM))).setMimeType('image/png');
}
for (const m of process.env.HERO_ORM ? [] : doc.getRoot().listMaterials()) {
  const t = m.getMetallicRoughnessTexture();
  if (!t) continue;
  const { data, info } = await sharp(Buffer.from(t.getImage())).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  let before = 0;
  for (let i = 1; i < data.length; i += 3) { before += data[i]; data[i] = Math.round(255 * RMIN + (1 - RMIN) * data[i]); }
  console.log('roughness mean', (before / (data.length / 3) / 255).toFixed(3), '->', (RMIN + (1 - RMIN) * before / (data.length / 3) / 255).toFixed(3));
  t.setImage(new Uint8Array(await sharp(data, { raw: info }).png().toBuffer())).setMimeType('image/png');
}
// Pad the texture islands: Tripo's atlas has black between islands, and the mips / the downsize pulled it into the
// seams (thin dark cracks over the face). The used area is rasterised from the mesh's own UVs, then grown 12 px.
async function pad(t, uv, idx) {
  const { data, info } = await sharp(Buffer.from(t.getImage())).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const W = info.width, Hh = info.height, C = 3;
  const used = new Uint8Array(W * Hh);
  const P = (i) => [uv.getElement(i, [])[0] * W, uv.getElement(i, [])[1] * Hh];
  for (let k = 0; k < idx.getCount(); k += 3) {
    const [a, b, c] = [P(idx.getScalar(k)), P(idx.getScalar(k + 1)), P(idx.getScalar(k + 2))];
    const x0 = Math.max(0, Math.floor(Math.min(a[0], b[0], c[0])) - 1), x1 = Math.min(W - 1, Math.ceil(Math.max(a[0], b[0], c[0])) + 1);
    const y0 = Math.max(0, Math.floor(Math.min(a[1], b[1], c[1])) - 1), y1 = Math.min(Hh - 1, Math.ceil(Math.max(a[1], b[1], c[1])) + 1);
    const d = (b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1]);
    if (Math.abs(d) < 1e-12) continue;
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
      const px = x + 0.5, py = y + 0.5;
      const u = ((b[0] - px) * (c[1] - py) - (c[0] - px) * (b[1] - py)) / d;
      const v = ((c[0] - px) * (a[1] - py) - (a[0] - px) * (c[1] - py)) / d;
      const e = 1.5 / Math.sqrt(Math.abs(d)); // (a pixel's worth of slack: the edges count as inside)
      if (u > -e && v > -e && 1 - u - v > -e) used[y * W + x] = 1;
    }
  }
  let inside = used.reduce((s, x) => s + x, 0);
  for (let it = 0; it < 12; it++) {
    const add = [];
    for (let y = 0; y < Hh; y++) for (let x = 0; x < W; x++) {
      const i = y * W + x;
      if (used[i]) continue;
      let n = 0; const s = [0, 0, 0];
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const X = x + dx, Y = y + dy;
        if (X < 0 || Y < 0 || X >= W || Y >= Hh || !used[Y * W + X]) continue;
        n++; for (let c = 0; c < C; c++) s[c] += data[(Y * W + X) * C + c];
      }
      if (n) add.push([i, s.map((v) => Math.round(v / n))]);
    }
    for (const [i, s] of add) { used[i] = 1; for (let c = 0; c < C; c++) data[i * C + c] = s[c]; }
  }
  console.log(`padded ${t.getName()} ${W}x${Hh}: used ${(100 * inside / (W * Hh)).toFixed(1)}%`);
  t.setImage(new Uint8Array(await sharp(data, { raw: info }).png().toBuffer())).setMimeType('image/png');
}
// The decimation: meshoptimizer's, on the full-res mesh -- it keeps the UV seams (split vertices) without folding
// the triangles around them (Blender's collapse with pinned seams left thin flipped slivers: dark cracks).
const TRIS = Number(process.env.HERO_TRIS ?? 40000);
{
  const prim = doc.getRoot().listMeshes()[0].listPrimitives()[0];
  const n0 = prim.getIndices().getCount() / 3;
  if (n0 > TRIS * 1.05) {
    await doc.transform(weld(), simplify({ simplifier: MeshoptSimplifier, ratio: TRIS / n0, error: Number(process.env.HERO_ERR ?? 0.01) }));
    console.log('simplified', n0, '->', doc.getRoot().listMeshes()[0].listPrimitives()[0].getIndices().getCount() / 3);
  }
}
{
  const prim = doc.getRoot().listMeshes()[0].listPrimitives()[0];
  const m = prim.getMaterial();
  for (const t of [m.getBaseColorTexture(), m.getNormalTexture(), m.getMetallicRoughnessTexture()]) if (t) await pad(t, prim.getAttribute('TEXCOORD_0'), prim.getIndices());
}
await doc.transform(
  dedup(),
  prune(),
  weld(),
  textureCompress({ encoder: sharp, targetFormat: 'webp', slots: /normalTexture/, resize: [2048, 2048], quality: q }),
  textureCompress({ encoder: sharp, targetFormat: 'webp', slots: /baseColorTexture/, resize: [2048, 2048], quality: q }),
  // AO / roughness / metal are low-frequency: half size (and the budget: <= 2 MB for the bust)
  textureCompress({ encoder: sharp, targetFormat: 'webp', slots: /(metallicRoughness|occlusion)Texture/, resize: [1024, 1024], quality: q - 6 }),
  reorder({ encoder: MeshoptEncoder }),
  quantize({ quantizeNormal: 10, quantizePosition: 14, quantizeTexcoord: 14 }),
  meshopt({ encoder: MeshoptEncoder, level: 'medium' }),
);
fs.mkdirSync(output.replace(/\/[^/]+$/, ''), { recursive: true });
await io.write(output, doc);
const prim = doc.getRoot().listMeshes()[0].listPrimitives()[0];
console.log(`hero → ${output} ${(fs.statSync(output).size / 1024).toFixed(0)} KB, ${prim.getIndices().getCount() / 3} tris, textures`,
  doc.getRoot().listTextures().map((t) => `${t.getName() || t.getURI()} ${t.getSize()?.join('x')} ${((t.getImage()?.byteLength ?? 0) / 1024).toFixed(0)}KB`).join(', '));
