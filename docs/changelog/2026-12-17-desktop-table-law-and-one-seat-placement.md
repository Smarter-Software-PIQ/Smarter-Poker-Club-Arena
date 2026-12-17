# One seat placement for every table, and the desktop table law

Follow-up hardening for #13496 and #13498 (bets covering stacks and full-ring chairs pulled onto the felt on desktop, reported 2026-12-16 as "the layout glitch is back").

## Why It Came Back

Every rail rule written for the full ring (#10796, #11058, #11774, #11804) was scoped to phone and tablet widths. The desktop full ring never had one: its side chairs stood on the old 8% and 10.5% centres, which put the inboard half of a full-size plate in the betting lane, and its wager pass moved a bet away from a note marker or HUD box but never away from a stack. To a player the phone fixes looked like "fixed", so the desktop defect read as a regression.

## Why No Check Caught It

The browser fixture that measures the desktop table (`tests/e2e/support/portraitRailScene.tsx`) assembled its own `fitSeatToViewport` call and passed `desktopRail` itself. The live table (`TablePage.tsx`) had to remember to pass the same flag. Measured 2026-12-17 on main `6bdce6a5e`: removing the flag from the live table, and also removing the per-character rail pin in `opponentAvatarLayout.ts`, left every Cobalt desktop browser case green, because the fixture still placed its chairs correctly. Turning the flag off in the fixture made the same cases fail. The fixture was testing its own copy of the wiring.

Four places placed chairs, each with its own flag set: the live table, the shared hand replay and two browser fixtures.

## What Changed

- `fitTableSeats` in `tableGeometry.ts` is now the only way chairs are placed. Every flag is a required field, so a caller cannot leave one out without a type error. The live table, the replay and both fixtures call it; none calls `fitSeatToViewport` directly.
- The post-it fixture mounts the embedded table page (no desktop stage), so it states `desktopRail: false` explicitly; turning it on there drew a hybrid production never draws and WebKit's settle check timed out in CI. The desktop rail is measured on the desktop UI page by the Cobalt fixture.
- `tests/desktop-table-chairs-and-wagers.law.test.ts` (registered in `docs/laws.d/`):
  - each caller uses `fitTableSeats` only, and the live table passes its real desktop eligibility;
  - 600 seeded desktop rings (7 to 10 seats, canvases 380 to 720px, cash and tournament): every side chair's inner plate edge meets the painted rail, the columns mirror, and top chairs stand above the felt or at the stage top when the canvas has no room;
  - the same cases with the rail flag off fail, so the law has teeth;
  - 4,000 seeded wager scenes: `clearWagerPosition` never moves a wager onto a stack plate, and 2,000 more prove it always finds open felt beside a stack.

## Measured Limits

- The painted window is 13.3% from the left and 13.5% from the right, so the mirrored right column stands up to 0.2% of the canvas (about 1.5px) outboard of its rim. The law allows exactly that.
- On the shortest canvases a top chair's plate cannot fit above the felt window; it stands at the stage top rather than being clipped under the tab bar. Swept over canvases 380 to 720px wide, the plate reaches at most 9.2px past the felt window's top edge (380x513, seven seats).

## Browser Coverage Added

The Cobalt desktop fixture now also runs at 2560x1440, at a tall narrow 1100x1300 window, at seven and eight seats, and at a ceiling of every seat betting 215,220 behind 2,152,200 stacks, with and without all-in tags (215,220 was the largest live stack in production on 2026-12-17). All pass in Chromium and Firefox. Browser zoom at 125% and 150% on a 1920x1080 monitor (1536x864 and 1280x720 CSS viewports) passes in Chromium and is pinned too. The ceiling cases assert that no wager covers a stack plate by more than 2px and that every chair stays on the rail; their wager boxes may abut each other. Phones and the portrait tablet (375x667, 393x852 emulated and physical profile, 768x1024) now also assert that no wager covers a stack plate; their chairs stand in the outboard lanes by owner rule, so the desktop rail measure does not apply to them. These specs run in the required `CSS Beat E2E (multi-table + animations)` check.

## Measured, Not Changed

- On a desktop six-max table (1280x800) the side chairs keep their old centres and two side wagers rest outboard of the rail. No stack is covered. Extending the desktop rail to six seats moved the chairs but left one wager outboard and changes the approved six-max look, so it is left for a design pass with screenshots rather than changed blind. Heads-up, three-handed and watching-only desktop tables were not pinned: this fixture's other assertions assume a seated nine-seat hero.

- The desktop Firefox project fails its phone-width Cobalt rows on footer text containment on main as well as on this branch (measured 2026-12-17); that project is not in any CI job, and the failure is not table layout.

- A ten-seat desktop ring crowds its top three wagers and action captions together. Production has never created a ten-seat table (`public.tables` by `max_players`, read 2026-12-17: 2, 3, 6, 7, 8 and 9 only), so no ten-seat case is pinned.
- Desktop Safari (WebKit) at 1920x1080 reports the left side wager's element box overlapping the board's element box, while the painted amount ends before the first card. The CI job does not run a desktop WebKit project, and the box measurement would need to become a painted-area measurement before it could gate; WebKit was also too slow on a two-core runner to finish most cases inside the test's 60s budget.
