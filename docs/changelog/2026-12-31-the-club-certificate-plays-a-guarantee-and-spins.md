# The club certificate plays a guarantee, a Diamond Spin and a promo, and opens every page

The standalone club certificate now also checks, on production and in its own
private club:

- **A recurring tournament all the way.** The owner creates one that guarantees
  5; the engine puts today's event on the board at its time and guarantee; three
  players bring in 2.70; the winner is paid 5, and the club's bank is down by
  exactly the 2.30 the entries left short. Until now it only turned one off and
  on, and a guarantee halved for every owner (#15493) went unseen.
- **Everything Midway runs.** On every run the certificate reads Midway's own
  board and has the standalone owner open one of each kind of cash game and
  tournament on it, on the same terms, and close it again. A kind of game Midway
  starts tomorrow is asked of a standalone club tomorrow. Midway is only read.
- **Diamond Spins.** The owner accepts the terms and funds the promo wallet from
  the bank; a player spins for 2 Diamonds and plays out whatever it wins; the
  player, the club and the owner's Diamond day must balance to the cent.
- **A promo.** The owner pays a player from the club's promo wallet, and the
  player gives it back.
- **Every page.** All 56 club addresses are opened signed in as the owner. A page
  must stay on its address, finish loading, show no error, and have no failed
  request behind it. A new club address that is not on the list fails
  `tests/unit/standaloneClubPages.test.ts`. The first live run reports what it
  finds; the judgement is switched on once those answers have been read.

A prize or promo chips that a run which died left behind are played or given back
before the next run starts.

## Why there is no private test union

A second union would go through Monday's money close, the hourly money checks
and the owner alerts, which have only ever run with Midway alone. A test union
that failed one would raise real money alarms or share the time Midway's own
close needs. Reading Midway's live board compares against the real thing and
risks none of it.
