# Tournament Chips Are Not Money A Club Holds (2027-01-02)

A club joins a union holding no chips. The list of what it still holds, `fn_club_union_join_blockers`, added up every
seat of the club as Chips On Your Tables, tournament seats included. With one event running, a club was told it held
thousands of chips that are only the game's own count, and was told to close tables it cannot close. A seat left behind
at the table of an event that had ended would have refused the club for good.

**Why it broke.** The sum joined seats to tables by club alone. It was written for cash tables.

**Now.** Only a cash seat counts. A borrowed Horse's tournament stack is left out the same way. An event somebody is in
has its own line, "1 Tournament Has Players In. Let It Finish, Or Cancel It.", and the club waits for it: before, a free
event with players was missing from the list and the join refused it later, in other words. An event nobody has entered
is not in the way, because the join cancels it. Prize money an event still owes is counted as before.

**What keeps it.** `tests/tournament-chips-are-not-money-a-club-holds.law.test.ts` plays production's own functions, the
old list beside the new one, including the join itself.
