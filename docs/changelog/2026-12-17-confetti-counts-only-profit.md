# 2026-12-17: The 25 BB confetti shower counts profit, not the hero's own chips

Dan, verbatim, correcting #13643: "NO, 50 BB POT 25 BB ARE YOURS, ONLY WHEN THE USER WINS 25 OR MORE BB (NOT INCLUDING THERE OWN CHIPS) SHOULD THEY GET THE CONFETTI CELEBRATION".

## Cause

#13643 measured the hero's award for the hand, which includes the hero's own chips coming back. The `pot_win` event never told the client how much of the pot was the winner's own: the engine knew it (`currentHandContributions`, `totalInvested` net of a returned uncalled bet, captured at WINNERS) and did not send it.

## Change

- Engine: `potWinFrame` sends `invested` on every winner entry (the main engine from `currentHandContributions`, copied before the settle hold; Lightning from its controller state). Additive field.
- Client: `heroHandProfit()` in `src/components/table/confettiThreshold.ts` subtracts it from the hero's award for the whole hand; the shower plays when that profit is 25 BB or more, once per hand. An engine that predates the field falls back to the hero's `totalInvested` from the latest snapshot of the same hand. If neither is known there is no shower.
- Win sound, seat particles and the 50 BB shake are unchanged.

## Pins

- `tests/hero-only-showdown-celebration.law.test.ts`: Dan's example (50 BB pot, 25 BB of the hero's inside: fires; 26 BB inside: does not), the pot the hero never paid into, a chop of the hero's own chips, tournament levels, side pots summed, the snapshot fallback, unknown investment, once per hand.
- `server/src/engine/presentation/potWinCarriesEachWinnersInvestment.test.ts`: the engine sends `invested` per winner.
- `tests/e2e/support/heroCelebrationProof.ts`: the live proof plays the 26 BB and 25 BB cases.

## Delivery

The client ships with the normal publisher. The engine field arrives at the next certified cutover; until then the client uses the snapshot fallback.

## Hardening (2026-12-22)

Verified live after the Dec 18 outage: engine ddb6a695 (contains the field) is serving, and the published client's hero-celebration proof passes on production (24 BB of profit: no shower; exactly 25 BB: shower).

Why it broke: the first fix (#13643) read "wins" as the whole award because the engine never told the client which part of the pot was the winner's own chips, and the only engine pin (`potWinCarriesEachWinnersInvestment.test.ts`) fed the frame builder a hand-made contribution map. Nothing tied the wire to the money of a real hand, so the engine could drop the field, send it before the uncalled bet is returned, or split a winner across entries without any test noticing.

New pin: `server/src/engine/presentation/potWinProfitIsTheWinnersStackGain.law.test.ts` plays real hands through HandController and the engine's WINNERS handler (an uncalled bet returned to the winner; a three-way all-in with a side pot) and requires `amount - invested` on the wire to equal each winner's actual stack gain. Red when the field is removed, green on main.
