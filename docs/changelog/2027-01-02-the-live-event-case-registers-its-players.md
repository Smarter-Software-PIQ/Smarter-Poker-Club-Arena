# The live event case registers its players

Run 53322280670 passed every cash step, then stopped with "Horse Plays has no table for three" before any Horse was asked.

**Cause.** The live case took seats in a three-handed Sit & Go. Only a Heads Up and a Spin are entered by taking a seat
(`fn_ca_tournament_recorded_seat_first`). A Sit & Go for three or more is entered by registering, and its table opens when
the engine starts it. The app and the database were right. The unit test's small club had been given a table at creation,
so it agreed with the mistake.

**Fix.** The players register through `fn_register_for_tournament_request`, the door the app uses, and the case reads the
table once the game is running. The small club now has no table before the start and has no seat door, so the old way fails.

Nothing in the product changed. The failed run left its event cancelled, nobody entered and every chip accounted for.
