# Proposal: an "equal" class for replay rows on audited sets that carry prices (2026-12-11)

Status: PROPOSAL for the lane lead's review. This file does not change the switch-on law
(`server/src/engine/EveryHorseOptionRecordsItsReplay.law.test.ts`) or its database rule (migration
`20261201101524_the_horse_option_switch_on_needs_a_server_checked_authority.sql`). The scorer change that measures the
class ships OFF by default and cannot write an authority row (below).

## The problem

The committed scorer (`server/src/benchmark/AuditedDecisionReplay.ts`, verdict-only placed sources) counts every change
away from an action the audit marks CORRECT as "newly wrong". An audit marks an action CORRECT when its EV is within the
node's tolerance of the best action (HVH-TRN2 METHOD section 3: CORRECT iff EV(recorded) >= EV(best) - tol). So a
change from one CORRECT action to ANOTHER action the same audit also prices within tol of its best is counted as a new
mistake, although by the audit's own numbers neither action is a mistake.
Example on HVH-TRN2 (both views): holdemTournamentRejamCallReadsPrecomputedRange scores fixed 1 / newly wrong 7; all
7 are call -> fold where fold is the pack's own best action. The law reads that as "made 7 new mistakes".

## The class (implemented, opt-in: `--equal-within-tol`, `ScoreOptions.equalWithinTol`)

A verdict-only change counts EQUAL, not newly wrong, only when ALL of these hold:

1. the base arm reproduces the recorded action and the audit marks it CORRECT (cls ok);
2. the change is to another action kind (resizes keep the size-band rule; equivalent kinds stay ok-to-ok);
3. the node carries the audit's own prices (`prices`: tol, one-street and two-street EVs, bet/raise grids);
4. under EVERY price model the node carries, the new action is priced and its EV >= (the largest EV the node prices:
   fold / check / call and every grid point) - tol, i.e. the audit's own verdict rule would mark the new action CORRECT.
   An action the prices do not cover (off-grid size, no grid) is never equal. Fixed, still wrong, audit2, packs without
   prices and every other count are unchanged; with the option off every count, row, line and JSON report is unchanged.

## Why this is not a loosening

- The test is the audit's own CORRECT rule applied to the new action with the audit's own frozen prices and tolerance;
  nothing is re-priced, no tolerance is chosen by the lane, and the pack must carry prices frozen before the replay.
- An equal move was never an error by the audit's numbers: counting it as newly wrong charges an option for a move the
  same audit would have passed had the Horse made it at the table.
- Nothing is added to "fixed": equal moves do not offset newly-wrong moves; they are taken out of both sides of the
  comparison. A pack without prices (all HVH48 sets, e.g. HVH48-E) cannot use the class at all.
- The row must show the class (below), so a reviewer always sees how many moves were reclassified and can read the
  committed verdict-only count beside it.

## Proposed law amendment text (for the lead; not applied)

> A Replay row may carry `equal N` only when it is written by the committed scorer with `--equal-within-tol` on a set
> whose nodes carry the audit's frozen prices. Such a row must say `class equal-within-tol` and `priced P of A` (P
> audited decisions carry prices), and must be accompanied, for the same set and arm, by the verdict-only row written
> without the option. The switch-on check then reads newlyWrong of the equal-class row: newlyWrong <= fixed. A row with
> `equal` but without `class equal-within-tol`, or on a set without prices, is malformed. The database rule
> (migration 20261201101524) reads the same fields the same way.
> Until the law and the DB rule are amended by the lead, the scorer refuses `--line` and `--row` together with
> `--equal-within-tol` (exit 2), and `replayBarRows` / `replayBarLine` throw on a report scored with the class.

## HVH-TRN2 rows of the five tournament options, old vs equal class (replays of trn2-score, packs frozen 84b64ccf...)

Default rows were re-scored with this branch and are byte-identical to the committed run reports (10 of 10 JSON
reports) and equal to the rows in the authority files; the HVH48-E row of the robust option (3 / 11) is reproduced and
is unchanged under the class (that pack carries no prices).

| option (arm vs base)                                        | view       | committed: fixed / newlyWrong | equal class: fixed / newlyWrong / equal | changed |
| ----------------------------------------------------------- | ---------- | ----------------------------- | --------------------------------------- | ------- |
| holdemTournamentBlindDefenceIsRobustlyPriced (on vs off)    | restricted | 211 / 52                      | 211 / 14 / 38                           | 356     |
| holdemTournamentBlindDefenceIsRobustlyPriced (on vs off)    | full       | 211 / 10                      | 211 / 2 / 8                             | 356     |
| holdemTournamentBlindDefenceIsPriced (bd vs off)            | restricted | 206 / 92                      | 206 / 38 / 54                           | 488     |
| holdemTournamentBlindDefenceIsPriced (bd vs off)            | full       | 211 / 48                      | 211 / 21 / 27                           | 488     |
| holdemTournamentRejamCallReadsPrecomputedRange (bdrj vs bd) | restricted | 1 / 7                         | 1 / 0 / 7                               | 29      |
| holdemTournamentRejamCallReadsPrecomputedRange (bdrj vs bd) | full       | 1 / 7                         | 1 / 0 / 7                               | 29      |
| satelliteSeatEquityDecidesExactly (sat vs off)              | restricted | 9 / 14                        | 9 / 2 / 12                              | 37      |
| satelliteSeatEquityDecidesExactly (sat vs off)              | full       | 10 / 21                       | 10 / 5 / 16                             | 37      |
| holdemTournamentShortHandedBlindsReadTheOpener (sh vs off)  | restricted | 23 / 52                       | 23 / 10 / 42                            | 90      |
| holdemTournamentShortHandedBlindsReadTheOpener (sh vs off)  | full       | 23 / 21                       | 23 / 2 / 19                             | 90      |

Under the proposed reading every one of the five would pass newlyWrong <= fixed on HVH-TRN2 in both views. That is a
statement about HVH-TRN2 only: the robust option's HVH48-E row (3 / 11, a set without prices) is unaffected, and the
law reads every set's row. Whether a set without prices can be retired node by node is a separate proposal
(2026-12-11-node-supersession-proposal.md).
