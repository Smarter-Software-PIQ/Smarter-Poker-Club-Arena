# An alarm is reported once, not all day

2026-12-13

## What happened

The post-cutover receipts for the 07:00, 10:00 and 13:00 Chicago cycles on
2026-12-13 all read OVERALL FAIL on one line:
`option_switch_config_unreadable_seen=16`.

Those 16 fires happened once, at 04:29 Chicago, under the 04:00 release.
Supabase restarted the database then (its log shows "received fast shutdown
request" at 10:29:36 UTC; every API path answered 521/522 for about three
minutes, and nothing in this repository's workflows started it). While the
database was down, the engine could not read its Horse option switches,
left every option at its release default, and recorded the alarm. That is
the alarm working.

The audit counts each alarm per UTC day, so every later receipt that day
counted the same 16 fires and failed releases that went live after them. A
line that reads FAIL every cycle for an old event teaches the reader to
ignore it.

## What changed

A receipt now reports the config alarms whose last fire is after the
previous receipt on the cutover log (`previousReceiptAt` in
`scripts/ops/post-cutover-receipt.mjs`, `alarmsSince` in
`scripts/ops/post-cutover-audit-lib.mjs`). Every fire is still reported, by
the first receipt after it, and only that one. With no previous receipt the
audit reads its whole window as before. The time is validated as an ISO UTC
instant before it reaches SQL.

## Checked

`tests/unit/postCutoverAudit.test.ts` and
`tests/unit/postCutoverReceipt.test.ts`: the windowed query, the unchanged
default, the validator refusing anything that is not an instant, and the
receipt reading the last receipt's time from the log.
