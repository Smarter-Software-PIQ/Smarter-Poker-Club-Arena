# holdemTournamentReraisedOpenerIsPricedByHandClass: Authority For The Live Switch

**State: OFF** (ships dark; default OFF in source, read `=== true`; switchable `off / shadow / on_shadow / on`). Registered by migration `20261221023101_horse_option_register_reraised_opener_priced_by_hand_class`. **Evidence NOT MET (not graded yet).** Its bars were written and hashed before any option code (lane record `plo-lead16-01BNteGa/rangeclass24/BARS.md`, sha256 `93fb2aa8f99ce867...`; amendment `rangeclass24/BARS-AMEND-1.md` `2d2cb8339c0cadb2...`, hashed before the held-out tests were run and before any code), on hands dealt from 2026-12-21 00:00 Chicago; one grade runs once from `rangeclass24/job/grade.sh` through the lane's grade guard. Nothing here claims MET.

Built 2026-12-20 by lane lead-24 worker rangeclass24, the successor of `holdemTournamentReraisedOpenerIsPricedBySize` (#13806 with the position follow-up #13814; not graded when this was built; its range-calibration bar read -0.0086 +/- 0.0024 against a limit of about 0.0080 on seen Dec 17 data). The predecessor and its code path are unchanged: with only its switch on it behaves exactly as built. Diagnosis: `docs/horse-root-causes.d/the-reraised-opener-priced-a-limp-reraise-and-a-lucky-realisation.md`.

## What It Does

The predecessor's node and answers, unchanged: No Limit Hold'em tournaments, preflop, not All-In-Or-Fold, the exact public line (folds, the Horse's one first-in raise, folds, one re-raise, folds); aces, kings, queens and ace-king never touched; it stands aside where the engine's own non-all-in 4-bet line is measured to be worth more; otherwise the best of fold, call and all in (all in at 40 big blinds effective or less) in one canonical form; a non-all-in raise is never made. What changes is the re-raiser's range and the call's realisation (`HorseHoldemTournamentReraisedOpenerByClass.data.ts`):

1. **A weight per hand class** (169) instead of ten strength bins. A bin spread its share evenly over its classes, so the shape of the range inside a bin was never measured.
2. **The opener's exact position**: the number of players who acted after the Horse's open (1 to 7, 8 or more), not three groups (the groups hid a trend of +0.004 at 4 behind to -0.015 at 5 behind).
3. **The opener-hand association**: the Horse holding class o prices against w(x) x exp(beta x g(o) x g(x)), g the centred log strength place, beta fitted by maximum likelihood with each re-raiser counted once (raise 0.0182, all in 0.0150). Stronger opens meet stronger re-raises beyond card removal (bigger opens carry stronger hands and meet tighter re-raises); a marginal table priced every strong opener too kind.
4. **Shrinkage measured, not chosen**: each cell is pulled toward its parent as a posterior mean, (n shares + a parent) / (n + a), n its players, one a per level estimated by the method of moments on the strength profile (the data file header lists them).
5. **Card removal once**: the table is the range before card removal (each re-raise weighted by the combos of its class over the combos left after the opener's class); `equityVsRange` removes the Horse's cards once.
6. No own-record stretch (a per-class table has no strength axis to stretch). Fold to an all-in 4-bet and the 4-bet line are the predecessor's tables, unchanged.

## Prior anchor

- Baseline: the engine's existing preflop answer; the option replaces it with a price at the node.
- Population weight: `HorseHoldemTournamentReraisedOpenerByClass.data.ts`, hands 2026-11-23 to 2026-12-19 00:00 Chicago, before the grade window (fit `server/scripts/holdem-tournament-reraised-opener-fit/fit6.py`); each player counted once in a cell, 10 players and no player over 30% (46 cells refused and priced by their parent); the call's realisation fitted on calls with play left, run-out luck removed. The tables pool every re-raiser (people are about 3% of re-raisers).
- Own record: not read (see 6 above).
- No unshown cards: at a decision the engine reads public actions, stacks and the deciding Horse's own cards against the measured tables.

## Evidence

Not graded. Pre-grade tests declared in the bars before they were run, fit to Dec 13 and tested on hands of Dec 14 - Dec 18 (Chicago), once: range calibration (his real class's equity minus the priced equity, priced population) +0.0011 +/- 0.0011 (n 18,826; limit 2 SE + 0.001), by the opener's strength band +0.0000 / +0.0021 / -0.0002, by players behind +0.0017 / -0.0006 / +0.0016, where the predecessor's table reads -0.0056 overall and -0.0191 on the top 5%; call centring (luck removed) +0.194 +/- 0.240 bb (n 6,619), -0.225 +/- 0.213 at stack-to-pot under 1.5 (n 3,185): centred. Lane record `rangeclass24/fit/out/heldout.txt`.

## Replay

- Replay: NOT RUN (no audited set of opener-facing-a-re-raise decisions with both hands exists in the repo; the lane's one grade replays the window and the HVH-TRN2 set inside it)

## Tests

`server/src/engine/aHoldemTournamentReraisedOpenerIsPricedByHandClass.law.test.ts`: classes, scores, beta, every cell lookup, the tilted equities and the realisation against an independent calculation; every own cell keeps 10 players and no player over 30%; the table is calibrated by construction against its own fit sample at every level it is keyed on, through the pricing path, and the same check fails on card removal applied twice, on the association left out and on the ten-bin table; the predecessor's node tests under this switch (exact line, 721d1ef3 untouched, strong hands untouched on every seed, one answer per state or every handed answer untouched, seeds, off is off); precedence over all three predecessors; other nodes and cash untouched; cost against off and against the predecessor. The generic final-step law `aFinalStepOptionAnswerIsOneFunctionOfTheState` covers the option.
