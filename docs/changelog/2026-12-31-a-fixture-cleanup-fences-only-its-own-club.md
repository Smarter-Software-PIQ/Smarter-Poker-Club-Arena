# A test club's cleanup no longer pauses every table

After a deploy, the heads-up certification retires the club it made. The database function that does this passed the club's id where an event's id belongs, so it took the lock that every hand on the platform waits for and kept it for about 2.1 seconds. That happened nine times in the 24 hours to 03:10Z on December 31, with up to 40 sessions waiting.

It now takes that club's own lane (migration `20261231031328`). A busy lane still gives the refusal the certifier retries. The lane doctrine has a new rule 10 that names any function making the same mistake.

Not claimed: this does not explain the lost database replies at 02:30:14Z (466062) or the blocked settlements at 02:46Z and 03:03Z (466112, 466209).
