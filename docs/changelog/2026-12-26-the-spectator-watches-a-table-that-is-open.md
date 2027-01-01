# The spectator watches a table that is open

**What happened.** After the 1:00 PM Central cutover on December 26 the engine was sealed and healthy, but the job that watches
one table through the swap failed: "no live poker event for 45053ms". It had failed the same way on 5 of the last 16 releases.

**Why.** The spectator picks a cash table about 25 minutes before the swap. Horse-only tables are retired all day by the hourly
table limit (`fn_cash_hourly_table_close`), with every stack returned. On December 26 it attached at 12:35 PM and the NLH
0.10/0.25 Classic table closed at 12:37 PM. In all five failed releases a Hold'em Classic table that was open when the spectator
attached closed before the check ended; players at open tables had finished a hand within about 100 seconds of every restart.

**Fix.** Until the break is announced the spectator checks that its table is still open, and opens another when it is not. From
the announcement on it must keep the one table and socket it has, exactly as before. If that table closes during or after the
break the result is NOT OBSERVED (table closed), with its own record, never a pass. Silence at a table that is still open is
still a failure.
