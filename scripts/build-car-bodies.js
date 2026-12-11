#!/usr/bin/env node
/*
 * Builds models/car-bodies.glb: four low-poly car bodies for the Body tab.
 *
 * Every body uses the game's own chassis envelope and wheelbase, so handling
 * and collision stay identical to the standard car:
 *   x +-0.701, y -0.344..0.380, z -1.945..1.654
 *   front wheels z 1.3478, rear wheels z -1.52686, y 0.27, radius 0.33
 *
 * Body 0 (the standard car) comes from models/car.glb and is not built here.
 * Bodies 1-4 are named BodyVan, BodyPickup, BodyHatchback, BodySupercar.
 *
 * Paint uses the game's UV conventions: the side strips around u 0.05-0.15
 * (left) and 0.50-0.60 (right) carry the door livery, the bonnet livery sits
 * at u 0.25-0.40 / v 0.62-0.80 and the roof livery at u 0.75-0.88 /
 * v 0.19-0.31. New panels sample those same regions so paint, patterns and
 * the number/name livery keep working on every shape.
 */
const fs = require("fs");
const path = require("path");

const OUT = path.join(__dirname, "..", "models", "car-bodies.glb");

const X_MAX = 0.701;
const Z_FRONT = 1.64;
const Z_REAR = -1.92;
const Y_BOTTOM = -0.32;
const Y_TOP = 0.375;

const MATERIALS = [
  { name: "Main", base: [1, 1, 1, 1], rough: 0.42, metal: 0 },
  { name: "AirIntake", base: [0.02, 0.022, 0.026, 1], rough: 0.7, metal: 0 },
  { name: "Metal", base: [0.19, 0.2, 0.22, 1], rough: 0.38, metal: 0.15 },
  { name: "BrakeLight", base: [0.55, 0.02, 0.015, 1], rough: 0.5, metal: 0, emissive: [0.25, 0, 0] },
  { name: "Headlight", base: [0.92, 0.9, 0.76, 1], rough: 0.25, metal: 0, emissive: [0.22, 0.21, 0.15] },
  { name: "Indicator", base: [0.95, 0.36, 0.02, 1], rough: 0.4, metal: 0, emissive: [0.25, 0.07, 0] },
];
const MAT = Object.fromEntries(MATERIALS.map((m, i) => [m.name, i]));

function clamp01(v) {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

/** Side panel UV in the game's door strips (upright livery on both sides). */
function sideUV(left, y, y0, y1, z) {
  const h = clamp01((y - y0) / Math.max(0.001, y1 - y0));
  const t = clamp01((z - Z_REAR) / (Z_FRONT - Z_REAR));
  return left ? [0.046 + 0.102 * h, 0.02 + 0.93 * t] : [0.597 - 0.102 * h, 0.93 - 0.93 * t];
}

/** Top panel UV in the bonnet, roof and rear-deck regions. */
function topUV(x, z) {
  const tx = clamp01((x + 0.72) / 1.44);
  if (z > 0.62) return [0.252 + 0.146 * tx, 0.625 + 0.175 * clamp01((Z_FRONT - z) / 1.02)];
  if (z > -0.95) return [0.752 + 0.126 * tx, 0.192 + 0.116 * clamp01((0.62 - z) / 1.57)];
  return [0.252 + 0.138 * tx, 0.012 + 0.2 * clamp01((-0.95 - z) / 0.97)];
}

/** Top panel UV that stays in the roof paint region for the full length. */
function roofUV(x, z) {
  const tx = clamp01((x + 0.72) / 1.44);
  return [0.782 + 0.073 * tx, 0.226];
}

function frontUV(x, y) {
  return [0.26 + 0.13 * clamp01((x + 0.72) / 1.44), 0.625 + 0.17 * clamp01((y + 0.33) / 0.7)];
}

function rearUV(x, y) {
  return [0.26 + 0.13 * clamp01((x + 0.72) / 1.44), 0.015 + 0.2 * clamp01((y + 0.33) / 0.7)];
}

class Builder {
  constructor() {
    this.parts = new Map();
    for (let i = 0; i < MATERIALS.length; i++) this.parts.set(i, { pos: [], uv: [], idx: [], count: 0 });
  }

  part(mat) {
    const p = this.parts.get(MAT[mat]);
    if (!p) throw new Error("Unknown material " + mat);
    return p;
  }

  tri(mat, a, b, c, ua, ub, uc) {
    const p = this.part(mat);
    const base = p.count;
    p.pos.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]);
    p.uv.push(ua[0], ua[1], ub[0], ub[1], uc[0], uc[1]);
    p.idx.push(base, base + 1, base + 2);
    p.count += 3;
  }

  /** Quad corners in perimeter order p0-p1-p2-p3. */
  quad(mat, p0, p1, p2, p3, u0, u1, u2, u3) {
    this.tri(mat, p0, p1, p2, u0, u1, u2);
    this.tri(mat, p0, p2, p3, u0, u2, u3);
  }

  box(mat, x0, x1, y0, y1, z0, z1, uv) {
    const u = uv || [0.5, 0.5];
    const p = (x, y, z) => [x, y, z];
    // +z
    this.quad(mat, p(x0, y0, z1), p(x1, y0, z1), p(x1, y1, z1), p(x0, y1, z1), u, u, u, u);
    // -z
    this.quad(mat, p(x1, y0, z0), p(x0, y0, z0), p(x0, y1, z0), p(x1, y1, z0), u, u, u, u);
    // +x
    this.quad(mat, p(x1, y0, z0), p(x1, y0, z1), p(x1, y1, z1), p(x1, y1, z0), u, u, u, u);
    // -x
    this.quad(mat, p(x0, y0, z1), p(x0, y0, z0), p(x0, y1, z0), p(x0, y1, z1), u, u, u, u);
    // +y
    this.quad(mat, p(x0, y1, z1), p(x1, y1, z1), p(x1, y1, z0), p(x0, y1, z0), u, u, u, u);
    // -y
    this.quad(mat, p(x0, y0, z0), p(x1, y0, z0), p(x1, y0, z1), p(x0, y0, z1), u, u, u, u);
  }

  /** A flat vertical panel at fixed x (used for windows and side details). */
  side(mat, x, y0, y1, z0, z1) {
    const u = [0.5, 0.5];
    const left = x < 0;
    const u0 = sideUV(left, y0, y0, y1, z0);
    const u1 = sideUV(left, y0, y0, y1, z1);
    const u2 = sideUV(left, y1, y0, y1, z1);
    const u3 = sideUV(left, y1, y0, y1, z0);
    if (left) {
      this.quad(mat, [x, y0, z1], [x, y0, z0], [x, y1, z0], [x, y1, z1], u1, u0, u3, u2);
    } else {
      this.quad(mat, [x, y0, z0], [x, y0, z1], [x, y1, z1], [x, y1, z0], u0, u1, u2, u3);
    }
  }

  /** Flat vertical panel at fixed z (grille, lights, tailgates). */
  face(mat, z, x0, x1, y0, y1, uv) {
    const u = uv || [0.5, 0.5];
    if (z > 0) this.quad(mat, [x0, y0, z], [x1, y0, z], [x1, y1, z], [x0, y1, z], u, u, u, u);
    else this.quad(mat, [x1, y0, z], [x0, y0, z], [x0, y1, z], [x1, y1, z], u, u, u, u);
  }

  /** A sloped panel between two z/y edges, at one x or across a width. */
  slope(mat, x0, x1, z0, y0, z1, y1, uv0, uv1, uv2, uv3) {
    this.quad(
      mat,
      [x0, y0, z0],
      [x1, y0, z0],
      [x1, y1, z1],
      [x0, y1, z1],
      uv0 || [0.5, 0.5],
      uv1 || [0.5, 0.5],
      uv2 || [0.5, 0.5],
      uv3 || [0.5, 0.5]
    );
  }
}

function section(z, w, y0, y1, o) {
  o = o || {};
  return {
    z,
    w,
    y0,
    y1,
    top: o.top === undefined ? 0.82 : o.top,
    bot: o.bot === undefined ? 0.8 : o.bot,
    ch: o.ch === undefined ? Math.min(0.06, (y1 - y0) * 0.22) : o.ch,
    mat: o.mat || "Main",
  };
}

function sectionPoints(s) {
  const { w, y0, y1, top, bot, ch } = s;
  return [
    [-w * bot, y0],
    [-w, y0 + ch],
    [-w, y1 - ch],
    [-w * top, y1],
    [w * top, y1],
    [w, y1 - ch],
    [w, y0 + ch],
    [w * bot, y0],
  ];
}

const SIDE_EDGES = [1, 5];
const TOP_EDGES = [2, 3, 4];
const BOTTOM_EDGES = [0, 6, 7];

/** Loft a closed cross-section along z. */
function loft(b, sections, topUv) {
  for (let i = 0; i < sections.length - 1; i++) {
    const s0 = sections[i];
    const s1 = sections[i + 1];
    const p0 = sectionPoints(s0);
    const p1 = sectionPoints(s1);
    for (let e = 0; e < 8; e++) {
      const a = e;
      const c = (e + 1) % 8;
      const isSide = SIDE_EDGES.includes(e);
      const isTop = TOP_EDGES.includes(e);
      const mat = isSide || isTop ? "Main" : "Metal";
      const v0 = [p0[a][0], p0[a][1], s0.z];
      const v1 = [p0[c][0], p0[c][1], s0.z];
      const v2 = [p1[c][0], p1[c][1], s1.z];
      const v3 = [p1[a][0], p1[a][1], s1.z];
      if (mat === "Main") {
        const u = (p, z, side) => {
          if (isTop) return (topUv || topUV)(p[0], z);
          const y = p[1];
          const left = p[0] < 0;
          return sideUV(left, y, s0.y0, s0.y1, z);
        };
        const u0 = u(v0, s0.z, isSide);
        const u1 = u(v1, s0.z, isSide);
        const u2 = u(v2, s1.z, isSide);
        const u3 = u(v3, s1.z, isSide);
        b.quad(mat, v0, v1, v2, v3, u0, u1, u2, u3);
      } else {
        const u = [0.5, 0.5];
        b.quad(mat, v0, v1, v2, v3, u, u, u, u);
      }
    }
  }

  // End caps.
  const front = sections[sections.length - 1];
  const rear = sections[0];
  const cap = (s, z, isFront) => {
    const pts = sectionPoints(s);
    const cy = (s.y0 + s.y1) / 2;
    const center = [0, cy, z];
    const uc = isFront ? frontUV(0, cy) : rearUV(0, cy);
    for (let e = 0; e < 8; e++) {
      const a = pts[e];
      const c = pts[(e + 1) % 8];
      const pa = [a[0], a[1], z];
      const pc = [c[0], c[1], z];
      const ua = isFront ? frontUV(pa[0], pa[1]) : rearUV(pa[0], pa[1]);
      const ucc = isFront ? frontUV(pc[0], pc[1]) : rearUV(pc[0], pc[1]);
      if (isFront) b.tri("Main", pa, pc, center, ua, ucc, uc);
      else b.tri("Main", pc, pa, center, ucc, ua, uc);
    }
  };
  cap(front, front.z, true);
  cap(rear, rear.z, false);
}


function doorHandles(b, x, z, y) {
  b.box("Metal", x - 0.012, x + 0.012, y, y + 0.018, z - 0.075, z + 0.075);
}

/* ------------------------------------------------------------------ van */

function buildVan(b) {
  const w = 0.675;
  const secs = [
    section(-1.9, 0.6, -0.28, 0.33, { top: 0.93, bot: 0.9, ch: 0.025 }),
    section(-1.82, 0.67, -0.31, 0.352, { top: 0.95, bot: 0.92, ch: 0.025 }),
    section(-1.6, 0.685, -0.32, 0.36, { top: 0.96, bot: 0.94, ch: 0.02 }),
    section(-0.4, 0.69, -0.32, 0.362, { top: 0.96, bot: 0.94, ch: 0.02 }),
    section(0.55, 0.69, -0.32, 0.362, { top: 0.95, bot: 0.94, ch: 0.02 }),
    section(1.2, 0.68, -0.31, 0.365, { top: 0.96, bot: 0.94, ch: 0.02 }),
    section(1.36, 0.665, -0.3, 0.345, { top: 0.9, bot: 0.94, ch: 0.025 }),
    section(1.52, 0.64, -0.29, 0.24, { top: 0.84, bot: 0.94, ch: 0.03 }),
    section(1.64, 0.59, -0.27, 0.14, { top: 0.8, bot: 0.94, ch: 0.025 }),
  ];
  loft(b, secs, roofUV);

  // Windscreen: wide, steep and upright, in front of the flat cargo box.
  b.slope(
    "AirIntake",
    -0.585,
    0.585,
    1.3,
    0.372,
    1.6,
    0.17,
    [0.5, 0.5],
    [0.5, 0.5],
    [0.5, 0.5],
    [0.5, 0.5]
  );
  // A short bonnet lip behind the nose, framed by the screen.
  b.box("Main", -0.58, 0.58, 0.13, 0.16, 1.6, 1.645);
  // Front door glass and a small rear cargo window per side.
  for (const s of [-1, 1]) {
    const x = s * 0.697;
    b.side("AirIntake", x, 0.155, 0.34, 0.28, 1.28);
    b.side("AirIntake", x, 0.17, 0.29, -1.55, -0.95);
    // Door seams.
    b.side("Metal", s * 0.691, -0.05, 0.335, 0.26, 0.272);
    b.side("Metal", s * 0.691, -0.05, 0.335, -0.58, -0.568);
    doorHandles(b, s * 0.689, 0.24, 0.1);
    // Sliding-door handle at the rear edge.
    b.box("Metal", s * 0.689 - 0.012, s * 0.689 + 0.012, 0.1, 0.118, -0.7, -0.58);
  }

  // Bumpers and rocker panels.
  b.box("Metal", -0.69, 0.69, -0.27, -0.13, 1.58, 1.645);
  b.box("Metal", -0.69, 0.69, -0.27, -0.13, -1.925, -1.84);
  for (const s of [-1, 1]) b.box("Metal", s * 0.665, s * 0.7, -0.32, -0.24, -1.55, 1.25);

  // Grille, rectangular headlights and indicators.
  b.face("AirIntake", 1.652, -0.42, 0.42, -0.1, 0.07);
  for (const s of [-1, 1]) {
    b.face("Headlight", 1.65, s * 0.28, s * 0.5, 0.0, 0.09);
    b.face("Indicator", 1.65, s * 0.52, s * 0.585, 0.02, 0.09);
  }
  // Vertical rear lights.
  for (const s of [-1, 1]) {
    b.face("BrakeLight", -1.906, s * 0.42, s * 0.55, 0.1, 0.3);
    b.face("Indicator", -1.906, s * 0.42, s * 0.55, 0.02, 0.08);
  }

  // Roof rails, mirrored.
  for (const s of [-1, 1]) {
    b.box("Metal", s * 0.5 - 0.022, s * 0.5 + 0.022, 0.36, 0.378, -1.7, 0.45);
    b.box("Metal", s * 0.5 - 0.022, s * 0.5 + 0.022, 0.345, 0.36, 0.45, 0.62);
  }

  // Side mirrors on short stalks.
  for (const s of [-1, 1]) {
    b.box("Metal", s * 0.675, s * 0.701, 0.23, 0.25, 0.86, 0.94);
    b.box("Main", s * 0.675, s * 0.701, 0.23, 0.31, 0.84, 0.95);
  }

  // Low roof vent, a small van detail.
  b.box("Metal", -0.18, 0.18, 0.362, 0.371, -0.55, -0.25);
}

/* --------------------------------------------------------------- pickup */

function buildPickup(b) {
  // Lower body: bed walls and sills, all below the cab beltline.
  const lower = [
    section(-1.9, 0.64, -0.28, 0.04, { top: 0.9, bot: 0.9, ch: 0.025 }),
    section(-1.8, 0.69, -0.31, 0.07, { top: 0.95, bot: 0.94, ch: 0.025 }),
    section(-0.15, 0.69, -0.32, 0.08, { top: 0.95, bot: 0.94, ch: 0.025 }),
    section(0.15, 0.69, -0.32, 0.09, { top: 0.95, bot: 0.94, ch: 0.025 }),
    section(1.0, 0.68, -0.32, 0.1, { top: 0.93, bot: 0.94, ch: 0.03 }),
    section(1.3, 0.66, -0.3, 0.11, { top: 0.88, bot: 0.94, ch: 0.04 }),
    section(1.55, 0.63, -0.28, 0.12, { top: 0.84, bot: 0.94, ch: 0.04 }),
    section(1.63, 0.58, -0.26, 0.11, { top: 0.8, bot: 0.94, ch: 0.03 }),
  ];
  loft(b, lower);

  // Cab: short, upright, with a flat roof and a sloped windscreen.
  const cab = [
    section(-0.12, 0.61, 0.06, 0.35, { top: 0.9, bot: 0.9, ch: 0.03, mat: "Main" }),
    section(0.5, 0.64, 0.06, 0.365, { top: 0.92, bot: 0.9, ch: 0.03 }),
    section(0.9, 0.63, 0.07, 0.345, { top: 0.9, bot: 0.9, ch: 0.035 }),
    section(1.16, 0.615, 0.08, 0.22, { top: 0.86, bot: 0.9, ch: 0.04 }),
  ];
  loft(b, cab);

  // Windscreen and cab glass.
  b.slope("AirIntake", -0.585, 0.585, 0.86, 0.34, 1.17, 0.2, [0.5, 0.5], [0.5, 0.5], [0.5, 0.5], [0.5, 0.5]);
  for (const s of [-1, 1]) {
    const x = s * 0.648;
    b.side("AirIntake", x, 0.145, 0.33, 0.18, 0.86);
    b.side("AirIntake", x, 0.16, 0.31, -0.11, -0.02);
    b.side("Metal", s * 0.647, 0.06, 0.34, 0.11, 0.12);
  }
  // Rear cab window.
  b.face("AirIntake", -0.126, -0.5, 0.5, 0.16, 0.31);

  // Open bed: dark floor with rails around it.
  b.box("AirIntake", -0.57, 0.57, 0.065, 0.075, -1.82, -0.18);
  for (const s of [-1, 1]) {
    b.box("AirIntake", s * 0.56, s * 0.67, 0.07, 0.11, -1.82, -0.18);
    b.box("Main", s * 0.655, s * 0.7, 0.08, 0.13, -1.82, -0.18);
    b.box("Metal", s * 0.66, s * 0.7, 0.13, 0.15, -1.8, -0.2);
  }
  b.face("Main", -1.9, -0.64, 0.64, 0.04, 0.13, rearUV(0, 0.08));
  b.box("AirIntake", -0.56, 0.56, 0.04, 0.06, -1.9, -1.82);
  for (const s of [-1, 1]) b.box("Metal", s * 0.5 - 0.02, s * 0.5 + 0.02, 0.13, 0.15, -1.82, -1.8);

  // Sport bar behind the cab.
  for (const s of [-1, 1]) {
    b.box("Metal", s * 0.53 - 0.025, s * 0.53 + 0.025, 0.08, 0.34, -0.2, -0.15);
  }
  b.box("Metal", -0.55, 0.55, 0.32, 0.35, -0.2, -0.14);

  // Cab roof lamp bar.
  b.box("Metal", -0.48, 0.48, 0.35, 0.368, 0.5, 0.6);
  for (const x of [-0.34, -0.11, 0.12, 0.35]) {
    b.box("Indicator", x - 0.055, x + 0.055, 0.368, 0.38, 0.54, 0.59);
  }

  // Bumpers, grille, round headlights and amber indicators.
  b.box("Metal", -0.69, 0.69, -0.27, -0.14, 1.57, 1.645);
  b.box("Metal", -0.67, 0.67, -0.28, -0.15, -1.925, -1.87);
  b.face("AirIntake", 1.652, -0.34, 0.34, -0.06, 0.09);
  for (const s of [-1, 1]) {
    b.face("Headlight", 1.65, s * 0.36, s * 0.5, 0.0, 0.1);
    b.face("Indicator", 1.65, s * 0.52, s * 0.58, 0.01, 0.085);
    b.face("BrakeLight", -1.906, s * 0.52, s * 0.63, 0.06, 0.19);
  }
  // Side steps.
  for (const s of [-1, 1]) b.box("Metal", s * 0.68, s * 0.701, -0.28, -0.24, -0.05, 1.15);
}

/* ------------------------------------------------------------ hatchback */

function buildHatchback(b) {
  const lower = [
    section(-1.88, 0.61, -0.28, 0.12, { top: 0.88, bot: 0.92, ch: 0.04 }),
    section(-1.7, 0.67, -0.31, 0.14, { top: 0.92, bot: 0.94, ch: 0.04 }),
    section(-1.1, 0.685, -0.32, 0.145, { top: 0.94, bot: 0.94, ch: 0.035 }),
    section(0.2, 0.69, -0.32, 0.15, { top: 0.94, bot: 0.94, ch: 0.035 }),
    section(0.9, 0.675, -0.31, 0.14, { top: 0.9, bot: 0.94, ch: 0.04 }),
    section(1.3, 0.65, -0.3, 0.12, { top: 0.86, bot: 0.94, ch: 0.045 }),
    section(1.58, 0.6, -0.27, 0.09, { top: 0.8, bot: 0.94, ch: 0.035 }),
  ];
  loft(b, lower);

  // Greenhouse: tall, rounded, with a nearly vertical hatch at the back.
  const glass = [
    section(-1.42, 0.52, 0.1, 0.29, { top: 0.82, bot: 0.9, ch: 0.04 }),
    section(-1.22, 0.585, 0.1, 0.355, { top: 0.84, bot: 0.9, ch: 0.035 }),
    section(-1.0, 0.615, 0.11, 0.37, { top: 0.86, bot: 0.9, ch: 0.03 }),
    section(-0.35, 0.625, 0.11, 0.37, { top: 0.85, bot: 0.9, ch: 0.03 }),
    section(0.45, 0.62, 0.11, 0.37, { top: 0.85, bot: 0.9, ch: 0.03 }),
    section(0.9, 0.605, 0.12, 0.34, { top: 0.84, bot: 0.9, ch: 0.035 }),
    section(1.14, 0.59, 0.12, 0.2, { top: 0.8, bot: 0.9, ch: 0.04 }),
  ];
  loft(b, glass);

  // Hatch glass on the sloped rear, windscreen at the front.
  b.slope("AirIntake", -0.5, 0.5, -1.43, 0.3, -1.68, 0.16, [0.5, 0.5], [0.5, 0.5], [0.5, 0.5], [0.5, 0.5]);
  b.slope("AirIntake", -0.57, 0.57, 0.86, 0.345, 1.15, 0.2, [0.5, 0.5], [0.5, 0.5], [0.5, 0.5], [0.5, 0.5]);

  // Side windows with a B pillar, a C pillar and a rear quarter light.
  for (const s of [-1, 1]) {
    const x = s * 0.635;
    b.side("AirIntake", x, 0.17, 0.33, 0.2, 0.86);
    b.side("AirIntake", x, 0.17, 0.33, -0.32, 0.12);
    b.side("AirIntake", x, 0.17, 0.33, -1.18, -0.42);
    b.side("Metal", s * 0.634, 0.12, 0.36, 0.12, 0.14);
    b.side("Metal", s * 0.634, 0.12, 0.36, -0.44, -0.4);

    b.side("Metal", s * 0.682, -0.05, 0.16, 0.2, 0.215);
    b.side("Metal", s * 0.682, -0.05, 0.16, -0.33, -0.315);
    doorHandles(b, s * 0.685, 0.0, 0.06);
    doorHandles(b, s * 0.685, -0.75, 0.06);
  }

  // Roof spoiler over the hatch.
  b.box("Main", -0.56, 0.56, 0.33, 0.375, -1.47, -1.36);
  b.box("Metal", -0.56, 0.56, 0.32, 0.335, -1.5, -1.47);
  // Tailgate panel below the hatch glass.
  b.face("Main", -1.69, -0.56, 0.56, 0.06, 0.17, rearUV(0, 0.12));

  // Bumpers, grille, lights.
  b.box("Metal", -0.69, 0.69, -0.27, -0.13, 1.58, 1.645);
  b.box("Metal", -0.68, 0.68, -0.28, -0.14, -1.92, -1.86);
  b.face("AirIntake", 1.652, -0.32, 0.32, -0.07, 0.06);
  for (const s of [-1, 1]) {
    b.face("Headlight", 1.65, s * 0.32, s * 0.5, 0.005, 0.08);
    b.face("Indicator", 1.65, s * 0.52, s * 0.58, 0.0, 0.055);
    b.face("BrakeLight", -1.912, s * 0.48, s * 0.6, 0.08, 0.18);
  }
  // Side mirrors.
  for (const s of [-1, 1]) {
    b.box("Metal", s * 0.63 - 0.02, s * 0.665, 0.235, 0.255, 0.8, 0.88);
    b.box("Main", s * 0.63 - 0.01, s * 0.69, 0.235, 0.305, 0.78, 0.89);
  }
}

/* -------------------------------------------------------------- supercar */

function buildSupercar(b) {
  const lower = [
    section(-1.9, 0.62, -0.28, 0.16, { top: 0.9, bot: 0.9, ch: 0.03 }),
    section(-1.75, 0.69, -0.31, 0.18, { top: 0.94, bot: 0.92, ch: 0.025 }),
    section(-1.25, 0.7, -0.32, 0.19, { top: 0.94, bot: 0.92, ch: 0.025 }),
    section(-0.5, 0.68, -0.32, 0.17, { top: 0.92, bot: 0.92, ch: 0.03 }),
    section(0.3, 0.66, -0.32, 0.15, { top: 0.9, bot: 0.92, ch: 0.03 }),
    section(0.95, 0.64, -0.31, 0.13, { top: 0.86, bot: 0.92, ch: 0.035 }),
    section(1.35, 0.61, -0.3, 0.09, { top: 0.82, bot: 0.92, ch: 0.035 }),
    section(1.6, 0.58, -0.28, 0.045, { top: 0.78, bot: 0.92, ch: 0.025 }),
  ];
  loft(b, lower);

  // Low cabin, set back, with a long nose and a fastback engine deck.
  const cabin = [
    section(-0.95, 0.52, 0.15, 0.235, { top: 0.78, bot: 0.85, ch: 0.03 }),
    section(-0.6, 0.56, 0.15, 0.285, { top: 0.8, bot: 0.85, ch: 0.03 }),
    section(-0.1, 0.57, 0.15, 0.3, { top: 0.8, bot: 0.85, ch: 0.03 }),
    section(0.45, 0.55, 0.15, 0.29, { top: 0.78, bot: 0.85, ch: 0.03 }),
    section(0.8, 0.52, 0.15, 0.19, { top: 0.74, bot: 0.85, ch: 0.03 }),
  ];
  loft(b, cabin);

  // Big, raked windscreen.
  b.slope("AirIntake", -0.5, 0.5, 0.45, 0.285, 0.84, 0.17, [0.5, 0.5], [0.5, 0.5], [0.5, 0.5], [0.5, 0.5]);
  // Side glass, quite shallow.
  for (const s of [-1, 1]) {
    b.side("AirIntake", s * 0.575, 0.19, 0.275, -0.5, 0.4);
    b.side("Metal", s * 0.574, 0.15, 0.285, 0.4, 0.42);
  }
  // Side air intakes, cut into the rear haunch.
  for (const s of [-1, 1]) {
    const x = s * 0.695;
    b.side("AirIntake", x, 0.02, 0.16, -0.95, -0.42);
    b.side("Metal", x + s * 0.002, 0.02, 0.16, -1.0, -0.95);
    b.side("Metal", x + s * 0.002, 0.02, 0.16, -0.42, -0.39);
  }

  // Rear wing, inside the standard car's height.
  for (const s of [-1, 1]) {
    b.box("Metal", s * 0.47 - 0.02, s * 0.47 + 0.02, 0.18, 0.355, -1.7, -1.64);
  }
  b.box("Metal", -0.66, 0.66, 0.33, 0.36, -1.86, -1.5);
  b.box("Main", -0.66, 0.66, 0.36, 0.378, -1.86, -1.5);
  b.box("Metal", -0.67, 0.67, 0.315, 0.332, -1.88, -1.48);

  // Front splitter, rear diffuser.
  b.box("Metal", -0.7, 0.7, -0.3, -0.24, 1.55, 1.655);
  b.box("Metal", -0.7, 0.7, -0.3, -0.25, -1.93, -1.82);
  for (const x of [-0.4, -0.14, 0.14, 0.4]) {
    b.box("Metal", x - 0.015, x + 0.015, -0.31, -0.2, -1.9, -1.8);
  }

  // Sharp nose, grille and slim lights.
  b.face("AirIntake", 1.652, -0.34, 0.34, -0.04, 0.035);
  for (const s of [-1, 1]) {
    b.face("Headlight", 1.65, s * 0.3, s * 0.5, 0.02, 0.06);
    b.face("Indicator", 1.65, s * 0.52, s * 0.57, 0.01, 0.045);
    b.face("BrakeLight", -1.912, s * 0.36, s * 0.58, 0.1, 0.145);
    b.face("AirIntake", -1.912, s * 0.36, s * 0.58, 0.0, 0.07);
  }
  // Small mirrors.
  for (const s of [-1, 1]) {
    b.box("Metal", s * 0.57 - 0.018, s * 0.6, 0.22, 0.24, 0.55, 0.63);
    b.box("Main", s * 0.57 - 0.01, s * 0.63, 0.22, 0.27, 0.53, 0.64);
  }
  // Engine cover slats.
  for (let i = 0; i < 4; i++) {
    b.box("AirIntake", -0.4, 0.4, 0.19, 0.2, -1.32 + i * 0.16, -1.27 + i * 0.16);
  }
}

/* ---------------------------------------------------------------- output */

function build(bodyFn) {
  const b = new Builder();
  bodyFn(b);
  return b;
}

function accessorFor(viewIndex, componentType, count, type, min, max, target) {
  const a = { bufferView: viewIndex, componentType, count, type };
  if (min) a.min = min;
  if (max) a.max = max;
  if (target) a.target = target;
  return a;
}

function makeGlb() {
  const bodies = [
    ["BodyVan", buildVan],
    ["BodyPickup", buildPickup],
    ["BodyHatchback", buildHatchback],
    ["BodySupercar", buildSupercar],
  ];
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

  bodies.forEach(([name, fn], bodyIndex) => {
    const b = build(fn);
    const prims = [];
    for (let m = 0; m < MATERIALS.length; m++) {
      const part = b.parts.get(m);
      if (part.count === 0) continue;
      const pos = new Float32Array(part.pos);
      const uv = new Float32Array(part.uv);
      const idx = new Uint32Array(part.idx);
      const posView = addBufferView(Buffer.from(pos.buffer), 34962);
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
      accessors.push(accessorFor(posView, 5126, pos.length / 3, "VEC3", min, max));
      const posAcc = accessors.length - 1;
      accessors.push(accessorFor(uvView, 5126, uv.length / 2, "VEC2"));
      const uvAcc = accessors.length - 1;
      accessors.push(accessorFor(idxView, 5125, idx.length, "SCALAR"));
      const idxAcc = accessors.length - 1;
      prims.push({ attributes: { POSITION: posAcc, TEXCOORD_0: uvAcc }, indices: idxAcc, material: m, mode: 4 });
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
    asset: { version: "2.0", generator: "PolyTrack body builder" },
    scene: 0,
    scenes: [{ nodes: nodes.map((_, i) => i) }],
    nodes,
    meshes,
    materials: MATERIALS.map((m) => ({
      name: m.name,
      pbrMetallicRoughness: {
        baseColorFactor: m.base,
        metallicFactor: m.metal || 0,
        roughnessFactor: m.rough === undefined ? 0.4 : m.rough,
      },
      ...(m.emissive ? { emissiveFactor: m.emissive } : {}),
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

fs.writeFileSync(OUT, makeGlb());
const size = fs.statSync(OUT).size;
console.log(`wrote ${path.relative(process.cwd(), OUT)} (${size} bytes)`);
