# Four chairs ran out of one test clock

`CSS Beat components shard 1/8` failed on #14545 and turned main red on December 26 (run 51955496799): "small desktop,
9-max: an all-in wager never rests over the post-it, chairs 6, 7, 8, 9" hit its 180 second limit twice in WebKit.

**Why.** Each chair needs two cold mounts, a live note change and a resize. Four chairs shared one case and one clock, so
a slow runner ended it in the middle of a correct scene.

**Fix.** At most three chairs share a case. Every chair, browser and assertion is still there, and no limit was raised.
`tests/the-table-layout-settles-in-bounded-passes.law.test.ts` pins the size and that chairs 3 and 8, where the wager
must slide, each keep a case of their own side.
