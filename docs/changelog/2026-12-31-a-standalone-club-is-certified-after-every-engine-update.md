# A standalone club is certified after every engine update

The start-to-finish check of one standalone club was a step of a once-a-day run,
and one failed day stayed a red check: a person heard only after the second day
in a row. A broken club could go unnoticed for about two days.

It is now its own workflow, `standalone-club-certification.yml`:

- it starts after every sealed engine update and after every daily Rabbit Hunt
  Certification, with no timer of its own, and it waits up to fifteen minutes for
  the platform to come back from the update's break;
- its **first** failure reaches the operational inbox
  (`FIRST_FAILURE_ALERTS`, `scripts/ci/certification-failure-streak.mjs`). The
  other certificates keep the two-in-a-row rule;
- a run that could not certify anything sends no verdict, so it can no longer
  close an open alert. As a step of the daily run it could.

It also covers what an owner does besides opening a game
(`scripts/ci/standalone-club-owner-case.mjs`):

- a player asks for a cash out and the owner approves it; another is declined and
  its chips come back;
- the owner opens 5/10, 50/100, and a 0.50/1 Lightning game beside a 1/2 one,
  then closes all four;
- the owner creates a recurring tournament, turns it off, on and off again;
- the owner uploads a logo, the public address serves it, and it is taken off;
- Tournaments, Table Management, Add Table, Club Settings, the Cashier,
  Promotions and Diamond Spins open without an error.

**Not covered.** Playing a Diamond Spin or paying a promotion: both spend real
Diamonds or promo chips, and the test club holds none.
