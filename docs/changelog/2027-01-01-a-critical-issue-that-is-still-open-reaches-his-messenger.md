# A critical issue that is still open reaches his Messenger (2027-01-01)

**What was wrong.** On December 25 he wrote "IF ITS A CRITICAL ISSUE, IT SHOULD BE SENT TO MY MESSENGER INSIDE OF SMARTER POKER". The 8 AM message still listed critical money alerts and nothing else, cleared or not. #15208 carried the order and had been idle since December 30.

**What the seven mornings of December 26 to January 1 show.** 37 money alerts were due. 27 had cleared before 8 AM, 3 were waiting for their clearance to be confirmed and 1 of the other 7 was false. 19 issues of other classes were still open at 8 AM, and none was listed.

**The rule.** One function decides: a critical alert of any class that is not a drill, while it is still a problem. Recovered, closed and verifying are over (verifying means that its source has sent its all-clear; if it fires again it is back in the list). One that only went quiet stays. An alert whose money finding was read a second time and kept for the agents is not listed. Still one message a day from 8 AM, one push, six lines and "And N more."

**Noise, fixed where it starts.** A daily check that failed once and found nothing waits for its second failure. One problem is one line. Each line says in words what stopped working and since when. A morning with nothing to tell no longer makes the first issue of the day an immediate message.

**The gap of December 29 and 30.** No alert was confirmed as cleared from December 29, 1:57 PM to December 30, 1:11 PM. Migration 20261229191500 moved `reliability_tick` into `sp_ca_minute_watch_dispatcher` and looked it up as `reliability_tick()`; the function has a default argument, so the lookup was empty and the step was skipped without an error. Migration 20261230180500 (#15186) looks up the full signature, and 20261230193000 (#15196) raises a critical alert when a step is missing. Pinned by `tests/minute-watch-dispatcher-and-low-chips-hardening.law.test.ts`.

**What keeps it fixed.** `tests/unit/theDailyListIsWhatIsStillWrong.pg.test.ts` replays the seven mornings before and after. The law `a-critical-issue-reaches-the-owners-messenger` fails when a later migration narrows the rule to money or lists what has cleared.

**A closed room is for the agents.** Club JAQK is not active and has Club Commander switched off, and still receives tournaments. A problem in such a room is not listed. The rule reads the room's own row, never its name or number. A room that cannot be read is told, and a real room's problem is named before any other.

**What keeps people out goes at once** (20270101213000). The Facebook sign-in check, the check that opens a table and the one that signs in to Club Commander reached nobody at once: no page kind knew them, and what the Open Claw dispatcher calls a page is a row in the operational inbox. They now take the same path as a stopped game, once per episode and with no all-clear. Opening a table is raised after three failures five minutes apart, because two would fire on every engine break. Facebook needs two failures in the same run (World Hub). Each name is first tried in silence for 24 hours, and that day begins at the install: a trial that begins with the first alert would have kept the first closed door from him.

**The 7.44 chips of December 30.** They were sent because nothing could read that check a second time. Since 20261230232826 the recount files that morning's case as a warning. What was left was a critical filed when its comparison fails once, and that still went out at once. The door now reads the recount and its comparison again, out of the installed recount. The limit is unchanged.

**A proof that failed at random.** `test-a-tournament-counts-in-the-week-it-starts.py` took its clubs' numbers from the column default, a random five digit number, and a club that drew a taken one was dropped without an error. They are numbered now.
