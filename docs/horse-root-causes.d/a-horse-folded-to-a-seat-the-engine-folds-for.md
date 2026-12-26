---
group: Hold'em
options: [horseBetsWhenEveryOpponentIsSatOut, horseAllInOrFoldJamsWhenEveryOpponentIsSatOut]
guards: [aHorseBetsWhenEveryOpponentIsSatOut.law.test.ts]
---

### A Horse folded to a seat the engine folds for (seat37, 2026-12-25)

Owner rulings: no blanket rules, a decision is priced; Horses are not passive; a rule reads behaviour, never who a player is.

- Symptom (memfix34, 2026-12-25): in four PLO5 heads-up cash hands a Horse limped and checked every street against a seat that was sat out, blinded off and still dealt in; the engine was checking for that seat and would have folded it to any bet.
- Measured (read-only, every stored Horse decision Dec 23 8:00 AM to Dec 25 4:00 AM Central): 5,446 decisions in 1,373 hands had a live sat-out opponent, 99% of them No Limit Hold'em tournaments. The engine folded such a seat to a bet 5,448 times of 5,448 and checked for it 19 times of 19; a person came back before the action reached him 44 times and put chips in 24 times. Counted once per seat and hand in Hold'em tournaments (the repository fit): 1,369 folds of 1,375, 33 people.
- With another live opponent (5,392 decisions) nothing is wrong that this record shows: the brain leaves the seat out, which is who can call.
- With no other live opponent (54 decisions, 43 hands) the brain has no opponent at all. Hold'em tournaments: 35 hands, the Horse folded 25 (every one the small blind folding to a sat-out big blind; branches p.aof_open_fold 15, p.open_fold 8, p.push_fold_open_fold 2), 45.5 bb given up, 1.30 bb a hand (SE 0.15); halves by time 1.21 (SE 0.24, n 17) and 1.39 (SE 0.20, n 18); odd and even hands 1.00 and 1.58. Omaha: 8 hands in 44 hours (PLO5 cash 4, PLO4 3, PLO6 1), too few to judge.
- Why and how (read from the code): 132 places of `HorseLogic.ts` test `is_sitting_out`; of 114 opponent predicates 55 leave a sat-out seat out unless it is all in, 43 leave every sat-out seat out and 16 do not test it. None says what such a seat is: an opponent that folds to any bet. So a push/fold chart, the open chart and the postflop value read run with zero opponents, find no fold to win, and fold or check.
- Fix: `horseBetsWhenEveryOpponentIsSatOut` (default OFF, No Limit Hold'em tournaments, the measured cell). The last step of the decision (`HorseLogic.everyOpponentSatOutFinal`, rule in `HorseEveryOpponentSatOut.ts`): every opponent still in the hand is sat out with chips behind and not all in, the answer is a fold, check or call, a wager is legal, and the measured fold share times the pot beats the rest times the chips added: the smallest legal bet or raise. The smallest wager is what keeps a returning player cheap. Where the only wager offered is the all-in it stands down (receipt `every_opponent_sat_out_all_in_only`). Receipts `every_opponent_sat_out_*`, per-hand rule receipt `every_opponent_sat_out_bet`.
- All-In-Or-Fold tables (16 of the 35 hands, 15 of the 25 folds) are split off by the lane lead's ruling (2026-12-25): the wager there is the whole stack and the owner holds that format. `horseAllInOrFoldJamsWhenEveryOpponentIsSatOut` is the same rule with the all-in, registered off-only under the hold (`OFF_ONLY_PATTERNS`), not graded and not booked.
- The table: `HorseSatOutSeatFoldShare.json`, people's seats only, one cell, with its fit (`scripts/ops/sat-out-seat-fold-share-fit.mjs`, pull kind `nlh-tournament-sat-out-seat`), its pooling tests (the two halves of the window, p 0.50; All-In-Or-Fold tables and the others, p 0.41) and its reproduction record (1 of 1 cells). Under 1,000 seat-hands the rule stands down.
- The record: nothing stored said a seat was sat out at a decision once #14409 made the record's `or` count such seats, and the stored public node does not flag them. Every decision record now carries `so`, the sat-out opponents still in the hand, as one number with a bit per seat (record only; table engine and Lightning).
- Guard: `aHorseBetsWhenEveryOpponentIsSatOut.law.test.ts` (three real nodes fold off and wager on; what the option does not touch; identity; the price; the table's minimum; the record field; cost). Three cases fail on the code before the fix.
- Gap (open): Omaha and cash games are not acted on (8 Omaha hands in 44 hours); the same mechanism, not proven.
- Gap (open): with another live opponent the position charts do not widen for a dead blind; not measured.
- Gap (open): the Horse's own cards at the three nodes were not stored (one Horse's cards a hand are kept on a person's hand), so the law deals it the weakest hand.
