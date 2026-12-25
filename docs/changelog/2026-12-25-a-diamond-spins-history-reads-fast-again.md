# A Diamond Spins history reads fast again

**What happened.** Migration 20261224113124 strips the odds from every older wheel receipt and says it was checked. That was right, and slow: the 25 receipts a page asks for went from about 7 ms to 334 ms for a player with a long history.

**Why.** Two costs multiplied. `fn_wheel_spin_result` was one SQL statement, and the planner writes a subquery's expression out wherever its result is used, so every receipt was read, stripped and drawn again two or three times. And `fn_diamond_strip_odds` called itself for every value, down to each number and word.

**Now.** Each receipt is read, stripped and checked once. The stripping enters objects and arrays only, and drops an object's keys in one operation.

**The same answer.** The migration compares old and new on production's own receipts before it commits. The proof compares 22 production receipts and 4,000 other shapes byte for byte.

**Why no test caught it.** The harness proved what the answers say and never what they cost. The new proof counts function calls, so a slow machine changes nothing: it fails on the code before this one.
