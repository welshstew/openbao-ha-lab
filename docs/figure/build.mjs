// Fig 1: the two-site OpenBao lab as a bench of equipment, playing a site outage and recovery.
//   node docs/figure/build.mjs            -> docs/figure/site-outage.html
//   node docs/figure/build.mjs --light    -> docs/figure/site-outage-light.html
// Built with the anatomy skill's kit (.claude/skills/anatomy).
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import * as k from "../../.claude/skills/anatomy/kit/iso-kit.mjs";
import { kitScript } from "../../.claude/skills/anatomy/scripts/inline-kit.mjs";
import { EV, LOOP, STOPS, readoutAt, phaseAt } from "./model.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const theme = process.argv.includes("--light") ? "light" : "dark";
const WIDTH = 760;
const HEIGHT = 470;

// ---- world plan (units ~ px; x right, y toward the viewer, z up) -------------------------
const PLATE = { x: -250, y: -122, w: 500, d: 244, r: 10 };
const PLATE_H = 12;
const FOOT_H = 5;

const RACK_W = 120;
const RACK = { a: { x: -228, y: -95, w: RACK_W, d: 70, r: 2 }, b: { x: 108, y: -95, w: RACK_W, d: 70, r: 2 } };
const FRONT = -25; // rack body front face
const BODY_Z = 12;
const BODY_TOP = 150;
const FACE_D = 2.2;
const F = FRONT + FACE_D; // sled front face
const POD_Z = [112, 86, 60]; // openbao-0, -1, -2
const POD_H = 22;
const READER = [36, 18];
const PDU = [16, 14];
const CTRL = [138, 9];

const PG = { x: -45, y: -105, w: 90, d: 62, r: 3 };
const PG_FRONT = PG.y + PG.d; // -43
const PG_TOP = 64;
const DIAL = [0, -74];
const DIAL_R = 20;
const DIAL_Z = PG_TOP + 4;
const DIAL_TOP = DIAL_Z + 8;
const SLOT_ANGLE = { a0: 240, a1: 270, a2: 300, b0: 60, b1: 90, b2: 120 };

const LB = { x: -42, y: 30, w: 84, d: 44, r: 3 };
const LB_Z = 3;
const LB_TOP = 25;
const LB_FRONT = LB.y + LB.d;

const JACK = { x: 182, y: 58, w: 18, d: 14, r: 1.5 };

const RAIL = { x: -200, y: 90, w: 400, d: 5, r: 1 };
const STRIP = { x: -200, y: 100, w: 400, d: 9, r: 1 };
const T0 = -190;
const T1 = 190;
const xOfT = (t) => T0 + (t / LOOP) * (T1 - T0);

const P = k.fitProjection(
  [
    ...k.boxCorners(PLATE, -PLATE_H - FOOT_H, 0),
    ...k.boxCorners(RACK.a, 0, BODY_TOP + 6),
    ...k.boxCorners(RACK.b, 0, BODY_TOP + 6),
  ],
  WIDTH,
  HEIGHT,
  { pad: 20, azimuth: 58 },
);

// ---- helpers -----------------------------------------------------------------------------
const at = (p) => k.iso(p, P);
const S = (paths, style) => k.solidSvg(paths, style);
const L = (d, style) => k.lineSvg(d, style);
const D = (points, style) => k.dotsSvg(points, style);
const path = (pts, closed = false) => k.pathOf(pts.map(at), closed);
const depth = ([x, y]) => k.depthOf([x, y, 0], P);
const byDepth = (pts) => [...pts].sort((a, b) => depth(a) - depth(b));
// Closed outlines on a front (+y) face or a side (+x) face: slots, windows, label holders.
const rectY = (x0, x1, z0, z1, y) => path([[x0, y, z0], [x1, y, z0], [x1, y, z1], [x0, y, z1]], true);
const rectX = (y0, y1, z0, z1, x) => path([[x, y0, z0], [x, y1, z0], [x, y1, z1], [x, y0, z1]], true);
const halo = (plan, z, h, blur) => `<path class="iso-halo" d="${k.haloOf(plan, z, h, P)}"${blur ? ` style="filter:blur(${blur}px)"` : ""}/>`;
const led = (p, name, r = 1.5) => {
  const [x, y] = at(p);
  return `<circle class="led" data-led="${name}" cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="${r}"/>`;
};
const frontText = (x, z, text, size, tone = "hi", y = F) => k.faceTextSvg(k.sideMatrix([x, y], z, P, "left"), text, { size, tone });
const feet = (plan, inset, h, r) =>
  byDepth(k.corners(plan, inset)).map(([x, y]) => S(k.cylinder(x, y, r, 0, h, P, 20), { tone: "lo" })).join("");

// ---- base plate ---------------------------------------------------------------------------
function plate() {
  const out = [halo(PLATE, -PLATE_H - FOOT_H, PLATE_H)];
  for (const [x, y] of byDepth(k.corners(PLATE, 24))) {
    out.push(S(k.cylinder(x, y, 8, -PLATE_H - FOOT_H, 1.6, P, 28), { tone: "lo" }));
    out.push(S(k.cylinder(x, y, 6, -PLATE_H - FOOT_H + 1.6, FOOT_H - 1.6, P, 28), { tone: "mid" }));
  }
  out.push(S(k.slabOf(PLATE, -PLATE_H, PLATE_H, P, 8, 1.6), { tone: "mid" }));
  out.push(L(k.planOutline(k.insetPlan(PLATE, 5), 0, P), { tone: "faint" }));
  const screws = k.corners(PLATE, 10);
  out.push(L(screws.map(([x, y]) => k.ring(x, y, 2.4, 0, P, 16)).join(""), { tone: "lo" }));
  out.push(D(screws.map(([x, y]) => at([x, y, 0])), { size: 0.5 }));
  return out.join("");
}

// ---- a rack: one k3s node (one site) ------------------------------------------------------
function sledShell(x0, w, z, h, tone = "mid") {
  const out = [];
  out.push(S(k.slabOf({ x: x0, y: FRONT, w, d: FACE_D, r: 0.6 }, z, h, P, 2, 0.4), { tone, crease: tone === "hi" ? "lo" : "faint" }));
  for (const px of [x0 + 2.4, x0 + w - 5]) {
    out.push(S(k.slabOf({ x: px, y: F, w: 2.6, d: 2.4, r: 1 }, z + 2.5, h - 5, P, 2), { tone: "mid", crease: "none" }));
  }
  out.push(D([at([x0 + 1.2, F, z + h / 2]), at([x0 + w - 1.2, F, z + h / 2])], { size: 0.4 }));
  return out;
}

function podSled(site, i, x0, w) {
  const z = POD_Z[i];
  const h = POD_H;
  const id = `${site}${i}`;
  const out = sledShell(x0, w, z, h);
  // vent slots
  const vents = [];
  for (let s = 0; s < 7; s++) vents.push(rectY(x0 + 9 + s * 3.4, x0 + 10.6 + s * 3.4, z + 4, z + h - 4, F));
  out.push(L(vents.join(""), { tone: "lo" }));
  // a drive bay with its latch
  for (const bx of [x0 + 35]) {
    out.push(L(rectY(bx, bx + 15, z + 3.5, z + h - 3.5, F), { tone: "lo" }));
    out.push(L(rectY(bx + 1.5, bx + 13.5, z + h - 7.5, z + h - 5.5, F), { tone: "faint" }));
    out.push(D([at([bx + 7.5, F, z + 6.5])], { size: 0.45, tone: "mid" }));
  }
  // label holder with printed name
  const lx = x0 + 53;
  out.push(L(rectY(lx, lx + 31, z + 6, z + h - 6, F), { tone: "lo" }));
  out.push(frontText(lx + 2.2, z + h / 2 - 1.6, `openbao-${i}`, 4.4));
  // status lamp in a bezel
  const lp = [x0 + w - 11, F, z + h - 7];
  out.push(L(k.sideRing(lp, 2.4, "y", P, 20), { tone: "lo" }));
  out.push(led(lp, id));
  // the lock lamp below it: lit only on the active pod
  const kp = [x0 + w - 11, F, z + 6];
  out.push(L(k.sideRing(kp, 2.4, "y", P, 20), { tone: "lo" }));
  out.push(led(kp, `${id}-lock`, 1.2));
  // the lit frame that marks the active pod
  out.push(`<g class="litframe" data-active="${id}">${L(rectY(x0 + 0.4, x0 + w - 0.4, z + 0.4, z + h - 0.4, F), { tone: "lit" })}</g>`);
  return `<g class="sled" data-pod="${id}">${out.join("")}</g>`;
}

function readerSled(site, x0, w) {
  const [z, h] = READER;
  const out = sledShell(x0, w, z, h);
  // a small display window with a log line
  out.push(L(rectY(x0 + 9, x0 + 52, z + 4, z + h - 4, F), { tone: "lo" }));
  out.push(`<g class="logline" data-reader-line="${site}">${L(path([[x0 + 12, F, z + h - 7.5], [x0 + 42, F, z + h - 7.5]]), { tone: "mid", free: true })}${L(path([[x0 + 12, F, z + h - 11], [x0 + 32, F, z + h - 11]]), { tone: "lo", free: true })}</g>`);
  out.push(L(rectY(x0 + 55, x0 + 84, z + 4, z + h - 4, F), { tone: "lo" }));
  out.push(frontText(x0 + 57.5, z + h / 2 - 1.6, "reader", 4.4));
  const lp = [x0 + w - 11, F, z + h / 2];
  out.push(L(k.sideRing(lp, 2.4, "y", P, 20), { tone: "lo" }));
  out.push(led(lp, `reader-${site}`));
  return `<g class="sled" data-reader="${site}">${out.join("")}</g>`;
}

function pdu(site, x0, w) {
  const [z, h] = PDU;
  const out = sledShell(x0, w, z, h);
  // six outlets
  for (let s = 0; s < 5; s++) {
    const ox = x0 + 9 + s * 10.5;
    out.push(L(rectY(ox, ox + 7, z + 3.5, z + h - 3.5, F), { tone: "lo" }));
    out.push(D([at([ox + 2.4, F, z + h / 2]), at([ox + 4.6, F, z + h / 2])], { size: 0.4, tone: "lo" }));
  }
  out.push(frontText(x0 + 60.5, z + h / 2 - 1.4, "power", 3.4, "mid"));
  // the site's power switch: a slider in a slot
  const sx = x0 + w - 22;
  out.push(L(rectY(sx - 2.2, sx + 2.2, z + 2.5, z + h - 2.5, F), { tone: "mid" }));
  out.push(
    `<g data-switch="${site}" transform="${k.translateAlong(P, [0, 0, 6])}">${S(k.slabOf({ x: sx - 1.8, y: F, w: 3.6, d: 1.8, r: 0.6 }, z + 2.8, 2.6, P, 2), { tone: "hi", crease: "lo" })}</g>`,
  );
  const lp = [x0 + w - 11, F, z + h / 2];
  out.push(L(k.sideRing(lp, 2.4, "y", P, 20), { tone: "lo" }));
  out.push(led(lp, `power-${site}`));
  return `<g class="pdu">${out.join("")}</g>`;
}

function control(site, x0, w) {
  const [z, h] = CTRL;
  const out = sledShell(x0, w, z, h);
  const vents = [];
  for (let s = 0; s < 14; s++) vents.push(rectY(x0 + 8 + s * 3.4, x0 + 10.6 + s * 3.4, z + 2.4, z + h - 2.4, F));
  out.push(L(vents.join(""), { tone: "lo" }));
  out.push(frontText(x0 + 62, z + h / 2 - 1.3, "k3s node", 3.4, "mid"));
  const lp = [x0 + w - 11, F, z + h / 2];
  out.push(L(k.sideRing(lp, 2, "y", P, 20), { tone: "lo" }));
  out.push(led(lp, `k3s-${site}`, 1.2));
  return `<g class="sled">${out.join("")}</g>`;
}

function rack(site) {
  const R = RACK[site];
  const x1 = R.x + R.w;
  const out = [halo(R, 0, 6)];
  out.push(feet(R, 6, 4, 3.2));
  out.push(S(k.slabOf(k.insetPlan(R, 2), 4, BODY_Z - 4, P, 3, 0.4), { tone: "lo" }));
  // body with its side-panel seam and louvres on the +x side
  const sideLines = [];
  const ymid = R.y + R.d / 2;
  sideLines.push(path([[x1, ymid, BODY_Z], [x1, ymid, BODY_TOP]]));
  const louvres = [];
  for (const [z0, n] of [[118, 7], [26, 7]]) {
    for (let s = 0; s < n; s++) {
      const zz = z0 + s * 3.6;
      louvres.push(rectX(R.y + 8, ymid - 6, zz, zz + 1.4, x1), rectX(ymid + 6, R.y + R.d - 8, zz, zz + 1.4, x1));
    }
  }
  out.push(
    S(k.slabOf(R, BODY_Z, BODY_TOP - BODY_Z, P, 3, 0.6), {
      tone: "mid",
      inner: L(sideLines.join(""), { tone: "faint" }) + L(louvres.join(""), { tone: "lo" }),
    }),
  );
  out.push(D([[R.y + 4, BODY_Z + 4], [R.y + 4, BODY_TOP - 4], [R.y + R.d - 4, BODY_Z + 4], [R.y + R.d - 4, BODY_TOP - 4], [ymid - 3, BODY_Z + 4], [ymid - 3, BODY_TOP - 4], [ymid + 3, BODY_Z + 4], [ymid + 3, BODY_TOP - 4]].map(([y, z]) => at([x1, y, z])), { size: 0.45 }));
  // top cap with a perforated vent and lifting eyes
  const cap = k.insetPlan(R, -1.5);
  out.push(S(k.slabOf(cap, BODY_TOP, 5, P, 3, 0.6), { tone: "mid" }));
  out.push(D(k.dotGrid(R.x + 30, R.y + 18, 16, 9, 4, BODY_TOP + 5, P), { size: 0.45, tone: "lo" }));
  out.push(L(k.planOutline({ x: R.x + 27, y: R.y + 15, w: 66, d: 38, r: 2 }, BODY_TOP + 5, P, 3), { tone: "faint" }));
  for (const [x, y] of byDepth([[R.x + 12, R.y + 12], [x1 - 12, R.y + 12], [R.x + 12, R.y + R.d - 12], [x1 - 12, R.y + R.d - 12]])) {
    out.push(S(k.cylinder(x, y, 3.4, BODY_TOP + 5, 1.6, P, 20), { tone: "mid" }));
    out.push(L(k.ring(x, y, 1.6, BODY_TOP + 6.6, P, 14), { tone: "lo" }));
  }
  out.push(k.faceTextSvg(k.topMatrix([R.x + 20, R.y + R.d - 4], BODY_TOP + 5, P, "x"), `SITE ${site.toUpperCase()}`, { size: 7, tone: "hi" }));
  // front rails with their holes
  const sledX = R.x + 10;
  const sledW = R.w - 20;
  for (const rx of [R.x + 3, x1 - 9]) {
    out.push(S(k.slabOf({ x: rx, y: FRONT, w: 6, d: 1.4, r: 0.4 }, BODY_Z + 1, BODY_TOP - BODY_Z - 2, P, 2), { tone: "mid", crease: "none" }));
    const holes = [];
    for (let z = BODY_Z + 4; z < BODY_TOP - 2; z += 4) holes.push(at([rx + 3, FRONT + 1.4, z]));
    out.push(D(holes, { size: 0.4, tone: "lo" }));
  }
  out.push(pdu(site, sledX, sledW));
  out.push(readerSled(site, sledX, sledW));
  for (const i of [2, 1, 0]) out.push(podSled(site, i, sledX, sledW));
  out.push(control(site, sledX, sledW));
  // the cable glands on the plinth front: lb (backend) and postgres (storage)
  for (const gx of site === "a" ? [-160, -115] : [160, 115]) {
    out.push(S(k.slabOf({ x: gx - 3.5, y: R.y + R.d - 2, w: 7, d: 1.6, r: 0.6 }, 5, 6, P, 2), { tone: "mid", crease: "none" }));
  }
  return `<g class="rack" data-site="${site}" data-power="on">${out.join("")}</g>`;
}

// ---- postgres: a cabinet with the lock dial on top ----------------------------------------
function postgres() {
  const out = [halo(PG, 0, 8)];
  out.push(feet(PG, 6, 4, 3));
  out.push(S(k.slabOf(k.insetPlan(PG, 2), 4, 4, P, 3, 0.4), { tone: "lo" }));
  const x1 = PG.x + PG.w;
  const side = [];
  for (let s = 0; s < 6; s++) side.push(rectX(PG.y + 10, PG.y + PG.d - 10, 16 + s * 6, 17.6 + s * 6, x1));
  out.push(S(k.slabOf(PG, 8, PG_TOP - 8, P, 4, 0.8), { tone: "mid", inner: L(side.join(""), { tone: "lo" }) }));
  // two drawers: openbao_kv_store below, openbao_ha_locks above
  for (const [z, h, lock] of [[12, 22, false], [37, 23, true]]) {
    const plan = { x: PG.x + 6, y: PG_FRONT, w: PG.w - 12, d: 2.2, r: 0.6 };
    out.push(S(k.slabOf(plan, z, h, P, 2, 0.4), { tone: lock ? "hi" : "mid", crease: "lo" }));
    const fy = PG_FRONT + 2.2;
    // label holder and card
    out.push(L(rectY(-14, 14, z + h - 8, z + h - 3, fy), { tone: "lo" }));
    out.push(k.faceTextSvg(k.sideMatrix([0, fy], z + h - 6.6, P, "left"), lock ? "ha_locks" : "kv_store", { size: 3.4, tone: "hi", anchor: "middle" }));
    out.push(D([at([-16, fy, z + h - 5.5]), at([16, fy, z + h - 5.5])], { size: 0.4 }));
    // pull bar on two posts
    for (const px of [-12, 9]) out.push(S(k.slabOf({ x: px, y: fy, w: 3, d: 3, r: 1 }, z + 5, 3, P, 2), { tone: "mid", crease: "none" }));
    out.push(S(k.slabOf({ x: -13, y: fy + 3, w: 26, d: 2, r: 1 }, z + 4.6, 3.8, P, 2), { tone: "hi", crease: "lo" }));
    if (lock) {
      // a keyhole lock cylinder at the drawer's right
      const kp = [PG.x + PG.w - 16, fy, z + h / 2];
      out.push(L(k.sideRing(kp, 3, "y", P, 24), { tone: "mid" }));
      out.push(L(path([[kp[0], fy, kp[2] + 1.4], [kp[0], fy, kp[2] - 1.4]]), { tone: "mid", free: true }));
    }
  }
  // lid
  out.push(S(k.slabOf(k.insetPlan(PG, -1.2), PG_TOP, 4, P, 4, 0.6), { tone: "mid" }));
  out.push(D(k.corners(PG, 5).map(([x, y]) => at([x, y, PG_TOP + 4])), { size: 0.5 }));
  out.push(k.faceTextSvg(k.topMatrix([PG.x + 10, PG_FRONT - 2], PG_TOP + 4, P, "x"), "POSTGRES", { size: 5, tone: "hi" }));
  // the lock dial: a gauge whose needle names the lock holder; its red arc is the lease
  const [x, y] = DIAL;
  out.push(halo({ x: x - DIAL_R, y: y - DIAL_R, w: DIAL_R * 2, d: DIAL_R * 2, r: DIAL_R }, DIAL_Z, 0.1, 4));
  out.push(S(k.cylinder(x, y, DIAL_R + 3, PG_TOP + 4, 4, P, 56, 0.6), { tone: "mid" }));
  out.push(S(k.cylinder(x, y, DIAL_R, DIAL_Z, DIAL_TOP - DIAL_Z, P, 64, 0.8), { tone: "hi", crease: "lo" }));
  out.push(L(k.knurl(x, y, DIAL_R, DIAL_TOP - 3.2, DIAL_TOP, 80, P, 0.3), { tone: "lo" }));
  out.push(L(k.sideArc(x, y, DIAL_R, DIAL_TOP - 3.2, P, 40), { tone: "faint" }));
  out.push(L(k.ring(x, y, DIAL_R - 2, DIAL_TOP, P, 64), { tone: "lo" }));
  const ticks = k.radialTicks(x, y, DIAL_R - 2.6, 36, 3, DIAL_TOP, [1.2, 2.4], P);
  out.push(L(ticks.minor, { tone: "lo" }), L(ticks.major, { tone: "mid" }));
  out.push(L(k.ring(x, y, DIAL_R - 9, DIAL_TOP, P, 48), { tone: "faint" }));
  // six pod marks: site a's on the left, site b's on the right
  const marks = Object.values(SLOT_ANGLE).map((deg) => {
    const a = (deg * Math.PI) / 180;
    return at([x + Math.sin(a) * (DIAL_R - 6.2), y - Math.cos(a) * (DIAL_R - 6.2), DIAL_TOP]);
  });
  out.push(D(marks, { size: 0.7, tone: "hi" }));
  out.push(`<path class="iso-line lease" data-tone="red" data-part="lease" d="${leaseArc(1)}"/>`);
  out.push(`<path class="iso-line" data-tone="hi" data-free="start" data-part="needle" d="${needleAt(SLOT_ANGLE.a0)}" style="stroke-width:1.1"/>`);
  out.push(S(k.cylinder(x, y, 1.8, DIAL_TOP, 1, P, 16), { tone: "hi", crease: "lo" }));
  return out.join("");
}

const needleAt = (deg) => {
  const a = (deg * Math.PI) / 180;
  const [x, y] = DIAL;
  return k.lineOnTop([x - Math.sin(a) * 3.4, y + Math.cos(a) * 3.4], [x + Math.sin(a) * (DIAL_R - 7.5), y - Math.cos(a) * (DIAL_R - 7.5)], DIAL_TOP + 0.2, P);
};
// The lease: an arc on the dial, centred on the front, 300° when renewed, shrinking to nothing.
const leaseArc = (share) => {
  if (share <= 0.002) return "";
  const [x, y] = DIAL;
  const half = share * 150;
  const pts = [];
  const n = Math.max(2, Math.round(share * 60));
  for (let s = 0; s <= n; s++) {
    const deg = 180 - half + (2 * half * s) / n;
    const a = (deg * Math.PI) / 180;
    pts.push([x + Math.sin(a) * (DIAL_R - 9), y - Math.cos(a) * (DIAL_R - 9)]);
  }
  return k.onTop(pts, DIAL_TOP + 0.1, P);
};

// ---- the load balancer (HAProxy) ----------------------------------------------------------
function loadBalancer() {
  const out = [halo(LB, 0, 4)];
  out.push(feet(LB, 6, LB_Z, 3));
  const x1 = LB.x + LB.w;
  const side = [];
  for (let s = 0; s < 6; s++) side.push(rectX(LB.y + 6 + s * 3.8, LB.y + 7.6 + s * 3.8, LB_Z + 5, LB_TOP - 5, x1));
  out.push(S(k.slabOf(LB, LB_Z, LB_TOP - LB_Z, P, 4, 0.8), { tone: "mid", inner: L(side.join(""), { tone: "lo" }) }));
  // the clients' socket on the +x side
  out.push(S(k.slabOf({ x: x1, y: LB.y + 32, w: 1.8, d: 8, r: 0.6 }, LB_Z + 5, 9, P, 2, 0.3), { tone: "mid" }));
  out.push(D([at([x1 + 1.8, LB.y + 33.4, LB_Z + 13]), at([x1 + 1.8, LB.y + 38.6, LB_Z + 6])], { size: 0.4 }));
  // top: a perforated panel, a lid seam and the priority knob (lb a|b)
  out.push(L(k.planOutline(k.insetPlan(LB, 4), LB_TOP, P, 4), { tone: "faint" }));
  out.push(D(k.dotGrid(LB.x + 10, LB.y + 9, 14, 5, 3.4, LB_TOP, P), { size: 0.45, tone: "lo" }));
  out.push(D(k.corners(LB, 7).map(([x, y]) => at([x, y, LB_TOP])), { size: 0.5 }));
  out.push(k.faceTextSvg(k.topMatrix([LB.x + 9, LB_FRONT - 9], LB_TOP, P, "x"), "HAPROXY :8240", { size: 3.2, tone: "mid" }));
  const kn = [x1 - 16, LB_FRONT - 13];
  out.push(S(k.cylinder(kn[0], kn[1], 6.4, LB_TOP, 1, P, 32), { tone: "lo" }));
  out.push(S(k.cylinder(kn[0], kn[1], 5, LB_TOP + 1, 4, P, 32), { tone: "mid" }));
  out.push(L(k.knurl(kn[0], kn[1], 5, LB_TOP + 1, LB_TOP + 5, 32, P), { tone: "lo" }));
  out.push(L(k.lineOnTop(kn, [kn[0] - 4.4, kn[1] - 1.2], LB_TOP + 5, P), { tone: "hi", free: "end" }));
  out.push(D([at([kn[0] - 8.5, kn[1] - 2.4, LB_TOP]), at([kn[0] + 8.5, kn[1] - 2.4, LB_TOP])], { size: 0.55, tone: "mid" }));
  // front: two backend modules (site a first, site b backup) with check lamps, and a display
  const fy = LB_FRONT;
  [["a", LB.x + 8], ["b", LB.x + 30]].forEach(([site, mx]) => {
    out.push(L(rectY(mx, mx + 18, LB_Z + 4, LB_TOP - 4, fy), { tone: "lo" }));
    out.push(L(rectY(mx + 3, mx + 11, LB_Z + 6, LB_Z + 11, fy), { tone: "mid" }));
    const lp = [mx + 14.5, fy, LB_TOP - 8];
    out.push(L(k.sideRing(lp, 2.2, "y", P, 20), { tone: "lo" }));
    out.push(led(lp, `lb-${site}`, 1.3));
    const tp = [mx + 14.5, fy, LB_Z + 8.5];
    out.push(L(k.sideRing(tp, 2.2, "y", P, 20), { tone: "lo" }));
    out.push(led(tp, `lb-${site}-traffic`, 1.1));
  });
  out.push(L(rectY(LB.x + 54, x1 - 6, LB_Z + 5, LB_TOP - 5, fy), { tone: "lo" }));
  out.push(`<g data-part="lb-bars">${[0, 1, 2].map((r) => L(path([[LB.x + 57, fy, LB_TOP - 9 - r * 3.4], [LB.x + 57 + [14, 9, 17][r], fy, LB_TOP - 9 - r * 3.4]]), { tone: "lo", free: true })).join("")}</g>`);
  out.push(D([at([LB.x + 3, fy, LB_Z + 4]), at([LB.x + 3, fy, LB_TOP - 4]), at([x1 - 3, fy, LB_Z + 4]), at([x1 - 3, fy, LB_TOP - 4])], { size: 0.45 }));
  return out.join("");
}

// ---- cables on the floor ------------------------------------------------------------------
// A cable is a cased line (outline, paper core) with a flow line that runs while traffic does.
function cable(points, { flow, name, reverse = false, lit = false } = {}) {
  const d = path(points);
  const ends = [points[0], points[points.length - 1]].map(at);
  const flowD = path(reverse ? [...points].reverse() : points);
  return `<g class="cable">
    <path class="iso-line cable-case" data-tone="mid" d="${d}"/>
    <path class="cable-core" d="${d}"/>
    ${flow ? `<path class="iso-line flow" data-tone="${lit ? "lit" : "hi"}" data-flow data-${flow}="${name}" d="${flowD}"/>` : ""}
    ${ends.map(([x, y]) => `<circle class="iso-wire-end" cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="1.5"/>`).join("")}
  </g>`;
}
const FL = 0.9; // cable height above the plate
function storageCable(site) {
  const s = site === "a" ? -1 : 1;
  return cable([[115 * s, -25.4, 8], [115 * s, -19, FL], [30 * s, -19, FL], [30 * s, -45, 6]], { flow: "pg", name: site });
}
function lbCable(site) {
  const s = site === "a" ? -1 : 1;
  return cable([[24 * s, LB.y + 2, 9], [24 * s, -8, FL], [160 * s, -8, FL], [160 * s, -25.4, 8]], { flow: "lb", name: site, lit: true });
}
function clientCable() {
  return cable([[JACK.x, JACK.y + 7, 5], [JACK.x - 8, JACK.y + 7, FL], [LB.x + LB.w + 10, LB.y + 36, FL], [LB.x + LB.w + 1.8, LB.y + 36, 9.5]], { flow: "client", name: "in", reverse: false });
}
// cable clips holding the runs down
function clips() {
  const out = [];
  const at2 = [[-90, -8, "x"], [90, -8, "x"], [-72, -19, "x"], [72, -19, "x"], [120, JACK.y + 7, "x"]];
  for (const [x, y] of byDepth(at2)) {
    out.push(S(k.slabOf({ x: x - 1.6, y: y - 3, w: 3.2, d: 6, r: 0.8 }, 0, 2.2, P, 2), { tone: "mid" }));
    out.push(D([at([x, y - 2, 2.2]), at([x, y + 2, 2.2])], { size: 0.35, tone: "lo" }));
  }
  return out.join("");
}

function jack() {
  const out = [halo(JACK, 0, 2)];
  out.push(S(k.slabOf(JACK, 0, 10, P, 2, 0.5), { tone: "mid" }));
  out.push(L(k.planOutline(k.insetPlan(JACK, 2.4), 10, P, 2), { tone: "faint" }));
  out.push(L(rectY(JACK.x + 4, JACK.x + 14, 3, 7.5, JACK.y + JACK.d), { tone: "lo" }));
  out.push(D([at([JACK.x + 3, JACK.y + 3, 10]), at([JACK.x + JACK.w - 3, JACK.y + JACK.d - 3, 10])], { size: 0.45 }));
  return out.join("");
}

// ---- the timeline: a ruler with event pins and a carriage ---------------------------------
function timeline() {
  const out = [];
  out.push(S(k.slabOf(RAIL, 0, 3, P, 2, 0.4), { tone: "mid" }));
  for (const x of [RAIL.x - 4, RAIL.x + RAIL.w]) {
    out.push(S(k.slabOf({ x, y: RAIL.y - 1.5, w: 4, d: 8, r: 1 }, 0, 6, P, 2, 0.4), { tone: "mid" }));
    out.push(D([at([x + 2, RAIL.y + 2.5, 6])], { size: 0.45 }));
  }
  out.push(S(k.slabOf(STRIP, 0, 0.8, P, 2), { tone: "lo", crease: "none" }));
  const ticks = k.topTicks(T0, T1 + 0.01, (T1 - T0) / LOOP, 5, STRIP.y, 0.8, [2, 3.8], P);
  out.push(L(ticks.minor, { tone: "lo" }), L(ticks.major, { tone: "mid" }));
  // pins at each event, the outage one red
  const pins = [EV.down, EV.lbDownA, EV.lock, EV.lbUpB, EV.up, EV.readerA, EV.stepDown, EV.lbSwap];
  for (const t of pins) {
    out.push(S(k.cylinder(xOfT(t), STRIP.y + 6.2, 1.1, 0.8, 1.8, P, 12), { tone: t === EV.down ? "hi" : "mid" }));
  }
  out.push(D([at([STRIP.x + 3, STRIP.y + 6.2, 0.8]), at([STRIP.x + STRIP.w - 3, STRIP.y + 6.2, 0.8])], { size: 0.45 }));
  // carriage, built at t = 0
  const c = [];
  c.push(halo({ x: -7, y: RAIL.y - 3, w: 14, d: 11, r: 2 }, 3, 0.1, 3));
  c.push(S(k.slabOf({ x: -7, y: RAIL.y - 3, w: 14, d: 11, r: 2 }, 3, 5, P, 3, 0.5), { tone: "hi", crease: "lo" }));
  c.push(L(k.planOutline({ x: -4.5, y: RAIL.y - 0.5, w: 9, d: 6, r: 1 }, 8, P, 2), { tone: "faint" }));
  c.push(S(k.slabOf({ x: -1.3, y: RAIL.y + 8, w: 2.6, d: 4.5, r: 0.6 }, 2.2, 1.2, P, 2), { tone: "hi", crease: "lo" }));
  c.push(S(k.cylinder(0, RAIL.y + 2.5, 2.6, 8, 3, P, 20), { tone: "mid" }));
  c.push(L(k.knurl(0, RAIL.y + 2.5, 2.6, 8, 11, 18, P), { tone: "lo" }));
  out.push(`<g data-part="carriage" transform="${k.translateAlong(P, [T0, 0, 0])}">${c.join("")}</g>`);
  return out.join("");
}

// ---- assemble -----------------------------------------------------------------------------
const svg = k.figureSvg({
  width: WIDTH,
  height: HEIGHT,
  label:
    "Two equipment racks on a bench stand for the two k3s sites, a on the left and b on the right, each with three OpenBao pods, a demo reader, a power switch and a control unit. Between them at the back, a Postgres cabinet carries a dial whose needle names the pod holding the HA lock and whose red arc is the lock's remaining lease. In front, the HAProxy load balancer has a cable to each site and one from the clients. A ruler along the front edge is the timeline of a site a outage and its recovery.",
  body: [
    plate(),
    rack("a"),
    postgres(),
    storageCable("a"),
    rack("b"),
    storageCable("b"),
    lbCable("a"),
    lbCable("b"),
    clips(),
    loadBalancer(),
    clientCable(),
    jack(),
    timeline(),
  ],
});

const CSS = `
.cable-case{stroke-width:2.6!important}
.cable-core{fill:none;stroke:var(--anatomy-paper);stroke-width:1.2;stroke-linecap:round;stroke-linejoin:round;vector-effect:non-scaling-stroke}
.flow{stroke-width:1!important;opacity:0;transition:opacity .6s var(--anatomy-ease)}
.flow[data-on]{opacity:1}
.led{fill:var(--anatomy-paper);stroke:var(--anatomy-lo);stroke-width:.5;transition:fill .5s,stroke .5s}
.led[data-state="standby"],.led[data-state="ok"],.led[data-state="up"]{fill:var(--anatomy-green);stroke:var(--anatomy-green)}
.led[data-state="active"],.led[data-state="traffic"]{fill:var(--anatomy-lit);stroke:var(--anatomy-lit)}
.led[data-state="fail"],.led[data-state="down"]{fill:var(--anatomy-red);stroke:var(--anatomy-red)}
.led[data-state="starting"]{fill:var(--anatomy-mid);stroke:var(--anatomy-mid);animation:blink 1s steps(1,end) infinite}
@keyframes blink{50%{fill:var(--anatomy-paper)}}
.litframe{opacity:0;transition:opacity .6s var(--anatomy-ease)}
.litframe[data-on]{opacity:1}
.litframe .iso-line{stroke-width:.9}
.sled{transition:opacity .8s var(--anatomy-ease)}
.rack[data-power="off"] .sled{opacity:.42}
.logline{transition:opacity .4s}
.logline[data-off]{opacity:0}
.lease{stroke-width:1.4!important}
.iso-stage{outline:none;touch-action:pan-y;cursor:ew-resize}
.iso-stage:focus-visible{outline:1px solid var(--anatomy-muted);outline-offset:6px}
.phase{margin:14px auto 0;max-width:640px;min-height:3.1em;text-align:center;color:var(--anatomy-strong);font-size:14px;line-height:1.55}
.steps li{transition:color .4s}
.steps li[data-now]{color:var(--anatomy-strong)}
.steps li[data-now] b{color:var(--anatomy-strong)}
.notes{margin:10px 0 0;color:var(--anatomy-muted);font-size:12.5px;line-height:1.55}
.steps{margin:8px 0 0;padding-left:1.3em;color:var(--anatomy-muted);font-size:13px;line-height:1.6}
.steps b{color:var(--anatomy-text);font-weight:600;font-variant-numeric:tabular-nums}
@media (max-width:560px){.iso-plate{overflow:hidden;padding-bottom:84px}.iso-stage svg{width:110%;margin-left:-6.5%}.iso-plate-corner[data-corner="readout"]{left:0;white-space:normal;text-align:right;line-height:1.4}.iso-plate-corner[data-corner="hint"]{bottom:40px}}
@media (prefers-reduced-motion:reduce){.led[data-state="starting"]{animation:none}}
`;

const MODEL = readFileSync(join(HERE, "model.mjs"), "utf8").replace(/^export /gm, "");

const live = `
${MODEL}
const P = ${JSON.stringify(P)};
const DIAL = ${JSON.stringify(DIAL)}, DIAL_R = ${DIAL_R}, DIAL_TOP = ${DIAL_TOP};
const SLOT_ANGLE = ${JSON.stringify(SLOT_ANGLE)};
const T0 = ${T0}, T1 = ${T1}, SPEED = 2;
const needleAt = ${needleAt.toString().replace("k.lineOnTop", "lineOnTop")};
const leaseArc = ${leaseArc.toString().replace("k.onTop", "onTop")};
const stage = document.querySelector(".iso-stage");
const svg = stage.querySelector("svg");
const q = (s) => svg.querySelector(s);
const qa = (s) => [...svg.querySelectorAll(s)];
const readout = document.querySelector("[data-readout]");
const phaseEl = document.querySelector("[data-phase]");
const stepEls = [...document.querySelectorAll(".steps li")];
const needle = q('[data-part="needle"]'), lease = q('[data-part="lease"]'), carriage = q('[data-part="carriage"]');
const leds = Object.fromEntries(qa("[data-led]").map((el) => [el.dataset.led, el]));
const frames = Object.fromEntries(qa("[data-active]").map((el) => [el.dataset.active, el]));
const racks = Object.fromEntries(qa(".rack").map((el) => [el.dataset.site, el]));
const switches = Object.fromEntries(qa("[data-switch]").map((el) => [el.dataset.switch, el]));
const lbFlow = Object.fromEntries(qa("[data-lb]").map((el) => [el.dataset.lb, el]));
const pgFlow = Object.fromEntries(qa("[data-pg]").map((el) => [el.dataset.pg, el]));
const clientFlow = q("[data-client]");
const logLines = Object.fromEntries(qa("[data-reader-line]").map((el) => [el.dataset.readerLine, el]));
const still = matchMedia("(prefers-reduced-motion: reduce)");
const set = (el, attr, value) => { if (!el) return; if (value === null || value === false) { if (el.hasAttribute(attr)) el.removeAttribute(attr); } else if (el.getAttribute(attr) !== String(value)) el.setAttribute(attr, value === true ? "" : value); };

let t = 0, shown = 0, angle = SLOT_ANGLE.a0, knob = { a: 6, b: 6 }, carX = T0;
let touring = !still.matches, frame = 0, last = 0, visible = false, idle = 0, lastPhase = "";
const xOfT = (time) => T0 + (time / LOOP) * (T1 - T0);
const ease = (v, to, dt, tau, calm) => (calm ? to : v + (to - v) * (1 - Math.exp(-dt / tau)));
const turnTo = (from, to) => { let d = ((to - from + 540) % 360) - 180; return from + d; };

function draw(s, dt, calm) {
  for (const id of PODS) {
    set(leds[id], "data-state", s.pod[id]);
    set(leds[id + "-lock"], "data-state", s.pod[id] === "active" ? "active" : null);
    set(frames[id], "data-on", s.pod[id] === "active");
  }
  for (const site of ["a", "b"]) {
    set(racks[site], "data-power", s.siteUp[site] ? "on" : "off");
    set(leds["power-" + site], "data-state", s.siteUp[site] ? "up" : null);
    set(leds["k3s-" + site], "data-state", s.siteUp[site] ? "up" : null);
    set(leds["reader-" + site], "data-state", s.reader[site] === "off" ? null : s.reader[site]);
    set(logLines[site], "data-off", s.reader[site] !== "ok");
    set(leds["lb-" + site], "data-state", s.lb[site] ? "up" : "down");
    const sending = s.target === site || (site === "a" && s.writes === "timeout") || (site === "b" && s.writes === "error");
    set(leds["lb-" + site + "-traffic"], "data-state", s.target === site ? "traffic" : null);
    set(lbFlow[site], "data-on", sending);
    set(pgFlow[site], "data-on", s.siteUp[site]);
    knob[site] = ease(knob[site], s.siteUp[site] ? 6 : 0, dt, 0.12, calm);
    switches[site].setAttribute("transform", translateAlong(P, [0, 0, knob[site]]));
  }
  set(clientFlow, "data-on", true);
  angle = ease(angle, turnTo(angle, SLOT_ANGLE[s.holder]), dt, 0.45, calm);
  needle.setAttribute("d", needleAt(angle));
  lease.setAttribute("d", leaseArc(s.lease / LOCK_TTL));
  carX = ease(carX, xOfT(s.t), dt, 0.2, calm);
  carriage.setAttribute("transform", translateAlong(P, [carX, 0, 0]));
  const text = readoutAt(s.t);
  if (readout.textContent !== text) readout.textContent = text;
  if (s.phase !== lastPhase) { lastPhase = s.phase; phaseEl.textContent = s.phase; stage.setAttribute("aria-valuetext", s.phase);
    const now = stepEls.filter((li) => Number(li.dataset.at) <= s.t).pop();
    stepEls.forEach((li) => li.toggleAttribute("data-now", li === now)); }
  stage.setAttribute("aria-valuenow", String(Math.floor(s.t)));
}

function tick(now) {
  const dt = last ? Math.min((now - last) / 1000, 1 / 30) : 1 / 60;
  last = now;
  const calm = still.matches;
  if (touring) { t = (t + dt * SPEED) % LOOP; shown = t; }
  else shown = ease(shown, t, dt, 0.25, calm);
  draw(stateAt(shown), dt, calm);
  frame = visible ? requestAnimationFrame(tick) : 0;
}
const run = () => { if (!frame && visible) { last = 0; frame = requestAnimationFrame(tick); } };
const steer = (to) => {
  touring = false; t = Math.max(0, Math.min(LOOP - 0.01, to));
  clearTimeout(idle); idle = setTimeout(() => { touring = !still.matches; shown = t; run(); }, 3600);
  run();
};
new IntersectionObserver((entries) => { visible = entries[entries.length - 1].isIntersecting; if (visible) run(); }, { rootMargin: "120px 0px" }).observe(stage);
stage.addEventListener("pointermove", (event) => {
  const box = svg.getBoundingClientRect();
  const share = Math.min(1, Math.max(0, ((event.clientX - box.left) / box.width - 0.08) / 0.84));
  steer(share * LOOP);
});
stage.addEventListener("keydown", (event) => {
  const now = t;
  let to = null;
  if (event.key === "ArrowRight" || event.key === "ArrowUp") to = STOPS.find((s) => s > now + 0.5) ?? 0;
  if (event.key === "ArrowLeft" || event.key === "ArrowDown") to = [...STOPS].reverse().find((s) => s < now - 0.5) ?? STOPS[STOPS.length - 1];
  if (event.key === "Home") to = 0;
  if (event.key === "End") to = LOOP - 0.01;
  if (event.key === " ") { event.preventDefault(); touring = !touring; clearTimeout(idle); shown = t; run(); return; }
  if (to === null) return;
  event.preventDefault();
  steer(to + 0.6);
});
const hashT = /t=([\d.]+)/.exec(location.hash)?.[1] ?? window.__figT;
if (hashT !== undefined) { touring = false; t = shown = Number(hashT); }
draw(stateAt(shown), 1, true);
`;

const steps = [
  [0, "Normal. a/openbao-0 holds the lock; HAProxy sends everything to site a, its first choice."],
  [EV.down, "<code>./lab.sh site down a</code>: site a's k3s stops with the active pod on it."],
  [EV.lbDownA, "Two failed checks: HAProxy marks site a down. With no site passing it answers 503."],
  [EV.lock, "The lock row runs out (15 s). b/openbao-1 takes it and becomes active."],
  [EV.lbUpB, "Two good checks: HAProxy sends to site b. Writes work again, 19 s after the outage."],
  [EV.up, "<code>./lab.sh site up a</code>: its pods start one by one, unseal from Postgres and wait as standbys."],
  [EV.readerA, "Site a's reader logs in again and reads through HAProxy, which still sends to site b."],
  [EV.stepDown, "Fail-back: <code>bao operator step-down</code> until the lock lands on a/openbao-0."],
  [EV.lbSwap, "HAProxy sees site b fail and site a pass, and traffic is back on site a."],
];

const plate_ = k.plateHtml({
  fig: "Fig 1",
  title: "Site outage and recovery",
  hint: "Hover to scrub · arrows step · space pauses",
  readout: readoutAt(0),
  keys: [
    { mark: "lit", label: "The active pod, and the traffic HAProxy sends" },
    { mark: "green", label: "Pod unsealed, check passing, reader reading" },
    { mark: "red", label: "Failing check or read; on the dial, the lock's lease" },
    { mark: "dim", label: "A site with its power off" },
  ],
  body: `<div class="iso-stage" tabindex="0" role="slider" aria-label="Site outage timeline: hover or use the arrow keys to move through the events; space pauses the tour" aria-valuemin="0" aria-valuemax="${LOOP}" aria-valuenow="0">${svg}</div><p class="phase" data-phase aria-live="polite">${phaseAt(0)}</p>`,
});
const notes =
  "No cable joins the two racks: the sites' pods can't reach each other, only Postgres and HAProxy. The dial on Postgres has a mark for each pod, site a's on the left and site b's on the right. HAProxy tries site a first and site b as its backup. Timings to 25 s were measured in this lab. Later times only show the order of events.";
const extra = `<section class="iso-legend" style="margin-top:6px"><ol class="steps">${steps.map(([t, s]) => `<li data-at="${t}"><b>t ${String(t).padStart(2, "0")} s</b> · ${s}</li>`).join("")}</ol><p class="notes">${notes}</p></section>`;

const file = theme === "light" ? "site-outage-light.html" : "site-outage.html";
const page = k.pageHtml({ title: "OpenBao HA lab: a site outage and recovery", theme, body: `<style>${CSS}</style>` + plate_ + extra, script: kitScript() + live, width: 860 });
writeFileSync(join(HERE, file), page);
console.log("wrote", file);
