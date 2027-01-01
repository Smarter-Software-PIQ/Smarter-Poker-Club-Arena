# A finished tournament is not paged as frozen

December 31, 2026.

At 1:57 AM Chicago the owner was paged "Tournament Is Frozen" for PLO4
Heads-Up 2, which had completed and paid six minutes earlier. Three more
finished heads-up Sit & Gos were paged the same way. The engine signal behind
the page is fixed at its source in pull request #15394.

This change is the second lock. The owner page route named the tournament and
asked whose club it was in, but never asked whether it was still being played.
Migration `20261231081458` makes it read the status: an alert that names a
COMPLETED or CANCELLED tournament sends nothing, on the bell or in Messenger,
and leaves the page state untouched so it cannot hold back a tournament that
really is frozen. A running tournament, or one that cannot be read, pages as
before. The alert row is still recorded for the agents.

The migration replays the December 31 page against a completed and a cancelled
tournament before it commits, and `tests/a-finished-tournament-is-not-paged-as-frozen.law.test.ts`
refuses a later rewrite of the route that drops the status read.
