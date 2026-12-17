# Five-Card Omaha Certification Can Run On A Fresh Sample (2026-12-17)

## What Was Missing

The PLO5 engine read after the December 16 cutover stayed inconclusive: it needed 50 five-card Omaha tournament heads-up river decisions in the window before the cutover, only 22 existed, and that window can never grow. There was no command that certified PLO5 on decisions recorded after a cutover alone.

## Fix

- `scripts/ops/plo5-engine-certification.mjs --since <cutover>` reads one window that starts at an engine cutover (PLO5 tournaments only, through the exploit report's read-only queries) and grades it with the exploit report's absolute gate.
- Three verdicts with exit codes: CERTIFIED (0), NOT CERTIFIED (1), INCONCLUSIVE (2). A decisive heads-up street short of 50 decisions is INCONCLUSIVE, with each street's count and shortfall; nothing is guessed. The bar can be raised with `--min-decisions`, never lowered.
- Method and command: `docs/ops/plo5-engine-certification.md`. Tests: `tests/unit/plo5EngineCertification.test.ts`.

First fresh read (2026-12-17 01:00 to 22:15 UTC, 244 PLO5 tournament hands): heads-up flop 93, turn 47, river 18, so INCONCLUSIVE until the river reaches 50. Operator tool only: no engine code, no Horse behaviour and no switch changes.
