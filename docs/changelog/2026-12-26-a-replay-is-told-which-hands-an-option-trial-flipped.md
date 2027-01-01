# A Replay Is Told Which Hands An Option Trial Flipped (2026-12-26)

Measurement tooling only. No live path, no switch, no migration; no trial has run yet.

- `scripts/ops/horse-trial-exposed-hands.mjs` lists the hands a randomised option trial ran with its option flipped, from three read-only SELECTs it prints, by the engine's own arm rule. The scope is named: `--scope reach` (hands in which a Horse decided on a trial street) or `--scope whole-arm` (every hand of the flipped arm). It also drops those hands from a job's own pull (`filter`) and proves they are gone (`check`).
- `server/scripts/horse-memory-replay.ts --trial-hands <file> --trial-treated honour|exclude`: `exclude` refuses such a hand; `honour` flips the one decision the hand's receipt names and refuses what it cannot know. There is no default; without the pair the run line says no list was given and every output is byte for byte what it was.
- A receipt that contradicts the recomputed arm, or a hand of the trial with no table id or hand number, refuses the whole list.

Why: a grade replays every hand of its window with one switch set. A treated hand never ran under it. Record: `docs/horse-root-causes.d/a-replay-did-not-know-which-hands-a-trial-had-flipped.md`.
