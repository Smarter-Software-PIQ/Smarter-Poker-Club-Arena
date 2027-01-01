# holdemTournamentAllInCallFoldHoldsForPeopleAndForHorses: Authority For The Live Switch

**State: OFF** (ships dark; default OFF in source, read `=== true`; switchable `off / shadow / on_shadow / on`). Evidence NOT MET (not graded yet): one build, one grade, on hands dealt from the first midnight Central after the final pin, which waits until coldcall30's option and `nashPushFoldIcm` are settled; `holdemTournamentThreeBettorCallsAllInFourBetOnItsMeasuredRange` stays off until the graded end. Its bars (lane `people27/BARS.md`, version 2, sha256 33fddcc4) were hashed after the code was drafted and before any hand of the window existed; version 1 was withdrawn after an independent review. Registered by its register migration in this pull request (`supabase/migrations/20261227062647_horse_option_register_all_in_call_fold_holds_for_both.sql`).

Built 2026-12-26 by PLO lead-27 worker people27 on the owner's order of 2026-12-26: close to the money a Horse locks down, gets in the money, and then gets its stack in. Standing rulings it keeps: no blanket rule (the price decides at every stage), identity never selects a strategy, a stack of 20 bb or more facing an all in of under 3 bb calls.

## Why

`docs/horse-root-causes.d/the-all-in-call-price-pooled-people-and-horses.md`. Its predecessor reads two tables fitted on people and Horses together, both refuted against people, and the switch tool rightly refuses it.

## What It Does

The last step of a preflop decision (`HorseLogic.holdemAllInCallBothFinal`; `server/src/engine/HorseHoldemTournamentAllInCallBothPopulations.ts`), at the node of `holdemTournamentAllInCallIsPricedOnPrizeAndOverCalls` and with its price (`HorseHoldemTournamentAllInCallPrize.ts`, one implementation): the Horse has not put chips in by choice, faces an all in, 25 bb effective or less, three opponents in the pot at most. The call and the fold are valued in prize money on the Horses' own measured numbers; where that price says fold beyond its error, once more on people's own. Where both say fold, the two mixed pots are asked as well (one population's all in, the other's players behind). Only where all four say fold does the call, or a re-raise over the all in, become a fold. It makes no call, raise or all in. A cell a population has not enough hands for reads the next broader cell of the SAME population; where there is none, the answer stands.

Bounty events: priced where every all in in the pot covers the Horse, so no head can be won, whatever bounty option is on; elsewhere the bounty options own the spot. Satellites, All-In-Or-Fold, an entry still open, cash: untouched.

Against the other options: its predecessor stands aside where it is on. `holdemTournamentShortStackOpenJamIsPricedOnPrizeAndWaitingCost` acts on a hand folded to the Horse, this one facing an all in: no decision belongs to both, neither acts first, and both may be on. It runs after `holdemTournamentAllInCallIsPriced`, the first-caller chart and `nashPushFoldIcm`, and only overturns chips they put in.

## Prior anchor

- Baseline: Horses and people, each on their own table. Horses' answers in cells (60 answers, 12 players, nobody over a fifth of the weight, an error of 0.07 or less); people's answers one weighted logistic model (3,965 answers by 100 people, nobody over a fifth), which misses people left out of the fit by -0.001 +/- 0.022 under 6 bb to add and -0.003 +/- 0.016 above; all-in ranges with 60 all ins by 20 players.
- Population weight: a Horses' answer cell is pulled to its neighbour sizes with the weight of ten players; the people's model has a ridge of 1.
- Own record: none.
- No unshown cards: people's all ins only where shown at showdown and not mucked.

## Evidence

Not graded. Development figures only, on every Horse spot of 2026-12-06 to 21 whose hand was still on record (10,376; partly the tables' own fit window), in hundredths of a percent of the prizes a changed decision, the error the larger of by Horse and by event: near the money +18.2 +/- 3.5 (659; without the 5 largest +14.8), near and not a bounty event +12.8 +/- 3.7 (510; +8.9), all +12.0 +/- 1.4 (2,990); the calls it leaves alone -8.3 +/- 0.9. A first, smaller sample chosen by what happened after the call had read a third higher and is withdrawn. Nothing is claimed for the bubble alone.

**The value against people is modelled, not proven**: about two changed decisions a day have a person in them. The bars test people's tables on people instead; without that part a pass allows watch-only at most, which is not "Evidence MET"; people's tables may then be tested once more on later hands. ON needs every bar and the switch preflight. The worst case is a person who learns that Horses fold and moves all in with anything, again and again; no window before the switch can show it. People's all ins that everybody folded to are never seen. After a switch to on, a read every 14 days of how people move all in on Horses, what they show and how they answer, with a rollback line (the bars say where).

## Replay

- Replay: NOT RUN (Evidence NOT MET; ships dark, default OFF; pending unseen 12-to-21-day grade in lane people27)

## Tests

`server/src/engine/aHoldemTournamentAllInCallFoldHoldsForPeopleAndForHorses.law.test.ts`, `tests/unit/holdemTournamentAllInTwoPopulationsFit.test.ts`.

## Off Status

- Off status: needs a test. One grade of 12 to 21 days from the first midnight after its final pin (lane `people27`); its job is drafted and has not run.
