-- 20261223153536_new_money_rows_land_on_one_warm_page.sql
-- @install-window: daily-maintenance
-- @locks: public.accounting_cash_rake_sources, public.accounting_tournament_fee_sources, public.ca_settlements, public.chip_ledger, public.game_management_events, public.rake_attributions, public.rake_records, public.tournament_participant_funding_receipts, public.tournament_refund_entitlements, public.wallet_transactions
-- @live-proof: (SELECT count(*) = 10 FROM pg_catalog.pg_attrdef d JOIN pg_catalog.pg_class c ON c.oid = d.adrelid WHERE c.relnamespace = 'public'::regnamespace AND pg_get_expr(d.adbin, d.adrelid) = 'smarter_private.fn_time_ordered_uuid()')
--
-- NEW MONEY ROWS LAND ON ONE WARM PAGE.
--
-- WHY. An add-on break serves one purchase at a time, so a big field is served only as fast as one purchase commits. On
-- 2026-12-22 the Nightly 35K closed its break with 300 of 670 entries unserved. Read during the 2026-12-23 15:33 UTC
-- break (170 samples of the purchase holding the event's lane, 146 ms each): 79% on CPU, 21% waiting for a data page
-- from disk. A rolled-back purchase then named the pages: about 43 index pages a purchase that were not in memory, and
-- more than half of them belong to indexes keyed by an id this database makes at random. chip_ledger.id is the key of
-- some fifteen receipt indexes, tournament_refund_entitlements.id of five, wallet_transactions.id of two. A random key
-- falls on a random page of an index of up to 1.3 GB, so nearly every one has to be fetched. Every buy-in, rake share
-- and hand settlement pays the same way.
--
-- WHAT. The ids these ten tables make for themselves now begin with the time in milliseconds, so new rows go to the
-- newest page of each index, which is always in memory. They stay uuids of version 4 shape, because several callers
-- accept nothing else, and keep 74 random bits. Only the column defaults change: a caller that names its own id is
-- unchanged, no row is rewritten, and no amount, key, receipt or lock rule changes.
--
-- WHAT IT DOES NOT CHANGE. hand_history ids (they travel in links), and indexes led by a player or a club.
--
-- LOCK. SET DEFAULT takes ACCESS EXCLUSIVE for the instant of a catalog write, no scan, so it waits for the 04:00 break.
--
-- ROLLBACK (as a new migration): SET DEFAULT gen_random_uuid() on the same ten columns.
BEGIN;
SET LOCAL lock_timeout = '1s';

DO $pre$
DECLARE v_n integer;
BEGIN
  SELECT count(*) INTO v_n
    FROM pg_catalog.pg_attrdef d
    JOIN pg_catalog.pg_class c ON c.oid = d.adrelid AND c.relnamespace = 'public'::regnamespace
    JOIN pg_catalog.pg_attribute a ON a.attrelid = c.oid AND a.attnum = d.adnum AND a.atttypid = 'uuid'::regtype
   WHERE pg_get_expr(d.adbin, d.adrelid) = 'gen_random_uuid()'
     AND (c.relname, a.attname) IN (
       ('accounting_cash_rake_sources','id'),
       ('accounting_tournament_fee_sources','id'),
       ('ca_settlements','id'),
       ('chip_ledger','id'),
       ('game_management_events','event_id'),
       ('rake_attributions','id'),
       ('rake_records','id'),
       ('tournament_participant_funding_receipts','id'),
       ('tournament_refund_entitlements','id'),
       ('wallet_transactions','id'));
  IF v_n <> 10 THEN
    RAISE EXCEPTION 'expected ten ids that default to gen_random_uuid(), found %; read them again first', v_n;
  END IF;
  -- Another role that inserts would be refused its own default.
  IF EXISTS (
    SELECT 1 FROM pg_catalog.pg_class c
      CROSS JOIN LATERAL aclexplode(c.relacl) x
     WHERE c.relnamespace = 'public'::regnamespace AND x.privilege_type = 'INSERT'
       AND x.grantee NOT IN (c.relowner, 'service_role'::regrole)
       AND c.relname IN (
         'accounting_cash_rake_sources', 'accounting_tournament_fee_sources', 'ca_settlements', 'chip_ledger',
         'game_management_events', 'rake_attributions', 'rake_records', 'tournament_participant_funding_receipts',
         'tournament_refund_entitlements', 'wallet_transactions')
  ) THEN
    RAISE EXCEPTION 'a role other than the owner and service_role inserts into these tables; grant it the id function first';
  END IF;
END
$pre$;

CREATE FUNCTION smarter_private.fn_time_ordered_uuid()
 RETURNS uuid
 LANGUAGE sql
 VOLATILE PARALLEL SAFE
 SET search_path TO 'pg_catalog'
AS $function$
  -- Six bytes of milliseconds, then gen_random_uuid()'s own version, variant and random bits.
  SELECT encode(overlay(uuid_send(gen_random_uuid())
           PLACING substring(int8send(floor(extract(epoch FROM clock_timestamp()) * 1000)::bigint) FROM 3)
           FROM 1 FOR 6), 'hex')::uuid
$function$;
-- A default runs as whoever inserts. Only the owner and service_role may insert into these ten tables (checked above).
REVOKE ALL ON FUNCTION smarter_private.fn_time_ordered_uuid() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION smarter_private.fn_time_ordered_uuid() TO service_role;

ALTER TABLE public.accounting_cash_rake_sources ALTER COLUMN id SET DEFAULT smarter_private.fn_time_ordered_uuid();
ALTER TABLE public.accounting_tournament_fee_sources ALTER COLUMN id SET DEFAULT smarter_private.fn_time_ordered_uuid();
ALTER TABLE public.ca_settlements ALTER COLUMN id SET DEFAULT smarter_private.fn_time_ordered_uuid();
ALTER TABLE public.chip_ledger ALTER COLUMN id SET DEFAULT smarter_private.fn_time_ordered_uuid();
ALTER TABLE public.game_management_events ALTER COLUMN event_id SET DEFAULT smarter_private.fn_time_ordered_uuid();
ALTER TABLE public.rake_attributions ALTER COLUMN id SET DEFAULT smarter_private.fn_time_ordered_uuid();
ALTER TABLE public.rake_records ALTER COLUMN id SET DEFAULT smarter_private.fn_time_ordered_uuid();
ALTER TABLE public.tournament_participant_funding_receipts ALTER COLUMN id SET DEFAULT smarter_private.fn_time_ordered_uuid();
ALTER TABLE public.tournament_refund_entitlements ALTER COLUMN id SET DEFAULT smarter_private.fn_time_ordered_uuid();
ALTER TABLE public.wallet_transactions ALTER COLUMN id SET DEFAULT smarter_private.fn_time_ordered_uuid();

-- @probe-for: smarter_private.fn_time_ordered_uuid
DO $probe$
DECLARE
  a uuid := smarter_private.fn_time_ordered_uuid();
  v_age numeric := extract(epoch FROM clock_timestamp()) * 1000
    - ('x' || left(replace(a::text, '-', ''), 12))::bit(48)::bigint;
BEGIN
  IF v_age NOT BETWEEN 0 AND 1000
     OR a::text !~ '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' THEN
    RAISE EXCEPTION 'the id does not carry the time in a version 4 shape: % (% ms)', a, v_age;
  END IF;
END $probe$;

COMMIT;
