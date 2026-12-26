# 2026-12-26: a replay reads a job of any size

The one-shot reraise25 grade crashed at 3:25 AM on Dec 26 before its first hand: its replay read a three-day context file as one string, and Node holds no string longer than 536,870,888 characters. Its development proof had used one day. The repository's replay tools read `--job` the same way.

- `server/src/engine/HorseReplayJsonOfAnySize.ts`: `readJsonOfAnySize(path)` answers what `JSON.parse(readFileSync(path, 'utf8'))` answers. A file under 256 MiB is read in one piece as before. A larger one is read in pieces and parsed one top-level member at a time, an array member one element at a time.
- `server/scripts/horse-memory-replay.ts` and `server/scripts/audited-node-option-replay.ts` read `--job` through it. No decision, no output line and no existing job changes: a job file under 256 MiB takes the old path.
- Law: `server/src/engine/HorseReplayReadsAJobOfAnySize.law.test.ts` (19 tests; 3 fail on the tools as they were).
- Root cause: `docs/horse-root-causes.d/a-replay-held-a-window-sized-file-as-one-string.md`.

No option, no switch, no migration, no engine decision code.
