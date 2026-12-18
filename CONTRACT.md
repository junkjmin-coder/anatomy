# Data contract between tools/export.py and the viewer

`manifest.json` (repo root):

```json
{
  "systems": [
    {"id": "skeleton", "name": "Bones", "file": "models/skeleton.glb",
     "color": "#e6dcc3", "default": true, "count": 277, "bytes": 1222596}
  ],
  "structures": [
    {"s": "skeleton", "n": "Femur", "side": "R",
     "path": ["Skeletal system", "Appendicular skeleton", "Bones of lower limb"]}
  ]
}
```

- `structures` is an array; the index of an entry is its **zid**.
- Every mesh node in a GLB carries glTF extras `{"zid": <int>}` (three.js: `object.userData.zid`).
  Node names are NOT reliable (three.js sanitizes them); always use zid.
- `n` = display name without the side suffix; `side` = "L" | "R" | "" .
- `path` = ancestor group names, root first, without the `.g` suffix.
- `bytes` (optional) = size of the GLB file; the systems panel shows it as the download size until the
  system is loaded. `tools/export.py` writes it; `python3 tools/add_bytes.py` adds/refreshes it in an existing
  manifest.json without re-exporting (run it after replacing a GLB). Missing = no size shown.
- System ids, in this order: skeleton, joints, muscles, arteries, veins, heart, lymph,
  cns (brain + spinal cord + meninges), nerves (peripheral + autonomic), sense (eye, ear ...), organs.
  `default: true` only for skeleton, nerves (Brain & spinal cord is Off by default: it sits inside the skull).
- GLBs are Draco-compressed, Y-up (glTF standard), units = metres, body ~1.7 m tall, feet near y=0.
- Mesh vertex colours are not used; the viewer colours by system `color` unless a node has
  extras `{"c": "#rrggbb"}`.
