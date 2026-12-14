# A kept people-prior call leaves a receipt (2026-12-11)

- `HorseLogic.omahaFacingBetEvRule`: where the verdict keeps the incoming action and the people-measured share moved it, the hand now records `omaha_people_prior_kept` / `omaha_river_only_people_prior_kept` (row `<option>:call>call`), distinct from the changed receipt (`fold>call`). Before, 7 of the 8 receipt-less live calls of `omahaFacingBetPriorIsPeopleMeasured` since its Dec 10 restore were this path.
- `scripts/ops/horse-option-guard-lib.mjs`: the cheap guard values a kept call of the two people-prior prices as OFF folds.
- Telemetry only: no Horse action changes. Law `aKeptPeoplePriorDecisionLeavesAReceipt.law.test.ts` (fails on main). Record: `docs/horse-root-causes.d/a-kept-people-prior-call-left-no-receipt.md`.
