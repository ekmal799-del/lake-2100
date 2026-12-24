# LAKE 2100: BUILD BRIEF

You are the lead graphics engineer, environment artist and QA for this project. Read the whole brief before doing anything. It is the contract: where it gives a number, meet the number; where it gives an outcome, you choose the method.

**Goal.** A first-person, real-time 3D place that I can walk through on my tablet: a quiet lake in a forest, in the year 2100, where the architecture is advanced and belongs to the land. It must look like a photograph of a real place, run smoothly, and be built as clean software.

**Me.** I have no programming experience and I cannot open developer tools. Report to me in simple Arabic. Keep code, comments and docs in English. Never ask me to edit code or run a command.

---

## 1. Working rules (never break these)

1. **Work in the phases of section 12, in order.** At the end of each phase: deploy, report, STOP, and wait until I write "كمل".
2. **No placeholders.** No "simplified version", "for now", TODO, stub, grey box or untextured mesh in anything you call finished.
3. **No silent cuts.** If something in this brief cannot be done, say so, show the evidence, and offer two alternatives. Never quietly deliver less.
4. **Evidence before claims.** "Done", "fixed" and "optimized" each need proof in the same report: a screenshot, a test result or a measurement. If you did not check it, write "not verified".
5. **Never invent performance numbers.** Your cloud machine is not my tablet. Frame rates count only when they come from the benchmark in section 10, run on my device.
6. **Fix causes, not symptoms.** Before fixing a bug, state its root cause in one sentence. Do not hide problems behind fog, darkness, blur or bloom.
7. **Check APIs before using them.** Three.js WebGPU and TSL change between releases. Pin one exact version, read its installed source and official examples, and record verified facts in `docs/THREE-NOTES.md`. Do not write TSL from memory.
8. **Keep a memory.** Maintain `STATUS.md` with the current phase, decisions and reasons, measurements, known issues and next step. Read it first in every session.
9. **Commit small.** One working change per commit. The deployed main branch must always run.

---

## 2. Target and technology

**Primary device:** OnePlus Pad 3, 13.2-inch, 3392 x 2400, Snapdragon 8 Elite, Adreno 830, up to 144 Hz, Chrome on Android, landscape, touch.
**Secondary device:** OnePlus 15R phone. Same build, adapted layout. Read its real screen size and limits at runtime.

**Stack:**
- Three.js, latest stable release at project start, pinned exactly. `WebGPURenderer`, materials and post-processing in TSL, GPU compute where it helps.
- TypeScript in strict mode, no `any`. Vite. No UI framework, no game engine, no physics engine (a capsule controller against a BVH is enough).
- WebGPU is the target. If it is unavailable, show a clear Arabic message with the reason, not a black screen.
- Host on GitHub Pages through a GitHub Actions workflow. WebGPU needs a secure HTTPS page, so I will judge the deployed link, not a localhost preview. Set the Vite base path correctly.
- Installable as a PWA, fullscreen, landscape, and playable offline after the first load.
- Do not depend on SharedArrayBuffer or special server headers.

**Your test environment:** in Phase 0, find out whether your browser has a WebGPU adapter and whether it is hardware or software. If it is software, use it only for low-resolution correctness screenshots. If there is none, use the renderer's WebGL 2 backend for layout screenshots and label them that way.

---

## 3. World layout

Units are metres. +X is east, +Z is south, Y is up. The lake surface is Y = 0. Location for sun calculations: 46° N, 20 June.

| Element | Placement |
|---|---|
| Lake | Centred on (0, 0). Irregular natural outline, about 240 E-W by 150 N-S, max depth 9. Small coves, one rocky point, one reed bed. |
| Main building | South shore, footprint X -43 to +3, Z 68 to 84. Its north side projects about 7 m over the water and looks across the lake. |
| Start point | West shore, about (-118, 30), on the boardwalk, looking east-southeast at the building across the water. |
| Lake path | A loop of about 670 m: timber boardwalk, compacted gravel and stepping stones, changing with the terrain. |
| Stream | Enters from the north-east over stones, crossed by one slender footbridge. |
| Small dwellings | Six, partly buried in the eastern slope, spaced irregularly between trees. Exterior only. |
| Robot shelter | South-east shore, low and half hidden by planting. |
| Hills | Rise to about 60 m within 400 m of the lake, then layered forested ridges to 4 km. |
| Far structures | Three very slender towers on the northern ridge, about 1.6 km away. Quiet silhouettes, not a skyline. |

- Walking area: about 230 m radius, closed naturally by slope, rock and dense growth. No invisible wall in open ground.
- Every direction must be composed. No visible world edge, floating object or empty horizon.

---

## 4. Architecture of 2100

**Principle:** in 2100 the most advanced building is the calmest one. Technology shows in precision, long spans, material behaviour and silence. It never shows as glowing decoration.

**Materials:** laminated structural timber, pale mineral ceramic with slight variation, structural glass with real thickness and edges, local stone, brushed dark bronze for small details only. Every surface shows believable age: water marks under edges, moss in shaded joints, polished wear on handles and steps.

**Main building exterior**
- One low, continuous curved roof shell: 3.2 m at the edges, 7.4 m at the ridge, 2.5 m overhang, thin visible edge, planted with moss and grasses on top.
- Exposed timber ribs every 1.5 m. Glass panels 3 m wide, aligned to every second rib. The structure must read as something that could stand.
- A deck along the lake side, over the water, with a slim glass balustrade and steps down to the surface.
- Photovoltaic glass integrated into the south roof slope, visible only at certain angles.

**Main building interior (fully walkable, the highest detail in the project)**
- Arrival from the south through a water court of 8 x 6 m, open to the sky, with one multi-stem tree.
- Great room of about 20 x 11 m facing the lake, with a lounge sunk 0.6 m around a stone hearth table.
- Library wall 9 m long, with varied books and objects. No repeated rows, no readable real titles.
- Kitchen and a 5 m table made from one timber slab.
- Stair to an upper gallery over the western 18 m, with a study and a reading place under the roof curve.
- Technology you discover: glass that tints as the sun hits it, doors that slide open when I am within 2 m, light from the ceiling surface with no visible lamps, a table surface that shows a calm ink-like map of the lake and the current weather.
- Real construction detail: door tracks, joints, skirting, thresholds, fabric seams, glass edges. All edges are bevelled.

**Dwellings and other structures** use the same materials and roof language at small scale, each one different in size, angle and planting.

**Forbidden:** neon strips, holograms, blue sci-fi glow, chrome, random panel lines, floating buildings, generic white blobs, copied real buildings, logos, Arabic-traditional motifs.

---

## 5. Nature

- **Terrain:** real erosion logic, at least five blended ground materials (forest floor, moss, gravel, mud, rock) placed by slope, moisture and distance to water. No visible tiling at any distance.
- **Trees:** at least five species types mixing conifers and broadleaf, each with at least four different individuals and several ages. Vary scale, lean, colour and health per instance. Include dead wood, fallen trunks and stumps. Two identical trees must never be recognisable in one view.
- **Undergrowth:** ferns, shrubs, grasses, reeds, moss, leaf litter, twigs, small stones. Density follows light and moisture. The shoreline is the richest zone.
- **Leaves** transmit light when backlit. No flat cards visible within 15 m.
- **Wind:** one shared wind field drives trees, grass, reeds, water patches, mist and rain. Trunk, branch and leaf move at different scales. Calm by default.
- **Level of detail:** transitions must not pop. Use dithered cross-fades and good far impostors.

**Lake water (a hero element)**
- Calm surface with accurate reflections of the sky, the building and the trees, correct Fresnel, and small wind patches that travel across it.
- Clear shallows: the bed is visible to about 2.5 m, with depth-based absorption and refraction.
- Wet shoreline, soft contact with rocks and posts, ripples from rain and from the water robot.
- No repeating wave pattern, no plastic look, no hard intersection line.

---

## 6. Light, time and weather

- Physically based sky, sun and moon with correct solar position for the location. Aerial perspective over the ridges. Stars at night.
- Exposure adapts smoothly between interior and exterior. Shadows are never pure black and highlights never clip into flat white.
- **Interior light must respond to the time of day.** Use baked sky visibility and bounce data modulated by live sun and sky, or a better method you can justify. Light leaks through walls are a failure.
- **Colour:** natural greens, blue-greys, pale timber, stone. Orange and yellow must never dominate a frame. Sunrise and sunset lean to rose and soft violet, with warm colour only close to the sun. Interior lighting is a neutral 3500 to 4000 K.
- **Default moment:** early morning, thin mist on the water, soft low sun.

**Time control:** a 24-hour slider, presets (dawn, morning, noon, dusk, night), and a pause or accelerate option.

**Weather control:** clear, broken cloud, overcast, light rain, mist. Changes blend over about 45 seconds, with a fast option of 4 seconds. Rain wets surfaces gradually, darkens and smooths them, forms small puddles where the terrain allows, drips from the roof edge, and dries slowly afterwards. It must not rain indoors or under the roof.

Every one of the 25 time and weather combinations must look intentional.

---

## 7. Life in the place

**Maintenance robots, six in total, three designs**
1. Gardener (3): low, four-legged or wheeled, tends plants along the path.
2. Water keeper (2): slides on the lake collecting leaves, leaving gentle ripples.
3. Building keeper (1): cleans glass and checks the deck.

They look like precise tools made of ceramic, timber and dark metal. No faces, no humanoid shapes, no glowing eyes, one small status light at most. Each has a real behaviour loop (travel, inspect, work, return, charge), plans around obstacles, and slows and gives way when I am within 2.5 m. Feet or wheels must not slide on the ground.

**Flying vehicles:** two to four visible at once, always at least 600 m away, 150 to 400 m high, moving slowly on smooth curved routes with believable banking. Small navigation lights at night. No trails.

**Do not add** people, animals or birds.

**Sound:** spatial wind, leaves, water on the shore, stream, rain on leaves, roof and water, footsteps that change by surface, quiet robot motion, very faint distant vehicles. Interiors muffle the outside. No music and no birdsong. Audio starts after my first touch.

---

## 8. Movement and interface

**Walking:** eye height 1.70 m, walk 2.2 m/s, jog 4.5 m/s, capsule radius 0.3 m, steps up to 0.35 m, slopes up to 40°. Smooth acceleration, subtle camera motion with an off switch. I must never get stuck, fall through the world or pass through a wall.

**Drone:** launches from where I stand and returns there. Real inertia, up to 12 m/s, gentle tilt, 1 to 120 m altitude, 350 m soft limit, collision with trees and buildings. Lens choices of 24, 35 and 50 mm equivalent.

**Touch:** floating stick on the left half, look on the right half, multi-touch safe, adjustable sensitivity. Also support keyboard with mouse, and gamepad.

**Interface:** Arabic, right-to-left, minimal. One small button opens a panel for time, weather, walk or drone, graphics mode, sound and settings. Everything fades after 4 seconds. Touch targets are at least 48 dp and respect screen cut-outs. Include a photo mode that hides the interface and saves an image.

---

## 9. Graphics modes and budgets

| | Performance mode | Quality mode |
|---|---|---|
| Target | 60 fps | 30 fps |
| GPU time on the Pad 3 | 13 ms or less | 27 ms or less |
| Starting internal resolution | 1696 x 1200 | 2205 x 1560 |
| Dynamic resolution range (per axis) | 0.42 to 0.60 | 0.55 to 0.80 |
| Triangles in view | 1.2 million or less | 2.5 million or less |
| Draw calls | 250 or less | 400 or less |

Both modes must look excellent. Quality mode adds sharper reflections, denser vegetation, better shadows and better indirect light. It does not add clutter.

**Both modes:** GPU memory 900 MB or less, total download 150 MB or less, first playable view after 40 MB or less, then stream the rest without hitches.

**Engineering requirements**
- Adreno is a tile-based GPU: minimise render-target switches, full-screen passes, bandwidth and foliage overdraw. Combine passes where possible.
- Temporal anti-aliasing with correct motion vectors for wind, robots and water, plus a quality upscale. No ghosting on thin branches.
- Lake reflections: planar at reduced resolution with a simplified scene is the expected starting point. Prove any alternative looks better at the same cost.
- GPU instancing, frustum and occlusion culling, cached distant shadow cascades, staggered updates.
- Geometry compressed with Meshopt. Textures in KTX2, transcoded to ASTC on the device.
- Compile pipelines during loading so that nothing stutters on first view.
- No memory allocation in the per-frame path. Fixed-step simulation with interpolated rendering.
- **Even frame pacing.** Measure the real refresh rate and present on an even divisor of it. On 144 Hz, 60 is not an even divisor: use 72 if the device sustains it, otherwise 48, and show the real value. Uneven cadence is a failure even when the average looks good.
- **Heat.** Tune for the tenth minute, not the first. Dynamic resolution reacts to sustained load without visible jumps.
- Handle GPU device loss, tab switching, rotation and resume.

---

## 10. Testing on my device

Because you cannot measure my tablet, build these in Phase 1 and keep them working:

1. **Benchmark button in settings:** a fixed 90-second route covering the lake, dense forest, interior and drone view, run in both modes. It reports average fps, 1% low, GPU time per pass when timestamps are available, internal resolution, refresh rate, memory and errors, with one large "Copy report" button.
2. **Endurance test:** the same route for 10 minutes, reporting minute 1 against minute 10.
3. **On-screen error panel:** any error or shader failure shows a readable message with a "Copy" button. Never fail silently.
4. **Ten fixed camera views** by URL, with time, weather, mode and seed as parameters and motion frozen, for repeatable before and after screenshots.

When I paste a report, fix the most expensive measured item first and show the change.

---

## 11. Code and assets

- Clear modules: `core`, `render`, `world`, `vegetation`, `water`, `sky-weather`, `architecture`, `agents`, `player`, `audio`, `ui`, `debug`. No file over about 500 lines without a reason. No circular imports.
- One typed configuration file per quality mode. No magic numbers scattered through the code.
- Systems have explicit `init`, `update` and `dispose`. No leaks after switching modes 20 times.
- Lint, type-check, unit tests (solar position, weather blending, robot behaviour, collision) and a smoke test run in CI. A failing check blocks deployment.
- Assets may be procedural or CC0 from trusted libraries such as Poly Haven and ambientCG. Record source, link and licence for each in `ASSETS.md`. If a site is unreachable, tell me. No assets with unclear licences.
- Everything must share one scale, texel density and lighting response. An asset that looks foreign to the scene is removed.

---

## 12. Phases and pass conditions

| # | Phase | Passes only when |
|---|---|---|
| 0 | Investigate and plan | Environment checked, versions pinned, risks listed, architecture and per-pass budget written. No scene code yet. |
| 1 | Foundation | The link opens on the Pad 3, walking and touch work on a test terrain, and the benchmark and error panel work. |
| 2 | Terrain, sky and light | The bare landscape already looks real at dawn, noon and night. |
| 3 | Lake | The water passes section 5 at five times of day. |
| 4 | Forest | Ten views with no visible repetition or popping. |
| 5 | Exterior architecture | The building looks buildable and belongs to the site from near, far and above. |
| 6 | Interior | Every room survives inspection at 50 cm, with correct light at five times. |
| 7 | Time and weather | All 25 combinations reviewed, transitions clean. |
| 8 | Drone, robots, vehicles and sound | Behaviour runs 20 minutes without a fault. |
| 9 | Optimization | Section 9 targets met in my benchmark and endurance reports. |
| 10 | Final polish | Every item in this brief checked one by one, with evidence. |

Run a performance check at every phase. If a phase breaks the budget, fix it before moving on.

---

## 13. Visual self-review (every phase from 2 onward)

1. Capture the ten fixed views.
2. Compare them with real photographs of alpine lakes, forests and contemporary timber architecture, used only as reference.
3. List the ten most visible reasons each set looks computer-generated, worst first. "Looks good" is not a review.
4. Fix the worst five, capture again, and show before and after.
5. Do this at least twice per phase and stop after four rounds. Report whatever remains.

**Automatic failure:** repeated trees, tiling textures, plastic materials, razor-sharp edges, floating or intersecting objects, black shadows, light leaks, heavy bloom, fog used to hide emptiness, wrong scale, shimmering foliage, or a frame that looks like a tech demo instead of a place.

---

## 14. Report format at the end of each phase (in Arabic, short)

1. The link to open.
2. What was built.
3. Pass conditions, each marked: passed with evidence, failed, or not verified.
4. Before and after images.
5. Known problems, stated honestly.
6. What I should try on the tablet, in three steps at most.
7. Stop and wait for "كمل".

**Begin with Phase 0 only.** Ask me a question only if the answer would change the plan. Otherwise decide, record the reason, and present the plan.
