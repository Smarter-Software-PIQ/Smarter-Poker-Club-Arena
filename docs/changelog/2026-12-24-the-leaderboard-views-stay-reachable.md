# The leaderboard views stay reachable

The live proof of the leaderboard got past the layout jump fixed in #14208 and found one more fault
behind it: on a wide screen, after opening Tournament Stats, Rankings could not be pressed.

## Cause and fix

The views, scope and period controls stand under the board. The list adds up the height of each
item's box, and every row's 8px bottom margin escaped that box, so a 50 row board was laid out up to
400px short and its last rows were drawn over the controls. A press on Rankings opened a player.
Items are now `flow-root`, which keeps the margin inside the measured box.

Reproduced before release at 375px and 1440px in `tests/e2e/css/leaderboardLoadingLayoutCases.ts`;
the cause is pinned in `tests/the-leaderboard-holds-still-while-it-loads.law.test.ts`.

## The release re-check

When a newer release is published mid-run, `scripts/ci/recheck-superseded-failures.mjs` re-runs the
failed tests as that release wrote them. It brought their specs but not the `src` they import, so
the leaderboard spec could not load and the crash was reported as "Reproduced". `src` now moves with
the specs, and a re-run that stops before any test ran says COULD NOT TELL. Both stay red.
