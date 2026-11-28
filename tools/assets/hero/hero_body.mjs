// A hero's whole body from an image-to-3D model (Tripo via Higgsfield, tools/assets/mpfb-pilot/refs/ai/3d, not
// shipped): welded, simplified to a game budget, turned to face +Z, standing on y = 0 at a given height, textures
// resized. The output is plain glTF (no compression extensions), for the auto-rigger; the game build compresses it.
//
//   node tools/assets/hero/hero_body.mjs <in.glb> <out.glb> [--tris 60000] [--height 1.70] [--tex 2048]
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { dedup, prune, simplify, weld } from '@gltf-transform/functions';
import { MeshoptSimplifier } from 'meshoptimizer';
import sharp from 'sharp';

const [inPath, outPath] = process.argv.slice(2);
const arg = (k, d) => {
  const i = process.argv.indexOf(k);
  return i > 0 ? Number(process.argv[i + 1]) : d;
};
const TRIS = arg('--tris', 60000);
const HEIGHT = arg('--height', 1.7);
const TEX = arg('--tex', 2048);

const io = new NodeIO().registerExtensions(ALL_EXTENSIONS);
const doc = await io.read(inPath);
const root = doc.getRoot();
const tris = () => root.listMeshes().flatMap((m) => m.listPrimitives()).reduce((n, p) => n + (p.getIndices() ?? p.getAttribute('POSITION')).getCount() / 3, 0);
console.log(`in: ${Math.round(tris())} triangles`);

await MeshoptSimplifier.ready;
await doc.transform(weld(), simplify({ simplifier: MeshoptSimplifier, ratio: Math.min(1, TRIS / tris()), error: 0.01, lockBorder: false }), dedup(), prune());
console.log(`simplified: ${Math.round(tris())} triangles`);

// Bake node transforms into the vertices, then measure the figure.
const prims = root.listMeshes().flatMap((m) => m.listPrimitives());
const pts = [];
for (const node of root.listNodes()) {
  const mesh = node.getMesh();
  if (!mesh) continue;
  const M = node.getWorldMatrix();
  for (const p of mesh.listPrimitives()) {
    const pos = p.getAttribute('POSITION');
    const v = [0, 0, 0];
    for (let i = 0; i < pos.getCount(); i++) {
      pos.getElement(i, v);
      const x = M[0] * v[0] + M[4] * v[1] + M[8] * v[2] + M[12];
      const y = M[1] * v[0] + M[5] * v[1] + M[9] * v[2] + M[13];
      const z = M[2] * v[0] + M[6] * v[1] + M[10] * v[2] + M[14];
      pos.setElement(i, [x, y, z]);
      pts.push([x, y, z]);
    }
    const nor = p.getAttribute('NORMAL');
    if (nor) {
      const n = [0, 0, 0];
      for (let i = 0; i < nor.getCount(); i++) {
        nor.getElement(i, n);
        const x = M[0] * n[0] + M[4] * n[1] + M[8] * n[2];
        const y = M[1] * n[0] + M[5] * n[1] + M[9] * n[2];
        const z = M[2] * n[0] + M[6] * n[1] + M[10] * n[2];
        const l = Math.hypot(x, y, z) || 1;
        nor.setElement(i, [x / l, y / l, z / l]);
      }
    }
  }
  node.setTranslation([0, 0, 0]).setRotation([0, 0, 0, 1]).setScale([1, 1, 1]);
}
const ys = pts.map((p) => p[1]);
const y0 = Math.min(...ys);
const H = Math.max(...ys) - y0;
// Which horizontal axis is the depth (thin) and which way is the front: the toes reach further forward of the
// ankles than the heels do behind them.
const span = (k) => Math.max(...pts.map((p) => p[k])) - Math.min(...pts.map((p) => p[k]));
const depthAxis = span(0) < span(2) ? 0 : 2;
const ankle = pts.filter((p) => p[1] - y0 > 0.06 * H && p[1] - y0 < 0.1 * H);
const sole = pts.filter((p) => p[1] - y0 < 0.03 * H);
const mid = ankle.reduce((s, p) => s + p[depthAxis], 0) / ankle.length;
const fwd = Math.max(...sole.map((p) => p[depthAxis])) - mid > mid - Math.min(...sole.map((p) => p[depthAxis])) ? 1 : -1;
// Rotation about Y taking (depthAxis, fwd) to +Z.
const yaw = depthAxis === 2 ? (fwd > 0 ? 0 : Math.PI) : fwd > 0 ? -Math.PI / 2 : Math.PI / 2;
const s = HEIGHT / H;
const cx = pts.reduce((a, p) => a + p[0], 0) / pts.length;
const cz = pts.reduce((a, p) => a + p[2], 0) / pts.length;
console.log(`height ${H.toFixed(3)} -> ${HEIGHT} m (x${s.toFixed(3)}), depth axis ${'xyz'[depthAxis]}, front ${fwd > 0 ? '+' : '-'}${'xyz'[depthAxis]}, yaw ${((yaw * 180) / Math.PI).toFixed(0)} deg`);
const c = Math.cos(yaw);
const sn = Math.sin(yaw);
for (const p of prims) {
  for (const [name, isPos] of [
    ['POSITION', true],
    ['NORMAL', false],
  ]) {
    const a = p.getAttribute(name);
    if (!a) continue;
    const v = [0, 0, 0];
    for (let i = 0; i < a.getCount(); i++) {
      a.getElement(i, v);
      let [x, y, z] = isPos ? [v[0] - cx, v[1] - y0, v[2] - cz] : v;
      [x, z] = [c * x + sn * z, -sn * x + c * z];
      a.setElement(i, isPos ? [x * s, y * s, z * s] : [x, y, z]);
    }
  }
}

// Textures: at most TEX px, PNG for the colour (no compression extension the rigger may not read), JPEG otherwise.
for (const t of root.listTextures()) {
  const img = t.getImage();
  if (!img) continue;
  const meta = await sharp(img).metadata();
  const k = Math.min(1, TEX / Math.max(meta.width, meta.height));
  const resized = sharp(img).resize(Math.round(meta.width * k), Math.round(meta.height * k));
  const jpeg = t.getMimeType() !== 'image/png';
  t.setImage(await (jpeg ? resized.jpeg({ quality: 90 }) : resized.png()).toBuffer());
  console.log(`texture ${t.getName() || ''} ${meta.width}x${meta.height} -> ${Math.round(meta.width * k)}`);
}
await io.write(outPath, doc);
console.log(`wrote ${outPath}`);
