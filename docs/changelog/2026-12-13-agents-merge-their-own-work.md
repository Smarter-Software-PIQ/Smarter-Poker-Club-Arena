# Agents push and publish their own code (2026-12-13)

Dan, verbatim: "I DON'T APPROVE ANYTHING, AND NO OTHER AGENT HAS EVER HAD THIS
PROBLEM UNTIL RIGHT NOW AND TODAY, FIGURE OUT WHAT BROKE OR WHAT IS CAUSING
THIS, AND REMOVE IT. ALL AGENTS PUSH AND PUBLISH THERE OWN CODE!!"

## What broke

#13235, merged 2026-12-11 23:43 Chicago from the autopilot account, added a
second step to the required `sensitive-paths-reviewed` check: any pull request
touching a migration (when its text mentioned money, sign-in or roles),
`.github/`, an edge function or a CI guardrail failed until a DIFFERENT agent
session posted `Independent security review: ACCEPT <head sha> - session <id>`.
Every push made the review stale. The owner never ordered it.

An agent cannot review its own change, and the session's GitHub access cannot
merge past a required check, so finished work could not ship. First seen on
#13359 (Sunday runs a quarter more cash tables), complete and green otherwise,
which missed the 16:10 and 19:10 merge windows waiting for it.

## What changed

- `scripts/ci/check-sensitive-paths-reviewed.mjs`: the second step is removed.
  The author-written `Security review:` body section is still required.
- `scripts/ci/independent-security-review.mjs` and its test are deleted, the
  `ci.yml` line that ran the test is removed (and its pin in
  `tests/unit/requiredCiRunnerRecovery.test.ts`), and the `# independent-review:`
  directives come out of `.github/CODEOWNERS` and the pull request template.
- `tests/agents-merge-their-own-work.law.test.ts` refuses any return of a
  required outside review.
- No repository setting changed.
