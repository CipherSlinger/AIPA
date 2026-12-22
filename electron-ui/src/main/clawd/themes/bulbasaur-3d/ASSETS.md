# Bulbasaur 3D theme assets

## Authorization note

Bulbasaur is a character owned by its respective rights holders (The Pokémon Company / Nintendo / Creatures / GAME FREAK). The user states that they have obtained authorization to use the Bulbasaur character and requested this desktop-pet skin. This theme is bundled on that user-asserted basis; no official license file is included or claimed, and the user is responsible for the scope of that authorization.

`theme.json` records the same basis as:

```json
"license": "Used with user-asserted authorization for Bulbasaur (see ASSETS.md)"
```

## Source model

- **Provenance:** `bulbasaur.glb` (542 KB, glTF 2.0 binary, sha256 `f858e644251443d4011ef4b3c01f119d732307a3e6658c6cc60db51fd4e72eb4`) from the public `fchapoulliep/3dpokedex` model repository — a Pokémon-HOME-style rigged, skinned PBR model. The GLB itself is **not** shipped in the theme; only frames rendered from it are shipped.
- **Structure:** one skinned mesh (`Object_3001`, 2,851 vertices) with 3 primitives / 3 materials (`001Eye1`, `001BodyB1`, `001BodyA1`), 3 embedded WebP base-colour textures, 56-joint skeleton. `KHR_draco_mesh_compression` + `EXT_texture_webp` — decoded by `GLTFLoader` + `DRACOLoader` (`three/examples/jsm/libs/draco/gltf/`).
- **Bones:** `GLTF_created_0_rootJoint → pm0001_00_4 → Origin_5 → Waist_6 → {Spine1_23 → Spine2_49 → {Head_50 → {Jaw_52, LEar_54, REar_56}, LShoulder_59 → LArm_60 → LForeArm_61 → LHand_62 → LFinger_63, RShoulder_65 → RArm_66 → RForeArm_67 → RHand_68 → RFinger_69}, Feeler_24 (bulb)}, Hips_8 → {LHips_9 → LThigh_10 → LLeg_11 → LFoot_12 → LToe_13, RHips_15 → RThigh_16 → RLeg_17 → RFoot_18 → RToe_19}}`, plus skin helper joints `pm0001_00_BodySkin_71`, `LTutaSkin_75`, `RTutaSkin_77`, `IrisSkin_73`. The `L/RFeelerC01…10` tentacle chain is **unskinned** and carries a huge parent translation (~3×10⁵ units) in the GLB; the generator normalizes its root so world matrices stay finite (it is never rendered). There are **no eyelid bones** — the eyes sit on the head mesh (red iris + cream sclera are part of the head primitives); blinks/expressions are expressed through head tilts, body squash, ears, bulb and FX instead of a lid overlay.
- **Orientation / scale:** model faces +Z, origin at the feet, 0.781 units tall (bounds x ±0.306, y 0–0.781, z −0.409…0.525; the bulb sits behind the head toward −Z). No eyeball bones: the `001Eye1` primitive is skinned to `Head_50`.
- **Native clips (in-place, seconds):** `model_skeleton|001aidle` 1.667 (breathing loop), `001fight_b` 1.75, `001fight_d` 2.625, `001jump_e` 0.75 (starts airborne, lands ~u 0.13, eases to idle), `001jump_l` 0.75 (airborne static), `001jump_s` 0.542 (airborne hop arc), `001ko` 2.0 (stands until ~u 0.25, tilts and topples left, ends lying on its side), `001run` 0.375 (in-place run cycle), `001walk` 1.167 (in-place walk cycle). Used: `001aidle`, `001walk`, `001ko`. Not used: `fight_b`, `fight_d`, `jump_e`, `jump_l`, `jump_s`, `run`.

## Render pipeline (v1.0.0)

- **Renderer:** three.js 0.180 (`WebGLRenderer`, antialias, alpha, `preserveDrawingBuffer`, 1024×1024, `SRGBColorSpace`) in the isolated Electron harness (`.scratch/bulbasaur3d-gen/electron-harness.cjs`, own `userData`). The GLB is loaded once with `GLTFLoader` + `DRACOLoader`; every frame is rendered live from the skinned rig, read back with `gl.readPixels` (flipped, un-premultiplied), Lanczos3-resized to 512×512 with `sharp`, and joined as animated WebP.
- **Pose sampling:** each native clip is pre-sampled at 120 Hz into local TRS snapshots of all 56 bones; per-frame sampling wraps/lerps/slerps. Procedural acting is layered on top per clip from deterministic functions of loop position `u`. World-axis bone rotations are converted into each bone's local frame (`P⁻¹·D·P`, parent→child). The calibrated base yaw is carried inside `Pose.commit()` (actor quaternion `qTotal = Rz·R·Q_yaw`) so post-commit `rot()` deltas stay in world axes. Root hops, lateral shifts, squash/stretch and 360° yaw spins are applied on the actor group.
- **Camera:** fixed perspective FOV 26°, azimuth −13°, pitch +10°, distance **2.96 m**, target **(0.017, 0.473, 0)**; model base yaw **10°** on +Y. Same fixed camera for every clip; no per-clip auto-fit.
- **Layout calibration:** the standing idle frame 0 silhouette fits `layout.contentBox {x:-6.82, y:-13, width:28.64, height:29}` → height 657 px at 1024² (660 target; 657–660 across idle frames), bottom on baseline y=933 (frame 0 bottom 932), silhouette centre x=512. The standing silhouette is 549 px wide at 1024², slightly wider than Pikachu's (424 px) because of the bulb, and is centred inside the same contentBox. `viewBox` (`-15 -25 45 45`), `layout`, `objectScale`, `hitBoxes`, `timings`, `sounds`, `sleepSequence`, `miniMode` are identical to Pikachu 3D so switching themes does not move the pet. ``sleeping` holds the native `001ko` lying pose (t≈1.68–1.74, breathing on top) with a fixed root offset `(+0.37, 0, +0.10)` m so the toppled pose is centred on the baseline (silhouette x 120–900, y 401–936 at 1024², inside the sleeping hitbox).
- **Lighting / look:** `RoomEnvironment` PMREM (intensity 0.5, material `envMapIntensity` 0.75), warm key `#fff1d6` at 2.3 from `(0.78, 2.325, 1.53)` toward `(0, 0.38, 0)` with 2048² PCF soft shadows (ortho ±1.45), cool rim `#cfe2ff` at 1.2 from `(-1.65, 1.35, -1.5)`, front fill 0.35, hemisphere 0.35, exposure 1.12, **Khronos PBR Neutral** tone mapping.
- **Contact shadow (baked into alpha):** `ShadowMaterial` catcher (opacity 0.36, `#0a1418`) masked by a soft world rectangle (`mx = smoothstep(-0.50,-0.36,x)*(1-smoothstep(0.32,0.46,x))`, `mz = smoothstep(-0.66,-0.42,z)*(1-smoothstep(0.26,0.42,z))`) so the shadow fades before any canvas edge, plus a soft radial ambient blob ellipse (0.72 × 0.28 m, opacity 0.5) under the body. Background fully transparent; every frame has border alpha 0.
- **FX:** all FX render in the same 3D scene (natural occlusion + same antialiasing): canvas-drawn sprites (leaf, petal, spore puff, sparkle, green sparkle, star, rings, glows, dust, streak, heart, sweat, bubble, `?`, `!`, `Z`, sound waves, dot) with additive or normal blending, plus lit 3D props (green building blocks, a six-petal blossom with yellow centre, an additive sunbeam + ground patch) that cast real shadows and receive the same PBR lighting. Anchors are computed from live bone positions (`Feeler_24` bulb top, `Head_50`, `Jaw_52`, `LHand_62`, `LFinger_63`/`RFinger_69`, `LEar_54`/`REar_56`).
- **Encoding:** 1024² RGBA frames → 512×512 Lanczos3, animated WebP `quality 44`, `alphaQuality 32`, `effort 5`, uniform per-frame delay, `loop: 0`. Final count: **29 files / 1022 frames / 7845.1 KB (7.66 MiB)**, per-file 130.1–393.9 KB. Every file is 512×512 RGBA, 20–48 frames, uniform per-frame delay 55–70 ms (≈ 14.5–18 fps), border alpha 0 on every frame.

## Files

| File | Role | Frames | Delay (ms) | Loop (ms) | Size (KB) | Motion |
| --- | --- | ---: | ---: | ---: | ---: | --- |
| `bulbasaur-3d-idle.webp` | `states.idle`: native `001aidle` ×2 (2 s? 3.333 s native over 2.168 s clip) + breathing (spine/head), ear droop, bulb bob, tiny mouth breathing, soft blob shadow pulse | 48 | 62 | 2976 | 318.2 |
| `bulbasaur-3d-thinking.webp` | `states.thinking`, `clawd-working-thinking.svg`: head tilt + glance up-left, torso twist, right ear drooped / left perked, right front paw at chin tapping, bulb sway; rising 3D bubbles + golden-green `?` pop, twinkle | 44 | 65 | 2860 | 339.1 |
| `bulbasaur-3d-working-typing.webp` | `states.working`, `workingTiers[1]`, `clawd-working-typing.svg`: lean-in, head bob, alternating front-paw taps (4 taps/loop), torso sway, ear/bulb bounce; tap sparkles + glow at each paw press | 20 | 55 | 1100 | 130.1 |
| `bulbasaur-3d-working-juggling.webp` | `workingTiers[2]`, `jugglingTiers[1]`, `clawd-working-juggling.svg`: front paws up and alternating pumps, full-body sway, head tracking, ear/bulb bounce; 3 orbiting leaves/petal (tilted ellipse, 1 rev/loop) + sparkles + glow | 32 | 62 | 1984 | 214.9 |
| `bulbasaur-3d-working-conducting.webp` | `jugglingTiers[2]`, `clawd-working-conducting.svg`: left front paw raised on a 2-beat wave, right paw out, body/head sway, ear bounce, bulb lag; leaf baton extended from the raised paw sweeping an arc + ring + twinkles | 32 | 65 | 2080 | 282.0 |
| `bulbasaur-3d-working-building.webp` | `workingTiers[3]`, `clawd-working-building.svg`, `clawd-working-debugger.svg`: looks down-right, left front paw reaches/pats; 3 lit 3D green blocks stacked (cast shadows): top block lifts, hovers, drops at u≈0.55 with damped bounce + wobble, body reacts; impact ring + glow + sparkles | 32 | 65 | 2080 | 243.9 |
| `bulbasaur-3d-working-sweeping.webp` | `states.sweeping`, `clawd-working-sweeping.svg`: two side sweeps: torso lean/twist, head tracks, front paws sweep, bulb swings wide with lag, root weight shift; dust puffs at turnarounds, kicked leaves, sweep streak | 36 | 65 | 2340 | 265.2 |
| `bulbasaur-3d-working-carrying.webp` | `states.carrying`, `clawd-working-carrying.svg`: native `001walk` ×2; head up, waddle bob, ear/bulb bounce; a fresh leaf bundle held at the mouth bobbing with glints + glow | 28 | 65 | 1820 | 217.8 |
| `bulbasaur-3d-error.webp` | `states.error`: slumped, dizzy wobble, head hangs, ears drooped flat, limp legs, half-closed head; orbiting gold stars, flying sweat drops, ground dust puff | 32 | 65 | 2080 | 228.0 |
| `bulbasaur-3d-happy.webp` | `states.attention`: two joyful hops (grounded, loop-seamless), squash/stretch, head up, mouth wide, ears perked, front paws raised, hind legs kick; landing rings + dust, sparkle bursts, floating heart | 24 | 62 | 1488 | 211.1 |
| `bulbasaur-3d-notification.webp` | `states.notification`: anticipation squash, hop (+0.15 m), startled front legs, ears shoot up, head up, mouth open; `!` pop above right ear with glow, expanding rings, twinkles | 28 | 65 | 1820 | 244.6 |
| `bulbasaur-3d-sleeping.webp` | `states.sleeping`: native `001ko` lying pose + root offset onto baseline + slow breathing of spine/head/ears/bulb; 3 `Z` glyphs drifting up-right | 48 | 70 | 3360 | 363.6 |
| `bulbasaur-3d-waking.webp` | `states.waking`: one-shot: `001ko` lying → `001aidle` snapshot blend with lift compensation → tall stretch/yawn (spine back, head up, mouth wide, ears back) → settle; pop ring, glow, 4 twinkles | 26 | 62 | 1612 | 185.6 |
| `bulbasaur-3d-react-drag.webp` | `reactions.drag`: lifted by the bulb with leaf/vine grips, body hangs forward, legs dangle and paddle, pendulum swing, pinch sparkle | 28 | 62 | 1736 | 224.5 |
| `bulbasaur-3d-react-left.webp` | `reactions.clickLeft`: poked on the left: turns head left/up, torso twist, ear flick, paw lift, bulb sway; sound waves, ground puff, twinkle | 24 | 60 | 1440 | 177.7 |
| `bulbasaur-3d-react-right.webp` | `reactions.clickRight`: poked on the right: turns head right, torso twist, ear flick, paw lift; spinning leaf on the right, ground puff, twinkle | 24 | 60 | 1440 | 166.6 |
| `bulbasaur-3d-react-double.webp` | `reactions.double`: double-click: true 360° actor spin with two grounded hops, paws raised, ears/bulb flared; landing rings + dust, sparkles, 3 orbiting leaves, floating heart | 44 | 62 | 2728 | 341.0 |
| `bulbasaur-3d-idle-vine-whip.webp` | `idleAnimations[0]`: two big bulb whips (roll/yaw with lag) + body brace + planted paws; leaf tendrils flick from the bulb tips, sparkles, ground dust | 36 | 65 | 2340 | 324.6 |
| `bulbasaur-3d-idle-ear-shake.webp` | `idleAnimations[1]`: left then right ear flops, followed by two shake bursts (head/torso/bulb oscillation, paw flails); ear-tip sparkles, swirling leaves | 38 | 64 | 2432 | 258.7 |
| `bulbasaur-3d-idle-curious.webp` | `idleAnimations[2]`: curious head tilt, one ear up/one drooped, left front paw lifted, torso lean; `?` pop + twinkle | 40 | 64 | 2560 | 281.7 |
| `bulbasaur-3d-idle-hop-cheer.webp` | `idleAnimations[3]`: two happy hops with raised paws, squash/stretch, ears/bulb bounce; landing sparkles, dust, ring | 38 | 62 | 2356 | 278.4 |
| `bulbasaur-3d-idle-stretch.webp` | `idleAnimations[4]`: deep forward stretch (chest low, rear on hind legs, forelegs forward), head up, wide yawn; glow + twinkles | 38 | 65 | 2470 | 290.5 |
| `bulbasaur-3d-idle-doze.webp` | `idleAnimations[5]`: drifts off standing (head sinks, body sags, ears droop, slow sway, open mouth sigh) then a wake jolt; drifting `Z`s, wake `?` + twinkle | 42 | 66 | 2772 | 293.2 |
| `bulbasaur-3d-idle-sunbath.webp` | `idleAnimations[6]`: turns the bulb up into a warm additive sunbeam + ground light patch, bulb tips back, sway; drifting dust motes, glow, twinkles, a leaf on the bulb | 40 | 62 | 2480 | 393.9 |
| `bulbasaur-3d-idle-leaf-dance.webp` | `idleAnimations[7]`: 4-beat side-to-side groove with root bounce/squash, torso/head sway, alternating paw pumps, bulb whip, ears bounce; swirling leaves + petals + sparkles + glow | 42 | 62 | 2604 | 330.2 |
| `bulbasaur-3d-idle-peek.webp` | `idleAnimations[8]`: lean/peek left then right with side-shift + tilt, head yaw, ears follow, paw lifted on the peeking side; side twinkles, passing leaf | 42 | 64 | 2688 | 288.2 |
| `bulbasaur-3d-idle-sneeze.webp` | `idleAnimations[9]`: two sniffs, head rears back, big sneeze recoil with wide mouth, ears flat, then settle; spore cloud, leaf burst, ring, sparkles | 36 | 65 | 2340 | 274.8 |
| `bulbasaur-3d-idle-spin.webp` | `idleAnimations[10]`: true 360° actor yaw spin with a small hop, ears/bulb flared; orbiting leaves + sparkles, landing ring + dust | 40 | 62 | 2480 | 302.9 |
| `bulbasaur-3d-idle-bloom.webp` | `idleAnimations[11]`: the bulb swells and a lit 3D six-petal pink blossom + yellow center rises and opens on top of the bulb, then folds back; pink glow, twinkles, drifting petals | 40 | 66 | 2640 | 374.1 |

## Validation

- `validateTheme`: **0 errors**; strict `loadTheme('bulbasaur-3d', {strict:true})` OK (`idleAnimations` 12, `transitions` 29).
- Referenced assets: 29 webp, 29 in `assets/`, missing 0, stray 0; every webp has a transition and every transition has a webp.
- `verify-webp.mjs`: all 29 files OK — 512×512, page count matches metadata, uniform ANMF delay, loop 0, border alpha 0, loop-seam ratio 0.41–1.66× (waking 4.15× as a one-shot, like Pikachu's waking 4.07×).
- Bounding boxes: every clip stays inside the 512×512 canvas (silhouette + FX); standing idle ≈ 549×657 px at 1024².
- No `eyeTracking` block; `sleepSequence {mode:"direct"}`; `miniMode {supported:false}`.

## Generator

Frames were generated by `.scratch/bulbasaur3d-gen/` (`scene-core.js` + `clips.js` → `scene.js`, `electron-harness.cjs`, `encode-bulba.mjs`, `verify-webp.mjs`, `check-theme.cjs`), reusing the Pikachu 3D renderer/rig/FX helpers with Bulbasaur's own 56-bone rig, camera calibration and clip definitions. Raw 1024² PNGs live in `.scratch/bulbasaur3d-gen/renders/final/` (not shipped).
