# A Former Agent Can Be Removed, And Comes Back As He Was (2027-01-02)

**What happened.** Whoever had been an agent in a club, even for an hour, could never be removed from it. And an agent
with a removed player under him could never be made a player.

**Why.** Two doors asked whether a record exists where they meant whether anything is still open on it. The club keeps
every agent's record for good, and the removal refused on the record. The role change counted every membership under
the agent, ended ones too, and nobody can move a player who has left.

**What changed.**

- One count for both doors, `smarter_private.members_in_force_under`: a membership counts only while it is in force.
- Removing an agent is refused for what is still open, and each is named: chips, promo chips, credit, unpaid commission,
  players under him. Nothing of his record is deleted. Bring Back makes him an agent again on the terms he had.
- A removed agent who joins again by himself is a player.
- A member who returns under somebody who no longer leads anybody stands under the club's owner.
- Becoming a player is also refused while the promo wallet holds chips. Commission does not refuse it, as before.

**How it cannot come back.** `tests/unit/aFormerAgentCanBeRemoved.pg.test.ts` shows both faults on production's own
bodies, then runs the same steps after the migration.
