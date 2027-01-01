# One missing log never hides what main breaks

`scripts/ci/pipeline-watch.mjs` tells a pull request when main is broken and not the pull request.

**What happened.** On January 1, 2027, from 10:26Z to 10:44Z, GitHub answered `HTTP 404` for one job log. All five
runs of "Say when main is broken, not the pull request" in that time ended `COULD NOT TELL (watchMain): gh: HTTP 404`
(53125439078, 53125919872, 53126061379, 53126531757, 53127349944). None of them answered for any pull request. The
message named neither the run nor the job, so which log was missing is not known. At 11:09Z every log of that window
could be read.

**Cause.** `watchMain` read the runs in one chain, so the first log it could not get ended the whole question. Each run
stays in its list for 20 minutes, so every later event met the same log. `watchLeftRed` read its logs the same way.

**Fix.**

- A run that cannot be read is named, with its job, and skipped. The others are judged, recorded and told.
- A skipped run counts as one that may have passed the test, so main is never named because something was missing.
- More than a quarter unread still ends `COULD NOT TELL`, after what was read is recorded. `watchChance` has the same rule.
- A pull request left red is announced without its tests, with the reason in `unread`.

**Recurrence.** `WorkflowRedOnMain` reports this workflow to the alert store when it stays red on main.

Law: `tests/the-pipeline-says-what-is-wrong-with-it.law.test.ts`.
