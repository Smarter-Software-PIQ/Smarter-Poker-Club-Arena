# The New Club Page Checks Its Own Caller

**Seen.** Telemetry Exposure, and with it the hourly audit, was red from 5:31 PM Central on January 1: a signed-in browser could run `fn_ca_new_club_progress`, and the scanner could not see it ask who was calling.

**Nothing was exposed.** It has always refused everybody but the platform owner. It asked through a helper in `smarter_private`, and the scanner follows helpers in `public` only.

**Now.** The function asks for the signed-in caller itself too. The scanner is not loosened and no exception is recorded. A test refuses the next owner page that asks only through that helper, before it merges.

**Also: a test that needed the network.** This change's first run failed on `a-migration-cannot-force-the-installers-claim-check`, which has nothing to do with it. That test read an old file with `git show`; CI's checkout leaves old files out, so git downloaded it mid-test, and the download stalled past 30 seconds. Its `catch` also hid a real failure of the rule. It now rebuilds the same bytes from the file in the tree and proves them by hash.
