# The standalone club check reads what it used to miss

`scripts/ci/standalone-parity.mjs` had three blind spots, and each could have let a union-only rule through:

- A migration was judged by its number. One numbered before December 31 and merged later was never read. It now goes by a closed list of what was merged that day, and a late one is compared with the newest version it would replace.
- Settings files (`.json`), plain JavaScript (`.jsx`, `.mjs`, `.js`) and the edge functions were not read. Test fixtures still are not.
- A shared part mounted only on union screens was seen only if it called a service. The part itself now counts, and so do direct table reads, API routes and edge functions only union screens use.

It also catches a file that uses a Midway club's id without comparing it.

Reading the new ground found one real gap, written down as known: sending and claiming chips inside a Messenger chat works for Kings Club alone. Everything else it found is Horses, a Kings Club promotion, an old web address, or a union's own weekly money and bank.

The entry for 0.50/1 Lightning is gone: migration 20261231155528 closed that gap.
