# holdemTournamentShortStackOpenJamIsPricedOnPrizeAndWaitingCost: Authority For The Live Switch

**State: OFF** (ships dark; default OFF in source, read `=== true`; switchable `off / shadow / on_shadow / on`). Registered by its register migration in this pull request (`supabase/migrations/20261221182600_horse_option_register_short_stack_open_jam_priced_on_prize_a.sql`). Not graded yet: one build, one grade, on hands dealt from 2026-12-24 00:00 Chicago (lane `shortstack24/job/grade.sh`, run by the lane lead through the lane's grade guard; it refuses below 150 valued changed decisions or 50 in the proven zone). Its bars were written and hashed before this code and before any hand of its grade window existed (lane record `plo-lead16-01BNteGa/shortstack24/BARS.md`, sha256 `ca3ddd05ddd08f2e59634aaab21e85ec9580c44aa590f7c75f075cb89f57f9a4`, 2026-12-21 Chicago). No live shadow sample is evidence for it (lane rule: no tournament option is graded from live shadow samples). This file does not switch anything on and claims no evidence: Evidence NOT MET until the grade says otherwise.

Built 2026-12-21 by PLO lead-24 worker shortstack24 (branch `agent/plo-lead24/shortstack-prize-pricing`) on the owner's order of 2026-12-21 11:38 AM Chicago: the shorter Horse stacks must understand the value and position they are in, how important it is to finish in the money, and protect their stack. Standing rulings it keeps: no blanket rule (the price decides at every stage), not passive (it never adds a fold facing a raise, never touches a call, a re-shove or a blind defence), no open shove of 20-35 bb from early position, a 20+ bb stack facing an all in of under 3 bb calls as before, identity never selects a strategy.

## Why

Measured on hands dealt 2026-12-04 to 2026-12-21 11:40 AM Chicago (lane `shortstack24/STEP1.md`; 428 completed events, 209,718 hands; field stacks from each player's latest stack, the eliminated dropped; prizes by Malmuth-Harville finishing order on the event's real payouts; luck removed with the equity at the all in; SE clustered by player):

- The short Horse's first-in OPEN SHOVE (folded to it at 15 bb or less, HorseLogic Case A, the V71 chip push/fold table) is chip-positive at every stage (+1.1 bb) but prize-negative within 2% of the field of the money (-4.35 +/- 0.73 bp of the prize pool per shove, n 763 shoves by 505 Horses) and on the bubble (-26.2 +/- 10.3 bp, n 250 / 191), the fold charged the forced bets the Horse posts in its next hand.
- The reference matters: with the fold free (static ICM) the same shoves read -6.0 and -41.4 bp; with a full orbit charged to the fold +7.7 and +36.9 bp. One orbit is the bound that hides the leak.
- Re-shoves (+4.8 to +51.7 bp), calls of all ins away from the bubble, folds to lone all ins (exact equity, both Horse hands: calling would have lost at every stage) and every in-the-money and final-table jam measured fine; calls of all ins on the bubble (-19.2 +/- 10.9 bp, n 73) are not proven. The big-blind over-fold to small opens (84-89% at 5-15 bb at every stage) does not depend on the money and belongs to the blind-defence options.
- Cause in source: the Case A open jam reads the chip-EV Nash table with no prize input (players left, places paid, the ladder, the field, the cover, the cost of waiting). The two prize readers of that spot are off: `nashPushFoldIcm` (owner preflop hold; the Horse's factor against the field's largest stack, a free fold) and `holdemTournamentAllInIsPricedOnOpponentPrizeEquity` (NOT MET twice; one opponent, a full orbit charged to the fold, a 1.4x zone and a 1.05 floor). Root cause: `docs/horse-root-causes.d/short-stack-open-jam-read-no-prize-input.md`.

## What It Does

At the Case A open jam (folded to the Horse: no raise, limper, caller or all in ahead; to call at most one big blind; chart depth at most 15 bb), in a no-limit hold'em tournament with an ante, not a satellite, not All-In-Or-Fold, more than two left, late registration, re-entry and rebuy closed, with a trusted context (the engine's rule: a schema-1 context must be complete) carrying the field's stack vector, the payout ladder and every seat's stack slot (`HorseLogic.shortOpenJamPrizeJamProbability`, pricing in `server/src/engine/HorseHoldemTournamentShortStackOpenJamPrize.ts`):

- for every live player still to act behind the Horse, the pairwise Malmuth-Harville bubble factor of the Horse against him over the WHOLE field (shorter stacks at other tables included), risking the chips the two can contest, the bust valued at the place the Horse finishes where `icmBustPaysPlace` says so, and the FOLD valued at the Horse's stack less the chips it has posted in this hand and less the forced bets it posts in its next hand (`nextHandForcedBets`: the button moves one dealt seat; blinds and the big-blind ante or a per-player ante);
- the factors averaged with each player's chip-Nash share of calling a jam at their effective depth (the players who would actually call), moved toward 1 by the share of the award paid by place in bounty events;
- the jam read through the V2 push/fold table at that factor, PRICED NEVER ROLLED: where the V2 chance at that factor is at least one half the chip answer stands exactly as it rolls, otherwise the jam is not made; the option can only turn a jam into a fold or a check, and where the chip answer jams on every seed it gives one answer on every seed. The random draw is the chart's own, drawn at the same place; the option draws nothing from the global stream. A jam the tournament shove cap would rewrite (the early-seat ruling) is not priced. One clock population per decision.

Constants: `SHORT_OPEN_JAM_PRIZE_FACTOR_MAX` = 5 (the same clamp as `IcmModel.bubbleFactorOf`; listed in `docs/horse-prize-pressure-thresholds.json`). No zone gate, no factor floor, no fitted table, no identity.

Shared lines edited (unchanged with this switch off): `HorseLogic.ts` imports the module; Case A gains one branch ahead of the two existing prize readers (null keeps every reader below exactly as it was); the chart's roll is untouched (same line, same draw); the fold/check return carries the per-hand receipt where the price lowered the jam chance; the decision reset clears the option's pending state.

Receipts: `holdem_tournament_short_open_jam_prize_priced_seen`, `_chip_seen`, `_unpriced_seen`, and the per-hand rule receipt `holdem_tournament_short_open_jam_prize_fold` at the change site.

## Prior anchor

- Baseline: the chip-EV Nash push/fold table (unchanged); the prize factor is computed from public stacks and the payout ladder only.
- Population weight: none (no measured table; the call shares are the solved chip-Nash table's).
- Own record: none.
- No unshown cards: the engine reads only the deciding Horse's own cards.

## Evidence

Not graded. Before the grade only seen-data work (hands dealt up to 2026-12-21 11:40 AM Chicago), recorded in the lane log `shortstack24/LOG.md`; none of it is a grade.

## Replay

- Replay: NOT RUN (the one grade replays the window's open-jam nodes, arms off / on / offf, seeds 1, 7, 42)

## Tests

`server/src/engine/aHoldemTournamentShortStackOpenJamIsPricedOnPrizeAndWaitingCost.law.test.ts`: each factor equals an independent exact Malmuth-Harville calculation (written in the law) within 0.02 on fields of ten or fewer and an independent Plackett-Luce sample on a 300-player field; the next hand's forced bets equal an independent seat rotation; off is off; on, only all in -> fold or check, never a jam added, every change carries the per-hand receipt; facing a raise or an all in and at a cash table nothing changes; the 20+ bb vs under-3 bb call ruling and the no-early-open-shove ruling; the same answer on a seed twice and with Math.random replaced; no global draw; one population per priced decision; cost at most 1.5x. HARDENING: the second describe of the same file fails if the priced jam stops reading any of its inputs (players left vs paid, the ladder, shorter stacks elsewhere, the cover among the players behind, position and the players behind, the next hand's blinds and ante, an open field, the bounty share).
