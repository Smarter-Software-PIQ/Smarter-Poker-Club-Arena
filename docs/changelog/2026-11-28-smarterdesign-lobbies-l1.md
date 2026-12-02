# 2026-11-28 — #SmarterDesign Batch L1 (TournamentLobbyPage and ClubHomePage Boundary/Opening Surfaces)

## Summary

Converted `TournamentLobbyPage` (with opt-in `arena` mode on `TournamentLobbyCard`) and all six `SpadeConsole` boundary/opening sections plus standalone error states of `ClubHomePage` (`ArenaAccessBoundary`, `ClubWelcomePackage`, `ClubLaunchProgress`, and `ClubHomePage` `notAMember`/`!club` screens) onto the `#SmarterDesign` arena workspace language (`ArenaWorkspace.css` + `ArenaOps.css`).

- **TournamentLobbyPage** (`/tournaments`, `/clubs/:clubId/tournaments`): replaced `CasinoSurfaceHeader` and `SpadeConsole` sections with `arena-workspace`, `ArenaWorkspaceHeader`, `arena-ops-readings` live summary (`Upcoming`, `Live Now`), `arena-switch` state/format filter rails, dark search well, and `arena` `ClubPageSection` cases on the board, empty, error, and card views.
- **ClubHomePage** (`/clubs/:clubId`): kept the locked Club Lobby machine (`ClubIdentityCard`, `lobby-bbj`, `ClubLobbyCommandTop`, `LobbyTable`, `ArenaGameCard`) and the `WelcomePackageResetDialog` modal popup completely intact, while converting `ArenaAccessBoundary` (4 states), `ClubWelcomePackage` (page section), `ClubLaunchProgress` (opening checklist), and `ClubHomePage`'s `notAMember`/`!club` error states onto `arena-workspace` + `ArenaWorkspaceHeader` + `arena-case` + `arena-switch`.
- **MarketplacePage / MarketplaceRoute**: audited and deliberately left untouched (`MarketplacePage` is pinned on `#ClubArenaConsole` §0.1 by `tests/marketplace-console-visual-contract.test.ts`; `MarketplaceRoute` is a pure World Hub redirect wrapper).
