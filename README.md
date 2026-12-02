# sugdev-nonogram-solver-01-run-20261202

A nonogram solver for the make.fun bounty
[nonogram-solver-01-run-20261202](https://make.fun/bounty/nonogram-solver-01-run-20261202):
one program (`main.ts`, Node 22, standard library only, no dependencies)
that answers all ten instances of a drawn set in a single run.

## Method

Exact line solving by forward/backward dynamic programming, iterated to a
fixpoint over a work queue, then **probing**: every unknown cell is tried
both ways — a trial that contradicts forces the other value, and cells
decided identically in both trials are forced (on a contradiction the
whole surviving trial grid is adopted). Medium puzzles (under 2500 cells)
get a full probing sweep, repeated until a pass moves nothing; large
puzzles keep a cheap candidate probing over the most constrained lines.
After probing, a deterministic depth-first search branches on whole-line
placements of the line with the fewest placements (up to 128) or on the
unknown cell of that line whose fill fraction — the share of the line's
valid placements that fill it — is farthest from one half, likeliest
value first. Work is budgeted by a fixed work count (per-puzzle caps, so
one hard puzzle cannot starve the rest), never by the wall clock, so two
runs write identical bytes. Only the perpendicular lines crossing cells a
branch newly sets are re-solved, which keeps each search node cheap.

## Results (kit practice set, `grade-local --driver process`)

- **Score 600,000** — 6 of 10 instances solved (i001–i006), each worth
  1,000,000 points; the other four are answered in format but do not
  satisfy every clue.
- **House baseline (line-guess 1.0.0): 200,000** — this entry beats it.
- **Wall time 8.3 s / 8.8 s** of the 60 s budget (slowest run 15% of
  budget); the two grading executions reproduce byte for byte.
- **Eligible: ranked yes, prize yes.**
- Two freshly generated sets (same generator, new random seeds) also
  score 6/10 in ~8 s each, so the result is not a fluke of the practice
  draw (the previous version scored 5/10 on practice, 4/10 and 5/10 on
  those fresh sets).

The loose random instances at 60+ cells a side resist even full probing
almost entirely (propagation plus probing determines ~0.1% of cells on
the 61x66 — a full probing sweep decides a single cell), and plain
depth-first search cannot crack them inside the work budget; the small
and both medium instances are solved exactly. That is the honest limit
of this entry.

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
