/* PolyTrack Materials layer (stage 3): glossy arcade materials.
 *
 * One extra script for the art direction:
 *   - generated sky cubemap (6 faces of 48 x 48 pixels, built in code from the
 *     same warm low-sun gradient as the stage 2 sky) used as the scene
 *     environment, so every reflective material shows the sky and the
 *     reflection slides over the car as it turns;
 *   - car paint: clear-coat (MeshPhysicalMaterial with a clearcoat layer),
 *     dark glass cabin, chrome rims, rough tyres, satin metal trim and a
 *     glossy brake light lens;
   *   - track: the shared track material stays a cheap Lambert material but
 *     gets the generated sky cubemap as its environment map (one cube sample
 *     per pixel, added on top of the lit road as a soft sheen) and a small
 *     generated asphalt texture (64 x 64 pixels, tiling); road straights,
 *     slopes, the start and the finish get a painted dashed centre line;
 *   - the game's own skid marks stay as they are and now sit on the glossier
 *     road.
 *
 * The bundle has four small hooks (main.bundle.js, applied by
 * scripts/patch-0.6.3-fixes.js):
 *   - render wrapper: PolyTrackMaterials.scene(scene, three) sets the scene
 *     environment once (the cubemap is converted to a small prefiltered map
 *     by the renderer itself, once);
 *   - track model init: PolyTrackMaterials.track(three) builds the shared
 *     track material;
 *   - track mesh build: PolyTrackMaterials.partMaterial(base, config) picks
 *     the lane-line variant for road straights and slopes;
 *   - car material setup: PolyTrackMaterials.carMaterial(material, three)
 *     swaps each car part's material by its name.
 *
 * With this script missing, off (?mats=off) or broken, every hook falls back
 * to the game's own material, so gameplay, the editor and multiplayer are not
 * affected. PolyTrackMaterials.config tunes the look live, PolyTrackMaterials
 * .stats() reports what was built, and .disable() / .enable() switch the
 * layer (new materials on the next load; the cubemap can be removed live).
 */
(function (global) {
  "use strict";

  // Three.js class keys in this bundle (see realism.js for the same pattern).
  var THREE_KEYS = {
    MeshStandardMaterial: "_4j",
    MeshPhysicalMaterial: "uSd",
    MeshLambertMaterial: "G_z",
    CubeTexture: "b4q",
    CanvasTexture: "gPd",
  };

  // GL constants (WebGL values, the same numbers on every WebGL 2 device).
  var GL_REPEAT = 1000;
  var GL_LINEAR = 1006;
  var GL_LINEAR_MIPMAP_LINEAR = 1008;
  var GL_RGBA = 1023;
  var GL_UNSIGNED_BYTE = 1009;

  var CUBE_SIZE = 48; // pixels per sky cube face
  var ASPHALT_SIZE = 64; // pixels per side of the asphalt tile

  // Look constants. Tweak live from the console through PolyTrackMaterials.config.
  var tune = {
    environmentIntensity: 0.5, // scene-wide strength of the sky reflections
    asphalt: 1.0, // 0..1 asphalt texture strength on track top faces
    asphaltScale: 0.5, // texture repeats per world unit
    asphaltGrain: 0.42, // brightness swing of the asphalt texture
    laneStrength: 0.7, // painted centre line opacity
    paintRoughness: 0.34,
    paintMetalness: 0.12,
    paintClearcoat: 1.0,
    paintClearcoatRoughness: 0.05,
    paintEnv: 1.1,
    glassRoughness: 0.05,
    glassMetalness: 0.85,
    glassColor: 0x0e141c,
    glassEnv: 1.5,
    chromeRoughness: 0.18,
    chromeMetalness: 1.0,
    chromeEnv: 1.5,
    rubberRoughness: 0.94,
    rubberMetalness: 0.0,
    rubberEnv: 0.3,
    trimRoughness: 0.4,
    trimMetalness: 0.72,
    trimEnv: 0.9,
    lampRoughness: 0.24,
    lampMetalness: 0.0,
    lampEnv: 0.8,
    trackReflectivity: 0.11, // strength of the sky sheen added to top road faces
  };

  // Road part meshes (scene "Road", road.glb) that run along their local Z
  // axis with the centre at x = 0 (from the road.glb bounds). The dashed
  // centre line is only painted there; turns, junctions, wide roads, blocks
  // and walls keep the plain glossy asphalt. Extra models of another scene
  // (the pillars under some road parts) do not block the lane line.
  var LANE_ROAD_MESHES = {
    Straight: 1,
    Slope: 1,
    SlopeDown: 1,
    SlopeDownLong: 1,
    SlopeUpLong: 1,
    Start: 1,
    Finish: 1,
    Checkpoint: 1,
  };

  // ------------------------------------------------------------ pure helpers

  /** True when a track part is a normal-width road piece that runs straight along Z. */
  function isLaneRoad(models) {
    if (!models || !models.length) return false;
    var lane = false;
    for (var i = 0; i < models.length; i++) {
      var entry = models[i];
      if (!entry || typeof entry[0] !== "string") return false;
      if (entry[0] === "Road") {
        if (!LANE_ROAD_MESHES[entry[1]]) return false;
        lane = true;
      } else if (entry[0] === "RoadWide") {
        return false;
      }
    }
    return lane;
  }

  function clamp01(v) {
    return v < 0 ? 0 : v > 1 ? 1 : v;
  }

  function smoothstep(a, b, x) {
    var t = clamp01((x - a) / (b - a));
    return t * t * (3 - 2 * t);
  }

  function mix(a, b, t) {
    return a + (b - a) * t;
  }

  /** Sky colour for a direction on the unit sphere, 0..255 RGB. */
  function skyColor(dx, dy, dz, sun) {
    if (dy >= 0) {
      var h = Math.pow(Math.max(0.01, Math.min(1, dy)), 0.35);
      var t1 = smoothstep(0, 0.45, h);
      var t2 = smoothstep(0.35, 0.9, h);
      var r = mix(mix(1.0, 0.95, t1), 0.1, t2);
      var g = mix(mix(0.62, 0.82, t1), 0.4, t2);
      var b = mix(mix(0.3, 0.74, t1), 0.86, t2);
      var s = dx * sun.x + dy * sun.y + dz * sun.z;
      if (s > 0) {
        var glow = Math.pow(s, 5) * 0.45 * (1 - 0.65 * h);
        r += glow;
        g += glow * 0.45;
        b += glow * 0.15;
        var spot = s > 0.995 ? Math.pow(s - 0.995, 4) * 6 : 0;
        r += spot * 20;
        g += spot * 14;
        b += spot * 8;
      }
      return [clamp01(r) * 255, clamp01(g) * 255, clamp01(b) * 255];
    }
    // Below the horizon: dark warm tarmac and ground, darker toward nadir.
    var d = smoothstep(0, 0.7, -dy);
    return [mix(0.42, 0.16, d) * 255, mix(0.33, 0.15, d) * 255, mix(0.25, 0.14, d) * 255];
  }

  // Exposed so the smoke tests can check the layer without a browser.
  global.__POLYTRACK_MATERIALS__ = {
    tune: tune,
    isLaneRoad: isLaneRoad,
    skyColor: skyColor,
    THREE_KEYS: THREE_KEYS,
    CUBE_SIZE: CUBE_SIZE,
    ASPHALT_SIZE: ASPHALT_SIZE,
  };

  // ----------------------------------------------------------------- state

  var state = {
    enabled: true,
    broken: false,
    built: false,
    environment: null,
    asphalt: null,
    baseTrack: null,
    laneTrack: null,
    Mat: null,
    carMaterials: 0,
    trackParts: 0,
    laneParts: 0,
  };

  // `?mats=off` keeps the game's original materials for this page load.
  try {
    var match = /[?&]mats=([a-z0-9]+)/i.exec(global.location.search || "");
    if (match && /^(off|0|false)$/i.test(match[1])) state.enabled = false;
  } catch (err) {
    /* no location (tests): stay enabled */
  }

  var doc = global.document;

  function key(Mat, name) {
    var k = THREE_KEYS[name];
    var value = Mat ? Mat[k] : null;
    if (typeof value !== "function") throw new Error("three export missing: " + name);
    return value;
  }

  // ------------------------------------------------------- generated assets

  function buildEnvironment(Mat) {
    if (state.environment) return state.environment;
    var Cube = key(Mat, "CubeTexture");
    // Sun position for the default track sun azimuth (see getSunPosition).
    var az = 2 * 28 * (Math.PI / 180);
    var sx = Math.cos(az);
    var sy = 0.34;
    var sz = Math.sin(az);
    var sl = Math.sqrt(sx * sx + sy * sy + sz * sz);
    var sun = { x: sx / sl, y: sy / sl, z: sz / sl };

    // Faces in cube order: +X, -X, +Y, -Y, +Z, -Z.
    var faces = [];
    for (var f = 0; f < 6; f++) {
      var canvas = doc.createElement("canvas");
      canvas.width = CUBE_SIZE;
      canvas.height = CUBE_SIZE;
      var ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("no 2d context for sky cube");
      var img = ctx.createImageData(CUBE_SIZE, CUBE_SIZE);
      var data = img.data;
      for (var py = 0; py < CUBE_SIZE; py++) {
        var v = ((py + 0.5) / CUBE_SIZE) * 2 - 1;
        for (var px = 0; px < CUBE_SIZE; px++) {
          var u = ((px + 0.5) / CUBE_SIZE) * 2 - 1;
          var dx, dy, dz;
          if (f === 0) {
            dx = 1;
            dy = -v;
            dz = -u;
          } else if (f === 1) {
            dx = -1;
            dy = -v;
            dz = u;
          } else if (f === 2) {
            dx = u;
            dy = 1;
            dz = v;
          } else if (f === 3) {
            dx = u;
            dy = -1;
            dz = -v;
          } else if (f === 4) {
            dx = u;
            dy = -v;
            dz = 1;
          } else {
            dx = -u;
            dy = -v;
            dz = -1;
          }
          var len = Math.sqrt(dx * dx + dy * dy + dz * dz);
          var rgb = skyColor(dx / len, dy / len, dz / len, sun);
          var o = (py * CUBE_SIZE + px) * 4;
          data[o] = rgb[0];
          data[o + 1] = rgb[1];
          data[o + 2] = rgb[2];
          data[o + 3] = 255;
        }
      }
      ctx.putImageData(img, 0, 0);
      faces.push(canvas);
    }
    var cube = new Cube(faces);
    cube.needsUpdate = true;
    state.environment = cube;
    state.built = true;
    return cube;
  }

  function buildAsphaltTexture(Mat) {
    if (state.asphalt) return state.asphalt;
    var Canvas = key(Mat, "CanvasTexture");
    var canvas = doc.createElement("canvas");
    canvas.width = ASPHALT_SIZE;
    canvas.height = ASPHALT_SIZE;
    var ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("no 2d context for asphalt");
    var img = ctx.createImageData(ASPHALT_SIZE, ASPHALT_SIZE);
    var data = img.data;
    // Small deterministic generator so the texture is the same every run.
    var seed = 0x9e3779b9;
    function rnd() {
      seed ^= seed << 13;
      seed ^= seed >>> 17;
      seed ^= seed << 5;
      return (seed >>> 0) / 4294967296;
    }
    var S = ASPHALT_SIZE;
    // Coarse blotches (wrap around so the tile repeats seamlessly)...
    var coarse = [];
    for (var i = 0; i < S * S; i++) coarse.push(0);
    function wrap(x) {
      return ((x % S) + S) % S;
    }
    for (var b = 0; b < 46; b++) {
      var bx = rnd() * S;
      var by = rnd() * S;
      var rad = 2 + rnd() * 5;
      var amp = (rnd() - 0.5) * 46;
      var ri = Math.ceil(rad);
      for (var oy = -ri; oy <= ri; oy++) {
        for (var ox = -ri; ox <= ri; ox++) {
          var d2 = ox * ox + oy * oy;
          if (d2 > rad * rad) continue;
          var fall = 1 - Math.sqrt(d2) / rad;
          coarse[wrap(Math.floor(by) + oy) * S + wrap(Math.floor(bx) + ox)] += amp * fall;
        }
      }
    }
    // ...plus fine grit on every pixel.
    for (var p = 0; p < S * S; p++) {
      var v = 128 + coarse[p] + (rnd() - 0.5) * 42;
      // A few light aggregate specks.
      if (rnd() < 0.035) v += 40;
      v = v < 0 ? 0 : v > 255 ? 255 : v;
      var o = p * 4;
      data[o] = v;
      data[o + 1] = v;
      data[o + 2] = v;
      data[o + 3] = 255;
    }
    ctx.putImageData(img, 0, 0);
    var tex = new Canvas(canvas);
    tex.wrapS = GL_REPEAT;
    tex.wrapT = GL_REPEAT;
    tex.minFilter = GL_LINEAR_MIPMAP_LINEAR;
    tex.magFilter = GL_LINEAR;
    tex.generateMipmaps = true;
    tex.needsUpdate = true;
    state.asphalt = tex;
    return tex;
  }

  // ------------------------------------------------------------ track shader

  // Injected into the track material's vertex shader. `position` and `normal`
  // are the part's local coordinates, so the texture and lane lines tile the
  // same way on every instance of a part.
  var TRACK_VERTEX_HEAD =
    "varying vec3 vTrackPos;\nvarying vec3 vTrackNormal;\n";
  var TRACK_VERTEX_BEGIN =
    "#include <begin_vertex>\n  vTrackPos = position;\n  vTrackNormal = normal;\n";

  // Injected after the vertex colour is applied. Top faces get the asphalt
  // grain texture; lane variants also paint a dashed centre line along local Z
  // with a little wear so it does not look like a flat sticker.
  var TRACK_FRAGMENT_HEAD = [
    "uniform sampler2D uAsphaltMap;",
    "uniform float uAsphalt;",
    "uniform float uAsphaltScale;",
    "uniform float uAsphaltGrain;",
    "uniform float uLane;",
    "uniform float uLaneStrength;",
    "varying vec3 vTrackPos;",
    "varying vec3 vTrackNormal;",
    "",
  ].join("\n");

  var TRACK_FRAGMENT_COLOR = [
    "#include <color_fragment>",
    "{",
    "  vec3 tn = abs(normalize(vTrackNormal));",
    "  float topFace = smoothstep(0.45, 0.72, tn.y) * uAsphalt;",
    "  float grain = texture2D(uAsphaltMap, vTrackPos.xz * uAsphaltScale).r;",
    "  diffuseColor.rgb *= 1.0 + (grain - 0.5) * uAsphaltGrain * topFace;",
    "  float laneMask = uLane * smoothstep(0.45, 0.72, tn.y);",
    "  if (laneMask > 0.001) {",
    "    float ax = abs(vTrackPos.x);",
    "    float edge = 1.0 - smoothstep(0.05, 0.085, ax);",
    "    float dash = step(fract((vTrackPos.z + 1.0) * 0.125), 0.5);",
    "    float wear = 0.55 + 0.45 * grain;",
    "    float paint = edge * dash * laneMask * wear * uLaneStrength;",
    "    diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.56, 0.55, 0.50), paint);",
    "  }",
    "}",
    "",
  ].join("\n");

  function trackShader(lane, Mat) {
    var map = null;
    return function (shader) {
      if (!map) map = buildAsphaltTexture(Mat);
      shader.uniforms.uAsphaltMap = { value: map };
      shader.uniforms.uAsphalt = { value: tune.asphalt };
      shader.uniforms.uAsphaltScale = { value: tune.asphaltScale };
      shader.uniforms.uAsphaltGrain = { value: tune.asphaltGrain };
      shader.uniforms.uLane = { value: lane ? 1 : 0 };
      shader.uniforms.uLaneStrength = { value: tune.laneStrength };
      shader.vertexShader = TRACK_VERTEX_HEAD + shader.vertexShader.replace("#include <begin_vertex>", TRACK_VERTEX_BEGIN);
      shader.fragmentShader = TRACK_FRAGMENT_HEAD + shader.fragmentShader.replace("#include <color_fragment>", TRACK_FRAGMENT_COLOR);
    };
  }

  function makeTrackMaterial(Mat, lane) {
    // Lambert keeps the track cheap. Its environment map is a direct cube
    // lookup in the fragment shader (no prefiltered map, no full BRDF), added
    // on top of the lit colour: a subtle sky sheen that moves with the view.
    var Lambert = key(Mat, "MeshLambertMaterial");
    var material = new Lambert({ vertexColors: true });
    material.name = lane ? "TrackRoadLane" : "TrackRoad";
    material.envMap = state.environment;
    material.combine = 2; // AddOperation
    material.reflectivity = tune.trackReflectivity;
    material.onBeforeCompile = trackShader(lane, Mat);
    return material;
  }

  /** Bundle hook: the shared material for every track part. */
  function track(Mat) {
    if (!state.enabled) {
      var Lambert = key(Mat, "MeshLambertMaterial");
      return new Lambert({ vertexColors: true });
    }
    try {
      state.Mat = Mat;
      if (!state.environment) state.environment = buildEnvironment(Mat);
      if (!state.baseTrack) state.baseTrack = makeTrackMaterial(Mat, false);
      state.trackParts++;
      return state.baseTrack;
    } catch (err) {
      return fail(Mat);
    }
  }

  /**
   * Bundle hook: registers the lane-line variant of the track material with
   * the renderer right after the base one, so the shadow cascades (and any
   * other material patch) cover both. The variant is a clone with the same
   * shader source; the lane line is switched by a uniform, so both materials
   * share one compiled program.
   */
  function registerTrack(base, renderer, Mat) {
    if (!state.enabled || state.broken || !base || base !== state.baseTrack) return;
    if (state.laneTrack || !renderer || typeof renderer.addMaterial !== "function") return;
    try {
      var lane = base.clone();
      lane.name = "TrackRoadLane";
      lane.onBeforeCompile = trackShader(true, Mat);
      state.laneTrack = lane;
      renderer.addMaterial(lane);
    } catch (err) {
      state.laneTrack = null;
    }
  }

  /** Bundle hook: material for one part type (lane line variant for straights). */
  function partMaterial(base, config) {
    if (!state.enabled || state.broken || !base) return base;
    if (base !== state.baseTrack) return base; // the game's own material (fallback)
    if (state.laneTrack && config && isLaneRoad(config.models)) {
      state.laneParts++;
      return state.laneTrack;
    }
    return base;
  }

  function fail(Mat) {
    state.broken = true;
    try {
      if (global.console && global.console.warn) {
        global.console.warn("PolyTrackMaterials: layer off -", "material setup failed");
      }
    } catch (ignore) {
      /* nothing to do */
    }
    try {
      var Lambert = key(Mat, "MeshLambertMaterial");
      return new Lambert({ vertexColors: true });
    } catch (ignore) {
      return null;
    }
  }

  // ------------------------------------------------------------ car materials

  function copyStandard(dst, src) {
    dst.name = src.name;
    dst.color.copy(src.color);
    dst.map = src.map;
    dst.side = src.side;
    dst.shadowSide = src.shadowSide;
    dst.flatShading = src.flatShading;
    dst.vertexColors = src.vertexColors;
    dst.transparent = src.transparent;
    dst.opacity = src.opacity;
    dst.depthWrite = src.depthWrite;
    dst.depthTest = src.depthTest;
    dst.fog = src.fog;
    dst.alphaTest = src.alphaTest;
    dst.roughness = src.roughness;
    dst.metalness = src.metalness;
    dst.envMapIntensity = src.envMapIntensity;
  }

  function standardFrom(src, Mat) {
    var Standard = key(Mat, "MeshStandardMaterial");
    var out = new Standard();
    copyStandard(out, src);
    return out;
  }

  function paintMaterial(src, Mat) {
    var Physical = key(Mat, "MeshPhysicalMaterial");
    var out = new Physical();
    copyStandard(out, src);
    out.name = src.name;
    out.roughness = tune.paintRoughness;
    out.metalness = tune.paintMetalness;
    out.clearcoat = tune.paintClearcoat;
    out.clearcoatRoughness = tune.paintClearcoatRoughness;
    out.envMapIntensity = tune.paintEnv;
    out.needsUpdate = true;
    return out;
  }

  function glassMaterial(src, Mat) {
    var out = standardFrom(src, Mat);
    out.color.setHex(tune.glassColor);
    out.roughness = tune.glassRoughness;
    out.metalness = tune.glassMetalness;
    out.envMapIntensity = tune.glassEnv;
    out.needsUpdate = true;
    return out;
  }

  function chromeMaterial(src, Mat) {
    var out = standardFrom(src, Mat);
    out.roughness = tune.chromeRoughness;
    out.metalness = tune.chromeMetalness;
    out.envMapIntensity = tune.chromeEnv;
    out.needsUpdate = true;
    return out;
  }

  function rubberMaterial(src, Mat) {
    var out = standardFrom(src, Mat);
    out.roughness = tune.rubberRoughness;
    out.metalness = tune.rubberMetalness;
    out.envMapIntensity = tune.rubberEnv;
    out.needsUpdate = true;
    return out;
  }

  function trimMaterial(src, Mat) {
    var out = standardFrom(src, Mat);
    out.roughness = tune.trimRoughness;
    out.metalness = tune.trimMetalness;
    out.envMapIntensity = tune.trimEnv;
    out.needsUpdate = true;
    return out;
  }

  function lampMaterial(src, Mat) {
    var out = standardFrom(src, Mat);
    out.roughness = tune.lampRoughness;
    out.metalness = tune.lampMetalness;
    out.envMapIntensity = tune.lampEnv;
    out.needsUpdate = true;
    return out;
  }

  /**
   * Bundle hook: called once for every cloned car material. Returns the
   * upgraded material (or the same one when the layer is off or the name is
   * not one of the car parts).
   */
  function carMaterial(material, Mat) {
    if (!state.enabled || state.broken || !material || !material.name) return material;
    try {
      var out = material;
      switch (material.name) {
        case "Main":
          out = paintMaterial(material, Mat);
          break;
        case "AirIntake":
          out = glassMaterial(material, Mat);
          break;
        case "Rim":
          out = chromeMaterial(material, Mat);
          break;
        case "Tire":
          out = rubberMaterial(material, Mat);
          break;
        case "Metal":
          out = trimMaterial(material, Mat);
          break;
        case "BrakeLight":
          out = lampMaterial(material, Mat);
          break;
        default:
          return material;
      }
      state.carMaterials++;
      return out;
    } catch (err) {
      return material;
    }
  }

  // ------------------------------------------------------------------ scene

  var warned = false;

  /** Bundle hook: gives the scene the sky cubemap as its reflection map. */
  function scene(sceneObj, Mat) {
    if (!state.enabled || state.broken || !sceneObj || !Mat) return;
    try {
      state.Mat = Mat;
      if (state.environment && sceneObj.environment !== state.environment) {
        // A new scene (track change, editor): apply the same cubemap.
        sceneObj.environment = state.environment;
      }
      if (!state.environment && !sceneObj.environment) {
        sceneObj.environment = buildEnvironment(Mat);
      }
      if (sceneObj.environment === state.environment && "environmentIntensity" in sceneObj) {
        sceneObj.environmentIntensity = tune.environmentIntensity;
      }
    } catch (err) {
      if (!warned) {
        warned = true;
        try {
          if (global.console && global.console.warn) {
            global.console.warn("PolyTrackMaterials: reflections off -", err && err.message ? err.message : err);
          }
        } catch (ignore) {
          /* nothing to do */
        }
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

  global.PolyTrackMaterials = {
    scene: scene,
    track: track,
    registerTrack: registerTrack,
    partMaterial: partMaterial,
    carMaterial: carMaterial,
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
        environment: !!state.environment,
        cubeFace: CUBE_SIZE,
        asphaltTexture: state.asphalt ? ASPHALT_SIZE + "x" + ASPHALT_SIZE : null,
        carMaterials: state.carMaterials,
        trackMaterial: state.baseTrack ? "lambert-glossy" : "game",
        laneMaterial: !!state.laneTrack,
        laneParts: state.laneParts,
        environmentIntensity: tune.environmentIntensity,
      };
    },
  };
})(typeof window !== "undefined" ? window : globalThis);
