-- Minimal estate for scripts/dev/test-diamond-spins-dead-versions-postgres.sh.
-- The three functions the migration drops are NOT declared here: the runner
-- extracts their latest declarations from supabase/migrations, so the md5 pins
-- in the migration are tested against the repository's own text.
DO $roles$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN CREATE ROLE anon NOLOGIN; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN CREATE ROLE authenticated NOLOGIN; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN CREATE ROLE service_role NOLOGIN; END IF;
END $roles$;
ALTER DEFAULT PRIVILEGES REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;

CREATE TABLE public.profiles (id uuid PRIMARY KEY);
CREATE TABLE public.user_lucky_wheel_spins (
  user_id uuid PRIMARY KEY REFERENCES public.profiles(id) ON DELETE CASCADE,
  total_spins integer DEFAULT 0,
  last_spin_date timestamptz,
  updated_at timestamptz DEFAULT now());
ALTER TABLE public.user_lucky_wheel_spins ENABLE ROW LEVEL SECURITY;
CREATE POLICY ulws_select_all ON public.user_lucky_wheel_spins FOR SELECT USING (true);
GRANT SELECT ON public.user_lucky_wheel_spins TO anon, authenticated;

CREATE TABLE public.diamond_wheel_release (singleton boolean PRIMARY KEY, enabled boolean, contract_version integer);
INSERT INTO public.diamond_wheel_release VALUES (true, true, 6);
CREATE TABLE public.wheel_segments (version integer, ord integer, label text);
INSERT INTO public.wheel_segments VALUES (1, 1, 'First Wheel');

CREATE TABLE public.wheel_spins (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), segment_version integer, outcome_ord integer DEFAULT 1, receipt_v2 jsonb, created_at timestamptz DEFAULT clock_timestamp());
CREATE TABLE public.crash_rounds (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), payout_version integer, status text, created_at timestamptz DEFAULT clock_timestamp());
CREATE TABLE public.diamond_choice_rounds (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), payout_version integer, status text, created_at timestamptz DEFAULT clock_timestamp());
CREATE TABLE public.plinko_drops (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), table_version integer, created_at timestamptz DEFAULT clock_timestamp());

INSERT INTO public.wheel_spins (segment_version, receipt_v2) VALUES
  (1, NULL), (1, NULL),
  (3, '{"ok":true,"contract_version":3}'), (4, '{"ok":true,"contract_version":4}'),
  (5, '{"ok":true,"contract_version":5}'), (6, '{"ok":true,"contract_version":6}'), (6, '{"ok":true,"contract_version":6}');
INSERT INTO public.crash_rounds (payout_version, status) VALUES (NULL,'crashed'),(4,'crashed'),(5,'cashed'),(6,'crashed'),(7,'cashed'),(7,'open');
INSERT INTO public.diamond_choice_rounds (payout_version, status) VALUES (NULL,'lost'),(4,'lost'),(5,'won'),(6,'lost'),(7,'won'),(8,'lost'),(9,'won'),(9,'open');
INSERT INTO public.plinko_drops (table_version) VALUES (2),(2),(2);

-- The doors, as stubs with production's signatures. A wheel answer is the
-- stored receipt when there is one, as in production.
CREATE FUNCTION public.fn_wheel_spin_result(s public.wheel_spins) RETURNS jsonb LANGUAGE sql STABLE AS
  $f$ SELECT COALESCE(s.receipt_v2, jsonb_build_object('ok', true, 'label',
        (SELECT g.label FROM public.wheel_segments g WHERE g.version = s.segment_version AND g.ord = s.outcome_ord))) $f$;
CREATE FUNCTION public.fn_crash_round_result(r public.crash_rounds) RETURNS jsonb LANGUAGE sql STABLE AS
  $f$ SELECT jsonb_build_object('ok', true, 'round_id', r.id) $f$;
CREATE FUNCTION public.fn_choice_result(r public.diamond_choice_rounds) RETURNS jsonb LANGUAGE sql STABLE AS
  $f$ SELECT jsonb_build_object('ok', true, 'id', r.id) $f$;
CREATE FUNCTION public.fn_plinko_drop_result(d public.plinko_drops) RETURNS jsonb LANGUAGE sql STABLE AS
  $f$ SELECT jsonb_build_object('ok', true, 'drop_id', d.id) $f$;
CREATE FUNCTION public.fn_diamond_bonus_replay(uuid) RETURNS jsonb LANGUAGE sql STABLE AS $f$ SELECT '{}'::jsonb $f$;
CREATE FUNCTION public.fn_wheel_award_receipt(uuid) RETURNS jsonb LANGUAGE sql STABLE AS $f$ SELECT '{}'::jsonb $f$;
CREATE FUNCTION public.fn_wheel_earned_prize_floor(uuid) RETURNS numeric LANGUAGE sql STABLE AS $f$ SELECT 0::numeric $f$;
CREATE FUNCTION public.fn_crash_return_ppm_v5(numeric, numeric) RETURNS bigint LANGUAGE sql IMMUTABLE AS $f$ SELECT 950000::bigint $f$;
CREATE FUNCTION public.fn_crash_v7_terms(numeric, numeric, numeric) RETURNS TABLE(return_cents bigint, bet_cents bigint) LANGUAGE sql IMMUTABLE AS $f$ SELECT 1::bigint, 1::bigint $f$;
CREATE FUNCTION public.fn_choice_road_coins_vn(integer, text, text, bigint, integer) RETURNS boolean[] LANGUAGE sql IMMUTABLE AS $f$ SELECT ARRAY[true] $f$;
CREATE FUNCTION public.fn_choice_road_end_v6(boolean[]) RETURNS integer LANGUAGE sql IMMUTABLE AS $f$ SELECT 1 $f$;
CREATE FUNCTION public.fn_choice_road_probability_v5(numeric[], integer, numeric) RETURNS numeric LANGUAGE sql IMMUTABLE AS $f$ SELECT 0.5::numeric $f$;
CREATE FUNCTION public.fn_diamond_bonus_minimum(numeric, integer) RETURNS numeric LANGUAGE sql IMMUTABLE AS $f$ SELECT 0::numeric $f$;
CREATE FUNCTION public.fn_wheel_v2_enabled() RETURNS boolean LANGUAGE sql STABLE AS $f$ SELECT true $f$;
CREATE FUNCTION public.fn_wheel_v2_welcome_spent(uuid) RETURNS boolean LANGUAGE sql STABLE AS $f$ SELECT false $f$;
