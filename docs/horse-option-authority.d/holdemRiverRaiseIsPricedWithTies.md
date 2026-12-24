# holdemRiverRaiseIsPricedWithTies: Authority For The Live Switch

**State: OFF** (ships dark; default OFF in source, read `=== true`; switchable `off / shadow / on_shadow / on`). Registered by migration `20261213214044_horse_option_register_holdem_river_raise_priced_with_ties`. **Evidence NOT MET**: its one pre-registered grade (2026-12-13, bars hashed before any grade run) fixed the hand it was built for and passed the tie-arithmetic, scope, flag-off, audited-replay and safety bars, but failed three: on real hands it folded one of the six winning calls of people's river raises in the hold-out (83% kept, bar 85%), against the simulated opponents it lost to three of five (value-only, honest, pot barreler), and its per-node replay cost read p99 3.39 against a bar of 3. This file does not authorize switching the option on.

Built 2026-12-13 by PLO lead-20 worker nlh-riverraise (branch `agent/plo-lead20/nlh-riverraise`, build commit `c156fbf4ab72`) from the week's NLH cash audit (lane record `plo-lead16-01BNteGa/nlh7-cash/REPORT.md`, leak 2, design A).

## The Defect It Answers

Hand f7bd67ae (2026-12-06 22:50 Chicago, NLH cash): the board itself was a five-high straight. The Horse bet the pot on the river and called a 144 bb all-in raise with a hand whose best five cards were the board (-159 bb). Root cause: `docs/horse-root-causes.d/holdem-river-raise-was-called-by-a-hand-that-could-only-tie.md`.

1. No live option prices a decision facing a river raise for a raiser without a record of his own (the live river option is first-bet only and fold-to-call only; the own-evidence option is watch-only and leaves an unread raiser to the brain; `holdemValueAndCallsArePriced` is off in production).
2. The river bluff's price took people's measured fold from the weakest of his holdings, and on a board that plays those holdings tie the Horse.

## What It Does

Scope: no-limit hold'em cash (table and Lightning), one board, no bomb pot, not all-in-or-fold, the river, exactly one live opponent; the last step of the reference decision. Code: `server/src/engine/HorseHoldemRiverRaiseWithTies.ts`, `HorseLogic.holdemRiverRaiseWithTies`. Tournaments are out of scope: the price is in chips and is not prize-adjusted.

- Facing a raise (two or more river wagers, the last his; an all-in raise over the Horse's bet included): every holding the board and the Horse's cards leave him is scored; the Horse's exact win, tie and loss shares by region; `value(call) = sum_r s_r [win_r (prize - toCall) + tie_r (prize / 2 - toCall) - loss_r toCall]`. The share of a region empty on this board moves to a populated one.
- The shares `s_r`, in order: his own shown river raises when he has three or more and their not-top share is 1.645 standard errors from the prior's; people's measured river raises by line and size (each player once; a cell under four players or with one player over 30% of its raises refused, its parent read); the equilibrium anchor.
- Two-way: a fold becomes a call only when value - error > 0, a call a fold only when value + error < 0. A re-raise stands only with the effective nuts; otherwise it becomes the call or the fold. The option never raises.
- Betting with a hand that can only chop (it beats no holding he can have; a hand that plays the board): never a value bet; the bet stands only when his measured fold reaches past his tying holdings and pays for the bet and for being raised; otherwise a check.
- Per-hand receipts name the change and the source: `holdem_river_raise_ties_fold_on_{own,people,equilibrium}`, `holdem_river_raise_ties_call_on_{own,people,equilibrium}`, `holdem_river_bet_ties_check`.

Pure arithmetic; public actions, shown cards and the Horse's own cards only; no identity; no random draw.

## Prior anchor

- Baseline: equilibrium, the indifference bluff share `s / (1 + 2 s)` of a raise laying the price of a bet of `s` pots (`holdemFacingBetAnchor`); read when every people cell is refused.
- Population weight: PEOPLE-ONLY shown river raises in NLH cash, heads-up at the raise, each player counted once (`HorseHoldemRiverRaisePeopleTables.json`, fit by `server/scripts/holdem-river-raise-people-fit/fit.py` on 2026-10-15 to 2026-11-20: 37 shown raises by 19 people; all 37 / 19, top fifth 81.6%; r|all 25 / 13; r|sm 22 / 12; xr|sm 9 / 7; r|bg, xr|bg and xr|all refused). The error of a people cell stands on its players.
- Own record: his own shown river raises (the Hold'em bet read's raise record), read only from three raises on and only when their not-top share differs from the prior's by 1.645 standard errors; then his counts against 4.8 pseudo-raises of the prior.
- No unshown cards: the table and his record hold cards shown at showdown only; the only hole cards read at the decision are the deciding Horse's own.

## Evidence (one grade, bars written and hashed before any grade run)

Lane record `plo-lead16-01BNteGa/nlh-riverraise/`: `BARS.md` (sha256 `912e619f...1fa6a82`), `LOG.md`, `probe/out/pooled.json`, `job/runs/grade-c156fbf4ab72/` (`rr_checks.json`, D/E rows). Base: the production switch rows of 2026-12-13 3:40 PM Chicago. Fit / hold-out: the people table holds hands before 2026-11-20 06:00Z only; graded hold-out = hands of 2026-11-20 06:00Z to 2026-12-13 21:00Z; Nov 1-19 is reported as in-sample and decides nothing.

| bar                                                          | result                                                                                                                                                                                                                              |
| ------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| B0 nothing changes when off                                  | `scripts/ops/horse-flag-off-check.sh origin/main HEAD --set full` on the pushed head: see the pull request for the count (the lane log records it)                                                                                  |
| B1 hand f7bd67ae                                             | base: bet, then call, on 3 of 3 seeds; with the option: check (3 of 3, `holdem_river_bet_ties_check`), then fold (3 of 3, `holdem_river_raise_ties_fold_on_people`) PASS                                                            |
| B2a real hands, hold-out, chips from the changed decision on | 9 changes at people-only nodes (call to fold 5, re-raise to call 1, bet to check 3): +6.3 +/- 23.2 bb each; without the most frequent person -0.3 +/- 29.6 (n 7) PASS. Without the two decisions of f7bd67ae: -12.5 +/- 23.9 (n 7)  |
| B2b profitable calls kept                                    | 5 of the 6 winning base calls of a person's river raise kept (83%, bar 85%) FAIL; 5 of 21 base calls folded (24%, bar at most 35%)                                                                                                  |
| B2c two-way                                                  | fold to call: 0 of 32 hold-out nodes (reported)                                                                                                                                                                                     |
| B3 simulated opponents, 16,000 deals each, bb/100            | value-only -1.07 +/- 0.44 (5 facing-raise changes, 4 of them fold to call) FAIL; bluffer -0.50 +/- 0.41 PASS; honest -0.92 +/- 0.43 FAIL; Horse +0.65 +/- 0.42 PASS; pot barreler -2.31 +/- 0.89 FAIL; no-op divergent 0, illegal 0 |
| B4 tie arithmetic law                                        | 16 of 16; six mutation proofs each fail the law PASS                                                                                                                                                                                |
| B5 scope                                                     | PC: 0 changes outside a heads-up cash river in 76,743 nodes, 0 at a river first bet, 0 at a bet that is not chop-only; tournaments 0 changes and 0 priced in 135,227 nodes; HVH48-E 0 of 5,356 PASS                                 |
| B6 cost                                                      | own cost law PASS (28 priced spots: tail 1.05-1.07, max 1.04-1.08, fixture ratio 1.13); replay, 197 priced nodes: wall median 0.91, p99 3.39; thread CPU median 0.91, p99 3.39 (bar p99 3) FAIL                                     |
| B7 audited replay                                            | HVH48-D fixed 0, newly wrong 0 (1 changed, unjudged); HVH48-E 0 changed PASS                                                                                                                                                        |
| B8 hard safety                                               | 0 illegal, 0 refused, 0 arm-only errors in PC, D, E; PT 0 of 135,227 PASS                                                                                                                                                           |

In-sample (Nov 1-19, people-only, reported only): 30 facing-raise nodes, 6 changes, +2.4 +/- 1.4 bb each; 11 of 11 winning calls kept.

Every change of the replay on real cards, all opponents (35 changes in 76,743 cash nodes):

- bet to check with a hand that plays the board: 18 changes, +241.7 bb in total (against people n 8, +90.2; against Horses n 10, +151.9); one of the 18 is below zero (-2.3). On the real hands this half of the option gains; the simulated opponents fold a hand that ties at their ordinary fold rate, which is where the option loses to them.
- call to fold: against people n 5, +8.3 bb in total (+113.4 is f7bd67ae; -147.4 is one winning call folded: a straight on an unpaired board against a raise that was worse); against Horses n 3, -48.3.
- re-raise to call (no effective nuts): 9 changes, -219.8 bb in total (people n 2, -27.9; Horses n 7, -191.9): full houses and quads short of the absolute nuts lose value by only calling. The "re-raise only with the effective nuts" rule is the option's clearest loss.

What a successor needs (not built; no tuning after the grade): keep the chop-only check; drop or price the re-raise rule (near-nut hands must keep their re-raise); and the fold of a call needs more than 19 players' river raises behind it before it may overrule a made straight or better.

## Replay

Run 2026-12-13 4:15-4:24 PM Chicago (the tournament set 4:27-4:48 PM in five parts: its job file was over Node's string limit and had not started; no cash or audited node was re-run) on `c156fbf4ab72` (production switch rows of 2026-12-13, `EQUITY_GOVERNOR=off`, seeds 1, 7, 42, memory ON as of each decision), scored unedited by `server/scripts/audited-decision-replay.ts --row`:

- Replay: fixed 0; newlyWrong 0; changed 1; unchanged 2733; unjudged 1; set hvh48-D-nlh-asof-riverraise; scorer 6f27c1c445e; source placed verdict-only; arm rr vs off; replayed 2734 of 3891
- Replay: fixed 0; newlyWrong 0; changed 0; unchanged 5356; unjudged 0; set hvh48-E-nlh-asof-riverraise; scorer 6f27c1c445e; source placed verdict-only; arm rr vs off; replayed 5356 of 10937

- Graded-Code: sha256 c0ae2756c901960d82cd18aa8b11872857f3268134dcb6bae8ccbe899e437ecf; files server/src/engine/HorseHoldemRiverRaiseWithTies.ts, server/src/engine/HorseHoldemRiverRaisePeopleTables.json; graded 2026-12-13 on c156fbf4ab72

## Tests

`server/src/engine/aHoldemRiverRaiseIsPricedWithTies.law.test.ts` (guards G-a to G-f, each seen to fail with its fix removed), `server/src/engine/aHoldemRiverRaiseIsPricedWithTiesIsFast.law.test.ts` (tail bars and relative cost).

## Off Status

- Off status: dead. Its one grade failed three bars; superseded by holdemRiverChopBetAndRaiseCallArePriced.
