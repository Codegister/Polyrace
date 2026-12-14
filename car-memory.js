/* PolyTrack iPad memory relief.
 *
 * Three things in the game keep memory that it no longer needs:
 *
 *   - The menu and the garage build preview cars. Every preview owns a
 *     2048x2048 paint texture: 21.3 MB of graphics memory with mipmaps, plus
 *     a 16 MB canvas in page memory. The game never disposes those cars when
 *     it leaves a screen, so a race -> menu -> garage -> menu round trip was
 *     measured at four live paint textures (89.7 MB) instead of one.
 *   - The paint-texture pool keeps one unused texture for a quick reset. That
 *     is a fair trade on a desktop, but not on an iPad.
 *   - The 2048 canvas stays attached to the texture after the upload. The GPU
 *     already has the pixels, and the game rebuilds the texture after a lost
 *     WebGL context, so the canvas is not needed.
 *
 * This script fixes all three on iPad and iPhone only. It leaves the desktop
 * path alone. The renderer, the texture size and the picture quality do not
 * change.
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

  // Pre-create the pool with no spare texture. The bundle uses this object
  // instead of creating its own, so a reset builds one paint texture again.
  var pool = global.PolyTrackCarTexturePool;
  if (pool) {
    pool.maxFree = 0;
  } else {
    global.PolyTrackCarTexturePool = { clock: 0, maxFree: 0 };
  }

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
