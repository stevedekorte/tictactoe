import { Board, BoardContactPhase, type BoardContact } from "@board.fun/web-sdk";
import { adapt, freshAdaptive, chooseMove, emptyGrid, isFull, other, winner, type Adaptive, type Cell, type Mark } from "./game";
import { sound } from "./sound";
import { addText, textWidth } from "./vectorfont";

// Tic-tac-toe in a glowing vector-CRT style. Runs on a Board (finger input via
// the SDK) and in any normal browser (mouse/touch via pointer events).

// ---------------------------------------------------------------- look & feel

const INK = "#e4eaff";                    // phosphor white-blue (default stroke color)
const BLUE = "#92b9f0";                   // text, grid, X/O marks and win line
const GLOW = "rgba(120, 150, 255, 0.95)"; // bloom around strokes
// Animated X O X row under the menu title. Off for now to keep the menu a
// plain text list; flip to true to bring it back.
const SHOW_MENU_DEMO = false;
// Line through the three winning marks. Off for now (the winning marks still
// blink); flip to true to bring it back.
const SHOW_WIN_LINE = false;

const BG = "#111b1c";                     // dark teal CRT background
const DIM = "rgba(146, 185, 240, 0.5)";  // dimmer BLUE for secondary text

const canvas = document.getElementById("game") as HTMLCanvasElement;
const g = canvas.getContext("2d")!;
let W = 0, H = 0;

function resize(): void {
  const dpr = window.devicePixelRatio || 1;
  W = window.innerWidth;
  H = window.innerHeight;
  canvas.width = Math.round(W * dpr);
  canvas.height = Math.round(H * dpr);
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
}
resize();
window.addEventListener("resize", resize);

// --------------------------------------------------------------------- state

type Mode = { players: 0 | 1 | 2 };
type Screen = "menu" | "play" | "over";

interface Placed { mark: Mark; at: number } // `at` = time placed, for the draw-in animation

let screen: Screen = "menu";
let mode: Mode = { players: 1 };

// 1-player difficulty adapts to how the kid is doing. Every 1-player session
// starts at level 1 (random play); the level resets on returning to the menu.
let difficulty: Adaptive = freshAdaptive(0);
let grid: Cell[] = emptyGrid();
let placed: (Placed | null)[] = Array(9).fill(null);
let turn: Mark = "X";
let firstThisRound: Mark = "X";
let result: { mark: Mark | null; line: readonly number[] | null; at: number } | null = null;
let score = { X: 0, O: 0, tie: 0 };
let cpuTimer = 0;
let roundTimer = 0;
let demoRounds = 0; // 0-player mode speeds up every round

// 0 players: each AI starts at level 1 (random) and goes up a level each
// time the other AI gets 3 wins ahead of it since its last level-up. Only
// raising, never lowering, so the two ratchet each other up until every game
// is a tie.
const fresh = (): Adaptive => freshAdaptive(0);
let aiLevels: Record<Mark, Adaptive> = { X: fresh(), O: fresh() };
const DEMO_TIE_LIMIT = 100;
let demoFinished = false;

// 0-player pace: every round is faster than the last, down to one move per
// frame. `tempo` (1 = normal) also scales the end-of-game animations.
// The first game plays at about the 1-player pace (~0.9 s per move).
const DEMO_MOVE_MS = 900, DEMO_PAUSE_MS = 1800, SPEEDUP = 0.86;
// Once moves are this fast, 0-player stops animating games: it flips between
// an empty board and each game's final position, faster and faster.
const DEMO_FLASH_AT_MS = 40;
const FLASH_FIRST_MS = 220, FLASH_SPEEDUP = 0.9, FLASH_MIN_MS = 16;
let flashStartRound = -1; // demoRounds when flash mode began, -1 = not yet
const inFlashMode = () => mode.players === 0 && demoMoveMs() <= DEMO_FLASH_AT_MS;
const flashMs = () => flashStartRound < 0 ? FLASH_FIRST_MS
  : Math.max(FLASH_MIN_MS, FLASH_FIRST_MS * FLASH_SPEEDUP ** (demoRounds - flashStartRound));
// Below this move interval the 0-player top status line is hidden.
const DEMO_HIDE_STATUS_MS = 150;
// Effects volume eases from full to half over the first 20 0-player games.
const DEMO_FADE_GAMES = 20, DEMO_MIN_VOLUME = 0.5;
const demoVolume = () => 1 - (1 - DEMO_MIN_VOLUME) * Math.min(1, demoRounds / DEMO_FADE_GAMES);
const demoMoveMs = () => Math.max(16, DEMO_MOVE_MS * SPEEDUP ** demoRounds);
const demoPauseMs = () => Math.max(40, DEMO_PAUSE_MS * SPEEDUP ** demoRounds);
const tempo = () => (mode.players === 0 ? demoMoveMs() / DEMO_MOVE_MS : 1);

// 1 player: the kid's side (X or O) is picked at random when the game starts
// and kept until returning to the menu. Who opens alternates every round,
// starting with X, so the AI opens every other round.
let human: Mark = "X";
let vs = { you: 0, ai: 0 }; // 1-player tally, independent of who had X
const isCpuTurn = () => mode.players === 0 || (mode.players === 1 && turn !== human);

// The player can't move until the AI's reply is on the board, plus a short
// beat so a tap that lands as the AI moves isn't taken as the next move.
const AFTER_AI_LOCK_MS = 150;
let humanLockedUntil = 0;
const humanCanMove = () => mode.players !== 0 && !isCpuTurn() && performance.now() >= humanLockedUntil;

let roundId = 0; // bumps on every new round / leaving the game

function toMenu(): void {
  roundId++;
  difficulty = freshAdaptive(0); // level resets when leaving the game
  zeroUnlockedAt = null;
  clearTimeout(cpuTimer);
  clearTimeout(roundTimer);
  screen = "menu";
  sound.setVolume(1);
  typeStart = performance.now() + 120;
}

function newRound(): void {
  roundId++;
  sound.setVolume(mode.players === 0 ? demoVolume() : 1);
  // Soft "new match" cue; skipped once a 0-player run gets fast.
  if (mode.players !== 0 || demoMoveMs() >= DEMO_HIDE_STATUS_MS) sound.newMatch();
  clearTimeout(cpuTimer);
  clearTimeout(roundTimer);
  grid = emptyGrid();
  placed = Array(9).fill(null);
  result = null;
  screen = "play";
  turn = firstThisRound; // alternate who opens; in 1 player, the AI when it's its mark
  firstThisRound = other(firstThisRound);
  if (inFlashMode()) {
    if (flashStartRound < 0) flashStartRound = demoRounds;
    const myRound = roundId;
    cpuTimer = window.setTimeout(() => { if (roundId === myRound) playOutInstantly(); }, flashMs());
    return;
  }
  if (isCpuTurn()) scheduleCpu();
}

/** Flash mode: play the whole game in one go and show only the result. */
function playOutInstantly(): void {
  while (screen === "play") place(chooseMove(grid, turn, aiLevels[turn].level), true);
}

function startGame(m: Mode): void {
  mode = m;
  score = { X: 0, O: 0, tie: 0 };
  vs = { you: 0, ai: 0 };
  difficulty = freshAdaptive(0); // every session starts at level 1
  firstThisRound = "X";
  human = Math.random() < 0.5 ? "X" : "O"; // 1 player: kept for the whole session
  demoRounds = 0;
  flashStartRound = -1;
  aiLevels = { X: fresh(), O: fresh() };
  demoFinished = false;
  gameTypeStart = performance.now() + 80;
  slotState.clear();
  newRound();
}

function place(i: number, instant = false): void {
  if (screen !== "play" || grid[i] !== null) return;
  const now = performance.now();
  grid[i] = turn;
  // Instant (flash-mode) marks skip the placement flash and sound.
  placed[i] = { mark: turn, at: instant ? -Infinity : now };
  if (!instant) turn === "X" ? sound.placeX() : sound.placeO();

  const w = winner(grid);
  if (w || isFull(grid)) {
    screen = "over";
    result = { mark: w?.mark ?? null, line: w?.line ?? null, at: now };
    if (w) score[w.mark]++; else score.tie++;
    if (mode.players === 1 && w) { if (w.mark === human) vs.you++; else vs.ai++; }
    if (mode.players === 1) {
      const before = difficulty.level;
      difficulty = adapt(difficulty, vs.you - vs.ai);
      // A level change starts a fresh scoreboard (and a fresh count toward the
      // next change). Not in 0-player games.
      if (difficulty.level !== before) {
        vs = { you: 0, ai: 0 };
        score = { X: 0, O: 0, tie: 0 };
        difficulty = { ...difficulty, base: 0 };
      }
    }
    setTimeout(() => {
      if (w) sound.win(); else sound.tie();
    }, 350 * tempo());
    if (mode.players === 0) {
      // Each AI adapts to how far the other is ahead of it.
      aiLevels = {
        X: adapt(aiLevels.X, score.O - score.X, { canLower: false }),
        O: adapt(aiLevels.O, score.X - score.O, { canLower: false }),
      };
      if (score.tie >= DEMO_TIE_LIMIT) { demoFinished = true; return; }
      roundTimer = window.setTimeout(newRound, flashStartRound >= 0 ? flashMs() : demoPauseMs());
      demoRounds++;
    }
    return;
  }
  if (mode.players === 1 && turn !== human) humanLockedUntil = now + AFTER_AI_LOCK_MS;
  turn = other(turn);
  if (isCpuTurn()) scheduleCpu();
}

function scheduleCpu(): void {
  clearTimeout(cpuTimer); // never more than one pending AI move
  const myRound = roundId, myMark = turn;
  cpuTimer = window.setTimeout(() => {
    // Only move if nothing changed since scheduling: same round, still the
    // AI's turn, and still the mark it was scheduled for.
    if (roundId !== myRound || screen !== "play" || turn !== myMark || !isCpuTurn()) return;
    if (inFlashMode()) return;
    place(chooseMove(grid, turn, mode.players === 0 ? aiLevels[turn].level : difficulty.level));
  }, mode.players === 0 ? demoMoveMs() : 650 + Math.random() * 350);
}

// -------------------------------------------------------------------- layout

interface Rect { x: number; y: number; w: number; h: number }
const inside = (r: Rect, x: number, y: number) => x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h;

function layout() {
  const m = Math.min(W, H) * 0.035;
  const frame: Rect = { x: m, y: m, w: W - 2 * m, h: H - 2 * m };
  const text = Math.max(18, Math.min(frame.h * 0.065, frame.w * (frame.w < frame.h ? 0.07 : 0.05)));
  const portrait = frame.w < frame.h;
  // Menu text uses `cap`; the play screen uses half that size.
  const cap = text * 0.62;
  const playCap = Math.max(9, cap * 0.5); // half size, but still legible on phones
  // Back-to-menu "<" in the top-left corner; its tap area is at least 44px square.
  const backSize = Math.max(44, playCap * 4);
  const menuBtn: Rect = { x: frame.x + text * 0.15, y: frame.y + text * 0.15, w: backSize, h: backSize };
  // Status sits level with the "<" (or just under it on narrow screens);
  // hint and score lines sit along the bottom.
  const statusY = portrait ? menuBtn.y + backSize + playCap * 1.2 : menuBtn.y + backSize / 2;
  const scoreY = frame.y + frame.h - playCap * 2.2, hintY = scoreY - playCap * 2.6;
  const topBand = statusY - frame.y + playCap * 2, bottomBand = frame.y + frame.h - hintY + playCap * 2;
  const size = Math.min(frame.h - topBand - bottomBand, frame.w * 0.86);
  const gridR: Rect = { x: W / 2 - size / 2, y: frame.y + topBand + (frame.h - topBand - bottomBand - size) / 2, w: size, h: size };
  const cell = size / 3;

  const menuItems: { label: string; mode: Mode }[] = [
    { label: "1 PLAYER", mode: { players: 1 } },
    { label: "2 PLAYERS", mode: { players: 2 } },
    { label: "0 PLAYERS", mode: { players: 0 } },
  ];
  // Buttons fill the lower part of the frame; shrink to fit short screens
  // (e.g. a phone in landscape) but never below a comfortable touch height.
  // Menu: a left-aligned list of text lines, terminal style, no outlines.
  // Each line's invisible tap area spans the row and is at least 44px tall.
  const menuX = frame.x + Math.max(text * 0.8, frame.w * 0.07);
  const titleY = frame.y + frame.h * 0.12;
  const n = menuItems.length;
  const rowGuess = Math.max(44, cap * 2.8);
  // Without the X O X row, the list starts right under the title, one blank line down.
  const top = SHOW_MENU_DEMO ? frame.y + frame.h * 0.36 : titleY + rowGuess * 0.75;
  const avail = frame.y + frame.h * 0.96 - top;
  const rowH = Math.max(44, Math.min(cap * 2.8, avail / n));
  const buttons: { rect: Rect; label: string; mode: Mode }[] = menuItems.map((b, k) => ({
    ...b,
    rect: { x: frame.x, y: top + k * rowH, w: frame.w, h: rowH } as Rect,
  }));

  return { frame, text, cap, playCap, statusY, hintY, scoreY, grid: gridR, cell, menuBtn, buttons, menuX, titleY };
}

// ------------------------------------------------------------------- drawing

function glow(width: number, color = INK): void {
  g.strokeStyle = color;
  g.fillStyle = color;
  g.lineWidth = width;
  g.shadowColor = GLOW;
  g.shadowBlur = Math.max(8, width * 2);
  g.lineCap = "butt";
  g.lineJoin = "miter";
}

/** Stroke the current path twice: a wide soft bloom, then a tighter glow on top. */
function strokeGlow(): void {
  const b = g.shadowBlur;
  g.shadowBlur = b * 2.2;
  g.stroke();
  g.shadowBlur = b;
  g.stroke();
}

function text(s: string, x: number, y: number, cap: number, align: CanvasTextAlign = "center", color = BLUE, flash = 0): void {
  const w = textWidth(s, cap);
  const left = align === "center" ? x - w / 2 : align === "right" ? x - w : x;
  g.strokeStyle = color;
  g.lineWidth = Math.max(1.2, cap * 0.095);
  g.lineCap = "round";
  g.lineJoin = "round";
  g.shadowColor = GLOW;
  g.shadowBlur = cap * 0.45;
  g.beginPath();
  addText(g, s, left, y, cap);
  strokeGlow();
  if (flash > 0.01) {
    // Freshly typed: an extra-bright pass that fades out as `flash` drops to 0.
    g.save();
    g.globalCompositeOperation = "lighter";
    g.globalAlpha *= flash;
    g.strokeStyle = "#ffffff";
    g.shadowColor = "rgba(170, 195, 255, 1)";
    g.shadowBlur = cap * 1.1;
    g.stroke();
    g.restore();
  }
  g.lineCap = "butt";
  g.lineJoin = "miter";
}

// ------------------------------------------------------- terminal stream-in

const STREAM_LINE_MS = 37;   // a new line appears every 37 ms
const STREAM_FLASH_MS = 110; // how fast a new line fades to its normal glow
let typeStart = performance.now() + 200; // menu lines start streaming at this time

// "0 PLAYERS" is hidden until someone holds a finger where it would be for
// 3 seconds. It then streams in and works until they go back to the menu.
const UNLOCK_HOLD_MS = 3000;
let zeroUnlockedAt: number | null = null; // time it appeared; null = hidden
let unlockHold: { id: number; timer: number; at: number } | null = null;
// While held, the hidden line gives two hints before it unlocks: a very faint
// flicker at 1 s and a slightly stronger one at 2 s. (It's only usable once
// it has been held the full 3 s and stays on.)
const UNLOCK_HINTS = [{ at: 1000, peak: 0.12 }, { at: 2000, peak: 0.3 }];
const UNLOCK_HINT_FADE_MS = 160;

// Game screen: each piece of text is a "slot". On entering the game the slots
// stream in top to bottom like the menu; afterwards, whenever a slot's text
// changes (score, status...), it reappears with the same bright flash.
const GAME_SLOTS = ["back", "status", "left", "middle", "right", "hint"] as const;
type Slot = (typeof GAME_SLOTS)[number];
let gameTypeStart = 0;
const slotState = new Map<Slot, { s: string; at: number }>();

function slotText(slot: Slot, s: string, x: number, y: number, cap: number, align: CanvasTextAlign, color: string, now: number): void {
  let st = slotState.get(slot);
  if (!st || st.s !== s) {
    const entry = gameTypeStart + GAME_SLOTS.indexOf(slot) * STREAM_LINE_MS;
    st = { s, at: Math.max(now, entry) };
    slotState.set(slot, st);
  }
  if (now < st.at) return;
  text(s, x, y, cap, align, color, Math.exp(-(now - st.at) / STREAM_FLASH_MS));
}

/**
 * Draw `lines` left-aligned, revealing one whole line at a time from
 * `typeStart`; each line flashes bright as it appears, then settles.
 */
function typeLines(lines: { s: string; x: number; y: number; at?: number }[], cap: number, now: number): void {
  lines.forEach(({ s, x, y, at }, i) => {
    const t = at ?? typeStart + i * STREAM_LINE_MS;
    if (now >= t) text(s, x, y, cap, "left", BLUE, Math.exp(-(now - t) / STREAM_FLASH_MS));
  });
}

const FLASH_MS = 190; // how fast a new mark's extra glow fades back to normal

/** Stroke thickness of X and O marks (and the victory line). */
const markWidth = (cell: number) => cell * 0.115;

function markPath(mark: Mark, cx: number, cy: number, r: number, begin = true): void {
  if (begin) g.beginPath();
  if (mark === "X") {
    // Both bars in ONE path, stroked once, so the X renders as a single solid
    // shape with one glow (no seam or double-bright spot where they cross).
    g.moveTo(cx - r, cy - r); g.lineTo(cx + r, cy + r);
    g.moveTo(cx + r, cy - r); g.lineTo(cx - r, cy + r);
  } else {
    g.moveTo(cx + r * 1.02, cy);
    g.arc(cx, cy, r * 1.02, 0, Math.PI * 2);
  }
}

/** Marks appear instantly; for a moment after placement they glow extra bright. */
function drawMark(mark: Mark, cx: number, cy: number, cell: number, age: number): void {
  if (age < 0) return;
  const r = cell * 0.31;
  const w = markWidth(cell);
  glow(w, BLUE);
  markPath(mark, cx, cy, r);
  strokeGlow();

  const flash = Number.isFinite(age) ? Math.exp(-age / FLASH_MS) : 0; // 1 -> 0
  if (flash > 0.01) {
    g.save();
    g.globalCompositeOperation = "lighter";
    g.globalAlpha *= flash;
    g.strokeStyle = "#ffffff";
    g.shadowColor = "rgba(170, 195, 255, 1)";
    g.shadowBlur = w * 7;
    g.stroke();
    g.shadowBlur = w * 3;
    g.stroke();
    g.restore();
  }
}

/** Line width shared by the screen outline and the board grid. */
const outlineWidth = (L: { text: number }) => Math.max(3, L.text * 0.16);

function cellCenter(L: ReturnType<typeof layout>, i: number): [number, number] {
  return [L.grid.x + (i % 3 + 0.5) * L.cell, L.grid.y + (Math.floor(i / 3) + 0.5) * L.cell];
}

function drawMenu(L: ReturnType<typeof layout>, now: number): void {
  const t = L.text;
  typeLines([
    { s: "TIC-TAC-TOE", x: L.menuX, y: L.titleY },
    ...L.buttons
      .filter((b) => b.mode.players !== 0 || zeroUnlockedAt !== null)
      .map((b) => ({
        s: b.label, x: L.menuX, y: b.rect.y + b.rect.h / 2,
        // the unlocked line streams in when it's revealed (or with the rest)
        at: b.mode.players === 0 ? Math.max(zeroUnlockedAt!, typeStart + 3 * STREAM_LINE_MS) : undefined,
      })),
  ], L.cap, now);
  // Hold-to-unlock hints for the hidden "0 PLAYERS" line.
  if (unlockHold && zeroUnlockedAt === null) {
    const held = now - unlockHold.at;
    const zero = L.buttons.find((b) => b.mode.players === 0)!;
    for (const h of UNLOCK_HINTS) {
      const age = held - h.at;
      if (age < 0 || age > UNLOCK_HINT_FADE_MS * 5) continue;
      g.globalAlpha = h.peak * Math.exp(-age / UNLOCK_HINT_FADE_MS);
      text(zero.label, L.menuX, zero.rect.y + zero.rect.h / 2, L.cap, "left", BLUE);
      g.globalAlpha = 1;
    }
  }
  // Little demo row under the title: X O X, popping in one after another.
  const s = Math.min(t * 1.6, L.frame.h * 0.1);
  const cycle = (now % 4000);
  if (SHOW_MENU_DEMO) (["X", "O", "X"] as Mark[]).forEach((mk, k) =>
    drawMark(mk, L.menuX + s * 0.31 + k * s * 1.25, L.frame.y + L.frame.h * 0.235, s, cycle - k * 500));

}

function statusLine(): string {
  if (demoFinished) return `${DEMO_TIE_LIMIT} TIES`;
  if (screen === "over" && result) {
    if (!result.mark) return "TIE GAME";
    if (mode.players === 1) return result.mark === human ? "YOU WIN!" : "AI WINS";
    return `${result.mark} WINS!`;
  }
  if (mode.players === 0) return `X LEVEL ${aiLevels.X.level + 1} VS O LEVEL ${aiLevels.O.level + 1}`;
  if (mode.players === 1) return isCpuTurn() ? "THINKING" : `YOUR TURN: ${human}`;
  return `${turn}'S TURN`;
}

function drawGame(L: ReturnType<typeof layout>, now: number): void {
  const { grid: R, cell } = L;

  // Grid: two vertical, two horizontal bars, inset from the ends like the classic look.
  const gridW = outlineWidth(L) * 2.25; // heavier than the screen border
  glow(gridW, BLUE);
  const inset = cell * 0.04;
  // All four bars go into ONE path stroked once, so the crossings render as a
  // single shape with one glow instead of overlapping, doubled-up halos.
  g.beginPath();
  for (const k of [1, 2]) {
    g.moveTo(R.x + k * cell, R.y + inset); g.lineTo(R.x + k * cell, R.y + R.h - inset);
    g.moveTo(R.x + inset, R.y + k * cell); g.lineTo(R.x + R.w - inset, R.y + k * cell);
  }
  strokeGlow();

  // The instant a game is won, the three winning marks go fully bright, then
  // blink smoothly 3 times (bright -> dim -> bright) and hold bright.
  const pulsing = !!result?.line;
  const BLINK_PERIOD = 2 * Math.PI * 160 * tempo(), BLINKS = 3;
  const pulseT = pulsing ? now - result!.at : 0;
  const blinkLevel = !pulsing ? 0
    : pulseT >= BLINKS * BLINK_PERIOD ? 1
    : 0.5 + 0.5 * Math.cos((pulseT / BLINK_PERIOD) * 2 * Math.PI); // starts at 1 (bright)

  placed.forEach((p, i) => {
    if (!p) return;
    const [cx, cy] = cellCenter(L, i);
    drawMark(p.mark, cx, cy, cell, pulsing && result!.line!.includes(i) ? Infinity : now - p.at);
  });

  if (result?.line) {
    // The win line appears all at once: mark thickness, BLUE, opaque.
    const [a, , c] = result.line;
    const [x1, y1] = cellCenter(L, a), [x2, y2] = cellCenter(L, c);
    const ext = 0.42; // extend past the outer cell centers
    const dx = (x2 - x1) * ext / 2, dy = (y2 - y1) * ext / 2;
    if (SHOW_WIN_LINE) {
      glow(markWidth(cell), BLUE);
      g.beginPath();
      g.moveTo(x1 - dx, y1 - dy);
      g.lineTo(x2 + dx, y2 + dy);
      strokeGlow();
    }

    // Blink: a bright pass over the three marks AND the line as one path, so
    // they pulse as a single shape with no doubled-up spots where they cross.
    if (blinkLevel > 0.01) {
      g.save();
      g.globalCompositeOperation = "lighter";
      g.globalAlpha = 0.55 * blinkLevel;
      g.strokeStyle = "#ffffff";
      g.shadowColor = "rgba(170, 195, 255, 1)";
      g.shadowBlur = markWidth(cell) * 4;
      g.beginPath();
      for (const i of result.line) {
        const [cx, cy] = cellCenter(L, i);
        markPath(placed[i]!.mark, cx, cy, cell * 0.31, false);
      }
      if (SHOW_WIN_LINE) {
        g.moveTo(x1 - dx, y1 - dy);
        g.lineTo(x2 + dx, y2 + dy);
      }
      g.stroke();
      g.restore();
    }
  }

  // Status across the top, score along the bottom.
  const blink = screen === "play" && mode.players === 1 && isCpuTurn() && Math.floor(now / 400) % 2 === 0;
  // In a fast 0-player run the top line would just flicker, so hide it
  // (it comes back for the final "100 TIES").
  const hideStatus = mode.players === 0 && !demoFinished && demoMoveMs() < DEMO_HIDE_STATUS_MS;
  if (!hideStatus) slotText("status", statusLine(), W / 2, L.statusY, L.playCap, "center", blink ? DIM : BLUE, now);
  const by = L.scoreY;
  const [left, right] = mode.players === 1
    ? [`YOU ${vs.you}`, `AI ${vs.ai}`]
    : [`X ${score.X}`, `O ${score.O}`];
  slotText("left", left, L.frame.x + L.playCap * 2.5, by, L.playCap, "left", BLUE, now);
  // Vs the computer, show the adaptive level (1-based) instead of ties.
  const middle = mode.players === 1 ? `LEVEL ${difficulty.level + 1}` : `TIES ${score.tie}`;
  slotText("middle", middle, W / 2, by, L.playCap, "center", DIM, now);
  slotText("right", right, L.frame.x + L.frame.w - L.playCap * 2.5, by, L.playCap, "right", BLUE, now);

  const showHint = Math.floor(now / 600) % 2 === 0;
  if (mode.players === 0) {
    if (showHint) slotText("hint", demoFinished ? "TAP FOR MENU" : "TAP TO STOP", W / 2, L.hintY, L.playCap, "center", DIM, now);
  } else if (screen === "over" && result && now - result.at > 1300 && showHint) {
    slotText("hint", "TAP TO PLAY AGAIN", W / 2, L.hintY, L.playCap, "center", DIM, now);
  }
  slotText("back", "<", L.menuBtn.x + L.menuBtn.w / 2, L.menuBtn.y + L.menuBtn.h / 2, L.playCap, "center", BLUE, now);
}

function frame(now: number): void {
  const L = layout();
  g.setTransform(canvas.width / W, 0, 0, canvas.height / H, 0, 0);
  g.clearRect(0, 0, W, H);
  g.fillStyle = BG;
  g.fillRect(0, 0, W, H);

  // Screen border on every screen: solid white, no glow. Triple-tap it to
  // hide/show (remembered between visits).
  if (showBorder) {
    g.shadowBlur = 0;
    g.shadowColor = "transparent";
    g.strokeStyle = "#ffffff";
    g.lineWidth = outlineWidth(L);
    g.lineJoin = "miter";
    g.strokeRect(L.frame.x, L.frame.y, L.frame.w, L.frame.h);
  }

  if (screen === "menu") drawMenu(L, now);
  else drawGame(L, now);
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);

// --------------------------------------------------------------------- input

// The "<" back button only fires on a quick, clean tap: the press must start
// on it, never slide off it, and lift within BACK_TAP_MS. Everything else
// reacts immediately on press.
const BACK_TAP_MS = 350;
let backPress: { id: number; at: number } | null = null;

// Triple-tapping the border (or where it would be) on the home screen toggles
// it on/off for both screens.
const BORDER_KEY = "tictactoe.border";
// Off by default; on only once someone has triple-tapped it on.
let showBorder = (() => { try { return localStorage.getItem(BORDER_KEY) === "on"; } catch { return false; } })();
const TRIPLE_TAP_MS = 450; // max gap between taps in the triple
let borderTaps: number[] = [];

/** Is (x, y) on the border line, with a finger-sized margin either side? */
function onBorder(L: ReturnType<typeof layout>, x: number, y: number): boolean {
  const pad = Math.max(22, outlineWidth(L) * 4);
  const f = L.frame;
  const nearX = Math.abs(x - f.x) <= pad || Math.abs(x - (f.x + f.w)) <= pad;
  const nearY = Math.abs(y - f.y) <= pad || Math.abs(y - (f.y + f.h)) <= pad;
  const withinX = x >= f.x - pad && x <= f.x + f.w + pad;
  const withinY = y >= f.y - pad && y <= f.y + f.h + pad;
  return (nearX && withinY) || (nearY && withinX);
}

function borderTap(): void {
  const now = performance.now();
  borderTaps = borderTaps.filter((t) => now - t <= TRIPLE_TAP_MS * 2).concat(now);
  const n = borderTaps.length;
  if (n >= 3 && borderTaps[n - 1] - borderTaps[n - 2] <= TRIPLE_TAP_MS && borderTaps[n - 2] - borderTaps[n - 3] <= TRIPLE_TAP_MS) {
    borderTaps = [];
    showBorder = !showBorder;
    try { localStorage.setItem(BORDER_KEY, showBorder ? "on" : "off"); } catch { /* storage unavailable */ }
  }
}

function pressDown(id: number, x: number, y: number): void {
  sound.unlock();
  const L = layout();
  // On the home screen, taps on the border only count toward the triple-tap
  // toggle. (The setting applies to both screens.)
  if (screen === "menu" && onBorder(L, x, y)) {
    borderTap();
    return;
  }
  const zeroRow = L.buttons.find((b) => b.mode.players === 0)!.rect;
  if (screen === "menu" && zeroUnlockedAt === null && inside(zeroRow, x, y)) {
    cancelUnlockHold();
    unlockHold = {
      id,
      at: performance.now(),
      timer: window.setTimeout(() => {
        unlockHold = null;
        if (screen === "menu") { zeroUnlockedAt = performance.now(); sound.newMatch(); }
      }, UNLOCK_HOLD_MS),
    };
    return;
  }
  if (screen !== "menu" && inside(L.menuBtn, x, y)) {
    backPress = { id, at: performance.now() };
    return;
  }
  tap(x, y);
}

function cancelUnlockHold(): void {
  if (unlockHold) clearTimeout(unlockHold.timer);
  unlockHold = null;
}

function pressMove(id: number, x: number, y: number): void {
  if (unlockHold?.id === id && !inside(layout().buttons.find((b) => b.mode.players === 0)!.rect, x, y)) cancelUnlockHold();
  if (backPress?.id === id && !inside(layout().menuBtn, x, y)) backPress = null; // slid off: cancel
}

function pressUp(id: number, x: number, y: number): void {
  if (unlockHold?.id === id) cancelUnlockHold(); // let go too soon
  if (backPress?.id !== id) return;
  const quick = performance.now() - backPress.at <= BACK_TAP_MS;
  backPress = null;
  if (quick && screen !== "menu" && inside(layout().menuBtn, x, y)) { sound.click(); toMenu(); }
}

function tap(x: number, y: number): void {
  const L = layout();
  if (screen === "menu") {
    const b = L.buttons.find((b) => inside(b.rect, x, y) && (b.mode.players !== 0 || zeroUnlockedAt !== null));
    if (b) { sound.click(); startGame(b.mode); }
    return;
  }
  // 0 players: the computers play each other until anything is tapped.
  if (mode.players === 0) { sound.click(); toMenu(); return; }
  if (screen === "over") {
    // Only a tap outside the board starts the next match, so a stray tap on
    // the board (e.g. one more try at a square) doesn't skip the result.
    if (result && performance.now() - result.at > 900 && !inside(L.grid, x, y)) newRound();
    return;
  }
  if (!humanCanMove() || !inside(L.grid, x, y)) return;
  const col = Math.min(2, Math.floor((x - L.grid.x) / L.cell));
  const row = Math.min(2, Math.floor((y - L.grid.y) / L.cell));
  place(row * 3 + col);
}

if (Board.isOnDevice) {
  // The SDK sends a full snapshot of contacts every frame. Diff against the
  // last frame: a new finger id is a press, a known one is a move, and an id
  // that disappears (or reports Ended/Canceled) is a lift.
  const last = new Map<number, { x: number; y: number }>();
  Board.input.subscribe((contacts: ReadonlyArray<BoardContact>) => {
    const current = new Map<number, { x: number; y: number }>();
    for (const c of contacts) {
      if (c.glyphId !== 0) continue; // fingers only
      const ended = c.phase === BoardContactPhase.Ended || c.phase === BoardContactPhase.Canceled;
      if (!last.has(c.contactId)) { if (!ended) pressDown(c.contactId, c.x, c.y); }
      else pressMove(c.contactId, c.x, c.y);
      if (ended) pressUp(c.contactId, c.x, c.y);
      else current.set(c.contactId, { x: c.x, y: c.y });
    }
    for (const [id, p] of last) if (!current.has(id) && !contacts.some((c) => c.contactId === id)) pressUp(id, p.x, p.y);
    last.clear();
    current.forEach((p, id) => last.set(id, p));
  });

  Board.pause.setContext({
    gameName: "Tic-Tac-Toe",
    offerSaveOption: false,
    customButtons: [{ id: "menu", title: "Main Menu", icon: "circulararrow" }],
  });
  Board.pause.onResult((r) => {
    if (r.action === "quit" || r.action === "save_and_quit") Board.application.quit();
    else if (r.action === "custom_button" && r.customButtonId === "menu") toMenu();
  });
} else {
  canvas.addEventListener("pointerdown", (e) => {
    if (!e.isPrimary) return; // ignore extra fingers in a multi-touch
    e.preventDefault();
    pressDown(e.pointerId, e.clientX, e.clientY);
  });
  canvas.addEventListener("pointermove", (e) => pressMove(e.pointerId, e.clientX, e.clientY));
  canvas.addEventListener("pointerup", (e) => pressUp(e.pointerId, e.clientX, e.clientY));
  canvas.addEventListener("pointercancel", () => { backPress = null; cancelUnlockHold(); });
  // iOS Safari only lets audio start from touchend/click, not touchstart.
  for (const ev of ["pointerup", "touchend", "click"]) window.addEventListener(ev, () => sound.unlock(), { passive: true });
  // Block long-press callouts, double-tap zoom and pinch on touch screens.
  canvas.addEventListener("contextmenu", (e) => e.preventDefault());
  document.addEventListener("gesturestart", (e) => e.preventDefault());
}

// Handy for automated testing in a browser.
(window as unknown as { ttt: unknown }).ttt = {
  get state() { return { screen, mode, grid: grid.slice(), turn, human, vs: { ...vs }, score: { ...score }, result }; },
  get layout() { return layout(); },
  get difficulty() { return { ...difficulty }; },
  get showBorder() { return showBorder; },
  get zeroUnlocked() { return zeroUnlockedAt !== null; },
  get demo() { return { flashMode: inFlashMode(), flashMs: flashMs(), rounds: demoRounds, finished: demoFinished, levels: { X: aiLevels.X.level, O: aiLevels.O.level }, moveMs: demoMoveMs(), volume: demoVolume() }; },
};
