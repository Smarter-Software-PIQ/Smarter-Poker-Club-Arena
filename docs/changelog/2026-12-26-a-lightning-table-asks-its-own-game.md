# A Lightning Table Asks Its Own Game

Before a Horse takes a chair at a Lightning table, the platform asks whether another table of that game is fuller. That
question counted the free chairs of every open cash table on the platform before it looked at the game's own one or two
tables: 124 ms and 9,000 pages an answer. The cash floor asks it for every open table twice a minute.

It now looks at the game's tables, then at the fuller ones, and counts free chairs last. On production, read only, 45
tables gave the same answers in 28 ms that took 5,580 ms before.

Proof: `scripts/ci/test-a-lightning-table-asks-its-own-game.py`.
