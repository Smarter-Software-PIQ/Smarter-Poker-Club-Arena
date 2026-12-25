# holdemTournamentIcmClocksAreSharedPerTable: Authority For The Live Switch

**State: OFF** (ships dark; default OFF in source, read `=== true`; switch it `off` or `on` only: its shadow re-decision would build every population again in the isolated 16-entry shadow cache, the cause of the Dec 8 rollbacks of holdemTournamentIcmCacheIsTableShared). Registered by migration `20261221160213_horse_option_register_holdem_tournament_icm_clocks_shared_pe`. **Evidence NOT MET**: not graded yet. Its bars were written and hashed before the option was built and before any hand of its grade window existed (lane folder `plo-lead16-01BNteGa/icm24/b/BARS.md`, sha256 `3a750dc1137759b4...`). One build, one grade, on No Limit Hold'em tournament hands dealt from 2026-12-23 00:00 Chicago.

Built 2026-12-21 by PLO lead-24 worker icm24 (branch `agent/plo-lead24/icm-clocks-shared-per-table`).

## Why

Big tournament fields made Horse decisions slow: the Phase 7 prize-pressure (ICM) work rose to 13.2 ms per decision live on Dec 21 (8.8 ms Dec 20), and in the 818-entrant event up to 62% of full-table preflop decisions passed 50 ms, which skips the post-action shadow stage. Profile (icm24, offline replay of 60,185 real NLH tournament decisions Dec 19-21, 20 events, production switch rows): at 201-800 players left the ICM work is 4-5 ms of a 13.5 ms decision, and most of it is building Monte Carlo clock populations: 8.4 Phase 7 builds and 7.6 icmRisk-premium builds per hand, exactly one per deciding seat, although no stack at any other table changed during the hand. The generator seed holds the deciding seat's index, so each seat's population is different numbers; it cannot be reused without changing them, so the reuse is this option and not a speed-only change.

## What It Does

In No Limit Hold'em tournament decisions priced by Monte Carlo (more than 10 live players): (1) the Phase 7 utility's action estimator (and Phase 13 and the continuation, which reuse its input) is the table-shared clock population, seeded without the seat, one per table field snapshot (table seats mutable, every other stack exact); (2) the icmRisk survival premium (`IcmModel.bubbleFactor` called without table indices) reads one all-player population per field size, trial count and payout curve, whose clocks depend on no stack and no seat. Same trial rule and caps (MC_MAX_TRIALS 1,200, MC_MIN_TRIALS 96, MC_TARGET_CLOCK_DRAWS 240,000), same exact recursion at 10 or fewer, same 60-player limit of the bluff ICM price: the option never turns on `holdemTournamentIcmCacheIsTableShared` (whose scope selects the 200-player limit and pins hand snapshots). A decision can change only where the Monte Carlo clocks differ: measured before the build, 0.57% of big-field decisions change across four clock seeds (10,712 decisions, 0.33% per seed pair). Cash, Omaha and every other phase are untouched.

Receipts: `holdem_tournament_icm_clocks_shared_per_table_seen` and the per-hand rule receipt `holdem_tournament_icm_clocks_shared_per_table_decided` (a shared population served the decision).

## Prior anchor

- Baseline: the engine's own Malmuth-Harville / Plackett-Luce prize equity of the stack vectors (exact at 10 or fewer, seeded Monte Carlo above), unchanged; only which seeded clocks a seat reads changes.
- Population weight: none. No population table enters.
- Own record: none. No opponent record, style or identity is read; every seat at a table reads the same clocks.
- No unshown cards: public stacks and the payout ladder only.

## Evidence

Not graded. Bars (BARS.md): B0 flag-off 0 of 34,254; B1 off arm equals the base tree on every grade node; B2 no change outside NLH tournaments with more than 10 left; B3 every prize-pressure threshold and limit unchanged (law); B4 the same answers in any node order and cache state; B5 cost at 101 or more left: mean on at most 0.85 of off, p99 and the share over 50 ms not higher; B6 changed decisions judged by the repeatability rule against a large-sample reference (20 x trials, 5 clock salts), not worse at 2 SE, at least 60 judged; B7 HVH-TRN2 restricted row, newly wrong at most fixed + 2.

## Replay

- Replay: NOT RUN (the one grade runs on hands dealt from 2026-12-23 00:00 Chicago, from the lane's `icm24/b/job/grade.sh`)

## Tests

`server/src/engine/aHoldemTournamentIcmClocksAreSharedPerTableIsFast.law.test.ts`: a nine-seat hand at a 400-player field builds at most one population per reader on and one per seat off; on, every answer is the same from a cold or warm cache and in any seat order; off is the seat-seeded estimator exactly; the option never turns on the older table-shared mode and never moves a trial count; the grade reference scope at scale 1 and salt 0 is the live estimator and no engine or service module enters it; the prize-pressure work of a hand costs at most 0.8 of today (measureRelativeCost).

## Off Status

- Off status: booked 2026-12-27. icm24/b/RUN-GRADE.sh, daily to 2027-01-05. A pass alone does not allow a switch (BARS-AMEND-2).
