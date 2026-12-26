# The Push Gate Is As Wide As The Machine

Record of the push backlog of 2026-12-25 on the shared Mac Studio (28 cores, 96 GB), why it formed, what was changed and what holds it in place.

## What Happened

Every agent push goes through `scripts/agent-push.sh`. From 2026-11-26 (#12057) that helper took the one clone push lock (`scripts/ops/push-lock.mjs`, the folder `ca-push-lock` in the shared clone's git common directory) and held it for the whole of `git push`, which includes the entire `.husky/pre-push` hook.

Measured on 2026-12-25 at 1:25 PM Chicago:

| What                                          | Value                                        |
| --------------------------------------------- | -------------------------------------------- |
| Pushes admitted at once                       | 1                                            |
| Pushes completed per hour                     | 6 to 8 (a hook took 6 to 12 minutes or more) |
| Pushes arriving per hour                      | about 17                                     |
| Tickets in the lock's line                    | 18                                           |
| Wait of the head of the line                  | 66 minutes                                   |
| Wait budget before a push is refused (exit 4) | 3600 s                                       |

Arrivals were more than twice the service rate, so the line could only grow, and pushes at the back were refused after an hour without having run a single check.

## Why It Broke

Two admission mechanisms stood in series and the narrower one always won.

1. The clone push lock, width one, taken by every push.
2. The heavy-job queue (`scripts/lib/heavy-queue.sh`, 2026-11-19), width cores / 7 = 4, taken only by pushes that change an engine, database or dependency path.

A push took the lock first, so the four heavy slots never ran four pushes, and a push that changed one stylesheet waited behind pushes running the engine suite.

The lock was never meant as the machine's admission rule. Its history:

- Before 2026-11-22 it was a lane convention on SSD1 (`shepherd.lock`) for pushes touching `server/` or `supabase/`: two heavy gates at once failed on test timeouts. Pushes of documents and small scripts did not take it.
- 2026-11-24 (#11886): SSD1 dropped off the bus, the lock went with it and lanes improvised a second one. The lock moved to the clone's git directory so no drive could take it away.
- 2026-11-26 (#12057): because only some wrappers took the lock, `agent-push.sh` began taking it for every push. That one step turned a rule for heavy pushes into a width-one gate for all of them.
- 2026-12-03 (#12602) made the line first come, first served; 2026-12-17 (#13545, #13548, #13597) fixed a hung release, a slot held while waiting for the lock, and a cycle between the lock and the queue. Each repaired the interplay of the two mechanisms. None changed the width.

## What Needs To Be Kept Apart, And What Does Not

Read from the code on 2026-12-25:

- **git.** Two `git push` runs from two worktrees of one clone do not need a lock. `agent-push.sh` has always run `git fetch origin main` and its `update-ref` outside the lock, with a retry for a busy ref. A push writes only its own branch's remote-tracking ref. `push -u` also writes the branch's upstream into the shared `config`; git serialises that with its own `config.lock`, and the helper proves the push by asking the remote, not by that setting.
- **The hook's scratch.** `.husky/pre-push` makes its own folder per run (`mktemp -d "$CA_PUSH_TMP_ROOT/p.XXXXXX"`) and points `TMPDIR` and `RUNNER_TEMP` at it.
- **Ports, databases, browser profiles.** The hook script itself binds no port and names no shared database or browser profile, and it gives each run a short `TMPDIR` of its own because PostgreSQL puts its socket there. The tests it selects are the ones the heavy queue has admitted four at a time since 2026-11-19 and that agents run beside each other all day; the lock never covered those runs.
- **CPU and memory.** This is real: on 2026-11-06 and 2026-11-19 a load of 60 to 140 failed correct pushes on timing, and on 2026-12-10 macOS killed processes under memory pressure. The heavy queue bounds it (slots, load ceiling, memory guard).
- **The PLO core gate.** A push must not start while the gate runs. The check (`scripts/ops/core-gate-running.py`) only happened inside the lock's wait loop.

So the lock protected only CPU, which the queue already bounds, and carried one check that has nothing to do with locking.

## The Change

`scripts/agent-push.sh` takes no lock.

- The core gate is asked first, on the Mac, for every push to GitHub: `push-lock.mjs wait-gate`. Running, or an inbox that cannot be read, is busy. It waits up to `AGENT_PUSH_LOCK_WAIT_SECONDS` (default 3600) and then refuses the push (exit 4). It takes no lock and no place in a line.
- A heavy push takes one slot in the heavy-job queue, as before: cores / 7 slots (four), first come first served, load ceiling, memory guard.
- A light push takes one slot in the light line of the same library (`HQ_CLASS=light`, the folder `light` inside the queue folder): cores / 4 slots (seven), first come first served, memory guard, no load ceiling.
- The two lines never read each other's tickets. A light push never waits for a heavy one.
- In both lines a ticket whose process is gone, whose worktree is gone, or that is older than the maximum ticket age is removed by the next arrival. Nothing watches or sweeps.
- A light slot is not passed to the hook as a heavy slot. If the hook decides it must run a full local suite after all, it takes its own heavy slot, as it does for a plain `git push`.

`bash scripts/heavy-queue.sh status` prints both lines.

## Worktrees That Have Not Merged This

Each worktree runs its own copy of `agent-push.sh`. A worktree cut before this change still takes the clone lock and still waits in the old line behind other old copies. Merging `origin/main` into the branch gives it the new helper.

Old and new copies together stay bounded: an old copy's heavy push holds a ticket in the same heavy queue (it is admitted as the lock holder, one at a time), so new heavy pushes count it against the four slots. `push-lock.mjs acquire`, `wait-acquire` and `release` are unchanged for those copies and for lane wrappers.

## What Holds It In Place

- `tests/a-light-push-never-waits-for-a-heavy-one.law.test.ts`: a light push is admitted while every heavy slot is taken; each line runs up to its width and the next push waits in arrival order; the widths are four and seven on 28 cores; a dead holder or waiter never blocks; an older checkout's heavy push is counted; the helper takes no lock and asks the gate first; the gate wait fails closed; and the real helper, end to end, runs two light hooks at the same time, lands a light push while a heavy push holds the only heavy slot, and is not held by a lock an older checkout holds.
- `tests/unit/pushLineIsWiredIn.test.ts`, `tests/unit/heavyJobQueue.test.ts`, `tests/operations/push-lock-stall-guard.test.mjs` and the three older queue laws were changed with it: they pinned "every push holds the lock" and now pin its absence.

## Measuring It

```bash
bash scripts/heavy-queue.sh status                      # both lines: running, waiting, stale
ls "$(git rev-parse --git-common-dir)/ca-push-queue"    # the old line (only older checkouts stand in it)
```

The first evening (2026-12-25): the old line went from 27 to 0 between 1:25 PM and 6:25 PM Chicago as worktrees merged main, light pushes took 1.5 to 2.5 minutes without waiting, and three heavy pushes ran together when the load allowed it. The whole day is in [`why-publishing-was-slow-2026-12-25.md`](why-publishing-was-slow-2026-12-25.md).
