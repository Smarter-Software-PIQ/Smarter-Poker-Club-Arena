# 2026-12-28: the census of rules that can fold a call at a tiny price has read 27 more of them

No play change. The law `everyFoldOfACallKnowsTheTinyBetLine` lists every rule that can turn a call into a fold. Of the
rules it held as "not reviewed", 27 now have a class with a check of the source: 18 hold no fold at all, 3 ask a bet of
0.6 of the pot or more, and 6 price the call itself (a new class: such a rule folds a token call only when its own
estimate is under or near the price). The closing raise is also priced on its weakest known hands, so that a refit of
its range that could fold a token call lands red. 32 named steps are still unread (46 before).
