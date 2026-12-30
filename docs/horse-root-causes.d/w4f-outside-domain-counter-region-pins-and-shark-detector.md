---
group: Process And Measuring Defects Found On The Way
kind: process
options: []
guards:
  [
    aDepthRefusalAtAFullTableIsTheBrainsOwnDecision.law.test.ts,
    a-live-switch-has-valid-config-and-human-only-priors.law.test.ts,
    an-authority-doc-grade-is-not-older-than-its-code.law.test.ts,
    horseSharkBranchDetector.test.ts,
  ]
---

### Multiway Omaha outside-domain telemetry emission, live switch config and human-prior audit, region-scoped symbol pins, and privacy-safe shark branch attribution (Wave 4F, 2026-12-30)

- Symptom:
  1. Multiway (`3+` dealt seats) cash Omaha hands where Hero and the deepest active opponent both held `> 250 bb` were tagged `outcome: 'outside_domain'` in `decision.policyOwnership` (`~36%` of PLO4 and PLO6 decisions). While PR #14840 reclassified the main-thread Prometheus counter (`poker_horse_policy_decisions_total`), worker-side `decision.policyOwnership` and `phase15_policy_<variant>_outside_domain` daily telemetry rows flushed to `public.horse_brain_telemetry` (and aggregated by `public.fn_run_horse_reference_agreement` into `public.horse_reference_agreement_daily`) continued recording `outside_domain` on multiway deep-stack hands where the Omaha pack cannot deviate (`99.83%` own brain decisions).
  2. No offline law audited `docs/horse-option-switch-state.json` end-to-end against `OPTION_SWITCH_REGISTRY`, `OPTION_SWITCH_OFF_ONLY`, `OPTION_SWITCH_REFUSED`, acted-receipt declarations, empty runtime row/setting lists, and human-only provenance on declared measured prior tables in one gate.
  3. Authority docs pinning shared engine files on `- Graded-Code:` lines required either whole-file hashes (staling whenever another rule in the file moved) or manual `// graded-region:` marker comments inside shared files, and lacked a single fast local AST census command.
  4. Early-warning detection of opponents beating Horses by `>= 2.5 SE` over `>= 75` hands lacked an offline privacy-safe CLI decomposing Horse chip loss by deciding branch, named step, route, street, and variant without exposing raw `user_id`, `username`, or hole cards.

- Why and how:
  1. `Plo4LivePolicy.ts` and `OmahaVariantLivePolicy.ts` returned `depth_or_ante_outside_pack` without recording `dealtSeats` on the refusal receipt, so `HorsePolicyRegistry.ts` (`horsePolicyOwnership`) classified every `depth_or_ante_outside_pack` refusal as `outside_domain` regardless of seat count, even though `plo4ReferenceDeviation` returns `null` whenever `dealtSeats !== 2`.
  2. Switch state, acted receipts, runtime setting lists, and measured-table provenance evolved across separate modules without a unified offline snapshot auditor.
  3. `scripts/ops/horse-option-graded-code-lib.mjs` only resolved `#<region>` via `// graded-region:<name>:begin/end` line comments rather than resolving named functions, class methods, or constants from the TypeScript compiler AST it already parsed.

- Fix:
  1. `server/src/engine/plo4/Plo4LivePolicy.ts` and `server/src/engine/omaha/OmahaVariantLivePolicy.ts` record `receipt.dealtSeats = seats.length` once canonical seat census checks pass, and `server/src/engine/HorsePolicyRegistry.ts` classifies Phase 10 and Phase 11 `depth_or_ante_outside_pack` refusals with `dealtSeats > 2` and finite `depthBB` as `outcome: 'reference'` (matching `server/src/engine/HorsePolicyLedgerObserver.ts`), while preserving `outside_domain` for heads-up (`<= 2` dealt seats), unavailable depth (`depthBB === null`), Phase 12 variants, and genuine unsupported-domain refusals. Retained historical receipts without `dealtSeats` remain backward-compatible.
  2. Added `scripts/ops/horse-live-switch-config-audit.mjs` (`--json` and text modes) and `tests/a-live-switch-has-valid-config-and-human-only-priors.law.test.ts` verifying every live `on` / `on_shadow` option, acted receipts, runtime setting lists (documenting `omahaBlanketRowsOffInPlo45Cash` cleanly), and human-only provenance (`horseShare === 0`, forbidding mixed Horse and person pooling on new tables).
  3. Extended `scripts/ops/horse-option-graded-code-lib.mjs`, `scripts/ci/graded-code-touch.mjs`, `scripts/ops/horse-option-preflight-lib.mjs`, and `scripts/ops/horse-source-fix-lib.mjs` with backward-compatible TypeScript AST symbol extraction (`path/to/file.ts#symbolName` and `@<sha256_prefix>` pins), added CLI helper `scripts/ops/horse-graded-code-hash.mjs`, and created `scripts/ci/check-horse-ast-laws.sh` bundling all 7 fast engine AST census laws plus `check-server-test-determinism.mjs`.
  4. Added `scripts/ops/horse-shark-branch-detector.mjs` decomposing per-opponent net bb, SE, and Horse chip loss by branch, named step, route, street, and variant while anonymizing all player identifiers to `person_<8hex>` and stripping all hole cards and raw identifiers.

- Guard:
  - `server/src/engine/horseDecision/aDepthRefusalAtAFullTableIsTheBrainsOwnDecision.law.test.ts` and `server/src/engine/HorsePolicyRegistry.test.ts` pin worker `policyOwnership.outcome`, `phase15_policy_<variant>_<outcome>` fires, and `classifyHorsePolicyDecision` across `2`, `3`, and `6` dealt seats.
  - `tests/a-live-switch-has-valid-config-and-human-only-priors.law.test.ts` pins live switch registration, acted receipts, runtime-list status, and human-only measured priors.
  - `tests/an-authority-doc-grade-is-not-older-than-its-code.law.test.ts` pins AST `#symbolName` and `@sha256_prefix` Graded-Code hashing.
  - `tests/unit/horseSharkBranchDetector.test.ts` pins `+3.2 SE` shark attribution, `-0.4 SE` recreational non-flagging, and zero raw `user_id`, `username`, or hole-card leakage.

- Gap (open): Historical `public.horse_reference_agreement_daily` rows written before the engine cutover reflect pre-cutover `phase15_policy_<variant>_outside_domain` counts from `public.fn_run_horse_reference_agreement`; prospective daily rows drop below 2% immediately after the engine cutover without any SQL migration.
