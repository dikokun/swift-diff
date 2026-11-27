# SwiftDiff

A byte-exact, faster drop-in replacement for makefun-diff 1.0.0, built for
the make.fun bounty
[Diff two texts faster, 27 November 2026](https://make.fun/bounty/diff-speed-01-run-20261126).

![Competition](https://make.fun/badge/diff-speed-01-run-20261126.svg)
![Rank](https://make.fun/badge/diff-speed-01-run-20261126/dikokun/swift-diff/rank.svg)
![Reward](https://make.fun/badge/diff-speed-01-run-20261126/dikokun/swift-diff/reward.svg)

`solve.js` exports `run(input)`, which returns exactly the string
makefun-diff 1.0.0 returns for `{ old, new }` — same line splitting, same
Myers greedy search with the deletion-preferred tie-break, same patch
format — while the engine underneath is rebuilt for speed:

- lines are interned to integer ids once, so the search compares ints,
  never strings;
- the search runs on flat `Int32Array` V-rows with one compact snapshot
  per edit depth, allocating no path objects or linked lists;
- the winning path is rebuilt from the snapshots using the reference's
  own choice rule, so the script is identical, not merely shortest;
- the patch is emitted as flat pieces and joined once.

`main.ts` is the harness driver: it reads `/input/cases.json`, answers
each case with `run`, and writes `/output/answers.json`.

Licence: MIT.
