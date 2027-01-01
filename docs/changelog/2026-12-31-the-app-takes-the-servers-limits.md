# The App Takes The Server's Limits

Earn Diamonds loaded for nobody because the page refused a daily limit above 150 while the server's limits are 300 and 600 (#15585). Every other place in `src/` where an answer is accepted or refused by a number or a list typed into the app was looked for and compared with production.

## Wrong Today

- **Plinko replays.** Since November 10 a Plinko game won on the wheel drops its balls after its entry is written, and the two replay readers went on reading that entry. Measured on production: all 324 such games are listed as paying 0 chips, and opening one says "This Plinko Replay Could Not Be Read". Migration `20270101041828` reads the sealed session, which holds every ball and what was paid. 164 of the 324 were topped up by the prize guarantee, so the replay now names that amount and adds up. Nothing was underpaid, and no row changes.
- **Follow Up Today.** The database puts promo players whose chips are about to end first on an agent's list, as `expiring`. The app did not know the word and dropped them without a trace, while the heading still counted them. They are shown, with the date, and a reason the app has never heard of now shows the player with a plain line instead of hiding them.

## Would Have Broken The Day A Setting Changed

These matched production today. Each now takes the server's value and keeps its true checks (a whole number, not negative, adds up, belongs to this player):

| Where                                     | What was typed in                                                        |
| ----------------------------------------- | ------------------------------------------------------------------------ |
| Diamond Spins table                       | entries 25 to 2,500, or from 1 or 2; now any range its step fits         |
| Daily bonus spin                          | worth exactly 100 Diamonds, before the spin and on its receipt           |
| Auto Run                                  | runs of 5, 10 or 25, on the receipt of a run already paid for            |
| Plinko, Donkey Cross and Mines receipts   | 25 to 2,500 and 5,000 Diamonds, 20 steps                                 |
| Daily Missions                            | 5, 3 and 2 missions; 3 banked freezes, also on a freeze already paid for |
| Assignment history, promo statement       | pages of 25 and 50                                                       |
| Diamond statements, club data, drift view | 31 days, 93 days, 48 points                                              |
| Notable hands, rake export                | 100 hands, 20,000 rows                                                   |
| Spin command                              | the eight stakes, in a request waiting to be sent again                  |
| Reward collection                         | 28 pieces                                                                |

## Kept On Purpose

- **Contract versions.** A page must not guess at a money receipt written by rules it does not know.
- **The VIP prices and the first month** (`marketplaceShared.ts`), the two store categories and the throwables pack. A price that is not the one the owner ruled turns card checkout off instead of charging it, and tests written for that hold it. Changing a VIP price is a change in both repositories.
- Arithmetic (100 percent, 1.00x), the shape of a board (17 slots for 16 rows), the largest number a column holds, and a number the app itself sent. 28 places say which, in a comment beside the number.

Numbers in sentences (500 Diamonds for a phone number, 5,000 for a freeze, the VIP allowances, the missions' goals and rewards) were compared with the database and are right.

## It Stays Fixed

`tests/the-app-takes-the-servers-limits.law.test.ts` reads every file in `src/` (about four seconds) for a comparison that decides whether an answer is accepted and holds a typed number against a server field. It finds both lines that took Earn Diamonds down. To keep such a number, write `// server-limit-ok: why` above it; an escape without a reason does not count. Fourteen lists of names are compared with the newest migration that writes them.

It does not see a limit inside a helper in another file, or a list of names that is not among the fourteen.

Security review: the two replay functions still answer only the signed-in player about their own games, keep their grants, and now refuse a Plinko game whose balls are still falling, so a seed or a ball is never told early. No money moves in this change. Loosened checks are on answers being shown, not on what the server will do; every identity, total and version check on a receipt is kept.
