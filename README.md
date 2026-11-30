# makefun-rubiks-cube

[![make.fun · rubiks-cube-solver-01-run-20261129](https://make.fun/badge/rubiks-cube-solver-01-run-20261129.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261129)
[![rank](https://make.fun/badge/rubiks-cube-solver-01-run-20261129/kuroro0125/makefun-rubiks-cube/rank.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261129)
[![reward](https://make.fun/badge/rubiks-cube-solver-01-run-20261129/kuroro0125/makefun-rubiks-cube/reward.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261129)

A Rubik's Cube solver in a single self-contained `main.ts` (Node 22, no
dependencies). It answers all ten instances of a set in one run, inside
the 60-second wall, deterministically: every budget is a node count,
never the wall clock.

How it solves:

- **Cubie model derived from a 3D facelet model.** Every face turn is a
  coordinate rotation of the 54 stickers; the cubie move tables are
  probed from that model (validated by move orders and 300 random
  cubie↔facelet round-trips), never copied from a published table.
- **Kociemba two-phase search.** Phase 1 coordinates are corner twist
  (2,187), edge flip (2,048) and the UD-slice combination (495), with
  BFS pruning tables for slice×twist and slice×flip. Phase 2 uses the
  combined corner×slice-edge and UD-edge×slice-edge tables
  (40,320×24 each) and IDA\* with children in ascending-heuristic
  order.
- **Multi-start phase 1 with shortest-total selection.** Phase-1
  prefixes of the optimal depth and a few depths above are enumerated
  (up to 500), each completed by phase 2 under a per-prefix node cap,
  and the shortest total wins. A phase-2 search stops as soon as its
  bound passes what could still beat the incumbent.
- **Three axes.** The cube is also solved with the L/R axis and the
  F/B axis as the phase-1 axis (whole-cube conjugation: stickers
  rotated *and* colour letters renamed), keeping the best of the
  three. Every solution is verified by replaying it on the facelets
  before it is written out.

Practice set (kit's `grade-local`, process driver): **661,659 /
1,000,000**, all 10 instances answered, both executions byte-identical.
