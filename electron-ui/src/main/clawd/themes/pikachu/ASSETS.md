# Pikachu theme assets

## Authorization note

Pikachu is a character owned by its respective rights holders (The Pokémon Company / Nintendo / Creatures / GAME FREAK). The user states that they have obtained authorization to use the Pikachu character and requested this desktop-pet skin. This theme is bundled on that user-asserted basis; no official license file is included or claimed, and the user is responsible for the scope of that authorization.

The artwork in `assets/` is a flat-colour vector trace of the official Pokémon HOME 3D Pikachu render (`home_25.png`, 512×512, front-facing, round head, big eyes, open smile and waving paw), used on the same user-asserted authorization basis. The render was quantised to a small flat palette and vectorised with VTracer (`v-one.svg`); the silhouette was traced separately as a binary mask (`home2-sil.svg`). The trace paths were then baked into the 45×45 canvas and combined with a dark outline pass; no hand-redrawing of the character was done beyond colour normalisation, removal of one ear-edge trace artifact and removal of the body cutout holes described below.

`theme.json` records the same basis as:

```json
"license": "Used with user-asserted authorization for Pikachu (see ASSETS.md)"
```

## Source and master derivation (v2.0.0)

- Source trace: `v-one.svg` in the 1024×1024 space, 17 traced paths with per-path `translate(...)`; fill bounds x `122 … 901`, y `118 … 907` (780×790 px). The separate silhouette trace `home2-sil.svg` has the same bounds; its 8-px stroke is the outline reference.
- Clean-up before baking:
  - The body yellow path contained cutout sub-paths for the eyes, right cheek and mouth. Only the outer body contour was kept so the yellow under the eyes is solid and `eyes-js` can translate, blink and be replaced by closed/spiral eyes without revealing holes.
  - A stray thin brown sliver along the right ear tip edge was removed; the small brown tail-base fragments were merged onto the single tail-base brown `#7A4820`.
  - Fill colours were normalised to the palette below (all dark trace inks → `#1a1a1a`, eye highlights → `#ffffff`, body yellow → `#FFDD33`, mouth → `#8C2C26`).
- Transform maths (uniform scale, 2-decimal rounding through `svgpath`):
  - Target figure height 29.0 units including the 0.22-unit outline:
    `s = (29.0 − 0.22) / (907 − 118) = 0.0364766`.
  - Horizontal centre: source mid-x `(122 + 901) / 2 = 511.5` → canvas x 7.5:
    `tx = 7.5 − s × 511.5 = −11.1578`.
  - Feet baseline: source bottom y 907 → canvas y `16 − 0.11` (so the outline's outer edge lands on y = 16):
    `ty = (16 − 0.11) − s × 907 = −17.1942`.
  - Baked coordinate: `x' = tx + s·x`, `y' = ty + s·y`, applied after each path's original `translate(...)`.
- Master bounds including outline: x `−6.82 … 21.82` (width 28.64), y `−13.00 … 16.00` (height 29.00). `layout.contentBox = { x: −6.82, y: −13, width: 28.64, height: 29 }`, `centerX: 7.5`, `baselineY: 16`.
- Outline: the trace's silhouette stroke is 8 px in 1024 space (≈0.29 units at `s`); the theme uses 0.22 units to match the previous bold line weight. It is implemented as an ink pass: every silhouette-contributing fill path is painted solid `#1a1a1a` with a 0.22 round-join stroke *behind* the colour fills (whose union outlines the same silhouette), so the body and the tail group each carry their own outline while animating.

## Groups, ids and eye tracking

- Every file has `viewBox="-15 -25 45 45"`, root `width="360" height="360"` and:
  - `#shadow-js` — soft ground shadow ellipse `cx=6, cy=16.05, rx=7.6, ry=1.15` (sleeping: `rx=8.2, ry=1.25`), fill `url(#pkShadowGrad)` (`#061014` 0.55 → 0). `transform-origin: 6px 16px`; `shadowOrigin: "6px 16px"`.
  - `#body-js` — the whole character: `pk-breathe` → `pk-motion` containing:
    - `.pk-tail` — outline pass + fills for the yellow lightning bolt and brown tail base; pivot `12.2px 5.6px`.
    - `.pk-ink` — outline pass for body, ears, cheeks and mouth.
    - body yellow, black ear tips, cheeks, mouth and tongue fills.
    - `#eyes-js` → `.pk-eyes-move` → `.pk-eyes-open` → `.pk-eye-l` / `.pk-eye-r` (black eye path + white highlight path; `pk-eye-l`/`pk-eye-r` are also the blink/wink units). Special eyes sit inside `#eyes-js` after the open eyes: `.pk-eyes-dizzy` (error) and `.pk-eyes-sleep` (sleeping).
    - state overlays that should move with the body (sparks, twinkles, bubbles, berry, baton, bolts).
  - Root-level props outside `#body-js`: `pk-props-building`, `pk-props-juggling`, `pk-props-conducting`, `pk-props-sweeping`, `pk-props-notification`, `pk-props-drag`.
- There is no `.pk-arm-r` group in v2: in the flat trace both the extended left arm and the raised right paw are fused into the yellow body path, so forcing a separate arm would require breaking the drawing. Arm-style actions are conveyed with body lean/wiggle, a front berry/paw group (carrying), a baton group attached at the left hand (conducting) and tap sparks near the left hand (typing). `.pk-tail` is cleanly separable and is used for tail sway/wag/jolt.
- Eye centres (bbox centre of each transformed black eye): left `(−2.659, −3.516)`, right `(3.469, −4.318)`; midpoint `(0.405, −3.917)`. Relative to `contentBox`: `eyeRatioX = (0.405 − (−6.82)) / 28.64 = 0.2522`, `eyeRatioY = (−3.917 − (−13)) / 29 = 0.3132`. CSS origins: `.pk-eyes-move` / `.pk-eyes-open` `0.405px −3.917px`, `.pk-eye-l` `−2.659px −3.516px`, `.pk-eye-r` `3.469px −4.318px`.
- Tracking config: `maxOffset: 2`, `bodyScale: 0.2`, `shadowStretch: 0.12`, `shadowShift: 0.5`. `#eyes-js` takes the runtime `translate(dx, dy)` attribute (`transition: transform 0.2s`); animation transforms live only on inner groups so they never override the tracking attribute.

## Hitboxes

- `default { x: -7.2, y: -13.4, w: 29.5, h: 29.6 }` — silhouette plus a small margin, covers props up to the feet.
- `sleeping { x: -8, y: -11.6, w: 31, h: 28 }` — squashed pose (`scaleY 0.94`, top ≈ −11.3), wider shadow and tail.
- `wide { x: -13, y: -17, w: 40, h: 37 }` — covers effect extents for `wideHitboxFiles` (error bolts, notification rings r≈13.5 expanding ×1.25, juggling orbits r=16.2, sweeping arcs to x≈26, happy/react-double sparkles, react-drag motion lines, conducting baton arcs).
- `wideHitboxFiles` and `sleepingHitboxFiles` are unchanged from v1.3.

## State / tier / reaction map

All loops are 2–6 s and use CSS `@keyframes` inside each file (transform/opacity only; no SMIL, scripts, fonts or text).

| State / tier / reaction | File | Motion summary |
| --- | --- | --- |
| idle (eye tracking) | `assets/pikachu-idle-follow.svg` | Breathing (1.5%), blink (4 s, starts open), slow tail sway ±3°, occasional cheek sparkles; `eyes-js` eye tracking active |
| thinking | `assets/pikachu-thinking.svg` | Eyes glance up-side via `pk-eyes-move`, slow body sway ±1.8°, rising thought bubbles, ear twinkles |
| working | `assets/pikachu-working-typing.svg` | Focused forward lean/wiggle (3–4.5°), tail sway, cheek/tail sparks, hand-tap sparks by the left arm, twinkle |
| juggling | `assets/pikachu-working-juggling.svg` | Two counter-rotating orbits of white lightning shards (r≈13.5 and r≈10.8 around the body), gentle sway, cheek twinkles |
| sweeping | `assets/pikachu-working-sweeping.svg` | Body lean ±2.4° with wide tail sweep, sweeping arcs on the right, dust puffs at both feet |
| error | `assets/pikachu-error.svg` | Open eyes hidden, rotating spiral dizzy eyes at the eye centres, ±8° wobble, amber/red discharge flicker at 1 Hz (≤2 Hz) |
| attention | `assets/pikachu-happy.svg` | Happy double bounce, tail wag ±10°, sparkles and cheek sparks, happy eye squint/blink |
| notification | `assets/pikachu-notification.svg` | Two expanding pulse rings around the body, alert stretch, wide eyes (scale up), tail jolt, twinkles |
| carrying | `assets/pikachu-working-carrying.svg` | Generic blue-purple berry with green leaf held in front of the belly by two paws, waddle bounce, tail sway |
| sleeping | `assets/pikachu-sleeping.svg` | Closed-eye arcs at the eye centres, `scaleY 0.94` squash, relaxed sway, drifting z dots, wider pulsing shadow |
| waking | `assets/pikachu-waking.svg` | Bounce up, eyes open (scaleY 0.3 → 1.16 → 1), stretch twinkles |
| workingTiers 3 sessions | `assets/pikachu-working-building.svg` | Typing lean + stacking blocks to the right of the body with lifting/dropping top block and impact starbursts |
| workingTiers 2 sessions | `assets/pikachu-working-juggling.svg` | Shared juggling visual |
| workingTiers 1 session | `assets/pikachu-working-typing.svg` | Shared working visual |
| jugglingTiers 2 sessions | `assets/pikachu-working-conducting.svg` | Baton held at the left hand waving ±12°, conducting arcs to the left, baton-tip sparkles, gentle body sway |
| jugglingTiers 1 session | `assets/pikachu-working-juggling.svg` | Shared juggling visual |
| idle animation: ear twitch | `assets/pikachu-idle-ear-twitch.svg` | Quick perk/twitch of the upper body (ears are part of the head path), tail flick, blink, cheek sparkles (4000 ms) |
| idle animation: look around | `assets/pikachu-idle-look.svg` | Eyes glance left then right via `pk-eyes-move`, blink, gentle body lean, ear twinkles (4200 ms) |
| idle animation: tail wag | `assets/pikachu-idle-tail-wag.svg` | Side-to-side tail wag ±10°, hip sway ±2°, tail sparkles (2400 ms) |
| reaction: drag | `assets/pikachu-react-drag.svg` | Tilt/dangle sway, tail swung low, wide eyes, motion lines |
| reaction: clickLeft | `assets/pikachu-react-left.svg` | Recoil right, left-eye wink, tail flick, left cheek spark burst |
| reaction: clickRight | `assets/pikachu-react-right.svg` | Recoil left, right-eye wink, tail flick, right cheek spark burst |
| reaction: double | `assets/pikachu-react-double.svg` | Two happy jumps, tail wag, sparkles and cheek sparks |

## Palette

Character: body yellow `#FFDD33`; outline/ink `#1a1a1a`; cheeks `#E63630`; mouth interior `#8C2C26`; tongue `#FF9A8C`; brown tail base `#7A4820`; eye highlights `#FFFFFF`; ground shadow `#061014`. Overlays reuse the same yellow/ink/white palette plus amber `#EDB02B`; error discharge uses amber `#ffb300` and red `#e50012`; dust puffs use `#fff8e1` / `#b8a06a`; the carrying berry is a generic blue-purple fruit (`#8a8cf0` → `#5157c4` → `#343a94`) with a green leaf (`#4fae4a`) so it does not resemble a branded item.

## Format rules

- Animated SVG only (no rasters, no `<image>`, no `<text>`/`<tspan>`, no external fonts, scripts, SMIL animations, `@import`, or remote URLs).
- CSS animations are inline `<style>` blocks; every animation duration is within 2–6 s and animates transform/opacity only.
- All asset references are safe basenames in `assets/`; the asset filenames match `/^[A-Za-z0-9][A-Za-z0-9._-]{0,254}$/`.
- `miniMode.supported` is `false`; `sleepSequence.mode` is `"direct"` with both `sleeping` and `waking` files supplied.
