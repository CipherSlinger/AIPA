# Pikachu CG theme assets

## Authorization note

Pikachu is a character owned by its respective rights holders (The Pokémon Company / Nintendo / Creatures / GAME FREAK). The user states that they have obtained authorization to use the Pikachu character and requested this desktop-pet skin. This theme is bundled on that user-asserted basis; no official license file is included or claimed, and the user is responsible for the scope of that authorization.

The artwork is built from the official Pokémon HOME 3D Pikachu render (`home_25.png`, 512×512 RGBA, transparent background, front 3/4 pose), used on the same user-asserted authorization basis. `home_25.png` itself is not shipped in the theme; its pixels are embedded into the frames below and the vector FX are authored for this theme.

`theme.json` records the same basis as:

```json
"license": "Used with user-asserted authorization for Pikachu (see ASSETS.md)"
```

## Source render

- Source: `home_25.png`, 512×512 RGBA, transparent background. Opaque bbox (`alpha > 16`): x `60 … 450`, y `58 … 453` — 391×396 px.
- No repainting or tracing of the render: every frame uses the original 512 px CG pixels, scaled down inside the 45-unit canvas (≈ 0.07325 units per source pixel), so the character stays crisp at the 128–200 px pet sizes and at 360 px preview size.

## Render pipeline (v1.0.0)

- **Frame canvas:** each frame is an SVG with `viewBox="-15 -25 45 45"` rendered by `@resvg/resvg-js` at 512×512 px with a transparent background (no fonts, no scripts, no CSS animation — every transform and opacity is computed numerically per frame in Node).
- **Image placement:** the render is embedded as a data-URI `<image>` inside the 45-unit SVG. Its size and origin are derived from the alpha bbox so the opaque bbox maps exactly onto `layout.contentBox { x: -6.82, y: -13, width: 28.64, height: 29 }`:
  - `W = 28.64 / (391/512) = 37.502` units, `H = 29 / (396/512) = 37.495` units
  - `x = -6.82 − (60/512)·W = -11.215`, `y = -13 − (58/512)·H = -17.249`
  - Character bounds therefore land exactly on x `-6.82 … 21.82`, y `-13 … 16`; feet baseline y = 16, horizontal centre x = 7.5. `viewBox`, `layout`, `objectScale` and `hitBoxes` are identical to the v2 `pikachu` theme, so the renderer's normalized layout places this `<img>` at the same size and feet position as the flat SVG theme.
- **Per-frame motion:** the `<image>` sits in a group transformed with numeric SVG transforms computed per frame around the feet pivot `(7.5, 16)` (bob, lean, hop, waddle, sleepy slump) or body centre `(7.5, 1.5)` (drag dangle). Motion is always periodic over the frame loop (frame *N* would equal frame 0), using `rotate`, `translate`, and squash/stretch `scale`.
- **Overlays:** simple vector groups/paths drawn in the same 45-unit coordinates as the v2 theme, above or below the image as needed:
  - *Body-attached* overlays are emitted inside the transformed body group so they follow the pose: cheek glints at the measured cheek centres `(-3.2, -0.7)` and `(5.9, -1.5)`, left-paw tap sparks at `(-6.6, 4.6)` (hand tip at `-6.75, 4.95`), the carrying berry at `(6.0, 8.85)` and the conducting baton pivoting at `(-5.4, 5.2)`.
  - *World FX* are emitted in frame space: juggling orbits centred `(6, 1.5)` with radii 16.2 and 13.0 (shards split into back/front layers by whether they are above or below orbit centre) with matching trailing arcs; notification rings expanding around `(6, 1.5)` to r ≈ 17.2; sweeping arcs around `(13.5, -2.0)` plus dust puffs at the feet; error bolts/sparks/ground arcs; drag speed lines; click burst fans launched from the clicked cheek; thought bubbles rising from `(2.6, -9.8)…(6.9, -13.6)`; z dots drifting up-right from `(5.2, -11.6)`.
  - *Eye overlays* (baked per frame, body-attached): error draws spinning spiral eyes on white gradient ellipses covering the raster eyes at `(-2.75, -3.5)` (rx 0.80, ry 1.30) and `(3.48, -4.28)` (rx 1.54, ry 1.34); sleeping covers the raster eyes with matched yellow gradient ellipses (same centres, slightly smaller) and draws dark closed-eye arcs.
  - A soft ground shadow ellipse (`cx 6`, `cy 16.05`, `rx 7.6`, `ry 1.15`, `#061014` radial gradient) is drawn under the feet and scaled/faded during hops and drag, matching v2.
- **Encoding:** frames are joined with `sharp(pngBuffers, { join: { animated: true } }).webp({ quality: 80, alphaQuality: 90, delay, loop: 0 })`. Delays are per-state (one value per frame); no per-frame delay variation is used.

## Files

All 20 files in `assets/` are animated WebP, 512×512 RGBA, lossless alpha channel, infinite loop (`loop = 0`), transparent background. Total theme size: **4,168.5 KB (4,268,516 bytes)** for 20 files, 270 frames.

| File | State / tier / reaction | Frames | Delay (ms) | Loop (ms) | Size | Motion + FX summary |
| --- | --- | ---: | ---: | ---: | ---: | --- |
| `pikachu-cg-idle.webp` | `states.idle`, idle follow | 16 | 150 | 2400 | 237.9 KB | Breath/bob ±1.2 %, slight ±1° sway, calm cheek glints, one soft head twinkle |
| `pikachu-cg-idle-ear-twitch.webp` | `idleAnimations[0]` (4000 ms) | 12 | 150 | 1800 | 166.4 KB | Quick double perk pulse (tilt/stretch), cheek + head/tail twinkles |
| `pikachu-cg-idle-look.webp` | `idleAnimations[1]` (4200 ms), `clawd-idle-reading.svg` | 14 | 180 | 2520 | 208.3 KB | Lean/sweep left then right ±3.6°, twinkles |
| `pikachu-cg-idle-tail-wag.webp` | `idleAnimations[2]` (2400 ms) | 12 | 130 | 1560 | 129.6 KB | Side-to-side wag (two wags/loop, ±3.2°), tail-edge sparkles |
| `pikachu-cg-thinking.webp` | `states.thinking`, `clawd-working-thinking.svg` | 14 | 200 | 2800 | 207.1 KB | Tilt −4°, slow bob/sway, three rising thought bubbles, twinkles |
| `pikachu-cg-working-typing.webp` | `states.working`, `workingTiers[1 session]`, `clawd-working-typing.svg` | 10 | 90 | 900 | 144.5 KB | Quick forward lean/bob at two taps per loop, tap sparks at the left paw, twinkles |
| `pikachu-cg-working-building.webp` | `workingTiers[3 sessions]`, `clawd-working-building.svg`, `clawd-working-debugger.svg` | 16 | 140 | 2240 | 235.5 KB | Typing lean + tap sparks, three blocks stacking at lower right (top block lifts/drops), impact star + debris |
| `pikachu-cg-working-juggling.webp` | `workingTiers[2 sessions]`, `jugglingTiers[1 session]`, `clawd-working-juggling.svg` | 14 | 110 | 1540 | 273.1 KB | Two counter-rotating orbits (r 16.2 and 13.0) of white lightning shards with yellow/amber trails and motes; gentle sway |
| `pikachu-cg-working-conducting.webp` | `jugglingTiers[2 sessions]`, `clawd-working-conducting.svg` | 14 | 120 | 1680 | 219.2 KB | Baton waving ±16° at the left hand with tip sparkles, conducting arcs to the left, body sway |
| `pikachu-cg-working-sweeping.webp` | `states.sweeping`, `clawd-working-sweeping.svg` | 16 | 130 | 2080 | 282.3 KB | Body lean side-to-side ±4° (two sweeps/loop), moving sweep arcs on the right, dust puffs at both feet |
| `pikachu-cg-working-carrying.webp` | `states.carrying`, `clawd-working-carrying.svg` | 14 | 130 | 1820 | 194.3 KB | Waddle rock ±5° with bounce, blue-purple berry with green leaf held at the belly, berry glint/sparkles |
| `pikachu-cg-error.webp` | `states.error` | 14 | 150 | 2100 | 231.4 KB | Wobble ±7°, spinning spiral dizzy eyes, flickering amber/red bolts, sparks and foot discharge arcs |
| `pikachu-cg-happy.webp` | `states.attention` | 16 | 110 | 1760 | 233.8 KB | Happy double bounce (−2.5 units), cheek bursts, five sparkles staggered over the full loop |
| `pikachu-cg-notification.webp` | `states.notification` | 14 | 140 | 1960 | 307.7 KB | Alert stretch/hop (−2.2 units), two expanding pulse rings, twinkles |
| `pikachu-cg-sleeping.webp` | `states.sleeping` | 14 | 180 | 2520 | 181.3 KB | Slumped −3.5° tilt + settle, squash 0.95 + slow breathing, closed-eye arcs on matched yellow patches, three drifting z dots, wider shadow |
| `pikachu-cg-waking.webp` | `states.waking` | 14 | 110 | 1540 | 203.8 KB | Bounce up (−2.8 units) with stretch/squash, four twinkles + cheek glints |
| `pikachu-cg-react-drag.webp` | `reactions.drag` | 10 | 110 | 1100 | 154.3 KB | Dangle tilt ±9° with vertical sway, amber/cream speed lines around the body; lifted shadow |
| `pikachu-cg-react-left.webp` | `reactions.clickLeft` (2500 ms) | 10 | 110 | 1100 | 163.8 KB | Recoil right (+2.0 units, +6°), left-cheek spark fan burst + impact ring |
| `pikachu-cg-react-right.webp` | `reactions.clickRight` (2500 ms) | 10 | 110 | 1100 | 159.8 KB | Recoil left (−2.0 units, −6°), right-cheek spark fan burst + impact ring |
| `pikachu-cg-react-double.webp` | `reactions.double` (3500 ms) | 16 | 110 | 1760 | 234.3 KB | Two bigger happy jumps (−3.0 units), staggered sparkles + cheek bursts |

Loop lengths are 0.9–2.8 s; the renderer's `timings` (`yawnDuration`, `wakeDuration`, `minDisplay`/`autoReturn`, idle-animation durations) still govern how long each visual is held. `wideHitboxFiles` lists the effect-heavy files (error, notification, conducting, juggling, sweeping, happy, react-double, react-drag); `sleepingHitboxFiles` lists `pikachu-cg-sleeping.webp`.

## Formats and playback notes

- **Format:** animated WebP (`RIFF/WEBP`, 512×512, 10–16 frames per file, per-frame delay, infinite loop, alpha preserved). No SVG, PNG, APNG, GIF or stray files in `assets/`.
- **Renderer path:** non-SVG state files play through the renderer's `<img>` channel (`needsObjectChannel` is false for non-SVG, `getAssetUrl` uses `sourceAssetsPath` → `../themes/pikachu-cg/assets`), and the normalized layout math styles the `<img>` with the same width/left/bottom as the v2 `<object>`.
- **No eye tracking:** `theme.json` intentionally has **no `eyeTracking` block** (capability `eyeTracking: false`). A rasterized CG frame cannot translate or blink its eyes, so the flat `pikachu` theme remains the one with live eye tracking. The spiral eyes (error) and closed eyes (sleeping) are baked into the frames instead; all idle variations are body/FX animations.
- **Fixed pose:** the source render is one fixed pose (front 3/4, mouth open, extended left arm, raised paw, tail up-right). Ears and tail are part of the single raster image, so ear twitches, tail wags and sweeping are conveyed by whole-body motion plus FX rather than independently rigged parts.
- **Playback caveats:** animated WebP in `<img>` is decoded on the compositor; the renderer's low-power CSS/animation pause hooks apply to SVG documents, not to WebP playback. File sizes are 130–308 KB per state (4.1 MB total), larger than single SVGs but bounded by 10–16 frames at 512 px quality 80.
- **Sounds:** `complete.mp3` / `confirm.mp3` resolve to the shared built-in theme sounds (`assets/sounds/`), same as the other built-in themes.
