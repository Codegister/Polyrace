#!/usr/bin/env node
/*
 * Builds models/car-bodies.glb: four low-poly car bodies for the Body tab.
 *
 * Every body is one continuous mesh, like the standard car. A 13-point cross
 * section is lofted along z through 10-12 stations, so the nose tapers, the
 * roof curves, the beltline flares over the wheels and the greenhouse narrows
 * into the roof. The wheels stay the stock size; the lower body narrows at
 * each wheel and the beltline flares over the tire, so the tire looks embedded.
 *
 * The footprint stays close to the standard car:
 *   x +-0.70 (fender lips reach 0.80 at the rear wheels)
 *   y -0.33..0.54 (standard roof is 0.38)
 *   z -1.93..1.68 (standard is -1.945..1.654)
 *   front wheels z 1.3478, rear wheels z -1.52686, radius 0.3307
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

const Z_FRONT = 1.64;
const Z_REAR = -1.92;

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
    this.quad(mat, p(x0, y0, z1), p(x1, y0, z1), p(x1, y1, z1), p(x0, y1, z1), u, u, u, u);
    this.quad(mat, p(x1, y0, z0), p(x0, y0, z0), p(x0, y1, z0), p(x1, y1, z0), u, u, u, u);
    this.quad(mat, p(x1, y0, z0), p(x1, y0, z1), p(x1, y1, z1), p(x1, y1, z0), u, u, u, u);
    this.quad(mat, p(x0, y0, z1), p(x0, y0, z0), p(x0, y1, z0), p(x0, y1, z1), u, u, u, u);
    this.quad(mat, p(x0, y1, z1), p(x1, y1, z1), p(x1, y1, z0), p(x0, y1, z0), u, u, u, u);
    this.quad(mat, p(x0, y0, z0), p(x1, y0, z0), p(x1, y0, z1), p(x0, y0, z1), u, u, u, u);
  }

  /** A flat vertical panel at fixed x (used for windows and side details). */
  side(mat, x, y0, y1, z0, z1) {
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
}

/* ------------------------------------------------------- shaped body loft */

/**
 * One cross section of a car body, from the ground to the roof.
 *  wBot   bottom width        wSide  lower body width
 *  wBelt  beltline width      wGlass greenhouse width
 *  wRoof  flat roof width     y0/yBelt/yTop  bottom, beltline, roof heights
 *  glass  the top faces that lead to this section are glass
 */
function carSection(z, o) {
  return {
    z,
    wBot: o.wBot === undefined ? 0.56 : o.wBot,
    wSide: o.wSide === undefined ? 0.66 : o.wSide,
    wBelt: o.wBelt === undefined ? 0.68 : o.wBelt,
    wGlass: o.wGlass === undefined ? 0.30 : o.wGlass,
    wRoof: o.wRoof === undefined ? 0.26 : o.wRoof,
    y0: o.y0 === undefined ? -0.33 : o.y0,
    yBelt: o.yBelt === undefined ? 0.30 : o.yBelt,
    yTop: o.yTop === undefined ? 0.32 : o.yTop,
    ch: o.ch === undefined ? 0.02 : o.ch,
    ch2: o.ch2 === undefined ? 0.02 : o.ch2,
    ch3: o.ch3 === undefined ? 0.02 : o.ch3,
    glass: !!o.glass,
  };
}

function carSectionPoints(s) {
  const { wBot, wSide, wBelt, wGlass, wRoof, y0, yBelt, yTop, ch, ch2, ch3 } = s;
  return [
    [0, y0],
    [-wBot, y0],
    [-wSide, y0 + ch],
    [-wBelt, yBelt],
    [-wGlass, yBelt + ch2],
    [-wGlass, yTop - ch3],
    [-wRoof * 0.55, yTop],
    [wRoof * 0.55, yTop],
    [wGlass, yTop - ch3],
    [wGlass, yBelt + ch2],
    [wBelt, yBelt],
    [wSide, y0 + ch],
    [wBot, y0],
  ];
}

const BOTTOM_EDGES = [0, 1, 11, 12];
const TOP_EDGES = [5, 6, 7];

/** Loft the 13-point sections along z and cap the nose and tail. */
function carLoft(b, sections) {
  for (let i = 0; i < sections.length - 1; i++) {
    const s0 = sections[i];
    const s1 = sections[i + 1];
    const p0 = carSectionPoints(s0);
    const p1 = carSectionPoints(s1);
    for (let e = 0; e < 13; e++) {
      const a = e;
      const c = (e + 1) % 13;
      const v0 = [p0[a][0], p0[a][1], s0.z];
      const v1 = [p0[c][0], p0[c][1], s0.z];
      const v2 = [p1[c][0], p1[c][1], s1.z];
      const v3 = [p1[a][0], p1[a][1], s1.z];
      const isTop = TOP_EDGES.includes(e);
      const isBottom = BOTTOM_EDGES.includes(e);
      let mat = "Main";
      if (isBottom) mat = "Metal";
      if (isTop && s1.glass) mat = "AirIntake";
      if (mat === "Main") {
        let u0, u1, u2, u3;
        if (isTop) {
          const topFn = s0.yTop > 0.4 && s1.yTop > 0.4 ? roofUV : topUV;
          u0 = topFn(v0[0], s0.z);
          u1 = topFn(v1[0], s0.z);
          u2 = topFn(v2[0], s1.z);
          u3 = topFn(v3[0], s1.z);
        } else {
          u0 = sideUV(v0[0] < 0, v0[1], s0.y0, s0.yTop, s0.z);
          u1 = sideUV(v1[0] < 0, v1[1], s0.y0, s0.yTop, s0.z);
          u2 = sideUV(v2[0] < 0, v2[1], s1.y0, s1.yTop, s1.z);
          u3 = sideUV(v3[0] < 0, v3[1], s1.y0, s1.yTop, s1.z);
        }
        b.quad(mat, v0, v1, v2, v3, u0, u1, u2, u3);
      } else {
        const u = [0.5, 0.5];
        b.quad(mat, v0, v1, v2, v3, u, u, u, u);
      }
    }
  }

  const cap = (s, z, isFront) => {
    const pts = carSectionPoints(s);
    const cy = (s.y0 + s.yTop) / 2;
    const center = [0, cy, z];
    const uc = isFront ? frontUV(0, cy) : rearUV(0, cy);
    for (let e = 0; e < 13; e++) {
      const a = pts[e];
      const c = pts[(e + 1) % 13];
      const pa = [a[0], a[1], z];
      const pc = [c[0], c[1], z];
      const ua = isFront ? frontUV(pa[0], pa[1]) : rearUV(pa[0], pa[1]);
      const ucc = isFront ? frontUV(pc[0], pc[1]) : rearUV(pc[0], pc[1]);
      if (isFront) b.tri("Main", pa, pc, center, ua, ucc, uc);
      else b.tri("Main", pc, pa, center, ucc, ua, uc);
    }
  };
  cap(sections[sections.length - 1], sections[sections.length - 1].z, true);
  cap(sections[0], sections[0].z, false);
}

/* ---------------------------------------------------------- wheel arches */

const WHEEL_Y = -0.013;
const WHEEL_FRONT = 1.3478;
const WHEEL_REAR = -1.52686;

/** Dark wheel well behind the tire, a semicircle at fixed x. */
function wheelWell(b, side, z, r, x) {
  const px = side * (x || 0.605);
  const segs = 10;
  const u = [0.5, 0.5];
  const c = [px, WHEEL_Y, z];
  for (let i = 0; i < segs; i++) {
    const a0 = Math.PI * (i / segs);
    const a1 = Math.PI * ((i + 1) / segs);
    const p0 = [px, WHEEL_Y + r * Math.sin(a0), z + r * Math.cos(a0)];
    const p1 = [px, WHEEL_Y + r * Math.sin(a1), z + r * Math.cos(a1)];
    if (side < 0) b.tri("AirIntake", c, p0, p1, u, u, u);
    else b.tri("AirIntake", c, p1, p0, u, u, u);
  }
}

function addWells(b, x) {
  for (const s of [-1, 1]) {
    wheelWell(b, s, WHEEL_FRONT, 0.335, x);
    wheelWell(b, s, WHEEL_REAR, 0.335, x);
  }
}

function doorHandles(b, x, z, y) {
  b.box("Metal", x - 0.012, x + 0.012, y, y + 0.018, z - 0.075, z + 0.075);
}

/* ------------------------------------------------------------------ van */

function buildVan(b) {
  const roof = 0.62;
  const belt = 0.33;
  const secs = [
    carSection(-1.92, { wBot: 0.54, wSide: 0.62, wBelt: 0.64, wGlass: 0.30, wRoof: 0.26, yBelt: 0.28, yTop: 0.30 }),
    carSection(-1.86, { wBot: 0.56, wSide: 0.60, wBelt: 0.80, wGlass: 0.30, wRoof: 0.26, yBelt: 0.30, yTop: 0.32, glass: true }),
    carSection(-1.70, { wBot: 0.58, wSide: 0.60, wBelt: 0.80, wGlass: 0.62, wRoof: 0.58, yBelt: belt, yTop: roof }),
    carSection(-1.20, { wBot: 0.58, wSide: 0.60, wBelt: 0.80, wGlass: 0.62, wRoof: 0.58, yBelt: belt, yTop: roof }),
    carSection(-0.40, { wBot: 0.58, wSide: 0.66, wBelt: 0.68, wGlass: 0.62, wRoof: 0.58, yBelt: belt, yTop: roof }),
    carSection(0.55, { wBot: 0.58, wSide: 0.66, wBelt: 0.68, wGlass: 0.62, wRoof: 0.58, yBelt: belt, yTop: roof }),
    carSection(1.05, { wBot: 0.58, wSide: 0.66, wBelt: 0.68, wGlass: 0.62, wRoof: 0.58, yBelt: belt, yTop: roof }),
    carSection(1.25, { wBot: 0.58, wSide: 0.66, wBelt: 0.68, wGlass: 0.30, wRoof: 0.26, yBelt: 0.30, yTop: 0.32, glass: true }),
    carSection(1.56, { wBot: 0.56, wSide: 0.60, wBelt: 0.72, wGlass: 0.30, wRoof: 0.26, yBelt: 0.28, yTop: 0.30 }),
    carSection(1.62, { wBot: 0.54, wSide: 0.58, wBelt: 0.66, wGlass: 0.28, wRoof: 0.24, yBelt: 0.24, yTop: 0.26 }),
    carSection(1.64, { wBot: 0.52, wSide: 0.56, wBelt: 0.62, wGlass: 0.26, wRoof: 0.22, yBelt: 0.20, yTop: 0.22 }),
  ];
  carLoft(b, secs);
  addWells(b, 0.605);

  // Front door glass and a rear cargo window per side.
  for (const s of [-1, 1]) {
    const x = s * 0.622;
    b.side("AirIntake", x, 0.35, 0.60, 0.30, 1.00);
    b.side("AirIntake", x, 0.35, 0.60, -1.60, -0.90);
    b.side("Metal", s * 0.662, -0.05, 0.33, 0.28, 0.292);
    b.side("Metal", s * 0.662, -0.05, 0.33, -0.58, -0.568);
    doorHandles(b, s * 0.662, 0.24, 0.20);
    b.box("Metal", s * 0.662 - 0.012, s * 0.662 + 0.012, 0.20, 0.218, -0.70, -0.58);
  }

  // Bumpers and rocker panels.
  b.box("Metal", -0.68, 0.68, -0.27, -0.13, 1.58, 1.645);
  b.box("Metal", -0.68, 0.68, -0.27, -0.13, -1.925, -1.84);
  for (const s of [-1, 1]) b.box("Metal", s * 0.64, s * 0.68, -0.33, -0.24, -1.55, 1.25);

  // Grille, rectangular headlights and indicators.
  b.face("AirIntake", 1.646, -0.30, 0.30, -0.05, 0.10);
  for (const s of [-1, 1]) {
    b.face("Headlight", 1.645, s * 0.32, s * 0.48, 0.02, 0.12);
    b.face("Indicator", 1.645, s * 0.50, s * 0.56, 0.03, 0.11);
  }
  // Vertical rear lights.
  for (const s of [-1, 1]) {
    b.face("BrakeLight", -1.925, s * 0.40, s * 0.52, 0.10, 0.28);
    b.face("Indicator", -1.925, s * 0.40, s * 0.52, 0.03, 0.09);
  }

  // Roof rails, mirrored.
  for (const s of [-1, 1]) {
    b.box("Metal", s * 0.50 - 0.022, s * 0.50 + 0.022, roof, roof + 0.02, -1.60, 0.90);
  }

  // Side mirrors on short stalks.
  for (const s of [-1, 1]) {
    b.box("Metal", s * 0.64, s * 0.68, 0.36, 0.38, 0.90, 0.98);
    b.box("Main", s * 0.64, s * 0.68, 0.36, 0.42, 0.88, 1.00);
  }

  // Low roof vent, a small van detail.
  b.box("Metal", -0.18, 0.18, roof, roof + 0.01, -0.55, -0.25);
}

/* --------------------------------------------------------------- pickup */

function buildPickup(b) {
  const roof = 0.58;
  const belt = 0.33;
  const bed = 0.24;
  const secs = [
    carSection(-1.92, { wBot: 0.54, wSide: 0.62, wBelt: 0.64, wGlass: 0.30, wRoof: 0.26, yBelt: 0.22, yTop: 0.24 }),
    carSection(-1.86, { wBot: 0.56, wSide: 0.60, wBelt: 0.80, wGlass: 0.30, wRoof: 0.26, yBelt: 0.22, yTop: 0.24 }),
    carSection(-1.20, { wBot: 0.58, wSide: 0.60, wBelt: 0.80, wGlass: 0.30, wRoof: 0.26, yBelt: 0.22, yTop: 0.24 }),
    carSection(-0.20, { wBot: 0.58, wSide: 0.66, wBelt: 0.68, wGlass: 0.30, wRoof: 0.26, yBelt: 0.22, yTop: 0.24 }),
    carSection(-0.15, { wBot: 0.58, wSide: 0.66, wBelt: 0.68, wGlass: 0.62, wRoof: 0.58, yBelt: belt, yTop: roof, glass: true }),
    carSection(0.55, { wBot: 0.58, wSide: 0.66, wBelt: 0.68, wGlass: 0.62, wRoof: 0.58, yBelt: belt, yTop: roof }),
    carSection(1.10, { wBot: 0.58, wSide: 0.66, wBelt: 0.68, wGlass: 0.62, wRoof: 0.58, yBelt: belt, yTop: roof }),
    carSection(1.30, { wBot: 0.58, wSide: 0.66, wBelt: 0.68, wGlass: 0.30, wRoof: 0.26, yBelt: 0.30, yTop: 0.32, glass: true }),
    carSection(1.56, { wBot: 0.56, wSide: 0.60, wBelt: 0.72, wGlass: 0.30, wRoof: 0.26, yBelt: 0.28, yTop: 0.30 }),
    carSection(1.62, { wBot: 0.54, wSide: 0.58, wBelt: 0.66, wGlass: 0.28, wRoof: 0.24, yBelt: 0.24, yTop: 0.26 }),
    carSection(1.64, { wBot: 0.52, wSide: 0.56, wBelt: 0.62, wGlass: 0.26, wRoof: 0.22, yBelt: 0.20, yTop: 0.22 }),
  ];
  carLoft(b, secs);
  addWells(b, 0.605);

  // Cab side glass and a B pillar.
  for (const s of [-1, 1]) {
    b.side("AirIntake", s * 0.622, 0.35, 0.56, 0.20, 1.00);
    b.side("Metal", s * 0.622, 0.32, 0.58, 0.14, 0.18);
  }

  // Open bed: dark floor with rails around it.
  b.box("AirIntake", -0.60, 0.60, bed, bed + 0.01, -1.84, -0.21);
  for (const s of [-1, 1]) {
    b.box("Main", s * 0.60, s * 0.66, bed, belt, -1.85, -0.20);
    b.box("Metal", s * 0.66, s * 0.69, belt - 0.02, belt, -1.85, -0.20);
  }
  b.face("AirIntake", -0.15, -0.60, 0.60, bed, belt);

  // Sport bar behind the cab.
  for (const s of [-1, 1]) {
    b.box("Metal", s * 0.53 - 0.025, s * 0.53 + 0.025, belt, 0.56, -0.20, -0.15);
  }
  b.box("Metal", -0.55, 0.55, 0.54, 0.57, -0.20, -0.14);

  // Cab roof lamp bar.
  b.box("Metal", -0.48, 0.48, roof, roof + 0.02, 0.50, 0.60);
  for (const x of [-0.34, -0.11, 0.12, 0.35]) {
    b.box("Indicator", x - 0.055, x + 0.055, roof + 0.02, roof + 0.03, 0.54, 0.59);
  }

  // Bumpers, grille, headlights and amber indicators.
  b.box("Metal", -0.68, 0.68, -0.27, -0.14, 1.57, 1.645);
  b.box("Metal", -0.66, 0.66, -0.28, -0.15, -1.925, -1.87);
  b.face("AirIntake", 1.646, -0.30, 0.30, -0.06, 0.10);
  for (const s of [-1, 1]) {
    b.face("Headlight", 1.645, s * 0.34, s * 0.48, 0.02, 0.12);
    b.face("Indicator", 1.645, s * 0.50, s * 0.56, 0.03, 0.11);
    b.face("BrakeLight", -1.925, s * 0.50, s * 0.62, 0.08, 0.22);
  }
  // Side steps.
  for (const s of [-1, 1]) b.box("Metal", s * 0.66, s * 0.68, -0.28, -0.24, -0.05, 1.15);
}

/* ------------------------------------------------------------ hatchback */

function buildHatchback(b) {
  const roof = 0.54;
  const belt = 0.33;
  const secs = [
    carSection(-1.90, { wBot: 0.54, wSide: 0.62, wBelt: 0.64, wGlass: 0.30, wRoof: 0.26, yBelt: 0.26, yTop: 0.28 }),
    carSection(-1.84, { wBot: 0.56, wSide: 0.60, wBelt: 0.80, wGlass: 0.30, wRoof: 0.26, yBelt: 0.28, yTop: 0.30, glass: true }),
    carSection(-1.50, { wBot: 0.58, wSide: 0.60, wBelt: 0.80, wGlass: 0.62, wRoof: 0.58, yBelt: belt, yTop: roof }),
    carSection(-1.20, { wBot: 0.58, wSide: 0.60, wBelt: 0.80, wGlass: 0.62, wRoof: 0.58, yBelt: belt, yTop: roof }),
    carSection(0.00, { wBot: 0.58, wSide: 0.66, wBelt: 0.68, wGlass: 0.62, wRoof: 0.58, yBelt: belt, yTop: roof }),
    carSection(1.10, { wBot: 0.58, wSide: 0.66, wBelt: 0.68, wGlass: 0.62, wRoof: 0.58, yBelt: belt, yTop: roof }),
    carSection(1.30, { wBot: 0.58, wSide: 0.66, wBelt: 0.68, wGlass: 0.30, wRoof: 0.26, yBelt: 0.30, yTop: 0.32, glass: true }),
    carSection(1.56, { wBot: 0.56, wSide: 0.60, wBelt: 0.72, wGlass: 0.30, wRoof: 0.26, yBelt: 0.28, yTop: 0.30 }),
    carSection(1.62, { wBot: 0.54, wSide: 0.58, wBelt: 0.66, wGlass: 0.28, wRoof: 0.24, yBelt: 0.24, yTop: 0.26 }),
    carSection(1.64, { wBot: 0.52, wSide: 0.56, wBelt: 0.62, wGlass: 0.26, wRoof: 0.22, yBelt: 0.20, yTop: 0.22 }),
  ];
  carLoft(b, secs);
  addWells(b, 0.605);

  // Side windows with a B pillar and a rear quarter light.
  for (const s of [-1, 1]) {
    const x = s * 0.622;
    b.side("AirIntake", x, 0.35, 0.52, 0.20, 1.00);
    b.side("AirIntake", x, 0.35, 0.52, -1.40, -0.40);
    b.side("Metal", s * 0.622, 0.32, 0.54, 0.10, 0.14);
    b.side("Metal", s * 0.662, -0.05, 0.33, 0.20, 0.215);
    b.side("Metal", s * 0.662, -0.05, 0.33, -0.33, -0.315);
    doorHandles(b, s * 0.662, 0.0, 0.20);
    doorHandles(b, s * 0.662, -0.75, 0.20);
  }

  // Roof spoiler over the hatch.
  b.box("Main", -0.56, 0.56, roof, roof + 0.04, -1.50, -1.38);
  b.box("Metal", -0.56, 0.56, roof - 0.01, roof, -1.53, -1.50);

  // Bumpers, grille, lights.
  b.box("Metal", -0.68, 0.68, -0.27, -0.13, 1.58, 1.645);
  b.box("Metal", -0.66, 0.66, -0.28, -0.14, -1.92, -1.86);
  b.face("AirIntake", 1.646, -0.28, 0.28, -0.07, 0.08);
  for (const s of [-1, 1]) {
    b.face("Headlight", 1.645, s * 0.30, s * 0.48, 0.01, 0.10);
    b.face("Indicator", 1.645, s * 0.50, s * 0.56, 0.0, 0.07);
    b.face("BrakeLight", -1.925, s * 0.46, s * 0.58, 0.10, 0.22);
  }
  // Side mirrors.
  for (const s of [-1, 1]) {
    b.box("Metal", s * 0.62, s * 0.655, 0.36, 0.38, 0.80, 0.88);
    b.box("Main", s * 0.62, s * 0.68, 0.36, 0.42, 0.78, 0.90);
  }
}

/* -------------------------------------------------------------- supercar */

function buildSupercar(b) {
  const roof = 0.44;
  const belt = 0.33;
  const secs = [
    carSection(-1.92, { wBot: 0.56, wSide: 0.64, wBelt: 0.66, wGlass: 0.30, wRoof: 0.26, yBelt: 0.26, yTop: 0.28 }),
    carSection(-1.84, { wBot: 0.58, wSide: 0.62, wBelt: 0.80, wGlass: 0.30, wRoof: 0.26, yBelt: 0.28, yTop: 0.30 }),
    carSection(-1.15, { wBot: 0.58, wSide: 0.62, wBelt: 0.80, wGlass: 0.30, wRoof: 0.26, yBelt: 0.30, yTop: 0.32, glass: true }),
    carSection(-0.95, { wBot: 0.58, wSide: 0.62, wBelt: 0.80, wGlass: 0.58, wRoof: 0.54, yBelt: belt, yTop: roof }),
    carSection(-0.20, { wBot: 0.58, wSide: 0.70, wBelt: 0.72, wGlass: 0.58, wRoof: 0.54, yBelt: belt, yTop: roof }),
    carSection(0.60, { wBot: 0.58, wSide: 0.70, wBelt: 0.72, wGlass: 0.58, wRoof: 0.54, yBelt: belt, yTop: roof }),
    carSection(0.85, { wBot: 0.58, wSide: 0.70, wBelt: 0.72, wGlass: 0.58, wRoof: 0.54, yBelt: belt, yTop: roof }),
    carSection(1.05, { wBot: 0.58, wSide: 0.70, wBelt: 0.72, wGlass: 0.30, wRoof: 0.26, yBelt: 0.30, yTop: 0.32, glass: true }),
    carSection(1.56, { wBot: 0.56, wSide: 0.62, wBelt: 0.72, wGlass: 0.30, wRoof: 0.26, yBelt: 0.28, yTop: 0.30 }),
    carSection(1.62, { wBot: 0.54, wSide: 0.58, wBelt: 0.66, wGlass: 0.28, wRoof: 0.24, yBelt: 0.22, yTop: 0.24 }),
    carSection(1.64, { wBot: 0.52, wSide: 0.56, wBelt: 0.62, wGlass: 0.26, wRoof: 0.22, yBelt: 0.16, yTop: 0.18 }),
  ];
  carLoft(b, secs);
  addWells(b, 0.625);

  // Side glass, quite shallow.
  for (const s of [-1, 1]) {
    b.side("AirIntake", s * 0.582, 0.35, 0.42, 0.75, -0.85);
    b.side("Metal", s * 0.582, 0.32, 0.44, 0.75, 0.78);
  }
  // Side air intakes, cut into the rear haunch.
  for (const s of [-1, 1]) {
    const x = s * 0.695;
    b.side("AirIntake", x, 0.05, 0.20, -0.95, -0.42);
    b.side("Metal", x + s * 0.002, 0.05, 0.20, -1.0, -0.95);
    b.side("Metal", x + s * 0.002, 0.05, 0.20, -0.42, -0.39);
  }

  // Rear wing, inside the standard car's height.
  for (const s of [-1, 1]) {
    b.box("Metal", s * 0.47 - 0.02, s * 0.47 + 0.02, 0.30, 0.40, -1.70, -1.64);
  }
  b.box("Metal", -0.66, 0.66, 0.40, 0.42, -1.86, -1.50);
  b.box("Main", -0.66, 0.66, 0.42, 0.44, -1.86, -1.50);
  b.box("Metal", -0.67, 0.67, 0.38, 0.40, -1.88, -1.48);

  // Front splitter, rear diffuser.
  b.box("Metal", -0.70, 0.70, -0.30, -0.24, 1.55, 1.655);
  b.box("Metal", -0.70, 0.70, -0.30, -0.25, -1.93, -1.82);
  for (const x of [-0.4, -0.14, 0.14, 0.4]) {
    b.box("Metal", x - 0.015, x + 0.015, -0.31, -0.20, -1.90, -1.80);
  }

  // Sharp nose, grille and slim lights.
  b.face("AirIntake", 1.646, -0.30, 0.30, -0.04, 0.06);
  for (const s of [-1, 1]) {
    b.face("Headlight", 1.645, s * 0.30, s * 0.48, 0.02, 0.08);
    b.face("Indicator", 1.645, s * 0.50, s * 0.55, 0.01, 0.06);
    b.face("BrakeLight", -1.925, s * 0.36, s * 0.56, 0.12, 0.20);
    b.face("AirIntake", -1.925, s * 0.36, s * 0.56, 0.02, 0.09);
  }
  // Small mirrors.
  for (const s of [-1, 1]) {
    b.box("Metal", s * 0.57 - 0.018, s * 0.60, 0.34, 0.36, 0.55, 0.63);
    b.box("Main", s * 0.57 - 0.01, s * 0.63, 0.34, 0.39, 0.53, 0.64);
  }
  // Engine cover slats.
  for (let i = 0; i < 4; i++) {
    b.box("AirIntake", -0.40, 0.40, belt, belt + 0.01, -1.30 + i * 0.16, -1.25 + i * 0.16);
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
