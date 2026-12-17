# Multi-Day Single Flight, R6: The Sealed Plan Is The Only Door To The Badge

Lane: tournaments. Design: `docs/handoffs/club-arena-product-completion/MULTI-DAY-DESIGN.md` section 9, step R6.

## What Was Missing

Single-flight multi-day was built end to end (stage tables, bag, resume, engine, client) and three things kept it off:

1. The capability `tournament.multi_day.single_flight` is `planned` in production.
2. `fn_tournaments_refuse_unbuilt_multi_day` still refused all seven multi-day columns for every caller, and the seal never wrote the badge. A sealed two-day event had `is_multi_day = false` and `total_days = 1`, so the lobby tag, the filter and the details line could not see it.
3. Bag and resume had never been run through production's real trigger set.

Three defects were found in the seal while closing item 2:

- The Day 1 end level was compared with `GREATEST(late_reg_levels, rebuy_levels, addon_levels)`. `addon_levels` counts levels after the entry cutoff (the purchase cap is cutoff plus add-on levels, `20260830212857`), so a plan could end Day 1 inside the add-on window.
- A recurring event (`restart_every_minutes`) could be sealed. Its restart clone copies both badge columns (`20261102152756`) and has no plan.
- The details line printed `Day ${day_number} Of ${total_days}`. A single-flight event is one row, so `day_number` stays 1 for its whole life.

## What This Adds

Migration `20261217060744_a_sealed_stage_plan_is_the_only_door_to_the_multi_day_badge.sql`. Two function bodies, one transaction, no table, trigger, grant or readiness change. The seven-column trigger is not dropped or re-created, so the install takes no lock on `tournaments`.

- The guard: the five structure columns (`day_number`, `parent_tournament_id`, `survivors_advance_to`, `flight_number`, `flight_end_chips_snapshot`) stay refused for every caller, always. `is_multi_day` and `total_days` are refused on INSERT, and admitted on UPDATE only under the seal's transaction-local marker with a sealed single-flight plan whose stage count and stage rows equal `total_days` and whose capability is available. A written badge is permanent.
- The seal (body pinned by md5 `af99631497291f3264a7c9d02d1bc24b`, read from production on 2026-12-17, patched in place): writes the badge in the same transaction as the plan, refuses a recurring event with `restart_series_not_multi_day`, and compares the Day 1 end with the entry cutoff plus the add-on levels.
- Because `day_number` and `parent_tournament_id` stay refused, the later-day exemption in `fn_uncollected_entry_check` stays unreachable by design. Its in-body note was left as written; replacing a detector's body to edit a comment was not worth a function replacement. The guard's `COMMENT` records it.

Client:

- The create payload still never carries the badge (`src/lib/tournamentFromTableConfig.ts`); the comment now says why: the seal writes it.
- `multiDayProgressLabel` and `lobbyDayNumber` (`src/utils/multiDaySchedule.ts`) read the day from the stage view. The details line prints "Day 2 Of 3" from the plan and the day count alone without a view. A lobby card for a badged event in play reads its day from the view and prints no day when it cannot know.

Tests:

- `scripts/ci/test-multi-day-stage-view.py` installs R6 over production's exact two bodies and adds: drift and existing-badge refusal; badge refused without a plan (spoofed marker, wrong count, withdrawn capability, INSERT, restart clone), admitted with one; structure columns always refused; badge permanent; restart series and add-on window refusals; a two-day event beside a one-session control (same entries, pool, rake, payout table and bounty heads; bag sum = felt sum = resume sum); the real readiness and overlay bodies attached while the event resumes; a bagged event cannot be cancelled or completed; one rank at the real finish.
- Laws `tests/multi-day-stack-continuity.law.test.ts` and `tests/multi-day-one-qualification.law.test.ts`.
- `scripts/dev/rehearsals/20261217060744_*.verify.sql` runs the whole path on a schema-only copy of production through its real triggers.

## Trap Resolutions

- Contract image includes both badge columns (`20260914003624`): both contract locks (`fn_guard_registered_tournament_contract`, `fn_guard_managed_game_lifecycle`) act only once a `tournament_players` row exists. The seal refuses `players_registered` under the tournaments row lock, and the staged create request runs create and seal in one transaction, so the badge always lands before the contract can lock.
- Restart guard copies `is_multi_day`: the seal refuses a recurring event, and the guard refuses any badged INSERT, which is how a clone arrives.
- Add-on window: fixed as described above.

## What Is Still Required Before The Capability May Be Advanced

1. This migration installed from main, and its four live proofs true.
2. The rehearsal on a copy of production's schema passing through bag and resume. See the pull request for the run and its result.
3. A terminal settlement of a resumed event with real funded entries. The harness and the rehearsal fixture hold no escrow or funding receipts, so the two-day accounting identity is proven for chips, bounty heads, the pool, the rake and the payout table, and not for escrow, obligations or rake settlement.
4. An engine release that carries the multi-day manager, certified through the normal cutover.
5. A recurring event can still be given `restart_every_minutes` after its plan is sealed and before anyone registers. The clone is then refused at INSERT (no falsely badged event), and the series stops. The edit path should refuse it.
6. Multi-flight (R7) does not exist and is not part of this change.

Readiness is changed only by the owner of the capability registry, after items 1 to 4.

## Rollback

`CREATE OR REPLACE` both functions from their previous definitions (guard: `20260902052302` with `SET search_path = public, pg_temp`; seal: `20260924043239` as patched by `20261216182322`). Safe only while no tournament carries the badge. With readiness `planned` no seal succeeds, so no row can carry it.
