# A publisher run that ships nothing no longer runs sixteen test machines

**What was slow.** When several merges land together, a client change waited for
machines. On December 25 at 11:47, 11:54 and 11:55 PM Chicago three merges that
changed no client (#14535, #14534, #14536) each started all sixteen client test
machines. Their machines waited up to 338 seconds to start, and the Micro Tasks
client change at 12:11 AM (#14538) then waited up to 218 seconds behind the
backlog and took 767 seconds. The next publish, with no backlog, took 501.
Of the last 50 push runs, 12 kept the client players already had and 11 of
those ran the full suite.

**How it got that way.** Keeping the current client was added as a shorter path
through the same workflow. It dropped the build and the upload. The tests stayed,
because the kept run's receipt was also allowed to move the point the next
publication compares from.

**The change.** `client-tests` does not start when admission says `publish=false`.
The run still proves and records that both origins serve the same client.

**Why it is safe.** No bundle ships from such a run. The next publication still
tests these commits: `publisher-ui-selection-base.mjs` moves its comparison base
only to a run whose sixteen shards all passed, and a skipped matrix is none. The
last 45 failed publishes include 3 where such a run's tests failed; the next
client publication would have failed on the same test.

**What else would have broken.** A skipped matrix is reported under its bare name,
`client-publication / client-tests`. Post-Deploy E2E did not know that name for a
run cancelled while it waited for the lock, and would have raised a false failure.

Pinned by `tests/a-run-that-ships-nothing-tests-nothing.law.test.ts` (which
evaluates the workflows' own conditions), and by cases in
`postDeployGateCancelledPublisher`, `publicationTransaction` and
`publisher-ui-selection-base`.
