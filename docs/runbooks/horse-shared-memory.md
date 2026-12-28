# Horse shared memory: what a Horse knows at its first decision against a player

## HorseFirstDecisionBlindToAKnownPlayer

More than 5% of this hour's first decisions against a player the platform holds 20 or more public hands of were
made by a Horse that held none of them, in one game and format, while the shared memory is expected live
(`poker_horse_shared_memory_expected` = 1). Play continues; the Horses are deciding as if they had never seen the player.

1. Read the hour: `node scripts/ops/horse-first-decision-knowledge.mjs --since <ISO> --until <ISO>`. It prints, by game
   and format, the blind share, the whole-record share, the falls inside a session and the worst cases, and says
   whether the shared record was carried to any decision (`rk`).
2. "THE SHARED RECORD IS NOT CARRIED": the carry is off. Check the live switch rows of the options on the opponent
   record consumer list (`ca_horse_style_switch`) against `docs/horse-option-switch-state.json`; a row turned off or
   a consumer removed is the cause.
3. Carried but blind after a restart or a cutover: the profile cache was cold. Check the engine log for the lifetime
   profile boot load and the `kh` share of the first 30 minutes (the read's "known" column falls with it).
4. One game only (PLO6, a mixed game): that game has no read family or its profiles are not loaded.
5. A database outage: Horses decide on what they hold; the share returns when the database does. Nothing to do but
   confirm it returns.

The daily read of the same number is the acceptance measure of the shared memory
(docs/horse-root-causes.d/nothing-measured-what-a-horse-knew-at-its-first-decision.md).
