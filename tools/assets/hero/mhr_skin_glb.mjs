// Re-skin a hero body GLB with the MHR skeleton from mhr_skin.py: the old skin, its joints and animations go, the
// 52 Mixamo-named joints (fingers included) come in as plain translations at the sheet pose (fitToRest in
// apps/web/src/render/rebind.ts reads only joint positions), with mhr_skin.py's 4 weights per vertex.
//
//   node tools/assets/hero/mhr_skin_glb.mjs <body.glb> <mhr.json> <out.glb>
// Then hero_body_pack.mjs <out.glb> apps/web/public/models/bodies/hero_<id>.glb.
import fs from 'node:fs';
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { prune } from '@gltf-transform/functions';
import { MeshoptDecoder, MeshoptEncoder } from 'meshoptimizer';

const [inPath, jsonPath, outPath] = process.argv.slice(2);
const rig = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
const J = new Uint16Array(Uint8Array.from(Buffer.from(rig.J, 'base64')).buffer);
const W = new Float32Array(Uint8Array.from(Buffer.from(rig.W, 'base64')).buffer);

await MeshoptEncoder.ready;
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'meshopt.decoder': MeshoptDecoder, 'meshopt.encoder': MeshoptEncoder });
const doc = await io.read(inPath);
const root = doc.getRoot();
const scene = root.getDefaultScene() ?? root.listScenes()[0];
const buffer = root.listBuffers()[0];

const body = root.listNodes().find((n) => n.getMesh());
const prim = body.getMesh().listPrimitives()[0];
if (prim.getAttribute('POSITION').getCount() !== rig.count) throw new Error(`vertex count ${prim.getAttribute('POSITION').getCount()} != ${rig.count}`);

// Out with the old rig: animations, skin, joints and the nodes that only held them.
for (const a of root.listAnimations()) a.dispose();
const old = body.getSkin();
for (const n of root.listNodes()) if (n !== body) n.dispose();
old?.dispose();
for (const c of scene.listChildren()) scene.removeChild(c);
body.setTranslation([0, 0, 0]).setRotation([0, 0, 0, 1]).setScale([1, 1, 1]);
scene.addChild(body);

const joints = rig.names.map((name) => doc.createNode(name));
rig.names.forEach((_, i) => {
  const p = rig.parents[i];
  const at = rig.joints[i];
  const from = p >= 0 ? rig.joints[p] : [0, 0, 0];
  joints[i].setTranslation([at[0] - from[0], at[1] - from[1], at[2] - from[2]]);
  if (p >= 0) joints[p].addChild(joints[i]);
  else scene.addChild(joints[i]);
});
const ibm = new Float32Array(16 * joints.length);
rig.joints.forEach(([x, y, z], i) => ibm.set([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, -x, -y, -z, 1], 16 * i));
const skin = doc.createSkin('mhr').setInverseBindMatrices(doc.createAccessor('ibm').setType('MAT4').setArray(ibm).setBuffer(buffer));
for (const j of joints) skin.addJoint(j);
skin.setSkeleton(joints[0]);
body.setSkin(skin);
// Hands turned to our skeleton's roll (mhr_skin.py): new positions and normals. Tangents would no longer match.
if (rig.P) {
  prim.getAttribute('POSITION').setArray(new Float32Array(Uint8Array.from(Buffer.from(rig.P, 'base64')).buffer));
  prim.getAttribute('NORMAL')?.setArray(new Float32Array(Uint8Array.from(Buffer.from(rig.N, 'base64')).buffer));
  prim.getAttribute('TANGENT')?.dispose();
}
prim.setAttribute('JOINTS_0', doc.createAccessor('joints').setType('VEC4').setArray(Uint8Array.from(J)).setBuffer(buffer));
prim.setAttribute('WEIGHTS_0', doc.createAccessor('weights').setType('VEC4').setArray(W).setBuffer(buffer));

await doc.transform(prune());
await io.write(outPath, doc);
console.log(`${outPath}: ${joints.length} joints, ${rig.count} vertices`);
