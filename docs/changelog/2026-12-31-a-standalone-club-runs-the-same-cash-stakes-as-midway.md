# A Standalone Club Runs The Same Cash Stakes As Midway

**What was wrong.** The create screen offered every owner the ladder up to 50/100, but the database refused any big blind over 5 outside Midway, and the refusal had no words of its own on the screen. Midway alone could also run a 0.50/1 Lightning game beside its 1/2 one.

**Why.** Both rules named Midway's id. The 2/5 ceiling was the owner's order of October 28; his order of December 31, that a standalone club is a 1:1 clone of what a club can do in Midway, replaces it.

**Fix.** Every chip club runs the full ladder and has the same Lightning games. Fixed Limit still stops at 5/10 for everyone, and the Diamond Arena keeps 2/5. A ceiling refusal now reads as the server wrote it.

**Cannot come back.** `aStandaloneClubRunsMidwaysCashStakes.pg.test.ts` opens every rung in a standalone club and fails if either rule names a club or a union again.
