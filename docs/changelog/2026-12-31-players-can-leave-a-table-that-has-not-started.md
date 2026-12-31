# Players can leave a tournament table that has not started

QUICKSHOP POKER 2027 seated its field at 4:05 PM Chicago on December 30 and
could not finish launching until 6:34 PM. The table had no engine for all of
that time, so every leave was answered "The Table Is Temporarily Unavailable":
four refusals for two players.

A tournament leave does not need the engine. The seat stays with the player,
marked as sitting out, and the database writes that on the exact seat. The leave
door now does it directly when the table has no engine, or has one that has not
read its table yet. Nothing is paid out and nobody is unregistered. A cash table
that is only starting is still asked to try again for the seconds that takes,
because its leave pays chips; one held by a stuck hand already records the leave.
