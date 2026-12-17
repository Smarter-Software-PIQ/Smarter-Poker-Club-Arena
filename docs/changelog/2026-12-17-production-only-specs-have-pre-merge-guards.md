# Production-Only Specs Have Pre-Merge Guards

## What Broke

On 2026-12-17 two production-only browser specs failed after publication on changes that were green before merge:

- `tests/e2e/production-customization-realtime.spec.ts` (header portrait): #13267 (commit `673c7abda1`) changed
  `src/components/navigation/GlobalHeader.tsx` to prefix the World Hub origin and updated the header's component test,
  not this spec.
- `tests/e2e/gameplay-customization-runtime.spec.ts` (Lightning deal inside the hero celebration case): #13456 (commit
  `09c9d2dc7`) moved the Lightning deal gate into a memo that read a ref.

## Cause

Both specs run only in `post-deploy-e2e.yml`. Pre-push and pull-request CI select tests by import graph and path, and
nothing connected the touched source to a spec that only runs after publication.

## Change

- `tests/e2e/production-spec-guards.json`: for each production-only spec, the contracts it asserts, the sources each
  contract reads and the pre-merge guards that assert the same contract. Mapped now: the two specs above (header portrait
  address; Lightning deal; hero-only celebration). The other 38 production-only specs are listed as `unmapped`.
- `scripts/ci/production-spec-guards.mjs`: for a change set (`--base <ref>` or `--files ...`) it lists the touched
  contracts and their guards, follows each spec's own support imports to the unit tests that read them, and with
  `--run` runs the unit guards. Exit 1 when a touched contract has no pre-merge guard or a guard fails, 3 when the change
  set could not be read.
- `.husky/pre-push` runs it with `--run` on every push.
- Production-only is derived, not listed: a spec `post-deploy-e2e.yml` names and `ci.yml` does not.

## Hardening

`tests/production-only-specs-have-pre-merge-guards.law.test.ts`: every guard exists and runs on a pull request (a unit
test in the vitest include, or a browser twin a `ci.yml` step names), every source exists, a new production-only spec
must be mapped or listed, the unmapped list only shrinks (38 today), the checker fires on `GlobalHeader.tsx` and
`lightningTransitionMotion.ts` and stays quiet on an unrelated file, a contract with no guard is refused, and the hook
calls it.
