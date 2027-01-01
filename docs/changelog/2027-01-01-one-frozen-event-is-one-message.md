# One frozen event is one message

**What was wrong.** When one tournament froze, the owner could get two or three
messages about it. In the freeze rehearsal the same tournament sent TABLE
STOPPED DEALING and, 61 seconds later, TOURNAMENT IS FROZEN.

**Why.** The owner route limits messages per kind of alert. A stopped table, a
knockout that is not recorded and a hand that is not saved are three kinds, and
each limit counted only its own.

**The change.** `smarter_private.ca_owner_games_may_page` decides whether a
message about a game may go out. It now reads all three kinds: a tournament told
about in the last 30 minutes as one of them is not told about again as another.
An event that is still frozen after that is said again, once. Another event, a
late start, a stop of the whole floor and cash tables are told at once, as
before. Every alert is still recorded for the agents.

Migration `20270101193211`. It replaces that one function and sends nothing.

**Pinned by** `tests/unit/anOwnerAlertIsLimitedPerGame.pg.test.ts`, which sends
the three alerts on real PostgreSQL in three orders: three messages before the
migration, one after it.
