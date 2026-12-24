# One tripwire carries both changes (2026-12-24)

#14199 and #14212 each rewrote `fn_ca_money_tripwire` from the same live body and merged five seconds apart. The
installer's preimage guard refused the second one, `20261224035139`, before anything of it was committed, and held four
newer migrations behind it. The two laws on main also asked for opposite things.

`20261224035139` is rewritten in place over the body now live. It keeps the category registry, the top five categories
and the separate horse funding alert, and it keeps the ordinary alert for a large top-up. Only the freeze leaves such a
top-up out, and only from a club bank to a player wallet. The PostgreSQL proof now runs all four files in order.
