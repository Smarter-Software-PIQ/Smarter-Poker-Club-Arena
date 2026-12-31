# The chip supply counts the Early Bird bonus

QUICKSHOP POKER 2027 (POW poker, `165a5cd9`) was short of its three-player
minimum from 3:15 PM Chicago on December 30. The third player registered at
4:05 PM, the engine claimed the launch four seconds later, and the event still
never dealt.

It pays 100 Early Bird chips to anyone who registers before the start. The
registration doors write that bonus and the seat door puts it on the felt, but
`fn_ca_tournament_chip_supply` never counted it. Two early players at 7,600 and
one late player at 7,500 are 22,700 chips against a counted supply of 22,500, so
the felt guard refused the third seat about every eight seconds
(`TOURNAMENT_FELT_WOULD_EXCEED_SUPPLY`). Every Early Bird event since the guard
of September 12 would have failed the same way; this was the first to run.

Migration `20261230225908` adds the bonus for each entrant registered before the
start, the same condition the doors grant it on. An event without the bonus
reads what it read before, and a chip nobody was given is still refused. No
stack, wallet or roster row is written: the engine's own retry seats the third
player once the count is right.
