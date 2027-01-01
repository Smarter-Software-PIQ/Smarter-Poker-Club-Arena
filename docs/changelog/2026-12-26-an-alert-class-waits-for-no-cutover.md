# An alert's class waits for no cutover

**Question.** A database change that needs a window waits for 17 to 20 minutes after an
engine cutover. Can that wait be shorter?

**What was measured.** 349 migrations reached main in the seven days to December 26.
73 already went at any minute, on the lane the owner opened on December 22 for changes the
engine never touches. The rest are held because the engine release is certified against a
copy of the database, and a change installed before the cutover makes that copy stale.

**The hold itself stays at 150 minutes.** It was 90 until November 25. In the four days
before that, four migrations merged 94 to 133 minutes ahead of a cycle and each one cost the
cycle its engine release. Certification runs still take 40 to 120 minutes, so a shorter hold
would bring that back.

**What changed.** The any-minute lane now also takes a migration that only files an alert
under a class (`smarter_private.reliability_alert_classes`): 9 of that week's held files
qualify. The engine never reads that table, and the law checks that
on every run. A file that also changes how alerts are taken in is still held.

Law: `tests/non-engine-migrations-skip-engine-cutover-wait.law.test.ts` (JavaScript and
Python give the same answer on every case).
