# Rubik's Cube Solver — make.fun bounty entry

A 3x3x3 Rubik's Cube solver for the make.fun bounty
[rubiks-cube-solver-01](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129) ($175 pool,
ends Dec 2, 19:00 WIB). **Status: built and tested locally only — not submitted, nothing pushed.**

## Entry

- `main.ts` (root, ~21 KB) — the whole solver, no dependencies beyond Node's standard library.
  Node 22+ (developed on Node 24). Run it the contest way:

  ```
  MAKEFUN_INPUT_DIR=/input MAKEFUN_OUTPUT_DIR=/output node main.ts
  ```

  It reads every `<id>/cube.txt` under the input dir (54-letter facelet string, Kociemba order
  U R F D L B) and writes `<id>/solution.txt` under the output dir (space-separated moves in the
  half-turn metric: `U`, `U2`, `U'`, …), creating the output dirs itself.
- `LICENSE` — MIT.
- `NOTICE` — algorithm attribution (Herbert Kociemba's two-phase algorithm; original code).

## How it works

Kociemba's two-phase algorithm with IDA* search over move/pruning tables generated at startup
(~2 s), with two improvements over the house baseline's "first solution of at most 22 moves":

1. **It keeps searching.** Within a per-cube budget it continues after the first solution and
   keeps the shortest found.
2. **It searches the inverse too.** Each cube is also solved as its cubie inverse; that solution,
   reversed and move-inverted, solves the original in the same length. The two-phase search is
   not direction-symmetric, so the inverse direction often wins (it produced the best line on
   several practice cubes).

Budgets are wall-clock based: a 48 s global budget (contest wall: 60 s for 10 cubes on 1 CPU)
is shared across the set; each cube gets an equal share of the remainder, split between the two
directions, with a 60M-node backstop per direction.

## Results (practice set, kit's own scorer)

| | score (of 1,000,000) | solution lengths |
|---|---|---|
| House baseline (two-phase 1.0.0, `first: true`) | 564,967 | 21–22 moves |
| **This solver** | **696,556** | **16–20 moves** |

Per instance: i001 16, i002 17, i003 18, i004 20, i005 19, i006 19, i007 20, i008 19, i009 20,
i010 20 moves (par is 14–16). Full run: ~50 s wall on this machine. See `BUILD_LOG.md` for the
complete evidence.

## Testing

```
node test.mjs
```

Runs the solver on the practice set through the kit's scorer, then on 10 fresh random scrambles
(16–18 moves, generator's no-cancelling-neighbours rule) and verifies every solution by replaying
it with the kit checker's own cube model. The `kit/` directory holds make.fun's downloaded bounty
kit (spec, checker, generator, baseline) used for testing; it is not part of the entry.
