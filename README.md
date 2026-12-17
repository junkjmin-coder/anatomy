# Anatomy atlas

Interactive 3D anatomy atlas (bones + nervous system first; muscles, vessels, organs as toggles).
Static site, no build step, works offline.

## Run

    python -m http.server 8000      # or: npx serve
    # open http://localhost:8000

Opening index.html directly (file://) does not work — browsers block module/GLB loading there.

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
