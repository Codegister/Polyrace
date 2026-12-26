/* PolyTrack Arcade look layer (stage 2): chase camera rig.
 *
 * One extra script that gives the race camera an arcade racer feel:
 *   - a lower chase camera (closer to the car, aiming a little above it);
 *   - a wider field of view that opens up with speed;
 *   - a slight roll into corners, fed by the cornering force
 *     (speed x how fast the direction of travel turns);
 *   - a subtle shake near top speed.
 *
 * It works as a post-hook on the game's own chase camera update: the game
 * still computes the chase position, then main.bundle.js calls
 * `PolyTrackArcade.camera(camera, dt, target, quat, speedKmh, travelDir, up)`
 * and this layer re-poses the camera. If the script is missing or the hook
 * throws, the game's own chase camera stays exactly as it was.
 *
 * The camera never touches the car, physics, input, the HUD, the editor or
 * multiplayer. Only the chase camera class calls the hook, so menu cameras,
 * the cockpit camera, the editor camera and track previews are unchanged.
 * The cost is a few dozen floating point operations per rendered frame.
 *
 * Look constants can be changed live from the console through
 * PolyTrackArcade.config. `?arcade=off` on the URL starts with the rig off,
 * and PolyTrackArcade.disable() / .enable() switch it at run time.
 *
 * The rest of this stage (low warm sun, warm horizon sky, longer softer
 * shadows) is static scene tuning in main.bundle.js and costs no extra draws.
 */
(function (global) {
  "use strict";

  // Look constants. Tweak live from the console through PolyTrackArcade.config.
  var tune = {
    distance: 5.6, // camera distance behind the car (was 5.5)
    height: 1.05, // camera height above the car target in up units (was 2)
    lookHeight: 1.45, // aim point height above the car target, divided by zoom (was 1.8)
    fovBase: 75, // field of view at rest in degrees (was 70)
    fovMax: 100, // field of view cap at top speed: the game's shadow cascades assume 100
    fovDivisor: 140, // km/h scale of the FOV ramp (was 200)
    roll: 1.0, // roll strength multiplier
    rollGain: 0.0035, // radians of roll per m/s^2 of cornering force
    rollMax: 0.07, // radians, about 4 degrees
    rollSmooth: 6.0, // roll smoothing rate per second
    shake: 1.0, // top-speed shake strength (0 = off)
    speedFullKmh: 300, // speed where the shake reaches full strength
    shakeStart: 0.72, // speed fraction where the shake starts (about 216 km/h)
    shakeMove: 0.02, // units of camera position shake at full speed
    shakeRoll: 0.0024, // radians of camera roll shake at full speed
  };

  // ------------------------------------------------------------ pure helpers

  function clamp(value, lo, hi) {
    return value < lo ? lo : value > hi ? hi : value;
  }

  // Stage 5: the speed effects layer scales the rig down on lower quality by
  // returning { fov, roll, shake } from PolyTrackSpeedFx.cameraScale().
  var UNIT_SCALE = { fov: 1, roll: 1, shake: 1 };

  function qualityScale() {
    var fx = global.PolyTrackSpeedFx;
    if (fx && typeof fx.cameraScale === "function") {
      var s = fx.cameraScale();
      if (s && isFinite(s.fov) && isFinite(s.roll) && isFinite(s.shake)) {
        return { fov: clamp(s.fov, 0, 1.5), roll: clamp(s.roll, 0, 1.5), shake: clamp(s.shake, 0, 1.5) };
      }
    }
    return UNIT_SCALE;
  }

  /**
   * Field of view in degrees for a speed: wider with speed, capped at fovMax.
   * `scale` (0..1, default 1) shrinks the ramp on lower quality.
   */
  function fovAt(kmh, scale) {
    var s = Math.abs(kmh) || 0;
    var k = scale && isFinite(scale.fov) ? clamp(scale.fov, 0, 1) : 1;
    var top = tune.fovBase + (tune.fovMax - tune.fovBase) * k;
    var f = tune.fovBase + (top - tune.fovBase) * (1 - Math.exp(-s / tune.fovDivisor));
    return Math.min(tune.fovMax, Math.max(tune.fovBase, f));
  }

  /**
   * Camera roll in radians for a cornering force (speed in m/s times yaw rate
   * in rad/s). A right turn has a negative yaw rate and rolls the camera to
   * the right (negative roll), so the camera banks into the corner.
   */
  function rollFor(lateral, amount) {
    var strength = amount === undefined ? tune.roll : amount;
    if (!(Math.abs(lateral) > 0)) return 0;
    return clamp(lateral * tune.rollGain * strength, -tune.rollMax, tune.rollMax);
  }

  /** 0..1 shake strength: 0 below the start speed, 1 at full speed. */
  function shakeAt(kmh) {
    var full = tune.speedFullKmh > 0 ? tune.speedFullKmh : 300;
    var f = Math.abs(kmh) / full;
    var t = (f - tune.shakeStart) / (1 - tune.shakeStart);
    if (!(t > 0)) return 0;
    if (t >= 1) return 1;
    return t * t * (3 - 2 * t);
  }

  /** Wrap an angle in radians to -PI..PI, so the heading can cross 180 degrees. */
  function wrapAngle(a) {
    while (a > Math.PI) a -= 2 * Math.PI;
    while (a < -Math.PI) a += 2 * Math.PI;
    return a;
  }

  // Exposed so the smoke tests can check the camera math without a browser.
  global.__POLYTRACK_ARCADE__ = {
    tune: tune,
    fovAt: fovAt,
    rollFor: rollFor,
    shakeAt: shakeAt,
    wrapAngle: wrapAngle,
  };

  // ----------------------------------------------------------------- state

  var state = {
    enabled: true,
    frames: 0,
    broken: false,
    roll: 0,
    shake: 0,
    fov: 0,
    scale: { fov: 1, roll: 1, shake: 1 },
  };

  // `?arcade=off` starts with the camera rig off for this page load.
  try {
    var match = /[?&]arcade=([a-z0-9]+)/i.exec(global.location.search || "");
    if (match && /^(off|0|false)$/i.test(match[1])) state.enabled = false;
  } catch (err) {
    /* no location (tests): stay enabled */
  }

  // One small record per chase camera (each car owns a camera). WeakMap, so a
  // disposed car's record goes away with its camera.
  var records = typeof WeakMap === "function" ? new WeakMap() : null;
  var sharedRecord = { heading: 0, hasHeading: false, roll: 0, time: 0 };

  function recordFor(cam) {
    if (!records) return sharedRecord;
    var record = records.get(cam);
    if (!record) {
      record = { heading: 0, hasHeading: false, roll: 0, time: 0 };
      records.set(cam, record);
    }
    return record;
  }

  // ---------------------------------------------------------------- the rig

  function pose(cam, dt, target, speedKmh, dir, up) {
    var speed = Math.abs(speedKmh) || 0;
    var step = dt > 0 && dt < 0.25 ? dt : 0;
    var scale = qualityScale();

    // 1. Wider field of view, wider earlier than the game's own ramp.
    var fov = fovAt(speed, scale);
    if (cam.fov !== fov) {
      cam.fov = fov;
      cam.updateProjectionMatrix();
    }

    // 2. Lower chase position, aiming a little above the car so the horizon
    //    and the sky get more room and the car sits lower in the frame.
    var dist = tune.distance;
    var lift = tune.height;
    var x = target.x - dir.x * dist + lift * up.x;
    var y = target.y - dir.y * dist + lift * up.y;
    var z = target.z - dir.z * dist + lift * up.z;
    if (y < 0.25) y = 0.25;
    cam.position.set(x, y, z);
    var zoom = cam.zoom > 0 ? Math.min(cam.zoom, 2) : 1;
    var aim = tune.lookHeight / zoom;
    cam.lookAt(target.x + up.x * aim, target.y + up.y * aim, target.z + up.z * aim);

    // 3. Slight roll into corners from the cornering force: how fast the
    //    direction of travel turns (yaw rate) times the speed.
    var record = recordFor(cam);
    var rollTarget = 0;
    if (step > 0 && speed > 8) {
      var heading = Math.atan2(dir.x, dir.z);
      if (record.hasHeading) {
        var turn = wrapAngle(heading - record.heading);
        // A jump this large is a teleport or a reset, not a corner.
        if (Math.abs(turn) < 0.6) {
          var yawRate = clamp(turn / step, -3, 3);
          rollTarget = clamp(rollFor((speed / 3.6) * yawRate) * scale.roll, -tune.rollMax, tune.rollMax);
        }
      }
      record.heading = heading;
      record.hasHeading = true;
    } else {
      record.hasHeading = false;
    }
    if (step > 0) {
      record.roll += (rollTarget - record.roll) * (1 - Math.exp(-step * tune.rollSmooth));
      if (Math.abs(record.roll) < 0.0002) record.roll = 0;
      record.time += step;
      if (record.time > 3600) record.time -= 3600;
    } else {
      // Start reset or first frame: no roll, no shake.
      record.roll = 0;
      record.time = 0;
    }
    if (record.roll !== 0) cam.rotateZ(record.roll);

    // 4. Subtle shake near top speed: three cheap sine pairs, no random state.
    var amp = shakeAt(speed) * tune.shake * scale.shake;
    if (amp > 0.001 && step > 0) {
      var t = record.time;
      var nx = Math.sin(t * 41.3) * 0.6 + Math.sin(t * 67.9 + 1.3) * 0.4;
      var ny = Math.sin(t * 47.7 + 2.1) * 0.6 + Math.sin(t * 71.3 + 0.4) * 0.4;
      var nr = Math.sin(t * 53.1 + 0.8) * 0.7 + Math.sin(t * 31.7 + 2.9) * 0.3;
      cam.translateX(nx * tune.shakeMove * amp);
      cam.translateY(ny * tune.shakeMove * 0.7 * amp);
      cam.rotateZ(nr * tune.shakeRoll * amp);
    }

    if (typeof cam.updateMatrix === "function") cam.updateMatrix();
    state.frames++;
    state.roll = record.roll;
    state.shake = amp;
    state.fov = fov;
    state.scale = scale;
  }

  /**
   * Bundle hook, called at the end of the game's chase camera update with the
   * camera, the frame time, the car target position, its speed in km/h, the
   * direction from the camera to the car and the smoothed car up vector.
   */
  function camera(cam, dt, target, quat, speedKmh, dir, up) {
    if (!state.enabled || state.broken) return;
    if (!cam || !target || !dir || !up || typeof cam.lookAt !== "function") return;
    try {
      pose(cam, dt, target, speedKmh, dir, up);
    } catch (err) {
      state.broken = true;
      try {
        if (global.console && global.console.warn) {
          global.console.warn("PolyTrackArcade: camera rig off -", err && err.message ? err.message : err);
        }
      } catch (ignore) {
        /* nothing to do */
      }
    }
  }

  // ---------------------------------------------------------- public control

  function enable() {
    state.enabled = true;
    return state.enabled;
  }

  function disable() {
    state.enabled = false;
    return state.enabled;
  }

  global.PolyTrackArcade = {
    camera: camera,
    enable: enable,
    disable: disable,
    config: tune,
    get enabled() {
      return state.enabled;
    },
    get broken() {
      return state.broken;
    },
    stats: function () {
      return {
        enabled: state.enabled,
        broken: state.broken,
        frames: state.frames,
        fov: Math.round(state.fov * 100) / 100,
        roll: Math.round(state.roll * 10000) / 10000,
        shake: Math.round(state.shake * 1000) / 1000,
        scale: { fov: state.scale.fov, roll: state.scale.roll, shake: state.scale.shake },
      };
    },
  };
})(typeof window !== "undefined" ? window : globalThis);
