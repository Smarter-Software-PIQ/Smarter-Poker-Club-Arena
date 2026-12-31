# A Shared File Says So On Its Own Pull Request (2026-12-31)

**What happened.** On December 30 #15246 changed `scripts/agent-workspace.sh`, one of eleven files that must be byte-identical in Club Arena, World Hub, Commander, commander-shared and workers. It merged. The estate audit, which reads main every four hours, reported the difference afterwards, and the other four copies were changed after the fact.

**Why it broke.** Nothing on the pull request knew the file was shared. The list lives in an audit that only ever looks at main, so its earliest possible answer is after the merge.

**The fix.** `scripts/ci/shared-files-match.mjs` reads the audit's own lists and compares each changed shared file with the other repositories. A repository passes with its main or with an open pull request that carries the same bytes, so five pull requests can merge in any order and none waits for another. It runs inside `check-sensitive-paths-reviewed.mjs`, which already judges a pull request's list of paths twice: in the Ownership map check, seconds after opening, and as the last step of the required compile job. All five repositories are public, so the job's ordinary read token is enough; no secret was added and no pull request code gained one.

**The next step is printed.** `node scripts/ops/open-shared-file-prs.mjs --open` opens the missing pull requests with the same bytes and file mode.

**What stops it returning.** `tests/a-shared-file-changes-in-every-repository.law.test.ts` walks five repositories through every starting order, holds the parsed lists to what bash reads, and pins both places the check runs.

**Cost.** A pull request that changes no shared file makes no request. One that does made about 30 requests in 8 seconds when measured against the four repositories with 21 pull requests open.
