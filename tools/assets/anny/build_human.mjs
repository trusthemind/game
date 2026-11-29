// Build a game human body (human_<sex>_anny.glb, the default body; ?skel=ual the old ones) from an OpenSculptBoy export
// (`opensculptboy export … --eyes --lashes medium --teeth`, the Anny body and its MakeHuman rig):
//  - the rig's bones renamed to the game's (pelvis, spine_01…, upperarm_l, hand_l, thumb_01_l…) where they are the
//    same joint, so everything that looks bones up by name (clips, gear, IK, weapons, hair) finds them; the others
//    named so render/character.ts regionForBone puts their skin where it belongs (upperarm_twist_01_l: the top,
//    pelvis_spine05: the trousers, index_metacarpal_l: the hands, ball_toe2_1_l: the boots…);
//  - the head primitive merged into the skin one (the atlas has the face too): one body mesh, one material, as the
//    game's skin shader wants; the mesh named `body`;
//  - its own clips dropped (the game's are retargeted to this skeleton: retarget_clips.mjs), textures packed (colour
//    1024, others 512, WebP), face shapes kept sparse, meshopt.
//
//   node tools/assets/anny/build_human.mjs <export.glb> apps/web/public/models/human_<sex>_anny.glb
import fs from 'node:fs';
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { dedup, meshopt, prune, quantize, sparse, textureCompress } from '@gltf-transform/functions';
import { MeshoptDecoder, MeshoptEncoder } from 'meshoptimizer';
import sharp from 'sharp';

/** MakeHuman bone -> game bone. */
export const RENAME = { root: 'pelvis', spine05: 'pelvis_spine05', spine04: 'pelvis_spine04', spine03: 'spine_01', spine02: 'spine_02', spine01: 'spine_03', neck01: 'neck_01', neck02: 'neck_02', neck03: 'neck_03', head: 'Head' };
for (const [S, s] of [['L', 'l'], ['R', 'r']]) {
  Object.assign(RENAME, {
    [`pelvis.${S}`]: `pelvis_${s}`,
    [`clavicle.${S}`]: `clavicle_${s}`,
    [`shoulder01.${S}`]: `clavicle_out_${s}`,
    [`upperarm01.${S}`]: `upperarm_${s}`,
    [`upperarm02.${S}`]: `upperarm_twist_01_${s}`,
    [`lowerarm01.${S}`]: `lowerarm_${s}`,
    [`lowerarm02.${S}`]: `lowerarm_twist_01_${s}`,
    [`wrist.${S}`]: `hand_${s}`,
    [`upperleg01.${S}`]: `thigh_${s}`,
    [`upperleg02.${S}`]: `thigh_twist_01_${s}`,
    [`lowerleg01.${S}`]: `calf_${s}`,
    [`lowerleg02.${S}`]: `calf_twist_01_${s}`,
    [`foot.${S}`]: `foot_${s}`,
    [`eye.${S}`]: `eye_${s}`,
  });
  ['index', 'middle', 'ring', 'pinky'].forEach((f, n) => (RENAME[`metacarpal${n + 1}.${S}`] = `${f}_metacarpal_${s}`));
  ['thumb', 'index', 'middle', 'ring', 'pinky'].forEach((f, n) => {
    for (let k = 1; k <= 3; k++) RENAME[`finger${n + 1}-${k}.${S}`] = `${f}_0${k}_${s}`;
  });
  for (let t = 1; t <= 5; t++) for (let k = 1; k <= 3; k++) RENAME[`toe${t}-${k}.${S}`] = t === 1 && k === 1 ? `ball_${s}` : `ball_toe${t}_${k}_${s}`;
  for (let k = 5; k <= 7; k++) RENAME[`tongue0${k}.${S}`] = `tongue0${k}_${s}`;
}

if (process.argv[1]?.endsWith('build_human.mjs')) {
  const [inPath, outPath] = process.argv.slice(2);
  await MeshoptEncoder.ready;
  const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'meshopt.decoder': MeshoptDecoder, 'meshopt.encoder': MeshoptEncoder });
  const doc = await io.read(inPath);
  const root = doc.getRoot();
  let renamed = 0;
  for (const n of root.listNodes()) {
    const to = RENAME[n.getName()];
    if (to) (n.setName(to), renamed++);
  }
  for (const a of root.listAnimations()) a.dispose();
  for (const t of root.listTextures()) if (/thickness|curvature/i.test(t.getName() ?? '')) t.dispose();
  const mats = Object.fromEntries(root.listMaterials().map((m) => [m.getName(), m]));
  for (const m of root.listMeshes()) {
    m.setName('body');
    for (const p of m.listPrimitives()) {
      for (const s of p.listSemantics()) if (s.startsWith('_')) p.setAttribute(s, null);
      if (p.getMaterial() === mats.head && mats.skin) p.setMaterial(mats.skin);
    }
  }
  // The head primitive into the skin one: gltf-transform's join() leaves primitives with morph targets alone.
  for (const m of root.listMeshes()) {
    const skins = m.listPrimitives().filter((p) => p.getMaterial() === mats.skin);
    if (skins.length < 2) continue;
    const [a, ...rest] = skins;
    for (const b of rest) {
      const na = a.getAttribute('POSITION').getCount();
      for (const sem of a.listSemantics()) {
        const x = a.getAttribute(sem), y = b.getAttribute(sem);
        if (!y) throw new Error(`head primitive lacks ${sem}`);
        const Arr = x.getArray().constructor;
        const arr = new Arr(x.getArray().length + y.getArray().length);
        arr.set(x.getArray());
        arr.set(y.getArray(), x.getArray().length);
        x.setArray(arr);
      }
      const ia = a.getIndices().getArray(), ib = b.getIndices().getArray();
      const idx = new Uint32Array(ia.length + ib.length);
      idx.set(ia);
      for (let i = 0; i < ib.length; i++) idx[ia.length + i] = ib[i] + na;
      a.getIndices().setArray(idx);
      const ta = a.listTargets(), tb = b.listTargets();
      ta.forEach((t, k) => {
        for (const sem of t.listSemantics()) {
          const x = t.getAttribute(sem), y = tb[k]?.getAttribute(sem);
          const arr = new Float32Array(x.getArray().length + (y ? y.getArray().length : b.getAttribute('POSITION').getCount() * 3));
          arr.set(x.getArray());
          if (y) arr.set(y.getArray(), x.getArray().length);
          x.setArray(arr);
        }
      });
      b.dispose();
    }
  }
  mats.head?.dispose();
  for (const n of root.listNodes()) if (n.getMesh()) n.setName('body');
  await doc.transform(
    prune(),
    dedup(),
    textureCompress({ encoder: sharp, targetFormat: 'webp', slots: /^(normalTexture|metallicRoughnessTexture|occlusionTexture)$/, resize: [512, 512], quality: 85 }),
    textureCompress({ encoder: sharp, targetFormat: 'webp', resize: [1024, 1024], quality: 82 }),
    sparse({ ratio: 0.33 }),
    quantize(),
    meshopt({ encoder: MeshoptEncoder }),
  );
  const prims = root.listMeshes().flatMap((m) => m.listPrimitives().map((p) => p.getMaterial()?.getName()));
  await io.write(outPath, doc);
  console.log(`${outPath}: ${renamed} bones renamed, primitives ${prims.join(', ')}, ${(fs.statSync(outPath).size / 1024).toFixed(0)} KB`);
}
