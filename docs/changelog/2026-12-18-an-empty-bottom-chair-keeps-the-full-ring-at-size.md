# An empty bottom chair keeps the full ring at its approved size

2026-12-18. Found from Post-Deploy E2E run 50219165871 (December 17, 10:06 PM Central), where the phone portrait check failed at 320 and 375px and passed at 393 and 430px in the same run, on the same build.

## What was wrong

On a watched nine-seat cash table on a phone, every opponent portrait was drawn at 63% of its approved size whenever the bottom chair was open: 88.4 layout px against the 140px floor (`PHONE_AVATAR_MIN_HEIGHT_PX.nineSeatOpponent`). When somebody sat in that chair every portrait met its floor. So the check passed or failed on who happened to be sitting at the table it opened, at any width.

| Run         | Width                   | Bottom chair | Painted        |
| ----------- | ----------------------- | ------------ | -------------- |
| 50219165871 | 320, 375                | open         | 88.4 to 113.5  |
| 50219165871 | 393, 430                | taken        | 139.5 to 182.1 |
| 50188670004 | 320, 375, 393, 430, 390 | open         | 88.4 to 89.3   |

Side chairs on a dense phone ring declare a compact slot of at most 52px (`SeatSlot.css`). `opponentAvatarLayout.ts` enlarges their portraits to match the bottom chair, whose slot is 0.158 of the felt (about 83px). With the bottom chair open it has to take that reference from the felt itself. #11077 added that on November 16 for tournaments only, so a cash table matched the ring to a side chair's own 52px slot, which is no enlargement at all. 52 x 1.7 = 88.4.

It was not a layout race, a late image, or a deploy landing mid-run: the size was stable for the check's whole 15 seconds, every image was decoded, and the build did not change.

## What changed

The felt reference applies to every nine-seat phone table with an open bottom chair, cash and tournament. No size, floor, timeout or retry changed.

## Guards

- `tests/mobile-avatars-never-ratchet-smaller.law.test.ts`: an open bottom chair gives the ring the same scale as a taken one, cash and tournament. The cash case fails on the old code.
- `tests/e2e/table-proportions.spec.ts`: two new cases draw a watched nine-seat cash table with the bottom chair open, on a tall and a short phone, against the same absolute floor production is held to. On the old code they fail with the production number, 88.4.
