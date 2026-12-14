# 2026-12-10: an open pull request keeps its branch pushable; a duplicate key fails the acted-receipts check

## The merged-branch guard judged only the newest pull request

`scripts/guard-merged-branch.sh` (run by `.husky/pre-push`, so by every
`scripts/agent-push.sh`) refused a docs-only push to
`agent/plo-lead17/nlh-hu2` with "destination belongs to CLOSED pull request
#13090". That branch has OPEN #13089 (created 12:58:49 UTC) and a duplicate
#13090 created one second later and closed.

Root cause: both lookup arms (GraphQL first, REST fallback) sorted the branch's
same-repository pull requests by number and judged only `prs[0]`. A closed
duplicate with a higher number than the open PR therefore hid the open PR, and
the push that would have landed on it was refused.

Fix: any OPEN pull request on the branch admits the push (the push lands on
it), whatever closed or merged pull requests also name the branch. A branch
whose pull requests are all closed or merged is refused exactly as before,
named by the newest. The lookup window is 100 pull requests in both arms (was
10), so an open PR behind ten older duplicates is still seen; a window miss
can only refuse, never admit. Nothing else changes: trust checks, fork
filtering, fail-closed on an unreadable or unauthenticated verdict.

Guard: `tests/unit/anOpenPullRequestKeepsItsBranchPushable.test.ts` runs the
real script against a stub `gh` on both arms: open only; open with a newer
closed duplicate (the #13089 / #13090 case) and with an older one; open with
merged and closed duplicates; merged only; closed only; all closed or merged
(refused, newest named); no PR. On the previous guard the two cases where a
higher-numbered closed or merged PR sits beside the open one fail on both arms
(4 of 16).

## The acted-receipts --check passed a file holding an option twice

`server/scripts/gen-horse-option-acted-receipts.ts --check` and the law
`everyShadowOptionKnowsItsActedReceipts` compared parsed JSON. `JSON.parse`
keeps the last of two equal keys, so when git auto-merged main's
`omahaFacingBetIsDefendedAtIndifference` entry and a branch's moved copy of it
(the #13060 requeue, 2026-12-10), the file held the key twice and both checks
passed; the requeue worker found it by hand before the push.

Fix: `HorseOptionActedReceipts.jsonDuplicateKeys` scans the file TEXT for a key
repeated in one object, and `actedReceiptsFileProblems` (used by both the
generator's `--check` and the law) reports duplicates as well as a data
difference. Measured: with a duplicated first option injected, the new
`--check` exits 1 naming `options.<option>`; the previous script exits 0.
Record: `docs/horse-root-causes.d/an-acted-receipts-file-holding-an-option-twice-passed-its-check.md`.
