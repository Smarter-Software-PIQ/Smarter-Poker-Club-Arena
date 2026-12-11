# 2026-12-11 Supply chain pins, sensitive-path reviews and the incident plan

Security programme lane X2 (World Hub, Commander, Club Arena, workers).

## Supply chain
- Every `uses:` in `.github/` (975 here) is pinned to a full commit SHA with
  its release as a trailing comment. Tags were resolved with `git ls-remote`;
  each SHA is the commit the tag pointed at on 2026-12-11, so behaviour is
  unchanged. Already-pinned SHAs were kept and given their version comment.
- `scripts/ci/check-actions-pinned.mjs` and `scripts/ci/check-lockfile-integrity.mjs`
  run in the required TypeScript Check (job "TypeScript compilation and
  repository checks"), before any install. Exit 2 is "could not tell" (10.86).
- Tests that compared `uses:` with a tag now read the pinned reference
  (`tests/support/pinnedActions.ts`); the two whole-workflow fingerprint tests
  (`requiredCiRunnerRecovery`, `publicationTransaction`) read each pin back as
  its tag (`unpinUses`) so their reviewed hashes still hold, and the former
  pins the two new typecheck_compile steps before normalizing them away.
- Source-pin restamps (every-pinned-source-stays-bound): the only byte change
  in each restamped file is the `uses:` lines of the workflows it binds (SHA
  plus version comment). `scripts/qualification/ci-accounting-inputs.json` was
  regenerated with `qualification-input-projections.py --write` (diff read:
  only `uses:` values changed). Restamped bindings: the nine under
  `scripts/ci/fixtures/*/source-binding.json` that bind workflows,
  `scripts/qualification/{approved-agent-adjustment,original-retirement-boundary,
  cash-original17,original-flow-eligibility,weekly-cohort-cutoff,
  weekly-initial-selector,weekly-standalone-selector}/source-binding.json`,
  `scripts/qualification/cash-native-hosted.manifest.json`,
  `tests/fixtures/{earlybird-fee-custody,full-weekly-accounting,
  legacy-fee-finality,sep8-spin-custody}/source-binding.json`, and the
  `DSS_WORKFLOW_SHA256` constant in `scripts/ci/spent-dss-recording.mjs`.
  `python3 scripts/ci/verify-source-bindings.py`: 1856 pins in 54 files, all
  match.

## Agent guardrails
- `.github/CODEOWNERS` is the sensitive-path register (still no owners, per the
  2026-11-11 decision). `scripts/ci/check-sensitive-paths-reviewed.mjs`
  (step `sensitive-paths-reviewed`) fails a pull request that touches one of
  those paths without a filled "Security review:" section in its body.
- `docs/security/AGENT-ACCESS.md`: what agents hold, by name, and how to scope it.
- `fn_ca_emergency_money_freeze_active` is anon-executable on purpose (every
  role evaluates `fn_platform_frozen()`); recorded in
  `definer-authorization.allowlist.json`, `definer-exposure-baseline.json` and
  `docs/security/anon-executable-definers.json` (new reason `freeze-predicate`).

## Incident plan
- `docs/security/INCIDENT-RUNBOOK.md`.
- Migration `20261211141935`: an owner-only emergency money freeze that makes
  `fn_platform_frozen()` true until cleared. **Needs installing** (ordinary
  file: no hot-table lock). Native proof: `tests/sql/emergency-money-freeze-2026-12-11/run.sh`.
  Law: `tests/an-owner-can-freeze-every-money-door-on-demand.law.test.ts`.
- Not changed: the freeze guard still lets the service role through (the
  engine settles in-flight hands that way); the runbook says so and routes a
  leaked service key to rotation.
