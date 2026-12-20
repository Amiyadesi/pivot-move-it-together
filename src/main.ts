import Matter from "matter-js";
import {
  createGameClient,
  createInterpolator,
  resolveAvatarUrl,
  type AuthSession,
  type GameRoomClient,
  type LeaderboardEntry,
  type RoomPlayer,
  type ScoreRunToken,
} from "@iuiu-game/sdk";
import cfg from "../iuiu.config.json";

// ---------- levels ----------
// Map legend: # H T walls (level / brick house / truck), floors , . : ; _ = -,
// S start, 1-9 bot waypoints in order, G goal area, P possible vase, B possible cardboard box.
// Each round picks a random subset of P and B spots from the round seed.
type Level = { name: string; goal: string; seconds: number; wall: string; wallTop: string; map: string[] };
const LEVELS: Level[] = [
  {
    name: "The Stairwell",
    goal: "NEW HOME",
    seconds: 75,
    wall: "#3a2d45",
    wallTop: "#5a4868",
    map: [
      "########################################",
      "########################################",
      "##############################:::::::::#",
      "##############################:P:::::::#",
      "####################......P..#:::::::::#",
      "####################....B.....:::::::::#",
      "####################.3....4..5:::::::::#",
      "####################..........:::::::::#",
      "####################....######::GGGGG::#",
      "####################....######::GGGGG::#",
      "####################....######::GGGGG::#",
      "#,,,,,,,,,##########....######::GGGGG::#",
      "#,P,,,,,,,##########....######:B:::::::#",
      "#,,,,,,,,,##########....######:::::::::#",
      "#,,,,,,,,,..............################",
      "#,,,,,,,,,..B........2..################",
      "#,,,,S,,,,......1.......################",
      "#,,,,,,,,,....B...P.....################",
      "#,,,,,,,,P##############################",
      "#,,,B,,,,,##############################",
      "#,,,,,,,,,##############################",
      "########################################",
    ],
  },
  {
    name: "Zigzag Hallway",
    goal: "NEW HOME",
    seconds: 80,
    wall: "#33304a",
    wallTop: "#56507a",
    map: [
      "########################################",
      "########################################",
      "########################################",
      "#,,,,,,,,######################::::::::#",
      "#,P,,,,,,............##########::::::::#",
      "#,,,,,,,,.....B...1..##########::GGGGG:#",
      "#,,,S,,,,............######....::GGGGG:#",
      "#,,,,,,,,....P.......######....::GGGGG:#",
      "#,,,,,,,,########....######.6..::GGGGG:#",
      "#,,,,,,,,########....######....::::::::#",
      "#################....######....::::::::#",
      "#########............######....:::B::::#",
      "#########.3.......2..######...P::::::::#",
      "#########............######....:::::P::#",
      "#########..B...P.....######..B.::::::::#",
      "#########....##############....#########",
      "#########......................#########",
      "#########.4.............B...5..#########",
      "#########..........B...........#########",
      "#########..P.........P.........#########",
      "########################################",
      "########################################",
    ],
  },
  {
    name: "Load the Truck",
    goal: "TRUCK",
    seconds: 75,
    wall: "#2f5d3a",
    wallTop: "#46804f",
    map: [
      "########################################",
      "########################################",
      "#HHHHHHHHHHH;;;;;;;;;;;;##;;;;;;;;;;;;;#",
      "#H,,,,,,,,,H;;;;;;;;;;;;##;;;;;;;;;;;;;#",
      "#H,,,,,,,,,H;P;##;;;;;;;##;;;;;;;;;P;;;#",
      "#H,,,,,,,,,H;;;##;;;;;;;##;;;;;;;;;;;;;#",
      "#H,,,,S,,,,H;;;##;;P;;;;;;;;;;;;;;;;;;;#",
      "#H,,,,,,,,,H;;;##;;;;;;;;B;;;;;;;;;;;;;#",
      "#H,,,,,,,,,H;;;##;;;;;;;;;;;;;;;;;;;;;;#",
      "#H,P,,,,,,,H;;;##;;;;#######;;;;;;;;;;;#",
      "#H,,,,,,,,,H;;;##;;;;#######;B;;;;;;;;;#",
      "#HHHH,,,,HHH;;;##;;;;;;;;;;;;;;;;;;;;;;#",
      "#;;;;;;;;;;;;;;;;;;B;;;;;;;;;;TTTTTTTTT#",
      "#;;;;;1;;;;;;;;;;;;;;;;P;;;;;;T=======T#",
      "#;;;;;;;;;;;;;;;;;;;;;3;;;;;;;-==GGGG=T#",
      "#;;;;;;;;;B;2;;;;;;;;;;;;;;;4;-==GGGG=T#",
      "#;;;;;;;;;;;;;;;;###;;;;;;;;;;-==GGGG=T#",
      "#;;;;;;;;;;;;;;;;###;;;;;;;;;;-==GGGG=T#",
      "#;;;;;;;;;;;;;;;;###;;;B;;;P;;T=======T#",
      "#;;;;;;;;;;;P;B;;###;;;;;;;;;;TTTTTTTTT#",
      "#;;;;;;;;;;;;;;;;###;;;;;;;;;;;;;;;;;;;#",
      "########################################",
    ],
  },
  {
    name: "Office Move",
    goal: "CORNER OFFICE",
    seconds: 70,
    wall: "#3b4252",
    wallTop: "#5b6478",
    map: [
      "########################################",
      "########################################",
      "#____________________________##::::::::#",
      "#____________________________##::GGGGG:#",
      "#__________P________##_______##::GGGGG:#",
      "#_______##__________##_P_____##::GGGGG:#",
      "#_______##_____________________::GGGGG:#",
      "#________________B___________4_::::::::#",
      "#_____________##_______3__##___::::::::#",
      "#_____________##__________##___________#",
      "#____P______B__________________________#",
      "#_______##_______2__##__________##_____#",
      "#_______##__________##_______P__##_B___#",
      "#_________________B____________________#",
      "#_____B____1__##_______B__##___________#",
      "#_____________##__________##________P__#",
      "#_______##___________________B_________#",
      "#__S____##_______P__##__________##_____#",
      "#___________________##__________##_____#",
      "#___________P___________P______________#",
      "#______________________________________#",
      "########################################",
    ],
  },
  {
    name: "The Spiral",
    goal: "ATTIC",
    seconds: 100,
    wall: "#4a2f2f",
    wallTop: "#6e4646",
    map: [
      "########################################",
      "########################################",
      "#,,,,,,..................P.............#",
      "#,,S,,,.............B................1.#",
      "#,,,,,,.....P..........................#",
      "####################################...#",
      "####################################...#",
      "#.....................P..........###...#",
      "#.4.........B............B.....5.###...#",
      "#...............P................###...#",
      "#...##########################...###..P#",
      "#...##########################.B.###...#",
      "#.B.##########################...###.B.#",
      "#...####:GGGG:...................###...#",
      "#P..####:GGGG:.................6.###...#",
      "#...####:GGGG:...................###...#",
      "#...################################...#",
      "#...################################...#",
      "#.........P............................#",
      "#.3.....B.............B..............2.#",
      "#.............................P........#",
      "########################################",
    ],
  },
];

type FurnitureKind = "sofa" | "piano" | "fridge" | "bookshelf" | "bed";
type Furniture = { kind: FurnitureKind; name: string; w: number; h: number; density: number };
const FURNITURE: Furniture[] = [
  { kind: "sofa", name: "SOFA", w: 100, h: 44, density: 0.0012 },
  { kind: "piano", name: "PIANO", w: 88, h: 58, density: 0.0016 },
  { kind: "fridge", name: "FRIDGE", w: 50, h: 50, density: 0.0022 },
  { kind: "bookshelf", name: "BOOKSHELF", w: 128, h: 28, density: 0.0014 },
  { kind: "bed", name: "BED", w: 96, h: 66, density: 0.001 },
];

const T = 32;
const WORLD_W = 40 * T;
const WORLD_H = 22 * T;
const COUNT_MS = 4_000;
const DONE_MS = 8_000;
const START_DEPOSIT = 1000;
const VASE_COST = 80;
// Tuning: each grabbing player pulls with up to PULL_MAX once the cursor is PULL_RANGE px from the grab point.
const PULL_RANGE = 120;
const PULL_MAX = 0.0032;
const BOT_PULL = 0.6;
const PLAY_URL = "https://11i.xyz/amiyadesi/pivot";
// The hosted iuiu player iframes the game without the page's query string, but same-origin
// document.referrer still carries it, so ?room=CODE and ?level=N work on the share link too.
const pageParams = new URLSearchParams(location.search);
const referrerParams = new URLSearchParams(document.referrer ? new URL(document.referrer).search : "");
const urlParam = (key: string) => pageParams.get(key) ?? referrerParams.get(key);
// ?level=N (1-based) opens a private practice room that starts on that level.
const levelParam = urlParam("level");
const practiceLevel = levelParam === null ? null : clampLevel(Number(levelParam) - 1);
function clampLevel(n: number) {
  return Number.isInteger(n) && n >= 0 && n < LEVELS.length ? n : 0;
}
const FLOOR: Record<string, string> = { ",": "#c98f5a", ".": "#a39d92", ":": "#e8c48e", ";": "#7fb069", _: "#5b7db1", "=": "#8c99a6", "-": "#b9b3a8" };
const WALLS: Record<string, { base: string; top: string } | null> = {
  "#": null,
  H: { base: "#8a4b3a", top: "#b0644c" },
  T: { base: "#e9e4da", top: "#c8443c" },
};
const COLORS = ["#ff7a59", "#4fb0ff", "#7bd88f", "#ffcf4a", "#c38bff", "#ff8fc7"];
const INK = "#2b1d14";

type Vec = { x: number; y: number };
type Phase = "count" | "play" | "done";
const PHASES: Phase[] = ["count", "play", "done"];
type PState = { cx: number; cy: number; g: number; lx: number; ly: number; sh: number };
type EndMsg = { ok: boolean; score: number; secs: number };
type RState = {
  phase?: Phase; left?: number; dep?: number; wp?: number; vases?: number; sofa?: number[];
  level?: number; furn?: number; seed?: number; res?: EndMsg;
};
// x, y, angle, msLeft, deposit, progress‰, phaseIndex, vaseBits, waypoint, level, furniture, seed, then x,y,angle per box
type Packet = number[];

const dist = (a: Vec, b: Vec) => Math.hypot(a.x - b.x, a.y - b.y);
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
const isWall = (c: string | undefined) => c !== undefined && c in WALLS;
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

// ---------- round world (rebuilt whenever level, furniture or seed changes) ----------
const cur = { level: -1, furn: -1, seed: -1 };
let lvl: Level = LEVELS[0];
let furn: Furniture = FURNITURE[0];
let START: Vec = { x: 0, y: 0 };
let GOAL = { x: 0, y: 0, w: 0, h: 0 };
let waypoints: Vec[] = [];
let vasePos: Vec[] = [];
let boxSpawns: Vec[] = [];
let roundMs = 75_000;
const engine = Matter.Engine.create({ gravity: { x: 0, y: 0 } });
let sofa = Matter.Bodies.rectangle(0, 0, 10, 10);
let boxes: Matter.Body[] = [];
let boxInterp: ReturnType<typeof createInterpolator<{ x: number; y: number; a: number }>>[] = [];
const mapCanvas = document.createElement("canvas");
mapCanvas.width = WORLD_W * 2;
mapCanvas.height = WORLD_H * 2;

// Special tiles (S, digits, P, B, G) take the floor of the nearest plain floor tile in their row.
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
  boxSpawns = [];
  map.forEach((row, j) =>
    [...row].forEach((c, i) => {
      const p = { x: (i + 0.5) * T, y: (j + 0.5) * T };
      if (c === "S") start = p;
      else if (c >= "1" && c <= "9") wps[Number(c)] = p;
      else if (c === "P" && rnd() < 0.6) vasePos.push(p);
      else if (c === "B" && rnd() < 0.7) boxSpawns.push(p);
      else if (c === "G") {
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
    label: "item", frictionAir: 0.12, friction: 0.02, restitution: 0.15, density: furn.density, chamfer: { radius: Math.min(10, furn.h / 3) },
  });
  boxes = boxSpawns.map((p) => Matter.Bodies.rectangle(p.x, p.y, 26, 26, { label: "box", frictionAir: 0.18, density: 0.0007, angle: rnd() * 0.6 - 0.3 }));
  boxInterp = boxes.map((b) => createInterpolator({ x: b.position.x, y: b.position.y, a: b.angle }, { smoothSpeed: 16, snapDistance: 200 }));
  const vases = vasePos.map((p, i) => Matter.Bodies.circle(p.x, p.y, 11, { isStatic: true, isSensor: true, label: `vase${i}` }));
  Matter.Composite.add(engine.world, [...bodies, sofa, ...boxes, ...vases]);

  renderMap();
  sofaInterp = createInterpolator({ x: START.x, y: START.y, a: 0 }, { smoothSpeed: 16, snapDistance: 240 });
  drawSofa = { x: START.x, y: START.y, a: 0 };
}

function renderMap() {
  const m = mapCanvas.getContext("2d")!;
  const map = lvl.map;
  m.setTransform(2, 0, 0, 2, 0, 0);
  m.fillStyle = lvl.wall;
  m.fillRect(0, 0, WORLD_W, WORLD_H);
  map.forEach((row, j) =>
    [...row].forEach((c, i) => {
      const x = i * T, y = j * T;
      if (isWall(c)) {
        const style = WALLS[c] ?? { base: lvl.wall, top: lvl.wallTop };
        m.fillStyle = style.base;
        m.fillRect(x, y, T, T);
        if (!isWall(map[j + 1]?.[i]) && j + 1 < map.length) {
          m.fillStyle = style.top;
          m.fillRect(x, y + T - 12, T, 12);
          m.fillStyle = "rgba(255,255,255,.18)";
          m.fillRect(x, y + T - 12, T, 3);
        }
        return;
      }
      const f = floorChar(map, i, j);
      m.fillStyle = FLOOR[f];
      m.fillRect(x, y, T, T);
      m.strokeStyle = "rgba(43,29,20,.16)";
      m.lineWidth = 1;
      if (f === "." || f === "-" || f === "=") m.strokeRect(x + 0.5, y + 0.5, T - 1, T - 1);
      else if (f === ";") {
        m.fillStyle = "rgba(40,80,30,.25)";
        for (let k = 0; k < 3; k++) m.fillRect(x + ((i * 13 + j * 7 + k * 11) % 28), y + ((i * 5 + j * 11 + k * 17) % 28), 3, 5);
      } else if (f === "_") {
        if ((i + j) % 2 === 0) { m.fillStyle = "rgba(255,255,255,.05)"; m.fillRect(x, y, T, T); }
      } else {
        for (let k = 0; k < 4; k++) m.strokeRect(x + 0.5, y + k * 8 + 0.5, T - 1, 8);
        m.beginPath();
        m.moveTo(x + ((i * 7 + j * 3) % 4) * 8 + 4, y);
        m.lineTo(x + ((i * 7 + j * 3) % 4) * 8 + 4, y + T);
        m.stroke();
      }
    }),
  );
}

const sim = { phase: "count" as Phase, phaseEnd: 0, dep: START_DEPOSIT, wp: 0, vases: 0, lastHit: 0 };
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

// ---------- shared view (host writes it from physics, guests from packets) ----------
const view = { x: 0, y: 0, a: 0, left: COUNT_MS, dep: START_DEPOSIT, prog: 0, phase: "count" as Phase, vases: 0 };
let sofaInterp = createInterpolator({ x: 0, y: 0, a: 0 });
let drawSofa = { x: 0, y: 0, a: 0 };
let gotPacket = false;
loadRound(0, 0, 1);

// ---------- DOM / canvas ----------
const canvas = document.querySelector<HTMLCanvasElement>("#game")!;
const ctx = canvas.getContext("2d")!;
const $ = <E extends HTMLElement>(id: string) => document.getElementById(id) as E;
const toastEl = $<HTMLDivElement>("toast");
let toastTimer = 0;
function toast(text: string, ms = 2600) {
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
  screen.sc = Math.min(canvas.width / WORLD_W, canvas.height / WORLD_H);
  screen.ox = (canvas.width - WORLD_W * screen.sc) / 2;
  screen.oy = (canvas.height - WORLD_H * screen.sc) / 2;
}
addEventListener("resize", resize);
resize();

// ---------- audio ----------
let ac: AudioContext | null = null;
function unlockAudio() {
  ac ??= new AudioContext();
  if (ac.state === "suspended") void ac.resume();
}
function tone(freq: number, dur: number, type: OscillatorType, vol: number, delay = 0) {
  if (!ac) return;
  const t0 = ac.currentTime + delay;
  const o = ac.createOscillator(), g = ac.createGain();
  o.type = type;
  o.frequency.setValueAtTime(freq, t0);
  o.frequency.exponentialRampToValueAtTime(Math.max(30, freq * 0.6), t0 + dur);
  g.gain.setValueAtTime(vol, t0);
  g.gain.exponentialRampToValueAtTime(0.001, t0 + dur);
  o.connect(g).connect(ac.destination);
  o.start(t0);
  o.stop(t0 + dur);
}
function noise(dur: number, vol: number, cutoff: number) {
  if (!ac) return;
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
  thud: () => { noise(0.14, 0.5, 500); tone(80, 0.15, "sine", 0.35); },
  shatter: () => { noise(0.3, 0.3, 5000); tone(1800, 0.12, "triangle", 0.08); tone(2400, 0.1, "triangle", 0.06, 0.05); },
  go: () => { tone(660, 0.12, "square", 0.08); tone(990, 0.2, "square", 0.08, 0.12); },
  tick: () => tone(440, 0.08, "square", 0.05),
  win: () => [523, 659, 784, 1047].forEach((f, k) => tone(f, 0.25, "square", 0.08, k * 0.11)),
  lose: () => [392, 330, 262].forEach((f, k) => tone(f, 0.3, "triangle", 0.1, k * 0.16)),
};
function sayPivot() {
  if (!("speechSynthesis" in window)) return;
  const u = new SpeechSynthesisUtterance("Pivot!");
  u.rate = 1.3;
  u.pitch = 0.6 + Math.random() * 1.2;
  speechSynthesis.cancel();
  speechSynthesis.speak(u);
}

// ---------- effects ----------
type Particle = { x: number; y: number; vx: number; vy: number; life: number; max: number; color: string; text?: string };
const particles: Particle[] = [];
let shake = 0;
function hitFx(x: number, y: number, dmg: number) {
  shake = Math.min(14, 3 + dmg / 6);
  for (let k = 0; k < 10; k++) {
    const a = Math.random() * Math.PI * 2, s = 30 + Math.random() * 90;
    particles.push({ x, y, vx: Math.cos(a) * s, vy: Math.sin(a) * s, life: 0.5, max: 0.5, color: "#f3e6d0" });
  }
  particles.push({ x, y: y - 10, vx: 0, vy: -40, life: 1.1, max: 1.1, color: "#ff5a4a", text: `-$${dmg}` });
  sfx.thud();
}
function confetti() {
  for (let k = 0; k < 80; k++) {
    const a = Math.random() * Math.PI * 2, s = 60 + Math.random() * 220;
    particles.push({ x: GOAL.x + GOAL.w / 2, y: GOAL.y + GOAL.h / 2, vx: Math.cos(a) * s, vy: Math.sin(a) * s, life: 1.6, max: 1.6, color: COLORS[k % COLORS.length] });
  }
}

// ---------- network state ----------
let room: GameRoomClient<PState, RState> | null = null;
const setRoom = (r: GameRoomClient<PState, RState> | null) => (room = r);
let status = "Finding a moving crew…";
const input: PState = { cx: 0, cy: 0, g: 0, lx: 0, ly: 0, sh: 0 };
const cursorInterp = new Map<string, ReturnType<typeof createInterpolator<{ x: number; y: number }>>>();
const bubbles = new Map<string, { sh: number; until: number }>();
const avatars = new Map<string, HTMLImageElement>();
let run: ScoreRunToken | null = null;
let lastEnd: EndMsg | null = null;
let top: LeaderboardEntry[] = [];
let save = { best: 0, rounds: 0, delivered: 0 };
let liftUntil = 0;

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

function setView(next: typeof view) {
  const prevPhase = view.phase, prevVases = view.vases;
  Object.assign(view, next);
  const broken = view.vases & ~prevVases;
  vasePos.forEach((p, i) => {
    if (broken & (1 << i)) {
      sfx.shatter();
      particles.push({ x: p.x, y: p.y - 12, vx: 0, vy: -40, life: 1.1, max: 1.1, color: "#ff5a4a", text: `-$${VASE_COST}` });
    }
  });
  if (prevPhase === view.phase) return;
  if (view.phase === "play") {
    sfx.go();
    liftUntil = performance.now() + 900;
    lastEnd = null;
    game.leaderboards.startRun("global").then((r) => (run = r), (err) => console.error("startRun failed", err));
  }
}

// ---------- host simulation ----------
function resetRound(now: number, level: number) {
  loadRound(level, Math.floor(Math.random() * FURNITURE.length), 1 + Math.floor(Math.random() * 2 ** 30));
  sim.phase = "count";
  sim.phaseEnd = now + COUNT_MS;
  sim.dep = START_DEPOSIT;
  sim.wp = 0;
  sim.vases = 0;
  placeSofa(START.x, START.y, 0);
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
    sim.wp = rs.wp ?? 0;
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
    sim.wp = rs.wp ?? 0;
    placeSofa(rs.sofa[0], rs.sofa[1], rs.sofa[2]);
  } else resetRound(now, practiceLevel ?? 0);
}

function pull(s: PState, strength: number) {
  const gp = sofaToWorld(bodyPose(), s.lx, s.ly);
  const dx = s.cx - gp.x, dy = s.cy - gp.y, d = Math.hypot(dx, dy);
  if (d < 1) return;
  const f = (Math.min(d, PULL_RANGE) / PULL_RANGE) * PULL_MAX * strength;
  Matter.Body.applyForce(sofa, gp, { x: (dx / d) * f, y: (dy / d) * f });
}

function endRound(ok: boolean, now: number) {
  const secs = ok ? Math.ceil((sim.phaseEnd - now) / 1000) : 0;
  const score = ok ? 500 + Math.max(0, sim.dep) + secs * 20 : Math.round(progress() * 400);
  sim.phase = "done";
  sim.phaseEnd = now + DONE_MS;
  const msg: EndMsg = { ok, score, secs };
  room!.setRoomState({ res: msg });
  room!.emit("end", msg);
  onEnd(msg);
}

const stateOf = (p: RoomPlayer<PState>) => (p.playerId === room!.myPlayerId ? input : p.state);
// Bots only lift while a human is lifting, so the crew always needs a real mover.
const humanLifting = () => room!.humans.some((p) => stateOf(p).g);

function hostStep(now: number) {
  if (sim.phase === "play") {
    const lifting = humanLifting();
    for (const p of room!.players) {
      const s = stateOf(p);
      if (s.g && (!p.isBot || lifting)) pull(s, p.isBot ? BOT_PULL : 1);
    }
  }
  Matter.Engine.update(engine, 1000 / 60);
  if (sim.phase === "count" && now >= sim.phaseEnd) {
    sim.phase = "play";
    sim.phaseEnd = now + roundMs;
  } else if (sim.phase === "play") {
    const next = waypoints[sim.wp + 1];
    if (next && dist(sofa.position, next) < 90) sim.wp++;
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
    if (other.label === "wall") {
      const now = performance.now();
      if (sofa.speed < 1.2 || now - sim.lastHit < 250) continue;
      sim.lastHit = now;
      const dmg = Math.round(sofa.speed * 10);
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
    }
  }
});

// ---------- bots (run only on the host via room.ai) ----------
const BOT_NAMES = ["Mover Mike", "Uncle Dave"];
const BOT_LINES = ["I got this!", "PIVOT!", "Left! No, MY left!", "Trust me!"];
type Brain = { mode: "help" | "chaos" | "jiggle"; until: number; dir: Vec; lastPos: Vec; lastCheck: number; cx: number; cy: number; sh: number };
const brains = new Map<string, Brain>();
const randomDir = (): Vec => {
  const a = Math.random() * Math.PI * 2;
  return { x: Math.cos(a), y: Math.sin(a) };
};
function botTick(bot: RoomPlayer<PState>, dt: number): Partial<PState> {
  const now = performance.now();
  let b = brains.get(bot.playerId);
  if (!b) {
    b = { mode: "help", until: 0, dir: { x: 1, y: 0 }, lastPos: { ...sofa.position }, lastCheck: now, cx: bot.state.cx, cy: bot.state.cy, sh: 0 };
    brains.set(bot.playerId, b);
  }
  const chaotic = bot.botMeta?.chaos === true;
  const target = waypoints[Math.min(sim.wp + 1, waypoints.length - 1)];
  const toT = { x: target.x - sofa.position.x, y: target.y - sofa.position.y };
  const len = Math.hypot(toT.x, toT.y) || 1;
  let dir = { x: toT.x / len, y: toT.y / len };
  if (now - b.lastCheck > 1500) {
    if (b.mode === "help" && dist(sofa.position, b.lastPos) < 20) {
      b.mode = "jiggle";
      b.until = now + 700;
      b.dir = randomDir();
    }
    b.lastPos = { ...sofa.position };
    b.lastCheck = now;
  }
  if (chaotic && b.mode === "help" && Math.random() < dt / 4000) {
    b.mode = "chaos";
    b.until = now + 1400;
    b.dir = randomDir();
    b.sh = Date.now();
  }
  if (b.mode !== "help") {
    if (now > b.until) b.mode = "help";
    else dir = b.dir;
  }
  const front = Math.sign(Math.cos(sofa.angle) * dir.x + Math.sin(sofa.angle) * dir.y) || 1;
  // Mike leads from the front end; Dave "helps" from the back.
  const lx = (chaotic ? -front : front) * furn.w * 0.42;
  const gp = sofaToWorld(bodyPose(), lx, 0);
  const playing = sim.phase === "play" && humanLifting();
  const want = playing ? { x: gp.x + dir.x * 100, y: gp.y + dir.y * 100 } : { x: gp.x, y: gp.y - 40 };
  const k = Math.min(1, dt / 180);
  b.cx += (want.x - b.cx) * k;
  b.cy += (want.y - b.cy) * k;
  return { cx: Math.round(b.cx), cy: Math.round(b.cy), g: playing ? 1 : 0, lx: Math.round(lx), ly: 0, sh: b.sh };
}

// ---------- round results, leaderboard, cloud save ----------
function onEnd(msg: EndMsg) {
  lastEnd = msg;
  if (msg.ok) { sfx.win(); confetti(); } else sfx.lose();
  save = { best: Math.max(save.best, msg.score), rounds: save.rounds + 1, delivered: save.delivered + (msg.ok ? 1 : 0) };
  game.storage.set("progress", save).catch((err) => console.error("cloud save failed", err));
  const token = run;
  run = null;
  if (!token) return;
  const crew = room!.players.map((p) => p.displayName).join(", ");
  game.leaderboards
    .submit("global", msg.score, { runToken: token.token, metadata: { delivered: msg.ok, crew, level: lvl.name, furniture: furn.name } })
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

const board = $<HTMLDivElement>("board");
async function openBoard() {
  board.hidden = false;
  const rows = $<HTMLOListElement>("rows");
  rows.innerHTML = "<li>Loading…</li>";
  const res = await refreshTop();
  rows.replaceChildren(
    ...res.entries.map((e) => {
      const li = document.createElement("li");
      if (e.isCurrentPlayer) li.className = "me";
      const img = document.createElement("img");
      img.src = resolveAvatarUrl(e);
      const name = document.createElement("span");
      name.textContent = e.displayName;
      const score = document.createElement("b");
      score.textContent = String(e.score);
      li.append(img, name, score);
      return li;
    }),
  );
  if (!res.entries.length) rows.innerHTML = "<li>No crews yet. Be the first!</li>";
  $("mine").textContent = res.myEntry ? `You: #${res.myEntry.rank} with ${res.myEntry.score}` : `Your best: ${save.best}`;
}

// ---------- input ----------
function toWorld(e: PointerEvent): Vec {
  const r = canvas.getBoundingClientRect();
  return {
    x: ((e.clientX - r.left) * screen.dpr - screen.ox) / screen.sc,
    y: ((e.clientY - r.top) * screen.dpr - screen.oy) / screen.sc,
  };
}
function shout() {
  unlockAudio();
  input.sh = Date.now();
  sendInput(true);
}
canvas.addEventListener("pointerdown", (e) => {
  if (!e.isPrimary) return;
  unlockAudio();
  canvas.setPointerCapture(e.pointerId);
  const w = toWorld(e);
  input.cx = w.x;
  input.cy = w.y;
  const c = Math.cos(-drawSofa.a), s = Math.sin(-drawSofa.a);
  const dx = w.x - drawSofa.x, dy = w.y - drawSofa.y;
  const lx = dx * c - dy * s, ly = dx * s + dy * c;
  if (Math.abs(lx) <= furn.w / 2 + 20 && Math.abs(ly) <= furn.h / 2 + 20) {
    input.g = 1;
    input.lx = Math.round(clamp(lx, -furn.w / 2, furn.w / 2));
    input.ly = Math.round(clamp(ly, -furn.h / 2, furn.h / 2));
    canvas.style.cursor = "grabbing";
  }
  sendInput(true);
});
canvas.addEventListener("pointermove", (e) => {
  if (!e.isPrimary) return;
  const w = toWorld(e);
  input.cx = Math.round(w.x);
  input.cy = Math.round(w.y);
  sendInput();
});
const release = (e: PointerEvent) => {
  if (!e.isPrimary) return;
  input.g = 0;
  canvas.style.cursor = "grab";
  sendInput(true);
};
canvas.addEventListener("pointerup", release);
canvas.addEventListener("pointercancel", release);
addEventListener("keydown", (e) => {
  if (e.code === "Space" && !e.repeat) { e.preventDefault(); shout(); }
});
$("shout").addEventListener("click", shout);
$("top").addEventListener("click", () => openBoard().catch((err) => { console.error(err); toast("Leaderboard unavailable"); }));
$("close").addEventListener("click", () => (board.hidden = true));
$("invite").addEventListener("click", async () => {
  if (!room) return;
  const link = `${PLAY_URL}?room=${room.roomCode}`;
  try {
    await navigator.clipboard.writeText(link);
    toast("Room link copied. Send it to your crew!");
  } catch {
    toast(link, 8000);
  }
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
    toast(`Signed in as ${player.displayName}. Your scores are kept.`);
    $("login").hidden = true;
  } catch (err) {
    console.error(err);
    toast("Sign-in cancelled");
  }
});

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

function drawItem(x: number, y: number, a: number) {
  const w = furn.w, h = furn.h, l = -w / 2, t = -h / 2;
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(a);
  box("rgba(0,0,0,.28)", l + 5, t + 7, w, h, 10);
  ctx.strokeStyle = INK;
  ctx.lineWidth = 3;
  switch (furn.kind) {
    case "sofa": {
      box("#b8402f", l, t, w, h, 10, true);
      box("#93301f", l + 4, t + 3, w - 8, 12, 5);
      box("#93301f", l + 3, t + 3, 14, h - 6, 6);
      box("#93301f", -l - 17, t + 3, 14, h - 6, 6);
      const cw = (w - 40) / 2;
      box("#d9604f", l + 19, t + 17, cw, h - 21, 5);
      box("#d9604f", l + 21 + cw, t + 17, cw, h - 21, 5);
      break;
    }
    case "piano": {
      box("#1f1a24", l, t, w, h, 6, true);
      box("#3a3344", l + 6, t + 5, w - 12, h - 26, 4);
      box("#f6f1e6", l + 4, -t - 18, w - 8, 14, 2);
      ctx.fillStyle = "#1f1a24";
      for (let k = 0; k < 11; k++) ctx.fillRect(l + 9 + k * ((w - 16) / 11), -t - 18, 3, 8);
      break;
    }
    case "fridge": {
      box("#e9eef2", l, t, w, h, 6, true);
      ctx.fillStyle = "#b9c4cc";
      ctx.fillRect(l + 3, t + h * 0.38, w - 6, 3);
      box("#8a96a0", -l - 10, t + 6, 4, h * 0.26, 2);
      box("#8a96a0", -l - 10, t + h * 0.5, 4, h * 0.36, 2);
      ["#ff7a59", "#4fb0ff", "#ffcf4a"].forEach((c, k) => { ctx.fillStyle = c; ctx.beginPath(); ctx.arc(l + 10 + k * 9, t + 10 + (k % 2) * 6, 3, 0, Math.PI * 2); ctx.fill(); });
      break;
    }
    case "bookshelf": {
      box("#7a4b2a", l, t, w, h, 4, true);
      const books = ["#c8443c", "#4fb0ff", "#ffcf4a", "#7bd88f", "#c38bff", "#f3e6d0"];
      let bx = l + 5;
      for (let k = 0; bx < -l - 8; k++) {
        const bw = 5 + ((k * 7) % 5);
        ctx.fillStyle = books[k % books.length];
        ctx.fillRect(bx, t + 5 + ((k * 3) % 4), bw, h - 10 - ((k * 3) % 4));
        bx += bw + 1;
      }
      break;
    }
    case "bed": {
      box("#8a5a36", l, t, w, h, 8, true);
      box("#f6f1e6", l + 5, t + 5, w - 10, h - 10, 6);
      box("#fffaf0", l + 8, t + 8, 20, h / 2 - 11, 5);
      box("#fffaf0", l + 8, 3, 20, h / 2 - 11, 5);
      box("#4fb0ff", l + 34, t + 5, w - 39, h - 10, 6);
      ctx.strokeStyle = "rgba(255,255,255,.35)";
      ctx.lineWidth = 2;
      for (let k = 1; k < 4; k++) { ctx.beginPath(); ctx.moveTo(l + 34 + k * ((w - 39) / 4), t + 6); ctx.lineTo(l + 34 + k * ((w - 39) / 4), -t - 6); ctx.stroke(); }
      break;
    }
  }
  ctx.restore();
}

function drawBox(x: number, y: number, a: number) {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(a);
  ctx.strokeStyle = INK;
  ctx.lineWidth = 2;
  box("#c9965c", -13, -13, 26, 26, 3, true);
  ctx.fillStyle = "#e0b47a";
  ctx.fillRect(-2, -13, 4, 26);
  ctx.restore();
}

function drawVase(p: Vec, broken: boolean) {
  if (broken) {
    ctx.fillStyle = "#c46a3c";
    for (let k = 0; k < 4; k++) ctx.fillRect(p.x - 10 + k * 6, p.y + ((k * 5) % 7) - 2, 5, 4);
    return;
  }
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
}

function drawPlayer(p: RoomPlayer<PState>, pos: Vec, s: PState, now: number) {
  const color = colorOf(p.playerId);
  if (s.g && view.phase === "play") {
    const gp = sofaToWorld(drawSofa, s.lx, s.ly);
    const stretch = dist(gp, pos);
    ctx.strokeStyle = color;
    ctx.lineWidth = stretch > PULL_RANGE ? 2 : 4;
    ctx.setLineDash(stretch > PULL_RANGE ? [6, 5] : []);
    ctx.beginPath();
    ctx.moveTo(gp.x, gp.y);
    ctx.lineTo(pos.x, pos.y);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(gp.x, gp.y, 5, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.fillStyle = color;
  ctx.strokeStyle = INK;
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.arc(pos.x, pos.y, s.g ? 8 : 11, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();
  const img = avatarOf(p);
  if (img.complete && img.naturalWidth) ctx.drawImage(img, pos.x + 10, pos.y - 32, 20, 20);
  const me = p.playerId === room!.myPlayerId;
  text(me ? "YOU" : p.displayName.slice(0, 14), pos.x + 33, pos.y - 22, 12, me ? "#fff3dc" : color, "left");
  const b = bubbles.get(p.playerId);
  if (s.sh && (!b || b.sh !== s.sh)) {
    const fresh = Date.now() - s.sh < 4000 || me;
    bubbles.set(p.playerId, { sh: s.sh, until: now + (fresh ? 1500 : 0) });
    if (fresh) sayPivot();
  }
  const bb = bubbles.get(p.playerId);
  if (bb && now < bb.until) {
    const line = p.isBot && p.botMeta?.chaos === true ? BOT_LINES[bb.sh % BOT_LINES.length] : "PIVOT!";
    ctx.font = "bold 16px Trebuchet MS, sans-serif";
    const w = ctx.measureText(line).width + 16;
    ctx.fillStyle = "#fff8ec";
    ctx.strokeStyle = INK;
    ctx.lineWidth = 2;
    roundRect(pos.x - w / 2, pos.y - 62, w, 26, 8);
    ctx.fill();
    ctx.stroke();
    text(line, pos.x, pos.y - 49, 16, INK, "center", false);
  }
}

function drawHud(now: number) {
  ctx.fillStyle = "rgba(29,23,36,.85)";
  ctx.fillRect(0, 0, WORLD_W, 60);
  text("DEPOSIT", 20, 18, 14, "#c9b8d8", "left", false);
  text(`$${Math.max(0, view.dep)}`, 20, 42, 26, view.dep < 400 ? "#ff5a4a" : "#ffd66b", "left");
  text(`LEVEL ${cur.level + 1}/${LEVELS.length} · ${lvl.name.toUpperCase()}`, 150, 18, 14, "#c9b8d8", "left", false);
  text(`Moving: ${furn.name}`, 150, 42, 20, "#fff3dc", "left");
  const secs = Math.ceil(view.left / 1000);
  const clock = view.phase === "play" ? `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, "0")}` : view.phase === "count" ? "GET READY" : "ROUND OVER";
  text(clock, WORLD_W / 2, 22, 28, view.phase === "play" && secs <= 10 ? "#ff5a4a" : "#fff3dc");
  const bx = WORLD_W / 2 - 160;
  box("#3a2d45", bx, 42, 320, 10, 5);
  box("#7bd88f", bx, 42, Math.max(10, 320 * view.prog), 10, 5);
  if (room) {
    const humans = room.humans.length, bots = room.bots.length;
    text(`Room ${room.roomCode} · ${humans} mover${humans === 1 ? "" : "s"}${bots ? ` + ${bots} bot${bots === 1 ? "" : "s"}` : ""}`, WORLD_W - 20, 18, 14, "#c9b8d8", "right", false);
  }
  text(`BEST ${save.best}`, WORLD_W - 20, 42, 20, "#ffd66b", "right");

  const cx = WORLD_W / 2, cy = WORLD_H / 2 + 20;
  if (!room) text(status, cx, cy, 30, "#fff3dc");
  else if (view.phase === "count") {
    ctx.fillStyle = "rgba(29,23,36,.72)";
    roundRect(cx - 330, cy - 120, 660, 230, 18);
    ctx.fill();
    text(`LEVEL ${cur.level + 1}: ${lvl.name}`, cx, cy - 88, 30, "#ffd66b");
    text(String(Math.max(1, Math.ceil(view.left / 1000))), cx, cy - 18, 76, "#fff3dc");
    text(`Grab the ${furn.name} together and drag it to the ${lvl.goal}!`, cx, cy + 50, 22, "#fff3dc");
    text("Bots only help while a human is lifting. Space = shout PIVOT!", cx, cy + 82, 16, "#c9b8d8", "center", false);
  } else if (view.phase === "play" && now < liftUntil) text("LIFT!", cx, cy, 90, "#7bd88f");
  else if (view.phase === "done") {
    const res = lastEnd ?? room.state.res ?? null;
    ctx.fillStyle = "rgba(29,23,36,.82)";
    roundRect(cx - 260, cy - 130, 520, 250, 18);
    ctx.fill();
    text(res?.ok ? "DELIVERED!" : "TIME'S UP!", cx, cy - 92, 48, res?.ok ? "#7bd88f" : "#ff7a59");
    if (res) text(res.ok ? `Crew score ${res.score}  (deposit + ${res.secs}s left)` : `Crew score ${res.score}  (${Math.round(view.prog * 100)}% of the way)`, cx, cy - 50, 20, "#fff3dc");
    top.slice(0, 3).forEach((e, k) => text(`#${e.rank}  ${e.displayName.slice(0, 18)}  ${e.score}`, cx, cy - 10 + k * 28, 18, e.isCurrentPlayer ? "#ffd66b" : "#c9b8d8"));
    text(`Next: ${LEVELS[(cur.level + 1) % LEVELS.length].name} in ${Math.ceil(view.left / 1000)}…`, cx, cy + 96, 18, "#c9b8d8", "center", false);
  }
}

function draw(now: number, dt: number) {
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.fillStyle = "#1d1724";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  const sx = (Math.random() - 0.5) * shake, sy = (Math.random() - 0.5) * shake;
  shake = Math.max(0, shake - dt * 40);
  ctx.setTransform(screen.sc, 0, 0, screen.sc, screen.ox + sx * screen.sc, screen.oy + sy * screen.sc);
  ctx.drawImage(mapCanvas, 0, 0, WORLD_W, WORLD_H);

  const pulse = 0.5 + 0.5 * Math.sin(now / 300);
  ctx.strokeStyle = `rgba(123,216,143,${0.5 + pulse * 0.5})`;
  ctx.lineWidth = 4;
  ctx.setLineDash([12, 8]);
  roundRect(GOAL.x + 4, GOAL.y + 4, GOAL.w - 8, GOAL.h - 8, 12);
  ctx.stroke();
  ctx.setLineDash([]);
  text(lvl.goal, GOAL.x + GOAL.w / 2, GOAL.y + GOAL.h / 2, lvl.goal.length > 9 ? 16 : 22, "#7bd88f");

  vasePos.forEach((p, i) => drawVase(p, (view.vases & (1 << i)) !== 0));
  boxes.forEach((b, i) => {
    const p = hostActive ? { x: b.position.x, y: b.position.y, a: b.angle } : boxInterp[i].sample(dt);
    drawBox(p.x, p.y, p.a);
  });
  drawItem(drawSofa.x, drawSofa.y, drawSofa.a);

  if (room) {
    for (const p of room.players) {
      if (p.playerId === room.myPlayerId) continue;
      let ip = cursorInterp.get(p.playerId);
      if (!ip) {
        ip = createInterpolator({ x: p.state.cx, y: p.state.cy }, { smoothSpeed: 14, snapDistance: 400 });
        cursorInterp.set(p.playerId, ip);
      }
      ip.push({ x: p.state.cx, y: p.state.cy });
      drawPlayer(p, ip.sample(dt), p.state, now);
    }
    const mine = room.players.find((p) => p.playerId === room!.myPlayerId);
    if (mine) drawPlayer(mine, { x: input.cx, y: input.cy }, input, now);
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
      ctx.fillStyle = p.color;
      ctx.fillRect(p.x - 3, p.y - 3, 6, 6);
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
  if (room && hostActive) {
    acc = Math.min(acc + dt * 1000, 100);
    while (acc >= 1000 / 60) {
      hostStep(now);
      acc -= 1000 / 60;
    }
    const prog = progress();
    setView({ x: sofa.position.x, y: sofa.position.y, a: sofa.angle, left: Math.max(0, sim.phaseEnd - now), dep: sim.dep, prog, phase: sim.phase, vases: sim.vases });
    drawSofa = bodyPose();
    if (now - sendAt >= 50) {
      sendAt = now;
      const r1 = (v: number) => Math.round(v * 10) / 10, r3 = (v: number) => Math.round(v * 1000) / 1000;
      const pk: Packet = [r1(view.x), r1(view.y), r3(view.a), Math.round(view.left), view.dep, Math.round(prog * 1000), PHASES.indexOf(view.phase), view.vases, sim.wp, cur.level, cur.furn, cur.seed];
      for (const b of boxes) pk.push(r1(b.position.x), r1(b.position.y), r3(b.angle));
      room.emit("s", pk);
    }
    if (now - persistAt >= 500) {
      persistAt = now;
      room.setRoomState({
        phase: sim.phase, left: Math.round(view.left), dep: sim.dep, wp: sim.wp, vases: sim.vases,
        sofa: [Math.round(view.x), Math.round(view.y), Math.round(view.a * 1000) / 1000], level: cur.level, furn: cur.furn, seed: cur.seed,
      });
    }
  } else {
    drawSofa = sofaInterp.sample(dt);
    view.left = Math.max(0, view.left - dt * 1000);
  }
  if (view.phase === "count") {
    const s = Math.ceil(view.left / 1000);
    if (s !== lastSecond && s > 0) sfx.tick();
    lastSecond = s;
  }
  draw(now, dt);
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);

// ---------- boot ----------
type HostBridge = { getSession?: () => Promise<AuthSession | null> };
const bridge = (window as unknown as { iuiu?: HostBridge }).iuiu;
const hostedSession = bridge?.getSession ? await bridge.getSession() : null;
const game = createGameClient({ ...cfg, initialSession: hostedSession ?? undefined });

async function boot() {
  const { player } = await game.auth.ensureSession();
  if (!player.isGuest) $("login").hidden = true;
  const saved = await game.storage.get<typeof save>("progress");
  if (saved.data) save = saved.data;
  refreshTop().catch((err) => console.error("leaderboard fetch failed", err));
  await enterRoom(urlParam("room") ?? urlParam("iuiu_room"));
}

async function enterRoom(code: string | null) {
  input.cx = START.x;
  input.cy = START.y - 70;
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
  const room = code
    ? await game.rooms.join<PState, RState>(code, joinOpts).catch((err) => {
        console.warn(`Room ${code} unavailable, quick-matching instead`, err);
        return quick();
      })
    : await quick();
  // Set before subscribing: onHostChange may fire synchronously and the host code reads the global room.
  setRoom(room);
  room.on<Packet>("s", (pk) => {
    if (hostActive) return;
    gotPacket = true;
    loadRound(pk[9], pk[10], pk[11]);
    sofaInterp.push({ x: pk[0], y: pk[1], a: pk[2] });
    boxInterp.forEach((ip, i) => ip.push({ x: pk[12 + i * 3], y: pk[13 + i * 3], a: pk[14 + i * 3] }));
    setView({ x: pk[0], y: pk[1], a: pk[2], left: pk[3], dep: pk[4], prog: pk[5] / 1000, phase: PHASES[pk[6]], vases: pk[7] });
  });
  room.on<number[]>("hit", (h) => hitFx(h[0], h[1], h[2]));
  room.on<EndMsg>("end", (msg) => onEnd(msg));
  room.onHostChange((_, isMe) => {
    if (isMe && !hostActive) takeOverHost();
    else if (!isMe && hostActive) {
      hostActive = false;
      sofaInterp.push(bodyPose());
    }
  });
  room.ai.registerController({
    tickMs: 100,
    createBot: ({ index }) => ({
      displayName: BOT_NAMES[index % BOT_NAMES.length],
      avatarStyle: "bot",
      meta: { chaos: index % 2 === 1 },
      initialState: { cx: START.x, cy: START.y - 60, g: 0, lx: 0, ly: 0, sh: 0 },
    }),
    tick: ({ bot, dtMs }) => botTick(bot, dtMs),
  });
  if (room.isHost && !hostActive) takeOverHost();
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
