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
- **Slice** (toolbar): axial / coronal / sagittal clipping plane with a position slider and Flip.
- **Ghost opacity**: a slider appears under a system set to Ghost.
- **Scenes** (toolbar): save / restore systems, hidden structures, isolation, slice and camera. Also lists your
  notes and has **Export / Import** (one JSON file) to move notes, scenes and quiz stats between devices.
- **My notes** in the info card, saved on the device. Notes, scenes and stats are keyed by
  `system|name|side`, not by zid, so they survive model re-exports.
- **Origins & insertions**: a muscle's info card lists its attachments; "Attachments" shows them on the bones.
- **Description** (Wikipedia text via Z-Anatomy) in the info card, and "Search in descriptions" under the search box.
- **Install on iPhone / iPad**: open the site in Safari → Share → Add to Home Screen. After one online visit it
  also works offline (service worker, network-first, so updates are picked up whenever online).
  Needs https (e.g. GitHub Pages) or localhost.

`__atlas.focus(zid)` waits for the structure's system to load (it used to do nothing for a system still loading).
Without `fit = true` it only re-centres and keeps the zoom.

## Rebuild the models (optional)

    pip install bpy
    # get Startup.blend from Z-Anatomy.zip in https://github.com/Z-Anatomy/Models-of-human-anatomy
    python3 tools/export.py path/to/Startup.blend

Data format: see CONTRACT.md.

## Credits / licence

- 3D models: [Z-Anatomy](https://www.z-anatomy.com/) — CC BY-SA 4.0, derived from
  BodyParts3D, © The Database Center for Life Science, CC BY 4.0.
  The files in `models/` are decimated derivatives and stay under CC BY-SA 4.0.
- three.js (MIT) in `vendor/`.

## Known gaps (from the source data)

- Phrenic nerve: not in Z-Anatomy or BodyParts3D. `tools/export.py` builds an **approximate** one
  from landmarks; the viewer marks it with a warning.
- Cranial dura/arachnoid have no geometry (only falx, tentorium and spinal dura exist).
- No single "Spinal cord" mesh; it is "White matter of spinal cord" + anterior/posterior horns.
- Names in parentheses, e.g. "(Adductor minimus)", are anatomical variants.
