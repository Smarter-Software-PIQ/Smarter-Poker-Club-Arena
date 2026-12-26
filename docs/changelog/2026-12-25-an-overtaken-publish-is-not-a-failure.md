# A publish overtaken by a newer one is not a failure

**Seen.** Publisher 51899837026 (10:58 PM Chicago) failed and raised the critical `PostDeployVerificationIncomplete` alert. Club Create Certification 51900539240 failed minutes later. Publisher 51903327802 (11:31 PM) failed on one client test. Nothing was wrong with the site in any of the three.

Post-Deploy E2E 51904404271 (11:41 PM) failed the same way one step later: the retention had passed, and the newer client arrived before the browser checks started.

**Why.**

- **Overtaken.** An engine-only merge publishes no client; it confirms the client already on the origin. While it waited, a later commit that contains it was published. It found the origin changed and failed.
- **A new job nobody told the certificate about.** A gateway-only publish stands Club Create Certification down only when every client job is known and untouched. The client undo job (#14438) was added to the publisher and not to that list.
- **A test that failed by chance.** It looked for `555` anywhere in a reply that holds random ids.

**Fix.** When both origins serve one later main commit that contains this one, the retention ends green with a named step, and both certificates read it as nothing published. The Post-Deploy gate now stands down in the later case too, using the rule Club Create Certification already had. The undo job is on the list. The test ignores ids and times.

**Stays fixed.** `tests/operations/an-overtaken-publish-is-not-a-failure.test.mjs` replays the run, and refuses every nearby shape: an origin without this commit, a half-moved origin, a real retention, a client job that ran, an unknown job.
