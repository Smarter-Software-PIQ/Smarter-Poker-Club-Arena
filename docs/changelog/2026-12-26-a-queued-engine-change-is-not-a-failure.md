# A queued engine change is not a failure

**Seen.** "The engine is running main" in the Production Integrity Audit failed at 1:21 AM on December 26, twenty minutes after the 1:00 AM cutover sealed cleanly. The audit had failed 48 times in a row since December 10.

**Why.** The engine is replaced every three hours, and the check allows for that. But it still used the daily rule: a change on main 30 minutes before a cycle must be live after it. A three-hourly candidate is certified on Backup first, one commit at a time, so that never happens. Of the 118 engine changes sealed in the three weeks before, the fastest took 103 minutes and the median 3 hours. The rule called 50 of them missing. A check that is red most of the time is one nobody reads, and it hid the audit's real findings.

**Fix.** A three-hourly change must be on main 100 minutes before a cycle to count for it, and is overdue when two such cycles have passed. Over the same 118 changes that names 11 instead of 50. The daily rule, and every refusal for an unreadable or foreign engine version, are unchanged.

**Stays fixed.** `tests/daily-engine-maintenance.law.test.ts` replays the December 26 merge: queued at 1:21 AM, overdue at 4:15 AM.
