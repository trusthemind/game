# graphify
- **graphify** (`.claude/skills/graphify/SKILL.md`) - any input to knowledge graph. Trigger: `/graphify`
When the user types `/graphify`, use the installed graphify skill or instructions before doing anything else.

# Open work

Agreed next steps live in `docs/NEXT_STEPS.md`. Read it before starting; update it in the same commit when you
close or change an item.

# Working on 3D visuals (fitting gear, characters, models)

Visual work burned tokens fast and still fitted badly when it was done by eye: change a number, render a
full-size screenshot, look, repeat. A 2400×1350 screenshot costs thousands of tokens and still hides a
1 cm gap or a buckle through a vest. Work by measurement instead.

## Measure first, look last

- Judge fit with numbers, not pictures. Pose the character (run the mixer a few frames), then compute in
  the page with `page.evaluate` and print a few lines of text: penetration (share of vertices more than
  3 mm inside the surface under them, deepest mm), gap (median / 95th percentile mm), vertices with no
  surface within 6 cm (floating), and for held items the distance from the palm and fingertips to the
  grip axis. Return text or small JSON, never vertex arrays.
- Before tuning anything, check the measurement itself on one case you can reason about. Known traps:
  - glTF meshes here are quantized: raw `position` is per-mesh normalized, so use posed world positions
    (`mesh.getVertexPosition` + `matrixWorld`) or the bind-space attributes, never the raw attribute.
  - Clothing straps and collars are double-sided, so surface normals point both ways. Orient them away
    from the torso axis before taking a signed distance.
  - Characters lean in combat stances; a vertical axis through the spine is wrong, use pelvis → neck.
  - The animation clips leave the fingers straight; a "grip" that ignores this is on the back of the hand.
- Measure gear in the poses it is seen in (idle, melee guard, aiming, running), not in the bind pose:
  clothes and gear are skinned differently and part or collide once the arms come down.
- Fit by optimizing against the measured surface (scale and offset to hit a target clearance, with a
  heavy penalty for penetration), not by hand-tuned multipliers of a bounding box.
- When a fix is done, take one confirming picture.

## Screenshots, when you do need one

- Crop to the part being checked with the camera (a head, a hand, a pouch), not the whole lineup.
- Small and compressed: at most 640×400, device scale 1, JPEG quality ~70 (`page.screenshot({ type:
  'jpeg', quality: 70 })`). About 10 KB, a few hundred tokens, instead of a 2× full-HD PNG.
- One picture per iteration at most, and only after the numbers say the change worked.
- Software WebGL (swiftshader) in this container is slow: low FPS and stalled CSS animations there are
  not bugs. Prefer reading state or console text over waiting for frames.

## Token hygiene in large files

- `render/character.ts` and `render/gearFit.ts` are thousands of lines: grep for the function and read
  only that range; never read them whole.
- Make edits with Edit on exact snippets. Do not run formatters over files you did not change: Prettier
  on this repo reformats whole unrelated files and buries the real diff.
- Large generated dumps (fit reports, logs) go to the scratchpad; print only the warn/bad rows.

## Coordinating with other sessions

- Several sessions work on this repo. `git fetch` before starting visual work and again before pushing.
  If `main` has moved under the same files, rebase or stop and ask; never force-push `main`.
- Park work that conflicts with someone else's rewrite on its own branch (`git push origin HEAD:<name>`)
  instead of merging it over theirs. Example: `fit-by-measurement` holds a numeric fit report
  (`tools/visual/fit.mjs`, `src/dev/fitMetrics.ts`) and a cropped-screenshot helper
  (`tools/visual/shot.mjs`), written against the older UBC bodies; port the tools, not the fitting code.
