## Description

<!-- Brief description of what this PR does -->

Lane: <!-- one lane id from ops/ownership.json, e.g. club-arena-client, tournaments, alarms-and-watches. The Ownership map check warns when this PR touches another lane's paths or database functions, or a function another open PR also defines; a locked area (release controls) needs its own lane here. -->

## Type of Change

- [ ] Bug fix
- [ ] New feature
- [ ] Performance improvement
- [ ] CI/CD improvement
- [ ] Documentation update

## Checklist

- [ ] TypeScript compiles without errors (`npx tsc --noEmit`)
- [ ] Build succeeds (`npm run build`)
- [ ] Tested locally on smarter.poker
- [ ] No console errors introduced
- [ ] No new `alert()` calls (use toast system)
- [ ] Supabase queries use `.maybeSingle()` not `.single()`

If this PR changes an engine launch command, certificate, window or recovery procedure, update the [daily launch runbook](../PUBLISHING.md#backup-and-daily-engine-launch) and verify its affected instructions against the workflow.

## Security review:

<!-- REQUIRED when this pull request touches a path listed in .github/CODEOWNERS
(migrations, auth and sessions, money, workflows, headers, engine settlement,
lockfiles). The sensitive-paths-reviewed check fails without it. Name what you
checked: who can call the changed code, what it can move or expose, which
grants, policies or guards apply, and which test proves the refusal. Leave the
section out (or write "not applicable") only when no listed path is touched. -->

<!-- INDEPENDENT REVIEW (2026-12-11): for money, sign-in / sessions / second
factor, roles and permissions, .github/, the CI guardrails, and migrations whose
change touches those, the section above is not enough. A DIFFERENT agent session
(not the one in this PR's Claude-Session / Agent-Session commit trailers) reads
the diff and comments, on its own line:
  Independent security review: ACCEPT <current head SHA> - session <its session id>
Every push needs a fresh review of the new head; then re-run the job. Active
outage only: "Emergency security review override: <head SHA> - <what is down
and why it cannot wait>" passes and is recorded with who used it; the
independent review is still owed afterwards. Rules:
scripts/ci/independent-security-review.mjs. -->

## Screenshots

<!-- If UI changes, paste screenshots here -->

## Visual Release Gate

- [ ] Not a visual change
- [ ] Desktop and mobile renders were shown to the user and explicitly approved before auto-merge was enabled
