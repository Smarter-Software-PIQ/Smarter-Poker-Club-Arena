# omahaFacingBetTablesArePerPlayer: Authority For The Live Switch

**Evidence NOT MET for PLO4; Evidence NOT MET for PLO5 (2026-12-09: graded once against the pre-registered bars).** **State: OFF (registered by migration 20261209002411; no switch row).** Game scope: `horse.omahaGameScope.omahaFacingBetTablesArePerPlayer` (0 both, 4 PLO4 only, 5 PLO5 only). NLH, PLO6 and tournaments: not in scope. It may go to shadow or on only after a grade is MET for that game; the grade's bars were written and hashed before the build (lane folder plo-lead16-01BNteGa, people-calls worker, BARS.md, sha256 f9057456d785...).

Built 2026-12-08 by PLO lead-16 worker people-calls (Claude session 01BNteGaom7BMrGxsikVsRt3; lane record: worker folder people-calls, LOG.md and GRADE.md), on the head of omahaPeopleTablesArePerPlayer (#12996, 7db73953ab8f): its estimator, its fitted `*.perPlayer.data.ts` tables and its one door are reused unchanged. Default OFF (read `=== true`), switchable `off / shadow / on_shadow / on`, scopable per game.

- Replay: NOT RUN (server/scripts/audited-decision-replay.ts was not run for this option; its one grade audited every changed decision of a memory-ON replay with the repository PLO hand audit instead (fixed 34 / newly wrong 22 PLO4, 106 / 63 PLO5), see What Was Measured)

## The Defect It Answers

The facing-bet people table and its hidden, river pot type, turn pot type and turn line splits set the bettor's non-value share in every priced call verdict, and in PLO5 they were 60-89% one person's bets: river heads-up big bet bluff share .261 pooled against .203 without him. #12996 switched every people table to its per-player fit and failed in PLO5 on the other side (the per-player fold tables gave up profitable Horse river bets). This option takes only the call side. Root cause: docs/horse-root-causes.d/the-horses-priced-every-persons-bet-with-the-top-players-bluff-share.md.

## What It Does

PLO4/PLO5 cash (tables and Lightning, the Omaha option game scope), postflop decisions that FACE A BET (chips to call > 0, `omahaDecisionFacesABet`). `HorseLogic.decide` opens the door's 'facing' frame: the call-pricing doors (facing-bet bettor cells, record references, river regions, flop cells, caller width and multiway continue cells; hidden, river pot type, turn pot type with its paired river, turn line) serve the per-player tables; the fold doors that price a Horse bet (people's heads-up fold to an opening bet, multiway river fold, fold to a raise) serve the live tables. A decision that does not face a bet, or a nested decision without the option, runs with the frame closed. Raise-fold is excluded, not reconstructed: it prices the Horse's raise (a bet-pricing table), so #12996's raise-fold generator gap does not reach this option. Off: no frame (flag-off 0 differences). Both directions. No identity, no unshown card, no draw.

Per-hand receipt `omaha_facing_bet_tables_per_player_changed` (option off action > option on action), the off decision made on the rewound RNG with telemetry suspended. Guards: `server/src/engine/theFacingBetTablesArePerPlayerOnlyWhenFacing.law.test.ts`, `server/src/engine/theFacingBetTablesPerPlayerChangeRealDecisions.law.test.ts`, `server/src/engine/theFacingBetTablesPerPlayerAreFast.law.test.ts`, with #12996's `server/src/engine/thePeopleTablesAreFittedPerPlayer.law.test.ts`.

## What Was Measured

Graded once, 2026-12-09 00:31-01:14Z, on head 4625ffbac929 against the pre-registered bars (sha256 f9057456d785...), never loosened. Instrument: #12996's memory-ON strict-causal replay and data (every postflop PLO4/PLO5 cash Horse decision with a person live, seeds 1/7/42, fit-window traffic bands), production switch rows read at grade time (108 rows); unseen Dec 1 - Dec 8 21Z 6,431 decisions plus the in-sample extension back to Oct 27, 71,477 decisions. Changed decisions: PLO4 63 (23 against the top player, 40 against everyone else), PLO5 213 (167 / 46), every one facing a bet. Audit = the repository PLO hand audit at the built head, own cards only (259 of 276 priced).

| Bar                                            | PLO4                                                          | PLO5                                                           |
| ---------------------------------------------- | ------------------------------------------------------------- | -------------------------------------------------------------- |
| F1 flag-off (absent and off)                   | PASS 0 of 34,254 each                                         | PASS                                                           |
| C1 cost                                        | PASS: median on/off 1.81, worst case 0, p99 20.50 vs 10.14 ms | PASS                                                           |
| L1 law (all five mutations fail it)            | PASS                                                          | PASS                                                           |
| R1 without the top player, n >= 30             | NOT MET (thin): -48.78 +/- 54.78 bb, n 2                      | NOT MET (thin): +5.61 +/- 13.70 bb, n 9                        |
| R2 the top player                              | PASS: n 4 (report only); audit fixed 16 / newly wrong 5       | PASS: +7.11 +/- 16.52 bb n 28; audit fixed 88 / newly wrong 48 |
| R3 audit                                       | PASS: fixed 34 / newly wrong 22; no judged cell               | PASS: fixed 106 / newly wrong 63; no judged cell               |
| S1 / S2 / S3 synthetic bettors (ON-OFF bb/100) | PASS +0.01 +/- 4.31 / +5.24 +/- 5.73 / +1.85 +/- 2.88         | PASS -2.15 +/- 3.98 / +0.88 +/- 5.36 / -4.25 +/- 4.27          |
| P1 receipt on every change                     | PASS 63 / 63                                                  | PASS 213 / 213                                                 |
| DIR-a mostly call to fold against others       | FAIL: call to fold 8, fold to call 31 of 40                   | FAIL: call to fold 13, fold to call 33 of 46                   |
| DIR-b realised against others, n >= 30         | NOT MET (thin): n 2                                           | NOT MET (thin): n 9                                            |
| DIR-c only facing decisions change             | PASS 276 / 276                                                | PASS                                                           |

What failed: the direction. The per-player call-side tables make the Horses call MORE against everyone other than the top player, not less. They are not "the tables without him": each person is shrunk toward his family parent, which raises the non-value share in cells the pooled table had low (facing a raise: turn heads-up .223 to .291, river heads-up .266 to .308; small bets), while the one cell the owner's example names (river heads-up big bet, .261 pooled) moves only to .218. Against everyone else: flop heads-up big bets fold to call 28 (audit 22 fixed, 0 newly wrong); river fold to call 16 against call to fold 2, 8 of them facing a raise (audit 1 fixed, 12 newly wrong); turn multiway big bets call to fold 11 (the intended direction). Sample: valued changed decisions against everyone else are n 2 (PLO4) and n 9 (PLO5), as the bars predicted before the build.

## Off Status

- Off status: dead. Its one grade (2026-12-09) was NOT MET in both games.
