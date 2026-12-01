# Rubik's Cube Solver

A 3x3x3 Rubik's Cube solver written in TypeScript with no dependencies,
built for the make.fun `rubiks-cube-solver-01` bounty (program/v1 contract).

## How it works

The solver implements Kociemba's two-phase algorithm from scratch:

- The cube is held in cubie form (corner/edge permutations and orientations).
- **Phase 1** searches (IDA\*) for a sequence that brings the cube into the
  subgroup G1 = ⟨U, D, R2, L2, F2, B2⟩ — everything oriented, slice edges in
  the slice — guided by two pruning tables over (twist, slice position) and
  (flip, slice position).
- **Phase 2** solves inside G1 using only the ten G1 moves, guided by pruning
  tables over (corner permutation, slice permutation) and (edge permutation,
  slice permutation).
- The driver enumerates phase-1 solutions by increasing length and keeps the
  shortest total solution found. Each cube is searched both as dealt and
  inverted (inverting the inverse cube's answer solves the original), bounded
  by a fixed **node budget** — never by the clock — so two executions always
  write byte-identical output.

All move and pruning tables are generated at startup from the cube's geometry;
nothing is read from disk, the network, or the environment (beyond the
program/v1 input/output directories).

## Running

Node 22 runs it directly (native TypeScript type stripping):

```
node main.ts
```

It reads `/input/<id>/cube.txt` (a 54-letter facelet string per instance) and
writes `/output/<id>/solution.txt` with the solution in half-turn metric
(`U`, `U2`, `U'`, …). For local runs, `MAKEFUN_INPUT_DIR` and
`MAKEFUN_OUTPUT_DIR` override the two roots.

## License

MIT — see `LICENSE`.
