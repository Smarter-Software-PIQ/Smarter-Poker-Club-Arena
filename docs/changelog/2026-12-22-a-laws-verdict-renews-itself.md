# A laws verdict renews itself

`Laws pass on the merge with current main` (#13935) can now be made a required status without a person re-running it. Law: `tests/a-laws-verdict-renews-itself.law.test.ts`.

## What was wrong

- **Every law stopped every pull request until somebody typed a command.** A push to main that touched a law set all 282 open pull requests to pending, and only `gh workflow run ... -f pr=N` or a new push brought one back. Measured over seven days: 319 of 483 commits on main touched a law, up to 66 in one day.
- **It answered late.** Each of those runs cloned all history and wrote 282 statuses one by one: 1 to 4 minutes, while five merges landed within 15 seconds of each other at 04:10 UTC on December 22. GitHub also refuses more than 1,000 statuses for one commit and name, which an old pull request would have reached in about two weeks.
- **Pull request code could read a token that writes statuses.** The step that ran the laws had `GH_TOKEN` in its environment, passed `process.env` on to vitest, and the checkout left the same token in `.git/config`. A test in a pull request could have posted its own green status.
- **The job had the status's own name.** GitHub requires a check run and a commit status of the same name both to pass. A cancelled or failed job would have blocked its pull request until the next push, whatever the status said.
- **The packages came from main**, installed before the merge, so a law needing a package the pull request adds would have failed.
- **Any failure counted against the pull request**, including a law main itself fails.

**How it got in.** The first version was built to report, not to be required, and its own header said so. Nothing asked what happens to a pull request after its verdict is taken away.

## What it does now

Events only: a pull request event, a push to main, a required check finishing, or a hand run. No timer, no waiting loop.

- **A stale verdict starts its own run.** On every push to main, each verdict is compared with the main it would merge into now. If main gained a law since, a pull request whose other required checks have passed gets a run at once; one still waiting for checks goes back to pending and gets its run when they finish. Bursts of pushes share one run.
- **Readiness ignores `Migration merge window`**, which opens for minutes at a time. The laws verdict is ready before it opens.
- **Idle pull requests cost little.** Touched in the last 24 hours or armed to merge: renewed at once. Any other ready one: at most every 6 hours.
- **Only what the merge caused is refused.** A law that fails on the merge is run again on main alone and on the head alone. If it already fails there, it is reported but does not block: `ci.yml` owns that red.
- **A refusal reads** `<law> from <commit> fails with main <commit>; merge main, fix, push`, and the linked run lists every law and the commands.

## Every way a pull request could be left pending, and what ends it

| Path                                                                      | Ends in                                                                    |
| ------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| Run cancelled by a newer push                                             | the newer head's own run                                                   |
| Run cancelled by hand, runner failure, timeout, no verdict                | error, renewed by the next push to main                                    |
| The reporting job itself is lost                                          | replaced after 60 minutes by the next event                                |
| GitHub refuses to start a renewal                                         | error, renewed by the next push to main                                    |
| Main gains a law during the run                                           | a new run                                                                  |
| Force-push or replaced head                                               | the new head's event; the old run reports nothing                          |
| Fork                                                                      | failure that says to push the branch here                                  |
| Opened by the bot, or before this workflow existed, or retargeted to main | the next push to main, or its own checks finishing                         |
| Draft                                                                     | pending until "ready for review", which GitHub needs before a merge anyway |
| Other required checks failing                                             | pending until they pass; they block the merge themselves                   |

The Agent Open PR workflow opens pull requests with a GitHub App token, so their events do start workflows. One opened with the plain job token would start none, and the third-last row covers it.

## Which laws can affect which pull request

Asked, measured and turned down. A reader that keeps a verdict only when a landed law provably cannot see any file the pull request changes was built and run over four days of history (174 law commits, 1,701 pairs with the next ten commits). It could prove 64 pairs, 3.8%: most laws list directories, run programs or build paths. That does not pay for a second set of rules that could be wrong, so a landed law always renews. A push that touches no law, or only deletes one, never does.

## What it does not cover

- A merge in the seconds between a law landing and the renewal reaching that pull request (about half a minute, was up to four). Only a merge queue closes this.
- A change on main that is not a law but breaks a law the pull request carries.
- A pull request that breaks, in a new way, a law main already fails. It is asked again as soon as main moves.
