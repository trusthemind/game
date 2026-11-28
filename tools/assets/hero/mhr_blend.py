"""Blend MHR weights (mhr_skin.py) with the auto-rig weights already on a mesh of the same body, by region.

MHR's weights are made for its pose correctives, which the game doesn't apply: with them alone the shoulder caps
stretched more than with the auto-rig (Meshy). The auto-rig's, on the other hand, give the breasts to the arms and
the lowest spine bone, so with them on the chest the bust followed the arms down: it sagged. And MHR has the hands and
fingers the auto-rig lacks. So each vertex takes a share of the auto-rig's weights: `shoulders` on the clavicles and
upper arms, `trunk` on the pelvis, spine, neck and head, `rest` elsewhere (legs, forearms), none on the hands; the
share follows MHR's own weights, so it fades smoothly at the borders.

    python3 -I mhr_blend.py <mhr.json> <auto-rigged glb> <shoulders> <trunk> <rest> <out.json> [<mesh glb>]

The auto-rigged GLB may be another mesh of the same body (an earlier generation in the same pose and frame): give
the skinned mesh as <mesh glb> and each of its vertices takes the weights of the nearest auto-rigged vertex.

Shipped for Elin: 1 0 0.5 (with mhr_skin.py's spine placement: the bust's front profile within 2.4 cm of the
source's in idle, the old chest-wide blend 2.6 cm and 9-13 cm low at rest; edge stretch p95 idle / aim / run
20 / 33 / 29 %).
"""

import base64
import json
import sys
import os

import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))  # python -I leaves the script's folder out
from mhr_skin import glb, knn  # noqa: E402

# The auto-rigger's joints (it numbers the spine from the top) -> mhr_skin.py's bones.
RENAME = {'Spine02': 'Spine', 'Spine01': 'Spine1', 'Spine': 'Spine2', 'neck': 'Neck', 'head_end': 'Head', 'headfront': 'Head'}
SHOULDERS = {'LeftShoulder', 'RightShoulder', 'LeftArm', 'RightArm'}
TRUNK = {'Hips', 'Spine', 'Spine1', 'Spine2', 'Neck', 'Head'}


def main(mhr_path, rigged_path, shoulders, trunk, rest, out, mesh_path=None):
    shoulders, trunk, rest = float(shoulders), float(trunk), float(rest)
    rig = json.load(open(mhr_path))
    names = rig['names']
    nb = len(names)
    n = rig['count']
    J = np.frombuffer(base64.b64decode(rig['J']), '<u2').reshape(n, 4)
    W = np.frombuffer(base64.b64decode(rig['W']), '<f4').reshape(n, 4).astype(np.float64)
    Wm = np.zeros((n, nb))
    np.add.at(Wm, (np.arange(n)[:, None].repeat(4, 1), J), W)

    j, acc = glb(rigged_path)
    prim = j['meshes'][0]['primitives'][0]
    MJ = acc(prim['attributes']['JOINTS_0']).astype(np.int64)
    MW = acc(prim['attributes']['WEIGHTS_0'])
    if mesh_path:
        jm, accm = glb(mesh_path)
        P = accm(jm['meshes'][0]['primitives'][0]['attributes']['POSITION'])
        I, D = knn(P, acc(prim['attributes']['POSITION']), 1)
        MJ, MW = MJ[I[:, 0]], MW[I[:, 0]]
        print(f'auto-rig weights by nearest vertex: median {np.median(D) * 1000:.1f} mm, p95 {np.percentile(D, 95) * 1000:.1f} mm')
    assert len(MJ) == n, (len(MJ), n)
    joints = [j['nodes'][k]['name'] for k in j['skins'][0]['joints']]
    to = np.array([names.index(RENAME.get(x, x)) for x in joints])
    Wa = np.zeros((n, nb))
    np.add.at(Wa, (np.arange(n)[:, None].repeat(4, 1), to[MJ]), MW)
    Wa /= np.maximum(Wa.sum(1, keepdims=True), 1e-9)

    hand = np.array(['Hand' in x for x in names])
    sh = np.array([x in SHOULDERS for x in names])
    tr = np.array([x in TRUNK for x in names])
    alpha = shoulders * Wm[:, sh].sum(1) + trunk * Wm[:, tr].sum(1) + rest * Wm[:, ~hand & ~sh & ~tr].sum(1)
    Wb = (1 - alpha)[:, None] * Wm + alpha[:, None] * Wa
    top = np.argsort(-Wb, 1)[:, :4]
    tw = np.take_along_axis(Wb, top, 1)
    tw /= tw.sum(1, keepdims=True)
    rig['J'] = base64.b64encode(top.astype('<u2').tobytes()).decode()
    rig['W'] = base64.b64encode(tw.astype('<f4').tobytes()).decode()
    json.dump(rig, open(out, 'w'))
    print(f'{out}: shoulders {shoulders}, trunk {trunk}, rest {rest}, mean share {alpha.mean():.2f}')


if __name__ == '__main__':
    main(*sys.argv[1:8])
