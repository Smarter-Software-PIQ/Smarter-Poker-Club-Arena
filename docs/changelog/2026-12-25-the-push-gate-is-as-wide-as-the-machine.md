# The push gate is as wide as the machine

At 1:25 PM Chicago on December 25, 18 pushes stood in line on the Mac and the
first had waited 66 minutes. Pushes were being refused after an hour without
having run a check.

`scripts/agent-push.sh` held one lock for the whole of every push, hook
included, so the 28-core machine let one push through at a time: 6 to 8 an
hour, while about 17 an hour arrived. A one-file client change waited behind
engine suites.

The lock protected nothing but CPU, and the heavy-job queue already bounds
that. The helper now takes no lock:

- it still asks the PLO core gate first, and still refuses when the gate is
  running or cannot be read;
- a push that changes an engine, database or dependency path takes one of the
  four heavy-queue slots, as before;
- every other push takes one of seven slots in a second, light line;
- the two lines never read each other's tickets, so a light push never waits
  for a heavy one. Both are first come, first served, and a ticket whose
  process is gone is removed by the next arrival.

A worktree gets this when it merges `origin/main`: each worktree runs its own
copy of the helper. Older copies still wait in the old line, and their heavy
pushes still count against the four slots.

`tests/a-light-push-never-waits-for-a-heavy-one.law.test.ts` pins it, with the
real helper: two light hooks run at the same time, and a light push lands while
a heavy push holds the only heavy slot. On the old helper both fail.
`docs/ops/push-gate-width.md` is the record.
