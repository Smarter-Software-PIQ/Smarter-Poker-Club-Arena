# A Timing Law Holds Only What It Measures (2026-12-30)

## What Was Slow

A database, script or workflow pull request runs "Engine tests that read the repository" on five machines. The first took 26 minutes and the other four 9 to 18, so that one machine set the length of the whole check. Measured on runs 52812460121, 52813514901 and 52814744652: 26, 25 and 26 minutes.

## Why It Broke

On December 11 every test file that measures real time was given its own single worker, so a cost reading is never disturbed by its neighbours. On December 30 at 3:48 AM Chicago (#15092) a law arrived with one nine-second cost check and 838 seconds of exhaustive decision comparisons in the same file. The cost check sent the whole file to the single worker. Two older laws had the same shape at 347 and 260 seconds.

The placement table could not help: it spreads files over machines, and one file cannot be spread. Nothing measured how much of a timing law was timing.

## What Changed

- The comparisons of the three laws moved, assertions unchanged, to ten law files beside them. The 484 second comparison is dealt to four files; together they make the same 169,728 comparisons as before.
- The three named laws keep their cost check, so the options' declared cost laws and the engine's own files are unchanged.
- `tests/a-timing-law-holds-only-what-it-measures.law.test.ts` refuses the next one on the pull request that writes it.
