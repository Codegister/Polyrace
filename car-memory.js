/* PolyTrack iPad memory relief.
 *
 * The game also renders one frame per screen refresh. A 60 Hz iPad runs the
 * full-resolution scene 60 times a second, which keeps the GPU pinned and
 * heats the fanless chassis until iPadOS throttles the whole tablet. The
 * frame cap below runs the game's own loop at 30, without touching the
 * resolution, textures, shadows or antialiasing. Add ?fps=60 to restore the
 * faster 60 fps loop.
 *
 * Three things in the game keep memory that it no longer needs:
 *
 *   - The menu and the garage build preview cars. Every preview owns a
 *     2048x2048 paint texture: 21.3 MB of graphics memory with mipmaps, plus
 *     a 16 MB canvas in page memory. The game never disposes those cars when
 *     it leaves a screen, so a race -> menu -> garage -> menu round trip was
 *     measured at four live paint textures (89.7 MB) instead of one.
 *   - The 2048 canvas stays attached to the texture after the upload. The GPU
 *     already has the pixels, and the game rebuilds the texture after a lost
 *     WebGL context, so the canvas is not needed.
 *
 * This script fixes both on iPad and iPhone only. It leaves the desktop path
 * alone. The renderer, the texture size and the picture quality do not change.
 * The game keeps its one spare paint texture, so a start reset reuses that
 * texture and stays quick.
 *
 * A start reset disposes the old car, but the game's window.__cars debug list
 * keeps a reference to it. Ten resets left thirteen cars in the list, nine of
 * them already disposed. The dispose wrapper below removes a car from that
 * list, so the list stays the size of the live cars.
 *
 * The preview cars are the only objects in the game's own window.__cars list.
 * Race cars are a different class and are not touched. The screen is read from
 * stable UI class names, not from English text, so every language works.
 */
(function (global) {
  "use strict";

  var nav = global.navigator || {};
  var userAgent = typeof nav.userAgent === "string" ? nav.userAgent : "";
  var isIOS =
    /iPad|iPhone|iPod/.test(userAgent) ||
    (nav.platform === "MacIntel" &&
      typeof nav.maxTouchPoints === "number" &&
      nav.maxTouchPoints > 1);

  if (!isIOS) return;

  // The bundle reads this flag while building each paint texture. When it is
  // set, the canvas is released once the GPU has the pixels.
  global.PolyTrackCarMemory = {
    isIOS: true,
    releaseCanvas: true,
    released: 0,
  };

  // The game loop is capped at 30 by default on iPad. That halves the GPU and
  // main-thread work while keeping every texture, shadow map and pixel; it is
  // a frame-rate change, not a picture quality change. ?fps=60 restores the
  // 60 fps loop. The 2 ms slack keeps a normal frame from being skipped by
  // timestamp jitter.
  var CAP_SLACK_MS = 2;
  var targetFps = 30;
  try {
    var wanted = /[?&]fps=(\d+)/.exec(global.location.search || "");
    if (wanted && Number(wanted[1]) === 60) targetFps = 60;
  } catch (err) {
    /* no location, keep the 30 fps default */
  }

  global.PolyTrackFrameCap = {
    enabled: true,
    targetFps: targetFps,
    frames: 0,
    setFps: function (fps) {
      if (fps === 30 || fps === 60) this.targetFps = fps;
      return this.targetFps;
    },
    wrap: function (callback) {
      if (typeof callback !== "function") return callback;
      var last = -Infinity;
      return function (time) {
        if (!global.PolyTrackFrameCap.enabled) return callback(time);
        var interval = 1000 / global.PolyTrackFrameCap.targetFps;
        if (time - last < interval - CAP_SLACK_MS) return;
        last = time;
        global.PolyTrackFrameCap.frames++;
        return callback(time);
      };
    },
  };

  if (
    !global.document ||
    typeof global.setInterval !== "function" ||
    typeof global.WeakSet !== "function"
  ) {
    return;
  }

  var SCREEN_DELAY = 700; // let a new screen settle before tagging its cars
  var POLL_MS = 300;

  var state = {
    screen: null,
    since: 0,
    pending: [],
    menu: [],
    garage: [],
    seen: new WeakSet(),
    disposed: new WeakSet(),
  };

  function now() {
    return global.performance && global.performance.now
      ? global.performance.now()
      : Date.now();
  }

  // Race HUD, garage and menu have stable class names in every language.
  function screenNow() {
    var ui = global.document.querySelector("#ui");
    if (!ui) return "other";
    if (
      ui.querySelector(
        ".loading-ui, .timer, .timer-ui, .speedometer, .speedometer-ui"
      )
    ) {
      return "race";
    }
    if (ui.querySelector(".customization-ui")) return "garage";
    if (ui.querySelector(".menu-ui")) return "menu";
    return "other";
  }

  // The game disposes the old player car on a start reset. Keep the debug
  // list in step with the live cars, so a long race does not retain every
  // car it has replaced. This runs once, as soon as the first car exists.
  var pruneTimer = global.setInterval(function () {
    var cars = global.__cars;
    if (!cars || !cars.length) return;
    var proto = Object.getPrototypeOf(cars[0]);
    if (!proto || typeof proto.dispose !== "function" || proto.__polyTrackPrune) {
      return;
    }
    var originalDispose = proto.dispose;
    proto.dispose = function () {
      try {
        return originalDispose.apply(this, arguments);
      } finally {
        var list = global.__cars;
        var at = list ? list.indexOf(this) : -1;
        if (at !== -1) list.splice(at, 1);
      }
    };
    proto.__polyTrackPrune = true;
    global.clearInterval(pruneTimer);
  }, 100);

  function free(list) {
    var cars = global.__cars;
    for (var i = 0; i < list.length; i++) {
      var car = list[i];
      if (state.disposed.has(car)) continue;
      state.disposed.add(car);
      try {
        car.dispose();
      } catch (err) {
        /* one bad preview must not stop the rest */
      }
      if (cars) {
        var at = cars.indexOf(car);
        if (at !== -1) cars.splice(at, 1);
      }
    }
    list.length = 0;
  }

  function tick() {
    var cars = global.__cars;
    if (!cars) return;
    var screen = screenNow();
    var at = now();

    if (screen !== state.screen) {
      // Leaving a preview screen: its cars are not visible any more.
      if (state.screen === "menu") free(state.menu);
      if (state.screen === "garage") free(state.garage);
      // A race and any other screen never use the preview cars.
      if (screen === "race" || screen === "other") {
        free(state.menu);
        free(state.garage);
      }
      state.screen = screen;
      state.since = at;
      state.pending.length = 0;
    }

    for (var i = 0; i < cars.length; i++) {
      var car = cars[i];
      if (state.seen.has(car)) continue;
      state.seen.add(car);
      state.pending.push(car);
    }

    if (
      (screen === "menu" || screen === "garage") &&
      at - state.since >= SCREEN_DELAY &&
      state.pending.length
    ) {
      var list = state[screen];
      for (var j = 0; j < state.pending.length; j++) {
        list.push(state.pending[j]);
      }
      state.pending.length = 0;
    } else if (screen !== "menu" && screen !== "garage") {
      state.pending.length = 0;
    }
  }

  global.setInterval(tick, POLL_MS);
})(typeof window !== "undefined" ? window : globalThis);
