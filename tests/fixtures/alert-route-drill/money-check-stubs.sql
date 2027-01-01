-- The checks a money finding comes from, each reading a table the test writes.
-- Loaded after writer-stubs.sql. The sweep itself is the installed one.
CREATE TABLE public.test_accounts (id uuid PRIMARY KEY);
CREATE FUNCTION public.fn_ca_is_fixture_account(p uuid) RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT EXISTS (SELECT 1 FROM public.test_accounts t WHERE t.id = p) $$;
CREATE FUNCTION public.fn_ca_reserved_certification_identity(p uuid) RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT public.fn_ca_is_fixture_account(p) $$;
CREATE FUNCTION smarter_private.fn_accounting_party_is_certification_only(p_kind text, p_id uuid) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT EXISTS (SELECT 1 FROM public.clubs c JOIN public.test_accounts t ON t.id = c.owner_id WHERE p_kind = 'club' AND c.id = p_id) $$;
CREATE TABLE public.sweep_finds (check_name text, found jsonb);
CREATE FUNCTION public.fn_ca_absent_tournament_players(integer) RETURNS TABLE (tournament_id uuid, absent_players integer, prize_held numeric) LANGUAGE sql STABLE AS $$
  SELECT (f.found ->> 'tournament_id')::uuid, (f.found ->> 'absent_players')::integer, (f.found ->> 'prize_held')::numeric FROM public.sweep_finds f WHERE f.check_name = 'fn_ca_absent_tournament_players' $$;
CREATE FUNCTION public.fn_ca_jackpot_payout_check(integer) RETURNS TABLE (payout_id uuid, user_id uuid, problem text, owed numeric, found numeric) LANGUAGE sql STABLE AS $$
  SELECT NULL::uuid, (f.found ->> 'user_id')::uuid, f.found ->> 'problem', (f.found ->> 'owed')::numeric, (f.found ->> 'found')::numeric FROM public.sweep_finds f WHERE f.check_name = 'fn_ca_jackpot_payout_check' $$;
CREATE TABLE public.ca_diamond_snapshots (taken_at timestamptz);
-- The base is chosen as the installed report chooses it: the first snapshot inside
-- the window, else the newest before it. A break older than the base is not seen.
CREATE TABLE public.diamond_accounts (account text, difference numeric);
CREATE TABLE public.diamond_breaks (account text, amount numeric, at timestamptz);
CREATE FUNCTION public.fn_ca_diamond_trial_balance(p_since timestamptz) RETURNS TABLE (account text, difference numeric) LANGUAGE sql STABLE AS $$
  SELECT a.account, a.difference + COALESCE((SELECT sum(b.amount) FROM public.diamond_breaks b WHERE b.account = a.account AND b.at > COALESCE(
      (SELECT min(s.taken_at) FROM public.ca_diamond_snapshots s WHERE s.taken_at >= p_since),
      (SELECT max(s.taken_at) FROM public.ca_diamond_snapshots s WHERE s.taken_at < p_since), '-infinity')), 0)
    FROM public.diamond_accounts a $$;
CREATE TABLE public.diamond_areas (area text, status text, detail text);
CREATE FUNCTION public.fn_ca_diamond_health() RETURNS TABLE (area text, status text, detail text) LANGUAGE sql STABLE AS $$
  SELECT a.area, a.status, a.detail FROM public.diamond_areas a
  UNION ALL
  SELECT 'trial balance', CASE WHEN count(*) FILTER (WHERE x.difference <> 0) > 0 THEN 'critical' ELSE 'ok' END, ''
    FROM public.fn_ca_diamond_trial_balance(least(now() - interval '75 minutes', COALESCE((SELECT max(s.taken_at) FROM public.ca_diamond_snapshots s), now() - interval '75 minutes'))) x $$;
CREATE TABLE public.rake_finds (kind text, hand_id uuid, rake numeric(18,2), allowed numeric(18,2));
CREATE FUNCTION public.fn_rake_law_violations(interval) RETURNS TABLE (kind text, hand_id uuid, rake numeric, allowed numeric) LANGUAGE sql STABLE AS $$ SELECT r.kind, r.hand_id, r.rake, r.allowed FROM public.rake_finds r $$;
CREATE FUNCTION public.fn_ca_weekly_payout_check(integer) RETURNS TABLE (scope_id uuid, club_id uuid, payee uuid, problem text, owed numeric, found numeric) LANGUAGE sql STABLE AS $$
  SELECT (f.found ->> 'scope_id')::uuid, (f.found ->> 'club_id')::uuid, (f.found ->> 'payee')::uuid, f.found ->> 'problem', (f.found ->> 'owed')::numeric, (f.found ->> 'found')::numeric FROM public.sweep_finds f WHERE f.check_name = 'fn_ca_weekly_payout_check' $$;
CREATE FUNCTION public.fn_ca_lightning_stack_check(p_hours integer DEFAULT 3) RETURNS TABLE (pool_session_id uuid, player_id uuid, problem text, owed numeric, found numeric) LANGUAGE sql STABLE AS $$
  SELECT (f.found ->> 'pool_session_id')::uuid, (f.found ->> 'player_id')::uuid, f.found ->> 'problem', (f.found ->> 'owed')::numeric, (f.found ->> 'found')::numeric FROM public.sweep_finds f
   WHERE f.check_name = 'fn_ca_lightning_stack_check' AND (f.found ->> 'exited_at')::timestamptz > now() - make_interval(hours => p_hours) $$;
