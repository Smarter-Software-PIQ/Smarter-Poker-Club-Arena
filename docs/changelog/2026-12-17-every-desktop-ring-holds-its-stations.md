# Every Desktop Ring Holds Its Stations

Fix for the heads-up desktop table whose top (villain) chair was carried across the window, and the hardening that keeps every desktop seat count on its own stations.

## What Players Saw

On a desktop heads-up table the villain's chair did not sit at the top of the table. It was drawn far to the side, measured at 806px from its station at 1280x800 and 796px at 1440x900 (`--sp-opponent-x`), and three-handed tables showed the same slide.

## Why It Broke

`opponentAvatarLayout.ts` runs a per-character spacing search that was written for phones: it tries positions around each chair until the chair's whole box fits inside the page and clears its neighbours. On the staged desktop table the page box starts under the 78px tab bar, and a short ring's top chair is drawn tall enough that its crown starts above that line. No position at the chair's own station could ever pass the bounds test, so the search kept widening and settled on the first sideways spot that did pass, hundreds of pixels away.

The desktop full ring (7 to 10 seats) already skipped the search: an earlier fix pinned those chairs with `fixedDesktopRail`, but it was gated on `seats >= 7`. Six-max is placed by `useProtectedCardLayout.ts` (Dan 2026-10-26: the top villain rises to the tab bar with only the crown clipped). Rings of 2 to 5 seats had no owner on desktop, so they fell through to the phone search.

## Why No Check Caught It

Every desktop browser case in `tests/e2e/table-proportions.spec.ts` drew 7, 8 or 9 seats. No desktop test ever drew a heads-up, three, four or five seat ring, and the rail check in that spec only knew the full-ring shape.

## What Changed

- `fixedDesktopRail` now covers every upright desktop ring, with no seat-count gate. The spacing search never runs on desktop, and no desktop chair is moved sideways (`--sp-opponent-x` is always `0px` there).
- One narrow vertical step remains, owned by `desktopCrownDrop`: on rings of 2 to 5 seats a top chair whose crown would start above the stage (the page top or the multi-table tab bar, whichever is lower) steps straight down by exactly the missing pixels. The crown is measured from the declared `--sp-art-rise`, not from animation or painted pixels, so it cannot ratchet. Six-max and the full rings are left to their existing owners, so each chair has one owner.
- A wager-driven owner shift that was briefly widened to desktop during this work was reverted, because it moved a nine-seat top chair 3px at 1170x1050 and covered a plate.

## Four And Five Seat Action Captions

On a four or five seat desktop ring the side chairs stand level with the board. The rule that makes a side chair's action caption grow outboard was scoped to 7 to 10 seats, so on these rings a CALL caption centred on the chair spread about 15px over the first and last board cards at 1280x800 (already true before the chair fix). Rings of 2 to 5 seats now grow the caption outboard from the chair's centre, into the dark beside the rail. Full rings and phones are unchanged.

## A Nine-Seat Scene That Never Settled (WebKit CI)

The first version of the rail reported every reset of `--sp-opponent-y` as a layout change. On a nine-seat desktop table the wager allocator may shift a chair's owner a few pixels to find felt for an all-in wager (`tryShiftOwnerForWager`); the rail resets that shift on its next pass, as it always has. Reporting the reset as a change asked for another allocation pass, which shifted the chair again, so the all-in post-it scenes in WebKit never stopped moving within their 8 second budget (CSS Beat shard 9 of 10 on PR #13588). Chromium found a felt spot without the owner shift, so it never looped. The rail now reports a change only when its own crown drop changes, which happens once per ring; for six to ten seats the drop is always zero, so those rings behave exactly as they did on main.

## Hardening

- `tests/every-desktop-ring-holds-its-stations.law.test.ts` (registered in `docs/laws.d/`) pins the source: the desktop rail has no seat gate, the desktop branch sets x to `0px` and only calls `desktopCrownDrop`, the crown drop reads `--sp-art-rise` and is limited to 2 to 5 seats, and the browser matrix carries the short rings.
- The Cobalt desktop browser matrix now draws heads-up at 1024x768, 1280x800, 1440x900 and 1920x1080, three seats at 1280x800, four seats at 1280x800 and 1920x1080, five seats at 1024x768, 1280x800 and 1920x1080, and six-max at 1280x800 and 1920x1080. A new station check fails any chair whose plate centre leaves its own wrapper by more than a fifth of the plate width. Full-ring rail rules apply only to 7 or more seats, and the painted crown check skips six-max because its crown clip is approved.
- With the old `opponentAvatarLayout.ts` restored, the heads-up and three seat cases fail with detached chairs, so the check has teeth. With the fix, all 30 Cobalt cases pass in Chromium. The law test also pins the short-ring caption rule, and fails if it is removed.

## Measured, Not Changed

- Six-max side wagers still rest outboard of the rail at 1280x800 and 1920x1080. No stack is covered. The felt between the dealer button and the board is 36px tall against a 34px wager plus margins, so the wager allocator has no joint spot on the felt and falls back to the outboard candidate. A fix needs a design change to the board or wager size.
- Ten seats: drawn in the fixture on 2026-12-17, the three top chairs' wagers overlap each other and their action captions touch. Production has never dealt a ten-seat table (tournaments and club tables read 2026-12-17: 2, 3, 6, 7, 8 and 9 seats only; table creation offers at most 9), so no ten-seat case is pinned.
