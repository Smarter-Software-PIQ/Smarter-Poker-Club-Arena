-- The three definitions as installed in production before 20261231231956.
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
       AND c.created_at <= p_at - interval '162 minutes'
       AND public.fn_ca_reserved_certification_identity(c.owner_id)
  )
$function$;
