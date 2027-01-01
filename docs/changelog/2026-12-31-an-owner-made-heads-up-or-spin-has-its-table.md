# An Owner Made Heads Up Or Spin Has Its Table

**What broke.** POW poker's owner made a Heads Up ("Nightly sit&go") and a Spin ("Nightly turbo") on December 30. Nobody could enter either one. They had no table.

**Why.** Both games are entered by taking a seat. The engine's boards are written with their table in one transaction. The owner's door, `fn_create_tournament_governed_legacy`, wrote only the event, and nothing adds a table later. It was not noticed because the engine keeps its own Heads Up and Spin boards open beside the owner's, and those work.

**Fix.** The owner's door opens the table in the same transaction through `fn_ca_open_seat_first_table`. If the table cannot be opened, the event is not created. Games already waiting without a table are given one. Tournaments and larger Sit & Gos are unchanged: their launch seats the field.

**Cannot come back.** `tests/unit/anOwnerMadeHeadsUpHasATable.pg.test.ts` creates each kind of game through production's door on real PostgreSQL.
