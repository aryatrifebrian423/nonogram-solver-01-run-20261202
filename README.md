# Nonogram solver — make.fun `nonogram-solver-01-run-20261202`

One program, `main.ts` at the repository root (Node 22, stdlib only), that
answers all 10 puzzles of a set in one run: reads `/input/<id>/puzzle.txt`,
writes `/output/<id>/solution.txt` (`#` filled / `.` empty, one line per row).

## Method

1. **Line solving.** For each row/column, a forward/backward DP over the block
   clues finds every cell all consistent placements agree on. Lines are
   re-solved only when a crossing line changed (dirty flags), to a fixed point.
2. **Probing** (shallow nodes only). Each unknown cell is tried both ways; a
   value that contradicts is ruled out, and cells both trials agree on are fixed.
3. **Search.** Branch on the line with the fewest consistent placements
   (enumerated exactly, capped at 400), trying each placement with propagation
   after it; fall back to branching on a single cell when no line enumerates
   cheaply.
4. **Determinism.** Every budget counts work (line solves), never the wall
   clock; no clock, randomness, or environment reads. Two runs write identical
   bytes.
5. **Always answered.** A puzzle that exhausts its work budget still gets a
   format-valid answer (its propagated partial grid, unknowns empty), so no
   instance is left unanswered.

## Status

Measured 2026-12-02 with an independent verifier (checks every solution
against its puzzle's clues):

- **Practice set: 600,000** (6/10 solved: i001–i006; i007–i010 unsolved),
  slowest run **23 s** on this VM against the 60 s wall budget.
- **Three self-generated full-scale sets: 600,000 each** (same 6/10 split).
- **Deterministic:** two runs on the practice set write byte-identical outputs.
- **Baseline to beat** (house line-guess 1.0.0): 200,000 on practice.

The four 60–70 puzzles resist exact search: line solving fixes almost nothing
there (e.g. i007: 2 of 4,026 cells) and cell probing finds almost nothing, so
the DFS exhausts its work budget; every line has 500+ placements, so
placement branching never engages and it falls back to cell branching.

Not yet run through the kit's official `grade-local` / `check` (the kit
content failed an execution-risk check in the build session). Before
submitting, run from the kit directory:

```
node cli/makefun.mjs grade-local --kit . --bot <repo> --driver process
node cli/makefun.mjs check --kit . --repo <repo>
```
