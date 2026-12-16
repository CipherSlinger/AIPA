# Pikachu Live theme assets

## Authorization note

Pikachu is a character owned by its respective rights holders (The Pokémon Company / Nintendo / Creatures / GAME FREAK). The user states that they have obtained authorization to use the Pikachu character and requested this desktop-pet skin. This theme is bundled on that user-asserted basis; no official license file is included or claimed, and the user is responsible for the scope of that authorization.

`theme.json` records the same basis as:

```json
"license": "Used with user-asserted authorization for Pikachu (see ASSETS.md)"
```

## What this theme is

`pikachu-live` is a **hand-built articulated SVG puppet**: there are no raster frames, no `<image>`, no scripts and no SMIL. Each of the 20 files is a self-contained SVG (`viewBox="-15 -25 45 45"`, `width="360" height="360"`) with an inline `<style>` block. Every body part is its own `<g>` with its own `transform-box: view-box` pivot, and motions compose through nested wrappers, so breathing, head tilt, ear flicks, arm taps, tail ripples and overlays can all run at once at 60 fps through compositor-friendly `transform`/`opacity` keyframes.

The proportions were measured from the official Pokémon HOME render `home_25.png` (512×512, front 3/4 pose) and mapped affinely so the rest pose occupies `x -6.82 … 21.81`, `y -13 … 16` — the same canvas box as the flat `pikachu` theme, so the renderer's normalized layout places it at the same size and feet baseline. The geometry itself is authored as clean Bézier paths with CG-style radial/linear gradients (light top-left, amber underside shading, highlight bands, no flat-only fills); one 0.22-unit ink outline (`#1a1a1a`, round joins) keeps parts crisp on both dark and light backgrounds.

## Rig: hierarchy and pivots

The DOM below is repeated in every file (state-specific extras are only overlays):

```
#shadow-js                      ground shadow (transform-origin 6px 16px; runtime eye-tracking scale/translate)
#body-js                        whole character (runtime eye-tracking translate; never animated itself)
  .pk-body-js-tilt              whole-figure lean / waddle / hop / drag swing (pivot 7.5px 16px)
    .pk-breathe                 breathing squash/scale + state bounce (pivot 7.5px 16px, the feet)
      #tail.pk-tail-root > #tail-1 (.pk-tail-1, rump 12.6px 6.2px, brown base)
        .pk-tail-2-wrap > #tail-2 (.pk-tail-2, 14.6px 4.1px, lightning zig)
          .pk-tail-3-wrap > #tail-3 (.pk-tail-3, 14.9px 1.1px, upper blade)
      .pk-arm-l-wrap > #arm-l    extended arm (shoulder 0px 5.1px); baton child in conducting
      .pk-feet > #feet-l (.pk-feet-l, 4.85px 13.6px) / #feet-r (.pk-feet-r, 13.4px 13px)
      #body.pk-torso-layer       pear torso + clipped gradients/shading (7.5px 14px)
      .pk-arm-r-wrap > #arm-r    tucked paw on the chest (7.3px 3.6px)
      #head.pk-head-layer        whole head + ears (neck 7.5px 2px)
        .pk-ear-l-wrap > #ear-l  long left ear (root -0.6px -6.7px)
        .pk-ear-r-wrap > #ear-r  long right ear (root 7.0px -6.2px)
        .pk-head-tilt            head tilt (7.2px 2.2px)
          .pk-head-nod           head nod / bob (7.2px 2.2px)
            .pk-head-shape       round head fill (radial gradient, highlight, amber shade, clipped ink outline)
            .pk-cheeks           two red cheek circles (clipped to head silhouette)
            .pk-cheek-spark-l/r  cheek sparkle (fill-box)
            #eyes-js             eye-tracking translate target (never CSS-animated itself)
              .pk-eyes-move      state glance translate (thinking / look / hit)
                .pk-eyes-open    open eyes; .pk-lid-l / .pk-lid-r blink via scaleY about each eye centre
                .pk-eyes-sleep   closed-eye arcs (sleeping)
                .pk-eyes-dizzy   white discs + counter-spinning spirals (error)
            .pk-nose             small dark nose
            .pk-mouth            per-state expression (open / happy / omega / o / shock / wavy / sleep)
      state overlays (inside .pk-breathe so they follow the body)
  world props (root level): juggling orbits, rings, blocks, bolts, dust, arcs, motion lines, sparkles
```

### Pivot notes (deviations from the brief's approximate values)

The brief's pivot numbers were approximate landmarks; the rig places every pivot at the anatomical joint of the drawn shape so rotation never detaches a limb. Actual CSS `transform-origin` values:

| Group | Pivot (viewBox units) | Note |
| --- | --- | --- |
| `#shadow-js` / `.pk-shadow-core` | `6px 16px` / own centre | matches flat theme `shadowOrigin: "6px 16px"` |
| `.pk-body-js-tilt`, `.pk-breathe` | `7.5px 16px` | feet baseline |
| `#tail-1` | `12.6px 6.2px` | rump root (inside torso edge, hidden by overlap) |
| `#tail-2` | `14.6px 4.1px` | brown-base / zig joint |
| `#tail-3` | `14.9px 1.1px` | zig / blade neck joint; the two pieces overlap by 1.2 units so rotation never opens a gap |
| `#arm-l` | `0px 5.1px` | shoulder at the torso edge; the brief's `(-6.5, 4.5)` is the hand tip, which is used only as an effect anchor (`-6.45, 5.75` tap spark, baton grip at `-6.2, 5.45`) |
| `#arm-r` | `7.3px 3.6px` | buried shoulder under the paw |
| `#head` / `.pk-head-tilt` / `.pk-head-nod` | `7.5px 2px` / `7.2px 2.2px` | neck base where the head overlaps the chest |
| `#ear-l` / `#ear-r` | `-0.6px -6.7px` / `7.0px -6.2px` | ear roots tucked behind the head silhouette (brief suggested `(-2.5,-8.5)` / `(11.5,-9.5)`, which lie along the ears rather than at the joint) |
| `#feet-l` / `#feet-r` | `4.85px 13.6px` / `13.4px 13px` | ankles under the body |
| `#eyes-js` inner `.pk-eyes-move` | `0.33px -3.9px` | eye midpoint; `.pk-lid-l` `-2.8px -3.5px`, `.pk-lid-r` `3.46px -4.3px` |
| `.pk-mouth` | `-0.3px -1.0px` | mouth centre |

`#eyes-js`, `#body-js` and `#shadow-js` are the runtime's eye-tracking targets (`setAttribute("transform", …)`), so all CSS animations live on their inner wrappers and the three ids themselves only carry `transition: transform 0.2s ease-out`.

## Eye tracking

- Eye centres (rest pose): left `(-2.80, -3.50)`, right `(3.46, -4.30)` → midpoint `(0.33, -3.90)`.
- `layout.contentBox = { x: -6.82, y: -13, width: 28.64, height: 29 }` (measured tight bounds of the idle pose: `-6.82 … 21.80`, `-13 … 15.93`; kept identical to the flat theme so normalized layout matches exactly).
- `eyeRatioX = (0.33 − (−6.82)) / 28.64 = 0.2497`, `eyeRatioY = (−3.90 − (−13)) / 29 = 0.3138`.
- `maxOffset: 2`, `bodyScale: 0.2`, `shadowStretch: 0.12`, `shadowShift: 0.5`, `shadowOrigin: "6px 16px"`, `states: ["idle"]`, `ids { eyes: "eyes-js", body: "body-js", shadow: "shadow-js" }`.
- Eye tracking runs only in `pikachu-live-idle-follow.svg` (the object channel), where `#eyes-js` is a plain translate target. Blink in that file is two independent eyelid groups scaling `scaleY` about each eye centre, so it composes with cursor tracking.

## Palette and gradients

| Element | Fill / gradient |
| --- | --- |
| Head | radial `#FFF58A → #FFE32E → #FFDD33 → #F2B928 → #E9AA20` (`pkHeadGrad`), amber corner shade (`pkHeadShade`), soft `#FFF9B8` top-left highlight |
| Torso | radial `#FFF27A → #FFE121 → #FFDD33 → #EDB02B` (`pkBodyGrad`), `pkBodyShade` bottom-right, clipped highlight ellipse |
| Ears | linear `#FFEE5C → #FFDD33 → #F0B429` (`pkEarGrad`), black tips `#303030 → #161616 → #050505` (`pkTipGrad`, ~30 % of each ear, clipped to the ear silhouette) |
| Arms / feet | linear `#FFF06A → #FFDD33 → #EDB02B` (`pkArmGrad`) |
| Tail | `pkTailGrad` `#FFF06A → #FFDD33 → #F0B429`; brown base `#8B5230 → #7A4820 → #5E3414` (`pkTailBaseGrad`) |
| Cheeks | radial `#FF6558 → #E63630 → #C41F2B` (`pkCheekGrad`) with soft highlight |
| Eyes | `#141414` black ovals, white highlights (`#ffffff`) |
| Mouth / tongue | `#8C2C26` interior, `#FF9A8C` tongue, ink `#1a1a1a` |
| Ink outline | `#1a1a1a`, 0.22 stroke, round joins (0.2 on tail pieces) |
| Shadow | radial `#061014` 0.55 → 0.28 → 0 (`pkShadowGrad`) |
| Berry / props | berry `#a6a8ff → #6b6fe0 → #343a94` + `#4fae4a` leaf; sparks/twinkles `#FFDD33` / `#FFF3A0` with `#EDB02B` stroke; error bolts `#ffb300` / `#e50012`; dust `#fff8e1` / `#b8a06a` |

## Files (20 SVG)

All files loop seamlessly; every `animation` shorthand uses a 2–6 s `infinite` duration and animates only `transform`/`opacity`. Delays are either negative (staggered phase) or short positives.

| File | Role | Animations (parts) | Size |
| --- | --- | --- | ---: |
| `pikachu-live-idle-follow.svg` | `states.idle` (eye tracking, object channel) | breathe 4 s; head tilt 5.2 s + nod 3.6 s; ear-l twitch 4.6 s, ear-r twitch 5.4 s (different rhythms); arm-l 3.6 s, arm-r 2.9 s sway; 3-seg tail ripple 3.2 s (staggered −0.28/−0.56 s); blink 4.2 s; feet micro-shift 5.6/6 s; cheek sparkle 4.8/5.2 s; cheek pulse 4 s | 24.6 KB |
| `pikachu-live-thinking.svg` | `states.thinking` | head tilt −4°…−6.5°; ear-l perked, ear-r drooped; `eyes-move` glances up-left / up-right; mouth `o`; tail slow ripple 4.6 s; three thought bubbles rising/fading 4.6 s; blink 4.6 s | 23.9 KB |
| `pikachu-live-working-typing.svg` | `states.working`, tier 1 | head nod rhythm 2 s; arm-l / arm-r alternating taps 2 s (delayed −1 s); tap sparks at both paws; brisker tail ripple 2 s; body lean 4 s; cheek/tail twinkle; blink 5.2 s | 24.4 KB |
| `pikachu-live-working-building.svg` | `workingTiers` 3 sessions, `clawd-working-debugger.svg` | all typing animations + three-block stack on the right: top block lifts/drops 4 s, impact star burst synced to landing | 25.5 KB |
| `pikachu-live-working-juggling.svg` | `states.juggling`, tier 2/1 | two 4-shard lightning orbits counter-rotating (r 15, 3 s cw; r 12, 2.6 s ccw); ears perked; head bob 3 s; both arms raised; tail ripple; shard glow 3 s; blink 5 s | 25.7 KB |
| `pikachu-live-working-conducting.svg` | `jugglingTiers` 2 sessions | arm-l waves 2.4 s with a baton pivoting at the hand (extra ±14°…16°); two conducting arcs on the left; head sway; body sway; tail sway; ears alternate; blink 4.8 s | 24.4 KB |
| `pikachu-live-working-sweeping.svg` | `states.sweeping` | body lean ±4.5° 3.2 s; 3-segment tail sweeps wide (−15°/17° + staggered 2/3) 3.2 s; head counter-tilt; sweep arcs on the right; four dust puffs at the feet; blink 5 s | 24.1 KB |
| `pikachu-live-working-carrying.svg` | `states.carrying` | waddle rock ±4.5° with bounce 2.4 s; head bob; berry bobs with two front paws; arm-l / arm-r rotate inward 2.4 s; feet alternate lift; tail sway; blink 4.8 s | 24.5 KB |
| `pikachu-live-error.svg` | `states.error` | ears flattened/drooped (ear-l −34…−28°, ear-r +38…+32°); head shake ±7° decaying 3.2 s; dizzy spiral eyes (counter-rotating 2.4 s / 3.2 s); wavy mouth; arm droop; tail droop; five amber/red flicker bolts, four pulses per 3.2 s cycle = 1.25 Hz (≤ 2 Hz) | 25.5 KB |
| `pikachu-live-happy.svg` | `states.attention` | double hop with landing squash 2.4 s; ears upright and bouncing; arms up/out waving; big open smile; tail wag ±10–20°; cheek spark bursts both sides 2.4 s; five twinkles; shadow shrink; happy eye pulse; blink 4.8 s | 28.1 KB |
| `pikachu-live-notification.svg` | `states.notification` | ears shoot up 2.4 s; head jolt; alert hop; wide eyes (scale 1.12–1.2); shock mouth; two expanding pulse rings (r 13.5, delayed half-cycle); tail 3-seg jolt; arm fling; blink 4.8 s | 25.2 KB |
| `pikachu-live-sleeping.svg` | `states.sleeping` | body squash breathing 4.8 s (scale 1.03×0.95 ↔ 1.05×0.93); head drooped onto the body (−9°…−11°, translated −0.6, +1.55); ears flopped (−30°/−24° and +32°/+38°); closed-eye arcs; tail curled low; wider pulsing shadow (rx 8.2); three drifting z dots 4.8 s | 22.5 KB |
| `pikachu-live-waking.svg` | `states.waking` | 3 s cycle: drooped head lifts with overshoot, ears rise, eyes 35 % → 116 % → 100 % and back to half-open at loop end, body stretches, arms reach, tail uncurls, sparkles; seamless 0 %=100 % half-open pose | 24.1 KB |
| `pikachu-live-idle-ear-twitch.svg` | `idleAnimations[0]` (4000 ms) | left ear rapid 4-flick + late flick 4 s; right ear small counter-flicks; head micro-reaction; tail ripple; arm/feet idle sway; cheek sparkles; blink 4 s | 23.0 KB |
| `pikachu-live-idle-look.svg` | `idleAnimations[1]` (4200 ms), `clawd-idle-reading.svg` | head + body look left (−4.5° / −1.6°, −0.3 px) then right (+4.5° / +1.6°); `eyes-move` ±1.35 px; ears follow with phase lag; tail counter-sway; triple blink 4.2 s | 24.1 KB |
| `pikachu-live-idle-tail-wag.svg` | `idleAnimations[2]` (2400 ms) | fast tail wave: tail-1 ±14°, tail-2 ±17–19° (−0.15 s), tail-3 blade ±24–28° (−0.3 s); hip sway ±1.8°; head counter-tilt; ears bounce; arm swing; alternating feet; tail twinkles; blink 4.8 s | 23.7 KB |
| `pikachu-live-react-drag.svg` | `reactions.drag` | whole-body swing ±8° around feet 2 s; ears pinned back (−32°/−23°, +32°/+23°); limbs trailing (arm-l −34…−20°, arm-r +24…+38°, feet dangling); tail swung low; wide eyes; 7 motion lines; small lifted shadow | 23.6 KB |
| `pikachu-live-react-left.svg` | `reactions.clickLeft` (2500 ms) | head/ears turn left (−8°, ears −16°/−10°), eyes glance left, body recoils right (+0.9 px, +2.5°), arm recoil, left cheek spark burst 2.5 s, left-eye wink, tail flick | 24.7 KB |
| `pikachu-live-react-right.svg` | `reactions.clickRight` (2500 ms) | mirrored: head/ears turn right (+8°, +10°/+16°), body recoils left (−0.9 px, −2.5°), right cheek spark burst, right-eye wink, arm recoil, tail flick (ears +10°/+16°) | 24.6 KB |
| `pikachu-live-react-double.svg` | `reactions.double` (3500 ms) | two hops with squash (3.5 s), ears bouncing, arms up, happy open mouth, tail wag ±10–22°, cheek bursts + five twinkles, shadow shrink; blink 5 s | 28.1 KB |

`theme.json` mirrors the flat `pikachu` manifest (same states/tiers/idleAnimations/displayHintMap/timings/hitBoxes/wideHitboxFiles/sleepingHitboxFiles/reactions/sounds/objectScale, `miniMode.supported: false`, `sleepSequence.mode: "direct"`), adds the eye-tracking block and the top-level `transitions` map keyed by all 20 SVG files: `{ in: 180, out: 180 }` for state/tier/idle files and `{ in: 100, out: 180 }` for the four reactions.

## Animation and rendering notes / limits

- **Composition:** each part uses nested wrappers (for example body tilt → breathe → part wrappers, head tilt → nod → features, tail-1 → tail-2 → tail-3). No element carries two conflicting transform animations, and no keyframe touches any property except `transform` and `opacity`.
- **Tail chain:** the yellow lightning bolt is one measured polygon split at the zig/blade neck; both cuts are shifted ±0.6 units so the blade overlaps the zig by 1.2 units, and the blade is drawn on top, keeping the joint closed under the staggered ±10–20° rotations. The lower yellow foot interleaves with the brown base spikes.
- **Blink:** eyelid groups (`#eyes-js .pk-lid-l` / `.pk-lid-r`) scale `scaleY(1 → 0.08 → 1)` about each eye's own centre, so left/right eyes can also wink independently (react-left/right). `error` and `sleeping` replace the open eyes with spirals / closed arcs.
- **Head/torso seam:** the head and torso are separate articulated parts; the part of the head's lower ink contour inside the torso silhouette is masked (`pkHeadStrokeClip`) so the yellow neck blends into the chest for any head tilt while the chin still overlaps the arm/paw.
- **Arms:** `arm-l` is the reference's long extended arm; `arm-r` is a short tucked paw on the chest. For **carrying**, the berry is drawn in front of the belly with two front-paw ellipses gripping it (as in the flat theme) while `arm-l` folds inward and `arm-r` rotates down; the extended left arm cannot physically reach the belly centre without detaching, so the paws sell the hold. In **conducting**, the baton is a child of `#arm-l` at the hand and adds a secondary rotation. In **happy / react-double**, both arms rotate up/out around their shoulder pivots.
- **Juggling** orbits are root-level (`#pk-props-juggling`) and centered on `(7, 1.5)`; the outer orbit has radius 15 and the inner 12, within the `wide` hitbox.
- **Eye tracking** is declared for `idle` only. The idle-follow SVG has no animation on `.pk-eyes-move` so the cursor translate is clean; its blink lives on the lids and its breathing/part loops run independently.
- **Rendering channels:** `theme.json` does not force a channel; the renderer loads idle through `<object>` (eye tracking) and other SVGs through `<img>` by default. Both channels were verified to run all CSS animations; every file also works when loaded through `<object>` (`contentDocument` exposes `#eyes-js`, `#body-js`, `#shadow-js` and `getAnimations()`).
- **Sounds:** `complete.mp3` / `confirm.mp3` resolve to the shared built-in sounds in `assets/sounds/`, same as the other built-in themes.
