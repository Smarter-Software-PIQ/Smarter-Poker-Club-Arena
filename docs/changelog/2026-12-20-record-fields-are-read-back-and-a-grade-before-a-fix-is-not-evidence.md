# 2026-12-20: Dec 20 fixes hardened (record read-back and row size, grades before a source fix, report exit codes)

PLO lead-24 worker harden24, the root-cause pass over the lane's December 20 fixes (docs/horse-root-causes.d: `a-record-field-pr-stored-nothing-for-two-days`, `a-grade-taken-on-the-shared-walk-is-not-evidence`, `a-report-that-found-something-exited-like-a-crash`). No Horse decision changes.

- Decision record: `scripts/ops/horse-decision-record-readback.mjs --since <boot>` reads every declared field's stored rate on the live build and fails when a field declared always-present is stored on none (it fails on the Dec 20 1:00 PM build: `or`, `w` on 0; passes on the 7:00 PM build). A record-field PR is done only when it passes. The stored row now always fits the table's 400-element / 65,536-byte check and counts what it could not keep in a `{ "cut": n }` marker instead of being refused whole (a hand of 19 largest-size decisions would have been) or dropping records past the 400th silently.
- Switch: `docs/horse-source-fixes.json` records #13811; the switch's preflight refuses `on` / `on_shadow` for the seven options that pass an Omaha field until each is graded again after the fix (shadow is allowed with a warning).
- The field-draw samplers are found from source by a new law, not a hard-coded list.
- `horse-option-guard.mjs` and `horse-exploit-report.mjs --by person` exit 10 (flags), 11 (act) or 12 (incomplete) for a written report instead of 1, which Node also gives a crash (`scripts/ops/ops-report-exit-codes.mjs`); `--gate` runs keep 0 / 1 / 2.
