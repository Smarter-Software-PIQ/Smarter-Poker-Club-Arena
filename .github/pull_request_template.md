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

## Screenshots

<!-- If UI changes, paste screenshots here -->

## Visual Release Gate

- [ ] Not a visual change
- [ ] Desktop and mobile renders were shown to the user and explicitly approved before auto-merge was enabled
