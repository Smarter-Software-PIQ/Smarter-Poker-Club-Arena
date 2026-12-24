# Cashier Reads Answer For What They Read

Four database functions behind the Cashier and the Player Record gave wrong answers. Migration 20261222035517 changes the line that did it in each.

| What people saw                                                                                                                                             | Why                                                                                                                                                                              | Change                                                                                      |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| Assigning a player to an agent was refused with "This Player Changed" when nothing about the player had. Post-Deploy E2E hit it at 2026-12-22 02:54:57 UTC. | The review token hashed every member of the club, so any join or status change between preview and Save refused the move. The PostgreSQL proof pinned that behaviour as correct. | The token covers the selected members, their downline, and the destination with its upline. |
| Player Wallet printed "Unavailable" for an agent or promo wallet that was empty. 75 active clubs have an owner this applied to.                             | `SELECT INTO` that finds no row sets its variables to null, defaults included.                                                                                                   | The three balances are coalesced after the reads.                                           |
| An open dispute in one club refused an unrelated one in another.                                                                                            | The duplicate check did not name the club.                                                                                                                                       | It does.                                                                                    |
| A 92-day statement holding the November clock change was refused.                                                                                           | The limit compared elapsed hours.                                                                                                                                                | Both the server and the date picker count accounting days.                                  |

Proof: `transfer-controls-contract.py` runs each case on PostgreSQL and fails on the old bodies. Its workflow had not listed that file, so a change to it ran nothing; it now lists the whole fixture folder. `tests/a-cashier-read-answers-for-what-it-read.db.law.test.ts` holds the newest definition of each function on every pull request.

## Shipped with it

- The Cashier release contract names this migration, so production verification
  certifies the corrected wallet statement instead of reporting it as drift.
- The first download had reached 321kB against its 320kB gate on `main`, which
  failed the build of every open pull request. `web-vitals` was in it although
  its only reader is the development console. It now loads in development only;
  `tests/unit/entryBundleStaysLean.test.ts` keeps it out.
