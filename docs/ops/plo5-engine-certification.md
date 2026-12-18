# Five-Card Omaha (PLO5) Engine Certification On A Fresh Sample

Operator tool, read only. It changes no Horse behaviour and no switch.

## Why It Exists

The December 16 post-cutover read stayed inconclusive: the Horse exploit gate needs 50 PLO5 tournament heads-up river decisions in every window, only 22 were recorded before that cutover, and a window that lies in the past never grows. The post-cutover audit was fixed to reach a final answer (`docs/changelog/2026-12-17-the-cutover-exploit-sample-can-always-complete.md`), but it still compares a BEFORE window with an AFTER window. This certification asks a narrower question that a growing sample can always answer: on decisions recorded only after an engine cutover, do the PLO5 Horses carry any realised cost in tournaments?

## Command

```sh
node scripts/ops/plo5-engine-certification.mjs --since <cutover instant, UTC ISO> [--until <ISO>]
```

- `--since` is required: the instant of the engine cutover the fresh sample starts at (for example `2026-12-18T07:00:00Z`). Take it from the cutover log or `docs/ops/engine-cutover-timetable.md`.
- `--until` defaults to now. While the window is open, run the same command again later; the count only grows.
- `--min-decisions <n>` raises the bar above 50. It can never be lowered.
- `--json` prints the verdict as JSON; `--sql` prints the read-only SQL without running it; `--from-json <file>` grades a saved exploit report (`horse-exploit-report.mjs --json`) or a raw query document instead of querying.

It reads through the same read-only session, statement timeout and queries as `scripts/ops/horse-exploit-report.mjs` (games `plo5`, mode `tournament`, one window, no split), and grades the result with that report's absolute gate.

## Verdicts

| Verdict       | Exit | Meaning                                                                                                                                                |
| ------------- | ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| CERTIFIED     | 0    | Heads-up flop, turn and river each have at least 50 decisions after the cutover and no PLO5 tournament cell carries a realised cost.                   |
| NOT CERTIFIED | 1    | A cell carries a realised cost (bettors are taking chips off an over-fold) after the cutover.                                                          |
| INCONCLUSIVE  | 2    | A decisive heads-up street is short of 50. The output names each street's count and how many more it needs. No verdict is guessed from a short sample. |

Exit 64 is a usage error and 70 a failed read; neither is a gate answer.

## First Fresh Read (2026-12-17)

Window 2026-12-17 01:00 UTC (7:00 PM Chicago, December 16) to 22:15 UTC (4:15 PM Chicago), 244 PLO5 tournament hands across engine builds `d2f09a6feade`, `a8fc6e79cd62` and `927a9905b228`. One switch changed inside the window (`omahaReraisedPotCallIsPriced`, shadow to off, 05:22 UTC).

- heads-up flop: 93
- heads-up turn: 47 (short 3)
- heads-up river: 18 (short 32)

Verdict: INCONCLUSIVE. Rerun the command from a later cutover, or widen `--until`, once the river cell has its 50 decisions.

## Tests

`tests/unit/plo5EngineCertification.test.ts` pins the three verdicts, the required `--since`, the bar that can only rise, the exit codes and the read-only query path.
