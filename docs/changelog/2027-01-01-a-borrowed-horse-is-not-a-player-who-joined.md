# A borrowed Horse is not a player who joined (2027-01-01)

**What was wrong.** A Horse lent by a club's own bank (`20270101202711`) is a member while it visits. Four reads took that for something else: the new club count called it the first player who joined and its hands the first game and the second week; the first steps ticked Invite Players for an owner who invited nobody; and the list read before joining a union said nothing about the chips Horses hold, although the door refused the club for them; and an owner who turned Horses on was never sent the one notice that nobody has joined.

**Now** (`20270101212713`). All four ask the lending record, `smarter_private.club_horse_visits`, and nothing asks whether an account is a Horse. The union list names the chips that are out, counts them in the total and adds `horses_out`. Start The First Game still counts a game with Horses. The rule that closes an unused club is unchanged: it spares a club played with Horses, so that owner's notice names no closing day. A club that never borrowed one gets the same four answers as before, to the byte.

**Proof.** `aBorrowedHorseIsNotAPlayerWhoJoined.pg.test.ts` asks each question before and after the migration on a real PostgreSQL.
