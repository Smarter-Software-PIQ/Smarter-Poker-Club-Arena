# A page size limit ignores the names of other files

Pull request #14618 changes promo rules and no Stats file. Its build was refused because `PerformanceTab` measured
3.00 KB against 3 KB and `AnalysisTab` 7.01 KB against 7 KB. Main measured 2.98 and 6.98 the same hour.

Why: a built page names each file it imports with eight characters taken from that file's content. When any
imported file changes, those characters change, and gzip packs one random set a few bytes better than another. The
names alone were 0.47 KB of the 3 KB. With main 20 bytes under the limit, any pull request could be refused at random.

Fix: `scripts/ci/gzip-without-chunk-hashes.mjs` replaces those characters with a constant before the size is taken, so
one page has one size. No limit was raised. Because the names are no longer counted, each tab gains the room they
used. Measured on this branch: `PerformanceTab` 2.53, `AnalysisTab` 6.51, the overview route 23.77 of 25.

Pinned by `tests/unit/aSizeBudgetIgnoresChunkHashes.test.ts`.
