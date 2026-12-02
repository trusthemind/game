// A stance of the reference bodies' own (OpenSculptBoy, made for this skeleton) added to the game's clips as
// Idle_Rest_F / _M, for the character creator: by default their `pose` (the stance the reference body stands in;
// owner: take the reference's pose), `<path>:<tag>:idle` for the rig's idle. The UAL Idle_Loop retargeted to Anny stands as a mannequin there
// (retarget_clips.mjs straightens its knees, brings its feet together and mirrors its right arm, for the raid).
//
// Each bone takes the ref idle's turn from the ref's rest onto the game skeleton's rest (local: the two rests
// differ by at most ~10 deg, same rig), the pelvis its move scaled to the game skeleton's hip height.
//
//   node tools/assets/anny/add_rest_idle.mjs apps/web/public/models/character_anny.glb \
//     /home/user/osb_out/skin_f.glb:F:pose /home/user/osb_out/skin_m.glb:M:pose
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { MeshoptDecoder, MeshoptEncoder } from 'meshoptimizer';
import { RENAME } from './build_human.mjs';

const [gamePath, ...refs] = process.argv.slice(2);
await MeshoptDecoder.ready;
await MeshoptEncoder.ready;
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'meshopt.decoder': MeshoptDecoder, 'meshopt.encoder': MeshoptEncoder });
const G = await io.read(gamePath);
const root = G.getRoot();
const gn = new Map(root.listNodes().map((n) => [n.getName(), n]));
const buffer = root.listBuffers()[0];

const qmul = (a, b) => [
  a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
  a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
  a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
  a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
];
const qinv = (a) => [-a[0], -a[1], -a[2], a[3]];
const qnorm = (a) => { const l = Math.hypot(...a) || 1; return a.map((v) => v / l); };

for (const spec of refs) {
  const [refPath, tag, clipName = 'idle'] = spec.split(':');
  const name = `Idle_Rest_${tag}`;
  for (const a of root.listAnimations()) if (a.getName() === name) a.dispose();
  const R = await io.read(refPath);
  const idle = R.getRoot().listAnimations().find((a) => a.getName() === clipName);
  if (!idle) throw new Error(`${refPath}: no ${clipName} clip`);
  const anim = G.createAnimation(name);
  const pelvisK = (() => {
    const rp = R.getRoot().listNodes().find((n) => (RENAME[n.getName()] ?? n.getName()) === 'pelvis');
    return gn.get('pelvis').getTranslation()[1] / Math.max(1e-3, rp.getTranslation()[1]);
  })();
  let rot = 0, pos = 0;
  for (const ch of idle.listChannels()) {
    const rn = ch.getTargetNode(), gname = RENAME[rn.getName()] ?? rn.getName(), g = gn.get(gname);
    if (!g) continue;
    const path = ch.getTargetPath(), s = ch.getSampler(), inp = s.getInput(), out = s.getOutput();
    const times = new Float32Array(inp.getCount());
    for (let i = 0; i < times.length; i++) times[i] = inp.getElement(i, [])[0];
    let vals;
    if (path === 'rotation') {
      const rRest = rn.getRotation(), gRest = g.getRotation(), inv = qinv(rRest);
      vals = new Float32Array(out.getCount() * 4);
      for (let i = 0; i < out.getCount(); i++) vals.set(qnorm(qmul(gRest, qmul(inv, qnorm(out.getElement(i, []))))), i * 4);
      rot++;
    } else if (path === 'translation' && gname === 'pelvis') {
      const rRest = rn.getTranslation(), gRest = g.getTranslation();
      vals = new Float32Array(out.getCount() * 3);
      for (let i = 0; i < out.getCount(); i++) { const v = out.getElement(i, []); for (let k = 0; k < 3; k++) vals[i * 3 + k] = gRest[k] + (v[k] - rRest[k]) * pelvisK; }
      pos++;
    } else continue;
    const input = G.createAccessor().setType('SCALAR').setArray(times).setBuffer(buffer);
    const output = G.createAccessor().setType(path === 'rotation' ? 'VEC4' : 'VEC3').setArray(vals).setBuffer(buffer);
    const sampler = G.createAnimationSampler().setInput(input).setOutput(output).setInterpolation(s.getInterpolation());
    anim.addSampler(sampler).addChannel(G.createAnimationChannel().setTargetNode(g).setTargetPath(path).setSampler(sampler));
  }
  console.log(`${name}: ${rot} bones turned, pelvis moved ${pos ? 'x' + pelvisK.toFixed(3) : 'no'}, ${idle.listSamplers()[0].getInput().getMax([])[0].toFixed(1)} s`);
}
await io.write(gamePath, G);
console.log(`${gamePath}: ${root.listAnimations().length} clips`);
