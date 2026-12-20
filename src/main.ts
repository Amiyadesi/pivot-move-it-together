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

// ---------- level ----------
// # wall  , old flat  . hallway  : new flat  S start  1-9 bot waypoints  P vase  G new home
const MAP = [
  "########################################",
  "########################################",
  "##############################:::::::::#",
  "##############################:P:::::::#",
  "####################......P..#:::::::::#",
  "####################..........:::::::::#",
  "####################.3....4..5:::::::::#",
  "####################..........:::::::::#",
  "####################....######::GGGGG::#",
  "####################....######::GGGGG::#",
  "####################....######::GGGGG::#",
  "#,,,,,,,,,##########....######::GGGGG::#",
  "#,P,,,,,,,##########....######:::::::::#",
  "#,,,,,,,,,##########....######:::::::::#",
  "#,,,,,,,,,..............################",
  "#,,,,,,,,,...........2..################",
  "#,,,,S,,,,......1.......################",
  "#,,,,,,,,,........P.....################",
  "#,,,,,,,,P##############################",
  "#,,,,,,,,,##############################",
  "#,,,,,,,,,##############################",
  "########################################",
];
const T = 32;
const WORLD_W = MAP[0].length * T;
const WORLD_H = MAP.length * T;
const SOFA_W = 100;
const SOFA_H = 44;
const ROUND_MS = 75_000;
const COUNT_MS = 3_000;
const DONE_MS = 8_000;
const START_DEPOSIT = 1000;
const VASE_COST = 80;
// Tuning: each grabbing player pulls with up to PULL_MAX once the cursor is PULL_RANGE px from the grab point.
const PULL_RANGE = 120;
const PULL_MAX = 0.0032;
const BOT_PULL = 0.6;
const PLAY_URL = "https://11i.xyz/amiyadesi/pivot";
const FLOOR: Record<string, string> = { ",": "#c98f5a", ".": "#a39d92", ":": "#e8c48e", G: "#e8c48e" };
const COLORS = ["#ff7a59", "#4fb0ff", "#7bd88f", "#ffcf4a", "#c38bff", "#ff8fc7"];
const INK = "#2b1d14";

type Vec = { x: number; y: number };
type Phase = "count" | "play" | "done";
const PHASES: Phase[] = ["count", "play", "done"];
type PState = { cx: number; cy: number; g: number; lx: number; ly: number; sh: number };
type EndMsg = { ok: boolean; score: number; secs: number };
type RState = { phase?: Phase; left?: number; dep?: number; wp?: number; vases?: number; sofa?: number[]; res?: EndMsg };
// x, y, angle, msLeft, deposit, progress‰, phaseIndex, vaseBits, waypoint
type Packet = [number, number, number, number, number, number, number, number, number];

const tileCenter = (i: number, j: number): Vec => ({ x: (i + 0.5) * T, y: (j + 0.5) * T });
const dist = (a: Vec, b: Vec) => Math.hypot(a.x - b.x, a.y - b.y);
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

let start: Vec | null = null;
const waypoints: Vec[] = [];
const vasePos: Vec[] = [];
const goalTiles = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity };
MAP.forEach((row, j) =>
  [...row].forEach((c, i) => {
    if (c === "S") start = tileCenter(i, j);
    else if (c >= "1" && c <= "9") waypoints[Number(c)] = tileCenter(i, j);
    else if (c === "P") vasePos.push(tileCenter(i, j));
    else if (c === "G") {
      goalTiles.x0 = Math.min(goalTiles.x0, i);
      goalTiles.y0 = Math.min(goalTiles.y0, j);
      goalTiles.x1 = Math.max(goalTiles.x1, i);
      goalTiles.y1 = Math.max(goalTiles.y1, j);
    }
  }),
);
if (!start) throw new Error("MAP needs an S tile");
const START: Vec = start;
const GOAL = { x: goalTiles.x0 * T, y: goalTiles.y0 * T, w: (goalTiles.x1 - goalTiles.x0 + 1) * T, h: (goalTiles.y1 - goalTiles.y0 + 1) * T };
waypoints[0] = START;
waypoints.push({ x: GOAL.x + GOAL.w / 2, y: GOAL.y + GOAL.h / 2 });
for (let k = 0; k < waypoints.length; k++) if (!waypoints[k]) throw new Error(`MAP is missing waypoint ${k}`);

function floorChar(i: number, j: number): string {
  for (let k = i; k >= 0; k--) if (MAP[j][k] in FLOOR) return MAP[j][k];
  throw new Error(`No floor tile left of ${i},${j}`);
}

// ---------- physics (every client builds it; only the room host steps it) ----------
const engine = Matter.Engine.create({ gravity: { x: 0, y: 0 } });
const walls: Matter.Body[] = [];
MAP.forEach((row, j) => {
  for (let i = 0; i < row.length; ) {
    if (row[i] !== "#") { i++; continue; }
    let k = i;
    while (k < row.length && row[k] === "#") k++;
    walls.push(Matter.Bodies.rectangle(((i + k) / 2) * T, (j + 0.5) * T, (k - i) * T, T, { isStatic: true, label: "wall" }));
    i = k;
  }
});
const sofa = Matter.Bodies.rectangle(START.x, START.y, SOFA_W, SOFA_H, {
  label: "sofa", frictionAir: 0.12, friction: 0.02, restitution: 0.15, density: 0.0012, chamfer: { radius: 10 },
});
const vaseBodies = vasePos.map((p, i) => Matter.Bodies.circle(p.x, p.y, 11, { isStatic: true, isSensor: true, label: `vase${i}` }));
Matter.Composite.add(engine.world, [...walls, sofa, ...vaseBodies]);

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
const view = { x: START.x, y: START.y, a: 0, left: COUNT_MS, dep: START_DEPOSIT, prog: 0, phase: "count" as Phase, vases: 0 };
const sofaInterp = createInterpolator({ x: START.x, y: START.y, a: 0 }, { smoothSpeed: 16, snapDistance: 240 });
let drawSofa = { x: START.x, y: START.y, a: 0 };
let gotPacket = false;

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

const mapCanvas = document.createElement("canvas");
mapCanvas.width = WORLD_W * 2;
mapCanvas.height = WORLD_H * 2;
{
  const m = mapCanvas.getContext("2d")!;
  m.scale(2, 2);
  m.fillStyle = "#1d1724";
  m.fillRect(0, 0, WORLD_W, WORLD_H);
  MAP.forEach((row, j) =>
    [...row].forEach((c, i) => {
      const x = i * T, y = j * T;
      if (c === "#") {
        const below = MAP[j + 1]?.[i];
        m.fillStyle = "#3a2d45";
        m.fillRect(x, y, T, T);
        if (below && below !== "#") {
          m.fillStyle = "#5a4868";
          m.fillRect(x, y + T - 12, T, 12);
          m.fillStyle = "#7a6588";
          m.fillRect(x, y + T - 12, T, 3);
        }
        return;
      }
      const f = floorChar(i, j);
      m.fillStyle = FLOOR[f];
      m.fillRect(x, y, T, T);
      m.strokeStyle = "rgba(43,29,20,.18)";
      m.lineWidth = 1;
      if (f === ".") m.strokeRect(x + 0.5, y + 0.5, T - 1, T - 1);
      else {
        for (let k = 0; k < 4; k++) m.strokeRect(x + 0.5, y + k * 8 + 0.5, T - 1, 8);
        m.beginPath();
        m.moveTo(x + ((i * 7 + j * 3) % 4) * 8 + 4, y);
        m.lineTo(x + ((i * 7 + j * 3) % 4) * 8 + 4, y + T);
        m.stroke();
      }
    }),
  );
  m.fillStyle = "rgba(255,255,255,.07)";
  m.font = "bold 22px Trebuchet MS, sans-serif";
  m.textAlign = "center";
  m.fillText("OLD FLAT", 5.5 * T, 13 * T);
  m.fillText("STAIRWELL", 16 * T, 14.8 * T);
}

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
let status = "Finding a moving crew…";
const input: PState = { cx: START.x, cy: START.y - 70, g: 0, lx: 0, ly: 0, sh: 0 };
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
function resetRound(now: number) {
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
  } else if (rs.phase && rs.sofa) {
    sim.phase = rs.phase;
    sim.phaseEnd = now + (rs.left ?? 0);
    sim.dep = rs.dep ?? START_DEPOSIT;
    sim.vases = rs.vases ?? 0;
    sim.wp = rs.wp ?? 0;
    placeSofa(rs.sofa[0], rs.sofa[1], rs.sofa[2]);
  } else resetRound(now);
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

function hostStep(now: number) {
  if (sim.phase === "play") {
    const stateOf = (p: RoomPlayer<PState>) => (p.playerId === room!.myPlayerId ? input : p.state);
    // Bots only lift while a human is lifting, so the crew always needs a real mover.
    const humanLifting = room!.humans.some((p) => stateOf(p).g);
    for (const p of room!.players) {
      const s = stateOf(p);
      if (s.g && (!p.isBot || humanLifting)) pull(s, p.isBot ? BOT_PULL : 1);
    }
  }
  Matter.Engine.update(engine, 1000 / 60);
  if (sim.phase === "count" && now >= sim.phaseEnd) {
    sim.phase = "play";
    sim.phaseEnd = now + ROUND_MS;
  } else if (sim.phase === "play") {
    const next = waypoints[sim.wp + 1];
    if (next && dist(sofa.position, next) < 90) sim.wp++;
    const p = sofa.position;
    if (p.x > GOAL.x + 12 && p.x < GOAL.x + GOAL.w - 12 && p.y > GOAL.y + 12 && p.y < GOAL.y + GOAL.h - 12) endRound(true, now);
    else if (now >= sim.phaseEnd) endRound(false, now);
  } else if (sim.phase === "done" && now >= sim.phaseEnd) resetRound(now);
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
  const lx = (chaotic ? -front : front) * SOFA_W * 0.42;
  const gp = sofaToWorld(bodyPose(), lx, 0);
  const playing = sim.phase === "play" && room!.humans.some((h) => (h.playerId === room!.myPlayerId ? input : h.state).g);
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
    .submit("global", msg.score, { runToken: token.token, metadata: { delivered: msg.ok, crew } })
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
  if (Math.abs(lx) <= SOFA_W / 2 + 20 && Math.abs(ly) <= SOFA_H / 2 + 20) {
    input.g = 1;
    input.lx = Math.round(clamp(lx, -SOFA_W / 2, SOFA_W / 2));
    input.ly = Math.round(clamp(ly, -SOFA_H / 2, SOFA_H / 2));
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

function drawSofaShape(x: number, y: number, a: number) {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(a);
  ctx.fillStyle = "rgba(0,0,0,.28)";
  roundRect(-SOFA_W / 2 + 5, -SOFA_H / 2 + 7, SOFA_W, SOFA_H, 10);
  ctx.fill();
  ctx.fillStyle = "#b8402f";
  ctx.strokeStyle = INK;
  ctx.lineWidth = 3;
  roundRect(-SOFA_W / 2, -SOFA_H / 2, SOFA_W, SOFA_H, 10);
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = "#93301f";
  roundRect(-SOFA_W / 2 + 4, -SOFA_H / 2 + 3, SOFA_W - 8, 12, 5);
  ctx.fill();
  roundRect(-SOFA_W / 2 + 3, -SOFA_H / 2 + 3, 14, SOFA_H - 6, 6);
  ctx.fill();
  roundRect(SOFA_W / 2 - 17, -SOFA_H / 2 + 3, 14, SOFA_H - 6, 6);
  ctx.fill();
  ctx.fillStyle = "#d9604f";
  const cw = (SOFA_W - 40) / 2;
  roundRect(-SOFA_W / 2 + 19, -SOFA_H / 2 + 17, cw, SOFA_H - 21, 5);
  ctx.fill();
  roundRect(-SOFA_W / 2 + 21 + cw, -SOFA_H / 2 + 17, cw, SOFA_H - 21, 5);
  ctx.fill();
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
  const secs = Math.ceil(view.left / 1000);
  const clock = view.phase === "play" ? `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, "0")}` : view.phase === "count" ? "GET READY" : "ROUND OVER";
  text(clock, WORLD_W / 2, 22, 28, view.phase === "play" && secs <= 10 ? "#ff5a4a" : "#fff3dc");
  const bx = WORLD_W / 2 - 200;
  ctx.fillStyle = "#3a2d45";
  roundRect(bx, 42, 400, 10, 5);
  ctx.fill();
  ctx.fillStyle = "#7bd88f";
  roundRect(bx, 42, Math.max(10, 400 * view.prog), 10, 5);
  ctx.fill();
  text("HOME", bx + 420, 47, 12, "#7bd88f", "left", false);
  if (room) {
    const humans = room.humans.length, bots = room.bots.length;
    text(`Room ${room.roomCode} · ${humans} mover${humans === 1 ? "" : "s"}${bots ? ` + ${bots} bot${bots === 1 ? "" : "s"}` : ""}`, WORLD_W - 20, 18, 14, "#c9b8d8", "right", false);
  }
  text(`BEST ${save.best}`, WORLD_W - 20, 42, 20, "#ffd66b", "right");

  const cx = WORLD_W / 2, cy = WORLD_H / 2 + 20;
  if (!room) text(status, cx, cy, 30, "#fff3dc");
  else if (view.phase === "count") {
    text(String(Math.max(1, Math.ceil(view.left / 1000))), cx, cy - 10, 90, "#ffd66b");
    text("Grab the sofa together and drag it to the NEW HOME!", cx, cy + 60, 22, "#fff3dc");
  } else if (view.phase === "play" && now < liftUntil) text("LIFT!", cx, cy, 90, "#7bd88f");
  else if (view.phase === "done") {
    const res = lastEnd ?? room.state.res ?? null;
    ctx.fillStyle = "rgba(29,23,36,.82)";
    roundRect(cx - 260, cy - 130, 520, 250, 18);
    ctx.fill();
    text(res?.ok ? "DELIVERED!" : "TIME'S UP!", cx, cy - 92, 48, res?.ok ? "#7bd88f" : "#ff7a59");
    if (res) text(res.ok ? `Crew score ${res.score}  (deposit + ${res.secs}s left)` : `Crew score ${res.score}  (${Math.round(view.prog * 100)}% of the way)`, cx, cy - 50, 20, "#fff3dc");
    top.slice(0, 3).forEach((e, k) => text(`#${e.rank}  ${e.displayName.slice(0, 18)}  ${e.score}`, cx, cy - 10 + k * 28, 18, e.isCurrentPlayer ? "#ffd66b" : "#c9b8d8"));
    text(`Next move in ${Math.ceil(view.left / 1000)}…`, cx, cy + 96, 18, "#c9b8d8", "center", false);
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
  text("NEW HOME", GOAL.x + GOAL.w / 2, GOAL.y + GOAL.h / 2, 22, "#7bd88f");

  vasePos.forEach((p, i) => drawVase(p, (view.vases & (1 << i)) !== 0));
  drawSofaShape(drawSofa.x, drawSofa.y, drawSofa.a);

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
      const pk: Packet = [Math.round(view.x * 10) / 10, Math.round(view.y * 10) / 10, Math.round(view.a * 1000) / 1000, Math.round(view.left), view.dep, Math.round(prog * 1000), PHASES.indexOf(view.phase), view.vases, sim.wp];
      room.emit("s", pk);
    }
    if (now - persistAt >= 500) {
      persistAt = now;
      room.setRoomState({ phase: sim.phase, left: Math.round(view.left), dep: sim.dep, wp: sim.wp, vases: sim.vases, sofa: [Math.round(view.x), Math.round(view.y), Math.round(view.a * 1000) / 1000] });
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

  const params = new URLSearchParams(location.search);
  const code = params.get("room") ?? params.get("iuiu_room");
  const joinOpts = { initialPlayerState: { ...input } };
  room = code
    ? await game.rooms.join<PState, RState>(code, joinOpts)
    : await game.rooms.quickMatch<PState, RState>({
        name: "Moving Day",
        maxPlayers: 6,
        aiFill: { enabled: true, targetPlayers: 3, maxBots: 2, replaceOnJoin: true, backfillOnLeave: true, fillDelayMs: 1200 },
        ...joinOpts,
      });
  room.on<Packet>("s", (pk) => {
    if (hostActive) return;
    gotPacket = true;
    sofaInterp.push({ x: pk[0], y: pk[1], a: pk[2] });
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
  if (room.isHost) takeOverHost();
}

boot().catch((err: unknown) => {
  console.error(err);
  status = `Could not join: ${err instanceof Error ? err.message : String(err)}`;
});
