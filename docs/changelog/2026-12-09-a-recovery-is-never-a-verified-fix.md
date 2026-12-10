# 2026-12-09: a recovery is never a verified fix, and why the Mac stopped on Dec 7

## A recovery is never a verified fix

Dan delegated the ruling on 2026-12-08 ("THIS IS YOUR CALL"). Decision: a
recovery takes an alert off the work queue but never counts as a fix.

`public.fn_sp_original_alert_proof` answered `verified=true` for three kinds of
evidence that only show the symptom cleared: `alertmanager_resolved`,
`local_runtime_resolved` and `engine_crash_alarm_resolved`. The digest then
listed those alerts as fixed. Measured before the change: 337 Alertmanager
firings in 14 days were "verified fixed" only because the alert cleared, and
47 reliability incidents closed after recurring three or more times (one 95
times).

`20261209054006_a_recovery_is_not_a_verified_fix.sql` makes those three answer
`recovered` with a "cause not yet verified fixed" line (the shape
`20261208224511` introduced). A fix still verifies through
`investigation_status='verified_fixed'` or a reviewed finding.
`openclaw_recovery_twin` stays verified: it is the recovery notice of an alert
a person already marked verified fixed. Queue closure is unchanged: the
alert-quality rule still files a recovered firing as informational, and an
incident still closes after 24 quiet hours with the reason "24 hours without
recurrence".

Pinned by `tests/a-recovery-is-not-a-verified-fix.law.test.ts`.

Open: the World Hub email wording for recovered items (branch
`claude/digest-shows-recovered`, 102/102 digest tests green) was refused at
push by the permission system. Until it lands, the email's status label for a
recovered item reads "Not Yet Picked Up"; the text under it says it recovered.

## Why the Mac stopped on 2026-12-07

Not a power loss (owner confirmed). Read from the Mac:

- The unified log stops at 03:02:22 Chicago and resumes at 10:10. Nothing was
  written for seven hours: the whole system froze, it did not sleep (`pmset`
  sleep is 0).
- `ResetCounter-2026-12-07-101110.diag`: boot faults `wdog,reset_in_1 btn_shdn`,
  a power-button shutdown of a hung machine.
- `panic-full-2026-12-07-101107.0002.panic`: on the restart the kernel
  panicked with `busy timeout[0], (60s): 'wlan'`; the Wi-Fi driver did not come
  up within 60 s, and the watchdog reset it into the 10:10 boot.
- The Mac reaches the network only over Wi-Fi (`en1`); both wired ports
  (`en0` and the AX88179B USB adapter) have no link.

The freeze has no crash record of its own, but the only fault on either side of
it is the Wi-Fi driver, on a machine whose every connection runs through it.
The fix is a wired Ethernet connection, with Wi-Fi turned off once it is up.
