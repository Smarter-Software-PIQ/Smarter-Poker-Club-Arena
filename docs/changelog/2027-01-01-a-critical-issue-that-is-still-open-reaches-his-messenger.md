# A critical issue that is still open reaches his Messenger (2027-01-01)

**What was wrong.** On December 25 he wrote "IF ITS A CRITICAL ISSUE, IT SHOULD BE SENT TO MY MESSENGER INSIDE OF SMARTER POKER". The 8 AM message still listed critical money alerts and nothing else, cleared or not. #15208 carried the order and had been idle since December 30.

**What the seven mornings of December 26 to January 1 show.** 37 money alerts were due. 27 had cleared before 8 AM, 3 were waiting for their clearance to be confirmed and 1 of the other 7 was false. 19 issues of other classes were still open at 8 AM, and none was listed.

**The rule.** One function decides: a critical alert of any class that is not a drill, while it is still a problem. Recovered, closed and verifying are over (verifying means that its source has sent its all-clear; if it fires again it is back in the list). One that only went quiet stays. An alert whose money finding was read a second time and kept for the agents is not listed. Still one message a day from 8 AM, one push, six lines and "And N more."

**What keeps it fixed.** `tests/unit/theDailyListIsWhatIsStillWrong.pg.test.ts` replays the seven mornings before and after. The law `a-critical-issue-reaches-the-owners-messenger` fails when a later migration narrows the rule to money or lists what has cleared.
