# Maintenance admission waits briefly instead of starving (2026-12-14)

## What happened

The 22:00 America/Chicago cutover on 2026-12-13 never ran. At 21:58 the engine
tried to save its last-hand announcement. `smarter_private.maintenance_write_admission()`
must take the global writer lane (advisory 530090,1) exclusively, and it only
ever tried without waiting (`pg_try_advisory_xact_lock`). About 45 database
doors take that lane shared, hand continuations on every hand among them.
While roughly 110 heavy unattributed `hand_history` reads loaded the database
from 21:50 to 22:06, those shared entries overlapped continuously. All 18 tries
in the 90 s persistence budget found the lane occupied, the announcement was
cancelled (`engine_maintenance_break_faults`), and the certified build stayed
unreleased. The same fault appeared on 2026-11-17.

## Root cause

A non-queueing exclusive try starves whenever shared holders overlap: there is
never an instant with zero holders. The October 29 design avoided queueing so
an exclusive request could never hold hand continuations up, but it never
admitted that it could fail forever.

## The fix

After the free-lane try fails, the admission queues for the lane with its
`lock_timeout` capped at 250 ms. Postgres queues new shared requests behind a
waiting exclusive one, so the entries already inside drain and the admission
gets the lane. A hand continuation arriving meanwhile waits at most 250 ms; no
shared taker of the lane waits less than 1 s, so none is refused. If an entry
holds the lane past 250 ms, the admission refuses with the same
`maintenance writer lane lock_not_available` message the engine already
retries, and leaves no queued request behind. Retention reservation, the 32 s
budget, reentrancy and permissions are unchanged.

## Proof

`scripts/ci/fixtures/launch-reset/maintenance-admission-bounded-wait/qualify.py`
runs on real PostgreSQL 17 in the required installer step: the October
function refuses an occupied lane; the candidate refuses a drifted preimage
atomically; with one entry inside and a second arriving, the admission queues,
the second entry waits behind it, the first ends, the admission is granted and
the second entry then proceeds; an entry held past the wait gets a refusal in
about 0.26 s with no queued request left and a waiting continuation still
enters; reentrancy, `lock_timeout` restoration and permissions hold.
`tests/unit/maintenanceAdmissionBoundedWait.test.ts` pins the shape.

The source of the heavy reads is a separate question; this fix makes the
break start under any such load instead of depending on a quiet database.
