# No script cuts a complete clone (2026-12-31)

At about 10:52 AM Chicago the clone that all worktrees on the owner's Mac share became shallow, for the second time
(first: November 21). Every worktree lost the history before the cut, and pushes that read history were refused.

A `git fetch` with `--depth` or `--shallow-since` in a complete clone does that. Five scripts and test helpers did it
without looking at the clone first. Which command cut it this time is not known.

- `scripts/ci/migrations-added-recently.sh`, `scripts/ci/push-to-live-store.mjs`,
  `scripts/ci/record-engine-release-containment.mjs`, `tests/helpers/requiredGitHistory.ts` and
  `tests/operations/backup-installed-migrations.test.py` now ask `git rev-parse --is-shallow-repository`. On a runner's
  shallow checkout they fetch as before. In a complete clone they fetch whole, or not at all.
- `tests/no-script-cuts-a-complete-clone.law.test.ts` runs all five on real complete clones and refuses a new unguarded
  depth fetch.
- `AGENTS.md` forbids the flags typed by hand in the shared clone. A standing `.git/shallow.lock` is written up as a
  recommendation in `docs/ops/cutover-fix-verification-and-hardening.md` and is not installed.
