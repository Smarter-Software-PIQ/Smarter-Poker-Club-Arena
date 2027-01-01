# holdemTournamentBigBlindCallIsPricedAtEffectiveDepth: Authority For The Live Switch

**State: OFF** (ships dark; default OFF in source, read `=== true`; switchable `off / shadow / on_shadow / on`; it must not be put in the watch-only stage, see Cost). **Evidence NOT MET**: graded twice on unseen hands, NOT MET both times. First grade (`bbcall24`, 2026-12-24, window 2026-12-23 Chicago): Evidence NOT MET on B5 alone. Second grade (`succ27/B`, 2026-12-28, window 2026-12-25 00:00 to 2026-12-28 00:00 Chicago, 48,951 replayed decisions, 4,429 graded changes): `VERDICT: Evidence NOT MET (B2, B7a)` — B2 FAIL (4 of 4,431 changes outside node / near bubble) and B7a FAIL (3 of 337 changes near bubble); all other bars (B0, B1, B3–B6, B7b, B8–B12) passed. Bars written and hashed before this code: `bbcall24/BARS.md` sha256 `1aeca7430353aa19f44f876fb79b2464f212f0817ddd71a2b0654c59be0ee622`, amendment 1 `ee38ab3f9540fdfa409ebec66719774bde2c0d46c9a145f2f764e1082e0931c5` (the option does less), amendment 2 `e87ab22c37048667f8ede116b1e976b94e09a178239ec8af48c664e9f68bd11f` (tables rebuilt from one repository pull; no bar or rule moves). The verdict stands and the option stays OFF.

Built 2026-12-22 by PLO lead-24 worker bbcall24. Why: `docs/horse-root-causes.d/the-big-blind-read-his-own-stack-where-the-question-was-the-effective-one.md`.

## What It Does

Hold'em tournaments, preflop, three or more dealt: the big blind's FOLD to one non-all-in open of 2.5 bb or less, nobody else in, the call not all in, 25 bb effective or less, not a satellite. The fold becomes the call where the call is worth 0.25 bb over folding at the lower of two realised shares (measured, and 0.7), and in place of such a call the all in (12 bb effective or less) where that is worth 0.25 bb more on the opener's measured fold and again on 0.15 fewer folds. A call, raise or all in the engine chose is never changed. Near the bubble it stands down; in the money losses are weighted by the bubble factor. A knockout prize is not priced (where he covers the raiser the chip price is a floor).

Order: `holdemTournamentBlindDefenceIsPriced` on owns the node. Otherwise this option answers or keeps the folds of its node, and `holdemTournamentBlindDefenceIsRobustlyPriced` / `holdemTournamentBlindDefenceJamIsPricedOnMeasuredFolds` answer everything else as before (pair law). The re-shove options never act in a blind; the all-in call, opener, open-jam and satellite options never act on this node. The raiser's seat is counted from the blind really posted, so a dead small blind moves nobody.

Shared lines: `HorseHoldemTournamentRaiseDefenceWiring.ts` (one branch before the node kinds, one helper), `HorseLogic.ts` (one receipt block).

## Prior anchor

- Baseline: hands dealt 2026-12-04 to 2026-12-10 only, one repository pull and fit (`holdem-tournament-big-blind-call`, reproduced 4,605 of 4,605 cells): 52,192 opens (Horse openers' cards), 5,411 answers to a big blind's all in (every opener, public actions), 19,044 really played big-blind calls (Horses).
- Population weight: each player once in a cell; an own cell needs 10 players and none above 30%; shares pulled toward their parent by measured weight.
- Own record: none.
- No unshown cards: no card of a person was read at any step.

## Evidence

Not graded. Before Dec 11 (fit data, first tables; the rebuilt ones move the count of changes from about 2,220 to 2,090 a day): the all-in price against 5,501 really played big-blind all ins is +0.028 +/- 0.045 bb off with runouts at their equity; added calls valued by the other half of the players' real calls earn +0.725 +/- 0.088 bb where the price says +0.628 (n 13,624).

Priced on today's opens, today's answers to an all in and today's postflop play: the grade's drift check fails if any of them has moved.

## Cost

Table reads only; the prize model is asked only after a chip price clears the margin. The older option's 28 breaker trips come from the watch-only stage charging one-off pauses and young collections to whichever option is running (its own code costs 0.1 to 0.4 ms); that stage would do the same here, so this option is graded by replay.

## Replay

- Replay: NOT RUN (the grade is a replay of one day after the pin)

## Tests

`server/src/engine/aHoldemTournamentBigBlindCallIsPricedAtEffectiveDepth.law.test.ts`: the defect, an independent calculation to 1e-9 bb, only folds replaced, one answer per state, scope, order with the older options, the weakest hands folded, seats with a dead small blind, self-calibration, registration, cost. `server/src/engine/aPreflopDepthGateSaysWhoseStackItReads.law.test.ts`: the register of own-stack gates.

## Off Status

- Off status: dead. Graded twice on unseen hands (bbcall24 2026-12-24 NOT MET on B5; succ27/B 2026-12-28 NOT MET on B2 [4 of 4,431] and B7a [3 of 337 near bubble]); option stays OFF.
