/* PolyTrack track dressing layer (stage 4): arcade scenery.
 *
 * One extra script that dresses each track from the track's own data:
 *   - coloured kerbs along the road edge, sponsor boards on the barrier top,
 *     tyre walls, marshal posts, grandstands and floodlights on the sides of
 *     the straights;
 *   - trees scattered over the terrain around the track and a distant city
 *     skyline ring on the horizon;
 *   - distance fog and a warm horizon haze band in the game's sky dome.
 *
 * It hangs on four hooks in main.bundle.js:
 *   - `PolyTrackScenery.init(three, renderer)` when the track models load
 *     (hands over the Three namespace);
 *   - `PolyTrackScenery.group(renderer, partData, templateMesh, parts)` each
 *     time the game builds one instanced part mesh (part type + colour): the
 *     part configuration, its template geometry and every placed part with its
 *     world matrix are handed over;
 *   - `PolyTrackScenery.clear(renderer)` when the track is cleared;
 *   - `PolyTrackScenery.render(renderer, scene, camera, three)` once per frame
 *     from the render wrapper: applies the fog tuning, builds the props after
 *     the track has settled and records the renderer's draw calls.
 *
 * Props are placed only where the track is: every prop is anchored to a road
 * part of the track (its world matrix, read from the template geometry).
 * Repeated props share one InstancedMesh per prop type, so the extra draw
 * calls are one per visible prop type, not one per prop. Props do not cast
 * shadows and add no physics: gameplay, the editor and multiplayer are not
 * touched.
 *
 * Quality: Settings -> Graphics -> Track dressing (High, Low, Off), saved in
 * localStorage as polyrace_dressing. Low keeps the large landmarks
 * (grandstands, floodlights, skyline, fog, sky haze) and skips every small prop
 * (kerbs, sponsor boards, tyre walls, marshal posts, trees). Off adds no props.
 * `?scenery=low` / `?scenery=off` selects a quality for one page load.
 * PolyTrackScenery.stats() reports counts and the renderer's draw calls;
 * PolyTrackScenery.config tunes the look live.
 *
 * With this script missing, off or broken every hook falls through and the
 * game runs exactly as before.
 */
(function (global) {
  "use strict";

  // Three.js class keys in this bundle (see materials.js for the same pattern).
  var THREE_KEYS = {
    InstancedMesh: "ZLX",
    Mesh: "eaF",
    MeshLambertMaterial: "G_z",
    BufferGeometry: "LoY",
    BufferAttribute: "THS",
    Matrix4: "kn4",
    Color: "Q1f",
    CanvasTexture: "gPd",
    Group: "YJl",
  };

  // GL constants.
  var GL_LINEAR = 1006;

  // Track part categories (module 8043 in the bundle).
  var CATEGORY = {
    Special: 0,
    Road: 1,
    RoadTurns: 2,
    RoadWide: 3,
    Plane: 4,
    Block: 5,
    WallTrack: 6,
    Pillar: 7,
    Sign: 8,
  };

  var STORAGE_KEY = "polyrace_dressing";

  // Look constants. Tweak live through PolyTrackScenery.config.
  var tune = {
    fogNear: 130, // distance fog start, world units
    fogFar: 1900, // distance fog end
    kerbSpacing: 5.2, // kerb block centres along a straight, from the middle
    boardChance: 0.78, // chance that a side of a straight gets a sponsor board
    tyreChance: 0.45, // chance that a straight side gets a tyre wall row
    marshalSpacing: 150, // minimum distance between marshal posts
    grandstandSpacing: 190, // minimum distance between grandstands
    floodlightSpacing: 70, // minimum distance between floodlights
    treeCount: 240, // maximum trees (High only)
    skylineCount: 84, // city towers on the horizon
    maxBoards: 160,
    maxKerbs: 420,
    maxTyres: 140,
    maxPosts: 24,
    maxGrandstands: 20,
    maxFloodlights: 36,
    standOffset: 7.2, // distance from the road edge to a grandstand front
    floodOffset: 3.2,
    postOffset: 3.8,
    tyreOffset: 0.95,
    kerbOffset: 0.34,
    boardOffset: 0.02,
    treeClearance: 15, // minimum distance from a tree to the track corridor
  };

  // ------------------------------------------------------------ pure helpers

  /** Deterministic 32-bit hash of a few integers, returns 0..2^32-1. */
  function hashInts(a, b, c, d) {
    var h = 0x9e3779b9 ^ Math.imul(a | 0, 0x85ebca6b);
    h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35) ^ Math.imul(b | 0, 0x27d4eb2d);
    h = Math.imul(h ^ (h >>> 15), 0x165667b1) ^ Math.imul(c | 0, 0x9e3779b1);
    h = Math.imul(h ^ (h >>> 12), 0x85ebca6b) ^ Math.imul(d | 0, 0x27d4eb2f);
    h ^= h >>> 16;
    return h >>> 0;
  }

  /** Small seeded random generator for repeatable scatter placement. */
  function makeRandom(seed) {
    var s = (seed >>> 0) || 1;
    return function () {
      s ^= s << 13;
      s ^= s >>> 17;
      s ^= s << 5;
      return (s >>> 0) / 4294967296;
    };
  }

  /** sRGB hex -> linear RGB triple (the game's vertex colours are linear). */
  function toLinear(c) {
    return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  }

  function lin(hex) {
    return [
      toLinear(((hex >> 16) & 255) / 255),
      toLinear(((hex >> 8) & 255) / 255),
      toLinear((hex & 255) / 255),
    ];
  }

  function clamp(v, lo, hi) {
    return v < lo ? lo : v > hi ? hi : v;
  }

  function normaliseQuality(value) {
    if (value === "high" || value === "low" || value === "off") return value;
    return null;
  }

  /**
   * True when a part template is a straight road piece that runs along its
   * local Z axis: symmetric across X, 20 to 22 units long, normal road width
   * (5..12 units half width), not a tall piece. Slopes, pillar straights,
   * start, finish and checkpoint pieces pass; turns, junctions, transitions
   * to the wide road and blocks do not.
   */
  function isStraightPiece(bounds) {
    if (!bounds) return false;
    var len = bounds.maxZ - bounds.minZ;
    var half = Math.max(Math.abs(bounds.minX), Math.abs(bounds.maxX));
    return (
      Math.abs(bounds.minX + bounds.maxX) < 1.2 &&
      len >= 19 &&
      len <= 22 &&
      half >= 5 &&
      half <= 12 &&
      bounds.maxY < 14
    );
  }

  /** True when a triangle points mostly upward (road top surface). */
  function isUpTriangle(ax, ay, az, bx, by, bz, cx, cy, cz) {
    var ux = bx - ax;
    var uy = by - ay;
    var uz = bz - az;
    var vx = cx - ax;
    var vy = cy - ay;
    var vz = cz - az;
    var nx = uy * vz - uz * vy;
    var ny = uz * vx - ux * vz;
    var nz = ux * vy - uy * vx;
    var len = Math.sqrt(nx * nx + ny * ny + nz * nz);
    if (!(len > 1e-6)) return false;
    return ny / len > 0.35;
  }

  /** Highest upward-facing triangle height at local (x, z), or null. */
  function surfaceAt(tris, x, z) {
    var best = -Infinity;
    for (var i = 0; i < tris.length; i += 9) {
      var ax = tris[i], ay = tris[i + 1], az = tris[i + 2];
      var bx = tris[i + 3], by = tris[i + 4], bz = tris[i + 5];
      var cx = tris[i + 6], cy = tris[i + 7], cz = tris[i + 8];
      var den = (bz - cz) * (ax - cx) + (cx - bx) * (az - cz);
      if (den > -1e-9 && den < 1e-9) continue;
      var wa = ((bz - cz) * (x - cx) + (cx - bx) * (z - cz)) / den;
      var wb = ((cz - az) * (x - cx) + (ax - cx) * (z - cz)) / den;
      var wc = 1 - wa - wb;
      if (wa < -1e-4 || wb < -1e-4 || wc < -1e-4) continue;
      var y = wa * ay + wb * by + wc * cy;
      if (y > best) best = y;
    }
    return best === -Infinity ? null : best;
  }

  // Exposed so the smoke tests can check the layer without a browser.
  global.__POLYTRACK_SCENERY__ = {
    tune: tune,
    CATEGORY: CATEGORY,
    THREE_KEYS: THREE_KEYS,
    hashInts: hashInts,
    makeRandom: makeRandom,
    lin: lin,
    isStraightPiece: isStraightPiece,
    isUpTriangle: isUpTriangle,
    surfaceAt: surfaceAt,
    normaliseQuality: normaliseQuality,
  };

  // ----------------------------------------------------------------- state

  var doc = global.document;

  var state = {
    quality: "high",
    urlOverride: null,
    enabled: true,
    broken: false,
    warned: false,
    three: null,
    env: null,
    scene: null,
    group: null,
    configs: new Map(), // config id -> { config, geometry, info, colours: Map(key -> parts) }
    dirty: true,
    due: 0,
    buildMs: 0,
    builds: 0,
    propStats: [],
    visibleDraws: 0,
    lastCalls: 0,
    lastTris: 0,
    terrain: false,
    trees: 0,
    markers: [], // small exclusion circles for the tree scatter: {x, z, r}
    road: null, // spatial grid of all road parts, for the off-track test (speedfx.js)
    roadParts: 0,
    lastError: null,
    peakCalls: 0,
    peakTris: 0,
    peakAt: 0,
  };

  var geomCache = typeof WeakMap === "function" ? new WeakMap() : null;
  var terrainCache = { geometry: null, data: null };
  var materials = null; // lazily built { prop, boards[], atlas } and reused

  // URL: ?scenery=low / ?scenery=off / ?scenery=high for this page load.
  try {
    var match = /[?&]scenery=([a-z0-9]+)/i.exec(global.location.search || "");
    if (match) state.urlOverride = normaliseQuality(match[1].toLowerCase());
  } catch (err) {
    /* no location (tests) */
  }

  // Saved choice (Settings -> Graphics -> Track dressing).
  try {
    var saved = global.localStorage && global.localStorage.getItem(STORAGE_KEY);
    var q = normaliseQuality(saved);
    if (q) state.quality = q;
  } catch (err) {
    /* storage may be blocked */
  }
  if (state.urlOverride) state.quality = state.urlOverride;
  state.enabled = state.quality !== "off";

  function now() {
    return global.performance && global.performance.now
      ? global.performance.now()
      : Date.now();
  }

  function warnOnce(message, err) {
    state.lastError = message + " " + (err && err.stack ? err.stack : err || "");
    if (state.warned) return;
    state.warned = true;
    try {
      if (global.console && global.console.warn) {
        global.console.warn(
          "PolyTrackScenery:",
          message,
          err && err.message ? err.message : err || ""
        );
      }
    } catch (ignore) {
      /* nothing to do */
    }
  }

  function key(Mat, name) {
    var k = THREE_KEYS[name];
    var value = Mat ? Mat[k] : null;
    if (typeof value !== "function") throw new Error("three export missing: " + name);
    return value;
  }

  // --------------------------------------------------------- geometry tools

  /** Tiny vertex-coloured triangle builder (position, normal, colour, uv). */
  function Builder(withColour, withUv) {
    this.pos = [];
    this.nrm = [];
    this.col = withColour === false ? null : [];
    this.uv = withUv ? [] : null;
    this.uvOf = null;
  }

  Builder.prototype.tri = function (a, b, c, colour) {
    var ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
    var vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
    var nx = uy * vz - uz * vy;
    var ny = uz * vx - ux * vz;
    var nz = ux * vy - uy * vx;
    var len = Math.sqrt(nx * nx + ny * ny + nz * nz);
    if (len > 1e-9) {
      nx /= len;
      ny /= len;
      nz /= len;
    } else {
      nx = 0;
      ny = 1;
      nz = 0;
    }
    this.pos.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]);
    this.nrm.push(nx, ny, nz, nx, ny, nz, nx, ny, nz);
    var col = colour || [1, 1, 1];
    if (this.col) {
      this.col.push(col[0], col[1], col[2], col[0], col[1], col[2], col[0], col[1], col[2]);
    }
    if (this.uv) {
      var ua = this.uvOf ? this.uvOf(a) : [0, 0];
      var ub = this.uvOf ? this.uvOf(b) : [0, 0];
      var uc = this.uvOf ? this.uvOf(c) : [0, 0];
      this.uv.push(ua[0], ua[1], ub[0], ub[1], uc[0], uc[1]);
    }
  };

  Builder.prototype.quad = function (a, b, c, d, colour) {
    this.tri(a, b, c, colour);
    this.tri(a, c, d, colour);
  };

  /** Axis-aligned box from lower corner and size, all six faces, outward. */
  Builder.prototype.box = function (x0, y0, z0, sx, sy, sz, colour) {
    var x1 = x0 + sx, y1 = y0 + sy, z1 = z0 + sz;
    var a = [x0, y0, z0], b = [x1, y0, z0], c = [x1, y1, z0], d = [x0, y1, z0];
    var e = [x0, y0, z1], f = [x1, y0, z1], g = [x1, y1, z1], h = [x0, y1, z1];
    this.quad(e, f, g, h, colour); // +Z
    this.quad(b, a, d, c, colour); // -Z
    this.quad(f, b, c, g, colour); // +X
    this.quad(a, e, h, d, colour); // -X
    this.quad(h, g, c, d, colour); // +Y
    this.quad(a, b, f, e, colour); // -Y
  };

  /** Four-sided pyramid: square base (radius r) at y0, apex at (0, y1, 0). */
  Builder.prototype.pyramid = function (y0, y1, r, colour) {
    var apex = [0, y1, 0];
    var east = [r, y0, 0], north = [0, y0, r], west = [-r, y0, 0], south = [0, y0, -r];
    this.tri(north, east, apex, colour);
    this.tri(west, north, apex, colour);
    this.tri(south, west, apex, colour);
    this.tri(east, south, apex, colour);
  };

  /** Low-poly upright prism (n sides) with a top cap. */
  Builder.prototype.prism = function (cx, y0, cz, r, h, n, colour) {
    var i, a0, a1, p0, p1, q0, q1;
    for (i = 0; i < n; i++) {
      a0 = (i / n) * Math.PI * 2;
      a1 = ((i + 1) / n) * Math.PI * 2;
      p0 = [cx + Math.cos(a0) * r, y0, cz + Math.sin(a0) * r];
      p1 = [cx + Math.cos(a1) * r, y0, cz + Math.sin(a1) * r];
      q0 = [p0[0], y0 + h, p0[2]];
      q1 = [p1[0], y0 + h, p1[2]];
      this.quad(p0, q0, q1, p1, colour);
    }
    for (i = 0; i < n; i++) {
      a0 = (i / n) * Math.PI * 2;
      a1 = ((i + 1) / n) * Math.PI * 2;
      this.tri(
        [cx, y0 + h, cz],
        [cx + Math.cos(a1) * r, y0 + h, cz + Math.sin(a1) * r],
        [cx + Math.cos(a0) * r, y0 + h, cz + Math.sin(a0) * r],
        colour
      );
    }
  };

  function toGeometry(Mat, builder) {
    var Buf = key(Mat, "BufferGeometry");
    var Attr = key(Mat, "BufferAttribute");
    var g = new Buf();
    g.setAttribute("position", new Attr(new Float32Array(builder.pos), 3));
    g.setAttribute("normal", new Attr(new Float32Array(builder.nrm), 3));
    if (builder.col) g.setAttribute("color", new Attr(new Float32Array(builder.col), 3));
    if (builder.uv) g.setAttribute("uv", new Attr(new Float32Array(builder.uv), 2));
    g.computeBoundingSphere();
    return g;
  }

  // ------------------------------------------------------------ prop models
  // Every model has its base at y = 0. "Facing" models look toward local +Z
  // (the road); "along" models run along local X and are symmetric in Z.

  function buildKerb(Mat) {
    var b = new Builder(true, false);
    var white = lin(0xffffff);
    b.box(-1.5, -0.06, -0.36, 3.0, 0.46, 0.72, white);
    b.box(-1.5, 0.4, -0.28, 3.0, 0.08, 0.56, white);
    return toGeometry(Mat, b);
  }

  function buildTyreStack(Mat) {
    var b = new Builder(true, false);
    var white = lin(0xffffff);
    b.prism(0, 0, 0, 0.62, 0.4, 8, white);
    b.prism(0, 0.42, 0, 0.58, 0.4, 8, white);
    b.prism(0, 0.84, 0, 0.54, 0.4, 8, white);
    return toGeometry(Mat, b);
  }

  function buildMarshalPost(Mat) {
    var b = new Builder(true, false);
    var concrete = lin(0x9a9da4);
    var white = lin(0xe8e8e8);
    var dark = lin(0x1d2a3a);
    var red = lin(0xd8281c);
    var orange = lin(0xf07a12);
    var grey = lin(0x50545c);
    b.box(-1.25, 0, -1.25, 2.5, 0.4, 2.5, concrete);
    b.box(-0.85, 0.4, -0.85, 1.7, 1.9, 1.7, white);
    b.box(-0.88, 1.15, -0.88, 1.76, 0.62, 1.76, dark);
    b.pyramid(2.3, 3.45, 1.35, red);
    b.box(0.95, 2.2, -0.04, 0.08, 2.7, 0.08, grey);
    b.box(1.03, 4.35, -0.03, 0.95, 0.55, 0.05, orange);
    return toGeometry(Mat, b);
  }

  function buildGrandstand(Mat) {
    var b = new Builder(true, false);
    var concrete = lin(0x8d9199);
    var seatA = lin(0x2050c0);
    var seatB = lin(0x18a0b0);
    var wall = lin(0x30343c);
    var roof = lin(0xdcdcdc);
    var red = lin(0xd8281c);
    var pillar = lin(0x40444c);
    // Base slab.
    b.box(-8.2, 0, -3.1, 16.4, 0.9, 6.2, concrete);
    // Five rising seat rows toward the back (-Z); the front is +Z.
    for (var i = 0; i < 5; i++) {
      var h = 0.55 * (i + 1) + 0.5;
      b.box(-8, 0.9, 2.35 - i * 1.08 - 1.05, 16, h, 1.05, i % 2 ? seatB : seatA);
    }
    b.box(-8.2, 0.9, -3.2, 16.4, 4.2, 0.5, wall);
    // Roof and its front fascia.
    b.box(-8.4, 5.55, -2.6, 16.8, 0.3, 6.4, roof);
    b.box(-8.4, 5.35, 3.5, 16.8, 0.5, 0.32, red);
    for (var p = 0; p < 4; p++) {
      b.box(-7.6 + p * 5.06, 0.9, 3.1, 0.36, 4.7, 0.36, pillar);
    }
    return toGeometry(Mat, b);
  }

  function buildFloodlight(Mat) {
    var b = new Builder(true, false);
    var grey = lin(0x9096a0);
    var dark = lin(0x2a2d34);
    var lamp = lin(0xfff2d0);
    b.box(-0.3, 0, -0.3, 0.6, 12.8, 0.6, grey);
    b.box(-0.5, 0, -0.5, 1.0, 0.45, 1.0, dark);
    b.box(-1.9, 12.4, 0.1, 3.8, 0.28, 0.32, dark);
    b.box(-1.75, 12.65, 0.3, 3.5, 1.55, 0.6, dark);
    b.box(-1.5, 12.85, 0.9, 3.0, 1.15, 0.1, lamp);
    return toGeometry(Mat, b);
  }

  function buildTree(Mat) {
    var b = new Builder(true, false);
    var trunk = lin(0x5a3a1e);
    var leafA = lin(0x1d6f30);
    var leafB = lin(0x26853a);
    var leafC = lin(0x2f9a44);
    b.box(-0.28, 0, -0.28, 0.56, 2.6, 0.56, trunk);
    b.pyramid(1.9, 5.4, 2.5, leafA);
    b.pyramid(3.4, 6.8, 2.0, leafB);
    b.pyramid(5.2, 8.2, 1.4, leafC);
    return toGeometry(Mat, b);
  }

  function buildTower(Mat) {
    var b = new Builder(true, false);
    var wall = lin(0x8f96a8);
    b.box(-0.5, 0, -0.5, 1, 1, 1, wall);
    return toGeometry(Mat, b);
  }

  var BOARD_WIDTH = 5.2;
  var BOARD_BOTTOM = 0.92;
  var BOARD_TOP = 2.12;

  /** Sponsor panel for design row d of the 128 x 160 atlas. */
  function buildBoard(Mat, d) {
    var b = new Builder(false, true);
    var hw = BOARD_WIDTH / 2;
    var z = 0.09;
    var vTop = 1 - (d * 32) / 160;
    var vBottom = 1 - (d * 32 + 32) / 160;
    b.uvOf = function (p) {
      var u = (p[0] + hw) / BOARD_WIDTH;
      var v = (p[1] - BOARD_BOTTOM) / (BOARD_TOP - BOARD_BOTTOM);
      return [clamp(u, 0.01, 0.99), vBottom + clamp(v, 0.08, 0.92) * (vTop - vBottom)];
    };
    // Front panel (+Z faces the road).
    b.quad(
      [-hw, BOARD_BOTTOM, z],
      [hw, BOARD_BOTTOM, z],
      [hw, BOARD_TOP, z],
      [-hw, BOARD_TOP, z],
      null
    );
    // Backing box mapped to the dark strip of the atlas.
    var u0 = 0.03, v0 = 0.04;
    b.uvOf = function () {
      return [u0, v0];
    };
    var x0 = -hw - 0.06, x1 = hw + 0.06, y0 = BOARD_BOTTOM - 0.06, y1 = BOARD_TOP + 0.06;
    var zb = -0.07, zf = z - 0.01;
    var A = [x0, y0, zf], B = [x1, y0, zf], C = [x1, y1, zf], D = [x0, y1, zf];
    var E = [x0, y0, zb], F = [x1, y0, zb], G = [x1, y1, zb], H = [x0, y1, zb];
    b.quad(E, F, G, H, null); // back
    b.quad(F, B, C, G, null); // right
    b.quad(A, E, H, D, null); // left
    b.quad(D, H, G, C, null); // top
    b.quad(E, A, B, F, null); // bottom
    return toGeometry(Mat, b);
  }

  // -------------------------------------------------- sponsor board texture

  var SPONSORS = [
    { bg: "#d92b1c", fg: "#ffffff", accent: "#fff2c8", text: "TURBO" },
    { bg: "#12306e", fg: "#ffd21a", accent: "#ffd21a", text: "APEX" },
    { bg: "#15171c", fg: "#22d4f0", accent: "#22d4f0", text: "NITRO" },
    { bg: "#0d5c3a", fg: "#ffffff", accent: "#a8f0c0", text: "PIT" },
  ];

  function buildAtlas(Mat) {
    var Canvas = key(Mat, "CanvasTexture");
    var canvas = doc.createElement("canvas");
    canvas.width = 128;
    canvas.height = 160;
    var ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("no 2d context for sponsor atlas");
    // Dark strip for the board backs (canvas bottom row: v 0..0.2).
    ctx.fillStyle = "#20242c";
    ctx.fillRect(0, 128, 128, 32);
    for (var i = 0; i < SPONSORS.length; i++) {
      var s = SPONSORS[i];
      var y = i * 32;
      ctx.fillStyle = s.bg;
      ctx.fillRect(0, y, 128, 32);
      ctx.fillStyle = s.accent;
      ctx.fillRect(0, y, 10, 32);
      ctx.fillRect(10, y + 27, 118, 5);
      ctx.fillStyle = s.fg;
      ctx.font = "bold 25px Arial, Helvetica, sans-serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(s.text, 68, y + 15);
    }
    var tex = new Canvas(canvas);
    tex.minFilter = GL_LINEAR;
    tex.magFilter = GL_LINEAR;
    tex.generateMipmaps = false;
    tex.needsUpdate = true;
    return tex;
  }

  function getMaterials(Mat) {
    if (materials) return materials;
    var Lambert = key(Mat, "MeshLambertMaterial");
    var tex = buildAtlas(Mat);
    var prop = new Lambert({ vertexColors: true });
    prop.name = "SceneryProp";
    var boards = [];
    for (var i = 0; i < SPONSORS.length; i++) {
      var m = new Lambert({ map: tex, side: 2 });
      m.name = "SceneryBoard" + i;
      boards.push(m);
    }
    materials = { prop: prop, boards: boards, atlas: tex };
    return materials;
  }

  // --------------------------------------------------------- part analysis

  function analyseGeometry(geometry) {
    if (!geometry || !geometry.attributes) return null;
    if (geomCache) {
      var cached = geomCache.get(geometry);
      if (cached) return cached;
    }
    var pos = geometry.attributes.position;
    if (!pos || !pos.array) return null;
    var arr = pos.array;
    var minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    var minZ = Infinity, maxZ = -Infinity;
    var i, x, y, z;
    for (i = 0; i < pos.count; i++) {
      x = arr[i * 3];
      y = arr[i * 3 + 1];
      z = arr[i * 3 + 2];
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
      if (z < minZ) minZ = z;
      if (z > maxZ) maxZ = z;
    }
    var index = geometry.index;
    var triCount = index ? index.count : pos.count;
    var tris = [];
    for (i = 0; i + 2 < triCount; i += 3) {
      var ia = index ? index.getX(i) : i;
      var ib = index ? index.getX(i + 1) : i + 1;
      var ic = index ? index.getX(i + 2) : i + 2;
      var ax = arr[ia * 3], ay = arr[ia * 3 + 1], az = arr[ia * 3 + 2];
      var bx = arr[ib * 3], by = arr[ib * 3 + 1], bz = arr[ib * 3 + 2];
      var cx = arr[ic * 3], cy = arr[ic * 3 + 1], cz = arr[ic * 3 + 2];
      if (isUpTriangle(ax, ay, az, bx, by, bz, cx, cy, cz)) {
        tris.push(ax, ay, az, bx, by, bz, cx, cy, cz);
      }
    }
    // Half width of the flat road top: the widest upward-facing triangle
    // vertex near road level. Kerbs and posts measure offsets from this edge,
    // so they sit on the asphalt and the barrier top whatever the piece width.
    var roadHalf = 0;
    for (i = 0; i < tris.length; i += 3) {
      if (tris[i + 1] < 1.2 && Math.abs(tris[i]) > roadHalf) roadHalf = Math.abs(tris[i]);
    }
    if (!(roadHalf > 2)) roadHalf = Math.max(Math.abs(minX), Math.abs(maxX)) - 1.2;
    var info = {
      bounds: { minX: minX, maxX: maxX, minY: minY, maxY: maxY, minZ: minZ, maxZ: maxZ },
      upTris: new Float32Array(tris),
      roadHalf: roadHalf,
      straight: isStraightPiece({ minX: minX, maxX: maxX, maxY: maxY, minZ: minZ, maxZ: maxZ }),
    };
    if (geomCache) geomCache.set(geometry, info);
    return info;
  }

  // -------------------------------------------------------------- placement

  // One placed prop before it becomes an instance: centre + three axes.
  function List() {
    this.items = [];
    this.count = 0;
  }

  /**
   * x,y,z: world position. X/Y/Z axes are given as 3 numbers each; the axes
   * already include any scale (trees, towers, kerbs).
   */
  List.prototype.add = function (x, y, z, Xx, Xy, Xz, Yx, Yy, Yz, Zx, Zy, Zz, colour) {
    if (this.items.length >= 4096) return;
    this.items.push({
      x: x, y: y, z: z,
      Xx: Xx, Xy: Xy, Xz: Xz,
      Yx: Yx, Yy: Yy, Yz: Yz,
      Zx: Zx, Zy: Zy, Zz: Zz,
      c: colour || null,
    });
    this.count++;
  };

  /** Prop whose local X runs along the track and local Z is the part's right. */
  function placeAlong(list, px, py, pz, fx, fz, colour) {
    list.add(px, py, pz, fx, 0, fz, 0, 1, 0, -fz, 0, fx, colour);
  }

  /**
   * Prop that faces the road from side s (+1 right, -1 left): local +Z points
   * at the road, local X runs along the track (right-handed).
   */
  function placeFacing(list, px, py, pz, rx, rz, s, colour) {
    var zx = -s * rx;
    var zz = -s * rz;
    // X = Y x Z with Y = (0, 1, 0): (zz, 0, -zx).
    list.add(px, py, pz, zz, 0, -zx, 0, 1, 0, zx, 0, zz, colour);
  }

  function distToSegment2(px, pz, ax, az, bx, bz) {
    var vx = bx - ax, vz = bz - az;
    var wx = px - ax, wz = pz - az;
    var len2 = vx * vx + vz * vz;
    var t = len2 > 1e-9 ? (wx * vx + wz * vz) / len2 : 0;
    t = clamp(t, 0, 1);
    var dx = px - (ax + vx * t), dz = pz - (az + vz * t);
    return dx * dx + dz * dz;
  }

  // ---------------------------------------------------------- terrain (hills)

  function findTerrain(scene) {
    var best = null;
    var bestExtent = 0;
    var children = scene.children || [];
    for (var i = 0; i < children.length; i++) {
      var c = children[i];
      if (!c || c.isInstancedMesh || c.instanceMatrix) continue;
      if (c.userData && c.userData.polyraceScenery) continue;
      var g = c.geometry;
      if (!g || !g.attributes || !g.attributes.position) continue;
      var m = c.material;
      if (!m || (m.type !== "MeshLambertMaterial" && !m.isMeshLambertMaterial)) continue;
      var pos = g.attributes.position;
      if (pos.count < 600 || pos.count > 8000) continue;
      var data;
      if (terrainCache.geometry === g && terrainCache.data) {
        data = terrainCache.data;
      } else {
        var arr = pos.array;
        var minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
        var minZ = Infinity, maxZ = -Infinity;
        for (var k = 0; k < pos.count; k++) {
          var x = arr[k * 3], y = arr[k * 3 + 1], z = arr[k * 3 + 2];
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
          if (z < minZ) minZ = z;
          if (z > maxZ) maxZ = z;
        }
        if (!(maxY - minY > 20) || !(maxX - minX > 500)) continue;
        var index = g.index;
        var count = index ? index.count : pos.count;
        var tris = new Float32Array(count * 3);
        for (var t = 0; t < count; t++) {
          var id = index ? index.getX(t) : t;
          tris[t * 3] = arr[id * 3];
          tris[t * 3 + 1] = arr[id * 3 + 1];
          tris[t * 3 + 2] = arr[id * 3 + 2];
        }
        data = {
          tris: tris,
          minX: minX + c.position.x, maxX: maxX + c.position.x,
          minY: minY + c.position.y, maxY: maxY + c.position.y,
          minZ: minZ + c.position.z, maxZ: maxZ + c.position.z,
          ox: c.position.x, oy: c.position.y, oz: c.position.z,
        };
        terrainCache.geometry = g;
        terrainCache.data = data;
      }
      var extent = data.maxX - data.minX;
      if (extent > bestExtent) {
        bestExtent = extent;
        best = data;
      }
    }
    return best;
  }

  /** Terrain height (world y) at world (x, z), or null when off the terrain. */
  function terrainAt(terrain, x, z) {
    if (!terrain) return null;
    if (x < terrain.minX - 1 || x > terrain.maxX + 1) return null;
    if (z < terrain.minZ - 1 || z > terrain.maxZ + 1) return null;
    var lx = x - terrain.ox;
    var lz = z - terrain.oz;
    var tris = terrain.tris;
    var best = -Infinity;
    for (var i = 0; i < tris.length; i += 9) {
      var ax = tris[i], ay = tris[i + 1], az = tris[i + 2];
      var bx = tris[i + 3], by = tris[i + 4], bz = tris[i + 5];
      var cx = tris[i + 6], cy = tris[i + 7], cz = tris[i + 8];
      var den = (bz - cz) * (ax - cx) + (cx - bx) * (az - cz);
      if (den > -1e-9 && den < 1e-9) continue;
      var wa = ((bz - cz) * (lx - cx) + (cx - bx) * (lz - cz)) / den;
      var wb = ((cz - az) * (lx - cx) + (ax - cx) * (lz - cz)) / den;
      var wc = 1 - wa - wb;
      if (wa < -1e-4 || wb < -1e-4 || wc < -1e-4) continue;
      var y = wa * ay + wb * by + wc * cy;
      if (y > best) best = y;
    }
    return best === -Infinity ? null : best + terrain.oy;
  }

  // ------------------------------------------------------ road index (on-road test)

  /**
   * Index every placed road part (start, road, turns, wide road) in a coarse
   * X/Z grid, so a point can be tested against the road surface in O(1). The
   * speed effects layer asks `onRoad(x, y, z)` to tell dust (off the track)
   * from road driving. This runs even when the dressing is Off, so the test
   * works for every quality.
   */
  function rebuildRoadIndex() {
    var CELL = 20;
    var cells = new Map();
    var count = 0;
    state.configs.forEach(function (entry) {
      var category = entry.config && entry.config.category;
      if (
        category !== CATEGORY.Special &&
        category !== CATEGORY.Road &&
        category !== CATEGORY.RoadTurns &&
        category !== CATEGORY.RoadWide
      ) {
        return;
      }
      var info = entry.info;
      if (!info || !info.upTris.length) return;
      var b = info.bounds;
      entry.colours.forEach(function (parts) {
        for (var i = 0; i < parts.length; i++) {
          var el = parts[i].matrix && parts[i].matrix.elements;
          if (!el) continue;
          // Only level (yaw-only) parts have a usable height test.
          if (Math.abs(el[1]) > 0.01 || Math.abs(el[9]) > 0.01) continue;
          var px = el[12], py = el[13], pz = el[14];
          var a = el[0], bz = el[2], c = el[8], d = el[10];
          var rec = { info: info, a: a, b: bz, c: c, d: d, px: px, py: py, pz: pz };
          var minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
          for (var ci = 0; ci < 4; ci++) {
            var lx = ci & 1 ? b.maxX : b.minX;
            var lz = ci & 2 ? b.maxZ : b.minZ;
            var wx = px + a * lx + c * lz;
            var wz = pz + bz * lx + d * lz;
            if (wx < minX) minX = wx;
            if (wx > maxX) maxX = wx;
            if (wz < minZ) minZ = wz;
            if (wz > maxZ) maxZ = wz;
          }
          var ix0 = Math.floor((minX - 1) / CELL);
          var ix1 = Math.floor((maxX + 1) / CELL);
          var iz0 = Math.floor((minZ - 1) / CELL);
          var iz1 = Math.floor((maxZ + 1) / CELL);
          for (var ix = ix0; ix <= ix1; ix++) {
            for (var iz = iz0; iz <= iz1; iz++) {
              var k = ix + "," + iz;
              var list = cells.get(k);
              if (!list) {
                list = [];
                cells.set(k, list);
              }
              list.push(rec);
            }
          }
          count++;
        }
      });
    });
    state.road = { cells: cells, cell: CELL, parts: count };
    state.roadParts = count;
  }

  /** True when a road surface is within tol of world (x, y, z). */
  function onRoad(x, y, z, tol) {
    var road = state.road;
    if (!road) return false;
    var t = tol === undefined ? 0.9 : tol;
    var list = road.cells.get(Math.floor(x / road.cell) + "," + Math.floor(z / road.cell));
    if (!list) return false;
    for (var i = 0; i < list.length; i++) {
      var p = list[i];
      var dx = x - p.px, dz = z - p.pz;
      // Inverse of the yaw-only part matrix: local X and Z in the part frame.
      var lx = p.a * dx + p.b * dz;
      var lz = p.c * dx + p.d * dz;
      var bd = p.info.bounds;
      if (lx < bd.minX - 0.25 || lx > bd.maxX + 0.25) continue;
      if (lz < bd.minZ - 0.25 || lz > bd.maxZ + 0.25) continue;
      var sy = surfaceAt(p.info.upTris, lx, lz);
      if (sy !== null && Math.abs(y - (p.py + sy)) <= t) return true;
    }
    return false;
  }

  /** Terrain height (world y) at (x, z); 0 (the ground plane) when no terrain. */
  function groundAt(x, z) {
    var terrain = terrainCache.data;
    if (!terrain) return 0;
    var h = terrainAt(terrain, x, z);
    return h === null || h === undefined ? 0 : h;
  }

  function hasRoadIndex() {
    return !!(state.road && state.road.parts > 0);
  }

  // ------------------------------------------------------------------ build

  function disposeGroup(scene, group) {
    if (!group) return;
    try {
      if (scene) scene.remove(group);
      var kids = group.children || [];
      for (var i = 0; i < kids.length; i++) {
        if (kids[i].geometry && kids[i].geometry.dispose) kids[i].geometry.dispose();
      }
    } catch (err) {
      /* best effort */
    }
  }

  function farFrom(list, x, z, minDist) {
    var min2 = minDist * minDist;
    for (var i = 0; i < list.items.length; i++) {
      var it = list.items[i];
      var dx = it.x - x, dz = it.z - z;
      if (dx * dx + dz * dz < min2) return false;
    }
    return true;
  }

  function nearestTrackDist2(x, z, segs, pts) {
    var best = Infinity;
    for (var i = 0; i < segs.length; i++) {
      var s = segs[i];
      var d = distToSegment2(x, z, s.ax, s.az, s.bx, s.bz);
      if (d < best) best = d;
    }
    for (var j = 0; j < pts.length; j++) {
      var dx = pts[j].x - x, dz = pts[j].z - z;
      var d2 = dx * dx + dz * dz;
      if (d2 < best) best = d2;
    }
    return best;
  }

  function build(Mat) {
    var started = now();
    var scene = state.scene;
    if (!scene || !Mat) return;
    rebuildRoadIndex();
    disposeGroup(scene, state.group);
    state.group = null;
    state.propStats = [];
    state.markers = [];
    state.trees = 0;

    // Prop lists.
    var kerbs = new List();
    var boards = [new List(), new List(), new List(), new List()];
    var boardCount = 0;
    var tyres = new List();
    var posts = new List();
    var stands = new List();
    var floods = new List();
    var trees = new List();
    var towers = new List();

    // Exclusion geometry for the tree scatter.
    var segA = []; // {ax, az, bx, bz}
    var points = []; // {x, z}
    var minTX = Infinity, maxTX = -Infinity, minTZ = Infinity, maxTZ = -Infinity;

    var redCol = new Mat.Q1f();
    redCol.setHex(0xe0281c);
    var whiteCol = new Mat.Q1f();
    whiteCol.setHex(0xe6e6e6);

    // --- Pass 1: every placed part, then the straights get dressed --------
    state.configs.forEach(function (entry) {
      var category = entry.config && entry.config.category;
      var isRoad =
        category === CATEGORY.Special ||
        category === CATEGORY.Road ||
        category === CATEGORY.RoadTurns ||
        category === CATEGORY.RoadWide;
      entry.colours.forEach(function (parts) {
        for (var i = 0; i < parts.length; i++) {
          var el = parts[i].matrix && parts[i].matrix.elements;
          if (!el) continue;
          var wx = el[12], wz = el[14];
          if (wx < minTX) minTX = wx;
          if (wx > maxTX) maxTX = wx;
          if (wz < minTZ) minTZ = wz;
          if (wz > maxTZ) maxTZ = wz;
          points.push({ x: wx, z: wz });
        }
      });
      if (!isRoad || !entry.info || !entry.info.straight) return;
      var info = entry.info;
      var W = Math.max(Math.abs(info.bounds.minX), Math.abs(info.bounds.maxX));

      entry.colours.forEach(function (parts) {
        for (var i = 0; i < parts.length; i++) {
          dressStraight(parts[i], entry.config, info, W);
        }
      });
    });

    function dressStraight(part, config, info, W) {
      var el = part.matrix && part.matrix.elements;
      if (!el) return;
      var px = el[12], py = el[13], pz = el[14];
      // Horizontal axes of the part (the game only yaws track parts).
      var rx = el[0], rz = el[2];
      var fx = el[8], fz = el[10];
      var rl = Math.sqrt(rx * rx + rz * rz) || 1;
      var fl = Math.sqrt(fx * fx + fz * fz) || 1;
      rx /= rl; rz /= rl; fx /= fl; fz /= fl;
      var gx = Math.round(el[12]), gy = Math.round(el[13]), gz = Math.round(el[14]);
      var isSpecial = config.category === CATEGORY.Special;
      var R = info.roadHalf;

      // World x/z of a local (across, along) offset from the part centre.
      function world(lx, lz) {
        return [px + rx * lx + fx * lz, pz + rz * lx + fz * lz];
      }
      // Road height at local (across, along); null when there is no road top.
      function height(lx, lz) {
        return surfaceAt(info.upTris, lx, lz);
      }
      var s0 = world(0, -9.5), s1 = world(0, 9.5);
      segA.push({ ax: s0[0], az: s0[1], bx: s1[0], bz: s1[1] });

      for (var side = 0; side < 2; side++) {
        var s = side === 0 ? 1 : -1;
        var h = hashInts(gx, gy, gz, s + 11);

        // Kerbs: two blocks per side on the road edge, alternating red and
        // white. Each block is 3.0 long and 0.72 wide, against the barrier.
        for (var k = 0; k < 2; k++) {
          if (kerbs.items.length >= tune.maxKerbs) break;
          var kz = (k === 0 ? -1 : 1) * tune.kerbSpacing;
          var kx = s * (R - 0.4);
          var kh = height(kx, kz);
          if (kh === null) continue;
          var kw = world(s * (R - tune.kerbOffset - 0.36), kz);
          var kc = ((gx + gy + gz + side + k) & 1) === 0 ? redCol : whiteCol;
          placeAlong(kerbs, kw[0], py + kh + 0.01, kw[1], fx, fz, kc);
        }

        // Sponsor boards resting on the barrier top.
        if (boardCount < tune.maxBoards && (h % 100) / 100 < tune.boardChance) {
          var bz = ((h >> 5) & 1 ? 1 : -1) * 2.6;
          var bx = s * (W - 0.45);
          var bh = height(bx, bz);
          if (bh === null) bh = height(s * (R - 0.4), bz);
          if (bh !== null && bh < 12) {
            var bw = world(bx, bz);
            var design = (h >>> 9) % 4;
            placeFacing(boards[design], bw[0], py + bh + 0.01, bw[1], rx, rz, s, null);
            boardCount++;
          }
        }

        // Tyre walls: a short row of stacks on the road edge at one end of the
        // piece; start, finish and checkpoint pieces get rows at both ends.
        if (isSpecial || (h % 100) / 100 < tune.tyreChance) {
          var count = isSpecial ? 4 : 3;
          var tz0 = (h & 1 ? 1 : -1) * 6.4;
          for (var t = 0; t < count; t++) {
            if (tyres.items.length >= tune.maxTyres) break;
            var tz = isSpecial
              ? t < 2
                ? -6.6 - t * 1.24
                : 6.6 + (t - 2) * 1.24
              : tz0 - t * 1.24 * (tz0 > 0 ? 1 : -1);
            var th = height(s * (R - 0.7), tz);
            if (th === null) continue;
            var tw = world(s * (R - tune.tyreOffset), tz);
            var tc = (gx + gy + gz + side + t) & 1 ? redCol : whiteCol;
            placeAlong(tyres, tw[0], py + th + 0.02, tw[1], fx, fz, tc);
          }
        }

        // Marshal post: sparse, at least ~150 units apart.
        if (posts.items.length < tune.maxPosts && h % 5 === 0) {
          var mh = height(s * (R - 0.8), 0);
          if (mh !== null && mh < 12) {
            var mw = world(s * (W + tune.postOffset), 0);
            if (farFrom(posts, mw[0], mw[1], tune.marshalSpacing)) {
              placeAlong(posts, mw[0], py + mh - 0.45, mw[1], fx, fz, null);
              state.markers.push({ x: mw[0], z: mw[1], r: 4 });
            }
          }
        }

        // Grandstand: sparse, at least ~190 units apart.
        if (stands.items.length < tune.maxGrandstands && h % 7 === 3) {
          var gh = height(s * (R - 0.8), 0);
          if (gh !== null && gh < 12) {
            var gw = world(s * (W + tune.standOffset), 0);
            if (farFrom(stands, gw[0], gw[1], tune.grandstandSpacing)) {
              placeFacing(stands, gw[0], py + gh - 1.5, gw[1], rx, rz, s, null);
              state.markers.push({ x: gw[0], z: gw[1], r: 14 });
            }
          }
        }

        // Floodlight: at least ~70 units apart.
        if (floods.items.length < tune.maxFloodlights && h % 4 === 1) {
          var fh = height(s * (R - 0.8), 0);
          if (fh !== null && fh < 12) {
            var fw = world(s * (W + tune.floodOffset), 0);
            if (farFrom(floods, fw[0], fw[1], tune.floodlightSpacing)) {
              placeFacing(floods, fw[0], py + fh - 0.4, fw[1], rx, rz, s, null);
              state.markers.push({ x: fw[0], z: fw[1], r: 3 });
            }
          }
        }
      }
    }

    // --- Pass 2: terrain, skyline and trees -------------------------------
    var terrain = null;
    try {
      terrain = findTerrain(scene);
    } catch (err) {
      terrain = null;
    }
    state.terrain = !!terrain;

    var centreX = 0, centreZ = 0, spanRadius = 500;
    if (terrain) {
      centreX = (terrain.minX + terrain.maxX) / 2;
      centreZ = (terrain.minZ + terrain.maxZ) / 2;
      spanRadius = Math.min(terrain.maxX - terrain.minX, terrain.maxZ - terrain.minZ) / 2;
    } else if (minTX < maxTX) {
      centreX = (minTX + maxTX) / 2;
      centreZ = (minTZ + maxTZ) / 2;
      spanRadius = Math.max(maxTX - minTX, maxTZ - minTZ) / 2 + 420;
    }

    var seed = hashInts(
      Math.round(centreX * 10),
      Math.round(centreZ * 10),
      state.configs.size,
      Math.round(spanRadius)
    );

    // Skyline ring: towers inside the hill ring so their tops rise above the
    // hills; the distance fog turns them into hazy silhouettes.
    if (tune.skylineCount > 0) {
      var rng = makeRandom(seed ^ 0x51ed270b);
      var tints = [
        new Mat.Q1f(0.72, 0.76, 0.84),
        new Mat.Q1f(0.62, 0.68, 0.8),
        new Mat.Q1f(0.8, 0.76, 0.7),
        new Mat.Q1f(0.66, 0.7, 0.76),
      ];
      var n = tune.skylineCount;
      var day = [0.35, 2.4, 4.4]; // three "downtown" angles (radians)
      for (var i = 0; i < n; i++) {
        var ang = (i / n) * Math.PI * 2 + (rng() - 0.5) * 0.05;
        var r = spanRadius * (0.8 + rng() * 0.17);
        var tx = centreX + Math.cos(ang) * r;
        var tz = centreZ + Math.sin(ang) * r;
        var ty = terrain ? terrainAt(terrain, tx, tz) : null;
        if (ty === null || ty === undefined) ty = 0;
        ty -= 2;
        var boost = 0;
        for (var d = 0; d < day.length; d++) {
          var da = Math.atan2(Math.sin(ang - day[d]), Math.cos(ang - day[d]));
          if (Math.abs(da) < 0.32) boost = Math.max(boost, 1 - Math.abs(da) / 0.32);
        }
        var height = 52 + rng() * rng() * 95 + boost * 70;
        var width = 14 + rng() * 16;
        var depth = 14 + rng() * 14;
        var tint = tints[(rng() * tints.length) | 0];
        var shade = 0.55 + rng() * 0.45;
        var col = new Mat.Q1f(tint.r * shade, tint.g * shade, tint.b * shade);
        var yaw = ((rng() * 4) | 0) * (Math.PI / 2) + (rng() < 0.3 ? 0.4 : 0);
        var ca = Math.cos(yaw), sa = Math.sin(yaw);
        towers.add(
          tx, ty, tz,
          ca * width, 0, -sa * width,
          0, height, 0,
          sa * depth, 0, ca * depth,
          col
        );
      }
    }

    // Trees on the ground or the hills, clear of the track.
    if (tune.treeCount > 0 && minTX < maxTX) {
      var trng = makeRandom(seed ^ 0x2f6e2b1);
      var margin = 120;
      var step = 13;
      var x0 = Math.floor((minTX - margin) / step) * step;
      var z0 = Math.floor((minTZ - margin) / step) * step;
      var candidates = [];
      for (var cz2 = z0; cz2 <= maxTZ + margin; cz2 += step) {
        for (var cx2 = x0; cx2 <= maxTX + margin; cx2 += step) {
          candidates.push({
            x: cx2 + (trng() - 0.5) * step * 0.9,
            z: cz2 + (trng() - 0.5) * step * 0.9,
            roll: trng(),
            size: trng(),
            rot: trng(),
            tint: trng(),
          });
        }
      }
      var clear2 = tune.treeClearance * tune.treeClearance;
      for (var c = 0; c < candidates.length && trees.items.length < tune.treeCount; c++) {
        var cand = candidates[c];
        var blocked = false;
        for (var s2 = 0; s2 < segA.length; s2++) {
          var sg = segA[s2];
          if (distToSegment2(cand.x, cand.z, sg.ax, sg.az, sg.bx, sg.bz) < clear2) {
            blocked = true;
            break;
          }
        }
        if (blocked) continue;
        for (var p2 = 0; p2 < points.length; p2++) {
          var dx = points[p2].x - cand.x, dz = points[p2].z - cand.z;
          if (dx * dx + dz * dz < clear2) {
            blocked = true;
            break;
          }
        }
        if (blocked) continue;
        for (var mk = 0; mk < state.markers.length; mk++) {
          var m2 = state.markers[mk];
          var mdx = m2.x - cand.x, mdz = m2.z - cand.z;
          var rr = m2.r + 4;
          if (mdx * mdx + mdz * mdz < rr * rr) {
            blocked = true;
            break;
          }
        }
        if (blocked) continue;
        var near = nearestTrackDist2(cand.x, cand.z, segA, points);
        var chance = near < 60 * 60 ? 0.75 : near < 120 * 120 ? 0.45 : 0.22;
        if (cand.roll > chance) continue;
        var y = terrain ? terrainAt(terrain, cand.x, cand.z) : null;
        if (y === null || y === undefined) y = 0;
        if (y > 75) continue; // keep the highest hill tops bare
        var scale = 0.75 + cand.size * 0.8;
        var ca2 = Math.cos(cand.rot * Math.PI * 2), sa2 = Math.sin(cand.rot * Math.PI * 2);
        var bright = 0.78 + cand.tint * 0.3;
        var tintG = new Mat.Q1f(
          bright * (0.92 + cand.tint * 0.1),
          bright,
          bright * (0.85 + cand.size * 0.12)
        );
        trees.add(
          cand.x, y - 0.25, cand.z,
          ca2 * scale, 0, -sa2 * scale,
          0, scale * (0.9 + cand.size * 0.35), 0,
          sa2 * scale, 0, ca2 * scale,
          tintG
        );
      }
    }
    state.trees = trees.items.length;

    // --- Pass 3: build the instanced meshes -------------------------------
    var mats = getMaterials(Mat);
    var group = new Mat.YJl();
    group.name = "PolyTrackScenery";
    group.userData.polyraceScenery = true;

    function addMesh(name, geometry, material, list, small) {
      if (!list.items.length) {
        if (geometry.dispose) geometry.dispose();
        return;
      }
      var mesh = new Mat.ZLX(geometry, material, list.items.length);
      mesh.name = "scenery-" + name;
      mesh.matrixAutoUpdate = false;
      mesh.castShadow = false;
      mesh.receiveShadow = false;
      mesh.frustumCulled = true;
      var m4 = new Mat.kn4();
      var col = new Mat.Q1f();
      for (var i = 0; i < list.items.length; i++) {
        var it = list.items[i];
        m4.set(
          it.Xx, it.Yx, it.Zx, it.x,
          it.Xy, it.Yy, it.Zy, it.y,
          it.Xz, it.Yz, it.Zz, it.z,
          0, 0, 0, 1
        );
        mesh.setMatrixAt(i, m4);
        if (it.c) {
          col.r = it.c.r;
          col.g = it.c.g;
          col.b = it.c.b;
          mesh.setColorAt(i, col);
        }
      }
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
      if (typeof mesh.computeBoundingSphere === "function") mesh.computeBoundingSphere();
      mesh.userData.polyraceScenery = true;
      mesh.userData.scenerySmall = !!small;
      group.add(mesh);
      var vertexCount = geometry.attributes.position
        ? geometry.attributes.position.count
        : 0;
      state.propStats.push({
        type: name,
        instances: list.items.length,
        small: !!small,
        triangles: (vertexCount / 3) * list.items.length,
      });
    }

    addMesh("kerbs", buildKerb(Mat), mats.prop, kerbs, true);
    for (var bd = 0; bd < boards.length; bd++) {
      addMesh("boards" + bd, buildBoard(Mat, bd), mats.boards[bd], boards[bd], true);
    }
    addMesh("tyres", buildTyreStack(Mat), mats.prop, tyres, true);
    addMesh("marshal", buildMarshalPost(Mat), mats.prop, posts, true);
    addMesh("trees", buildTree(Mat), mats.prop, trees, true);
    addMesh("grandstands", buildGrandstand(Mat), mats.prop, stands, false);
    addMesh("floodlights", buildFloodlight(Mat), mats.prop, floods, false);
    addMesh("skyline", buildTower(Mat), mats.prop, towers, false);

    scene.add(group);
    state.group = group;
    state.buildMs = Math.round((now() - started) * 10) / 10;
    state.builds += 1;
    state.dirty = false;
    applyQuality();
  }

  // ------------------------------------------------------------- quality

  function applyQuality() {
    var q = state.enabled ? state.quality : "off";
    var group = state.group;
    var visible = 0;
    if (group && group.children) {
      for (var i = 0; i < group.children.length; i++) {
        var mesh = group.children[i];
        var small = !!mesh.userData.scenerySmall;
        var show = q === "high" || (q === "low" && !small);
        mesh.visible = show;
        if (show) visible++;
      }
      group.visible = q !== "off";
    }
    state.visibleDraws = visible;
  }

  function setQuality(value) {
    var q = normaliseQuality(value);
    if (!q) return state.quality;
    state.quality = q;
    state.enabled = q !== "off";
    if (state.enabled && state.configs.size && !state.group) {
      state.dirty = true;
      state.due = 0;
    }
    applyQuality();
    try {
      if (!state.urlOverride) global.localStorage.setItem(STORAGE_KEY, q);
    } catch (err) {
      /* storage may be blocked */
    }
    if (typeof refreshSettingsRow === "function") refreshSettingsRow();
    return state.quality;
  }

  // ------------------------------------------------------------ bundle hooks

  /** Bundle hook: Three namespace and renderer wrapper once the track loads. */
  function init(Mat, env) {
    if (Mat) state.three = Mat;
    if (env) state.env = env;
  }

  /** Bundle hook: one part type + colour mesh is being built. */
  function group(env, partData, templateMesh, parts) {
    if (state.broken) return;
    try {
      if (!partData || !partData.configuration || !templateMesh || !templateMesh.geometry || !parts) return;
      if (!env || !env.scene) return;
      state.env = env;
      state.scene = env.scene;
      var config = partData.configuration;
      var geometry = templateMesh.geometry;
      var id = config.id;
      var entry = state.configs.get(id);
      if (!entry || entry.geometry !== geometry) {
        entry = {
          config: config,
          geometry: geometry,
          info: analyseGeometry(geometry),
          colours: new Map(),
        };
        state.configs.set(id, entry);
      }
      var colourKey = parts.length && parts[0].color != null ? String(parts[0].color) : "";
      entry.colours.set(colourKey, parts);
      state.dirty = true;
      state.due = now() + 140;
    } catch (err) {
      warnOnce("could not read a track part -", err);
    }
  }

  /** Bundle hook: the track was cleared. */
  function clear(env) {
    try {
      var scene = env && env.scene ? env.scene : state.scene;
      disposeGroup(scene, state.group);
      state.group = null;
      state.configs = new Map();
      state.propStats = [];
      state.markers = [];
      state.road = null;
      state.roadParts = 0;
      state.dirty = false;
      state.visibleDraws = 0;
      state.trees = 0;
    } catch (err) {
      warnOnce("could not clear scenery -", err);
    }
  }

  /** Bundle hook: once per frame, before the scene is rendered. */
  function render(renderer, sceneObj, camera, Mat) {
    try {
      if (!sceneObj || !state.env) return;
      if (sceneObj !== state.env.scene) return; // menus and other preview scenes
      if (Mat) state.three = Mat;
      // Count the draw calls of the track world. Reading renderer.info right
      // after renderer.render gives that frame's calls (the renderer resets
      // the counters at the start of the next render). The track world is
      // rendered by its own renderer; menus and previews have their own.
      if (renderer && !renderer.__polyraceSceneryCounted && typeof renderer.render === "function") {
        renderer.__polyraceSceneryCounted = true;
        var originalRender = renderer.render;
        renderer.render = function (sc, cam) {
          var out = originalRender.call(this, sc, cam);
          try {
            if (sc && state.env && sc === state.env.scene && this.info && this.info.render) {
              var calls = this.info.render.calls || 0;
              var tris = this.info.render.triangles || 0;
              var stamp = now();
              state.lastCalls = calls;
              state.lastTris = tris;
              // Rolling peak over the last ~1.2 s: the busiest frame of the
              // track world, so a small helper render cannot hide it.
              if (stamp - state.peakAt > 1200 || calls > state.peakCalls) {
                state.peakCalls = calls;
                state.peakTris = tris;
                if (stamp - state.peakAt > 1200) state.peakAt = stamp;
              }
            }
          } catch (ignore) {
            /* counting must never break a frame */
          }
          return out;
        };
      }
      if (sceneObj.fog && sceneObj.fog.isFog) {
        sceneObj.fog.near = tune.fogNear;
        sceneObj.fog.far = tune.fogFar;
      }
      if (state.dirty && now() >= state.due) {
        if (state.enabled) {
          build(Mat || state.three);
        } else {
          // Dressing is off, but the on-road test stays current for speedfx.
          rebuildRoadIndex();
          state.dirty = false;
        }
      }
    } catch (err) {
      state.broken = true;
      warnOnce("dressing off -", err);
      try {
        disposeGroup(state.scene, state.group);
      } catch (ignore) {
        /* nothing to do */
      }
      state.group = null;
      state.dirty = false;
    }
  }

  function enable() {
    state.enabled = true;
    state.broken = false;
    if (state.quality === "off") state.quality = "high";
    if (state.configs.size && !state.group) {
      state.dirty = true;
      state.due = 0;
    }
    applyQuality();
    return state.enabled;
  }

  function disable() {
    state.enabled = false;
    applyQuality();
    return state.enabled;
  }

  // ------------------------------------------------- Settings -> Graphics row

  var settingsRoot = null;
  var settingsRow = null;
  var pendingQuality = null;
  var scanQueued = false;
  var QUALITY_LABELS = [
    ["high", "High"],
    ["low", "Low"],
    ["off", "Off"],
  ];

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
    row.className = "setting polyrace-dressing-setting";
    row.setAttribute("data-polyrace-dressing", "1");
    var label = doc.createElement("p");
    label.textContent = "Track dressing";
    label.title = "Trackside props: High (all), Low (skips small props), Off";
    row.appendChild(label);
    var wrapper = doc.createElement("div");
    wrapper.className = "button-wrapper";
    for (var i = 0; i < QUALITY_LABELS.length; i++) {
      var button = doc.createElement("button");
      button.type = "button";
      button.className = "button";
      button.textContent = QUALITY_LABELS[i][1];
      button.setAttribute("data-polyrace-quality", QUALITY_LABELS[i][0]);
      button.addEventListener("click", onQualityClick);
      wrapper.appendChild(button);
    }
    row.appendChild(wrapper);
    return row;
  }

  function onQualityClick(event) {
    var button = event.currentTarget || event.target;
    var value = button && button.getAttribute ? button.getAttribute("data-polyrace-quality") : null;
    if (normaliseQuality(value)) {
      pendingQuality = value;
      paintSettingsRow();
    }
    if (event.preventDefault) event.preventDefault();
  }

  function paintSettingsRow() {
    if (!settingsRow) return;
    var shown = pendingQuality != null ? pendingQuality : state.quality;
    var buttons = settingsRow.querySelectorAll("button");
    for (var i = 0; i < buttons.length; i++) {
      var q = buttons[i].getAttribute("data-polyrace-quality");
      buttons[i].className = q === shown ? "button selected" : "button";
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
      if (pendingQuality && pendingQuality !== state.quality) setQuality(pendingQuality);
      pendingQuality = state.quality;
      paintSettingsRow();
    } else if (node.classList.contains("reset")) {
      pendingQuality = "high";
      paintSettingsRow();
    } else if (node.classList.contains("cancel")) {
      pendingQuality = state.quality;
      paintSettingsRow();
    }
  }

  function scanSettings() {
    var root = doc.querySelector ? doc.querySelector(".settings-menu-ui") : null;
    if (root !== settingsRoot) {
      settingsRoot = root;
      settingsRow = null;
      pendingQuality = root ? state.quality : null;
      if (root) root.addEventListener("click", onSettingsClick, true);
    }
    if (!settingsRoot) return;
    var container = settingsRoot.querySelector(".container");
    if (!container) return;
    if (settingsRow && settingsRow.parentNode === container) {
      paintSettingsRow();
      return;
    }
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

  global.PolyTrackScenery = {
    init: init,
    group: group,
    clear: clear,
    render: render,
    setQuality: setQuality,
    enable: enable,
    disable: disable,
    onRoad: onRoad,
    groundAt: groundAt,
    hasRoadIndex: hasRoadIndex,
    config: tune,
    get quality() {
      return state.quality;
    },
    get enabled() {
      return state.enabled;
    },
    get broken() {
      return state.broken;
    },
    stats: function () {
      var instances = 0;
      for (var i = 0; i < state.propStats.length; i++) instances += state.propStats[i].instances;
      var visible = 0;
      var smallVisible = 0;
      var visibleTris = 0;
      if (state.group && state.group.visible) {
        for (var m = 0; m < state.group.children.length; m++) {
          var mesh = state.group.children[m];
          if (mesh.visible) {
            visible++;
            if (mesh.userData.scenerySmall) smallVisible++;
            if (mesh.count && mesh.geometry && mesh.geometry.attributes.position) {
              visibleTris += (mesh.geometry.attributes.position.count / 3) * mesh.count;
            }
          }
        }
      }
      return {
        quality: state.quality,
        enabled: state.enabled,
        broken: state.broken,
        configs: state.configs.size,
        instances: instances,
        propTypes: state.propStats.length,
        visibleDraws: visible,
        smallDraws: smallVisible,
        visibleTriangles: Math.round(visibleTris),
        lastCalls: state.lastCalls,
        lastTriangles: state.lastTris,
        peakCalls: state.peakCalls,
        peakTriangles: state.peakTris,
        terrain: state.terrain,
        trees: state.trees,
        roadParts: state.roadParts,
        hasRoadIndex: hasRoadIndex(),
        lastError: state.lastError || null,
        buildMs: state.buildMs,
        builds: state.builds,
        fog:
          state.scene && state.scene.fog
            ? { near: state.scene.fog.near, far: state.scene.fog.far }
            : null,
        props: state.propStats.map(function (p) {
          return { type: p.type, instances: p.instances, small: p.small };
        }),
      };
    },
  };

  if (doc) {
    try {
      watchSettingsScreen();
    } catch (err) {
      /* the settings row is optional */
    }
  }
})(typeof window !== "undefined" ? window : globalThis);
