# Sixty five former agents hold their own chips again

65 people held 46,179.32 chips in an agent wallet they could not open: 32 in Deep Stack Society, 32 in The Felt Society and
one in KINGS CLUB. They had been made players before the commission of the weeks they worked was paid, and it was paid
into the agent wallet. The cause is fixed in `20270102111433`.

`20270102113002_sixty_five_former_agents_hold_their_own_chips_again` moves each balance to the same person's player wallet in the same club,
through the function the weekly payout now uses. No club, union or agent pays anything and no chip is made. The
migration names every person and amount.

It refuses, whole, if any balance, role or membership is not what was read, if anything entered or left one of those
wallets since November 2, 2026, if a correction or a credit of the same amount has reached one of them since, or if the
total is not exactly 46,179.32.

**Proof.** The whole block runs with production's own functions, journal triggers and deferred ledger checks in a
schema-only copy and is undone there (`scripts/dev/rehearsals/20270102113002_sixty_five_former_agents_hold_their_own_chips_again.verify.sql`):
it pays once, refuses six wrong states, and refuses a second run.

## The first install was refused, and nothing moved

At 7:42 AM Central on January 2 the install ended at its own 8 seconds. The already-made-whole question was asked person
by person over every ledger row since November 2. On production those rows are spread over a 16 GB table: 0.75 seconds a
person, 49 seconds for 65. The rehearsal copy has an empty ledger, so it could not show this.

- The question was asked in full on production, read only: 100,885 rows, nothing found. The ledger refuses every change
  and delete, so the answer for those rows cannot change.
- The install asks the same question once, for all 65, of the rows written after that read, by the number the ledger
  itself gives each row. All 65 are locked first, so nothing can arrive between the question and the movement.
- Every refusal and every total is the same.
- The rehearsal now gives each person the ledger they have and adds a day of everybody's rows, and prints the time.

The function the weekly payout uses has no such read. It finds its rows by their key.
