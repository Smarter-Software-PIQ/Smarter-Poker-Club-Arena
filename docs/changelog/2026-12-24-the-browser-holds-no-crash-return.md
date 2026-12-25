# The browser holds no Crash return (2026-12-24)

**Before.** The published files carried the return each older Crash round was priced from, and the sums that turn a roll into a crash point with it. The pages used them to check an older round, the published test page (`diamond-test.html`) to deal its fictional flights, and the operator page imported a figure it never showed.

**Now.** All of it lives with the tests (`tests/helpers/crashDraw.ts`), where it still proves the SQL. A browser checks what it can check without it: the seed revealed is the seed sealed before the round, the roll is that seed's roll, the round's stated floor is not under what a lost round pays, and the payment is what the result is worth. It works with a server that still states a return and with one that keeps it back.

**What a browser no longer does.** It cannot work out the crash point from the roll, because that sum is the odds. So Verify Round now says "The Hash, The Roll And The Payout All Match" instead of naming the crash point. The server, and the tests here, still hold every point to the law.

**Fixed on the way.** A lost round that paid its 1.5x wheel guarantee was compared with its smaller sealed minimum, so Verify Round would have told the player it did not verify. It is compared with the greater of the two.

**The test page.** Its Crash flights come from a short fixed list, for showing the scene. They were always fictional.
