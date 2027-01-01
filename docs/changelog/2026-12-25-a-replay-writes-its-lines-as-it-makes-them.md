# 2026-12-25: A Replay Writes Its Lines As It Makes Them

The memory-on replay of recorded Horse decisions kept its whole output in memory until the last node. The control job of the sweep41 family B grades (111,599 nodes, ten arms) ran out of an 8 GB heap after 2 hours 45 minutes and no grade was read. Lines now go to disk as they are made. The output is byte for byte the same for equal decisions. No game or decision code changes.

The same replay now also seeds the bet-size stream. Before, two replays of one job gave the option `omahaBetSizeByPublicState` different sizes, so its grade was not repeatable.

Root causes: docs/horse-root-causes.d/two-replays-of-one-job-gave-different-bet-sizes.md and docs/horse-root-causes.d/a-control-replay-kept-all-its-lines-in-memory.md
