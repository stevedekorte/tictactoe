// Pure tic-tac-toe rules and computer players. No DOM, no Board SDK, so it can
// be unit tested in plain Node.

export type Mark = "X" | "O";
export type Cell = Mark | null;
export type Grid = readonly Cell[];

export const LINES: readonly (readonly [number, number, number])[] = [
  [0, 1, 2], [3, 4, 5], [6, 7, 8], // rows
  [0, 3, 6], [1, 4, 7], [2, 5, 8], // columns
  [0, 4, 8], [2, 4, 6],            // diagonals
];

export const other = (m: Mark): Mark => (m === "X" ? "O" : "X");

export function emptyGrid(): Cell[] {
  return Array<Cell>(9).fill(null);
}

export function emptyCells(g: Grid): number[] {
  const out: number[] = [];
  g.forEach((c, i) => c === null && out.push(i));
  return out;
}

export function winner(g: Grid): { mark: Mark; line: readonly number[] } | null {
  for (const line of LINES) {
    const [a, b, c] = line;
    const m = g[a];
    if (m && m === g[b] && m === g[c]) return { mark: m, line };
  }
  return null;
}

export const isFull = (g: Grid): boolean => g.every((c) => c !== null);

/** A move that completes three-in-a-row for `m`, or -1. */
function finishingMove(g: Grid, m: Mark): number {
  for (const i of emptyCells(g)) {
    const t = g.slice();
    t[i] = m;
    if (winner(t)?.mark === m) return i;
  }
  return -1;
}

/** Score from `me`'s point of view: +10 win, -10 loss, 0 tie (depth-adjusted). */
const memo = new Map<string, number>();
function minimax(g: Cell[], turn: Mark, me: Mark, depth: number): number {
  // Depth is just the number of filled cells, so the board + turn + me is a full key.
  const key = g.map((c) => c ?? ".").join("") + turn + me;
  const hit = memo.get(key);
  if (hit !== undefined) return hit;
  const v = minimaxUncached(g, turn, me, depth);
  memo.set(key, v);
  return v;
}
function minimaxUncached(g: Cell[], turn: Mark, me: Mark, depth: number): number {
  const w = winner(g);
  if (w) return w.mark === me ? 10 - depth : depth - 10;
  if (isFull(g)) return 0;
  let best = turn === me ? -Infinity : Infinity;
  for (const i of emptyCells(g)) {
    g[i] = turn;
    const s = minimax(g, other(turn), me, depth + 1);
    g[i] = null;
    best = turn === me ? Math.max(best, s) : Math.min(best, s);
  }
  return best;
}

function perfectMove(g: Grid, me: Mark, rand: () => number): number {
  const work = g.slice();
  let bestScore = -Infinity;
  let best: number[] = [];
  for (const i of emptyCells(g)) {
    work[i] = me;
    const s = minimax(work, other(me), me, 1);
    work[i] = null;
    if (s > bestScore) { bestScore = s; best = [i]; }
    else if (s === bestScore) best.push(i);
  }
  return best[Math.floor(rand() * best.length)];
}

// ---------------------------------------------------------------- difficulty

/** Level 0 is pure random placement; MAX_LEVEL never loses. */
export const MAX_LEVEL = 7;

const CENTER = 4, CORNERS = [0, 2, 6, 8];

/**
 * Pick a move for `me` at a difficulty level (0..MAX_LEVEL). Each level adds a
 * bit more sense than the last:
 *   0  random
 *   1  takes a winning move half the time
 *   2  always takes a win; blocks 30% of the time
 *   3  always takes a win; blocks 60% of the time
 *   4  always wins/blocks when it can; otherwise random
 *   5  wins/blocks, and prefers the center, then corners
 *   6  plays perfectly 60% of the time, otherwise like level 5
 *   7  perfect play (minimax); can't be beaten
 */
export function chooseMove(g: Grid, me: Mark, level: number, rand: () => number = Math.random): number {
  const open = emptyCells(g);
  if (open.length === 0) return -1;
  const pickRandom = (from: number[]) => from[Math.floor(rand() * from.length)];
  const lv = Math.max(0, Math.min(MAX_LEVEL, Math.round(level)));

  if (lv >= 7 || (lv === 6 && rand() < 0.6)) return perfectMove(g, me, rand);
  if (lv === 0) return pickRandom(open);

  const win = finishingMove(g, me);
  const block = finishingMove(g, other(me));
  const winChance = lv === 1 ? 0.5 : 1;
  const blockChance = [0, 0, 0.3, 0.6][lv] ?? 1;
  if (win >= 0 && rand() < winChance) return win;
  if (block >= 0 && rand() < blockChance) return block;

  if (lv >= 5) {
    if (g[CENTER] === null) return CENTER;
    const corners = CORNERS.filter((i) => g[i] === null);
    if (corners.length) return pickRandom(corners);
  }
  return pickRandom(open);
}

// ------------------------------------------------------ adaptive difficulty

export interface Adaptive {
  level: number;
  /** The win lead (wins - losses) at the last level change. */
  base: number;
}

export const RAISE_AT_LEAD = 3; // 3 more wins than losses since the last change -> level up
export const LOWER_AT_LEAD = 3; // 3 more losses than wins since the last change -> level down

export const freshAdaptive = (level = 0): Adaptive => ({ level, base: 0 });

/**
 * Update difficulty after a finished game. `lead` = player wins - computer
 * wins so far; ties don't move it. The level changes by one step only once
 * the lead has moved 3 from where it stood at the last level change, then
 * that new lead becomes the starting point for the next change.
 */
export function adapt(a: Adaptive, lead: number, opts: { canLower?: boolean } = {}): Adaptive {
  const canLower = opts.canLower ?? true;
  const moved = lead - a.base;
  if (moved >= RAISE_AT_LEAD) return { level: Math.min(MAX_LEVEL, a.level + 1), base: lead };
  if (canLower && moved <= -LOWER_AT_LEAD) return { level: Math.max(0, a.level - 1), base: lead };
  return a;
}

// ------------------------------------------------- 0-player (AI vs AI) levels

export interface DemoLevels {
  level: Record<Mark, number>;
  /** Games each AI has lost since its last level-up. */
  losses: Record<Mark, number>;
  /** Ties in a row. */
  ties: number;
}

export const DEMO_RAISE_AFTER = 3;

export const freshDemoLevels = (): DemoLevels => ({ level: { X: 0, O: 0 }, losses: { X: 0, O: 0 }, ties: 0 });

/**
 * After an AI-vs-AI game (`won` = winning mark, or null for a tie): an AI
 * goes up a level after losing 3 games since its last level-up, and both go
 * up after 3 ties in a row. Levels only rise, so the two ratchet up to
 * perfect play. (Counting net wins would stall: two equal AIs trade wins and
 * the gap random-walks, and from level 5 up nearly every game is a tie.)
 */
export function adaptDemo(d: DemoLevels, won: Mark | null): DemoLevels {
  const level = { ...d.level }, losses = { ...d.losses };
  let ties = d.ties;
  const raise = (m: Mark) => { level[m] = Math.min(MAX_LEVEL, level[m] + 1); losses[m] = 0; };
  if (won) {
    ties = 0;
    const loser = other(won);
    if (++losses[loser] >= DEMO_RAISE_AFTER) raise(loser);
  } else if (++ties >= DEMO_RAISE_AFTER) {
    ties = 0;
    raise("X"); raise("O");
  }
  return { level, losses, ties };
}
