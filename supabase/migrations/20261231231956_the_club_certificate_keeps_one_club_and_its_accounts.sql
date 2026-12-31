-- 20261231231956_the_club_certificate_keeps_one_club_and_its_accounts.sql
--
-- THE CLUB CERTIFICATE KEEPS ONE CLUB AND ITS ACCOUNTS (2026-12-31)
--
-- The standalone club certificate runs after every engine update, about seven
-- times a day. Each run opened a new private club with four new accounts and
-- retired them, and a retired club keeps its owner and its players of record
-- for good, so every run left one club and four accounts behind. It now runs
-- in one standing club with the same four accounts, which it empties at the
-- end of every run instead of retiring.
--
-- Three rules here were written for fixtures that end with their run:
--   the two stale inventories hand every reserved account older than 40 minutes
--     to the residue sweep, which retires its club. A standing account is not
--     residue and is no longer listed.
--   a certification club older than 162 minutes creates no scheduled events. In
--     the standing club the same 162 minutes run from the schedule, so a
--     recurring tournament the certificate creates runs, and one a dead run
--     left on still stops.
--
-- A standing account is a reserved certification account whose address starts
-- with ca-customization-cert-postdeploy-standing-. Every other reserved address
-- continues with a timestamp, so none becomes one by accident. Every rule that
-- keeps reserved accounts out of real clubs, figures and messages reads the
-- shared start of the address and is unchanged.
--
-- No row changes. Same signatures, owners and grants.
--
-- Regression: tests/unit/theClubCertificateKeepsOneClub.pg.test.ts.
--
-- @replaces-md5: public.fn_ca_stale_certification_accounts(timestamp with time zone)=45b60caea7181729d31ee47e4de11139
-- @replaces-md5: public.fn_ca_stale_certification_accounts_after(timestamp with time zone,timestamp with time zone,uuid)=eda5059ad3ecae137d68e325038e18e1
-- @replaces-md5: public.fn_ca_certification_schedule_past_its_run(uuid,timestamp with time zone)=c12be0752df076c56d742db1578fdc14
-- @live-proof: position('fn_ca_is_standing_certification_identity' in pg_get_functiondef('public.fn_ca_certification_schedule_past_its_run(uuid,timestamp with time zone)'::regprocedure)) > 0

BEGIN;

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '8s';

DO $pre$
BEGIN
  IF md5(pg_get_functiondef('public.fn_ca_stale_certification_accounts(timestamp with time zone)'::regprocedure))
     <> '45b60caea7181729d31ee47e4de11139' THEN
    RAISE EXCEPTION 'public.fn_ca_stale_certification_accounts(timestamp with time zone) is not the reviewed definition';
  END IF;
  IF md5(pg_get_functiondef('public.fn_ca_stale_certification_accounts_after(timestamp with time zone,timestamp with time zone,uuid)'::regprocedure))
     <> 'eda5059ad3ecae137d68e325038e18e1' THEN
    RAISE EXCEPTION 'public.fn_ca_stale_certification_accounts_after(timestamp with time zone,timestamp with time zone,uuid) is not the reviewed definition';
  END IF;
  IF md5(pg_get_functiondef('public.fn_ca_certification_schedule_past_its_run(uuid,timestamp with time zone)'::regprocedure))
     <> 'c12be0752df076c56d742db1578fdc14' THEN
    RAISE EXCEPTION 'public.fn_ca_certification_schedule_past_its_run(uuid,timestamp with time zone) is not the reviewed definition';
  END IF;
END $pre$;

CREATE OR REPLACE FUNCTION public.fn_ca_is_standing_certification_identity(p_user_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  SELECT EXISTS (
    SELECT 1 FROM public.profiles p
     WHERE p.id = p_user_id
       AND p.email LIKE 'ca-customization-cert-postdeploy-standing-%@example.invalid'
       AND NOT COALESCE(p.is_horse, false)
       AND NOT COALESCE(p.is_admin, false)
  )
$function$;

CREATE OR REPLACE FUNCTION public.fn_ca_stale_certification_accounts(p_before timestamp with time zone)
 RETURNS TABLE(id uuid, email text, created_at timestamp with time zone)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
 SET statement_timeout TO '8s'
AS $function$
 SELECT p.id, p.email::text, p.created_at
 FROM public.profiles p
 WHERE p.email LIKE 'ca-customization-cert-postdeploy-%@example.invalid'
   -- A standing account is kept between runs (20261231231956); it is not residue.
   AND p.email NOT LIKE 'ca-customization-cert-postdeploy-standing-%'
   AND p.created_at <= LEAST(p_before, now() - interval '40 minutes')
   -- A deleted profile has been through retirement (20261114185038); a
   -- retired one that is not deleted yet still needs the door (20261114192610).
   AND p.status IS DISTINCT FROM 'deleted'
 ORDER BY p.created_at, p.id LIMIT 21
$function$;

CREATE OR REPLACE FUNCTION public.fn_ca_stale_certification_accounts_after(p_before timestamp with time zone, p_after_created_at timestamp with time zone, p_after_id uuid)
 RETURNS TABLE(id uuid, email text, created_at timestamp with time zone)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
 SET statement_timeout TO '8s'
AS $function$
 SELECT p.id, p.email::text, p.created_at
 FROM public.profiles p
 WHERE p.email LIKE 'ca-customization-cert-postdeploy-%@example.invalid'
   -- A standing account is kept between runs (20261231231956); it is not residue.
   AND p.email NOT LIKE 'ca-customization-cert-postdeploy-standing-%'
   AND p.created_at <= LEAST(p_before, now() - interval '40 minutes')
   -- Same listing rule as fn_ca_stale_certification_accounts (20261114192610).
   AND p.status IS DISTINCT FROM 'deleted'
   -- Strictly after the last identity of the previous page; both NULL reads
   -- the first page.
   AND (p_after_created_at IS NULL OR p_after_id IS NULL
        OR (p.created_at, p.id) > (p_after_created_at, p_after_id))
 ORDER BY p.created_at, p.id LIMIT 21
$function$;

CREATE OR REPLACE FUNCTION public.fn_ca_certification_schedule_past_its_run(p_schedule_id uuid, p_at timestamp with time zone DEFAULT now())
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT EXISTS (
    SELECT 1
      FROM public.tournament_schedules s
      JOIN public.clubs c ON c.id = s.club_id
     WHERE s.id = p_schedule_id
       -- The certification stale floor: STALE_ACCOUNT_AGE_MS in
       -- scripts/ci/production-e2e-account.mjs (162 * 60_000). Pinned equal by
       -- tests/a-certification-fixture-spawns-only-during-its-run.law.test.ts.
       -- A standing club outlives its runs, so there a run is the age of the
       -- schedule it created (20261231231956).
       AND CASE WHEN public.fn_ca_is_standing_certification_identity(c.owner_id)
                THEN s.created_at ELSE c.created_at END <= p_at - interval '162 minutes'
       AND public.fn_ca_reserved_certification_identity(c.owner_id)
  )
$function$;

DO $post$
BEGIN
  IF md5(pg_get_functiondef('public.fn_ca_stale_certification_accounts(timestamp with time zone)'::regprocedure))
     <> 'bba6b2c1683d9eeed59e1476a118a883' THEN
    RAISE EXCEPTION 'installed: stale %', md5(pg_get_functiondef('public.fn_ca_stale_certification_accounts(timestamp with time zone)'::regprocedure));
  END IF;
  IF md5(pg_get_functiondef('public.fn_ca_stale_certification_accounts_after(timestamp with time zone,timestamp with time zone,uuid)'::regprocedure))
     <> 'a2e908f98db2f620f4cd2093aab7e986' THEN
    RAISE EXCEPTION 'installed: after %', md5(pg_get_functiondef('public.fn_ca_stale_certification_accounts_after(timestamp with time zone,timestamp with time zone,uuid)'::regprocedure));
  END IF;
  IF md5(pg_get_functiondef('public.fn_ca_certification_schedule_past_its_run(uuid,timestamp with time zone)'::regprocedure))
     <> '4bce08465b9d5aede3688b884de3f409' THEN
    RAISE EXCEPTION 'installed: past %', md5(pg_get_functiondef('public.fn_ca_certification_schedule_past_its_run(uuid,timestamp with time zone)'::regprocedure));
  END IF;
  IF md5(pg_get_functiondef('public.fn_ca_is_standing_certification_identity(uuid)'::regprocedure))
     <> 'a73fac08ebb38d3d6367b92fd1c07000' THEN
    RAISE EXCEPTION 'installed: is %', md5(pg_get_functiondef('public.fn_ca_is_standing_certification_identity(uuid)'::regprocedure));
  END IF;
END $post$;

REVOKE ALL ON FUNCTION public.fn_ca_stale_certification_accounts(timestamp with time zone) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_stale_certification_accounts(timestamp with time zone) TO service_role;
REVOKE ALL ON FUNCTION public.fn_ca_stale_certification_accounts_after(timestamp with time zone,timestamp with time zone,uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_stale_certification_accounts_after(timestamp with time zone,timestamp with time zone,uuid) TO service_role;
REVOKE ALL ON FUNCTION public.fn_ca_certification_schedule_past_its_run(uuid,timestamp with time zone) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_certification_schedule_past_its_run(uuid,timestamp with time zone) TO service_role;
REVOKE ALL ON FUNCTION public.fn_ca_is_standing_certification_identity(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_is_standing_certification_identity(uuid) TO service_role;

-- Reads only: an account and a schedule that do not exist are neither.
-- @probe-for: public.fn_ca_is_standing_certification_identity
-- @probe-for: public.fn_ca_stale_certification_accounts
-- @probe-for: public.fn_ca_stale_certification_accounts_after
-- @probe-for: public.fn_ca_certification_schedule_past_its_run
DO $probe$
BEGIN
  IF public.fn_ca_is_standing_certification_identity(gen_random_uuid())
     OR public.fn_ca_certification_schedule_past_its_run(gen_random_uuid(), now())
     OR EXISTS (SELECT 1 FROM public.fn_ca_stale_certification_accounts(now())
                 WHERE email LIKE 'ca-customization-cert-postdeploy-standing-%')
     OR EXISTS (SELECT 1 FROM public.fn_ca_stale_certification_accounts_after(now(), NULL, NULL)
                 WHERE email LIKE 'ca-customization-cert-postdeploy-standing-%') THEN
    RAISE EXCEPTION 'a standing certification account is read wrongly';
  END IF;
END $probe$;

COMMIT;
