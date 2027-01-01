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
CREATE TABLE public.diamond_areas (area text, status text, detail text);
CREATE FUNCTION public.fn_ca_diamond_health() RETURNS TABLE (area text, status text, detail text) LANGUAGE sql STABLE AS $$ SELECT a.area, a.status, a.detail FROM public.diamond_areas a $$;
CREATE TABLE public.diamond_accounts (account text, difference numeric);
CREATE FUNCTION public.fn_ca_diamond_trial_balance(timestamptz) RETURNS TABLE (account text, difference numeric) LANGUAGE sql STABLE AS $$ SELECT a.account, a.difference FROM public.diamond_accounts a $$;
CREATE TABLE public.rake_finds (kind text, hand_id uuid, rake numeric, allowed numeric);
CREATE FUNCTION public.fn_rake_law_violations(interval) RETURNS TABLE (kind text, hand_id uuid, rake numeric, allowed numeric) LANGUAGE sql STABLE AS $$ SELECT r.kind, r.hand_id, r.rake, r.allowed FROM public.rake_finds r $$;
