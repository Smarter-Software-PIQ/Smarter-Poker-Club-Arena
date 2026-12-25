# Lane grades re-checked with the bet record the engine really holds (records only, no behaviour change)

2026-12-11, PLO lane worker mismatch19 for lead-19 (lane folder plo-lead16-01BNteGa/mismatch19, LOG.md).

## Why

Live engine workers rebuild their per-player bet record at every engine boot from the 72 hours before the boot
(HorseExploitHydrator), then learn each finished hand. The lane's offline replays held a much longer record that never
restarted (about 20 days for the guard replay, the whole export for the day-rule replays). PR #13203 added
`--betread-boots` to `horse-memory-replay.ts`; with it, the guard replay of Dec 11 matched the live action on 34 of 34
changed decisions (the 20-day record had 9 "calls" the live Horses never made).

Every lane grade since Dec 10 that replayed people hands without boots was re-run ONCE, with its own checkout, inputs,
seeds, audit and scorer, and its bars unchanged; the only difference is the record restarting at the real engine boots
(engine_lifecycle_logs, 90 boots from Nov 20 2:08 AM CST). Each re-run that could be controlled was controlled: the
same tool with boots off reproduces the graded output. A changed verdict is reported here, not acted on.

## Results (old -> with real boots)

| Grade                                                                              | Decisive bar(s)                                           | Old                                                                                                                           | With boots                                                                                                                                                                          | Verdict                                                                                                                |
| ---------------------------------------------------------------------------------- | --------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| Daily guard read, over-fold option (Dec 11 9:42 AM)                                | rollback trigger: 2 SE below zero over >= 30              | 31 added calls vs people, +29.1 +/- 35.1 bb (9 of them never happened live)                                                   | 25 added calls vs people, all realised, +22.1 +/- 46.6 bb; without the top person 1 (-11.4); vs Horse bettors 9, -10.8 +/- 11.5                                                     | no trigger, unchanged                                                                                                  |
| #13120 turn all-in call is final                                                   | changes, valued added calls, hindsight without top        | live 8 changes, -30.11 +/- 9.85 (n 5), without top 0 fixed / 4 newly wrong; pm 5 changes, -18.52 +/- 6.43 (n 2)               | identical                                                                                                                                                                           | NOT MET stands                                                                                                         |
| #13074 defend-v2 (shown-strength defence)                                          | live state B3 / B3r / B6                                  | B3 59/93, B3r 100/129, B6 +31.29 +/- 16.54 (n 199), A2 -9.10 +/- 7.92 (n 105)                                                 | identical                                                                                                                                                                           | NOT MET stands                                                                                                         |
| #13074 defend-v2, people-prior-on state                                            | B3, B3r, B6                                               | B3 34/37 FAIL, B3r 73/56 +354.6, B6 -18.14 +/- 22.63 (n 98) FAIL                                                              | B3 36/28 PASS, B3r 90/49 +753.9, B6 -54.18 +/- 24.83 (n 103) FAIL                                                                                                                   | moves; NOT MET stands (live-state fails unchanged)                                                                     |
| #13058 defend-v1 (defend at indifference)                                          | live state B3 / B3r / B6 / B8                             | B3 74/112, B3r 239/347, B6 +29.41 +/- 14.03 (n 250)                                                                           | identical (live state reads no bet record)                                                                                                                                          | NOT MET stands                                                                                                         |
| #13058 defend-v1, people-prior-on state                                            | B3, B3r, B6, B8                                           | B3 26/31 FAIL, B3r 82/166, B6 +18.27 +/- 28.15 (n 77) PASS, B8 OFF 28 / ON 33                                                 | B3 24/18 PASS, B3r 109/153, B6 -40.84 +/- 26.69 (n 78) FAIL, B8 OFF 32 / ON 33                                                                                                      | moves; NOT MET stands                                                                                                  |
| Dec 10 restore of omahaFacingBetPriorIsPeopleMeasured (woowoo-now, 54 added calls) | restore justified if net > 2 SE under the current mix     | 54 added calls vs the top PLO5 player (34 turn, 20 river), 2 live calls removed; +2,981 +/- 934 (mix as of Dec 10 3 PM, n 41) | 38 added (19 turn, 19 river + 2 already called), 0 removed; +2,064 +/- 563 under today's mix (n 89); Dec 1-3 mix +3,056 +/- 478; Dec 4-rollback mix +325 +/- 549 (was -332 +/- 631) | STANDS (+3.7 SE)                                                                                                       |
| #13060 river-only people prior                                                     | B4 hindsight, B5 valued chips                             | B4a 48/137, B4c 37/117 FAIL; B5 total +78.90 +/- 29.28 (n 98)                                                                 | B4a 48/139, B4c 37/119 FAIL; B5 total +76.82 +/- 28.74 (n 100), all B5 parts still PASS                                                                                             | NOT MET stands (its own replay already rebuilt daily: 20 rebuilds vs 59 at real boots)                                 |
| Trap test (check nut-class hands to the top person)                                | go bar: validated gain beyond 2 SE, judgeable without him | river +0.081 +/- 0.059 pot/spot (n 78, 1.4 SE); without him not judgeable                                                     | river +0.163 +/- 0.066 pot/spot (n 68, 2.5 SE, ~+15.9 +/- 6.5 bb); sensitivity +0.041 -> +0.128 +/- 0.073 (1.75 SE); without him 8 -> 1 spot, not judgeable                         | gain now beyond 2 SE on the main measure; test still FAILS (without him not judgeable, one player is the whole sample) |
| The 51 still-folds of the guard ledger's 78 off-price folds                        | which folds stay folds with the option on                 | ON still folds 51 (flop 25, turn 16, river 10); 3 proven wrong beyond 2 SE                                                    | ON still folds 53 (flop 25, turn 19, river 9); 3 turn calls become folds, the Dec 10 12:19 PM river fold becomes a call; proven misses 3 -> 2                                       | conclusion stands                                                                                                      |

"Old" for the two defend grades' people-prior-on state and for #13060 used the graded replay's record; for #13060 and
the trap test the control (boots off) reproduced the graded output line for line.

## What it means

- No verdict flips. Two bars inside NOT MET grades move across their line (defend-v1/v2 hindsight B3 pass, defend-v1
  B6 fails), and the trap test's main gain crosses 2 SE, but every grade's decisive failure is unchanged.
- With the record the engine really holds, the people prior calls more (OFF-arm fold share 0.563 -> 0.525 on
  defend-v2, 0.579 -> 0.545 on defend-v1), and against the top PLO5 player the over-fold option adds fewer calls than
  the long record suggested (38 not 54 in the restore window; 25 not 31 in the Dec 11 guard read).
- Any future grade or guard read that replays people hands must pass `--betread-boots` (PR #13203) or say why not.

## Information: the 72 h boot-rebuilt record versus a record that never restarts

Over-fold option `omahaFacingBetPriorIsPeopleMeasured`, ON against OFF, on every turn/river Horse decision facing a
bet in a people PLO cash hand from Nov 20 2:08 AM CST (first logged engine boot) to Dec 11 afternoon: 9,341 decisions,
3 seeds, main + #13203. Record A = the 72 h record rebuilt at each of the 90 real engine boots (what the live Horses
hold). Record B = one record from Nov 2 that never restarts (unweighted). B is a stand-in for the lifetime record;
it is NOT the age-weighted `omahaOwnRecordReadsLongWindow` layer, which reads horse_own_record_hands and was not
replayed. Chips are from the decision on, valued by the guard (realised where the live hand took that action, else
priced against the bettor's own shown bets of the same period), per decision with SE.

| Window                                     | 72 h record (changed, bb each, sum) | Never-restarting record     | 72 h minus never-restarting           |
| ------------------------------------------ | ----------------------------------- | --------------------------- | ------------------------------------- |
| Whole window, all people                   | 688, +35.6 +/- 6.3, +24,456         | 654, +36.8 +/- 6.5, +24,047 | +409 +/- ~1,077 (not distinguishable) |
| Whole window, without the top PLO5 person  | 110, +3.4 +/- 2.4, +376             | 107, +3.0 +/- 2.4, +317     | +59 (same)                            |
| Nov 20-Dec 3 (bluff-heavy)                 | 555 valued, +40.9 +/- 6.9, +22,681  | 509, +41.1 +/- 7.3, +20,905 | +1,776 +/- ~894                       |
| Dec 4-Dec 8 7:34 PM (his value-heavy days) | 59, -32.8 +/- 20.0, -1,937          | 59, -14.4 +/- 19.4, -853    | -1,084 +/- ~239                       |
| Dec 8 7:34 PM-Dec 10 5:33 PM (bluff-heavy) | 48, +65.8 +/- 23.5, +3,160          | 58, +52.8 +/- 20.0, +3,065  | +95                                   |
| Since the restore, Dec 10 5:33 PM          | 25, +22.1 +/- 46.6, +552            | 27, +34.4 +/- 41.2, +930    | -378 (one 72 h-only call lost 312.5)  |

604 decisions change under both records. The 84 only the 72 h record changes are worth +11.0 +/- 12.3 bb each; the 50
only the never-restarting record changes +10.3 +/- 6.1. On his value-heavy days the 72 h record makes 7 calls the long
record does not, all taken live and all realised: -129.3 +/- 28.6 bb each.

Plainly: the 72 h rebuild makes the option follow the top person's recent style. It earns about +1,500 bb on his
bluff-heavy days and costs about -1,100 bb on his value-heavy days against a record that keeps everything; over the
whole window the two are equal within noise, and against everyone else they are the same. The owner's standing rule
(per-opponent reads from the lifetime record from hand 1) would not have cost a measurable amount here; the 72 h
rebuild is a property of engine boots, not a decision anyone made, and it is what the live Horses read today.

## Two live calls without a receipt (7a9f22a8, 34dbbb95)

`HorseLogic.omahaFacingBetEvRule`: when the verdict keeps the incoming action (`evCall === legacyCall`), receipts are
written for the other priced paths but not for the people prior (`ev.anchored.changed`). A call that arrives as a call
and that the option keeps (the old price would have folded it) leaves no
`omahaFacingBetPriorIsPeopleMeasured` receipt. Proven for 7a9f22a8 (incoming call on 17 of 20 seeds, verdict call 20/20)
and for 7 of the 8 receipt-less live calls in the Dec 11 guard read. 34dbbb95 (turn, he raised the Horse's bet, the
decision took 3.1 s) is NOT proven: the replay's incoming action is fold on 20/20 seeds, which would write a receipt;
the likeliest cause is that the look that ran live (deep second look or the equity governor) arrived with a call. Only
the engine host's decision journal can settle it.
