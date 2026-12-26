# 2026-12-26: an open pool never freezes a satellite, and a late purchase is asked for again

## Satellites stopped every table for a question with a known answer

Between 4 PM on December 25 and 10:15 AM on December 26 (Central), satellites with 26 to 43 players left
stopped all their tables at a bust for 0.2 to 1.6 seconds, about 20 times. Three of the nine late
tournament hands after the 4 AM swap were these.

The stop asks the database whether the players left have won the tickets. While entry is open there are no
tickets: they are cut from the final prize pool. The engine knew that, but kept the answer for only 60
seconds and threw it away at every blind level, so the first bust after each expiry stopped the event again.

Only the event's own manager closes the pool, through three calls. All three now go through
`askingToClosePool`. While the manager's row says the pool is open and none of the three is unanswered, no
bust stops a table. A close that is in flight, or whose reply was lost, stops them as before, and the close
itself still holds the tables before any next hand. The real bubble (about one player above the tickets) is
unchanged.

## A purchase whose reply is lost is asked for again

The engine already asks again for a lost read and a lost hand save. A purchase or a seat move still waited
out the full 15 second deadline. Tournament rebuys, re-entries and add-ons, cash buy-ins, Horse cash rebuys
and seat moves are now sent again (purchases after 5 and 9 seconds, seat moves after 1 and 2.5).

What makes that safe is the receipt each of these writes in the same transaction as the money. Two callers
did not name theirs, so a copy could have been a second purchase:

- Horse cash buy-ins for chips carried no key. They now carry one, as a person's phone does.
- Horse tournament rebuys were matched to the player's latest bust. A copy delayed past the next bust would
  have bought the next rebuy too. They now carry the hand of the bust they answer.

A request without its key is never copied. The proof sends each purchase three times at once to a real
PostgreSQL and counts one charge; its control shows that without the key the copies are not joined.
