"""Skin a hero body (Tripo mesh) with Meta's MHR skeleton, fingers included.

SAM 3D Body (Higgsfield `sam_3_3d_body`) reconstructs the person in the same full-body sheet that the Tripo mesh was
made from, as an MHR LOD 1 mesh (same 18 439 vertices and faces as MHR's `lod1.npz`) in the sheet's pose. MHR's own
skin weights therefore hold for it by vertex index. This script:

1. builds MHR's rest skeleton (`rig.npz`) and folds its 127 joints into the Mixamo-named bones `rebind.ts` reads
   (twist, helper and leaf joints into their bone, fingers kept);
2. fits one rigid transform per bone and MHR's 117 identity coefficients to the SAM mesh, which gives the joints
   where the sheet's pose has them;
3. aligns the SAM body to the Tripo mesh (similarity, trimmed ICP);
4. gives each Tripo vertex the folded weights of the nearest SAM vertices that face the same way.

Writes an npz for `mhr_skin_glb.mjs`: bone names, parents, joint positions (Tripo frame), JOINTS/WEIGHTS (4 per
vertex) in the vertex order of the given GLB's first mesh. Prints the fit and transfer numbers.

    python3 -I mhr_skin.py <mhr assets dir> <sam glb> <tripo glb> <out.npz>

MHR assets: `mhr-assets-v1-common.zip` + `mhr-assets-v1-lod1.zip` from github.com/facebookresearch/MHR releases
(Apache 2.0). Numpy only.
"""

import json
import struct
import sys

import numpy as np

CT = {5120: np.int8, 5121: np.uint8, 5122: np.int16, 5123: np.uint16, 5125: np.uint32, 5126: np.float32}
NC = {'SCALAR': 1, 'VEC2': 2, 'VEC3': 3, 'VEC4': 4, 'MAT4': 16}
NORM = {np.int8: 127, np.uint8: 255, np.int16: 32767, np.uint16: 65535}


def glb(path):
    b = open(path, 'rb').read()
    jl = struct.unpack_from('<I', b, 12)[0]
    j = json.loads(b[20:20 + jl])
    bin_ = b[20 + jl + 8:]

    def acc(i):
        a = j['accessors'][i]
        bv = j['bufferViews'][a['bufferView']]
        dt = CT[a['componentType']]
        n = NC[a['type']]
        off = bv.get('byteOffset', 0) + a.get('byteOffset', 0)
        isz = np.dtype(dt).itemsize * n
        st = bv.get('byteStride', 0) or isz
        raw = np.frombuffer(bin_, np.uint8, (a['count'] - 1) * st + isz, off)
        out = np.lib.stride_tricks.as_strided(raw, (a['count'], isz), (st, 1)).copy().view(dt).reshape(a['count'], n)
        if a.get('normalized'):
            out = out.astype(np.float64) / NORM[dt]
        return out.astype(np.float64)

    return j, acc


def qmul(a, b):
    x1, y1, z1, w1 = a
    x2, y2, z2, w2 = b
    return np.array([w1 * x2 + x1 * w2 + y1 * z2 - z1 * y2, w1 * y2 - x1 * z2 + y1 * w2 + z1 * x2,
                     w1 * z2 + x1 * y2 - y1 * x2 + z1 * w2, w1 * w2 - x1 * x2 - y1 * y2 - z1 * z2])


def qrot(q, v):
    q = q / np.linalg.norm(q)
    a, s = q[:3], q[3]
    c = np.cross(a, v)
    return v + 2 * (s * c + np.cross(a, c))


def kabsch(A, B, w):
    """Rotation R and translation t with R A + t ~ B (weighted)."""
    w = w / w.sum()
    ca, cb = w @ A, w @ B
    H = (A - ca).T @ ((B - cb) * w[:, None])
    U, _, Vt = np.linalg.svd(H)
    d = np.sign(np.linalg.det(Vt.T @ U.T))
    R = Vt.T @ np.diag([1, 1, d]) @ U.T
    return R, cb - R @ ca


def knn(P, Q, k, chunk=2000):
    """k nearest Q points for every P point (brute force in chunks): (idx, dist)."""
    q2 = (Q * Q).sum(1)
    I = np.empty((len(P), k), np.int64)
    D = np.empty((len(P), k))
    for s in range(0, len(P), chunk):
        p = P[s:s + chunk]
        d = (p * p).sum(1)[:, None] - 2 * p @ Q.T + q2[None]
        i = np.argpartition(d, k, axis=1)[:, :k]
        dd = np.take_along_axis(d, i, 1)
        o = np.argsort(dd, 1)
        I[s:s + chunk] = np.take_along_axis(i, o, 1)
        D[s:s + chunk] = np.sqrt(np.maximum(np.take_along_axis(dd, o, 1), 0))
    return I, D


def vnormals(V, F):
    n = np.cross(V[F[:, 1]] - V[F[:, 0]], V[F[:, 2]] - V[F[:, 0]])
    N = np.zeros_like(V)
    for k in range(3):
        np.add.at(N, F[:, k], n)
    return N / np.maximum(np.linalg.norm(N, axis=1, keepdims=True), 1e-12)


# Our bones (Mixamo names, `rebind.ts` MAP) and the MHR joints folded into each; the first is the bone's joint.
BONES = [('Hips', None, ['root', 'body_world', 'c_spine0']), ('Spine', 'Hips', ['c_spine1']),
         ('Spine1', 'Spine', ['c_spine2']), ('Spine2', 'Spine1', ['c_spine3']),
         ('Neck', 'Spine2', ['c_neck', 'c_neck_twist0_proc', 'c_neck_twist1_proc']),
         ('Head', 'Neck', ['c_head', 'c_jaw', 'c_teeth', 'c_jaw_null', 'c_tongue0', 'c_tongue1', 'c_tongue2', 'c_tongue3',
                           'c_tongue4', 'r_eye', 'r_eye_null', 'l_eye', 'l_eye_null', 'c_head_null'])]
for side, s in (('Left', 'l'), ('Right', 'r')):
    BONES += [(f'{side}Shoulder', 'Spine2', [f'{s}_clavicle']),
              (f'{side}Arm', f'{side}Shoulder', [f'{s}_uparm'] + [f'{s}_uparm_twist{k}_proc' for k in range(5)]),
              (f'{side}ForeArm', f'{side}Arm', [f'{s}_lowarm', f'{s}_wrist_twist'] + [f'{s}_lowarm_twist{k}_proc' for k in range(1, 5)]),
              (f'{side}Hand', f'{side}ForeArm', [f'{s}_wrist', f'{s}_pinky0', f'{s}_thumb0'])]
    for f, m in (('Thumb', 'thumb'), ('Index', 'index'), ('Middle', 'middle'), ('Ring', 'ring'), ('Pinky', 'pinky')):
        for k in (1, 2, 3):
            BONES.append((f'{side}Hand{f}{k}', f'{side}Hand{f}{k - 1}' if k > 1 else f'{side}Hand',
                          [f'{s}_{m}{k}'] + ([f'{s}_{m}_null'] if k == 3 else [])))
    BONES += [(f'{side}UpLeg', 'Hips', [f'{s}_upleg'] + [f'{s}_upleg_twist{k}_proc' for k in range(5)]),
              (f'{side}Leg', f'{side}UpLeg', [f'{s}_lowleg'] + [f'{s}_lowleg_twist{k}_proc' for k in range(1, 5)]),
              (f'{side}Foot', f'{side}Leg', [f'{s}_foot', f'{s}_talocrural', f'{s}_subtalar', f'{s}_transversetarsal']),
              (f'{side}ToeBase', f'{side}Foot', [f'{s}_ball'])]


# The thumb's angle about the forearm in the game skeleton's rest pose (character.glb: the left thumb 35 deg from
# forward, measured as thumb_roll does; the right mirrored).
THUMB_ROLL = 35.0


# The game skeleton's spine joints from the pelvis, as shares of the pelvis -> head-joint height: (up, forward)
# (character.glb rest pose). fitToRest carries each joint onto ours and turns each bone to point the way ours does: MHR's
# spine curves differently (lumbar back ~15 deg where ours leans forward ~8), so the chest was turned back and down,
# the upper chest sunk 7 cm, the belly pushed out and the bust pointing down. On joints placed like ours the carry
# only scales: the body keeps its own posture.
SPINE_AT = {'Spine': (0.2052, 0.0529), 'Spine1': (0.394, 0.0762), 'Spine2': (0.6106, 0.0693), 'Neck': (0.8756, 0.0607)}


# The game skeleton's shoulders (mean of clavicle and upper-arm joints) on the same scale.
SHOULDERS_AT = 0.817


def spine_to_game(names, J, fit=True):
    """Shape the spine joints as the game skeleton's. Heights: our shares of pelvis -> shoulders, on this body's
    pelvis -> shoulders (fitToRest then stretches the trunk evenly up to our shoulders: with the joints at our shares
    of pelvis -> head, a body with lower shoulders had all the stretch between the bust and the shoulders, and the
    bust hung low). `fit`: the chain moved forward or back as a whole to sit where MHR put it (least squares);
    otherwise hung from the pelvis."""
    hips, head = J[names.index('Hips')], J[names.index('Head')]
    L = head[1] - hips[1]
    sh = np.mean([J[names.index(n)][1] for n in ('LeftShoulder', 'RightShoulder', 'LeftArm', 'RightArm')])
    r = (sh - hips[1]) / L / SHOULDERS_AT
    idx = [names.index(n) for n in SPINE_AT]
    z = np.array([hips[2] + fz * L for fy, fz in SPINE_AT.values()])
    dz = float(np.mean(J[idx, 2] - z)) if fit else 0.0
    for i, (fy, fz), zz in zip(idx, SPINE_AT.values(), z):
        J[i] = [J[i][0], hips[1] + fy * r * L, zz + dz]
    return J


def thumb_roll(elbow, wrist, thumb):
    """Degrees from forward (+Z) to the thumb, about the forearm (elbow -> wrist), both seen across it."""
    ax = (wrist - elbow) / np.linalg.norm(wrist - elbow)
    t = (thumb - wrist) - ax * ((thumb - wrist) @ ax)
    z = np.array([0, 0, 1.0]) - ax * ax[2]
    return np.degrees(np.arctan2(np.cross(z, t) @ ax, z @ t))


def rodrigues(v, axis, ang):
    """Turn each row of v about the unit axis by its angle (radians)."""
    c, s_ = np.cos(ang)[:, None], np.sin(ang)[:, None]
    return v * c + np.cross(axis, v) * s_ + axis * (v @ axis)[:, None] * (1 - c)


def main(adir, sam_path, tripo_path, out):
    r = np.load(adir + '/rig.npz', allow_pickle=False)
    lod = np.load(adir + '/lod1.npz', allow_pickle=False)
    names = [str(x) for x in r['joint_names']]
    par = r['joint_parents']
    off = r['joint_offsets'].astype(np.float64)
    pre = r['joint_prerotations'].astype(np.float64)
    T = np.zeros((127, 3))
    Q = np.zeros((127, 4))
    for j in range(127):
        if par[j] < 0:
            T[j], Q[j] = off[j], pre[j]
        else:
            T[j] = T[par[j]] + qrot(Q[par[j]], off[j])
            Q[j] = qmul(Q[par[j]], pre[j])
    T *= 0.01  # MHR is in cm

    fold = {}
    for bi, (_, _, js) in enumerate(BONES):
        for n in js:
            fold[names.index(n)] = bi
    assert len(fold) == 127, sorted(set(range(127)) - set(fold))
    nb = len(BONES)
    si, sw = lod['skin_indices'], lod['skin_weights'].astype(np.float64)
    N = len(si)
    W = np.zeros((N, nb))
    for c in range(si.shape[1]):
        np.add.at(W, (np.arange(N), np.vectorize(fold.get)(si[:, c])), sw[:, c])
    W /= W.sum(1, keepdims=True)
    base = lod['base_shape'].astype(np.float64) * 0.01
    S = lod['shape_vectors'].astype(np.float64) * 0.01
    F = lod['faces']
    jrest = np.array([T[names.index(js[0])] for _, _, js in BONES])

    # SAM mesh: MHR LOD 1 in the sheet pose (camera frame, metres).
    j, acc = glb(sam_path)
    prim = j['meshes'][0]['primitives'][0]
    V = acc(prim['attributes']['POSITION'])
    assert np.array_equal(acc(prim['indices']).reshape(-1, 3).astype(np.int64), F.astype(np.int64)), 'not MHR LOD 1'

    # 2. Bone transforms + identity, alternating.
    c = np.zeros(len(S))
    for it in range(6):
        rest = base + np.einsum('kvd,k->vd', S, c)
        Rs, ts = np.zeros((nb, 3, 3)), np.zeros((nb, 3))
        for b in range(nb):
            m = W[:, b] > 0.02
            Rs[b], ts[b] = kabsch(rest[m], V[m], W[m, b] ** 2)
        A = np.einsum('vb,bij->vij', W, Rs)
        pred = np.einsum('vij,vj->vi', A, base) + W @ ts
        M = np.einsum('vid,kvd->vik', A, S).reshape(-1, len(S))
        res = (V - pred).reshape(-1)
        c = np.linalg.solve(M.T @ M + 1e-4 * np.eye(len(S)), M.T @ res)
        fit = np.einsum('vij,vj->vi', A, rest) + W @ ts
        err = np.linalg.norm(fit - V, axis=1) * 1000
        print(f'fit {it}: median {np.median(err):.1f} mm, p95 {np.percentile(err, 95):.1f} mm, max {err.max():.1f} mm, |c| {np.linalg.norm(c):.2f}')
    rest = base + np.einsum('kvd,k->vd', S, c)
    # Joints of this identity: each moves with the rest-shape change of the vertices around it.
    disp = rest - base
    jid = jrest.copy()
    for b in range(nb):
        d = np.linalg.norm(base - jrest[b], axis=1)
        g = np.exp(-(d / 0.03) ** 2) * (W[:, b] + 0.05)
        if g.sum() > 1e-6:
            jid[b] += g @ disp / g.sum()
    jpose = np.einsum('bij,bj->bi', Rs, jid) + ts
    # Consistency: the parent's transform should put the joint in the same place.
    pidx = [None if p is None else [n for n, _, _ in BONES].index(p) for _, p, _ in BONES]
    gaps = [np.linalg.norm(Rs[p] @ jid[b] + ts[p] - jpose[b]) * 1000 for b, p in enumerate(pidx) if p is not None]
    print(f'joint parent/child disagreement: median {np.median(gaps):.1f} mm, max {max(gaps):.1f} mm')

    # 3. SAM body -> Tripo frame. Both face +Z; similarity from heights, then trimmed ICP (rotation, translation, scale).
    jt, acct = glb(tripo_path)
    tp = jt['meshes'][0]['primitives'][0]
    P = acct(tp['attributes']['POSITION'])
    PN = acct(tp['attributes']['NORMAL']) if 'NORMAL' in tp['attributes'] else None
    PF = acct(tp['indices']).reshape(-1, 3).astype(np.int64)
    if PN is None:
        PN = vnormals(P, PF)
    PN /= np.maximum(np.linalg.norm(PN, axis=1, keepdims=True), 1e-12)
    s = (P[:, 1].max() - P[:, 1].min()) / (V[:, 1].max() - V[:, 1].min()) * 0.97
    Rg = np.eye(3)
    tg = np.array([np.median(P[:, 0]), P[:, 1].min(), np.median(P[:, 2])]) - s * np.array([np.median(V[:, 0]), V[:, 1].min(), np.median(V[:, 2])])
    for it in range(15):
        X = s * V @ Rg.T + tg
        I, D = knn(X, P, 1)
        keep = D[:, 0] < np.percentile(D[:, 0], 70)
        A_, B_ = V[keep], P[I[keep, 0]]
        ca, cb = A_.mean(0), B_.mean(0)
        H = (A_ - ca).T @ (B_ - cb)
        U, sv, Vt = np.linalg.svd(H)
        d = np.sign(np.linalg.det(Vt.T @ U.T))
        Rg = Vt.T @ np.diag([1, 1, d]) @ U.T
        s = (sv * [1, 1, d]).sum() / ((A_ - ca) ** 2).sum()
        tg = cb - s * Rg @ ca
    X = s * V @ Rg.T + tg
    _, D = knn(P, X, 1)
    print(f'align (global): scale {s:.4f}, Tripo -> SAM median {np.median(D) * 1000:.1f} mm, p95 {np.percentile(D, 95) * 1000:.1f} mm')

    # 3b. Articulated ICP: SAM's pose is not quite Tripo's (an arm a few degrees off, the hand turned), and the
    # global fit is led by the face (a third of the vertices). Each bone (parents first) is turned onto the Tripo
    # surface by its own vertices, its joint held where its parent puts it. Groups below.
    Gr = np.einsum('ij,bjk->bik', s * Rg, Rs)  # bone b: x -> Gr[b] x + Gt[b] (rest -> Tripo frame)
    Gt = s * ts @ Rg.T + tg
    PNn = PN
    bn = [n for n, _, _ in BONES]
    hi = bn.index('Neck')
    # The trunk turns as one piece (a belt or a fold would drag one spine bone alone), the head with the neck (hair
    # covers it: the neck's vertices lead).
    trunk = [bn.index(n) for n in ('Hips', 'Spine', 'Spine1', 'Spine2')]
    groups = [trunk, [hi, bn.index('Head')]] + [[b] for b in range(nb) if b not in trunk and b not in (hi, bn.index('Head'))]
    for it in range(8):
        X = np.einsum('vb,bvi->vi', W, np.einsum('bij,vj->bvi', Gr, rest) + Gt[:, None])
        XN = vnormals(X, F.astype(np.int64))
        I, D = knn(X, P, 8)
        ok = np.einsum('vd,vkd->vk', XN, PNn[I]) > 0.3
        pick = np.where(ok.any(1), np.argmax(ok, 1), 0)
        tgt = P[I[np.arange(len(X)), pick]]
        dd = D[np.arange(len(X)), pick]
        good = ok.any(1) & (dd < 0.08)
        for grp in groups:
            b = grp[0]
            wb = W[:, grp].sum(1) if b != hi else W[:, grp[:1]].sum(1)
            m = (wb > 0.4) & good
            if m.sum() < 12:
                continue
            m &= dd <= np.percentile(dd[m], 75)
            A_ = X[m]
            B_ = tgt[m]
            w = wb[m]
            if pidx[b] is not None:
                anchor = Gr[pidx[b]] @ jid[b] + Gt[pidx[b]]
                cur = Gr[b] @ jid[b] + Gt[b]
                A_ = np.vstack([A_, cur])
                B_ = np.vstack([B_, anchor])
                w = np.append(w, 0.5 * w.sum())
            Rk, tk = kabsch(A_, B_, w)
            for g in grp:
                Gr[g] = Rk @ Gr[g]
                Gt[g] = Rk @ Gt[g] + tk
        _, D2 = knn(P, X, 1)
        print(f'  articulated {it}: Tripo -> SAM median {np.median(D2) * 1000:.1f} mm, p95 {np.percentile(D2, 95) * 1000:.1f} mm')
    X = np.einsum('vb,bvi->vi', W, np.einsum('bij,vj->bvi', Gr, rest) + Gt[:, None])
    J = np.einsum('bij,bj->bi', Gr, jid) + Gt
    gaps = [np.linalg.norm(Gr[p] @ jid[b] + Gt[p] - J[b]) * 1000 for b, p in enumerate(pidx) if p is not None]
    print(f'joint parent/child disagreement after: median {np.median(gaps):.1f} mm, max {max(gaps):.1f} mm')
    print('  worst:', ', '.join(f'{BONES[b][0]} {g:.0f}' for g, b in sorted(((g, b) for g, b in zip(gaps, [b for b, p in enumerate(pidx) if p is not None])), reverse=True)[:5]))

    # 4. Weights: nearest SAM vertices whose normal agrees (an arm's inner side must not take the torso's weights).
    XN = vnormals(X, F.astype(np.int64))
    I, D = knn(P, X, 16)
    agree = np.einsum('vd,vkd->vk', PN, XN[I]) > 0.2
    agree[~agree.any(1), 0] = True
    wk = np.where(agree, 1 / np.maximum(D, 1e-4) ** 2, 0)
    order = np.argsort(-wk, 1)[:, :4]
    I4 = np.take_along_axis(I, order, 1)
    w4 = np.take_along_axis(wk, order, 1)
    w4 /= w4.sum(1, keepdims=True)
    PW = np.einsum('vk,vkb->vb', w4, W[I4])
    top = np.argsort(-PW, 1)[:, :4]
    tw = np.take_along_axis(PW, top, 1)
    tw /= tw.sum(1, keepdims=True)
    used = np.bincount(top[tw > 0.01], minlength=nb)
    print('vertices per bone:', ', '.join(f'{BONES[b][0]} {used[b]}' for b in range(nb) if 'Hand' in BONES[b][0] and 'Left' in BONES[b][0]))
    print(f'normal fallback: {(~agree.any(1)).sum()} vertices; far (>4 cm): {(D[:, 0] > 0.04).sum()}')
    # 5. Turn the hands to the game skeleton's roll. fitToRest (rebind.ts) aims each bone at its child and keeps
    # the source's roll, so a sheet drawn with the palms forward put them sideways on our skeleton: the thumb stood
    # off the grip. Each hand turns about its forearm to the thumb angle of our rest pose, the forearm taking a
    # share growing from the elbow (0) to the wrist (all), as twist bones would.
    bn = [n for n, _, _ in BONES]
    moved = False
    for side, want in (('Left', THUMB_ROLL), ('Right', -THUMB_ROLL)):
        el, wr, th = J[bn.index(side + 'ForeArm')], J[bn.index(side + 'Hand')], J[bn.index(side + 'HandThumb1')]
        ax = (wr - el) / np.linalg.norm(wr - el)
        a = thumb_roll(el, wr, th)
        turn = np.radians((want - a + 180) % 360 - 180)
        print(f'{side} hand: thumb at {a:.0f} deg about the forearm, ours {want:.0f}: turning {np.degrees(turn):.0f} deg')
        if abs(turn) < np.radians(5):
            continue
        moved = True
        hand = [b for b, n in enumerate(bn) if n.startswith(side + 'Hand')]
        t = np.clip((P - el) @ ax / np.linalg.norm(wr - el), 0, 1)
        ang = turn * (PW[:, hand].sum(1) + PW[:, bn.index(side + 'ForeArm')] * t)
        P = el + rodrigues(P - el, ax, ang)
        PN = rodrigues(PN, ax, ang)
        for b in hand:
            J[b] = el + rodrigues((J[b] - el)[None], ax, np.array([turn]))[0]
    J = spine_to_game(bn, J)
    np.savez(out, names=np.array([n for n, _, _ in BONES]), parents=np.array([-1 if p is None else p for p in pidx]),
             joints=J.astype(np.float32), J=top.astype(np.uint16), W=tw.astype(np.float32), sam=X.astype(np.float32))
    import base64
    with open(out.replace('.npz', '.json'), 'w') as f:
        json.dump({'names': [n for n, _, _ in BONES], 'parents': [-1 if p is None else p for p in pidx],
                   'joints': J.round(5).tolist(), 'count': len(P),
                   'J': base64.b64encode(top.astype('<u2').tobytes()).decode(),
                   'W': base64.b64encode(tw.astype('<f4').tobytes()).decode(),
                   **({'P': base64.b64encode(P.astype('<f4').tobytes()).decode(),
                       'N': base64.b64encode(PN.astype('<f4').tobytes()).decode()} if moved else {})}, f)
    print('wrote', out, len(P), 'vertices,', nb, 'bones')


if __name__ == '__main__':
    main(*sys.argv[1:5])
