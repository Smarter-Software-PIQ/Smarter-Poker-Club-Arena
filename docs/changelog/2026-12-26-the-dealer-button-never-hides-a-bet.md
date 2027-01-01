# The dealer button never hides a bet

Follow-up to #14560 (ChrisMorgan21, Nightly 35K). That report called the leftover "a dealer's bet can still touch
his own dealer button". Measured in the real app it was worse: the D is drawn over the chips, so it covered the
figure. On a 1440x900 nine-seat table 17 of 30 dealer states did it; two all-in rows there, and three states on a
six-seat laptop, also ended nearer another player.

## Why

1. **The button and the bet never knew about each other.** The button's rest point is ring geometry. The desktop bet
   pass (`wagerClearance.ts`) listed the button among the things a bet may stand under, and a bet at rest was never
   moved for it. Nothing moved the button for a bet either.
2. **An ALL IN row was judged by its middle.** The puck and the amount are one row; its middle could be its player's
   while the amount ended beside the player opposite.
3. **On a phone a landed stack keeps its spot while its figure grows.** "25" became "1,000" over its own player's
   stack, or nearer the next player. On the shortest felt the solver also left a puck on its own chips.

The checks missed it because no test put the player who bets on the button.

## What changed

- `dealerButtonClearance.ts` (new): the bet keeps its place; the button takes the nearest clear spot that reads as its
  own player's. It reserves the room for a small and a large bet before either lands, so it does not hop mid-hand.
  Live tables and replays both use it. It replaces the hook's narrower HUD-box slide, and `slideClearOfNoteMarker`,
  which nothing else used, is gone.
- `wagerClearance.ts`, `clearWagerPosition`: every piece of a row must read as its owner's. When the row does not fit
  in front of him whole, the stack takes the spot and the puck stands beside it.
- `useProtectedCardLayout.ts` `settleWagers`: the last step on a phone. A bet that is still on a stack, the board or
  another bet, or reads as someone else's, steps to the nearest clear spot. A bet that is already right does not move.

## Proof

`tests/live-turn/phone-table-layout.pw.ts`, the built app: every seat on the button bets, raises all in and open shoves,
at nine sizes (five phones, two tablets, a laptop, a desktop), and off the phone the button may not move when the bet
lands. 9 of 9 pass; the previous build fails the three sizes it was tried on. The blinds-then-all-in case now runs at
the same nine sizes. Law: `tests/the-dealer-button-never-hides-a-bet.law.test.ts`.
