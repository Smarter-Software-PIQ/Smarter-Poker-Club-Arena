# The free 25 signup chips run through January 31, 2027, and one place says so

Dan, 2026-12-26: "THE $1 OFFER NEVER ENDS, EVERY PLAYER GETS IT ONE TIME".

The end of the free 25 was typed into fourteen database functions. Two of them,
the owner's challenge board and its review, still ended on January 1, 2027, so a
player who signed up later was paid and never shown to the owner. Migration
20270101154551 puts both dates in one place and makes every function read them there.
Amount, eligibility, verification, the promo wallet and the payment ids are
unchanged. The 25 chips of the 1 USD first month of VIP never read a date.

The bankroll challenge page and its written rules say the date from
src/config/freeSignupChips.ts, and no longer say that signups after January 1
need KingFish, which the database never asked for. They also follow two newer
rulings: a Facebook signup without a confirmed email verifies both (2026-12-31),
and a player with their own phone and number is never held (2027-01-01).

Dan, 2026-12-26, on the date: "EXTEND IT UNTIL FEBURARY 1ST".
