# server/src/benchmark/aBrokenReplayNeverEndsAsAResult.law.test.ts

A replay that could not judge what it was asked ends with exit 70 and never prints its "done" line, in both replay drivers: an error on a decision, a tournament decision without its pots, or complete recorded contexts with not one answer of the prize step. A job whose recorded tournament context is not whole is refused before anything runs. The guard scripts read the "done" line and not the exit code. Guards the Dec 28 finding that such runs ended as results (docs/horse-root-causes.d/a-broken-replay-ended-as-a-result.md).
