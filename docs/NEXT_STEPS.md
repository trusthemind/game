# Next steps

Open work agreed with the owner, newest first. Take an item, do it, and delete or update it here in the same
commit. Several sessions work on this repo: `git fetch` first, and say in the commit which item you closed.

## 1. Animations

**State.** All 52 clips are Quaternius *Universal Animation Library 2* (CC0), merged into
`apps/web/public/models/character.glb` (the female body shares them). No Mixamo animations are used. Mixamo shows
up only as the skeleton of some Sketchfab bodies and clothes, which `apps/web/src/render/rebind.ts` carries onto
our skeleton at load.

**Gaps we keep working round in code:**
- Fingers are straight in every clip; fists are closed procedurally.
- No strafe clips; the legs are turned procedurally while aiming.
- No rifle stance: long guns use `Pistol_Aim_Neutral` (square to the target); the chest is turned 26° more
  procedurally (`bladeTorso`) and the left hand slides back along the handguard to within reach, so the support
  elbow bends (~50-70°) instead of locking straight.
- No bandaging or injecting clips; treatment reuses `Fixing_Kneeling`, `Interact` and `Consume`.
- One pistol-style reload for every weapon.

**Options:**
1. **Mixamo** — the widest choice (strafes, rifle set, injured walk, reloads). Free and royalty-free in a game,
   but you need an Adobe login and the raw animation files may not be redistributed on their own. This repo is
   public and ships its models in it, so Mixamo files must not be committed here: either make the repo private,
   or fetch the clips at build time from private storage. **Decision needed from the owner** (private repo?)
   before any Mixamo file is downloaded. See also `tools/assets/mpfb-pilot/refs/BROWSE.md`.
2. **Open sets** — Quaternius *Universal Animation Library 1* (CC0, same skeleton, more clips) and the CMU
   motion-capture library. No licence questions, smaller choice. Run the `art-asset-intake` skill first.
3. **Procedural** — keep filling gaps in code as with the fist and the leg turn.

## 2. AI athletic body (male): neck and chest proportions

The `ai3d` gates for `ai_body_m` warn: neck circumference P24 (limit P25) and chest P99 (ANSUR II), see
`docs/art/AI3D_PIPELINE_AUDIT.md`. In game this reads as a bodybuilder's chest on a thin neck. Add neck girth to
the sides and the nape (not under the jaw, see `tools/assets/mpfb-pilot/refs/NECK.md`), bring the chest down a
little, re-run `ai3d check` / `report`. Use the `ai3d-fit` skill.

## 3. Dark patch on the left knee

All four bodies in `#charlab?view=shapes&presets=average,ai_athletic&armor=0&wear=` (m and f) show a dark
patch on the left knee, like a seam or fold in the baked skin. Find whether it is the skin bake, a UV seam or
normals, and fix it. Also: the male `messy` hairstyle looks lumpy at that distance.

## 4. Elin hero: finish it

Since 2026-11-28 she also has her own body: `bodies/hero_elin.glb` (Tripo H3.1 from a full-body sheet,
`tools/assets/hero/hero_body.mjs` + `hero_body_pack.mjs`), worn instead of ours under the hero head
(`HERO_HEADS.elin.body`, `CharacterView.mountHeroBody`). Its skeleton and weights are Meta's MHR (Apache 2.0, 52
joints with fingers): SAM 3D Body on the same sheet gives MHR's LOD 1 mesh in her shape and pose, and
`tools/assets/hero/mhr_skin.py` + `mhr_skin_glb.mjs` fit it onto the Tripo mesh (per-bone ICP, about 1 cm) and carry
MHR's weights across. Grips and the fist curl now bend her fingers. Left for the body:
- Since the second sheet (fingers spread, job 36f6f012) each finger has its own geometry; the hands are turned to
  our skeleton's roll in `mhr_skin.py` (the sheet has the palms forward, and fitToRest keeps a source's roll). Hand
  edge stretch p95 aiming 39 % (the fused mitt: 53 %). Rebuild: `hero_body.mjs`, `mhr_skin.py`,
  `mhr_blend.py <mhr.json> elin_body_rigged.glb 1 0 0.5 <out.json> <60k.glb>`, `mhr_skin_glb.mjs`,
  `hero_body_pack.mjs`.
- Bust and trunk: fitToRest carries each joint onto ours and points each bone our way, so the spine joints decide
  the trunk's shape. `mhr_skin.py` places them like our spine (`SPINE_AT`, its curve) at our shares of pelvis ->
  shoulders on her body (`SHOULDERS_AT`): her shoulders sit lower under the head than ours, and with MHR's joints the
  whole lift went into the strip between bust and shoulders, the chest turned back and the bust sat 9-13 cm low.
  `mhr_blend.py 1 0 0.5`: the auto-rig's weights on the shoulders (MHR's stretched the caps), the trunk MHR's (the
  auto-rig gave the breasts to the arms: they followed the arms down). Measured with the bust's front profile vs
  the source mesh (`scratchpad` profile script: shape within 2.4 cm in idle). Edge stretch p95 idle / aim / run:
  20 / 33 / 29 % (our own MPFB body 17 / 28 / 21); the shoulders still stretch more than ours: next lever is a
  shoulder corrective or dual-quaternion skinning.
- The neck is cut at a smooth neckline (no saw-teeth, no holes). The hero head's hair still ends in a hard line
  over the shoulders (below).
- Equipped clothing is ignored on her (her outfit is baked); armour, helmets and packs go on top: measure them
  on her (fit report, item 5).
- One hero so far: the same pipeline (sheet → Tripo → rig → pack) makes more bodies and heroes.

### Hero head

Decided: the bust is worn as a *hero head* by the player (Customize → Face → Hero head; `look.hero = 'elin'`,
female only), not fitted onto MPFB. Done: `apps/web/src/render/heroHead.ts`, `CharacterView.mountHero`
(our head, neck, eyes, brows, hair hidden; the bust rides the head bone, eyes on our eyes; body skin takes the
face's tone `HERO_HEADS.elin.skin`, measured from the face texture). Check in `#charlab?view=shapes&sex=f&hero=elin`.
Left:
- Hair is cut flat at the shoulder line (the cut that removes the bust's shoulders); a low top shows it, and a
  little shoulder stub shows over a strap. Cut the shoulders by a mask on the texture (skin vs hair) instead.
- The bust's eye mark (`hero_bust.py`, from nose/chin) sits ~1.2 cm above the real pupils: measure the pupils.
- No facial animation (rigid head). Helmets seat by our measured head; check every helmet and hat on her.
- The skin-tone picker does nothing while a hero head is on: say so in the Customize UI.

## 5. Port the gear fit report to the MPFB bodies

Branch `fit-by-measurement` holds a numeric fit report (`tools/visual/fit.mjs`, `apps/web/src/dev/fitMetrics.ts`)
and a cropped-screenshot helper (`tools/visual/shot.mjs`), written against the old UBC bodies. Port the tools only
(not that branch's fitting code: `render/gearFit.ts` and `render/armIK.ts` replaced it), run them on helmets,
armour, rigs, packs and grips on the MPFB bodies, and fix what comes out red. Rules: `.claude/CLAUDE.md`.

## 6. Deploy the backend to Railway

Ready to deploy (`server/Dockerfile` brings its own MongoDB; steps in `README.md`, "Deploying to Railway"), but
no session has had Railway access. Either run it from the owner's machine (`claude remote-control` in the repo,
Railway CLI logged in there), or add `RAILWAY_TOKEN` to the cloud environment. Then set `VITE_API_URL` in
Vercel and run a gentle load test against production (`docs/loadtest.md`).

## 7. Rocketbox bodies (Microsoft, MIT)

`tools/assets/rocketbox/convert.mjs` turns a [Microsoft Rocketbox](https://github.com/microsoft/Microsoft-Rocketbox)
avatar (FBX + TGA, 3ds Max Biped) into a body GLB (11–15k triangles, 0.8–1.3 MB); `rebind.ts` maps the Biped
joints; `look.model` (CharacterView.mountModel) wears it whole, own head and clothes, on our skeleton and
animations. In the repo since 2026-11-28 (the owner accepted MIT): `rb_military_m01`, `rb_military_f01`,
`rb_police_m02` (`bodies/LICENSE-rocketbox.txt`, CREDITS). Try:
`#charlab?view=shapes&sex=m&presets=average&armor=0&model=rb_military_m01&gun=ak74m`. Left:
- The `art-asset-intake` skill still lists only CC0 / CC-BY: the owner should add MIT / Apache-2.0 there (a session
  may not edit the rules itself).
- Join each model's meshes (13 → ~5 draw calls; `docs/PERF_CHARACTERS.md` step 1).
- Pick more models (71 professions: military, police, SWAT, medics…; 40 civilians) and give NPC looks a `model`.

## 8. Character performance system

Budgets, measurements and the plan: `docs/PERF_CHARACTERS.md` (budget checker, shared packing, LODs, animation
and shadow LOD, KTX2, texture tiers, model cap per raid).

## 9. Skeleton: twist bones now, a moving mouth later

Our skeleton (Quaternius UAL, 65 bones) has no twist or helper bones and no face; the owner doesn't hold on to its
animations (others can be found). Open candidates, checked 2026-11-28:
- **OpenSculptBoy / Anny** (https://github.com/infinia-yzl/opensculptboy; Apache 2.0 code, CC0 MakeHuman / MPFB2
  data, the same lineage as our MPFB bodies): rigs `anny` (104 bones), `anny-mouth` (+ jaw and tongue chain),
  `makehuman` (163: face, eyes, tongue); forearm twist bones; the 52 ARKit facial actions and visemes (aa ih ou ee
  oh) as blend shapes; glTF and VRM export. Python + PyTorch, no Blender. Avoid its `smpl` / `smplx` topologies
  (non-commercial data). Recommended as our main skeleton: weights native to our bodies, mouth ready.
- **Meta MHR** (Apache 2.0, already in tools/assets/hero): 127 joints, 4-5 twist joints per limb segment, jaw,
  tongue, eyes, 72 face expression shapes; no textures or clothes; its pose correctives are an MLP (heavy in a
  browser).
- **Microsoft Rocketbox** (MIT, in the repo): Biped, no twist bones, 28 face bones; `*_facial.fbx` variants with
  15 visemes, 48 FACS and ARKit blend shapes (2022): the NPCs' mouths can move as they are.
- **NVIDIA SOMA-X** (https://github.com/NVlabs/SOMA-X): a canonical 77-joint rig with twist joints that unifies
  SMPL / MHR / Anny; licence and face to check.
- **MakeHuman `default` rig, CC0** (MPFB2 data, also bundled in OpenSculptBoy: `src/anny/data/mpfb2/rigs/standard/`
  `rig.default.json` + `weights.default.json`; also `game_engine` = our bone names, and `game_engine_with_breast`):
  163 bones: twist (upperarm01/02, lowerarm01/02, upperleg01/02, lowerleg01/02), deltoid helper (shoulder01),
  breasts, 5 spine + 3 neck bones, metacarpals, and the face (jaw, tongue, lips `oris*`, cheeks, brows, eyes). Weights
  are per vertex of the MakeHuman base mesh (19 158), the mesh our MPFB bodies are made of: our GLB lost the vertex
  order, but it keeps the base mesh's UVs, so the vertices match by UV; joints move with the vertices round them.
  Plan: our skeleton (main bones as now) + these helper bones and their CC0 weights; the twist, deltoid and breast
  helpers driven procedurally from the animated bones, the jaw / lips later for the mouth. Data only, no third-party
  code to run.
- OpenSculptBoy installed with the owner's permission (2026-11-28; venv /home/user/venvs/osb, not in the repo) and
  exported: `opensculptboy export anny_f.glb --character card.json --bare --animation …` with `"rig": "anny-mouth"`:
  116 joints (twist upperarm01/02, lowerarm01/02, upperleg01/02, lowerleg01/02; shoulder01; 5 spine, 3 neck; jaw,
  tongue, eyes), 14 898 vertices, 52 ARKit morph targets + a jawOpen corrective, 2.4 MB. Edge stretch p95 in its
  own clips: reach up 11 %, arms crossed 13 %, fight stance 18 %, crouch 21 % (our MPFB body: idle 17, aim 28).
  Skin (owner: keep the mannequin's body, take the skin from 3D renders / references, clothes later): two invented
  references in neutral grey sports underwear (Higgsfield sheets ce3b21e1 woman, 18e498cb man; Tripo b20307d8,
  ced6b534; 44 credits), `opensculptboy fit <handoff> --detail 0 --textures --texture-size 2048 --head-size 1024`:
  fit 1.0 mm (woman) / 1.5 mm (man) mean, lips sealed, skin + head tile baked onto Anny's UVs; export with
  `--eyes --lashes medium --teeth`: 40k triangles, 9-9.6 MB (to pack: textures 1024 / 512 WebP + meshopt). Local
  only (/home/user/osb_out, refs/ai). Left: the bake smears skin and black into the underwear at the crotch
  (repaint the underwear zone flat, or draw our underwear over it); in game: the Anny rig as our skeleton with the
  animations retargeted to it (owner: other animation sets are fine).
Mouth movement itself: later (owner, 2026-11-28).

## 10. Done 2026-11-29: the game runs on the Anny skeleton

(Owner, 2026-11-30: only our own characters stay, the references' two heads and Elin: Anny's own bodies, their
underwear/anatomy pieces (annyNude.ts, anny_body_<sex>.json) and human_<sex>_anny.glb are gone; the rig and clips
stay. Below, the history.)
The default bodies are the Anny ones on their own MakeHuman rig (`human_<sex>_anny.glb`, 116 bones;
`tools/assets/anny/build_human.mjs` renames its bones to ours where they are the same joint, so gear, IK, weapons
and hair find them). The 52 UAL clips are retargeted to it offline (`character_anny.glb`,
`tools/assets/anny/retarget_clips.mjs`): the limbs aligned to ours at rest, the trunk measured from the idles (UAL
Idle_Loop onto Anny's own idle), so the stoop is gone (idle trunk 7.4° → 2.9°, neck 16.4° → 14.5°). `?skel=ual`
(or `?body=ubc`) brings back the old bodies and skeleton. Checked in CharLab (idle, aim, clothes, vest, helmet,
pack, Elin, a Rocketbox soldier, both sexes) and in a raid. 4 characters: textures 102 → 43 MB, +26k triangles each.
Left:
- The clips are retargeted on the male rig; the female plays them too (her rest differs a little). Retarget per sex
  if her arms or spine look off.
- Face identities (faceIdentity.ts) are off on the Anny bodies (their atlas is laid out for the MPFB face); the
  face shapes to use are Anny's ARKit ones (the mouth, later).
- The procedural hair and the beard are generated on the Anny head; the modelled (asset) hair is fitted to the MPFB
  head: check it.
- The baked underwear band leaves a darker strip above it on the male's belly (bare torso only); the backs of the
  thighs bake darker (Tripo reference).
- The twist bones take half the hand's and the foot's roll; the upper-arm and thigh twist bones and shoulder01 hold
  their rest (drive them like `driveHelpers` if the shoulders pinch).
- The default bodies are the 3D references themselves (owner, 2026-11-29: they look better than the Anny bakes):
  human_<sex>_ref.glb (tools/assets/anny/ref_body.mjs: the Tripo mesh at 20k triangles, skinned to the Anny rig by
  the nearest Anny skin, taken back to its rest pose), loaded beside Anny's; human.ts cloneHuman takes them unless
  the setting is 'nude' (their underwear is painted on), then Anny's. Left: no eyes, lashes or face shapes of their
  own (a painted face: no mouth later on these bodies); the ragged hem of the reference's shorts is in the texture;
  check runs, crouches and clothes in motion on them.
- Underwear and the 'nude (adults only)' setting on the Anny bodies (2026-11-29): their skin has no underwear in
  it; the underwear is a shell generated over the body's own skin as the reference wears it (straight waistband,
  leg openings, sports bra: tools/assets/anny/nude_skin.mjs, run after build_human.mjs), drawn with 'nevernude';
  the MPFB2 anatomy pieces carried onto Anny (the man's at an adult's usual size, rigid on the pelvis) with 'nude';
  render/annyNude.ts mounts both, coverUnderwear shows them. The bake's halo, the thighs' blotches and the
  reference's cloth in the normal map are taken out. Left: a slight shade on the man's lower belly (its shape:
  the mesh still has the reference's shorts in it; smoothing it or swapping in the parametric body looked worse);
  the bra's top edge follows the baked one (a little wavy).
- The 'nude' setting's bodies are nude 3D references (owner, 2026-11-30: from Sketchfab, CC BY): human_f_nude.glb
  is "Nora" (jamray747). The source goes through tools/assets/anny/prep_ref.mjs (bake, atlas, simplify, ground,
  smooth normals, lit material), an OpenSculptBoy fit with landmarks in appearance.json (face points picked on an
  orthographic grid render and raycast onto the skin, joint centres from mesh slices: without them the fit
  pitched the head and slid the neck), then ref_body.mjs --nude. Stretch in the idle p98 1.31, worst 1.67 at the
  right armpit. human_m_nude.glb is "Male Bodybuilder ... TS4" (SketchFabFan; DROP='^material$' for its backdrop,
  prep_ref now strips every model's gloss map: matte skin): stretch p98 1.45, worst 3.2 on a few right-armpit edges
  (arms down they fold away; landmark shoulders at +-0.205, 1.45). assets.ts NUDE_BODIES lists the sexes that have
  one. Rejected: cdwhite's "Male Nude" (scan texture with holes, black face, hand on the hip), "Male By William"
  (MakeHuman export, barely any genitals), "Basemesh Male Nude" (no texture, origin unknown to its uploader).
  The nude skin is drawn front side only (character.ts): a few triangles fold inside out (groin, wrists) and their
  backs showed as black patches; prep_ref fills the colour map's gutters from the islands' edges.
  ref_body.mjs makes the face rigid on the head (the lips had taken the tongue's and jaw's weights: the mouth hung
  open and twisted) and the genitals rigid on the pelvis (between the thighs they ballooned in the stance).
  The bodybuilder has no eyeballs (The Sims: a separate mesh): tools/assets/anny/paint_eyes.mjs gives the sockets
  their own uvs on a tile under the map with a painted eye, and raises them to the lids (run after prep_ref, before
  ref_body).
  CharLab's studio is a grey backdrop with key/fill/rim light (owner asked).
  The face presets and sliders (Customize → Face) shape the nude references too: bodyShape.ts shapes the head round
  the point between the eyes, taken from the eyeball meshes, which a reference hasn't; ref_body.mjs stores it from
  the eye landmarks (body extras eyeHead, in the head bone's frame; eyeDx) and CharacterView.eyeMark reads it.
  Before, all 25 presets gave the same face. CharLab `&fshape=<preset>` (`&face=` is the facing).
  prep_ref.mjs now simplifies to ~200k (error 0.002) and recomputes smooth normals on the full mesh first: at 60k
  (error 0.02) Nora's face came out faceted and her source normals split at the uv seams (patches on the chin).
  Their heads are our references' (owner, 2026-11-30: one to one with the refs/ai faces, as on the default bodies),
  grafted by tools/assets/anny/head_swap.mjs <body handoff> /home/user/osb_out/skin_<sex> <out> (face landmarks
  added to the skin_<sex> handoffs), then ref_body.mjs on the result; the man from the bodybuilder without
  paint_eyes (the head brings its own eyes). ref_body evens the weights round the grafted neck. TEX_SKIN_NUDE is
  TEX_SKIN_REF: the same head, the same tone. Left: a faint tone line at the cut; a light streak on the man's
  scalp (the reference map's own, or a gap between its islands).
- Owner (2026-11-30): the default bodies are the best; make the nude ones from them (take the underwear off, bring
  the anatomy over). tools/assets/anny/anatomy_swap.mjs <skin_<sex> handoff> <nude model handoff> <out> <sex> is a
  the underwear's vertices drawn onto the placed model, its skin filled from round it, the model's detail on it.
  Woman: in the game (2026-12-01, owner "уже краще"), from "Gloria" (jamray747, CC BY): our shape, the breasts half
  way to hers (BREAST 0.5), her nipples/areolae in relief, her fine grain at +-10% (DETAIL), pores from clean skin
  in the normal map, leftover folded fringe triangles collapsed, seam copies welded (the arm cracks). The dark
  patch outlined by the bra's edge was its roughness map (the fabric's, matte): brought to the skin's (2026-12-01).
  Left: a small light sliver at the top of the cleft between the breasts, the light on the bra's bridge, which
  stands 2.5 cm proud there in the reference (Gloria's skin is as far forward, her breasts meet; a ray along the
  normal, CLEFT=1, gained nothing; relaxing the creases opened a hole). Fix by reshaping the upper chest over
  ~4 cm above the neckline, not inside the region alone. Man: from the CC0 statue "Jugendlicher Athlet" (noe-3d.at, cf02271d...), its genitals' shape
  in our skin; not started (owner deferred). The man keeps the head_swap body meanwhile. The default (ref) men's
  hands stretch badly when the fingers curl (seen in a close-up, 2026-11-30).
- The creator's and hideout's preview stand relaxed (owner, 2026-12-02: "стійка дибільна"): the UAL Idle_Loop on
  Anny stood as a mannequin there (retarget_clips.mjs straightens its knees, brings the feet together and mirrors the
  right arm, for the raid), and the starting pistol drew both hands to the chest. CharacterView.restIdle (set by
  CharacterPreview; CharLab `&rest=1`) plays the Anny rig's own OpenSculptBoy idle, Idle_Rest_F / _M
  (tools/assets/anny/add_rest_idle.mjs, appended to character_anny.glb), with nothing in the hands. The raid keeps
  Idle_Loop. The owner turned down both the rig's idle (at attention) and a hand-made weight shift on top ("візьми
  нормальну позу, шукай готові рішення"): the creator now stands in a ready-made pose from OpenSculptBoy's CC0 pose
  library, Pose_relaxed (CharacterView.restPose; tools/assets/anny/add_lib_poses.mjs reads library.safetensors
  directly, checked against OSB's own export of its idle: median 0.02 deg). Also in character_anny.glb:
  weight_shift, mh_at_ease, hands_on_hips, arms_crossed (forearms through the chest: not usable), mh_hand_hip;
  CharLab `&rest=1&pose=<name>`. Hands (owner: "руки погані"): the library's poses share one hand, curled 30-37 deg
  a joint with the thumb on the index (a claw); relaxed and weight_shift take their fingers from MakeHuman's "At
  attention" (callharvey3d, CC0; `relaxed+hands=mh_attention`).
  The owner (2026-12-05) found relaxed still the same straight stance and chose "At ease" (mh_at_ease) with the arms
  just hanging down: the creator's pose is now `mh_at_ease+arms=relaxed+hands=mh_attention` (CharacterView.restPose).
- The e2e smoke test fails before and after this change: the character editor opens after "Start" and covers
  "Deploy" (Save it first).

## 10a. Whole models on their own skeleton (before the switch)

`look.model` (CharLab `&model=anny_f|anny_m|rb_military_m01…`) now keeps the model's own skeleton and proportions:
`CharacterView.bindWholeModel` points its bones our way once at rest, `driveWholeModel` copies our skeleton's turns
every frame and puts its wrists on our hands by IK (gap 0; the shoulders differ 4-11 cm). Carried onto our skeleton
instead (fitToRest), a body of other proportions was pulled out of shape (belly out, shoulders as wide as ours).
8 Anny bodies: 0.97 M triangles drawn, 153 calls, 87 MB textures (docs/PERF_CHARACTERS.md). The owner: the models'
skeletons are fine, in game they look bad (hunched, head forward): what drives them is our UAL skeleton and its
clips. Next: drive the models with clips made for their own rig (OpenSculptBoy's CC0 clips and poses; the CMU
motion-capture library through MPFB's `cmu_mb` rig) and make that rig the game's, our bone names kept as aliases
for gear, IK and weapons. Also: the backs of the thighs bake darker from the Tripo reference.
