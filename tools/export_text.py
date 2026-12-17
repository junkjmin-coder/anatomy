"""Write text/<system>.json: structure name -> description, from the definitions stored in
Z-Anatomy's Startup.blend (Wikipedia-derived, CC BY-SA). Run after export.py:
    python3 tools/export_text.py path/to/Startup.blend
"""
import json
import os
import re
import sys

import bpy

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def clean(t):
    t = t.replace("\r", "")
    t = re.sub(r"[ \t]+\n", "\n", t)
    return re.sub(r"\n{3,}", "\n\n", t).strip()


def main(blend):
    bpy.ops.wm.open_mainfile(filepath=blend, load_ui=False, use_scripts=False)
    texts = {t.name: clean(t.as_string()) for t in bpy.data.texts}
    manifest = json.load(open(os.path.join(ROOT, "manifest.json")))
    out, missing = {}, {}
    for st in manifest["structures"]:
        name = st.get("of") or st["n"]          # an attachment shows its muscle's text
        body = texts.get(name, "")
        if len(body) > len(name) + 20:          # skip stubs that hold only the title
            out.setdefault(st["s"], {})[name] = body
        else:
            missing.setdefault(st["s"], set()).add(name)
    os.makedirs(os.path.join(ROOT, "text"), exist_ok=True)
    for s in manifest["systems"]:
        d = out.get(s["id"], {})
        path = os.path.join(ROOT, "text", s["id"] + ".json")
        json.dump(d, open(path, "w"), ensure_ascii=False, sort_keys=True, separators=(",", ":"))
        names = {st.get("of") or st["n"] for st in manifest["structures"] if st["s"] == s["id"]}
        assert set(d) <= names
        print(f"[text] {s['id']:<12} {len(d):>4}/{len(names):<4} names with text "
              f"{os.path.getsize(path) // 1024:>5} KB")
    return missing


if __name__ == "__main__":
    m = main(sys.argv[1])
    print("[text] examples without text:", {k: sorted(v)[:4] for k, v in m.items()})
