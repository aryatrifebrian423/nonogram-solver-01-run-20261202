// Nonogram solver: line propagation, probing, placement-branching search.
//
// One program answers every instance of a set in one run. Input /input/<id>/puzzle.txt,
// output /output/<id>/solution.txt. Node 22 stdlib only, no dependencies.
//
// Method
//   1. Line solving: for each row/column, a forward/backward DP over the block clues
//      finds every cell every consistent placement agrees on. Lines are re-solved
//      only when a crossing line changed (dirty flags), to a fixed point.
//   2. Probing (shallow nodes only): try each unknown cell both ways; a value that
//      contradicts is ruled out, cells both trials agree on are fixed.
//   3. Search: branch on the line with the fewest consistent placements (enumerated
//      exactly, capped), trying each placement with propagation after it; fall back
//      to branching on a single cell when no line enumerates cheaply.
//   4. Determinism: every budget counts work (line solves), never the wall clock;
//      no clock, randomness, or environment reads. Two runs write identical bytes.
//   5. A puzzle that exhausts its work budget still gets a format-valid answer
//      (its propagated partial grid, unknowns empty), so no instance is left
//      unanswered.
//
// STATUS (measured 2026-12-02): 600,000 on the kit practice set (6/10 solved:
// i001-i006; the four 60-70 puzzles resist exact search — line solving fixes
// almost nothing there and probing finds almost nothing, so the DFS exhausts
// its work budget). Same 600,000 on three self-generated full-scale sets.
// Two runs on the practice set write byte-identical outputs. Slowest run
// 23 s on this VM (60 s budget). Baseline line-guess 1.0.0 scores 200,000.
// NOTE: not yet run through the kit's official grade-local / check (the kit
// content failed an execution-risk check in the build session); verify with:
//   node cli/makefun.mjs grade-local --kit . --bot <repo> --driver process
//   node cli/makefun.mjs check --kit . --repo <repo>

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const UNKNOWN = 0;
const FILLED = 1;
const EMPTY = 2;

interface Puzzle {
  width: number;
  height: number;
  rows: number[][];
  cols: number[][];
}

interface Work {
  work: number; // line solves spent, whole set
  budget: number; // global work cap for the whole set
  puzzleBudget: number; // work cap for the puzzle being solved
  puzzleStart: number; // work at the start of the current puzzle
  out: boolean; // global budget exhausted
  pout: boolean; // current puzzle's budget exhausted
  trials: number; // probe trials spent in the current probe call
}

// ---------------------------------------------------------------- parsing

function parsePuzzle(text: string): Puzzle {
  const lines = text.split('\n');
  const parts = lines[0].trim().split(/\s+/).map(Number);
  const width = parts[0];
  const height = parts[1];
  const clue = (s: string): number[] => {
    const t = (s ?? '').trim();
    if (t === '' || t === '0') return [];
    return t.split(/\s+/).map(Number);
  };
  const rows: number[][] = [];
  const cols: number[][] = [];
  for (let y = 0; y < height; y++) rows.push(clue(lines[1 + y]));
  for (let x = 0; x < width; x++) cols.push(clue(lines[1 + height + x]));
  return { width, height, rows, cols };
}

function lineClueOf(cells: Int8Array, start: number, step: number, n: number): number[] {
  const out: number[] = [];
  let run = 0;
  for (let i = 0; i < n; i++) {
    if (cells[start + i * step] === FILLED) run++;
    else if (run > 0) {
      out.push(run);
      run = 0;
    }
  }
  if (run > 0) out.push(run);
  return out;
}

function sameClue(a: number[], b: number[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

function verify(p: Puzzle, g: Int8Array): boolean {
  const W = p.width;
  for (let y = 0; y < p.height; y++) {
    if (!sameClue(lineClueOf(g, y * W, 1, W), p.rows[y])) return false;
  }
  for (let x = 0; x < W; x++) {
    if (!sameClue(lineClueOf(g, x, W, p.height), p.cols[x])) return false;
  }
  return true;
}

// ------------------------------------------------------- one line, exactly
//
// solveLine(line, clue, out): every placement of the blocks consistent with the
// known cells is weighed; out gets the cells all of them agree on. Returns false
// when no placement fits (contradiction). Scratch buffers are reused module-wide;
// solveLine is never re-entered, so reuse is safe.

const MAXL = 128;
const MAXK = 72;
const fwd = new Uint8Array((MAXK + 1) * (MAXL + 1));
const bwd = new Uint8Array((MAXK + 1) * (MAXL + 1));
const prefE = new Int32Array(MAXL + 1);
const prefF = new Int32Array(MAXL + 1);
const lineBuf = new Int8Array(MAXL);
const lineOut = new Int8Array(MAXL);

function solveLine(line: Int8Array, clue: number[], out: Int8Array): boolean {
  const L = line.length;
  const k = clue.length;
  const W1 = L + 1;
  prefE[0] = 0;
  prefF[0] = 0;
  for (let i = 0; i < L; i++) {
    prefE[i + 1] = prefE[i] + (line[i] === EMPTY ? 1 : 0);
    prefF[i + 1] = prefF[i] + (line[i] === FILLED ? 1 : 0);
  }
  // fwd[j][i]: blocks 0..j-1 fit in [0, i).
  for (let i = 0; i <= L; i++) fwd[i] = prefF[i] === 0 ? 1 : 0;
  for (let j = 1; j <= k; j++) {
    const len = clue[j - 1];
    const base = j * W1;
    const prev = (j - 1) * W1;
    for (let i = 0; i <= L; i++) {
      let ok = 0;
      if (i > 0 && fwd[base + i - 1] === 1 && line[i - 1] !== FILLED) ok = 1;
      else {
        const s = i - len;
        if (s >= 0 && prefE[i] - prefE[s] === 0) {
          if (j === 1) ok = fwd[s] === 1 ? 1 : 0;
          else if (s >= 1 && line[s - 1] !== FILLED && fwd[prev + s - 1] === 1) ok = 1;
        }
      }
      fwd[base + i] = ok;
    }
  }
  if (fwd[k * W1 + L] !== 1) return false;
  // bwd[j][i]: blocks j..k-1 fit in [i, L).
  for (let i = 0; i <= L; i++) bwd[k * W1 + i] = prefF[L] - prefF[i] === 0 ? 1 : 0;
  for (let j = k - 1; j >= 0; j--) {
    const len = clue[j];
    const base = j * W1;
    const next = (j + 1) * W1;
    for (let i = L; i >= 0; i--) {
      let ok = 0;
      if (i < L && line[i] !== FILLED && bwd[base + i + 1] === 1) ok = 1;
      else {
        const e = i + len;
        if (e <= L && prefE[e] - prefE[i] === 0) {
          if (j === k - 1) ok = bwd[k * W1 + e] === 1 ? 1 : 0;
          else if (e < L && line[e] !== FILLED && bwd[next + e + 1] === 1) ok = 1;
        }
      }
      bwd[base + i] = ok;
    }
  }
  // Forced cells: canEmpty[c] (some split leaves c empty) and canFill[c] (some
  // block placement covers c). A FILLED cell must be coverable, else contradiction.
  for (let c = 0; c < L; c++) {
    let canEmpty = 0;
    for (let j = 0; j <= k; j++) {
      if (fwd[j * W1 + c] === 1 && bwd[j * W1 + c + 1] === 1) {
        canEmpty = 1;
        break;
      }
    }
    let canFill = 0;
    for (let j = 0; j < k && canFill === 0; j++) {
      const len = clue[j];
      const lo = c - len + 1 < 0 ? 0 : c - len + 1;
      const hi = c < L - len ? c : L - len;
      for (let s = lo; s <= hi; s++) {
        if (prefE[s + len] - prefE[s] !== 0) continue;
        const left = j === 0
          ? fwd[s] === 1
          : s >= 1 && line[s - 1] !== FILLED && fwd[j * W1 + s - 1] === 1;
        if (!left) continue;
        const e = s + len;
        const right = j === k - 1
          ? bwd[k * W1 + e] === 1
          : e < L && line[e] !== FILLED && bwd[(j + 1) * W1 + e + 1] === 1;
        if (!right) continue;
        canFill = 1;
        break;
      }
    }
    if (canFill === 0 && canEmpty === 0) return false;
    if (line[c] === FILLED) {
      if (canFill === 0) return false;
      out[c] = FILLED;
    } else {
      out[c] = canFill === 1 && canEmpty === 1 ? UNKNOWN : canFill === 1 ? FILLED : EMPTY;
    }
  }
  return true;
}

// ------------------------------------------------------------ propagation

function spend(st: Work): boolean {
  st.work++;
  if (st.work - st.puzzleStart > st.puzzleBudget) {
    st.pout = true;
    return false;
  }
  if (st.work > st.budget) {
    st.out = true;
    return false;
  }
  return true;
}

// Line solving to a fixed point on grid (changed in place). rowDirty/colDirty
// seed which lines to (re)solve; pass all-1 arrays for a full pass.
function propagate(
  p: Puzzle,
  grid: Int8Array,
  st: Work,
  rowDirty: Uint8Array,
  colDirty: Uint8Array,
): 'solved' | 'stuck' | 'contradiction' {
  const W = p.width;
  const H = p.height;
  for (let changed = true; changed; ) {
    changed = false;
    for (let y = 0; y < H; y++) {
      if (rowDirty[y] === 0) continue;
      rowDirty[y] = 0;
      let unknown = 0;
      for (let x = 0; x < W; x++) {
        lineBuf[x] = grid[y * W + x];
        if (lineBuf[x] === UNKNOWN) unknown++;
      }
      if (unknown === 0) continue;
      if (!spend(st)) return 'stuck';
      if (!solveLine(lineBuf.subarray(0, W), p.rows[y], lineOut.subarray(0, W))) return 'contradiction';
      for (let x = 0; x < W; x++) {
        if (lineOut[x] !== lineBuf[x]) {
          grid[y * W + x] = lineOut[x];
          colDirty[x] = 1;
          changed = true;
        }
      }
    }
    for (let x = 0; x < W; x++) {
      if (colDirty[x] === 0) continue;
      colDirty[x] = 0;
      let unknown = 0;
      for (let y = 0; y < H; y++) {
        lineBuf[y] = grid[y * W + x];
        if (lineBuf[y] === UNKNOWN) unknown++;
      }
      if (unknown === 0) continue;
      if (!spend(st)) return 'stuck';
      if (!solveLine(lineBuf.subarray(0, H), p.cols[x], lineOut.subarray(0, H))) return 'contradiction';
      for (let y = 0; y < H; y++) {
        if (lineOut[y] !== lineBuf[y]) {
          grid[y * W + x] = lineOut[y];
          rowDirty[y] = 1;
          changed = true;
        }
      }
    }
  }
  for (let i = 0; i < grid.length; i++) if (grid[i] === UNKNOWN) return 'stuck';
  return verify(p, grid) ? 'solved' : 'contradiction';
}

function fullDirty(p: Puzzle): [Uint8Array, Uint8Array] {
  return [new Uint8Array(p.height).fill(1), new Uint8Array(p.width).fill(1)];
}

// ------------------------------------------------------------ placements

// All placements of a line's blocks consistent with its known cells, as
// FILLED/EMPTY patterns; null when there are more than cap (too many to branch on).
function placements(
  line: Int8Array,
  clue: number[],
  cap: number,
): Int8Array[] | null {
  const L = line.length;
  const k = clue.length;
  const prefE2 = new Int32Array(L + 1);
  const prefF2 = new Int32Array(L + 1);
  for (let i = 0; i < L; i++) {
    prefE2[i + 1] = prefE2[i] + (line[i] === EMPTY ? 1 : 0);
    prefF2[i + 1] = prefF2[i] + (line[i] === FILLED ? 1 : 0);
  }
  const noEmpty = (a: number, b: number): boolean => prefE2[b] - prefE2[a] === 0;
  const noFilled = (a: number, b: number): boolean => prefF2[b] - prefF2[a] === 0;
  const out: Int8Array[] = [];
  const pat = new Int8Array(L).fill(EMPTY);
  const rec = (j: number, pos: number): void => {
    if (out.length > cap) return;
    // Separator after the previous block (none when it ended at L).
    if (j > 0 && pos - 1 < L && line[pos - 1] === FILLED) return;
    if (j === k) {
      if (noFilled(pos > L ? L : pos, L)) out.push(pat.slice());
      return;
    }
    const len = clue[j];
    let minAfter = 0;
    for (let t = j + 1; t < k; t++) minAfter += clue[t] + 1;
    for (let s = pos; s + len + minAfter <= L; s++) {
      if (!noFilled(pos, s)) break; // a FILLED cell before s must be covered, not skipped
      if (s > 0 && s - 1 >= pos && line[s - 1] === FILLED) continue;
      if (!noEmpty(s, s + len)) continue;
      for (let c = s; c < s + len; c++) pat[c] = FILLED;
      rec(j + 1, s + len + 1);
      for (let c = s; c < s + len; c++) pat[c] = EMPTY;
      if (out.length > cap) return;
    }
  };
  rec(0, 0);
  return out.length > cap ? null : out;
}

// ---------------------------------------------------------------- probing

function trial(
  p: Puzzle,
  grid: Int8Array,
  st: Work,
  cell: number,
  value: number,
): { grid: Int8Array; status: 'solved' | 'stuck' | 'contradiction' } {
  const g = grid.slice();
  g[cell] = value;
  const W = p.width;
  const rd = new Uint8Array(p.height);
  const cd = new Uint8Array(p.width);
  rd[(cell / W) | 0] = 1;
  cd[cell % W] = 1;
  const status = propagate(p, g, st, rd, cd);
  return { grid: g, status };
}

// Bounded full probing on grid (changed in place). Returns the outcome; the
// trial budget is shared with the caller's work counters.
function probe(p: Puzzle, grid: Int8Array, st: Work, maxTrials: number): string {
  const N = grid.length;
  st.trials = 0;
  for (let pass = 0; pass < 40; pass++) {
    let moved = false;
    for (let cell = 0; cell < N; cell++) {
      if (grid[cell] !== UNKNOWN) continue;
      if (st.trials >= maxTrials || st.out || st.pout) return 'stuck';
      st.trials++;
      const a = trial(p, grid, st, cell, FILLED);
      if (st.out || st.pout) return 'stuck';
      if (a.status === 'solved') {
        grid.set(a.grid);
        return 'solved';
      }
      st.trials++;
      const b = trial(p, grid, st, cell, EMPTY);
      if (st.out || st.pout) return 'stuck';
      if (b.status === 'solved' && a.status === 'contradiction') {
        grid.set(b.grid);
        return 'solved';
      }
      if (a.status === 'contradiction' && b.status === 'contradiction') {
        return 'contradiction';
      }
      if (a.status === 'contradiction') {
        grid.set(b.grid);
        moved = true;
        continue;
      }
      if (b.status === 'contradiction') {
        grid.set(a.grid);
        moved = true;
        continue;
      }
      let changed = false;
      for (let i = 0; i < N; i++) {
        if (grid[i] === UNKNOWN && a.grid[i] !== UNKNOWN && a.grid[i] === b.grid[i]) {
          grid[i] = a.grid[i];
          changed = true;
        }
      }
      if (changed) {
        const [rd, cd] = fullDirty(p);
        const r = propagate(p, grid, st, rd, cd);
        if (st.out || st.pout) return 'stuck';
        if (r === 'solved') return 'solved';
        if (r === 'contradiction') return 'contradiction';
        moved = true;
      }
    }
    if (!moved) break;
  }
  return 'stuck';
}

// ------------------------------------------------------------------ search

interface Branch {
  isRow: boolean;
  index: number;
  placements: Int8Array[];
}

function chooseBranch(p: Puzzle, grid: Int8Array, st: Work): Branch | null {
  const W = p.width;
  const H = p.height;
  // Candidate lines by unknown count (cheapest to enumerate first).
  const cands: { isRow: boolean; index: number; unknown: number }[] = [];
  for (let y = 0; y < H; y++) {
    let n = 0;
    for (let x = 0; x < W; x++) if (grid[y * W + x] === UNKNOWN) n++;
    if (n > 0) cands.push({ isRow: true, index: y, unknown: n });
  }
  for (let x = 0; x < W; x++) {
    let n = 0;
    for (let y = 0; y < H; y++) if (grid[y * W + x] === UNKNOWN) n++;
    if (n > 0) cands.push({ isRow: false, index: x, unknown: n });
  }
  cands.sort((a, b) => a.unknown - b.unknown || (a.isRow === b.isRow ? a.index - b.index : a.isRow ? -1 : 1));
  let best: Branch | null = null;
  for (let i = 0; i < cands.length && i < 8; i++) {
    const c = cands[i];
    const len = c.isRow ? W : H;
    const buf = new Int8Array(len);
    if (c.isRow) {
      for (let x = 0; x < W; x++) buf[x] = grid[c.index * W + x];
    } else {
      for (let y = 0; y < H; y++) buf[y] = grid[y * W + c.index];
    }
    const pls = placements(buf, c.isRow ? p.rows[c.index] : p.cols[c.index], 2000);
    if (pls === null || pls.length < 2) continue;
    if (best === null || pls.length < best.placements.length) {
      best = { isRow: c.isRow, index: c.index, placements: pls };
      if (pls.length === 2) break;
    }
    if (st.out || st.pout) return null;
  }
  return best;
}

function pickCell(p: Puzzle, grid: Int8Array): number {
  const W = p.width;
  const H = p.height;
  let best = -1;
  let bestCount = Infinity;
  for (let y = 0; y < H; y++) {
    let n = 0;
    let first = -1;
    for (let x = 0; x < W; x++) {
      if (grid[y * W + x] === UNKNOWN) {
        n++;
        if (first < 0) first = y * W + x;
      }
    }
    if (n > 0 && n < bestCount) {
      bestCount = n;
      best = first;
    }
  }
  for (let x = 0; x < W; x++) {
    let n = 0;
    let first = -1;
    for (let y = 0; y < H; y++) {
      if (grid[y * W + x] === UNKNOWN) {
        n++;
        if (first < 0) first = y * W + x;
      }
    }
    if (n > 0 && n < bestCount) {
      bestCount = n;
      best = first;
    }
  }
  return best;
}

function dfs(p: Puzzle, grid: Int8Array, st: Work, depth: number, rd: Uint8Array, cd: Uint8Array): Int8Array | null {
  dbgNodes++;
  if (depth > dbgMaxDepth) dbgMaxDepth = depth;
  const status = propagate(p, grid, st, rd, cd);
  if (st.out || st.pout) return null;
  if (status === 'contradiction') return null;
  if (status === 'solved') return grid;
  if (depth <= 1) {
    // Root probing gets a large trial budget: on medium puzzles probing
    // collapses the grid (a phase transition once cells start falling); on
    // resistant large puzzles it spends a bounded ~40k work and gives up.
    const pr = probe(p, grid, st, depth === 0 ? 25000 : 5000);
    if (st.out || st.pout) return null;
    if (pr === 'solved') return grid;
    if (pr === 'contradiction') return null;
  }
  const branch = chooseBranch(p, grid, st);
  if (st.out || st.pout) return null;
  if (branch !== null) {
    const W = p.width;
    const H = p.height;
    for (const pat of branch.placements) {
      const g2 = grid.slice();
      // Dirty flags from the diff only: the crossing lines of cells the
      // placement actually changes (the parent was at a fixed point).
      const rd2 = new Uint8Array(H);
      const cd2 = new Uint8Array(W);
      if (branch.isRow) {
        for (let x = 0; x < W; x++) {
          if (g2[branch.index * W + x] !== pat[x]) {
            g2[branch.index * W + x] = pat[x];
            cd2[x] = 1;
          }
        }
      } else {
        for (let y = 0; y < H; y++) {
          if (g2[y * W + branch.index] !== pat[y]) {
            g2[y * W + branch.index] = pat[y];
            rd2[y] = 1;
          }
        }
      }
      const r = dfs(p, g2, st, depth + 1, rd2, cd2);
      if (r !== null) return r;
      if (st.out || st.pout) return null;
    }
    return null;
  }
  const cell = pickCell(p, grid);
  if (cell < 0) return null;
  for (const v of [FILLED, EMPTY]) {
    const g2 = grid.slice();
    g2[cell] = v;
    const rd2 = new Uint8Array(p.height);
    const cd2 = new Uint8Array(p.width);
    rd2[(cell / p.width) | 0] = 1;
    cd2[cell % p.width] = 1;
    const r = dfs(p, g2, st, depth + 1, rd2, cd2);
    if (r !== null) return r;
    if (st.out || st.pout) return null;
  }
  return null;
}

// ------------------------------------------------------------- per puzzle

function solvePuzzle(p: Puzzle, st: Work): Int8Array {
  const area = p.width * p.height;
  st.puzzleStart = st.work;
  st.puzzleBudget = 20000 + area * 30;
  st.pout = false;
  const grid = new Int8Array(area);
  const [rd, cd] = fullDirty(p);
  const sol = dfs(p, grid, st, 0, rd, cd);
  if (sol !== null) {
    lastSolved = true;
    return sol;
  }
  lastSolved = false;
  // Best effort: the propagated partial grid, unknowns empty. Format-valid,
  // so the instance stays answered even when the search ran out of budget.
  const out = new Int8Array(area);
  for (let i = 0; i < area; i++) out[i] = grid[i] === FILLED ? FILLED : EMPTY;
  return out;
}

function gridText(p: Puzzle, g: Int8Array): string {
  const lines: string[] = [];
  for (let y = 0; y < p.height; y++) {
    let s = '';
    for (let x = 0; x < p.width; x++) s += g[y * p.width + x] === FILLED ? '#' : '.';
    lines.push(s);
  }
  return lines.join('\n') + '\n';
}

// ------------------------------------------------------------------- main

export { parsePuzzle, verify, solveLine, placements, propagate, probe, dfs, solvePuzzle };

const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
const DEBUG = process.env.MAKEFUN_DEBUG === '1';
let lastSolved = false;
let dbgNodes = 0;
let dbgMaxDepth = 0;
const st: Work = {
  work: 0,
  budget: 2000000, // global work cap for the whole set (line solves)
  puzzleBudget: 0,
  puzzleStart: 0,
  out: false,
  pout: false,
  trials: 0,
};

if (process.argv[1] !== undefined && process.argv[1].endsWith('main.ts')) {
for (const id of readdirSync(I).sort()) {
  try {
    const text = readFileSync(join(I, id, 'puzzle.txt'), 'utf8');
    const puzzle = parsePuzzle(text);
    const w0 = st.work;
    const n0 = dbgNodes;
    const sol = solvePuzzle(puzzle, st);
    if (DEBUG) {
      console.error(`[dbg] ${id} ${puzzle.width}x${puzzle.height} solved=${lastSolved} work=${st.work - w0} nodes=${dbgNodes - n0} maxDepth=${dbgMaxDepth} total=${st.work} pout=${st.pout} out=${st.out}`);
    }
    mkdirSync(join(O, id), { recursive: true });
    writeFileSync(join(O, id, 'solution.txt'), gridText(puzzle, sol));
  } catch (e) {
    // Never let one bad instance kill the set: fall back to an all-empty grid
    // of the parsed size when it can be recovered, else skip the instance.
    try {
      const text = readFileSync(join(I, id, 'puzzle.txt'), 'utf8');
      const dims = text.split('\n')[0].trim().split(/\s+/).map(Number);
      const w = dims[0];
      const h = dims[1];
      if (Number.isInteger(w) && Number.isInteger(h) && w > 0 && h > 0) {
        mkdirSync(join(O, id), { recursive: true });
        writeFileSync(join(O, id, 'solution.txt'), Array.from({ length: h }, () => '.'.repeat(w)).join('\n') + '\n');
      }
    } catch {
      // nothing recoverable; the instance stays unanswered
    }
  }
}
}
