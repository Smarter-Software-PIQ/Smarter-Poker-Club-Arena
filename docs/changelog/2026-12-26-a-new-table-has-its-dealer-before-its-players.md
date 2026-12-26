# A new table has its dealer before its players

`WaitlistDeliverySlaDegraded` (458266), open since December 17: an offered seat took 3 to 6 seconds to appear on the
player's phone, against a limit of 3.

**Why.** Nine in ten waiting-list offers are at a table opened seconds earlier for the people waiting. Three waits added up
(receipts, December 8 to 26, medians):

1. Nothing told the engine that somebody had joined. The seat was found on its next pass over every game: 6 to 8 s.
2. That pass is one transaction, so the offer reached the phone only when the last game was done: 2.7 s.
3. The new table had no engine. Discovery needs a seated player, so the player's own phone started it, then waited: 2.5 s,
   and never under 2 (join-at-once offers, at tables already running, take 1 to 2).

**Fix.** The waiting-list trigger tells the engine which game was joined (migration `20261226145648`, private topic, one
message a join) and the engine ticks that game alone. The tick that opens a table starts its engine without waiting for it.
Both only bring forward work that already happened; a table nobody comes to is released by the ordinary three-minute idle rule.

**Not changed.** Who is offered a seat, in what order, and the sixty-second hold. People and Horses are treated alike.
