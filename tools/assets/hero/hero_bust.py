"""A hero bust straight from a Tripo mesh (not fitted onto our MPFB base): clean, scale, export.

  blender -b --factory-startup --python hero_bust.py -- <in.glb> <out_dir> [tris=0] [tex=2048]
then: node hero_pack.mjs <out_dir>/bust.glb <public glb>   (meshopt simplify to 40k, island padding, webp, meshopt)

Default path (HERO_KEEP_UV=1): face turned to -Y (glTF +Z), scaled so hair-top-to-chin is HERO_HEAD_M, the
UV-split vertices welded, the ragged base cut flat and capped, Tripo's own UVs and textures kept (resized to
<tex>), origin at the bottom centre, eyeHeight / chinHeight / height in the mesh extras. The decimation is
hero_pack.mjs's (meshoptimizer keeps the UV seams; Blender's collapse folded slivers around them). Tripo's ORM
carries no AO (R = 1), so the "delight" divides by nothing for this source.
HERO_KEEP_UV=0 (kept for other sources, not used for Elin): Blender collapse decimation to <tris> with the face
weighted, smart UVs and colour / ORM / normal rebaked from the original -- on a 36k mesh the smart UVs came out
as ~3700 crumbs, so prefer the default.
"""
import bpy, bmesh, sys, os, math
from mathutils import Vector, Matrix

a = sys.argv[sys.argv.index("--") + 1:]
SRC, OUT = a[0], os.path.abspath(a[1])
# (0: no decimation here -- hero_pack.mjs simplifies with meshoptimizer, which keeps the UV seams cleanly)
TRIS = int(a[2]) if len(a) > 2 else 0
TEX = int(a[3]) if len(a) > 3 else 2048
YAW = float(os.environ.get("HERO_YAW", "-90"))  # the source faces +X (Tripo / glTF importer): turn it to -Y
HEAD_M = float(os.environ.get("HERO_HEAD_M", "0.245"))  # hair top to chin, metres
DELIGHT = float(os.environ.get("HERO_DELIGHT", "0.5"))
# Keep Tripo's own UVs and textures (resized) instead of new UVs + a rebake: smart UVs on a 36k-tri decimation
# came out as ~3700 crumbs (seams everywhere, the normal bake patchy). HERO_KEEP_UV=0: the rebake path.
KEEP_UV = os.environ.get("HERO_KEEP_UV", "1") == "1"
os.makedirs(OUT, exist_ok=True)

bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.gltf(filepath=SRC)
hi = [o for o in bpy.context.scene.objects if o.type == "MESH"][0]
hi.name = "hi"
hi.rotation_mode = "XYZ"  # (the glTF importer leaves quaternions: an euler set alone does nothing)
hi.rotation_euler = (0, 0, math.radians(YAW))
bpy.context.view_layer.objects.active = hi
hi.select_set(True)
bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)


def zs(o):
    return [v.co.z for v in o.data.vertices]


# Chin: the lowest skin point in front of the face, on the mid line (the face is -Y now). The front-most column of
# vertices near x=0 runs forehead -> nose -> lips -> chin -> throat; the chin is where it turns back the most.
me = hi.data
z0, z1 = min(zs(hi)), max(zs(hi))
H = z1 - z0
col = {}
for v in me.vertices:
    if abs(v.co.x) < 0.01 * H:
        k = int((v.co.z - z0) / H * 200)
        col[k] = min(col.get(k, 1e9), v.co.y)
ks = sorted(col)
# front profile y(z); the chin: the most forward point below the mouth region whose profile then recedes to the neck
prof = [(z0 + (k + 0.5) / 200 * H, col[k]) for k in ks]
nose = min([p for p in prof if p[0] > z0 + 0.5 * H], key=lambda p: p[1])  # most forward in the upper half: the nose tip (the chest is further out)
# the chin's underside (menton): going down from the nose, the last front point before the profile jumps back to
# the throat (a step of > 6% of the height between neighbouring samples)
down = sorted([p for p in prof if p[0] < nose[0]], key=lambda p: -p[0])
chin = throat = None
for p0, p1 in zip(down, down[1:]):
    if p1[1] - p0[1] > 0.06 * H:
        chin, throat = p0, p1
        break
if chin is None:
    raise SystemExit("no chin found in the front profile")
s = HEAD_M / (z1 - chin[0])
for p in prof[::4]:
    print("PROF %.3f %.3f" % p)
print("HERO nose z %.3f chin z %.3f throat z %.3f top %.3f scale %.4f" % (nose[0], chin[0], throat[0], z1, s), flush=True)
hi.scale = (s, s, s)
bpy.ops.object.transform_apply(scale=True)
z0, z1 = min(zs(hi)), max(zs(hi))
chin_z = (chin[0]) * s
throat_z = throat[0] * s
nose_z = nose[0] * s
H = z1 - z0

# ── low: a copy, base cut flat (the ragged hem / strands below), decimated with the face weighted ──
lo = hi.copy()
lo.data = hi.data.copy()
lo.name = "elin_bust"
bpy.context.collection.objects.link(lo)
bm = bmesh.new()
bm.from_mesh(lo.data)
# Tripo splits its vertices along the UV seams: weld them first (the loops keep their UVs), or the decimation
# works on ~thousands of separate patches and leaves cracks between them
nv = len(bm.verts)
bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=1e-6)
print("HERO welded", nv, "->", len(bm.verts), flush=True)
cut = z0 + 0.05 * H
geom = bm.verts[:] + bm.edges[:] + bm.faces[:]
r = bmesh.ops.bisect_plane(bm, geom=geom, plane_co=(0, 0, cut), plane_no=(0, 0, 1), clear_inner=True)
edges = [e for e in r["geom_cut"] if isinstance(e, bmesh.types.BMEdge)]
try:
    capf = bmesh.ops.holes_fill(bm, edges=[e for e in bm.edges if e.is_boundary], sides=0)["faces"]
    # the cap's UVs: all on one texel of the rim it closes (the fill leaves them anywhere, across the atlas)
    uvl_ = bm.loops.layers.uv.active
    for f in capf:
        rim = [l for v in f.verts for l in v.link_loops if l.face not in capf]
        if rim:
            for l in f.loops:
                l[uvl_].uv = rim[0][uvl_].uv
except Exception as e:  # noqa: BLE001
    print("fill failed", e)
bm.to_mesh(lo.data)
bm.free()
# face weight: front of the head between brow-top and chin, near the mid line
eye_z = nose_z + 0.35 * (nose_z - chin_z)
vg = lo.vertex_groups.new(name="face")
seam = set()
if KEEP_UV:
    uvd = lo.data.uv_layers.active.data
    first = {}
    for loop in lo.data.loops:
        k = (round(uvd[loop.index].uv[0], 5), round(uvd[loop.index].uv[1], 5))
        if first.setdefault(loop.vertex_index, k) != k:
            seam.add(loop.vertex_index)
    print("HERO uv-seam vertices", len(seam), "of", len(lo.data.vertices), flush=True)
w = []
for v in lo.data.vertices:
    c = v.co
    f = 1.0
    f *= min(1.0, max(0.0, (c.z - (chin_z - 0.02)) / 0.02)) * min(1.0, max(0.0, ((eye_z + 0.06) - c.z) / 0.02))
    f *= min(1.0, max(0.0, (0.075 - abs(c.x)) / 0.02))
    f *= min(1.0, max(0.0, (-c.y - 0.0) / 0.03))
    # (the group says where to collapse: 1 = freely, the face less; UV-seam vertices not at all when the source's
    # UVs and textures are kept)
    vg.add([v.index], 0.0 if v.index in seam else 1.0 - 0.95 * f, "REPLACE")
t0 = len(lo.data.polygons)
for it in range(4 if TRIS else 0):
    cur = sum(len(p.vertices) - 2 for p in lo.data.polygons)
    if cur <= TRIS * 1.04:
        break
    d = lo.modifiers.new("dec", "DECIMATE")
    d.ratio = max(0.001, TRIS / cur)
    d.use_collapse_triangulate = True
    d.vertex_group = "face"
    d.vertex_group_factor = 1.0
    bpy.context.view_layer.objects.active = lo
    bpy.ops.object.modifier_apply(modifier="dec")
    print("HERO decimate pass", it, cur, "->", sum(len(p.vertices) - 2 for p in lo.data.polygons), flush=True)
# normals: merge doubles (Tripo is welded already, but the cap), smooth shading, consistent outward
bm = bmesh.new()
bm.from_mesh(lo.data)
bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=1e-5)
bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
bm.to_mesh(lo.data)
bm.free()
for p in lo.data.polygons:
    p.use_smooth = True
lo.vertex_groups.clear()



def delight(col, orm):
    import numpy as np
    n = col.size[0]
    A = np.array(col.pixels[:], dtype=np.float32).reshape(n, n, 4)
    O = np.array(orm.pixels[:], dtype=np.float32).reshape(n, n, 4)
    ao = np.clip(O[..., 0:1], 0.2, 1.0)
    lin = np.where(A[..., :3] <= 0.04045, A[..., :3] / 12.92, ((A[..., :3] + 0.055) / 1.055) ** 2.4)
    lin = np.clip(lin / (1 - DELIGHT + DELIGHT * ao), 0, 1)
    A[..., :3] = np.where(lin <= 0.0031308, lin * 12.92, 1.055 * lin ** (1 / 2.4) - 0.055)
    col.pixels[:] = A.ravel()
    print("HERO ao mean %.3f" % float(O[..., 0].mean()), flush=True)


def finish():
    zmin = min(v.co.z for v in lo.data.vertices)
    hx = [v.co for v in lo.data.vertices if v.co.z > chin_z]
    cx = sum(v.x for v in hx) / len(hx); cy = sum(v.y for v in hx) / len(hx)
    lo.data.transform(Matrix.Translation((-cx, -cy, -zmin)))
    lo["eyeHeight"] = round(eye_z - zmin, 4)
    lo["chinHeight"] = round(chin_z - zmin, 4)
    lo["height"] = round(max(v.co.z for v in lo.data.vertices), 4)
    print("HERO final tris", sum(len(p.vertices) - 2 for p in lo.data.polygons), "verts", len(lo.data.vertices),
          "height %.3f eye %.3f" % (lo["height"], lo["eyeHeight"]), flush=True)
    bpy.ops.object.select_all(action="DESELECT")
    lo.select_set(True)
    bpy.ops.export_scene.gltf(filepath=os.path.join(OUT, "bust.glb"), use_selection=True, export_extras=True,
                              export_image_format="AUTO", export_yup=True, export_apply=True)
    print("HERO wrote", os.path.join(OUT, "bust.glb"), flush=True)


if KEEP_UV:
    imgs = {n.image.name.split("_")[0]: n.image for n in lo.data.materials[0].node_tree.nodes if n.type == "TEX_IMAGE" and n.image}
    for k, im in imgs.items():
        im.scale(TEX, TEX)
    delight(imgs["Color"], imgs["ORM"])
    # (the roughness lift is in hero_pack.mjs: the exporter wrote these images' original bytes back)
    for k, im in imgs.items():
        im.filepath_raw = os.path.join(OUT, k.lower() + ".png")
        im.file_format = "PNG"
        im.save()
    # HERO_NRM=1: the 1M-tri original's vertex normals onto the low mesh (custom split normals). Tried: blotchier
    # and shinier than the low mesh's own smooth normals, so off.
    for p in lo.data.polygons if os.environ.get("HERO_NRM") == "1" else []:
        p.use_smooth = True
    dt = lo.modifiers.new("nrm", "DATA_TRANSFER") if os.environ.get("HERO_NRM") == "1" else None
    if dt is None:
        bpy.data.objects.remove(hi, do_unlink=True)
        finish()
        raise SystemExit(0)
    dt.object = hi
    dt.use_loop_data = True
    dt.data_types_loops = {"CUSTOM_NORMAL"}
    dt.loop_mapping = "POLYINTERP_NEAREST"
    bpy.context.view_layer.objects.active = lo
    bpy.ops.object.modifier_apply(modifier="nrm")
    bpy.data.objects.remove(hi, do_unlink=True)
    finish()
    raise SystemExit(0)

# new UVs
bpy.ops.object.select_all(action="DESELECT")
lo.select_set(True)
bpy.context.view_layer.objects.active = lo
while lo.data.uv_layers:
    lo.data.uv_layers.remove(lo.data.uv_layers[0])
lo.data.uv_layers.new(name="UVMap")
bpy.ops.object.mode_set(mode="EDIT")
bpy.ops.mesh.select_all(action="SELECT")
bpy.ops.uv.smart_project(angle_limit=math.radians(80), island_margin=0.004, area_weight=0.0, scale_to_bounds=False)
# more texels for the face: its islands scaled up before the pack
bm = bmesh.from_edit_mesh(lo.data)
uvl = bm.loops.layers.uv.active
bm.faces.ensure_lookup_table()
# islands by uv connectivity
seen = set()
islands = []
for f in bm.faces:
    if f.index in seen:
        continue
    st = [f]; isl = []; seen.add(f.index)
    while st:
        g = st.pop(); isl.append(g)
        for l in g.loops:
            for e in (l.edge,):
                for g2 in e.link_faces:
                    if g2.index in seen:
                        continue
                    # same island if the shared edge's uvs match on both sides
                    l2 = [x for x in g2.loops if x.edge == e][0]
                    a1, b1 = l[uvl].uv, l.link_loop_next[uvl].uv
                    a2, b2 = l2.link_loop_next[uvl].uv, l2[uvl].uv
                    if (a1 - a2).length < 1e-5 and (b1 - b2).length < 1e-5:
                        seen.add(g2.index); st.append(g2)
    islands.append(isl)
nf = 0
for isl in islands:
    cen = sum((f.calc_center_median() for f in isl), Vector()) / len(isl)
    face = cen.y < -0.02 and chin_z - 0.03 < cen.z < eye_z + 0.07 and abs(cen.x) < 0.08
    if not face:
        continue
    nf += 1
    uvs = [l[uvl] for f in isl for l in f.loops]
    c = sum((u.uv for u in uvs), Vector((0, 0))) / len(uvs)
    for u in uvs:
        u.uv = c + (u.uv - c) * 1.8
bmesh.update_edit_mesh(lo.data)
print("HERO uv islands", len(islands), "face islands scaled", nf, flush=True)
bpy.ops.uv.select_all(action="SELECT")
bpy.ops.uv.pack_islands(rotate=True, margin=0.004)
bpy.ops.object.mode_set(mode="OBJECT")

# ── bake ──
sc = bpy.context.scene
sc.render.engine = "CYCLES"
sc.cycles.device = "CPU"
sc.cycles.samples = 1
sc.render.bake.use_selected_to_active = True
sc.render.bake.cage_extrusion = 0.006
sc.render.bake.max_ray_distance = 0.02
sc.render.bake.margin = 8
mat_hi = hi.data.materials[0]
nt = mat_hi.node_tree
bsdf = [n for n in nt.nodes if n.type == "BSDF_PRINCIPLED"][0]
imgs = {n.image.name.split("_")[0]: n for n in nt.nodes if n.type == "TEX_IMAGE" and n.image}
print("HERO src images", list(imgs), flush=True)

lmat = bpy.data.materials.new("elin_bust")
lmat.use_nodes = True
lo.data.materials.clear()
lo.data.materials.append(lmat)
lnt = lmat.node_tree


def target(name, colorspace):
    img = bpy.data.images.new(name, TEX, TEX, alpha=False, float_buffer=False)
    img.colorspace_settings.name = colorspace
    n = lnt.nodes.new("ShaderNodeTexImage")
    n.image = img
    for m in lnt.nodes:
        m.select = False
    n.select = True
    lnt.nodes.active = n
    return img, n


def bake(kind, img_name, colorspace, emit_from=None):
    img, n = target(img_name, colorspace)
    link = None
    if emit_from is not None:
        link = nt.links.new(imgs[emit_from].outputs["Color"], bsdf.inputs["Emission Color"])
        bsdf.inputs["Emission Strength"].default_value = 1.0
    bpy.ops.object.select_all(action="DESELECT")
    hi.select_set(True)
    lo.select_set(True)
    bpy.context.view_layer.objects.active = lo
    if kind == "EMIT":
        bpy.ops.object.bake(type="EMIT")
    else:
        bpy.ops.object.bake(type="NORMAL", normal_space="TANGENT")
    if link is not None:
        nt.links.remove(link)
        bsdf.inputs["Emission Strength"].default_value = 0.0
    img.filepath_raw = os.path.join(OUT, img_name + ".png")
    img.file_format = "PNG"
    img.save()
    lnt.nodes.remove(n)
    print("HERO baked", img_name, flush=True)
    return img


col = bake("EMIT", "albedo", "sRGB", "Color")
orm = bake("EMIT", "orm", "Non-Color", "ORM")
nrm = bake("NORMAL", "normal", "Non-Color")

# delight: Tripo's colour carries some of its AO -- divide part of it back out
import numpy as np  # noqa: E402
A = np.array(col.pixels[:], dtype=np.float32).reshape(TEX, TEX, 4)
O = np.array(orm.pixels[:], dtype=np.float32).reshape(TEX, TEX, 4)
ao = np.clip(O[..., 0:1], 0.2, 1.0)
lin = np.where(A[..., :3] <= 0.04045, A[..., :3] / 12.92, ((A[..., :3] + 0.055) / 1.055) ** 2.4)
lin = np.clip(lin / (1 - DELIGHT + DELIGHT * ao), 0, 1)
A[..., :3] = np.where(lin <= 0.0031308, lin * 12.92, 1.055 * lin ** (1 / 2.4) - 0.055)
col.pixels[:] = A.ravel()
col.save()
print("HERO ao mean %.3f" % float(O[..., 0].mean()), flush=True)

# low material: base colour, ORM (AO r / rough g / metal b), normal
tc = lnt.nodes.new("ShaderNodeTexImage"); tc.image = col
to = lnt.nodes.new("ShaderNodeTexImage"); to.image = orm
tn = lnt.nodes.new("ShaderNodeTexImage"); tn.image = nrm
lb = [n for n in lnt.nodes if n.type == "BSDF_PRINCIPLED"][0]
lnt.links.new(tc.outputs["Color"], lb.inputs["Base Color"])
sep = lnt.nodes.new("ShaderNodeSeparateColor")
lnt.links.new(to.outputs["Color"], sep.inputs["Color"])
lnt.links.new(sep.outputs["Green"], lb.inputs["Roughness"])
lnt.links.new(sep.outputs["Blue"], lb.inputs["Metallic"])
nm = lnt.nodes.new("ShaderNodeNormalMap")
lnt.links.new(tn.outputs["Color"], nm.inputs["Color"])
lnt.links.new(nm.outputs["Normal"], lb.inputs["Normal"])
# glTF occlusion: a "glTF Material Output" / settings group is how the exporter finds it
try:
    g = bpy.data.node_groups.get("glTF Material Output") or bpy.data.node_groups.new("glTF Material Output", "ShaderNodeTree")
    if "Occlusion" not in [i.name for i in g.interface.items_tree]:
        g.interface.new_socket("Occlusion", in_out="INPUT", socket_type="NodeSocketFloat")
    gn = lnt.nodes.new("ShaderNodeGroup"); gn.node_tree = g
    lnt.links.new(sep.outputs["Red"], gn.inputs["Occlusion"])
except Exception as e:  # noqa: BLE001
    print("no occlusion socket", e)

# origin: the bottom of the bust, centred on the head
bpy.data.objects.remove(hi, do_unlink=True)
zmin = min(v.co.z for v in lo.data.vertices)
hx = [v.co for v in lo.data.vertices if v.co.z > chin_z]
cx = sum(v.x for v in hx) / len(hx); cy = sum(v.y for v in hx) / len(hx)
lo.data.transform(Matrix.Translation((-cx, -cy, -zmin)))
eye = eye_z - zmin
lo["eyeHeight"] = round(eye, 4)
lo["chinHeight"] = round(chin_z - zmin, 4)
lo["height"] = round(max(v.co.z for v in lo.data.vertices), 4)
print("HERO final tris", sum(len(p.vertices) - 2 for p in lo.data.polygons), "verts", len(lo.data.vertices),
      "height %.3f eye %.3f" % (lo["height"], eye), flush=True)
bpy.ops.object.select_all(action="DESELECT")
lo.select_set(True)
bpy.ops.export_scene.gltf(filepath=os.path.join(OUT, "bust.glb"), use_selection=True, export_extras=True,
                          export_image_format="AUTO", export_yup=True, export_apply=True)
print("HERO wrote", os.path.join(OUT, "bust.glb"), flush=True)
