# A Sealed Multi-Day Event Never Becomes A Restart Series

Lane: tournaments. Follow-up to R6 (`docs/changelog/2026-12-17-multi-day-single-flight-r6.md`, item 5 of "What Is Still Required").

## What Broke

A multi-day event could be turned into a restart series after its plan was sealed. Nothing is broken in production today: `fn_capability_available('tournament.multi_day.single_flight')` is false, so no seal succeeds and zero stage plans exist. Once readiness moves it would have happened like this:

1. An operator seals a two-day event (the seal refuses `restart_every_minutes > 0` at that moment, `restart_series_not_multi_day`).
2. Before anyone registers, the event is given `restart_every_minutes`. Nothing refused it: the managed lifecycle guard protects that column only once a `tournament_players` row exists.
3. When the event finishes, the restart clone copies both badge columns (`20261102152756`, #9360) and arrives as an INSERT. The badge guard (`20261217060744`, #13506) refuses it, as it must, because a clone has no plan.
4. The series stops, and nobody is told why.

## Cause

R6 (#13506) closed one order (series first, then seal) inside the seal. The other order (seal first, then series) had no refusal anywhere: the badge guard's trigger fires only on its seven named columns, and no other trigger owns a multi-day rule.

## Fix

Migration `20261217152718_a_sealed_multi_day_event_never_becomes_a_restart_series.sql`:

- New function `fn_tournaments_sealed_multi_day_never_repeats()` and trigger `trg_tournaments_sealed_multi_day_never_repeats BEFORE UPDATE OF restart_every_minutes, is_multi_day, total_days`. A row that carries the badge or has a sealed plan can never hold `restart_every_minutes > 0`, whoever writes it (the engine's service role included). Because the trigger also fires on the badge columns, the seal's own badge write over a series set first is refused too.
- It reads one plan row by key, and only when the new restart value is positive.
- A preflight refuses the install if any row already breaks the rule.
- Declared in `ca_declared_money_triggers`.

**Why not function-only.** No existing trigger whose function owns the multi-day rule fires on `restart_every_minutes`; widening the badge guard's column list means DROP/CREATE TRIGGER. The only functions that see every column are shared guards (`fn_guard_managed_game_lifecycle` runs for `tables` and `tournaments` and is captured byte for byte by the Diamond SQL suites). So the file creates its own trigger, which takes SHARE ROW EXCLUSIVE on `tournaments`, and carries `-- @install-window: daily-maintenance` and `-- @locks: public.tournaments`. It installs inside the 04:00 Chicago window after merge. Until then the capability is off, so the gap cannot be reached.

## Hardening

- `scripts/ci/test-multi-day-stage-view.py`, case `a_sealed_multi_day_event_never_becomes_a_restart_series`: proves the gap existed before the install, the preflight refusal, the three live proofs, the refusal for the table owner and for `service_role` at 5, 60 and 10,080 minutes, the refusal on a plan without a badge, the refusal of a badge write over a series, and that clearing the setting and an unsealed event stay free.
- Law `tests/a-sealed-multi-day-event-never-repeats.law.test.ts` (`docs/laws.d/a-sealed-multi-day-event-never-repeats.md`) pins the trigger's column list, the absence of any role exemption, the window header and the harness case.

## Rollback

`DROP TRIGGER trg_tournaments_sealed_multi_day_never_repeats ON public.tournaments` (window only), then `DROP FUNCTION public.fn_tournaments_sealed_multi_day_never_repeats()`.
