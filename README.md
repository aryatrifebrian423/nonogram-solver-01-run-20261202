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

**DRAFT — UNTESTED.** The kit content failed an execution-risk check in the
build session, so the kit grader (`grade-local`), `check`, and `bundle` were
not run here. Before submitting, run from the kit directory:

```
node cli/makefun.mjs grade-local --kit . --bot <repo> --driver process
node cli/makefun.mjs check --kit . --repo <repo>
```

Baseline to beat (house line-guess 1.0.0, measured on the practice set before
the block): **200,000** (solves i001, i003 only), 3.3 s. Target: 1,000,000
with the slowest execution well inside the 60 s wall budget, on the practice
set and on extra sets drawn with the kit generator.
