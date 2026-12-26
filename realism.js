/* PolyTrack Realism graphics layer.
 *
 * A cheap, self-contained post-processing layer that gives the game an arcade
 * racer look without touching gameplay, the editor or multiplayer. It is one
 * extra script: the game calls `PolyTrackRealism.render(renderer, scene,
 * camera, three)` once per frame from its own render wrapper (one small hook
 * in main.bundle.js, like the frame cap). If this script is missing, that hook
 * falls straight through to the game's own `renderer.render(scene, camera)`.
 *
 * What it does, in one frame:
 *   1. draws the scene into one off-screen target (multisampled, no floating
 *      point buffers) instead of straight to the canvas;
 *   2. pulls the bright spots out of it at half resolution (sun, specular
 *      highlights, tail lights) and blurs them with a separable 9-tap
 *      Gaussian, ping-ponging between two half-resolution targets;
 *   3. composites to the screen with a hand-written shader: radial motion
 *      blur toward the vanishing point (skipped when the car is slow),
 *      coloured speed lines, a saturated blue/orange colour grade, the bloom
 *      and a vignette.
 *
 * Everything scales with the car's speed, read from the game's own
 * speedometer HUD. There is no screen-space reflection, no ray tracing and
 * no floating point render target: bloom lives at half resolution in RGBA8.
 *
 * Realism setting (Settings -> Graphics -> Realism, saved in localStorage):
 *   High    full chain: two bloom blur passes, 4x multisampling (2x above
 *           3 MP of drawing buffer), motion blur, speed lines, grade, vignette
 *   Medium  one bloom blur pass, 2x multisampling, motion blur, speed lines
 *   Low     effects off: renders straight to the screen, the safe fallback
 *
 * Frame-time monitor: every rendered frame is timed. If the average frame time
 * of a 1.2 s window is more than 10% over the current frame target (the
 * PolyTrackFrameCap target on iPad: 30 fps by default, 60 fps with ?fps=60;
 * 60 fps elsewhere), the effects walk one rung down the ladder; a window more
 * than 45% over steps two. The monitor never steps below "off", which is the
 * unprocessed game and therefore the iPad baseline: the layer can never cost
 * more than the game did before it existed. Step-down is one-way for the
 * session; pick the level again in Settings (or call setLevel) to retry.
 *
 * Turning it off:
 *   - Settings -> Graphics -> Realism -> Low, or
 *   - add ?realism=off (or ?realism=low|medium|high) to the URL, or
 *   - PolyTrackRealism.disable() / .enable() / .setLevel("low") in the console.
 * PolyTrackRealism.stats() reports the level, the current rung, frame times
 * and whether the monitor stepped down.
 */
(function (global) {
  "use strict";

  var STORAGE_KEY = "polyrace_realism";
  var DEFAULT_LEVEL = "high";
  var LEVEL_START = { high: 0, medium: 1, low: 5 };
  var OFF_RUNG = 5;

  // The quality ladder, best first. The monitor walks down from the chosen
  // level's start rung; the last rung is the untouched game.
  var RUNGS = [
    { id: "full", bloomPasses: 2, msaa: 4, motionBlur: true, speedLines: true, bloomStrength: 0.68 },
    { id: "reduced", bloomPasses: 1, msaa: 2, motionBlur: true, speedLines: true, bloomStrength: 0.62 },
    { id: "no-motion-blur", bloomPasses: 1, msaa: 2, motionBlur: false, speedLines: true, bloomStrength: 0.62 },
    { id: "speed-lines", bloomPasses: 0, msaa: 2, motionBlur: false, speedLines: true, bloomStrength: 0 },
    { id: "grade-only", bloomPasses: 0, msaa: 2, motionBlur: false, speedLines: false, bloomStrength: 0 },
    { id: "off", bloomPasses: 0, msaa: 0, motionBlur: false, speedLines: false, bloomStrength: 0 },
  ];

  // Look presets: the colour grade, bloom and exposure tuned as one set.
  // "arcade" is the stage 6 look: lower exposure, a stronger S-curve, richer
  // colour, a higher bloom threshold (only sun, lamps and lights glow), a
  // tighter bloom and a deeper vignette, so the picture keeps deep blacks
  // instead of a milky haze. "legacy" is the very first stage 1 grade, kept
  // exactly, so one key (F, through PolyTrackArcadeHud) can compare both live.
  var LOOKS = {
    legacy: {
      exposure: 1.0,
      contrast: 0.4,
      saturation: 1.24,
      highlightTint: [0.075, 0.032, -0.028],
      shadowTint: [-0.024, 0.012, 0.058],
      bloomThreshold: 0.76,
      bloomKnee: 0.24,
      bloomRadius: 1.0,
      bloomGain: 1.0,
      vignette: 1.0,
    },
    arcade: {
      exposure: 0.9,
      contrast: 0.62,
      saturation: 1.32,
      highlightTint: [0.095, 0.042, -0.044],
      shadowTint: [-0.036, 0.002, 0.076],
      bloomThreshold: 0.86,
      bloomKnee: 0.18,
      bloomRadius: 1.15,
      bloomGain: 0.78,
      vignette: 1.14,
    },
  };
  var DEFAULT_LOOK = "arcade";

  // Look constants. Tweak live from the console through PolyTrackRealism.config.
  // applyLook() below fills the grade and bloom values from a LOOKS preset.
  var tune = {
    speedFullKmh: 300, // speed at which the speed effects reach full strength
    speedStart: 0.34, // fraction of full speed where the effects start to fade in
    motionBlur: 0.085, // zoom-blur length at the screen edge at full speed
    exposure: 1.0,
    contrast: 0.4,
    saturation: 1.24,
    highlightTint: [0.075, 0.032, -0.028],
    shadowTint: [-0.024, 0.012, 0.058],
    bloomThreshold: 0.76,
    bloomKnee: 0.24,
    bloomRadius: 1.0,
    bloomGain: 1.0,
    grade: 1.0,
    vignette: 1.0,
  };

  function normaliseLook(value) {
    return value === "arcade" || value === "legacy" ? value : null;
  }

  /** Fill the live look constants from a preset. Manual edits to config are lost. */
  function applyLookToTune(name) {
    var preset = LOOKS[normaliseLook(name)];
    if (!preset) return false;
    tune.exposure = preset.exposure;
    tune.contrast = preset.contrast;
    tune.saturation = preset.saturation;
    tune.highlightTint = preset.highlightTint.slice();
    tune.shadowTint = preset.shadowTint.slice();
    tune.bloomThreshold = preset.bloomThreshold;
    tune.bloomKnee = preset.bloomKnee;
    tune.bloomRadius = preset.bloomRadius;
    tune.bloomGain = preset.bloomGain;
    tune.vignette = preset.vignette;
    return true;
  }

  // Frame-time monitor.
  var WINDOW_MS = 1200;
  var WARMUP_MS = 2500;
  var MIN_FRAMES = 8;
  var MAX_FRAME_MS = 100; // longer than this is a stall (tab switch, shader compile)
  var SLOW_FACTOR = 1.1; // > 10% over the target frame time is a slow window
  var VERY_SLOW_FACTOR = 1.45; // > 45% over takes a double step
  var STEP_COOLDOWN_MS = 1000;
  var SETTLE_MS = 500;
  var DEFAULT_TARGET_FPS = 60;

  // A multisampled target costs 4+ bytes per sample per pixel. Above this many
  // drawing-buffer pixels High drops from 4x to 2x samples, so a full-size
  // iPad does not spend ~200 MB on renderbuffers.
  var MSAA_PIXEL_CAP = 3000000;

  // ------------------------------------------------------------ pure helpers

  function normaliseLevel(value) {
    if (value === "high" || value === "medium" || value === "low") return value;
    return null;
  }

  function startRung(level) {
    var rung = LEVEL_START[normaliseLevel(level) || DEFAULT_LEVEL];
    return rung === undefined ? 0 : rung;
  }

  /** The frame target the effects must hold: the iPad loop cap, else 60 fps. */
  function resolveTargetFps(cap) {
    var fps = cap && typeof cap.targetFps === "number" ? cap.targetFps : 0;
    return fps > 0 ? fps : DEFAULT_TARGET_FPS;
  }

  /** How many rungs an average frame time asks for: 0, 1 or 2. */
  function stepFor(avgMs, targetFps) {
    if (!(avgMs > 0) || !(targetFps > 0)) return 0;
    var targetMs = 1000 / targetFps;
    if (avgMs > targetMs * VERY_SLOW_FACTOR) return 2;
    if (avgMs > targetMs * SLOW_FACTOR) return 1;
    return 0;
  }

  function nextRung(rung, step) {
    var next = rung + (step > 0 ? step : 0);
    if (next >= OFF_RUNG) return OFF_RUNG;
    return next;
  }

  /** 0..1 speed factor that drives the motion blur and the speed lines. */
  function speedFactor(kmh, start, fullKmh) {
    var begin = typeof start === "number" ? start : tune.speedStart;
    var full = typeof fullKmh === "number" ? fullKmh : tune.speedFullKmh;
    if (!(kmh > 0) || !(full > 0)) return 0;
    var t = Math.min(kmh / full, 1);
    var s = (t - begin) / (1 - begin);
    if (s <= 0) return 0;
    if (s >= 1) return 1;
    return s * s * (3 - 2 * s);
  }

  /** Half-resolution bloom size for a drawing buffer. */
  function bloomSize(width, height) {
    return { width: Math.max(1, width >> 1), height: Math.max(1, height >> 1) };
  }

  // Exposed so the smoke tests can check the ladder and thresholds without a
  // browser (the same pattern as perf.js and track-stream.js).
  global.__POLYTRACK_REALISM__ = {
    LEVEL_START: LEVEL_START,
    OFF_RUNG: OFF_RUNG,
    RUNGS: RUNGS,
    LOOKS: LOOKS,
    DEFAULT_LOOK: DEFAULT_LOOK,
    normaliseLook: normaliseLook,
    startRung: startRung,
    resolveTargetFps: resolveTargetFps,
    stepFor: stepFor,
    nextRung: nextRung,
    speedFactor: speedFactor,
    bloomSize: bloomSize,
    SLOW_FACTOR: SLOW_FACTOR,
    VERY_SLOW_FACTOR: VERY_SLOW_FACTOR,
    WINDOW_MS: WINDOW_MS,
    WARMUP_MS: WARMUP_MS,
    MIN_FRAMES: MIN_FRAMES,
    MSAA_PIXEL_CAP: MSAA_PIXEL_CAP,
    DEFAULT_TARGET_FPS: DEFAULT_TARGET_FPS,
  };

  var doc = global.document;
  if (!doc || typeof doc.createElement !== "function") return;

  // ---------------------------------------------------------------- shaders
  //
  // Written for WebGL2 with GLSL ES 1.00 (the default for Three.js
  // ShaderMaterial). Colour values are display-referred: the game renders with
  // a linear-sRGB output colour space and no tone mapping, and a render target
  // without a colour space does the same, so the scene pass looks exactly like
  // the game's direct-to-canvas pass and the grade works on the same pixels
  // the player used to see.

  var QUAD_VERTEX = [
    "varying vec2 vUv;",
    "void main() {",
    "  vUv = uv;",
    "  gl_Position = vec4(position.xy, 0.0, 1.0);",
    "}",
  ].join("\n");

  // Four-tap box downsample to half resolution + soft bright-pass threshold.
  var BRIGHT_FRAGMENT = [
    "uniform sampler2D tDiffuse;",
    "uniform vec2 uTexel;",
    "uniform float uThreshold;",
    "uniform float uKnee;",
    "varying vec2 vUv;",
    "void main() {",
    "  vec3 c = texture2D(tDiffuse, vUv + uTexel * vec2(-0.5, -0.5)).rgb;",
    "  c += texture2D(tDiffuse, vUv + uTexel * vec2(0.5, -0.5)).rgb;",
    "  c += texture2D(tDiffuse, vUv + uTexel * vec2(-0.5, 0.5)).rgb;",
    "  c += texture2D(tDiffuse, vUv + uTexel * vec2(0.5, 0.5)).rgb;",
    "  c *= 0.25;",
    "  float brightness = max(c.r, max(c.g, c.b));",
    "  float weight = smoothstep(uThreshold, uThreshold + uKnee, brightness);",
    "  gl_FragColor = vec4(c * weight, 1.0);",
    "}",
  ].join("\n");

  // Separable 9-tap Gaussian folded into five bilinear taps.
  var BLUR_FRAGMENT = [
    "uniform sampler2D tDiffuse;",
    "uniform vec2 uStep;",
    "varying vec2 vUv;",
    "void main() {",
    "  vec3 c = texture2D(tDiffuse, vUv).rgb * 0.227027;",
    "  c += (texture2D(tDiffuse, vUv + uStep * 1.384615).rgb + texture2D(tDiffuse, vUv - uStep * 1.384615).rgb) * 0.316216;",
    "  c += (texture2D(tDiffuse, vUv + uStep * 3.230769).rgb + texture2D(tDiffuse, vUv - uStep * 3.230769).rgb) * 0.070270;",
    "  gl_FragColor = vec4(c, 1.0);",
    "}",
  ].join("\n");

  // Final pass: radial motion blur (edges only, to keep the car sharp),
  // speed lines, blue/orange grade, bloom and vignette. Every effect is a
  // uniform branch so one program serves every rung of the ladder.
  var COMPOSITE_FRAGMENT = [
    "uniform sampler2D tDiffuse;",
    "uniform sampler2D tBloom;",
    "uniform float uAspect;",
    "uniform float uTime;",
    "uniform float uSpeed;", // 0..1, smoothed speed factor
    "uniform float uBloom;", // bloom strength (0 = off)
    "uniform float uMotionBlur;", // zoom-blur length at the edge (0 = off)
    "uniform float uSpeedLines;", // 0 or 1 (still scaled by uSpeed)
    "uniform float uGrade;", // 0..1
    "uniform float uVignette;", // 0..1
    "uniform float uExposure;", // grade-time exposure multiplier
    "uniform float uContrast;", // 0..1 S-curve strength
    "uniform float uSaturation;", // 1 = unchanged
    "uniform vec3 uHighTint;", // warm highlight push
    "uniform vec3 uShadowTint;", // cool shadow push
    "varying vec2 vUv;",
    "",
    "float hash11(float p) {",
    "  p = fract(p * 0.1031);",
    "  p *= p + 33.33;",
    "  p *= p + p;",
    "  return fract(p);",
    "}",
    "",
    "vec3 gradeColor(vec3 c) {",
    "  // exposure first, so the S-curve below works on the exposed image",
    "  c = clamp(c * uExposure, 0.0, 1.0);",
    "  // S-curve contrast",
    "  vec3 curved = c * c * (3.0 - 2.0 * c);",
    "  c = mix(c, curved, uContrast);",
    "  // saturation",
    "  float luma = dot(c, vec3(0.2126, 0.7152, 0.0722));",
    "  c = mix(vec3(luma), c, uSaturation);",
    "  // split tone: warm highlights, cool blue shadows",
    "  float high = smoothstep(0.42, 1.0, luma);",
    "  float low = 1.0 - smoothstep(0.0, 0.5, luma);",
    "  c += uHighTint * high;",
    "  c += uShadowTint * low;",
    "  return clamp(c, 0.0, 1.0);",
    "}",
    "",
    "void main() {",
    "  vec2 centered = vUv - 0.5;",
    "  vec2 p = centered * vec2(uAspect, 1.0);",
    "  float radius = length(p);",
    "",
    "  vec3 col;",
    "  float blur = uMotionBlur * smoothstep(0.10, 0.62, radius);",
    "  if (blur > 0.0005) {",
    "    float jitter = hash11(vUv.x * 312.7 + vUv.y * 157.3 + uTime * 13.7);",
    "    vec3 acc = vec3(0.0);",
    "    float total = 0.0;",
    "    for (int i = 0; i < 6; i++) {",
    "      float t = (float(i) + jitter) / 6.0;",
    "      float w = 1.0 - 0.55 * t;",
    "      acc += texture2D(tDiffuse, centered * (1.0 - blur * t) + 0.5).rgb * w;",
    "      total += w;",
    "    }",
    "    col = acc / total;",
    "  } else {",
    "    col = texture2D(tDiffuse, vUv).rgb;",
    "  }",
    "",
    "  if (uGrade > 0.001) {",
    "    col = mix(col, gradeColor(col), uGrade);",
    "  }",
    "",
    "  if (uBloom > 0.001) {",
    "    col += texture2D(tBloom, vUv).rgb * uBloom;",
    "  }",
    "",
    "  float lines = uSpeedLines * uSpeed;",
    "  if (lines > 0.001) {",
    "    // Mirrored polar angle: no seam on the left edge.",
    "    float angle = abs(atan(p.y, p.x)) / 3.14159265;",
    "    float cells = 84.0;",
    "    float x = angle * cells;",
    "    float id = floor(x);",
    "    float f = fract(x) - 0.5;",
    "    float rndA = hash11(id * 1.31 + 4.7);",
    "    float rndB = hash11(id * 2.73 + 11.3);",
    "    float rndC = hash11(id * 4.19 + 7.9);",
    "    float width = mix(0.05, 0.16, rndC);",
    "    float line = 1.0 - smoothstep(0.0, width, abs(f));",
    "    float phase = fract(rndA + uTime * (0.55 + 1.05 * rndB));",
    "    float head = 0.16 + 0.92 * phase;",
    "    float len = 0.09 + 0.22 * rndB;",
    "    float dash = smoothstep(head - len, head, radius) * (1.0 - smoothstep(head, head + 0.015, radius));",
    "    float enabledCell = step(0.42, hash11(id * 6.31 + 2.3));",
    "    float streak = line * dash * enabledCell * smoothstep(0.16, 0.42, radius);",
    "    col += vec3(0.70, 0.86, 1.0) * streak * lines * 0.90;",
    "  }",
    "",
    "  float vignette = length(centered * vec2(1.28, 1.0));",
    "  col *= 1.0 - 0.42 * uVignette * smoothstep(0.32, 0.86, vignette);",
    "",
    "  gl_FragColor = vec4(clamp(col, 0.0, 1.0), 1.0);",
    "}",
  ].join("\n");

  // ---------------------------------------------------------- three access
  //
  // Three.js is bundled and minified inside main.bundle.js, so its class names
  // are mangled there. The render wrapper hands the layer the same module
  // object it uses; these are the export keys of the classes the layer needs
  // (WebGLRenderTarget, ShaderMaterial, OrthographicCamera, PlaneGeometry,
  // Scene, Mesh in this bundle). A different bundle simply disables the layer
  // and the game keeps its direct render path.

  var THREE_EXPORTS = {
    WebGLRenderTarget: "nWS",
    ShaderMaterial: "BKk",
    OrthographicCamera: "qUd",
    PlaneGeometry: "bdM",
    Scene: "Z58",
    Mesh: "eaF",
  };

  var GL_LINEAR = 1006;
  var GL_CLAMP_TO_EDGE = 1001;
  var GL_RGBA = 1023;
  var GL_UNSIGNED_BYTE = 1009;

  // ----------------------------------------------------------------- state

  var now =
    global.performance && typeof global.performance.now === "function"
      ? function () {
          return global.performance.now();
        }
      : function () {
          return Date.now();
        };

  var state = {
    enabled: true,
    look: DEFAULT_LOOK,
    level: DEFAULT_LEVEL,
    rung: startRung(DEFAULT_LEVEL),
    autoSteps: 0,
    autoStepped: false,
    slowWindows: 0,
    frames: 0,
    broken: false,
  };

  var monitor = {
    samples: [],
    windowStart: 0,
    lastFrame: 0,
    settledAt: 0,
    lastStepAt: 0,
    dt: 0,
    avgMs: 0,
    fps: 0,
    targetFps: DEFAULT_TARGET_FPS,
  };

  var speed = { shown: 0, elapsed: 0, el: null, unitEl: null };

  var gfx = null; // renderer-bound GPU objects, created on first frame

  // URL and stored level. `?realism=off` disables the layer for this page
  // load without touching the saved setting.
  function readInitialConfiguration() {
    var urlLevel = null;
    try {
      var match = /[?&]realism=([a-z0-9]+)/i.exec(global.location.search || "");
      if (match) urlLevel = match[1].toLowerCase();
    } catch (err) {
      urlLevel = null;
    }
    if (urlLevel === "off" || urlLevel === "0" || urlLevel === "false") {
      state.enabled = false;
    } else if (normaliseLevel(urlLevel)) {
      return urlLevel;
    }
    try {
      var saved = global.localStorage && global.localStorage.getItem(STORAGE_KEY);
      if (normaliseLevel(saved)) return saved;
    } catch (err) {
      /* storage can be blocked (private browsing); use the default */
    }
    return DEFAULT_LEVEL;
  }

  state.level = readInitialConfiguration();
  state.rung = startRung(state.level);

  function resetMonitor() {
    monitor.samples.length = 0;
    monitor.windowStart = 0;
    monitor.settledAt = 0;
    monitor.lastStepAt = 0;
    monitor.lastFrame = 0;
    monitor.avgMs = 0;
    monitor.fps = 0;
  }

  function saveLevel(level) {
    try {
      if (global.localStorage) global.localStorage.setItem(STORAGE_KEY, level);
    } catch (err) {
      /* ignore: the setting still applies to this session */
    }
  }

  // --------------------------------------------------------- frame monitor

  function trackFrame(at) {
    var dt = monitor.lastFrame !== 0 ? at - monitor.lastFrame : 0;
    if (dt > 0 && dt <= MAX_FRAME_MS) monitor.samples.push(dt);
    monitor.lastFrame = at;
    monitor.dt = dt > 0 ? Math.min(dt, 100) / 1000 : 0;

    if (monitor.settledAt === 0) monitor.settledAt = at + WARMUP_MS;
    if (at < monitor.settledAt) {
      monitor.samples.length = 0;
      return;
    }
    if (monitor.windowStart === 0) {
      monitor.windowStart = at;
      monitor.samples.length = 0;
      return;
    }
    if (at - monitor.windowStart >= WINDOW_MS) evaluateMonitor(at);
  }

  function evaluateMonitor(at) {
    var count = monitor.samples.length;
    var total = 0;
    for (var i = 0; i < count; i++) total += monitor.samples[i];
    monitor.samples.length = 0;
    monitor.windowStart = at;

    // Too few frames: a hidden tab or a stall, not frame pacing.
    if (count < MIN_FRAMES) return;

    var avg = total / count;
    monitor.avgMs = avg;
    monitor.fps = avg > 0 ? 1000 / avg : 0;

    var targetFps = resolveTargetFps(global.PolyTrackFrameCap);
    monitor.targetFps = targetFps;
    var step = stepFor(avg, targetFps);
    if (step <= 0) return;

    state.slowWindows++;
    if (at - monitor.lastStepAt < STEP_COOLDOWN_MS) return;

    var next = nextRung(state.rung, step);
    // Already at the floor ("off"): nothing below the untouched game.
    if (next === state.rung) return;

    state.rung = next;
    state.autoSteps++;
    state.autoStepped = true;
    monitor.lastStepAt = at;
    monitor.windowStart = 0;
    monitor.settledAt = at + SETTLE_MS;
    monitor.samples.length = 0;
    refreshSettingsRow();
  }

  // ------------------------------------------------------------ speed input

  function elementConnected(el) {
    if (!el) return false;
    if (typeof el.isConnected === "boolean") return el.isConnected;
    return !!doc.documentElement && doc.documentElement.contains(el);
  }

  // The game's speedometer is DOM: `.speedometer-ui > .box > .container` with
  // the digits in the first span and "km/h" or "mph" in the second. Reading it
  // avoids any coupling to the car or the physics worker.
  function readSpeedKmh() {
    if (!elementConnected(speed.el)) {
      speed.el = null;
      speed.unitEl = null;
      var box = doc.querySelector ? doc.querySelector(".speedometer-ui:not(.hidden) > .box > .container") : null;
      if (!box || box.children.length < 1) return -1;
      speed.el = box.children[0];
      speed.unitEl = box.children[1] || null;
    }
    var kmh = parseFloat(speed.el.textContent);
    if (!isFinite(kmh)) return 0;
    if (kmh < 0) kmh = 0;
    if (speed.unitEl && /mph/i.test(speed.unitEl.textContent || "")) kmh *= 1.609344;
    return kmh;
  }

  function updateSpeed() {
    var kmh = readSpeedKmh();
    var target = kmh > 0 ? speedFactor(kmh) : 0;
    var dt = monitor.dt > 0 ? monitor.dt : 0.016;
    speed.shown += (target - speed.shown) * (1 - Math.exp(-dt * 4.5));
    if (speed.shown < 0.0005) speed.shown = 0;
    speed.elapsed += dt;
    if (speed.elapsed > 3600) speed.elapsed -= 3600;
  }

  // ------------------------------------------------------------- GPU objects

  function makeTarget(RT, width, height, depth, samples) {
    return new RT(width, height, {
      minFilter: GL_LINEAR,
      magFilter: GL_LINEAR,
      wrapS: GL_CLAMP_TO_EDGE,
      wrapT: GL_CLAMP_TO_EDGE,
      format: GL_RGBA,
      type: GL_UNSIGNED_BYTE,
      depthBuffer: !!depth,
      stencilBuffer: false,
      samples: samples || 0,
    });
  }

  function setupGraphics(renderer, three) {
    var Ctor = {};
    for (var name in THREE_EXPORTS) {
      if (!Object.prototype.hasOwnProperty.call(THREE_EXPORTS, name)) continue;
      var ctor = three ? three[THREE_EXPORTS[name]] : null;
      if (typeof ctor !== "function") throw new Error("three export missing: " + name);
      Ctor[name] = ctor;
    }

    var quadMesh = new Ctor.Mesh(new Ctor.PlaneGeometry(2, 2), null);
    quadMesh.frustumCulled = false;
    var quadScene = new Ctor.Scene();
    quadScene.add(quadMesh);
    var quadCamera = new Ctor.OrthographicCamera(-1, 1, 1, -1, 0, 1);

    var materialOptions = { vertexShader: QUAD_VERTEX, depthTest: false, depthWrite: false };

    var bright = new Ctor.ShaderMaterial({
      uniforms: {
        tDiffuse: { value: null },
        uTexel: { value: { x: 0, y: 0 } },
        uThreshold: { value: tune.bloomThreshold },
        uKnee: { value: tune.bloomKnee },
      },
      fragmentShader: BRIGHT_FRAGMENT,
      vertexShader: materialOptions.vertexShader,
      depthTest: materialOptions.depthTest,
      depthWrite: materialOptions.depthWrite,
    });

    var blur = new Ctor.ShaderMaterial({
      uniforms: {
        tDiffuse: { value: null },
        uStep: { value: { x: 0, y: 0 } },
      },
      fragmentShader: BLUR_FRAGMENT,
      vertexShader: materialOptions.vertexShader,
      depthTest: materialOptions.depthTest,
      depthWrite: materialOptions.depthWrite,
    });

    var composite = new Ctor.ShaderMaterial({
      uniforms: {
        tDiffuse: { value: null },
        tBloom: { value: null },
        uAspect: { value: 1 },
        uTime: { value: 0 },
        uSpeed: { value: 0 },
        uBloom: { value: 0 },
        uMotionBlur: { value: 0 },
        uSpeedLines: { value: 0 },
        uGrade: { value: 0 },
        uVignette: { value: 0 },
        uExposure: { value: 1 },
        uContrast: { value: 0.4 },
        uSaturation: { value: 1.24 },
        uHighTint: { value: [0.075, 0.032, -0.028] },
        uShadowTint: { value: [-0.024, 0.012, 0.058] },
      },
      fragmentShader: COMPOSITE_FRAGMENT,
      vertexShader: materialOptions.vertexShader,
      depthTest: materialOptions.depthTest,
      depthWrite: materialOptions.depthWrite,
    });

    var instance = {
      renderer: renderer,
      RT: Ctor.WebGLRenderTarget,
      quadScene: quadScene,
      quadMesh: quadMesh,
      quadCamera: quadCamera,
      bright: bright,
      blur: blur,
      composite: composite,
      sceneRT: null,
      bloomA: null,
      bloomB: null,
      bloomWidth: 1,
      bloomHeight: 1,
      targetKey: "",
      disposed: false,
    };

    // A lost context frees every render target; rebuild them on the next frame.
    try {
      renderer.domElement.addEventListener("webglcontextrestored", function () {
        if (instance.disposed) return;
        disposeTargets(instance);
      });
    } catch (err) {
      /* no canvas event: the worst case is a stale target after a context loss */
    }

    return instance;
  }

  function disposeTargets(instance) {
    if (instance.sceneRT) instance.sceneRT.dispose();
    if (instance.bloomA) instance.bloomA.dispose();
    if (instance.bloomB) instance.bloomB.dispose();
    instance.sceneRT = null;
    instance.bloomA = null;
    instance.bloomB = null;
    instance.targetKey = "";
  }

  function disposeGraphics(instance) {
    if (!instance) return;
    instance.disposed = true;
    disposeTargets(instance);
    instance.bright.dispose();
    instance.blur.dispose();
    instance.composite.dispose();
    if (instance.quadMesh.geometry) instance.quadMesh.geometry.dispose();
  }

  function ensureTargets(instance, width, height, cfg) {
    var caps = instance.renderer.capabilities;
    var maxSamples = caps && caps.maxSamples > 0 ? caps.maxSamples : 4;
    var samples = cfg.msaa;
    if (samples > 2 && width * height > MSAA_PIXEL_CAP) samples = 2;
    if (samples > maxSamples) samples = maxSamples;

    var key = width + "x" + height + ":" + samples;
    if (key === instance.targetKey && instance.sceneRT) return;

    disposeTargets(instance);
    var half = bloomSize(width, height);
    instance.sceneRT = makeTarget(instance.RT, width, height, true, samples);
    instance.bloomA = makeTarget(instance.RT, half.width, half.height, false, 0);
    instance.bloomB = makeTarget(instance.RT, half.width, half.height, false, 0);
    instance.bloomWidth = half.width;
    instance.bloomHeight = half.height;
    instance.targetKey = key;
  }

  function drawQuad(instance, material, target) {
    instance.quadMesh.material = material;
    instance.renderer.setRenderTarget(target || null);
    instance.renderer.render(instance.quadScene, instance.quadCamera);
  }

  // ------------------------------------------------------------ the frame

  function isMainRenderer(renderer) {
    var canvas = renderer && renderer.domElement;
    return !!(canvas && canvas.id === "screen");
  }

  function drawPost(instance, renderer, scene, camera, cfg) {
    var canvas = renderer.domElement;
    var width = canvas.width | 0;
    var height = canvas.height | 0;
    if (!(width > 0 && height > 0)) {
      renderer.render(scene, camera);
      return;
    }

    ensureTargets(instance, width, height, cfg);

    // 1. The game's own scene render, into the multisampled target.
    renderer.setRenderTarget(instance.sceneRT);
    renderer.render(scene, camera);
    renderer.setRenderTarget(null);

    // 2. Half-resolution bloom: bright pass, then H/V blur per iteration.
    if (cfg.bloomPasses > 0) {
      var brightU = instance.bright.uniforms;
      brightU.tDiffuse.value = instance.sceneRT.texture;
      brightU.uTexel.value.x = 1 / width;
      brightU.uTexel.value.y = 1 / height;
      brightU.uThreshold.value = tune.bloomThreshold;
      brightU.uKnee.value = tune.bloomKnee;
      drawQuad(instance, instance.bright, instance.bloomA);

      var radius = tune.bloomRadius;
      var blurU = instance.blur.uniforms;
      for (var pass = 0; pass < cfg.bloomPasses; pass++) {
        blurU.tDiffuse.value = instance.bloomA.texture;
        blurU.uStep.value.x = radius / instance.bloomWidth;
        blurU.uStep.value.y = 0;
        drawQuad(instance, instance.blur, instance.bloomB);

        blurU.tDiffuse.value = instance.bloomB.texture;
        blurU.uStep.value.x = 0;
        blurU.uStep.value.y = radius / instance.bloomHeight;
        drawQuad(instance, instance.blur, instance.bloomA);

        radius *= 1.9;
      }
    }

    // 3. Composite straight to the screen.
    updateSpeed();
    var speedNow = speed.shown;
    var u = instance.composite.uniforms;
    u.tDiffuse.value = instance.sceneRT.texture;
    u.tBloom.value = instance.bloomA.texture;
    u.uAspect.value = width / height;
    u.uTime.value = speed.elapsed;
    u.uSpeed.value = speedNow;
    u.uBloom.value = cfg.bloomPasses > 0 ? cfg.bloomStrength * tune.bloomGain : 0;
    u.uMotionBlur.value = cfg.motionBlur ? tune.motionBlur * speedNow : 0;
    u.uSpeedLines.value = cfg.speedLines ? 1 : 0;
    u.uGrade.value = tune.grade;
    u.uVignette.value = tune.vignette;
    u.uExposure.value = tune.exposure;
    u.uContrast.value = tune.contrast;
    u.uSaturation.value = tune.saturation;
    u.uHighTint.value = tune.highlightTint;
    u.uShadowTint.value = tune.shadowTint;
    drawQuad(instance, instance.composite, null);
  }

  function disableForCause(err) {
    state.broken = true;
    if (gfx) {
      disposeGraphics(gfx);
      gfx = null;
    }
    try {
      if (global.console && global.console.warn) {
        global.console.warn("PolyTrackRealism: effects disabled -", err && err.message ? err.message : err);
      }
    } catch (ignore) {
      /* nothing to do */
    }
  }

  /**
   * The bundle's render hook. Draws the frame with the post chain, or calls
   * the game's own renderer.render when effects are off, the layer is broken
   * or this is not the main game canvas (track previews use their own small
   * renderers and stay untouched).
   */
  function render(renderer, scene, camera, three) {
    if (!renderer || !scene || !camera || typeof renderer.render !== "function") return;
    if (!isMainRenderer(renderer)) {
      renderer.render(scene, camera);
      return;
    }

    var at = now();
    state.frames++;
    trackFrame(at);

    if (state.broken) {
      renderer.render(scene, camera);
      return;
    }

    if (!gfx) {
      try {
        gfx = setupGraphics(renderer, three);
      } catch (err) {
        disableForCause(err);
        renderer.render(scene, camera);
        return;
      }
    }

    var cfg = RUNGS[state.rung];
    if (!state.enabled || state.rung === OFF_RUNG || !cfg) {
      renderer.render(scene, camera);
      return;
    }

    try {
      drawPost(gfx, renderer, scene, camera, cfg);
    } catch (err) {
      disableForCause(err);
      try {
        renderer.setRenderTarget(null);
      } catch (ignore) {
        /* context may be gone */
      }
      renderer.render(scene, camera);
    }
  }

  // ---------------------------------------------------------- public control

  /** Switch between the tuned "arcade" look and the original "legacy" grade. */
  function setLook(name) {
    var next = normaliseLook(name);
    if (!next) return state.look;
    state.look = next;
    applyLookToTune(next);
    return state.look;
  }

  applyLookToTune(DEFAULT_LOOK);

  function setLevel(level) {
    var next = normaliseLevel(level);
    if (!next) return state.level;
    state.level = next;
    state.rung = startRung(next);
    state.enabled = true;
    state.autoStepped = false;
    if (state.broken) {
      state.broken = false;
      if (gfx) {
        disposeGraphics(gfx);
        gfx = null;
      }
    }
    resetMonitor();
    saveLevel(next);
    refreshSettingsRow();
    return state.level;
  }

  function enable() {
    state.enabled = true;
    resetMonitor();
    refreshSettingsRow();
  }

  function disable() {
    state.enabled = false;
    refreshSettingsRow();
  }

  // -------------------------------------------------- Settings -> Graphics row

  var settingsRoot = null;
  var settingsRow = null;
  var pendingLevel = null;
  var scanQueued = false;

  var LEVEL_LABELS = [
    ["high", "High"],
    ["medium", "Medium"],
    ["low", "Low"],
  ];

  // The Graphics section is the one with a row of five choices (Render scale).
  function findGraphicsSection(container) {
    var rows = [];
    var heading = null;
    var count = container.children.length;
    for (var i = 0; i <= count; i++) {
      var child = i < count ? container.children[i] : null;
      if (!child || child.tagName === "H2") {
        if (heading) {
          for (var r = 0; r < rows.length; r++) {
            var wrapper = rows[r].querySelector(".button-wrapper");
            if (wrapper && wrapper.children.length === 5) {
              return { heading: heading, rows: rows };
            }
          }
        }
        heading = child;
        rows = [];
        continue;
      }
      if (heading && child.classList && child.classList.contains("setting")) rows.push(child);
    }
    return null;
  }

  function buildSettingsRow() {
    var row = doc.createElement("div");
    row.className = "setting polyrace-realism-setting";
    row.setAttribute("data-polyrace-realism", "1");

    var label = doc.createElement("p");
    label.textContent = "Realism";
    label.title = "Post effects: High, Medium, Low";
    row.appendChild(label);

    var wrapper = doc.createElement("div");
    wrapper.className = "button-wrapper";
    for (var i = 0; i < LEVEL_LABELS.length; i++) {
      var button = doc.createElement("button");
      button.type = "button";
      button.className = "button";
      button.textContent = LEVEL_LABELS[i][1];
      button.setAttribute("data-polyrace-level", LEVEL_LABELS[i][0]);
      button.addEventListener("click", onLevelButtonClick);
      wrapper.appendChild(button);
    }
    row.appendChild(wrapper);
    return row;
  }

  function onLevelButtonClick(event) {
    var button = event.currentTarget || event.target;
    var value = button && button.getAttribute ? button.getAttribute("data-polyrace-level") : null;
    if (normaliseLevel(value)) {
      // Like the game's own rows: the choice is staged and applied by Apply.
      pendingLevel = value;
      paintSettingsRow();
    }
    if (event.preventDefault) event.preventDefault();
  }

  function paintSettingsRow() {
    if (!settingsRow) return;
    var shown = pendingLevel != null ? pendingLevel : state.level;
    var buttons = settingsRow.querySelectorAll("button");
    for (var i = 0; i < buttons.length; i++) {
      var level = buttons[i].getAttribute("data-polyrace-level");
      buttons[i].className = level === shown ? "button selected" : "button";
    }
  }

  function refreshSettingsRow() {
    paintSettingsRow();
  }

  function onSettingsClick(event) {
    var node = event.target;
    while (node && node !== settingsRoot && !(node.classList && node.classList.contains("button"))) {
      node = node.parentNode;
    }
    if (!node || node === settingsRoot || !node.classList) return;
    if (node.classList.contains("apply")) {
      if (pendingLevel && (pendingLevel !== state.level || state.autoStepped)) setLevel(pendingLevel);
      pendingLevel = state.level;
      paintSettingsRow();
    } else if (node.classList.contains("reset")) {
      pendingLevel = DEFAULT_LEVEL;
      paintSettingsRow();
    } else if (node.classList.contains("cancel")) {
      pendingLevel = state.level;
      paintSettingsRow();
    }
  }

  function scanSettings() {
    var root = doc.querySelector ? doc.querySelector(".settings-menu-ui") : null;
    if (root !== settingsRoot) {
      // Opened, closed or replaced: drop any staged choice.
      settingsRoot = root;
      settingsRow = null;
      pendingLevel = root ? state.level : null;
      if (root) root.addEventListener("click", onSettingsClick, true);
    }
    if (!settingsRoot) return;

    var container = settingsRoot.querySelector(".container");
    if (!container) return;
    if (settingsRow && settingsRow.parentNode === container) {
      paintSettingsRow();
      return;
    }

    // First visit, or the game rebuilt its list (a language change does).
    settingsRow = null;
    var section = findGraphicsSection(container);
    if (!section || !section.rows.length) return;
    settingsRow = buildSettingsRow();
    paintSettingsRow();
    var row = section.rows[0];
    container.insertBefore(settingsRow, row.nextSibling);
  }

  function queueSettingsScan() {
    if (scanQueued) return;
    scanQueued = true;
    global.setTimeout(function () {
      scanQueued = false;
      try {
        scanSettings();
      } catch (err) {
        /* the settings screen must never break because of this row */
      }
    }, 0);
  }

  function watchSettingsScreen() {
    var ui = doc.getElementById ? doc.getElementById("ui") : null;
    var target = ui || doc.body;
    if (!target || typeof global.MutationObserver !== "function") return;
    var observer = new global.MutationObserver(queueSettingsScan);
    observer.observe(target, { childList: true, subtree: true });
    queueSettingsScan();
  }

  // ----------------------------------------------------------------- expose

  global.PolyTrackRealism = {
    render: render,
    setLevel: setLevel,
    setLook: setLook,
    enable: enable,
    disable: disable,
    config: tune,
    get look() {
      return state.look;
    },
    get level() {
      return state.level;
    },
    get rung() {
      return state.rung;
    },
    get effect() {
      return RUNGS[state.rung].id;
    },
    get enabled() {
      return state.enabled;
    },
    get broken() {
      return state.broken;
    },
    stats: function () {
      var cfg = RUNGS[state.rung];
      return {
        level: state.level,
        effect: cfg.id,
        rung: state.rung,
        enabled: state.enabled,
        broken: state.broken,
        autoSteps: state.autoSteps,
        autoStepped: state.autoStepped,
        frames: state.frames,
        targetFps: monitor.targetFps,
        avgFrameMs: Math.round(monitor.avgMs * 100) / 100,
        fps: Math.round(monitor.fps * 10) / 10,
        slowWindows: state.slowWindows,
        look: state.look,
        exposure: tune.exposure,
        contrast: tune.contrast,
        saturation: tune.saturation,
        bloomThreshold: tune.bloomThreshold,
        bloomGain: tune.bloomGain,
        speed: Math.round(speed.shown * 1000) / 1000,
        motionBlur: cfg.motionBlur,
        speedLines: cfg.speedLines,
        bloomPasses: cfg.bloomPasses,
        msaa: cfg.msaa,
        renderTarget: gfx && gfx.targetKey ? gfx.targetKey : null,
        bloomSize: gfx && gfx.targetKey ? [gfx.bloomWidth, gfx.bloomHeight] : null,
      };
    },
  };

  watchSettingsScreen();
})(typeof window !== "undefined" ? window : globalThis);
