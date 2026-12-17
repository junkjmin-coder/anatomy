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

- No phrenic nerve mesh; cranial dura/arachnoid have no geometry; no single "Spinal cord" mesh
  (white matter + horns instead).
- "Lateral temporomandibular ligament" L/R labels are swapped in the source.
- Names in parentheses, e.g. "(Adductor minimus)", are anatomical variants.
