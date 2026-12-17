# A Push Waiting For The Push Lock Holds No Heavy Slot

## What We Saw

On 2026-12-17, while the 2XL fixes were landing, pushes from the Mac stalled for 20 to 45 minutes. At 12:33 Chicago the heavy-job queue showed seven RUNNING tickets on four slots and six more WAITING. Every running holder was idle inside `push-lock.mjs wait-acquire`, and the push that held the clone push lock was one of the WAITING six.

## Why It Broke

Two versions of `scripts/agent-push.sh` were running against one shared queue. Branches cut before #13548 run their own older copy, which takes a heavy slot first and then waits up to an hour for the clone push lock. Current code (#13548) takes the push lock first and the heavy slot second. When an old-order push holds the slots and a current-order push holds the lock, each waits on the other: a lock-order deadlock that only broke when the lock holder's 45-minute queue wait (CA_HEAVY_QUEUE_MAX_WAIT) expired. #13545 had already made dead, hung and orphaned tickets stale; these holders were alive and inside their limits, so nothing reclaimed them.

## The Fix

`scripts/lib/heavy-queue.sh` reads the live `push-lock.mjs wait-acquire --pid <holder>` processes once per poll. A ticket whose holder is waiting for the push lock is IDLE: it is never counted ahead of a waiter and never counted as a running job for the load gate. It is not reaped and its holder is never signalled. `bash scripts/heavy-queue.sh status` shows such tickets as IDLE with the reason.

## Hardening

`tests/a-push-lock-waiter-holds-no-heavy-slot.law.test.ts` (registered in `docs/laws.d/`) pins: a live non-waiting ticket still holds the slot (control); an idle ticket never blocks admission and is never reaped; status shows IDLE; the real process scan finds a live wait-acquire's `--pid`; and agent-push.sh takes the lock before the slot.
