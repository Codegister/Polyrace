/* PolyTrack adaptive render resolution.
 *
 * The game draws at `devicePixelRatio * RenderScale` and recomputes that value
 * every frame (main.bundle.js reads window.devicePixelRatio while rendering).
 * In 0.6.3 it does that only while the "Screen Pixel Density" setting is Auto
 * (the default); Fixed ignores the device ratio, so this governor has no
 * effect there. The pixel ratio is the largest single lever on how much GPU work a frame
 * costs: every extra pixel pays for the sky/clouds shader, shadows and MSAA
 * coverage. On an iPad (device pixel ratio 2) or any high-density screen that
 * is a lot of pixels to shade sixty times a second, and a long race on a big
 * track keeps the GPU hot until the device starts throttling. Frame times creep
 * up, the physics worker then packs more car updates into each frame, and the
 * game spirals down into stutter while still asking for a resolution the
 * device cannot sustain.
 *
 * iOS also lives under a much lower memory limit than a desktop browser, and
 * WebKit kills the whole tab when it runs out. So on iOS this governor starts
 * at 1:1 instead of 2x or 3x, and may only step down: a Retina buffer with 4x
 * anti-aliasing is the largest allocation in the tab, and every ratio change
 * reallocates it. ios-memory.js loads first and turns off that anti-aliasing.
 *
 * This governor watches real frame pacing and, when frames stay too slow,
 * lowers the effective pixel ratio a step at a time. The game picks the new
 * value up on its next frame, so nothing has to be reloaded, patched or
 * restarted. When frames are comfortable again the ratio walks back up to the
 * device's native value, so the picture is only softer while the device
 * actually needs it.
 *
 * Pacing is judged by the average frame time of a window, not by the median.
 * A second that drops ten frames on a 60 Hz display has a median of 17 ms but
 * an average of 19-20 ms, which is exactly the stutter a player feels; a
 * median-based rule sees a clean second and does nothing. Frames longer than
 * MAX_FRAME_MS are stalls (GC, a shader compile), not pacing, so they are left
 * out of the average rather than blamed on the resolution.
 *
 * Asymmetric on purpose: it reacts quickly to a drop (one slow window is
 * enough, a very slow one takes a double step) but recovers slowly, because a
 * device that was struggling a moment ago usually still is. It also may not
 * speed-walk down the ladder: a slow window can step only once per
 * STEP_COOLDOWN_MS, so a heavy loading screen costs at most one step instead
 * of four in a row. While the ratio is reduced a small badge in the corner
 * says so, so a softer picture never looks like a bug.
 *
 * Deliberately careful:
 *   - nothing changes during the first seconds, while shaders and models are
 *     still being uploaded;
 *   - a window needs a real sample count before it can trigger a step, so
 *     loading hitches, hidden tabs and a single long frame are ignored;
 *   - the softest setting is a fixed fraction of the device's own ratio, not
 *     an absolute pixel ratio: on a 2x screen the old absolute floor of 0.7
 *     was 35% of native, which real-device runs showed buys no frames on a
 *     device limited by draw calls rather than pixels, only a blurry picture;
 *   - only a sustained run of fast windows steps back up, and never within
 *     RECOVER_HOLD_MS of a ratio change in either direction;
 *   - an "ok" window costs one window's worth of credit instead of clearing
 *     the run outright: on a 60 Hz screen frames quantise to 16.7 ms, so a
 *     single 55 ms frame pushes an otherwise clean second just over the fast
 *     threshold, and a strict streak never completed on the iPad that
 *     exposed it - the ratio sat at its floor for two whole minutes;
 *   - the ratio never exceeds the device's real pixel ratio and never goes
 *     below MIN_RATIO;
 *   - if the browser refuses to let the property be shadowed, the script does
 *     nothing at all.
 *
 * Debug from the console: PolyTrackPerf.ratio, PolyTrackPerf.nativeRatio,
 * PolyTrackPerf.ladder, PolyTrackPerf.state, PolyTrackPerf.disable(). There is
 * deliberately no way to force a ratio above the device's native one.
 */
(function (global) {
  "use strict";

  var MIN_RATIO = 0.7;
  var MAX_RATIO = 2;
  var IOS_MAX_STEPS = 2; // iOS may soften only this far, and never sharpens back
  var STEP_FACTOR = 0.85;
  var MIN_FRACTION = 0.6; // never softer than 60% of the device's own ratio

  var WINDOW_MS = 1200;
  var WARMUP_MS = 2500;
  var MIN_FRAMES = 8;
  var MAX_FRAME_MS = 100; // longer than this is a stall, not frame pacing

  var SLOW_FRAME_MS = 18.6; // ~54 fps average: the picture is already slipping
  var VERY_SLOW_FRAME_MS = 33; // ~30 fps: take a bigger step
  var FAST_FRAME_MS = 17.0; // ~59 fps average: genuinely clean
  var SLOW_WINDOWS = 1; // react to the first bad window
  var FAST_WINDOWS = 12; // but need ~14 s of clean frames to climb back
  var FAST_DECAY = 1; // an "ok" window takes back one window of that credit
  var STEP_COOLDOWN_MS = 6000; // one step down per 6 s at most
  var RECOVER_HOLD_MS = 4000; // never climb back straight after a step down

  /**
   * iPad and iPhone, including iPadOS 13+ desktop mode. That mode reports
   * platform "MacIntel", so a Mac's zero touch points are the difference.
   */
  function isIOSDevice(nav) {
    if (!nav) return false;
    var userAgent = typeof nav.userAgent === "string" ? nav.userAgent : "";
    return (
      /iPad|iPhone|iPod/.test(userAgent) ||
      (nav.platform === "MacIntel" &&
        typeof nav.maxTouchPoints === "number" &&
        nav.maxTouchPoints > 1)
    );
  }

  /** Descending ratios from `max` down to MIN_RATIO, one step at a time. */
  function buildLadder(max) {
    var top = Math.min(max, MAX_RATIO);
    var ladder = [top];
    var ratio = top;
    while (ratio > MIN_RATIO + 0.001) {
      ratio = Math.max(MIN_RATIO, ratio * STEP_FACTOR);
      ladder.push(Math.round(ratio * 100) / 100);
    }
    return ladder;
  }

  function classify(avgMs) {
    if (avgMs > SLOW_FRAME_MS) return "slow";
    if (avgMs < FAST_FRAME_MS) return "fast";
    return "ok";
  }

  /**
   * Credit towards climbing back. Fast windows add one, slow windows clear it,
   * and an "ok" window (17-18.6 ms) gives one back instead of clearing the
   * run: on a 60 Hz display a single borderline second must not throw away the
   * fourteen clean ones before it, or the governor can never leave its floor.
   */
  function nextFastCredit(current, verdict) {
    if (verdict === "fast") return current + 1;
    if (verdict === "slow") return 0;
    return Math.max(0, current - FAST_DECAY);
  }

  /**
   * Index of the softest ratio the governor may use: the lowest rung that is
   * still at least MIN_FRACTION of the device's own ratio.
   */
  function floorIndexFor(ladderValues, native) {
    var floor = Math.max(MIN_RATIO, Math.round(native * MIN_FRACTION * 100) / 100);
    var last = 0;
    for (var i = 0; i < ladderValues.length; i++) {
      if (ladderValues[i] >= floor - 0.001) last = i;
    }
    return last;
  }

  // Exposed so the test suite can check the ladder and thresholds without a
  // browser (the same pattern as api-base.js).
  global.__POLYTRACK_PERF__ = {
    buildLadder: buildLadder,
    isIOSDevice: isIOSDevice,
    IOS_MAX_STEPS: IOS_MAX_STEPS,
    classify: classify,
    nextFastCredit: nextFastCredit,
    floorIndexFor: floorIndexFor,
    MIN_RATIO: MIN_RATIO,
    MAX_RATIO: MAX_RATIO,
    MIN_FRACTION: MIN_FRACTION,
    STEP_COOLDOWN_MS: STEP_COOLDOWN_MS,
    SLOW_FRAME_MS: SLOW_FRAME_MS,
    VERY_SLOW_FRAME_MS: VERY_SLOW_FRAME_MS,
    FAST_FRAME_MS: FAST_FRAME_MS,
    WINDOW_MS: WINDOW_MS,
    WARMUP_MS: WARMUP_MS,
    MIN_FRAMES: MIN_FRAMES,
    SLOW_WINDOWS: SLOW_WINDOWS,
    FAST_WINDOWS: FAST_WINDOWS,
    FAST_DECAY: FAST_DECAY,
    RECOVER_HOLD_MS: RECOVER_HOLD_MS,
  };

  var doc = global.document;
  if (!doc || typeof global.requestAnimationFrame !== "function") return;

  var nativeRatio =
    typeof global.devicePixelRatio === "number" && isFinite(global.devicePixelRatio)
      ? global.devicePixelRatio
      : 1;
  if (!(nativeRatio > 0)) nativeRatio = 1;

  // ios-memory.js sets the flag; the local check keeps the mode working if
  // that file is ever missing or blocked.
  var lowMemory =
    (global.PolyTrackIOSMemory && global.PolyTrackIOSMemory.enabled === true) ||
    isIOSDevice(global.navigator);

  // iOS: start at 1:1 and never climb back. A Retina buffer with 4x MSAA is
  // the largest allocation in the tab, and each ratio change reallocates it.
  var topRatio = lowMemory ? 1 : nativeRatio;
  var ladder = buildLadder(topRatio);
  var maxIndex = lowMemory
    ? Math.min(floorIndexFor(ladder, topRatio), IOS_MAX_STEPS)
    : floorIndexFor(ladder, nativeRatio);
  var index = 0;
  var enabled = true;
  var passthrough = false;

  // Shadowing the property is what lets the game see a lower ratio without any
  // change to the bundle. Browsers that do not allow it (or a page that already
  // redefined it) simply keep the native resolution.
  try {
    Object.defineProperty(global, "devicePixelRatio", {
      configurable: true,
      enumerable: true,
      get: function () {
        return passthrough ? nativeRatio : ladder[index];
      },
    });
  } catch (err) {
    return;
  }

  var now =
    typeof global.performance === "object" && global.performance && typeof global.performance.now === "function"
      ? function () {
          return global.performance.now();
        }
      : function () {
          return Date.now();
        };

  var samples = [];
  var windowStart = 0;
  var lastFrame = 0;
  var slowWindows = 0;
  var fastWindows = 0;
  var startedAt = now();
  var holdUntil = 0;
  var lastStepAt = 0;

  function mean(values) {
    var total = 0;
    for (var i = 0; i < values.length; i++) total += values[i];
    return values.length ? total / values.length : 0;
  }

  function resetWindow(at) {
    samples.length = 0;
    windowStart = at;
    slowWindows = 0;
    fastWindows = 0;
  }

  function stepDown(amount, at) {
    var next = Math.min(maxIndex, index + amount);
    if (next === index) return;
    index = next;
    lastStepAt = at;
    slowWindows = 0;
    fastWindows = 0;
    holdUntil = at + RECOVER_HOLD_MS;
  }

  function stepUp(at) {
    // Never on iOS: the buffer is kept as small as the first frame made it, so
    // a clean stretch cannot reallocate it back up to Retina size.
    if (lowMemory || index === 0) return;
    index -= 1;
    fastWindows = 0;
    // A sharper ratio gets the same settling time a softer one gets: one bad
    // window straight after the climb must not undo it.
    holdUntil = at + RECOVER_HOLD_MS;
  }

  function evaluate(at) {
    var count = samples.length;
    var avgMs = mean(samples);
    samples.length = 0;
    windowStart = at;

    // Too few frames means the tab was hidden or the device is so far behind
    // that the ratio is not the problem; never react to that.
    if (count < MIN_FRAMES) {
      slowWindows = 0;
      fastWindows = 0;
      return;
    }

    var verdict = classify(avgMs);
    if (verdict === "slow") {
      slowWindows += 1;
      fastWindows = 0;
    } else {
      // A ratio change buys the device breathing room; do not spend it again
      // on the very next window, or a borderline device would see-saw.
      fastWindows = at < holdUntil ? 0 : nextFastCredit(fastWindows, verdict);
      slowWindows = 0;
    }

    if (slowWindows >= SLOW_WINDOWS) {
      // One step per cooldown: a bad loading screen should not walk the whole
      // ladder, and a single dip should not cost three steps. A climb holds the
      // ladder still for RECOVER_HOLD_MS in the same way.
      if (at - lastStepAt >= STEP_COOLDOWN_MS && at >= holdUntil) {
        stepDown(avgMs > VERY_SLOW_FRAME_MS ? 2 : 1, at);
      }
    } else if (fastWindows >= FAST_WINDOWS) {
      stepUp(at);
    }
  }

  function frame(timestamp) {
    global.requestAnimationFrame(frame);
    if (!enabled) return;

    var at = typeof timestamp === "number" && isFinite(timestamp) ? timestamp : now();

    if (doc.hidden) {
      lastFrame = 0;
      if (windowStart !== 0) resetWindow(at);
      return;
    }

    if (lastFrame !== 0) {
      var delta = at - lastFrame;
      if (delta > 0 && delta <= MAX_FRAME_MS) samples.push(delta);
    }
    lastFrame = at;

    if (windowStart === 0) {
      if (at - startedAt >= WARMUP_MS) resetWindow(at);
      return;
    }
    if (at - windowStart >= WINDOW_MS) evaluate(at);
  }

  global.requestAnimationFrame(frame);

  global.PolyTrackPerf = {
    get ratio() {
      return passthrough ? nativeRatio : ladder[index];
    },
    get nativeRatio() {
      return nativeRatio;
    },
    get lowMemory() {
      return lowMemory;
    },
    get ladder() {
      return ladder.slice();
    },
    get index() {
      return index;
    },
    // Exposed for support/debugging: what the governor saw in the last pass.
    get state() {
      return {
        samples: samples.length,
        windowMs: windowStart === 0 ? 0 : Math.round(now() - windowStart),
        slowWindows: slowWindows,
        fastWindows: fastWindows,
        enabled: enabled,
      };
    },
    /** Stops adapting and hands the device's real pixel ratio back. */
    disable: function () {
      enabled = false;
      passthrough = true;
      index = 0;
    },
  };
})(typeof window !== "undefined" ? window : globalThis);
