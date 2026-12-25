# A live slot holder is never read as dead

The push queue tells a slot holder from a later process with the same number by
its start time. It read that with `ps -o lstart`. On Linux `ps` works that time
out from the wall clock at every call, so a clock correction moves it, and a
live holder then looks like a different process: its ticket is removed and its
slot given away.

`tests/a-light-push-never-waits-for-a-heavy-one.law.test.ts` case 2 failed once
on a hosted runner this way or one that looks the same (#14458, job
160290917381: a third ticket never appeared beside two holders). The clock was
not recorded, so the cause of that run is not proven. The defect is: case 5b
moves the printed time under two live holders and the old code drops them.

`scripts/lib/heavy-queue.sh` and `scripts/agent-push.sh` now read the kernel's
own start counter on Linux, which never changes. macOS stores the start with the
process and is read as before. A wait in that test that never comes true now
prints the tickets and what the holders said.
