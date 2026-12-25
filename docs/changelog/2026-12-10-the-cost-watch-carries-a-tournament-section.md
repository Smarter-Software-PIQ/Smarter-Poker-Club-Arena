# The Cost Watch carries a tournament section (2026-12-10)

The daily digest's Cost Watch (migrations 20261207170249 and 20261207192307)
covered cash table hours and satellites. Tournaments, where most of the work
for nobody now happens, were not in it: on 2026-12-09 tournaments dealt 60,727
hands and a person was at the table for 1,180 of them (1.9%).

Migration 20261210073731 adds a tournament section to the same Cost Watch, in
the same 7:01 AM email, with no new channel, no new cron job and no change to
the World Hub renderer (it prints the Cost Watch rows exactly as the database
sends them).

## What the owner sees

After the existing Cost Watch rows:

- **Tournament Hands With A Person At The Table**: the share, with the day
  before and the same weekday last week.
- **Tournaments: Free Buy / Kept Paid MTT / Retired Series MTT / Satellite /
  Spin / Sit And Go**: hands, the share with a person at the table, players
  dealt in per hand, the share of hands dealt 3+ seats short of the table size
  (table fill), events started, completed and cancelled and those started with
  no person entered, then the same figures for the day before and the same
  weekday last week. Shown red when hands dealt for nobody rose more than 15%,
  or the 3+ short share rose by 5 points or more.
- **Tournaments Started With No Person Entered**: the total and its buckets.

Buckets, in order: tournament_type SPIN, then SNG, then free_buy, then a
satellite (satellite_target_id), then the schedule's active flag (inactive =
retired series; active or no schedule = kept paid MTT).

## How it works

- `fn_sp_digest_tournament_day(day)` reads the Chicago day once: the day's
  tournament hands from `idx_hand_history_tournament_created`, players dealt in
  from `horse_exploit_dealt_count` (the engine writes it on every hand; the
  TOASTed `players` array is read only where it is missing), each event by
  primary key. 0.42 s on production for 2026-12-09.
- The nightly job that already writes the day's row (pg_cron
  `sp-daily-metrics-snapshot`, 00:15 Chicago) stores it under `tournaments`
  through `fn_sp_digest_tournament_snapshot`, which never raises.
- `fn_sp_digest_tournament_watch(day)` builds the rows from stored nightly rows
  only; `fn_sp_digest_cost_watch` appends them.

## Proof

- Production, read-only, 2026-12-09: Free Buy 22,787; kept paid MTT 13,588;
  retired series 16,079; satellite 6,149; Spin 1,622; SNG 502; total 60,727.
- Native: `scripts/ci/test-cost-watch-tournament-section-postgres.py`
  (11 checks: anchors, replay refusal, grants, every bucket figure against a
  hand-counted fixture, nightly storage, rendering, comparisons, worse flags,
  missing and failing reads).
- Law: `tests/the-cost-watch-carries-a-tournament-section.law.test.ts`.

## Undo

Remove the two anchored lines in reverse with the same `replace()`:

- in `fn_sp_daily_metrics_snapshot`, the line
  `v_m := v_m || jsonb_build_object('tournaments', public.fn_sp_digest_tournament_snapshot(v_day));`
- in `fn_sp_digest_cost_watch`, `'rows', v_rows || public.fn_sp_digest_tournament_watch(p_day),`
  back to `'rows', v_rows,`

The four new functions are then unused and may be dropped. Players: none.
