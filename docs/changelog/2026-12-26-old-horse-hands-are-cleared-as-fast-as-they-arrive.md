# Old Horse hands are cleared as fast as they arrive

Horse-only hands are kept eight days. On December 26 the cleanup had only reached December 4, about 790,000 hands late.

**Why.** Load work slowed the job in steps from every 10 seconds to every 10 minutes (December 11 to 21) and capped it at
75 hands a run: 10,800 a day against 70,000 to 88,000 arriving. Every run succeeded, so no alert fired.

**Measured.** One rolled-back run on production, approved by the owner: the cost is 50 to 110 ms a hand with no fixed part
worth removing. Only the number of runs was wrong.

**Fix.** Migration `20261226143514`: every minute except :00, 100 hands a run outside prime time. Prime time keeps its 15.
About 125,000 a day, so the backlog ends in about two weeks. What may be deleted is unchanged.

**Stays fixed.** The wave 8 law computes hands a day from the schedule and the batch and refuses under 110,000.
