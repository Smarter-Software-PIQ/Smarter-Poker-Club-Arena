# A club joins a union with nothing left in it (2027-01-01)

Owners of clubs outside a union may turn Diamonds into chips, because those chips cannot leave the club. Six ways round that
were open. They are closed.

- **Counted now** (`20270101082219`): the Spins pool, cashouts waiting for an answer, unused chip tickets and the insurance
  bank. The Spins pool was the live one: joining paid it into the club's main bank inside the union.
- **Checked now**: a union membership changed to name another club, and the union written on the club record by itself.
- **The refusal says what to do**, in order: players and agents first, the club's own money last.
- **Money still on its way counts** too: prizes an event owes, a leaderboard's prize money, an add on waiting
  for the next hand, and a hand that is still settling.
- **Turning Spins off returns the whole pool** (`20270101082220`) to a club in no union. It returned nothing to any club: the
  engine keeps about eight empty Spins open and each counted as running. They are cancelled first now. A Spin with a player
  in it is played out, and the pool comes home by itself when the last one ends. A seed taken from promo goes back to promo;
  the ledger refused that before. A union's pool keeps its winnings as it did. A pool whose last Spin ended before the trigger was
  installed comes home with that install (`20270101101659`), and a return that is refused tells the
  owner and the staff, once. A lock in the way is not a failure: the game ends, nobody is told, and the ten-minute sweep that refunds
  Spins nobody filled (`fn_spin_expire_unfilled`) asks for the pool again.
- **Turning Spins on or off takes the club's lane first** and lets a game that is being opened finish. It crossed a union join
  and a new Spin, and one of the two was refused.
- **An empty club with waiting games can join.** The join cancels them, and the second cancellation was refused inside the
  first one's lane.

No club in a union changes. Of the 10 open clubs in none, all 10 hold chips and were refused before, and the same 10 are
refused now.

A new club opens with 100,000 chips of its own, so a fresh club is refused, as it was before. A way for its owner to give
them up is a separate change.
