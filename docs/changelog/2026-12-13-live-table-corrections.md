# 2026-12-13 Live table corrections (six items from Dan)

Client only. No engine change and no migration.

## 1. A player who just sat down was told they were sitting out

Dan: "WHEN YOU SIT DOWN TO A GAME, IT SHOULD NEVER EVER EVER MAKE YOU CLICK, 'IM BACK' OR MAKE YOUR
STATUS 'SITTING OUT' WHEN YOU FIRST JOIN A GAME."

Cause, read from the engine: `ServerTableEngine.includeOccupiedSeats` publishes every seated player
who holds no cards with `is_sitting_out: true`. The client mapped that flag to the seat status
`sitting_out`, and the footer read the status as "You Are Sitting Out / I'm Back" with the
five-minute countdown. A player who bought in during a hand has no cards until the next deal. The
earlier exceptions (waiting for the button, waiting for the big blind, a fifteen-second timer) did
not cover a player released to post on the next deal, or any hand longer than fifteen seconds.
Production agreed it was never a real sit-out: of 446 live seats joined in the previous six hours,
none had `table_seats.is_sitting_out`.

Fix: `src/lib/heroSitOutTruth.ts`. The hero is sitting out only when the seat row says so or the
engine's own sit-out record (`disconnect_states[userId].state === 'SAT_OUT'`, already on every
snapshot) says so. A seat that is only waiting for its first deal reads "Joining" and the footer
says "Seat Reserved, You'll Be Dealt In Next Hand". Pinned by `tests/unit/heroSitOutTruth.test.ts`.

Follow-up the same day: other players' seats use the same truth. A funded cash seat the roster
marks not dealt in, which the engine's sit-out record does not list as sat out, reads "Joining" to
the whole table instead of "Sitting Out" (`seatIsWaitingForFirstDeal`). A bust (empty stack) and a
snapshot with no sit-out records keep the old badge. The engine still sends the roster flag; no
engine change was needed.

## 2, 5, 6. The pre-action buttons

Fold is red, Check and Call are green, Call Any is blue (replaces "red is reserved for All In";
the live Fold button on the hero's turn is red too, so the button does not change colour when the
turn arrives). The circle above each word is removed and the word is centred. A queued choice
lights its button and dims the others; the white box is gone. "Check/Fold" is one step smaller and
never wraps.

## 3. Names and chip totals

Phone seat plates: names 14 to 17px (were 12 to 14), chip totals 16 to 19px (were 14 to 16). A
seven to ten handed phone table keeps 14px and 16px (was 11px and 13px). The plates are the height they were:
each line keeps the exact height the old size had at 1.3, so the larger type is paid for out of the leading, because the pod's height
is what bets, tabled hands and the felt's printing are placed around. Each plate reserves one full
name line, so a name drawn smaller to fit no longer makes its plate shorter than its neighbours.

## 4. Tag last hand

The tile stands above the previous-hand tile (`.hud-bl-stack`) and is painted on that tile's own
frame: `public/assets/club-buttons/tag-hand-{black,blue}-v1.webp`, plus a saved state with a lit
star. Same size rule as the previous-hand art (`TableToolIconSizing.css`).

Pinned by `tests/unit/liveTableCorrections20261213.test.tsx` and
`tests/components/SeatPlateWheelReadability.test.tsx`.
