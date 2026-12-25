---
group: Process Defects Found On The Way
options: []
kind: process
guards: [tests/unit/horseOptionPreflight.test.ts]
---

### An Option Pull Request Met Its Repository Requirements First In Hosted CI

- Symptom: from 2026-12-09 to 12-11, Horse option pull requests passed their own grade and then failed hosted CI or the pre-push hook on requirements nobody had run locally: #13087 on its league card and on a cost law not measured with `relativeCost.ts` (Server Engine shards 6/8 and 4/8), #13089 on a missing `## Prior anchor` (Client Unit Tests shard 7), #13135 on three source-contract laws over `HorseLogic.ts` at its first push and on add/add conflicts at three registry insertion points, #13112 on a law without its `docs/laws.d` entry, #13124 and #13062 on main's new gitleaks step, #13061 on dependencies behind a lockfile change, #13154 on BSD `chown` in the security-headers law. Each cost a three-hourly merge window.
- Why and how: the requirements live in about twenty laws, two generators and the hook, spread over `server/src/engine`, `server/src/benchmark`, `tests/` and `scripts/`; an author ran the option's own tests and a flag-off check, and the rest ran for the first time in CI, often on the merge with a main that had moved. Nothing listed them in one place, and nothing recomputed a Graded-Code line on the merged tree.
- Fix: `scripts/ops/horse-option-preflight.mjs` (wrapper `scripts/ops/horse-option-preflight.sh`, docs `docs/ops/horse-option-preflight.md`): one command before the first push that checks each requirement on the tree and on its merge with the base, names the remedy and the file for every FAIL, and runs only the targeted laws (the option laws, the tests naming the option, the changed tests and the hook's source-contract selection). It reads and runs tests only. Validated on the first-pushed heads of #13087, #13089 and #13135: it reports the gaps hosted CI later found.
- Guard: `tests/unit/horseOptionPreflight.test.ts` (fixture trees: a complete option in the legacy and the declared registration path passes; each gap is a FAIL naming its remedy and file).
- Gap (open): the preflight's static checks mirror the laws by reading their files as text; a law that changes its rule can disagree with its mirror until the preflight is updated. The targeted law runs still report the law's own verdict.
