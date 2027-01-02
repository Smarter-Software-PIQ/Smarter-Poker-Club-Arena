# The Horse Purge Proof Compares Answers, Not Speed (2027-01-02)

Accounting shard 9 failed once in CI run 53326786750 with a bare `AssertionError()`. The proof purges the same 250 hands
with the original function and with its faster successors and requires the same answer. The function stops itself after
two seconds. On a busy machine the original needed longer, purged 190 of 247 hands, and two correct functions were said to
differ.

The two older copies in the fixture may now take a minute. The newest keeps its own two seconds. With the limit set to
0.02 seconds the proof fails in the same place with the same bare error; with a minute it passes. No migration changed.
