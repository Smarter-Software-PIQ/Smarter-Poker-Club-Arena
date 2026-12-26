# The wait on the Mac is measured

The push-to-live record starts when GitHub sees a push. On December 25 the worst
delay was before that: 18 agents stood in one line on the Mac, the first had
waited 66 minutes, and nothing had said so for weeks.

`scripts/agent-push.sh` now writes one line for each push that landed, failed or
was refused: the wait for its turn, and the time the push and its hook took.
`node scripts/push-to-live.mjs` prints the last 24 hours and says when a wait or
a refusal is over the 3 minute budget. Nothing watches it; it answers when asked.

**A browser case that failed on slow machines.** The same day
`a-click-reaches-every-chip-amount.spec.ts` failed and then passed on two
unrelated pull requests (#14476, #14497), each costing a second full run. It
presses up to twenty figures under one 30 second limit for the whole case, and
the same shard of browser cases took between 5.7 and 11.4 minutes depending on
the machine. The case now has a limit that fits its work. Each press keeps its
own 5 second limit, so a click that does nothing still fails as fast.

**The push hook killed healthy pushes from agents.** The stall guard ends a run
that prints nothing for four minutes. Vitest 4.1 notices that an AI agent started
it and prints nothing for a file that passes. So a push with more than four
minutes of tests was ended as hung, naming no file, however well it was going.
It ended this change's sibling twice. The guard now asks for the ordinary
reporter whenever the caller names none, and its test runs the real Vitest as an
agent does.
