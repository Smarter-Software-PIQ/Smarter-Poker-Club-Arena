# holdemTournamentHeadsUpOpenItWouldFoldToAShoveIsNotRaisedSmall: Authority For The Live Switch

**State: OFF** (ships dark; default OFF in source, read `=== true`; switchable `off / shadow / on_shadow / on`). Registered by its register migration in this pull request. Not graded: Evidence NOT MET. This file does not switch anything on. Its bars (lane record `plo-lead16-01BNteGa/huopen28/BARS-HUOPEN.md`) were hashed after the code was written and before it was compiled or run, and before any hand of the test window existed.

Built 2026-12-27 by PLO/NLH lane worker huopen28 (branch `agent/plo-lead28/hu-open-no-raise-fold`) on lead-28's order, after the owner's complaint of the same day (heads-up Sit & Go 63482f63, hands 63565454-73).

## Why

The Horse raised to 2.1 big blinds first in and folded to the all-in five times. On the hands at 9.3 and 12.5 big blinds in play it held the big stack. The push/fold line reads the Horse's own stack, so the chart was not asked and the deep opening routine opened; the tournament value step valued the all-in above the raise (79.63 against 48.04 chips, 92.87 against 49.41) and kept the raise inside its uncertainty band. Cause and size: `docs/horse-root-causes.d/the-push-fold-line-asked-the-horses-own-stack-not-the-stack-in-play.md`.

## What It Does

At exactly this node (`HorseLogic.holdemHeadsUpOpenNotRaisedSmallScope`), every condition public or the Horse's own two cards:

- two-card no-limit hold'em, a tournament, one board, no straddle, not an All-In-Or-Fold table, not a satellite, preflop;
- two players left in the tournament, both dealt in; the Horse first in (nothing voluntary yet, chips owed);
- the answer standing when the value step is reached is a raise that is not the all-in;
- the stack in play, the smaller whole stack of the two, is 15 big blinds or less (the line at which the push/fold chart already allows the Horse's own stack no small raise);
- the Horse's own cards fold to a shove over that raise at the engine's base all-in price: equity against the top `rejamWidth(depth)` of hands (the one width the all-in call price gives every re-jam, whoever makes it) below (stack in play - raise) / (pot after the call), bubble factor 1.

There the value step (`HorseTournamentUtility`, `firstInSmallRaiseGivesWay`) compares the values of its own evaluation of this decision, the ones the decision record stores as `tournament_utility`. Without the option the raise is kept unless another candidate's value less its uncertainty band is above every other candidate's value plus its band. With it, at this node only: where the all-in's point value is at least the raise's point value, the answer is the first of all-in, limp and fold in the evaluation's own ranking (value, then chip EV). Where the raise is valued above the all-in it is kept.

Why that is not a general loosening: the band is dropped for one comparison at one node, where the raise cannot be continued with (the cards fold to the shove), at 15 big blinds or less in play, between the last two players. It never replaces a fold, a limp or an all-in, so it never adds an all-in where the Horse was folding. How many small raises it replaces, by depth, and what each becomes is counted by replay (lane record `huopen28`), not asserted here.

It stands beside the push/fold chart, not over it: where the chart decides (the Horse's own stack 15 or less) the answer is an all-in, a fold or a check and never a small raise, so this node is never the chart's. `nashPushFoldIcm` (off) stands aside heads-up by its own law. It must NOT be on together with `holdemTournamentHeadsUpOpenShoveIsPricedOnItsMeasuredCallRate` or `holdemTournamentShortOpenShoveIsPricedAgainstTheSmallOpen` (both off; they turn all-ins into small opens at this seat) without a joint replay (lead-28, 2026-12-27).

Receipts: `holdem_tournament_hu_open_not_raised_small_seen` (occurrence counter), `holdem_tournament_hu_open_not_raised_small_all_in`, `_limp`, `_fold` (per hand).

## Prior anchor

- Baseline: the reference's small raise, kept wherever the node is not this one, the evaluation is unavailable, or the raise is valued above the all-in.
- Population weight: none of its own. The values are the engine's evaluation of this decision; the width behind "folds to a shove" is the all-in call price's base re-jam width.
- Own record: none. No opponent record is read.
- No unshown cards: only the deciding Horse's own two cards.

## Evidence

Not graded. Known limits: the values are the engine's own and that evaluation has not been checked against results at this node; a measurement on record (firstin24, all tournament hands of Dec 14 to 21, every table size, mostly Horse opponents) found the small open not proven worse than the shove for a covering Horse (+0.32 +/- 0.26 big blinds for the shove) and the weak shove worse than the small open from the small blind (0.49 +/- 0.16). The option is therefore judged on a result on real cards, heads-up only, kept small raises against replaced ones, split by how often the opponent has moved all in over a raise (lead-28, 2026-12-27), never on the engine's own value. Before Dec 14 no engine values are stored, so the size of the fault is counted on actions (626 small raises at 14 big blinds or less in play, 77 folded to an all-in, heads-up hands of Nov 14 to Dec 13).

## Replay

- Replay: NOT RUN (the audited-decision scorer was not run; the replays of the complaint's 20 hands and of the earlier heads-up set are in the lane record `huopen28` and had not run when this file was written)

## Tests

`server/src/engine/aHeadsUpOpenItWouldFoldToAShoveIsNotRaisedSmall.law.test.ts` (the answer follows the decision's own values at the node, with its RED arm; only a small raise is replaced; a hand that calls the shove keeps its raise; a satellite, a third player, 16 and 20 big blinds in play, All-In-Or-Fold and the Horse as the short stack decide as before; off equal to absent and to a truthy non-boolean; nobody's identity; the answer repeats) and `aHeadsUpOpenItWouldFoldToAShoveIsNotRaisedSmallIsFast.law.test.ts` (cost).

## Off Status

- Off status: booked 2027-01-02. Built 2026-12-27 on the owner's complaint; not proven on results. Its test is declared and countersigned (BARS-HUOPEN, lead-28, 2026-12-27, sha256 de32209325e6): hands dealt from 2026-12-28 00:00 Central with the option off, the first read at the END of 2027-01-02 00:00 Central if the minimums are met, then daily, the last at 2027-01-11 00:00 Central. Until a pass the option stays off.
