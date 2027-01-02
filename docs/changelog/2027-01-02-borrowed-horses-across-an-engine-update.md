# Borrowed Horses Across An Engine Update

2027-01-02. Owner order: what happens to seated borrowed Horses when the engine is updated must be known, and fixed if wrong.

**What was read.** An update drains to the end of each hand, freezes, stops the engine and starts a new one. Nothing about a loan lives in the engine: the visit, the chair, the request to leave and the owner's setting are rows. The new engine asks the same database for the seats that want to leave on every pass, and a bust has one funding key made from the table, the Horse and the hand, so a second engine asking for the same bust is given the first one's receipt.

**What was found.** No fault. So nothing in the engine changed.

**What is now tested**, with the engine's own leave sweep and its own rebuy over real PostgreSQL, a fresh set of modules standing for the new process (`tests/unit/aBorrowedHorseSurvivesAnEngineUpdate.pg.test.ts`):

- A visit goes on through the update with the same chairs and the same loans, and ends through the new engine.
- Turned off just before the old engine stopped, or while none was running: the request waits in the database and the new engine finishes it.
- A cash-out or a rebuy that committed while its answer was lost is not paid twice.
- A broke Horse the owner's limit will not pay again is declined, which is what makes the engine stand it up.

**Not covered here.** How a starting engine finds its tables is not run by this test. It is the same path every cash table uses.
