"""Paint the character sheet back onto the hero bust's albedo (Tripo UVs): the sheet's front and profile views are
projected through ortho cameras registered to the bust, blended by how squarely each texel faces that view (and
whether the camera sees it), and the rest of the albedo gets the sheet's tone per class (skin / hair).

  blender -b --factory-startup --python hero_project.py -- <bust.glb from hero_bust.py> <sheet.png> <out_dir> [tex=2048]
writes <out_dir>/albedo_sheet.png, orm_sheet.png (lips glossier, skin matte), normal_sheet.png (flattened round the
eyes / on the brows), bust_morph.glb (the brows' geometry smoothed, HERO_BROW_SMOOTH=12 iterations, 0 off),
proj_debug_*.jpg; then
  HERO_ALBEDO=<out>/albedo_sheet.png HERO_ORM=<out>/orm_sheet.png HERO_NORMAL=<out>/normal_sheet.png \
    node hero_pack.mjs <out>/bust_morph.glb apps/web/public/models/hero/elin_bust.glb
HERO_PROJ_CACHE=1 reuses the slow part (registration, rays, raster) for repaints. HERO_EYES="x,y;x,y" (the sheet's
pupils) also scales the eye regions open (HERO_EYE_K) -- tried: it folded the lids, off by default.

The sheet panels (x ranges of a 2752x1536 three-view sheet): front 0..917, profile 1835..2752. Registration: the
bust's flat-albedo ortho render vs the panel, gradient images, best similarity (scale by search, shift by FFT).
"""
import bpy, sys, os, math
import numpy as np
from mathutils import Vector
from mathutils.bvhtree import BVHTree

a = sys.argv[sys.argv.index("--") + 1:]
SRC, SHEET, OUT = a[0], a[1], os.path.abspath(a[2])
TEX = int(a[3]) if len(a) > 3 else 2048
PANELS = {"front": (0, 917), "profile": (1835, 2752)}
os.makedirs(OUT, exist_ok=True)

bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.gltf(filepath=SRC)
ob = [o for o in bpy.context.scene.objects if o.type == "MESH"][0]
me = ob.data
M = ob.matrix_world
co = np.zeros(len(me.vertices) * 3, np.float32)
me.vertices.foreach_get("co", co)
co = co.reshape(-1, 3)
co = (np.array(M)[:3, :3] @ co.T).T + np.array(M)[:3, 3]
nrm = np.zeros(len(me.vertices) * 3, np.float32)
me.vertices.foreach_get("normal", nrm)
nrm = (np.array(M.to_3x3()) @ nrm.reshape(-1, 3).T).T
nrm /= np.linalg.norm(nrm, axis=1, keepdims=True) + 1e-9
zmin, zmax = co[:, 2].min(), co[:, 2].max()
print("PROJ verts", len(co), "z", zmin, zmax, flush=True)

# ── the sheet ──
sh = bpy.data.images.load(SHEET)
SW, SH = sh.size
S = np.array(sh.pixels[:], np.float32).reshape(SH, SW, 4)[::-1, :, :3]  # top row first
print("PROJ sheet", SW, SH, flush=True)

# ── flat-albedo ortho renders of the bust (workbench, texture, flat light) ──
sc = bpy.context.scene
sc.render.engine = "BLENDER_WORKBENCH"
sc.display.shading.light = "FLAT"
sc.display.shading.color_type = "TEXTURE"
sc.view_settings.view_transform = "Standard"
cam = bpy.data.cameras.new("c")
cam.type = "ORTHO"
co_ = bpy.data.objects.new("c", cam)
sc.collection.objects.link(co_)
sc.camera = co_
RW, RH = 600, 1000
sc.render.resolution_x, sc.render.resolution_y = RW, RH
OS = (zmax - zmin) * 1.15  # ortho scale (vertical, the larger side)
zc = (zmin + zmax) / 2
VIEWS = {"front": (Vector((0, -1, 0)), 0.0), "profile": (Vector((1, 0, 0)), 90.0)}  # profile: her left side, nose to image left


def cam_px(p, view):
    """bust point(s) -> render pixel (x right, y down)."""
    d, yaw = VIEWS[view]
    # image right axis: for front (looking +Y) +X; for the profile camera at +X looking -X, image right = -Y
    right = np.array([1, 0, 0]) if view == "front" else np.array([0, -1, 0])
    px = RW / 2 + (p @ right) * RH / OS
    py = RH / 2 - (p[..., 2] - zc) * RH / OS
    return px, py


def render(view):
    d, yaw = VIEWS[view]
    co_.location = Vector((0, 0, zc)) + d * 3
    co_.rotation_euler = (math.radians(90), 0, math.radians(yaw))
    cam.ortho_scale = OS
    sc.render.filepath = os.path.join(OUT, f"proj_render_{view}.png")
    bpy.ops.render.render(write_still=True)
    im = bpy.data.images.load(sc.render.filepath)
    A = np.array(im.pixels[:], np.float32).reshape(RH, RW, 4)[::-1, :, :3]
    return A


def gray(x):
    return x[..., 0] * 0.3 + x[..., 1] * 0.59 + x[..., 2] * 0.11


def grad(g):
    gx = np.zeros_like(g); gy = np.zeros_like(g)
    gx[:, 1:-1] = g[:, 2:] - g[:, :-2]; gy[1:-1] = g[2:] - g[:-2]
    return np.sqrt(gx * gx + gy * gy)


def resample(img, s, outshape):
    """img scaled by s (nearest), top-left anchored, cropped / padded to outshape."""
    h, w = outshape
    ys = np.clip((np.arange(h) / s).astype(int), 0, img.shape[0] - 1)
    xs = np.clip((np.arange(w) / s).astype(int), 0, img.shape[1] - 1)
    out = img[ys][:, xs]
    out[(np.arange(h) / s) >= img.shape[0]] = 0
    out[:, (np.arange(w) / s) >= img.shape[1]] = 0
    return out


def register(A, P):
    """similarity A(render px) -> P(panel px): P = s*A + t. Gradient NCC by FFT, scale by search."""
    k = 4
    ga = grad(gray(A))[::k, ::k]; gp = grad(gray(P))[::k, ::k]
    # (the render's background is empty: its gradient is the silhouette + features; the sheet's grey background flat)
    H2, W2 = gp.shape
    best = (-1, 1, 0, 0)
    for s in np.linspace(0.6, 1.8, 61):
        r = resample(ga, s, (H2, W2))
        r = r - r.mean(); p = gp - gp.mean()
        F = np.fft.irfft2(np.fft.rfft2(p) * np.conj(np.fft.rfft2(r)), s=p.shape)
        i = np.unravel_index(np.argmax(F), F.shape)
        sc_ = F[i] / (np.linalg.norm(r) * np.linalg.norm(p) + 1e-9)
        if sc_ > best[0]:
            ty = i[0] if i[0] < H2 / 2 else i[0] - H2
            tx = i[1] if i[1] < W2 / 2 else i[1] - W2
            best = (sc_, s, tx * k, ty * k)
    # fine: +-0.02 in scale, +-6 px at full res
    sc0, s0, tx0, ty0 = best
    ga = grad(gray(A)); gp = grad(gray(P))
    fb = (-1, s0, tx0, ty0)
    for s in np.linspace(s0 - 0.025, s0 + 0.025, 11):
        r = resample(ga, s, gp.shape)
        for dy in range(-8, 9, 2):
            for dx in range(-8, 9, 2):
                rr = np.roll(np.roll(r, ty0 + dy, 0), tx0 + dx, 1)
                v = float((rr * gp).sum() / (np.linalg.norm(rr) * np.linalg.norm(gp) + 1e-9))
                if v > fb[0]:
                    fb = (v, s, tx0 + dx, ty0 + dy)
    print("PROJ register score %.3f -> %.3f  s %.3f t %d %d" % (sc0, fb[0], fb[1], fb[2], fb[3]), flush=True)
    return fb[1], fb[2], fb[3]


EYES = os.environ.get("HERO_EYES", "")  # "x,y;x,y": the sheet's pupils (sheet px) -> open / enlarge the bust's eyes
EYE_K = [float(v) for v in os.environ.get("HERO_EYE_K", "1.08,1.22").split(",")]  # (across, up-down) at the centre
EYE_R = [float(v) for v in os.environ.get("HERO_EYE_R", "55,105").split(",")]  # full effect inside, none outside (sheet px)
CACHE = os.path.join(OUT, "proj_cache%s%s.npz" % ("_eyes" if EYES else "", "_bsm" + os.environ.get("HERO_BROW_SMOOTH", "12") if os.environ.get("HERO_BROW_SMOOTH", "12") != "0" else ""))
if os.environ.get("HERO_PROJ_CACHE") == "1" and os.path.exists(CACHE):
    # (the slow part -- registration, visibility rays, the UV raster -- from the last run: repaint only)
    z = np.load(CACHE)
    pos, nor, visf, visp, seent, cov = z["pos"], z["nor"], z["visf"], z["visp"], z["seent"], z["cov"]
    proj = {k: tuple(z["proj_" + k]) for k in PANELS}
    print("PROJ cache", CACHE, flush=True)
else:
    proj = {}
    for view, (x0, x1) in PANELS.items():
        A = render(view)
        P = S[:, x0:x1]
        s, tx, ty = register(A, P)
        proj[view] = (s, tx + x0, ty)
        # debug overlay: the render mapped into the panel, half blended
        r = resample(A, s, P.shape[:2])
        r = np.roll(np.roll(r, ty, 0), tx, 1)
        dbg = (P * 0.5 + r * 0.5)
        im = bpy.data.images.new(f"dbg_{view}", P.shape[1], P.shape[0])
        im.pixels[:] = np.concatenate([dbg[::-1], np.ones(dbg.shape[:2] + (1,), np.float32)], 2).ravel()
        im.filepath_raw = os.path.join(OUT, f"proj_debug_{view}.png"); im.file_format = "PNG"; im.save()

    # ── the eye morph: the bust's lids sit lower / the eyes are smaller than the sheet's -- scaled around each pupil in
    # the face plane (more up-down than across: the lids open), front-facing skin / eyeball only ──
    # ── brows: Tripo carved hair strands into the brow ridge; under a top light they read as dark, thick, outlined
    # brows (the sheet's are soft). Laplacian-smoothed there (sheet-space boxes over each brow, front-facing) ──
    BSM = int(os.environ.get("HERO_BROW_SMOOTH", "12"))
    if BSM:
        s_, tx_, ty_ = proj["front"]
        px_ = (RW / 2 + co[:, 0] * RH / OS) * s_ + tx_
        py_ = (RH / 2 - (co[:, 2] - zc) * RH / OS) * s_ + ty_
        bw = np.zeros(len(co), np.float32)
        for ex, ey in [tuple(map(float, e.split(","))) for e in (EYES or "357,617;636,617").split(";")]:
            bw = np.maximum(bw, np.clip((115 - np.abs(px_ - ex)) / 20, 0, 1) * np.clip((-(py_ - ey) - 45) / 12, 0, 1) * np.clip(((py_ - ey) + 140) / 12, 0, 1))
        bw *= (nrm[:, 1] < -0.2)
        # (on welded positions: the glTF import splits vertices along the UV seams, and smoothing the copies
        # apart tore black cracks open)
        _, uidx, inv = np.unique(np.round(co / 1e-6).astype(np.int64), axis=0, return_index=True, return_inverse=True)
        inv = inv.ravel()
        U_ = co[uidx].copy(); bwu = np.zeros(len(uidx), np.float32); np.maximum.at(bwu, inv, bw)
        ed = np.zeros(len(me.edges) * 2, np.int64)
        me.edges.foreach_get("vertices", ed)
        ed = np.unique(np.sort(inv[ed.reshape(-1, 2)], 1), axis=0)
        ed = ed[ed[:, 0] != ed[:, 1]]
        deg = np.bincount(ed.ravel(), minlength=len(U_)).astype(np.float32)
        for it in range(BSM):
            acc = np.zeros_like(U_)
            np.add.at(acc, ed[:, 0], U_[ed[:, 1]])
            np.add.at(acc, ed[:, 1], U_[ed[:, 0]])
            avg = acc / np.maximum(deg, 1)[:, None]
            U_ = U_ + (avg - U_) * (0.6 * bwu)[:, None]
        co = U_[inv]
        print("PROJ brow smoothing", BSM, "iterations,", int((bw > 0).sum()), "verts", flush=True)
    if EYES or BSM:
        Mi = np.array(M.inverted())
        loc = (Mi[:3, :3] @ co.T).T + Mi[:3, 3]
        me.vertices.foreach_set("co", loc.astype(np.float32).ravel())
        me.update()
    if EYES:
        s_, tx_, ty_ = proj["front"]
        mpp = OS / (RH * s_)  # metres per sheet px
        for e in EYES.split(";"):
            ex_, ey_ = map(float, e.split(","))
            cx_ = ((ex_ - tx_) / s_ - RW / 2) * OS / RH
            cz_ = zc - ((ey_ - ty_) / s_ - RH / 2) * OS / RH
            d = np.sqrt((co[:, 0] - cx_) ** 2 + (co[:, 2] - cz_) ** 2) / mpp
            w = np.clip((EYE_R[1] - d) / (EYE_R[1] - EYE_R[0]), 0, 1)
            w = w * w * (3 - 2 * w) * (nrm[:, 1] < -0.2) * (co[:, 1] < co[:, 1].min() + 0.06)
            co[:, 0] = cx_ + (co[:, 0] - cx_) * (1 + (EYE_K[0] - 1) * w)
            co[:, 2] = cz_ + (co[:, 2] - cz_) * (1 + (EYE_K[1] - 1) * w)
            print("PROJ eye morph at %.4f %.4f moved %d verts" % (cx_, cz_, int((w > 0).sum())), flush=True)
        Mi = np.array(M.inverted())
        loc = (Mi[:3, :3] @ co.T).T + Mi[:3, 3]
        me.vertices.foreach_set("co", loc.astype(np.float32).ravel())
        me.update()
    if EYES or BSM:
        bpy.ops.object.select_all(action="DESELECT")
        ob.select_set(True)
        bpy.ops.export_scene.gltf(filepath=os.path.join(OUT, "bust_morph.glb"), use_selection=True, export_extras=True, export_yup=True)
        print("PROJ wrote", os.path.join(OUT, "bust_morph.glb"), flush=True)
    # ── visibility from each camera (ray to the camera hits nothing else) ──
    bm_tris = [tuple(p.vertices) for p in me.polygons]
    bvh = BVHTree.FromPolygons([Vector(c) for c in co], bm_tris)
    vis = {}
    for view in PANELS:
        d = VIEWS[view][0]
        v = np.zeros(len(co), np.float32)
        dd = Vector(d)
        for i in range(len(co)):
            if float(nrm[i] @ np.array(d)) < 0.05:
                continue
            o = Vector(co[i]) + dd * 0.0015
            hit = bvh.ray_cast(o, dd, 1.0)
            v[i] = 0.0 if hit[0] is not None else 1.0
        vis[view] = v
        print("PROJ visible from", view, int(v.sum()), flush=True)

    # Skin nobody sees on the 1M-tri original (the scalp / neck under the hair): seen from none of 7 directions. The
    # 40k simplification thins the strands and it peeks through as pink streaks -> it gets the hair's colour.
    # (how open: the fraction of 14 directions over the hemisphere it is seen from -- skin under the strands is seen
    # through a gap or two, an ear from most)
    DIRS = [(x, y, z) for x in (-1, 0, 1) for y in (-1, 0, 1) for z in (-1, 0, 1) if abs(x) + abs(y) + abs(z) in (1, 3)]
    seen = np.zeros(len(co), np.float32)
    for d in DIRS:
        dd = Vector(d).normalized(); dn = np.array(dd)
        for i in np.nonzero(nrm @ dn > 0.2)[0]:
            if bvh.ray_cast(Vector(co[i]) + dd * 0.0015, dd, 1.0)[0] is None:
                seen[i] += 1.0
    seen /= np.maximum(1.0, ((nrm[:, None, :] * np.array([Vector(d).normalized() for d in DIRS])[None]).sum(2) > 0.2).sum(1))
    print("PROJ seen from somewhere", int(seen.sum()), "of", len(co), flush=True)

    # ── per-texel: rasterise the UV triangles at TEX, interpolate position / normal / visibility ──
    uvl = me.uv_layers.active.data
    uv = np.zeros(len(me.loops) * 2, np.float32)
    uvl.foreach_get("uv", uv)
    uv = uv.reshape(-1, 2)
    lv = np.zeros(len(me.loops), np.int32)
    me.loops.foreach_get("vertex_index", lv)
    tri_loops = []
    for p in me.polygons:
        ls = list(p.loop_indices)
        for k in range(1, len(ls) - 1):
            tri_loops.append((ls[0], ls[k], ls[k + 1]))
    tri_loops = np.array(tri_loops, np.int64)
    print("PROJ tris", len(tri_loops), flush=True)
    pos = np.zeros((TEX, TEX, 3), np.float32)
    nor = np.zeros((TEX, TEX, 3), np.float32)
    visf = np.zeros((TEX, TEX), np.float32)
    visp = np.zeros((TEX, TEX), np.float32)
    seent = np.zeros((TEX, TEX), np.float32)
    cov = np.zeros((TEX, TEX), bool)
    U = uv[tri_loops] * TEX  # (n,3,2), v up
    U[..., 1] = TEX - U[..., 1]  # row 0 = top
    V = lv[tri_loops]
    for t in range(len(tri_loops)):
        (ax, ay), (bx, by), (cx, cy) = U[t]
        x0 = max(0, int(min(ax, bx, cx))); x1 = min(TEX - 1, int(max(ax, bx, cx)) + 1)
        y0 = max(0, int(min(ay, by, cy))); y1 = min(TEX - 1, int(max(ay, by, cy)) + 1)
        d = (bx - ax) * (cy - ay) - (cx - ax) * (by - ay)
        if abs(d) < 1e-12:
            continue
        X, Y = np.meshgrid(np.arange(x0, x1 + 1) + 0.5, np.arange(y0, y1 + 1) + 0.5)
        w1 = ((cx - X) * (ay - Y) - (ax - X) * (cy - Y)) / d
        w2 = ((ax - X) * (by - Y) - (bx - X) * (ay - Y)) / d
        w0 = 1 - w1 - w2
        e = -0.6 / math.sqrt(abs(d))
        m = (w0 > e) & (w1 > e) & (w2 > e)
        if not m.any():
            continue
        i0, i1, i2 = V[t]
        if co[i0, 2] < 0.002 and co[i1, 2] < 0.002 and co[i2, 2] < 0.002:
            continue  # (the cap under the bust: hero_bust.py's fill has no real UVs and lay across the atlas)
        W = np.stack([w0[m], w1[m], w2[m]], 1)
        ys, xs = np.nonzero(m)
        ys = ys + y0; xs = xs + x0
        pos[ys, xs] = W @ co[[i0, i1, i2]]
        nor[ys, xs] = W @ nrm[[i0, i1, i2]]
        visf[ys, xs] = W @ vis["front"][[i0, i1, i2]]
        visp[ys, xs] = W @ vis["profile"][[i0, i1, i2]]
        seent[ys, xs] = W @ seen[[i0, i1, i2]]
        cov[ys, xs] = True
        if t % 400000 == 0:
            print("PROJ raster", t, flush=True)
    np.savez(CACHE, pos=pos, nor=nor, visf=visf, visp=visp, seent=seent, cov=cov, **{"proj_" + k: np.array(v) for k, v in proj.items()})
nor /= np.linalg.norm(nor, axis=2, keepdims=True) + 1e-9


def smooth(e0, e1, x):
    t = np.clip((x - e0) / (e1 - e0), 0, 1)
    return t * t * (3 - 2 * t)


def sample(view):
    s, tx, ty = proj[view]
    s, tx, ty = float(s), int(tx), int(ty)
    px, py = cam_px(pos, view)
    X = np.clip(px * s + tx, 0, SW - 1.001); Y = np.clip(py * s + ty, 0, SH - 1.001)
    x0 = X.astype(int); y0 = Y.astype(int); fx = (X - x0)[..., None]; fy = (Y - y0)[..., None]
    c = (S[y0, x0] * (1 - fx) * (1 - fy) + S[y0, x0 + 1] * fx * (1 - fy) + S[y0 + 1, x0] * (1 - fx) * fy + S[y0 + 1, x0 + 1] * fx * fy)
    return c


def sheet_xy(view):
    s, tx, ty = proj[view]
    px, py = cam_px(pos, view)
    return px * float(s) + int(tx), py * float(s) + int(ty)


cf = sample("front")
SX, SY = sheet_xy("front")
PUPILS = [tuple(map(float, e.split(","))) for e in (EYES or "357,617;636,617").split(";")]
deye = np.min([np.hypot(SX - ex, SY - ey) for ex, ey in PUPILS], 0)  # sheet px to the nearer pupil
cp = sample("profile")
wf = smooth(0.25, 0.7, nor @ np.array([0, -1, 0], np.float32)) * visf * cov
wp = smooth(0.35, 0.8, nor @ np.array([1, 0, 0], np.float32)) * visp * cov
# the sheet's grey background must not come in (around the hair outline): drop near-background colours
bg = S[20:120, 20:120].reshape(-1, 3).mean(0)
for c, w in ((cf, wf), (cp, wp)):
    w *= smooth(0.03, 0.08, np.abs(c - bg).sum(2))
# (front wins where both see it.) The profile panel does not register well: Tripo guessed her profile from the
# front view, so its silhouette is not the sheet's (ear / jaw ghosts in proj_debug_profile). Off unless HERO_PROFILE=1.
wp *= (1 - wf) * (os.environ.get("HERO_PROFILE") == "1")

# ── the albedo: Tripo's, then the sheet over it ──
alb = [i for i in bpy.data.images if i.name.lower().startswith("color")][0]
alb.scale(TEX, TEX)
T = np.array(alb.pixels[:], np.float32).reshape(TEX, TEX, 4)[::-1, :, :3]
orm = [i for i in bpy.data.images if i.name.lower().startswith("orm")][0]
orm.scale(TEX, TEX)
O = np.array(orm.pixels[:], np.float32).reshape(TEX, TEX, 4)[::-1, :, :3]


def lin(x):
    return np.where(x <= 0.04045, x / 12.92, ((x + 0.055) / 1.055) ** 2.4)


def srgb(x):
    x = np.clip(x, 0, 1)
    return np.where(x <= 0.0031308, x * 12.92, 1.055 * x ** (1 / 2.4) - 0.055)


# classes: hair = pale, low chroma; skin = the rest (Tripo's)
def hairness(X):
    sat = (X.max(2) - X.min(2)) / (X.max(2) + 1e-4)
    return smooth(0.33, 0.26, sat) * smooth(0.35, 0.5, X.mean(2))


def skinness(X):
    sat = (X.max(2) - X.min(2)) / (X.max(2) + 1e-4)
    return smooth(0.28, 0.35, sat)


# hair evidence: the colour, or Tripo's material id in the ORM's blue channel (~0.17 hair, ~0.05 skin)
hairgeo = smooth(0.08, 0.14, O[..., 2])
# behind the ears and above the jaw it is hair (Tripo left pinkish texels in the strands there; the ears excepted)
EYE0, CHIN0 = float(ob.get("eyeHeight", 0.18)), float(ob.get("chinHeight", 0.09))
ear = (np.abs(pos[..., 0]) > 0.055) & (pos[..., 2] > EYE0 - 0.055) & (pos[..., 2] < EYE0 + 0.02) & (pos[..., 1] > -0.03) & (pos[..., 1] < 0.018)
behind = smooth(0.012, 0.02, pos[..., 1]) * (pos[..., 2] > CHIN0 + 0.01) * (~ear)
# the temples above the ears: hair in the sheet, but the front projection lands on them at a grazing angle
# (ear / cheek colour) and Tripo coloured some strands pinkish
temple = smooth(0.065, 0.075, np.abs(pos[..., 0])) * smooth(EYE0 + 0.01, EYE0 + 0.02, pos[..., 2]) * smooth(-0.03, -0.015, pos[..., 1])
# the scalp between the strands (Tripo painted it skin, it shows through as pink streaks): above the ear tops and
# back of the hairline
scalp = smooth(EYE0 + 0.0, EYE0 + 0.012, pos[..., 2]) * smooth(-0.05, -0.035, pos[..., 1])
hairgeo = np.maximum(np.maximum(np.maximum(hairgeo, behind), temple), scalp)
wf *= 1 - temple
T0 = T.copy()  # (Tripo's own colours, for telling hair from skin after the gains)
# no front projection onto the hair zones (grazing angles there: the sheet's ear / cheek landed on the strands as
# pink streaks), nor wider than the face
wf *= (1 - hairgeo) * smooth(0.075, 0.062, np.abs(pos[..., 0]))
hair = np.maximum(hairness(T), hairgeo)
skin = skinness(T) * (1 - hairgeo)
# where the projection and the bust disagree on what is there (hair vs skin: off by a few mm in depth / outline,
# e.g. the temples behind the ears) the projection stays off
agree = 1 - np.clip(np.abs(hair - hairness(cf)) + np.abs(skin - skinness(cf)), 0, 1)
wf *= agree
# per-class gain (linear) from where the front projection is solid
solid = wf > 0.9  # (after the agreement: classes measured where both say the same)
for name, m in (("skin", (hair < 0.2) & solid), ("hair", (hair > 0.8) & solid)):
    if m.sum() < 500:
        continue
    g = np.median(lin(cf[m]), 0) / (np.median(lin(T[m]), 0) + 1e-4)
    print("PROJ gain", name, g.round(3), "n", int(m.sum()), flush=True)
    k = (hair if name == "hair" else skin)[..., None]
    T = srgb(lin(T) * (1 + (g - 1) * k))
F = T * (1 - wf[..., None] - wp[..., None]) + cf * wf[..., None] + cp * wp[..., None]
# Strands Tripo coloured like skin (behind / under the ears): its ORM's blue channel (metal, ~0.17 on the hair,
# ~0.05 on skin) says they are hair -> hair colour at their own brightness, where the front projection is not
hm = (hair > 0.8) & cov
hcol = np.median(F[hm], 0) if hm.sum() > 100 else np.array([0.85, 0.8, 0.7], np.float32)
# in the hair zones (not the ears) anything redder than the hair is skin Tripo smeared onto the strands (its texture
# projection put the ear and the scalp on them); plus skin nobody sees
zones = np.maximum(np.maximum(behind, temple), scalp) * (~ear)
# (hair and skin share a hue here; skin is pinker: lower green / red)
gr = T0[..., 1] / (T0[..., 0] + 1e-4)
hred = float(np.median(gr[(hair > 0.8) & cov]))
redness = -gr
hred = -hred
fix = np.maximum(zones * smooth(hred + 0.04, hred + 0.08, redness), smooth(0.45, 0.2, seent) * smooth(hred + 0.04, hred + 0.08, redness)) * cov * (1 - wf)
print("PROJ hair redness %.3f" % hred, flush=True)
F = F * (1 - fix[..., None]) + (hcol * np.clip(gray(F) / (gray(hcol[None, None]) + 1e-4), 0.6, 1.1)[..., None]) * fix[..., None]
print("PROJ skin-coloured hair texels", int((fix > 0.5).sum()), "hair colour", hcol.round(3), flush=True)
# brows: the sheet's are soft ash; under a top light the bust's sculpted brow ridge shades them heavier -> lift the
# dark, low-saturation texels just above the eyes
EYE_, = (float(ob.get("eyeHeight", 0.18)),)
lum = gray(F)
browm = smooth(0.004, 0.012, pos[..., 2] - EYE_) * smooth(0.045, 0.03, pos[..., 2] - EYE_) * smooth(0.06, 0.04, np.abs(pos[..., 0])) \
    * smooth(0.02, -0.02, pos[..., 1] - pos[..., 1].min() - 0.06) * smooth(0.52, 0.38, lum) * wf
BROW_LIFT = float(os.environ.get("HERO_BROW_LIFT", "0.35"))
F = F * (1 + BROW_LIFT * browm[..., None])
# ...and toward ash (less red) like the sheet's
F = F * (1 - 0.35 * browm[..., None]) + gray(F)[..., None] * 0.35 * browm[..., None]
print("PROJ brow texels", int((browm > 0.5).sum()), flush=True)

# lips glossier: the sheet's lip colour (reddish pink, below the nose) -> lower roughness; skin a bit matte
EYE, CHIN = float(ob.get("eyeHeight", 0.18)), float(ob.get("chinHeight", 0.09))
lipm = smooth(0.06, 0.12, cf[..., 0] - cf[..., 2] - 0.25) * wf * smooth(0.02, 0.0, np.abs(pos[..., 0]) - 0.03)
lipm *= (pos[..., 2] > CHIN) * (pos[..., 2] < EYE - 0.045)
print("PROJ eye / chin heights", EYE, CHIN, flush=True)
rough = 0.45 + 0.55 * O[..., 1]
rough = rough * (1 - lipm) + 0.32 * lipm
# platinum hair: a sheen like the sheet's (lower roughness on the strands)
rough = rough * (1 - hair * 0.6) + 0.4 * hair * 0.6
O[..., 1] = rough
O[..., 2] = 0.0  # (Tripo's "metal" on hair / skin is a material id, not metal: dark tinted hair under our sun)
print("PROJ lips texels", int((lipm > 0.5).sum()), flush=True)


def save(arr, name):
    im = bpy.data.images.new(name, TEX, TEX)
    im.pixels[:] = np.concatenate([arr[::-1], np.ones((TEX, TEX, 1), np.float32)], 2).ravel()
    im.filepath_raw = os.path.join(OUT, name + ".png"); im.file_format = "PNG"; im.save()


for uvp in filter(None, os.environ.get("HERO_PROBE", "").split(";")):
    u_, v_ = map(float, uvp.split(","))
    r_, c_ = int(v_ * TEX), int(u_ * TEX)
    print("PROBE", uvp, "cov", cov[r_, c_], "pos", pos[r_, c_].round(3), "T0", T0[r_, c_].round(3), "hair %.2f skin %.2f zones %.2f ear %d wf %.2f seen %.2f fix %.2f gr %.3f"
          % (hair[r_, c_], skin[r_, c_], zones[r_, c_], ear[r_, c_], wf[r_, c_], seent[r_, c_], fix[r_, c_], gr[r_, c_]), flush=True)
# Graded for our sun (warm key + ACES push skin orange): skin a little less saturated than the sheet's pixels
SKIN_SAT = float(os.environ.get("HERO_SKIN_SAT", "0.9"))
sk = np.maximum(skinness(F), wf * (1 - hairness(F)))[..., None] * cov[..., None]
SKIN_TINT = np.array([float(x) for x in os.environ.get("HERO_SKIN_TINT", "1.03,0.985,1.0").split(",")], np.float32)
F = F * (1 - sk) + np.clip((gray(F)[..., None] + (F - gray(F)[..., None]) * SKIN_SAT) * SKIN_TINT, 0, 1) * sk
# (eyes: the sheet's irises and catchlights come in with the front projection; a painted extra catchlight
# landed under the lids -- dropped)
# The liner, bold like the sheet's: in the upper-lid band round each eye the sheet's dark line is grown by
# LINER_PX sheet px (a min filter) -- at 2048 on the bust's lids it came out thin and broken
LINER_PX = int(os.environ.get("HERO_LINER_PX", "3"))
if LINER_PX:
    mn = Sl_ = S.mean(2)
    mn = Sl_.copy()
    for dy in range(-LINER_PX, LINER_PX + 1):
        for dx in range(-LINER_PX, LINER_PX + 1):
            if dx * dx + dy * dy <= LINER_PX * LINER_PX:
                mn = np.minimum(mn, np.roll(np.roll(Sl_, dy, 0), dx, 1))
    Xi0 = np.clip(SX, 0, SW - 1).astype(int); Yi0 = np.clip(SY, 0, SH - 1).astype(int)
    band = np.zeros_like(deye)
    for ex, ey in PUPILS:
        dxs = SX - ex; dys = SY - ey
        # above the pupil's centre line, out to the wing tip (the outer side reaches further)
        band = np.maximum(band, smooth(5, -5, dys) * smooth(-40, -28, dys) * smooth(95, 80, np.abs(dxs)))
    dark = smooth(0.3, 0.18, mn[Yi0, Xi0]) * band * wf
    liner_col = np.array([0.09, 0.07, 0.07], np.float32)
    F = F * (1 - dark[..., None]) + liner_col * dark[..., None]
    print("PROJ liner texels", int((dark > 0.5).sum()), flush=True)
# The catchlights, crisp like the sheet's: its near-white texels inside the irises (taken from a 5x5 neighbourhood
# of the sheet, so the small dot survives the 2048 atlas) to white
Sl = S.mean(2)
mx = np.zeros_like(Sl)
for dy in range(-2, 3):
    for dx in range(-2, 3):
        mx = np.maximum(mx, np.roll(np.roll(Sl, dy, 0), dx, 1))
Xi = np.clip(SX, 0, SW - 1).astype(int); Yi = np.clip(SY, 0, SH - 1).astype(int)
catch = smooth(0.72, 0.85, mx[Yi, Xi]) * smooth(30, 22, deye) * wf
F = F * (1 - catch[..., None]) + 0.98 * catch[..., None]
print("PROJ catchlight texels", int((catch > 0.5).sum()), flush=True)
DBG = os.environ.get("HERO_DBG")  # paint one mask red (behind / hair / skin / wf / fix / browm / lipm)
if DBG:
    mk = {"behind": behind, "hair": hair, "skin": skin, "wf": wf, "fix": fix, "browm": browm, "lipm": lipm}[DBG]
    F = F * (1 - mk[..., None]) + np.array([1, 0, 0], np.float32) * mk[..., None]
save(F, "albedo_sheet")
# The normal map round the eyes and on the brows: Tripo's carved lid creases and brow hair ridges read as a heavy,
# sleepy lid and dark thick brows under a top light; the sheet's are soft -> mostly flattened there
nm = [i for i in bpy.data.images if i.name.lower().startswith("normal")][0]
nm.scale(TEX, TEX)
N = np.array(nm.pixels[:], np.float32).reshape(TEX, TEX, 4)[::-1, :, :3]
browbox = np.zeros_like(deye)
for ex, ey in PUPILS:
    browbox = np.maximum(browbox, smooth(110, 80, np.abs(SX - ex)) * smooth(-110, -85, SY - ey) * smooth(-20, -45, SY - ey))
flat = np.maximum(smooth(EYE_R[1], EYE_R[0], deye) * 0.75, browbox * 0.8) * cov
N = N * (1 - flat[..., None]) + np.array([0.5, 0.5, 1.0], np.float32) * flat[..., None]
save(N, "normal_sheet")
print("PROJ normal flattened texels", int((flat > 0.4).sum()), flush=True)
save(O, "orm_sheet")
save(np.stack([wf, wp, cov.astype(np.float32)], 2), "proj_weights")
print("PROJ done", flush=True)
