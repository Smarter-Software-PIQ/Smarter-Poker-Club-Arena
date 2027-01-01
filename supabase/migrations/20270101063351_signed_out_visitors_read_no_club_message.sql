-- 20270101063351_signed_out_visitors_read_no_club_message.sql
--
-- SIGNED-OUT VISITORS READ NO CLUB MESSAGE OR SETTINGS (2027-01-01)
--
-- clubs answers everybody about every club, which the join page, club search and
-- the invitation need. With the name and the picture it also gave a signed-out
-- visitor the message a club writes to its members and its settings. No signed-out
-- read of these four columns is on record (pg_stat_statements: the only signed-out
-- read of clubs asks for id), and no signed-out page names them.
--
-- Signed-in accounts keep the columns for now: the app already on phones names
-- them in the reads that open a club, and such a read fails whole. 20270101063252
-- gives the app its own door to them, and this waits for those phones.
--
-- clubs is a table every hand reads, so this is installed while the floor is frozen.
--
-- @install-window: daily-maintenance
-- @locks: public.clubs
--
-- Regression: tests/unit/theLastGapsBetweenClubs.pg.test.ts.
--
-- @live-proof: NOT has_column_privilege('anon', 'public.clubs', 'settings', 'SELECT') AND has_column_privilege('authenticated', 'public.clubs', 'settings', 'SELECT')

BEGIN;

SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '5s';

REVOKE SELECT (lobby_message, lobby_message_updated_at, message_revision, settings) ON public.clubs FROM anon;

DO $post$
BEGIN
  IF has_column_privilege('anon', 'public.clubs', 'settings', 'SELECT')
     OR has_column_privilege('anon', 'public.clubs', 'lobby_message', 'SELECT')
     OR NOT has_column_privilege('authenticated', 'public.clubs', 'settings', 'SELECT')
     OR NOT has_column_privilege('anon', 'public.clubs', 'description', 'SELECT') THEN
    RAISE EXCEPTION 'the club columns are not as intended';
  END IF;
END $post$;

COMMIT;
