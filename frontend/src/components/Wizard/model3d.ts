// The ECU as real-looking hardware: a populated circuit board in a die-cast
// housing with automotive pin headers.
//
// Standard parts are modelled at their published sizes (LQFP-100: 14 x 14 x
// 1.4 mm body, 0.5 mm lead pitch; LFBGA-292: 17 x 17 mm; SOIC-style drivers,
// 0603 passives, 0.64 mm header pins). One layout unit is 0.2 mm, so the board
// is 180 x 108 mm. The placement of parts and the housing shape come from the
// app's layout, not from Karnex design files, which the HSIS does not contain.

import * as THREE from "three";
import { RoundedBoxGeometry } from "three/examples/jsm/geometries/RoundedBoxGeometry.js";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import type { KarnexVariant } from "../../api/ecuSelectClient";
import { DRIVER_NAME, type PcbLayout, type PcbTrace } from "./pcbLayout";
import { KIND, type AssignedPin, type Kind } from "./wizardModel";

export const S = 0.01;                 // layout px -> world units
export const MM = 0.05;                // millimetres -> world units (1 px = 0.2 mm)
export const X = (x: number) => (x - 480) * S;
export const Z = (y: number) => (y - 292) * S;
const FONT = '"IBM Plex Sans", "Segoe UI", system-ui, sans-serif';

export interface PinHandle {
  pin: AssignedPin;
  post: THREE.Mesh;
  tile: THREE.Mesh;
  hit: THREE.Mesh;
  tip: THREE.Vector3;                  // where a spark would sit
}
export interface TraceHandle {
  kind: Kind;
  leg: PcbTrace["leg"];
  conn?: string;
  mesh: THREE.Mesh;
  pts: THREE.Vector3[];
  length: number;
  lit: boolean;                        // this track serves a pin that is in use
}
export interface Model {
  root: THREE.Group;
  body: THREE.Group;                   // everything that shakes with the unit
  lid: THREE.Group;
  lidMaterials: THREE.Material[];
  pins: Map<string, PinHandle>;
  traces: TraceHandle[];
  chips: Map<Kind, THREE.Mesh[]>;
  leds: THREE.Mesh[];
  tall: THREE.Object3D[];              // parts that visibly lean under acceleration
  /** Parts of the supply input (and the MCU) that can heat up and fail in the simulation. */
  power: Map<string, PowerHandle>;
}
export interface PowerHandle {
  cans?: THREE.Object3D[];             // the capacitor cans, which bulge and lean when they vent
  group: THREE.Object3D;
  mats: THREE.MeshStandardMaterial[];  // the part's own materials: glow and charring
  base: THREE.Color[];                 // their original colours
  top: THREE.Vector3;                  // where sparks and smoke come from (body space)
  scorch: THREE.Mesh;                  // burn mark on the board, hidden until the part fails
}

/* ------------------------------------------------------------------ */
/* textures                                                            */
/* ------------------------------------------------------------------ */

function canvasTexture(w: number, h: number, draw: (g: CanvasRenderingContext2D) => void, srgb = true) {
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  draw(c.getContext("2d")!);
  const t = new THREE.CanvasTexture(c);
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 16;
  return t;
}

function rng(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Fine random grain: the surface of cast, blasted aluminium. */
function grainTexture() {
  const t = canvasTexture(256, 256, (g) => {
    const img = g.createImageData(256, 256);
    const r = rng(7);
    for (let i = 0; i < img.data.length; i += 4) {
      const v = 118 + Math.floor(r() * 40);
      img.data[i] = img.data[i + 1] = img.data[i + 2] = v;
      img.data[i + 3] = 255;
    }
    g.putImageData(img, 0, 0);
  }, false);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.repeat.set(10, 10);
  return t;
}

/**
 * The top of the board. Drawn twice: once in colour (solder mask over a
 * copper pour, tinned pads, white legend) and once as a height map so the
 * copper and the legend catch the light.
 */
function drawBoard(g: CanvasRenderingContext2D, L: PcbLayout, variant: KarnexVariant, projectName: string, bump: boolean) {
  const c = (colour: string, height: string) => (bump ? height : colour);
  const { board: B, mcu } = L;
  g.lineJoin = "round";
  g.lineCap = "round";

  // copper pour under the mask, pulled back from the board edge
  g.fillStyle = c("#093524", "#6a6a6a");
  g.fillRect(B.x, B.y, B.w, B.h);
  g.fillStyle = c("#0f5038", "#8c8c8c");
  g.fillRect(B.x + 5, B.y + 5, B.w - 10, B.h - 10);

  // tracks: a cleared channel in the pour with the track in the middle
  const half = mcu.bga ? 43 : 40;                 // where the MCU's pads end, px from its centre
  const tracks = L.traces.map((t) => {
    const pts = t.pts.map((p) => [...p] as [number, number]);
    if (t.leg === "mcu") pts.unshift([pts[0][0], mcu.cy + half]);
    if (t.leg === "eth" && pts[0][0] === mcu.cx + mcu.s / 2) pts.unshift([mcu.cx + half, pts[0][1]]);
    return { t, pts };
  });
  const stroke = (pts: [number, number][]) => {
    g.beginPath();
    pts.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y)));
    g.stroke();
  };
  const widthOf = (t: PcbTrace) => (t.weight === "power" ? 5 : t.weight === "rail" ? 3 : 1.5);
  g.strokeStyle = c("#093524", "#6a6a6a");
  for (const { t, pts } of tracks) { g.lineWidth = widthOf(t) + 3; stroke(pts); }
  g.strokeStyle = c("#146548", "#9a9a9a");
  for (const { t, pts } of tracks) { g.lineWidth = widthOf(t); stroke(pts); }

  // stitching vias through the pour, and one where each track changes layer
  const r = rng(variant.id.length * 97 + 11);
  const via = (x: number, y: number) => {
    g.fillStyle = c("#1d7755", "#a8a8a8");
    g.beginPath(); g.arc(x, y, 1.9, 0, Math.PI * 2); g.fill();
    g.fillStyle = c("#061d15", "#404040");
    g.beginPath(); g.arc(x, y, 0.8, 0, Math.PI * 2); g.fill();
  };
  for (let i = 0; i < 320; i++) {
    const x = B.x + 14 + r() * (B.w - 28);
    const y = B.y + 14 + r() * (B.h - 60);
    if (Math.abs(x - mcu.cx) < 70 && Math.abs(y - mcu.cy) < 70) continue;
    via(x, y);
  }
  for (const { pts } of tracks) for (const [x, y] of pts.slice(1, -1)) via(x, y);

  // tinned pads
  const pad = (x: number, y: number, w: number, h: number) => {
    g.fillStyle = c("#c9cdd1", "#c8c8c8");
    g.fillRect(x - w / 2, y - h / 2, w, h);
  };
  if (!mcu.bga)
    for (let i = 0; i < 25; i++) {
      const o = (i - 12) * 2.5;                    // 0.5 mm pitch
      pad(mcu.cx + o, mcu.cy - 38.5, 1.4, 7); pad(mcu.cx + o, mcu.cy + 38.5, 1.4, 7);
      pad(mcu.cx - 38.5, mcu.cy + o, 7, 1.4); pad(mcu.cx + 38.5, mcu.cy + o, 7, 1.4);
    }
  for (const b of L.blocks)
    for (const chip of b.chips) {
      const n = Math.max(2, Math.round((chip.w * 0.2) / 1.27) + 1);
      for (let i = 0; i < n; i++) {
        const x = chip.x + chip.w / 2 + (i - (n - 1) / 2) * 6.35;
        pad(x, chip.y - 3.5, 3, 6); pad(x, chip.y + chip.h + 3.5, 3, 6);
      }
    }

  // supply input: a wide rail from part to part, their pads
  {
    const P = L.power;
    g.strokeStyle = c("#093524", "#6a6a6a"); g.lineWidth = 12;
    stroke(P.map((q) => [q.cx, q.cy] as [number, number]));
    g.strokeStyle = c("#146548", "#9a9a9a"); g.lineWidth = 8;
    stroke(P.map((q) => [q.cx, q.cy] as [number, number]));
    for (const q of P) {
      if (q.id === "fuse") { pad(q.cx - 12, q.cy, 9, 15); pad(q.cx + 12, q.cy, 9, 15); }
      else if (q.id === "tvs") { pad(q.cx - 15, q.cy, 12, 17); pad(q.cx + 15, q.cy, 12, 17); }
      else if (q.id === "fet") { pad(q.cx, q.cy - 9, 30, 30); pad(q.cx - 11.4, q.cy + 22, 6, 12); pad(q.cx + 11.4, q.cy + 22, 6, 12); }
      else if (q.id === "cap1" || q.id === "cap2") { pad(q.cx, q.cy - 17, 9, 14); pad(q.cx, q.cy + 17, 9, 14); }
      else if (q.id === "coil") { pad(q.cx - 14, q.cy, 10, 30); pad(q.cx + 14, q.cy, 10, 30); }
      else for (let i = 0; i < 4; i++) { pad(q.cx + (i - 1.5) * 6.35, q.cy - 13, 3, 6); pad(q.cx + (i - 1.5) * 6.35, q.cy + 13, 3, 6); }
    }
  }

  // mounting-hole lands, fiducials, test points
  for (const [x, y] of L.holes) {
    g.fillStyle = c("#d2ae56", "#d0d0d0");
    g.beginPath(); g.arc(x, y, 13, 0, Math.PI * 2); g.fill();
  }
  for (const [x, y] of [[B.x + 22, B.y + B.h - 22], [B.x + B.w - 22, B.y + 78], [B.x + 150, B.y + 22]] as const) {
    g.fillStyle = c("#0a3324", "#5a5a5a");
    g.beginPath(); g.arc(x, y, 5, 0, Math.PI * 2); g.fill();
    g.fillStyle = c("#c9cdd1", "#c8c8c8");
    g.beginPath(); g.arc(x, y, 2, 0, Math.PI * 2); g.fill();
  }
  for (let i = 0; i < 6; i++) {
    g.fillStyle = c("#d2ae56", "#c8c8c8");
    g.beginPath(); g.arc(610 + i * 14, 58, 2.6, 0, Math.PI * 2); g.fill();
  }

  // legend
  const ink = c("rgba(236,241,234,.95)", "#b4b4b4");
  const silk = (text: string, x: number, y: number, size = 8, weight = 500, align: CanvasTextAlign = "left") => {
    g.font = `${weight} ${size}px ${FONT}`;
    g.textAlign = align;
    g.fillStyle = ink;
    g.fillText(text, x, y);
  };
  g.strokeStyle = ink;
  g.lineWidth = 0.9;
  silk(variant.name.replace("—", "").replace(/\s+/g, " ").toUpperCase(), 96, 56, 12, 700);
  silk((projectName || "UNNAMED PROJECT").toUpperCase().slice(0, 44), 96, 72);
  silk(`SUPPLY ${variant.supply.replace(/\s*\(.*\)/, "").toUpperCase()}`, 96, 86);
  silk("U1", mcu.cx - 44, mcu.cy - 50);
  silk("Y1", mcu.cx + mcu.s / 2 + 22, mcu.cy + 54);
  silk("X10 DEBUG", 786, 126);
  silk("TP1-6", 610, 72);
  silk("LD1-4", 360, 86);
  for (const q of L.power) {
    const below = q.cy + q.h / 2 + (q.id === "fet" ? 22 : 9);
    silk(q.ref, q.cx, below, 6.5, 600, "center");
    if (q.id === "cap1" || q.id === "cap2") silk("+", q.cx - 16, q.cy - 18, 9, 700, "center");
    if (q.id === "tvs" || q.id === "fuse") g.strokeRect(q.cx - q.w / 2 - 3, q.cy - q.h / 2 - 3, q.w + 6, q.h + 6);
  }
  silk("24V IN", 96, 104, 6.5, 600);
  if (L.eth.present) silk("ETHERNET", 810, mcu.cy - 26);
  g.strokeRect(mcu.cx - 46, mcu.cy - 46, 92, 92);
  g.beginPath(); g.moveTo(mcu.cx - 46, mcu.cy + 40); g.lineTo(mcu.cx - 40, mcu.cy + 46); g.stroke();   // pin 1
  let ref = 2;
  for (const b of L.blocks) {
    silk(`${DRIVER_NAME[b.kind] ?? ""}`, b.cx - 7, L.rowY - 9, 8, 600, "right");
    for (const chip of b.chips) {
      g.strokeRect(chip.x - 1.5, chip.y - 8, chip.w + 3, chip.h + 16);
      silk(`U${ref++}`, chip.x + chip.w / 2, chip.y + chip.h + 17, 6, 500, "center");
    }
  }
  for (const cn of L.conns) silk(cn.id, cn.x - 4, L.padTop - 16, 11, 700, "right");
}

function boardTextures(L: PcbLayout, variant: KarnexVariant, projectName: string) {
  const k = 3;
  const make = (bump: boolean) =>
    canvasTexture(L.board.w * k, L.board.h * k, (g) => {
      g.scale(k, k);
      g.translate(-L.board.x, -L.board.y);
      drawBoard(g, L, variant, projectName, bump);
    }, !bump);
  return { map: make(false), bump: make(true) };
}

/** Laser marking on top of a chip. */
function markTexture(lines: { text: string; size: number; weight?: number }[], dot = true) {
  return canvasTexture(256, 256, (g) => {
    g.fillStyle = "#1c1e21";
    g.fillRect(0, 0, 256, 256);
    g.textAlign = "center";
    g.fillStyle = "#a9afb6";
    let y = 128 - ((lines.length - 1) * 34) / 2;
    for (const l of lines) {
      g.font = `${l.weight ?? 500} ${l.size}px ${FONT}`;
      g.fillText(l.text, 128, y + l.size / 3);
      y += 36;
    }
    if (dot) { g.fillStyle = "#101214"; g.beginPath(); g.arc(28, 228, 9, 0, Math.PI * 2); g.fill(); }
  });
}

function labelTexture(variant: KarnexVariant, ecuName: string, projectName: string) {
  return canvasTexture(880, 264, (g) => {
    g.fillStyle = "#e9ebed";
    g.fillRect(0, 0, 880, 264);
    g.fillStyle = "#15181c";
    g.font = `700 30px ${FONT}`;
    g.fillText("K A R N E X", 36, 56);
    g.font = `600 22px ${FONT}`;
    g.textAlign = "right";
    g.fillText(variant.tier.toUpperCase(), 844, 56);
    g.textAlign = "left";
    g.fillRect(36, 74, 808, 3);
    g.font = `600 34px ${FONT}`;
    g.fillText(ecuName.slice(0, 38), 36, 128);
    g.fillStyle = "#3a414a";
    g.font = `500 24px ${FONT}`;
    g.fillText((projectName || "Unnamed project").slice(0, 52), 36, 170);
    g.fillText(variant.mcu, 36, 204);
    g.fillText(`Supply ${variant.supply}`, 36, 238);
  });
}

function textDecal(text: string) {
  return canvasTexture(128, 64, (g) => {
    g.clearRect(0, 0, 128, 64);
    g.font = `700 44px ${FONT}`;
    g.textAlign = "center";
    g.fillStyle = "#d9dde2";
    g.fillText(text, 64, 48);
  });
}

/* ------------------------------------------------------------------ */
/* model                                                               */
/* ------------------------------------------------------------------ */

interface Box { x: number; y: number; z: number; w: number; h: number; d: number; ry?: number }

export function buildModel(L: PcbLayout, variant: KarnexVariant, projectName: string, ecuName: string): Model {
  const root = new THREE.Group();
  const body = new THREE.Group();
  root.add(body);
  const pins = new Map<string, PinHandle>();
  const traces: TraceHandle[] = [];
  const chips = new Map<Kind, THREE.Mesh[]>();
  const leds: THREE.Mesh[] = [];
  const tall: THREE.Object3D[] = [];
  const power = new Map<string, PowerHandle>();

  const std = (color: string, metalness = 0, roughness = 0.6) => new THREE.MeshStandardMaterial({ color, metalness, roughness });
  const mold = std("#1b1d20", 0, 0.62);
  const tin = std("#cfd3d7", 1, 0.3);
  const gold = std("#dab65b", 1, 0.25);
  const plastic = std("#16181b", 0, 0.48);
  const steel = std("#b4bac1", 1, 0.34);
  const grain = grainTexture();
  const cast = () => {
    const m = new THREE.MeshStandardMaterial({ color: "#8f98a2", metalness: 1, roughness: 0.55, roughnessMap: grain, bumpMap: grain, bumpScale: 0.6 });
    return m;
  };

  const mesh = (parent: THREE.Object3D, geo: THREE.BufferGeometry, mat: THREE.Material | THREE.Material[], x: number, y: number, z: number) => {
    const m = new THREE.Mesh(geo, mat);
    m.position.set(x, y, z);
    m.castShadow = true;
    m.receiveShadow = true;
    parent.add(m);
    return m;
  };
  const box = (w: number, h: number, d: number) => new THREE.BoxGeometry(w, h, d);
  const rbox = (w: number, h: number, d: number, r: number) => new RoundedBoxGeometry(w, h, d, 3, Math.min(r, w / 2, h / 2, d / 2));

  // Many small identical parts (leads, end caps, passives) are collected and
  // merged into one mesh per material. Not instanced: the ambient-occlusion
  // pass draws instanced meshes without their per-instance positions.
  const batches = new Map<THREE.Material, Box[]>();
  const batch = (mat: THREE.Material, b: Box) => { if (!batches.has(mat)) batches.set(mat, []); batches.get(mat)!.push(b); };
  const flush = () => {
    for (const [mat, list] of batches) {
      const parts = list.map((b) => {
        const g = box(b.w, b.h, b.d);
        if (b.ry) g.rotateY(b.ry);
        g.translate(b.x, b.y, b.z);
        return g;
      });
      const merged = mergeGeometries(parts);
      parts.forEach((g) => g.dispose());
      mesh(body, merged, mat, 0, 0, 0);
    }
  };

  /* --- circuit board, 1.6 mm --- */
  const bw = L.board.w * S, bd = L.board.h * S, bt = 1.6 * MM;
  const tex = boardTextures(L, variant, projectName);
  const top = new THREE.MeshStandardMaterial({ map: tex.map, bumpMap: tex.bump, bumpScale: 0.9, roughness: 0.36, metalness: 0.1 });
  const fr4 = std("#8a8151", 0, 0.75);
  mesh(body, box(bw, bt, bd), [fr4, fr4, top, std("#0d4532", 0, 0.5), fr4, fr4], 0, -bt / 2, 0);

  /* --- small parts --- */
  const resistor = std("#131416", 0, 0.5);
  const ceramic = std("#b79668", 0, 0.55);
  /** 0603 chip part, 1.6 x 0.8 mm, with tinned end caps. */
  const passive = (x: number, z: number, type: "r" | "c", ry = 0) => {
    const l = 1.6 * MM, w = 0.8 * MM, h = (type === "c" ? 0.8 : 0.45) * MM, cap = 0.3 * MM;
    const dx = Math.cos(ry) * (l / 2 - cap / 2), dz = -Math.sin(ry) * (l / 2 - cap / 2);
    batch(type === "c" ? ceramic : resistor, { x, y: h / 2, z, w: l - 2 * cap, h, d: w, ry });
    batch(tin, { x: x - dx, y: h / 2, z: z - dz, w: cap, h: h * 1.02, d: w * 1.02, ry });
    batch(tin, { x: x + dx, y: h / 2, z: z + dz, w: cap, h: h * 1.02, d: w * 1.02, ry });
  };
  /** Gull-wing lead: a foot on the pad and the rise into the package. */
  const lead = (x: number, z: number, alongX: boolean, w: number) => {
    const foot = 1.0 * MM;
    batch(tin, alongX ? { x, y: 0.1 * MM, z, w: foot, h: 0.2 * MM, d: w } : { x, y: 0.1 * MM, z, w, h: 0.2 * MM, d: foot });
  };
  /** Leaded IC with leads on the two sides facing -z and +z. */
  const ic = (kind: Kind, x: number, z: number, w: number, d: number, on: boolean, marking: THREE.Texture | null) => {
    const h = 1.5 * MM;
    const n = Math.max(2, Math.round(w / MM / 1.27) + 1);
    for (let i = 0; i < n; i++) {
      const lx = x + (i - (n - 1) / 2) * 1.27 * MM;
      lead(lx, z - d / 2 - 0.5 * MM, false, 0.42 * MM);
      lead(lx, z + d / 2 + 0.5 * MM, false, 0.42 * MM);
      batch(tin, { x: lx, y: 0.55 * MM, z: z - d / 2 - 0.08 * MM, w: 0.42 * MM, h: 0.9 * MM, d: 0.2 * MM });
      batch(tin, { x: lx, y: 0.55 * MM, z: z + d / 2 + 0.08 * MM, w: 0.42 * MM, h: 0.9 * MM, d: 0.2 * MM });
    }
    const side = mold.clone();
    const topMat = marking ? new THREE.MeshStandardMaterial({ map: marking, roughness: 0.6, emissive: 0x000000 }) : side;
    const m = mesh(body, box(w, h, d), [side, side, topMat, side, side, side], x, 0.15 * MM + h / 2, z);
    m.userData.on = on;
    if (!chips.has(kind)) chips.set(kind, []);
    chips.get(kind)!.push(m);
    return m;
  };
  const screw = (parent: THREE.Object3D, x: number, y: number, z: number, r: number) => {
    const head = mesh(parent, new THREE.CylinderGeometry(r * 0.82, r, r * 0.55, 28), steel, x, y + r * 0.275, z);
    const recess = new THREE.Mesh(new THREE.CylinderGeometry(r * 0.42, r * 0.42, 0.01, 6), std("#2a2e33", 1, 0.5));
    recess.position.y = r * 0.28;
    head.add(recess);
    return head;
  };

  /* --- MCU --- */
  const part = variant.mcu.replace(variant.mcuVendor, "").replace(/\(.*\)/, "").trim();
  const mark = markTexture([
    { text: variant.mcuVendor.toUpperCase(), size: 22 },
    { text: part, size: part.length > 9 ? 27 : 34, weight: 600 },
    { text: L.mcu.bga ? "LFBGA-292" : "LQFP-100", size: 18 },
  ]);
  const mx = X(L.mcu.cx), mz = Z(L.mcu.cy);
  const markMat = new THREE.MeshStandardMaterial({ map: mark, roughness: 0.6 });
  if (L.mcu.bga) {
    const sub = std("#18301f", 0, 0.6);                                   // 17 x 17 mm substrate on its balls
    mesh(body, box(17 * MM, 0.5 * MM, 17 * MM), sub, mx, 0.55 * MM, mz);
    batch(tin, { x: mx, y: 0.15 * MM, z: mz, w: 16.2 * MM, h: 0.3 * MM, d: 16.2 * MM });
    mesh(body, rbox(15 * MM, 0.9 * MM, 15 * MM, 0.01), [mold, mold, markMat, mold, mold, mold], mx, 1.25 * MM, mz);
  } else {
    for (let i = 0; i < 25; i++) {                                         // 100 leads, 0.5 mm pitch
      const o = (i - 12) * 0.5 * MM;
      for (const s of [-1, 1]) {
        lead(mx + o, mz + s * 7.6 * MM, false, 0.22 * MM); lead(mx + s * 7.6 * MM, mz + o, true, 0.22 * MM);
        batch(tin, { x: mx + o, y: 0.5 * MM, z: mz + s * 7.1 * MM, w: 0.22 * MM, h: 0.8 * MM, d: 0.16 * MM });
        batch(tin, { x: mx + s * 7.1 * MM, y: 0.5 * MM, z: mz + o, w: 0.16 * MM, h: 0.8 * MM, d: 0.22 * MM });
      }
    }
    mesh(body, rbox(14 * MM, 1.4 * MM, 14 * MM, 0.012), [mold, mold, markMat, mold, mold, mold], mx, 0.85 * MM, mz);
  }
  // decoupling capacitors round the MCU, the crystal and its load capacitors
  for (let i = 0; i < 6; i++) {
    const o = (i - 2.5) * 12 * S;
    passive(mx + o, mz - 53 * S, "c");
    passive(mx - 53 * S, mz + o, "c", Math.PI / 2);
    passive(mx + 53 * S, mz + o - 0.2, "c", Math.PI / 2);
  }
  const yx = X(L.mcu.cx + L.mcu.s / 2 + 37), yz = Z(L.mcu.cy + 32);
  mesh(body, rbox(5 * MM, 1.1 * MM, 3.2 * MM, 0.02), std("#c9ced4", 1, 0.22), yx, 0.55 * MM, yz);
  passive(yx - 0.1, yz + 0.14, "c"); passive(yx + 0.12, yz + 0.14, "c");
  if (variant.id === "abs") ic("other", X(L.mcu.cx - L.mcu.s / 2 - 55), Z(L.mcu.cy + 23), 5 * MM, 3.9 * MM, false, null);

  /* --- driver stages --- */
  const marks = new Map<Kind, THREE.Texture>();
  for (const b of L.blocks) {
    if (!marks.has(b.kind)) marks.set(b.kind, markTexture([{ text: KIND[b.kind].short || "PWR", size: 70, weight: 600 }]));
    let right = b.cx;
    for (const c of b.chips) {
      ic(b.kind, X(c.x + c.w / 2), Z(c.y + c.h / 2), c.w * S, c.h * S, c.on, marks.get(b.kind)!);
      right = Math.max(right, c.x + c.w);
    }
    // a couple of passives beside each stage
    passive(X(right + 9), Z(L.rowY + 12), "c", Math.PI / 2);
    passive(X(right + 9), Z(L.rowY + 28), "r", Math.PI / 2);
    if (b.kind === "power") {
      // 5 mm aluminium electrolytic on its plastic base
      const g = new THREE.Group();
      g.position.set(X(b.cx + 14), 0, Z(L.rowY + 19));
      mesh(g, box(5.4 * MM, 0.6 * MM, 5.4 * MM), plastic, 0, 0.3 * MM, 0);
      mesh(g, new THREE.CylinderGeometry(2.5 * MM, 2.5 * MM, 5.4 * MM, 40), std("#d9dde1", 1, 0.22), 0, 3.3 * MM, 0);
      const markTop = new THREE.Mesh(new THREE.CircleGeometry(2.4 * MM, 32, 0, Math.PI), std("#15171a", 0, 0.6));
      markTop.rotation.x = -Math.PI / 2;
      markTop.position.y = 6.02 * MM;
      g.add(markTop);
      body.add(g);
      tall.push(g);
    }
  }

  /* --- supply input: fuse, TVS, reverse-polarity MOSFET, bulk capacitors, inductor, regulator --- */
  {
    const own = (color: string, metalness = 0, roughness = 0.6) => std(color, metalness, roughness);
    const scorchTex = canvasTexture(128, 128, (g) => {
      const grd = g.createRadialGradient(64, 64, 4, 64, 64, 62);
      grd.addColorStop(0, "rgba(8,6,5,.95)"); grd.addColorStop(0.45, "rgba(20,14,10,.75)"); grd.addColorStop(1, "rgba(20,14,10,0)");
      g.fillStyle = grd; g.fillRect(0, 0, 128, 128);
    });
    const handle = (id: string, group: THREE.Object3D, mats: THREE.MeshStandardMaterial[], topY: number, r: number) => {
      const scorch = new THREE.Mesh(new THREE.PlaneGeometry(r * 2, r * 2),
        new THREE.MeshBasicMaterial({ map: scorchTex, transparent: true, depthWrite: false, opacity: 0, polygonOffset: true, polygonOffsetFactor: -2 }));
      scorch.rotation.x = -Math.PI / 2;
      scorch.position.set(group.position.x, 0.004, group.position.z);
      scorch.visible = false;
      body.add(scorch);
      power.set(id, { group, mats, base: mats.map((m) => m.color.clone()), top: new THREE.Vector3(group.position.x, topY, group.position.z), scorch });
    };
    const caps: { g: THREE.Group; mats: THREE.MeshStandardMaterial[] }[] = [];
    for (const q of L.power) {
      const g = new THREE.Group();
      g.position.set(X(q.cx), 0, Z(q.cy));
      body.add(g);
      if (q.id === "fuse") {
        // 2410 ceramic fuse: white body, tinned end caps
        const m = own("#e8e4da", 0, 0.5), cap = own("#cfd3d7", 1, 0.3);
        mesh(g, box(4.3 * MM, 2.5 * MM, 2.6 * MM), m, 0, 1.3 * MM, 0);
        mesh(g, box(1.0 * MM, 2.6 * MM, 2.7 * MM), cap, -2.6 * MM, 1.3 * MM, 0);
        mesh(g, box(1.0 * MM, 2.6 * MM, 2.7 * MM), cap, 2.6 * MM, 1.3 * MM, 0);
        handle("fuse", g, [m, cap], 2.7 * MM, 0.5);
      } else if (q.id === "tvs") {
        // DO-214AB: moulded body, J-leads, cathode band
        const m = own("#1b1d20", 0, 0.6);
        const topTex = canvasTexture(128, 110, (c2) => {
          c2.fillStyle = "#1b1d20"; c2.fillRect(0, 0, 128, 110);
          c2.fillStyle = "#b9bdc2"; c2.fillRect(8, 0, 12, 110);
          c2.fillStyle = "#b9bdc2"; c2.font = `600 26px ${FONT}`; c2.textAlign = "center"; c2.fillText("SM8S36A", 72, 62);
        });
        const topM = new THREE.MeshStandardMaterial({ map: topTex, roughness: 0.6 });
        mesh(g, rbox(7 * MM, 2.3 * MM, 6 * MM, 0.01), [m, m, topM, m, m, m], 0, 1.3 * MM, 0);
        for (const s2 of [-1, 1]) mesh(g, box(1.1 * MM, 1.2 * MM, 3 * MM), tin, s2 * 3.7 * MM, 0.6 * MM, 0);
        handle("tvs", g, [m, topM], 2.5 * MM, 0.75);
      } else if (q.id === "fet") {
        // DPAK: drain tab soldered to a copper area, two leads
        const m = own("#1b1d20", 0, 0.6);
        mesh(g, box(6.6 * MM, 0.5 * MM, 6.6 * MM), tin, 0, 0.25 * MM, -1.6 * MM);
        mesh(g, rbox(6.6 * MM, 2.3 * MM, 6.1 * MM, 0.01), m, 0, 1.2 * MM, -1.2 * MM);
        for (const s2 of [-1, 1]) mesh(g, box(0.8 * MM, 0.5 * MM, 2.9 * MM), tin, s2 * 2.28 * MM, 0.3 * MM, 3.2 * MM);
        handle("fet", g, [m], 2.4 * MM, 0.7);
      } else if (q.id === "cap1" || q.id === "cap2") {
        // 8 x 10.5 mm aluminium electrolytic on its base, vent scored into the top
        const can = own("#d9dde1", 1, 0.22), base = own("#16181b", 0, 0.5);
        mesh(g, box(8.4 * MM, 0.9 * MM, 8.4 * MM), base, 0, 0.45 * MM, 0);
        mesh(g, new THREE.CylinderGeometry(4 * MM, 4 * MM, 9.6 * MM, 48), can, 0, 5.7 * MM, 0);
        const topTex = canvasTexture(128, 128, (c2) => {
          c2.fillStyle = "#d4d8dc"; c2.beginPath(); c2.arc(64, 64, 64, 0, Math.PI * 2); c2.fill();
          c2.fillStyle = "#15171a"; c2.beginPath(); c2.arc(64, 64, 62, Math.PI * 0.5, Math.PI * 1.5); c2.fill();
          c2.strokeStyle = "#9aa0a6"; c2.lineWidth = 2.5;
          c2.beginPath(); c2.moveTo(64, 20); c2.lineTo(64, 108); c2.moveTo(30, 44); c2.lineTo(64, 64); c2.lineTo(30, 84); c2.stroke();
          c2.fillStyle = "#e9ecef"; c2.font = `600 17px ${FONT}`; c2.textAlign = "center";
          c2.fillText("220", 36, 60); c2.fillText("50V", 36, 80);
        });
        const lid2 = new THREE.MeshStandardMaterial({ map: topTex, metalness: 0.6, roughness: 0.35 });
        const t = new THREE.Mesh(new THREE.CircleGeometry(3.95 * MM, 40), lid2);
        t.rotation.x = -Math.PI / 2; t.position.y = 10.52 * MM;
        g.add(t);
        tall.push(g);
        caps.push({ g, mats: [can, lid2] });
      } else if (q.id === "coil") {
        // shielded power inductor, ferrite body with a printed value
        const m = own("#2b2d30", 0.1, 0.8);
        const topTex = canvasTexture(96, 96, (c2) => {
          c2.fillStyle = "#2b2d30"; c2.fillRect(0, 0, 96, 96);
          c2.fillStyle = "#c7cbd0"; c2.font = `600 30px ${FONT}`; c2.textAlign = "center"; c2.fillText("220", 48, 58);
        });
        const topM = new THREE.MeshStandardMaterial({ map: topTex, roughness: 0.8 });
        mesh(g, rbox(7 * MM, 4.5 * MM, 7 * MM, 0.03), [m, m, topM, m, m, m], 0, 2.4 * MM, 0);
        for (const s2 of [-1, 1]) mesh(g, box(1.2 * MM, 0.5 * MM, 5 * MM), tin, s2 * 3.3 * MM, 0.25 * MM, 0);
      } else {
        const m = own("#1b1d20", 0, 0.6);
        const topM = new THREE.MeshStandardMaterial({ map: markTexture([{ text: "REG", size: 64, weight: 600 }]), roughness: 0.6 });
        mesh(g, box(4.9 * MM, 1.5 * MM, 3.9 * MM), [m, m, topM, m, m, m], 0, 0.9 * MM, 0);
        for (let i = 0; i < 4; i++) for (const s2 of [-1, 1]) mesh(g, box(0.42 * MM, 0.25 * MM, 1.1 * MM), tin, (i - 1.5) * 1.27 * MM, 0.13 * MM, s2 * 2.5 * MM);
        handle("reg", g, [m, topM], 1.7 * MM, 0.55);
      }
    }
    // the two capacitors behave as one
    if (caps.length) {
      const mid = new THREE.Group();
      mid.position.set((caps[0].g.position.x + caps[caps.length - 1].g.position.x) / 2, 0, caps[0].g.position.z);
      handle("cap", mid, caps.flatMap((c2) => c2.mats), 10.6 * MM, 1.0);
      const h = power.get("cap")!;
      h.group = caps[0].g.parent!;
      h.cans = caps.map((c2) => c2.g);
    }
    // a few 0603 parts round the regulator and the TVS, as on a real input stage
    const rq = L.power.find((q) => q.id === "reg")!, fq = L.power.find((q) => q.id === "fuse")!;
    passive(X(rq.cx - 8), Z(rq.cy + 24), "c"); passive(X(rq.cx + 8), Z(rq.cy + 24), "r"); passive(X(rq.cx + 22), Z(rq.cy), "c", Math.PI / 2);
    passive(X(fq.cx), Z(fq.cy + 20), "c"); passive(X(fq.cx + 26), Z(fq.cy + 26), "r");
  }

  /* --- status LEDs, debug header, Ethernet --- */
  {
    for (let i = 0; i < 4; i++) {
      const lens = new THREE.MeshStandardMaterial({ color: "#e9efe4", roughness: 0.25, transparent: true, opacity: 0.85, emissive: "#3cf08f", emissiveIntensity: 0 });
      const lx = X(365.5 + i * 20), lz = Z(69);
      batch(tin, { x: lx - 0.6 * MM, y: 0.2 * MM, z: lz, w: 0.4 * MM, h: 0.4 * MM, d: 0.8 * MM });
      batch(tin, { x: lx + 0.6 * MM, y: 0.2 * MM, z: lz, w: 0.4 * MM, h: 0.4 * MM, d: 0.8 * MM });
      leds.push(mesh(body, rbox(1.0 * MM, 0.6 * MM, 0.8 * MM, 0.004), lens, lx, 0.45 * MM, lz));
    }
  }
  {
    const hx = X(818), hz = Z(95);                                          // 2 x 5 shrouded header
    mesh(body, box(15 * MM, 2.4 * MM, 7 * MM), plastic, hx, 1.2 * MM, hz);
    for (const [dx, dz, w, d] of [[0, -3.2, 15, 0.7], [0, 3.2, 15, 0.7], [-7.2, 0, 0.7, 7], [7.2, 0, 0.7, 7]] as const)
      mesh(body, box(w * MM, 6.4 * MM, d * MM), plastic, hx + dx * MM, 5.6 * MM, hz + dz * MM);
    for (let i = 0; i < 10; i++)
      batch(gold, { x: hx + ((i % 5) - 2) * 2.54 * MM, y: 5.2 * MM, z: hz + (Math.floor(i / 5) - 0.5) * 2.54 * MM, w: 0.64 * MM, h: 6 * MM, d: 0.64 * MM });
  }
  if (L.eth.present) {
    const p = L.eth.phy;
    ic("ethernet", X(p.x + p.w / 2), Z(p.y + p.h / 2), 6 * MM, 6 * MM, L.eth.on, markTexture([{ text: "PHY", size: 64, weight: 600 }]));
    const j = L.eth.jack;
    mesh(body, rbox(8 * MM, 6 * MM, 9 * MM, 0.02), plastic, X(j.x + 10), 3 * MM, Z(j.y + j.h / 2));
    passive(X(p.x + p.w + 14), Z(p.y + 10), "c"); passive(X(p.x + p.w + 14), Z(p.y + 24), "r");
  }
  for (const [x, y] of L.holes) screw(body, X(x), 0, Z(y), 2.6 * MM);
  {
    // the MCU can be destroyed too: give it a handle (its package material is shared, so it gets none of its own)
    const g = new THREE.Group();
    g.position.set(mx, 0, mz);
    const scorch = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial({ transparent: true, opacity: 0, depthWrite: false }));
    scorch.visible = false;
    power.set("mcu", { group: g, mats: [markMat], base: [markMat.color.clone()], top: new THREE.Vector3(mx, 1.8 * MM, mz), scorch });
  }

  /* --- track overlays: lit only for signal colours and the simulation --- */
  for (const t of L.traces) {
    const w = (t.weight === "power" ? 1.0 : t.weight === "rail" ? 0.6 : 0.4) * MM;
    const pts = t.pts.map(([x, y]) => new THREE.Vector3(X(x), 0.012, Z(y)));
    const segs: THREE.BufferGeometry[] = [];
    let length = 0;
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1], b2 = pts[i];
      const len = a.distanceTo(b2);
      length += len;
      const seg = box(Math.abs(b2.x - a.x) + w, 0.006, Math.abs(b2.z - a.z) + w);
      seg.translate((a.x + b2.x) / 2, 0.012, (a.z + b2.z) / 2);
      segs.push(seg);
    }
    const colour = t.weight === "signal" ? KIND[t.kind].color : KIND.power.color;
    const mat = new THREE.MeshStandardMaterial({ color: "#000", emissive: colour, emissiveIntensity: 0.9, transparent: true, opacity: 0, depthWrite: false, toneMapped: false });
    const m = new THREE.Mesh(mergeGeometries(segs), mat);
    m.visible = false;
    body.add(m);
    traces.push({ kind: t.kind, leg: t.leg, conn: t.conn, mesh: m, pts, length, lit: t.lit });
  }

  /* --- connectors: PBT shroud, 0.64 mm tinned pins --- */
  const pitchY = L.pitch * S;
  const zBack = Z(L.padTop - 9);
  const zFront = Z(606);
  const depth = zFront - zBack;
  const cav = Math.min(0.56, depth * 0.5);
  let connTop = 0.4;
  const spans: [number, number][] = [];
  for (const c of L.conns) {
    const w = (c.width + 18) * S;
    const cx = X(c.x + c.width / 2);
    const H = c.rows * pitchY + 0.17;
    const t = 0.045;
    connTop = Math.max(connTop, H);
    spans.push([cx - w / 2, cx + w / 2]);
    mesh(body, rbox(w, H, depth - cav, 0.03), plastic, cx, H / 2, zBack + (depth - cav) / 2);
    const zc = zFront - cav / 2;
    mesh(body, box(w, t, cav), plastic, cx, H - t / 2, zc);
    mesh(body, box(w, t, cav), plastic, cx, t / 2, zc);
    mesh(body, box(t, H, cav), plastic, cx - w / 2 + t / 2, H / 2, zc);
    mesh(body, box(t, H, cav), plastic, cx + w / 2 - t / 2, H / 2, zc);
    // latch ramp, coding ribs and a rib between pin blocks
    mesh(body, box(0.5, 0.05, 0.3), plastic, cx, H + 0.025, zFront - 0.26);
    mesh(body, box(0.5, 0.05, 0.08), plastic, cx, H + 0.06, zFront - 0.37);
    for (const sx of [-1, 1]) mesh(body, box(0.05, 0.05, cav * 0.9), plastic, cx + sx * w * 0.3, H - t - 0.025, zc);
    const xs = [...new Set(c.cells.map((cell) => Math.round(cell.x * 10) / 10))].sort((a, b) => a - b);
    for (let i = 1; i < xs.length; i++)
      if (xs[i] - xs[i - 1] > L.pitch * 1.3) mesh(body, box(t, H - 2 * t, cav), plastic, X((xs[i] + xs[i - 1]) / 2), H / 2, zc);
    const decal = new THREE.Mesh(new THREE.PlaneGeometry(0.44, 0.22), new THREE.MeshStandardMaterial({ map: textDecal(c.id), transparent: true, roughness: 0.6 }));
    decal.rotation.x = -Math.PI / 2;
    decal.position.set(cx - w / 2 + 0.32, H + 0.002, zBack + 0.2);
    body.add(decal);

    for (const cell of c.cells) {
      const p = cell.pin;
      if (p.kind === "nc") continue;
      const px = X(cell.x);
      const py = 0.085 + (c.rows - 1 - cell.row + 0.5) * pitchY;
      const post = mesh(body, box(0.64 * MM, 0.64 * MM, cav * 0.8), new THREE.MeshStandardMaterial({ color: "#cfd3d7", metalness: 1, roughness: 0.3, emissive: "#000" }), px, py, zFront - cav + cav * 0.4);
      const colour = KIND[p.kind].color;
      const tile = new THREE.Mesh(
        new THREE.PlaneGeometry(L.pitch * S * 0.74, pitchY * 0.74),
        new THREE.MeshStandardMaterial({ color: new THREE.Color(colour).multiplyScalar(0.3), emissive: colour, emissiveIntensity: 0.7, roughness: 0.9, toneMapped: false }),
      );
      tile.position.set(px, py, zFront - cav + 0.004);
      tile.visible = false;
      body.add(tile);
      const hit = new THREE.Mesh(box(L.pitch * S * 0.95, pitchY * 0.95, cav), new THREE.MeshBasicMaterial({ transparent: true, opacity: 0, depthWrite: false }));
      hit.position.set(px, py, zFront - cav / 2);
      hit.visible = false;                       // picked by the pointer, never drawn
      hit.userData.pinKey = `${p.connector}.${p.pin}`;
      body.add(hit);
      pins.set(`${p.connector}.${p.pin}`, { pin: p, post, tile, hit, tip: new THREE.Vector3(px, py, zFront - 0.06) });
    }
  }

  /* --- housing: die-cast base and cover --- */
  const hw = bw + 0.6;
  const hd = bd + 0.5;
  const baseY = -0.4;
  mesh(body, rbox(hw, 0.16, hd, 0.06), cast(), 0, baseY, 0);
  mesh(body, box(hw - 0.1, 0.03, hd - 0.1), std("#0c0d0f", 0, 0.8), 0, baseY + 0.095, 0);       // seal
  for (const [x, y] of L.holes) mesh(body, new THREE.CylinderGeometry(0.09, 0.11, 0.26, 20), cast(), X(x), -bt - 0.13, Z(y));
  const earShape = new THREE.Shape();
  earShape.absarc(0, 0, 0.36, 0, Math.PI * 2);
  earShape.holes.push(new THREE.Path().absarc(0, 0, 0.14, 0, Math.PI * 2));
  const earGeo = new THREE.ExtrudeGeometry(earShape, { depth: 0.14, bevelEnabled: true, bevelSize: 0.015, bevelThickness: 0.015, bevelSegments: 2, curveSegments: 32 });
  earGeo.rotateX(Math.PI / 2);
  for (const sx of [-1, 1])
    for (const sz of [-1, 1]) {
      mesh(body, earGeo, cast(), sx * (hw / 2 + 0.3), baseY + 0.07, sz * (hd / 2 - 0.7));
      mesh(body, box(0.4, 0.14, 0.5), cast(), sx * (hw / 2 + 0.06), baseY, sz * (hd / 2 - 0.7));
    }

  const lid = new THREE.Group();
  const lidMaterials: THREE.Material[] = [];
  const own = <T extends THREE.Material>(m: T) => { m.transparent = true; lidMaterials.push(m); return m; };
  const lidH = 1.02;
  const wallH = lidH - baseY - 0.1;
  const wallY = baseY + 0.1 + wallH / 2;
  mesh(lid, rbox(hw, 0.16, hd, 0.07), own(cast()), 0, lidH, 0);
  mesh(lid, rbox(hw - 1.5, 0.06, hd - 1.3, 0.03), own(cast()), 0, lidH + 0.1, 0.1);              // raised plateau
  mesh(lid, box(0.12, wallH, hd - 0.08), own(cast()), -hw / 2 + 0.07, wallY, 0);
  mesh(lid, box(0.12, wallH, hd - 0.08), own(cast()), hw / 2 - 0.07, wallY, 0);
  mesh(lid, box(hw - 0.08, wallH, 0.12), own(cast()), 0, wallY, -hd / 2 + 0.07);
  const zWall = hd / 2 - 0.07;
  const openTop = connTop + 0.04;
  mesh(lid, box(hw - 0.08, lidH - openTop, 0.12), own(cast()), 0, (lidH + openTop) / 2, zWall);
  spans.sort((a, b) => a[0] - b[0]);
  let from = -hw / 2 + 0.04;
  const lowH = openTop - (baseY + 0.1);
  for (const [a, b] of [...spans, [hw / 2 - 0.04, hw / 2] as [number, number]]) {
    if (a - from > 0.02) mesh(lid, box(a - from, lowH, 0.12), own(cast()), (a + from) / 2, baseY + 0.1 + lowH / 2, zWall);
    from = Math.max(from, b);
  }
  for (const [a, b] of spans) {                                                                    // collar round each opening
    const cw = b - a + 0.14;
    mesh(lid, box(cw, 0.07, 0.1), own(cast()), (a + b) / 2, openTop + 0.035, zWall + 0.09);
    mesh(lid, box(0.07, openTop - 0.02, 0.1), own(cast()), a - 0.035, openTop / 2, zWall + 0.09);
    mesh(lid, box(0.07, openTop - 0.02, 0.1), own(cast()), b + 0.035, openTop / 2, zWall + 0.09);
  }
  for (let i = 0; i < 9; i++) mesh(lid, rbox(3.3, 0.2, 0.08, 0.03), own(cast()), 2.3, lidH + 0.2, -2.15 + i * 0.16);   // fins
  for (const [sx, sz] of [[-1, -1], [1, -1], [-1, 1], [1, 1], [0, -1], [0, 1]] as const)
    screw(lid, sx * (hw / 2 - 0.3), lidH + 0.08, sz * (hd / 2 - 0.3), 0.11).traverse((o) => {
      const m = (o as THREE.Mesh).material as THREE.Material | undefined;
      if (m) (o as THREE.Mesh).material = own(m.clone());
    });
  mesh(lid, new THREE.CylinderGeometry(0.16, 0.16, 0.05, 32), own(std("#101214", 0, 0.5)), -3.9, lidH + 0.155, 1.6);   // pressure vent
  const plate = new THREE.Mesh(new THREE.PlaneGeometry(4.2, 1.26), own(new THREE.MeshStandardMaterial({ map: labelTexture(variant, ecuName, projectName), color: "#b4b8be", roughness: 0.92, metalness: 0 })));
  plate.rotation.x = -Math.PI / 2;
  plate.position.set(-2.0, lidH + 0.132, -1.55);
  plate.receiveShadow = true;
  lid.add(plate);
  body.add(lid);

  flush();
  return { root, body, lid, lidMaterials, pins, traces, chips, leds, tall, power };
}

export function disposeModel(model: Model) {
  model.root.traverse((o) => {
    const m = o as THREE.Mesh;
    m.geometry?.dispose?.();
    const mats = Array.isArray(m.material) ? m.material : m.material ? [m.material] : [];
    for (const mat of mats) {
      for (const v of Object.values(mat)) if (v instanceof THREE.Texture) v.dispose();
      mat.dispose();
    }
  });
}
