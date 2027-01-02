# The invite list keeps the whole line (2027-01-01)

Found by reading `fn_game_invite_contacts` on production minutes after it installed, before the popup
that uses it was published: the owner of a 1,473 player club, with 2,254 friends, was answered 997
friends and 3 of his downline, in 1.4 seconds.

**Why.** The list stopped at 1,000 rows, and the rows were ordered by the word, so "friend" came before
"downline". The test had nobody with that many friends. The time went on asking, friend by friend,
whether the game is open to them: 550 ms, where asking once takes 6 ms for the same 1,814 players.

**Now.** The upline and downline never give way to anybody. At most 500 others come with them, online and
lately invited first; `more` says the list was cut and `p_search` looks through everybody. The test has
1,200 friends and a 1,524 player downline.
