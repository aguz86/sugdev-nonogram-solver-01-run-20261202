# sugdev-nonogram-solver-01-run-20261202

A nonogram solver for the make.fun bounty
[nonogram-solver-01-run-20261202](https://make.fun/bounty/nonogram-solver-01-run-20261202):
one program (`main.ts`, Node 22, standard library only, no dependencies)
that answers all ten instances of a drawn set in a single run.

## Method

Exact line solving by forward/backward dynamic programming, iterated to a
fixpoint over a work queue, then **loopy belief propagation** (sum-product)
on the factor graph whose factors are the row/column line constraints.
Messages are log-odds; a factor's message to a cell is the line's weighted
marginal — computed by a weighted forward/backward DP — with the cell's own
message divided out (the cavity), so no information is double-counted.
Beliefs are the product of the row and column messages. A **decimation**
depth-first search then branches on the most-confident unknown cell,
believed value first, propagating after each decision, over a config
sequence of (iterations, damping) pairs. The placement search from the
previous version (whole-line placements of the most-constrained line)
remains as a fallback, and every solved grid is verified against the
clues before it is used. Work is budgeted by fixed counts (per-config and
whole-set node budgets, per-puzzle work caps), never by the wall clock,
so two runs write identical bytes.

## Results (kit practice set, `grade-local --driver process`)

- **Score 1,000,000** — 10 of 10 instances solved, each worth
  1,000,000 points.
- **House baseline (line-guess 1.0.0): 200,000** — this entry beats it.
- **Wall time 1.6 s / 1.7 s** of the 60 s budget (slowest run 3% of
  budget); the two grading executions reproduce byte for byte.
- **Eligible: ranked yes, prize yes.**
- Three freshly generated sets (same generator, new random seeds) score
  10/10, 10/10 and 7/10 in 8 s, 2 s and 17 s, so the result is general
  and not a fluke of the practice draw (the previous version scored 6/10
  on practice and 4–5/10 on fresh sets).

## Run

```sh
node main.ts            # reads /input/<id>/puzzle.txt, writes /output/<id>/solution.txt
node main.ts <in> <out> # local testing with explicit directories
```

Under the kit's local process driver the mounts arrive as
`MAKEFUN_INPUT_DIR` / `MAKEFUN_OUTPUT_DIR`; those are honoured too.

## Files

- `main.ts` — the whole solver.
- `LICENSE` — MIT.
