# holdemRiverChopBetAndRaiseCallArePriced: Authority For The Live Switch

**State: OFF** (ships dark; default OFF in source, read `=== true`; switchable `off / shadow / on_shadow / on`). Registered by migration `20261214040341_horse_option_register_holdem_river_chop_raise`. **Evidence NOT MET: not graded yet.** Its bars were written and hashed on 2026-12-13 before any hand of its grade window was dealt (lane record `plo-lead16-01BNteGa/riverraise2/BARS.md`, sha256 `7f460a239470286484a89d091a4bcf7319505eb173125a68c2b98a11df8335d2`, amendment A1 included); the one grade runs on hands dealt from 2026-12-14 00:00 Chicago once the window holds the minimum sample (estimated about 2027-01-23). This file does not authorize switching the option on.

Built 2026-12-13 by PLO lead-20 worker riverraise2 (branch `agent/plo-lead20/riverraise2`), successor of `holdemRiverRaiseIsPricedWithTies` (PR #13368, graded once, Evidence NOT MET), from the week's NLH cash audit (lane record `plo-lead16-01BNteGa/nlh7-cash/REPORT.md`, leak 2).

## The Defect It Answers

Hand f7bd67ae (2026-12-06 22:50 Chicago, NLH cash): the board itself was a five-high straight. The Horse bet the pot on the river with a hand whose best five cards were the board and called a 144 bb all-in raise it could only tie or lose to (-159 bb). Root cause: `docs/horse-root-causes.d/holdem-river-chop-bet-and-raise-call-were-not-priced.md`.

What the first build's one grade taught (real hands, Nov 1 - Dec 13): turning board-playing river bets into checks gained (+241.7 bb over 18 changes, one below zero): KEPT. Folding to river raises on a people's table fitted from 19 players folded one winning straight (-147 bb): now a people's table is read only from 30 distinct players, and a straight or better that beats a holding is never folded on it. Re-raising only with the effective nuts turned full houses and quads into calls (-219.8 bb over 9): DROPPED (a re-raise is today's decision). Its simulated opponents folded a holding that ties at their ordinary fold rate: they now play a tie as people's measured ties play. Its replay cost p99 was 3.39 times off: the cost is removed at its source (below).

## What It Does

Scope: no-limit hold'em cash (table and Lightning), one board, no bomb pot, not all-in-or-fold, the river, exactly one live opponent; the last step of the reference decision. Code: `server/src/engine/HorseHoldemRiverChopAndRaise.ts`, `HorseLogic.holdemRiverChopAndRaise`. Tournaments are out of scope: the price is in chips and is not prize-adjusted.

- Betting (nothing to call) with a hand that beats no holding he can have (a hand that plays the board is always one): never a value bet. As a bluff, chops counted as chops: `gain = T [fT P'/2 - (1 - fT - rT) r B - rT (P'/2 + B)] + (1 - T) [fB P' - (1 - fB) B]`, `P' = P (1 - r)`, `T` the share of his holdings that tie, `fB = max(0, f - T) / (1 - T)` (his measured fold `f` reaches a better holding only past every tying holding), `fT`, `rT` people's measured play of a tying holding. The bet stands only when `gain > 0`; otherwise a check.
- Facing a raise (two or more river wagers, the last his), a call or a fold the brain chose: `value(call) = sum_r s_r [win_r (prize - toCall) + tie_r (prize / 2 - toCall) - loss_r toCall]`, exact over every holding, by region (a region empty on the board gives its share to a populated one). `s_r`: his own shown river raises when three or more and their not-top share is 1.645 standard errors from people's; else people's measured river-raise showdowns only from a cell of at least 30 distinct players; else nothing: the decision is today's. Fold to call when `value - error > 0`, call to fold when `value + error < 0`; on people's table a straight or better that beats at least one holding is never folded.
- A re-raise the brain chose is today's decision; the option never raises.
- Per-hand receipts: `holdem_river_chop_bet_check`, `holdem_river_raised_fold_on_{own,people}`, `holdem_river_raised_call_on_{own,people}`.
- Speed at the source: a bet is screened by a scan that stops at the first holding the Horse beats (a hand that plays the board stops at once); the 990-holding pass runs only for a hand that beats nothing or a raise with a usable source; a re-raise is never priced; scores sort as a typed array.

Pure arithmetic; public actions, shown cards and the Horse's own cards only; no account, name or person/Horse label; no random draw.

## Prior anchor

- Baseline: today's decision. Where no source clears its bar (no own record past noise, no people's cell of 30 players) nothing is priced; no equilibrium anchor decides anything.
- Population weight: PEOPLE-ONLY shown river raises in NLH, cash and tournament, any table size at the raise, each player counted once, a cell with one player over 30% of its raises refused, read only from 30 distinct players (`HorseHoldemRiverChopAndRaiseTables.json`, `server/scripts/holdem-river-chop-and-raise-fit/fit.py`, hands 2026-10-15 to 2026-12-14 00:00 Chicago): 87 raises by 40 players; `all|all` (40, top 16%) and `r|all` (33) are read; `r|sm` 29, `xr|all` 18 and the other cells are not. Tournament raises are pooled with cash ones to reach 30 players; the engine applies the table in cash only.
- Own record: his own shown river raises (the Hold'em bet read's raise record), read only from three raises on and only when their not-top share differs from people's yardstick by 1.645 standard errors; then his counts against 4.8 pseudo-raises of the yardstick.
- Ties (measured, each player once): a continuing holding that ties the bettor raises 17.5% (30 shown ties, 18 players, top 23%). The fold of a tying holding cannot be seen at a showdown; on boards that are themselves a straight or better a fold is a tying holding (a better one does not fold to one bet): 3 of 6 heads-up (4 players, top 33%): the cell is REFUSED by the 30% rule, so the engine reads `fT = 0`, a tie's dominant reply (a call returns half the pot), and `rT = 0.175`. Reported only: Horse river bets that beat no holding, answered by a person: 21; counting every fold as a tie gives an upper bound of 0.889 (9 players).
- No unshown cards: the table and his record hold cards shown at showdown only; the only hole cards read at the decision are the deciding Horse's own.

## Simulated opponents (how tying hands play)

The lane's scripted personas classed a holding that plays the board as air (`FixedLimitScriptedField.ownMadeClass`) and folded it to every river bet; that is not how people play a tie. For this option's grade every persona (value-only, honest, pot barreler, bluffer) plays a holding that plays the board, facing the river's first wager, as people's measured ties play: fold 50% (the point estimate on straight-or-better boards, n 6), raise 17.5% of the rest (n 30), else call (lane `probe/personas.mts`, `tieAware`). The engine reads the refused fold cell as 0, the personas the point estimate: the simulated opponents are the harder test of a check.

## Evidence

Not graded yet. Bars (hashed 2026-12-13, before the window began; `BARS.md` with amendment A1): B0 flag-off 0 differences; B1 hand f7bd67ae checks the bet and folds to the raise on every seed; B2 window hands (people-only, at least 10 changes): chips from the changed decision onward not below zero by 2 standard errors with and without the most frequent person, and at least 85% of the winning calls of people's river raises kept (at least 7); B3 the four tie-aware simulated opponents no loss beyond 2 standard errors; B4 the tie-arithmetic law; B5 scope; B6 cost law, and replay ON/OFF median at most 1.5 and p99 at most 3 (amendment A1: each arm timed three times at every river node, fastest reading kept, because single readings put a no-op arm at p99 5.05); B7 audited replay as the repo scores it; B8 hard safety. One grade: lane `riverraise2/job/grade.sh "<END>"`; it refuses (exit 3) until the window holds 50 people-only facing-raise nodes, 7 winning recorded calls and 15 recorded chop-only bets against people (about 40 days: earliest about 2027-01-23).

Development replay (hands of 2026-11-20 to 2026-12-14, already seen by the audits; decides nothing): 36,295 cash nodes, 0 errors, the no-op arm changed nothing; 13 changes (river bet to check 10, call to fold 3), 8 against people +32.7 +/- 13.0 bb each on the real cards; hand f7bd67ae check then fold on 3 of 3 seeds; 0 changes out of scope; 6 of 6 winning calls of people's raises kept; ON/OFF median 0.99, p99 1.44 on fastest readings.

## Replay

- Replay: NOT RUN (the one pre-registered grade runs on hands dealt from 2026-12-14 00:00 Chicago once the window holds its minimum sample, estimated about 2027-01-20; lane `riverraise2/job/grade.sh` writes the HVH48-D and HVH48-E rows with `server/scripts/audited-decision-replay.ts --row`)

## Tests

`server/src/engine/aHoldemRiverChopBetAndRaiseCallArePriced.law.test.ts` (guards G-a to G-f), `server/src/engine/aHoldemRiverChopBetAndRaiseCallArePricedIsFast.law.test.ts` (tail bars and relative cost: 28 spots, tail 1.00, max 1.02-1.04, fixture ratio 1.06 on 2026-12-13).

## Off Status

- Off status: booked 2027-01-23. riverraise2/job/grade.sh; needs its minimum sample.
