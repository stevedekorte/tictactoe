import { test } from "node:test";
import assert from "node:assert/strict";
import { adapt, adaptDemo, freshAdaptive, freshDemoLevels, chooseMove, emptyGrid, isFull, MAX_LEVEL, winner, type Adaptive, type Cell, type Mark } from "../src/game.ts";

const parse = (s: string): Cell[] => [...s].map((c) => (c === "." ? null : (c as Mark)));

test("detects rows, columns, diagonals", () => {
  assert.equal(winner(parse("XXX......"))?.mark, "X");
  assert.deepEqual(winner(parse("O..O..O.."))?.line, [0, 3, 6]);
  assert.equal(winner(parse("..X.X.X.."))?.mark, "X");
  assert.equal(winner(parse("XOXXOOOXX")), null);
  assert.ok(isFull(parse("XOXXOOOXX")));
});

test("top level takes a win and blocks a loss", () => {
  assert.equal(chooseMove(parse("OO.XX...."), "O", MAX_LEVEL), 2);
  assert.equal(chooseMove(parse("XX..O...."), "O", MAX_LEVEL), 2);
});

// Play a full game where `pick` chooses X's moves and the computer plays O.
function play(pick: (g: Cell[]) => number, level: number, rand: () => number): Mark | null {
  const g = emptyGrid();
  let turn: Mark = "X";
  while (!winner(g) && !isFull(g)) {
    g[turn === "X" ? pick(g) : chooseMove(g, "O", level, rand)] = turn;
    turn = turn === "X" ? "O" : "X";
  }
  return winner(g)?.mark ?? null;
}

test("top level never loses, even to every possible opponent line", () => {
  // Exhaustively explore every sequence of X moves against hard O.
  const explore = (g: Cell[]): void => {
    for (let i = 0; i < 9; i++) {
      if (g[i]) continue;
      const t = g.slice();
      t[i] = "X";
      if (winner(t)) assert.fail(`X beat the top level: ${t.map((c) => c ?? ".").join("")}`);
      if (isFull(t)) continue;
      t[chooseMove(t, "O", MAX_LEVEL, () => 0)] = "O";
      if (!winner(t) && !isFull(t)) explore(t);
    }
  };
  explore(emptyGrid());
});

test("each level is at least as tough as the one below it", () => {
  let seed = 42;
  const rand = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
  const randomKid = (g: Cell[]) => {
    const open = g.flatMap((c, i) => (c ? [] : [i]));
    return open[Math.floor(rand() * open.length)];
  };
  const kidWinRate: number[] = [];
  for (let lv = 0; lv <= MAX_LEVEL; lv++) {
    let xWins = 0;
    for (let n = 0; n < 3000; n++) if (play(randomKid, lv, rand) === "X") xWins++;
    kidWinRate.push(xWins / 3000);
  }
  console.log("random-kid win rate by level:", kidWinRate.map((r) => r.toFixed(2)).join(" "));
  assert.ok(kidWinRate[0] > 0.5, "level 0 should be easy to beat");
  assert.equal(kidWinRate[MAX_LEVEL], 0);
  for (let lv = 1; lv <= MAX_LEVEL; lv++) assert.ok(kidWinRate[lv] <= kidWinRate[lv - 1] + 0.02, `level ${lv} easier than ${lv - 1}`);
});

test("level 0 is pure random placement", () => {
  // With the computer one move from winning and a forced block, level 0
  // still picks uniformly among the open cells.
  const g = parse("OO.XX....");
  const counts = new Map<number, number>();
  for (let n = 0; n < 4000; n++) { const m = chooseMove(g, "O", 0); counts.set(m, (counts.get(m) ?? 0) + 1); }
  assert.equal(counts.size, 5);
  for (const c of counts.values()) assert.ok(c > 600 && c < 1000);
});

const run = (start: Adaptive, leads: number[], opts?: { canLower?: boolean }) => {
  let a = start;
  return leads.map((lead) => (a = adapt(a, lead, opts)).level);
};

test("adaptive: up one level per 3-win swing since the last change", () => {
  // player lead after each game; ties repeat the previous lead
  const leads = [1, 2, 2, 3, 3, 3, 4, 5, 5, 6];
  assert.deepEqual(run(freshAdaptive(0), leads), [0, 0, 0, 1, 1, 1, 1, 1, 1, 2]);
});

test("adaptive: ties never change the level", () => {
  assert.deepEqual(run(freshAdaptive(2), [0, 0, 0, 0, 0, 0]), [2, 2, 2, 2, 2, 2]);
  // even while ahead
  assert.deepEqual(run(freshAdaptive(0), [1, 2, 2, 2, 2, 2]), [0, 0, 0, 0, 0, 0]);
});

test("adaptive: down one level per 3-loss swing since the last change", () => {
  const leads = [-1, -2, -3, -3, -4, -5, -6];
  assert.deepEqual(run(freshAdaptive(5), leads), [5, 5, 4, 4, 4, 4, 3]);
});

test("adaptive: swings are measured from the last change, both ways", () => {
  // up at +3, then back down needs 3 net losses from +3 (i.e. lead 0)
  const leads = [1, 2, 3, 2, 1, 0];
  assert.deepEqual(run(freshAdaptive(1), leads), [1, 1, 2, 2, 2, 1]);
});

test("adaptive: canLower=false never lowers; level stays within bounds", () => {
  assert.deepEqual(run(freshAdaptive(3), [-3, -6, -9], { canLower: false }), [3, 3, 3]);
  assert.equal(run(freshAdaptive(MAX_LEVEL), [3, 6, 9]).at(-1), MAX_LEVEL);
  assert.equal(run(freshAdaptive(0), [-3, -6, -9]).at(-1), 0);
});

test("0 players: loser levels up after 3 losses, both after 3 ties in a row", () => {
  let d = freshDemoLevels();
  for (const w of ["X", "X", "O", "X"] as const) d = adaptDemo(d, w);
  assert.deepEqual(d.level, { X: 0, O: 1 }); // O lost 3 -> up; X lost only 1
  d = adaptDemo(adaptDemo(adaptDemo(d, null), null), "X"); // tie streak broken
  assert.deepEqual(d.level, { X: 0, O: 1 });
  d = adaptDemo(adaptDemo(adaptDemo(d, null), null), null);
  assert.deepEqual(d.level, { X: 1, O: 2 });
});

test("0 players: a full demo reaches perfect play well before 100 ties", () => {
  let d = freshDemoLevels(), ties = 0, tiesAtMax = 0;
  while (ties < 100) {
    const g = emptyGrid();
    let t: Mark = "X";
    while (!winner(g) && !isFull(g)) { g[chooseMove(g, t, d.level[t])] = t; t = t === "X" ? "O" : "X"; }
    const w = winner(g)?.mark ?? null;
    if (!w) { ties++; if (d.level.X === MAX_LEVEL && d.level.O === MAX_LEVEL) tiesAtMax++; }
    d = adaptDemo(d, w);
  }
  assert.deepEqual(d.level, { X: MAX_LEVEL, O: MAX_LEVEL });
  assert.ok(tiesAtMax >= 80, `only ${tiesAtMax} ties at max level`);
});
