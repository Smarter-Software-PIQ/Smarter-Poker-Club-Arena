# Diamond Spins: dead versions, 2026-12-22

Owner ruling (Dan, 2026-12-22): "clean up every single old dead version, that should of been done after every update".

## Result

Four database objects and one client component were dead. Three functions and the component are removed here; the fourth object, an empty table, is released for removal by this change and dropped by a follow-up, because a table cannot be dropped while the serving client still reads it. Almost every other candidate is not dead: rounds sealed under every wheel, crash and choice version except wheel contract 2 are still stored, and a stored round is verified and replayed under the version it was sealed with.

| Removed                                                                                                       | Where                                                                                                                                                                                                                                       |
| ------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `fn_wheel_v2_model()`, `fn_wheel_v2_segments(integer,integer,boolean)`                                        | migration `20261223021748`                                                                                                                                                                                                                  |
| `claim_lucky_wheel_spin(uuid)`                                                                                | migration `20261223021748`                                                                                                                                                                                                                  |
| `user_lucky_wheel_spins` (table, 0 rows)                                                                      | follow-up migration in the daily 04:00 break (its foreign key locks `profiles`), after this pull request's client is serving (`scripts/ci/check-migration-n-minus-1-compat.mjs` refuses a `DROP TABLE` that the serving client still names) |
| `src/components/gamification/LuckyDrawWheel.tsx` and `.css`; the Lucky Wheel read in `PlayerActivityFeed.tsx` | same pull request                                                                                                                                                                                                                           |

## The rule

An object is dead only when all four hold:

1. no function, trigger, view, policy or scheduled command calls it;
2. no stored round, receipt or award can reach it;
3. neither the client (`src/`) nor the engine (`server/src/`) calls it;
4. no law requires it.

An object that nothing calls but whose version holds stored rounds is **history** and stays, with the count of rounds.

## How it was read

Production (`kuklfnapbkmacvwxktbh`, PostgreSQL 17.6), read-only, 2026-12-23 02:00 to 02:30 UTC (2026-12-22 evening, Chicago):

- callers: every function body in every non-system schema, comment lines and `RAISE` text removed, searched for each candidate as a call; `pg_trigger`, `pg_views`, `pg_policies`, `cron.job`, column defaults, check constraints, foreign keys;
- stored rounds per version (table below);
- replay: every stored round of every version passed through its door (`fn_wheel_spin_result`, `fn_crash_round_result`, `fn_choice_result`, `fn_plinko_drop_result`): 7,029 rounds, 0 refused;
- client and engine: `src/` and `server/src/` without test files; the other repositories on the owner's Mac (World Hub, Commander, shared packages) name none of the removed objects outside one dated access-list fixture.

The queries are kept in `scripts/ops/diamond-spins-version-evidence.sql`.

### Stored rounds per version

| Game                         | Version column                                                        | Version: rounds                                                   |
| ---------------------------- | --------------------------------------------------------------------- | ----------------------------------------------------------------- |
| Wheel                        | `wheel_spins.receipt_v2->>'contract_version'`, else `segment_version` | 1: 9 · 2: **0** · 3: 66 · 4: 3,319 · 5: 1,052 · 6: 929            |
| Crash                        | `crash_rounds.payout_version`                                         | unversioned: 16 · 4: 3 · 5: 389 · 6: 67 · 7: 78                   |
| Choice (Mines, Donkey Cross) | `diamond_choice_rounds.payout_version`                                | unversioned: 29 · 4: 2 · 5: 406 · 6: 3 · 7: 347 · 8: 156 · 9: 145 |
| Standalone Plinko            | `plinko_drops.table_version`                                          | 2: 13                                                             |
| Wheel bonus awards           | `wheel_bonus_awards.play_rules_version`                               | unversioned: 1,558 · 2: 590                                       |

Live contracts: wheel 6 (`diamond_wheel_release.contract_version = 6`, `enabled = true`), crash 7, choice 9.

## Classification

Status: **dead** (dropped here), **history** (nothing calls it; stored rounds need its version), **live** (called today).

### Wheel

| Object                                                                                                       | Status                | Evidence                                                                                                                                                                                                                                                                                                                                             |
| ------------------------------------------------------------------------------------------------------------ | --------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `fn_wheel_v2_model`, `fn_wheel_v2_segments`                                                                  | **dead**              | Contract 2: 0 stored rounds. Called by nothing (`fn_wheel_v2_segments` names `fn_wheel_v2_model`; nothing names `fn_wheel_v2_segments`). EXECUTE: postgres, service_role only. No client or engine call.                                                                                                                                             |
| `fn_wheel_v2_enabled`, `fn_wheel_v2_welcome_spent`                                                           | live                  | Named for the second wheel release, not contract 2. Called by `fn_wheel_state_v2`, `fn_wheel_spin_v5_core`, `fn_wheel_spin_v6_core`, `fn_diamond_game_admit`, `fn_wheel_bonus_state`, `fn_wheel_run_begin`, `smarter_private.arena_welcome_spin`.                                                                                                    |
| `fn_wheel_spin_v2`                                                                                           | live                  | The client sends every welcome and daily spin here (`DiamondWheelService.spinV2`); it forwards to `fn_wheel_spin_v5_core`.                                                                                                                                                                                                                           |
| `fn_wheel_spin_v5_core`, `fn_wheel_v5_segments`, `fn_wheel_v5_weights`                                       | live                  | Reached through `fn_wheel_spin_v2` for welcome and daily spins. Also the version of 1,052 stored rounds.                                                                                                                                                                                                                                             |
| `fn_wheel_spin_v5`                                                                                           | history (1,052)       | Refuses a new paid spin; replays a saved contract-5 spin by its commit. The client calls it only for a saved contract-5 attempt.                                                                                                                                                                                                                     |
| `fn_wheel_spin`, `fn_wheel_welcome_spin`, `fn_wheel_daily_bonus_spin`, `fn_wheel_spin_core` (both overloads) | history (9)           | The first wheel. Idempotent on the commit, so they replay the 9 first-wheel rounds. The client reaches them only when the release switch is off. See "Findings" 1.                                                                                                                                                                                   |
| `fn_wheel_state`                                                                                             | live                  | Called by `fn_wheel_state_v2` and `fn_wheel_daily_bonus_state`; `DiamondGamesPage` calls it.                                                                                                                                                                                                                                                         |
| `wheel_segments`, `wheel_segment_versions` (version 1)                                                       | live                  | `fn_wheel_spin_result` reads the label of the 9 first-wheel rounds from it; `wheel_configs.segment_version` (6,779 rows) references it; `fn_wheel_state` audits it.                                                                                                                                                                                  |
| `fn_wheel_v3_model`, `fn_wheel_v3_segments`                                                                  | history (66)          | Nothing calls `fn_wheel_v3_segments`. The table 66 stored contract-3 rounds were drawn from.                                                                                                                                                                                                                                                         |
| `fn_wheel_v3_upgrade_model`, `fn_wheel_v4_*`                                                                 | live                  | Called by `fn_wheel_spin_v6_core`, `fn_wheel_v6_segments` and `fn_diamond_spins_worst_played_return`.                                                                                                                                                                                                                                                |
| `wheel_batch_requests`, `fn_wheel_batch_read`, `fn_wheel_batch_immutable`                                    | live                  | `DiamondWheelPage` reads a finished batch through `fn_wheel_batch_read`; 4 completed requests are history; the trigger guards the table.                                                                                                                                                                                                             |
| `fn_wheel_batch_prepare`, `fn_wheel_batch_begin`, `fn_wheel_batch_active`                                    | kept, not proven dead | Nothing in the database calls them and no page calls `WheelBatchService.begin`, their only client caller. They stay because `tests/the-wheel-runs-the-way-the-other-two-do.law.test.ts` and `tests/unit/wheelBatchRecovery.test.ts` require them, and 2 `prepared` requests could still be started through `fn_wheel_batch_begin`. See "Findings" 3. |
| `wheel_owner_credit`, `wheel_owner_credit_repayments` (0 rows)                                               | live                  | Written by `fn_wheel_finance_prize` and `fn_wheel_repay_owner_advance`, which are live. Empty because no owner advance has been needed.                                                                                                                                                                                                              |
| `wheel_free_segments` (5 rows), `wheel_free_spins` (2 rows)                                                  | history               | Already in `deprecated_tables` since 2026-09-11; no function reads them; rows kept as the record of the daily free spin. `fn_wheel_free_*` no longer exist.                                                                                                                                                                                          |

### Crash

| Object                                          | Status        | Evidence                                                                                                             |
| ----------------------------------------------- | ------------- | -------------------------------------------------------------------------------------------------------------------- |
| `fn_crash_point_cents(numeric)`                 | history (16)  | Crash point of the unversioned rounds. No caller.                                                                    |
| `fn_crash_point_cents(numeric,numeric,numeric)` | history (3)   | Crash point of contract 4. No caller.                                                                                |
| `fn_crash_point_cents_v5`                       | history (389) | No caller.                                                                                                           |
| `fn_crash_point_cents_v6`                       | history (67)  | No caller.                                                                                                           |
| `fn_crash_return_ppm_v5`                        | live          | `fn_crash_round_result` calls it for every contract-5 round.                                                         |
| `fn_crash_decide(crash_rounds,boolean,text)`    | live          | `fn_crash_settle` and `fn_crash_settle_decided` call the three-argument form; it forwards to the four-argument form. |

### Choice

| Object                                                                                      | Status       | Evidence                                                                                                                                         |
| ------------------------------------------------------------------------------------------- | ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `fn_choice_prizes_v4`, `_v5`, `_v7`, `_v8`, `fn_choice_ladder_v4`                           | live         | Contract 9 calls down the chain: `fn_choice_prizes_v9` and `fn_choice_state` call `_v8`, which calls `_v7`, `_v5`, `_v4`, `fn_choice_ladder_v4`. |
| `fn_choice_prizes_v6`                                                                       | history (3)  | No caller.                                                                                                                                       |
| `fn_choice_road_coin_v6`, `_v7`, `fn_choice_road_end_v6`, `fn_choice_road_prizes_v6`, `_v7` | live         | `fn_choice_act`, `fn_choice_road_coins_vn`, `fn_choice_result` and `fn_diamond_bonus_replay` call them.                                          |
| `fn_choice_road_coins_v6`                                                                   | history (3)  | No caller; the door reads `fn_choice_road_coins_vn`.                                                                                             |
| `fn_choice_board_v4`                                                                        | live         | `fn_choice_act` and `fn_choice_immutable` call it.                                                                                               |
| `fn_choice_board` (before contract 4)                                                       | history (29) | No caller.                                                                                                                                       |
| `fn_choice_prizes(text,text,numeric,integer)`, `fn_choice_ladder`                           | live         | `fn_diamond_game_quote_max` calls `fn_choice_prizes`, which calls `fn_choice_ladder`.                                                            |

### Plinko, bonus and the Lucky Wheel

| Object                                            | Status                 | Evidence                                                                                                                                                                                                            |
| ------------------------------------------------- | ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `plinko_drops` (13 rows), `fn_plinko_drop_result` | history (13)           | `fn_diamond_game_history` and the view `diamond_game_round_book` read them.                                                                                                                                         |
| `fn_plinko_drop`                                  | history (13)           | Idempotent on the commit, so it replays the 13 drops. No client code calls `DiamondGamesService.plinkoDrop`. Three laws and two tests name the door. See "Findings" 2.                                              |
| `plinko_tables` versions 1 to 7                   | live                   | `fn_plinko_table_for_floor`, `fn_plinko_bonus_run`, `fn_diamond_game_state`, `fn_diamond_spins_game_value` and the activation trigger read the table; no row is removed.                                            |
| `fn_diamond_bonus_start`                          | live                   | `DiamondBonusService` calls it for a bonus round that carries no wheel award; three laws name it; `diamond_bonus_entries` holds 2,039 rows.                                                                         |
| `claim_lucky_wheel_spin(uuid)`                    | **dead**               | Called by nothing. EXECUTE: postgres, service_role only (taken from browser roles by migration `20260907232514`). Its component was never reachable from the app. 0 recorded spins.                                 |
| `user_lucky_wheel_spins`                          | **dead**, drop follows | 0 rows, 0 inserts since statistics began. Only writer: `claim_lucky_wheel_spin` (dropped here). Only reader: the profile activity feed (removed here). The `DROP TABLE` is a follow-up once this client is serving. |
| `lucky_wheel_segments` (8 rows)                   | live                   | `fn_platform_invariants_health` reads it. It can be dropped once that health check stops reading it (another lane's function).                                                                                      |

## Proof that history still replays

Migration `20261223021748` replays the oldest and the newest stored round of every version of every game through its door after its drops and before COMMIT, and rolls back if one does not answer. `scripts/dev/test-diamond-spins-dead-versions-postgres.sh` rehearses both files on a private PostgreSQL 17: two applications (production's shape, and a schema with no stored rounds) and seven refusals (a caller appeared, a round sealed under contract 2, a browser grant, an unread overload, a round that stops replaying, a recorded lucky spin, a first-wheel spin without its label row), and two more refusals for the table file once it is present.

## So this is not skipped again

`tests/a-new-diamond-spins-contract-version-clears-the-dead-ones.law.test.ts` reads `scripts/ci/diamond-spins-version-register.json`. It fails when a versioned function stands in the migrations without a register entry, when a game's highest version is above `reviewed_through`, when a migration names a versioned object after the evidence was read, or when a registered object has no caller and no stored round and is not dropped. Adding a contract version therefore forces the production reading and the drop in the same pull request.

## Findings for the owner (not changed here)

1. **The first wheel's doors are still open to a signed-in caller.** `fn_wheel_spin`, `fn_wheel_welcome_spin` and `fn_wheel_daily_bonus_spin` are granted to `authenticated` and do not ask whether the release switch is on, so a direct call could draw the first wheel's table. The app never sends one while the switch is on. Closing them changes a money door and the meaning of the switch, so it needs its own change.
2. **The standalone Plinko door is open and unused.** `fn_plinko_drop` is granted to `authenticated`; no page calls it since Plinko became a wheel bonus game.
3. **The wheel batch start doors are open and unused, and two requests are `prepared` and never ran.** `fn_wheel_batch_prepare` and `fn_wheel_batch_begin` are granted to `authenticated`; no page starts a batch any more. The two prepared requests charged nothing. Removing the doors and the two rows means retiring a law and writing to a table guarded as immutable, so it needs its own change.
4. **`WHEEL_SPIN_RESULT` has no emitter left.** The removed Lucky Wheel component was the only one; `ProfilePage` and `PlayerActivityFeed` still listen.
5. **`fn_wheel_card_values(integer,integer,smallint)` and `fn_wheel_activate_segments(integer)`** have no caller in the database or the client. They were outside this review's list.
