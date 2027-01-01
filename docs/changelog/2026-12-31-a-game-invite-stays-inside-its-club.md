# A game invite stays inside its club

The owner was invited to a tournament in a club he had never joined. The server
let a player invite anyone who was a clubmate **or a friend**, and the friend
half never looked at the club. It was the only one of 46 game invites in 45 days
to reach somebody outside the game's club.

- A game invite (table, tournament, Lightning) now reaches only people who
  already play in the game's club, or in a club of the union that runs it.
  Somebody who has left, or is waiting to be let in, is not in the club.
- The invite list offers only friends the server would let through.
- The Diamond Arena is open to every player and has no members, so friends can
  still be invited there. Inviting somebody to join a club is unchanged.

`tests/unit/aGameInviteStaysInsideItsClub.pg.test.ts` runs the old and the new
rule on real PostgreSQL.
