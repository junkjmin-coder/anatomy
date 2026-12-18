"""Re-key text/<system>.json after tools/apply_audit.py renamed misnamed meshes, without re-running export_text.py.

    python3 tools/rekey_text.py [--blend-texts texts.json]

Descriptions are keyed by structure name (attachments: by their muscle's name). For every rename in
tools/attachment_audit.json the entry moves from the source name to the corrected name; all renames are
applied in one step, because two of them swap names (ascending <-> descending part of trapezius).
The text itself is the source's: if --blend-texts is given (a JSON dump {text name: text} of Startup.blend's
bpy.data.texts, cleaned like export_text.clean) and it has an entry under the corrected name, that entry is
used, because the old entry describes the muscle the mesh was wrongly named after (spinalis capitis).
A later run of export_text.py gives the same result (it looks texts up by the manifest's names).
"""
import json
import os
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def main(argv):
    blend = {}
    if argv[:1] == ["--blend-texts"]:
        blend = json.load(open(argv[1], encoding="utf-8"))
    audit = json.load(open(os.path.join(ROOT, "tools", "attachment_audit.json"), encoding="utf-8"))
    renames = {old: m["rename"] for old, m in audit["muscles"].items() if m["rename"]}
    manifest = json.load(open(os.path.join(ROOT, "manifest.json"), encoding="utf-8"))
    for sysdef in manifest["systems"]:
        path = os.path.join(ROOT, "text", sysdef["id"] + ".json")
        d = json.load(open(path, encoding="utf-8"))
        names = {st.get("of") or st["n"] for st in manifest["structures"] if st["s"] == sysdef["id"]}
        # a file is re-keyed once: before, it holds a source name the manifest no longer has (spinalis capitis);
        # the trapezius names exist before and after (they swap), so they cannot tell
        if not any(old in d and old not in names for old in renames):
            continue
        hit = {old: new for old, new in renames.items() if old in d}
        moved = {new: d[old] for old, new in hit.items()}
        for old in hit:
            del d[old]
        for new, text in moved.items():
            body = blend.get(new, "")
            d[new] = body if len(body) > len(new) + 20 else text   # same stub rule as export_text.py
            print(f"[rekey] {sysdef['id']}: {[o for o, n in hit.items() if n == new][0]} -> {new}"
                  + (" (source text for the new name)" if d[new] is body else ""))
        assert set(d) <= names, set(d) - names
        with open(path, "w", encoding="utf-8") as f:
            json.dump(d, f, ensure_ascii=False, sort_keys=True, separators=(",", ":"))


if __name__ == "__main__":
    main(sys.argv[1:])
