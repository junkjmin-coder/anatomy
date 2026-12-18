# Anatomy atlas

Interactive 3D anatomy atlas (bones + nerves on at start; brain & spinal cord, muscles, vessels, organs as toggles).
Static site, no build step, works offline.

## Run

    python -m http.server 8000      # or: npx serve
    # open http://localhost:8000

Opening index.html directly (file://) does not work — browsers block module/GLB loading there.

## Features

- **Quiz** (toolbar): *Name it* (pick the name of the highlighted structure, 4 choices) or *Find it* (tap the named
  structure). The pool is the structures in systems set to On that are not hidden, so narrow it with Off / Hide /
  Isolate or by tapping a group in a structure's path (e.g. "Bones of cranium"). Right/wrong counts per structure are
  kept on the device; *Weak spots* asks only structures missed more often than answered right.
  - Every target is checked for visibility (rays from the camera to 16 points of the structure, up to 64 when the
    result is borderline). *Name it* uses a viewpoint where at least 35 % of it is exposed; if there is none, the systems lying in front of it are set to
    Ghost for that question (the target stays opaque) and restored on Next / End / Close. A system you switch yourself
    during the question keeps your choice; saved scenes store your modes, not the quiz's.
  - *Find it* frames the target's surroundings (not the target itself) and shows the system and region as a hint,
    e.g. "Nerves · Lower limb"; targets that cannot be seen and tapped from the front, back or sides without ghosting
    are skipped. *Show me* and wrong answers fly to the structure.
  - *Include advanced structures* (off by default) adds brain nuclei, sulci, deep white matter / ventricles and
    branches without a proper name. Source names that are raw codes (e.g. "Lat_Fis-post") are never quizzed, and
    the source's "*" marks are not shown in the quiz.
  *Choose topics* instead of *Current view*: pick systems and regions (Head, Neck, Trunk, Upper limb, Lower limb;
  none = all) and optionally a group (e.g. "Cranial nerves"); the live count shows the pool size. Starting turns the
  chosen systems On and undoes Hide / Isolate that would hide them. The last choice is remembered on the device.
- **Touch**: one finger rotates, two fingers pinch / pan; double-tap a structure to centre it, empty space to see
  everything. A drag always takes over from a running fly-to. While the camera moves, touch devices render at
  1 device px per CSS px (full resolution, max 2x, once it stops); the page itself never zooms or scrolls.
- **Labels** (toolbar, off by default, remembered on the device as `atlas.labels.v1`; Reset turns it off): names of
  the larger visible structures in systems set to On (at most 24 on a desktop, 14 on a phone, 12 below 360 px) in two
  side columns with leader lines to a point on each structure's visible surface. Ranked by visible area, closeness
  to the centre and system (one label per name first; raw source codes and "Unnamed" structures are skipped; a
  phone writes a trailing muscle / nerve / artery / vein as m. / n. / a. / v.). Tap or click a label to select its
  structure; a drag that starts on a label still rotates. Labels fade out while the camera moves, are laid out
  again 0.2 s after it stops, and are hidden while a quiz question is open. They never change the camera or modes.
- **Slice** (toolbar): axial / coronal / sagittal clipping plane with a position slider and Flip.
- **Ghost opacity**: a slider appears under a system set to Ghost.
- **Last view remembered**: systems (On / Ghost / Off, ghost opacity) and the camera are kept on the device
  (`atlas.view.v1`, not in Export). **Reset** (toolbar, always visible) goes back to the default view and systems;
  it does not touch notes, scenes or quiz stats.
- **Scenes** (toolbar): save / restore systems, hidden structures, isolation, slice and camera. Also lists your
  notes and has **Export / Import** (one JSON file) to move notes, scenes and quiz stats between devices.
- **My notes** in the info card, saved on the device. Notes, scenes and stats are keyed by
  `system|name|side`, not by zid, so they survive model re-exports.
- **Origins & insertions**: a muscle's info card gives its textbook origin and insertion, the sites that have no
  3D patch, and its 3D patches (red origin, blue insertion, grey "other attachment", each with its site);
  "Attachments" shows the patches on the bones. Parts of a muscle (e.g. the three deltoid parts) also show the
  whole muscle's patches (e.g. the common deltoid insertion). See *Attachment audit* below for how far to trust it.
- **Description** (Wikipedia text via Z-Anatomy) in the info card, and "Search in descriptions" under the search box.
- **Install on iPhone / iPad**: open the site in Safari → Share → Add to Home Screen. After one online visit it
  also works offline (service worker, network-first, so updates are picked up whenever online).
  Needs https (e.g. GitHub Pages) or localhost.

`__atlas.focus(zid)` waits for the structure's system to load (it used to do nothing for a system still loading).
Without `fit = true` it only re-centres and keeps the zoom.

## Build stamp / deploying

The footer shows `build <date> · <commit>` from `version.json`, so you can tell which build is live.
There is no build step (GitHub Pages serves the branch as-is), so stamp by hand before each push:

    tools/stamp.sh && git add version.json && git commit -m "Build stamp" && git push

`version.json` names the commit that was HEAD when you ran the script, i.e. the **parent** of the stamp commit
(a commit cannot contain its own hash). The stamp commit changes only `version.json`, so the code served is
exactly that named commit's. If you push without re-stamping, the footer shows the older stamp; if
`version.json` is missing, the footer shows only the credits.

## Rebuild the models (optional)

    pip install bpy
    # get Startup.blend from Z-Anatomy.zip in https://github.com/Z-Anatomy/Models-of-human-anatomy
    python3 tools/export.py path/to/Startup.blend

Data format: see CONTRACT.md. The export applies the attachment audit (`tools/apply_audit.py`) after assigning
zids. To re-apply it to an existing manifest.json without re-exporting: `python3 tools/apply_audit.py`; after a
rename, move the descriptions with `python3 tools/rekey_text.py --blend-texts <dump of Startup.blend's texts>`
(or re-run `tools/export_text.py`).

## Credits / licence

- 3D models: [Z-Anatomy](https://www.z-anatomy.com/) — CC BY-SA 4.0, derived from
  BodyParts3D, © The Database Center for Life Science, CC BY 4.0.
  The files in `models/` are decimated derivatives and stay under CC BY-SA 4.0.
- three.js (MIT) in `vendor/`.

## Attachment audit (what is verified, and how)

The origin/insertion labels in Z-Anatomy come from a letter in each object's name, and many were wrong. All 705
attachment patches and 167 muscle names were audited, and the result is applied to the data
(`tools/attachment_audit.json` -> `tools/apply_audit.py` -> `manifest.json`, `data/attachments.json`):

- **Method**: two independent AI auditors classified every patch (origin / insertion / neither) from its
  position on the bones and the muscle mesh, against the atlas's own description text and cited references
  (Gray's 1918 mirror, Wikipedia, Kenhub, TeachMeAnatomy, …); where they disagreed, a third AI arbiter decided
  (50 patches). The textbook origin / insertion text shown is auditor B's wording; where the two auditors
  differ in substance the card says "sources differ".
- **Result**: 547 patches were right, 124 swapped (relabelled), 34 lie on no attachment of their muscle
  ("other attachment", grey, with what they really lie on). Three meshes were misnamed and are renamed:
  "Ascending" and "Descending part of trapezius" were swapped, "Spinalis capitis" is semispinalis capitis;
  the card says what the source called them. Six muscles depend on the origin/insertion convention (rectus
  abdominis, longissimus thoracis, thyrohyoid, popliteus, anterior belly of digastric, frontalis): Gray's /
  Moore's is used and the card has a one-line note on the other convention.
- **Limits**: this is an AI audit, **not reviewed by an anatomist**. Site wording comes from the audit; sites with
  no 3D patch are listed as such, not drawn. Patch sides come from the models; some patches exist on one side only.
  Learn from your lecture notes / atlas first and use this as a check.

## Known gaps (from the source data)

- Phrenic nerve: not in Z-Anatomy or BodyParts3D. `tools/export.py` builds an **approximate** one
  from landmarks; the viewer marks it with a warning.
- Cranial dura/arachnoid have no geometry (only falx, tentorium and spinal dura exist).
- No single "Spinal cord" mesh; it is "White matter of spinal cord" + anterior/posterior horns.
- Names in parentheses, e.g. "(Adductor minimus)", are anatomical variants.
