#!/usr/bin/env python3
"""Export the Z-Anatomy Startup.blend into per-system Draco GLBs + manifest.json.

Usage:  python3 tools/export.py <path-to-Startup.blend>

Requires the `bpy` module (pip install bpy). Writes, relative to the repo root:
    models/<system>.glb   one file per system id (see CONTRACT.md)
    manifest.json         systems + structures; structure index == zid

Source: Z-Anatomy (https://www.z-anatomy.com), CC BY-SA 4.0.
"""
import json
import math
import os
import re
import shutil
import struct
import subprocess
import sys
import time

import bpy
import mathutils
import mathutils.bvhtree

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import apply_audit  # noqa: E402  (tools/apply_audit.py)

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
MODELS = os.path.join(ROOT, "models")

# --------------------------------------------------------------------------- config
# id, display name, colour, default-visible, triangle budget
SYSTEMS = [
    ("skeleton", "Bones",                "#e6dcc3", True,  330_000),
    ("joints",   "Joints & ligaments",   "#cfe0d6", False, 70_000),
    ("muscles",  "Muscles",              "#a8463c", False, 380_000),
    ("arteries", "Arteries",             "#c8302c", False, 110_000),
    ("veins",    "Veins",                "#3556b8", False, 80_000),
    ("heart",    "Heart",                "#b5413b", False, 40_000),
    ("lymph",    "Lymphoid organs",      "#5ba85b", False, 40_000),
    ("cns",      "Brain & spinal cord",  "#d9b8b2", False, 280_000),
    ("nerves",   "Nerves",               "#f2cf2a", True,  80_000),
    ("sense",    "Sense organs",         "#c9a27e", False, 40_000),
    ("organs",   "Organs",               "#d4876a", False, 90_000),
    ("attachments", "Muscle origins & insertions", "#d94a4a", False, 60_000),
]
SYS_IDS = [s[0] for s in SYSTEMS]

COLLECTIONS = {
    "1: Skeletal system": "skeleton",
    "3: Joints": "joints",
    "4: Muscular system": "muscles",
    "5: Cardiovascular system": None,          # split by hierarchy
    "6: Lymphoid organs": "lymph",
    "7: Nervous system & Sense organs": None,  # split by hierarchy
    "8: Visceral systems": "organs",
    "2: Muscular insertions": "attachments",
}

# Objects under these groups get a higher share of the triangle budget.
IMPORTANT_GROUPS = {"Cranium.g": 1.6, "Auditory ossicles.g": 2.0, "Central nervous system.g": 1.0}

# Deep-fascia sleeves that wrap whole limbs/trunk like a body suit and would hide every
# muscle in the muscles layer. Retinacula, aponeuroses and septa are kept.
EXCLUDE = {
    "Antebrachial fascia", "Brachial fascia", "Deltoid fascia", "Dorsal fascia of hand",
    "Crural fascia", "Fascia lata", "Popliteal fascia", "Pectoral fascia",
    "Investing abdominal fascia", "Superficial investing cervical fascia",
    "Masseteric fascia", "Superficial layer of temporal fascia",
}

MIN_TRIS = 150        # never decimate an object below this
SMALL_TRIS = 400      # objects at or below this are left untouched
# per-node colour overrides, keyed by (system or "*", material name)
MAT_COLOURS = {
    ("*", "Cartilage"): "#a9c9d6",
    ("*", "Teeth"): "#f6f2e6",
    ("*", "Ligament"): "#dce8e2",
    ("*", "Articular capsule"): "#b1a5d6",
    ("*", "Fat"): "#e8c55c",
    ("*", "Bursa"): "#78b8cc",
    ("*", "Fascia"): "#c8d8e0",
    ("*", "Tendon"): "#eee0d2",
    ("arteries", "Pulmonary artery"): "#6d5cc8",
    ("veins", "Pulmonary vein"): "#c84b6e",
    ("heart", "Artery"): "#c8302c",
    ("heart", "Vein"): "#3556b8",
    ("heart", "Cartilage"): "#ecdccb",   # valve leaflets
    ("heart", "Ligament"): "#ecdccb",
    ("cns", "White matter"): "#efe9e2",
    ("cns", "Brain-Inner"): "#efe9e2",
    ("cns", "Nucleus"): "#9c6a5c",
    ("cns", "Nucleus (efferent fibers)"): "#a35a4e",
    ("cns", "Nucleus (afferent fibers)"): "#6f87a3",
    ("cns", "Cerebellum"): "#c99288",
    ("cns", "LCR"): "#7cc8d8",
    ("cns", "Artery"): "#c8302c",
    ("sense", "Artery"): "#c8302c",
    ("sense", "Cornea"): "#bfd8e6",
    ("sense", "Iris"): "#6b4a2e",
    ("sense", "Mucosa"): "#c86a72",
    ("organs", "Gland"): "#d98f52",
    ("organs", "Gallbladder"): "#5a8f3c",
    ("organs", "Mucosa"): "#c8606c",
    ("organs", "Intestine"): "#d27a72",
    ("organs", "Lung-base"): "#e6a6a0",
    ("organs", "Ductus"): "#d8c79a",
}
GANGLION_COLOUR = "#d4a017"

# Body regions, from the "Main divisions" collections each object is linked to in the source.
REGIONS = {"Head": "Head", "Neck": "Neck", "Thorax": "Thorax", "Abdomen": "Abdomen",
           "Pelvis": "Pelvis", "Back": "Back", "Trunk": "Trunk",
           "Left upper limb": "Upper limb", "Right upper limb": "Upper limb",
           "Left lower limb": "Lower limb", "Right lower limb": "Lower limb"}
REGION_ORDER = ["Head", "Neck", "Trunk", "Thorax", "Abdomen", "Pelvis", "Back", "Upper limb", "Lower limb"]


def regions_of(o):
    found = {REGIONS[c.name] for c in o.users_collection if c.name in REGIONS}
    return [r for r in REGION_ORDER if r in found]


SUFFIX_RE = re.compile(r"\.([a-z])$")
SKIP_SUFFIXES = {"g", "j", "t", "i", "s"}
# muscle attachment areas: "<muscle>.o2r" = origin no. 2, right; ".el" = insertion ("end"), left
ATTACH_RE = re.compile(r"\.([oe])(\d*)([lr])$")
ATTACH_COLOUR = {"origin": "#d94a4a", "insertion": "#3b7dd8", "other": "#9a9a9a"}   # same as the viewer


def log(*a):
    print("[export]", *a, flush=True)


def suffix(name):
    m = SUFFIX_RE.search(name)
    return m.group(1) if m else ""


def strip(name):
    return SUFFIX_RE.sub("", name).strip()


def ancestors(o):
    chain = []
    p = o.parent
    while p is not None:
        chain.append(p.name)
        p = p.parent
    return chain[::-1]  # root first


def system_for(coll, chain):
    sid = COLLECTIONS[coll]
    if sid:
        return sid
    s = set(chain)
    if coll.startswith("5:"):
        if s & {"Heart.g", "Arteries of heart.g", "Cardiac veins.g"}:
            return "heart"
        if "Arterial system.g" in s:
            return "arteries"
        if "Venous system.g" in s:
            return "veins"
    else:
        if "Central nervous system.g" in s:
            return "cns"
        if "Peripheral nervous system.g" in s:
            return "nerves"
        if "Sense organs.g" in s:
            return "sense"
    raise RuntimeError(f"cannot classify {chain} in {coll}")


def colour_for(sid, o):
    if sid == "nerves" and "ganglion" in o.name.lower():
        return GANGLION_COLOUR
    mat = o.data.materials[0] if len(o.data.materials) and o.data.materials[0] else None
    if mat is None:
        return None
    return MAT_COLOURS.get((sid, mat.name)) or MAT_COLOURS.get(("*", mat.name))


def tune_curve(o):
    """Low-poly tubes: 6 sides for thin vessels/nerves, more for big trunks."""
    d = o.data
    if d.bevel_depth <= 0 and d.bevel_object is None:
        return
    rmax = d.bevel_depth * max(
        [p.radius for s in d.splines for p in s.bezier_points] +
        [p.radius for s in d.splines for p in s.points] + [1.0])
    if rmax >= 0.004:
        d.bevel_resolution, d.resolution_u = 3, 2      # 10 sides
    elif rmax >= 0.0015:
        d.bevel_resolution, d.resolution_u = 2, 1      # 8 sides
    else:
        d.bevel_resolution, d.resolution_u = 1, 1      # 6 sides, 1 ring per control point
    d.render_resolution_u = 0


def tri_count(me):
    me.calc_loop_triangles()
    return len(me.loop_triangles)


def clean_mesh(me, mw):
    me.transform(mw)
    if mw.determinant() < 0:
        me.flip_normals()
    while me.uv_layers:
        me.uv_layers.remove(me.uv_layers[0])
    while me.color_attributes:
        me.color_attributes.remove(me.color_attributes[0])
    for an in ("sharp_face", "sharp_edge", "custom_normal", "material_index"):
        a = me.attributes.get(an)
        if a is not None:
            me.attributes.remove(a)
    me.materials.clear()
    me.validate(clean_customdata=False)


def solve_ratio(items, budget):
    """items: (tris, weight, decimatable). Find r so the total fits the budget."""
    def total(r):
        t = 0
        for n, w, dec in items:
            if not dec or n <= SMALL_TRIS:
                t += n
            else:
                t += max(min(n, MIN_TRIS), min(n, n * r * w))
        return t
    if total(1.0) <= budget:
        return 1.0
    lo, hi = 0.0, 1.0
    for _ in range(50):
        mid = (lo + hi) / 2
        if total(mid) > budget:
            hi = mid
        else:
            lo = mid
    return lo


# --------------------------------------------------------------------------- gap filling
PHRENIC_NOTE = ("Approximate course, placed by script from landmarks (anterior surface of scalenus "
                "anterior, then the lateral border of the great vessels and heart, down to the "
                "diaphragm). Not in the Z-Anatomy source.")


def add_phrenic(coll):
    """Z-Anatomy has no phrenic nerve. Build one per side as a bevelled curve from landmarks.
    Blender coords: +X = patient's left, -Y = anterior, Z up."""
    dg = bpy.context.evaluated_depsgraph_get()

    def verts(name):
        eo = bpy.data.objects[name].evaluated_get(dg)
        return [eo.matrix_world @ v.co for v in eo.to_mesh().vertices]

    def bvh(name):
        vs = verts(name)
        eo = bpy.data.objects[name].evaluated_get(dg)
        polys = [tuple(p.vertices) for p in eo.to_mesh().polygons]
        return mathutils.bvhtree.BVHTree.FromPolygons(vs, polys)

    dia = bvh("Diaphragm")
    template = bpy.data.objects["Accessory nerve (XI).r"].data
    parent = bpy.data.objects["Cervical plexus.g"]
    for side, sx, med in (("l", 1, ["Aortic arch", "Pulmonary trunk", "Left atrium", "Left ventricle"]),
                          ("r", -1, ["Right brachiocephalic vein", "Superior vena cava", "Right atrium"])):
        pts = [mathutils.Vector((sx * 0.029, 0.012, 1.498))]          # C4 root at the transverse process
        # neck: obliquely across the front of scalenus anterior, lateral border -> medial border
        sc_name = f"Scalenus anterior muscle.{side}"
        sc, scv = bvh(sc_name), verts(sc_name)
        for i, z in enumerate((1.482, 1.465, 1.448, 1.432, 1.418)):
            slab = [abs(v.x) for v in scv if abs(v.z - z) < 0.006]
            t = 0.25 + 0.5 * i / 4
            x = sx * (max(slab) - t * (max(slab) - min(slab)))
            hit = sc.ray_cast(mathutils.Vector((x, -0.2, z)), mathutils.Vector((0, 1, 0)))[0]
            if hit:
                pts.append(hit + mathutils.Vector((0, -0.0015, 0)))
        # thorax: lateral-most surface of the mediastinal structures, anterior to the lung root
        mv = [v for n in med for v in verts(n) if v.y < 0.0]
        raw = []
        z = 1.395
        while z > 1.15:
            slab = [v for v in mv if abs(v.z - z) < 0.005]
            if slab:
                ext = max(sx * v.x for v in slab)
                near = [v for v in slab if ext - sx * v.x < 0.004]
                p = mathutils.Vector((sx * (ext + 0.002), sum(v.y for v in near) / len(near), z))
                d = dia.ray_cast(mathutils.Vector((p.x, p.y, 2.0)), mathutils.Vector((0, 0, -1)))[0]
                if d and d.z > z - 0.004:                               # reached the diaphragm
                    raw.append(d)
                    break
                raw.append(p)
            z -= 0.008
        for i, p in enumerate(raw):                                     # 3-point smoothing
            a, b = raw[max(i - 1, 0)], raw[min(i + 1, len(raw) - 1)]
            pts.append(p if i in (0, len(raw) - 1) else (a + p * 2 + b) / 4)

        cu = bpy.data.curves.new(f"Phrenic nerve.{side}", "CURVE")
        cu.dimensions, cu.bevel_depth, cu.bevel_mode = "3D", template.bevel_depth, "ROUND"
        cu.materials.append(template.materials[0])
        sp = cu.splines.new("BEZIER")
        sp.bezier_points.add(len(pts) - 1)
        for bp, p in zip(sp.bezier_points, pts):
            bp.co, bp.radius = p, 1.8                                   # ~0.9 mm tube radius
            bp.handle_left_type = bp.handle_right_type = "AUTO"
        o = bpy.data.objects.new(f"Phrenic nerve.{side}", cu)
        coll.objects.link(o)
        o.parent = parent
        o.matrix_parent_inverse = parent.matrix_world.inverted()
        o["note"] = PHRENIC_NOTE
        for region in ("Neck", "Trunk"):
            bpy.data.collections[region].objects.link(o)
    bpy.context.view_layer.update()



# --------------------------------------------------------------------------- Draco
DRACO_POS_BITS = 14
DRACO_NORMAL_BITS = 8
GLTF_TRANSFORM = "@gltf-transform/cli@4.5.1"


def blender_has_draco():
    """pip `bpy` wheels ship libdraco but not Blender's bf_intern_draco_bridge."""
    from io_scene_gltf2.io.com.library import dll_path
    p = dll_path("bf_intern_draco_bridge", "Draco")
    return p is not None and p.exists()


def draco_external(src, dst):
    """Fallback: Draco-compress with glTF-Transform (node/npx, pinned version)."""
    npx = shutil.which("npx")
    if not npx:
        sys.exit("No Draco encoder: install Blender's bpy with Draco, or Node.js (npx) for glTF-Transform")
    subprocess.run([npx, "--yes", GLTF_TRANSFORM, "draco", src, dst,
                    "--method", "edgebreaker", "--encode-speed", "0", "--decode-speed", "5",
                    "--quantize-position", str(DRACO_POS_BITS),
                    "--quantize-normal", str(DRACO_NORMAL_BITS)],
                   check=True, stdout=subprocess.DEVNULL)


# --------------------------------------------------------------------------- GLB parsing
def read_glb_json(path):
    with open(path, "rb") as f:
        data = f.read()
    magic, _ver, _len = struct.unpack_from("<III", data, 0)
    assert magic == 0x46546C67, f"{path}: not a GLB"
    clen, ctype = struct.unpack_from("<II", data, 12)
    assert ctype == 0x4E4F534A, f"{path}: first chunk not JSON"
    return json.loads(data[20:20 + clen].decode("utf-8"))


def glb_stats(path):
    """Return ({zid: node extras}, triangle count, y-range) of a GLB."""
    g = read_glb_json(path)
    zids = {}
    tris = 0
    ymin, ymax = math.inf, -math.inf
    for node in g.get("nodes", []):
        if "mesh" not in node:
            continue
        ex = node.get("extras", {})
        assert "zid" in ex, f"{path}: node {node.get('name')} has no zid"
        assert ex["zid"] not in zids, f"{path}: duplicate zid {ex['zid']}"
        zids[ex["zid"]] = ex
        for prim in g["meshes"][node["mesh"]]["primitives"]:
            assert "KHR_draco_mesh_compression" in prim.get("extensions", {}), f"{path}: not Draco"
            assert "NORMAL" in prim["attributes"], f"{path}: no normals"
            assert not any(k.startswith("TEXCOORD") for k in prim["attributes"]), f"{path}: has UVs"
            tris += g["accessors"][prim["indices"]]["count"] // 3
            acc = g["accessors"][prim["attributes"]["POSITION"]]
            ymin = min(ymin, acc["min"][1])
            ymax = max(ymax, acc["max"][1])
    return zids, tris, (ymin, ymax)


# --------------------------------------------------------------------------- main
def main(blend):
    t0 = time.time()
    bpy.ops.wm.open_mainfile(filepath=blend, load_ui=False, use_scripts=False)
    scene = bpy.context.scene
    top = {c.name: c for c in scene.collection.children}
    add_phrenic(top["7: Nervous system & Sense organs"])

    # 1. collect real structures ------------------------------------------------
    entries = []
    seen = set()
    for cname in COLLECTIONS:
        for o in top[cname].all_objects:
            if o.type not in ("MESH", "CURVE") or o.name in seen:
                continue
            if suffix(o.name) in SKIP_SUFFIXES:
                continue  # labels, leader lines, hook helpers (.i), synonym text (.s)
            seen.add(o.name)
            if strip(o.name) in EXCLUDE:
                continue
            chain = ancestors(o)
            sid = system_for(cname, chain)
            w = 1.0
            for g, gw in IMPORTANT_GROUPS.items():
                if g in chain:
                    w = max(w, gw)
            path = []
            for a in chain:
                s = strip(a)
                if s and (not path or path[-1] != s):
                    path.append(s)
            sfx = suffix(o.name)
            n = strip(o.name)
            if not n.strip("?"):  # name lost in the source file (shows as '????????')
                n = f"Unnamed branch of {path[-1]}"
            e = dict(obj=o, s=sid, n=n, side={"l": "L", "r": "R"}.get(sfx, ""),
                     path=path, w=w, curve=o.type == "CURVE",
                     c=colour_for(sid, o), note=o.get("note"),
                     # attachment areas carry no region of their own: use the bone they sit on
                     r=regions_of(o) or (regions_of(o.parent) if sid == "attachments" and o.parent else []))
            m = ATTACH_RE.search(o.name) if sid == "attachments" else None
            if m:  # path already ends with the bone it sits on (the object's parent)
                kind = "origin" if m.group(1) == "o" else "insertion"
                muscle = ATTACH_RE.sub("", o.name).strip()
                e.update(n=f"{muscle}: {kind}" + (f" {m.group(2)}" if m.group(2) else ""),
                         side=m.group(3).upper(), c=ATTACH_COLOUR[kind], kind=kind, of=muscle)
            entries.append(e)
    entries.sort(key=lambda e: (SYS_IDS.index(e["s"]), e["n"].lower(), e["side"], e["obj"].name))
    log(f"{len(entries)} candidate structures")

    # 2. evaluate (modifiers applied) into standalone meshes --------------------
    for e in entries:
        if e["curve"]:
            tune_curve(e["obj"])
    dg = bpy.context.evaluated_depsgraph_get()
    dg.update()
    work = bpy.data.collections.new("EXPORT_WORK")
    scene.collection.children.link(work)
    kept = []
    dropped = []
    for e in entries:
        o = e["obj"]
        eo = o.evaluated_get(dg)
        me = bpy.data.meshes.new_from_object(eo, preserve_all_data_layers=False, depsgraph=dg)
        if me is None or len(me.polygons) == 0:
            dropped.append(o.name)
            if me is not None:
                bpy.data.meshes.remove(me)
            continue
        clean_mesh(me, eo.matrix_world.copy())
        # the source mislabels a few sides (e.g. Lateral temporomandibular ligament); +X is left
        xs = [v.co.x for v in me.vertices]
        if (e["side"] == "L" and max(xs) < 0) or (e["side"] == "R" and min(xs) > 0):
            e["side"] = "R" if e["side"] == "L" else "L"
        e["raw"] = tri_count(me)
        e["mesh"] = me
        kept.append(e)
    log(f"evaluated {len(kept)} meshes, dropped {len(dropped)} empty: {dropped}")
    entries = kept

    # global offset so the lowest bone sits at height 0
    zmin = min(v.co.z for e in entries if e["s"] == "skeleton" for v in e["mesh"].vertices)
    for e in entries:
        e["mesh"].transform(mathutils.Matrix.Translation((0, 0, -zmin)))
    log(f"shifted by {-zmin:.4f} m so feet are at 0")

    # 3. decimate per system to budget ------------------------------------------
    ratios = {}
    for sid, _n, _c, _d, budget in SYSTEMS:
        items = [(e["raw"], e["w"], not e["curve"]) for e in entries if e["s"] == sid]
        ratios[sid] = solve_ratio(items, budget)
    dec_objs = []
    for e in entries:
        r = ratios[e["s"]]
        n = e["raw"]
        if e["curve"] or r >= 1.0 or n <= SMALL_TRIS:
            continue
        target = max(min(n, MIN_TRIS), min(n, n * r * e["w"]))
        ratio = target / n
        if ratio >= 0.98:
            continue
        ob = bpy.data.objects.new("dec", e["mesh"])
        work.objects.link(ob)
        m = ob.modifiers.new("dec", "DECIMATE")
        m.decimate_type = "COLLAPSE"
        m.ratio = ratio
        m.use_collapse_triangulate = True
        dec_objs.append((e, ob))
    dg = bpy.context.evaluated_depsgraph_get()
    dg.update()
    for e, ob in dec_objs:
        new = bpy.data.meshes.new_from_object(ob.evaluated_get(dg), preserve_all_data_layers=False, depsgraph=dg)
        old = e["mesh"]
        bpy.data.objects.remove(ob)
        bpy.data.meshes.remove(old)
        for an in ("sharp_face", "sharp_edge"):
            a = new.attributes.get(an)
            if a is not None:
                new.attributes.remove(a)
        new.validate(clean_customdata=False)
        e["mesh"] = new
    for e in entries:
        e["tris"] = tri_count(e["mesh"])
    log("decimation ratios: " + ", ".join(f"{k}={v:.3f}" for k, v in ratios.items()))

    # 4. build manifest + export objects -----------------------------------------
    structures = []
    export_cols = {}
    for sid in SYS_IDS:
        c = bpy.data.collections.new("EXPORT_" + sid)
        scene.collection.children.link(c)
        export_cols[sid] = c
    for zid, e in enumerate(entries):
        st = {"s": e["s"], "n": e["n"], "side": e["side"], "path": e["path"]}
        for k in ("note", "kind", "of", "r"):
            if e.get(k):
                st[k] = e[k]
        structures.append(st)
        label = e["n"] + (" " + e["side"] if e["side"] else "")
        e["mesh"].name = f"{label}#{zid}"
        ob = bpy.data.objects.new(f"{label}#{zid}", e["mesh"])
        ob["zid"] = zid
        e["ob"] = ob
        export_cols[e["s"]].objects.link(ob)
    # attachment audit (tools/apply_audit.py): relabel patches, rename misnamed muscles, link parts to their whole
    # muscle. After zid assignment, so the order (and every zid) is the same as without it; writes data/attachments.json.
    audit_data, _ = apply_audit.apply(structures, json.load(open(apply_audit.AUDIT, encoding="utf-8")))
    apply_audit.write_data(audit_data)
    for zid, e in enumerate(entries):
        if structures[zid].get("kind"):
            e["c"] = ATTACH_COLOUR[structures[zid]["kind"]]
        if e["c"]:
            e["ob"]["c"] = e["c"]

    os.makedirs(MODELS, exist_ok=True)
    native_draco = blender_has_draco()
    log("Draco via Blender exporter" if native_draco else
        f"Blender's Draco bridge is missing from this bpy build -> compressing with {GLTF_TRANSFORM}")
    systems = []
    for sid, name, colour, default, _b in SYSTEMS:
        out = os.path.join(MODELS, sid + ".glb")
        if os.path.exists(out):
            os.remove(out)
        raw = out if native_draco else os.path.join(MODELS, sid + ".raw.glb")
        bpy.ops.export_scene.gltf(
            filepath=raw, export_format="GLB", collection=export_cols[sid].name,
            use_active_collection=False, use_selection=False, use_visible=False,
            export_apply=False, export_yup=True,
            export_extras=True, export_materials="NONE", export_normals=True,
            export_texcoords=False, export_tangents=False, export_vertex_color="NONE",
            export_attributes=False, export_cameras=False, export_lights=False,
            export_animations=False, export_skins=False, export_morph=False,
            export_draco_mesh_compression_enable=native_draco,
            export_draco_mesh_compression_level=7,
            export_draco_position_quantization=DRACO_POS_BITS,
            export_draco_normal_quantization=DRACO_NORMAL_BITS,
        )
        if not native_draco:
            draco_external(raw, out)
            os.remove(raw)
        systems.append({"id": sid, "name": name, "file": f"models/{sid}.glb",
                        "color": colour, "default": default,
                        "count": sum(1 for s in structures if s["s"] == sid)})

    for s in systems:   # download size, shown in the systems panel until the system is loaded
        s["bytes"] = os.path.getsize(os.path.join(ROOT, s["file"]))
    manifest = {
        "source": "Z-Anatomy (https://www.z-anatomy.com), CC BY-SA 4.0; exported by tools/export.py",
        "systems": systems,
        "structures": structures,
    }
    with open(os.path.join(ROOT, "manifest.json"), "w", encoding="utf-8") as f:
        json.dump(manifest, f, ensure_ascii=False, separators=(",", ":"))
        f.write("\n")

    # 5. self-check ---------------------------------------------------------------
    found = {}
    log(f"{'system':<9} {'structs':>7} {'tris':>9} {'KB':>8}   y-range")
    tot_t = tot_b = 0
    for s in systems:
        path = os.path.join(ROOT, s["file"])
        assert os.path.isfile(path) and os.path.getsize(path) > 0, f"missing/empty {path}"
        zids, tris, (y0, y1) = glb_stats(path)
        assert zids, f"{path} has no nodes"
        for z, ex in zids.items():
            assert z not in found, f"zid {z} in {found[z]} and {s['id']}"
            found[z] = s["id"]
            assert structures[z]["s"] == s["id"], f"zid {z} in wrong file {s['id']}"
            assert ex.get("c") == entries[z]["c"], f"zid {z} colour extras mismatch"
        size = os.path.getsize(path)
        tot_t += tris
        tot_b += size
        log(f"{s['id']:<9} {len(zids):>7} {tris:>9} {size / 1024:>8.0f}   {y0:.3f}..{y1:.3f}")
    missing = set(range(len(structures))) - set(found)
    assert not missing, f"{len(missing)} manifest zids not in any GLB, e.g. {sorted(missing)[:10]}"
    log(f"{'TOTAL':<9} {len(found):>7} {tot_t:>9} {tot_b / 1024:>8.0f}")
    log(f"self-check OK in {time.time() - t0:.0f}s")


if __name__ == "__main__":
    if len(sys.argv) != 2:
        sys.exit(__doc__)
    main(os.path.abspath(sys.argv[1]))
