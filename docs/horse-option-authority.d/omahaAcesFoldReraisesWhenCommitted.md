# omahaAcesFoldReraisesWhenCommitted: authority for the live switch

Built 2026-11-29 by PLO-OWNER lead-11 lane ACES-FOLDS (the fold twin of omahaAcesReraiseWhenCommitted) on the owner's order of 2026-11-28 6:50 PM Chicago. **Evidence NOT MET** until the grades below are filled. Default off (read `=== true`), switchable live, PLO4/PLO5 cash only (table and Lightning), preflop only, heads-up only. This file does not authorize switching it on: switches are made only by the lead through the delivery path.

**State: OFF** (release default: no switch row; never switched).

## The owner's order it follows

- 2026-11-28 6:50 PM Chicago: "if horses can get there entire stack in pre flop with aces they should be, I've seen them just calling 3 bets (even in position) instead of getting it all in pre." A fold of aces where a re-raise commits the stack is further from that order than the call omahaAcesReraiseWhenCommitted changes.
- No blanket rules: the change is priced on this hand's pot and stacks. No identity key, no unshown card. VPIP floor ruling: a floor limp folds to a raise; such a fold is never touched.

## What was measured (public data only)

In the memory-on replay of the 2,488 public aces decisions graded for omahaAcesReraiseWhenCommitted (Horse cards read only where shown at showdown, 14 days to 2026-11-29), the serving engine folds aces in 33 decisions where the pot-size re-raise puts the stack in or commits it: PLO4 17, PLO5 16; 30 facing a 4-bet or more; 28 heads-up, 5 multiway. Traced decision by decision: 30 come from the V7 preflop intent's "raises >= 3: jam or fold on true premiums" (HorsePreflop: the aces' strength percentile is under the jam and call bars or the call is over 30% of the stack, and neither continue exit applies), 2 from the V38 preflop all-in price refusal. In 30 of the 33 the Horse had itself raised before.

## What it does

`server/src/engine/HorseOmahaAcesCommittedReraise.ts` (`omahaAcesFoldCommittedReraiseRule`), at the wager_rules node right after `omahaAcesCommittedReraiseRule`. A final FOLD of a pair of aces facing two or more raises, heads-up, a raise legal, the opponent with chips behind, where the pot-size re-raise commits the stack (as omahaAcesReraiseWhenCommitted) AND the share of the final all-in pot still to put in, (E - own bet) / (pot + (E - own bet) + (E - his bet)), is at most 0.470: it becomes the raise to the pot-size re-raise (the all-in when that is the whole stack). Only a fold is changed.

Receipt: `omaha_aces_committed_fold_reraise`.

## Prior anchor

None is needed: no opponent statistic is read. The floor 0.470 is the lowest equity of a shown Horse aces hand against the hands people show after re-raising preflop (OMAHA_RAISE_RANGE_COMPOSITION), measured on the 1,248 commit-zone decisions of omahaAcesReraiseWhenCommitted; on the 28 heads-up fold decisions themselves the minimum is 0.512 (median 0.590). With the share to put in at most the floor, EV(re-raise) >= 0.470 x final pot - chips added >= 0 = EV(fold) even if he always calls. Multiway: 0.325-0.486 against two or three such ranges on 5 decisions: not enough for a floor, so multiway is out.

## Grades

GRADES-PLACEHOLDER

## Tests

`server/src/engine/anOmahaAcesFoldReraisesWhenCommitted.law.test.ts`.

## Evidence rows

- Mechanism, scope, receipts, tests: MET (law test).
- Value: see Grades. Live reach: NOT MET (never switched).

## Rollback

`fn_ca_horse_option_switch_set('omahaAcesFoldReraisesWhenCommitted', 'off', ...)` through the delivery path: the fold stands again.

## Replay

- Replay: NOT RUN (pending)
