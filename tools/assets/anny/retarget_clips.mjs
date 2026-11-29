// Retarget the game's clips (character.glb: the Quaternius UAL skeleton) onto the Anny rig of human_<sex>_anny.glb
// (build_human.mjs: MakeHuman bones, ours renamed): character_anny.glb, the skeleton and the clips (no mesh), loaded
// by default (?skel=ual: the old skeleton and clips).
//
// In headless three.js: the Anny bones that are ours are first turned to point the way ours do at rest (its A-pose
// arms out to our T-pose); then, frame by frame (30 fps), each takes the turn ours made from rest (world space), its
// pelvis follows ours, and the mid-forearm and mid-shin twist bones take half the hand's and the foot's turn round
// the limb (the wrist and the ankle don't wring). The other bones of its rig keep their rest.
//
// The trunk is measured from the idles instead (TRUNK): the reference export's own idle (`opensculptboy export …
// --animation idle`) is its neutral.
//
//   node tools/assets/anny/retarget_clips.mjs apps/web/public/models/character.glb apps/web/public/models/human_m_anny.glb <osb export with idle>.glb apps/web/public/models/character_anny.glb
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { dedup, meshopt, prune, resample } from '@gltf-transform/functions';
import { MeshoptDecoder, MeshoptEncoder } from 'meshoptimizer';
import { chromium } from 'playwright';
import { RENAME } from './build_human.mjs';

const [srcPath, rigPath, refPath, outPath] = process.argv.slice(2).map((p) => path.resolve(p));
const repo = path.resolve(new URL('../../..', import.meta.url).pathname);

const page = `<!doctype html><html><head><meta charset="utf-8">
<script type="importmap">{"imports":{"three":"/three/build/three.module.js","three/addons/":"/three/examples/jsm/"}}</script></head><body><script type="module">
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
const src = await loader.loadAsync('/src.glb');
const rig = await loader.loadAsync('/rig.glb');
// The OpenSculptBoy export the body was built from, with its own idle (original MakeHuman bone names).
const ref = await loader.loadAsync('/ref.glb');
const RENAME = ${JSON.stringify(RENAME)};
const skelOf = (scene) => { let s = null; scene.traverse((o) => { if (o.isSkinnedMesh && !s) s = o.skeleton; }); return s; };
const U = skelOf(src.scene), T = skelOf(rig.scene);
src.scene.updateMatrixWorld(true); rig.scene.updateMatrixWorld(true);
// Our rest: the skeleton as bound.
// (Its nodes as loaded: Skeleton.pose() would take the bind matrices as world, and this mesh's bindMatrix isn't identity.)
// The limbs are turned to point the way ours do at rest (its A-pose arms out to our T-pose). The trunk is not: its
// own curve is kept, and it takes the turns ours makes from our idle on top of its own idle (TRUNK below).
const AIM = {};
const TRUNK = new Set(['pelvis', 'spine_01', 'spine_02', 'spine_03', 'neck_01', 'Head']);
for (const s of ['l', 'r']) {
  // (Not the clavicles: turned to point as ours do, forward and in, they drew the shoulders 8-14 cm together; their
  // own rest kept, they take our turns from it, as the trunk does.)
  Object.assign(AIM, { ['upperarm_' + s]: 'lowerarm_' + s, ['lowerarm_' + s]: 'hand_' + s, ['hand_' + s]: 'middle_01_' + s, ['thigh_' + s]: 'calf_' + s, ['calf_' + s]: 'foot_' + s, ['foot_' + s]: 'ball_' + s });
  for (const f of ['thumb', 'index', 'middle', 'ring', 'pinky']) { AIM[f + '_01_' + s] = f + '_02_' + s; AIM[f + '_02_' + s] = f + '_03_' + s; }
}
const depth = (b) => { let d = 0; for (let o = b.parent; o; o = o.parent) d++; return d; };
const order = [...T.bones].sort((a, b) => depth(a) - depth(b));
const bind = new Map(T.bones.map((b) => [b, b.quaternion.clone()]));
const pairs = new Map();
for (const t of order) { const o = U.getBoneByName(t.name); if (o && !/twist/.test(t.name)) pairs.set(t, { o, oRest: new THREE.Quaternion(), tRest: new THREE.Quaternion() }); }
const wp = (b) => b.getWorldPosition(new THREE.Vector3());
const q = new THREE.Quaternion(), pq = new THREE.Quaternion();
// World turns off the matrices already updated (parents first; scales are 1): getWorldQuaternion climbs to the root every call.
const wq = (b, out) => out.setFromRotationMatrix(b.matrixWorld);
const mp = (b) => new THREE.Vector3().setFromMatrixPosition(b.matrixWorld);
for (const t of order) {
  const p = pairs.get(t);
  t.updateWorldMatrix(false, false);
  if (!p) continue;
  const c = AIM[t.name], tc = c && T.getBoneByName(c), oc = c && U.getBoneByName(c);
  if (tc && oc) {
    tc.updateWorldMatrix(true, false);
    const dT = wp(tc).sub(wp(t)), dO = wp(oc).sub(wp(p.o));
    if (dT.lengthSq() > 1e-10 && dO.lengthSq() > 1e-10) {
      q.setFromUnitVectors(dT.normalize(), dO.normalize());
      const w = t.getWorldQuaternion(new THREE.Quaternion()).premultiply(q);
      t.quaternion.copy(t.parent.getWorldQuaternion(pq).invert().multiply(w));
      t.updateWorldMatrix(false, true);
    }
  }
}
for (const [t, p] of pairs) { t.getWorldQuaternion(p.tRest); p.o.getWorldQuaternion(p.oRest); }
const aligned = new Map(T.bones.map((b) => [b, b.quaternion.clone()]));
// The trunk's neutral: ours is its Idle_Loop, the Anny one its own idle (each averaged over the loop). The UAL idle
// stoops (trunk ~7°, neck ~16° forward; the Anny idle ~3° and ~14°), and every clip stoops with it: measured from
// this neutral, they keep their moves and lose the stoop. The trunk's in-between bones (pelvis_spine05/04,
// neck_02/03) hold the Anny idle's turns.
const avg = (qs) => { const a = new THREE.Quaternion(0, 0, 0, 0); for (const x of qs) { const s = a.x * x.x + a.y * x.y + a.z * x.z + a.w * x.w < 0 ? -1 : 1; a.x += s * x.x; a.y += s * x.y; a.z += s * x.z; a.w += s * x.w; } return a.normalize(); };
const sampleLoop = (scene, clip, read) => {
  const saved = []; scene.traverse((o) => saved.push([o, o.position.clone(), o.quaternion.clone()]));
  const mx = new THREE.AnimationMixer(scene); mx.clipAction(clip).play();
  const K = 16, acc = new Map();
  for (let i = 0; i < K; i++) { mx.setTime((clip.duration * i) / K); scene.updateMatrixWorld(true); for (const [k, v] of read()) (acc.get(k) ?? acc.set(k, []).get(k)).push(v); }
  mx.stopAllAction(); mx.uncacheRoot(scene);
  for (const [o, p, q] of saved) (o.position.copy(p), o.quaternion.copy(q));
  scene.updateMatrixWorld(true);
  return new Map([...acc].map(([k, v]) => [k, avg(v)]));
};
const uIdle = src.animations.find((c) => c.name === 'Idle_Loop'), rIdle = ref.animations.find((c) => c.name === 'idle');
if (!uIdle || !rIdle) throw new Error('no idle clip to take the neutral from');
const oNeutral = sampleLoop(src.scene, uIdle, () => [...TRUNK].map((n) => [n, wq(U.getBoneByName(n), new THREE.Quaternion())]));
// Our upper arms' world turn in our idle (the deltoid helpers follow the arm from there).
const armIdle = sampleLoop(src.scene, uIdle, () => ['upperarm_l', 'upperarm_r'].map((n) => [n, wq(U.getBoneByName(n), new THREE.Quaternion())]));
const BY_GAME = Object.fromEntries(Object.entries(RENAME).map(([a, b]) => [b, a]));
const refBone = (n) => ref.scene.getObjectByName(BY_GAME[n] ?? n);
const HOLD = order.filter((b) => /^pelvis_spine|^neck_0[23]$/.test(b.name));
const tNeutral = sampleLoop(ref.scene, rIdle, () => [...[...TRUNK].map((n) => [n, wq(refBone(n), new THREE.Quaternion())]), ...HOLD.map((b) => ['local:' + b.name, refBone(b.name).quaternion.clone()])]);
src.scene.updateMatrixWorld(true);
for (const b of HOLD) aligned.set(b, tNeutral.get('local:' + b.name));
for (const [t, p] of pairs) if (TRUNK.has(t.name)) { p.oRest.copy(oNeutral.get(t.name)); p.tRest.copy(tNeutral.get(t.name)); }
const tPel = T.getBoneByName('pelvis'), uPel = U.getBoneByName('pelvis'), uRoot = U.getBoneByName('root');
// The right arm's bones (the clavicle down, parents first) and their left twins; every bone's world turn at the
// aligned rest (mirrored arms start from it).
const restW = new Map(T.bones.map((b) => [b, b.getWorldQuaternion(new THREE.Quaternion())]));
const rightArm = [];
T.getBoneByName('clavicle_r')?.traverse((o) => { if (!o.isBone) return; const l = T.getBoneByName(o.name.replace(/_r$/, '_l')); if (l && l !== o) rightArm.push([o, l]); });
// The upper arms and their twist bones: the arm's axis (towards the twist bone) in the upper arm's rest frame.
const upperTwist = new Map(), twistOf_child = new Map();
for (const sd of ['l', 'r']) {
  const u = T.getBoneByName('upperarm_' + sd), t = T.getBoneByName('upperarm_twist_01_' + sd);
  if (!u || !t || t.parent !== u) continue;
  const e = { axis: t.position.clone().normalize(), pending: null };
  upperTwist.set(u, e); twistOf_child.set(t, e);
}
// The deltoid helpers: [their clavicle's pair, their upper arm's pair, their world turn at the aligned rest].
const shoulder = new Map();
for (const sd of ['l', 'r']) {
  const h = T.getBoneByName('clavicle_out_' + sd), c = T.getBoneByName('clavicle_' + sd), u = T.getBoneByName('upperarm_' + sd);
  if (h && pairs.get(c) && pairs.get(u)) shoulder.set(h, { c: pairs.get(c), u: pairs.get(u), rest: h.getWorldQuaternion(new THREE.Quaternion()), uIdle: armIdle.get('upperarm_' + sd) });
}
const tPelRest = tPel.position.clone();
const uPelRest = wp(uPel);
const k = wp(tPel).y / Math.max(1e-3, uPelRest.y);
console.log('pelvis rest ours', uPelRest.toArray().map((v) => v.toFixed(3)).join(','), 'anny', wp(tPel).toArray().map((v) => v.toFixed(3)).join(','), 'root', uRoot && wp(uRoot).toArray().join(','));
// Twist bones in the middle of the forearm and the shin: [twist bone, its parent (elbow / knee), the hand / foot].
const twists = ['l', 'r'].flatMap((s) => [['lowerarm_twist_01_' + s, 'lowerarm_' + s, 'hand_' + s], ['calf_twist_01_' + s, 'calf_' + s, 'foot_' + s]])
  .map(([a, b, c]) => [T.getBoneByName(a), T.getBoneByName(b), T.getBoneByName(c)]).filter((x) => x.every(Boolean));
const twistRest = twists.map(([tw, par, end]) => {
  const axis = wp(end).sub(wp(par)).applyQuaternion(par.getWorldQuaternion(new THREE.Quaternion()).invert()).normalize();
  const rel = par.getWorldQuaternion(new THREE.Quaternion()).invert().multiply(end.getWorldQuaternion(new THREE.Quaternion()));
  return { axis, rel };
});
const twistOf = (d, a) => { const s = d.x * a.x + d.y * a.y + d.z * a.z; const t = new THREE.Quaternion(a.x * s, a.y * s, a.z * s, d.w); return t.lengthSq() < 1e-12 ? t.identity() : t.normalize(); };

const mixer = new THREE.AnimationMixer(src.scene);
const clips = [];
const FPS = 30;
const target = new Map();
const up0 = new THREE.Vector3();
const only = new URLSearchParams(location.search).get('only');
console.log('rig loaded', src.animations.length, 'clips', T.bones.length, 'bones');
for (const clip of src.animations) {
  if (only && !clip.name.includes(only)) continue;
  const t0 = performance.now();
  mixer.stopAllAction(); mixer.uncacheRoot(src.scene);
  const act = mixer.clipAction(clip); act.play();
  const n = Math.max(2, Math.round(clip.duration * FPS) + 1);
  const times = new Float32Array(n);
  const qs = new Map(order.map((b) => [b, new Float32Array(n * 4)]));
  const ps = new Float32Array(n * 3);
  const rm = clip.name.endsWith('_RM');
  const relax = /^Idle_/.test(clip.name) && !/Phone/.test(clip.name);
  const mirrorArm = clip.name === 'Idle_Loop';
  let rise = 0;
  if (rm) { mixer.setTime(clip.duration); src.scene.updateMatrixWorld(true); rise = mp(uPel).y; mixer.setTime(0); src.scene.updateMatrixWorld(true); rise -= mp(uPel).y; }
  for (let i = 0; i < n; i++) {
    const t = (clip.duration * i) / (n - 1);
    times[i] = t;
    mixer.setTime(t);
    src.scene.updateMatrixWorld(true);
    // Pelvis: ours' move from rest, without the root's own travel (the game strips root motion).
    const up = mp(uPel); if (uRoot) { const r = mp(uRoot); up.x -= r.x; up.z -= r.z; }
    // Root-motion clips (_RM, a vault): the sim moves the actor, so the hips keep their first frame's ground spot
    // and lose the net climb (assets.ts stripRootMotion does this for ours, Z up; here it's done in world space).
    if (rm) { if (i === 0) up0.copy(up); up.x = up0.x; up.z = up0.z; up.y -= rise * (i / (n - 1)); }
    for (const b of order) {
      const p = pairs.get(b);
      if (p) {
        wq(p.o, q).multiply(pq.copy(p.oRest).invert()).multiply(p.tRest);
        target.set(b, q.clone());
        b.quaternion.copy(wq(b.parent, pq).invert().multiply(q));
        // The upper arm's roll about itself, half of it moved down to its twist bone (mid-arm): taken whole at the
        // shoulder, the skin there wrung (the UAL idle rolls the right arm ~40 deg: edges stretched 2.3x there).
        const ua = upperTwist.get(b);
        if (ua) {
          const r = aligned.get(b).clone().invert().multiply(b.quaternion);
          const tw = twistOf(r, ua.axis), half = new THREE.Quaternion().slerp(tw, 0.5);
          const swing = r.clone().multiply(tw.clone().invert());
          b.quaternion.copy(aligned.get(b)).multiply(swing).multiply(half);
          ua.pending = half;
        }
      } else if (shoulder.has(b)) {
        // The deltoid helper (MakeHuman shoulder01, between the clavicle and the upper arm; the shoulder's cap is
        // weighted to it): half-way between the clavicle's turn and the upper arm's, as engines drive it. Held at
        // its rest it stayed behind as the arm came forward to aim: a hump over the shoulder.
        // (Measured from the idle, a share of 0.3: it sits in the chain between the clavicle and the upper arm, so
        // its turn moves the shoulder joint; half the arm's turn from our T-pose rest drew the shoulders 8 cm in.)
        const { c, u, rest, uIdle } = shoulder.get(b);
        const dC = wq(c.o, new THREE.Quaternion()).multiply(c.oRest.clone().invert());
        const dU = wq(u.o, new THREE.Quaternion()).multiply(uIdle.clone().invert());
        const w = new THREE.Quaternion().slerp(dU, 0.3).multiply(dC).multiply(rest);
        b.quaternion.copy(wq(b.parent, pq).invert().multiply(w));
      } else if (twistOf_child.has(b)) {
        // The upper arm's twist bone: the other half of its roll (the same axis, in its own frame).
        const ua = twistOf_child.get(b);
        const ax = ua.axis.clone().applyQuaternion(aligned.get(b).clone().invert());
        const ang = 2 * Math.acos(Math.min(1, Math.abs(ua.pending?.w ?? 1))) * Math.sign((ua.pending ? ua.pending.x * ua.axis.x + ua.pending.y * ua.axis.y + ua.pending.z * ua.axis.z : 0) || 1);
        b.quaternion.copy(aligned.get(b)).multiply(new THREE.Quaternion().setFromAxisAngle(ax, ang));
      } else b.quaternion.copy(aligned.get(b));
      if (b === tPel) b.position.copy(tPelRest).add(up.clone().sub(uPelRest).multiplyScalar(k));
      b.updateWorldMatrix(false, false);
      // Half the hand's / foot's turn round the limb on the twist bone (set as its parent, the elbow, is done).
      const ti = twists.findIndex(([tw]) => tw === b);
      if (ti >= 0) {
        const [tw, par, end] = twists[ti];
        const endW = target.get(end) ?? wq(end, new THREE.Quaternion());
        const rel = wq(par, new THREE.Quaternion()).invert().multiply(endW);
        const d = rel.multiply(twistRest[ti].rel.clone().invert());
        const half = new THREE.Quaternion().slerp(twistOf(d, twistRest[ti].axis), 0.5);
        tw.quaternion.copy(half.multiply(aligned.get(tw)));
        tw.updateWorldMatrix(false, false);
      }
      qs.get(b).set(b.quaternion.toArray(), i * 4);
    }
    if (relax) {
      // A relaxed stance (the UAL idles stand ready, one foot 40 cm ahead, the feet 45 cm apart on Anny's hips, the
      // knees bent 24 deg): the feet brought in to ~24 cm apart and ~12 cm front to back, the pelvis raised so the
      // knees straighten to ~8 deg (at most 10 cm), the legs onto the feet by two-bone IK (knees kept pointing their
      // way, the feet their own turn).
      const legs = ['l', 'r'].map((s) => ({ th: T.getBoneByName('thigh_' + s), ca: T.getBoneByName('calf_' + s), fo: T.getBoneByName('foot_' + s) }));
      const F = legs.map((l) => mp(l.fo));
      const mid = F[0].clone().add(F[1]).multiplyScalar(0.5);
      const dx = F[0].x - F[1].x, dz = F[0].z - F[1].z;
      const kx = Math.min(1, 0.24 / Math.max(0.01, Math.abs(dx))), kz = Math.min(1, 0.12 / Math.max(0.01, Math.abs(dz)));
      const goal = F.map((f) => new THREE.Vector3(mid.x + (f.x - mid.x) * kx, f.y, mid.z + (f.z - mid.z) * kz));
      const L = legs.map((l) => [mp(l.ca).distanceTo(mp(l.th)), mp(l.fo).distanceTo(mp(l.ca))]);
      let lift = Infinity;
      legs.forEach((l, j) => {
        const H = mp(l.th), d = (L[j][0] + L[j][1]) * Math.cos((4 * Math.PI) / 180), hz = Math.hypot(goal[j].x - H.x, goal[j].z - H.z);
        lift = Math.min(lift, Math.sqrt(Math.max(0, d * d - hz * hz)) - (H.y - goal[j].y));
      });
      tPel.position.y += Math.max(0, Math.min(0.1, lift));
      tPel.updateWorldMatrix(false, true);
      legs.forEach((l, j) => {
        const footW = wq(l.fo, new THREE.Quaternion());
        const H = mp(l.th), K = mp(l.ca), Tg = goal[j];
        const [l1, l2] = L[j], d = Math.min(l1 + l2 - 1e-4, H.distanceTo(Tg)), dir = Tg.clone().sub(H).normalize();
        const pole = K.clone().sub(H); pole.addScaledVector(dir, -pole.dot(dir)); if (pole.lengthSq() < 1e-10) pole.set(0, 0, 1); pole.normalize();
        const a2 = (l1 * l1 + d * d - l2 * l2) / (2 * d), h = Math.sqrt(Math.max(0, l1 * l1 - a2 * a2));
        const Kn = H.clone().addScaledVector(dir, a2).addScaledVector(pole, h);
        const turn = (bone, from, to) => {
          const qd = new THREE.Quaternion().setFromUnitVectors(from.normalize(), to.normalize());
          const w = wq(bone, new THREE.Quaternion()).premultiply(qd);
          bone.quaternion.copy(wq(bone.parent, new THREE.Quaternion()).invert().multiply(w));
          bone.updateWorldMatrix(false, true);
        };
        turn(l.th, K.clone().sub(H), Kn.clone().sub(H));
        const K2 = mp(l.ca);
        turn(l.ca, mp(l.fo).sub(K2), Tg.clone().sub(K2));
        l.fo.quaternion.copy(wq(l.fo.parent, new THREE.Quaternion()).invert().multiply(footW));
        l.fo.updateWorldMatrix(false, true);
        for (const b of [l.th, l.ca, l.fo]) qs.get(b).set(b.quaternion.toArray(), i * 4);
      });
    }
    if (mirrorArm) {
      // The plain idle's right arm as the left one mirrored (the UAL idle draws the right one back and rolls it in:
      // the chest bulged out past it, with a dent where the shoulder meets it). Each bone of the right arm, parents
      // first, takes its left twin's turn from rest, mirrored across the body's middle (x -> -x).
      for (const [br, bl] of rightArm) {
        const dl = wq(bl, new THREE.Quaternion()).multiply(restW.get(bl).clone().invert());
        const w = new THREE.Quaternion(dl.x, -dl.y, -dl.z, dl.w).multiply(restW.get(br));
        br.quaternion.copy(wq(br.parent, new THREE.Quaternion()).invert().multiply(w));
        br.updateWorldMatrix(false, true);
        qs.get(br).set(br.quaternion.toArray(), i * 4);
      }
    }
    ps.set(tPel.position.toArray(), i * 3);
  }
  const tracks = order.map((b) => new THREE.QuaternionKeyframeTrack(b.name + '.quaternion', times, qs.get(b)));
  tracks.push(new THREE.VectorKeyframeTrack('pelvis.position', times, ps));
  clips.push(new THREE.AnimationClip(clip.name, clip.duration, tracks));
  console.log(clip.name, n, 'frames', Math.round(performance.now() - t0), 'ms');
}
// The skeleton alone, at its own rest, carries the clips.
for (const b of T.bones) b.quaternion.copy(bind.get(b));
tPel.position.copy(tPelRest);
const meshes = []; rig.scene.traverse((o) => { if (o.isMesh) meshes.push(o); });
for (const m of meshes) m.parent.remove(m);
const glb = await new GLTFExporter().parseAsync(rig.scene, { binary: true, animations: clips });
const b = new Uint8Array(glb); let s = ''; for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
window.__out = { glb: btoa(s), clips: clips.length, paired: pairs.size, twists: twists.length, k };
</script></body></html>`;

const server = http.createServer((req, res) => {
  const url = decodeURIComponent(req.url.split('?')[0]);
  if (url === '/') return res.writeHead(200, { 'content-type': 'text/html' }).end(page);
  const file = url === '/src.glb' ? srcPath : url === '/rig.glb' ? rigPath : url === '/ref.glb' ? refPath : url.startsWith('/three/') ? path.join(repo, 'node_modules/three', url.slice(7)) : url.startsWith('/meshopt/') ? path.join(repo, 'node_modules/meshoptimizer', url.slice(9)) : null;
  if (!file || !fs.existsSync(file)) return res.writeHead(404).end();
  res.writeHead(200, { 'content-type': file.endsWith('.js') ? 'text/javascript' : 'application/octet-stream' }).end(fs.readFileSync(file));
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const browser = await chromium.launch({ args: ['--no-proxy-server'] });
const tab = await browser.newPage();
tab.on('pageerror', (e) => console.error('page:', e.message));
tab.on('console', (m) => console.error('console:', m.text()));
await tab.goto(`http://127.0.0.1:${server.address().port}/${process.env.ONLY ? '?only=' + process.env.ONLY : ''}`);
await tab.waitForFunction(() => window.__out, null, { timeout: 1200000, polling: 1000 });
const out = await tab.evaluate(() => window.__out);
await browser.close();
server.close();
console.log(`${out.clips} clips, ${out.paired} bones paired, ${out.twists} twist bones, pelvis scale ${out.k.toFixed(3)}`);

await MeshoptEncoder.ready;
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'meshopt.decoder': MeshoptDecoder, 'meshopt.encoder': MeshoptEncoder });
const doc = await io.readBinary(Buffer.from(out.glb, 'base64'));
await doc.transform(resample(), prune(), dedup(), meshopt({ encoder: MeshoptEncoder }));
await io.write(outPath, doc);
console.log(`wrote ${outPath}: ${(fs.statSync(outPath).size / 1024).toFixed(0)} KB`);
