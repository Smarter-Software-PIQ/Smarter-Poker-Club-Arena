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
