---
group: Process Defects Found On The Way
options: [omahaMultiwayValueBetIsPriced]
guards: [aMultiwayValueBetDrawsNoSampleItCannotUse.law.test.ts]
---

### A cost hold outlived the reading it rested on (sweepB, 2026-12-25)

Owner ruling: Horses bet and raise where it earns and are not passive; an option is tested and switched on or closed, never left waiting without a reason.

- Symptom: `omahaMultiwayValueBetIsPriced` (a priced value bet when two to four players have checked to the Horse; 99 of its 108 bets on fully shown real nodes beat the check, +6.35 +/- 0.94 bb each) could not be tested for two weeks. Its file said "its cost has to come down first (2.04 to 2.08 times, bar 2)", and the replay refuses an option held off-only.
- Why and how: the hold was placed on 2026-12-11 at 10:18 AM Central (#13153) on hosted readings of 2.04 to 2.08. At 3:37 PM the same day (#13206) its verdict stopped being priced twice in a decision, about a third of its cost. The option had been unstaged by the hold, and the law that times options (`aStagedOmahaOptionHasNoSlowTail`) times staged ones only, so no run ever read it again: the hold kept itself in place.
- What was left was real cost too: for each of three bet sizes the verdict sampled every caller count (up to four) even when the first already showed the hand could not be a value bet at that size; and every sample rebuilt the hand's runouts and scored the Horse on each, though both depend only on the cards and the number of players.
- Fix: a size is dropped once its value sum plus the most the remaining caller counts could add (a pot share is at most 1) is below zero, which is exactly when the value test was going to refuse it; the runouts, the walks' starting points and the Horse's scores are kept with the hand's pool by field size. Samples a priced decision: 5.71 to 4.47 on 2,451 spots; tail 1.48 to 1.35, same Mac, back to back.
- Proof that no decision moved: the golden record of 3,000+ real nodes and the frozen joint sample (both laws unchanged and green); 806 bets on the 2,451 spots before and after.
- Guard: `aMultiwayValueBetDrawsNoSampleItCannotUse.law.test.ts` holds the sample count (fails on the old code) and times the option against the staged bars on every run, staged or not.
- Gap (open): the off-only hold is still in `HorseOptionSwitch.ts` and the database whitelist. Lifting it is the lane lead's ruling, on the hosted reading this law prints; the option's grade against people comes after that.
