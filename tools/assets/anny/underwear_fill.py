"""Repaint the underwear of a baked OpenSculptBoy skin as one flat cloth.

`opensculptboy fit --textures` bakes the reference's surface onto Anny's UVs. Where the reference wears underwear
the bake brings its grey cloth, and at the crotch, where Anny's surface runs between the legs of the reference's
shorts, it picks up skin and the dark gap between the thighs: patches of skin and black inside the cloth. This
labels the cloth on the mesh (grey, low saturation), closes it over the mesh's own edges (holes smaller than a
few vertex rings fill), and fills its triangles in the base colour, normal and roughness maps flat.

    /home/user/venvs/osb/bin/python underwear_fill.py <exported.glb> <card base_color.png> <normal.png> \
        <roughness.png>

The maps are rewritten in place (keep the originals); export again from the card afterwards.
"""

import argparse
import os
import sys

import numpy as np
from PIL import Image, ImageDraw

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'hero'))
from mhr_skin import glb  # noqa: E402


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('glb')
    ap.add_argument('base')
    ap.add_argument('normal')
    ap.add_argument('rough')
    a = ap.parse_args()

    j, acc = glb(a.glb)
    prim = next(p for m in j['meshes'] for p in m['primitives'] if j['materials'][p['material']].get('name') == 'skin')
    P = acc(prim['attributes']['POSITION'])
    UV = acc(prim['attributes']['TEXCOORD_0'])
    F = acc(prim['indices']).reshape(-1, 3).astype(np.int64)
    key = acc(prim['attributes']['_ANNY_VERTEX']).reshape(-1).astype(np.int64) if '_ANNY_VERTEX' in prim['attributes'] else np.arange(len(P))
    used = np.unique(F)

    base = Image.open(a.base).convert('RGB')
    W, H = base.size
    img = np.asarray(base).astype(np.float64) / 255

    def sample(uv):
        x = np.clip((uv[:, 0] * (W - 1)).round().astype(int), 0, W - 1)
        y = np.clip((uv[:, 1] * (H - 1)).round().astype(int), 0, H - 1)
        return img[y, x]

    # Vertex colour: the mean over the vertex's triangles' centroids (a seam vertex has several UVs).
    tri_c = sample(UV[F].mean(1))
    col = np.zeros((key.max() + 1, 3))
    cnt = np.zeros(key.max() + 1)
    for k in range(3):
        np.add.at(col, key[F[:, k]], tri_c)
        np.add.at(cnt, key[F[:, k]], 1)
    col /= np.maximum(cnt, 1)[:, None]
    mx, mn = col.max(1), col.min(1)
    sat = (mx - mn) / np.maximum(mx, 1e-6)
    lum = col @ [0.299, 0.587, 0.114]
    grey = (cnt > 0) & (sat < 0.16) & (lum > 0.08) & (lum < 0.7)

    # The shorts: a band from the leg openings up to the waistband, on the vertices the pelvis and thighs lead (not a
    # hand hanging at that height). Its heights come from the grey of the reference's cloth there; the top (a bra) is
    # left as baked. Labelling the cloth by its colour alone spread over shadowed skin.
    skin = j['skins'][0]
    names = [j['nodes'][k]['name'] for k in skin['joints']]
    JJ = acc(prim['attributes']['JOINTS_0']).astype(np.int64)
    WW = acc(prim['attributes']['WEIGHTS_0'])
    lower = np.array([n == 'root' or n.startswith(('pelvis', 'upperleg', 'spine05', 'spine04')) for n in names])
    lead = lower[JJ[np.arange(len(JJ)), WW.argmax(1)]]
    leadv = np.zeros(key.max() + 1, bool)
    leadv[key[lead]] = True
    pv = np.zeros((key.max() + 1, 3))
    np.add.at(pv, key, P)
    nv = np.bincount(key, minlength=key.max() + 1)
    pv /= np.maximum(nv, 1)[:, None]
    g = grey & leadv
    # A margin over the waistband and under the hems: there the reference's cloth stands off the skin and the bake
    # took the wrong surface (tone jumps, a black wedge at the sacrum).
    y_waist = np.percentile(pv[g, 1], 98) + 0.03
    y_leg = np.percentile(pv[g, 1], 2) - 0.015
    lab = leadv & (pv[:, 1] >= y_leg) & (pv[:, 1] <= y_waist) & (cnt > 0)
    tri_lab = lab[key[F]].all(1)
    print(f'shorts: {g.sum()} grey vertices; band {y_leg:.3f}..{y_waist:.3f} m; {lab.sum()} vertices, {tri_lab.sum()} triangles')
    parts = [tri_lab]

    out_b = base.copy()
    nrm = Image.open(a.normal).convert('RGB')
    rgh = Image.open(a.rough)
    db, dn, dr = ImageDraw.Draw(out_b), ImageDraw.Draw(nrm), ImageDraw.Draw(rgh)
    rough_val = tuple(int(np.median(np.asarray(rgh)[..., c])) for c in range(len(rgh.getbands()))) if rgh.getbands() else (200,)
    for part in parts:
        if not part.any():
            continue
        conf = grey[key[F[part]]].all(1)
        c = np.median(tri_c[part][conf] if conf.any() else tri_c[part], axis=0)
        fill = tuple(int(round(v * 255)) for v in c)
        for t in np.where(part)[0]:
            poly = [(UV[i, 0] * (W - 1), UV[i, 1] * (H - 1)) for i in F[t]]
            db.polygon(poly, fill=fill)
            dn.polygon(poly, fill=(128, 128, 255))
            dr.polygon(poly, fill=rough_val if len(rough_val) > 1 else rough_val[0])
        print(f'part: {part.sum()} triangles filled with {fill}')
    # Padding: the texels outside every UV island were left dark by the bake, and the filtering at an island's edge
    # (mip levels above all) drew a dark seam round islands (an outlined patch on the belly). Each map's outside
    # texels take the colour of the nearest inside one.
    cover = Image.new('L', (W, H), 0)
    dc = ImageDraw.Draw(cover)
    for t in F:
        dc.polygon([(UV[i, 0] * (W - 1), UV[i, 1] * (H - 1)) for i in t], fill=255)
    inside = np.asarray(cover) > 0
    for im, path in ((out_b, a.base), (nrm, a.normal), (rgh, a.rough)):
        arr = np.asarray(im).astype(np.float64)
        arr = arr[..., None] if arr.ndim == 2 else arr
        have = inside.copy()
        for _ in range(24):
            if have.all():
                break
            acc_ = np.zeros_like(arr)
            n = np.zeros(have.shape)
            for dy, dx in ((-1, 0), (1, 0), (0, -1), (0, 1)):
                sh = np.roll(have, (dy, dx), (0, 1))
                acc_ += np.roll(arr, (dy, dx), (0, 1)) * sh[..., None]
                n += sh
            new = ~have & (n > 0)
            arr[new] = acc_[new] / n[new][:, None]
            have |= new
        out = arr.round().clip(0, 255).astype(np.uint8)
        Image.fromarray(out[..., 0] if out.shape[-1] == 1 else out).save(path)
    print(f'padded {(~inside).mean() * 100:.0f} % of the texels (outside the islands)')


if __name__ == '__main__':
    main()
