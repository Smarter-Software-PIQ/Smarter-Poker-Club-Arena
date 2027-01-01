# The Monday close is judged when it is finished (2027-01-01)

**What was wrong.** On Monday December 28 at 4:37 AM Central the close check told him "Club rakeback documents total 0.00 but the union-to-clubs round paid 262,248.51", and at 5:07 AM that it matched.

**Nothing was wrong that morning.** The players were paid at 4:26. The four clubs' documents were delivered at 4:38:00 (`accounting_invoice_deliveries`), one minute after the check read 0.00. The close finished at 8:17 AM (`union_accounting_runs`). On December 7, 14 and 21 the documents went out at 4:12, before the first check, so it had never shown.

**Why it broke.** The check started when the players were paid, which is the third step of the close and not its end. 20261229141500 made it wait for a run of each member club. A club in a union has no run of its own, so that wait always lasted its full two hours and then judged an unfinished close all the same.

**The fix.** Nothing is compared until the union's own run for the week is complete. A close that is not complete at 10 AM is itself a finding, and the only one, and it says which steps are done. What does not add up is filed as a money finding: the gate reads the same check again 30 seconds later. The message that it matches now is gone. The notice that the check itself has not run takes the same door.

**What keeps it fixed.** `tests/unit/theMondayCloseIsJudgedWhenFinished.pg.test.ts` runs that Monday on the functions of that day (two messages), on those production held (one, at 6:07 if the documents are late) and on the fixed ones (none).

# A report never repeats what the door held (2027-01-01)

**What was wrong.** Three reports went round the door. The 8 AM money summary (17 sent since December 1) lists every critical money alert, so it repeated the false Monday check on December 28 and the false promo leak and Diamond balance on January 1. The nightly attestation (32 sent) said "all green" 14 times and "attention needed" 18 times, which was a count of open incidents, proven or not. The weekly close receipt he asked for (4:30 AM on Mondays, installed on December 28 and first due on January 4) calls any close that is not complete one that "Needs Attention"; on the last four Mondays the close was complete at 4:47, 4:52, 4:34 and 8:17 AM, so it would have been wrong each time.

**The fix.** The 8 AM list leaves out a finding the door kept for the agents, its mirror and the agents' alert beside it. What was sent, what still waits and what never came to the door stays in it. The attestation files a finding when a ledger write failed, the chain is broken or chips moved unclassified, and is otherwise silent. The receipt is sent once per union and week, at the first half hour after the union's run is complete, with the week's totals: net union receivable, promo offsets, Horse rakeback and agent commission. It waits for a difference the gate has not decided, and then says it in the words of the finding. It never says that all is well. The last four Mondays replay to one receipt each, and their totals equal the stored documents.

**What keeps it fixed.** `tests/unit/aReportNeverRepeatsWhatTheDoorHeld.pg.test.ts` and the law of the one door. Fifteen functions said something about money past the door; eleven do now.
