# A critical issue that is still open reaches his Messenger (2027-01-01)

**What was wrong.** On December 25 he wrote "IF ITS A CRITICAL ISSUE, IT SHOULD BE SENT TO MY MESSENGER INSIDE OF SMARTER POKER". The 8 AM message still listed critical money alerts and nothing else, cleared or not. #15208 carried the order and had been idle since December 30.

**What the seven mornings of December 26 to January 1 show.** 37 money alerts were due. 27 had cleared before 8 AM, 3 were waiting for their clearance to be confirmed and 1 of the other 7 was false. 19 issues of other classes were still open at 8 AM, and none was listed.

**The rule.** One function decides: a critical alert of any class that is not a drill, while it is still a problem. Recovered, closed and verifying are over (verifying means that its source has sent its all-clear; if it fires again it is back in the list). One that only went quiet stays. An alert whose money finding was read a second time and kept for the agents is not listed. Still one message a day from 8 AM, one push, six lines and "And N more."

**Noise, fixed where it starts.** A daily check that failed once and found nothing waits for its second failure. One problem is one line. Each line says in words what stopped working and since when. A morning with nothing to tell no longer makes the first issue of the day an immediate message.

**The gap of December 29 and 30.** No alert was confirmed as cleared from December 29, 1:57 PM to December 30, 1:11 PM. Migration 20261229191500 moved `reliability_tick` into `sp_ca_minute_watch_dispatcher` and looked it up as `reliability_tick()`; the function has a default argument, so the lookup was empty and the step was skipped without an error. Migration 20261230180500 (#15186) looks up the full signature, and 20261230193000 (#15196) raises a critical alert when a step is missing. Pinned by `tests/minute-watch-dispatcher-and-low-chips-hardening.law.test.ts`.

**What keeps it fixed.** `tests/unit/theDailyListIsWhatIsStillWrong.pg.test.ts` replays the seven mornings before and after. The law `a-critical-issue-reaches-the-owners-messenger` fails when a later migration narrows the rule to money or lists what has cleared.
