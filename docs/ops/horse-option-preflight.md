# Horse Option Preflight

Run it before the first push of any pull request that adds or changes a Horse option:

```
scripts/ops/horse-option-preflight.sh <option> [--base origin/main]
```

(`node scripts/ops/horse-option-preflight.mjs <option> ...` is the same tool without the wrapper's `nice -n 10`, GNU
coreutils PATH and 8 GB heap.) In two to four minutes, without the full test matrix, it prints every requirement the
repository will later hold the pull request to, each as PASS, FAIL, WARN or NOT RUN, and for every FAIL the exact
remedy and the file to edit. Exit 0: nothing found that would block. Exit 1: at least one FAIL. Exit 2: it could not
run.

It only reads and runs tests. It edits no file, stages nothing, commits nothing and never touches the database. Its
writes: `git merge-tree --write-tree`, which stores the would-be merge with the base in the object database without a ref
(`git gc` removes it); a `git fetch` of the base's branch (the remote-tracking ref only; `--no-fetch` skips it), so the
laws run against the CURRENT base; and, when HEAD is behind the base, a scratch folder holding the merge tree (`git
archive`, deleted after the run) where the repo-wide laws run.

## Why it exists

From December 9 to 11, 2026, Horse option pull requests passed their own grade and then failed hosted CI or the
pre-push hook on requirements nobody had run locally. Each failure cost a three-hourly merge window:

| Pull request (head)     | Found later by                      | Requirement                                                                            |
| ----------------------- | ----------------------------------- | -------------------------------------------------------------------------------------- |
| #13087 (`bcd5143a99d`)  | Server Engine shard 6/8             | a default-off flag has a league card                                                   |
| #13087 (`bcd5143a99d`)  | Server Engine shard 4/8             | a priced option proves its decision cost with `measureRelativeCost`                    |
| #13089 (`f9a1d6f466`)   | Client Unit Tests shard 7           | a priced option's doc has a `## Prior anchor` section                                  |
| #13135, main            | lane log (by hand), this tool       | a Graded-Code line that pins a whole shared file goes stale when main merges           |
| #13061                  | pre-push                            | worktree dependencies behind a lockfile change on main (#13147)                        |
| #13135 (`96949ce75d7`)  | pre-push                            | source-contract laws over `HorseLogic.ts` (where a price may sit)                      |
| #13112                  | pre-push                            | a new law test needs its `docs/laws.d` entry                                           |
| #13124, #13062          | hosted credential gate              | the gitleaks step of main (`scripts/ci/gitleaks-pr-scan.sh`) absent on the head        |
| #13154                  | pre-push on the Mac                 | `chown --reference` in the security-headers law needs GNU coreutils                    |
| lane merges, 2026-12-10 | acted-receipts check (fixed #13123) | a hand-merged acted-receipts json held an option twice and passed its check            |
| #13368 (`bbf8e75f9fe`)  | hosted "Compile the engine"         | a new data table the option code imports must be listed in `server/tsconfig.emit.json` |

## The checklist it enforces

| Check                         | What it reads                                                                                                                                                                                                                                                                                                                               | FAIL means                                                                                                                                                                             |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| merges cleanly with the base  | `git merge-tree` of HEAD and `--base`; the base's `scripts/ci/gitleaks-pr-scan.sh`                                                                                                                                                                                                                                                          | CI tests the merge: a conflict, or a head without main's gitleaks step, fails there                                                                                                    |
| base is the remote tip        | `git fetch` of the base's branch, then `git ls-remote`: FAIL when the base checked is not the remote's tip                                                                                                                                                                                                                                  | a law that landed on main after the last fetch is not checked (#13875 merged red after #13899's law, 2026-12-21)                                                                       |
| repo-wide laws on the merge   | `scripts/ops/horse-preflight-merged-laws.mjs` `MERGED_TREE_LAWS` (reproducibility, measured-table declarations, stale-table acknowledgement, source-fix record, pre-emption order record) on the merge of HEAD with the current base, whatever files changed                                                                                | a repo-wide law is not selected by the files a change touches; a change and a new law can each be green alone and red merged                                                           |
| registry / declaration        | legacy tree: `OPTION_SWITCH_RELEASE_DEFAULT_OFF/ON/CODE`, the ledger `flag()` row (note says default OFF), the `HorseDecideOpts` field; declared tree (#13154, `server/src/engine/horseOptions/declared/`): `<option>.json` (schema, name, release default, ledger note) and `<option>.opts.ts`, and no addition to the frozen legacy lists | the option is not registered, or registered in the wrong place                                                                                                                         |
| league card                   | a `LEAGUE_MATCHUPS` card (or the declaration's `league`) switching it on in exactly one arm, a refused matchup, or the frozen undealt list                                                                                                                                                                                                  | `ADefaultOffFlagHasALeagueCard.law.test.ts` fails                                                                                                                                      |
| shadow stage entry            | `OPTION_SHADOW_STAGE` / `OPTION_SHADOW_STAGE_UNSTAGED` (or `shadowStage`) for a priced name                                                                                                                                                                                                                                                 | `aPricedOptionDeclaresAShadowStageEntry.law.test.ts` fails                                                                                                                             |
| decision-cost law             | `OPTION_COST_LAWS` (or `costLaw`): the file exists, names the option, calls `measureRelativeCost(` from `testing/relativeCost`; or a reasoned exemption                                                                                                                                                                                     | `aPricedOptionProvesItsDecisionCost.law.test.ts` fails                                                                                                                                 |
| prior anchor                  | a priced option's doc has `## Prior anchor` with Baseline, Population weight, Own record, No unshown cards                                                                                                                                                                                                                                  | `a-priced-options-prior-is-anchored.law.test.ts` fails                                                                                                                                 |
| authority doc                 | `docs/horse-option-authority.d/<option>.md`: status paragraph, `**State: ...**`, `- Replay:` rows (run rows, or one `NOT RUN (<reason>)`)                                                                                                                                                                                                   | the replay, evidence or switch laws fail (WARN when a dark option's status paragraph states neither "Evidence MET" nor "Evidence NOT MET")                                             |
| Graded-Code line              | recomputes the hash of the line's items on the tree, and again on the merge with the base when HEAD is behind it                                                                                                                                                                                                                            | the line names code that is not in the tree (FAIL even while NOT MET: it fails the build the moment the doc says MET); a WARN when it pins a whole shared file such as `HorseLogic.ts` |
| acted receipts                | `scripts/ops/horse-option-acted-receipts.json` (or its `.d/<option>.json`): valid, no key twice, an entry unless the option is held off-only; then the generator's `--check`                                                                                                                                                                | regenerate it, never hand-merge it                                                                                                                                                     |
| register migration            | a `supabase/migrations` file calling `fn_ca_horse_option_register('<option>', ...)`, first line `-- <file>` (`scripts/new-migration.mjs`), the `gen-horse-option-switch-sql.ts --register` header, its own name in the call, a unique version; then `gen-horse-option-switch-sql.ts --check` (whitelist == registry)                        | `everyUpgradeHasALiveSwitch` fails, or the version was hand-picked                                                                                                                     |
| laws.d entries                | every `*.law.test.*` the change adds or that names the option has a `docs/laws.d/*.md` whose first line is `# <path>`                                                                                                                                                                                                                       | `tests/law-registry.law.test.ts` fails (the pre-push hook runs it)                                                                                                                     |
| engine image carries imports  | every changed runtime `server/src` source: each relative import is a JSON file listed in `server/tsconfig.emit.json` `files`, or a TypeScript file `tsconfig.runtime.json` does not exclude; the law `aRuntimeSourceImportsOnlyEmittedJson` runs too                                                                                        | the built engine would ship without the file (hosted "Compile the engine" fails); add it to `files`, or read it at run time with `readFileSync`                                        |
| server type-check             | `server/node_modules/.bin/tsc --noEmit`                                                                                                                                                                                                                                                                                                     | the hook refuses any server push                                                                                                                                                       |
| targeted laws                 | runs only: the option laws (11 root, 14 server), every test naming the option, the changed tests, and the hook's source-contract selection for changed server files (ledger, decision digests, every server test that reads a changed file by path)                                                                                         | the hook or hosted CI fails on them                                                                                                                                                    |
| dependencies                  | `scripts/local-dependency-policy.mjs` for root and server                                                                                                                                                                                                                                                                                   | the hook refuses: `npm ci` in both after a lockfile change                                                                                                                             |
| GNU coreutils (macOS)         | `chown --version`                                                                                                                                                                                                                                                                                                                           | WARN: the security-headers law fails on BSD `chown`; the wrapper puts gnubin first                                                                                                     |
| flag-off identity             | a report passed with `--flag-off-report` (must say 0 differences and be newer than HEAD), or `--run-flag-off --scratch <dir>`                                                                                                                                                                                                               | NOT RUN when owed: server code changed and no report was given                                                                                                                         |
| root-cause section, changelog | a `docs/horse-root-causes.d` section and a `docs/changelog` entry naming the option                                                                                                                                                                                                                                                         | WARN only: lane rules that hosted CI does not check                                                                                                                                    |

The static checks exist to name the remedy and the file first; the targeted law runs are the ground truth. A check
that disagrees with its law is a bug in the preflight: report it to the lane lead, never weaken the law.

## Flags

- `--base <ref>`: the branch the pull request merges into (default `origin/main`). Fetch first.
- `--root <tree>`: check another worktree.
- `--no-tests`: static checks only (seconds). `--no-tsc`, `--no-pins`: skip the compiler, or the source pins.
- `--workers <n>`: the vitest pool (default 4, through `VITEST_MAX_THREADS`), so the run stays light beside replays.
- `--flag-off-report <file>`, `--run-flag-off --scratch <dir>`: the flag-off identity (`scripts/ops/horse-flag-off-check.sh`).
- `--json <file>`: the results as `horse-option-preflight/v1` JSON.

## What it does not do

It does not run the full matrix, the Playwright suites, the gitleaks scan itself (the binary is Linux-only in CI), the
migration window or any database check. It does not grade an option or judge its bars. A PASS here is not a merge.

## Validated against history (2026-12-11)

Run on the first-pushed heads with `--base` set to the main the later CI merged them with:

- #13087 `bcd5143a99d` (base `8911a5693a2`): FAIL league card, FAIL cost law (not measured with `relativeCost.ts`),
  FAIL server laws (`ADefaultOffFlagHasALeagueCard`, `aPricedOptionProvesItsDecisionCost`: 2 of 135 files). Hosted CI
  failed exactly those two laws (Server Engine shards 6/8 and 4/8). 198 seconds.
- #13089 `a7af22da269` (base `2b113d9fc86`): FAIL merge conflict in `HorseLogic.ts`; for
  `holdemTournamentShortHandedBlindsArePriced` FAIL no `## Prior anchor`, FAIL its root law, and FAIL a Graded-Code line
  already stale on that head. Hosted CI found the prior anchor on `f9a1d6f466` (Client Unit Tests shard 7). 233 seconds.
- #13135 `df09399af43` (base `d78a023f586`): FAIL conflicts in `HorseLeague.ts`, `HorseLogic.ts`,
  `HorseOptionSwitch.ts` (the three insertion points resolved by hand that night), WARN a Graded-Code line pinning the
  whole of `HorseLogic.ts`; against the prepared merge `5a90f2f8be9` it adds FAIL the gitleaks step missing on the head
  and FAIL the Graded-Code line stale after the merge (`da855153` to `c0a75037`), the gap recorded by hand in the lane
  log. 201 seconds.
- `origin/main` `eb1efa4bb9a`, `holdemTournamentBlindDefenceIsRobustlyPriced`: 18 PASS, 1 FAIL (its Graded-Code line
  is stale: recorded `effc7b6e84b2`, the tree recomputes `9ab8995a394a`), 2 WARN (no root-cause section, no changelog
  names it). 106 seconds.

Unit tests: `tests/unit/horseOptionPreflight.test.ts` (fixture trees: one complete option in each registration path,
then one tree per gap).
