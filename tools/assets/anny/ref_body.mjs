// The fit reference itself as a game body (a whole model, look.model / CharLab `&model=ref_<sex>`): the Tripo mesh
// and texture of the invented person the Anny body was fitted to (refs/ai/3d, OpenSculptBoy handoff replica.glb),
// skinned to Anny's rig so it plays the game's clips. Its skin is the reference's as generated, with its underwear
// (there is no nude version of it).
//  - the mesh simplified to ~20k triangles, textures 1024 (colour; 2048 with --nude: the face carries a photo) / 512 (others) WebP;
//  - Anny posed as fitted (the export's `pose` clip) and lined up with it (a translation, refined on the nearest
//    points: ~7 mm median), each vertex takes the skin weights of the 3 nearest Anny skin vertices (by distance);
//  - bound to Anny's skeleton in that pose; the bones renamed to the game's (build_human.mjs RENAME).
//
//   node tools/assets/anny/ref_body.mjs <replica.glb> <opensculptboy export with the pose clip.glb> apps/web/public/models/bodies/ref_<sex>.glb [apps/web/public/models/human_<sex>_ref.glb] [--nude]
// The 4th: the same as the game's body (Anny's rig at rest, its skin mesh named `body`), the default one.
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { dedup, meshopt, prune, quantize, simplify, textureCompress, weld } from '@gltf-transform/functions';
import { MeshoptDecoder, MeshoptEncoder, MeshoptSimplifier } from 'meshoptimizer';
import { chromium } from 'playwright';
import sharp from 'sharp';
import { RENAME } from './build_human.mjs';

// --nude: a body with no underwear in its colour map (a nude reference): nothing marked as cloth.
const NUDE = process.argv.includes('--nude');
const ARGS = process.argv.filter((a) => a !== '--nude');
const [refPath, annyPath, outPath] = ARGS.slice(2).map((p) => path.resolve(p));
const repo = path.resolve(new URL('../../..', import.meta.url).pathname);
await MeshoptEncoder.ready;
await MeshoptSimplifier.ready;
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'meshopt.decoder': MeshoptDecoder, 'meshopt.encoder': MeshoptEncoder });

// 1. The reference, simplified.
const ref = await io.read(refPath);
const tris0 = ref.getRoot().listMeshes()[0].listPrimitives()[0].getIndices().getCount() / 3;
await ref.transform(weld(), simplify({ simplifier: MeshoptSimplifier, ratio: Math.min(1, Number(process.env.REF_TRIS || 20000) / tris0), error: 0.002, lockBorder: NUDE }));
const tris1 = ref.getRoot().listMeshes()[0].listPrimitives()[0].getIndices().getCount() / 3;
const simplified = Buffer.from(await io.writeBinary(ref));

// 2-3. Skinned in the page.
const page = `<!doctype html><script type="importmap">{"imports":{"three":"/three/build/three.module.js","three/addons/":"/three/examples/jsm/"}}</script><script type="module">
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js';
const L = new GLTFLoader();
const LM = await fetch('/lm.json').then((r) => (r.ok ? r.json() : null)).then((j) => j?.landmarks ?? null);
const [A, T] = await Promise.all([L.loadAsync('/anny.glb'), L.loadAsync('/ref.glb')]);
const clip = A.animations.find((c) => c.name === 'pose');
const restTRS = []; A.scene.traverse((o) => { if (o.isBone) restTRS.push([o, o.quaternion.clone(), o.position.clone()]); });
if (clip) { const mx = new THREE.AnimationMixer(A.scene); mx.clipAction(clip).play(); mx.setTime(0); }
A.scene.updateMatrixWorld(true);
let skin; A.scene.traverse((o) => { if (o.isSkinnedMesh && o.material.name === 'skin') skin = o; });
const sk = skin.skeleton;
const n = skin.geometry.attributes.position.count;
const ap = new Float32Array(n * 3), p = new THREE.Vector3();
for (let i = 0; i < n; i++) { skin.getVertexPosition(i, p); p.applyMatrix4(skin.matrixWorld); ap.set([p.x, p.y, p.z], i * 3); }
let tm; T.scene.traverse((o) => { if (o.isMesh) tm = o; }); T.scene.updateMatrixWorld(true);
// (An unlit reference, as some Sketchfab ones: the game body is lit, a standard material with its colour map.)
if (!tm.material.isMeshStandardMaterial) tm.material = new THREE.MeshStandardMaterial({ map: tm.material.map, roughness: 0.6, name: tm.material.name });
const geo = tm.geometry.clone(); geo.applyMatrix4(tm.matrixWorld);
// (The game's hair and fit code read the body's normals: smooth ones where the reference has none.)
window.__hadNormals = !!geo.attributes.normal;
if (!geo.attributes.normal) geo.computeVertexNormals();
const tp = geo.attributes.position;
// Grid over Anny's posed skin.
const G = 0.03, grid = new Map(), key = (x, y, z) => Math.floor(x / G) + ',' + Math.floor(y / G) + ',' + Math.floor(z / G);
for (let i = 0; i < n; i++) { const k = key(ap[i * 3], ap[i * 3 + 1], ap[i * 3 + 2]); (grid.get(k) ?? grid.set(k, []).get(k)).push(i); }
const nearest = (x, y, z, K) => {
  const best = [];
  for (let r = 1; r <= 4 && best.length < K; r++) {
    best.length = 0;
    const cx = Math.floor(x / G), cy = Math.floor(y / G), cz = Math.floor(z / G);
    for (let dx = -r; dx <= r; dx++) for (let dy = -r; dy <= r; dy++) for (let dz = -r; dz <= r; dz++) for (const i of grid.get((cx + dx) + ',' + (cy + dy) + ',' + (cz + dz)) ?? []) {
      const d = (ap[i * 3] - x) ** 2 + (ap[i * 3 + 1] - y) ** 2 + (ap[i * 3 + 2] - z) ** 2;
      if (best.length < K) { best.push([d, i]); best.sort((a, b) => a[0] - b[0]); } else if (d < best[K - 1][0]) { best[K - 1] = [d, i]; best.sort((a, b) => a[0] - b[0]); }
    }
  }
  return best;
};
// The reference into Anny's frame: a translation, refined on the nearest points (the reference stands where Anny was
// fitted to it, a few cm off in depth).
const off = new THREE.Vector3();
for (let it = 0; it < 10; it++) {
  const d = [[], [], []];
  for (let i = 0; i < tp.count; i += 5) { const x = tp.getX(i) + off.x, y = tp.getY(i) + off.y, z = tp.getZ(i) + off.z, b = nearest(x, y, z, 1)[0]; if (!b || b[0] > 0.01) continue; const j = b[1]; d[0].push(ap[j * 3] - x); d[1].push(ap[j * 3 + 1] - y); d[2].push(ap[j * 3 + 2] - z); }
  const med = (a) => (a.sort((u, v) => u - v), a[a.length >> 1] ?? 0);
  off.x += med(d[0]); off.y += med(d[1]); off.z += med(d[2]);
}
geo.translate(off.x, off.y, off.z);
const si = skin.geometry.attributes.skinIndex, sw = skin.geometry.attributes.skinWeight;
const SI = new Uint16Array(tp.count * 4), SW = new Float32Array(tp.count * 4), dists = [];
for (let i = 0; i < tp.count; i++) {
  const near = nearest(tp.getX(i), tp.getY(i), tp.getZ(i), 3);
  dists.push(Math.sqrt(near[0]?.[0] ?? 1));
  const acc = new Map();
  let ws = 0;
  for (const [d, j] of near) { const w = 1 / (Math.sqrt(d) + 0.002); ws += w; for (let c = 0; c < 4; c++) { const b = si.getComponent(j, c), v = sw.getComponent(j, c) * w; if (v) acc.set(b, (acc.get(b) ?? 0) + v); } }
  const top = [...acc].sort((a, b) => b[1] - a[1]).slice(0, 4), s = top.reduce((a, t) => a + t[1], 0) || 1;
  top.forEach(([b, v], c) => { SI[i * 4 + c] = b; SW[i * 4 + c] = v / s; });
}
// Smoothed over the mesh where the arm's bones and the trunk's meet (the armpit, the shoulder): taken from the
// nearest Anny skin alone, neighbours there mixed them in quite different shares, and as the arm moved off the body
// the skin between them tore (edges up to 5.5x their length).
{
  const nb = Array.from({ length: tp.count }, () => new Set());
  const ix = geo.index.array;
  for (let t = 0; t < ix.length; t += 3) for (let e = 0; e < 3; e++) { nb[ix[t + e]].add(ix[t + (e + 1) % 3]); nb[ix[t + (e + 1) % 3]].add(ix[t + e]); }
  const arm = new Set(sk.bones.map((b, i) => (/upperarm|lowerarm|shoulder|clavicle/i.test(b.name) ? i : -1)).filter((i) => i >= 0));
  const trunk = new Set(sk.bones.map((b, i) => (/^spine|^neck|^root$|^pelvis/i.test(b.name) ? i : -1)).filter((i) => i >= 0));
  const mixed = new Uint8Array(tp.count);
  for (let i = 0; i < tp.count; i++) { let a = 0, t = 0; for (let c = 0; c < 4; c++) { if (arm.has(SI[i * 4 + c])) a += SW[i * 4 + c]; if (trunk.has(SI[i * 4 + c])) t += SW[i * 4 + c]; } if (a > 0.05 && t > 0.05) mixed[i] = 1; }
  // ... and two rings round them.
  for (let r = 0; r < 2; r++) { const m2 = mixed.slice(); for (let i = 0; i < tp.count; i++) if (mixed[i]) for (const j of nb[i]) m2[j] = 1; mixed.set(m2); }
  const W = Array.from({ length: tp.count }, (_, i) => { const m = new Map(); for (let c = 0; c < 4; c++) if (SW[i * 4 + c]) m.set(SI[i * 4 + c], SW[i * 4 + c]); return m; });
  for (let it = 0; it < 10; it++) {
    const next = W.map((m) => m);
    for (let i = 0; i < tp.count; i++) {
      if (!mixed[i]) continue;
      const acc = new Map(); let n = 1;
      for (const [b, w] of W[i]) acc.set(b, w);
      for (const j of nb[i]) { n++; for (const [b, w] of W[j]) acc.set(b, (acc.get(b) ?? 0) + w); }
      for (const [b, w] of acc) acc.set(b, w / n);
      next[i] = acc;
    }
    for (let i = 0; i < tp.count; i++) W[i] = next[i];
  }
  // One set of weights per position: the uv seams split vertices, and their two sides (different neighbours) had
  // come out apart: the skin cracked open along the seams.
  const byPos = new Map();
  for (let i = 0; i < tp.count; i++) { const k = [tp.getX(i), tp.getY(i), tp.getZ(i)].map((x) => Math.round(x * 1e5)).join(','); (byPos.get(k) ?? byPos.set(k, []).get(k)).push(i); }
  for (const grp of byPos.values()) {
    if (grp.length < 2 || !grp.some((i) => mixed[i])) continue;
    const acc = new Map();
    for (const i of grp) for (const [b, w] of W[i]) acc.set(b, (acc.get(b) ?? 0) + w / grp.length);
    for (const i of grp) (W[i] = acc), (mixed[i] = 1);
  }
  for (let i = 0; i < tp.count; i++) {
    if (!mixed[i]) continue;
    const top = [...W[i]].sort((a, b) => b[1] - a[1]).slice(0, 4), s = top.reduce((a, t) => a + t[1], 0) || 1;
    for (let c = 0; c < 4; c++) { SI[i * 4 + c] = top[c] ? top[c][0] : 0; SW[i * 4 + c] = top[c] ? top[c][1] / s : 0; }
  }
}
// The face rigid on the head: the nearest Anny skin round the mouth is weighted to the jaw, the tongue and the
// lips' bones (the game moves them), and on a reference's lips, which lie a few mm off Anny's, they pulled the
// mouth open and twisted it (a tongue bone on the lower lip). A reference's face is a painted mask: it doesn't talk.
// And the genitals rigid on the pelvis: between the thighs they took the legs' weights and ballooned in the stance.
{
  const headI = sk.bones.findIndex((b) => /^head$/i.test(b.name));
  const rootI = sk.bones.findIndex((b) => /^root$/i.test(b.name));
  const under = (b, a) => { for (let o = b.parent; o; o = o.parent) if (o === a) return true; return false; };
  const toHead = new Set(sk.bones.map((b, i) => (under(b, sk.bones[headI]) ? i : -1)).filter((i) => i >= 0));
  const W = (i) => sk.bones[i].getWorldPosition(new THREE.Vector3());
  const R = W(rootI), legs = sk.bones.filter((b) => /^upperleg01/i.test(b.name)).map((b) => b.getWorldPosition(new THREE.Vector3()));
  const hipY = (legs[0].y + legs[1].y) / 2;
  let nf = 0, ng = 0;
  const ss = (e0, e1, x) => { const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0))); return t * t * (3 - 2 * t); };
  for (let i = 0; i < tp.count; i++) {
    const acc = new Map();
    let moved = 0;
    for (let c = 0; c < 4; c++) { let b = SI[i * 4 + c]; const w = SW[i * 4 + c]; if (!w) continue; if (toHead.has(b)) { b = headI; moved = 1; } acc.set(b, (acc.get(b) ?? 0) + w); }
    // (The genital zone: in front of the crotch, within ~5 cm of the middle, from the hip joints down 25 cm.)
    const x = tp.getX(i) - R.x, y = tp.getY(i), z = tp.getZ(i) - R.z;
    const g = (1 - ss(0.035, 0.06, Math.abs(x))) * ss(hipY - 0.27, hipY - 0.23, y) * (1 - ss(hipY - 0.02, hipY + 0.03, y)) * ss(-0.01, 0.02, z);
    if (g > 0) { for (const [b, w] of acc) acc.set(b, w * (1 - g)); acc.set(rootI, (acc.get(rootI) ?? 0) + g); ng++; }
    if (!moved && !(g > 0)) continue;
    nf += moved;
    const top = [...acc].sort((a, b) => b[1] - a[1]).slice(0, 4), s = top.reduce((a, t) => a + t[1], 0) || 1;
    for (let c = 0; c < 4; c++) { SI[i * 4 + c] = top[c] ? top[c][0] : 0; SW[i * 4 + c] = top[c] ? top[c][1] / s : 0; }
  }
  window.__rigid = \`face \${nf} vertices onto the head, genitals \${ng} onto the pelvis\`;
}
// A grafted head (head_swap.mjs: the reference's neck over the body's, two layers a few mm apart): round the neck,
// from the chin to 9 cm under it, each vertex takes the mean of the weights within 2.5 cm of it, both layers alike,
// so they move as one (apart, the body's neck poked through the head's in flaps once posed).
// A nude body made from a default one (anatomy_swap.mjs): the trunk's weights evened over 3 cm, between the hips and
// the shoulders: the skin drawn onto the model's under the old underwear took nearer Anny weights of other bones
// (the breasts') than the skin round it, and a crease showed along the old hems once posed.
if (${NUDE && process.env.EVEN_TRUNK !== '0'}) {
  const hip = sk.bones.filter((b) => /^upperleg01/i.test(b.name)).map((b) => b.getWorldPosition(new THREE.Vector3()).y);
  const sh = sk.bones.filter((b) => /^(upperarm01|shoulder01)/i.test(b.name)).map((b) => b.getWorldPosition(new THREE.Vector3()).y);
  // (From just over the hip joints: the genitals under them stay rigid on the pelvis.)
  const y0 = Math.max(...hip) + 0.04, y1 = Math.max(...sh) - 0.03, R2 = 0.03;
  const zone = [];
  for (let i = 0; i < tp.count; i++) { const y = tp.getY(i); if (y > y0 - R2 && y < y1 + R2) zone.push(i); }
  const g = new Map(), K = (x, y, z) => Math.floor(x / R2) + ',' + Math.floor(y / R2) + ',' + Math.floor(z / R2);
  for (const i of zone) { const k = K(tp.getX(i), tp.getY(i), tp.getZ(i)); (g.get(k) ?? g.set(k, []).get(k)).push(i); }
  const W0 = new Map(zone.map((i) => { const m = new Map(); for (let c = 0; c < 4; c++) if (SW[i * 4 + c]) m.set(SI[i * 4 + c], SW[i * 4 + c]); return [i, m]; }));
  let ns = 0;
  for (const i of zone) {
    const y = tp.getY(i);
    if (y < y0 || y > y1) continue;
    const x = tp.getX(i), z = tp.getZ(i), cx = Math.floor(x / R2), cy = Math.floor(y / R2), cz = Math.floor(z / R2), acc = new Map();
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (let dz = -1; dz <= 1; dz++) for (const j of g.get((cx + dx) + ',' + (cy + dy) + ',' + (cz + dz)) ?? []) {
      const d2 = (tp.getX(j) - x) ** 2 + (tp.getY(j) - y) ** 2 + (tp.getZ(j) - z) ** 2;
      if (d2 > R2 * R2) continue;
      // (Not across the body: an arm hanging by the side, the other side of a thin waist.)
      if (Math.sign(tp.getX(j)) !== Math.sign(x) && Math.abs(x) > 0.04) continue;
      const w = 1 - Math.sqrt(d2) / R2;
      for (const [b, v] of W0.get(j)) acc.set(b, (acc.get(b) ?? 0) + v * w);
    }
    const top = [...acc].sort((a, b) => b[1] - a[1]).slice(0, 4), s = top.reduce((a, t) => a + t[1], 0) || 1;
    for (let c = 0; c < 4; c++) { SI[i * 4 + c] = top[c] ? top[c][0] : 0; SW[i * 4 + c] = top[c] ? top[c][1] / s : 0; }
    ns++;
  }
  window.__rigid += \`; trunk: \${ns} vertices' weights evened over 3 cm\`;
}
if (LM && LM.chin) {
  const y0 = LM.chin[1] + off.y - 0.09, y1 = LM.chin[1] + off.y + 0.005, R2 = 0.025;
  const zone = [];
  for (let i = 0; i < tp.count; i++) { const y = tp.getY(i); if (y > y0 - R2 && y < y1 + R2) zone.push(i); }
  const g = new Map(), K = (x, y, z) => Math.floor(x / R2) + ',' + Math.floor(y / R2) + ',' + Math.floor(z / R2);
  for (const i of zone) { const k = K(tp.getX(i), tp.getY(i), tp.getZ(i)); (g.get(k) ?? g.set(k, []).get(k)).push(i); }
  const W0 = new Map(zone.map((i) => { const m = new Map(); for (let c = 0; c < 4; c++) if (SW[i * 4 + c]) m.set(SI[i * 4 + c], SW[i * 4 + c]); return [i, m]; }));
  let ns = 0;
  for (const i of zone) {
    const y = tp.getY(i);
    if (y < y0 || y > y1) continue;
    const x = tp.getX(i), z = tp.getZ(i), cx = Math.floor(x / R2), cy = Math.floor(y / R2), cz = Math.floor(z / R2), acc = new Map();
    let n = 0;
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (let dz = -1; dz <= 1; dz++) for (const j of g.get((cx + dx) + ',' + (cy + dy) + ',' + (cz + dz)) ?? []) {
      if ((tp.getX(j) - x) ** 2 + (tp.getY(j) - y) ** 2 + (tp.getZ(j) - z) ** 2 > R2 * R2) continue;
      for (const [b, w] of W0.get(j)) acc.set(b, (acc.get(b) ?? 0) + w);
      n++;
    }
    const top = [...acc].sort((a, b) => b[1] - a[1]).slice(0, 4), s = top.reduce((a, t) => a + t[1], 0) || 1;
    for (let c = 0; c < 4; c++) { SI[i * 4 + c] = top[c] ? top[c][0] : 0; SW[i * 4 + c] = top[c] ? top[c][1] / s : 0; }
    ns++;
  }
  window.__rigid += \`; neck: \${ns} vertices' weights evened over 2.5 cm\`;
}
geo.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(SI, 4));
geo.setAttribute('skinWeight', new THREE.Float32BufferAttribute(SW, 4));
dists.sort((a, b) => a - b);
// The game body version (human_<sex>_ref.glb: a drop-in for Anny's own body mesh): the vertices taken back to Anny's
// rest pose through their own skinning (inverse of the blend of the posed bones), bound like Anny's skin.
const humanGlb = await (async () => {
  sk.update();
  const bm = sk.boneMatrices, M = new THREE.Matrix4(), Mi = new THREE.Matrix4(), tmp = new THREE.Matrix4();
  const rest = geo.clone(), rp = rest.attributes.position, rn = rest.attributes.normal, v = new THREE.Vector3();
  for (let i = 0; i < rp.count; i++) {
    M.set(0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0);
    for (let c = 0; c < 4; c++) { const w = SW[i * 4 + c]; if (!w) continue; tmp.fromArray(bm, SI[i * 4 + c] * 16); for (let e = 0; e < 16; e++) M.elements[e] += tmp.elements[e] * w; }
    Mi.copy(skin.bindMatrixInverse).multiply(M).multiply(skin.bindMatrix).invert();
    v.fromBufferAttribute(rp, i).applyMatrix4(Mi); rp.setXYZ(i, v.x, v.y, v.z);
    if (rn) { v.fromBufferAttribute(rn, i).transformDirection(Mi); rn.setXYZ(i, v.x, v.y, v.z); }
  }
  // The eyes' mark for the game's face shapes (bodyShape.ts: they shape the head round the point between the
  // eyes, which the game takes from the eyeball meshes; a reference has none): from the handoff's eye landmarks, at
  // the eyes' front, in the head bone's frame (the face is rigid on it; the game takes it to the model's space).
  let eyeMark = null;
  if (LM) {
    const toHead = new THREE.Matrix4().copy(sk.bones.find((b) => /^head$/i.test(b.name)).matrixWorld).invert();
    const eye = (sd) => { const a = LM['eye_inner_' + sd], b = LM['eye_outer_' + sd]; return new THREE.Vector3((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, Math.max(a[2], b[2]) + 0.004).add(off); };
    const l = eye('l'), r = eye('r'), c = l.clone().add(r).multiplyScalar(0.5);
    c.z = Math.max(l.z, r.z);
    eyeMark = { eyeHead: c.applyMatrix4(toHead).toArray().map((x) => +x.toFixed(4)), eyeDx: +(l.distanceTo(r) / 2).toFixed(4) };
    window.__eyes = 'eyes in the head bone ' + eyeMark.eyeHead.join(',') + ', half spacing ' + eyeMark.eyeDx;
  }
  for (const [bone, q, pp] of restTRS) (bone.quaternion.copy(q), bone.position.copy(pp));
  A.scene.updateMatrixWorld(true);
  const hm = new THREE.SkinnedMesh(rest, tm.material);
  hm.name = 'body';
  if (eyeMark) Object.assign(hm.userData, eyeMark);

  hm.material.name = 'skin';
  const meshes0 = []; A.scene.traverse((o) => { if (o.isMesh) meshes0.push(o); });
  for (const m of meshes0) m.parent.remove(m);
  A.scene.add(hm);
  hm.bind(new THREE.Skeleton(sk.bones, sk.boneInverses.map((x) => x.clone())), skin.bindMatrix.clone());
  const r = await new GLTFExporter().parseAsync(A.scene, { binary: true, animations: [] });
  A.scene.remove(hm);
  const u = new Uint8Array(r); let s2 = ''; for (let i = 0; i < u.length; i += 0x8000) s2 += String.fromCharCode(...u.subarray(i, i + 0x8000));
  // Posed again, for the whole-model version below.
  if (clip) { const mx = new THREE.AnimationMixer(A.scene); mx.clipAction(clip).play(); mx.setTime(0); }
  A.scene.updateMatrixWorld(true);
  return btoa(s2);
})();
// Bound to the skeleton as it stands (posed as fitted): that pose is its rest.
const mesh = new THREE.SkinnedMesh(geo, tm.material);
mesh.name = 'body';
const meshes = []; A.scene.traverse((o) => { if (o.isMesh) meshes.push(o); });
for (const m of meshes) m.parent.remove(m);
A.scene.add(mesh);
A.scene.updateMatrixWorld(true);
sk.calculateInverses();
mesh.bind(sk, new THREE.Matrix4());
const glb = await new GLTFExporter().parseAsync(A.scene, { binary: true, animations: [] });
const b = new Uint8Array(glb); let s = ''; for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
window.__out = { hadNormals: window.__hadNormals, rigid: window.__rigid, eyes: window.__eyes, glb: btoa(s), humanGlb, offset: off.toArray().map((x) => +x.toFixed(4)), median: +(dists[dists.length >> 1] * 1000).toFixed(1), p95: +(dists[Math.floor(dists.length * 0.95)] * 1000).toFixed(1) };
</script>`;
const server = http.createServer((req, res) => {
  const url = decodeURIComponent(req.url.split('?')[0]);
  if (url === '/') return res.writeHead(200, { 'content-type': 'text/html' }).end(page);
  // (The handoff's landmarks, beside its replica.glb: the eyes' mark for the game's face shapes.)
  if (url === '/lm.json') { const f = path.join(path.dirname(refPath), 'appearance.json'); return fs.existsSync(f) ? res.writeHead(200, { 'content-type': 'application/json' }).end(fs.readFileSync(f)) : res.writeHead(404).end(); }
  if (url === '/ref.glb') return res.writeHead(200, { 'content-type': 'application/octet-stream' }).end(simplified);
  const f = url === '/anny.glb' ? annyPath : url.startsWith('/three/') ? path.join(repo, 'node_modules/three', url.slice(7)) : null;
  if (!f || !fs.existsSync(f)) return res.writeHead(404).end();
  res.writeHead(200, { 'content-type': f.endsWith('.js') ? 'text/javascript' : 'application/octet-stream' }).end(fs.readFileSync(f));
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const browser = await chromium.launch({ args: ['--no-proxy-server'] });
const tab = await browser.newPage();
tab.on('pageerror', (e) => console.error('page:', e.message));
await tab.goto(`http://127.0.0.1:${server.address().port}/`);
await tab.waitForFunction(() => window.__out, null, { timeout: 600000, polling: 1000 });
const out = await tab.evaluate(() => window.__out);
if (!out.hadNormals) console.log("(the reference had no normals: smooth ones computed)");
console.log(out.rigid);
if (out.eyes) console.log(out.eyes);
await browser.close();
server.close();

// 4-5. Renamed and packed.
const doc = await io.readBinary(Buffer.from(out.glb, 'base64'));
let renamed = 0;
// (three.js drops the dots from node names on load: upperarm01.L came out as upperarm01L.)
const SAN = Object.fromEntries(Object.entries(RENAME).map(([k, v]) => [k.replace(/[\[\]\.:\/]/g, '').replace(/\s/g, '_'), v]));
for (const nd of doc.getRoot().listNodes()) { const to = RENAME[nd.getName()] ?? SAN[nd.getName()]; if (to) (nd.setName(to), renamed++); }
await doc.transform(
  prune(),
  dedup(),
  textureCompress({ encoder: sharp, targetFormat: 'webp', slots: /^(normalTexture|metallicRoughnessTexture|occlusionTexture)$/, resize: [512, 512], quality: 85 }),
  textureCompress({ encoder: sharp, targetFormat: 'webp', resize: NUDE ? [2048, 2048] : [1024, 1024], quality: 82 }),
  quantize(),
  meshopt({ encoder: MeshoptEncoder }),
);
await io.write(outPath, doc);

// The game body (4th argument): renamed, the grey underwear in its colour map marked by alpha 128 (the skin shader
// leaves it untinted: render/character.ts), packed.
const humanPath = ARGS[5] && path.resolve(ARGS[5]);
if (humanPath) {
  const hd = await io.readBinary(Buffer.from(out.humanGlb, 'base64'));
  for (const nd of hd.getRoot().listNodes()) { const to = RENAME[nd.getName()] ?? SAN[nd.getName()]; if (to) nd.setName(to); }
  const t = hd.getRoot().listMaterials()[0].getBaseColorTexture();
  const { data, info } = await sharp(Buffer.from(t.getImage())).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  let marked = 0;
  const mean = [0, 0, 0]; let nm = 0;
  for (let i = 0; i < data.length; i += 4) {
    const r = data[i], g = data[i + 1], b2 = data[i + 2], mx = Math.max(r, g, b2), mn = Math.min(r, g, b2);
    if (!NUDE && mx > 60 && (mx - mn) / mx < 0.12) (data[i + 3] = 128), marked++;
    else if (r - b2 > 25 && mx > 70) (mean[0] += r, mean[1] += g, mean[2] += b2, nm++);
  }
  t.setImage(new Uint8Array(await sharp(data, { raw: info }).png().toBuffer())).setMimeType('image/png');
  await hd.transform(
    prune(),
    dedup(),
    textureCompress({ encoder: sharp, targetFormat: 'webp', slots: /^(normalTexture|metallicRoughnessTexture|occlusionTexture)$/, resize: [512, 512], quality: 85 }),
    textureCompress({ encoder: sharp, targetFormat: 'webp', resize: NUDE ? [2048, 2048] : [1024, 1024], quality: 82 }),
    quantize(),
    meshopt({ encoder: MeshoptEncoder }),
  );
  await io.write(humanPath, hd);
  const hex = mean.map((v) => Math.round(v / nm).toString(16).padStart(2, '0')).join('');
  console.log(`${humanPath}: game body, ${marked} cloth texels marked, skin mean #${hex}, ${(fs.statSync(humanPath).size / 1024).toFixed(0)} KB`);
}
console.log(`${outPath}: ${Math.round(tris0)} -> ${Math.round(tris1)} triangles, ${renamed} bones renamed, offset ${out.offset}, to Anny's skin median ${out.median} mm, p95 ${out.p95} mm, ${(fs.statSync(outPath).size / 1024).toFixed(0)} KB`);
