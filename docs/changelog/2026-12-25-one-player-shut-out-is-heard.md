# One player shut out is heard on the first day

**Before.** One player could not spin the Diamond Wheel from December 21 to 24. Their page reported it 117 times and nobody heard: `ClientErrorSpike` needs ten players on one code in ten minutes, and the daily summary needs ten people.

**Now.**

- `WheelReceiptUnreadable`: one player is enough. The page keeps such a spin and sends it again on every visit, so that player cannot spin until it is fixed.
- The daily summary names any fault, on any page, that one person met at least 20 times on two or more of the last 7 days while at most 3 people met it all week.

Both use the collector, the rules file and the daily summary that are already there, and go where `ClientErrorSpike` goes.

**Why these numbers.** Replayed over December 12 to 24, the daily rule speaks on 5 of 13 days and names three faults: a hole card read that failed (12th and 13th), an auto top-up without a session (17th) and this player (22nd and 24th). Asked only for "one person, many times, over more than a day" it would have named 5 to 27 people every day, nearly all dropped connections.
