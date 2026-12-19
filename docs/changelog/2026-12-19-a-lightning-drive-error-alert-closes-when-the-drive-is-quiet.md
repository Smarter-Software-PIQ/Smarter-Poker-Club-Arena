# A Lightning drive_error alert closes when the drive is quiet (2026-12-19)

## Why it broke

On 2026-11-11 (`PLO4 1.00/2.00 Lightning Games`, alert `b87f88e8`) and 2026-12-14 22:19Z (`PLO4 0.25/0.50 Lightning Games`, alert `425e404a`, during the 4:10-4:27 PM CST migration install window), a 10-second lock contention burst (`SQLSTATE 55P03`, `canceling statement due to lock timeout`) across 3 consecutive 5-second ticks of `fn_cash_clusters_tick_all` emitted 3 `lightning_drive_error` events during `begin_pending_on` / `begin_pending_off` and recovered cleanly on the next tick.

`public.fn_lightning_alert_sweep` (introduced in `20261009144343`) raised `drive_error` in Section B3 at 3 errors inside `alert_window_ms` (10 minutes), but omitted `drive_error` from Section C's re-measurement list. Both alerts stayed unresolved for weeks and prevented new `drive_error` alerts on those clusters from raising (deduplicated into the stale open row).

## Fix and hardening

- Migration `20261219034930_a_lightning_drive_error_alert_closes_when_the_drive_is_quiet.sql` patches `public.fn_lightning_alert_sweep(timestamptz)` in place (`09922b852839b4639d8d3d8b8f9bfd62` -> `d19cdb292655e4ae705cdfa607bff71d`) to re-measure open `drive_error` rows in Section C and resolve them once at least `GREATEST(alert_window_ms, 15 minutes)` has elapsed with zero `lightning_drive_error` events, no `pending` conversion, and non-`frozen` mode.
- Registered law test `tests/a-lightning-drive-error-alert-closes-when-the-drive-is-quiet.law.test.ts`.
