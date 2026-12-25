---
group: Over-Calling In PLO
options: [omahaPeoplePriorTurnAddNeedsHisOwnShownBets]
guards:
  [
    aTurnCallThePeopleShareAddsNeedsHisOwnShownBets.law.test.ts,
    aPeoplePriorTurnAddOwnRecordGateIsFast.law.test.ts,
  ]
---

### omahaPeoplePriorTurnAddNeedsHisOwnShownBets (lead-25 plo28, 2026-12-24): the pooled people share added turn calls against bettors it had no record of

- Symptom: with `omahaFacingBetPriorIsPeopleMeasured` on, a Horse turns a turn fold into a call on a share measured on PEOPLE's shown turn bets, whoever bets and whether or not it holds any record of him. Known-card control (Horse-only PLO4/PLO5 cash hands, Dec 16-22 2026, 5,370 hands, every card known): the 105 added turn calls held equity .294 against a price of .311, lost 5.8 +/- 2.0 bb each at plain equity and realised -23.4 +/- 8.0, both halves; the same option's 182 added river calls read +8.2 +/- 6.9, not a proven gain (corrected 2026-12-24: the first figures came from a lane script that read an all-in opponent as folded). Live with a person in the hand: 34 added turn calls -29.5 +/- 10.6.
- Why the Horses did this: the share is the pooled people cell blended with the bettor's own shown bets at 8 pseudo-bets. With no shown turn bet of his on record the share IS the pool, and the pool describes a looser bettor than the one in front of the Horse in most of these hands. Nothing asked whether any evidence about THIS bettor stood behind the added call. The deciding Horse held a median of 20 hands on the bettor at those calls.
- Since when: since the parent's turn price went live (2026-11-27). The cell caused the rollback of 2026-12-08 and came back with the restore of 2026-12-10, because with the parent off the Horses folded 68% of the most frequent bettor's turn bets.
- Which checks missed it, told plainly: (a) the parent's guard sums both streets (+6.5 +/- 15.4 over 77), so the river hid the turn; (b) the parent was graded on hands dominated by one frequent bettor, against whom the record is full and the share is right; the bettors with no record were a minority of that sample and the majority of the table; (c) no known-card control of the ADDED calls by street existed until 2026-12-24.
- Fix: one option, default OFF. An added heads-up turn call needs the bettor's own shown turn bets to number at least the share's own record weight (8); under it the fold before the share stands. No record, no turn add. No constant is fitted; no identity input.
- Guard: `aTurnCallThePeopleShareAddsNeedsHisOwnShownBets.law.test.ts` (115 real turn decisions through the engine's own decide: with no record every added call returns to the base fold and nothing else moves; with eight shown bets installed the call goes on, with three it does not; where it refuses the two-street option is not asked; parent off, false and tournaments change nothing; identity never enters). Cost: `aPeoplePriorTurnAddOwnRecordGateIsFast.law.test.ts`.
- Not answered here: whether the adds it keeps earn, and whether the frequent bettor's record is met often enough to hold the fold rate down; both are bars of its grade (memory-on replay, three arms including the river-only treatment).
- State: ships dark, not graded. Bars hashed before option code (lane `plo-lead16-01BNteGa/plo28/item5/BARS.md`).
