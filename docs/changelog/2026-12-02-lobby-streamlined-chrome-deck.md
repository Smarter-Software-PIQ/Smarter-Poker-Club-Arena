# Lobby selector deck: Streamlined Chrome (owner design, December 2, 2026)

Dan disliked the layout and look of the lobby's selector buttons on both the
cash and tournament boards, chose the "Streamlined Chrome" design and asked for
it cloned. Not published until he approves the rendered result.

## What changed

- Cash Games / Tournaments is one connected chrome selector; the open family is
  the lit blue half. The "Find Your Game" title stays in the DOM for assistive
  technology and the sticky rail's Browse target, and is no longer drawn.
- Game types are a tab strip in title case: All Games, NLH, PLO, Limit and
  MTTs, Spins, Sit & Go, Satellites.
- One row of three keys: the status dropdown (All Tables or All Statuses, which
  holds the existing status choices plus Include Limit and Show Empty Tables),
  Favorites, and Filters (Sort on All Games, as before).
- A title line under the deck with a Sort dropdown that writes the same saved
  order the Filters sheet does.
- Favorites is offered on All Games too, and applies there.
- On a phone the column heading strip is kept for assistive technology only;
  the Sort key is the board's order control.

## Files

- `src/components/lobby/LobbyMenu.tsx`, `src/components/lobby/LobbyStreamlinedControls.css` (new)
- `src/pages/ClubHomePage.tsx`
- Tests updated in the same commit: `tests/unit/clubHomeTaglineAndWizardClose.phase2.test.tsx`,
  `tests/unit/clubHomeLightningJoinRoute.test.tsx`, `tests/club-lobby-premium-machine.test.ts`

## Still to do before publishing

The browser specs under `tests/e2e/` that click tabs by their old names
("ALL", "MTT'S", "SIT N GO'S") or read the old status chips directly must move
to the new names and open the status key first.
