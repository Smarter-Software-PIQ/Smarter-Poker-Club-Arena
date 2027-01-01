# server/src/tournament/aWaitingKnockoutCountsFromItsOwnStart.law.test.ts

Every busted player waiting to be recorded out has their own clock, from the
first pass that saw them until they are recorded, buy back in or leave the
roster. Progress for one player never touches another's. An error or a timeout
from the knockout door is not an answer, so it never starts a wait again; a
refusal is an answer, so the watchdog does not restart an event for it and the
alert still counts it; an open rebuy window is not a wait. Until 2027-01-01 the
field had one clock and every pass that recorded nobody started it again: a
knockout blocked for seven minutes was never noticed by the engine
(docs/changelog/2027-01-01-every-waiting-knockout-counts-from-its-own-start.md).
