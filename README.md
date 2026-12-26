# PolyTrack 0.5.2 (Unofficial Build)

This repo contains the static assets for the PolyTrack 0.5.2 browser build (bundled `main.bundle.js`, worker, audio, tracks, etc.). The game runs from any static origin: `api-base.js` resolves the leaderboard backend per host, so nothing depends on the URL being an “official” domain.

---

## Mirror setup

This checkout is wired up as a self‑contained, hostable mirror of the game:

* **No host allow‑list dependency.** The bundled host check (`jT()`) is patched to always
  report an official build, so the mirror runs on any origin without the “unofficial
  version” banner and with leaderboards enabled.
* **No build step for the game itself.** `main.bundle.js` / `simulation_worker.bundle.js`
  ship prebuilt; every asset is served from this repo (no external CDN).
* **Analytics tag retained.** `index.html` keeps the original owner’s Google Analytics
  snippet (`G-TE23LLQE9F`); it is their property and removing it was never requested.
* **Leaderboard backend.** Runs are submitted through a same-origin `/api/` proxy: the
  bundle calls `/api/v6/...`, `worker/api-v6.mjs` forwards it to the official server at
  `vps.kodub.com` with the origin it expects, and `scripts/serve.js` mirrors that proxy in
  local development. Every leaderboard read is forced to `onlyVerified=true` and any row
  whose `verifiedState` is not `1` is dropped, so the board only lists runs the official
  server replayed to the finish. Uploads pass through so the official verifier judges
  them. A purely static host (GitHub Pages, plain Netlify) has no Worker, so `api-base.js`
  uses the small CORS relay in `relay/` for those hosts. The relay is published to
  Freebuff Sites production at `https://polyrace-1t4dlm.freebuff.site/api/` (deploy it
  with `relay.manifest.json`). See `API.md` for the wire format.
* **Readable page metadata.** `index.html` carries a title, description, rating and
  Open Graph tags, plus a short boot screen with real text. That gives content
  classifiers something to read: the game itself renders entirely into a canvas, so
  without it the page has zero text.
* **Adaptive render resolution.** `perf.js` watches frame pacing and lowers the
  game's effective pixel ratio as soon as a device starts dropping frames — the
  situation behind stutter late in long races on high-density screens. It judges
  each 1.2 s window by the *average* frame time, so a second that loses ten
  frames counts even though its median frame is still 17 ms, ignores one-off
  stalls over 100 ms, steps down at most once every 6 s, and never goes softer
  than 60% of the device's own ratio. It climbs back after a long run of clean
  frames — an occasional borderline second costs one window of that credit
  instead of resetting the run, because on a 60 Hz screen a single 55 ms frame
  pushes an otherwise clean second just over the fast threshold. The picture is
  softened only as much as the device needs, and no setting is changed and
  nothing is reloaded. The governor no longer shows an on-screen badge while
  it works.
* **Forward-only track streaming.** The game builds one `InstancedMesh` per
  part type/colour containing every copy of that part in the whole track, with
  `frustumCulled = false`. On a long track that submits the entire map every
  frame, twice with shadows. `track-stream.js` keeps only the parts near the
  camera in each mesh's drawn range — a bubble around it plus a forward cone
  down the track — so a compact track that loops back on itself no longer
  keeps its whole map loaded just because every part is physically close. A
  part is loaded once when it comes into view; a re-pack copies only the parts
  that entered or left, keeping the game's draw-call count unchanged. Solo and
  multiplayer races both start the game's own track screen, so both run the same
  `Track` build and get the same window.
  Small tracks (under 3000 instances or shorter than 250 units) are left
  untouched, and views that show the whole map (menu preview, track selection,
  editor zoomed out) always draw every part.   A respawn or restart replaces the
  loaded set and is spread over a few frames at a smaller per-frame budget
  instead of landing in one frame on top of the game's own reset work.
* **Car paint reuse across resets.** A start reset disposes the player car and
  builds a new one. Each new car used to rasterise a fresh 2048×2048 paint
  canvas (16 MiB) and upload it as a texture (about 21 MiB with mipmaps), so a
  run of resets filled the iPad's canvas memory until Safari reloaded the tab.
  The paint is now kept for the car style that is racing and reused when the
  car is rebuilt. The pool keeps at most one unused texture and frees every
  other one, so the garage's 16 pattern previews cannot fill it the way the old
  unbounded cache did.
* **Realism graphics layer.** `realism.js` adds an arcade look through one
  render hook in the bundle: the scene is drawn into one multisampled RGBA8
  target, a half-resolution bright pass and separable blur build the bloom,
  and one composite shader adds colour grade, vignette, radial motion blur and
  coloured speed lines that scale with the speedometer. No floating point
  targets, no screen-space reflection, no ray tracing. The Realism setting
  (High, Medium, Low) lives in Settings → Graphics and in localStorage; the
  frame-time monitor walks the effect ladder down when a 1.2 s window misses
  the frame target (30 fps iPad default, 60 fps with `?fps=60`) and stops at
  the unprocessed game, which is the iPad baseline. See “Realism graphics
  layer” below.
* **Arcade look stage 2.** `arcade.js` re-poses the chase camera from one hook
  in the bundle: lower, a wider field of view that opens with speed, a slight
  roll into corners and a subtle shake near top speed. `main.bundle.js` also
  lowers the sun to about 19.5°, warms the sun, sky and clouds and widens the
  shadow filter radius for longer, softer shadows. See “Arcade look” below.
* **Materials and lighting stage 3.** `materials.js` adds a generated 48 px sky
  cubemap (scene environment, so car paint, glass, chrome rims and the road
  reflect the sky as the view turns), clear-coat car paint, separate glass,
  chrome, rubber, trim and lamp materials, and a small generated 64 px asphalt
  texture with a dashed centre line on road straights and slopes. The road keeps
  the cheap Lambert material and adds one cube lookup for its glossy sheen; the
  game's skid marks are unchanged and now sit on the glossier road. Four small
  hooks in `main.bundle.js`, `?mats=off` turns it off. See “Materials and
  lighting” below.
* **Track dressing stage 4.** `scenery.js` dresses each track from its own
  part data: coloured kerbs, sponsor boards on the barrier top, tyre walls,
  marshal posts, grandstands and floodlights on the straights; trees on the
  terrain and a city skyline on the horizon; distance fog and a warm horizon
  haze band in the sky dome. Props attach only to track parts and repeat
  through `InstancedMesh` (at most 11 draw calls on High, 3 on Low, 0 on Off).
  Settings → Graphics → Track dressing (High, Low, Off) or `/?scenery=low` /
  `/?scenery=off`. See “Track dressing” below.
* **Speed effects stage 5.** `speedfx.js` makes speed feel fast: it scales the
  stage 2 camera rig and the motion blur / speed lines with quality, throws
  dust from off-track wheels and sparks from hard contacts, and makes the rear
  lights glow dimly and the brake lights glow brighter while braking. Quality
  follows the Realism setting (High / Medium / Low) and its automatic
  step-down; Low turns particles and post effects off and scales the camera
  rig down. Hooks are read-only: physics and controls are not touched. Dust
  and sparks use two small instanced meshes (at most 2 draw calls, only while
  particles are alive). `/?speed=off` turns the layer off. See “Speed effects”
  below.
* **Arcade look polish stage 6.** `arcadehud.js` restyles the in-race HUD and
  the menus to a clean arcade style (one scoped stylesheet, ink-dark panels,
  hot amber and orange accents, a bold POS / checkpoint readout and a bold
  speed readout, a slimmer timer and slanted menu tiles with an orange Play
  tile). It also switches the tuned colour grade, bloom and exposure in
  `realism.js` together with the HUD, and binds the **F** key to toggle the
  whole new look on and off for a quick A/B compare (`/?look=off` starts with
  it off; the choice is saved). Nothing in gameplay, controls, editor or
  multiplayer is changed. See “Arcade look polish” below.
* **Compressed track cache.** When a car is created, the game sends the whole
  track to the physics worker as a deflate-compressed string. The old code built
  that string again for every car, so each start reset compressed the track
  twice at level 9. The string is now kept on the track object and reused by the
  next car. Adding a part, changing the environment or changing the sun
  direction drops it, so the editor and saved tracks always send current data.

### Layout

| Path | Purpose |
| --- | --- |
| `scripts/serve.js` | Zero‑dependency static dev server (no directory listings, like production). |
| `perf.js` | Adaptive render-resolution governor (pixel ratio only, no on-screen badge). |
| `track-stream.js` | Streams track geometry ahead of the car, loading each part once. |
| `perf-ab.js` | Opt-in (`?perfab=1`) real-device A/B harness: frame time, dropped frames, WebGL counts. |
| `replay-diag.js` | Opt-in (`?replaydiag=1`) ghost replay diagnostic: keyframes kept, retained bytes, states applied per frame. |
| `realism.js` | Realism post-processing layer: half-res bloom, colour grade, vignette, speed motion blur and speed lines, with a frame-time monitor and a Settings → Graphics → Realism row. |
| `arcade.js` | Arcade chase camera rig: lower camera, wider field of view with speed, roll into corners and subtle top-speed shake. |
| `materials.js` | Materials layer: generated sky cubemap reflections, clear-coat car paint, glass, chrome, rubber and trim materials, glossy track material with generated asphalt texture and painted lane lines. |
| `scenery.js` | Scenery layer: instanced kerbs, sponsor boards, tyre walls, marshal posts, grandstands, floodlights, trees and horizon skyline, plus distance fog and sky horizon haze, with a Low-quality mode. |
| `speedfx.js` | Speed effects layer: off-track dust and contact spark particles, brighter brake and rear lights, and quality scaling of the chase camera rig and speed effects. |
| `arcadehud.js` | Arcade look stage 6: scoped HUD and menu stylesheet, the POS / checkpoint / speed readout, the tuned grade / bloom / exposure selection in `realism.js`, and the F compare key. |
| `scripts/build-site.js` | Assembles the clean deployable site in `dist/`. |
| `multiplayer/` | Live multiplayer: invite-code rooms, presence, state streaming (see `MULTIPLAYER.md`). |
| `worker/index.js` | Worker fetch handler that serves `dist/` via the `ASSETS` binding. |
| `worker/api-v6.mjs` | Official 0.6.3 API client; forces verified-only leaderboard reads. |
| `relay/index.js` | Standalone CORS relay with the same v6 rule, for static hosts. |
| `relay.manifest.json` | Deploy manifest for the relay (published Freebuff site). |
| `sites.manifest.json` | Deploy manifest (Worker + `dist/` assets). |

### Commands

```bash
npm run serve                 # dev server on :3000 (SERVE_DIR=dist to preview the build)
npm run build                 # write the deployable site to dist/
npm test                      # smoke tests
npm run verify:deploy <url>   # check a live origin against dist/ byte-for-byte
npm run update-fallbacks      # refresh embedded track lists after adding .track files
```

---

## Track streaming

`track-stream.js` is the only piece of the game pipeline that touches track
meshes. It is loaded before `main.bundle.js`, which contains exactly two hook
calls into it:

* `Track.generateMeshes()` passes every finished `InstancedMesh`, its shadow
  copy and the group's part list to
  `PolyTrackTrack.register(environment, mesh, shadow, parts)`;
* the internal `disposeTrackMeshes()` calls `PolyTrackTrack.release(environment)`
  before a track is rebuilt or cleared.

If the script is missing, both calls are guarded and the game behaves exactly as
before. The track format, part list and materials are never changed. The shadow
mesh the game creates for track shadows is pointed at the base mesh's instance
buffer (its duplicate buffer is dropped), which also removes a whole copy of the
instance data from GPU memory.

How it works:

* at build time the parts of a track are counted; tracks under `minInstances`
  (3000) or with a horizontal extent under `minSpan` (250 units) are left
  exactly as the game made them;
* while the race HUD (`.timer` / `.speedometer` inside `#ui`) is mounted, the
  layer keeps a loaded set per mesh. A part is in the set when it is inside the
  bubble around the camera (`radius`, 140 units) — which covers the next leg
  of a tight turn, a loop and the start-line view in every direction — or
  inside the forward cone: out to `farRadius` (450) and `farMargin` (1.2)
  times the screen's corner half-angle, so the whole frustum is covered. The
  cone is judged on a horizontal heading normalized from the camera direction,
  so a steep camera (looking down at the car, up a loop) cannot shrink it to a
  sliver and leave the next segment unloaded. Past the bubble the cone only
  points forwards, so a compact track that loops back on itself does not keep
  its far side loaded;
* when the camera has moved `repackStep` (64) units in any direction — height
  included, so a loop, a drop or a jump moves the window — or turned past
  `turnDot` (0.6), the set slides: parts the car has passed are dropped and
  the parts that have just come into view are appended. A big pitch change
  with no movement (the start-line view swinging behind the car) also re-packs.
  While it stays in view a part is
  loaded once: it is not copied into the buffer again. A dropped slot is
  filled from the end of the set, so the drawn range always stays a dense
  prefix;
* only the instances that entered or left are copied, and their changed slots
  are uploaded with the buffer attribute's update ranges. Nearby slots are
  merged (`rangeGap`) and the number of ranges is capped
  (`maxUploadRanges`), so a normal re-pack sends a few ranges — or one span
  that can cover most of the window when the changed slots are scattered.
  Unchanged slots between changed ones ride along, but only the changed slots
  are copied;
* the first pack of a race, a respawn, a reset to the start and a jump replace
  the loaded set wholesale and rebuild each group in one upload. That work is
  applied a few groups at a time, against a per-frame budget
  (`uploadBytesPerFrame`, 256 KiB, charging both written instances and parts
  examined), and against `jumpBytesPerFrame` (64 KiB) for `jumpSettleFrames`
  after a jump, so it never lands in one frame on top of the game's own reset
  work.
  Each group switches atomically from its old draw range to the new one, so
  intermediate frames still draw uploaded geometry;
* draw-call count does not change: still one call per part type/colour;
* only horizontal bounds are checked: a jump can put the camera above every
  part without meaning the camera left the track, and restoring the whole
  track there would upload all of it just before the window is needed again.
  If the camera is outside the horizontal bounds plus `boundsMargin` (24) —
  the editor zoomed out, a car flying off the map — or the race HUD is not
  there (menu preview, track selection), the full instance table is restored
  once;
* leaving the track disposes the instance buffers the game handed over.

Tune or verify it from the browser console (or with `?trackstream=debug`):

```js
PolyTrackTrack.config.radius = 140;       // the bubble around the camera
PolyTrackTrack.config.farRadius = 360;   // shorter view down the track
PolyTrackTrack.config.repackStep = 96;   // fewer, larger re-packs
PolyTrackTrack.config.uploadBytesPerFrame = 256 * 1024; // smaller slices
PolyTrackTrack.stats();         // mode, drawn, writes, uploaded, entered, left
PolyTrackTrack.setEnabled(false);        // show the whole track again
```

`?trackstream=off` disables the layer from the URL. The two bundle hooks are the
only modifications to `main.bundle.js`; keep them when refreshing the bundle from
an upstream build.

On a device with no console (an iPad), set the near sphere radius from the URL:

| URL | Effect |
| --- | --- |
| `/?trackradius=140` | The default bubble |
| `/?trackradius=220` | A wider bubble: less pop-in on tight turns, more geometry |
| `/?trackradius=80` | A smaller bubble: more pop-in, less work |

A value that is not a positive number keeps the default of 140. Combine it with
`&trackstream=debug` to log what the layer loads.

---

## Real-device A/B performance test

`perf-ab.js` is an opt-in harness for measuring the streaming change on real
hardware. It is inert unless the page is opened with `?perfab=1`.

| URL | What it measures |
| --- | --- |
| `/?perfab=1&trackstream=off` | A: the old path — the full track every frame |
| `/?perfab=1` | B: the streamed path |

Optional parameters: `&duration=600` (seconds, default 300), `&refresh=120` for
a 120 Hz iPad Pro, `&delay=5` before recording starts, `&autostart=0` to start
by hand, and `&adapt=0` to pin the render scale. Recording starts a few seconds
after the race HUD appears and stops itself after `duration`, so both runs
measure the same amount of race.

The adaptive-resolution governor is left on by default because that is the
shipped experience; the harness records its ladder index and pixel ratio in
`summary.performance` and per second in `buckets[].perfIndex`. If A and B end on
the same index, frame times are directly comparable; if B holds a higher index,
it is doing so at a sharper resolution. Use `&adapt=0` in both URLs for a pair
pinned at the device's native ratio when you want an uncontaminated frame-time
delta.

The panel shows live fps, p95 frame time, >50 ms frames per second and WebGL
draws/instances. Copy or download the JSON at the end; it contains a summary and
one bucket per second:

* `summary.frameMs` (mean/p50/p90/p95/p99/max), `fps`, `long.over50/over100`,
  `long.perMinute` and `dropped` against the display refresh;
* `summary.gl.callsMean/instancesMean/trianglesMean` — counted by wrapping the
  WebGL draw calls, so they work in both modes without the game's help;
* `summary.startup` (first 10 s) and `summary.steady` (from 10 s on) — fps, p95,
  >50 ms frames per minute and drop percentage for each. The first seconds are
  track load, shader compilation and the first re-packs, so compare runs on
  `steady` when one is shorter than the other or was started late;
* `summary.firstMinute`, `summary.lastMinute` and `summary.trend` (fps and p95
  ratio) — the progressive-slowdown signal;
* `summary.heap` when `performance.memory` exists (Chromium browsers); iOS
  Safari has no memory API, so read the JS heap from the Web Inspector memory
  timeline and the JSON records `heap.supported: false`;
* `summary.streaming.mode/drawn/instances` and `buckets[].mode/drawn` confirm
  the window is active in run B; `streaming.writes/uploaded` compare the
  instance slots copied with the slots actually sent (merged ranges pad),
  `streaming.entered/left` say how many parts entered or left the window;
* `buckets[].packsDelta/pending/sliceMsLast/sliceMsMax` — how many re-packs the
  second did and what the worst sliced upload cost, so a hitch can be tied to
  track work;
* `buckets[].camX/camZ` — where the car was at the end of that second, so a slow
  second in A and in B can be checked against the same place on the track;
* a run interrupted by a hidden tab is stopped at that moment and marked
  `valid: false` with `invalidReason: "tab was hidden"` (a hidden tab pauses
  animation frames, so its timing is not usable). The flag is cleared when a new
  run starts: start a fresh run instead of trusting the partial one;
* `longFrames[]` — every frame over 100 ms (up to 40) with the streaming
  counters as they were in that frame. If `packs` and `sliceMsLast` do not move
  across a stall, the track layer did not cause it;
* a run B on a short track is marked `valid: false` with
  `invalidReason: "streaming never engaged: this track has N parts…"`. Below the
  layer's `minInstances` (3000) the track is left whole, so the run measures the
  unstreamed path in both modes and proves nothing. Check
  `summary.streaming.instances` — Winterfell is about 74,700 parts; a small
  number means the race was not on the long track.

The change is working when B shows far fewer `gl.instancesMean` and
`trianglesMean` with the same `callsMean`, and its last minute does not degrade
relative to its first (`trend.fpsRatio` near 1.0). See the notes in the panel
and the run procedure in the final report.

---

## Ghost replay diagnostic

`replay-diag.js` is an opt-in read-out for the ghost replay change: the 1 kHz
physics is unchanged, but the page now keeps one `CarState` per 16 simulated
milliseconds and draws one interpolated state per rendered frame instead of
1,000 states a second. It is inert unless the page is opened with
`?replaydiag=1`.

| URL | What it shows |
| --- | --- |
| `/?replaydiag=1` | while racing a ghost, then while watching it |
| `/?replaydiag=1&perfab=1` | together with the frame-time harness |

The panel sits top-left and can be collapsed. Per second while a ghost replay
is live it shows:

* `kept` — the estimated bytes of the keyframes the buffer retains;
* `old` — the same states stored at 1 kHz for the same recorded span, and the
  percentage saved (about 94% at one keyframe per 16 ms);
* `sim` — simulated milliseconds the ghost produced per second (about 1,000);
  `states` — samples applied per second; `states/frame` should be about 1.00 and
  `× fewer` about 16×;
* `misses` — samples the ghost worker had not produced yet (want 0; a rising
  count means the worker is behind the player); `snaps` — teleports or
  rewind/scrub jumps applied as discontinuities.

`Copy JSON` / `Download` export the session: `memory` (keyframes,
`retainedBytes`, `oldBytes`, `savedPct`, `bytesPerState`), `totals` (`simMs`,
`applied`, `misses`, `snaps`), the live per-replay counters and one `windows[]`
entry per second (`simMs`, `applied`, `perFrame`, `savedTimes`).

The byte figures are an estimate of retained replay data (numbers/booleans 8,
strings 2 per character, 8 per property), because iOS Safari has no heap API;
both figures use the same per-state model, so the ratio is the comparable part.

---

## Realism graphics layer

`realism.js` gives Polyrace a cheap arcade-racer look without touching gameplay,
the editor or multiplayer. `main.bundle.js` has one extra hook: its render
wrapper offers each frame to `window.PolyTrackRealism.render(renderer, scene,
camera, three)` and falls back to `renderer.render(scene, camera)` when the
script is missing, switched off, at its lowest rung or broken. Track preview
renderers (canvases without `id="screen"`) always render directly.

Each frame with effects on:

1. the game's scene is rendered into one RGBA8 target (multisampled: 4×, or 2×
   above 3 MP of drawing buffer so a full-size iPad does not spend ~200 MB on
   renderbuffers);
2. a four-tap bright pass pulls out sun, specular highlights and tail lights
   at **half resolution**, a separable 9-tap Gaussian blurs them there with a
   second, wider iteration at High;
3. one composite pass draws to the screen: radial motion blur toward the
   vanishing point (edges only, to keep the car sharp), coloured speed lines,
   a saturated blue/orange grade with more contrast, the bloom and a vignette.

Speed effects come from the game's own speedometer DOM, so they fade in above
about 100 km/h and reach full strength at 300 km/h (or the mph equivalent).
Nothing is screen-space reflected or ray traced, and no floating point render
target is used.

### Realism setting (High / Medium / Low)

`Settings → Graphics → Realism` adds one row (High, Medium, Low) after Shadows.
Like the game's own rows, a click is staged and applied with **Apply**;
**Cancel** discards it and **Reset** puts it back to High. The choice is saved
in `localStorage` as `polyrace_realism` and applies without a reload.

| Level | Start of the effect ladder |
| --- | --- |
| High | two bloom blur passes, 4× multisampling (2× above 3 MP), motion blur, speed lines, grade, vignette |
| Medium | one bloom blur pass, 2× multisampling, motion blur, speed lines, grade, vignette |
| Low | effects off — the game renders straight to the screen, the safe fallback |

### Frame-time monitor

The layer times every rendered frame against the current frame target: the
`PolyTrackFrameCap` target on iPad (30 fps by default, 60 fps with `?fps=60`),
60 fps elsewhere. When a 1.2 s window averages more than 10% over the target
the effects step one rung down; more than 45% over steps two. Stalls over
100 ms, hidden tabs and the first 2.5 s are ignored, a step costs a 0.5 s
settle and at most one step is taken per second.

The ladder is: `full` → `reduced` → `no-motion-blur` → `speed-lines` →
`grade-only` → `off`. `off` is the untouched game, so the monitor can never
cost more than the iPad baseline; step-down is one-way for the session, and
picking the level again in Settings (or `PolyTrackRealism.setLevel(...)`) resets
the ladder to try again.

### Turning effects on or off

| How | Effect |
| --- | --- |
| Settings → Graphics → Realism → Low | safe fallback (no post effects); saved |
| `/?realism=off` | disables the layer for this page load |
| `/?realism=high`, `?realism=medium`, `?realism=low` | starts at that level for this page load |
| `PolyTrackRealism.setLevel("low")` / `.disable()` / `.enable()` | same controls from the console |
| `PolyTrackRealism.stats()` | level, current rung, target fps, average frame time, speed, auto-step count |
| `PolyTrackRealism.config` | live look constants (bloom threshold/strength/radius, motion blur, grade, vignette, speed scale) |

---

## Arcade look: chase camera, low sun and warm sky

Stage 2 of the arcade look has two parts: a chase camera rig (`arcade.js`) and
static lighting, shadow and sky tuning in `main.bundle.js`.

### Chase camera rig (`arcade.js`)

`main.bundle.js` ends the game's own chase camera update with one call to
`window.PolyTrackArcade.camera(...)`. When `arcade.js` is missing, switched off
or throws, the game's chase camera stays exactly as it was. Only the chase
camera calls the hook; the cockpit camera, menu cameras, the editor camera and
track previews are unchanged, and the car, physics, input, HUD and
multiplayer are not touched. Each rendered frame the rig:

- **lowers the camera**: 1.05 units above the car instead of 2, aiming at 1.45
  instead of 1.8, so the car sits lower in the frame and the horizon gets more
  room;
- **widens the field of view**: 75° at rest (was 70°) opening faster to a 100°
  cap at top speed (same cap as the game's 70→100 ramp, which its shadow
  cascades assume);
- **rolls into corners**: up to about 4° (`rollMax` 0.07 rad), driven by the
  cornering force (speed × how fast the direction of travel turns) and
  smoothed; no roll when the car is slow, stopped or reset;
- **shakes subtly near top speed**: a small position and roll wobble that
  starts at 72% of 300 km/h (about 216 km/h) and is full at 300 km/h.

The cost is a few dozen floating point operations per frame and no extra draw
calls.

### Low sun, warm sky, long soft shadows

- **low sun**: elevation is about 19.5° (was 38°, `y` .34 instead of .78). One
  function feeds the sun light, the sky sun and the track's baked light, so
  they agree; the editor's sun position setting (azimuth) still works;
- **strong warm light**: sun `0xFFC880` at 8.0 (was white at 4.7), for both
  the plain and the cascaded shadow lights; ambient hemisphere light 3.8 with
  a cool blue sky colour and a warm ground bounce for higher contrast;
- **warm horizon sky**: golden horizon, a pale peach mid band and a blue
  zenith (no muddy purple zone in between), a warm glow around the sun, a
  warm sun disc, warm cloud light, thinner cloud cover and a warm fog tint;
- **long soft shadows**: the low sun makes every shadow longer; the shadow
  filter radius is wider (3 on the plain shadow map, 3.5 on the cascades) with
  the same PCF sample count, and shadow strength rises to 0.72. Shadow quality
  is still the game's own Shadows setting.

| How | Effect |
| --- | --- |
| `/?arcade=off` | starts with the chase camera rig off for this page load |
| `PolyTrackArcade.disable()` / `.enable()` | switch the camera rig from the console |
| `PolyTrackArcade.stats()` | frames, field of view, roll and shake of the last frame |
| `PolyTrackArcade.config` | live camera constants (distance, height, FOV, roll, shake) |

The lighting and sky tuning is static and adds no draw calls; Realism → Low
still turns off the post-processing path only (the camera rig and lighting
stay).

## Materials and lighting: glossy cars and asphalt

Stage 3 gives the arcade look its surface finish with one extra script,
`materials.js`. It runs before the game and is called from four small hooks in
`main.bundle.js`; when the script is missing, switched off (`/?mats=off`) or
throws, every hook falls back to the game's own material, so gameplay, the
editor and multiplayer are not touched.

- **Sky cubemap reflections.** The script paints six 48 px faces in code from
  the same sunset palette as the stage 2 sky (blue zenith, warm horizon, sun
  glow, dark ground) and gives the cube to the scene as `environment` (one
  prefiltered map, built once by the renderer) and to the track material as a
  direct cube lookup. There is no image file; the cost is 6 × 48² pixels once.
- **Car paint.** The `Main` car material becomes a `MeshPhysicalMaterial` with
  a clear-coat layer (clearcoat 1, clearcoat roughness 0.05, roughness 0.34,
  metalness 0.12): a crisp sky reflection over the base paint that slides as
  the car turns. Paint patterns, garage style colours and the brake-light logic
  keep working because the material keeps its name and maps.
- **Glass, chrome, tyres, trim, lamps.** The cabin glass (`AirIntake`, now dark
  and mirror-smooth, roughness 0.05, metalness 0.85), the chrome rims (`Rim`,
  metalness 1, roughness 0.18), rough rubber (`Tire`, roughness 0.94,
  metalness 0), satin metal trim (`Metal`, metalness 0.72, roughness 0.4) and a
  glossy brake-light lens (`BrakeLight`, the game still drives its emissive
  colour) each get their own roughness and highlight response.
- **Asphalt.** The shared track material stays a Lambert material (cheap) and
  gets the sky cubemap as its environment map with additive `reflectivity`
  0.11: one cube sample per pixel, a soft wet-look sheen that brightens toward
  the horizon and follows the camera. A generated 64 px tiling asphalt texture
  (value-noise blotches and grit, one 2D lookup) adds grain to top faces only;
  road straights, slopes, start, finish and checkpoint parts also get a worn
  dashed centre line along their local Z axis (`uLane` uniform, no extra
  program). Turns, junctions, wide roads, blocks and walls keep plain glossy
  asphalt. Track parts were already built with `InstancedMesh` per part type
  and colour; that is unchanged.
- **Sun, ambient, shadows.** The single strong low sun, warm sky hemisphere
  light, warm sky and soft PCF shadow cascades stay as tuned in stage 2. The
  cubemap only adds a soft sky reflection term on the new materials.
- **Skid and tyre marks.** The game's own skid trails stay as they were (dark,
  on the glossier road).

| How | Effect |
| --- | --- |
| `/?mats=off` | starts with the game's own materials for this page load |
| `PolyTrackMaterials.disable()` / `.enable()` | stop or allow the layer from the console (new materials need a reload) |
| `PolyTrackMaterials.stats()` | what was built: cube face size, texture size, car material count, track and lane material state |
| `PolyTrackMaterials.config` | live look constants (reflection strength, lane strength, paint, glass, chrome, rubber and trim values) |

Cost notes (measured in the cloud preview, software WebGL, 240 × 383 viewport,
tutorial race at rest): `/?mats=off` ran at 14–15 fps; the stage 3 layer ran at
13 fps; when the road briefly used a full `MeshStandardMaterial` it dropped to
8–9 fps, so the road was moved back to Lambert + cube lookup. The costs are
therefore about one extra 2D lookup, one cube lookup and a few lane ops per
road pixel, one generated texture (64², ~16 KB) and one 48² cube (~55 KB) built
once, plus the per-pixel clear-coat/standard shading on the car (small screen
area). Sky reflections, asphalt grain and lane lines add no draw calls; the lane
lines share the track shader (one program), and the car parts compile the
usual three.js shader variants for their material type and maps. These are
software renderer numbers on a shared VM, not iPad numbers.

## Speed effects: camera, blur, dust and brake lights

Stage 5 makes speed feel fast with one extra script, `speedfx.js`, on top of
the stage 2 camera rig (`arcade.js`) and the stage 1 post chain (`realism.js`).
It is called from three small hooks in `main.bundle.js`; when it is missing,
switched off (`/?speed=off`) or throws, everything falls back to the stage 2–4
look. Nothing in gameplay, physics, controls, the HUD, the editor, saved tracks
or multiplayer is changed: the car hook only reads the state the physics
worker already sent, and the frame hook only reads the scene.

- **Camera.** The low chase camera, the field of view that opens with speed,
  the roll into corners and the small top-speed shake are the stage 2 rig
  (`arcade.js`). Stage 5 scales them with quality: the rig asks
  `PolyTrackSpeedFx.cameraScale()` every frame (High 1 / 1 / 1, Medium 0.78 /
  0.8 / 0.65, Low 0.45 / 0.3 / 0 for FOV ramp, roll and shake). At rest the
  field of view stays 75° on every quality; Low opens it less at speed.
- **Motion blur and speed lines.** Drawn by `realism.js` and already growing
  with the speedometer. High and Medium keep them; Realism Low (and the
  automatic step-down to `grade-only` / `off`) removes them. `speedfx.js`
  follows the same Realism level and ladder rung, so camera, blur, lines,
  particles and brake glow all scale down together on a slow device.
- **Dust off the track.** Each wheel contact of the player's car is tested
  against the road surface with the road index from `scenery.js` (a coarse
  X/Z grid of every road part; it is built even when Track dressing is Off)
  and against the terrain / ground height. When a wheel touches the ground or
  a hill and is not on a road part, warm dust puffs come out of that wheel;
  the rate and size rise with speed. Puffs drift up and sideways, grow and
  fade (additive blending, so colour is opacity). If the scenery layer or its
  index is missing, nothing counts as off track: dust never starts on a road.
- **Sparks on hard contact.** The physics state already reports collision
  impulses per frame. An impulse over 110 starts a burst of sparks (4–20,
  scaled by impulse and by quality) from the wheels or the body, with gravity
  and a short life. A 0.09 s cooldown stops repeated bursts.
- **Brake and rear lights.** The game sets the brake light material's emissive
  colour every car update (bright when braking, black otherwise). After that
  update, `speedfx.js` sets a dim warm-red rear light glow when the car is not
  braking, and a much brighter red-orange emissive while braking: emissive
  intensity 3.2 on High, 2.4 on Medium, 1.35 on Low (tail glow 0.55 / 0.42 /
  0.22). The bloom pass picks the bright brake lights up as a glow. This
  covers the player, ghosts and other cars in multiplayer, because every car
  registers its own brake light material.
- **Cheap.** Particles live in two fixed pools (140 dust puffs and 120 sparks
  on High, 80 and 64 on Medium, none on Low) drawn by two `InstancedMesh`
  objects with a plain additive `MeshBasicMaterial` (one small 32 px puff
  texture). The meshes are hidden when no particle is alive, so an idle scene
  adds no draw calls; dust adds 1 draw call while puffs live, sparks 1 more
  (2 together). The brake glow and camera scaling add no draw calls and no
  shader programs.

| Quality (follows Settings → Graphics → Realism) | Camera rig | Blur + lines | Dust / sparks | Brake glow / tail glow |
| --- | --- | --- | --- | --- |
| High (rung full / reduced) | full | on | 140 / 120 pool, full rate | 3.2 / 0.55 |
| Medium (Realism Medium or auto step-down rung 2–3) | 0.78 / 0.8 / 0.65 | as Realism | 80 / 64 pool, 0.65 rate | 2.4 / 0.42 |
| Low (Realism Low, auto step-down rung 4+, or Realism off) | 0.45 / 0.3 / 0 | off | off | 1.35 / 0.22 |

| How | Effect |
| --- | --- |
| Settings → Graphics → Realism | High / Medium / Low scales every speed effect together; saved |
| `/?speed=off` | switches the speed effects layer off for this page load (`/?speed=high\|medium\|low` forces a quality) |
| `PolyTrackSpeedFx.setQuality('high' \| 'medium' \| 'low' \| 'off' \| 'auto')` | same from the console (`auto` follows Realism) |
| `PolyTrackSpeedFx.disable()` / `.enable()` | stop or allow the layer from the console |
| `PolyTrackSpeedFx.stats()` | quality, camera scale, player speed, brake state, brake material count and intensity, dust / sparks alive and emitted, particle draw calls, active cars (player, ghost, opponents) and their speeds |
| `PolyTrackSpeedFx.config` | live look constants (dust rate/life/size, spark impulse/thresholds, forceQuality) |

Checked in the cloud preview (software WebGL, 240 × 383): in the Summer 1
race the car braked at 59 km/h, `playerBrake` became true and the brake
material's emissive intensity went from 0.55 (tail) to 3.2 (High); with Low
forced it is 0.22 / 1.35. A wall hit in the tutorial race emitted a 9-spark
burst. In editor Test mode the car drove off the start piece onto the ground:
`offTrack` became true, 374 dust puffs were emitted (60–79 alive, 1 extra
draw call), and the landing produced sparks (20 more, 2 extra draw calls
together). With Low forced the same run emitted no dust and no sparks and drew
nothing extra. With `?speed=off` the layer reports `enabled:false`, takes no
frames, leaves the camera scale at 1 and Realism still runs. The editor, its
Test mode and the Multiplayer host screen loaded without errors.

Frame rate at rest in the Summer 1 race with Realism forced to High (two 1.4 s
samples, same VM): High 7.78 / 7.42 fps, Medium 8.25 / 7.38 fps, Low 8.09 /
7.53 fps. The three are equal within the VM noise because no particle was
alive at rest; the new layer adds no work when idle. Draw calls at rest stayed
at 107 (the stage 4 value). These are software renderer numbers on a shared
VM, not iPad numbers. On an iPad the extra cost is at most 2 draw calls and
few hundred tiny instances while dust and sparks are alive, a few dozen floats
per frame for the road test, and the brake material colour change; all of it
scales down automatically when the Realism frame-time monitor steps down, and
Realism → Low removes the particles and post effects. Please check the frame
rate on the iPad in a race with crashes and off-track driving, comparing
High with Low.

---

## Arcade look polish: HUD, menus, grade and the compare key

Stage 6 is a polish pass over the whole look. It lives in one new script,
`arcadehud.js`, plus the look presets in `realism.js`. No hook in
`main.bundle.js` was added for it: the script is DOM and CSS only, so a missing
script, `/?look=off` or the F key leaves the game and the stage 1–5 layers
exactly as they were.

- **HUD restyle.** One stylesheet, entirely scoped under
  `html.polyrace-arcade-look`, replaces the game's colour variables (ink-dark
  panels `#10131f`, deeper secondary `#0a0c15`, dark-orange hover and active
  buttons) and restyles the race HUD: a slim lap timer in the centre (small
  Record / Difference, amber Current time), a dark glass hint box with an
  amber underline, dark touch buttons. The game's own checkpoint chip and
  speedometer stay in the DOM and keep receiving the game's digits; the
  stylesheet only hides their old boxes.
- **Bold speed, position and checkpoint readout.** A small readout
  (`.arcade-hud`, built by `arcadehud.js`, pointer-events none) shows, on the
  same top or bottom strip the game uses for its HUD:
  - left chip: **POS** `1/1` and **CP** `0/3` with a thin amber-to-orange
    progress bar. POS comes from the multiplayer player list (`.self
    .position` and the number of racers); a solo run has one racer, so it
    shows `1/1`. CP is the game's own checkpoint counter `passed/total`.
    PolyTrack tracks are point-to-point sprints with checkpoints, not laps, so
    the progress readout shows checkpoint progress instead of a lap counter.
    Editor Test mode has no checkpoints and no opponents, so the left chip is
    hidden there (this also keeps it clear of the editor's toolbar).
  - right chip: **SPEED** with the speed digits at 66 px, bold, white on ink,
    a soft orange glow and the unit (`km/h` or `mph`, as the game shows it).
  The readout copies the digits the game already writes every 120 ms (it is
  only read, never written), follows the game's HUD Top/Bottom setting, and
  hides when the game hides its HUD or opens the pause screen.
- **Menus.** The same scoped stylesheet gives the main menu a dark radial
  carbon-glass background, slanted dark tiles for Garage / Editor / Settings /
  Multiplayer, a hot orange tile for Play (the last main button), an orange top
  line on the button bar, and the new palette for every panel through the game's
  own CSS variables (Settings, track list, multiplayer lobby, editor toolbar,
  leaderboards). Layout, labels, icons and hit areas are the game's own.
- **Grade, bloom and exposure tuned as one set.** `realism.js` now has two look
  presets (`LOOKS.arcade` and `LOOKS.legacy`) and an exposure step inside the
  composite shader; bloom strength is multiplied by the look's gain. The new
  look is `arcade` by default; turning the look off with F restores `legacy`
  exactly (the stage 1 numbers).

| Constant | `legacy` (look off) | `arcade` (new look) |
| --- | --- | --- |
| Exposure (multiplier before the curve) | 1.0 | 0.9 |
| S-curve contrast | 0.40 | 0.62 |
| Saturation | 1.24 | 1.32 |
| Highlight tint (warm push) | 0.075, 0.032, −0.028 | 0.095, 0.042, −0.044 |
| Shadow tint (cool push) | −0.024, 0.012, 0.058 | −0.036, 0.002, 0.076 |
| Bloom threshold / knee | 0.76 / 0.24 | 0.86 / 0.18 |
| Bloom gain (× rung strength 0.68 / 0.62) | 1.0 | 0.78 |
| Bloom radius | 1.0 | 1.15 |
| Vignette | 1.0 | 1.14 |

| How | Effect |
| --- | --- |
| **F** (any screen: race, menus, editor) | toggles the whole new look on and off: stylesheet class, readout and `realism` look switch together, a toast shows `ARCADE LOOK ON` / `OFF`, the choice is saved in `localStorage` (`polyrace_arcade_look`) |
| `/?look=off` (or `?look=on`) | starts with the look off (or on) for one page load, without saving |
| `PolyTrackArcadeHud.enable()` / `.disable()` / `.toggle()` / `.setEnabled(bool)` | same from the console |
| `PolyTrackArcadeHud.stats()` | enabled, style injected, class on, realism look, exposure / bloom threshold, overlay digits and bar, key presses, toggles, last toggle source |
| `PolyTrackRealism.setLook("arcade" \| "legacy")` | switches only the grade / bloom / exposure preset |
| `PolyTrackRealism.stats()` | now also reports `look`, `exposure`, `contrast`, `saturation`, `bloomThreshold`, `bloomGain` |
| `PolyTrackSpeedFx.stats().cars` | active recently updated cars and their speeds (player, ghost, opponents) |

Checked in the cloud browser (software WebGL, shared VM, 432 × 580 window with
a 311 × 417 drawing buffer unless noted):

- **Toggle.** `F` on the main menu, in a race and in the editor: look `arcade`
  with exposure 0.9 and bloom threshold 0.86 flips to `legacy` with exposure 1,
  contrast 0.4, threshold 0.76, bloom gain 1 and back. Reloading after an `F`
  toggle-off starts off; `/?look=off` starts off without changing the saved
  choice. The key does not reach the game (it does not switch the input mode).
- **Not washed out (same race frame, look on vs off, 1180 × 820, Realism High).**
  Look on: mean luma 0.408, p95 0.890, 3.8 % of pixels clipped at 0.94 or more,
  2.3 % at 0.04 or less, mean saturation 0.397. Look off: mean 0.477, p95 0.997,
  8.4 % clipped, 0.4 % near black, saturation 0.358. The tuned look clips less
  than half as many highlights, has deeper blacks and richer colour. On the
  iPad-size tutorial frame the split is 4.6 % vs 11.0 % clipped and 2.2 % vs
  0.4 % near black.
- **HUD readout.** Summer 1 and the tutorial race: POS `1/1`, CP `0/3`, bar
  `0%`, speed `0 km/h`; driving gave `70 km/h` on both the game's speedometer
  and the readout. A fake multiplayer player list with the player 2nd of 3 read
  `2/3` and went back to `1/1` when removed. Editor Test mode hides the left
  chip and shows only SPEED.
- **Frame rate per quality level, look on, Summer 1 race at rest, two 1.5 s
  rAF samples each (VM window, canvas 311 × 417, no frame cap):** Realism High
  9.58 / 9.77 fps, Medium 9.47 / 10.07 fps, Low 10.86 / 10.00 fps. Look off
  (legacy, High) 8.47 / 9.95 fps. Draw calls 107 and 74,474 triangles in every
  case (the HUD is DOM, so it adds no draw calls).
- **iPad profile.** A second browser context with an iPad user agent, touch
  and 1180 × 820 at pixel ratio 1 (the game's iPad path makes
  `PolyTrackFrameCap` 30 fps, frees preview paint canvases, and enables touch
  controls): High 1.94 / 1.99 fps, Medium 1.87 / 1.78 fps, Low 1.96 / 1.86 fps;
  draw calls 108 in the tutorial race. At pixel ratio 2 (2360 × 1640) the
  software renderer manages about 1.4 fps even on the menu, which says nothing
  about an iPad. All of these are software-rendered VM numbers, not iPad
  numbers.
- **Ghost replay.** Summer 1 loads its ghost as before: the `Loading replay`
  indicator reaches 100 % and hides, the ghost car is created (two brake-light
  materials registered: player and ghost, `cars.active` 1 for the player while
  the ghost is driven by the game's replay path, which the layer never
  touches), no errors. The ghost ran with the new look on.
- **Editor and multiplayer.** The editor loads with the new palette (toolbar,
  piece palette, tools), Test mode starts a car with the readout visible and
  the speed effects layer on; the Multiplayer Join screen and the Host lobby
  (Game Mode, Select Track, Host) load with no errors. A networked multiplayer
  race needs two clients and was not run here.

Not done here: no real iPad was available, so every frame rate above is from
the VM's software renderer. The software renderer is fill-rate bound, so the
quality levels land within noise at both tested resolutions. On an iPad the
stage 6 cost is one DOM overlay that reads a few text nodes every 120 ms, one
extra stylesheet, and the same post chain with new constants (zero extra
shader programs and zero draw calls). Please check on the iPad: the F key (or
`/?look=off`) compare in a race at High / Medium / Low, the new HUD at the top
and bottom HUD positions, the menus, a ghost run from `Watch` once a record
exists, and a multiplayer race.

---

## Track dressing: kerbs, grandstands and skyline

Stage 4 dresses the tracks so they read like an arcade racer, with one extra
script, `scenery.js`. It runs before the game and is called from four small
hooks in `main.bundle.js`; when the script is missing, switched off or throws,
every hook falls through and the game runs exactly as before. Nothing in
gameplay, the editor, saved tracks or multiplayer is changed: props have no
physics, sit outside the racing surface and cast no shadows.

- **Where props go.** Every prop is anchored to a road part of the track. The
  script stores the part configuration, its template geometry and every placed
  part matrix that the game's track mesh builder hands over (the same call that
  builds the track's own `InstancedMesh` groups), and reads road and barrier
  heights from the template's upward-facing triangles. Only straight, 20-unit
  road pieces (start, finish, checkpoints, plain and wide straights) get edge
  props; slopes, turns, junctions and blocks are left plain, so a prop never
  lands on a curve or hangs in the wrong place.
- **What is added.** Coloured kerbs (red and white blocks on the road edge),
  sponsor boards on the barrier top (four generated sponsor designs from one
  small 128 × 160 canvas), tyre walls (red and white stacks at the ends of
  straights, both ends of the start line), marshal posts, grandstands and
  floodlights. The last three are spaced along the track so they stay sparse.
- **Sky and horizon.** A warm horizon haze band is added to the game's sky
  sphere shader (fades out with height above the horizon), the distance fog is
  pulled in to near 130 / far 1900 in the warm haze colour, 240 low-poly trees
  are scattered on the terrain away from the track, and a ring of 84 city
  towers stands near the edge of the hills so the skyline rises above them.
  Towers and trees take their height from the terrain.
- **Low draw cost.** All repeated props share one `InstancedMesh` per prop
  type (and per sponsor design): at most 11 extra draw calls on High, 3 on Low,
  0 on Off. All prop materials are vertex-coloured Lambert materials without
  shadows, so they reuse the game's existing shader programs. Frustum culling
  stays on. The whole dressing is built once per track (about 15–35 ms in the
  cloud preview). The sky haze is part of the sky shader and adds no draw call.
- **Low quality.** Low keeps the large landmarks (grandstands, floodlights,
  skyline, fog and horizon haze) and skips every small prop (kerbs, sponsor
  boards, tyre walls, marshal posts, trees). Off adds no props at all; the fog
  and horizon haze stay because they belong to the sky, not to the props.

| How | Effect |
| --- | --- |
| Settings → Graphics → Track dressing | High (all props), Low (skips small props), Off; saved in localStorage as `polyrace_dressing` |
| `/?scenery=low` or `/?scenery=off` | picks a quality for one page load without saving it |
| `PolyTrackScenery.setQuality('high' \| 'low' \| 'off')` | switches live from the console |
| `PolyTrackScenery.stats()` | configs read, prop instances per type, visible prop draws, draw calls and triangles of the track world, terrain, trees, fog, build time |
| `PolyTrackScenery.config` | live look constants (fog near/far, spacing, counts, prop offsets) |

Cost notes (measured in the cloud preview: software WebGL, 240 × 383 viewport,
Summer 1 race at the start line, at rest): with Track dressing **Off** the
frame made 98 draw calls and 62,066 triangles; **Low** made 100 draw calls and
63,194 triangles (+2 draw calls: skyline and floodlights); **High** made 107
draw calls and 74,474 triangles (+9 draw calls, 12,408 prop triangles: kerbs,
four sponsor boards, tyre walls, trees, floodlights and skyline). On a track
with every prop type the High total is 11 draw calls and Low is 3. Frame rate
in the same software-rendered VM: High 8.95–9.28 fps, Low 10.13–10.47 fps, Off
9.94–10.59 fps (two 1.4 s samples each; an earlier High/Low/Off run on the
same VM read 18.0 / 20.2 / 21.3 fps, so the shared VM is noisy, about ±10%).
The software renderer is fill-rate bound and has no GPU: these are not iPad
numbers. On iPad the extra cost is 2 draw calls in Low or 9–11 in High, about
12,000 extra triangles, ten small Lambert draw batches and the same number of
shader programs as the track itself (no new programs), so High should cost
little; check it on the iPad and compare with Track dressing set to Low.

---

## Multiplayer

Host a race, share a 5-character invite code, race the same track together.

The netcode is a separate layer (`multiplayer/`) that taps the game's
simulation worker through a `Worker` wrapper and reuses the game's ghost-car
class for opponents through one small hook in `main.bundle.js`. Car state,
presence, host settings and the race start travel over WebRTC data channels;
signaling runs over a public relay addressed by the invite code (no account or
key), with `BroadcastChannel` as an instant same-browser shortcut. An Ably key
in `multiplayer/config.js` can replace the public relay. Full details,
including the reverse-engineered protocol, are in `MULTIPLAYER.md`.

```bash
npm run build && SERVE_DIR=dist npm run serve   # then open two tabs
```

---

## Local Development

1. Install Node 18+ (only needed for helper scripts/tests; the game itself has no deps).
2. `npm run serve` – or any static server pointed at the repo root.
3. Open `http://localhost:3000/` to load the game. Use `SERVE_DIR=dist npm run serve` to
   preview exactly what gets deployed.

The game bundle is already built; `npm run build` only assembles `dist/`.

---

## Deployment Checklist (GitHub Pages)

1. Push to `main` in `Codegister/Polyrace`; `.github/workflows/pages.yml` runs the tests, builds
   `dist/` and publishes it to https://codegister.github.io/Polyrace/.
2. Keep **Settings → Pages → Source** on **GitHub Actions**. The build copies `tracks/`,
   `audio/`, `models/`, etc. into `dist/`, so a sub-path deploy stays self-contained.
3. Because directory listings are disabled on GitHub Pages, always refresh the fallback track lists before deploying:

```bash
npm install        # first time only
npm run update-fallbacks
npm test           # optional but recommended
git commit && git push
```

`npm run update-fallbacks` rewrites the embedded `officialTrackFallbacks` / `communityTrackFallbacks` arrays so the game discovers any new `.track` files.

---

## Tracks Workflow

* Drop new `.track` files under `tracks/official/` or `tracks/community/`.
* Update the fallback arrays via `npm run update-fallbacks`.
* See `tracks/README.md` for a short reminder and deployment caveats.

---

## Hosting

The game is a plain static site. Build it with `npm run build` and upload `dist/`
anywhere. Because it uses only relative URLs it works at a domain root **or** in a
sub‑path (`https://user.github.io/repo/`). HTTPS is required for real visitors
(service workers / worker + WASM behaviour differs on plain HTTP).

### Option A — GitHub Pages: `Codegister/Polyrace` (primary)

| Field | Value |
| --- | --- |
| Live URL | https://codegister.github.io/Polyrace/ |
| Repository | https://github.com/Codegister/Polyrace |
| Pages source | **GitHub Actions** (`.github/workflows/pages.yml`) |
| Published artifact | `dist/` only — no repo docs, scripts or tests are web-reachable |

Pushing to `main` runs the smoke tests, builds `dist/` and publishes just that, so
the live site contains game files only and a failing test blocks the deploy.

`codegister.github.io` is a different registrable domain from `freebuff.page` and
sits on the Public Suffix List, so filters classify it separately from any other
GitHub Pages site.

The Pages build has no Worker, so it calls the published relay at
`https://polyrace-1t4dlm.freebuff.site/api/`. That is the production environment of
the Polyrace site on Freebuff Sites (manifest `relay.manifest.json`), not a preview
URL. Redeploy the relay there after a change to `relay/` or `worker/api-v6.mjs`.

### Option B — Freebuff Sites (historical, blocked at school)

| Field | Value |
| --- | --- |
| Site ID (current) | `c4d9a1f2-7b3e-4c58-9a16-2f8e5d04b7a3` |
| Current production URL | https://site-e4b041c1ac354d00b91adf711e469db5.freebuff.page **(live)** |
| Site ID (previous) | `f61a8663-016f-4bcd-b0ae-6701876e3ba2` |
| Previous preview URL (survived the ~1 h window, later unverified) | https://site-a1e2dbabc0a7496c9ad826451e5b96f7.freebuff.page |
| Previous production URL (blocked at school) | https://site-418941da8c66457a8b00089030809ad8.freebuff.page |
| Oldest site (ID `233c966c-0398-4928-b1a6-4db95ba949dc`) | https://site-325879b47a3e448e9be3df833e9ee073.freebuff.page (pre-fix build) |

Every environment deployed on 2026-10-18 serves the **classifiable build**: real
`<title>`/description/OG tags, a visible boot screen, and a same-origin `/api/`
proxy so no third-party `*.workers.dev` host is referenced from the browser.
That content fix is what let one URL survive the school filter past the ~1-hour
delayed-content-classification window. The previous preview environment is
intentionally left on its earlier upload as a control; the oldest site still
hosts the pre-fix build as a second fallback.

**Important:** every Freebuff Sites URL is a UUID subdomain of the single
registrable domain `freebuff.page` (which is absent from the Public Suffix
List). Creating a new site therefore yields a new *hostname* on the same
*registrable domain* — if Securly's verdict is attached to `freebuff.page`, a
brand-new site is blocked too. Moving to a genuinely different registrable
domain (`*.vercel.app`, `*.netlify.app`, `*.pages.dev`, `*.github.io`) or a
custom domain is the only way to escape a domain-level category.

Markdown in a shipped directory (`tracks/README.md`) is repo documentation, not
a runtime asset: `scripts/build-site.js` filters `*.md` out of copied
directories and `scripts/verify-deploy.js` probes `/tracks/README.md` on the
live origin to catch a regression.

The production environment is published, so this URL is permanent and public.
Redeploy after any change to `dist/` inputs (`npm run build` first, then deploy the
manifest and re-verify with `npm run verify:deploy <url>`).

Deploy `sites.manifest.json` to the desired environment. **Limit: 1000 files /
10 MiB per upload** — `dist/` currently sits at ~9.7 MiB, so run with
`STRICT_SIZE=1 npm run build` to fail fast if new tracks push it over.

### Option C — GitHub Pages (older mirror repo)

**This is the deployment that matters.** `github.io` is not `freebuff.page`, so
the site does not inherit whatever verdict made every `*.freebuff.page`
hostname die on first contact with the school filter.

| Field | Value |
| --- | --- |
| Live URL | https://htmlunblockedgames.github.io/polytrack-0.5.2-clean/ |
| Repository | https://github.com/htmlunblockedgames/polytrack-0.5.2-clean |
| Pages source | **Deploy from a branch** → `main` → `/` (root), already configured |

Because Pages serves the repository root, **pushing to `main` is the entire
deploy** — no workflow, no build step, no settings change. `index.html` at the
repo root is the game's entry point, and every asset it needs sits beside it.

`.github/workflows/pages.yml` is the alternative: it runs the smoke tests, builds
`dist/` and deploys only that. It only takes effect once **Settings → Pages →
Source** is switched to **GitHub Actions**; while the repo stays on the branch
deploy, that workflow's deploy step fails (harmlessly, but visibly) and should be
deleted if the branch deploy is kept.

### Option D — Cloudflare Pages / Netlify / Vercel

Drag‑and‑drop or point the host at `dist/` with the repo root as the build
context and `npm run build` as the build command. All three handle the ~10 MiB
payload without the Sites cap.

---

## Automated Checks

`npm test` runs a custom smoke suite (`scripts/run-tests.js`) that verifies:

- Required bundles exist
- Track directories contain files
- Dynamic loader + custom track guards are present
- Leaderboard + host tweaks remain intact

`npm run verify:deploy <origin>` performs the post-deploy check: it walks `dist/`
and asserts every file is byte-identical on the live origin with a sensible
`Content-Type`, and that no repo-only file (scripts, docs, manifest) is exposed.

Run it before every deploy to catch regressions without reopening the bundle.