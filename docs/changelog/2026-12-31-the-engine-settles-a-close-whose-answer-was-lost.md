# The engine settles a table close whose answer was lost (2026-12-31)

When the answer to an hourly table close is lost, the table waits, because its players may already have been cashed out.
The engine now settles that request a quarter of a second later: the database either returns the receipt or withdraws
the request for good, and only then does the table deal. Before, it asked the close again, which could time out over and
over, and a first request that arrived late could still close the table. On a database without the new function the
engine asks the close again, as before.

A table that has waited more than a minute for one such answer now counts as stalled. The stall watch sees it about three
minutes after the wait began, and the ordinary rebuild of a stalled table settles it if nothing else has.

No pause lets a table deal past an unanswered close: a freeze, a payout pause or a lost lease holds it as well. And after
a close that was too slow to finish, the table plays on for a minute before it asks for a new one, so a slow close cannot
add its wait to every hand.
