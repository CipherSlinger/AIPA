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

## Render pipeline (v1.1.0)

- **Frame canvas:** each frame is an SVG with `viewBox="-15 -25 45 45"` rendered by `@resvg/resvg-js` at 512×512 px with a transparent background (no fonts, no scripts, no CSS animation — every transform and opacity is computed numerically per frame in Node).
- **Image placement:** the render is embedded as a data-URI `<image>` inside the 45-unit SVG. Its size and origin are derived from the alpha bbox so the opaque bbox maps exactly onto `layout.contentBox { x: -6.82, y: -13, width: 28.64, height: 29 }`:
  - `W = 28.64 / (391/512) = 37.502` units, `H = 29 / (396/512) = 37.495` units
  - `x = -6.82 − (60/512)·W = -11.215`, `y = -13 − (58/512)·H = -17.249`
  - Character bounds therefore land exactly on x `-6.82 … 21.82`, y `-13 … 16`; feet baseline y = 16, horizontal centre x = 7.5. `viewBox`, `layout`, `objectScale` and `hitBoxes` are identical to the v2 `pikachu` theme, so the renderer's normalized layout places this `<img>` at the same size and feet position as the flat SVG theme.
- **Per-frame motion:** the `<image>` sits in a group transformed with numeric SVG transforms computed per frame around the feet pivot `(7.5, 16)` (bob, lean, hop, waddle, sleepy slump) or body centre `(7.5, 1.5)` (drag dangle). Motion is always periodic over the frame loop (frame *N* would equal frame 0): every clip is built from a phase `t = i / N` with sine/cosine terms, raised-cosine bumps and raised-sine hop windows, so the last frame flows into the first with no pop on loop restart. All clips use 16–32 frames with sine/cubic easing rather than linear keyframe jumps.
- **Smooth state transitions:** `theme.json` now carries a top-level `transitions` map for all 25 assets, read by the renderer (`tc.transitions`) to crossfade between files instead of snapping. State/tier files `{ "in": 260, "out": 260 }`, idle-animation clips `{ "in": 280, "out": 280 }`, reaction clips `{ "in": 120, "out": 220 }` (ms).
- **Overlays:** simple vector groups/paths drawn in the same 45-unit coordinates as the v2 theme, above or below the image as needed:
  - *Body-attached* overlays are emitted inside the transformed body group so they follow the pose: cheek glints at the measured cheek centres `(-3.2, -0.7)` and `(5.9, -1.5)`, left-paw tap sparks at `(-6.6, 4.6)` (hand tip at `-6.75, 4.95`), the carrying berry at `(6.0, 8.85)` and the conducting baton pivoting at `(-5.4, 5.2)`.
  - *World FX* are emitted in frame space: juggling orbits centred `(6, 1.5)` with radii 16.2 and 13.0 (shards split into back/front layers by whether they are above or below orbit centre) with fading trailing arcs; notification rings expanding from `(6, 1.5)` to r ≈ 17.2; sweeping arcs around `(13.5, -2.0)` plus dust puffs at the feet; error bolts/sparks/ground arcs; drag speed lines; click burst fans launched from the clicked cheek; fading thought bubbles rising from `(2.6, -9.8)…(6.9, -13.6)`; fading z dots drifting up-right from `(5.2, -11.6)`; question-mark sparks in `idle-chin`.
  - *Blink overlay* (awake states: idle, thinking, working tiers, carrying, happy, notification, waking, idle clips, react clips): 3-frame blinks draw yellow eyelid ellipses over the raster eyes — left `(-2.75, -3.5)` rx 0.86, ry 1.33 with a `#FFF100 → #FDD900` gradient; right `(3.45, -4.3)` rx 1.6, ry 1.38 with `#FFF500 → #FFDE00` — plus dark closed-lid arcs (`#4a3416`). A `faceClip` silhouette clip path trims the left patch so nothing paints past the head edge.
  - *Eye overlays* (baked per frame, body-attached): error draws spinning spiral eyes on white gradient ellipses covering the raster eyes at `(-2.75, -3.5)` (rx 0.80, ry 1.30) and `(3.48, -4.28)` (rx 1.54, ry 1.34); sleeping covers the raster eyes with matched yellow gradient ellipses (same centres, slightly smaller) and draws dark closed-eye arcs.
  - A soft ground shadow ellipse (`cx 6`, `cy 16.05`, `rx 7.6`, `ry 1.15`, `#061014` radial gradient) is drawn under the feet and scaled/faded during hops and drag, matching v2.
- **Encoding:** frames are joined with `sharp(pngBuffers, { join: { animated: true } }).webp({ quality: 70, alphaQuality: 70, effort: 6, delay, loop: 0 })`. Delays are per-state (one value per frame); no per-frame delay variation is used. Identical consecutive frames are avoided so the encoder never merges pages.

## Files

All 25 files in `assets/` are animated WebP, 512×512 RGBA with alpha preserved, infinite loop (`loop = 0`), transparent background (border alpha 0 verified on every frame). Total theme size: **5,965.7 KB (5.83 MiB)** for 25 files, 578 frames.

| File | State / tier / reaction | Frames | Delay (ms) | Loop (ms) | Size | Motion + FX summary |
| --- | --- | ---: | ---: | ---: | ---: | --- |
| `pikachu-cg-idle.webp` | `states.idle`, idle follow | 32 | 110 | 3520 | 310.5 KB | Breathing squash/stretch, gentle ±1.1° sway, 3-frame blink, soft cheek + head twinkle |
| `pikachu-cg-idle-ear-twitch.webp` | `idleAnimations[0]` (4000 ms) | 20 | 120 | 2400 | 197.3 KB | Double perk pulse (tilt/stretch), cheek/head/tail twinkles, 3-frame blink |
| `pikachu-cg-idle-look.webp` | `idleAnimations[1]` (4200 ms), `clawd-idle-reading.svg` | 22 | 130 | 2860 | 217.3 KB | Lean/sweep left then right ±3.7° with drifting side twinkles, 3-frame blink |
| `pikachu-cg-idle-tail-wag.webp` | `idleAnimations[2]` (2400 ms) | 20 | 110 | 2200 | 200.0 KB | Two side-to-side wags/loop ±3.3°, tail-edge sparkles, 3-frame blink |
| `pikachu-cg-idle-hop.webp` | `idleAnimations[3]` (2200 ms) | 22 | 100 | 2200 | 213.5 KB | Small double hop (−1.35 units) with landing squash + sparkle bursts, 3-frame blink |
| `pikachu-cg-idle-stretch.webp` | `idleAnimations[4]` (2860 ms) | 26 | 110 | 2860 | 255.5 KB | Lean/stretch up (−0.65 units, stretch 1.06) then settle squash, sparkles, 3-frame blink |
| `pikachu-cg-idle-wave.webp` | `idleAnimations[5]` (2400 ms) | 24 | 100 | 2400 | 243.7 KB | Playful ±1.0 side sway ±4.7° with bounce, paw sparkle, orbiting sparkles, 3-frame blink |
| `pikachu-cg-idle-spin.webp` | `idleAnimations[6]` (2280 ms) | 24 | 95 | 2280 | 238.0 KB | Tilt/twist ±5.6° with squash/stretch bounce + two orbiting sparkles, 3-frame blink |
| `pikachu-cg-idle-chin.webp` | `idleAnimations[7]` (2520 ms) | 24 | 105 | 2520 | 244.4 KB | Curious −3.2° head tilt + nod, two rising question-mark sparks, 3-frame blink |
| `pikachu-cg-thinking.webp` | `states.thinking`, `clawd-working-thinking.svg` | 28 | 120 | 3360 | 294.3 KB | Tilt −3.2° ±1.5°, slow bob/sway, three bubbles rising and fading in-loop, 3-frame blink |
| `pikachu-cg-working-typing.webp` | `states.working`, `workingTiers[1 session]`, `clawd-working-typing.svg` | 16 | 70 | 1120 | 154.7 KB | Rhythmic forward lean/bob at two taps per loop, tap sparks at the left paw, 2-frame blink |
| `pikachu-cg-working-building.webp` | `workingTiers[3 sessions]`, `clawd-working-building.svg`, `clawd-working-debugger.svg` | 24 | 100 | 2400 | 241.8 KB | Typing lean + tap sparks, three blocks stacking at lower right (top block lifts/hovers/drops), impact star + debris, 3-frame blink |
| `pikachu-cg-working-juggling.webp` | `workingTiers[2 sessions]`, `jugglingTiers[1 session]`, `clawd-working-juggling.svg` | 24 | 90 | 2160 | 311.4 KB | Two counter-rotating orbits (r 16.2 and 13.0) of white lightning shards with fading yellow/amber trails and motes; gentle sway, 3-frame blink |
| `pikachu-cg-working-conducting.webp` | `jugglingTiers[2 sessions]`, `clawd-working-conducting.svg` | 24 | 100 | 2400 | 250.1 KB | Baton arc ±24° at the left hand with tip sparkles, two fading conducting arcs to the left, body sway, 3-frame blink |
| `pikachu-cg-working-sweeping.webp` | `states.sweeping`, `clawd-working-sweeping.svg` | 28 | 100 | 2800 | 305.7 KB | Body lean ±3.8° (two sweeps/loop), three fading sweep arcs on the right, dust puffs at sweep turnarounds, 3-frame blink |
| `pikachu-cg-working-carrying.webp` | `states.carrying`, `clawd-working-carrying.svg` | 24 | 110 | 2640 | 246.4 KB | Waddle rock ±4.5° with bounce, blue-purple berry bobbing at the belly with glint and leaf, 3-frame blink |
| `pikachu-cg-error.webp` | `states.error` | 24 | 120 | 2880 | 256.1 KB | Wobble ±6°, spinning spiral dizzy eyes (~0.83 turn/loop), four flickering amber/red bolts (5 Hz smooth fade in/out), sparks, ground discharge arcs |
| `pikachu-cg-happy.webp` | `states.attention` | 24 | 90 | 2160 | 239.8 KB | Happy double bounce (−2.6 units) with landing squash, cheek bursts, five staggered sparkles |
| `pikachu-cg-notification.webp` | `states.notification` | 24 | 100 | 2400 | 315.2 KB | Alert hop (−2.2 units) with pulse, two expanding pulse rings (double ring), four twinkles, 3-frame blink |
| `pikachu-cg-sleeping.webp` | `states.sleeping` | 28 | 140 | 3920 | 265.3 KB | Slumped −3.5° tilt, squash 0.955 + slow breathing, closed-eye arcs on matched yellow patches, three drifting z dots, wider shadow |
| `pikachu-cg-waking.webp` | `states.waking` | 20 | 90 | 1800 | 202.6 KB | Stretch (−0.55 units, stretch 1.06) then two small bounces with squash, four twinkles |
| `pikachu-cg-react-drag.webp` | `reactions.drag` | 18 | 90 | 1620 | 181.1 KB | Dangle tilt ±9° with vertical sway, eight amber/cream speed lines looping in/out; lifted shadow |
| `pikachu-cg-react-left.webp` | `reactions.clickLeft` (2500 ms) | 18 | 90 | 1620 | 180.5 KB | Recoil right (+2.1 units, +6.2°), left-cheek spark fan burst + double impact ring, 3-frame blink |
| `pikachu-cg-react-right.webp` | `reactions.clickRight` (2500 ms) | 18 | 90 | 1620 | 177.4 KB | Recoil left (−2.1 units, −6.2°), right-cheek spark fan burst + double impact ring, 3-frame blink |
| `pikachu-cg-react-double.webp` | `reactions.double` (3500 ms) | 22 | 90 | 1980 | 223.2 KB | Two bigger happy jumps (−3.0 units) with landing squash, staggered sparkles + cheek bursts |

Loop lengths are 1.1–3.9 s; the renderer's `timings` (`yawnDuration`, `wakeDuration`, `minDisplay`/`autoReturn`, idle-animation durations, `mouseIdleTimeout: 10000`, `mouseSleepTimeout: 60000`) still govern how long each visual is held. `wideHitboxFiles` lists the effect-heavy files (error, notification, conducting, juggling, sweeping, happy, react-double, react-drag); `sleepingHitboxFiles` lists `pikachu-cg-sleeping.webp`.

## Formats and playback notes

- **Format:** animated WebP (`RIFF/WEBP`, 512×512, 16–32 frames per file, per-frame delay, infinite loop, alpha preserved). No SVG, PNG, APNG, GIF or stray files in `assets/`.
- **Renderer path:** non-SVG state files play through the renderer's `<img>` channel (`needsObjectChannel` is false for non-SVG, `getAssetUrl` uses `sourceAssetsPath` → `../themes/pikachu-cg/assets`), and the normalized layout math styles the `<img>` with the same width/left/bottom as the v2 `<object>`. Crossfades between files use the `transitions` map in `theme.json`.
- **No eye tracking:** `theme.json` intentionally has **no `eyeTracking` block** (capability `eyeTracking: false`). A rasterized CG frame cannot translate or blink its eyes via markup, so the flat `pikachu` theme remains the one with live eye tracking. Spiral eyes (error), closed eyes (sleeping) and blink lids (awake clips) are baked into the frames instead; idle variations are body/FX animations.
- **Fixed pose:** the source render is one fixed pose (front 3/4, mouth open, extended left arm, raised paw, tail up-right). Ears and tail are part of the single raster image, so ear twitches, tail wags and sweeping are conveyed by whole-body motion plus FX rather than independently rigged parts.
- **Playback caveats:** animated WebP in `<img>` is decoded on the compositor; the renderer's low-power CSS/animation pause hooks apply to SVG documents, not to WebP playback. File sizes are 155–315 KB per file (5.83 MiB total), larger than single SVGs but bounded by 16–32 frames at 512 px quality 70 / alphaQuality 70.
- **Sounds:** `complete.mp3` / `confirm.mp3` resolve to the shared built-in theme sounds (`assets/sounds/`), same as the other built-in themes.