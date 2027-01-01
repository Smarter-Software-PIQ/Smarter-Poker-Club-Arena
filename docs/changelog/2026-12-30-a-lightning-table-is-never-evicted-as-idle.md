# A Lightning table is never evicted as idle

**What happened.** On December 30 the last seated player left the PLO4 0.50/1.00 Lightning table at 07:14:56 UTC. Three minutes later the engine gave the table up as empty, with five Lightning hands on it. Three were voided in play. Two had finished: their winners were not paid (0.50 and 2.00 chips), and every bet went back. No hand was dealt there again until 07:22.

**Cause.** The idle sweep (#12831, December 6) looks for no seated players, no hand of the table's own and nobody watching. Lightning hands run beside the table engine, so a table busy with them passes all three. They settle under that table's lease, and the sweep released it. The safety net that settles a finished hand later (migration 20261228144703) waits for the table's next engine; nothing opened the table again in time.

**Fix.** The sweep, and its second look just before it stops the engine, now also ask whether the table is halted for Lightning and whether a Lightning hand still has to settle on it. A hand voided because its table was lost raises an alert of its own; until now one fired only when more than a tenth of all Lightning hands were voided.

**Not changed.** The two winners are still owed 2.50 chips. That is a payment, and it needs its own migration.
