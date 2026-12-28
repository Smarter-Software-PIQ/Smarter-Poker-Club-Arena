# A player who moves all in every hand can be priced on his own all-in rate (default OFF, not graded) (2026-12-27)

PLO lead-28 worker maniacjam28, on the owner's complaint of Dec 27. The option ships dark: no Horse decision changes until the lane lead switches it.

## What was found

In a heads-up Sit & Go a person moved all in on every button and over every raise; the Horse raised small and folded five times. Replayed with the live switches: the layer the owner ordered on Oct 22 was withheld on every hand by a 15-hand sample gate, and where it did price a call, the all-in call price (which reads nothing about the player) folded it again. Nothing counted how often that player moves all in. The seven big-blind folds were right on the cards.

## What changed

- A shared, game-neutral record of each opponent's preflop all-ins and raises over his chances (`server/src/engine/HorseOpponentJamRate.ts`), kept in the deciding Horse's own memory from public actions, for every game. It changes no decision by itself.
- New option `holdemTournamentAFrequentJammerIsPricedOnHisOwnJamRate`, default OFF: in no-limit hold'em tournaments, against one opponent at 25 big blinds or less, his rate (shrunk to the engine's own width, read from the first counted raise, no hand floor) prices the fold facing his all-in and removes a small raise the Horse would fold to his re-jam where that raise loses even at its best case.
- On the complaint's 20 hands with the option on: 1 of the 14 complained decisions changes (the fold of A3o to his re-jam becomes the call). The rest are folds that are right on the cards or decisions where two to three raises were all the Horse had seen.

## What is next

The lane lead decides the switch. The same record is wired into Omaha by workers plocommit28 and huplo28. A grade on fresh hands with its own bars is not booked yet.
