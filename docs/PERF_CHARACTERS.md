# Characters: performance budget and optimisation system

Goal: new bodies (Rocketbox, AI heroes, MPFB) and more characters on screen must not drop the frame rate, the
download size or the GPU memory, on the low tier (integrated GPU, phone) as well as on a desktop.

## 1. Where we are (measured 2026-11-28)

`#charlab?view=shapes&presets=average×8&armor=0…`, `await __bench(20)` (update + render of 8 characters, synced
with a 1-pixel read; `textures` / `texMB` are the distinct textures in the scene and their GPU memory as RGBA8 with
mips). Software WebGL in the container: the milliseconds compare the rows, they are not a frame time on a GPU;
triangles, calls and memory are exact.

| 8 characters | ms / frame | triangles (all passes) | draw calls | textures | GPU texture memory |
|---|---|---|---|---|---|
| MPFB body, clothed | 688 | 717k | 177 | 15 | 96 MB |
| Elin hero (body + bust) | 955 | 1.67M | 49 | 12 | 184 MB |
| Rocketbox soldier | 592 | 570k | 225 | 16 | 104 MB |
| Rocketbox police | 546 | 498k | 225 | 18 | 106 MB |

Per character: Elin ~90k triangles (48k body + 40k bust), Rocketbox 11–15k in 13 meshes (each its own draw call, twice
with the shadow pass), MPFB ~45k with clothes. Eight copies of one model share their textures; different models add
up: ten Rocketbox types in a raid would be ~1 GB of textures at 2K, ~250 MB at the 1024 / 512 we ship.

Texture memory does not depend on the download format: WebP and JPEG unpack to RGBA8 on the GPU (1024² ≈ 5.6 MB,
2048² ≈ 22 MB, 4096² ≈ 89 MB with mips). From the raid camera a character covers 150–250 px, so the GPU samples the
256–512 mip anyway; 4K textures cost memory and load stalls for nothing it can show.

## 2. Budgets (per character)

| tier | who | triangles (LOD0) | draw calls | textures |
|---|---|---|---|---|
| Hero | the player, squad, close-up in Customize | ≤ 30k body + clothes, ≤ 40k with a hero head | ≤ 6 | colour 1024, others 512; 2048 variant only in Customize |
| NPC | bots, traders, corpses | ≤ 15k | ≤ 4 | colour 1024, others 512 (LOD1+: 512 / 256) |
| Gear | helmets, armour, packs, guns | as `art-asset-intake` | ≤ 2 per item | as `art-asset-intake` |

Scene: ≤ 8 distinct character models loaded per raid on the low tier (≤ 300 MB of character textures), ≤ 400
character draw calls, ≤ 1.5M triangles in all passes.

## 3. The system

### 3.1 Build time: every model is checked (stops regressions before they ship)
- `tools/assets/check-budgets.mjs`: reads every GLB in `apps/web/public/models` and reports triangles per LOD,
  meshes / materials / draw calls, texture sizes per slot, file size, against the tier of its folder (`bodies/`,
  `gear/`…). Runs in CI and in `npm run build:assets`; red rows fail.
- Converters pack to budget, not by hand: `tools/assets/rocketbox/convert.mjs`, `hero_body_pack.mjs`, `build.mjs`
  all end in the same packing step (below), so a new source can't skip it.

### 3.2 Packing step (shared by all converters)
1. **Join**: one mesh per material and skin (gltf-transform `join`): Rocketbox 13 meshes → 4–5 (draw calls ÷3).
2. **Atlas** where a model has several small materials (helmet, equipment, knife): one material, one draw call.
3. **LODs** generated with meshoptimizer simplify (LOD1 50 %, LOD2 20 %, skin weights kept), stored in the same GLB.
4. **Textures**: colour 1024, others 512, WebP now; **KTX2 / Basis** next (UASTC normals, ETC1S colour): stays
   compressed on the GPU, 4–8× less memory and no decode stall on the main thread.
5. meshopt + quantize (as now).

### 3.3 Run time
- **Mesh LOD** by projected size (distance and camera height), with hysteresis so nothing pops at the boundary.
  Heroes and the player always LOD0.
- **Animation LOD**: the mixer and IK every frame near, every 2nd frame at middle range, every 4th far; skinning
  already skipped for unseen characters (`hidden`).
- **Shadow LOD**: shadow casting only for the nearest N characters; a blob shadow beyond.
- **Texture tiers** by quality setting: low = 512 colour / 256 others (from the same KTX2 mip chain), high = 1024 /
  512, Customize = 2048 for the one character shown.
- **Model cache with a cap**: models load once and are shared by every character wearing them (as now); at raid
  end the unused ones are disposed; the raid's spawn table holds no more distinct models than the tier's cap.
- **Heroes**: the hero head's bust (40k) and body (48k) get the same LOD chain; at LOD1 the bust drops to ~10k.

### 3.4 Watching it
- `__bench(n)` in CharLab (this doc's table) for a fixed scene; a dev overlay in game (frame ms, draw calls,
  triangles, texture MB, characters by LOD).
- CI bench on the fixed scene tracks the exact numbers (triangles, calls, texture MB) per commit; frame time only
  on a real-GPU machine.

## 4. Order of work

| step | what | expected effect |
|---|---|---|
| 1 | Budget checker + shared packing step (join, sizes) | Rocketbox draw calls 225 → ~80 for 8; nothing over budget ships |
| 2 | Elin: simplify body to 30k, bust LOD | 1.67M → ~0.7M triangles for 8 |
| 3 | Mesh LOD + animation LOD + shadow LOD | far characters at 20 % triangles, ½–¼ animation cost |
| 4 | KTX2 textures + quality tiers | character texture memory ÷4–8, no load stalls |
| 5 | Dev overlay + CI bench | regressions caught per commit |
