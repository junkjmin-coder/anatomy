"""Add each system's GLB size ("bytes") to manifest.json without re-exporting (tools/export.py now emits it).
Run from anywhere: python3 tools/add_bytes.py   (idempotent; models/ are only read)"""
import json, os
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
with open(os.path.join(ROOT, "manifest.json"), encoding="utf-8") as f:
    m = json.load(f)
for s in m["systems"]:
    s["bytes"] = os.path.getsize(os.path.join(ROOT, s["file"]))
with open(os.path.join(ROOT, "manifest.json"), "w", encoding="utf-8") as f:
    json.dump(m, f, ensure_ascii=False, separators=(",", ":"))
    f.write("\n")
