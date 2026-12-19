# 2026-12-18 - a rehearsal refused a healthy build because it met its own engine's 7 PM break

Backup run 50415063175 refused `75d6c3a9eaf` (#13695) at 7:00 PM CST with
`swap_rehearsal_failed_from_7f6294f9a3e3`, cause `frozen_seat_capture_failed`,
reason `frozen_seat_boundary:active_freeze_row_unavailable`. The 7 PM cycle had
no other candidate in time.

**How it broke.** The rehearsal engine on the Backup host runs with the real
clock, so it keeps the routine three-hourly schedule (last hand at :58, break
:00-:05 America/Chicago at 01, 04, ... 22). At 00:58Z it called its own 7 PM CST
last hand. The forward swap (`7f6294f9` -> `75d6c3a9`) then asked for its own
"Deployment Recovery" break at 01:00:00Z. The seat capture's first frozen read
was the routine row (reason "Scheduled Engine Maintenance", phase `last_hand`,
no `startedAt`), which is not a `counting_down` boundary, and the capture
refused at once. The row was the rehearsal engine's own (declaredBy
`7f6294f9`, the build it was serving on the copy), not production's: the
Backup host holds no production credential. Nothing in the trial looked at the
engine's schedule, so any certification whose swap fell within a few minutes of
a cycle hour could be refused this way; the chance was about one swap in seven.

**How it is held now.**

- `standby-trials.sh` `wait_clear_of_routine_break`: before `trial_swap` starts
  its witness and asks for its break, and before `trial_break` asks, the trial
  reads the engine's `/health` maintenance schedule. While a break runs, or the
  next routine announcement falls within the trial's 900 s budget, it waits
  until that break is over (600 s after its announcement), re-reading at least
  once a minute, going ahead at an absolute 30-minute deadline. An unreadable
  schedule waits for nothing. The swap verdict reports `secondsRoutineBreakWait`.
  The seat boundary itself is unchanged.
- `standby-engine.sh` `rehearse_once_more`: one dispatcher for the extra
  attempt per direction. A swap whose capture failed on an active, frozen
  routine row (and had no connection breach) is rehearsed once more after that
  break; a lost witness keeps its own retry; never both, never a loop.
- `backup-engine.yml` verdict: a certificate whose only reason is that meeting
  is published as `error` (no verdict, never replaces a success, the next run
  certifies again), never as "Backup Engine refused".
- Law: `tests/a-rehearsal-never-meets-the-engines-own-routine-break.law.test.ts`
  and the routine-break cases in
  `tests/the-backup-day-ends-with-only-a-four-am-release.law.test.ts`, with the
  exact rejected row of run 50415063175.
