# holdemTournamentBountyHeadIsPricedOnTheCommittedPool: Authority For The Live Switch

**State: OFF** (ships dark; default OFF in source, read `=== true`; switchable `off / shadow / on_shadow / on`). Registered by migration `20261213223818_horse_option_register_holdem_bounty_head_committed_pool`. **Evidence NOT MET**: its one pre-registered grade (2026-12-13, bars hashed before any replay) failed bar B8 (engine bounty value against the true value: median 1.203 where the bar allows 0.90 to 1.10, 90th percentile 1.270 where it allows 1.25) and bar B4 (21 of 117 changed calls of a lone all-in have equity against the jammer's measured range below the price; the bar allows 0), and could not judge bar B6 (the audited set's replay does not carry the committed pool, so the option changes nothing there). Every other bar passed. B8 was expected to fail and the bars say so: the committed pool counts no purchase that has not been taken, and a free-buy PKO's prize pool is funded only by add-ons taken when entry ends. It stays OFF.

Built 2026-12-13 by lane lead-20 worker nlh-bountycall (branch `agent/plo-lead20/nlh-bountycall2`), the successor of `holdemTournamentAllInPriceCountsTheBounty` (#13363, graded NOT MET the same day; that option is not in this branch and is not touched).

## What It Does

The same rule as its predecessor (No Limit Hold'em tournaments with a live bounty, preflop, the head only, no range change and no read; where the Horse covers the player at risk the cash his knockout pays now joins the all-in call price, and a chip-only chart's fold becomes a call or a first-in jam only where min(chip EV, 0) + head EV > 0; PKO half the head, flat the whole head, mystery the mean unopened chest while active; the Horse's own head is not counted; the pay-jump factor is untouched), with one change: a chip is priced at (COMMITTED regular prize pool + bounty money still in play) / chips in play (`HorseHoldemTournamentCommittedPoolHead.ts`). No committed pool in the context: no head.

The committed pool (`HorseTournamentCommittedPool.ts`, computed into the tournament context as `committedPrizePoolCents` by `TournamentBrainContext.committedPrizePoolOfRow`; nothing else reads it) is what the entries, rebuys and add-ons actually taken already owe the regular prize pool by the event's own terms:

- paid event: an entry gives its buy-in less the bounty head; a rebuy its price less the fee less the head; an add-on its whole price;
- free-buy event: no fee; the entry is a one-unit voucher. With a bounty every entry and rebuy (and in a mystery event every add-on) gives its price less the head, a PKO or flat add-on its whole price. Without a bounty a guaranteed event counts rebuys and add-ons only (tickets add nothing to a guaranteed pool), a non-guaranteed one the vouchers too;
- the guarantee is only a floor, and in a bounty event it is met by prize and bounty money together; bounty money is never in the prize pool; a finalized pool is read as written; a Spin has none.

Checked with the engine's own function against the pool actually paid (`v2/job/verify_pool.mts`): fit window 196 of 196 completed non-Spin events exact; the 49 completed on 2026-12-11 to 12-13 also exact. No forecast: it still understates the final pool while entry is open. On the fit window (8,040 bounty-event hands, 50 events) the committed pool is this share of the pool finally paid while entry is open: free-buy PKO 0.000 (1,047 hands; its prize pool is add-ons only), free-buy mystery median 0.378 (1,925), paid PKO 0.398 (313), paid flat 0.474 (1,087), paid mystery 0.365 (289); 1.000 in every class once entry is closed. Because purchases bring chips as well as money, the chip price is off by much less than the pool: see B8.

## With its predecessor on main

`holdemTournamentAllInPriceCountsTheBounty` (#13363) and this option change the same sites of `HorseLogic.ts`. Each keeps its own code at every site. Where both are on, this option owns the head and the predecessor's sites stand down; with one of them on, the engine is that option's own build; with both off, neither is entered. Checked by replay on the merged build (34,254 decisions each, action, amount, full decision JSON and receipts): both off against main, 0 differences; this option on against this option's own build, 0 differences; the predecessor on against the predecessor's own build, 0 differences. Both on together was not graded and is not a state anyone has asked for.

## Prior anchor

- Baseline: the no-record prior is the engine's existing chip price and charts. The option adds one public quantity, the cash a knockout pays, and a chart's fold changes only where min(chip EV, 0) + head EV > 0.
- Population weight: none. No population table, measured frequency or fitted number is read; the committed pool is an accounting rule from the event's terms.
- Own record: none. No opponent record, style read or HUD figure enters the head or the rule.
- No unshown cards: public tournament figures and the deciding Horse's own cards against class ranges only.

## Evidence (one build, bars hashed before any replay)

Lane record `plo-lead16-01BNteGa/nlh-bountycall/v2/`: `BARS.md` (sha256 `6bf361dc5dfcf3f5...`), `LOG.md`, `job/runs/grade1/summary.json`, `job/verify_pool.out`, `job/understate.out`, `flagoff-1.log`, `job/runs/trn2/`. Build `785bb125055d`.

Held-out days: 2026-12-11 and 12-12 Chicago time again. No newer complete day existed at grade time, and the first grade's results on these days had been seen; nothing is fitted on them (the option has no fitted number). Same 37,665 recorded Horse decisions, replayed once, 0 errors. The option changed 1,462 decisions: 1,033 folds into calls, 429 folds into first-in jams. In a free-buy PKO the committed pool equals the credited pool (0.00) while entry is open, so there this option decides as its predecessor does.

True head (fixed in the bars before the grade): the cash paid, divided by each chip's share of the prize pool actually paid plus the bounty money per chip in play at the decision.

| bar                                                                                                                                | result                                                                                                                                                                                                                                            |
| ---------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| B0 nothing changes when off (flag-off, full set, origin/main `5b0f9624dfd` against the final head; the new context field included) | 0 differences of 34,254 (3,127 recorded real tournament decisions): MET                                                                                                                                                                           |
| B1 arithmetic (head table; committed-pool table on real event terms)                                                               | 24 of 24: MET                                                                                                                                                                                                                                     |
| B2 scope                                                                                                                           | 0 changed of 9,918 non-bounty, 2,188 flop, 11,204 no-covered-head, 7,443 mystery-before-activation nodes: MET                                                                                                                                     |
| B3d direction                                                                                                                      | 1,462 of 1,462 are a fold turned into a call or a jam in a covering spot; calls or jams turned into folds 0: MET                                                                                                                                  |
| B3a changed calls, big blinds, heads at the true head (177 of 1,033 valued; 855 have players still to act)                         | +1.890 +/- 0.277 (n 177); a person in the hand +1.829 +/- 0.435 (n 73); without the most frequent person +1.870 +/- 0.289 (n 163); chips alone -0.882 +/- 0.211: MET                                                                              |
| B3b changed first-in jams                                                                                                          | +0.675 +/- 0.035 (n 429); a person in the hand +0.656 +/- 0.049 (n 202); without the most frequent person +0.672 +/- 0.037 (n 390): MET                                                                                                           |
| B4 changed calls of a lone all-in below the price against the jammer's measured range                                              | 21 of 117 (5 by more than 2 points; 10 by more than 2 standard errors of the measured equity, median 0.40 points; first-in jams 9 of 84, re-jams 12 of 31): NOT MET                                                                               |
| B5 prize equity at the bubble, in the money, final table                                                                           | +0.191 +/- 0.033 % of the pool (n 40; in the money n 34): MET                                                                                                                                                                                     |
| B6 HVH-TRN2 restricted                                                                                                             | the lane's replay does not install the committed pool; 0 of 6,075 rows changed and the scorer refuses an inert arm: NOT JUDGEABLE (does not pass)                                                                                                 |
| B7 cost and determinism                                                                                                            | cost law at most 1.5; held-out median on / off 1.40, added p95 1.23 ms (n 3,522); 0 seed-dependent verdicts: MET                                                                                                                                  |
| B8 engine head / true head on the changed decisions                                                                                | median 1.203, 90th percentile 1.270 (n 1,462): NOT MET. Free-buy PKO, entry open: 1.226 (n 1,122); paid flat, entry open: 1.126 (n 86); entry closed, every class: 0.97 to 1.00 (n 254). On the first grade's definition of the true value: 1.439 |

What is proven: the committed-pool rule reproduces the pool paid exactly on every completed event checked; with the option off nothing changes; on, it acts only in live-bounty covering spots and only turns folds into calls or jams, and those changes gain at the true value of the head, with a person in the hand and without the most frequent person; once entry is closed its head is right to within 3%. What is not proven: a correct head while entry is open (20% too large at the median, because the add-ons that fund a free-buy PKO's prize pool have not been taken yet); calls that clear the price against measured jam ranges (21 of 117 do not); the 855 changed calls with players still to act; anything on an audited set.

Proposal recorded with the grade, not applied: (1) B8 cannot be met without counting purchases not yet taken; the add-on a seated player is due is the smallest such count and would have to be its own option and grade. (2) B4 as written (0 of n) is not reachable by any price at the engine's presumed ranges: the measured-range equity itself has a standard error (median 0.40 points here) and the presumed and measured ranges differ by cell, so a call priced exactly at its threshold falls below about half the time; 11 of the 21 below are inside 2 standard errors. A bar of "none below by more than 2 standard errors" would still have failed this grade (10 of 117).

## Other live paths that read the same under-reported pool while entry is open (read-only, not changed here)

Per day, from the two held-out days: Horse decisions in events with an entry window open, in hands with a person / estimated over all tables (Horse-only hands sampled 1 in 15): free-buy bounty events 4,722 / about 95,600; free-buy regular events 2,256 / about 71,700; guaranteed bounty events 436 / about 11,600; guaranteed regular events 1,596 / about 83,700.

- `bountyFactor` = collected bounty pool / (prize pool + bounty pool) (`TournamentBrainContext`): 1.0 in a free-buy PKO while entry is open. Read by the bounty strength pulls and bluff pulls (`HorseLogic.ts` V24 / V37 / V23 sites, live), the risk-premium discount of 0.02 at 0.2 or more, and the style-read stand-down.
- The tournament utility arbiter (`HorseTournamentUtility.ts`): its total pool, the pay-jump weight prize / (prize + bounty pool), and the value of a rebuy or add-on (new prize pool = credited pool + contribution). The audit counts about 284,800 evaluations and 342 overrides a day over all Horses.
- The regular-pool bounty overlay of the strength bars (`IcmModel.bountyChipEquivalence` without `allRemainingEquity`, `HorseLogic.ts` near 32646): prize pool / chips, falling back to a buy-in share when the pool is 0.
- The satellite provisional award plan (`satelliteProvisionalPlan`: seats the pool funds now) behind the satellite options (all OFF).
- Not affected: the Malmuth-Harville factors read payout percentages, not the pool amount.

## Replay

- Replay: NOT RUN (HVH-TRN2 was replayed from this build with the lane's pipeline on 2026-12-13: the pipeline does not install the committed pool this option reads, the arm is identical to the base on all 6,075 replayed rows, and the scorer refuses an inert arm; no audited set of bounty-event covering decisions with the committed pool exists)

- Graded-Code: sha256 8cfd7180ddbee190d0b9e2934db2d9c5cd55f2d2484d46a039eb8e4c2f11be68; files server/src/engine/HorseHoldemTournamentCommittedPoolHead.ts, server/src/engine/HorseTournamentCommittedPool.ts; graded 2026-12-13 on 785bb125055d

## Tests

`server/src/engine/aHoldemTournamentBountyHeadIsPricedOnTheCommittedPool.law.test.ts` (26 tests): the committed pool on real event terms against the pools paid (paid PKO, free-buy PKO, free-buy mystery, guaranteed free buy, flat freezeout under its guarantee, finalized, Spin, unreadable, no forecast); the head in chips; the chart rule; the first-in jam price; registration; through `HorseLogic.decide` with the credited pool at 0.00 and the committed pool set: the only change is a fold turned into a call or a jam in a covering spot, nothing changes without cover, in a regular event, a satellite, a mystery event before its bounty period or a cash game, the same verdict on every seed, the bundle option owns the term where it is on, cost.

## Off Status

- Off status: dead. Its one grade failed B4 and B8; superseded by holdemTournamentKnockoutHeadIsExactAndTheJamIsReadByRole.
