// Ready-made standing poses for the character creator, from OpenSculptBoy's pose library (CC0: its own and the
// MakeHuman community pose packs), added to the game's clips as Pose_<name> (static, two keys a second apart).
//
// The library keeps each bone's turn from its parent with every bone at rest along the world axes (Anny's, Z up):
// a bone's world turn from rest is the product down its chain, carried to glTF's Y up (-90 deg about X). Checked
// against the library's idle and the same idle exported by OpenSculptBoy (skin_f.glb): median 0.02 deg, worst 1.1.
// Here each game bone takes that turn on top of its own rest; the pelvis is lowered or raised so the lower foot
// stands where it stands at rest.
//
//   node tools/assets/anny/add_lib_poses.mjs <opensculptboy>/src/anny/data/poses apps/web/public/models/character_anny.glb relaxed weight_shift ...
import fs from 'node:fs';
import * as THREE from 'three';
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { MeshoptDecoder, MeshoptEncoder } from 'meshoptimizer';
import { RENAME } from './build_human.mjs';

const [libDir, gamePath, ...names] = process.argv.slice(2);
await MeshoptDecoder.ready;
await MeshoptEncoder.ready;
const meta = JSON.parse(fs.readFileSync(`${libDir}/library.json`));
const buf = fs.readFileSync(`${libDir}/library.safetensors`);
const hn = Number(buf.readBigUInt64LE(0)), hdr = JSON.parse(buf.subarray(8, 8 + hn));
const tensor = (k) => new Float32Array(buf.buffer.slice(buf.byteOffset + 8 + hn + hdr[k].data_offsets[0], buf.byteOffset + 8 + hn + hdr[k].data_offsets[1]));
const rot = tensor('rotations'), NB = meta.bones.length;

const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'meshopt.decoder': MeshoptDecoder, 'meshopt.encoder': MeshoptEncoder });
const G = await io.read(gamePath);
const root = G.getRoot(), buffer = root.listBuffers()[0];
const objs = new Map();
for (const n of root.listNodes()) { const o = new THREE.Object3D(); o.name = n.getName(); o.position.fromArray(n.getTranslation()); o.quaternion.fromArray(n.getRotation()); o.scale.fromArray(n.getScale()); objs.set(n, o); }
for (const n of root.listNodes()) for (const c of n.listChildren()) objs.get(n).add(objs.get(c));
const scene = new THREE.Object3D();
for (const n of root.getDefaultScene().listChildren()) scene.add(objs.get(n));
const node = new Map([...objs].map(([n, o]) => [o.name, n])), obj = new Map([...objs.values()].map((o) => [o.name, o]));
const rest = new Map([...obj].map(([k, o]) => [k, { q: o.quaternion.clone(), p: o.position.clone() }]));
const reset = () => { for (const [k, o] of obj) { o.quaternion.copy(rest.get(k).q); o.position.copy(rest.get(k).p); } scene.updateMatrixWorld(true); };
reset();
const restW = new Map([...obj].map(([k, o]) => [k, o.getWorldQuaternion(new THREE.Quaternion())]));
const gameName = (b) => RENAME[b] ?? b;
const footLow = () => Math.min(...['foot_l', 'foot_r', 'ball_l', 'ball_r'].map((n) => obj.get(n)).filter(Boolean).map((o) => o.getWorldPosition(new THREE.Vector3()).y));
const low0 = footLow();
const A = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), -Math.PI / 2), Ai = A.clone().invert();
// The library's parents by name (the game hierarchy, through the renames).
const libIdx = new Map(meta.bones.map((b, i) => [gameName(b), i]));
const order = [...obj.values()].filter((o) => libIdx.has(o.name)).sort((a, b) => { const d = (o) => { let k = 0; for (let p = o.parent; p; p = p.parent) k++; return k; }; return d(a) - d(b); });

// (`<pose>+hands=<other>`: the fingers (and thumbs) from another pose of the library: most of its poses share one
// hand, curled 30-37 deg a joint with the thumb on the index, a claw in the creator; MakeHuman's "At attention"
// (mh_attention) holds them nearly straight, the thumb in.)
// (`+arms=<other>`: the arms, the clavicle down to the wrist, from another pose: the owner wanted "At ease"'s
// stance with the arms just hanging down, not behind the back.)
const ARM = /^(clavicle|clavicle_out|upperarm|upperarm_twist_\d+|lowerarm|lowerarm_twist_\d+|hand)_[lr]$/;
const FINGER = /^(thumb|index|middle|ring|pinky)_\d+_[lr]$|^(index|middle|ring|pinky)_meta(carpal)?_[lr]$/;
for (const spec of names) {
  const [name, ...opts] = spec.split('+');
  const from = (k) => { const o = opts.find((x) => x.startsWith(k + '=')); return o ? meta.entries.find((x) => (x.name ?? x.id) === o.slice(k.length + 1)) : null; };
  const handsFrom = from('hands'), armsFrom = from('arms');
  const e = meta.entries.find((x) => (x.name ?? x.id) === name);
  if (!e) throw new Error(`no pose ${name}`);
  reset();
  const W = new Map();
  for (const o of order) {
    const src = handsFrom && FINGER.test(o.name) ? handsFrom : armsFrom && ARM.test(o.name) ? armsFrom : e;
    const b = libIdx.get(o.name), q = new THREE.Quaternion().fromArray(rot.subarray((src.start * NB + b) * 4, (src.start * NB + b) * 4 + 4));
    let p = o.parent; while (p && !W.has(p.name)) p = p.parent;
    W.set(o.name, p ? W.get(p.name).clone().multiply(q) : q);
    const world = A.clone().multiply(W.get(o.name)).multiply(Ai).multiply(restW.get(o.name));
    o.quaternion.copy(o.parent.getWorldQuaternion(new THREE.Quaternion()).invert().multiply(world));
    o.updateMatrixWorld(true);
  }
  const pel = obj.get('pelvis');
  pel.position.y += low0 - footLow();
  scene.updateMatrixWorld(true);
  const clip = `Pose_${name}`;
  for (const a of root.listAnimations()) if (a.getName() === clip) a.dispose();
  const anim = G.createAnimation(clip);
  const times = new Float32Array([0, 1]);
  for (const o of [...order, pel]) {
    const path = o === pel && order.includes(pel) && anim.listChannels().some((c) => c.getTargetNode() === node.get('pelvis') && c.getTargetPath() === 'rotation') ? 'translation' : 'rotation';
    const v = path === 'rotation' ? [...o.quaternion.toArray(), ...o.quaternion.toArray()] : [...o.position.toArray(), ...o.position.toArray()];
    const inp = G.createAccessor().setType('SCALAR').setArray(times).setBuffer(buffer);
    const out = G.createAccessor().setType(path === 'rotation' ? 'VEC4' : 'VEC3').setArray(new Float32Array(v)).setBuffer(buffer);
    const s = G.createAnimationSampler().setInput(inp).setOutput(out).setInterpolation('LINEAR');
    anim.addSampler(s).addChannel(G.createAnimationChannel().setTargetNode(node.get(o.name)).setTargetPath(path).setSampler(s));
  }
  console.log(`${clip}: ${order.length} bones, pelvis ${(pel.position.y - rest.get('pelvis').p.y >= 0 ? '+' : '')}${((pel.position.y - rest.get('pelvis').p.y) * 100).toFixed(1)} cm`);
}
await io.write(gamePath, G);
console.log(`${gamePath}: ${root.listAnimations().length} clips`);
