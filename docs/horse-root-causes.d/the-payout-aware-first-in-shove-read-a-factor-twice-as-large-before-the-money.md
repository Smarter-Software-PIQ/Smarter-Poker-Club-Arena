---
group: NLH Tournament First-In Shoves (nashfin28, 2026-12-27)
options: [holdemTournamentFirstInShoveNearTheMoneyWeighsThePrize, nashPushFoldIcm]
guards: [server/src/engine/aHoldemTournamentFirstInShoveNearTheMoneyWeighsThePrize.law.test.ts]
---

### The payout-aware first-in shove read a factor nearly twice as large before the money as in it, so it failed the one bar that says Horses are not passive (nashfin28, 2026-12-27)

Found 2026-12-27 by PLO lane worker nashfin28 on the replay set of bubble27 (13,674 real No Limit Hold'em tournament hands of Dec 4-21, bars hashed before the data), fix-list item 1.

- Symptom: `nashPushFoldIcm` (built 2026-11-15) met 9 of its 10 replay bars and failed one: before the money it keeps 912 of 1,580 first-in shoves (58%; the bar is 60%), and in plain events 281 of 840 (33%). In the money the same decision met its lines (66% kept in plain events). One failed bar kept the whole fix off, and nobody repaired it: the half that failed had no owner and no stated cause.
- Why: the size of the factor, not the table. At one factor the push/fold table keeps the same share of today's shoves before and in the money (at 1.5: 45% and 44%; at 2: 27% and 25%). But the factor the option reads is the Horse's own bubble factor with the whole stack at risk and a bust valued at the place it pays: 1.34 at the median in the money, 1.91 before the money (2.29 one place from it), where a bust pays nothing. Kept share before the money by factor read: under 1.25, all; 1.25 to 1.5, 73%; 1.5 to 2, 33%; 2 to 3, 19%. Depth follows the factor and explains nothing by itself.
- How it came to be: the option was built for one hand (a 2 bb stack at a final table, in the money) and its law used that hand's stage. The factor before the money was never looked at: the option was held off-only from the day it was built, so no test read its stages apart until the bars of Dec 26.
- What the replay says of the folds: the folds the full factor makes at factors 1.5 to 2 measured about nothing (-0.46 +/- 7.45 hundredths of a percent of the prize pool, 262 hands); the ones a third of the premium still makes measured +34.87 +/- 9.81 (228 hands). Both numbers are from hands seen before the repair was chosen: they are why it was built, not proof of it.
- Fix: `holdemTournamentFirstInShoveNearTheMoneyWeighsThePrize` (default OFF): the shove half alone. In the money the factor unchanged (the part that passed); before the money one third of its premium, 1 + (factor - 1) / 3. Never more shoves than the chip table. `nashPushFoldIcm` is unchanged and stays off.
- Guard: the law holds that in the money the option answers a first-in shove exactly as `nashPushFoldIcm` does, that before the money every change is also the old option's and there are fewer, that every change is a shove that became a fold, that a call never reads it, that it stands aside where another option prices the shove, and that its fold receipt is never a false claim.
- Gap (open): not graded. Its bars (lane `nashfin28/shove/BARS-NASHSHOVE.md`, hashed 2026-12-27 before this code) read hands dealt from 2026-12-28; before the money is judged apart and stays closed until its own read.
- Gap (open): the owner's wider band (within a tenth of the field of cashing) is not covered for shoves; no first-in shove of that band was ever replayed.
- Gap (open): play against people is not shown (32 changed shoves of the old option had a person dealt in on Dec 4-21).
