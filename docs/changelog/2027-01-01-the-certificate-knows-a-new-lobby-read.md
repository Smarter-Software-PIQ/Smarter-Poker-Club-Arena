# The certificate knows a new lobby read

**Seen.** Post-Deploy E2E 53123178513 failed "fails closed on every directly linked platform-only console", twice: on `f983d589b` and again on `f0076ecaa`. The guard had blocked `POST /rest/v1/rpc/fn_club_private_details` (alert 371597). Players were not affected.

**Cause.** Two platform consoles send an ordinary player back to the lobby. Since #15648 the lobby reads each club's message and settings through that function. The certificate refuses every POST that is not on its reviewed list, and nobody had added this one.

**Fix.** It is on the list. Read in production on January 1: SQL, `STABLE`, one `SELECT`; `caller_may_read_club_details` is `STABLE` too.

**Why it will not come back the same way.** `tests/the-certificate-knows-what-the-lobby-asks.law.test.ts` follows the lobby page and the app shell to the database calls they reach and fails the pull request that adds one nobody has classified. It does not see parts loaded on demand.
