# The three-count Replay row: what was withdrawn, what the independent check found, and who it touches (2026-12-13)

Lane lead-20, worker law20. This page goes with the amendment of the replay law (`server/src/engine/EveryHorseOptionRecordsItsReplay.law.test.ts`, rule 5). The amendment converts no row and changes no option's status. Times are Chicago time.

## What was withdrawn

On 2026-12-11 the re-judging in `docs/audits/2026-12-11-opener-response-cell-rejudging/` (#13210) reported that the 11 newly-wrong HVH48-E decisions of `holdemTournamentBlindDefenceIsRobustlyPriced` clear "11 of 11" in the restricted view once the opener's answer to an all-in is read by price and position. The lead withdrew that claim on 2026-12-13. Its measurement is reproduced and is correct for the window it used; the claim drawn from it is wider than the measurement.

## What the independent check found

Lane record `plo-lead16-01BNteGa/bdverify20` (finished 5:09 PM on 2026-12-13; plan sha256 `087d5088b35a6b539eb89e1eacddbc4e588312fed1ae6c320cc71aca24a64342`, hashed before any verdict; one judging run; 236,289 parsed tournament hands, 18,689 all-in answers).

| population the opener's answer is measured on                         | view       | cleared | depends | not cleared |
| --------------------------------------------------------------------- | ---------- | ------- | ------- | ----------- |
| today's opponents (all of 2026-11-07 to 12-11, 99% of it after 11-29) | restricted | 8       | 3       | 0           |
| today's opponents                                                     | full       | 3       | 5       | 3           |
| the opponents who played the HVH48-E hands (before 2026-11-22)        | restricted | 2       | 3       | 6           |
| the opponents who played the HVH48-E hands                            | full       | 0       | 5       | 6           |

- The 2026-12-11 table was measured entirely after `holdemTournamentAllInCallIsPriced` went live (2026-11-22, 7:25 PM). Before it, Horse openers folded to an all-in priced under 0.36 on 58% to 67% of occasions (48 players); from 11-29 on, 2.7% to 4.7%. The HVH48-E hands were played on 11-17 to 11-19.
- The three "depends" decisions on today's opponents: two where a person opened and the cell holds one player, one where the all-in is priced +0.71 against a call at +0.62 and fails two standard errors down.
- The cells before 11-22 are thin (12 to 51 players); "not cleared" there is a statement about the central value of a small sample.
- The check was not lenient: a placebo all-in on 175 decisions the audit accepts as folds cleared 48%, under its 60% bar.
- Per-decision retirement of the 11 verdicts (the 2026-12-11 supersession proposal) is not pursued: its condition that the option's action shows a realised gain is unmet on 8 of the 11.

## What is supported

By the lead's ruling of 2026-12-13 on that record: on none of the 11 decisions is the option's action priced worse than the recorded action (better 4, equal 5, not priced 2, worse 0), and the six fold-to-call decisions are within -0.06 to +0.20 big blinds of folding under the HVH48-E audit's own model. They sit in "newly wrong" because the scorer had no class for a change between two actions the audit accepts. The earlier re-adjudication with the HVH-TRN2 method (lane record `evidence2`, 2026-12-11) read the same 11 as 7 equal, 4 better, 0 worse.

## Why the equal class is the narrow fix

- It adds no judgement. The test is the audit's own CORRECT rule (price within the node's tolerance of the best priced action) applied to the new action with the audit's own frozen prices. The tolerance is a field of the audit set's node.
- It moves nothing into "fixed". Equal moves leave "newly wrong" and are counted on neither side; the pass condition is unchanged.
- It edits no frozen verdict, retires none, and re-measures no opponent. The alternatives on the table did: a corrected response cell re-prices the set from a later window, and per-decision retirement removes verdicts.
- It cannot be typed. The row needs a scorer-written receipt that the build recomputes, the original two-count row beside it, a dated lead ruling and an independent review.

## Who it touches: every run row on origin/main `5b0f9624df`

221 run rows in 103 option files. 181 already have newly wrong not above fixed: the pass condition reads them the same with or without the class. 40 rows in 25 option files have more newly wrong than fixed. For each, what a three-count row would do if one were adopted (none is adopted here):

| group                                            | rows | what a three-count row would do                    |
| ------------------------------------------------ | ---- | -------------------------------------------------- |
| A. set carries no prices (every HVH48 set)       | 23   | nothing: the scorer refuses to write one           |
| B. HVH-TRN2, equal count measured (#13169)       | 5    | would pass                                         |
| C. HVH-TRN2, fixed 0                             | 4    | still fails: a row that fixed nothing never passes |
| D. HVH-TRN2, equal count not measured            | 2    | unknown; bound below                               |
| E. PLO hand-audit sets, equal count not measured | 6    | 2 still fail (fixed 0); 4 unknown; bounds below    |

Group B (the only rows known to change reading):

| option                                         | set                 | committed fixed / newly wrong | with the class fixed / newly wrong / equal | the option's file as a whole                                                                          |
| ---------------------------------------------- | ------------------- | ----------------------------- | ------------------------------------------ | ----------------------------------------------------------------------------------------------------- |
| holdemTournamentRejamCallReadsPrecomputedRange | HVH-TRN2 restricted | 1 / 7                         | 1 / 0 / 7                                  | still fails: its HVH48-E row is 0 / 3 on a set without prices                                         |
| holdemTournamentRejamCallReadsPrecomputedRange | HVH-TRN2 full       | 1 / 7                         | 1 / 0 / 7                                  | same                                                                                                  |
| holdemTournamentShortHandedBlindsReadTheOpener | HVH-TRN2 restricted | 23 / 52                       | 23 / 10 / 42                               | every row would pass; its own real-hand grade is NOT MET for another reason (it never folds heads-up) |
| satelliteSeatEquityDecidesExactly              | HVH-TRN2 restricted | 9 / 14                        | 9 / 2 / 12                                 | every row would pass the replay condition                                                             |
| satelliteSeatEquityDecidesExactly              | HVH-TRN2 full       | 10 / 21                       | 10 / 5 / 16                                | same                                                                                                  |

Rows that already pass and would only show a different split: `holdemTournamentBlindDefenceIsRobustlyPriced` HVH-TRN2 restricted 211 / 52 (211 / 14 / 38) and full 211 / 10 (211 / 2 / 8); `holdemTournamentBlindDefenceIsPriced` HVH-TRN2 restricted 206 / 92 (206 / 38 / 54) and full 211 / 48 (211 / 21 / 27); `holdemTournamentShortHandedBlindsReadTheOpener` full 23 / 21 (23 / 2 / 19).

Group C: `holdemTournamentAllInIsPricedOnOpponentPrizeEquity` HVH-TRN2 restricted 0 / 2 and full 0 / 1; `holdemTournamentPrizePressureIsPricedPerDecision` restricted 0 / 3 and full 0 / 2.

Group D (not re-scored; the replay outputs were not at hand): `horseCoreEvIsDeterministic` HVH-TRN2 restricted 3 / 27 (would pass only if at least 24 of the 27 are equal) and full 14 / 18 (at least 4 of 18). Its three HVH48 rows are in group A, so the file fails either way.

Group E (sets placed before the placer carried prices; a three-count row needs the set re-placed with the audit's prices and the replay re-scored): `omahaFacingBetPriorIsPeopleMeasured` 0 / 1 and `omahaFlopTurnBluffIsLinePriced` arm L4 daily 0 / 2 still fail (fixed 0). Unknown: `omahaFlopTurnBluffIsLinePriced` arm L daily 1 / 16 (needs at least 15 equal) and Nov 20-24 27 / 28 (at least 1); `omahaFlopTurnBluffRollIsPriced` arm LF daily 8 / 18 (at least 10); `omahaPreflopReadIsPricedFromLifetime` tier A 2 / 6 (at least 4).

Group A, by option (fixed / newly wrong): `holdemCashAdaptationParityIsPriced` 1 / 11; `holdemFacingBetIsPlannedOnOwnEvidence` 0 / 1; `holdemTournamentBlindDefenceIsPriced` HVH48-E 7 / 59; `holdemTournamentBlindDefenceIsRobustlyPriced` HVH48-E 3 / 11; `holdemTournamentRejamCallReadsPrecomputedRange` HVH48-E 0 / 3; `horseCoreEvIsDeterministic` 1 / 7, 0 / 7, 1 / 19; `horseEstimatesAreSeededPerNode` 10 / 36, 2 / 37, 8 / 30; `omahaBluffIsPricedAgainstTheTarget` 0 / 48; `omahaFacingBetValueShareIsMeasured` 15 / 18; `omahaMultiwayIsPricedInTournaments` 5 / 16; `omahaMultiwayValueBetIsPriced` 0 / 6; `plo6EquityBudgetIsMeasured` 10 / 98; `plo6FacingBetIsLinePriced` 12 / 101; `plo6FacingBetIsPricedV2` 25 / 30; `plo6RiverBluffIsPricedOnPeopleFoldsV2` 0 / 5; `preflopDecisionIsDeterministic` 0 / 9, 0 / 8, 1 / 9; `v72DefenceByOpener` 0 / 54.

What follows for the option this started from: `holdemTournamentBlindDefenceIsRobustlyPriced` is not unblocked by this amendment. Its HVH-TRN2 rows pass already. The row that holds it at "Evidence NOT MET" is HVH48-E (3 / 11), and HVH48-E carries no prices, so the scorer cannot write a three-count row for it. A three-count HVH48-E row needs the set placed again with the audit's own prices and tolerance, frozen and hashed in the audit's record, by someone who owns no option. That is not done here.

## The era caveat

An audit set judged against a population that has since changed is a weaker forward gate. HVH48-E was played before 2026-11-22; the opponents an option meets now answer an all-in differently. The independent check shows the same 11 decisions read 2 cleared on the earlier population and 8 on today's. The three-count row does not address this: it reclassifies moves the audit itself accepts, on the audit's own prices, and says nothing about whether those prices still describe today's opponents. A row that passes on an older set is weaker evidence about the future than the same row on a current one, and the replay law does not yet date a set against the switches that came after it.
