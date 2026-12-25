# A Moved Stay Is Never Dealt Again

Follow-up to `2026-12-25-a-cashed-out-stay-is-never-dealt-again.md` (#14378). No incident has been traced to this path. It was found by asking which other doors end a stay while its table keeps playing.

## The same refusal, three times

| Date         | Table                 | Why the dealt chair was gone                             | Fixed by       |
| ------------ | --------------------- | -------------------------------------------------------- | -------------- |
| Dec 15 (two) | f80ea913 and 1b4a33bc | The reply to a cash-out was lost, and the seat was dealt | #13431, #13441 |
| Dec 25 UTC   | 3517278a              | A roster read before a cash-out was adopted after it     | #14378         |

Both fixes covered cash-outs only. A seat move (must-move, balance, break, swap) also ends a stay while the table plays on. 569 of them landed in the four days to December 25.

## What was open

1. When both attempts at a move lost their reply, the engine threw and kept the player seated. Announced balancing, break and swap moves are not sent again before the deal, so the player could be dealt while the first request was still committing.
2. A landed move was not recorded as a finished stay, so an older roster could bring the chair back.

## What changed

- `endedOccupancies.ts` holds the finished stays. The cash-out door and the seat-move door both write to it, and the deal asks it.
- `executePendingSeatMoves` reports a move whose outcome could not be read. The engine quarantines that stay the way it does for a cash-out. An answer for the same move ends the quarantine; otherwise it lasts the existing 35 seconds.

This adds no database read and no wait to the deal. Horses and people take the same path.
