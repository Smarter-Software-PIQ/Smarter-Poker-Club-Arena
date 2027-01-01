# A club joins a union with nothing left in it, and can always get there (2027-01-01)

Owners of clubs outside a union may turn Diamonds into chips, because those chips cannot leave the club. Six ways round that
were open. They are closed.

- **Counted now** (`20270101082219`): the Spins pool, cashouts waiting for an answer, unused chip tickets and the insurance
  bank. The Spins pool was the live one: joining paid it into the club's main bank inside the union.
- **Checked now**: a union membership changed to name another club, and the union written on the club record by itself.
- **The refusal says what to do**, in order: players and agents first, the club's own money last.
- **Turning Spins off returns the whole pool** (`20270101082220`) to a club in no union. Only the seed came back before, so
  what Spins had won could never leave. A union's pool is as it was.
- **An owner can empty the club bank** (`20270101091458`, `fn_club_empties_its_bank`). Every new club opens with 100,000
  chips, so no fresh club could join a union at all. The chips go back to the Mint and the club stays open. Nobody is paid,
  and Diamonds turned into chips do not come back. The page button is a separate change.
- **`fn_atomic_buyin` is retired** (`20270101090559`). It took Diamonds for chips at any rate it was given. Nothing calls it
  and it has never paid anything.

No club in a union changes. Of the 10 open clubs in none, all 10 hold chips and were refused before, and the same 10 are
refused now.
