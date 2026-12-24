# omahaPeoplePriorTurnAddNeedsHisOwnShownBets: Authority For The Live Switch

**State: OFF** (ships dark; default OFF in source, read `=== true`). **Evidence NOT MET: not graded yet.** Bars written and
hashed before any option code and before any window hand (lane `plo-lead16-01BNteGa/plo28/item5/BARS.md`, sha256
`a7f39405772ac004...`, full digest in the lane's `BARS.sha256`). Grade window: hands dealt from 2026-12-26 00:00 Chicago.
This file does not switch anything on.

Built 2026-12-24 by the PLO / NLH strategy lane, lead-25 worker plo28, on the owner's orders: 2026-11-17 (verbatim)
"there should not be any blanket rules ... they must all be done by math, gto, players hand or preceived range of hands as
well as the opponents range of hand, equity, EV etc."; 2026-12-22 (verbatim) "HE HAS SAID THAT TO ME AND I'VE TOLD YOU THAT
WAS A LEAK BEFORE"; and the lead's order of 2026-12-24 after the known-card control: on the turn the bettor's own shown
record carries the added call, with "no turn add" as the floor case.

- Off status: booked 2027-01-04. plo28/item5/RUN-GRADE.sh (bars plo28/item5/BARS.md, hashed before the code): not graded; its window opens 2026-12-26 00:00 Chicago; a memory-on replay of the people leg only, so the known-card bars still need their own read before this option can claim its evidence; the last read day is 2027-01-18.

## The Defect It Answers

`omahaFacingBetPriorIsPeopleMeasured` (ON) prices a heads-up turn bet on a share measured on people's shown turn bets and
applies it to every bettor, with or without any record of him. Root cause:
`docs/horse-root-causes.d/the-pooled-people-share-added-turn-calls-against-bettors-it-had-no-record-of.md`.

## What It Does

PLO4/PLO5 cash (tables and Lightning), one board, high only; heads-up; the TURN; a call that leaves chips behind; the
parent option on. In `omahaFacingBetEvCount` (HorseLogic), right after the verdict on the people-measured share and BEFORE
the two-street option:

- It acts only where that verdict is a CALL and the verdict on the reads before the share is a FOLD.
- It reads one number the share already computed: how many of the bettor's own shown turn bets of this size and line the
  engine's bet-read record holds (`OmahaPeoplePriorShare.shown`).
- At `OMAHA_PEOPLE_PRIOR_RECORD_BETS` (8) or more, his own bets outweigh the pooled cell in the share: the call goes on as
  today (`omaha_people_prior_turn_add_own_record_kept`). Under it the call rests on the pool alone: the fold before the
  share stands (`omaha_people_prior_turn_add_own_record_refused`, the per-hand receipt).

Floor case: no record, no turn add; on the turn that is the river-only treatment. Fold-to-call adds only. Untouched: the
river, a final call, calls the earlier reads make, call-to-fold changes, raises, multiway pots, the line-split turn cell,
PLO6, hold'em, tournaments. No person/Horse input, no account, no name, no random draw, no new constant.

One owner per decision: where this option refuses, `omahaPeoplePriorTurnCallIsPricedOverTwoStreets` is not asked and writes
nothing; where it lets the call through, that option (if on) prices it next under its own receipt.

## Prior anchor

- Baseline: the verdict on the reads before the people-measured share. A refused add returns exactly to it.
- Population weight: the share's own, `OMAHA_PEOPLE_PRIOR_RECORD_BETS` = 8 pseudo-bets of the pooled cell against his record.
- Own record: the bettor's shown turn bets of the cell, as the share read them (the engine's bet-read record).
- No unshown cards: public shown bets only, counted the same for every bettor.

## Evidence

Development data only (in sample, not the grade).

- Known-card control, Horse-only PLO4/PLO5 cash hands Dec 16-22 2026, 1 hand in 12 by id (5,370 hands): the share's 104
  added turn calls held equity .295 against a price of .311; call minus fold -5.2 +/- 2.0 bb at plain equity (halves -4.5
  and -5.8), realised -27.4 +/- 7.0 (halves -18.9 and -35.9). Its 172 added river calls: +14.1 +/- 7.0 at the actual cards.
- Corrected 2026-12-24 (the line above came from a lane-side builder that read an all-in opponent as folded; the engine was
  never affected): added turn calls n 105, -5.8 +/- 2.0 bb at plain equity (halves -4.5 and -7.1), realised -23.4 +/- 8.0;
  added river calls n 182, +8.2 +/- 6.9 at plain equity, realised +10.3 +/- 6.2. These replace the figures above.
- Live, hands with a person, Dec 14-24: 34 added turn calls -29.5 +/- 10.6 with all-in luck removed; 14 against a person's
  bet -34.7 +/- 17.5 (no cards).
- The deciding Horse held a median of 20 hands on the bettor at those calls (16 of 57 under 8 hands), so the share was the
  pooled cell in most of them.
- Not shown yet: what the adds it KEEPS (count met) are worth; that against the most frequent bettor the count is met often
  enough to keep the Horses from folding 68% of his turn bets again (the Dec 8-10 window). Both are bars of the grade, and
  both need the memory-on replay.

## Replay

- Replay: NOT RUN (not graded: the grade window opens 2026-12-26 00:00 Chicago; the grade is the lane's memory-on replay with three arms: production, this option, and the river-only treatment)

## Tests

`server/src/engine/aTurnCallThePeopleShareAddsNeedsHisOwnShownBets.law.test.ts`,
`server/src/engine/aPeoplePriorTurnAddOwnRecordGateIsFast.law.test.ts`.

## Watch And Rollback

- Any receipt of the option outside a PLO4/PLO5 cash heads-up turn decision, any fold-to-call change, any change with the
  parent off, or the Horses' fold rate to a frequent bettor's turn bets rising toward the parent-off rate: roll back.
- `node scripts/ops/horse-option-switch.mjs set omahaPeoplePriorTurnAddNeedsHisOwnShownBets off --rollback --reason <text> --authority <ref> --changed-by <actor>`. Off is the parent's own price.
