/* PolyTrack Speed effects layer (stage 5): make speed feel fast.
 *
 * One extra script that adds the speed feel on top of the stage 2 chase camera
 * (arcade.js) and the stage 3/1 post chain (realism.js):
 *   - keeps the low chase camera, the field of view ramp, the corner roll and
 *     the top-speed shake, and scales them down on lower quality;
 *   - motion blur and speed lines (drawn by realism.js) already grow with
 *     speed; this layer reports the same quality to the camera rig so all
 *     speed effects slow down together;
 *   - dust puffs from the wheels while the car is off the track (on the
 *     terrain or the ground plane, not on a road part);
 *   - a spark burst on a hard contact (a large collision impulse);
 *   - rear lights that glow dimly and brake lights that glow much brighter
 *     while braking.
 *
 * It hangs on three tiny hooks in main.bundle.js:
 *   - `PolyTrackSpeedFx.brakeMaterial(material, car)` when the car sets up its
 *     brake light material (the same material object for every car, shadows
 *     included);
 *   - `PolyTrackSpeedFx.car(car, carState, dt)` at the end of the car's own
 *     update: a read-only copy of the position, rotation, speed, brake flag,
 *     wheel contacts and collision impulses the physics worker already sent;
 *   - `PolyTrackSpeedFx.frame(renderer, scene, camera, three)` once per frame
 *     from the render wrapper, before the post chain draws the scene.
 *
 * Nothing here touches physics, controls, the HUD, the editor, saved tracks
 * or multiplayer: the car hook only reads state the game already has, and the
 * frame hook only reads the scene and changes the brightness of the registered
 * brake light materials. If the script is missing, switched off or throws,
 * every hook falls through to the previous look.
 *
 * Quality follows the Realism setting (Settings -> Graphics -> Realism):
 *   High    full camera rig, motion blur + speed lines, dust and sparks, full
 *           brake glow (emissive intensity 3.2)
 *   Medium  camera roll/shake and FOV ramp reduced, motion blur + speed lines
 *           as Realism Medium, fewer particles, brake glow 2.4
 *   Low     camera FOV ramp, roll and shake scaled down, motion blur + speed
 *           lines off (Realism already renders plain), no dust or sparks,
 *           mild brake glow 1.35
 * The Realism frame-time monitor walks the ladder down on slow devices, and
 * this layer follows it: rung 2-3 gives Medium, grade-only/off gives Low.
 * `?speed=high|medium|low|off` forces a quality (or switches the layer off)
 * for one page load; `PolyTrackSpeedFx.config.forceQuality` does the same
 * live. PolyTrackSpeedFx.stats() reports what is alive and what was emitted.
 */
(function (global) {
  "use strict";

  // Three.js class keys in this bundle (see materials.js / scenery.js).
  var THREE_KEYS = {
    InstancedMesh: "ZLX",
    BufferGeometry: "LoY",
    BufferAttribute: "THS",
    Matrix4: "kn4",
    CanvasTexture: "gPd",
    MeshBasicMaterial: "V9B",
  };

  var GL_LINEAR = 1006;
  var ADDITIVE = 2;

  // Per-quality settings. fov/roll/shake scale the arcade camera rig;
  // dustCap/sparkCap are the particle limits; brakeBoost and tail are the
  // emissive intensity of the brake light material (engine sets colour).
  var QUALITY = {
    high: {
      fov: 1, roll: 1, shake: 1,
      dustCap: 140, sparkCap: 120, dustRate: 1, sparkScale: 1,
      brakeBoost: 3.2, tail: 0.55,
    },
    medium: {
      fov: 0.78, roll: 0.8, shake: 0.65,
      dustCap: 80, sparkCap: 64, dustRate: 0.65, sparkScale: 0.7,
      brakeBoost: 2.4, tail: 0.42,
    },
    low: {
      fov: 0.45, roll: 0.3, shake: 0,
      dustCap: 0, sparkCap: 0, dustRate: 0, sparkScale: 0,
      brakeBoost: 1.35, tail: 0.22,
    },
    off: {
      fov: 1, roll: 1, shake: 1,
      dustCap: 0, sparkCap: 0, dustRate: 0, sparkScale: 0,
      brakeBoost: 0, tail: 0,
    },
  };

  var BRAKE_COLOR = [1.0, 0.42, 0.30]; // the game's own braking emissive, overdriven by brakeBoost
  var TAIL_COLOR = [0.55, 0.06, 0.03]; // dim rear light glow when not braking
  var DUST_COLOR = [0.62, 0.55, 0.44];
  var SPARK_COLOR = [1.0, 0.62, 0.22];

  // Look constants. Tweak live from the console through PolyTrackSpeedFx.config.
  var tune = {
    forceQuality: null, // 'high' | 'medium' | 'low' | 'off' forces the layer quality
    dustRate: 24, // dust puffs per second per off-track wheel at full speed
    dustLife: 0.8, // seconds
    dustSize: 0.45, // world units at birth
    dustGrow: 2.0, // size multiplier at the end of life
    dustLift: 1.25, // upward speed
    dustFade: 1.4, // fade curve power
    sparkImpulse: 110, // collision impulse that starts to make sparks
    sparkFullImpulse: 1500, // impulse for a full spark burst
    sparkMin: 4, // sparks in the smallest burst
    sparkMax: 20, // sparks in the largest burst
    sparkLife: 0.42,
    sparkSize: 0.15,
    sparkGravity: 15,
    sparkCooldown: 0.09, // seconds between bursts
  };

  // ------------------------------------------------------------ pure helpers

  function normaliseQuality(value) {
    if (value === "high" || value === "medium" || value === "low" || value === "off") return value;
    return null;
  }

  function clamp(v, lo, hi) {
    return v < lo ? lo : v > hi ? hi : v;
  }

  /**
   * Layer quality from the Realism state (level + current ladder rung) or a
   * forced value. High = everything; Medium = rung 2-3 or Realism Medium;
   * Low = Realism off/low, rung 4+ or Realism disabled.
   */
  function qualityFor(realism, forced) {
    var f = normaliseQuality(forced);
    if (f) return f;
    if (!realism || typeof realism !== "object") return "high";
    if (realism.enabled === false) return "low";
    var rung = typeof realism.rung === "number" ? realism.rung : 0;
    if (rung >= 4) return "low";
    if (realism.level === "low") return "low";
    if (rung >= 2 || realism.level === "medium") return "medium";
    return "high";
  }

  /** Brake glow numbers for a quality: { boost, tail, stronger }. */
  function brakeProfile(quality) {
    var q = QUALITY[quality] || QUALITY.off;
    return { boost: q.brakeBoost, tail: q.tail, stronger: q.brakeBoost > 1 };
  }

  /** Camera scale for a quality: { fov, roll, shake }. */
  function cameraFor(quality) {
    var q = QUALITY[quality] || QUALITY.high;
    if (quality === "off") return { fov: 1, roll: 1, shake: 1 };
    return { fov: q.fov, roll: q.roll, shake: q.shake };
  }

  /** Spark count for a collision impulse: 0, or a burst scaled by impulse. */
  function sparkCount(impulse, quality) {
    var q = QUALITY[quality] || QUALITY.off;
    if (!(q.sparkScale > 0) || !(impulse > tune.sparkImpulse)) return 0;
    var t = clamp((impulse - tune.sparkImpulse) / Math.max(1, tune.sparkFullImpulse - tune.sparkImpulse), 0, 1);
    var n = Math.round((tune.sparkMin + (tune.sparkMax - tune.sparkMin) * t) * q.sparkScale);
    return clamp(n, 1, q.sparkCap);
  }

  /** Dust emission weight 0..1 for a speed and quality. */
  function dustWeight(speedKmh, quality) {
    var q = QUALITY[quality] || QUALITY.off;
    if (!(q.dustRate > 0) || !(q.dustCap > 0)) return 0;
    var s = Math.abs(speedKmh) || 0;
    if (s < 6) return 0;
    return q.dustRate * clamp(s / 60, 0.3, 1);
  }

  global.__POLYTRACK_SPEEDFX__ = {
    QUALITY: QUALITY,
    tune: tune,
    THREE_KEYS: THREE_KEYS,
    normaliseQuality: normaliseQuality,
    qualityFor: qualityFor,
    brakeProfile: brakeProfile,
    cameraFor: cameraFor,
    sparkCount: sparkCount,
    dustWeight: dustWeight,
  };

  // ----------------------------------------------------------------- state

  var now =
    global.performance && global.performance.now
      ? function () {
          return global.performance.now();
        }
      : function () {
          return Date.now();
        };

  var state = {
    enabled: true,
    broken: false,
    warned: false,
    lastError: null,
    frames: 0,
    quality: "high",
    dt: 0.016,
    player: null, // record of the car nearest to the camera
    playerSpeed: 0,
    playerBrake: false,
    playerImpulse: 0,
    offTrack: false,
    dustEmitted: 0,
    sparksEmitted: 0,
    brakeMaterials: 0,
    brakingCount: 0,
    brakeIntensity: 0,
    dustAcc: 0,
    sparkTimer: 0,
    world: null, // { scene, camera } of the main world
  };

  // URL: ?speed=off disables the layer; ?speed=low|medium|high forces quality.
  try {
    var match = /[?&]speed=([a-z0-9]+)/i.exec(global.location.search || "");
    if (match) {
      var speedFlag = normaliseQuality(match[1].toLowerCase());
      if (speedFlag === "off") state.enabled = false;
      else if (speedFlag) tune.forceQuality = speedFlag;
    }
  } catch (err) {
    /* no location (tests) */
  }

  function warnOnce(message, err) {
    state.lastError = message + " " + (err && err.stack ? err.stack : err || "");
    if (state.warned) return;
    state.warned = true;
    try {
      if (global.console && global.console.warn) {
        global.console.warn("PolyTrackSpeedFx:", message, err && err.message ? err.message : err || "");
      }
    } catch (ignore) {
      /* nothing to do */
    }
  }

  /** Current layer quality: forced value, else from the Realism layer. */
  function currentQuality() {
    if (!state.enabled) return "off";
    var realism = null;
    try {
      var r = global.PolyTrackRealism;
      if (r && typeof r === "object") {
        var rung = typeof r.rung === "number" ? r.rung : 0;
        realism = { enabled: r.enabled !== false, level: r.level || "high", rung: rung };
      }
    } catch (err) {
      realism = null;
    }
    return qualityFor(realism, tune.forceQuality);
  }

  // ------------------------------------------------------------ car records

  var records = typeof WeakMap === "function" ? new WeakMap() : null;
  var recordList = [];
  var MAX_RECORDS = 12;

  function recordFor(carObj) {
    var rec = records ? records.get(carObj) : null;
    if (rec) return rec;
    if (recordList.length >= MAX_RECORDS) {
      // Drop the stalest record so parked cars cannot grow the list.
      var oldest = 0;
      for (var i = 1; i < recordList.length; i++) {
        if (recordList[i].t < recordList[oldest].t) oldest = i;
      }
      recordList.splice(oldest, 1);
    }
    rec = {
      car: carObj,
      t: -1,
      x: 0, y: 0, z: 0,
      qx: 0, qy: 0, qz: 0, qw: 1,
      speed: 0,
      brake: false,
      impulse: 0,
      contacts: [null, null, null, null],
      hasContacts: 0,
    };
    if (records) records.set(carObj, rec);
    recordList.push(rec);
    return rec;
  }

  /**
   * Bundle hook: called at the end of a car's update with its state object
   * (the same state the physics worker or replay already sent). Read-only.
   */
  function car(carObj, carState, dt) {
    if (!state.enabled || state.broken || !carObj || !carState) return;
    try {
      var rec = recordFor(carObj);
      rec.t = now();
      var p = carState.position;
      if (p) {
        rec.x = +p.x || 0;
        rec.y = +p.y || 0;
        rec.z = +p.z || 0;
      }
      var q = carState.quaternion;
      if (q) {
        rec.qx = +q.x || 0;
        rec.qy = +q.y || 0;
        rec.qz = +q.z || 0;
        rec.qw = q.w === undefined ? 1 : +q.w;
      }
      rec.speed = Math.abs(+carState.speedKmh) || 0;
      rec.brake = !!carState.brakeLightEnabled;
      var imp = carState.collisionImpulses;
      if (imp && imp.length) {
        for (var i = 0; i < imp.length; i++) {
          var v = +imp[i];
          if (v > rec.impulse) rec.impulse = v;
        }
      }
      var wc = carState.wheelContact;
      var n = 0;
      for (var k = 0; k < 4; k++) {
        var c = wc ? wc[k] : null;
        if (c && c.position) {
          if (!rec.contacts[k]) rec.contacts[k] = [0, 0, 0];
          rec.contacts[k][0] = +c.position.x || 0;
          rec.contacts[k][1] = +c.position.y || 0;
          rec.contacts[k][2] = +c.position.z || 0;
          n++;
        } else {
          rec.contacts[k] = null;
        }
      }
      rec.hasContacts = n;
    } catch (err) {
      warnOnce("car state ignored -", err);
    }
  }

  /** The freshest car record nearest to the camera: the player's car. */
  function nearestRecord(camPos) {
    var t = now();
    var best = null;
    var bestD = Infinity;
    for (var i = 0; i < recordList.length; i++) {
      var rec = recordList[i];
      if (t - rec.t > 600) continue;
      var dx = rec.x - camPos.x, dy = rec.y - camPos.y, dz = rec.z - camPos.z;
      var d = dx * dx + dy * dy + dz * dz;
      if (d < bestD) {
        bestD = d;
        best = rec;
      }
    }
    return best;
  }

  // ----------------------------------------------------------- brake lights

  var brakeEntries = [];
  var MAX_BRAKE = 48;

  /** Bundle hook: the car just assigned its brake light material. */
  function brakeMaterial(material, carObj) {
    if (!state.enabled || state.broken || !material || !material.emissive) return;
    try {
      for (var i = 0; i < brakeEntries.length; i++) {
        if (brakeEntries[i].mat === material) {
          brakeEntries[i].car = carObj || null;
          return;
        }
      }
      if (brakeEntries.length >= MAX_BRAKE) brakeEntries.shift();
      brakeEntries.push({ mat: material, car: carObj || null, touched: false });
      state.brakeMaterials = brakeEntries.length;
    } catch (err) {
      /* never break car setup */
    }
  }

  function restoreBrakeLights() {
    for (var i = 0; i < brakeEntries.length; i++) {
      var e = brakeEntries[i];
      try {
        if (e.touched) {
          e.touched = false;
          if (e.mat.emissiveIntensity !== 1) e.mat.emissiveIntensity = 1;
          if (e.mat.emissive) e.mat.emissive.setRGB(0, 0, 0);
        }
        state.brakeIntensity = 0;
      } catch (ignore) {
        /* nothing to do */
      }
    }
  }

  function updateBrakeLights(cfg) {
    if (!(cfg.brakeBoost > 0) && !(cfg.tail > 0)) {
      restoreBrakeLights();
      state.brakingCount = 0;
      return;
    }
    var t = now();
    var braking = 0;
    for (var i = 0; i < brakeEntries.length; i++) {
      var e = brakeEntries[i];
      var mat = e.mat;
      if (!mat || !mat.emissive) continue;
      var rec = e.car && records ? records.get(e.car) : null;
      if (!rec || t - rec.t > 500) continue; // paused or disposed car: leave the game's colour alone
      try {
        if (rec.brake) {
          mat.emissive.setRGB(BRAKE_COLOR[0], BRAKE_COLOR[1], BRAKE_COLOR[2]);
          mat.emissiveIntensity = cfg.brakeBoost;
          braking++;
          state.brakeIntensity = cfg.brakeBoost;
        } else {
          mat.emissive.setRGB(TAIL_COLOR[0], TAIL_COLOR[1], TAIL_COLOR[2]);
          mat.emissiveIntensity = cfg.tail;
          if (!braking) state.brakeIntensity = cfg.tail;
        }
        e.touched = true;
      } catch (ignore) {
        /* keep rendering */
      }
    }
    state.brakingCount = braking;
  }

  // ---------------------------------------------------------------- particles

  var gfx = null; // { three, dust, sparks, ... } created lazily
  var rngState = 0x2545f491;

  function rnd() {
    // Small deterministic generator: no Math.random, no garbage.
    rngState ^= rngState << 13;
    rngState ^= rngState >>> 17;
    rngState ^= rngState << 5;
    return (rngState >>> 0) / 4294967296;
  }

  function key(Mat, name) {
    var k = THREE_KEYS[name];
    var value = Mat ? Mat[k] : null;
    if (typeof value !== "function") throw new Error("three export missing: " + name);
    return value;
  }

  function makePuffTexture(CanvasTex) {
    var canvas = global.document.createElement("canvas");
    canvas.width = 32;
    canvas.height = 32;
    var ctx = canvas.getContext("2d");
    var g = ctx.createRadialGradient(16, 16, 1, 16, 16, 16);
    g.addColorStop(0, "rgba(255,255,255,0.95)");
    g.addColorStop(0.45, "rgba(255,255,255,0.42)");
    g.addColorStop(1, "rgba(255,255,255,0)");
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 32, 32);
    var tex = new CanvasTex(canvas);
    tex.minFilter = GL_LINEAR;
    tex.magFilter = GL_LINEAR;
    tex.generateMipmaps = false;
    tex.needsUpdate = true;
    return tex;
  }

  function quadGeometry(Buf, Attr) {
    var g = new Buf();
    var pos = new Float32Array([
      -0.5, -0.5, 0, 0.5, -0.5, 0, 0.5, 0.5, 0,
      -0.5, -0.5, 0, 0.5, 0.5, 0, -0.5, 0.5, 0,
    ]);
    var uv = new Float32Array([0, 0, 1, 0, 1, 1, 0, 0, 1, 1, 0, 1]);
    g.setAttribute("position", new Attr(pos, 3));
    g.setAttribute("uv", new Attr(uv, 2));
    return g;
  }

  function makePool(cap) {
    return {
      cap: cap,
      count: 0,
      x: new Float32Array(cap),
      y: new Float32Array(cap),
      z: new Float32Array(cap),
      vx: new Float32Array(cap),
      vy: new Float32Array(cap),
      vz: new Float32Array(cap),
      age: new Float32Array(cap),
      life: new Float32Array(cap),
      size: new Float32Array(cap),
      grow: new Float32Array(cap),
      gravity: new Float32Array(cap),
      r: new Float32Array(cap),
      g: new Float32Array(cap),
      b: new Float32Array(cap),
    };
  }

  function setupGfx(three) {
    var IM = key(three, "InstancedMesh");
    var Basic = key(three, "MeshBasicMaterial");
    var Buf = key(three, "BufferGeometry");
    var Attr = key(three, "BufferAttribute");
    var CanvasTex = key(three, "CanvasTexture");
    var M4 = key(three, "Matrix4");
    var dustCap = QUALITY.high.dustCap;
    var sparkCap = QUALITY.high.sparkCap;

    var dustMat = new Basic({
      map: makePuffTexture(CanvasTex),
      transparent: true,
      depthWrite: false,
      blending: ADDITIVE,
      fog: false,
      toneMapped: false,
    });
    dustMat.name = "SpeedFxDust";
    var sparkMat = new Basic({
      transparent: true,
      depthWrite: false,
      blending: ADDITIVE,
      fog: false,
      toneMapped: false,
    });
    sparkMat.name = "SpeedFxSpark";

    var dust = new IM(quadGeometry(Buf, Attr), dustMat, dustCap);
    var sparks = new IM(quadGeometry(Buf, Attr), sparkMat, sparkCap);
    var meshes = [dust, sparks];
    for (var i = 0; i < meshes.length; i++) {
      var m = meshes[i];
      m.name = "speedfx-" + (i === 0 ? "dust" : "sparks");
      m.matrixAutoUpdate = false;
      m.frustumCulled = false;
      m.castShadow = false;
      m.receiveShadow = false;
      m.renderOrder = 6;
      m.count = 0;
      m.visible = false;
      m.userData.polyraceSpeedFx = true;
    }
    gfx = {
      three: three,
      dust: dust,
      sparks: sparks,
      dustMaterial: dustMat,
      sparkMaterial: sparkMat,
      dustPool: makePool(dustCap),
      sparkPool: makePool(sparkCap),
      matrix: new M4(),
      // The render namespace has no Color export; clone the material's own
      // colour instance for setColorAt.
      colour: dustMat.color.clone(),
      scene: null,
    };
  }

  function disposeMesh(mesh) {
    if (!mesh) return;
    try {
      if (mesh.parent) mesh.parent.remove(mesh);
      if (mesh.geometry && mesh.geometry.dispose) mesh.geometry.dispose();
      if (mesh.instanceMatrix && mesh.instanceMatrix.dispose) mesh.instanceMatrix.dispose();
    } catch (ignore) {
      /* best effort */
    }
  }

  function dropGfx() {
    if (!gfx) return;
    disposeMesh(gfx.dust);
    disposeMesh(gfx.sparks);
    try {
      if (gfx.dustMaterial) gfx.dustMaterial.dispose();
      if (gfx.sparkMaterial) gfx.sparkMaterial.dispose();
    } catch (ignore) {
      /* nothing to do */
    }
    gfx = null;
  }

  function spawnDust(pool, x, y, z, speedKmh) {
    if (pool.count >= pool.cap) return false;
    var i = pool.count++;
    var s = Math.min(speedKmh / 80, 1.4);
    pool.x[i] = x + (rnd() - 0.5) * 0.45;
    pool.y[i] = y + 0.12 + rnd() * 0.12;
    pool.z[i] = z + (rnd() - 0.5) * 0.45;
    pool.vx[i] = (rnd() - 0.5) * (0.9 + s * 1.6);
    pool.vy[i] = tune.dustLift * (0.55 + rnd() * 0.9) * (0.7 + s * 0.5);
    pool.vz[i] = (rnd() - 0.5) * (0.9 + s * 1.6);
    pool.age[i] = 0;
    pool.life[i] = tune.dustLife * (0.7 + rnd() * 0.6);
    pool.size[i] = tune.dustSize * (0.7 + rnd() * 0.7) * (0.8 + s * 0.5);
    pool.grow[i] = 1.5 + rnd() * 0.8;
    pool.gravity[i] = 0;
    var b = 0.42 + rnd() * 0.2;
    pool.r[i] = DUST_COLOR[0] * b;
    pool.g[i] = DUST_COLOR[1] * b;
    pool.b[i] = DUST_COLOR[2] * b;
    state.dustEmitted++;
    return true;
  }

  function spawnSpark(pool, x, y, z, dirX, dirZ) {
    if (pool.count >= pool.cap) return false;
    var i = pool.count++;
    var a = rnd() * Math.PI * 2;
    var speed = 2.2 + rnd() * 5.5;
    pool.x[i] = x + (rnd() - 0.5) * 0.3;
    pool.y[i] = y + 0.08 + rnd() * 0.25;
    pool.z[i] = z + (rnd() - 0.5) * 0.3;
    // Cone around the given outward direction, with an upward kick.
    var cx = Math.cos(a) * 0.45 + (dirX || 0) * 0.8;
    var cz = Math.sin(a) * 0.45 + (dirZ || 0) * 0.8;
    pool.vx[i] = cx * speed;
    pool.vy[i] = (0.35 + rnd() * 1.1) * speed * 0.55;
    pool.vz[i] = cz * speed;
    pool.age[i] = 0;
    pool.life[i] = tune.sparkLife * (0.45 + rnd() * 0.8);
    pool.size[i] = tune.sparkSize * (0.6 + rnd() * 0.95);
    pool.grow[i] = 0.35;
    pool.gravity[i] = tune.sparkGravity;
    var b = 0.85 + rnd() * 0.55;
    pool.r[i] = SPARK_COLOR[0] * b;
    pool.g[i] = SPARK_COLOR[1] * b;
    pool.b[i] = SPARK_COLOR[2] * b;
    state.sparksEmitted++;
    return true;
  }

  /**
   * Integrate a pool, write camera-facing instance matrices and fade the
   * colour. Additive blending makes the fade exact: colour times alpha.
   */
  function stepPool(pool, mesh, matrix, colour, dt, right, up, fwd, cap, fadePower) {
    var n = pool.count;
    var i = 0;
    while (i < n) {
      var age = pool.age[i] + dt;
      if (age >= pool.life[i]) {
        n--;
        if (i !== n) {
          pool.x[i] = pool.x[n]; pool.y[i] = pool.y[n]; pool.z[i] = pool.z[n];
          pool.vx[i] = pool.vx[n]; pool.vy[i] = pool.vy[n]; pool.vz[i] = pool.vz[n];
          pool.age[i] = pool.age[n]; pool.life[i] = pool.life[n];
          pool.size[i] = pool.size[n]; pool.grow[i] = pool.grow[n];
          pool.gravity[i] = pool.gravity[n];
          pool.r[i] = pool.r[n]; pool.g[i] = pool.g[n]; pool.b[i] = pool.b[n];
        }
        continue;
      }
      pool.age[i] = age;
      pool.vy[i] -= pool.gravity[i] * dt;
      pool.x[i] += pool.vx[i] * dt;
      pool.y[i] += pool.vy[i] * dt;
      pool.z[i] += pool.vz[i] * dt;
      i++;
    }
    pool.count = n;
    var shown = Math.min(n, cap);
    if (shown <= 0) {
      mesh.count = 0;
      mesh.visible = false;
      return;
    }
    for (var j = 0; j < shown; j++) {
      var t = pool.age[j] / pool.life[j]; // 0..1
      var alpha = 1 - t;
      alpha = fadePower === 1 ? alpha : Math.pow(alpha, fadePower);
      var s = pool.size[j] * (1 + (pool.grow[j] - 1) * t);
      var x = pool.x[j], y = pool.y[j], z = pool.z[j];
      matrix.set(
        right.x * s, up.x * s, fwd.x * s, x,
        right.y * s, up.y * s, fwd.y * s, y,
        right.z * s, up.z * s, fwd.z * s, z,
        0, 0, 0, 1
      );
      mesh.setMatrixAt(j, matrix);
      colour.setRGB(pool.r[j] * alpha, pool.g[j] * alpha, pool.b[j] * alpha);
      mesh.setColorAt(j, colour);
    }
    mesh.count = shown;
    mesh.visible = true;
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
  }

  function hideParticles() {
    if (!gfx) return;
    gfx.dust.visible = false;
    gfx.dust.count = 0;
    gfx.sparks.visible = false;
    gfx.sparks.count = 0;
    gfx.dustPool.count = 0;
    gfx.sparkPool.count = 0;
  }

  // ------------------------------------------------- off-track road test

  function sceneryApi() {
    var sc = global.PolyTrackScenery;
    if (sc && typeof sc.onRoad === "function" && typeof sc.groundAt === "function" && typeof sc.hasRoadIndex === "function") {
      return sc;
    }
    return null;
  }

  /**
   * Which wheel contacts are off the track: not on any road part AND at ground
   * or terrain height. Without the road index (scenery layer off or missing)
   * nothing is reported off track, so dust never starts on a road.
   */
  function offTrackWheels(rec) {
    var out = [];
    if (!rec || !rec.hasContacts) return out;
    var sc = sceneryApi();
    if (!sc || !sc.hasRoadIndex()) return out;
    for (var k = 0; k < 4; k++) {
      var c = rec.contacts[k];
      if (!c) continue;
      var cx = c[0], cy = c[1], cz = c[2];
      if (sc.onRoad(cx, cy, cz, 0.9)) continue;
      var ground = sc.groundAt(cx, cz);
      if (cy <= ground + 1.3 || cy <= 0.9) out.push(c);
    }
    return out;
  }

  // ------------------------------------------------------------------ frame

  function updateBrakeAndParticles(dt, cfg, rec, scene, camera) {
    // ---- brake lights
    updateBrakeLights(cfg);

    // ---- particles
    if (cfg.dustCap <= 0 && cfg.sparkCap <= 0) {
      hideParticles();
      state.dustAcc = 0;
      return;
    }
    if (!gfx) setupGfx(state.three);
    if (!gfx) return;
    if (gfx.scene !== scene) {
      // Follow the world: a new scene (track change, editor, test) gets the
      // two instanced meshes back; nothing is left in the old scene.
      if (gfx.dust.parent && gfx.dust.parent !== scene) gfx.dust.parent.remove(gfx.dust);
      if (gfx.sparks.parent && gfx.sparks.parent !== scene) gfx.sparks.parent.remove(gfx.sparks);
      scene.add(gfx.dust);
      scene.add(gfx.sparks);
      gfx.scene = scene;
    }

    var off = offTrackWheels(rec);
    state.offTrack = off.length > 0;
    state.playerImpulse = 0;

    if (rec) {
      state.playerSpeed = rec.speed;
      state.playerBrake = rec.brake;

      // Dust from off-track wheels, rate rises with speed.
      var w = dustWeight(rec.speed, state.quality);
      if (w > 0 && off.length) {
        state.dustAcc += dt * tune.dustRate * w * off.length;
        var guard = 0;
        while (state.dustAcc >= 1 && guard++ < 8) {
          state.dustAcc -= 1;
          var c = off[(guard + state.dustEmitted) % off.length];
          if (!spawnDust(gfx.dustPool, c[0], c[1], c[2], rec.speed)) {
            state.dustAcc = 0;
            break;
          }
        }
        if (state.dustAcc > 6) state.dustAcc = 6;
      } else {
        state.dustAcc = 0;
      }

      // Sparks on a hard contact.
      state.sparkTimer -= dt;
      var impulse = rec.impulse;
      if (rec.impulse > 0) rec.impulse = 0; // consumed
      if (impulse > tune.sparkImpulse && state.sparkTimer <= 0 && cfg.sparkCap > 0) {
        state.sparkTimer = tune.sparkCooldown;
        state.playerImpulse = impulse;
        var count = sparkCount(impulse, state.quality);
        // Car's right vector from its quaternion, for the spark origins.
        var qx = rec.qx, qy = rec.qy, qz = rec.qz, qw = rec.qw;
        var rx = 1 - 2 * (qy * qy + qz * qz);
        var rz = 2 * (qx * qz - qy * qw);
        var origins = [];
        for (var k2 = 0; k2 < 4; k2++) if (rec.contacts[k2]) origins.push(rec.contacts[k2]);
        if (!origins.length) origins.push([rec.x, rec.y + 0.2, rec.z]);
        for (var s = 0; s < count; s++) {
          var sideSign = (s & 1) ? 1 : -1;
          var o = origins.length > 1 ? origins[s % origins.length] : origins[0];
          var ox = o[0] + rx * sideSign * 0.75 + (rnd() - 0.5) * 0.5;
          var oz = o[2] + rz * sideSign * 0.75 + (rnd() - 0.5) * 0.5;
          if (!spawnSpark(gfx.sparkPool, ox, o[1], oz, rx * sideSign, rz * sideSign)) break;
        }
      }
    } else {
      state.playerSpeed = 0;
      state.playerBrake = false;
    }

    // Camera basis for billboards (right, up, forward).
    var e = camera.matrixWorld ? camera.matrixWorld.elements : null;
    var right, up, fwd;
    if (e) {
      right = { x: e[0], y: e[1], z: e[2] };
      up = { x: e[4], y: e[5], z: e[6] };
      fwd = {
        x: right.y * up.z - right.z * up.y,
        y: right.z * up.x - right.x * up.z,
        z: right.x * up.y - right.y * up.x,
      };
    } else {
      right = { x: 1, y: 0, z: 0 };
      up = { x: 0, y: 1, z: 0 };
      fwd = { x: 0, y: 0, z: 1 };
    }
    stepPool(gfx.dustPool, gfx.dust, gfx.matrix, gfx.colour, dt, right, up, fwd, cfg.dustCap, tune.dustFade);
    stepPool(gfx.sparkPool, gfx.sparks, gfx.matrix, gfx.colour, dt, right, up, fwd, cfg.sparkCap, 1);
  }

  /**
   * Bundle hook: runs once per rendered frame from the render wrapper, before
   * the post chain draws the scene. Only the main game canvas (id "screen")
   * is touched; track previews and the editor keep their own renderers.
   */
  function frame(renderer, scene, camera, three) {
    if (!state.enabled || state.broken) return;
    if (!renderer || !scene || !camera || !three) return;
    var canvas = renderer.domElement;
    if (!canvas || canvas.id !== "screen") return;
    try {
      var t = now();
      state.frames++;
      var dt = state.lastT ? (t - state.lastT) / 1000 : 0.016;
      state.lastT = t;
      if (!(dt > 0) || dt > 0.25) dt = 0.016;
      state.dt = dt;
      state.three = three;
      state.world = { scene: scene, camera: camera };
      state.quality = currentQuality();
      var cfg = QUALITY[state.quality] || QUALITY.off;
      var rec = nearestRecord(camera.position || state.zero || (state.zero = { x: 0, y: 0, z: 0 }));
      state.player = rec;
      updateBrakeAndParticles(dt, cfg, rec, scene, camera);
    } catch (err) {
      state.broken = true;
      warnOnce("speed effects off -", err);
      try {
        hideParticles();
        restoreBrakeLights();
      } catch (ignore) {
        /* nothing to do */
      }
    }
  }

  // ---------------------------------------------------------- public control

  function cameraScale() {
    if (!state.enabled || state.broken) return { fov: 1, roll: 1, shake: 1 };
    return cameraFor(currentQuality());
  }

  function enable() {
    state.enabled = true;
    state.broken = false;
    return state.enabled;
  }

  function disable() {
    state.enabled = false;
    try {
      hideParticles();
      restoreBrakeLights();
    } catch (ignore) {
      /* nothing to do */
    }
    return state.enabled;
  }

  /** Force a quality ('high' | 'medium' | 'low'| 'off'), or null to follow Realism. */
  function setQuality(value) {
    if (value === null || value === undefined || value === "auto") {
      tune.forceQuality = null;
      state.enabled = true;
      return "auto";
    }
    var q = normaliseQuality(value);
    if (!q) return currentQuality();
    if (q === "off") {
      disable();
      return "off";
    }
    tune.forceQuality = q;
    state.enabled = true;
    state.broken = false;
    return q;
  }

  global.PolyTrackSpeedFx = {
    car: car,
    brakeMaterial: brakeMaterial,
    frame: frame,
    cameraScale: cameraScale,
    setQuality: setQuality,
    enable: enable,
    disable: disable,
    config: tune,
    get quality() {
      return currentQuality();
    },
    get enabled() {
      return state.enabled;
    },
    get broken() {
      return state.broken;
    },
    stats: function () {
      var q = currentQuality();
      var cfg = QUALITY[q] || QUALITY.off;
      // Read-only: how many cars updated recently (player, ghost, opponents)
      // and their speeds. Shows that a ghost or other racers are moving.
      var carNow = now(), carCount = 0, carSpeeds = [];
      for (var ci = 0; ci < recordList.length; ci++) {
        var cr = recordList[ci];
        if (carNow - cr.t <= 500) {
          carCount++;
          if (carSpeeds.length < 8) carSpeeds.push(Math.round(cr.speed));
        }
      }
      return {
        cars: { active: carCount, speeds: carSpeeds },
        enabled: state.enabled,
        broken: state.broken,
        lastError: state.lastError || null,
        quality: q,
        forced: tune.forceQuality,
        frames: state.frames,
        playerSpeed: Math.round(state.playerSpeed * 10) / 10,
        playerBrake: state.playerBrake,
        brakingCount: state.brakingCount,
        brakeMaterials: brakeEntries.length,
        brakeIntensity: Math.round(state.brakeIntensity * 100) / 100,
        offTrack: state.offTrack,
        dustAlive: gfx ? gfx.dustPool.count : 0,
        dustCap: cfg.dustCap,
        dustEmitted: state.dustEmitted,
        sparksAlive: gfx ? gfx.sparkPool.count : 0,
        sparkCap: cfg.sparkCap,
        sparksEmitted: state.sparksEmitted,
        lastImpulse: state.playerImpulse,
        particleDraws: gfx ? (gfx.dust.visible ? 1 : 0) + (gfx.sparks.visible ? 1 : 0) : 0,
        brakeBoost: cfg.brakeBoost,
        tailGlow: cfg.tail,
        camera: cameraFor(q),
      };
    },
  };
})(typeof window !== "undefined" ? window : globalThis);
