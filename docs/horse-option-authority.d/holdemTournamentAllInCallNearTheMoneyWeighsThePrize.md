# holdemTournamentAllInCallNearTheMoneyWeighsThePrize: Authority For The Live Switch

**State: OFF** (ships dark; default OFF in source, read `=== true`; switchable `off / shadow / on_shadow / on`). Registered by its declaration (`server/src/engine/horseOptions/declared/holdemTournamentAllInCallNearTheMoneyWeighsThePrize.json`) and the register migration in this pull request. **Evidence NOT MET**: never graded. Its test is declared in the lane file `nashcalls28/BARS-NASHCALLS.md` (hashed 2026-12-27 4:10 PM Chicago, before this code existed and before any hand of its window existed): hands dealt from 2026-12-28 00:00 Chicago, main read at the first midnight from 2027-01-02 with 300 changed calls. Until that read is MET the option stays OFF.

Built 2026-12-27 by PLO lead-28 worker nashcalls28 (branch `agent/plo-lead28/all-in-call-near-the-money-weighs-the-prize`) for fix-list item 1, on the owner's order of 2026-12-27 3:52 PM Chicago to review the tournament fixes and release what is safe. Standing rulings it keeps: no blanket rule (a price, not a list of hands), Horses are not made passive (first-in shoves are untouched), identity never selects a strategy.

## Why

- The leak and the earlier test: `docs/horse-root-causes.d/the-payout-aware-push-fold-option-was-one-switch-for-two-decisions.md`.
- `nashPushFoldIcm` (2026-11-15) was replayed by lane worker bubble27 on 13,674 real No Limit Hold'em tournament hands of 2026-12-04 to 2026-12-21, on bars hashed before the data (lane `cm27/bubble/nash/BARS.md` and three amendments; verdict `bubble28/VERDICT.md`). Every bar was met but one: before the money it keeps only 912 of 1,580 first-in shoves (58%; the bar is 60%), so the whole option is not switched on.
- Its calls, read alone (lane `nashcalls28/EVIDENCE.md`; hundredths of a percent of the prize pool, folding minus calling, +/- 1 standard error): 781 changed calls +15.73 +/- 3.37; in the money 554: +14.36 +/- 3.13; before the money 227: +19.09 +/- 8.54; by what the stacks really won +13.24 +/- 3.47; it keeps 918 of 1,162 calls before the money (79%); still +10.45 +/- 1.76 without the largest 5% of hands. Declared apart before the data: only "calls and shoves apart" (N4), "not passive, calls" (N6) and the pooled call reading; the rest is a slice chosen after the result was seen, which is why this option is graded on new hands and not switched on from that replay.
- Not shown by that replay: play against people (9 changed calls had a person dealt in); the size of the gain before the money (met narrowly; not positive without its 3 best events); knockout events (it changes 6% of calls before the money there).

## What It Does

At the first-caller table (`HorseLogic`, NASH CALL VS JAM), in a No Limit Hold'em tournament, where a Horse not yet in the hand faces a lone first-in all in of 20 big blinds effective or less:

- `allInCallNearTheMoneyFactor` reads the Horse's own bubble factor for the chips contested (`payJumpBubbleFactor`, the bust valued at the place it pays), where a pay jump is live: in the money, hand for hand, the feed's near-bubble flag, or players left at or under the larger of paid + 1 and 1.15 x paid.
- The table's call share is read at that factor and is never above the chip share (the smaller of the two), so the same draw can only turn a call into a fold. No second draw is made: the table's own draw decides, at the lower share.
- Nothing else reads it: a first-in shove and a re-shove are the option-off decision, seed for seed.

Unchanged: satellites; All-In-Or-Fold; sit-and-gos and Spins; two or fewer players left; progressive and mystery knockout events; a stage record that is missing or not complete; stacks or prizes that cannot be read; cash; Omaha; fixed limit.

Order (`docs/horse-option-preemption.json`): `nashPushFoldIcm`, `holdemTournamentAllInIsPricedOnOpponentPrizeEquity`, `holdemTournamentShortStackAndBountyIsPriced` and `horsePreflopIsPricedNeverRolled` each own the call where they are on and answer it; this option then reads nothing. After it: a call it keeps goes on to `holdemTournamentColdCallPricesThePlayersBehind` as before; a fold it makes of an all-in player whose knockout head the Horse can win is still priced by `holdemTournamentKnockoutHeadIsExactAndTheJamIsReadByRole` (ON), which may call it back, so the head has one owner. The Phase 7 arbiter reads the prize after a kept call exactly as it does today: two gates, each reading the prize once, never one price counting it twice; the Dec 4-21 replay ran both together.

Receipts: `holdem_tournament_all_in_call_near_the_money_priced_seen`, the per-hand rule receipt `holdem_tournament_all_in_call_near_the_money_fold` at the change site where the chip table calls the hand outright, and `holdem_tournament_all_in_call_near_the_money_mixed_fold_seen` where the chip table itself mixes the hand (the fold may be this option's; a second draw to tell would be a new coin flip, which the draw census forbids).

## Prior anchor

- Baseline: the solved first-caller table at the Horse's bubble factor; no measured table of its own.
- Population weight: none. Own record: none.
- No unshown cards: the engine reads only the deciding Horse's own cards.

## Evidence

Not graded. Seen-data work only (above); none of it is a grade of this build. People: a pass of its test shows prize money saved against Horses only; the switch also needs the worst case against people, a standing count from the first hour and the rollback rules of `nashcalls28/BARS-NASHCALLS.md`.

## Replay

- Replay: NOT RUN (its changes on the lane's Dec 4-21 set are proven equal to the old option's call changes by the lane's replay, recorded in the pull request; no audited-decision scorer row is part of its bars)

## Tests

`server/src/engine/aHoldemTournamentAllInCallNearTheMoneyWeighsThePrize.law.test.ts`: see `docs/laws.d/server-src-engine-aHoldemTournamentAllInCallNearTheMoneyWeighsThePrize.md`.

## Off Status

- Off status: booked 2026-12-27. Main read at the first midnight from 2027-01-02 that holds 300 changed calls (lane `nashcalls28/BARS-NASHCALLS.md`); no ON row before `holdemTournamentColdCallPricesThePlayersBehind`'s open window has graded. Moved by one day on 2026-12-28 (the lane lead's ruling, before any hand of the window existed): the test reads hands dealt from 2026-12-29, every END is one day later, and only decisions whose live tournament context is on record count toward its bars. One scope clause is amended in a file of its own beside the bars.
