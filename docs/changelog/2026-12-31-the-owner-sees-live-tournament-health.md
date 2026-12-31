# The Owner Sees Live Tournament Health

On December 30 the Nightly 35K was rebuilt in a loop for 40 minutes (`2026-12-30-nightly-35k-restart-loop.md`) and the owner heard about it from a player.

`/hub/club-arena/tournament-health` is one screen for that. It lists every tournament running in the clubs the signed-in account owns or administers, frozen events first, each with: tables dealing in the last 90 seconds of tables open, the last hand, players left, the level and when it began, time since the last recorded knockout, busted players not yet ranked, and a verdict in words. A frozen event prints in red and is announced to a screen reader. Times are Chicago time.

It reads `fn_ca_tournament_live_health` once per refresh, every 15 seconds, never two reads at once and none while the tab is hidden. The database decides who sees a row, so an account that runs no club reads an empty list. When a refresh fails the last reading stays on screen and is marked old. The page is built from the #SmarterDesign kit (`ArenaWorkspaceHeader`, `ArenaReadings`, `ArenaState`) and is listed under Platform Operations in the menu.

The function is in its own pull request (#15354). Until that migration is installed the page shows "Could Not Read Tournament Health" with Try Again.

Tests: `tests/unit/tournamentHealthPage.test.tsx`.
