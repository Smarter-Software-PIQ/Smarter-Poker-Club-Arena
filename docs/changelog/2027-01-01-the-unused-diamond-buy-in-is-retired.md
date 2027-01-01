# The unused Diamond buy-in is retired (2027-01-01)

`fn_atomic_buyin` took Diamonds and added chips at any rate it was given, in any club, and never told the purchase records.
Nothing calls it and it has never paid anything, so `20270101090559` drops it. A player turns Diamonds into chips through
`fn_micro_task_convert_diamonds`, and an owner through `fn_mint_chips_from_diamonds`.
