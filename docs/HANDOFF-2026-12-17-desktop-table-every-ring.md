# Handoff: Desktop Table Layout, Every Ring (2026-12-17)

Branch: `claude/desktop-table-every-ring`. Lane: `club-arena-client`.

## Done In This Branch

- Heads-up and three-handed desktop villain chair no longer slides sideways. Root cause, fix and hardening are in `docs/changelog/2026-12-17-every-desktop-ring-holds-its-stations.md`.
- Files: `src/components/table/opponentAvatarLayout.ts`, `tests/every-desktop-ring-holds-its-stations.law.test.ts`, `docs/laws.d/every-desktop-ring-holds-its-stations.md`, `tests/e2e/table-proportions.spec.ts` (shared spec: Cobalt matrix gained 2, 3 and 6 seat desktop cases and a station check).
- Checks run locally: law and layout unit set (vitest) all pass, `tsc --noEmit` clean, eslint clean on changed files (one older unused-variable warning in the spec), all 30 Cobalt cases pass in Chromium.
- Four and five seat action captions no longer cover the board cards (`src/components/table/SeatSlot.css`).
- Renders checked for the PR's visual gate: `/mnt/project-files/club-arena/renders/2026-12-17-desktop-every-ring/` (2, 3, 4, 5, 6 and 9 seat desktop, two phones).

## What The Next Session Must Do

1. The session that wrote this could push to the repository but had no GitHub API access (the repository moved to `Smarter-Software-PIQ/Smarter-Poker-Club-Arena`). Attach that repository, find the pull request that `agent-open-pr.yml` opened for this branch (or open one with `Lane: club-arena-client` in the body), wait for required checks, merge, confirm `publish-club-arena.yml` succeeds, and confirm the merge SHA at https://ca-static.smarter.poker/build-info.json and https://smarter.poker/hub/club-arena/build-info.json.
2. Delete the leftover remote branch `claude/probe-push-access-thread` (it points at main with no commits ahead; it was a push-access probe).
3. Load a live heads-up desktop table after publish and confirm the villain sits at the top centre.

## Still Open (Measured, Needs Design)

- Six-max desktop side wagers rest outboard of the rail (1280x800, 1920x1080). The felt gap between dealer button and board is 36px against a 34px wager plus margins, so no felt spot exists. Options: smaller desktop wager pill, smaller board on six-max desktop, or moving the dealer button reservation.
- Ten seats: top three wagers overlap each other. Production has never dealt a ten-seat table and creation offers at most nine seats.
- There is no live production desktop layout check after each publish. Phones have one: `certifyMobileLiveTableLayout` in `tests/e2e/production-live-table-realtime.spec.ts`, run by the `webkit-live-table-realtime` project (iPhone 13 profile) inside `post-deploy-e2e.yml`. A desktop version needs a desktop project (not the iPhone profile, which never draws the desktop UI), a signed-in run (SP_EMAIL and SP_PASS) and a step in `post-deploy-e2e.yml`. The session that wrote this handoff could not reach smarter.poker or ca-static.smarter.poker from its network and had no sign-in, so it could not run such a check even once, and that workflow belongs to the production-suite lane. The Cobalt assertions in `tests/e2e/table-proportions.spec.ts` (chairs on their stations, wagers off stacks, captions off the board) are the measures to reuse at 1280x800 and 1920x1080 on one live six-seat and one live nine-seat table.
- Not yet measured on desktop: multi-table tiles, watching-only view, Firefox at browser zoom, desktop Safari (WebKit, non-gating).

## Local Test Commands

- `npx vitest run tests/every-desktop-ring-holds-its-stations.law.test.ts tests/desktop-table-chairs-and-wagers.law.test.ts tests/unit/opponentAvatarLayout.test.ts`
- `BASE_URL=https://fixture.invalid/ npx playwright test tests/e2e/table-proportions.spec.ts --project=chromium -g "Cobalt collapse"`
