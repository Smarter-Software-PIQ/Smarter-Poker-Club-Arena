# A push is told in seconds what the hook and GitHub will refuse (December 26, 2026)

**What was wrong.** On the night of December 25 five pushes from the Horse lane were refused late by
checks that needed nothing but this machine to answer.

| pushed                          | refused by                                                               | how late                |
| ------------------------------- | ------------------------------------------------------------------------ | ----------------------- |
| three pushes from linked trees  | the pre-push hook: `node_modules` was a symlink to another worktree's    | after the push's waits  |
| #14541 (`scripts/release/*.py`) | GitHub's ownership check: a LOCKED release-custody file without its lane | about an hour           |
| #14549 (head `b6eb1787358`)     | "Laws pass on the merge with current main": the identity law             | 45 minutes after a push |

**Why each was late.** `scripts/agent-push.sh` printed a WARNING for a linked `node_modules` and went on
to wait for the core gate, a heavy slot and the Mac's load before the hook refused it. The ownership
check ran only on GitHub. The laws on the merge could only be asked by the hosted workflow: the script's
`merge` and `run` fetch from GitHub and check main out in the caller's own working tree.

**What changed.**

- `scripts/agent-push.sh` refuses a symlinked `node_modules` (exit 2) when the push changes code the hook
  compiles with that package, and names the remedy: `rm` the link, then `npm ci` in that package. A linked
  tree that pushes other paths, and a `node_modules` that is only incomplete, get the warning as before.
- `scripts/agent-push.sh` runs `scripts/ci/ownership-check.mjs` on the files the branch changes since main
  and says what it finds. A LOCKED area without its lane is a loud warning in the hosted check's own words,
  ending "GitHub's ownership check will refuse this pull request unless the description declares Lane:
  <lane>"; the push goes on. The description comes from `bash scripts/agent-push.sh --body <file>` or
  `AGENT_PUSH_PR_BODY=<file>`. With neither it is empty, as for a pull request opened without one. The
  comparison with other open pull requests stays on GitHub.
- `node scripts/ci/laws-on-current-main.mjs local [--head <commit>] [--base <commit>] [--scratch <dir>] [--keep]`
  merges the head with `origin/main` as the clone has it (or `--base`) without a working tree, checks the
  merge out in a scratch worktree beside the caller's, and chooses, runs and judges the laws with the
  hosted functions. Exit 0 pass, 2 refused, 3 could not tell. It fetches nothing and writes no status.

**Nothing that pushed before is stopped now, except one thing.** The one thing is a linked `node_modules`
on a push the hook's compile gates already refuse. The ownership finding only warns: the release
custodian's pushes and the revert that `scripts/release/draft-revert-bad-commit.py` plans as a bare
`bash scripts/agent-push.sh` go through as before, and GitHub's check stays the one that refuses. An
argument the helper does not know, or a description file that is not there, is named in one warning line
and ignored, as unknown arguments always were.

**What it costs a push that passes.** 0.31 s in `scripts/agent-push.sh`: the block this changes took 0.17 s
before and 0.48 s after (median of five each on the Mac Studio on December 26, at a load of 15 to 17). That
is one `git merge-base`, two `git diff --name-only` and one start of the ownership check; the two
dependency probes ran before this change too. `.husky/pre-push` is not changed: the hook runs no new check
and no new test.

**What this does not do.** The local laws run is not started by the push helper or the hook; it is asked by
hand, and it is as heavy as the laws the two sides changed. "Current main" is the clone's `origin/main`:
fetch first when that matters.

**What keeps it working.** `tests/a-push-is-refused-before-the-wait.law.test.ts` drives the real helper on
real repositories, holds the helper's two path expressions equal to the hook's, and pins that an
ownership finding never stops a push.
`tests/the-laws-on-the-merge-are-asked-before-the-push.law.test.ts` compares the local answer with the
hosted `merge` and `run` on the same commits.
