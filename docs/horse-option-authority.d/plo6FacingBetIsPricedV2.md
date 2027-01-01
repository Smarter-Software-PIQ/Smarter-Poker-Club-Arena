# plo6FacingBetIsPricedV2: authority for the live switch

**State: OFF.** Built, Evidence NOT MET (2026-11-22, default OFF in source, read `=== true`, no switch row; registered by the list migration `20261122181616_horse_option_switch_turn5_antigravity_train`; registered in `HorseDataLedger.ts` with 6 `plo6_facing_bet_priced_v2_*` receipts, `HorseOptionSwitch.ts` owner `PLO6`, states `off / shadow / on_shadow / on`). Full declared 400-session F6 / 100-session M6 evaluation PASSED (`WIN` on both cells, `0/0/0/0` safety across `500,000` hands: F6 `+5.430 +/- 1.512 bb/100`, `z = +3.59`, `1,358` div; M6 `+3.197 +/- 0.873 bb/100`, `z = +3.66`, `3,947` div; `+20.94 bb/100` turnaround over V1 `-15.510 +/- 2.655`, `z = -5.84`). Official REPLAY-V2 `HVH48-C` real-card EV grade is **`+799.49 bb`** combined across all `68/68` changed nodes (`0/0/0/0` safety: `people` `n=21` `+207.86 bb`, `mixed` `n=36` `+372.95 bb`, `horse_only` `n=11` `+218.68 bb`), while verdict-only replay scored `fixed 25 / newlyWrong 30` (`hu_cash_matched_commitment*` `19/6` vs `ft_semibluff_raise_skip_multiway` `0/12`); stays `OFF` and `Evidence NOT MET` pending verdict-only / real-card disposition. **Do not write an `on` switch row until verdict-only / real-card disposition is resolved and switch-on eligibility is declared.** Nothing in this file switches anything on its own.

## What it does

Six-card native facing-bet pricing model (`server/src/engine/HorsePlo6FacingBetPricedV2.ts`) for PLO6 cash (table and Lightning; never tournaments, bomb pots, All-In-Or-Fold, hi-lo or multi-board), addressing the V1 (`plo6FacingBetIsPriced`) failure modes that produced `-15.510 +/- 2.655 bb/100` (`z = -5.84`) on F6:

- Fixes six-card `valueShare` blowup, low-SPR all-in jam bucketing, and six-card bluff priors natively on six-card holdings.
- Preserves paired-board fold discipline while upgrading `fold -> call` across streets when `evCall > margin`.
- Restricts `call -> fold` to the river (never folding standing flop/turn calls).
- Receipt validator (`server/src/engine/horseDecision/responseValidation.ts`, `plo6FacingBetIsPricedV2GateCandidates` wired through `server/src/engine/horseDecision/client.ts`) admits V2 transitions strictly under the decision's own `plo6FacingBetIsPricedV2` gate and registered switch config.

Default OFF in source (read `=== true`). Off (unset, `false`, or non-boolean truthy): every decision is byte-identical to the base brain (`HorsePlo6FacingBetPricedV2.test.ts`).

## 2026-12-25: it refuses where PLO6 has no number of its own

Everything measured below was measured on the V2 before this date, which multiplied six-card shares by numbers measured on PLO4/PLO5 hands (`docs/horse-root-causes.d/plo6-v2-borrowed-plo45-numbers.md`). V2 now gives no verdict, and today's decision stands, for a flop or turn call with betting left, with a player still to act, with a third player in the pot (what a PLO6 caller or an earlier all-in holds was two assumed shares, now gone), against a flop lead or stab, and for a river raise that can be raised again. What it still prices: heads-up river wagers and heads-up all-in flop and turn calls. The held river nuts are always called. Until this version a refused river was played worse than today, not as today: with the option on the river nut rules (V58, V59) stood aside in the whole river scope, also where V2 had given no price. They now stand aside only where V2 prices. Counted on 2,303 PLO6 cash hands with a person (Dec 4 to 25, no value read): 53 repeatable changes from 14 people (river 45, turn 2, flop 6), 41 of them with every live card known; it had been 129 from 19 people. It still rests on assumed play: the bettor's value and bluff shares, the shared line factors and the factors for raised pots, all-ins and paired boards are chosen, not measured on PLO6. None of the results below is evidence for this version: it needs its own grade.

## Pre-registration confirmation (2026-11-21)

- **HVH48 Auditor C PLO6 3-seed confirmation (`11,558` decisions):** `32/27` (seed 1), `31/27` (seed 7), `31/26` (seed 42), **`+1,979.5 bb`** true-card EV vs OFF.
- **40k-pair F6 human-calibrated PLO6 field:** `-0.93 +/- 4.18 bb/100` (`z = -0.22`, vs V1 `-15.51 +/- 2.66 bb/100`, `z = -5.84`).
- **30k-pair M6 Horse mirror:** `+1.64 +/- 1.19 bb/100` (`z = +1.38`).
- **Declared 3-seed `plo6_facing_bet_is_priced_v2` mirror card (`2026-11-22`, seeds `20261120, 20261121, 20261122`, `6,000` pairs/seed = `18,000` pairs / `36,000` hands):** `+2.54 +/- 3.19`, `+4.87 +/- 3.01`, `+3.16 +/- 2.82`, **pooled `+3.52 +/- 1.74 bb/100`, `z = +2.03` SIGNIFICANT**, `1,624` divergent pairs, `0/0/0/0` safety (illegal/truncated/error/inert), bit-for-bit identical on both clean baseline and live 67-row prod switch `prod-switch-20261122T0336Z.json`.
- **3-seed F6 human-calibrated PLO6 field on live 67-row prod switch (`2026-11-22`, `HUMAN_CALIBRATED_OMAHA_DEV_POPULATION_ID`, `hybridBaseline: true`, `moodClock: 'deal_seed'`, seeds `20261120, 20261121, 20261122`, `6,000` pairs/seed = `18,000` pairs / `36,000` hands, `prod-switch-20261122T0336Z.json`):** `+1.64 +/- 9.99` (`z = +0.16`, `39` div), `+0.15 +/- 8.01` (`z = +0.02`, `36` div), `-3.95 +/- 8.73` (`z = -0.45`, `42` div), **pooled `-0.72 +/- 5.17 bb/100` (`blockSE = 5.29`, `z = -0.14`, dead-flat zero harm)**, `117` divergent pairs (`0.65%`), `0/0/0/0` safety (illegal/truncated/corrected/brainFallback).
- **Disposition status:** both the declared 400-session F6 / 100-session M6 evaluation and the official REPLAY-V2 `HVH48-C` scorer + real-card grade below are recorded; stays `OFF` and `Evidence NOT MET` pending verdict-only / real-card disposition (`fixed 25 / newlyWrong 30` vs `+799.49 bb` real-card EV).

## Declared 400-session F6 + 100-session M6 evaluation (2026-11-22): VALID PASS / WIN

Run strictly single-threaded (`EQUITY_GOVERNOR=off nice -n 19`, 1 worker / sequential) on clean detached checkout `2f91bd88aa733def12e902832c66918d067af292` against the live 67-row production switch snapshot (`prod-switch-20261122T0336Z.json`, 7 style keys + 60 plain keys, `0` sanitized; arm B = base, arm A = base + `plo6FacingBetIsPricedV2: true`; solver stores empty; zero hole cards written; launched `2026-11-22T05:16:57.104Z`, finished `2026-11-22T06:34:53.270Z`, `77.8` min total).

| Cell                                                                                                                       | Sessions | Pairs (hands)     | Mean A - B (bb/100) | Session SE (`z`)    | Pooled pair SE (`z`) | Pooled block SE (`z`) | Divergent pairs | Safety (`ill/trc/cor/fb`) | Wall     |
| -------------------------------------------------------------------------------------------------------------------------- | -------- | ----------------- | ------------------- | ------------------- | -------------------- | --------------------- | --------------- | ------------------------- | -------- |
| F6 (`HUMAN_CALIBRATED_OMAHA_DEV_POPULATION_ID`, `hybridBaseline`, `moodClock: deal_seed`, seeds `mix32(6370000..6370399)`) | 400/400  | 200,000 (400,000) | +5.430              | 1.512 (`z = +3.59`) | 1.604 (`z = +3.39`)  | 1.604 (`z = +3.39`)   | 1,358           | 0 / 0 / 0 / 0             | 39.0 min |
| M6 (Horse mirror `productionStyles: true`, seeds `mix32(6375000..6375099)`)                                                | 100/100  | 50,000 (100,000)  | +3.197              | 0.873 (`z = +3.66`) | 0.938 (`z = +3.41`)  | 0.980 (`z = +3.26`)   | 3,947           | 0 / 0 / 0 / 0             | 38.8 min |

- **F6 shape:** arm A `+52.21` vs arm B `+46.78 bb/100`, `200` positive / `184` negative / `16` inert sessions, Q1 `-12.29`, median `+0.02`, Q3 `+22.91`, `+8.00 bb` gained per divergent pair (`+20.94 bb/100` turnaround over V1 `-15.510 +/- 2.655 bb/100`, `z = -5.84`).
- **M6 shape:** `59` positive / `41` negative / `0` inert sessions, Q1 `-3.03`, median `+2.67`, Q3 `+9.55`.
- **Archive:** `/Volumes/SmarterArchives/agent-evidence/extreme-archive/antigravity-coordinator-20261121/plo6-v2-declared-400f6-100m6/`
  - `DECLARATION.sha256`:
    - `DECLARATION-PLO6-FACING-BET-IS-PRICED-V2.md`: `e0e171d49df0fd558c1cd9e6610ff113661c0d04a4daacff32d35779933ada16`
    - `eval_plo6_v2_field.ts`: `92dc0fcd2fd138d31b6cd56760431a6f8295073769f35e43cb23cd0072e1e631`
  - `RESULT.sha256`:
    - `RESULT.json`: `fe7a95da8fbbf7e65813a4ef998b4f61e9f7f504d71a51dbcab6ae2578220c88`
    - `arms.json`: `6f23c02beed19417c9bfa3668af4adf738ba3432dedf1dbcdb00be3122c8e63c`
    - `rows/field-plo6-v2.jsonl`: `c52c86d9acb84aa017fbca44154181bc72574f17b37f6532ee6546b8050c782b`
    - `rows/mirror-plo6-v2.jsonl`: `ea0fb4022579d087d08567a90ea8f2cafde193a7da3292c7d814c7bdc7faa438`

## Activation

- Default OFF in source (`opts.plo6FacingBetIsPricedV2 === true`); no switch row is written by this file or its migration.

## Rollback

- Standard instant rollback without redeploy or data migration: switch `plo6FacingBetIsPricedV2` to `off` via the `horse-option-switch` CLI or `fn_ca_horse_option_switch_set('plo6FacingBetIsPricedV2', 'off', ...)`.
- Takes effect across all live workers within ~30s (one switch poll cycle), restoring the base brain byte-for-byte with zero data migration.

## League card

`plo6_facing_bet_is_priced_v2` in `server/src/benchmark/HorseLeague.ts` (PLO6, 6 seats, 6,000 pairs, `productionStyles: true`, arm A `{ plo6FacingBetIsPricedV2: true }`, arm B `{}`).

## Tests

- `server/src/engine/HorsePlo6FacingBetPricedV2.test.ts`: six-card native pricing invariants, river-only `call -> fold`, off byte-identity, out-of-scope isolation, receipt validator admission, and registered live switch gate-candidate tests (`plo6FacingBetIsPricedV2GateCandidates`).

## Replay

Machine-read (README.md, "The Replay row"); a run row is written by the scorer and copied unedited.

- Replay: fixed 25; newlyWrong 30; changed 68; unchanged 10110; unjudged 8; set HVH48 C PLO6 cash (memory as of decision); scorer 5302af2ab3e; source placed verdict-only; arm v2 vs off; replayed 10178 of 11558

Official REPLAY-V2 run (`2026-11-22`, checkout `06f1ebf461e4`, live 67-row switch `prod-switch-20261122T0336Z.json`, `76,098` history hands loaded as of decision, seeds `1,7,42`, `0` sanitized, `0` refused by registry, `0/0/0/0` safety: `0` illegal / `0` refused / `0` errors / `0` resized):

- **Real-card EV grade (`audited-node-real-card-grade.py`, `68/68` changed nodes graded, `0` skipped):** **`+799.49 bb`** combined across all three facing buckets:
  - `people`: `n = 21`, `+207.86 bb`, `+9.90 +/- 14.58 bb` (`mean - SE = -4.68`; `without_top` `n = 3`, `+41.71 bb`, `+13.91 +/- 77.15 bb`).
  - `mixed`: `n = 36`, `+372.95 bb`, `+10.36 +/- 4.12 bb` (`mean - SE = +6.24`; `without_top` `n = 5`, `-43.27 bb`, `-8.65 +/- 6.36 bb`).
  - `horse_only`: `n = 11`, `+218.68 bb`, `+19.88 +/- 22.35 bb` (`mean - SE = -2.47`).
- **Verdict-only receipt split (multiway vs heads-up):** `hu_cash_matched_commitment*` nodes scored `19 fixed / 6 newly wrong` (`covered` `11/2`, base `6/3`, `wager` `2/1`; `phase13_*_multiway_commitment_floor` `1/0`), whereas `ft_semibluff_raise_skip_multiway` scored `0 fixed / 12 newly wrong` and `(no receipt)` scored `7 fixed / 13 newly wrong` (driven by multiway `flop fold -> call` transitions that graded strongly positive on real cards; `plo6_facing_bet_priced_v2_*` receipts are now wired in `HorseLogic.ts` and `HorseDataLedger.ts` for future replay attribution).
- **Disposition:** stays `OFF` and `Evidence NOT MET` pending verdict-only / real-card disposition.

### Committed-SHA parity re-run (2026-11-22, Antigravity Coordinator)

Re-run on committed Turn 5 head `0b5e0a8bb96e` with the same inputs as the official run (set `HVH48-C`, memory as of decision, scorer `5302af2ab3e`, seeds `1,7,42`, switch snapshot `prod-switch-20261122T0336Z.json`, `0` arm errors, `0` illegal / refused; hole-card scratch deleted after scoring).

- Verdict-only: reproduced exactly (`fixed 25`, `newlyWrong 30`, `changed 68`, `unchanged 10110`, `unjudged 8`, `replayed 10178 of 11558`).
- Real-card EV: `+809.56 bb` over `68 / 68` graded nodes (official run `+799.49 bb`). `people` `n = 21`, `+207.23 bb` (`mean - SE = -4.81`); `mixed` `n = 36`, `+388.57 bb` (`mean - SE = +6.64`); `horse_only` `n = 11`, `+213.75 bb`.
- Split by field (multiway means two or more live opponents at the decision):

| Field    | Street and change | Changed | Fixed / newly wrong | Real-card bb | Mean +/- SE per node |
| -------- | ----------------- | ------- | ------------------- | ------------ | -------------------- |
| Heads-up | flop fold to call | 10      | 7 / 1               | +218.44      | +21.84 +/- 15.70     |
| Heads-up | turn fold to call | 4       | 4 / 0               | +24.58       | +6.15 +/- 2.06       |
| Heads-up | river (all)       | 17      | 8 / 8               | +178.43      | +10.50 +/- 21.23     |
| Multiway | flop fold to call | 24      | 3 / 15              | +54.23       | +2.26 +/- 3.63       |
| Multiway | turn fold to call | 7       | 1 / 6               | +152.37      | +21.77 +/- 8.38      |
| Multiway | river             | 6       | 2 / 0               | +181.50      | +30.25 +/- 15.04     |

- Finding: the verdict-only harm is concentrated in multiway flop and turn `fold -> call` (`4` fixed / `21` newly wrong), but real-card EV on the same nodes is positive (`+206.6 bb`; multiway turn significantly positive). The `ft_semibluff_raise_skip_multiway` subset is `14` changed, `0` fixed / `12` newly wrong, `-15.52 bb` real-card (noise). A multiway flop/turn exclusion is therefore not supported by real-card EV and was not built. The two measures also disagree on heads-up rivers (river `fold -> call` `7 / 0` verdict-only but `-164.14 bb` real-card; river `call -> fold` `0 / 8` verdict-only but `+262.07 bb` real-card), so any V3 must be decided on real-card EV and the declared field results, not verdict-only alone.
- Against the REPLAY-6 declared bar: `changed >= 20` MET (`68`); `0` illegal / refused MET; base fidelity `>= 70%` MET (`77.3%`); `fixed >= 2 x newlyWrong` NOT MET (`25` vs `60`). Disposition unchanged: `OFF`, `Evidence NOT MET`.

### V3 trial: measured heads-up river bettor range (2026-11-23, not adopted)

A V3 behind this same option priced heads-up river first bets against a range measured from `8,588` production PLO6 cash heads-up river first bets called to showdown (Oct 24 to Nov 23, read-only, audit hands excluded): big bets (`0.7` to `1.1` pot) are far more nut-heavy than V2 assumes (`42%` in the top `2%`, `85%` in the top `10%`) and small and medium bets are wider. Against V2 on the same base and seeds (`0` all-in-or-fold actions, errors or fallbacks): `HVH48-C` verdict-only `31 / 30 / 77` vs `25 / 30 / 68`; real-card `+646.60 bb` vs `+813.09 bb`; human-like league (`100` sessions) `+6.50 +/- 3.68` vs `+9.59 +/- 3.43 bb/100` against off; horse mirror (`40` sessions) `+4.23 +/- 1.52` vs `+3.62 +/- 1.26`. Paired V3 minus V2: `-3.10 +/- 2.62` human-like, `+0.61 +/- 1.07` mirror. Only `16` of the measured bets were made by people, so the measured range describes horse betting; V3 helped against horse ranges and hurt against human-like bettors and was not committed. A real fix needs people's own PLO6 river ranges (not yet measurable) and a per-bettor adaptive range rather than any rule keyed to whether the bettor is a person; the measurement should also include bets that drew a fold.

## Off Status

- Off status: booked 2027-01-29. Graded alone on PLO6 cash hands from 2027-01-15, on the version of 2026-12-25 that refuses where PLO6 has no number of its own (no earlier result is evidence for it).
