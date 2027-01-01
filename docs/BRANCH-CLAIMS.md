# Branch And Feature Claims

Claim a branch, and the feature you are building on it, before you start, so two agent sessions do not race on the same branch or build the same feature twice. This is the incident claim of CLAUDE.md 10.88 applied to branches: claim first, the answer names who holds it, a claim expires on its own, and a takeover keeps the previous claim on record.

## Commands

Run from your own worktree (any clone whose `origin` is the Club Arena repository):

```bash
export AGENT_CLAIM_HOLDER=<your session id>

node scripts/agents/claim-branch.mjs claim --branch claude/my-fix --feature "Lobby favorites survive reload" [--hours 4] [--pr 13610] [--note "..."]
node scripts/agents/claim-branch.mjs check --branch claude/my-fix      # exit 0 free or yours, 3 held by another session
node scripts/agents/claim-branch.mjs list                               # every live claim
node scripts/agents/claim-branch.mjs release --branch claude/my-fix
```

- `claim` on a free branch records it for 4 hours (`--hours`, at most 8). Calling it again as the holder renews it and keeps the original claim time; pass `--pr` once the pull request exists.
- `claim` is **refused (exit 3)** when another session holds a live claim on the same branch (`branch_claimed`) or on the same feature on another branch (`feature_claimed`, compared case and spacing blind). The message names the holder, the feature, the expiry and the PR. Do not start a second copy of the work: coordinate through that PR or `COORDINATION-INBOX.md`, or take other work.
- An expired claim can be taken over by anyone; the new claim carries the old one under `previous`.
- `release` is for the holder. Anyone may clear an expired claim.
- Exit codes: 0 done, 2 usage, 3 refused, 4 the store could not be read or kept moving.

## Taking Over A Pull Request Somebody Left

A pull request whose agent stopped (a usage limit, a lost session) is claimed by its own branch before anything is pushed to it, so two agents cannot both take it:

```bash
node scripts/agents/claim-branch.mjs claim --branch <its branch> --feature "PR <number>" --pr <number>
```

Refused means another agent has it. The hourly `PullRequestsLeftRed` alert lists the pull requests that are red or in conflict with nobody on them for two hours; one with a live claim, a push or a written comment in that time is not on it. (On 2026-12-30 #15200 and #15202 were claimed by comment only, which nothing can refuse.)

## Who Else Is In These Files

Two sessions rarely give one piece of work the same name. Before you start, name the files you expect to change:

```bash
node scripts/agents/who-else.mjs server/src/tournament/TournamentManagerBase.ts
```

It lists every other lane's branch, pushed in the last day, that holds unlanded changes to them. The pre-push hook asks the same question for the files you push.

**One answer blocks (2026-12-28).** The first push of a new branch is refused when another lane's branch, pushed in the last day, changes the same lines. Read its pull request. If it is the same work, drop yours and help there. If it is different work, add a commit message line `Coordinated-with: <their branch>` and push again. The same file on other lines never blocks, nor does a later push.

**Every branch counts (2026-12-31),** whatever its name begins with, except copies (`backup/`, `rescue/`, `wip/`, `probe/` and the like). A later push is answered on the pull request: one comment there names the other open pull requests that change the same lines (`scripts/ci/tell-same-lines.mjs`), and the same `Coordinated-with:` line ends it.

## Where Claims Live

The `agent-claims` branch on origin. It shares no history with main and holds only `README.md` and `claims/<branch, with / written as __>.json`. Each claim, renewal, takeover or release is one commit pushed without force, so two sessions racing for the same branch cannot both win: the slower push is not a fast-forward, is refused, and the script decides again against the winner's claim. The branch's history is the record of every claim; nothing is deleted from it.

Only `scripts/agents/claim-branch.mjs` writes this branch. Never merge it into anything, open a pull request from it, or force-push it.

## The Pre-Push Hook

`.husky/pre-push`:

- A push whose every ref is `refs/heads/agent-claims` and whose commits hold nothing but `README.md` and `claims/*.json` is a claim store write. It carries no code, so the code checks do not run for it. Any other push, including a store commit that carries any other file, goes through the full hook unchanged.
- For every branch pushed, the hook runs `claim-branch.mjs check --warn-only` and prints a warning when another session holds a live claim on that branch. It never blocks; an unreadable store prints a note and the push goes on. Set `AGENT_CLAIM_HOLDER` so your own claims are not reported.

## Code

- `scripts/agents/branch-claims-lib.mjs`: the decision rules (pure) and the store (git plumbing; no checkout is touched).
- `scripts/agents/claim-branch.mjs`: the command line.
- `tests/branch-claims.test.ts`: the rules, a real race between two clones on a disposable remote, the command line, and the hook's store-push rule.
