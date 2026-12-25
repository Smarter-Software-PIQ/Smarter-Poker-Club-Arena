---
group: Process Defects Found On The Way
options: []
kind: process
guards: [tests/a-measured-number-typed-into-source-is-on-record.law.test.ts]
---

### A Measured Number Typed Into Source Had No Record

- Symptom: `RESPONSE_READ_PRIOR` and `SCOPED_SHRINK_PRIOR` in `HorseMind.ts` pull a thin read on an opponent toward fold rates that people do not play, and the switch tool did not refuse the two options that read them (`readShrinkResponse`, `readScopedShrink`). On cash hands from Nov 19 to Dec 22, people fold to a continuation bet 0.389 +/- 0.019 of the time in hold'em (1,264 answers) where Horses fold 0.514 (2,403), and 0.302 +/- 0.020 in Omaha (4,793) where Horses fold 0.484 (6,229). On the river people fold 0.476 +/- 0.025 (654) against 0.606 (1,544), and 0.617 +/- 0.022 (2,580) against 0.676 (4,038).
- Why and how it got there: the rules for a fitted table (when it was fitted, whose play it holds, whether Horses and people may be pooled) read only `.json` and `.data.ts` files. A rate typed into a `.ts` file as a constant is the same kind of number, but its history lived in a comment, and no check reads comments. The switch tool looks for refuted tables by their record, so a number with no record could not be refused.
- Fix: `scripts/ops/horse-inline-measured-lib.mjs` finds the numbers in every engine source a Horse decision reaches that look measured: a constant with decimals or a ratio of counts whose comment speaks of a measurement or whose name is a rate, any constant written to three or more decimals, and a decimal handed to `hudStat` as the prior. Each has one record in `docs/horse-inline-measured-numbers.d/<Source>.json`: `measured` (whose play), `assumed` (a rate with no measurement on record) or `rules` (a bound, a size, a design choice). The two priors are recorded as refuted in `docs/horse-fitted-shades.json`, where the switch tool reads them. The Omaha check-raise table, the trap-rate table and the pinned flop realization factors are recorded as pooled and untested. No engine source, switch or Horse decision changes.
- Guard: `tests/a-measured-number-typed-into-source-is-on-record.law.test.ts`. It fails when a number has no record, when a record names a number that is gone, and, for a number that is new since 2026-12-25, when the record does not say whose play it is, what it measures, its window and its options; a new pooled number needs a test of the pooling, and a new number may not be `assumed`. The numbers of 2026-12-25 are frozen by name and hash, so the list can shrink but not grow.
- Gap (open): the records of 2026-12-25 were classified by reading each number's comment, not by measuring it again. 63 pooled numbers are untested and 64 are assumed.
- Gap (open): the finder cannot see a number inside an expression with no name (`x * 0.62`), a rate typed as a whole number, or a two-decimal value with a plain name and no such comment.
