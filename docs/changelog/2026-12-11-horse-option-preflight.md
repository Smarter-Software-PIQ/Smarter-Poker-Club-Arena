# A Horse Option Runs Its Preflight Before The First Push (2026-12-11)

## Why

Option pull requests kept meeting repository requirements for the first time in hosted CI or the pre-push hook (a
league card, the relative-cost law, a `## Prior anchor`, a Graded-Code line stale after a main merge, a `docs/laws.d`
entry, the source-contract laws, main's gitleaks step, dependencies after a lockfile change), each costing a merge
window. Root cause: `docs/horse-root-causes.d/an-option-pr-met-its-repository-requirements-first-in-hosted-ci.md`.

## What Changed

- `scripts/ops/horse-option-preflight.mjs` and its wrapper `scripts/ops/horse-option-preflight.sh`: run
  `scripts/ops/horse-option-preflight.sh <option> [--base origin/main]`; in two to four minutes it prints PASS, FAIL,
  WARN or NOT RUN for every requirement with the remedy and the file to edit. It reads and runs tests only.
- `scripts/ops/horse-option-preflight-lib.mjs`: the checks (both the legacy registry lists and the
  one-file-per-option declarations).
- `docs/ops/horse-option-preflight.md`: the checklist and its validation on #13087, #13089 and #13135.
- `CLAUDE.md` 10.90: every agent runs it before the first push of an option pull request.

## Prevention

`tests/unit/horseOptionPreflight.test.ts` holds one fixture tree per gap. No engine or decision code changed.
