/*
 * PolyTrack multiplayer - remote car renderer.
 *
 * The 0.6.3 client draws every remote player with the game's own car class
 * driven by received CarState messages. 0.5.2 has no exported car class, so
 * the bundle gets one small hook (see MULTIPLAYER.md): its ghost-car factory
 * is handed to `window.PolyTrackNetGhostHook` while the race screen is alive.
 *
 * A ghost car is a full car model with working wheels, brake lights and
 * materials, and `setCarState()` accepts exactly the CarState shape the
 * simulation worker produces - which is what the network sends. The ghost
 * class is used only as a renderer here: no replay, no audio, no scoring.
 *
 * The original does not put wheel transforms on the wire (0.6.3 rebuilds them
 * from its own car model), so they are reconstructed from the car's transform
 * and the model's wheel offsets.
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory();
  } else {
    root.PolyTrackRemoteCars = factory();
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  // Wheel mount points in car space, from the 0.5.2 car model. Used only to
  // place wheels; the network carries the real car transform.
  var WHEEL_OFFSETS = [
    { x: 0.627909, y: 0.27, z: 1.3478 },
    { x: -0.627909, y: 0.27, z: 1.3478 },
    { x: 0.720832, y: 0.27, z: -1.52686 },
    { x: -0.720832, y: 0.27, z: -1.52686 },
  ];

  var INTERPOLATE_MS = 110;
  var STALE_MS = 2500;

  /** Rotates a vector by a quaternion (three.js Vector3.applyQuaternion). */
  function rotate(q, v) {
    var qx = q.x || 0;
    var qy = q.y || 0;
    var qz = q.z || 0;
    var qw = q.w === undefined ? 1 : q.w;
    var ix = qw * v.x + qy * v.z - qz * v.y;
    var iy = qw * v.y + qz * v.x - qx * v.z;
    var iz = qw * v.z + qx * v.y - qy * v.x;
    var iw = -qx * v.x - qy * v.y - qz * v.z;
    return {
      x: ix * qw + iw * -qx + iy * -qz - iz * -qy,
      y: iy * qw + iw * -qy + iz * -qx - ix * -qz,
      z: iz * qw + iw * -qz + ix * -qy - iy * -qx,
    };
  }

  function lerp(a, b, t) {
    return a + (b - a) * t;
  }

  function nlerpQuat(a, b, t) {
    var dot = a.x * b.x + a.y * b.y + a.z * b.z + a.w * b.w;
    var sign = dot < 0 ? -1 : 1;
    var x = lerp(a.x, b.x * sign, t);
    var y = lerp(a.y, b.y * sign, t);
    var z = lerp(a.z, b.z * sign, t);
    var w = lerp(a.w, b.w * sign, t);
    var length = Math.sqrt(x * x + y * y + z * z + w * w) || 1;
    return { x: x / length, y: y / length, z: z / length, w: w / length };
  }

  /**
   * "rrggbb..." (4 colours) -> the shape Car.setColors expects.
   *
   * The painted materials go through Color.set(), which accepts a CSS hex
   * string. The stripe is a shader uniform filled from `color.r/g/b`, so it
   * needs a small component object instead. Neither needs a THREE.Color
   * handle, which the game does not expose globally.
   */
  function parseColors(hex) {
    if (typeof hex !== "string" || !/^[0-9a-fA-F]{24}$/.test(hex)) return null;
    var secondary = hex.slice(6, 12);
    return {
      primary: "#" + hex.slice(0, 6),
      secondary: {
        r: parseInt(secondary.slice(0, 2), 16) / 255,
        g: parseInt(secondary.slice(2, 4), 16) / 255,
        b: parseInt(secondary.slice(4, 6), 16) / 255,
      },
      frame: "#" + hex.slice(12, 18),
      rims: "#" + hex.slice(18, 24),
    };
  }

  function vec3(source, fallback) {
    var x = source && isFinite(source.x) ? source.x : fallback.x;
    var y = source && isFinite(source.y) ? source.y : fallback.y;
    var z = source && isFinite(source.z) ? source.z : fallback.z;
    var THREE = typeof window !== "undefined" ? window.__THREE__ : null;
    if (THREE && typeof THREE.Vector3 === "function") return new THREE.Vector3(x, y, z);
    return { x: x, y: y, z: z };
  }

  function quat(source) {
    var x = source && isFinite(source.x) ? source.x : 0;
    var y = source && isFinite(source.y) ? source.y : 0;
    var z = source && isFinite(source.z) ? source.z : 0;
    var w = source && isFinite(source.w) ? source.w : 1;
    var THREE = typeof window !== "undefined" ? window.__THREE__ : null;
    if (THREE && typeof THREE.Quaternion === "function") return new THREE.Quaternion(x, y, z, w);
    return { x: x, y: y, z: z, w: w };
  }

  function startTransform(state) {
    return {
      position: vec3(state.position, { x: 0, y: 0, z: 0 }),
      quaternion: quat(state.quaternion),
    };
  }

  /** Builds a complete 0.5.2 carState from the network state + wheel layout. */
  function buildState(state) {
    var position = state.position || { x: 0, y: 0, z: 0 };
    var rotation = state.quaternion || { x: 0, y: 0, z: 0, w: 1 };
    var wheelPosition = [];
    var wheelQuaternion = [];
    var wheelRotation = [];
    for (var i = 0; i < 4; i++) {
      var local = WHEEL_OFFSETS[i];
      var world = rotate(rotation, local);
      wheelPosition.push({
        x: (position.x || 0) + world.x,
        y: (position.y || 0) + world.y,
        z: (position.z || 0) + world.z,
      });
      wheelQuaternion.push({
        x: rotation.x || 0,
        y: rotation.y || 0,
        z: rotation.z || 0,
        w: rotation.w === undefined ? 1 : rotation.w,
      });
      wheelRotation.push(0);
    }
    return {
      frames: state.frames || 0,
      speedKmh: state.speedKmh || 0,
      hasStarted: !!state.hasStarted,
      finishFrames: state.finishFrames === undefined ? null : state.finishFrames,
      nextCheckpointIndex: state.nextCheckpointIndex || 0,
      hasCheckpointToRespawnAt: !!state.hasCheckpointToRespawnAt,
      position: position,
      quaternion: rotation,
      collisionImpulses: state.collisionImpulses || [],
      wheelContact: state.wheelContact || [null, null, null, null],
      wheelSuspensionLength: state.wheelSuspensionLength || [0, 0, 0, 0],
      wheelSuspensionVelocity: state.wheelSuspensionVelocity || [0, 0, 0, 0],
      wheelDeltaRotation: state.wheelDeltaRotation || [0, 0, 0, 0],
      wheelSkidInfo: state.wheelSkidInfo || [0, 0, 0, 0],
      wheelPosition: wheelPosition,
      wheelQuaternion: wheelQuaternion,
      wheelRotation: wheelRotation,
      steering: state.steering || 0,
      brakeLightEnabled: !!state.brakeLightEnabled,
      controls: state.controls || { up: false, right: false, down: false, left: false, reset: false },
    };
  }

  function createRenderer() {
    var factory = null;
    var factoryListeners = [];
    var cars = {}; // hash -> { car, style, styleAt, prev, next, receivedAt }
    var warned = false;

    // The bundle calls this from the ghost manager; keep the newest factory
    // (it closes over the current race's renderer, track and environment).
    // A new race disposes the old cars, so drop them here instead of reusing
    // a dead mesh for the same player next time.
    if (typeof window !== "undefined") {
      window.PolyTrackNetGhostHook = function (ghostFactory) {
        if (factory && ghostFactory !== factory) {
          for (var key in cars) disposeCar(key);
        }
        factory = ghostFactory;
        for (var i = 0; i < factoryListeners.length; i++) {
          try {
            factoryListeners[i](ghostFactory);
          } catch (err) {
            /* a listener must never break race setup */
          }
        }
      };
    }

    function disposeCar(hash) {
      var entry = cars[hash];
      if (!entry) return;
      try {
        if (entry.car && typeof entry.car.dispose === "function") entry.car.dispose();
      } catch (err) {
        /* already gone with the race */
      }
      delete cars[hash];
    }

    function spawn(hash, state) {
      if (!factory) return null;
      try {
        var car = factory(startTransform(state));
        if (!car) return null;
        car.audioVolume = 0;
        car.isPaused = false;
        if (typeof car.setVisible === "function") car.setVisible(true);
        if (typeof car.setOpacity === "function") car.setOpacity(1);
        var entry = {
          car: car,
          style: "",
          styleAt: 0,
          styleTriedAt: 0,
          prev: state,
          next: state,
          receivedAt: Date.now(),
        };
        cars[hash] = entry;
        return entry;
      } catch (err) {
        if (!warned) {
          warned = true;
          if (typeof console !== "undefined") console.warn("[PolyTrackNet] remote car unavailable:", err);
        }
        return null;
      }
    }

    /**
     * entries: [{ id, colors, state }] - latest state per remote player.
     * dt: seconds since the previous call.
     */
    function sync(entries, dt) {
      if (!factory) return;
      var now = Date.now();
      var seen = {};

      for (var i = 0; i < entries.length; i++) {
        var rem = entries[i];
        var hash = String(rem.hash !== undefined && rem.hash !== null ? rem.hash : rem.id);
        var networkState = rem.networkState || rem.state;
        if (!networkState) continue;
        seen[hash] = true;
        var entry = cars[hash];
        if (!entry) entry = spawn(hash, networkState);
        if (!entry) continue;

        if (entry.next !== networkState) {
          entry.prev = entry.next || networkState;
          entry.next = networkState;
          entry.receivedAt = rem.receivedAt || now;
        }

        if (now - entry.receivedAt > STALE_MS) {
          if (typeof entry.car.setVisible === "function") entry.car.setVisible(false);
          continue;
        }

        if (rem.colors) {
          var changedStyle = rem.colors !== entry.style;
          if (changedStyle) {
            entry.style = rem.colors;
            entry.styleAt = now;
            entry.styleTriedAt = 0;
          }
          // The ghost car's body materials can still be building when the
          // first state arrives, and setColors silently skips missing
          // materials. Re-apply for a few seconds so a car cannot stay on
          // its black placeholder just because it spawned early.
          var retryStyle =
            entry.styleAt > 0 &&
            now - entry.styleAt < 5000 &&
            now - (entry.styleTriedAt || 0) > 200;
          if ((changedStyle || retryStyle) && entry.car.setColors) {
            entry.styleTriedAt = now;
            var parsed = parseColors(rem.colors);
            if (parsed) {
              try {
                entry.car.setColors(parsed);
              } catch (err) {
                /* a rejected style must not break the frame */
              }
            }
          }
        }

        var span = INTERPOLATE_MS;
        var t = Math.max(0, Math.min(1, (now - entry.receivedAt) / span));
        var state = entry.next;
        if (entry.prev && entry.next) {
          state = buildState({
            frames: entry.next.frames,
            speedKmh: entry.next.speedKmh,
            hasStarted: entry.next.hasStarted,
            finishFrames: entry.next.finishFrames,
            nextCheckpointIndex: entry.next.nextCheckpointIndex,
            hasCheckpointToRespawnAt: entry.next.hasCheckpointToRespawnAt,
            position: {
              x: lerp(entry.prev.position.x, entry.next.position.x, t),
              y: lerp(entry.prev.position.y, entry.next.position.y, t),
              z: lerp(entry.prev.position.z, entry.next.position.z, t),
            },
            quaternion: nlerpQuat(entry.prev.quaternion, entry.next.quaternion, t),
            collisionImpulses: entry.next.collisionImpulses,
            wheelContact: entry.next.wheelContact,
            wheelSuspensionLength: entry.next.wheelSuspensionLength,
            wheelSuspensionVelocity: entry.next.wheelSuspensionVelocity,
            wheelDeltaRotation: entry.next.wheelDeltaRotation,
            wheelSkidInfo: entry.next.wheelSkidInfo,
            steering: entry.next.steering,
            brakeLightEnabled: entry.next.brakeLightEnabled,
            controls: entry.next.controls,
          });
        } else {
          state = buildState(state);
        }

        try {
          entry.car.setCarState(state);
          entry.car.isPaused = false;
          if (typeof entry.car.update === "function") entry.car.update(dt);
          if (typeof entry.car.setVisible === "function") entry.car.setVisible(true);
        } catch (err) {
          if (!warned) {
            warned = true;
            if (typeof console !== "undefined") console.warn("[PolyTrackNet] remote car update failed:", err);
          }
        }
      }

      for (var key in cars) {
        if (!seen[key]) disposeCar(key);
      }
    }

    return {
      sync: sync,
      /** Called whenever a new race screen installs its ghost factory. */
      onFactory: function (listener) {
        if (typeof listener === "function") factoryListeners.push(listener);
      },
      reset: function () {
        for (var key in cars) disposeCar(key);
      },
      hasFactory: function () {
        return !!factory;
      },
      count: function () {
        return Object.keys(cars).length;
      },
      dispose: function () {
        for (var key in cars) disposeCar(key);
      },
    };
  }

  return {
    WHEEL_OFFSETS: WHEEL_OFFSETS,
    parseColors: parseColors,
    buildState: buildState,
    createRenderer: createRenderer,
  };
});
