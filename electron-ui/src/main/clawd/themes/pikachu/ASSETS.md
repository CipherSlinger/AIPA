# Pikachu theme assets

## Authorization note

Pikachu is a character owned by its respective rights holders (The Pokémon Company / Nintendo / Creatures / GAME FREAK). The user states that they have obtained authorization to use the Pikachu character and requested this desktop-pet skin. This theme is bundled on that user-asserted basis; no official license file is included or claimed, and the user is responsible for the scope of that authorization.

`theme.json` records the same basis as:

```json
"license": "Used with user-asserted authorization for Pikachu (see ASSETS.md)"
```

## Canvas and eye tracking

- Every file is an animated vector SVG with `viewBox="-15 -25 45 45"` and root `width="360" height="360"`.
- The visible character (crown to sole) is centred on x = 7.5 with the feet on the baseline y = 15.6; `layout.contentBox` is `{ x: -4, y: -10, width: 23, height: 26 }`, `centerX: 7.5`, `baselineY: 15.6`.
- Eye-tracking ids (present in every file, consumed on `eyeTracking.states: ["idle"]`): `eyes-js` (eye group), `body-js` (body wrapper), `shadow-js` (ground shadow).
- Calibrated eye centre: x = 7.5, y = 3.8 → `eyeRatioX: 0.5`, `eyeRatioY: 0.64`, `maxOffset: 2`, `bodyScale: 0.2`, `shadowStretch: 0.12`, `shadowShift: 0.5`, `shadowOrigin: "7.5px 15.4px"`.
- Animation loops are 2–6 s and use CSS `@keyframes` inside each file (transform/opacity only; no SMIL, no scripts, no fonts).

## State / tier / reaction map

| State / tier / reaction | File | Motion summary |
| --- | --- | --- |
| idle (eye tracking) | `assets/pikachu-idle-follow.svg` | Breathing, alternating ear twitch, blink, tail sway, occasional cheek/tail sparks |
| thinking | `assets/pikachu-thinking.svg` | Drooped/cocked ears, upward glance, drifting thought motes, slow tail sway |
| working | `assets/pikachu-working-typing.svg` | Focused brows, alternating front-paw taps, cheek/paw sparks, rhythmic tail |
| juggling | `assets/pikachu-working-juggling.svg` | Two counter-rotating orbits of electric stars/bolts around the body, perked ears, waving arms |
| sweeping | `assets/pikachu-working-sweeping.svg` | Leaning body, wide tail sweep with speed arcs, dust puffs |
| error | `assets/pikachu-error.svg` | Spiral eyes, flattened mismatched ears, ±9.5° wobble, 1.25 Hz discharge pulses, wavy mouth |
| attention | `assets/pikachu-happy.svg` | Double happy hop, raised arms, open smile, cheek sparks and sparkles |
| notification | `assets/pikachu-notification.svg` | Abrupt ear perk, expanding electric pulse rings, tail jolt, alert mouth |
| carrying | `assets/pikachu-working-carrying.svg` | Both arms holding a generic round berry, waddle bounce and alternating feet |
| sleeping | `assets/pikachu-sleeping.svg` | Curled/sitting squash, closed arcs, flopped ears, still tail on the ground, drifting dot motes |
| waking | `assets/pikachu-waking.svg` | Full-body stretch, arms up, ears rising, eyes opening, static crackle |
| workingTiers 3 sessions | `assets/pikachu-working-building.svg` | Focused block-stacking with a lifting/dropping top block and impact sparks |
| workingTiers 2 sessions | `assets/pikachu-working-juggling.svg` | Shared juggling visual (see above) |
| workingTiers 1 session | `assets/pikachu-working-typing.svg` | Shared working visual (see above) |
| jugglingTiers 2 sessions | `assets/pikachu-working-conducting.svg` | Raised baton arm, alternating conducting waves, happy arcs, sparkles |
| jugglingTiers 1 session | `assets/pikachu-working-juggling.svg` | Shared juggling visual (see above) |
| idle animation: ear twitch | `assets/pikachu-idle-ear-twitch.svg` | Emphasised alternating ear flicks + blink + tail sway (4000 ms slot) |
| idle animation: look around | `assets/pikachu-idle-look.svg` | Eyes glance left, blink, glance right with ear follow (4200 ms slot) |
| idle animation: tail wag | `assets/pikachu-idle-tail-wag.svg` | Side-to-side tail wag, hip sway, ear bounce, sparkles (2400 ms slot) |
| reaction: drag | `assets/pikachu-react-drag.svg` | Widened eyes, ears pinned out, raised arms, dangling feet, tail swung low, motion lines |
| reaction: clickLeft | `assets/pikachu-react-left.svg` | Recoil right, left ear flick, left-eye wink, left cheek spark burst |
| reaction: clickRight | `assets/pikachu-react-right.svg` | Recoil left, right ear flick, right-eye wink, right cheek spark burst |
| reaction: double | `assets/pikachu-react-double.svg` | Two happy jumps, raised arms, open smile, sparkle burst, wagging tail |

## Palette

Yellow `#FFD93B` / `#F7C600` / `#E0A800`; ear tips & ink `#1a1a1a` / `#0c181c`; cheeks `#FF4D4D` / `#E63946`; brown `#9C6B30` / `#7A4E1D`; highlights `#ffffff`; shadow `#061014`. The carrying berry uses a generic blue-purple fruit with a green leaf so it does not resemble a branded item.

## Format rules

- Animated SVG only (no rasters, no `<image>`, no `<text>`/`<tspan>`, no external fonts, scripts, `@import`, or remote URLs).
- CSS animations are inline `<style>` blocks; every animation duration is within 2–6 s.
- All asset references are safe basenames in `assets/`; the asset filenames match `/^[A-Za-z0-9][A-Za-z0-9._-]{0,254}$/`.
- `miniMode.supported` is `false`; `sleepSequence.mode` is `"direct"` with both `sleeping` and `waking` files supplied.
