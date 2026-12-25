# omahaObservedManiacBetIsPricedOnHisOwnRecord: Authority For The Live Switch

**Evidence NOT MET (2026-12-17, graded once on bars `plo-lead16-01BNteGa/maniac21/BARS.md`, sha256 3535c1288a6e1705569c0b293b9d6907d1bdae7a102ef381cac7abd76618b26d, hashed before any option code): B2a, B2b and B10 fail. The option changed 95 of 10,276 replayed decisions, all against people: it removed 89 calls that were winning calls on the actual cards (-28.9 +/- 22.9 bb each) and added 6. This file does not authorize switching it on.** Default OFF (read `=== true`), switchable `off / shadow / on_shadow / on`, scopable per game; registered by migration `20261217060344_horse_option_register_observed_maniac_bet_own_record`; it lands as a record. Built and graded by PLO lead-21 worker maniac21.

**State: OFF** (release default: no switch row; never switched).

## The Defect It Was Built For

Owner rule (October 2026): the Horses must recognise in real time a player at 75%+ VPIP who pots and raises every hand, call off lighter, and never raise a hand intending to fold. On Dec 16 2026 one person played 104 PLO4 cash hands at 92% VPIP and 64% preflop raise and won 1,037 bb (761 luck-adjusted), 939 of it without showdown; the Horses folded 61% of turn and 55% of river decisions facing his wagers, in pots they had mostly raised before the flop. Diagnosis (lane `maniac21/DIAGNOSIS.md`; root cause `docs/horse-root-causes.d/the-maniac-read-stopped-at-the-flop.md`): the observed-maniac detector is read before the flop and, after it, only by `maniacCallDown`, whose bet-when-checked-to gate of 0.55 no bettor in the data meets; every turn and river fold was the facing-bet price on people's pooled cell with his own shown-bet cell empty (13 of 22 turn folds, 7 of 11 river folds) and his lifetime HUD record unread.

## What It Does

PLO4/PLO5 cash, turn and river, a Horse heads-up facing the first wager of the street (never a raise). Where the bettor is an observed maniac raiser on his own record (the existing detector: a read that is not the shared presumption, with a maniac raise width) and holds at least 40 lifetime hands in the decision's HUD packet, the non-value share of the facing-bet price is re-derived from his own numbers (`HorseOmahaObservedManiacBet.ts`):

1. his bet frequency on every street of the hand he bet first (HUD `f.cbet`, `t.barrel`, `r.barrel`, `<s>.betCk`, shrunk to people's rate) over people's rate of the same statistic; the product is his chain, and his value share is people's divided by the chain;
2. where his 72-hour shown-bet cell is empty, his lifetime shown wagers of the street (HUD `sd.strong.<s>`) against people's rate in the same unit; it can raise the share no further than the chain does.

The result multiplies the served share through the people prior's own `ratioScale`. Call or fold, both ways; never a raise. Preflop width decides only whether the detector looks at him. No identity input (law `anObservedManiacBetIsPricedOnHisOwnRecord`). PLO6 (the owner's "PLO6 is separate": one 66-hand session in the data, and the folds there were right), the flop (no exact-hand flop price is live), raises, multiway pots, tournaments and Hold'em are untouched. Receipts: `omaha_observed_maniac_bet_seen`, `_priced`, `_share_raised`, `_share_lowered`, `_thin_record`. Per hand: `omaha_observed_maniac_bet_changed` names, at the change site, every decision the option changed (the action the served price gives, then the action taken).

## Grade (one build, one grade; engine f648628fb769, 2026-12-17 12:06 AM Chicago)

Grade set 1: the 48 sessions of Nov 20 to Dec 16 2026 that meet the rule written before the build (one person, one game, 40+ hands, VPIP 75%+, bet/raise share 35%+), other than the Dec 16 diagnosis session: 1 PLO4, 46 PLO5 (40 by the most frequent PLO5 person), 1 PLO6; 10,124 hands, 10,276 Horse flop/turn/river decisions facing a wager. Off arm = the live switch rows; memory on; bet-read record restarted at the 113 engine boots; as-of lifetime HUD; seeds 1, 7, 42. Value on both players' actual cards: river exact; turn with the equity multiplied by 0.70.

| Bar                           | Recorded                                                                                                                                                                                                                                                                                | Verdict  |
| ----------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- |
| B0 flag-off                   | `horse-flag-off-check --set full`, base 33e864526fe: 0 differences in 34,254 decisions                                                                                                                                                                                                  | PASS     |
| B1 scope                      | 95 changed decisions: all PLO5 cash turn or river, heads-up, first wager, with the option's receipt; 0 at PLO6, flop, raise or multiway nodes; the two identity laws unchanged and passing; the new law: 36 spots x 6 markings decide the same                                          | PASS     |
| B2a chips against people      | 95 valued of 95: sum -2,595.5 bb, mean -27.3 +/- 22.0 bb. Added calls 6: -4.7 +/- 81.8. Removed calls 89: -28.9 +/- 22.9 (turn 29: +8.5 +/- 11.3; river 60: -46.9 +/- 33.4)                                                                                                             | **FAIL** |
| B2b without the top person    | 11 changed (all removed calls): sum -132.3 bb, mean -12.0 +/- 31.0                                                                                                                                                                                                                      | **FAIL** |
| B2c at least 20 changed       | 95                                                                                                                                                                                                                                                                                      | PASS     |
| B3 value bettor not paid off  | simulated, 2,000 spots: 0 calls added (1,256 folds stand)                                                                                                                                                                                                                               | PASS     |
| B4 gains against a maniac     | simulated, 2,000 spots: 359 calls added (28.7% of 1,250 folds), +51.1 +/- 4.9 bb each on his actual cards                                                                                                                                                                               | PASS     |
| B5 two-way                    | simulated value bettor: share at or below people's at 1,888 of 1,888 priced spots; 250 calls removed, their EV(call) -30.2 +/- 3.6 bb                                                                                                                                                   | PASS     |
| B6 no raise intending to fold | re-raised pots, turn/river first wagers: facing the qualifying person the on arm folds 42.8% (off 40.2%), n 1,068; facing every other bettor 52.7%, n 91; difference -10.0 +/- 5.4 points                                                                                               | PASS     |
| B7 speed                      | cost law ratio 0.98 (telemetry off), 0.97 (on), limit 3; replay at 2,118 receipt nodes: on 3.98 ms, off 4.18 ms; largest on minus off 4.5 ms                                                                                                                                            | PASS     |
| B8 audited replay             | three rows below: fixed 0, newly wrong 0 on each. Vacuous: that harness installs no HUD packet, so the option reads a thin record and cannot act                                                                                                                                        | PASS     |
| B9 determinism                | 0 of 95 changed decisions split over the seeds; a second run gives the same 95 and no differing decision                                                                                                                                                                                | PASS     |
| B10 calibration               | 2,111 receipt nodes with both hands known: the Horses' equity against the bettor's actual cards 0.396 +/- 0.008; model win probability on 0.326, off 0.340 (turn: actual 0.415, on 0.337, off 0.344; river: 0.360, 0.305, 0.332). The on arm is further from the cards than the off arm | **FAIL** |

Reading. The simulated bars pass because a simulated maniac bets far more often than people and a simulated value bettor shows only strong hands. The real bettors who meet the detector do neither: their own bet frequencies given the action sit at people's (the most frequent PLO5 person is most of "people" in PLO5), and what they show when called is as strong as people's or stronger. So on their own measured postflop numbers the option lowered the non-value share at 1,630 of 2,118 priced decisions and folded 89 hands the Horses were right to call. What distinguishes these bettors is preflop width, which the bars forbid as a price on its own. B10 says where the chips are: against these bettors the price the Horses already use puts the win probability at 0.340 where the cards say 0.396 (7 standard errors, turn mostly). That gap is in people's turn cell itself, not in the bettor's own record, and it is the next thing to measure.

## After The Grade: The Per-Hand Receipt (2026-12-17)

The graded build fired day counters only. The per-hand rule receipt `omaha_observed_maniac_bet_changed` was added afterwards at the change site (law `aLaneOptionNamesItsChangesPerHand`): with telemetry armed and the share moved, the same price is run once more with the option off (telemetry suspended, RNG position restored) and a different verdict is named in the hand. It decides nothing: the grade job replayed on the build with the receipt gives the same action and amount on every seed of both arms at all 10,276 decisions (0 differing), the same 95 changed decisions, each carrying the receipt, and no receipt on an unchanged decision; the flag-off check against merged main reads 0 differences. The verdict above is unchanged.

## Prior anchor

- Baseline: equilibrium, as `omahaFacingBetPriorIsPeopleMeasured` anchors the cell (unchanged).
- Population weight: people's measured cell of the street and size (unchanged); people's rates of the bet statistics and of shown-strong wagers measured on people only, Nov 20 to Dec 17 2026 (`OBSERVED_MANIAC_BET_PEOPLE`, with counts).
- Own record: the bettor's lifetime-and-recent HUD statistics of this hand's streets, and his lifetime shown wagers where the 72-hour cell is empty.
- No unshown cards: public actions and showdown reveals only.

## Watch And Rollback

- Not to be switched: Evidence NOT MET.
- Forward grade (grade set 2, hands from 2026-12-16 11:44 PM Chicago on): lane script `maniac21/job/forward.sh`, which refuses below 30 changed decisions against people or 10 without the top person.
- If ever on: any receipt outside PLO4/PLO5 cash turn and river, a decision over 50 ms, or its changed decisions against people below zero by 2 SE once there are 20, rolls it back.

## Replay

- Replay: fixed 0; newlyWrong 0; changed 0; unchanged 3280; unjudged 0; set HVH48-A; scorer 6f27c1c445e; source placed verdict-only; arm on vs off; replayed 3280 of 3280
- Replay: fixed 0; newlyWrong 0; changed 0; unchanged 3763; unjudged 0; set HVH48-B; scorer 6f27c1c445e; source placed verdict-only; arm on vs off; replayed 3763 of 3884
- Replay: fixed 0; newlyWrong 0; changed 0; unchanged 2734; unjudged 0; set HVH48-D; scorer 6f27c1c445e; source placed verdict-only; arm on vs off; replayed 2734 of 3891

The three rows read 0 changed: the audited node replay installs no lifetime HUD packet, so the bettor's record is thin there and the option cannot act. They are recorded as the repository scores them and prove nothing about the option beyond "no change without a record". Its grade is the memory-on real-node replay in the Grade table.

## Off Status

- Off status: needs a test. New bars, written and hashed before any forward hand is read, that price the folds it turns into calls without cards nobody showed. The forward job maniac21/job/forward.sh has been held since 2026-12-22: its bars B2 and B10 price those folds on the person's own cards, which a Horse audit may use only when they were shown. The first grade failed B2a, B2b and B10.
