# A cash big blind is paid once per orbit (2026-12-26)

## The report

PLO Strategy lane, COORDINATION-INBOX 2026-12-22T16:15Z: "Cash blinds not paid
once per orbit: 102 of 4,077 neighbouring hand pairs. A join makes the previous
big blind pay again (17; in 10 the entrant was dealt in as small blind without
waiting or posting); a blind seat leaving lets a seated player skip the big
blind (85)." Examples 585078da -> 5ce9be7c and d1e7fe3a -> 8aa5eb85.

## It still happened after every December fix

Re-measured read-only on production `hand_history`, cash tables (not
tournaments, not bomb pots, three or more dealt), neighbouring hands of one
table less than three minutes apart, 2026-12-27 01:00-03:00 UTC, engine build
`421d11ba` (all on that build):

| pair kind             | pairs | same big blind twice | arrival posts SB, no entry post | a player in both hands stepped over by the big blind |
| --------------------- | ----: | -------------------: | ------------------------------: | ---------------------------------------------------: |
| roster unchanged      | 1,659 |                    0 |                               0 |                                                    0 |
| one player arrived    |   108 |                    3 |                               2 |                                                    0 |
| one player left       |    82 |                    0 |                               0 |                                                   24 |
| one left, one arrived |    16 |                    0 |                               0 |                                                    4 |

Lightning pools (whole roster changes every hand) fall in an "other" bucket and
are dealt by `LightningHandHost`, not by this rotation; they are not counted.

## Why it broke

`ServerTableEngineDealing.dealHand` walked the cash BUTTON one occupied
(button-eligible) seat clockwise from `lastButtonSeat` and derived the blinds
from it: small blind = next seat after the button, big blind = next after that
(`predictButtonSeat` / `predictBlindSeats` in `ServerTableEngineBase.ts`, the
moving button). That walk is right only while the roster stands still around
the blinds:

- **A blind seat empties.** Hand 9d033ca8: button 6, small blind 7, big blind 8.
  Seat 7 left. The walk put the button on 8 (the seat that had just posted the
  big blind), the small blind on 9 and the big blind on 1. Seat 9 was due the
  big blind, posted the small blind instead, then took the button: no big blind
  that orbit. Same shape when the big blind's seat (ab605925 -> 13d6e9b5) or the
  small blind's seat empties.
- **A player is dealt in between the blinds.** Hand 81754ae6: button 8, small
  blind 9, big blind 2, seat 1 out of the hand. Seat 1 was dealt back in. The
  walk put the button on 9 and the small blind on seat 1, so seat 2 posted the
  big blind twice running. Same shape for 585078da -> 5ce9be7c (seat 6 dealt in
  between small blind 5 and big blind 1).

The tournament side had already been fixed for exactly these shapes on
2026-09-25 (`deadButton.ts`, TDA Rule 30), but the cash table was left on the
walk on the reasoning that its published rule was the moving button. That
reasoning was a code comment, not an owner ruling, and the walk cannot keep the
orbit honest under any roster change.

## The fix (the line that chose the seats)

`cashBlindPositions` (`server/src/engine/deadButton.ts`), wired through
`cashBlindSeats` / `anchoredBlindSeats` in `ServerTableEngineBase.ts` and used
by the deal and every predictor (`predictBlindSeats`, `predictButtonSeat`,
`getBBSeatIndex`, the horse cash-out timing in settlement):

1. The BIG BLIND is the first occupied seat after the seat that posted it last
   hand. Nobody can post it twice running and nobody can be stepped over.
2. The SMALL BLIND is the occupied seat just before the big blind.
3. The BUTTON is the button-eligible seat just before the small blind (a player
   not yet dealt here never gets it, Dan 2026-08-25).

Both blinds and the button are always live seats, so a cash table never has a
dead small blind or a dead button: every Horse reading of position (first dealt
seat after the button posts the small blind) stays true, and the hand is told
its seats through `HandConfig.blindSeats` so the controller cannot walk to a
different seat. Heads-up keeps `headsUpButtonSeat`; a table's first hand (no
previous big blind) keeps the old first-button choice.

The price of never leaving a blind dead: when the big blind's own seat empties,
the seat that posted the small blind posts it once more (half a big blind), and
when the small blind's seat empties the button stays one hand. No big blind is
ever paid twice or skipped. The rules modal now says this.

The entry gate (`postBBToEnter`) also holds a post from a seat between the
button and the small blind, which the anchor can leave open; that player waits
until the big blind reaches them, exactly like the existing button and small
blind holds. Horses and people pass through identical code; nothing reads
`is_horse`.

Not changed: blind amounts, rake, dead-blind and entry-post billing, the
tournament dead button, Lightning.

## Pinned

`server/src/engine/aCashBigBlindIsPaidOncePerOrbit.law.test.ts` (registered in
`docs/laws.d/`): the four production pairs above dealt through the real
`dealHand` and `HandController`, the release and entry gate, horse/person
identity, and a 400-hand seeded random walk of arrivals and departures asserting
the orbit law on every neighbouring pair. Seven of its cases fail on the old
rotation. `DeadButtonEveryTableSize.test.ts`, `EntryPostingAndButton.test.ts`,
`EntryHoldOccupancy.test.ts` and `TournamentArrivalPosting.law.test.ts` were
updated in the same commit where they pinned the walked cash button.

## Not settled

A blind posted out of turn moved chips into a pot the table then played; it is
not a debt with a defined creditor (who would have won that pot differently is
unknowable), so there is no clear path under 10.9 and nothing is paid back.

## Still open (seen while measuring)

A seat that misses its big blind while not dealt in for a reason other than
sitting out (for example busted and rebought) is dealt back in without owing a
missed blind; `returningFromSitout` only covers a sit-out. With the anchor that
seat can no longer push its blind onto a neighbour, but it can still miss its
own.
