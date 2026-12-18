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
  extras `{"c": "#rrggbb"}`. Attachment patches are coloured by the manifest `kind` instead (origin #d94a4a,
  insertion #3b7dd8, other #9a9a9a): the `c` baked into the current GLBs is the source letter's, before the audit.

## Muscle attachments (origins / insertions)

Attachment structures (`s: "attachments"`, one per Z-Anatomy object `<muscle>.<o|e><n><l|r>`) carry:
- `kind` = "origin" | "insertion" | "other" — the audit's final ruling (not the source letter; 158 of 705 differ).
- `of` = the muscle's (corrected) name, `n` = `"<of>: <origin|insertion|other attachment>[ <n>]"`.
- `src` = the exported name, only where `n` changed (relabelled patch or renamed muscle).
Muscle structures may carry:
- `src` = the source name, where the audit corrected a misnamed mesh (Ascending <-> Descending part of
  trapezius, Spinalis capitis -> Semispinalis capitis). Descriptions (`text/*.json`) use the new name.
- `w` = a whole-muscle name whose patches belong to this part too (e.g. "Deltoid muscle" on its three parts).
  Set from data only: the part's `path` contains the whole name, or its name ends "of <whole minus ' muscle'>".
Order and length of `structures` never change (zids are baked into the GLBs).

`data/attachments.json` (written by `tools/apply_audit.py`, loaded by the viewer on the first muscle / patch selected):

```json
{"muscles": {"Deltoid muscle": {"o": "origin text", "i": "insertion text", "od": 1, "id": 1,
                                "miss": "sites without a 3D patch", "mnote": "remark", "conv": "convention note",
                                "src": "source name if renamed", "by": "source line"}},
 "patches": {"Deltoid muscle: insertion|R": {"site": "verified site", "arb": 1}},
 "links":   {"Deltoid muscle": ["Acromial part of deltoid muscle", "..."]}}
```
`od` / `id` = the two auditors differ on that field ("sources differ"); `arb` = ruled by the arbiter.
Inputs: `tools/attachment_audit.json` (trimmed audit) + the curation tables at the top of `tools/apply_audit.py`
(shortened texts are checked to be the audit text with words left out). `python3 tools/apply_audit.py --check`
verifies manifest.json and data/attachments.json are up to date; `tools/export.py` applies it on re-export.

Notes, quiz stats and scenes are keyed `system|name|side`; keys of renamed structures (manifest `src`) are moved to
the new name once per device and in imported files exported before (`keys` tag in the export, see store.js).
