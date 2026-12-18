"""Apply the muscle-attachment audit to manifest.json and write data/attachments.json.

    python3 tools/apply_audit.py                    # update manifest.json in place, write data/attachments.json
    python3 tools/apply_audit.py --check            # only verify (exit 1 if the files are not up to date)
    python3 tools/apply_audit.py --trim AUDIT.json  # rebuild tools/attachment_audit.json from the full audit file

Input: tools/attachment_audit.json, a trimmed copy of the audit (see CONTRACT.md):
  patches[<Z-Anatomy object name, e.g. "Deltoid muscle.er">] = {source, final, site, how}
  muscles[<source muscle name>] = {origin {A,B}, insertion {A,B}, missing, convention, hosts, atlas_text, arbiter, rename}

What it changes in manifest.json (same structures, same order, so zids and the GLBs stay valid):
  attachments: kind = the audit's final ruling (origin | insertion | other), n = "<muscle>: <kind>[ n]",
               of = the muscle's corrected name; src = the exported name when n changed.
  muscles:     n = corrected name for the 3 misnamed meshes (src = the source name);
               w = the whole muscle whose patches also belong to this part (e.g. Deltoid muscle).
Idempotent: names are always rebuilt from `src` (or `n` when there is none).

The displayed text is the audit's wording. Where it had to be shortened (auditor remarks, patch
names, the other side's patches), the shorter text is checked to be the original with words left out
(TRIMMED below), never new words.
"""
import json
import os
import re
import sys
from urllib.parse import urlparse

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
AUDIT = os.path.join(ROOT, "tools", "attachment_audit.json")
MANIFEST = os.path.join(ROOT, "manifest.json")
OUT = os.path.join(ROOT, "data", "attachments.json")

ATT_RE = re.compile(r"^(.*): (origin|insertion)(?: (\d+))?$")
KIND_WORD = {"origin": "origin", "insertion": "insertion", "other": "other attachment"}
# whole-muscle patches are not linked to these meshes even when the name/path rule matches (not parts of a muscle)
NOT_A_PART = re.compile(r"bursa|tendon sheath|tendinous arch", re.I)

# ---- display text: B's statements, shortened only where it holds auditor remarks ---------------------------
# key: source muscle name -> field -> text (must be the audit text with words left out)
TRIMMED = {
    "Ascending part of trapezius muscle": {   # mesh is really the descending part
        "origin": "Medial third of the superior nuchal line, external occipital protuberance, nuchal ligament, spinous process of C7"},
    "Descending part of trapezius muscle": {   # mesh is really the ascending part
        "origin": "Spinous processes of the lower thoracic vertebrae (about T4-T12) and supraspinous ligaments"},
    "Spinalis capitis muscle": {   # mesh is really semispinalis capitis (arbiter)
        "origin": "Tips of the transverse processes of C7 and T1-T6/T7 and the articular processes of C4-C6",
        "insertion": "Occipital bone between the superior and inferior nuchal lines"},
}
# where auditors A and B differ in substance: shown with a "sources differ" marker, listed for the owner
DIFFER = {
    "Levatores longi costarum": {"insertion": "A: ribs 10-12; B: about ribs 9/10-12."},
    "Longissimus thoracis muscle": {
        "origin": "A lists the lumbar transverse and accessory processes (and thoracolumbar fascia) as origin; "
                  "B lists the lumbar accessory/transverse processes as insertion.",
        "insertion": "Same disagreement as the origin (lumbar accessory/transverse processes: origin in A, insertion in B)."},
    "Spinalis capitis muscle": {
        "origin": "A describes spinalis capitis as named (spinous processes of C7 and T1-T2); B (and the arbiter, who "
                  "renamed the mesh) describe semispinalis capitis (transverse processes C7-T6/T7, articular processes C4-C6)."},
}
# "No 3D patch for: ..." (for) and a remark (note), trimmed from B's `missing` text. Muscles not listed use B's
# text with only "has no patch"-type phrases removed (see auto_missing); None = show nothing.
MISSING = {
    "(Abdominal part of pectoralis major muscle)": {"note": "The textbook origin (external oblique aponeurosis / rectus sheath) is not a bone, so the only patch is a proxy on the 7th costal cartilage."},
    "Diaphragm": {"for": "Insertion (central tendon) - it is not a bony site; the medial and lateral arcuate ligaments (lumbar part)",
                  "note": "The costal origin is shown only on cartilages 7-10 and ribs 11-12."},
    "Rectus abdominis muscle": {"for": "The Gray's / Moore's origin - pubic crest and pubic symphysis",
                                "note": "only the lowest tip of the linea-alba strip touches the symphysis"},
    "Scalenus medius muscle": {"for": "Origin slips from C2-C5 (only C6 and C7 are shown)"},
    "Spinalis capitis muscle": {"for": "Origin (as modelled: articular processes of C4-C7 and the C7/T1 transverse process)"},
    "Sternocostal head of pectoralis major muscle": {"note": "Costal cartilages 2-5 are only marginally touched by the sternal strip."},
    "Transversus thoracis muscle": {"for": "Insertion (lower borders and inner surfaces of costal cartilages 2-6)",
                                    "note": "The origin from the sternal ends of costal cartilages 4-7 is only marginally covered."},
    "Abductor digiti minimi of foot": {"for": "Origin on the calcaneal tuberosity"},
    "Abductor hallucis": {"for": "origin - medial process of the calcaneal tuberosity (medial to the flexor digitorum brevis origin), flexor retinaculum, plantar aponeurosis"},
    "Extensor digitorum brevis": {"for": "Origin on the calcaneus",
                                  "note": "The strict textbook insertion (lateral side of the long extensor tendons) is soft tissue and is represented only by the middle-phalanx patches."},
    "Extensor digitorum longus": {"for": "Central-slip insertions on the bases of the middle phalanges of toes 2-4"},
    "Extensor hallucis brevis": {"for": "Insertion on the dorsal base of the proximal phalanx of the great toe"},
    "Extensor hallucis longus": {"for": "principal insertion - dorsal base of the distal phalanx of the great toe"},
    "Fibularis longus muscle": {"for": "Insertion (lateral side of the base of the first metatarsal and of the medial cuneiform)"},
    "Flexor digitorum brevis": {"for": "Insertion on the middle phalanx of the 4th toe; the origin from the plantar aponeurosis",
                                "note": "the source has patches for toes 2, 3 and 5 only"},
    "Lateral head of flexor hallucis brevis": {"for": "The Gray's / Moore's origin - plantar surface of the cuboid (behind the fibularis longus groove) and the adjacent lateral cuneiform"},
    "Lateral head of gastrocnemius": {"for": "Insertion through the calcaneal tendon"},
    "Medial head of gastrocnemius": {"for": "Insertion through the calcaneal tendon"},
    "Long plantar ligament": {"for": "The main anterior attachment - the tuberosity / ridge of the cuboid; the occasional slip to the base of the fifth metatarsal"},
    "Medial head of flexor hallucis brevis": {"for": "Origin: the textbook sites - tibialis posterior tendon expansion, cuboid, lateral cuneiform"},
    "Oblique head of adductor hallucis": {"for": "The origins from the bases of the 2nd and 3rd metatarsals"},
    "Soleus muscle": {"for": "Insertion through the calcaneal tendon; the tendinous arch between tibia and fibula"},
    "Tibialis posterior muscle": {"for": "insertions: tuberosity of the navicular, medial cuneiform, the other cuneiforms, cuboid, bases of metatarsals 2-4, sustentaculum tali"},
    "Triceps surae muscle": {"note": "Origins are not listed under this name; they are shown under the two heads of gastrocnemius and under soleus."},
    "Abductor pollicis longus": {"for": "accessory insertion into trapezium",
                                 "note": "Origin from the posterior surface of the ulna is only marginally touched (1%)"},
    "Extensor carpi radialis brevis": {"for": "Origin (lateral epicondyle via common extensor tendon; radial collateral ligament)",
                                       "note": "lateral epicondyle shown only under 'Common extensor tendon'"},
    "Extensor carpi ulnaris": {"for": "Insertion on the base of the 5th metacarpal; humeral origin via common extensor tendon",
                               "note": "humeral origin only under 'Common extensor tendon'"},
    "Extensor digitorum": {"for": "Insertion on the dorsal bases of the distal phalanges (via lateral bands / terminal tendon) of fingers 2-5; origin (lateral epicondyle via common extensor tendon)",
                           "note": "origin only under 'Common extensor tendon'"},
    "Flexor carpi ulnaris": {"for": "Hook of hamate and base of 5th metacarpal (via ligaments); humeral origin",
                             "note": "humeral origin (only under 'Common flexor tendon')"},
    "Flexor digitorum profundus": {"for": "Entire origin (anterior and medial surfaces of upper ulna and interosseous membrane)"},
    "Pronator quadratus": None,   # B: "No right-side patches exist in the source" - the viewer states sides from the models
    "Pronator teres": {"for": "Ulnar head origin (medial side of coronoid process of ulna)",
                       "note": "common flexor tendon part of humeral origin (under 'Common flexor tendon')"},
    "Ulnar head of flexor carpi ulnaris": {"for": "Medial margin of olecranon (not evidently covered)"},
    "Biceps brachii muscle": {"for": "bicipital aponeurosis (to the antebrachial fascia)",
                              "note": "The origins are under the head entries."},
    "Deltoid muscle": {"note": "The origins are under the three part entries."},
    "Triceps brachii muscle": {"note": "The origins are under the head entries."},
    # B: "No patches for the sternocostal origins" - true under this name only; the sternocostal head has its own
    # origin patches, and this text is also shown on the clavicular head (no text of its own)
    "Pectoralis major muscle": None,
    "Serratus anterior muscle": None,   # B's remark is about sides only
    "Short head of biceps brachii": None,   # same
    "Sternocleidomastoid muscle": {"note": "The lateral half of the superior nuchal line is only marginally covered (8% of the insertion patch is on the occipital bone)."},
    "Biceps femoris muscle": {"for": "Minor slip to the lateral condyle of the tibia",
                              "note": "origins are listed under the separate head entries."},
    "Iliopsoas muscle": {"for": "Psoas major origins from T12-L5 vertebral bodies, discs and transverse processes",
                         "note": "iliac fossa origin is under Iliacus"},
    "Inferior gemellus muscle": {"for": "Insertion on the medial surface of the greater trochanter",
                                 "note": "possibly represented by the generic 'Trochanteric insertion' patch"},
    "Superior gemellus muscle": {"for": "Insertion on the medial surface of the greater trochanter",
                                 "note": "possibly the generic 'Trochanteric insertion' patch"},
    "Obturator internus": {"for": "Insertion on the medial surface of the greater trochanter",
                           "note": "possibly the generic 'Trochanteric insertion' patch"},
    "Obturator externus": {"for": "Insertion into the trochanteric fossa",
                           "note": "possibly represented by the generic 'Trochanteric insertion' patch"},
    "Quadriceps femoris muscle": {"note": "Final insertion on tibial tuberosity is shown under Patellar ligament."},
    "Vastus intermedius muscle": {"for": "Insertion via quadriceps tendon", "note": "shown only under Quadriceps femoris muscle"},
    "Vastus lateralis muscle": {"for": "Insertion via quadriceps tendon", "note": "shown only under Quadriceps femoris muscle"},
    "Vastus medialis muscle": {"for": "Insertion via quadriceps tendon", "note": "shown only under Quadriceps femoris muscle"},
    "Lateral pterygoid muscle": {"for": "greater wing of sphenoid (infratemporal surface and crest), lateral surface of the lateral pterygoid plate, pterygoid fovea of the mandibular neck, TMJ articular disc and capsule",
                                 "note": "No patch at any real lateral pterygoid site"},
    "Medial pterygoid muscle": {"for": "Origin of the superficial head (maxillary tuberosity / pyramidal process of palatine)",
                                "note": "it appears to be represented by the two patches named 'Lateral pterygoid muscle'"},
    "Masseter": {"note": "Origin from the zygomatic process of the maxilla (anterior superficial part) is not clearly covered."},
    "Temporalis muscle": {"for": "Origin from the deep surface of the temporal fascia",
                          "note": "insertion extending down the anterior border of the ramus to the retromolar fossa may not be covered."},
    # insertion now shown through the whole-muscle patch linked to the part: nothing left to list
    "Acromial part of deltoid muscle": None, "Clavicular part of deltoid muscle": None,
    "Scapular spinal part of deltoid muscle": None, "Long head of biceps brachii": None,
    "Lateral head of triceps brachii": None, "Long head of triceps brachii": None,
    "Medial head of triceps brachii": {"for": "origin from the intermuscular septa"},
    "Iliacus muscle": None, "Long head of biceps femoris": None, "Short head of biceps femoris": None,
}
# the six convention-sensitive muscles: one line on the other convention + which one is shown (from the notes)
CONVENTION = {
    "Rectus abdominis muscle": ("A_note", "Some continental European texts (functional convention, thorax as moving end) describe the costal/xiphoid attachment as origin and pubis as insertion.",
                                "B_note", "the verdicts follow Gray's / Moore's."),
    "Longissimus thoracis muscle": ("B_note", "Fascicle-based convention (Macintosh & Bogduk 1987): the labels are the other way round.",
                                    "B_note", "Verdicts follow the classical Gray's/Moore's convention"),
    "Thyrohyoid muscle": ("A_note", "Moore's lists 'inferior attachment' (oblique line) and 'superior attachment' (hyoid); some texts reverse to origin hyoid.",
                          "A_note", "Verdict follows Gray's."),
    "Popliteus muscle": ("B_note", "Some teaching lists and much orthopaedic writing reverse it, calling the fleshy tibial attachment the origin and the femoral tendon the insertion",
                         "B_note", "Gray's, Moore's, Kenhub, TeachMeAnatomy and the shipped text - used for the verdicts."),
    "Anterior belly of digastric muscle": ("A_note", "Some texts treat the digastric as one muscle running from the mastoid notch (origin) to the digastric fossa (insertion).",
                                           "A_note", "Gray's, Moore's, Wikipedia and Kenhub make the digastric fossa the ORIGIN of the anterior belly."),
    "Frontalis muscle": ("B_note", "Some texts and anatomical studies reverse this: origin at the eyebrow/glabella skin, insertion into the galea.",
                         "B_note", "Verdict follows Moore's."),
}
# phrases removed from B's `missing` text when a muscle has no MISSING entry
NO_PATCH = [r" has no patch of its own", r" have no patch of its own", r" has no own patch", r" has no patch",
            r" have no patch", r" \(no patches\)", r" \(no patch\)", r"^No patches for the ", r"^No patch for the ",
            r"^No patches for ", r"^No patch for ", r" is not covered by a patch", r" are not separately marked",
            r" is not separately marked", r" is not shown", r" are not shown"]
PATCH_REF = re.compile(r"\.[oe]\d*[lr]?\b|'[^']*'|\"[^\"]*\"|\bunder this name\b|right-side|left-side|left side|right side|\b\d+%")


def words(t):
    return re.findall(r"\w+", t.lower())


def is_trimmed(short, full):
    """True if `short` is `full` with words left out (case and punctuation ignored)."""
    it = iter(words(full))
    return all(w in it for w in words(short))


def auto_missing(t):
    out = []
    for s in re.split(r"(?<=[.])\s+(?=[A-Z])", t.strip()):
        if not s or PATCH_REF.search(s):
            continue
        s = s.rstrip(".")
        for p in NO_PATCH:
            s = re.sub(p, "", s)
        out.append(s)
    return "; ".join(out)


# ---- trimming the full audit into tools/attachment_audit.json -------------------------------------------------
def trim(full):
    patches = {}
    for f in full["full"]:
        assert f["patch"] not in patches, f["patch"]
        patches[f["patch"]] = {k: f[k] for k in ("source", "final", "site", "how")}
    muscles = {}
    for name, m in full["muscles"].items():
        nm = m["name"]
        rename = None
        arb = nm.get("arb") or {}
        if arb.get("name_ok") == "no":
            rename = re.sub(r"\s*\(TA:.*\)$", "", arb["correct_name"]).strip()
        elif nm["A"] == "no" and nm["B"] == "no" and nm["A_correct"] == nm["B_correct"]:
            rename = nm["B_correct"]
        txt = " ".join([m["external"]["A"], m["external"]["B"]] + list(arb.get("sources", [])))
        hosts = sorted({urlparse(u).netloc.lower().removeprefix("www.")
                        for u in re.findall(r"https?://[^\s\"'<>)\]]+", txt)})
        muscles[name] = {
            "origin": m["origin"], "insertion": m["insertion"], "missing": m["missing"]["B"],
            "convention": m["convention"], "hosts": hosts,
            "atlas_text": bool(m["local"]["A"] or m["local"]["B"]),
            "arbiter": bool(arb), "rename": rename,
        }
        if rename:
            muscles[name]["rename_reason"] = arb.get("reason") or nm["B_issue"]
    return {
        "about": "Trimmed from the muscle-attachment audit (two independent AI auditors, A and B, plus an arbiter, "
                 "checked against the atlas text and cited references; not reviewed by an anatomist). "
                 "patches: per Z-Anatomy attachment object, the source label (from its letter) and the final ruling. "
                 "muscles: per source muscle name, each auditor's textbook origin/insertion, B's list of sites "
                 "without a 3D patch, the convention notes, the reference hosts and the corrected name if misnamed.",
        "patches": patches, "muscles": muscles,
    }


# ---- applying it -------------------------------------------------------------------------------------------
def check_curation(audit):
    M = audit["muscles"]
    for name, fields in TRIMMED.items():
        for f, t in fields.items():
            assert is_trimmed(t, M[name][f]["B"]), (name, f, t)
    for name, v in MISSING.items():
        assert name in M, name
        for t in (v or {}).values():
            assert is_trimmed(t, M[name]["missing"]), (name, t)
    for name, (k1, t1, k2, t2) in CONVENTION.items():
        c = M[name]["convention"]
        assert is_trimmed(t1, c[k1]) and is_trimmed(t2, c[k2]), name
    for name in DIFFER:
        assert name in M, name


def source_line(m):
    what = (["the atlas text"] if m["atlas_text"] else []) + m["hosts"]
    who = "two AI auditors" + (" and an arbiter" if m["arbiter"] else "")
    against = " against " + (", ".join(what[:-1]) + " and " + what[-1] if len(what) > 1 else what[0]) if what else ""
    return f"Checked by {who}{against}; not reviewed by an anatomist."


def muscle_text(name, m):
    t = TRIMMED.get(name, {})
    d = {"o": t.get("origin", m["origin"]["B"]).strip(), "i": t.get("insertion", m["insertion"]["B"]).strip()}
    for f, k in (("origin", "od"), ("insertion", "id")):
        if f in DIFFER.get(name, {}):
            d[k] = 1
    if name in MISSING:
        miss = MISSING[name] or {}
    else:
        miss = {"for": auto_missing(m["missing"])} if m["missing"].strip() else {}
    if miss.get("for"):
        d["miss"] = miss["for"]
    if miss.get("note"):
        d["mnote"] = miss["note"]
    if name in CONVENTION:
        _, alt, _, used = CONVENTION[name]
        d["conv"] = f"{alt.rstrip('.')}. {used[0].upper() + used[1:].rstrip('.')}."
    d["by"] = source_line(m)
    return d


def apply(structures, audit):
    """Update the structures in place. Returns (display data, report)."""
    check_curation(audit)
    P, M = audit["patches"], audit["muscles"]
    renames = {k: v["rename"] for k, v in M.items() if v["rename"]}
    assert len(set(renames.values())) == len(renames)
    report = {"renamed": renames, "side_mismatch": [], "links": {}, "not_linked": [], "excluded": []}

    # 1. muscles: rename (from the source name, all renames in one step: two of them swap names)
    for s in structures:
        if s["s"] != "muscles":
            continue
        src = s.get("src", s["n"])
        s.pop("src", None)
        s.pop("w", None)
        s["n"] = renames.get(src, src)
        if s["n"] != src:
            s["src"] = src

    # 2. attachments: map each structure to its audit patch
    atts = []
    for z, s in enumerate(structures):
        if s["s"] != "attachments":
            continue
        src = s.get("src", s["n"])
        m = ATT_RE.match(src)
        assert m, src
        of_src, kind_src, num = m.group(1), m.group(2), m.group(3) or ""
        base = f"{of_src}.{'o' if kind_src == 'origin' else 'e'}{num}"
        key = base + s["side"].lower()
        if key not in P:   # the audit's copy names a few patches with the other side letter (see report)
            other = [k for k in (base + "l", base + "r") if k in P]
            assert len(other) == 1, (z, key)
            report["side_mismatch"].append((key, other[0]))
            key = other[0]
        p = P[key]
        assert p["source"] == kind_src, (key, p["source"], kind_src)
        atts.append((z, s, src, of_src, base, key, p))
    assert len({a[5] for a in atts}) == len(P) == len(atts), "every audit patch exactly once"

    # 3. names: unchanged kind keeps its exported name; relabelled ones take the first free "<muscle>: <kind>[ n]"
    #    (decided per patch base, so left and right get the same name)
    by_of = {}
    for a in atts:
        by_of.setdefault(a[3], {})[a[4]] = a
    newname = {}
    for of_src, bases in by_of.items():
        of = renames.get(of_src, of_src)
        same = [b for b in sorted(bases) if bases[b][6]["final"] == bases[b][6]["source"]]
        for b in same:
            newname[b] = of + bases[b][2][len(of_src):]
        used = {newname[b] for b in same}
        for b in sorted(bases):
            if b in newname:
                continue
            i = 0
            while (n := f"{of}: {KIND_WORD[bases[b][6]['final']]}" + (f" {i}" if i else "")) in used:
                i += 1
            used.add(n)
            newname[b] = n
    patches_out = {}
    for z, s, src, of_src, base, key, p in atts:
        s.pop("src", None)
        s["n"], s["kind"], s["of"] = newname[base], p["final"], renames.get(of_src, of_src)
        if s["n"] != src:
            s["src"] = src
        rec = {"site": p["site"]}
        if p["how"] == "arbiter":
            rec["arb"] = 1
        patches_out[f"{s['n']}|{s['side']}"] = rec
    keys = [f"{s['n']}|{s['side']}" for _, s, *_ in atts]
    assert len(keys) == len(set(keys)), "attachment names must stay unique per side"

    # 4. whole muscle -> parts (data only: the part's path holds the whole name, or its name ends "of <whole>")
    mus = [s for s in structures if s["s"] == "muscles"]
    names = {s["n"] for s in mus}
    wholes = sorted({s["of"] for _, s, *_ in atts} - names)
    for w in wholes:
        base = w[:-len(" muscle")] if w.endswith(" muscle") else w
        parts = sorted({s["n"] for s in mus if w in s.get("path", []) or s["n"].lower().endswith(" of " + base.lower())})
        keep = [n for n in parts if not NOT_A_PART.search(n) and n not in renames.values()]
        for n in parts:
            if n not in keep:
                report["excluded"].append((w, n))
        if keep:
            report["links"][w] = keep
            for s in mus:
                if s["n"] in keep:
                    assert "w" not in s, (s["n"], w)
                    s["w"] = w
        else:
            report["not_linked"].append(w)

    # 5. text per muscle (by its corrected name)
    text = {}
    for name, m in M.items():
        d = muscle_text(name, m)
        new = renames.get(name, name)
        if new != name:
            d["src"] = name
        text[new] = d
    return {"muscles": text, "patches": patches_out, "links": report["links"]}, report


def data_json(data):
    return json.dumps(data, ensure_ascii=False, separators=(",", ":")) + "\n"


def write_data(data):
    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    with open(OUT, "w", encoding="utf-8") as f:
        f.write(data_json(data))


def dump(obj, path):
    with open(path, "w", encoding="utf-8") as f:
        json.dump(obj, f, ensure_ascii=False, indent=1)
        f.write("\n")


def main(argv):
    if argv[:1] == ["--trim"]:
        dump(trim(json.load(open(argv[1], encoding="utf-8"))), AUDIT)
        print("wrote", AUDIT)
        return 0
    audit = json.load(open(AUDIT, encoding="utf-8"))
    manifest = json.load(open(MANIFEST, encoding="utf-8"))
    before = json.dumps(manifest, ensure_ascii=False, separators=(",", ":")) + "\n"
    n0 = len(manifest["structures"])
    data, report = apply(manifest["structures"], audit)
    assert len(manifest["structures"]) == n0
    after = json.dumps(manifest, ensure_ascii=False, separators=(",", ":")) + "\n"
    out = data_json(data)
    if argv[:1] == ["--check"]:
        ok = after == open(MANIFEST, encoding="utf-8").read() and os.path.exists(OUT) and out == open(OUT, encoding="utf-8").read()
        print("up to date" if ok else "NOT up to date")
        return 0 if ok else 1
    if after != before:
        with open(MANIFEST, "w", encoding="utf-8") as f:
            f.write(after)
    write_data(data)
    kinds = {}
    for s in manifest["structures"]:
        if s["s"] == "attachments":
            kinds[s["kind"]] = kinds.get(s["kind"], 0) + 1
    print(f"[audit] {sum(1 for s in manifest['structures'] if s['s'] == 'attachments')} patches {kinds}; "
          f"{len(data['muscles'])} muscles with text; renamed {report['renamed']}")
    print(f"[audit] links {report['links']}")
    print(f"[audit] not linked {report['not_linked']}; excluded {report['excluded']}")
    print(f"[audit] side letter differs from the model in {len(report['side_mismatch'])} patches")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
