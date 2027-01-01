# A union join and a new game take their locks in one order (2027-01-01)

A game being opened holds its club's row and then asks for the club's game key. A union join held the key and then asked for
the row, so PostgreSQL refused one of the two. `20270101113055` gives the join the game's order, with the club's settlement lane
first. Nobody lost chips: the refused one was simply told to try again. Turning Spins on crossed the join in the same way and is fixed in
`20270101082220`.
