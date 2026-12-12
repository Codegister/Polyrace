#!/usr/bin/env node
/*
 * Builds models/car-models.glb: four cosmetic car models for the garage.
 *
 * The models replace only the visual Body mesh. They use the standard car's
 * four body materials (Main, AirIntake, Metal, BrakeLight), its origin and
 * orientation (+z forward, y up), and its footprint: every vertex stays inside
 * the standard body's axis-aligned bounds, so no model can reach further than
 * the car that the collision shape and physics were built for.
 *
 * Run: node scripts/build-car-models.js
 */
const fs = require("fs");
const path = require("path");

const OUT = path.join(__dirname, "..", "models", "car-models.glb");

/* Standard car measurements, read from models/car.glb. */
const CAR = {
  x: 0.7013,
  yMin: -0.3444,
  yMax: 0.3802,
  zMin: -1.945,
  zMax: 1.6544,
};
const WHEEL = {
  frontZ: 1.3478,
  rearZ: -1.52686,
  frontX: 0.627909,
  rearX: 0.720832,
  radius: 0.330658,
  halfWidth: 0.171952,
};

/* Same material list and values as the standard car's body. */
const MATERIALS = [
  { name: "Main", base: [1, 1, 1, 1], rough: 0.4, metal: 0 },
  { name: "AirIntake", base: [0, 0, 0, 1], rough: 0.4, metal: 0 },
  { name: "Metal", base: [0.07658005, 0.07658005, 0.07658005, 1], rough: 0.4, metal: 0 },
  { name: "BrakeLight", base: [0.1, 0, 0, 1], rough: 0.4, metal: 0 },
];
const M = { Main: 0, AirIntake: 1, Metal: 2, BrakeLight: 3 };

/* ---------------------------------------------------------------- UV sets */
/*
 * The car texture is a 2048 px canvas with flipY = false, so UV v maps
 * directly to the canvas row. The livery is painted in these regions:
 *   left door strip   u 54..314    v 0..1904   (text rotated a quarter turn)
 *   right door strip  u 1004..1264 v 0..1904
 *   bonnet            u 512..822   v 1270..1640
 *   roof              u 1536..1800 v 390..635
 * Side and top panels sample inside those rectangles, so numbers, names and
 * the paint pattern keep working on every model.
 */
const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);

function sideUV(side, y, y0, y1, z) {
  const h = clamp01((y - y0) / Math.max(0.001, y1 - y0));
  const t = clamp01((z - CAR.zMin) / (CAR.zMax - CAR.zMin));
  return side < 0
    ? [0.10 + 0.40 * h, 0.04 + 0.88 * t]
    : [0.50 - 0.40 * h, 0.92 - 0.88 * t];
}

function topUV(x, z) {
  return [0.12 + 0.40 * clamp01((x + 0.7) / 1.4), 0.60 + 0.22 * clamp01((1.1 - z) / 2.0)];
}

function roofUV(x, z) {
  return [0.760 + 0.11 * clamp01((x + 0.6) / 1.2), 0.20 + 0.10 * clamp01((0.6 - z) / 1.3)];
}

function frontUV(x, y) {
  return [0.12 + 0.40 * clamp01((x + 0.7) / 1.4), 0.60 + 0.22 * clamp01((y + 0.34) / 0.72)];
}

function rearUV(x, y) {
  return [0.12 + 0.40 * clamp01((x + 0.7) / 1.4), 0.04 + 0.22 * clamp01((y + 0.34) / 0.72)];
}

/* --------------------------------------------------------------- geometry */

function sub(a, b) { return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]; }
function cross(a, b) {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}
function unit(a) {
  const l = Math.hypot(a[0], a[1], a[2]) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
}

class Builder {
  constructor() {
    this.parts = MATERIALS.map(() => ({ pos: [], nor: [], uv: [], idx: [] }));
  }

  tri(mat, a, b, c, ua, ub, uc) {
    const p = this.parts[mat];
    const n = unit(cross(sub(b, a), sub(c, a)));
    const base = p.pos.length / 3;
    for (const [pt, uv] of [[a, ua], [b, ub], [c, uc]]) {
      p.pos.push(pt[0], pt[1], pt[2]);
      p.nor.push(n[0], n[1], n[2]);
      p.uv.push(uv[0], uv[1]);
    }
    p.idx.push(base, base + 1, base + 2);
  }

  quad(mat, a, b, c, d, ua, ub, uc, ud) {
    this.tri(mat, a, b, c, ua, ub, uc);
    this.tri(mat, a, c, d, ua, uc, ud);
  }

  /** Six-sided box. uv may be a single UV or a function (x, y, z) => UV. */
  box(mat, x0, x1, y0, y1, z0, z1, uv) {
    const f = typeof uv === "function" ? uv : () => uv || [0.5, 0.5];
    const p = (x, y, z) => [x, y, z];
    const q = (a, b, c, d) => this.quad(mat, a, b, c, d, f(...a), f(...b), f(...c), f(...d));
    q(p(x0, y0, z1), p(x1, y0, z1), p(x1, y1, z1), p(x0, y1, z1));
    q(p(x1, y0, z0), p(x0, y0, z0), p(x0, y1, z0), p(x1, y1, z0));
    q(p(x1, y0, z1), p(x1, y0, z0), p(x1, y1, z0), p(x1, y1, z1));
    q(p(x0, y0, z0), p(x0, y0, z1), p(x0, y1, z1), p(x0, y1, z0));
    q(p(x0, y1, z1), p(x1, y1, z1), p(x1, y1, z0), p(x0, y1, z0));
    q(p(x0, y0, z0), p(x1, y0, z0), p(x1, y0, z1), p(x0, y0, z1));
  }

  /** A rectangular strut from a to b. */
  beam(mat, a, b, halfW, halfH, uv) {
    const dir = unit(sub(b, a));
    let up = [0, 1, 0];
    if (Math.abs(dir[1]) > 0.9) up = [0, 0, 1];
    const side = unit(cross(dir, up));
    const up2 = unit(cross(side, dir));
    const p = (base, sx, sy) => [
      base[0] + side[0] * halfW * sx + up2[0] * halfH * sy,
      base[1] + side[1] * halfW * sx + up2[1] * halfH * sy,
      base[2] + side[2] * halfW * sx + up2[2] * halfH * sy,
    ];
    const f = typeof uv === "function" ? uv : () => uv || [0.5, 0.5];
    const A = [p(a, -1, -1), p(a, 1, -1), p(a, 1, 1), p(a, -1, 1)];
    const B = [p(b, -1, -1), p(b, 1, -1), p(b, 1, 1), p(b, -1, 1)];
    const q = (x, y, z, w) => this.quad(mat, x, y, z, w, f(...x), f(...y), f(...z), f(...w));
    q(A[0], A[1], B[1], B[0]);
    q(A[1], A[2], B[2], B[1]);
    q(A[2], A[3], B[3], B[2]);
    q(A[3], A[0], B[0], B[3]);
    this.quad(mat, A[3], A[2], A[1], A[0], f(...A[3]), f(...A[2]), f(...A[1]), f(...A[0]));
    this.quad(mat, B[0], B[1], B[2], B[3], f(...B[0]), f(...B[1]), f(...B[2]), f(...B[3]));
  }

  /** Filled ellipse on the y-z plane at x, facing +x (dir 1) or -x (dir -1). */
  discX(mat, x, cy, cz, ry, rz, segments, dir, uv) {
    const u = uv || [0.5, 0.5];
    const c = [x, cy, cz];
    const ring = [];
    for (let i = 0; i < segments; i++) {
      const t = (i / segments) * Math.PI * 2;
      ring.push([x, cy + ry * Math.sin(t), cz + rz * Math.cos(t)]);
    }
    for (let i = 0; i < segments; i++) {
      const p = ring[i];
      const q = ring[(i + 1) % segments];
      if (dir > 0) this.tri(mat, c, q, p, u, u, u);
      else this.tri(mat, c, p, q, u, u, u);
    }
  }

  /** Filled ellipse on the x-y plane at z, facing +z (dir 1) or -z (dir -1). */
  discZ(mat, z, cx, cy, rx, ry, segments, dir, uv) {
    const u = uv || [0.5, 0.5];
    const c = [cx, cy, z];
    const ring = [];
    for (let i = 0; i < segments; i++) {
      const t = (i / segments) * Math.PI * 2;
      ring.push([cx + rx * Math.cos(t), cy + ry * Math.sin(t), z]);
    }
    for (let i = 0; i < segments; i++) {
      const p = ring[i];
      const q = ring[(i + 1) % segments];
      if (dir > 0) this.tri(mat, c, p, q, u, u, u);
      else this.tri(mat, c, q, p, u, u, u);
    }
  }

  /** Ring of quads between two ellipses at the same z. */
  ringZ(mat, z, cx, cy, rx0, ry0, rx1, ry1, segments, uv) {
    const u = uv || [0.5, 0.5];
    const a = [];
    const c = [];
    for (let i = 0; i <= segments; i++) {
      const t = (i / segments) * Math.PI * 2;
      a.push([cx + rx0 * Math.cos(t), cy + ry0 * Math.sin(t), z]);
      c.push([cx + rx1 * Math.cos(t), cy + ry1 * Math.sin(t), z]);
    }
    for (let i = 0; i < segments; i++) {
      this.quad(mat, a[i], a[i + 1], c[i + 1], c[i], u, u, u, u);
    }
  }

  /** Ring of quads between two ellipses at the same x. */
  ringX(mat, x, cy, cz, ry0, rz0, ry1, rz1, segments, uv) {
    const u = uv || [0.5, 0.5];
    const a = [];
    const b = [];
    for (let i = 0; i <= segments; i++) {
      const t = (i / segments) * Math.PI * 2;
      a.push([x, cy + ry0 * Math.sin(t), cz + rz0 * Math.cos(t)]);
      b.push([x, cy + ry1 * Math.sin(t), cz + rz1 * Math.cos(t)]);
    }
    for (let i = 0; i < segments; i++) {
      this.quad(mat, a[i], a[i + 1], b[i + 1], b[i], u, u, u, u);
    }
  }

  /** Vertical panel at fixed x, facing outwards. */
  sidePanel(mat, side, x, y0, y1, z0, z1, uv) {
    const u = uv || [0.5, 0.5];
    if (side > 0) this.quad(mat, [x, y0, z0], [x, y0, z1], [x, y1, z1], [x, y1, z0], u, u, u, u);
    else this.quad(mat, [x, y0, z1], [x, y0, z0], [x, y1, z0], [x, y1, z1], u, u, u, u);
  }
}

/**
 * A symmetric car cross-section.
 * `half` holds points from the bottom centre to the top centre, x >= 0.
 */
function section(z, half) {
  return { z, half };
}

function ringOf(half) {
  const ring = half.map((p) => [p[0], p[1]]);
  for (let i = half.length - 2; i > 0; i--) ring.push([-half[i][0], half[i][1]]);
  return ring;
}

/**
 * Map a side door panel onto the livery rectangles of the car texture, so the
 * number and name decals stay upright and clear, exactly like the stock car.
 */
function doorUV(side, y, z, door) {
  const h = clamp01((y - door.y0) / Math.max(0.001, door.y1 - door.y0));
  const t = clamp01((z - door.z0) / Math.max(0.001, door.z1 - door.z0));
  // The decals are centred on u = 0.0898 (left) and u = 0.5537 (right), and
  // on v = 0.5. The .22 v window makes a two-digit number about the same size
  // as the stock car's door number, and keeps it centred on the panel.
  return side < 0
    ? [0.0423 + 0.095 * h, 0.40 + 0.20 * t]
    : [0.6012 - 0.095 * h, 0.40 + 0.20 * t];
}

/**
 * Loft a list of sections (rear to front) into a closed body.
 * mat(edgeIndex, point) returns a material index or -1 to skip the strip.
 * uv(edgeIndex, point, side) returns the UV for a vertex.
 * door selects one side quad to carry the livery panel.
 */
function loft(b, sections, mat, uv, capFrontUV, capRearUV, door) {
  const rings = sections.map((s) => ringOf(s.half).map(([x, y]) => [x, y, s.z]));
  const n = sections[0].half.length;
  const m = rings[0].length;
  for (let i = 0; i < rings.length - 1; i++) {
    const r0 = rings[i];
    const r1 = rings[i + 1];
    for (let e = 0; e < m; e++) {
      const f = (e + 1) % m;
      const ri = Math.min(e, 2 * n - 3 - e, n - 2);
      const material = mat(ri, e);
      if (material < 0) continue;
      const isDoor = door && i === door.quad && door.edges.includes(e);
      const pick = (p) =>
        isDoor ? doorUV(p[0] < 0 ? -1 : 1, p[1], p[2], door) : uv(ri, p, p[0] < 0 ? -1 : 1, e);
      const u0 = pick(r0[e]);
      const u1 = pick(r0[f]);
      const u2 = pick(r1[f]);
      const u3 = pick(r1[e]);
      b.quad(material, r0[e], r0[f], r1[f], r1[e], u0, u1, u2, u3);
    }
  }
  const cap = (ring, z, relFront) => {
    const y0 = Math.min(...ring.map((p) => p[1]));
    const y1 = Math.max(...ring.map((p) => p[1]));
    const c = [0, (y0 + y1) / 2, z];
    const fn = relFront ? capFrontUV : capRearUV;
    const uc = fn(0, c[1]);
    for (let e = 0; e < m; e++) {
      const f = (e + 1) % m;
      const a = ring[e];
      const d = ring[f];
      const ua = fn(a[0], a[1]);
      const ud = fn(d[0], d[1]);
      if (relFront) b.tri(M.Main, a, d, c, ua, ud, uc);
      else b.tri(M.Main, d, a, c, ud, ua, uc);
    }
  };
  const last = rings[rings.length - 1];
  cap(rings[0], sections[0].z, false);
  cap(last, sections[sections.length - 1].z, true);
}

/* ------------------------------------------------------------ shared parts */

function mirrorBoth(fn) {
  fn(-1);
  fn(1);
}

/** Dark, recessed side window or livery panel. */
function insetPanel(b, side, x, y0, y1, z0, z1, mat = M.AirIntake) {
  b.sidePanel(mat, side, side * x, y0, y1, z0, z1);
}

/* ------------------------------------------------------------------ Comet */
/*
 * A closed 1960s-style sports prototype: long rounded nose, a bubble canopy
 * over the cockpit, smooth haunches and a tapering boat tail. No wing. The
 * rear diffuser runs back to the exhaust mount, like the standard car.
 */
function buildComet() {
  const b = new Builder();

  const s = (z, o) =>
    section(z, [
      [0, o.y0],
      [o.w0, o.y0],
      [o.w1, o.y1],
      [o.w2, o.y2],
      [o.w3, o.y3],
      [0, o.y4],
    ]);

  const sections = [
    s(-1.90, { y0: -0.330, y1: -0.300, y2: -0.150, y3: -0.040, y4: -0.020, w0: 0.13, w1: 0.19, w2: 0.17, w3: 0.09 }),
    s(-1.72, { y0: -0.342, y1: -0.250, y2: 0.080, y3: 0.175, y4: 0.190, w0: 0.16, w1: 0.36, w2: 0.52, w3: 0.36 }),
    s(-1.52, { y0: -0.344, y1: -0.220, y2: 0.090, y3: 0.200, y4: 0.218, w0: 0.18, w1: 0.40, w2: 0.58, w3: 0.44 }),
    s(-1.28, { y0: -0.344, y1: -0.180, y2: 0.110, y3: 0.235, y4: 0.252, w0: 0.22, w1: 0.44, w2: 0.61, w3: 0.42 }),
    s(-0.98, { y0: -0.344, y1: -0.130, y2: 0.150, y3: 0.280, y4: 0.298, w0: 0.26, w1: 0.50, w2: 0.60, w3: 0.36 }),
    s(-0.55, { y0: -0.344, y1: -0.080, y2: 0.175, y3: 0.330, y4: 0.350, w0: 0.28, w1: 0.56, w2: 0.62, w3: 0.34 }),
    s(-0.10, { y0: -0.344, y1: -0.055, y2: 0.180, y3: 0.352, y4: 0.358, w0: 0.29, w1: 0.60, w2: 0.63, w3: 0.32 }),
    s(0.35, { y0: -0.344, y1: -0.070, y2: 0.170, y3: 0.330, y4: 0.342, w0: 0.28, w1: 0.58, w2: 0.60, w3: 0.32 }),
    s(0.80, { y0: -0.344, y1: -0.110, y2: 0.120, y3: 0.225, y4: 0.245, w0: 0.25, w1: 0.48, w2: 0.54, w3: 0.30 }),
    s(1.05, { y0: -0.342, y1: -0.160, y2: 0.040, y3: 0.135, y4: 0.155, w0: 0.22, w1: 0.38, w2: 0.53, w3: 0.38 }),
    s(1.34, { y0: -0.338, y1: -0.230, y2: 0.000, y3: 0.100, y4: 0.118, w0: 0.18, w1: 0.30, w2: 0.52, w3: 0.40 }),
    s(1.55, { y0: -0.315, y1: -0.280, y2: -0.050, y3: 0.020, y4: 0.038, w0: 0.14, w1: 0.28, w2: 0.40, w3: 0.28 }),
    s(1.63, { y0: -0.280, y1: -0.255, y2: -0.150, y3: -0.080, y4: -0.058, w0: 0.09, w1: 0.20, w2: 0.22, w3: 0.13 }),
    s(1.6544, { y0: -0.245, y1: -0.230, y2: -0.185, y3: -0.140, y4: -0.120, w0: 0.06, w1: 0.13, w2: 0.12, w3: 0.07 }),
  ];

  // Edges: 0 floor, 1 lower side, 2 upper side, 3 shoulder, 4 top.
  const mats = [M.Metal, M.Main, M.Main, M.Main, M.Main];
  loft(
    b,
    sections,
    (ri) => mats[ri] ?? M.Main,
    (ri, p, side) => (ri >= 3 ? topUV(p[0], p[2]) : sideUV(side, p[1], -0.35, 0.36, p[2])),
    frontUV,
    rearUV,
    { quad: 6, edges: [2, 7], y0: -0.07, y1: 0.18, z0: -0.10, z1: 0.35 }
  );

  // Flat underfloor between the loft's floor strips.
  b.box(M.Metal, -0.30, 0.30, -0.344, -0.336, -1.25, 1.12);

  // Cockpit: a dark tub inside a raised body-coloured cowl.
  const cp = { x: 0.235, z0: -0.56, z1: 0.28, rim: 0.362, floor: 0.312 };
  b.box(M.AirIntake, -cp.x + 0.015, cp.x - 0.015, cp.floor, cp.floor + 0.012, cp.z0 + 0.02, cp.z1 - 0.03);
  mirrorBoth((sgn) => {
    b.box(M.AirIntake, sgn * (cp.x - 0.025), sgn * (cp.x - 0.012), cp.floor, cp.rim, cp.z0 + 0.02, cp.z1 - 0.03);
  });
  b.box(M.AirIntake, -cp.x + 0.012, cp.x - 0.012, cp.floor, cp.rim, cp.z0 + 0.02, cp.z0 + 0.035);
  // Rim rails in body colour.
  mirrorBoth((sgn) => {
    b.box(M.Main, sgn * (cp.x - 0.012), sgn * (cp.x + 0.018), cp.rim, cp.rim + 0.012, cp.z0, cp.z1 + 0.03, (x, y, z) => topUV(x, z));
  });
  b.box(M.Main, -cp.x - 0.018, cp.x + 0.018, cp.rim, cp.rim + 0.012, cp.z0 - 0.03, cp.z0, (x, y, z) => topUV(x, z));
  b.box(M.Main, -cp.x - 0.018, cp.x + 0.018, cp.rim, cp.rim + 0.012, cp.z1, cp.z1 + 0.03, (x, y, z) => topUV(x, z));

  // Windscreen: a dark pane leaning back, framed in metal.
  const wsbL = [-0.225, 0.352, 0.47];
  const wstL = [-0.235, 0.373, 0.285];
  const wsbR = [0.225, 0.352, 0.47];
  const wstR = [0.235, 0.373, 0.285];
  b.quad(M.AirIntake, wsbL, wsbR, wstR, wstL, [0.5, 0.5], [0.5, 0.5], [0.5, 0.5], [0.5, 0.5]);
  b.beam(M.Metal, wstL, wstR, 0.012, 0.006, [0.5, 0.5]);

  // Roll hoop behind the cockpit.
  mirrorBoth((sgn) => {
    b.box(M.Metal, sgn * 0.185, sgn * 0.205, 0.30, 0.379, cp.z0 - 0.05, cp.z0 - 0.02);
  });
  b.box(M.Metal, -0.205, 0.205, 0.362, 0.379, cp.z0 - 0.05, cp.z0 - 0.02);

  // Headrest pad at the back of the cockpit.
  b.box(M.AirIntake, -0.13, 0.13, 0.335, 0.375, cp.z0 + 0.015, cp.z0 + 0.09);

  // Headrest fairing behind the cockpit, blended into the rear deck.
  const fairing = [
    section(-1.02, [[0, 0.27], [0.10, 0.27], [0.13, 0.30], [0.09, 0.315], [0, 0.317]]),
    section(-0.78, [[0, 0.31], [0.13, 0.31], [0.17, 0.335], [0.12, 0.352], [0, 0.354]]),
    section(-0.52, [[0, 0.32], [0.15, 0.32], [0.20, 0.34], [0.14, 0.35], [0, 0.352]]),
  ];
  loft(
    b,
    fairing,
    (ri) => (ri === 0 ? M.Metal : M.Main),
    (ri, p, side) => (ri >= 2 ? roofUV(p[0], p[2]) : sideUV(side, p[1], 0.25, 0.38, p[2])),
    frontUV,
    rearUV
  );

  // Nose intake and its metal lip.
  b.ringZ(M.Metal, 1.6535, 0, -0.175, 0.125, 0.082, 0.104, 0.064, 14);
  b.discZ(M.AirIntake, 1.654, 0, -0.175, 0.104, 0.064, 14, 1);

  // Covered headlights on the front fenders.
  mirrorBoth((sgn) => {
    b.ringZ(M.Metal, 1.596, sgn * 0.32, -0.055, 0.055, 0.045, 0.043, 0.035, 10);
    b.discZ(M.AirIntake, 1.597, sgn * 0.32, -0.055, 0.043, 0.035, 10, 1);
  });

  // Front splitter under the nose.
  b.box(M.Metal, -0.40, 0.40, -0.344, -0.326, 1.32, 1.60);

  // Tail lights on the boat tail.
  mirrorBoth((sgn) => {
    b.sidePanel(M.BrakeLight, sgn, sgn * 0.20, -0.05, 0.07, -1.63, -1.605);
    b.discZ(M.BrakeLight, -1.895, sgn * 0.075, -0.15, 0.028, 0.028, 8, -1);
  });

  // Rear deck louvers.
  for (let i = 0; i < 3; i++) {
    b.box(M.Metal, -0.14, 0.14, 0.252 - i * 0.012, 0.262 - i * 0.012, -1.30 - i * 0.11, -1.27 - i * 0.11);
  }

  // Centre fin along the rear deck.
  b.box(M.Main, -0.008, 0.008, 0.25, 0.318, -1.42, -0.95, (x, y, z) => roofUV(x, z));

  // Ducktail lip across the tail.
  b.box(M.Main, -0.30, 0.30, 0.198, 0.214, -1.685, -1.60, (x, y, z) => topUV(x, z));

  // Side intakes on the rear haunches.
  mirrorBoth((sgn) => {
    b.box(M.AirIntake, sgn * 0.555, sgn * 0.605, 0.030, 0.155, -0.92, -0.50);
  });

  // Rear deck grille.
  b.quad(
    M.AirIntake,
    [-0.20, 0.297, -0.94], [0.20, 0.297, -0.94],
    [0.18, 0.258, -1.30], [-0.18, 0.258, -1.30],
    [0.5, 0.5], [0.5, 0.5], [0.5, 0.5], [0.5, 0.5]
  );

  // Brake ducts behind the front wheels.
  mirrorBoth((sgn) => {
    b.ringZ(M.Metal, 0.955, sgn * 0.335, -0.185, 0.072, 0.068, 0.056, 0.052, 10);
    b.discZ(M.AirIntake, 0.956, sgn * 0.335, -0.185, 0.056, 0.052, 10, 1);
  });

  // Fender-top vents.
  mirrorBoth((sgn) => {
    b.box(M.AirIntake, sgn * 0.32, sgn * 0.44, 0.115, 0.125, 1.30, 1.42);
  });

  // Dashboard cowl in front of the windscreen, and side mirrors.
  mirrorBoth((sgn) => {
    b.beam(M.Metal, [sgn * 0.24, 0.352, 0.42], [sgn * 0.35, 0.335, 0.38], 0.008, 0.008, [0.5, 0.5]);
    b.box(M.Main, sgn * 0.31, sgn * 0.41, 0.315, 0.355, 0.34, 0.42, (x, y, z) => topUV(x, z));
  });

  // Fuel filler on the rear deck.
  b.box(M.Metal, -0.04, 0.04, 0.246, 0.258, -1.05, -0.97);

  // Rear diffuser strakes.
  for (const x of [-0.24, -0.08, 0.08, 0.24]) {
    b.box(M.Metal, x - 0.008, x + 0.008, -0.335, -0.20, -1.90, -1.72);
  }

  return b;
}

/* ----------------------------------------------------------------- Raptor */
/*
 * A modern closed-cockpit prototype: sharp wedge nose, bubble canopy, wide
 * side intakes and a two-element rear wing.
 */
function buildRaptor() {
  const b = new Builder();

  const s = (z, o) =>
    section(z, [
      [0, o.y0],
      [o.w0, o.y0],
      [o.w1, o.y1],
      [o.w2, o.y2],
      [o.w3, o.y3],
      [0, o.y4],
    ]);

  const sections = [
    s(-1.90, { y0: -0.330, y1: -0.300, y2: -0.100, y3: 0.020, y4: 0.040, w0: 0.18, w1: 0.24, w2: 0.22, w3: 0.12 }),
    s(-1.75, { y0: -0.340, y1: -0.280, y2: -0.050, y3: 0.060, y4: 0.080, w0: 0.24, w1: 0.34, w2: 0.30, w3: 0.16 }),
    s(-1.55, { y0: -0.344, y1: -0.220, y2: 0.060, y3: 0.160, y4: 0.182, w0: 0.30, w1: 0.44, w2: 0.50, w3: 0.30 }),
    s(-1.25, { y0: -0.344, y1: -0.160, y2: 0.100, y3: 0.200, y4: 0.220, w0: 0.34, w1: 0.54, w2: 0.60, w3: 0.34 }),
    s(-0.85, { y0: -0.344, y1: -0.100, y2: 0.160, y3: 0.260, y4: 0.282, w0: 0.36, w1: 0.60, w2: 0.62, w3: 0.34 }),
    s(-0.45, { y0: -0.344, y1: -0.060, y2: 0.200, y3: 0.300, y4: 0.322, w0: 0.36, w1: 0.62, w2: 0.62, w3: 0.34 }),
    s(0.00, { y0: -0.344, y1: -0.040, y2: 0.200, y3: 0.330, y4: 0.350, w0: 0.34, w1: 0.60, w2: 0.60, w3: 0.32 }),
    s(0.45, { y0: -0.344, y1: -0.060, y2: 0.180, y3: 0.300, y4: 0.322, w0: 0.32, w1: 0.58, w2: 0.56, w3: 0.30 }),
    s(0.85, { y0: -0.344, y1: -0.100, y2: 0.120, y3: 0.220, y4: 0.242, w0: 0.30, w1: 0.52, w2: 0.48, w3: 0.26 }),
    s(1.15, { y0: -0.342, y1: -0.160, y2: 0.020, y3: 0.120, y4: 0.142, w0: 0.26, w1: 0.44, w2: 0.44, w3: 0.26 }),
    s(1.45, { y0: -0.338, y1: -0.240, y2: -0.060, y3: 0.040, y4: 0.060, w0: 0.18, w1: 0.32, w2: 0.36, w3: 0.20 }),
    s(1.58, { y0: -0.330, y1: -0.300, y2: -0.160, y3: -0.080, y4: -0.060, w0: 0.12, w1: 0.22, w2: 0.24, w3: 0.12 }),
    s(1.61, { y0: -0.310, y1: -0.290, y2: -0.200, y3: -0.140, y4: -0.120, w0: 0.07, w1: 0.13, w2: 0.14, w3: 0.07 }),
  ];

  const mats = [M.Metal, M.Main, M.Main, M.Main, M.Main];
  loft(
    b,
    sections,
    (ri) => mats[ri] ?? M.Main,
    (ri, p, side) => (ri >= 3 ? topUV(p[0], p[2]) : sideUV(side, p[1], -0.35, 0.36, p[2])),
    frontUV,
    rearUV,
    { quad: 6, edges: [2, 7], y0: -0.04, y1: 0.20, z0: 0.00, z1: 0.45 }
  );

  b.box(M.Metal, -0.32, 0.32, -0.344, -0.336, -1.28, 1.16);

  // Bubble canopy with a body-coloured surround.
  const canopy = [
    section(-0.86, [[0, 0.300], [0.12, 0.300], [0.15, 0.316], [0.11, 0.330], [0, 0.332]]),
    section(-0.54, [[0, 0.316], [0.18, 0.316], [0.225, 0.338], [0.17, 0.362], [0, 0.364]]),
    section(-0.16, [[0, 0.322], [0.21, 0.322], [0.265, 0.348], [0.20, 0.375], [0, 0.378]]),
    section(0.28, [[0, 0.320], [0.21, 0.320], [0.265, 0.346], [0.20, 0.372], [0, 0.375]]),
    section(0.52, [[0, 0.306], [0.17, 0.306], [0.21, 0.326], [0.16, 0.344], [0, 0.346]]),
    section(0.62, [[0, 0.282], [0.09, 0.282], [0.11, 0.292], [0.09, 0.302], [0, 0.304]]),
  ];
  loft(
    b,
    canopy,
    (ri) => (ri === 0 ? M.Metal : M.AirIntake),
    (ri, p) => (ri === 0 ? [0.5, 0.5] : roofUV(p[0], p[2])),
    frontUV,
    rearUV
  );
  // Canopy frame strips.
  mirrorBoth((sgn) => {
    b.beam(M.Metal, [sgn * 0.20, 0.322, 0.55], [sgn * 0.255, 0.368, -0.10], 0.011, 0.011, [0.5, 0.5]);
  });

  // Engine cover rising from the rear deck into the canopy.
  const cover = [
    section(-1.58, [[0, 0.200], [0.09, 0.200], [0.11, 0.230], [0.07, 0.246], [0, 0.248]]),
    section(-1.20, [[0, 0.218], [0.13, 0.218], [0.17, 0.280], [0.11, 0.306], [0, 0.308]]),
    section(-0.85, [[0, 0.240], [0.16, 0.240], [0.21, 0.300], [0.14, 0.330], [0, 0.333]]),
    section(-0.56, [[0, 0.270], [0.16, 0.270], [0.21, 0.315], [0.14, 0.348], [0, 0.350]]),
  ];
  loft(
    b,
    cover,
    (ri) => (ri === 0 ? M.Metal : M.Main),
    (ri, p) => (ri >= 2 ? roofUV(p[0], p[2]) : sideUV(p[0] < 0 ? -1 : 1, p[1], 0.2, 0.36, p[2])),
    frontUV,
    rearUV
  );

  // Shark fin from the engine cover to the wing.
  b.box(M.Main, -0.012, 0.012, 0.30, 0.372, -1.64, -0.60, (x, y, z) => roofUV(x, z));

  // Rear wing: two elements, endplates and supports.
  const wingY = 0.362;
  b.box(M.Main, -0.66, 0.66, wingY, wingY + 0.018, -1.80, -1.58, (x, y, z) => topUV(x, z));
  b.box(M.Main, -0.60, 0.60, 0.314, 0.328, -1.60, -1.44, (x, y, z) => topUV(x, z));
  mirrorBoth((sgn) => {
    b.box(M.Metal, sgn * 0.655, sgn * 0.672, 0.230, 0.3801, -1.82, -1.42);
    b.beam(M.Metal, [sgn * 0.20, 0.20, -1.62], [sgn * 0.20, 0.363, -1.66], 0.016, 0.016, [0.5, 0.5]);
    b.beam(M.Metal, [sgn * 0.50, 0.22, -1.50], [sgn * 0.50, 0.362, -1.52], 0.012, 0.012, [0.5, 0.5]);
  });

  // Nose top vent.
  b.box(M.AirIntake, -0.055, 0.055, 0.062, 0.075, 1.28, 1.44);

  // Front splitter with strakes.
  b.box(M.Metal, -0.62, 0.62, -0.344, -0.324, 1.18, 1.55);
  for (const x of [-0.40, -0.13, 0.13, 0.40]) {
    b.box(M.Metal, x - 0.01, x + 0.01, -0.33, -0.24, 1.42, 1.58);
  }

  // Nose intake.
  b.ringZ(M.Metal, 1.606, 0, -0.165, 0.15, 0.09, 0.13, 0.07, 12);
  b.discZ(M.AirIntake, 1.607, 0, -0.165, 0.13, 0.07, 12, 1);

  // Wide side intakes.
  mirrorBoth((sgn) => {
    b.box(M.AirIntake, sgn * 0.585, sgn * 0.622, 0.030, 0.165, -0.62, -0.12);
    b.box(M.Main, sgn * 0.586, sgn * 0.624, 0.165, 0.183, -0.64, -0.10, (x, y, z) => topUV(x, z));
  });

  // Louvres over the front wheels.
  mirrorBoth((sgn) => {
    for (let i = 0; i < 3; i++) {
      b.box(M.AirIntake, sgn * 0.30, sgn * 0.44, 0.135, 0.148, 1.10 + i * 0.09, 1.15 + i * 0.09);
    }
  });

  // Rear grille, tail lights and diffuser.
  b.quad(
    M.AirIntake,
    [-0.20, -0.22, -1.902], [0.20, -0.22, -1.902],
    [0.20, -0.02, -1.902], [-0.20, -0.02, -1.902],
    [0.5, 0.5], [0.5, 0.5], [0.5, 0.5], [0.5, 0.5]
  );
  mirrorBoth((sgn) => {
    b.box(M.BrakeLight, sgn * 0.135, sgn * 0.245, 0.012, 0.038, -1.906, -1.898);
    b.box(M.AirIntake, sgn * 0.26, sgn * 0.34, 0.02, 0.055, -1.80, -1.76);
  });
  for (const x of [-0.24, -0.08, 0.08, 0.24]) {
    b.box(M.Metal, x - 0.008, x + 0.008, -0.335, -0.10, -1.90, -1.70);
  }

  // Engine-cover louvres on the rear deck.
  for (let i = 0; i < 3; i++) {
    b.box(M.AirIntake, -0.19, 0.19, 0.222 - i * 0.008, 0.232 - i * 0.008, -1.42 - i * 0.11, -1.38 - i * 0.11);
  }

  // Mirrors.
  mirrorBoth((sgn) => {
    b.beam(M.Metal, [sgn * 0.26, 0.33, 0.56], [sgn * 0.38, 0.345, 0.52], 0.009, 0.009, [0.5, 0.5]);
    b.box(M.Main, sgn * 0.34, sgn * 0.44, 0.325, 0.360, 0.48, 0.56, (x, y, z) => topUV(x, z));
  });

  return b;
}

/* ---------------------------------------------------------------- Brawler */
/*
 * A boxy rally ute: upright cab, open cargo bed, fender flares, roof light
 * bar and a sports bar behind the cab.
 */
function buildBrawler() {
  const b = new Builder();

  const s = (z, o) =>
    section(z, [
      [0, o.y0],
      [o.w0, o.y0],
      [o.w1, o.y0 + 0.03],
      [o.w2, o.y2],
      [o.w3, o.y3],
      [0, o.y4],
    ]);

  const sections = [
    s(-1.90, { y0: -0.300, y2: -0.200, y3: 0.180, y4: 0.215, w0: 0.20, w1: 0.24, w2: 0.24, w3: 0.20 }),
    s(-1.84, { y0: -0.320, y2: -0.250, y3: 0.200, y4: 0.235, w0: 0.24, w1: 0.28, w2: 0.28, w3: 0.24 }),
    s(-1.56, { y0: -0.330, y2: -0.020, y3: 0.200, y4: 0.235, w0: 0.24, w1: 0.47, w2: 0.60, w3: 0.46 }),
    s(-1.20, { y0: -0.340, y2: -0.020, y3: 0.210, y4: 0.240, w0: 0.26, w1: 0.50, w2: 0.64, w3: 0.48 }),
    s(-0.72, { y0: -0.340, y2: 0.000, y3: 0.220, y4: 0.240, w0: 0.28, w1: 0.53, w2: 0.62, w3: 0.46 }),
    s(-0.46, { y0: -0.340, y2: 0.010, y3: 0.228, y4: 0.248, w0: 0.28, w1: 0.545, w2: 0.585, w3: 0.47 }),
    s(-0.42, { y0: -0.340, y2: 0.020, y3: 0.356, y4: 0.373, w0: 0.28, w1: 0.55, w2: 0.565, w3: 0.48 }),
    s(-0.10, { y0: -0.340, y2: 0.020, y3: 0.365, y4: 0.377, w0: 0.28, w1: 0.56, w2: 0.57, w3: 0.50 }),
    s(0.45, { y0: -0.340, y2: 0.020, y3: 0.365, y4: 0.378, w0: 0.28, w1: 0.56, w2: 0.57, w3: 0.50 }),
    s(0.72, { y0: -0.340, y2: 0.020, y3: 0.320, y4: 0.340, w0: 0.27, w1: 0.55, w2: 0.56, w3: 0.48 }),
    s(0.96, { y0: -0.340, y2: -0.060, y3: 0.130, y4: 0.150, w0: 0.25, w1: 0.50, w2: 0.52, w3: 0.40 }),
    s(1.36, { y0: -0.330, y2: -0.100, y3: 0.100, y4: 0.120, w0: 0.22, w1: 0.44, w2: 0.48, w3: 0.34 }),
    s(1.58, { y0: -0.320, y2: -0.160, y3: 0.020, y4: 0.050, w0: 0.17, w1: 0.36, w2: 0.40, w3: 0.26 }),
    s(1.63, { y0: -0.300, y2: -0.200, y3: -0.050, y4: -0.020, w0: 0.12, w1: 0.28, w2: 0.30, w3: 0.18 }),
  ];

  const mats = [M.Metal, M.Main, M.Main, M.Main, M.Main];
  loft(
    b,
    sections,
    (ri) => mats[ri] ?? M.Main,
    (ri, p, side) => (ri >= 3 ? topUV(p[0], p[2]) : sideUV(side, p[1], -0.34, 0.38, p[2])),
    frontUV,
    rearUV,
    { quad: 7, edges: [2, 7], y0: -0.31, y1: 0.02, z0: -0.10, z1: 0.45 }
  );

  b.box(M.Metal, -0.30, 0.30, -0.344, -0.336, -1.30, 1.10);

  // Open cargo bed: dark floor inside the body-coloured walls.
  b.box(M.AirIntake, -0.42, 0.42, 0.226, 0.236, -1.80, -0.48);
  // Bed rails.
  mirrorBoth((sgn) => {
    b.box(M.Metal, sgn * 0.44, sgn * 0.50, 0.236, 0.246, -1.80, -0.46);
    b.box(M.Main, sgn * 0.42, sgn * 0.47, 0.218, 0.238, -1.82, -0.44, (x, y, z) => topUV(x, z));
  });
  // Tailgate with handle.
  b.box(M.Main, -0.42, 0.42, 0.120, 0.226, -1.884, -1.870, (x, y, z) => topUV(x, z));
  b.box(M.Metal, -0.06, 0.06, 0.150, 0.170, -1.890, -1.882);

  // Windscreen and side windows.
  b.quad(
    M.AirIntake,
    [-0.43, 0.300, 0.700], [0.43, 0.300, 0.700],
    [0.40, 0.365, 0.455], [-0.40, 0.365, 0.455],
    [0.5, 0.5], [0.5, 0.5], [0.5, 0.5], [0.5, 0.5]
  );
  b.beam(M.Metal, [-0.40, 0.362, 0.455], [0.40, 0.362, 0.455], 0.012, 0.012, [0.5, 0.5]);
  mirrorBoth((sgn) => {
    b.sidePanel(M.AirIntake, sgn, sgn * 0.574, 0.225, 0.338, 0.135, 0.470);
    b.sidePanel(M.AirIntake, sgn, sgn * 0.574, 0.225, 0.338, -0.330, 0.075);
    b.box(M.Metal, sgn * 0.568, sgn * 0.577, 0.205, 0.225, 0.135, 0.470);
    b.box(M.Metal, sgn * 0.568, sgn * 0.577, 0.205, 0.225, -0.330, 0.075);
    b.box(M.Metal, sgn * 0.568, sgn * 0.577, 0.225, 0.338, 0.075, 0.135);
    b.box(M.Metal, sgn * 0.568, sgn * 0.577, 0.225, 0.338, -0.360, -0.330);
    b.box(M.Metal, sgn * 0.570, sgn * 0.579, 0.180, 0.200, 0.10, 0.26);
  });

  // Rear window in the cab back.
  b.quad(
    M.AirIntake,
    [-0.36, 0.262, -0.421], [0.36, 0.262, -0.421],
    [0.32, 0.348, -0.425], [-0.32, 0.348, -0.425],
    [0.5, 0.5], [0.5, 0.5], [0.5, 0.5], [0.5, 0.5]
  );

  // Sports bar behind the cab.
  mirrorBoth((sgn) => {
    b.box(M.Metal, sgn * 0.42, sgn * 0.46, 0.235, 0.372, -0.52, -0.46);
  });
  b.box(M.Metal, -0.46, 0.46, 0.352, 0.375, -0.52, -0.46);
  b.box(M.AirIntake, -0.40, 0.40, 0.368, 0.376, -0.515, -0.465);

  // Bed floor ribs.
  for (const z of [-1.55, -1.20, -0.85]) {
    b.box(M.Metal, -0.40, 0.40, 0.236, 0.243, z - 0.03, z + 0.03);
  }

  // Roof light bar with four lamps.
  mirrorBoth((sgn) => {
    b.box(M.Metal, sgn * 0.30, sgn * 0.34, 0.378, 0.3801, 0.36, 0.44);
  });
  b.box(M.Metal, -0.34, 0.34, 0.372, 0.3801, 0.36, 0.44);
  for (const x of [-0.24, -0.08, 0.08, 0.24]) {
    b.box(M.AirIntake, x - 0.055, x + 0.055, 0.374, 0.3801, 0.37, 0.435);
  }

  // Grille, headlights and bumpers.
  b.box(M.AirIntake, -0.24, 0.24, -0.075, 0.015, 1.628, 1.633);
  mirrorBoth((sgn) => {
    b.box(M.Metal, sgn * 0.27, sgn * 0.345, -0.045, 0.005, 1.622, 1.630);
    b.box(M.AirIntake, sgn * 0.28, sgn * 0.335, -0.030, 0.000, 1.631, 1.634);
  });
  b.box(M.Metal, -0.40, 0.40, -0.300, -0.245, 1.560, 1.632);
  b.box(M.Metal, -0.38, 0.38, -0.300, -0.240, -1.900, -1.860);

  // Rear lights.
  mirrorBoth((sgn) => {
    b.box(M.BrakeLight, sgn * 0.30, sgn * 0.43, 0.055, 0.115, -1.884, -1.876);
  });

  // Bonnet scoop and side steps.
  b.box(M.AirIntake, -0.14, 0.14, 0.130, 0.175, 1.00, 1.28);
  mirrorBoth((sgn) => {
    b.box(M.Metal, sgn * 0.55, sgn * 0.585, -0.315, -0.285, -0.10, 0.60);
  });

  // Mirrors on short stalks.
  mirrorBoth((sgn) => {
    b.beam(M.Metal, [sgn * 0.50, 0.330, 0.56], [sgn * 0.61, 0.345, 0.54], 0.010, 0.010, [0.5, 0.5]);
    b.box(M.Main, sgn * 0.56, sgn * 0.66, 0.325, 0.360, 0.48, 0.56, (x, y, z) => topUV(x, z));
  });

  return b;
}

/* ------------------------------------------------------------------ Sting */
/*
 * A muscle coupe: long bonnet, upright two-door cabin with a fastback rear
 * screen, wide haunches and a ducktail boot.
 */
function buildSting() {
  const b = new Builder();

  const s = (z, o) =>
    section(z, [
      [0, o.y0],
      [o.w0, o.y0],
      [o.w1, o.y1],
      [o.w2, o.y2],
      [o.w3, o.y3],
      [0, o.y4],
    ]);

  const sections = [
    s(-1.90, { y0: -0.330, y1: -0.300, y2: -0.100, y3: 0.030, y4: 0.048, w0: 0.24, w1: 0.30, w2: 0.30, w3: 0.22 }),
    s(-1.70, { y0: -0.344, y1: -0.280, y2: -0.020, y3: 0.100, y4: 0.118, w0: 0.30, w1: 0.40, w2: 0.46, w3: 0.34 }),
    s(-1.45, { y0: -0.344, y1: -0.210, y2: 0.040, y3: 0.158, y4: 0.178, w0: 0.34, w1: 0.46, w2: 0.55, w3: 0.42 }),
    s(-1.15, { y0: -0.344, y1: -0.150, y2: 0.090, y3: 0.185, y4: 0.202, w0: 0.38, w1: 0.51, w2: 0.61, w3: 0.48 }),
    s(-0.85, { y0: -0.344, y1: -0.100, y2: 0.120, y3: 0.195, y4: 0.212, w0: 0.40, w1: 0.55, w2: 0.65, w3: 0.52 }),
    s(-0.40, { y0: -0.344, y1: -0.070, y2: 0.140, y3: 0.195, y4: 0.212, w0: 0.40, w1: 0.56, w2: 0.66, w3: 0.54 }),
    s(0.10, { y0: -0.344, y1: -0.070, y2: 0.130, y3: 0.185, y4: 0.202, w0: 0.38, w1: 0.54, w2: 0.64, w3: 0.52 }),
    s(0.55, { y0: -0.344, y1: -0.100, y2: 0.080, y3: 0.165, y4: 0.182, w0: 0.36, w1: 0.51, w2: 0.62, w3: 0.47 }),
    s(0.95, { y0: -0.344, y1: -0.160, y2: 0.000, y3: 0.130, y4: 0.146, w0: 0.32, w1: 0.47, w2: 0.57, w3: 0.44 }),
    s(1.25, { y0: -0.342, y1: -0.230, y2: -0.080, y3: 0.078, y4: 0.094, w0: 0.27, w1: 0.40, w2: 0.52, w3: 0.41 }),
    s(1.50, { y0: -0.338, y1: -0.280, y2: -0.140, y3: 0.042, y4: 0.058, w0: 0.22, w1: 0.34, w2: 0.46, w3: 0.36 }),
    s(1.62, { y0: -0.330, y1: -0.300, y2: -0.190, y3: -0.020, y4: -0.002, w0: 0.16, w1: 0.26, w2: 0.36, w3: 0.28 }),
    s(1.652, { y0: -0.315, y1: -0.290, y2: -0.210, y3: -0.055, y4: -0.038, w0: 0.10, w1: 0.18, w2: 0.26, w3: 0.20 }),
  ];

  const mats = [M.Metal, M.Main, M.Main, M.Main, M.Main];
  loft(
    b,
    sections,
    (ri) => mats[ri] ?? M.Main,
    (ri, p, side) => (ri >= 3 ? topUV(p[0], p[2]) : sideUV(side, p[1], -0.35, 0.36, p[2])),
    frontUV,
    rearUV,
    { quad: 5, edges: [2, 7], y0: -0.07, y1: 0.14, z0: -0.40, z1: 0.10 }
  );

  b.box(M.Metal, -0.32, 0.32, -0.344, -0.336, -1.30, 1.12);

  // Glasshouse: a dark cabin shell under a body-coloured roof skin.
  const glass = [
    section(-1.22, [[0, 0.180], [0.06, 0.180], [0.09, 0.192], [0.07, 0.206], [0, 0.208]]),
    section(-0.94, [[0, 0.184], [0.13, 0.184], [0.17, 0.232], [0.13, 0.272], [0, 0.275]]),
    section(-0.62, [[0, 0.194], [0.20, 0.194], [0.25, 0.290], [0.19, 0.342], [0, 0.345]]),
    section(0.10, [[0, 0.194], [0.21, 0.194], [0.26, 0.295], [0.20, 0.350], [0, 0.353]]),
    section(0.42, [[0, 0.190], [0.19, 0.190], [0.23, 0.270], [0.17, 0.312], [0, 0.315]]),
    section(0.62, [[0, 0.175], [0.12, 0.175], [0.15, 0.200], [0.11, 0.222], [0, 0.224]]),
  ];
  loft(
    b,
    glass,
    (ri) => (ri === 0 ? M.Metal : M.AirIntake),
    (ri, p, side) => (ri >= 2 ? roofUV(p[0], p[2]) : sideUV(side, p[1], 0.17, 0.38, p[2])),
    frontUV,
    rearUV
  );

  // Roof skin.
  const roof = [
    section(-0.70, [[0, 0.330], [0.10, 0.330], [0.14, 0.345], [0.10, 0.360], [0, 0.361]]),
    section(-0.58, [[0, 0.338], [0.16, 0.338], [0.20, 0.352], [0.16, 0.370], [0, 0.371]]),
    section(0.34, [[0, 0.338], [0.16, 0.338], [0.20, 0.352], [0.16, 0.372], [0, 0.373]]),
    section(0.46, [[0, 0.324], [0.12, 0.324], [0.15, 0.336], [0.11, 0.350], [0, 0.351]]),
  ];
  loft(
    b,
    roof,
    () => M.Main,
    (ri, p, side) => (ri >= 1 ? roofUV(p[0], p[2]) : sideUV(side, p[1], 0.17, 0.38, p[2])),
    frontUV,
    rearUV
  );

  // Pillars.
  mirrorBoth((sgn) => {
    b.beam(M.Main, [sgn * 0.232, 0.205, 0.620], [sgn * 0.195, 0.360, 0.450], 0.022, 0.020, [0.5, 0.5]);
    b.box(M.Main, sgn * 0.228, sgn * 0.258, 0.222, 0.348, 0.030, 0.070);
    b.beam(M.Main, [sgn * 0.196, 0.356, -0.560], [sgn * 0.150, 0.212, -0.960], 0.022, 0.018, [0.5, 0.5]);
    b.box(M.Main, sgn * 0.238, sgn * 0.266, 0.200, 0.240, -0.300, 0.500);
  });

  // Bonnet scoop and louvres.
  b.box(M.AirIntake, -0.13, 0.13, 0.135, 0.175, 0.84, 1.14);
  b.box(M.Metal, -0.14, 0.14, 0.168, 0.180, 0.82, 0.86);
  mirrorBoth((sgn) => {
    for (let i = 0; i < 3; i++) {
      b.box(M.AirIntake, sgn * 0.24, sgn * 0.38, 0.135, 0.145, 0.80 + i * 0.09, 0.845 + i * 0.09);
    }
    b.box(M.AirIntake, sgn * 0.50, sgn * 0.548, 0.060, 0.120, 0.60, 0.82);
  });

  // Front: wide grille, quad headlights and chrome bumper.
  b.box(M.AirIntake, -0.19, 0.19, -0.180, -0.060, 1.640, 1.653);
  mirrorBoth((sgn) => {
    b.ringZ(M.Metal, 1.650, sgn * 0.115, -0.030, 0.050, 0.042, 0.038, 0.032, 10);
    b.discZ(M.AirIntake, 1.651, sgn * 0.115, -0.030, 0.036, 0.030, 10, 1);
    b.ringZ(M.Metal, 1.646, sgn * 0.255, -0.060, 0.046, 0.038, 0.034, 0.028, 10);
    b.discZ(M.AirIntake, 1.647, sgn * 0.255, -0.060, 0.032, 0.026, 10, 1);
    b.box(M.Metal, sgn * 0.06, sgn * 0.30, -0.215, -0.180, 1.594, 1.646);
    b.box(M.AirIntake, sgn * 0.21, sgn * 0.30, -0.150, -0.095, 1.647, 1.654);
  });

  // Rear: tail panel, wide lights, ducktail and bumper.
  b.box(M.AirIntake, -0.26, 0.26, -0.070, 0.020, -1.910, -1.898);
  mirrorBoth((sgn) => {
    b.box(M.BrakeLight, sgn * 0.07, sgn * 0.23, -0.045, -0.005, -1.918, -1.906);
    b.box(M.Metal, sgn * 0.08, sgn * 0.28, -0.230, -0.190, -1.906, -1.884);
  });
  b.box(M.Main, -0.29, 0.29, 0.128, 0.178, -1.72, -1.60, (x, y, z) => topUV(x, z));

  // Mirrors and door handles.
  mirrorBoth((sgn) => {
    b.beam(M.Metal, [sgn * 0.30, 0.290, 0.50], [sgn * 0.39, 0.315, 0.48], 0.008, 0.008, [0.5, 0.5]);
    b.box(M.Main, sgn * 0.35, sgn * 0.44, 0.295, 0.330, 0.45, 0.53, (x, y, z) => topUV(x, z));
  });

  // Sil exhaust tips under the rear valance.
  mirrorBoth((sgn) => {
    b.box(M.Metal, sgn * 0.10, sgn * 0.17, -0.300, -0.260, -1.93, -1.87);
  });

  return b;
}

/* ---------------------------------------------------------------- exports */

const BUILDERS = [
  ["BodyComet", buildComet],
  ["BodyRaptor", buildRaptor],
  ["BodyBrawler", buildBrawler],
  ["BodySting", buildSting],
];

function build(bodyFn) {
  return bodyFn();
}

function makeGlb() {
  const bins = [];
  let binLength = 0;
  const bufferViews = [];
  const accessors = [];
  const meshes = [];
  const nodes = [];

  function addBufferView(buf, target) {
    while (binLength % 4 !== 0) {
      bins.push(Buffer.from([0]));
      binLength++;
    }
    const offset = binLength;
    bins.push(buf);
    binLength += buf.length;
    bufferViews.push({ buffer: 0, byteOffset: offset, byteLength: buf.length, ...(target ? { target } : {}) });
    return bufferViews.length - 1;
  }

  BUILDERS.forEach(([name, fn]) => {
    const b = build(fn);
    const prims = [];
    for (let m = 0; m < MATERIALS.length; m++) {
      const part = b.parts[m];
      if (!part.idx.length) continue;
      const pos = new Float32Array(part.pos);
      const nor = new Float32Array(part.nor);
      const uv = new Float32Array(part.uv);
      const idx = new Uint32Array(part.idx);
      const posView = addBufferView(Buffer.from(pos.buffer), 34962);
      const norView = addBufferView(Buffer.from(nor.buffer), 34962);
      const uvView = addBufferView(Buffer.from(uv.buffer), 34962);
      const idxView = addBufferView(Buffer.from(idx.buffer), 34963);
      const min = [Infinity, Infinity, Infinity];
      const max = [-Infinity, -Infinity, -Infinity];
      for (let i = 0; i < pos.length; i += 3) {
        for (let k = 0; k < 3; k++) {
          if (pos[i + k] < min[k]) min[k] = pos[i + k];
          if (pos[i + k] > max[k]) max[k] = pos[i + k];
        }
      }
      accessors.push({ bufferView: posView, componentType: 5126, count: pos.length / 3, type: "VEC3", min, max });
      const posAcc = accessors.length - 1;
      accessors.push({ bufferView: norView, componentType: 5126, count: nor.length / 3, type: "VEC3" });
      const norAcc = accessors.length - 1;
      accessors.push({ bufferView: uvView, componentType: 5126, count: uv.length / 2, type: "VEC2" });
      const uvAcc = accessors.length - 1;
      accessors.push({ bufferView: idxView, componentType: 5125, count: idx.length, type: "SCALAR" });
      const idxAcc = accessors.length - 1;
      prims.push({
        attributes: { POSITION: posAcc, NORMAL: norAcc, TEXCOORD_0: uvAcc },
        indices: idxAcc,
        material: m,
        mode: 4,
      });
    }
    meshes.push({ name, primitives: prims });
    nodes.push({ name, mesh: meshes.length - 1 });
  });

  while (binLength % 4 !== 0) {
    bins.push(Buffer.from([0]));
    binLength++;
  }
  const bin = Buffer.concat(bins);
  const gltf = {
    asset: { version: "2.0", generator: "PolyTrack car model builder" },
    scene: 0,
    scenes: [{ nodes: nodes.map((_, i) => i) }],
    nodes,
    meshes,
    materials: MATERIALS.map((m) => ({
      name: m.name,
      pbrMetallicRoughness: {
        baseColorFactor: m.base,
        metallicFactor: m.metal || 0,
        roughnessFactor: m.rough,
      },
    })),
    buffers: [{ byteLength: bin.length }],
    bufferViews,
    accessors,
  };
  let json = Buffer.from(JSON.stringify(gltf), "utf8");
  while (json.length % 4 !== 0) json = Buffer.concat([json, Buffer.from(" ")]);
  const header = Buffer.alloc(12);
  header.writeUInt32LE(0x46546c67, 0);
  header.writeUInt32LE(2, 4);
  header.writeUInt32LE(12 + 8 + json.length + 8 + bin.length, 8);
  const jsonHeader = Buffer.alloc(8);
  jsonHeader.writeUInt32LE(json.length, 0);
  jsonHeader.writeUInt32LE(0x4e4f534a, 4);
  const binHeader = Buffer.alloc(8);
  binHeader.writeUInt32LE(bin.length, 0);
  binHeader.writeUInt32LE(0x004e4942, 4);
  return Buffer.concat([header, jsonHeader, json, binHeader, bin]);
}

const glb = makeGlb();

/* Guard: every model must stay inside the standard body's bounds. */
{
  const jsonLength = glb.readUInt32LE(12);
  const gltf = JSON.parse(glb.toString("utf8", 20, 20 + jsonLength));
  for (const mesh of gltf.meshes) {
    for (const prim of mesh.primitives) {
      const a = gltf.accessors[prim.attributes.POSITION];
      const bad = [
        a.min[0] < -CAR.x, a.max[0] > CAR.x,
        a.min[1] < CAR.yMin, a.max[1] > CAR.yMax,
        a.min[2] < CAR.zMin, a.max[2] > CAR.zMax,
      ];
      if (bad.some(Boolean)) {
        throw new Error(
          `${mesh.name} leaves the standard car's bounds: ` +
          `${JSON.stringify(a.min)} .. ${JSON.stringify(a.max)} (car ${JSON.stringify(CAR)})`
        );
      }
    }
  }
}

fs.writeFileSync(OUT, glb);
const size = fs.statSync(OUT).size;
console.log(`wrote ${path.relative(process.cwd(), OUT)} (${size} bytes)`);
