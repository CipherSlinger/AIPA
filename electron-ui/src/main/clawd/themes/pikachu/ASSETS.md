# Pikachu theme assets

## Authorization note

Pikachu is a character owned by its respective rights holders (The Pokémon Company / Nintendo / Creatures / GAME FREAK). The user states that they have obtained authorization to use the Pikachu character and requested this desktop-pet skin. This theme is bundled on that user-asserted basis; no official license file is included or claimed, and the user is responsible for the scope of that authorization.

The artwork in `assets/` is a vector rebuild of the official Dream World Pikachu artwork (54-path flat vector reference), used on the same user-asserted authorization basis. The reference paths were embedded verbatim (only uniformly scaled and translated) rather than hand-redrawn.

`theme.json` records the same basis as:

```json
"license": "Used with user-asserted authorization for Pikachu (see ASSETS.md)"
```

## Canvas and eye tracking

- Every file is an animated vector SVG with `viewBox="-15 -25 45 45"` and root `width="360" height="360"`.
- Master derivation: the Dream World reference `viewBox="-0.75 -0.25 134.7 169.1"` is transformed with uniform scale `0.1538` (169.1 × 0.1538 = 26.008 units tall), `translateX = 7.5 − 66.6 × 0.1538 = −2.74308` (reference horizontal centre 66.6 → canvas x = 7.5), and `translateY = 16 − 168.85 × 0.1538 = −9.96913` (reference lowest foot point → y = 16). Every path coordinate is baked through that transform so the master uses the reference's own fills and outline weights.
- Master silhouette bounds: x `-2.858 … 17.858`, y `-10.008 … 16.0` (width 20.72, height 26.01). `layout.contentBox` is `{ x: -2.86, y: -10.01, width: 20.72, height: 26.01 }`, `centerX: 7.5`, `baselineY: 16`.
- Named groups present in every file: `eyes-js` (wraps the two black eye ovals + white highlights; inner `.pk-eyes-open`/`.pk-eye-l`/`.pk-eye-r` for blink/wink/wide; alternate closed/dizzy eyes live inside it when shown), `body-js` (wraps the whole character), `shadow-js` (soft `#061014` ground-shadow ellipse at `cx=5.13, cy=16.05`). Inside the body, `.pk-tail` wraps the reference tail paths (brown base, yellow bolt, shades, shared tail outline), `.pk-arm-r` wraps the raised arm paths (fill, shade, outline, knuckle line), and `.pk-motion` wraps pose/state transforms. `pk-props-*` overlays sit outside `body-js`.
- Calibrated eye centre (midpoint of the two transformed black eye ovals): x = 4.159, y = −0.185 → `eyeRatioX: 0.4257`, `eyeRatioY: 0.5514`; per-eye centres: left (1.356, 0.659), right (6.962, −1.029). Tracking config: `maxOffset: 2`, `bodyScale: 0.2`, `shadowStretch: 0.12`, `shadowShift: 0.5`, `shadowOrigin: "5.13px 16px"`.
- Animation loops are 2–6 s and use CSS `@keyframes` inside each file (transform/opacity only; no SMIL, no scripts, no fonts).
- Arm pose (v1.3.0): in every state except the celebration states (`pikachu-happy.svg`, `pikachu-react-double.svg`) the raised arm group `.pk-arm-r` is rotated 98° around its shoulder so the hand rests across the belly. In the reference the waving arm overlapped the right cheek and merged with the head silhouette, which made the head read as misshapen at pet size; lowering it restores the clean round head. Celebration states keep the raised arm.
- Presentation pass (v1.2.0): every file wraps its master in `<g id="pk-scale" transform="translate(7.5 16) scale(1.12) translate(-7.5 -16)">` so the figure reads larger in the 128 px pet window; the yellow is softened to `#ffd23c` (shade `#edb02b`) and outline paths carry a `0.22`-unit same-colour stroke for a bolder line. `contentBox`, hitboxes and `shadowOrigin` in `theme.json` are scaled through the same transform; eye ratios are unchanged.
- Hitboxes: `default { x: -3.2, y: -10.4, w: 21.4, h: 26.6 }` covers the silhouette; `sleeping { x: -4.2, y: -8.8, w: 22.8, h: 25.0 }` covers the squashed pose (`scaleY 0.94`) and wider shadow; `wide { x: -10, y: -13, w: 34, h: 32 }` covers effects for the files in `wideHitboxFiles`.

## State / tier / reaction map

| State / tier / reaction | File | Motion summary |
| --- | --- | --- |
| idle (eye tracking) | `assets/pikachu-idle-follow.svg` | Gentle breathing (~1.5%), blink, tail sway, raised-arm wave, occasional cheek sparks |
| thinking | `assets/pikachu-thinking.svg` | `eyes-js` glance up-side, slow body sway, rising thought bubbles and twinkles, soft tail/arm motion |
| working | `assets/pikachu-working-typing.svg` | Forward lean, raised-arm tap wiggle, cheek/tail sparks and hand tap sparks |
| juggling | `assets/pikachu-working-juggling.svg` | Two counter-rotating orbits of electric shards around the body, gentle sway, arm wave, cheek twinkles |
| sweeping | `assets/pikachu-working-sweeping.svg` | Wide tail sweep + opposite body lean, sweep arcs, left/right dust puffs |
| error | `assets/pikachu-error.svg` | Original eye paths hidden, rotating spiral eyes shown, ±8° body wobble, amber/red discharge flicker at 1 Hz (≤2 Hz) |
| attention | `assets/pikachu-happy.svg` | Happy bounce, big raised-arm wave, tail wag, sparkles and cheek sparks |
| notification | `assets/pikachu-notification.svg` | Alert stretch, tail jolt, wide eyes, two expanding pulse rings, twinkle |
| carrying | `assets/pikachu-working-carrying.svg` | Generic blue berry with green leaf held in front of the belly by two paws, waddle bounce, arm hold, tail sway |
| sleeping | `assets/pikachu-sleeping.svg` | Closed-eye arcs replacing eyes, `scaleY 0.94` lowered pose, relaxed sway, drifting z dots, wider pulsing shadow |
| waking | `assets/pikachu-waking.svg` | Bounce up, eyes opening wide, arm stretch, twinkles |
| workingTiers 3 sessions | `assets/pikachu-working-building.svg` | Typing base + stacking blocks with a lifting/dropping top block and impact starbursts |
| workingTiers 2 sessions | `assets/pikachu-working-juggling.svg` | Shared juggling visual (see above) |
| workingTiers 1 session | `assets/pikachu-working-typing.svg` | Shared working visual (see above) |
| jugglingTiers 2 sessions | `assets/pikachu-working-conducting.svg` | Raised arm becomes a waving baton arm; baton tip sparks and conducting arcs |
| jugglingTiers 1 session | `assets/pikachu-working-juggling.svg` | Shared juggling visual (see above) |
| idle animation: ear twitch | `assets/pikachu-idle-ear-twitch.svg` | Quick alert perk/twitch of the upper body (ears are part of the reference head path), tail flick, blink, cheek sparks (4000 ms slot) |
| idle animation: look around | `assets/pikachu-idle-look.svg` | Eyes glance left, blink, glance right with gentle body lean and twinkles (4200 ms slot) |
| idle animation: tail wag | `assets/pikachu-idle-tail-wag.svg` | Side-to-side tail wag, hip sway, arm wave, tail sparkles (2400 ms slot) |
| reaction: drag | `assets/pikachu-react-drag.svg` | Tilt/dangle sway, tail swung low, wide eyes, big arm wave, motion lines |
| reaction: clickLeft | `assets/pikachu-react-left.svg` | Recoil right, left-eye wink, tail flick, left cheek spark burst |
| reaction: clickRight | `assets/pikachu-react-right.svg` | Recoil left, right-eye wink, tail flick, right cheek spark burst |
| reaction: double | `assets/pikachu-react-double.svg` | Two happy jumps, big arm wave, tail wag, sparkle burst |

## Palette

Reference fills: body yellow `#ffe100`; shade `#f9be00`; outline/ink `#0d131a`; cheeks `#e50012`; mouth interior `#b50005` / `#e50012`; brown tail base `#763a00` / `#542400`; eye highlights `#ffffff`; ground shadow `#061014`. Overlays reuse the same yellow/amber/ink/white palette plus amber `#ffb300` and red `#e50012` for error discharge; the carrying berry is a generic blue-purple fruit (`#8a8cf0` → `#343a94`) with a green leaf (`#4fae4a`) so it does not resemble a branded item.

## Format rules

- Animated SVG only (no rasters, no `<image>`, no `<text>`/`<tspan>`, no external fonts, scripts, SMIL animations, `@import`, or remote URLs).
- CSS animations are inline `<style>` blocks; every animation duration is within 2–6 s.
- All asset references are safe basenames in `assets/`; the asset filenames match `/^[A-Za-z0-9][A-Za-z0-9._-]{0,254}$/`.
- `miniMode.supported` is `false`; `sleepSequence.mode` is `"direct"` with both `sleeping` and `waking` files supplied.
