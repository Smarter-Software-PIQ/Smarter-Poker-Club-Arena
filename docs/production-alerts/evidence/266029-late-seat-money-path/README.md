# 266029: a late seat left its money path behind

**Alert.** `Tournament.satellite_qualifiers_refused_repeatedly`, 2026-10-20 23:03 UTC.
Prime Time Satellite 10 (`969aa419`) was held: a 6.00 prize credit was refused with
`money_path=fn_seat_late_registrant`.

**Cause.** `fn_seat_late_registrant_before_maintenance_gate` set `app.money_path` and
did not restore it when it returned. A satellite settlement seats one late qualifier and pays the
next in one transaction, so the money-path guard read the payment as coming from
the seat function.

**Fix, already live.** Migration `20261021173509` restores the caller's value before
every `RETURN` and in a `WHEN OTHERS` handler. `20261101222103` later replaced the
function and kept that.

**Read from production 2026-12-24 21:08 UTC (read-only).** Both migrations are in
`schema_migrations`. The live function captures the caller's value once and restores
it 7 times: before each of its 6 returns, and in the handler.

**What was missing.** Nothing failed if a later migration dropped the restore. This
change adds the law `tests/a-late-seat-returns-its-callers-money-path.law.test.ts`,
which reads the newest migration that defines the function. It refuses the body from
before `20261021173509` (kept in `scripts/ci/fixtures/satellite-seat-context-preimages.json`)
and passes on the one in force.

| Hardening                     | Where                                                                                                         |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------- |
| Regression test               | the law above                                                                                                 |
| Invariant in the owning layer | the restore in the function; the guard itself refuses the credit                                              |
| Detection                     | `Tournament.satellite_qualifiers_refused_repeatedly` reaches `operational_alert_events` with `target_task_id` |
| CI gate                       | Client Unit Tests runs every law on each pull request                                                         |

First written on 2026-11-11 (board issue #5070) and not pushed then.
