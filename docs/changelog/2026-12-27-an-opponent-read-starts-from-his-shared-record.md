# One opponent read that starts from the player's shared record (the arithmetic only; no decision changes) (2026-12-27)

PLO lead-28, shared memory swarm, worker shm-read. Owner order of Dec 27: the shared memory must work for every Horse from hand 1.

## What was found

Every game already reads a short shared memory of a player (about 44 hands of weight) for eight style frequencies. What is missing: the frequencies no memory holds (all-ins by depth, calls of an all-in, limps, calls of a raise, bet sizes), and reads that wait behind a hand floor a short match never reaches, while the platform's whole record of the player sits in the engine unasked. Measured on 65,988 hands of Nov 14 to Dec 13 (149 people): a three-level estimate (people's rate, then his whole record, then this session) predicts a player's next action better than people's rate alone on 17 of 18 frequencies, and better than a read that waits behind a 15-hand floor. Against the short shared memory it adds little, and it is worse for lead bets, 4-bets and short-stack all-ins on a thin record; those uses are not to be built on it.

## What changed

- New pure file `server/src/engine/HorseOpponentSharedRead.ts`: `sharedRateRead` and `sharedPriorOf` (people's rate, then the player's shared record as a prior capped so today's play is followed, then this session; no hand floor), `sharedLevelFromRecord` (the level from the one opponent record's own read, with the people's rate and strength of the same declaration), `sharedLevelFromCounts`, `recordPeoplePrior`, `sharedRateBeyond`.
- Law `server/src/engine/anOpponentReadStartsFromHisSharedRecord.law.test.ts`.

## What it does not do

Nothing calls the file yet: no decision, no option, no switch, no stored row changes. Each use will be its own option, default off, with its own declared test.
