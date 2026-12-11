# An Empty Unit State Is Re-Read Before A Cutover Is Refused (2026-12-10)

## Why It Broke

The 07:00 CST cycle was refused at admission with `foreign runtime ownership is unreadable` (receiver run 48546418984). unattended-upgrades re-executed systemd on the engine host at 06:34:41. One second later `refuse_foreign_floor_owner` in `server/scripts/engine-release-transaction.sh` called `newer_release_in_flight any`, which asks systemd for the state of every retained release request with `systemctl show club-arena-engine-release-v1@<run>.service -p ActiveState --value`. During the re-exec that command printed nothing. The function read each state exactly once, an empty state matched the catch-all arm of its `case`, and in the "any" mode that arm returns 2. Both callers treat anything but a clean "no owner" as unreadable and stop. Nothing was mutated and production kept serving, but one second of systemd being busy cost a whole cycle.

Moving the apt timers out of the release windows (PR #13078) removed the trigger that fired that morning. It did not remove the weakness: any other re-exec or daemon-reload that lands on the same second would refuse a cutover the same way.

## What Changed

- `newer_release_in_flight`, "any" mode only: an empty ActiveState is re-read at most 5 times, 2 seconds apart, before it is treated as unreadable. That is 6 reads and at most 10 seconds of waiting. A re-exec or daemon-reload normally finishes within a few seconds (the December 10 one was not timed), so the second or third read should get the answer, and 10 seconds is small next to the minutes a cycle has before its break.
- The 5 re-reads are one budget for the whole call, not one per request. The host held nine retained requests on December 10; nine separate budgets would have been 90 seconds.
- The pause runs through `legacy_entry_read`, so inside a legacy entry it spends the same single entry clock as every other read there. If that clock is spent, the wait ends at once and the state is unreadable.
- Nothing else moves. A state that is not empty is acted on at the first read, so a real owner (`active`, `activating`, `reloading`, `deactivating`) is refused immediately, and an unknown state that is not empty is unreadable immediately. A state that stays empty for all 6 reads still refuses, fail closed, with the same message. The "newer" mode, which never refused on an empty state, still reads once.
- The edit is line neutral (4802 lines before and after), so no runbook line citation moved.
- `scripts/ci/read-scoped-release-recovery.py`: `RETAINED_REFUSAL_SOURCES` names the new transaction hash, and the pair that was current until this change is appended to `RETAINED_REFUSAL_PRIOR_SOURCES`, so receipts retained by generations built from it stay readable.

## What Is Not Covered

- A `systemctl` that hangs instead of answering empty is not bounded by this change.
- The SubState read and `newer_release_awaiting_certificate` are unchanged. An empty answer there never refused a release.

## Prevention

Law: `tests/an-empty-unit-state-is-re-read-before-a-cutover-is-refused.law.test.ts`. It runs the real functions from the transaction script in bash against a stubbed `systemctl` and counts the reads: empty then readable proceeds, always empty refuses after exactly 6 reads, a real owner is refused on the first read, and nine unreadable requests still cost only 6 reads.
