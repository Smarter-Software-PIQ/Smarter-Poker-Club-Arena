# holdemTournamentAFrequentJammerIsPricedOnHisOwnJamRate: Authority For The Live Switch

**State: OFF** (ships dark; default OFF in source, read `=== true`; switchable `off / shadow / on_shadow / on`). Registered by its register migration in this pull request. Not graded: Evidence NOT MET. This file does not switch anything on. Its bars (lane record `plo-lead16-01BNteGa/maniacjam28/BARS.md`, sha256 `a505bfa33c1a3bda...`, 2026-12-27 Chicago) were hashed AFTER the first draft of the code and BEFORE the option was run on any hand; the lane rule is bars before code and this option does not meet it.

Built 2026-12-27 by PLO/NLH lane worker maniacjam28 (branch `agent/plo-lead28/maniac-jam-read`) on lead-28's order, after the owner's complaint of the same day (heads-up Sit & Go 63482f63, hands 63565454-73).

## Why

A person moved all in on 9 of 9 buttons and re-raised 6 of the Horse's 6 raises. The Horse raised small and folded 5 times. The owner ordered on 2026-10-22 that such a player is recognised in real time, called lighter and never raised into with the intention of folding. Replayed with the live switch rows (26 of 26 preflop decisions reproduce): the layer built for that order was withheld on every hand by `holdemManiacSampleGate` (15 decayed hands), and with the gate off its three priced calls were folded again by the all-in call price, which gives every re-jam one width. Nothing counted how often this player moves all in. Root cause: `docs/horse-root-causes.d/a-player-who-moves-all-in-every-hand-was-priced-like-everyone-else.md`.

## What It Does

The record is always kept (it decides nothing): `server/src/engine/HorseOpponentJamRate.ts`, per opponent in the deciding Horse's own memory, from each player's first voluntary preflop action of every completed hand: chances and raises first in, chances and raises facing a raise that is not all in (each raise by its size band), all-ins faced and called. Public actions only.

With the option on, after the all-in call prices have answered (`HorseLogic` step `holdem_tournament_opponent_jam_rate`, `holdemOpponentJamRateReference`), where:

- two-card no-limit hold'em, a tournament, not an All-In-Or-Fold table, not a satellite, preflop;
- exactly one opponent is left in the hand; the smaller whole stack is 25 big blinds or less;
- the Horse's memory holds a raise of his that counts at this depth (its size band starts at half the depth or more);

his rate is `(counted + 6 x w0) / (chances + 6)`, w0 the width the engine prices the spot at today (the Nash open-jam range of his seat, or the all-in call price's re-jam width), and only a rate above w0 is read. Then:

- (a) the standing fold facing his lone all-in (his open jam, or his re-jam over the Horse's open) is priced by the engine's own all-in call price (`priceAllInCall`, the Horse's exact equity against the top `rate` of hands, the bubble factor where a pay jump is live) and becomes the call where that says call;
- (b) first in, the standing small raise that the Horse would fold to his re-jam is valued at its best case, `(1 - rate) x pot - rate x (raise - posted)` (he folds every time he does not move all in). Where even that loses, the raise becomes the fold (the check when nothing is owed).

A hand that calls his re-jam keeps its raise. A limp and the open jam are not priced here and are never chosen: a first build priced the open jam on a top-of-range caller, and on seven earlier days of heads-up Sit & Gos (970 decisions, 5 people) it turned 22 chart folds into jams against ONE person on as little as one all-in he had folded to; that part was removed before the push. It never changes a call. Cash games, Omaha, All-In-Or-Fold tables, satellites, three or more players in the hand and stacks above 25 big blinds are untouched. Hold'em heads-up CASH: nothing (the all-in call price it rides on is a tournament price; the cash game's deeper stacks need their own price).

Receipts: `holdem_tournament_opponent_jam_rate_seen` (occurrence counter), `holdem_tournament_opponent_jam_rate_call`, `holdem_tournament_opponent_jam_rate_open_fold` (per hand).

## Prior anchor

- Baseline: the reference's own answer, kept wherever the node is not this one, the memory holds no counted raise of his, his rate is not above the engine's width, or the price does not change the answer.
- Population weight: the engine's own width for the spot at 6 pseudo-chances (`EXPLOIT_PRIOR_STRENGTH`, the strength the live opponent read puts on every counter). It is NOT fitted on people's all-in rates: a 53-day production fit was refused by the permission check on 2026-12-27 and was not run.
- Own record: his raises that count at this depth over all his chances, every player by one rule, from the first counted raise. No hand floor.
- No unshown cards: no card of his is read; the range is the top `rate` of hands in the engine's strength order (for a given width, close to the strongest range he can hold, so the call's price is a floor).

## Evidence

Not graded. On the complaint's 20 hands with the option on, 1 of the 14 complained decisions changes (63565460, A3o: fold to call; 2 counted raises in 3 chances, rate 0.32, equity 0.434 against a price of 0.419) and no big-blind fold becomes a call. Known limits: the record is the deciding Horse's own hands with the player, not a platform-wide record; the prior strength is not fitted; against a person every value is modelled (a folded-to all-in is never shown).

## Replay

- Replay: NOT RUN (the audited-decision scorer was not run; the complaint's 20 hands were replayed with the live switch rows of 2026-12-27 and the deciding Horse's own memory, seeds 1, 7, 42, lane record maniacjam28/r20: the off arm equals the live action on 26 of 26 preflop decisions and the on arm changes 1)

## Tests

`server/src/engine/aFrequentJammerIsPricedOnHisOwnJamRate.law.test.ts` (the record's increments and its path through `HorseMind.observeHandComplete`; no hand floor; three of three does not flip it; the depth rule; (a) for both lines and (b) with their RED arms: no option, no record, crumbs only, two of two; off equal to absent and to a truthy non-boolean; a third player, All-In-Or-Fold and a deep stack untouched; no identity), `server/src/engine/aFrequentJammerIsPricedOnHisOwnJamRateIsFast.law.test.ts` (on under twice off).

## Off Status

- Off status: needs a test. Built 2026-12-27 on the owner's complaint and proved only on the complaint's 20 hands (1 changed decision) and on seven earlier days of heads-up Sit & Gos (0 changed of 970); no grade is booked and no bars were hashed before the code. The lane lead (lead-28) rules on the switch or books a grade on fresh hands with bars of its own.
