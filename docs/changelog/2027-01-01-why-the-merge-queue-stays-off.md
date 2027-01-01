# Why the merge queue stays off (2027-01-01)

The code for the queue is on main and was rehearsed on a throwaway branch. It was not switched on.

**Measured.** 12 of the last 52 finished scheduled full runs of `ci.yml` on main failed (23%). In a queue each failed entry is removed and every entry behind it is rebuilt, so at this rate the queue would add heavy runs.

**What lowers it.** #15499 and #15535 measure speed tests alone instead of beside other tests, #15496 starts test databases as production does, and #15659 pins fixtures that had grown a year old. No limit was raised.

**Also open before a switch-on:** an engine migration can rarely finish a queue run inside its window (`docs/MERGE-QUEUE-READINESS.md`, section 4).
