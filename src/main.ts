import Matter from "matter-js";
import {
  createGameClient,
  createInterpolator,
  resolveAvatarUrl,
  type AuthSession,
  type BuiltInAvatarStyle,
  type GameRoomClient,
  type LeaderboardEntry,
  type RoomPlayer,
  type ScoreRunToken,
} from "@iuiu-game/sdk";
import cfg from "../iuiu.config.json";
import { FURNITURE, LEVELS, type Furniture, type Level } from "./levels";

const T = 32;
const WORLD_W = 40 * T;
const WORLD_H = 22 * T;
const COUNT_MS = 1_600;
const DONE_MS = 10_000;
const START_DEPOSIT = 1000;
const VASE_COST = 80;
const TIP_BONUS = 100;
const SYNC_BONUS = 60;
const MAX_WALL_DMG = 60;
// Tuning: each grabbing player pulls up to PULL_MAX once the cursor is PULL_RANGE px from the grab point.
const PULL_RANGE = 120;
const PULL_MAX = 0.0033;
const BOOST_MULT = 1.42;
const BOT_PULL = 0.62;
const SPIN_TORQUE = 0.018;
const SHOUT_COOLDOWN_MS = 2_200;
const SYNC_WINDOW_MS = 1_800;
const SYNC_BOOST_MS = 3_500;
const GRAB_PAD = 34;
const WET_RADIUS = 28;
const BUMPER_RADIUS = 14;
const ROOMBA_RADIUS = 15;
const BELT_FORCE = 0.0022;
const BELT_DIRS: Record<string, Vec> = {
  ">": { x: 1, y: 0 },
  "<": { x: -1, y: 0 },
  "^": { x: 0, y: -1 },
  v: { x: 0, y: 1 },
};
const THEME_DOT: Record<Level["theme"], string> = {
  home: "#c98f5a",
  yard: "#78ad62",
  office: "#587ab0",
  attic: "#8a5a36",
  laundry: "#8cc7c9",
  factory: "#d9a23b",
  lobby: "#b8402f",
  rooftop: "#5f8db8",
  penthouse: "#d4a64a",
};
const PLAY_URL = "https://11i.xyz/amiyadesi/pivot";

function urlParam(key: string): string | null {
  const fromPage = new URLSearchParams(location.search).get(key);
  if (fromPage !== null) return fromPage;
  if (!document.referrer) return null;
  try {
    return new URLSearchParams(new URL(document.referrer).search).get(key);
  } catch {
    return null;
  }
}

const levelParam = urlParam("level");
const practiceLevel = levelParam === null ? null : clampLevel(Number(levelParam) - 1);
const furnParam = urlParam("furn");
const practiceFurn = furnParam === null ? null : clampFurn(Number(furnParam) - 1);
function clampLevel(n: number) {
  return Number.isInteger(n) && n >= 0 && n < LEVELS.length ? n : 0;
}
function clampFurn(n: number) {
  return Number.isInteger(n) && n >= 0 && n < FURNITURE.length ? n : 0;
}

const FLOOR: Record<string, string> = {
  ",": "#c98f5a",
  ".": "#a8a296",
  ":": "#e8c48e",
  ";": "#78ad62",
  _: "#587ab0",
  "=": "#8a97a6",
  "-": "#bfb8ac",
  "~": "#8cc7c9",
};
const WALLS: Record<string, { base: string; top: string } | null> = {
  "#": null,
  H: { base: "#8a4b3a", top: "#b56850" },
  T: { base: "#ece6dc", top: "#c8443c" },
};
const COLORS = ["#ff7a59", "#4fb0ff", "#7bd88f", "#ffcf4a", "#c38bff", "#ff8fc7"];
const INK = "#2b1d14";

type Vec = { x: number; y: number };
type Phase = "count" | "play" | "done";
const PHASES: Phase[] = ["count", "play", "done"];
type PState = { cx: number; cy: number; g: number; lx: number; ly: number; r: number };
type EndMsg = {
  ok: boolean;
  score: number;
  secs: number;
  dep?: number;
  broken?: number;
  tips?: number;
  syncs?: number;
  bumps?: number;
};
type RState = {
  phase?: Phase;
  left?: number;
  dep?: number;
  wp?: number;
  vases?: number;
  tips?: number;
  sofa?: number[];
  level?: number;
  furn?: number;
  seed?: number;
  res?: EndMsg | null;
};
type Belt = { x: number; y: number; dx: number; dy: number; i: number; j: number };
type Roomba = { x0: number; y0: number; x1: number; y1: number; speed: number; phase: number };
type ShoutMsg = { playerId: string; x: number; y: number; ts: number; line?: string };
type BoingMsg = { i: number; x: number; y: number };
type BeepMsg = { x: number; y: number };
// Packet "s": [x, y, a, left, dep, prog‰, phaseIdx, vasesBits, wp, level, furn, seed, tipsBits, boostMs, ...boxes(x,y,a)]
const PK_BOXES = 14;
type Packet = number[];

const dist = (a: Vec, b: Vec) => Math.hypot(a.x - b.x, a.y - b.y);
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
const isWall = (c: string | undefined) => c !== undefined && c in WALLS;
function countBits(n: number) {
  let c = 0;
  for (let x = n; x > 0; x &= x - 1) c++;
  return c;
}
function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---------- round world ----------
const cur = { level: -1, furn: -1, seed: -1 };
let lvl: Level = LEVELS[0];
let furn: Furniture = FURNITURE[0];
let START: Vec = { x: 0, y: 0 };
let GOAL = { x: 0, y: 0, w: 0, h: 0 };
let waypoints: Vec[] = [];
let vasePos: Vec[] = [];
let tipPos: Vec[] = [];
let wetPos: Vec[] = [];
let bumperPos: Vec[] = [];
let bumperPulse: number[] = [];
let belts: Belt[] = [];
let roombas: Roomba[] = [];
let boxSpawns: Vec[] = [];
let roundMs = 75_000;
const engine = Matter.Engine.create({ gravity: { x: 0, y: 0 } });
let sofa = Matter.Bodies.rectangle(0, 0, 10, 10);
let boxes: Matter.Body[] = [];
let boxInterp: ReturnType<typeof createInterpolator<{ x: number; y: number; a: number }>>[] = [];
const mapCanvas = document.createElement("canvas");
mapCanvas.width = WORLD_W * 2;
mapCanvas.height = WORLD_H * 2;

// Special tiles (S, digits, P, B, W, O, $, G) inherit the nearest plain floor tile in their row.
function floorChar(map: string[], i: number, j: number): string {
  for (let d = 0; d < map[j].length; d++) {
    for (const k of [i - d, i + d]) if (map[j][k] in FLOOR) return map[j][k];
  }
  throw new Error(`No floor tile in row ${j}`);
}

function loadRound(level: number, furnIdx: number, seed: number) {
  if (cur.level === level && cur.furn === furnIdx && cur.seed === seed) return;
  Object.assign(cur, { level, furn: furnIdx, seed });
  lvl = LEVELS[level];
  furn = FURNITURE[furnIdx];
  roundMs = lvl.seconds * 1000;
  const map = lvl.map;
  if (map.length !== 22 || map.some((r) => r.length !== 40)) throw new Error(`Level "${lvl.name}" must be 40x22`);
  const rnd = mulberry32(seed);
  const wps: Vec[] = [];
  const goal = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity };
  let start: Vec | null = null;
  vasePos = [];
  tipPos = [];
  wetPos = [];
  bumperPos = [];
  belts = [];
  roombas = [];
  boxSpawns = [];
  map.forEach((row, j) =>
    [...row].forEach((c, i) => {
      const p = { x: (i + 0.5) * T, y: (j + 0.5) * T };
      if (c === "S") start = p;
      else if (c >= "1" && c <= "9") wps[Number(c)] = p;
      else if (c === "P" && rnd() < 0.65) vasePos.push(p);
      else if (c === "B" && rnd() < 0.65) boxSpawns.push(p);
      else if (c === "W") wetPos.push(p);
      else if (c === "O") bumperPos.push(p);
      else if (c === "$") tipPos.push(p);
      else if (c in BELT_DIRS) {
        const d = BELT_DIRS[c];
        belts.push({ x: p.x, y: p.y, dx: d.x, dy: d.y, i, j });
      } else if (c === "R" || c === "V") {
        // Patrol along the open lane between nearest walls (deterministic from roundElapsedMs on host & guests).
        const horiz = c === "R";
        let lo = horiz ? i : j;
        let hi = lo;
        while (lo > 0 && !isWall(horiz ? map[j][lo - 1] : map[lo - 1][i])) lo--;
        while (hi < (horiz ? 39 : 21) && !isWall(horiz ? map[j][hi + 1] : map[hi + 1][i])) hi++;
        const pad = 0.6;
        const loC = (lo + pad) * T;
        const hiC = (hi + 1 - pad) * T;
        roombas.push(
          horiz
            ? { x0: loC, y0: p.y, x1: hiC, y1: p.y, speed: 92, phase: roombas.length * 1.9 }
            : { x0: p.x, y0: loC, x1: p.x, y1: hiC, speed: 92, phase: roombas.length * 1.9 },
        );
      } else if (c === "G") {
        goal.x0 = Math.min(goal.x0, i);
        goal.y0 = Math.min(goal.y0, j);
        goal.x1 = Math.max(goal.x1, i);
        goal.y1 = Math.max(goal.y1, j);
      }
    }),
  );
  if (!start) throw new Error(`Level "${lvl.name}" needs an S tile`);
  START = start;
  GOAL = { x: goal.x0 * T, y: goal.y0 * T, w: (goal.x1 - goal.x0 + 1) * T, h: (goal.y1 - goal.y0 + 1) * T };
  wps[0] = START;
  wps.push({ x: GOAL.x + GOAL.w / 2, y: GOAL.y + GOAL.h / 2 });
  for (let k = 0; k < wps.length; k++) if (!wps[k]) throw new Error(`Level "${lvl.name}" is missing waypoint ${k}`);
  waypoints = wps;
  bumperPulse = bumperPos.map(() => 0);
  scuffs.length = 0;
  rings.length = 0;

  Matter.Composite.clear(engine.world, false);
  const bodies: Matter.Body[] = [];
  map.forEach((row, j) => {
    for (let i = 0; i < row.length; ) {
      if (!isWall(row[i])) { i++; continue; }
      let k = i;
      while (k < row.length && isWall(row[k])) k++;
      bodies.push(Matter.Bodies.rectangle(((i + k) / 2) * T, (j + 0.5) * T, (k - i) * T, T, { isStatic: true, label: "wall" }));
      i = k;
    }
  });
  sofa = Matter.Bodies.rectangle(START.x, START.y, furn.w, furn.h, {
    label: "item",
    frictionAir: 0.12,
    friction: 0.02,
    restitution: 0.16,
    density: furn.density,
    chamfer: { radius: Math.min(10, furn.h / 3) },
  });
  boxes = boxSpawns.map((p) =>
    Matter.Bodies.rectangle(p.x, p.y, 26, 26, {
      label: "box",
      frictionAir: 0.16,
      restitution: 0.25,
      density: 0.00055,
      angle: rnd() * 0.6 - 0.3,
    }),
  );
  boxInterp = boxes.map((b) => createInterpolator({ x: b.position.x, y: b.position.y, a: b.angle }, { smoothSpeed: 16, snapDistance: 200 }));
  const vases = vasePos.map((p, i) => Matter.Bodies.circle(p.x, p.y, 10, { isStatic: true, isSensor: true, label: `vase${i}` }));
  const tips = tipPos.map((p, i) => Matter.Bodies.circle(p.x, p.y, 14, { isStatic: true, isSensor: true, label: `tip${i}` }));
  const bumpers = bumperPos.map((p, i) =>
    Matter.Bodies.circle(p.x, p.y, BUMPER_RADIUS, { isStatic: true, restitution: 1.4, friction: 0, label: `bumper${i}` }),
  );
  Matter.Composite.add(engine.world, [...bodies, sofa, ...boxes, ...vases, ...tips, ...bumpers]);

  renderMap();
  sofaInterp = createInterpolator({ x: START.x, y: START.y, a: 0 }, { smoothSpeed: 16, snapDistance: 240 });
  drawSofa = { x: START.x, y: START.y, a: 0 };
  updateLevelButtons();
}

function renderMap() {
  const m = mapCanvas.getContext("2d")!;
  const map = lvl.map;
  m.setTransform(2, 0, 0, 2, 0, 0);
  m.fillStyle = lvl.wall;
  m.fillRect(0, 0, WORLD_W, WORLD_H);

  // Subtle architectural pattern across dark outer walls so empty areas feel intentional.
  m.strokeStyle = "rgba(255,255,255,.045)";
  m.lineWidth = 1;
  for (let x = 0; x < WORLD_W; x += T) {
    m.beginPath();
    m.moveTo(x, 0);
    m.lineTo(x, WORLD_H);
    m.stroke();
  }
  for (let y = 0; y < WORLD_H; y += T) {
    m.beginPath();
    m.moveTo(0, y);
    m.lineTo(WORLD_W, y);
    m.stroke();
  }

  // Floors
  map.forEach((row, j) =>
    [...row].forEach((c, i) => {
      if (isWall(c)) return;
      const x = i * T, y = j * T;
      const f = floorChar(map, i, j);
      m.fillStyle = FLOOR[f];
      m.fillRect(x, y, T, T);
      if (f === "." || f === "-") {
        m.fillStyle = (i + j) % 2 === 0 ? "rgba(255,255,255,.05)" : "rgba(0,0,0,.04)";
        m.fillRect(x, y, T, T);
        m.strokeStyle = "rgba(43,29,20,.14)";
        m.strokeRect(x + 0.5, y + 0.5, T - 1, T - 1);
      } else if (f === "=") {
        m.fillStyle = i % 2 === 0 ? "rgba(255,255,255,.08)" : "rgba(0,0,0,.08)";
        m.fillRect(x, y, T, T);
        m.strokeStyle = "rgba(43,29,20,.15)";
        m.strokeRect(x + 0.5, y + 0.5, T - 1, T - 1);
      } else if (f === ";") {
        m.fillStyle = (i + j) % 2 === 0 ? "rgba(255,255,255,.045)" : "rgba(0,0,0,.03)";
        m.fillRect(x, y, T, T);
        m.fillStyle = "rgba(35,80,28,.28)";
        for (let k = 0; k < 3; k++) m.fillRect(x + ((i * 13 + j * 7 + k * 11) % 26) + 2, y + ((i * 5 + j * 11 + k * 17) % 24) + 2, 3, 5);
        if ((i * 17 + j * 31) % 19 === 0) {
          m.fillStyle = "#fff6cf";
          m.beginPath();
          m.arc(x + 14, y + 18, 2.5, 0, Math.PI * 2);
          m.fill();
        }
      } else if (f === "_") {
        if ((i + j) % 2 === 0) { m.fillStyle = "rgba(255,255,255,.06)"; m.fillRect(x, y, T, T); }
        m.strokeStyle = "rgba(255,255,255,.06)";
        m.strokeRect(x + 0.5, y + 0.5, T - 1, T - 1);
      } else if (f === "~") {
        m.fillStyle = (i + j) % 2 === 0 ? "#9ad3d4" : "#7cb9bc";
        m.fillRect(x, y, T, T);
        m.strokeStyle = "rgba(46,71,86,.18)";
        m.strokeRect(x + 0.5, y + 0.5, T - 1, T - 1);
      } else {
        // Wood planks with subtle alternating tint
        m.fillStyle = ((i * 3 + j) % 3 === 0) ? "rgba(0,0,0,.045)" : ((i + j * 2) % 3 === 0 ? "rgba(255,255,255,.05)" : "transparent");
        m.fillRect(x, y, T, T);
        m.strokeStyle = "rgba(43,29,20,.16)";
        for (let k = 0; k < 4; k++) m.strokeRect(x + 0.5, y + k * 8 + 0.5, T - 1, 8);
        m.beginPath();
        const seam = ((i * 7 + j * 3) % 4) * 8 + 4;
        m.moveTo(x + seam, y);
        m.lineTo(x + seam, y + T);
        m.stroke();
      }
      // Wall drop shadows onto floor for tabletop 2.5D depth
      if (isWall(map[j - 1]?.[i])) {
        const grad = m.createLinearGradient(0, y, 0, y + 14);
        grad.addColorStop(0, "rgba(20,12,28,.34)");
        grad.addColorStop(1, "rgba(20,12,28,0)");
        m.fillStyle = grad;
        m.fillRect(x, y, T, 14);
      }
      if (isWall(map[j]?.[i - 1])) {
        const grad = m.createLinearGradient(x, 0, x + 10, 0);
        grad.addColorStop(0, "rgba(20,12,28,.24)");
        grad.addColorStop(1, "rgba(20,12,28,0)");
        m.fillStyle = grad;
        m.fillRect(x, y, 10, T);
      }
    }),
  );

  // Ramp stripes on '-' tiles
  map.forEach((row, j) =>
    [...row].forEach((c, i) => {
      if (c !== "-") return;
      const x = i * T, y = j * T;
      m.fillStyle = "rgba(43,29,20,.2)";
      for (let k = 4; k < T; k += 8) m.fillRect(x + k, y + 2, 3, T - 4);
    }),
  );

  // Walls
  map.forEach((row, j) =>
    [...row].forEach((c, i) => {
      if (!isWall(c)) return;
      const x = i * T, y = j * T;
      const style = WALLS[c] ?? { base: lvl.wall, top: lvl.wallTop };
      m.fillStyle = style.base;
      m.fillRect(x, y, T, T);
      if (c === "H") {
        m.strokeStyle = "rgba(43,29,20,.22)";
        m.strokeRect(x + 1, y + 1, T - 2, T / 2 - 1);
        m.strokeRect(x + 1, y + T / 2, T - 2, T / 2 - 1);
      }
      if (!isWall(map[j + 1]?.[i]) && j + 1 < map.length) {
        m.fillStyle = style.top;
        m.fillRect(x, y + T - 12, T, 12);
        m.fillStyle = "rgba(255,255,255,.22)";
        m.fillRect(x, y + T - 12, T, 3);
        m.fillStyle = "rgba(0,0,0,.22)";
        m.fillRect(x, y + T - 2, T, 2);
      }
      // Full bank of washing machines on Laundromat inner walls
      if (lvl.theme === "laundry" && c === "#" && i >= 8 && i <= 31 && j >= 2 && j <= 20) {
        m.fillStyle = "#e7f1f2";
        m.strokeStyle = "#2b1d14";
        m.lineWidth = 1.5;
        m.beginPath();
        m.roundRect(x + 2, y + 2, T - 4, T - 4, 5);
        m.fill();
        m.stroke();
        m.fillStyle = "#d0e0e3";
        m.fillRect(x + 5, y + 5, 8, 3);
        m.fillStyle = "#4fa2c4";
        m.beginPath();
        m.arc(x + T / 2, y + T / 2 + 2, 8.5, 0, Math.PI * 2);
        m.fill();
        m.stroke();
        m.fillStyle = "rgba(255,255,255,.45)";
        m.beginPath();
        m.arc(x + T / 2 - 3, y + T / 2, 2.5, 0, Math.PI * 2);
        m.fill();
      }
      // Industrial hazard trim on Factory Floor inner wall caps
      if (lvl.theme === "factory" && c === "#" && !isWall(map[j + 1]?.[i]) && j + 1 < map.length) {
        m.fillStyle = "#2b1d14";
        for (let sx = 2; sx < T - 2; sx += 10) m.fillRect(x + sx, y + T - 9, 5, 6);
      }
      // Royal gold cap accent on Lobby & Penthouse inner walls
      if ((lvl.theme === "lobby" || lvl.theme === "penthouse") && c === "#" && !isWall(map[j + 1]?.[i]) && j + 1 < map.length) {
        m.fillStyle = "rgba(255,214,107,.5)";
        m.fillRect(x, y + T - 12, T, 3);
      }
    }),
  );

  // Welcome mat at START
  m.save();
  m.translate(START.x, START.y);
  m.fillStyle = "rgba(43,29,20,.14)";
  m.beginPath();
  m.roundRect(-58, -36, 116, 72, 10);
  m.fill();
  m.strokeStyle = "rgba(255,243,220,.32)";
  m.lineWidth = 2;
  m.setLineDash([6, 6]);
  m.stroke();
  m.setLineDash([]);
  m.restore();

  // Subtle floor stripes in GOAL zone
  m.save();
  m.beginPath();
  m.roundRect(GOAL.x + 6, GOAL.y + 6, GOAL.w - 12, GOAL.h - 12, 10);
  m.clip();
  m.fillStyle = "rgba(123,216,143,.18)";
  m.fillRect(GOAL.x, GOAL.y, GOAL.w, GOAL.h);
  m.strokeStyle = "rgba(123,216,143,.28)";
  m.lineWidth = 10;
  for (let d = -GOAL.h; d < GOAL.w + GOAL.h; d += 26) {
    m.beginPath();
    m.moveTo(GOAL.x + d, GOAL.y);
    m.lineTo(GOAL.x + d - GOAL.h, GOAL.y + GOAL.h);
    m.stroke();
  }
  m.restore();

  // Truck details on "Load the Truck"
  if (lvl.theme === "yard") {
    m.fillStyle = "#2b1d14";
    m.fillRect(31 * T, 11.6 * T, 22, 12);
    m.fillRect(36 * T, 11.6 * T, 22, 12);
    m.fillRect(31 * T, 20 * T, 22, 12);
    m.fillRect(36 * T, 20 * T, 22, 12);
    m.fillStyle = "#ffd66b";
    m.fillRect(38.8 * T, 13.5 * T, 7, 16);
    m.fillRect(38.8 * T, 17.5 * T, 7, 16);
    // Windshield bar & mirrors on right end of truck
    m.fillStyle = "#7ec4e8";
    m.fillRect(38.05 * T, 13.2 * T, 14, 5.6 * T);
  }
  // Plush carpet runner on Pinball Lobby
  if (lvl.theme === "lobby") {
    m.fillStyle = "rgba(184,64,47,.38)";
    m.fillRect(8 * T, 10 * T, 24 * T, 3 * T);
    m.strokeStyle = "rgba(255,214,107,.5)";
    m.lineWidth = 3;
    m.strokeRect(8 * T + 2, 10 * T + 6, 24 * T - 4, 3 * T - 12);
  }
}

const sim = {
  phase: "count" as Phase,
  phaseEnd: 0,
  dep: START_DEPOSIT,
  wp: 0,
  vases: 0,
  tips: 0,
  syncs: 0,
  bumps: 0,
  boostUntil: 0,
  lastHit: 0,
  lastBoing: 0,
  lastBeep: 0,
  lastHumanLiftAt: 0,
  lastSyncAt: 0,
};

function roombaAt(rb: Roomba, elapsedSec: number): Vec {
  const span = Math.hypot(rb.x1 - rb.x0, rb.y1 - rb.y0);
  if (span < 4) return { x: rb.x0, y: rb.y0 };
  const period = (span * 2) / rb.speed;
  const u = ((elapsedSec + rb.phase) % period) / period;
  const t = u < 0.5 ? u * 2 : 2 - u * 2;
  return { x: rb.x0 + (rb.x1 - rb.x0) * t, y: rb.y0 + (rb.y1 - rb.y0) * t };
}

function beltForceAt(x: number, y: number): Vec | null {
  for (const b of belts) {
    if (Math.abs(x - b.x) <= T * 0.65 && Math.abs(y - b.y) <= T * 0.65) return { x: b.dx, y: b.dy };
  }
  return null;
}
let hostActive = false;

function placeSofa(x: number, y: number, a: number) {
  Matter.Body.setPosition(sofa, { x, y });
  Matter.Body.setAngle(sofa, a);
  Matter.Body.setVelocity(sofa, { x: 0, y: 0 });
  Matter.Body.setAngularVelocity(sofa, 0);
}

function sofaToWorld(s: { x: number; y: number; a: number }, lx: number, ly: number): Vec {
  const c = Math.cos(s.a), n = Math.sin(s.a);
  return { x: s.x + lx * c - ly * n, y: s.y + lx * n + ly * c };
}

function bodyPose() {
  return { x: sofa.position.x, y: sofa.position.y, a: sofa.angle };
}

function progress(): number {
  const last = waypoints.length - 1;
  if (sim.wp >= last) return 1;
  const a = waypoints[sim.wp], b = waypoints[sim.wp + 1];
  const t = clamp(1 - dist(sofa.position, b) / dist(a, b), 0, 1);
  return (sim.wp + t) / last;
}

function isOnWetFloor(x: number, y: number) {
  for (const w of wetPos) {
    if (Math.hypot(x - w.x, y - w.y) < WET_RADIUS + Math.max(furn.w, furn.h) * 0.25) return true;
  }
  return false;
}

// ---------- shared view ----------
const view = {
  x: 0,
  y: 0,
  a: 0,
  left: COUNT_MS,
  dep: START_DEPOSIT,
  prog: 0,
  phase: "count" as Phase,
  vases: 0,
  tips: 0,
  boostMs: 0,
};
let sofaInterp = createInterpolator({ x: 0, y: 0, a: 0 });
let drawSofa = { x: 0, y: 0, a: 0 };
let gotPacket = false;

// ---------- DOM / canvas ----------
const canvas = document.querySelector<HTMLCanvasElement>("#game")!;
const ctx = canvas.getContext("2d")!;
const $ = <E extends HTMLElement>(id: string) => document.getElementById(id) as E;
const barEl = $<HTMLDivElement>("bar");
const crewEl = $<HTMLDivElement>("crew");
const boardEl = $<HTMLDivElement>("board");
const doneBarEl = $<HTMLDivElement>("doneBar");
const shoutBtn = $<HTMLButtonElement>("shout");
const muteBtn = $<HTMLButtonElement>("mute");
const langBtn = $<HTMLButtonElement>("lang");
const nextBtn = $<HTMLButtonElement>("nextBtn");
const retryBtn = $<HTMLButtonElement>("retryBtn");
const levelGridEl = $<HTMLDivElement>("levelGrid");
const furnGridEl = $<HTMLDivElement>("furnGrid");
const toastEl = $<HTMLDivElement>("toast");
let toastTimer = 0;

// ---------- i18n (EN / 中文) ----------
type Lang = "en" | "zh";
const savedLang = localStorage.getItem("pivot_lang");
let lang: Lang = savedLang === "zh" || savedLang === "en" ? savedLang : (navigator.language.toLowerCase().startsWith("zh") ? "zh" : "en");
const tr = (en: string, zh: string) => (lang === "zh" ? zh : en);
const LEVEL_ZH: Record<string, string> = {
  "The Stairwell": "楼梯间",
  "Zigzag Hallway": "之字走廊",
  "Load the Truck": "装上搬家车",
  "Office Move": "办公室搬家",
  "The Spiral": "旋转楼梯",
  "The Laundromat": "自助洗衣店",
  "Factory Floor": "传送带工厂",
  "Pinball Lobby": "弹珠大堂",
  "Rooftop Terrace": "屋顶露台",
  "Grand Penthouse": "终极顶层公寓",
};
const GOAL_ZH: Record<string, string> = {
  "NEW HOME": "新家",
  "TRUCK": "货车车厢",
  "CORNER OFFICE": "角落办公室",
  "ATTIC": "阁楼",
  "DRY ZONE": "烘干区",
  "LOADING BAY": "装货区",
  "ELEVATOR": "电梯口",
  "HELIPAD": "停机坪",
  "VIP SUITE": "VIP 套房",
};
const FURN_ZH: Record<string, string> = {
  SOFA: "沙发",
  PIANO: "钢琴",
  FRIDGE: "冰箱",
  BOOKSHELF: "书架",
  BED: "大床",
  BATHTUB: "浴缸",
  "FISH TANK": "鱼缸",
  ARCADE: "街机",
};
const levelName = (lv: Level) => (lang === "zh" ? LEVEL_ZH[lv.name] ?? lv.name : lv.name);
const goalName = (lv: Level) => (lang === "zh" ? GOAL_ZH[lv.goal] ?? lv.goal : lv.goal);
const furnName = (f: Furniture) => (lang === "zh" ? FURN_ZH[f.name] ?? f.name : f.name);

function applyLang() {
  langBtn.textContent = lang === "zh" ? "EN" : "中文";
  shoutBtn.innerHTML = `${tr("PIVOT!", "吼一声 PIVOT!")} <small>Space</small>`;
  $("crewBtn").textContent = tr("Crew & levels", "关卡与房间");
  $("invite").textContent = tr("Invite crew", "邀请好友");
  $("top").textContent = tr("Top crews", "排行榜");
  $("login").textContent = tr("GitHub sign-in", "GitHub 登录");
  $("crewTitle").textContent = tr("Crew & levels", "关卡与房间");
  $("lblMover").textContent = tr("Your mover", "你的角色");
  ($("nick") as HTMLInputElement).placeholder = tr("Your nickname", "输入昵称");
  $("saveProfile").textContent = tr("Save", "保存");
  $("lblRoom").textContent = tr("Room", "房间号");
  ($("joinCode") as HTMLInputElement).placeholder = tr("Room code", "输入房号");
  $("joinBtn").textContent = tr("Join", "加入");
  $("alerts").textContent = tr("Alerts", "开播提醒");
  $("lblLevels").textContent = tr("Levels", "选择关卡");
  $("lblFurn").textContent = tr("Furniture", "选择家具");
  $("lblFurnHint").textContent = tr("Test any piece", "自由切换");
  $("restartBtn").textContent = tr("Restart round", "重开本关");
  $("shuffleBtn").textContent = tr("Random furniture", "随机家具");
  $("boardTitle").textContent = tr("Best moving crews", "搬家天团排行榜");
  $("retryBtn").textContent = tr("Retry", "再来一局");
  $("shareBtn").textContent = tr("Share score", "分享战绩");
  Array.from(levelGridEl.querySelectorAll("button")).forEach((b, i) => {
    const lv = LEVELS[i];
    b.lastChild!.textContent = `${i + 1}. ${levelName(lv)}`;
  });
  Array.from(furnGridEl.querySelectorAll("button")).forEach((b, i) => {
    b.textContent = furnName(FURNITURE[i]);
  });
  syncMuteUi();
  updateLevelButtons();
}

function toast(text: string, ms = 2400) {
  toastEl.textContent = text;
  toastEl.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => (toastEl.hidden = true), ms);
}

const screen = { sc: 1, ox: 0, oy: 0, dpr: 1 };
function resize() {
  screen.dpr = Math.min(2, window.devicePixelRatio || 1);
  canvas.width = Math.round(innerWidth * screen.dpr);
  canvas.height = Math.round(innerHeight * screen.dpr);
  const barH = (barEl.offsetHeight || 54) * screen.dpr;
  const availH = Math.max(200, canvas.height - barH);
  screen.sc = Math.min(canvas.width / WORLD_W, availH / WORLD_H);
  screen.ox = (canvas.width - WORLD_W * screen.sc) / 2;
  screen.oy = (availH - WORLD_H * screen.sc) / 2;
}
addEventListener("resize", resize);
if (typeof ResizeObserver !== "undefined") new ResizeObserver(resize).observe(barEl);

// ---------- audio ----------
let muted = localStorage.getItem("pivot_muted") === "1";
function syncMuteUi() {
  muteBtn.textContent = muted ? tr("SFX OFF", "静音") : tr("SFX ON", "音效");
  muteBtn.classList.toggle("muted", muted);
}
syncMuteUi();

let ac: AudioContext | null = null;
function unlockAudio() {
  if (muted) return;
  ac ??= new AudioContext();
  if (ac.state === "suspended") void ac.resume();
}
function tone(freq: number, dur: number, type: OscillatorType, vol: number, delay = 0, endFreq?: number) {
  if (muted || !ac) return;
  const t0 = ac.currentTime + delay;
  const o = ac.createOscillator(), g = ac.createGain();
  o.type = type;
  o.frequency.setValueAtTime(freq, t0);
  o.frequency.exponentialRampToValueAtTime(Math.max(30, endFreq ?? freq * 0.6), t0 + dur);
  g.gain.setValueAtTime(vol, t0);
  g.gain.exponentialRampToValueAtTime(0.001, t0 + dur);
  o.connect(g).connect(ac.destination);
  o.start(t0);
  o.stop(t0 + dur);
}
function noise(dur: number, vol: number, cutoff: number) {
  if (muted || !ac) return;
  const buf = ac.createBuffer(1, Math.ceil(ac.sampleRate * dur), ac.sampleRate);
  const d = buf.getChannelData(0);
  for (let k = 0; k < d.length; k++) d[k] = (Math.random() * 2 - 1) * (1 - k / d.length);
  const src = ac.createBufferSource(), f = ac.createBiquadFilter(), g = ac.createGain();
  src.buffer = buf;
  f.frequency.value = cutoff;
  g.gain.value = vol;
  src.connect(f).connect(g).connect(ac.destination);
  src.start();
}
const sfx = {
  thud: (dmg: number) => {
    const k = clamp(dmg / 40, 0.35, 1.2);
    noise(0.14, 0.38 * k, 460);
    tone(95 - k * 20, 0.16, "sine", 0.3 * k);
  },
  shatter: () => {
    noise(0.28, 0.28, 5200);
    tone(1900, 0.11, "triangle", 0.08);
    tone(2500, 0.09, "triangle", 0.06, 0.05);
  },
  boing: () => {
    tone(180, 0.28, "sine", 0.24, 0, 520);
    tone(260, 0.18, "triangle", 0.1, 0.04, 140);
  },
  beep: () => {
    tone(920, 0.08, "square", 0.07, 0, 920);
    tone(660, 0.11, "square", 0.07, 0.09, 660);
  },
  tip: () => {
    tone(880, 0.1, "triangle", 0.12);
    tone(1320, 0.18, "triangle", 0.14, 0.07, 1320);
  },
  sync: () => [523, 659, 784, 1047, 1318].forEach((f, k) => tone(f, 0.22, "square", 0.06, k * 0.045, f)),
  grab: () => tone(310, 0.075, "sine", 0.16, 0, 520),
  go: () => { tone(660, 0.12, "square", 0.07); tone(990, 0.22, "square", 0.07, 0.11); },
  tick: () => tone(440, 0.07, "square", 0.045),
  win: () => [523, 659, 784, 1047].forEach((f, k) => tone(f, 0.25, "square", 0.07, k * 0.11, f)),
  lose: () => [392, 330, 262].forEach((f, k) => tone(f, 0.28, "triangle", 0.09, k * 0.15)),
};
let lastSpeechAt = 0;
function sayPivot(line = "Pivot!") {
  if (muted || !("speechSynthesis" in window)) return;
  const now = performance.now();
  if (now - lastSpeechAt < 500) return;
  lastSpeechAt = now;
  const u = new SpeechSynthesisUtterance(line);
  u.rate = 1.3;
  u.pitch = 0.65 + Math.random() * 1.1;
  speechSynthesis.cancel();
  speechSynthesis.speak(u);
}

// ---------- effects ----------
type Particle = { x: number; y: number; vx: number; vy: number; life: number; max: number; color: string; size?: number; text?: string };
type Ring = { x: number; y: number; r: number; maxR: number; life: number; max: number; color: string };
type Scuff = { x: number; y: number; a: number; life: number };
const particles: Particle[] = [];
const rings: Ring[] = [];
const scuffs: Scuff[] = [];
let shake = 0;
let hitFlash = 0;
let grabPop = 0;
let hasDraggedSofa = localStorage.getItem("pivot_dragged") === "1";
let dragStartSofa: Vec | null = null;
let lastHintAt = 0;
let lastHintText = "";
let tipCombo = 0;
let lastScuffAt = 0;
let lastSlipBubbleAt = 0;
let liftUntil = 0;

function spawnBurst(x: number, y: number, color: string, count: number, speed: number, life: number, size = 5) {
  for (let k = 0; k < count; k++) {
    const a = Math.random() * Math.PI * 2, s = speed * (0.35 + Math.random() * 0.85);
    particles.push({ x, y, vx: Math.cos(a) * s, vy: Math.sin(a) * s, life, max: life, color, size });
  }
}
function popText(x: number, y: number, label: string, color: string, life = 1.1) {
  particles.push({ x, y, vx: 0, vy: -44, life, max: life, color, text: label });
}
function hitFx(x: number, y: number, dmg: number) {
  shake = Math.min(15, 3 + dmg / 5);
  hitFlash = Math.min(0.4, 0.12 + dmg / 140);
  spawnBurst(x, y, "#f3e6d0", 10, 95, 0.45);
  rings.push({ x, y, r: 6, maxR: 36 + dmg * 0.6, life: 0.32, max: 0.32, color: "#ff7a59" });
  popText(x, y - 12, `-$${dmg}`, "#ff5a4a");
  sfx.thud(dmg);
}
function boingFx(i: number, x: number, y: number) {
  if (bumperPulse[i] !== undefined) bumperPulse[i] = 1;
  shake = Math.max(shake, 5);
  rings.push({ x, y, r: BUMPER_RADIUS, maxR: 54, life: 0.35, max: 0.35, color: "#ffcf4a" });
  popText(x, y - 20, "BOING!", "#ffcf4a", 0.75);
  sfx.boing();
}
function beepFx(x: number, y: number) {
  shake = Math.max(shake, 4);
  rings.push({ x, y, r: ROOMBA_RADIUS, maxR: 46, life: 0.32, max: 0.32, color: "#4fb0ff" });
  popText(x, y - 18, "BEEP!", "#4fb0ff", 0.75);
  sfx.beep();
}
function confetti(x: number, y: number, count = 80) {
  for (let k = 0; k < count; k++) {
    const a = Math.random() * Math.PI * 2, s = 60 + Math.random() * 230;
    particles.push({ x, y, vx: Math.cos(a) * s, vy: Math.sin(a) * s, life: 1.5, max: 1.5, color: COLORS[k % COLORS.length], size: 6 });
  }
}

// ---------- network state ----------
let room: GameRoomClient<PState, RState> | null = null;
const setRoom = (r: GameRoomClient<PState, RState> | null) => (room = r);
let status = "Finding a moving crew…";
const input: PState = { cx: 0, cy: 0, g: 0, lx: 0, ly: 0, r: 0 };
const heldKeys = new Set<string>();
let hoveringSofa = false;
let lastShoutAt = -10_000;
const cursorInterp = new Map<string, ReturnType<typeof createInterpolator<{ x: number; y: number }>>>();
const bubbles = new Map<string, { line: string; until: number }>();
const recentShouts = new Map<string, number>();
const avatars = new Map<string, HTMLImageElement>();
let run: ScoreRunToken | null = null;
let lastEnd: EndMsg | null = null;
let top: LeaderboardEntry[] = [];
let save = { best: 0, rounds: 0, delivered: 0 };
let isNewBest = false;
let myStyle: BuiltInAvatarStyle = "pixel";

function colorOf(id: string) {
  let h = 0;
  for (const ch of id) h = (h * 31 + ch.charCodeAt(0)) | 0;
  return COLORS[Math.abs(h) % COLORS.length];
}
function avatarOf(p: RoomPlayer<PState>) {
  const url = resolveAvatarUrl(p);
  let img = avatars.get(url);
  if (!img) {
    img = new Image();
    img.src = url;
    avatars.set(url, img);
  }
  return img;
}
function sendInput(immediate = false) {
  room?.setMyState({ ...input }, { immediate });
}
function isTypingTarget(t: EventTarget | null) {
  return t instanceof HTMLInputElement || t instanceof HTMLTextAreaElement;
}

function updateLevelButtons() {
  Array.from(levelGridEl.querySelectorAll("button")).forEach((b, i) => {
    b.classList.toggle("active", i === cur.level);
    b.disabled = !hostActive;
  });
  Array.from(furnGridEl.querySelectorAll("button")).forEach((b, i) => {
    b.classList.toggle("active", i === cur.furn);
    b.disabled = !hostActive;
  });
  const restart = $("restartBtn") as HTMLButtonElement;
  const shuffle = $("shuffleBtn") as HTMLButtonElement;
  restart.disabled = !hostActive;
  shuffle.disabled = !hostActive;
  $("hostHint").textContent = hostActive ? tr("Click to switch now", "点击立即切换") : tr("Host controls levels", "房主控制切关");
  if (view.phase === "done") {
    nextBtn.disabled = !hostActive;
    retryBtn.disabled = !hostActive;
    nextBtn.textContent = hostActive
      ? tr("Next level (Enter)", "下一关 (Enter)")
      : tr(`Next in ${Math.max(1, Math.ceil(view.left / 1000))}s`, `${Math.max(1, Math.ceil(view.left / 1000))}秒后下一关`);
  }
}

function setView(next: typeof view) {
  const prevPhase = view.phase, prevVases = view.vases, prevTips = view.tips;
  Object.assign(view, next);
  const broken = view.vases & ~prevVases;
  vasePos.forEach((p, i) => {
    if (broken & (1 << i)) {
      sfx.shatter();
      spawnBurst(p.x, p.y, "#c46a3c", 10, 90, 0.55, 4);
      popText(p.x, p.y - 14, `-$${VASE_COST}`, "#ff5a4a");
    }
  });
  const grabbedTips = view.tips & ~prevTips;
  tipPos.forEach((p, i) => {
    if (grabbedTips & (1 << i)) {
      sfx.tip();
      tipCombo++;
      spawnBurst(p.x, p.y, "#ffd66b", 14, 120, 0.65, 5);
      const comboTag = tipCombo >= 2 ? ` x${tipCombo}!` : "!";
      popText(p.x, p.y - 30, `+$${TIP_BONUS}${tr(" TIP", " 小费")}${comboTag}`, "#ffd66b", 1.25);
    }
  });
  if (prevPhase === view.phase) return;
  doneBarEl.hidden = view.phase !== "done";
  if (view.phase === "count") {
    input.g = 0;
    input.r = 0;
    tipCombo = 0;
    canvas.style.cursor = "grab";
    lastEnd = null;
    isNewBest = false;
  } else if (view.phase === "play") {
    sfx.go();
    liftUntil = performance.now() + 620;
    lastEnd = null;
    isNewBest = false;
    game.analytics.levelStart(lvl.name, { levelIndex: cur.level, furniture: furn.name });
    game.leaderboards.startRun("global").then((r) => (run = r), (err) => console.error("startRun failed", err));
  }
  updateLevelButtons();
}

// ---------- host simulation ----------
function resetRound(now: number, level: number, furnIdx = Math.floor(Math.random() * FURNITURE.length)) {
  loadRound(level, furnIdx, 1 + Math.floor(Math.random() * 2 ** 30));
  sim.phase = "count";
  sim.phaseEnd = now + COUNT_MS;
  sim.dep = START_DEPOSIT;
  sim.wp = 0;
  sim.vases = 0;
  sim.tips = 0;
  sim.syncs = 0;
  sim.bumps = 0;
  sim.boostUntil = 0;
  lastEnd = null;
  placeSofa(START.x, START.y, 0);
  room?.setRoomState({
    phase: sim.phase,
    left: COUNT_MS,
    dep: sim.dep,
    wp: 0,
    vases: 0,
    tips: 0,
    sofa: [Math.round(START.x), Math.round(START.y), 0],
    level: cur.level,
    furn: cur.furn,
    seed: cur.seed,
    res: null,
  });
}

function takeOverHost() {
  hostActive = true;
  const now = performance.now();
  const rs = room!.state;
  if (gotPacket) {
    sim.phase = view.phase;
    sim.phaseEnd = now + view.left;
    sim.dep = view.dep;
    sim.vases = view.vases;
    sim.tips = view.tips;
    sim.wp = rs.wp ?? 0;
    sim.boostUntil = view.boostMs > 0 ? now + view.boostMs : 0;
    const t = sofaInterp.getTarget();
    placeSofa(t.x, t.y, t.a);
    boxes.forEach((b, i) => {
      const bt = boxInterp[i].getTarget();
      Matter.Body.setPosition(b, { x: bt.x, y: bt.y });
      Matter.Body.setAngle(b, bt.a);
    });
  } else if (rs.phase && rs.sofa && rs.level !== undefined && rs.furn !== undefined && rs.seed !== undefined) {
    loadRound(rs.level, rs.furn, rs.seed);
    sim.phase = rs.phase;
    sim.phaseEnd = now + (rs.left ?? 0);
    sim.dep = rs.dep ?? START_DEPOSIT;
    sim.vases = rs.vases ?? 0;
    sim.tips = rs.tips ?? 0;
    sim.wp = rs.wp ?? 0;
    placeSofa(rs.sofa[0], rs.sofa[1], rs.sofa[2]);
  } else resetRound(now, practiceLevel ?? 0, practiceFurn ?? Math.floor(Math.random() * FURNITURE.length));
  updateLevelButtons();
}

function pull(s: PState, strength: number) {
  const gp = sofaToWorld(bodyPose(), s.lx, s.ly);
  const dx = s.cx - gp.x, dy = s.cy - gp.y, d = Math.hypot(dx, dy);
  if (d >= 1) {
    const f = (Math.min(d, PULL_RANGE) / PULL_RANGE) * PULL_MAX * strength;
    Matter.Body.applyForce(sofa, gp, { x: (dx / d) * f, y: (dy / d) * f });
  }
  if (s.r) sofa.torque += SPIN_TORQUE * s.r * strength;
}

function endRound(ok: boolean, now: number) {
  const secs = ok ? Math.ceil((sim.phaseEnd - now) / 1000) : 0;
  const broken = countBits(sim.vases);
  const tips = countBits(sim.tips);
  const score = ok
    ? 500 + Math.max(0, sim.dep) + secs * 20 + sim.syncs * SYNC_BONUS
    : Math.round(progress() * 400) + tips * 25 + sim.syncs * 20;
  sim.phase = "done";
  sim.phaseEnd = now + DONE_MS;
  const msg: EndMsg = { ok, score, secs, dep: sim.dep, broken, tips, syncs: sim.syncs, bumps: sim.bumps };
  room!.setRoomState({ res: msg });
  room!.emit("end", msg);
  onEnd(msg);
}

const stateOf = (p: RoomPlayer<PState>) => (p.playerId === room!.myPlayerId ? input : p.state);

function hostStep(now: number) {
  if (sim.phase === "play") {
    const humanPulling = room!.humans.some((p) => stateOf(p).g);
    if (humanPulling) sim.lastHumanLiftAt = now;
    const botsActive = now - sim.lastHumanLiftAt < 650;
    const boost = now < sim.boostUntil ? BOOST_MULT : 1;
    // Wet floor lowers air damping so the furniture slides & fishtails!
    sofa.frictionAir = isOnWetFloor(sofa.position.x, sofa.position.y) ? 0.028 : 0.12;
    // Conveyor / wind belts push both the furniture and loose cardboard boxes.
    const sb = beltForceAt(sofa.position.x, sofa.position.y);
    if (sb) Matter.Body.applyForce(sofa, sofa.position, { x: sb.x * BELT_FORCE * (sofa.mass / 5.2), y: sb.y * BELT_FORCE * (sofa.mass / 5.2) });
    for (const bx of boxes) {
      const bb = beltForceAt(bx.position.x, bx.position.y);
      if (bb) Matter.Body.applyForce(bx, bx.position, { x: bb.x * 0.0008, y: bb.y * 0.0008 });
    }
    // Patrolling Roombas bump the furniture playfully (zero deposit damage!).
    if (roombas.length > 0 && now - sim.lastBeep > 420) {
      const elapsedSec = Math.max(0, roundMs - Math.max(0, sim.phaseEnd - now)) / 1000;
      const hitDist = ROOMBA_RADIUS + Math.min(furn.w, furn.h) * 0.45 + 6;
      for (const rb of roombas) {
        const rp = roombaAt(rb, elapsedSec);
        const dx = sofa.position.x - rp.x, dy = sofa.position.y - rp.y;
        const d = Math.hypot(dx, dy);
        if (d < hitDist && d > 0.1) {
          sim.lastBeep = now;
          Matter.Body.setVelocity(sofa, { x: sofa.velocity.x + (dx / d) * 4.5, y: sofa.velocity.y + (dy / d) * 4.5 });
          const msg: BeepMsg = { x: Math.round(rp.x), y: Math.round(rp.y) };
          room!.emit("beep", msg);
          beepFx(msg.x, msg.y);
          break;
        }
      }
    }
    for (const p of room!.players) {
      const s = stateOf(p);
      if (s.g && (!p.isBot || botsActive)) pull(s, (p.isBot ? BOT_PULL : 1) * boost);
    }
  }
  Matter.Engine.update(engine, 1000 / 60);
  if (sim.phase === "count" && now >= sim.phaseEnd) {
    sim.phase = "play";
    sim.phaseEnd = now + roundMs;
  } else if (sim.phase === "play") {
    const next = waypoints[sim.wp + 1];
    if (next && dist(sofa.position, next) < 92) sim.wp++;
    const p = sofa.position;
    if (p.x > GOAL.x + 12 && p.x < GOAL.x + GOAL.w - 12 && p.y > GOAL.y + 12 && p.y < GOAL.y + GOAL.h - 12) endRound(true, now);
    else if (now >= sim.phaseEnd) endRound(false, now);
  } else if (sim.phase === "done" && now >= sim.phaseEnd) resetRound(now, (cur.level + 1) % LEVELS.length);
}

Matter.Events.on(engine, "collisionStart", (e) => {
  if (!hostActive || sim.phase !== "play") return;
  for (const pair of e.pairs) {
    const other = pair.bodyA === sofa ? pair.bodyB : pair.bodyB === sofa ? pair.bodyA : null;
    if (!other) continue;
    const now = performance.now();
    if (other.label === "wall") {
      if (sofa.speed < 1.5 || now - sim.lastHit < 320) continue;
      sim.lastHit = now;
      const raw = sofa.speed * 9 * (furn.fragile ?? 1);
      const dmg = Math.min(furn.fragile ? 80 : MAX_WALL_DMG, Math.round(raw));
      sim.dep -= dmg;
      const c = pair.collision.supports[0] ?? sofa.position;
      const hit = [Math.round(c.x), Math.round(c.y), dmg];
      room!.emit("hit", hit);
      hitFx(hit[0], hit[1], dmg);
    } else if (other.label.startsWith("vase")) {
      const bit = 1 << Number(other.label.slice(4));
      if (sim.vases & bit) continue;
      sim.vases |= bit;
      sim.dep -= VASE_COST;
      shake = 6;
    } else if (other.label.startsWith("tip")) {
      const bit = 1 << Number(other.label.slice(3));
      if (sim.tips & bit) continue;
      sim.tips |= bit;
      sim.dep += TIP_BONUS;
    } else if (other.label.startsWith("bumper")) {
      if (now - sim.lastBoing < 160) continue;
      sim.lastBoing = now;
      sim.bumps++;
      const i = Number(other.label.slice(6));
      const dx = sofa.position.x - other.position.x;
      const dy = sofa.position.y - other.position.y;
      const len = Math.hypot(dx, dy) || 1;
      const kick = Math.max(5.5, sofa.speed * 1.15);
      Matter.Body.setVelocity(sofa, { x: (dx / len) * kick, y: (dy / len) * kick });
      const msg: BoingMsg = { i, x: Math.round(other.position.x), y: Math.round(other.position.y) };
      room!.emit("boing", msg);
      boingFx(msg.i, msg.x, msg.y);
    }
  }
});

// ---------- bots (run only on the host via room.ai) ----------
const BOT_NAMES = ["Mover Mike", "Uncle Dave"];
const BOT_CHAOS_LINES = ["Trust me!", "MY left!", "I got this!", "Oops!"];
const BOT_CHAOS_LINES_ZH = ["信我！", "往我这边！", "我来帮忙！", "哎呀滑了！"];
const BOT_CALM_LINES = ["Okay, okay!", "My bad!", "Pivoting!"];
const BOT_CALM_LINES_ZH = ["好好好！", "我的锅！", "转了转了！"];
type Brain = {
  mode: "help" | "chaos" | "jiggle";
  until: number;
  calmUntil: number;
  dir: Vec;
  lastPos: Vec;
  lastCheck: number;
  cx: number;
  cy: number;
};
const brains = new Map<string, Brain>();
const randomDir = (): Vec => {
  const a = Math.random() * Math.PI * 2;
  return { x: Math.cos(a), y: Math.sin(a) };
};

function botTick(bot: RoomPlayer<PState>, dt: number): Partial<PState> {
  const now = performance.now();
  let b = brains.get(bot.playerId);
  if (!b) {
    b = { mode: "help", until: 0, calmUntil: 0, dir: { x: 1, y: 0 }, lastPos: { ...sofa.position }, lastCheck: now, cx: bot.state.cx, cy: bot.state.cy };
    brains.set(bot.playerId, b);
  }
  const chaotic = bot.botMeta?.chaos === true;
  const target = waypoints[Math.min(sim.wp + 1, waypoints.length - 1)];
  const toT = { x: target.x - sofa.position.x, y: target.y - sofa.position.y };
  const len = Math.hypot(toT.x, toT.y) || 1;
  let dir = { x: toT.x / len, y: toT.y / len };
  if (now - b.lastCheck > 1500) {
    if (b.mode === "help" && dist(sofa.position, b.lastPos) < 18) {
      b.mode = "jiggle";
      b.until = now + 700;
      b.dir = randomDir();
    }
    b.lastPos = { ...sofa.position };
    b.lastCheck = now;
  }
  const botsActive = sim.phase === "play" && now - sim.lastHumanLiftAt < 650;
  if (botsActive && chaotic && b.mode === "help" && now > b.calmUntil && Math.random() < dt / 6500) {
    b.mode = "chaos";
    b.until = now + 1800;
    b.dir = randomDir();
    const lines = lang === "zh" ? BOT_CHAOS_LINES_ZH : BOT_CHAOS_LINES;
    const msg: ShoutMsg = { playerId: bot.playerId, x: Math.round(b.cx), y: Math.round(b.cy), ts: Date.now(), line: lines[Math.floor(Math.random() * lines.length)] };
    room!.emit("shout", msg);
    onShout(msg);
  }
  if (b.mode !== "help") {
    if (now > b.until) b.mode = "help";
    else dir = b.dir;
  }
  const front = Math.sign(Math.cos(sofa.angle) * dir.x + Math.sin(sofa.angle) * dir.y) || 1;
  // Mike leads from the front end; Dave "helps" from the back (and turns red while sabotaging).
  const lx = (chaotic ? -front : front) * furn.w * 0.42;
  const gp = sofaToWorld(bodyPose(), lx, 0);
  const want = botsActive ? { x: gp.x + dir.x * 100, y: gp.y + dir.y * 100 } : { x: gp.x, y: gp.y - 42 };
  const k = Math.min(1, dt / 180);
  b.cx += (want.x - b.cx) * k;
  b.cy += (want.y - b.cy) * k;
  // Encode chaos state in `r` for bots (r=2 means Uncle Dave is currently sabotaging so guests see the red halo).
  return { cx: Math.round(b.cx), cy: Math.round(b.cy), g: botsActive ? 1 : 0, lx: Math.round(lx), ly: 0, r: b.mode === "chaos" ? 2 : 0 };
}

// ---------- coordinated PIVOT! mechanic ----------
function onShout(msg: ShoutMsg) {
  const now = performance.now();
  const isBot = room?.players.some((p) => p.playerId === msg.playerId && p.isBot) ?? false;
  const line = msg.line ?? "PIVOT!";
  bubbles.set(msg.playerId, { line, until: now + 1500 });
  rings.push({ x: msg.x, y: msg.y, r: 10, maxR: 130, life: 0.45, max: 0.45, color: isBot ? "#ff5a4a" : "#ffd66b" });
  sayPivot(line);

  if (!isBot) recentShouts.set(msg.playerId, now);
  if (!hostActive || isBot) return;

  // 1) Push nearby cardboard boxes outward so shouting clears clutter!
  for (const bx of boxes) {
    const dx = bx.position.x - sofa.position.x, dy = bx.position.y - sofa.position.y;
    const d = Math.hypot(dx, dy);
    if (d > 1 && d < 185) {
      Matter.Body.setVelocity(bx, { x: bx.velocity.x + (dx / d) * 3.2, y: bx.velocity.y + (dy / d) * 3.2 });
    }
  }

  // 2) Discipline Uncle Dave if he's sabotaging!
  for (const [id, b] of brains) {
    if (b.mode === "chaos") {
      b.mode = "help";
      b.calmUntil = now + 4500;
      const lines = lang === "zh" ? BOT_CALM_LINES_ZH : BOT_CALM_LINES;
      const calmLine = lines[Math.floor(Math.random() * lines.length)];
      const calmMsg: ShoutMsg = { playerId: id, x: Math.round(b.cx), y: Math.round(b.cy), ts: Date.now(), line: calmLine };
      room!.emit("shout", calmMsg);
      onShout(calmMsg);
    }
  }

  // 3) Solo/co-op heave impulse toward the shouter's cursor if they are grabbing!
  const shouter = room!.players.find((p) => p.playerId === msg.playerId);
  if (shouter && sim.phase === "play") {
    const s = stateOf(shouter);
    if (s.g) {
      const gp = sofaToWorld(bodyPose(), s.lx, s.ly);
      const dx = s.cx - gp.x, dy = s.cy - gp.y, d = Math.hypot(dx, dy);
      if (d > 4) {
        Matter.Body.setVelocity(sofa, { x: sofa.velocity.x + (dx / d) * 1.9, y: sofa.velocity.y + (dy / d) * 1.9 });
        popText(sofa.position.x, sofa.position.y - 26, tr("HEAVE!", "嘿咻！"), "#ffd66b", 0.7);
      }
    }
  }

  // 4) SYNC PIVOT! if 2+ distinct humans shouted within SYNC_WINDOW_MS.
  const activeHumans = [...recentShouts.entries()].filter(([, t]) => now - t < SYNC_WINDOW_MS);
  if (activeHumans.length >= 2 && now - sim.lastSyncAt > 3000) {
    sim.lastSyncAt = now;
    sim.syncs++;
    sim.boostUntil = now + SYNC_BOOST_MS;
    sim.dep += SYNC_BONUS;
    recentShouts.clear();
    room!.emit("sync", { x: Math.round(sofa.position.x), y: Math.round(sofa.position.y) });
    onSync(sofa.position.x, sofa.position.y);
  }
}

function onSync(x: number, y: number) {
  sfx.sync();
  shake = Math.max(shake, 8);
  rings.push({ x, y, r: 16, maxR: 220, life: 0.65, max: 0.65, color: "#ffd66b" });
  confetti(x, y, 26);
  popText(x, y - 34, `${tr("SYNC PIVOT!", "同步发力！")} +$${SYNC_BONUS}`, "#ffd66b", 1.5);
  game.analytics.track("pivot_sync", { level: lvl.name });
}

// ---------- round results, leaderboard, cloud save ----------
function onEnd(msg: EndMsg) {
  lastEnd = msg;
  doneBarEl.hidden = false;
  if (msg.ok) {
    sfx.win();
    confetti(GOAL.x + GOAL.w / 2, GOAL.y + GOAL.h / 2, 85);
    game.analytics.levelComplete(lvl.name, { score: msg.score, deposit: msg.dep ?? view.dep, furniture: furn.name });
  } else {
    sfx.lose();
    game.analytics.levelFail(lvl.name, "timeout", { score: msg.score, progress: Math.round(view.prog * 100) });
  }
  isNewBest = msg.score > save.best;
  save = { best: Math.max(save.best, msg.score), rounds: save.rounds + 1, delivered: save.delivered + (msg.ok ? 1 : 0) };
  game.storage.set("progress", save).catch((err) => console.error("cloud save failed", err));
  updateLevelButtons();

  const token = run;
  run = null;
  if (!token) return;
  const crew = room!.players.map((p) => p.displayName).join(", ");
  game.leaderboards
    .submit("global", msg.score, {
      runToken: token.token,
      metadata: {
        delivered: msg.ok,
        crew,
        level: lvl.name,
        furniture: furn.name,
        vases: msg.broken ?? 0,
        tips: msg.tips ?? 0,
        syncs: msg.syncs ?? 0,
      },
    })
    .then((res) => {
      if (!res.accepted) toast(`Score not ranked: ${res.reason ?? "rejected"}`);
      return refreshTop();
    })
    .catch((err) => { console.error("submit failed", err); toast("Could not submit score"); });
}

async function refreshTop() {
  const res = await game.leaderboards.getTop("global", { limit: 10 });
  top = res.entries;
  return res;
}

async function openBoard() {
  crewEl.hidden = true;
  boardEl.hidden = false;
  const rows = $<HTMLOListElement>("rows");
  rows.innerHTML = "<li>Loading…</li>";
  const res = await refreshTop();
  const medals = ["1st", "2nd", "3rd"];
  rows.replaceChildren(
    ...res.entries.map((e) => {
      const li = document.createElement("li");
      if (e.isCurrentPlayer) li.className = "me";
      const rank = document.createElement("span");
      rank.className = "rank";
      rank.textContent = medals[e.rank - 1] ?? `#${e.rank}`;
      const img = document.createElement("img");
      img.src = resolveAvatarUrl(e);
      const meta = document.createElement("div");
      meta.className = "entryMeta";
      const name = document.createElement("span");
      name.className = "entryName";
      name.textContent = e.displayName;
      const sub = document.createElement("span");
      sub.className = "entrySub";
      const md = e.metadata ?? {};
      const parts = [md.level, md.furniture].filter((x) => typeof x === "string" && x.length > 0);
      sub.textContent = parts.length ? parts.join(" · ") : (md.delivered ? "Delivered" : "Moving crew");
      meta.append(name, sub);
      const score = document.createElement("b");
      score.textContent = String(e.score);
      li.append(rank, img, meta, score);
      return li;
    }),
  );
  if (!res.entries.length) rows.innerHTML = "<li>No crews yet. Be the first!</li>";
  $("mine").textContent = res.myEntry ? `You: #${res.myEntry.rank} with ${res.myEntry.score}  ·  ${save.delivered}/${save.rounds} delivered` : `Your best: ${save.best}`;
}

function shareText(textToShare: string, toastMsg: string) {
  navigator.clipboard.writeText(textToShare).then(
    () => toast(toastMsg),
    () => toast(textToShare, 8000),
  );
}

// ---------- input ----------
function toWorld(e: PointerEvent): Vec {
  const r = canvas.getBoundingClientRect();
  return {
    x: ((e.clientX - r.left) * screen.dpr - screen.ox) / screen.sc,
    y: ((e.clientY - r.top) * screen.dpr - screen.oy) / screen.sc,
  };
}
function localSofaCoords(w: Vec) {
  const c = Math.cos(-drawSofa.a), s = Math.sin(-drawSofa.a);
  const dx = w.x - drawSofa.x, dy = w.y - drawSofa.y;
  return { lx: dx * c - dy * s, ly: dx * s + dy * c };
}
function shout() {
  if (!room) return;
  const now = performance.now();
  if (now - lastShoutAt < SHOUT_COOLDOWN_MS) return;
  lastShoutAt = now;
  unlockAudio();
  const msg: ShoutMsg = { playerId: room.myPlayerId, x: Math.round(input.cx), y: Math.round(input.cy), ts: Date.now() };
  room.emit("shout", msg);
  onShout(msg);
}
function updateSpinInput() {
  const q = heldKeys.has("KeyQ") ? -1 : 0;
  const e = heldKeys.has("KeyE") ? 1 : 0;
  const nextR = input.g ? q + e : 0;
  if (nextR !== input.r) {
    input.r = nextR;
    sendInput(true);
  }
}

canvas.addEventListener("pointerdown", (e) => {
  if (!e.isPrimary) return;
  unlockAudio();
  canvas.setPointerCapture(e.pointerId);
  const w = toWorld(e);
  input.cx = Math.round(w.x);
  input.cy = Math.round(w.y);
  if (view.phase !== "done") {
    // Pressing inside the furniture grabs that exact corner; clicking anywhere else snaps an elastic rope to the nearest edge!
    const { lx, ly } = localSofaCoords(w);
    input.g = 1;
    input.lx = Math.round(clamp(lx, -furn.w / 2, furn.w / 2));
    input.ly = Math.round(clamp(ly, -furn.h / 2, furn.h / 2));
    canvas.style.cursor = "grabbing";
    grabPop = 1;
    sfx.grab();
    rings.push({ x: w.x, y: w.y, r: 4, maxR: 28, life: 0.25, max: 0.25, color: "#ffd66b" });
    if (!dragStartSofa) dragStartSofa = { x: drawSofa.x, y: drawSofa.y };
    if (!hasDraggedSofa) {
      lastHintAt = performance.now();
      lastHintText = tr("Dodge vases (-$80) · Grab $100 tips · Q/E spins!", "躲花瓶 -$80 · 吃钞票 +$100 · Q/E 旋转！");
    }
    updateSpinInput();
  }
  sendInput(true);
});
canvas.addEventListener("pointermove", (e) => {
  if (!e.isPrimary) return;
  const w = toWorld(e);
  input.cx = Math.round(w.x);
  input.cy = Math.round(w.y);
  const { lx, ly } = localSofaCoords(w);
  hoveringSofa = view.phase !== "done" && Math.abs(lx) <= furn.w / 2 + GRAB_PAD && Math.abs(ly) <= furn.h / 2 + GRAB_PAD;
  if (!input.g) canvas.style.cursor = hoveringSofa ? "grab" : "default";
  sendInput();
});
const release = (e: PointerEvent) => {
  if (!e.isPrimary) return;
  input.g = 0;
  input.r = 0;
  canvas.style.cursor = hoveringSofa ? "grab" : "default";
  sendInput(true);
};
canvas.addEventListener("pointerup", release);
canvas.addEventListener("pointercancel", release);

addEventListener("keydown", (e) => {
  if (isTypingTarget(e.target)) return;
  if (e.code === "Escape") {
    crewEl.hidden = true;
    boardEl.hidden = true;
    return;
  }
  if (e.code === "Space" && !e.repeat) {
    e.preventDefault();
    shout();
  } else if (e.code === "Enter" && !e.repeat && view.phase === "done" && hostActive) {
    e.preventDefault();
    resetRound(performance.now(), (cur.level + 1) % LEVELS.length);
  } else if (e.code === "KeyM" && !e.repeat) {
    muted = !muted;
    localStorage.setItem("pivot_muted", muted ? "1" : "0");
    syncMuteUi();
    if (!muted) unlockAudio();
  } else if (e.code === "KeyQ" || e.code === "KeyE") {
    heldKeys.add(e.code);
    updateSpinInput();
  }
});
addEventListener("keyup", (e) => {
  if (heldKeys.delete(e.code)) updateSpinInput();
});

shoutBtn.addEventListener("click", shout);
muteBtn.addEventListener("click", () => {
  muted = !muted;
  localStorage.setItem("pivot_muted", muted ? "1" : "0");
  syncMuteUi();
  if (!muted) unlockAudio();
});
langBtn.addEventListener("click", () => {
  lang = lang === "zh" ? "en" : "zh";
  localStorage.setItem("pivot_lang", lang);
  applyLang();
});
$("top").addEventListener("click", () => openBoard().catch((err) => { console.error(err); toast("Leaderboard unavailable"); }));
$("close").addEventListener("click", () => (boardEl.hidden = true));
$("crewBtn").addEventListener("click", () => {
  boardEl.hidden = true;
  crewEl.hidden = !crewEl.hidden;
  updateLevelButtons();
});
$("crewClose").addEventListener("click", () => (crewEl.hidden = true));
$("invite").addEventListener("click", () => {
  if (!room) return;
  const link = `${PLAY_URL}?room=${room.roomCode}`;
  game.analytics.track("invite_copied", { roomCode: room.roomCode });
  shareText(link, "Room link copied. Send it to your crew!");
});
nextBtn.addEventListener("click", () => {
  if (!hostActive) return;
  resetRound(performance.now(), (cur.level + 1) % LEVELS.length);
});
retryBtn.addEventListener("click", () => {
  if (!hostActive) return;
  resetRound(performance.now(), cur.level, cur.furn);
});
$("shareBtn").addEventListener("click", () => {
  if (!room) return;
  const res = lastEnd ?? room.state.res;
  const link = `${PLAY_URL}?room=${room.roomCode}`;
  const msg = res
    ? `We scored ${res.score} moving a ${furn.name} in ${lvl.name} on PIVOT! Beat us: ${link}`
    : `Help me move this ${furn.name}! ${link}`;
  shareText(msg, "Score + invite link copied!");
});
$("restartBtn").addEventListener("click", () => {
  if (!hostActive) return;
  resetRound(performance.now(), cur.level, cur.furn);
  crewEl.hidden = true;
});
$("shuffleBtn").addEventListener("click", () => {
  if (!hostActive) return;
  resetRound(performance.now(), cur.level);
  crewEl.hidden = true;
});
$("joinBtn").addEventListener("click", async () => {
  const code = ($("joinCode") as HTMLInputElement).value.trim().toUpperCase();
  if (!code) return toast("Enter a room code");
  crewEl.hidden = true;
  status = `Joining ${code}…`;
  room?.leave();
  setRoom(null);
  hostActive = false;
  gotPacket = false;
  try {
    await enterRoom(code);
    toast(`Joined room ${room!.roomCode}`);
  } catch (err) {
    console.error(err);
    status = `Could not join room ${code}`;
  }
});
$("saveProfile").addEventListener("click", async () => {
  const displayName = ($("nick") as HTMLInputElement).value.trim();
  if (!displayName) return toast("Enter a nickname first");
  try {
    await game.auth.updateProfile({ displayName, avatarStyle: myStyle });
    toast(`Saved as ${displayName}`);
  } catch (err) {
    console.error(err);
    toast("Could not update profile");
  }
});
Array.from($("styles").querySelectorAll("button")).forEach((b) => {
  b.addEventListener("click", async () => {
    myStyle = b.dataset.style as BuiltInAvatarStyle;
    Array.from($("styles").querySelectorAll("button")).forEach((x) => x.classList.toggle("active", x === b));
    try {
      await game.auth.updateProfile({ avatarStyle: myStyle });
    } catch (err) {
      console.error(err);
    }
  });
});
$("alerts").addEventListener("click", async () => {
  if (!game.push.isSupported()) return toast("Notifications are not supported in this browser");
  try {
    await game.push.subscribe({ tags: ["moving-day"] });
    toast("You'll get a ping when friends are moving.");
  } catch (err) {
    console.error(err);
    toast("Notifications were blocked");
  }
});
$("login").addEventListener("click", async () => {
  try {
    const { player } = await game.auth.signInWithProvider("github");
    ($("nick") as HTMLInputElement).value = player.displayName;
    toast(`Signed in as ${player.displayName}. Your scores are kept.`);
    $("login").hidden = true;
    resize();
  } catch (err) {
    console.error(err);
    toast("Sign-in cancelled");
  }
});

// Populate level & furniture grids once
LEVELS.forEach((lv, i) => {
  const btn = document.createElement("button");
  const dot = document.createElement("span");
  dot.className = "dot";
  dot.style.background = THEME_DOT[lv.theme];
  btn.append(dot, document.createTextNode(`${i + 1}. ${lv.name}`));
  btn.addEventListener("click", () => {
    if (!hostActive) return toast("Only the room host can switch levels");
    resetRound(performance.now(), i);
    game.analytics.track("level_picked", { level: lv.name });
    crewEl.hidden = true;
  });
  levelGridEl.append(btn);
});
FURNITURE.forEach((f, i) => {
  const btn = document.createElement("button");
  btn.textContent = f.name;
  btn.addEventListener("click", () => {
    if (!hostActive) return toast("Only the room host can switch furniture");
    resetRound(performance.now(), cur.level, i);
    crewEl.hidden = true;
  });
  furnGridEl.append(btn);
});
applyLang();

// ---------- rendering ----------
function roundRect(x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, r);
}
function box(color: string, x: number, y: number, w: number, h: number, r: number, stroke = false) {
  ctx.fillStyle = color;
  roundRect(x, y, w, h, r);
  ctx.fill();
  if (stroke) ctx.stroke();
}
function text(str: string, x: number, y: number, size: number, color: string, align: CanvasTextAlign = "center", outline = true) {
  ctx.font = `bold ${size}px Trebuchet MS, sans-serif`;
  ctx.textAlign = align;
  ctx.textBaseline = "middle";
  if (outline) {
    ctx.lineWidth = Math.max(3, size / 6);
    ctx.strokeStyle = INK;
    ctx.lineJoin = "round";
    ctx.strokeText(str, x, y);
  }
  ctx.fillStyle = color;
  ctx.fillText(str, x, y);
}

function drawPathChevrons(now: number) {
  ctx.save();
  ctx.strokeStyle = "rgba(255,243,220,.26)";
  ctx.lineWidth = 3;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  const phase = (now / 420) % 1;
  for (let k = Math.max(0, sim.wp - 0); k < waypoints.length - 1; k++) {
    const a = waypoints[k], b = waypoints[k + 1];
    const len = dist(a, b);
    const ux = (b.x - a.x) / len, uy = (b.y - a.y) / len;
    const step = 52;
    for (let d = phase * step; d < len - 18; d += step) {
      const x = a.x + ux * d, y = a.y + uy * d;
      ctx.beginPath();
      ctx.moveTo(x - ux * 6 - uy * 6, y - uy * 6 + ux * 6);
      ctx.lineTo(x + ux * 5, y + uy * 5);
      ctx.lineTo(x - ux * 6 + uy * 6, y - uy * 6 - ux * 6);
      ctx.stroke();
    }
  }
  ctx.restore();
}

function drawBelts(now: number) {
  if (!belts.length) return;
  const isWind = lvl.theme === "rooftop";
  const phase = (now / (isWind ? 260 : 320)) % 1;
  ctx.save();
  for (const b of belts) {
    ctx.save();
    ctx.translate(b.x, b.y);
    ctx.rotate(Math.atan2(b.dy, b.dx));
    ctx.fillStyle = isWind ? "rgba(126,196,232,.28)" : "#2f2c33";
    ctx.fillRect(-T / 2, -T / 2, T, T);
    ctx.strokeStyle = isWind ? "rgba(255,255,255,.72)" : "#ffd66b";
    ctx.lineWidth = isWind ? 2 : 3;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    for (let k = -1; k <= 1; k++) {
      const ox = (k + phase) * 14 - 4;
      if (ox < -T / 2 + 2 || ox > T / 2 - 2) continue;
      ctx.globalAlpha = isWind ? 0.85 - Math.abs(ox) / 24 : 0.9;
      ctx.beginPath();
      ctx.moveTo(ox - 5, -7);
      ctx.lineTo(ox + 3, 0);
      ctx.lineTo(ox - 5, 7);
      ctx.stroke();
    }
    ctx.restore();
  }
  ctx.globalAlpha = 1;
  ctx.restore();
}

function drawRoomba(p: Vec, now: number) {
  ctx.save();
  ctx.translate(p.x, p.y);
  ctx.fillStyle = "rgba(0,0,0,.28)";
  ctx.beginPath();
  ctx.arc(2, 4, ROOMBA_RADIUS, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = "#2b2b36";
  ctx.strokeStyle = INK;
  ctx.lineWidth = 2.5;
  ctx.beginPath();
  ctx.arc(0, 0, ROOMBA_RADIUS, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();
  // Spinning side brush indicator
  ctx.rotate(now / 140);
  ctx.fillStyle = "#5b6478";
  ctx.fillRect(-2, -ROOMBA_RADIUS + 2, 4, 8);
  ctx.restore();
  ctx.save();
  ctx.translate(p.x, p.y);
  ctx.fillStyle = "#485060";
  ctx.beginPath();
  ctx.arc(0, 0, ROOMBA_RADIUS * 0.58, 0, Math.PI * 2);
  ctx.fill();
  const blink = 0.55 + 0.45 * Math.sin(now / 120);
  ctx.fillStyle = `rgba(79,176,255,${blink})`;
  ctx.beginPath();
  ctx.arc(0, 0, 4, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

function drawWet(p: Vec, now: number, i: number) {
  const wob = Math.sin(now / 650 + i * 1.7) * 1.5;
  ctx.fillStyle = "rgba(74,179,224,.55)";
  ctx.beginPath();
  ctx.ellipse(p.x, p.y, 20 + wob, 15 - wob * 0.5, 0.3, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = "rgba(220,248,255,.5)";
  ctx.beginPath();
  ctx.ellipse(p.x - 6, p.y - 4, 7, 3.5, -0.3, 0, Math.PI * 2);
  ctx.fill();
  const br = 2 + ((now / 380 + i) % 1) * 3;
  ctx.strokeStyle = "rgba(255,255,255,.65)";
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.arc(p.x + 8, p.y + 4, br, 0, Math.PI * 2);
  ctx.stroke();
}

function drawBumper(p: Vec, pulse: number) {
  const s = 1 + pulse * 0.38;
  ctx.save();
  ctx.translate(p.x, p.y);
  ctx.scale(s, s);
  ctx.fillStyle = "rgba(0,0,0,.22)";
  ctx.beginPath();
  ctx.arc(2, 4, BUMPER_RADIUS, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = pulse > 0.2 ? "#ffe885" : "#ff7a59";
  ctx.strokeStyle = INK;
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.arc(0, 0, BUMPER_RADIUS, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = "#fff3dc";
  ctx.beginPath();
  ctx.arc(0, 0, BUMPER_RADIUS * 0.52, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = "#ffcf4a";
  ctx.beginPath();
  ctx.arc(0, 0, BUMPER_RADIUS * 0.26, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

function drawTip(p: Vec, now: number, i: number) {
  const bob = Math.sin(now / 280 + i) * 3.5;
  const glow = 0.25 + 0.15 * Math.sin(now / 200 + i);
  ctx.fillStyle = `rgba(255,214,107,${glow})`;
  ctx.beginPath();
  ctx.arc(p.x, p.y + bob, 16, 0, Math.PI * 2);
  ctx.fill();
  ctx.save();
  ctx.translate(p.x, p.y + bob);
  ctx.rotate(Math.sin(now / 500 + i) * 0.12);
  ctx.strokeStyle = INK;
  ctx.lineWidth = 2.5;
  box("#ffd66b", -12, -9, 24, 18, 4, true);
  ctx.fillStyle = "#8a5c16";
  ctx.font = "bold 13px Trebuchet MS, sans-serif";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText("$", 0, 1);
  ctx.restore();
}

function drawItem(x: number, y: number, a: number, now: number) {
  const w = furn.w, h = furn.h, l = -w / 2, t = -h / 2;
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(a);
  if (grabPop > 0.01) {
    const sx = 1 + grabPop * 0.11;
    const sy = 1 - grabPop * 0.08;
    ctx.scale(sx, sy);
  }

  // Boost golden aura when SYNC PIVOT! is active
  if (view.boostMs > 0) {
    ctx.strokeStyle = `rgba(255,214,107,${0.55 + 0.35 * Math.sin(now / 90)})`;
    ctx.lineWidth = 7;
    roundRect(l - 6, t - 6, w + 12, h + 12, 14);
    ctx.stroke();
  }
  // Hover / grab hint outline
  if (hoveringSofa && !input.g && view.phase !== "done") {
    ctx.strokeStyle = "rgba(255,243,220,.85)";
    ctx.lineWidth = 3;
    ctx.setLineDash([7, 5]);
    roundRect(l - 5, t - 5, w + 10, h + 10, 12);
    ctx.stroke();
    ctx.setLineDash([]);
  }

  box("rgba(0,0,0,.3)", l + 5, t + 7, w, h, 10);
  ctx.strokeStyle = INK;
  ctx.lineWidth = 3;
  switch (furn.kind) {
    case "sofa": {
      box("#b8402f", l, t, w, h, 10, true);
      box("#93301f", l + 4, t + 3, w - 8, 12, 5);
      box("#93301f", l + 3, t + 3, 14, h - 6, 6);
      box("#93301f", -l - 17, t + 3, 14, h - 6, 6);
      const cw = (w - 40) / 2;
      box("#d9604f", l + 19, t + 16, cw, h - 20, 5);
      box("#d9604f", l + 21 + cw, t + 16, cw, h - 20, 5);
      // Throw pillow
      ctx.save();
      ctx.translate(l + 28, 3);
      ctx.rotate(-0.25);
      ctx.strokeStyle = INK;
      ctx.lineWidth = 2;
      box("#ffcf4a", -7, -7, 14, 14, 4, true);
      ctx.restore();
      break;
    }
    case "piano": {
      box("#1f1a24", l, t, w, h, 6, true);
      box("#3a3344", l + 6, t + 5, w - 12, h - 25, 4);
      ctx.fillStyle = "rgba(255,255,255,.1)";
      ctx.beginPath();
      ctx.moveTo(l + 10, t + 6);
      ctx.lineTo(l + 26, t + 6);
      ctx.lineTo(l + 12, t + h - 21);
      ctx.lineTo(l + 6, t + h - 21);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = "#b8402f";
      ctx.fillRect(l + 4, -t - 20, w - 8, 3);
      box("#f6f1e6", l + 4, -t - 17, w - 8, 13, 2);
      ctx.fillStyle = "#1f1a24";
      for (let k = 0; k < 10; k++) {
        if (k % 7 === 2 || k % 7 === 6) continue;
        ctx.fillRect(l + 9 + k * ((w - 16) / 10), -t - 17, 3, 7);
      }
      break;
    }
    case "fridge": {
      box("#e9eef2", l, t, w, h, 6, true);
      ctx.fillStyle = "rgba(255,255,255,.55)";
      ctx.fillRect(l + 5, t + 4, 8, h - 8);
      ctx.fillStyle = "#b0bcc6";
      ctx.fillRect(l + 3, t + h * 0.38, w - 6, 3);
      box("#8a96a0", -l - 10, t + 6, 4, h * 0.25, 2);
      box("#8a96a0", -l - 10, t + h * 0.5, 4, h * 0.35, 2);
      ["#ff7a59", "#4fb0ff", "#ffcf4a"].forEach((c, k) => {
        ctx.fillStyle = c;
        ctx.beginPath();
        ctx.arc(l + 11 + k * 9, t + 10 + (k % 2) * 5, 3, 0, Math.PI * 2);
        ctx.fill();
      });
      ctx.fillStyle = "#fff3a1";
      ctx.fillRect(l + 12, t + h * 0.52, 10, 10);
      break;
    }
    case "bookshelf": {
      box("#7a4b2a", l, t, w, h, 4, true);
      const books = ["#c8443c", "#4fb0ff", "#ffcf4a", "#7bd88f", "#c38bff", "#f3e6d0"];
      let bx = l + 5;
      for (let k = 0; bx < -l - 8; k++) {
        const bw = 5 + ((k * 7) % 5);
        ctx.fillStyle = books[k % books.length];
        ctx.fillRect(bx, t + 4 + ((k * 3) % 4), bw, h - 8 - ((k * 3) % 4));
        bx += bw + 1;
      }
      break;
    }
    case "bed": {
      box("#8a5a36", l, t, w, h, 8, true);
      box("#f6f1e6", l + 5, t + 5, w - 10, h - 10, 6);
      box("#fffaf0", l + 8, t + 8, 18, h / 2 - 11, 5);
      box("#fffaf0", l + 8, 3, 18, h / 2 - 11, 5);
      box("#4fb0ff", l + 31, t + 5, w - 36, h - 10, 6);
      box("#2f89d6", l + 31, t + 5, 9, h - 10, 3);
      ctx.strokeStyle = "rgba(255,255,255,.35)";
      ctx.lineWidth = 2;
      for (let k = 1; k < 4; k++) {
        const qx = l + 34 + k * ((w - 39) / 4);
        ctx.beginPath();
        ctx.moveTo(qx, t + 6);
        ctx.lineTo(qx, -t - 6);
        ctx.stroke();
      }
      break;
    }
    case "bathtub": {
      box("#f6fafd", l, t, w, h, 20, true);
      box("#82c9e6", l + 9, t + 8, w - 18, h - 16, 14);
      // Sloshing foam bubbles
      ctx.fillStyle = "rgba(255,255,255,.8)";
      for (let k = 0; k < 6; k++) {
        const bx = l + 20 + k * 9;
        const by = Math.sin(now / 280 + k) * 4;
        ctx.beginPath();
        ctx.arc(bx, by, 4.5 + (k % 2), 0, Math.PI * 2);
        ctx.fill();
      }
      // Brass faucet
      box("#d4a64a", l + 4, -5, 11, 10, 3, true);
      // Cute yellow rubber ducky bobbing inside
      const dy = Math.sin(now / 240) * 2;
      ctx.fillStyle = "#ffd66b";
      ctx.strokeStyle = INK;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.ellipse(12, dy, 8, 6, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(17, dy - 3, 4.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = "#ff7a59";
      ctx.fillRect(20, dy - 4, 4, 2.5);
      break;
    }
    case "fishtank": {
      box("#283948", l, t, w, h, 5, true);
      box("#2fa8d4", l + 4, t + 4, w - 8, h - 8, 3);
      // Glass diagonal sheen
      ctx.fillStyle = "rgba(255,255,255,.26)";
      ctx.beginPath();
      ctx.moveTo(l + 8, t + 4);
      ctx.lineTo(l + 24, t + 4);
      ctx.lineTo(l + 10, -t - 4);
      ctx.lineTo(l + 4, -t - 4);
      ctx.closePath();
      ctx.fill();
      // Swaying seaweed
      ctx.strokeStyle = "#3fa65b";
      ctx.lineWidth = 3;
      for (const sx of [l + 16, -l - 18]) {
        ctx.beginPath();
        ctx.moveTo(sx, -t - 6);
        ctx.quadraticCurveTo(sx + Math.sin(now / 260 + sx) * 5, 0, sx, t + 9);
        ctx.stroke();
      }
      // Swimming orange clownfish
      const fx = Math.sin(now / 520) * (w * 0.22);
      const fy = Math.cos(now / 360) * 6;
      ctx.fillStyle = "#ff7a33";
      ctx.beginPath();
      ctx.ellipse(fx, fy, 7, 4, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = "#fff8ec";
      ctx.fillRect(fx - 1, fy - 4, 2.5, 8);
      // Rising bubbles
      ctx.fillStyle = "rgba(255,255,255,.7)";
      for (let k = 0; k < 3; k++) {
        const bp = ((now / 450 + k * 0.33) % 1);
        ctx.beginPath();
        ctx.arc(l + 26 + k * 14, -t - 8 - bp * (h - 16), 2.5, 0, Math.PI * 2);
        ctx.fill();
      }
      break;
    }
    case "arcade": {
      box("#2b2340", l, t, w, h, 7, true);
      box("#ff4fd8", l + 4, t + 4, w - 8, 9, 2);
      box("#111b2a", l + 6, t + 16, w - 12, 21, 3);
      // Glowing retro screen bars
      ctx.fillStyle = now % 600 < 300 ? "#7bd88f" : "#4fb0ff";
      ctx.fillRect(l + 11, t + 21, 10, 4);
      ctx.fillStyle = "#ffd66b";
      ctx.fillRect(l + 26, t + 27, 12, 4);
      ctx.fillStyle = "#ff5a4a";
      ctx.beginPath();
      ctx.arc(l + 16, -t - 10, 4, 0, Math.PI * 2);
      ctx.fill();
      for (let k = 0; k < 3; k++) {
        ctx.fillStyle = ["#4fb0ff", "#ffd66b", "#7bd88f"][k];
        ctx.beginPath();
        ctx.arc(l + 30 + k * 8, -t - 11 + (k % 2) * 3, 2.8, 0, Math.PI * 2);
        ctx.fill();
      }
      break;
    }
  }

  // Subtle brass grip handles on the ends during countdown or hover so grab spots are obvious.
  if (view.phase === "count" || hoveringSofa) {
    const aPulse = 0.55 + 0.4 * Math.sin(now / 180);
    ctx.fillStyle = `rgba(255,214,107,${aPulse})`;
    ctx.strokeStyle = INK;
    ctx.lineWidth = 2;
    for (const [hx, hy] of [[l + 10, 0], [-l - 10, 0]]) {
      ctx.beginPath();
      ctx.arc(hx, hy, 5, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }
  }
  // White impact flash on wall hit
  if (hitFlash > 0.02) {
    ctx.fillStyle = `rgba(255,255,255,${hitFlash})`;
    roundRect(l, t, w, h, 10);
    ctx.fill();
  }
  ctx.restore();
}

function drawBox(x: number, y: number, a: number) {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(a);
  ctx.fillStyle = "rgba(0,0,0,.22)";
  roundRect(-11, -10, 26, 26, 3);
  ctx.fill();
  ctx.strokeStyle = INK;
  ctx.lineWidth = 2;
  box("#c9965c", -13, -13, 26, 26, 3, true);
  ctx.fillStyle = "#e0b47a";
  ctx.fillRect(-2.5, -13, 5, 26);
  ctx.fillStyle = "#fffaf0";
  ctx.fillRect(4, -9, 6, 5);
  ctx.restore();
}

function drawVase(p: Vec, broken: boolean) {
  if (broken) {
    ctx.fillStyle = "#c46a3c";
    for (let k = 0; k < 5; k++) ctx.fillRect(p.x - 10 + k * 5, p.y + ((k * 5) % 9) - 4, 4, 4);
    ctx.fillStyle = "#3f8f4a";
    ctx.fillRect(p.x - 4, p.y - 6, 6, 3);
    return;
  }
  ctx.fillStyle = "rgba(0,0,0,.2)";
  ctx.beginPath();
  ctx.ellipse(p.x + 2, p.y + 8, 9, 5, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = "#3f8f4a";
  for (let k = 0; k < 5; k++) {
    const a = (k / 5) * Math.PI * 2;
    ctx.beginPath();
    ctx.ellipse(p.x + Math.cos(a) * 8, p.y - 6 + Math.sin(a) * 6, 7, 4, a, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.fillStyle = "#c46a3c";
  ctx.strokeStyle = INK;
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.arc(p.x, p.y + 3, 9, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = "#6b4226";
  ctx.beginPath();
  ctx.arc(p.x, p.y + 1, 5, 0, Math.PI * 2);
  ctx.fill();
}

function drawPlayer(p: RoomPlayer<PState>, pos: Vec, s: PState, now: number, labelIdx: number) {
  const color = colorOf(p.playerId);
  const chaotic = p.isBot && s.r === 2;
  if (s.g && view.phase === "play") {
    const gp = sofaToWorld(drawSofa, s.lx, s.ly);
    const stretch = dist(gp, pos);
    const ratio = clamp(stretch / PULL_RANGE, 0, 1);
    const ropeColor = chaotic
      ? "#ff4a4a"
      : view.boostMs > 0
        ? "#ffd66b"
        : ratio > 0.85
          ? "#ff5a4a"
          : ratio > 0.55
            ? "#ffcf4a"
            : color;
    const jit = ratio > 0.88 ? (Math.random() - 0.5) * 3 : 0;
    ctx.strokeStyle = ropeColor;
    ctx.lineWidth = 2.5 + (1 - Math.abs(ratio - 0.5)) * 2.5;
    ctx.setLineDash(stretch > PULL_RANGE ? [6, 4] : []);
    ctx.beginPath();
    ctx.moveTo(gp.x, gp.y);
    if (chaotic) {
      // Jagged red lightning rope makes Uncle Dave's sabotage instantly hilarious and unmistakable.
      const segs = 6;
      const nx = -(pos.y - gp.y) / (stretch || 1), ny = (pos.x - gp.x) / (stretch || 1);
      for (let k = 1; k < segs; k++) {
        const t = k / segs;
        const off = (k % 2 === 0 ? 1 : -1) * (6 + Math.sin(now / 60 + k) * 3);
        ctx.lineTo(gp.x + (pos.x - gp.x) * t + nx * off, gp.y + (pos.y - gp.y) * t + ny * off);
      }
      ctx.lineTo(pos.x, pos.y);
    } else {
      ctx.lineTo(pos.x + jit, pos.y + jit);
    }
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = ropeColor;
    ctx.strokeStyle = INK;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.arc(gp.x, gp.y, 5, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
  }

  // Red warning halo when Uncle Dave goes rogue!
  if (chaotic) {
    ctx.strokeStyle = `rgba(255,74,74,${0.45 + 0.45 * Math.sin(now / 100)})`;
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.arc(pos.x, pos.y, 17 + Math.sin(now / 100) * 3, 0, Math.PI * 2);
    ctx.stroke();
  }

  // Mover marker (hard-hat / gripping fist feel)
  ctx.fillStyle = color;
  ctx.strokeStyle = INK;
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.arc(pos.x, pos.y, s.g ? 9 : 11, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = "rgba(255,255,255,.35)";
  ctx.beginPath();
  ctx.arc(pos.x - 3, pos.y - 3, s.g ? 2.5 : 3.5, 0, Math.PI * 2);
  ctx.fill();

  const me = p.playerId === room!.myPlayerId;
  const tagText = me ? "YOU" : p.displayName.slice(0, 14) + (p.isBot ? " [BOT]" : "");
  ctx.font = "bold 11px Trebuchet MS, sans-serif";
  const tw = ctx.measureText(tagText).width;
  const tagX = me ? pos.x + 12 : (p.isBot && p.botMeta?.chaos ? pos.x - tw - 32 : pos.x + 12);
  const tagY = me ? pos.y - 26 : (p.isBot && p.botMeta?.chaos ? pos.y - 26 : pos.y + 22 + (labelIdx % 2) * 14);
  ctx.fillStyle = me ? "rgba(43,29,20,.88)" : "rgba(29,23,36,.78)";
  roundRect(tagX, tagY - 10, tw + 26, 20, 6);
  ctx.fill();
  const img = avatarOf(p);
  if (img.complete && img.naturalWidth) ctx.drawImage(img, tagX + 2, tagY - 8, 16, 16);
  text(tagText, tagX + 21, tagY, 11, chaotic ? "#ff8278" : me ? "#ffd66b" : color, "left", false);

  const bb = bubbles.get(p.playerId);
  if (bb && now < bb.until) {
    ctx.font = "bold 15px Trebuchet MS, sans-serif";
    const w = ctx.measureText(bb.line).width + 18;
    ctx.fillStyle = chaotic ? "#ffecea" : "#fff8ec";
    ctx.strokeStyle = chaotic ? "#d9362b" : INK;
    ctx.lineWidth = 2.5;
    roundRect(pos.x - w / 2, pos.y - 68, w, 26, 8);
    ctx.fill();
    ctx.stroke();
    text(bb.line, pos.x, pos.y - 55, 15, chaotic ? "#a8241b" : INK, "center", false);
  }
  if (chaotic) {
    const tip = tr("Space: Stop Dave!", "按 Space 吼住大卫！");
    text(tip, pos.x, pos.y + 30, 12, "#ff8278");
  }
}

function drawTutorialHand(now: number) {
  if (hasDraggedSofa || input.g || view.phase === "done") return;
  if (!crewEl.hidden || !boardEl.hidden) return;
  const target = waypoints[Math.min(1, waypoints.length - 1)];
  const dx = target.x - drawSofa.x, dy = target.y - drawSofa.y;
  const len = Math.hypot(dx, dy) || 1;
  const ux = dx / len, uy = dy / len;
  const pullLen = Math.min(130, len * 0.85);
  // 2s repeating cycle: land & press (0..0.2), drag toward goal (0.2..0.75), lift & fade (0.75..1)
  const u = (now % 2000) / 2000;
  const drag = u < 0.2 ? 0 : u < 0.78 ? (u - 0.2) / 0.58 : 1;
  const pressing = u >= 0.12 && u < 0.8;
  const alpha = u < 0.12 ? u / 0.12 : u > 0.82 ? (1 - u) / 0.18 : 1;
  const hx = drawSofa.x + ux * pullLen * drag;
  const hy = drawSofa.y + uy * pullLen * drag;

  ctx.save();
  // Bold golden arrow pointing from furniture toward the first waypoint
  ctx.strokeStyle = `rgba(255,214,107,${0.55 + 0.35 * Math.sin(now / 180)})`;
  ctx.lineWidth = 5;
  ctx.setLineDash([10, 8]);
  ctx.beginPath();
  ctx.moveTo(drawSofa.x, drawSofa.y);
  ctx.lineTo(drawSofa.x + ux * (pullLen + 22), drawSofa.y + uy * (pullLen + 22));
  ctx.stroke();
  ctx.setLineDash([]);
  const ax = drawSofa.x + ux * (pullLen + 24), ay = drawSofa.y + uy * (pullLen + 24);
  ctx.fillStyle = "#ffd66b";
  ctx.strokeStyle = INK;
  ctx.lineWidth = 2.5;
  ctx.beginPath();
  ctx.moveTo(ax + ux * 12, ay + uy * 12);
  ctx.lineTo(ax - ux * 6 - uy * 9, ay - uy * 6 + ux * 9);
  ctx.lineTo(ax - ux * 6 + uy * 9, ay - uy * 6 - ux * 9);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();

  // Animated cartoon hand/cursor pulling
  ctx.globalAlpha = clamp(alpha, 0, 1);
  if (pressing) {
    ctx.strokeStyle = "#ffd66b";
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.arc(hx, hy, 14 + drag * 12, 0, Math.PI * 2);
    ctx.stroke();
  }
  ctx.fillStyle = pressing ? "#ffd66b" : "#fff8ec";
  ctx.strokeStyle = INK;
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.arc(hx, hy, pressing ? 13 : 16, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = INK;
  ctx.beginPath();
  ctx.arc(hx, hy, 4, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();

  // Crisp 1-line floating prompt right above the sofa
  const msg = tr("PRESS & DRAG → MOVE TO GOAL!", "按住任意处拖动 → 把家具搬进终点！");
  ctx.font = "bold 16px Trebuchet MS, sans-serif";
  const pw = ctx.measureText(msg).width + 26;
  const px = clamp(drawSofa.x, pw / 2 + 12, WORLD_W - pw / 2 - 12);
  const py = clamp(drawSofa.y - 68, 92, WORLD_H - 90);
  ctx.fillStyle = "rgba(43,29,20,.92)";
  ctx.strokeStyle = "#ffd66b";
  ctx.lineWidth = 3;
  roundRect(px - pw / 2, py - 18, pw, 36, 12);
  ctx.fill();
  ctx.stroke();
  text(msg, px, py, 16, "#ffd66b", "center", false);
}

function drawHud(now: number) {
  ctx.fillStyle = "rgba(29,23,36,.92)";
  ctx.fillRect(0, 0, WORLD_W, 60);
  text(tr("DEPOSIT", "押金"), 20, 17, 12, "#c9b8d8", "left", false);
  text(`$${Math.max(0, view.dep)}`, 20, 41, 26, view.dep < 400 ? "#ff5a4a" : "#ffd66b", "left");
  text(`${tr("LEVEL", "第")} ${cur.level + 1}/${LEVELS.length}${lang === "zh" ? "关" : ""} · ${levelName(lvl).toUpperCase()}`, 142, 17, 12, "#c9b8d8", "left", false);
  text(`${tr("Moving", "正在搬")}: ${furnName(furn)}${furn.fragile ? tr(" · FRAGILE", " · 易碎") : ""}`, 142, 41, 18, furn.fragile ? "#ff8278" : "#fff3dc", "left");
  const secs = Math.ceil(view.left / 1000);
  const clock = view.phase === "play"
    ? `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, "0")}`
    : view.phase === "count" ? tr("READY!", "准备！") : tr("ROUND OVER", "本局结束");
  text(clock, WORLD_W / 2, 21, 26, view.phase === "play" && secs <= 10 ? "#ff5a4a" : "#fff3dc");
  const bx = WORLD_W / 2 - 160;
  box("#3a2d45", bx, 42, 320, 10, 5);
  box(view.boostMs > 0 ? "#ffd66b" : "#7bd88f", bx, 42, Math.max(10, 320 * view.prog), 10, 5);
  if (room) {
    const humans = room.humans.length, bots = room.bots.length;
    const roomTxt = lang === "zh"
      ? `房间 ${room.roomCode} · ${humans}人${bots ? ` + ${bots}机器人` : ""}`
      : `Room ${room.roomCode} · ${humans} mover${humans === 1 ? "" : "s"}${bots ? ` + ${bots} bot${bots === 1 ? "" : "s"}` : ""}`;
    text(roomTxt, WORLD_W - 20, 17, 12, "#c9b8d8", "right", false);
  } else {
    text(tr("Connecting…", "正在连接房间…"), WORLD_W - 20, 17, 12, "#ffd66b", "right", false);
  }
  text(view.boostMs > 0 ? tr("TURBO LIFT!", "涡轮合力！") : `${tr("BEST", "最高")} ${save.best}`, WORLD_W - 20, 41, 19, "#ffd66b", "right");

  const modalOpen = !crewEl.hidden || !boardEl.hidden;
  const cx = WORLD_W / 2, cy = WORLD_H / 2 + 16;
  if (!room) {
    // Keep the room bright and interactive-looking; show only a subtle corner pill instead of covering the sofa.
    const pill = status.startsWith("Could not") ? status : tr("Joining live room…", "正在加入多人房间…");
    text(pill, WORLD_W / 2, WORLD_H - 22, 15, "#fff3dc");
  } else if (view.phase === "play" && now < liftUntil && !modalOpen) {
    const s = 1 + (liftUntil - now) / 620 * 0.25;
    ctx.save();
    ctx.translate(cx, 124);
    ctx.scale(s, s);
    text(tr("GO! LIFT!", "开搬！"), 0, 0, 58, "#7bd88f");
    ctx.restore();
  } else if (view.phase === "done" && !modalOpen) {
    const res = lastEnd ?? room.state.res ?? null;
    ctx.fillStyle = "rgba(29,23,36,.88)";
    roundRect(cx - 285, cy - 155, 570, 285, 18);
    ctx.fill();
    ctx.strokeStyle = INK;
    ctx.lineWidth = 4;
    ctx.stroke();
    const dep = res?.dep ?? view.dep;
    const stars = !res?.ok ? 0 : dep >= 800 ? 3 : dep >= 450 ? 2 : 1;
    const starStr = "★".repeat(stars) + "☆".repeat(3 - stars);
    text(res?.ok ? tr("DELIVERED!", "搬家成功！") : tr("TIME'S UP!", "时间到！"), cx, cy - 118, 44, res?.ok ? "#7bd88f" : "#ff7a59");
    text(starStr, cx, cy - 82, 28, "#ffd66b");
    if (res) {
      const bestTag = isNewBest ? tr("  NEW BEST!", "  新纪录！") : "";
      text(`${tr("Crew score", "小队得分")} ${res.score}${bestTag}`, cx, cy - 48, 22, isNewBest ? "#ffd66b" : "#fff3dc");
      const stats = [
        `${tr("Deposit", "剩余押金")} $${Math.max(0, dep)}`,
        res.secs ? `${res.secs}${tr("s left", "秒剩余")}` : `${Math.round(view.prog * 100)}%`,
        `${res.broken ?? 0} ${tr("vases", "碎花瓶")}`,
        res.tips ? `+${res.tips} ${tr("tips", "小费")}` : null,
        res.syncs ? `${res.syncs} ${tr("sync", "同步")}` : null,
      ].filter(Boolean).join(" · ");
      text(stats, cx, cy - 20, 14, "#c9b8d8", "center", false);
    }
    top.slice(0, 3).forEach((e, k) =>
      text(`#${e.rank}  ${e.displayName.slice(0, 18)}  ${e.score}`, cx, cy + 20 + k * 26, 17, e.isCurrentPlayer ? "#ffd66b" : "#fff3dc"),
    );
    const nextLv = levelName(LEVELS[(cur.level + 1) % LEVELS.length]);
    text(tr(`Next: ${nextLv} in ${Math.max(1, Math.ceil(view.left / 1000))}s`, `${Math.max(1, Math.ceil(view.left / 1000))}秒后：${nextLv}`), cx, cy + 104, 15, "#c9b8d8", "center", false);
    if (!hostActive) nextBtn.textContent = tr(`Next in ${Math.max(1, Math.ceil(view.left / 1000))}s`, `${Math.max(1, Math.ceil(view.left / 1000))}秒后下一关`);
  }

  // Brief contextual post-grab tip (fades out after 3.2s)
  if (lastHintText && now - lastHintAt < 3400 && !modalOpen && view.phase === "play") {
    ctx.globalAlpha = clamp((3400 - (now - lastHintAt)) / 700, 0, 1);
    text(lastHintText, WORLD_W / 2, WORLD_H - 22, 16, "#fff3dc");
    ctx.globalAlpha = 1;
  }
}

function draw(now: number, dt: number) {
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.fillStyle = "#1d1724";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  const sx = (Math.random() - 0.5) * shake, sy = (Math.random() - 0.5) * shake;
  shake = Math.max(0, shake - dt * 40);
  hitFlash = Math.max(0, hitFlash - dt * 1.9);
  grabPop = Math.max(0, grabPop - dt * 5.5);
  if (!hasDraggedSofa && dragStartSofa && dist(drawSofa, dragStartSofa) > 36) {
    hasDraggedSofa = true;
    localStorage.setItem("pivot_dragged", "1");
  }
  ctx.setTransform(screen.sc, 0, 0, screen.sc, screen.ox + sx * screen.sc, screen.oy + sy * screen.sc);
  ctx.drawImage(mapCanvas, 0, 0, WORLD_W, WORLD_H);

  drawPathChevrons(now);
  drawBelts(now);
  wetPos.forEach((p, i) => drawWet(p, now, i));

  // Skid marks under fast-moving furniture
  for (let k = scuffs.length - 1; k >= 0; k--) {
    const s = scuffs[k];
    s.life -= dt;
    if (s.life <= 0) { scuffs.splice(k, 1); continue; }
    ctx.save();
    ctx.translate(s.x, s.y);
    ctx.rotate(s.a);
    ctx.fillStyle = `rgba(43,29,20,${s.life * 0.14})`;
    ctx.fillRect(-10, -furn.h * 0.3, 20, 4);
    ctx.fillRect(-10, furn.h * 0.3 - 4, 20, 4);
    ctx.restore();
  }

  const pulse = 0.5 + 0.5 * Math.sin(now / 260);
  ctx.strokeStyle = `rgba(123,216,143,${0.55 + pulse * 0.45})`;
  ctx.lineWidth = 4;
  ctx.setLineDash([12, 8]);
  roundRect(GOAL.x + 4, GOAL.y + 4, GOAL.w - 8, GOAL.h - 8, 12);
  ctx.stroke();
  ctx.setLineDash([]);
  text(goalName(lvl), GOAL.x + GOAL.w / 2, GOAL.y + GOAL.h / 2, goalName(lvl).length > 9 ? 16 : 22, "#7bd88f");

  bumperPos.forEach((p, i) => {
    bumperPulse[i] = Math.max(0, (bumperPulse[i] ?? 0) - dt * 4);
    drawBumper(p, bumperPulse[i]);
  });
  tipPos.forEach((p, i) => {
    if ((view.tips & (1 << i)) === 0) drawTip(p, now, i);
  });
  vasePos.forEach((p, i) => drawVase(p, (view.vases & (1 << i)) !== 0));
  const elapsedSec = view.phase === "play" ? Math.max(0, roundMs - view.left) / 1000 : 0;
  roombas.forEach((rb) => drawRoomba(roombaAt(rb, elapsedSec), now));
  boxes.forEach((b, i) => {
    const p = hostActive ? { x: b.position.x, y: b.position.y, a: b.angle } : boxInterp[i].sample(dt);
    drawBox(p.x, p.y, p.a);
  });
  drawItem(drawSofa.x, drawSofa.y, drawSofa.a, now);
  drawTutorialHand(now);

  // Expanding shockwave rings (PIVOT!, hits, boings)
  for (let k = rings.length - 1; k >= 0; k--) {
    const r = rings[k];
    r.life -= dt;
    if (r.life <= 0) { rings.splice(k, 1); continue; }
    const t = 1 - r.life / r.max;
    ctx.strokeStyle = r.color;
    ctx.globalAlpha = 1 - t;
    ctx.lineWidth = 4 * (1 - t) + 1;
    ctx.beginPath();
    ctx.arc(r.x, r.y, r.r + (r.maxR - r.r) * t, 0, Math.PI * 2);
    ctx.stroke();
    ctx.globalAlpha = 1;
  }

  if (room) {
    let idx = 0;
    for (const p of room.players) {
      if (p.playerId === room.myPlayerId) continue;
      let ip = cursorInterp.get(p.playerId);
      if (!ip) {
        ip = createInterpolator({ x: p.state.cx, y: p.state.cy }, { smoothSpeed: 14, snapDistance: 400 });
        cursorInterp.set(p.playerId, ip);
      }
      ip.push({ x: p.state.cx, y: p.state.cy });
      drawPlayer(p, ip.sample(dt), p.state, now, idx++);
    }
    const mine = room.players.find((p) => p.playerId === room!.myPlayerId);
    if (mine) drawPlayer(mine, { x: input.cx, y: input.cy }, input, now, idx);
  }

  for (let k = particles.length - 1; k >= 0; k--) {
    const p = particles[k];
    p.life -= dt;
    if (p.life <= 0) { particles.splice(k, 1); continue; }
    p.x += p.vx * dt;
    p.y += p.vy * dt;
    p.vx *= 0.94;
    p.vy *= 0.94;
    ctx.globalAlpha = p.life / p.max;
    if (p.text) text(p.text, p.x, p.y, 18, p.color);
    else {
      const sz = p.size ?? 5;
      ctx.fillStyle = p.color;
      ctx.fillRect(p.x - sz / 2, p.y - sz / 2, sz, sz);
    }
    ctx.globalAlpha = 1;
  }
  drawHud(now);
}

// ---------- main loop ----------
let lastFrame = performance.now(), acc = 0, sendAt = 0, persistAt = 0, lastSecond = 0;
function frame(now: number) {
  const dt = Math.min(0.1, (now - lastFrame) / 1000);
  lastFrame = now;

  // Update PIVOT! button cooldown bar & sync glow
  const cd = clamp(1 - (now - lastShoutAt) / SHOUT_COOLDOWN_MS, 0, 1);
  shoutBtn.style.setProperty("--cd", cd.toFixed(3));
  const teammateShouted = [...recentShouts.entries()].some(([id, t]) => room && id !== room.myPlayerId && now - t < SYNC_WINDOW_MS);
  shoutBtn.classList.toggle("sync-ready", teammateShouted && cd === 0);

  if (room && hostActive) {
    acc = Math.min(acc + dt * 1000, 100);
    while (acc >= 1000 / 60) {
      hostStep(now);
      acc -= 1000 / 60;
    }
    const prog = progress();
    const boostMs = Math.max(0, Math.round(sim.boostUntil - now));
    setView({
      x: sofa.position.x,
      y: sofa.position.y,
      a: sofa.angle,
      left: Math.max(0, sim.phaseEnd - now),
      dep: sim.dep,
      prog,
      phase: sim.phase,
      vases: sim.vases,
      tips: sim.tips,
      boostMs,
    });
    drawSofa = bodyPose();
    if (now - sendAt >= 50) {
      sendAt = now;
      const r1 = (v: number) => Math.round(v * 10) / 10, r3 = (v: number) => Math.round(v * 1000) / 1000;
      const pk: Packet = [
        r1(view.x), r1(view.y), r3(view.a), Math.round(view.left), view.dep, Math.round(prog * 1000),
        PHASES.indexOf(view.phase), view.vases, sim.wp, cur.level, cur.furn, cur.seed, view.tips, boostMs,
      ];
      for (const b of boxes) pk.push(r1(b.position.x), r1(b.position.y), r3(b.angle));
      room.emit("s", pk);
    }
    if (now - persistAt >= 500) {
      persistAt = now;
      room.setRoomState({
        phase: sim.phase, left: Math.round(view.left), dep: sim.dep, wp: sim.wp, vases: sim.vases, tips: sim.tips,
        sofa: [Math.round(view.x), Math.round(view.y), Math.round(view.a * 1000) / 1000],
        level: cur.level, furn: cur.furn, seed: cur.seed,
      });
    }
  } else {
    drawSofa = sofaInterp.sample(dt);
    view.left = Math.max(0, view.left - dt * 1000);
    view.boostMs = Math.max(0, view.boostMs - dt * 1000);
  }

  // Sliding skid marks & wet-floor splash bubbles
  if (view.phase === "play") {
    const wet = isOnWetFloor(drawSofa.x, drawSofa.y);
    if (wet && now - lastSlipBubbleAt > 120) {
      lastSlipBubbleAt = now;
      spawnBurst(drawSofa.x + (Math.random() - 0.5) * furn.w * 0.5, drawSofa.y + (Math.random() - 0.5) * furn.h * 0.5, "#d8f4ff", 2, 40, 0.45, 4);
    }
    if ((hostActive ? sofa.speed > 2.4 : false) && now - lastScuffAt > 90) {
      lastScuffAt = now;
      scuffs.push({ x: drawSofa.x, y: drawSofa.y, a: drawSofa.a, life: 1 });
      if (scuffs.length > 40) scuffs.shift();
    }
  }

  if (view.phase === "count") {
    const s = Math.ceil(view.left / 1000);
    if (s !== lastSecond && s > 0) sfx.tick();
    lastSecond = s;
  }
  draw(now, dt);
  requestAnimationFrame(frame);
}

loadRound(practiceLevel ?? 0, practiceFurn ?? 0, 1);
resize();
requestAnimationFrame(frame);

// ---------- boot ----------
type HostBridge = { getSession?: () => Promise<AuthSession | null> };
const bridge = (window as unknown as { iuiu?: HostBridge }).iuiu;
const hostedSession = bridge?.getSession ? await bridge.getSession() : null;
const game = createGameClient({ ...cfg, initialSession: hostedSession ?? undefined });

async function boot() {
  game.analytics.startSession({ entry: urlParam("room") ? "invite" : "play" });
  const { player } = await game.auth.ensureSession();
  ($("nick") as HTMLInputElement).value = player.displayName;
  myStyle = player.avatarStyle === "custom" ? "pixel" : player.avatarStyle;
  Array.from($("styles").querySelectorAll("button")).forEach((b) => b.classList.toggle("active", b.dataset.style === myStyle));
  if (!player.isGuest) {
    $("login").hidden = true;
    resize();
  }
  const saved = await game.storage.get<typeof save>("progress");
  if (saved.data) save = saved.data;
  refreshTop().catch((err) => console.error("leaderboard fetch failed", err));
  await enterRoom(urlParam("room") ?? urlParam("iuiu_room"));
}

async function enterRoom(code: string | null) {
  input.cx = START.x;
  input.cy = START.y - 70;
  input.g = 0;
  input.r = 0;
  const joinOpts = { initialPlayerState: { ...input } };
  const roomOpts = {
    name: "Moving Day",
    maxPlayers: 6,
    aiFill: { enabled: true, targetPlayers: 3, maxBots: 2, replaceOnJoin: true, backfillOnLeave: true, fillDelayMs: 1200 },
  };
  const quick = () =>
    practiceLevel === null
      ? game.rooms.quickMatch<PState, RState>({ ...roomOpts, ...joinOpts })
      : game.rooms.create<PState, RState>({ ...roomOpts, isPublic: false }, joinOpts);
  const r = code
    ? await game.rooms.join<PState, RState>(code, joinOpts).catch((err) => {
        console.warn(`Room ${code} unavailable, quick-matching instead`, err);
        toast(`Room ${code} unavailable — joining another crew`);
        return quick();
      })
    : await quick();
  // Set before subscribing: onHostChange may fire synchronously and the host code reads the global room.
  setRoom(r);
  $("roomTag").textContent = r.roomCode;
  r.on<Packet>("s", (pk) => {
    if (hostActive) return;
    gotPacket = true;
    loadRound(pk[9], pk[10], pk[11]);
    sofaInterp.push({ x: pk[0], y: pk[1], a: pk[2] });
    boxInterp.forEach((ip, i) => ip.push({ x: pk[PK_BOXES + i * 3], y: pk[PK_BOXES + i * 3 + 1], a: pk[PK_BOXES + i * 3 + 2] }));
    setView({
      x: pk[0], y: pk[1], a: pk[2], left: pk[3], dep: pk[4], prog: pk[5] / 1000,
      phase: PHASES[pk[6]], vases: pk[7], tips: pk[12] ?? 0, boostMs: pk[13] ?? 0,
    });
  });
  r.on<number[]>("hit", (h) => hitFx(h[0], h[1], h[2]));
  r.on<BoingMsg>("boing", (b) => boingFx(b.i, b.x, b.y));
  r.on<BeepMsg>("beep", (b) => beepFx(b.x, b.y));
  r.on<ShoutMsg>("shout", (m) => { if (m.playerId !== r.myPlayerId) onShout(m); });
  r.on<{ x: number; y: number }>("sync", (s) => onSync(s.x, s.y));
  r.on<EndMsg>("end", (msg) => onEnd(msg));
  r.onPlayersChange((list) => {
    const alive = new Set(list.map((p) => p.playerId));
    for (const id of [...cursorInterp.keys()]) if (!alive.has(id)) cursorInterp.delete(id);
    for (const id of [...bubbles.keys()]) if (!alive.has(id)) bubbles.delete(id);
    for (const id of [...brains.keys()]) if (!alive.has(id)) brains.delete(id);
    for (const id of [...recentShouts.keys()]) if (!alive.has(id)) recentShouts.delete(id);
  });
  r.onHostChange((_, isMe) => {
    if (isMe && !hostActive) takeOverHost();
    else if (!isMe && hostActive) {
      hostActive = false;
      sofaInterp.push(bodyPose());
      updateLevelButtons();
    }
  });
  r.ai.registerController({
    tickMs: 100,
    createBot: ({ index }) => ({
      displayName: BOT_NAMES[index % BOT_NAMES.length],
      avatarStyle: "bot",
      meta: { chaos: index % 2 === 1 },
      initialState: { cx: START.x, cy: START.y - 60, g: 0, lx: 0, ly: 0, r: 0 },
    }),
    tick: ({ bot, dtMs }) => botTick(bot, dtMs),
  });
  if (r.isHost && !hostActive) takeOverHost();
}

// A hidden tab stops requestAnimationFrame, so a hidden host would freeze the furniture for everyone.
// Leave on hide (the room migrates host) and rejoin the same room on return.
let pausedCode: string | null = null;
document.addEventListener("visibilitychange", () => {
  if (document.hidden && room) {
    pausedCode = room.roomCode;
    room.leave();
    setRoom(null);
    hostActive = false;
    gotPacket = false;
    input.g = 0;
    input.r = 0;
    status = "Paused. Come back to keep moving!";
  } else if (!document.hidden && !room && pausedCode !== null) {
    const code = pausedCode;
    pausedCode = null;
    status = "Rejoining your crew…";
    enterRoom(code).catch((err: unknown) => {
      console.error(err);
      status = `Could not rejoin: ${err instanceof Error ? err.message : String(err)}`;
    });
  }
});

boot().catch((err: unknown) => {
  console.error(err);
  status = `Could not join: ${err instanceof Error ? err.message : String(err)}`;
});
