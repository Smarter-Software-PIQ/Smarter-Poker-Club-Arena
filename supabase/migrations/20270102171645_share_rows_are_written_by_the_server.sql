-- 20270102171645_share_rows_are_written_by_the_server.sql
--
-- SHARE ROWS ARE WRITTEN BY THE SERVER (2027-01-02)
--
-- Permission corrected. share_events records each share. The two server routes
-- that record one (share-count and share-to-feed) write with the service role
-- and let the database set the date. Browsers keep reading the table and no
-- longer write it. No row is changed. Two 10 Diamond shares are all it has ever
-- paid, and no share streak has been paid.
--
-- Proof: tests/unit/shareRowsAreWrittenByTheServer.pg.test.ts
--
-- @live-proof: NOT has_table_privilege('authenticated','public.share_events','INSERT') AND NOT has_table_privilege('authenticated','public.share_events','UPDATE') AND NOT has_table_privilege('authenticated','public.share_events','DELETE') AND NOT has_table_privilege('anon','public.share_events','INSERT') AND has_table_privilege('service_role','public.share_events','INSERT') AND NOT EXISTS (SELECT 1 FROM pg_policy WHERE polrelid='public.share_events'::regclass AND polname='share_events_insert_own')

BEGIN;

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '8s';

REVOKE INSERT, UPDATE, DELETE ON public.share_events FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.share_events TO service_role;
DROP POLICY IF EXISTS share_events_insert_own ON public.share_events;

COMMIT;
