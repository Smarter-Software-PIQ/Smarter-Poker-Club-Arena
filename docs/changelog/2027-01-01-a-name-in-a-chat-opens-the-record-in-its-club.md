# A player's name in a chat opens the record in the club chosen there

The name in a Messenger chat opened the player record for KINGS CLUB managers only, because the address was written with
that club's slug and World Hub sent a flag for that club alone.

It now opens the record in the club chosen for the chat, in every club. The chat's chip bar already asks the server which
clubs those are (`fn_messenger_chip_clubs`), and that answer is the same one the record page gives: the owner, a
co-owner, an admin, or the player's own agent. `messengerChipsInEveryClub.pg.test.ts` compares the two for every pair of
people on production's own function bodies. While no club is chosen, and for everybody else, the name opens the public
profile as before.

The chat list has no chosen club, so a name there opens the public profile for everybody. KINGS CLUB managers used to get
the record from the list as well; they now get it from the open chat.
