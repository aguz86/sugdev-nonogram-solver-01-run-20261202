# sugdev-nonogram-solver-01-run-20261202

A nonogram solver for the make.fun bounty
[nonogram-solver-01-run-20261202](https://make.fun/bounty/nonogram-solver-01-run-20261202):
one program (`main.ts`, Node 22, standard library only, no dependencies)
that answers all ten instances of a drawn set in a single run.

## Method

Exact line solving by forward/backward dynamic programming, iterated to a
fixpoint over a work queue, then a deterministic depth-first search that
branches on whole-line placements of the most constrained line (when a line
has few placements) or on the unknown cell of that line whose fill fraction
— the share of the line's valid placements that fill it — is farthest from
one half, likeliest value first. Work is budgeted by a fixed node count,
never by the wall clock, so two runs write identical bytes. Only the
perpendicular lines crossing cells a branch newly sets are re-solved, which
keeps each search node cheap.

## Results (kit practice set, `grade-local --driver process`)

- **Score 500,000** — 5 of 10 instances solved (i001, i002, i003, i004,
  i006), each worth 1,000,000 points; the other five are answered in
  format but do not satisfy every clue.
- **House baseline (line-guess 1.0.0): 200,000** — this entry beats it.
- **Wall time 15.1 s / 15.2 s** of the 60 s budget (slowest run 25% of
  budget); the two grading executions reproduce byte for byte.
- **Eligible: ranked yes, prize yes.**
- A freshly generated set (same generator, a new random seed) also scores
  5/10 in 16 s, so the result is not a fluke of the practice draw.

The loose random instances at 40+ cells a side resist line solving almost
entirely (propagation alone determines ~1% of cells on the 44x43), and the
search cannot crack them inside the node budget; the small and one medium
instance are solved exactly. That is the honest limit of this entry.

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
