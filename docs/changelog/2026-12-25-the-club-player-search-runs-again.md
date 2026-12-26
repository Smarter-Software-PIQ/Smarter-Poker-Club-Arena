# The club player search runs again, and two checks stop reading a refusal as a pass

**Player search (Agent Management).** Every search answered "The Search Could Not Run". `club_members` has two foreign keys to `profiles` (the member, and their agent), the select named neither, and PostgREST answers that with 300 PGRST201 and no rows. The select now names `club_members_profiles_fkey`.

**Why nobody knew.** `check-embed-relationships.mjs` asks production this exact question after every publish. It got the 300, 76 times in the 24 hours to 8:12 PM Chicago on December 25, and failed only on 400. It now fails on 300 too, and says so when an answer (5xx, throttle) judged nothing.

**Flash pool page.** Its live channel filtered `flash_pools` on `club_id`, a column the table does not have, so the database refused the channel on every visit. The filter came in with a database-load change (Wave 5), whose law pinned the text of the filter and not whether the table had the column. A pool belongs to no club; the filter is gone and that law now says so. The page stays parked.

**Hardening.** `tests/an-embed-names-its-foreign-key.law.test.ts` runs the real check against an API that answers 300, and reads the source for an unnamed embed. `tests/every-live-feed-can-fire.law.test.ts` now also refuses a filter on a column its table does not have.
