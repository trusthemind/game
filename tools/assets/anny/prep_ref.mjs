// A downloaded body (Sketchfab glTF, tools/assets/sketchfab.mjs) as an OpenSculptBoy fit reference: an handoff
// folder (replica.glb + appearance.json) for `opensculptboy fit`, then ref_body.mjs. Its transforms baked in, its
// primitives of one material joined, simplified to ~60k triangles, stood on the ground facing +Z (Y up), in metres
// (a figure over 3 units tall is taken as centimetres), its textures at most 2048.
//
//   node tools/assets/anny/prep_ref.mjs <scene.gltf> <out handoff dir> [height in metres] [turn about Y, degrees]
import fs from 'node:fs';
import path from 'node:path';
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { dedup, flatten, join, prune, simplify, textureCompress, weld, getBounds } from '@gltf-transform/functions';
import { MeshoptSimplifier } from 'meshoptimizer';
import sharp from 'sharp';

const [src, out, heightArg, turnArg] = process.argv.slice(2);
// (turn: degrees about Y to face +Z, for a model standing with its back to the camera.)
const turn = ((Number(turnArg) || 0) * Math.PI) / 180, ct = Math.cos(turn), st = Math.sin(turn);
await MeshoptSimplifier.ready;
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS);
const doc = await io.read(src);
const root = doc.getRoot();
// A skinned export (an FBX rig, its scale in the joints): the mesh as it is bound, the skin dropped. Its vertices are
// then as they are: glTF skinning ignores the node's own transform (here an FBX Z-up turn the joints undo).
const skinned = new Set();
for (const n of root.listNodes()) if (n.getSkin()) (n.setSkin(null), skinned.add(n.getMesh()));
for (const m of root.listMeshes()) for (const p of m.listPrimitives()) for (const s of p.listSemantics()) if (/^(JOINTS|WEIGHTS)_/.test(s)) p.setAttribute(s, null);
for (const s of root.listSkins()) s.dispose();
// Bake every node's transform into its mesh, so the scene is one flat set of meshes in world space.
await doc.transform(flatten());
for (const n of root.listNodes()) {
  const m = n.getMesh();
  if (!m) continue;
  const M = skinned.has(m) ? [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] : n.getWorldMatrix();
  for (const p of m.listPrimitives()) {
    const pos = p.getAttribute('POSITION'), nor = p.getAttribute('NORMAL'), e = [0, 0, 0];
    for (let i = 0; i < pos.getCount(); i++) {
      pos.getElement(i, e);
      pos.setElement(i, [M[0] * e[0] + M[4] * e[1] + M[8] * e[2] + M[12], M[1] * e[0] + M[5] * e[1] + M[9] * e[2] + M[13], M[2] * e[0] + M[6] * e[1] + M[10] * e[2] + M[14]]);
      if (nor) {
        nor.getElement(i, e);
        const x = M[0] * e[0] + M[4] * e[1] + M[8] * e[2], y = M[1] * e[0] + M[5] * e[1] + M[9] * e[2], z = M[2] * e[0] + M[6] * e[1] + M[10] * e[2], l = Math.hypot(x, y, z) || 1;
        nor.setElement(i, [x / l, y / l, z / l]);
      }
    }
  }
  n.setMatrix([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
}
// DROP=<regex>: primitives whose material's name matches go (alpha cards such as eyebrows and hair, which an opaque
// atlas can't hold; the mouth's inside).
if (process.env.DROP) {
  const re = new RegExp(process.env.DROP, 'i');
  for (const m of root.listMeshes()) for (const p of m.listPrimitives()) if (re.test(p.getMaterial()?.getName() ?? '')) (m.removePrimitive(p), p.dispose());
}
for (const m of root.listMaterials()) {
  m.setAlphaMode('OPAQUE');
  // (Unlit, as some Sketchfab models: lit here.)
  m.setExtension('KHR_materials_unlit', null);
  // (Matte skin, as the game's other bodies: a model's own gloss, an oiled bodybuilder's, goes.)
  m.setMetallicRoughnessTexture(null).setMetallicFactor(0).setRoughnessFactor(0.6);
  for (const e of ['KHR_materials_clearcoat', 'KHR_materials_specular', 'KHR_materials_sheen']) m.setExtension(e, null);
  // (Specular-glossiness materials, as old exports: their diffuse map is the colour map.)
  const sg = m.getExtension('KHR_materials_pbrSpecularGlossiness');
  if (sg) {
    if (sg.getDiffuseTexture()) m.setBaseColorTexture(sg.getDiffuseTexture());
    m.setBaseColorFactor(sg.getDiffuseFactor());
    m.setExtension('KHR_materials_pbrSpecularGlossiness', null);
  }
}
await doc.transform(dedup(), join({ keepNamed: false }), weld(), prune());
// Several materials (a head and eyes apart from the body): one atlas, their colour maps side by side (the biggest
// first), each primitive's uvs moved into its tile, one material: the game's skin is one mesh in one material.
{
  const ps = root.listMeshes().flatMap((m) => m.listPrimitives());
  if (ps.length > 1) {
    const tiles = [];
    for (const p of ps) {
      const t = p.getMaterial()?.getBaseColorTexture();
      const img = t ? await sharp(Buffer.from(t.getImage())).ensureAlpha().raw().toBuffer({ resolveWithObject: true }) : null;
      tiles.push({ p, img, w: img?.info.width ?? 64, h: img?.info.height ?? 64 });
    }
    tiles.sort((a, b) => b.w * b.h - a.w * a.h);
    const H = Math.max(...tiles.map((t) => t.h)), W = tiles.reduce((a, t) => a + t.w, 0);
    let x = 0;
    const comp = [];
    for (const t of tiles) {
      t.x = x;
      if (t.img) comp.push({ input: t.img.data, raw: { width: t.w, height: t.h, channels: 4 }, left: x, top: 0 });
      x += t.w;
    }
    const atlas = await sharp({ create: { width: W, height: H, channels: 4, background: { r: 128, g: 128, b: 128, alpha: 1 } } }).composite(comp).png().toBuffer();
    const keep = tiles[0].p.getMaterial();
    keep.getBaseColorTexture().setImage(new Uint8Array(atlas)).setMimeType('image/png');
    // (Only the colour map is atlased: the others go.)
    keep.setNormalTexture(null).setMetallicRoughnessTexture(null).setOcclusionTexture(null).setEmissiveTexture(null);
    for (const t of tiles) {
      const uv = t.p.getAttribute('TEXCOORD_0'), e = [0, 0];
      if (uv) for (let i = 0; i < uv.getCount(); i++) { uv.getElement(i, e); const u = e[0] - Math.floor(e[0]), v = e[1] - Math.floor(e[1]); uv.setElement(i, [(t.x + u * t.w) / W, (v * t.h) / H]); }
      t.p.setMaterial(keep);
    }
    await doc.transform(join({ keepNamed: false }), prune());
    console.log(`atlas ${W}x${H} from ${tiles.length} materials`);
  }
}
const prims = root.listMeshes().flatMap((m) => m.listPrimitives());
let tris = 0;
for (const p of prims) tris += p.getIndices().getCount() / 3;
await doc.transform(simplify({ simplifier: MeshoptSimplifier, ratio: Math.min(1, 60000 / tris), error: 0.02 }), prune());
// Ground, centre, metres.
const scene = root.listScenes()[0];
const b = getBounds(scene);
const h = b.max[1] - b.min[1];
// (To the height given, metres: Tripo models come out about a metre tall.)
const k = heightArg ? Number(heightArg) / h : h > 3 ? 0.01 : 1;
const cx = (b.min[0] + b.max[0]) / 2, cz = (b.min[2] + b.max[2]) / 2;
for (const p of root.listMeshes().flatMap((m) => m.listPrimitives())) {
  const pos = p.getAttribute('POSITION'), e = [0, 0, 0];
  for (let i = 0; i < pos.getCount(); i++) { pos.getElement(i, e); const x = (e[0] - cx) * k, z = (e[2] - cz) * k; pos.setElement(i, [x * ct + z * st, (e[1] - b.min[1]) * k, -x * st + z * ct]); }
  const nor = p.getAttribute('NORMAL');
  if (nor && turn) for (let i = 0; i < nor.getCount(); i++) { nor.getElement(i, e); nor.setElement(i, [e[0] * ct + e[2] * st, e[1], -e[0] * st + e[2] * ct]); }
}
// (Smooth normals where the source had none, on the welded mesh: the game's hair and fit code read them.)
for (const p of root.listMeshes().flatMap((m) => m.listPrimitives())) {
  if (p.getAttribute('NORMAL')) continue;
  const pos = p.getAttribute('POSITION'), idx = p.getIndices().getArray(), n = new Float32Array(pos.getCount() * 3), a = [0, 0, 0], b = [0, 0, 0], c = [0, 0, 0];
  for (let t = 0; t < idx.length; t += 3) {
    pos.getElement(idx[t], a); pos.getElement(idx[t + 1], b); pos.getElement(idx[t + 2], c);
    const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2], vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    for (const k of [idx[t], idx[t + 1], idx[t + 2]]) (n[k * 3] += nx), (n[k * 3 + 1] += ny), (n[k * 3 + 2] += nz);
  }
  for (let i = 0; i < n.length; i += 3) { const l = Math.hypot(n[i], n[i + 1], n[i + 2]) || 1; n[i] /= l; n[i + 1] /= l; n[i + 2] /= l; }
  p.setAttribute('NORMAL', doc.createAccessor().setType('VEC3').setArray(n).setBuffer(pos.getBuffer()));
}
await doc.transform(textureCompress({ encoder: sharp, resize: [2048, 2048], targetFormat: 'png' }));
fs.mkdirSync(out, { recursive: true });
await io.write(path.join(out, 'replica.glb'), doc);
fs.writeFileSync(path.join(out, 'appearance.json'), JSON.stringify({ parts: {} }));
let t2 = 0;
const ps = root.listMeshes().flatMap((m) => m.listPrimitives());
for (const p of ps) t2 += p.getIndices().getCount() / 3;
console.log(`${out}/replica.glb: ${Math.round(tris)} -> ${Math.round(t2)} triangles in ${ps.length} primitive(s) (${ps.map((p) => p.getMaterial()?.getName()).join(', ')}), ${(h * k).toFixed(2)} m tall`);
