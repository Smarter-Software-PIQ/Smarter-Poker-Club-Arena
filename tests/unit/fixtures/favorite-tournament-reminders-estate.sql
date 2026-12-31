-- The smallest estate the tournament reminder functions read, for
-- tests/unit/aFavoritedTournamentPushesThreeMinutesBefore.pg.test.ts.
-- Columns are the production columns those functions name, nothing more.
CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
CREATE TABLE public.clubs(id uuid PRIMARY KEY, name text, union_id uuid);
CREATE TABLE public.club_members(club_id uuid, user_id uuid, is_active boolean DEFAULT true,
  status text DEFAULT 'active', membership_lifecycle_status text DEFAULT 'active');
CREATE TABLE public.tournaments(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), name text, club_id uuid,
  union_id uuid, schedule_id uuid, satellite_target_id uuid, tournament_type text, format_contract text,
  max_players int, status text, game_type text, start_time timestamptz, parent_tournament_id uuid,
  day_number int, guaranteed_prize numeric, buy_in_amount numeric, buy_in_fee numeric, free_buy boolean);
CREATE TABLE public.tournament_players(tournament_id uuid, user_id uuid, status text);
CREATE TABLE public.push_subscriptions(user_id uuid, is_active boolean);
CREATE TABLE public.push_outbox(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), recipient_user_id uuid,
  title text, body text, url text, tag text, status text DEFAULT 'pending', attempts int DEFAULT 0,
  failure_reason text, related_entity_id uuid, event text, created_at timestamptz DEFAULT now(),
  sent_at timestamptz, claimed_at timestamptz);
CREATE TABLE public.tournament_reminder_receipts(tournament_id uuid, recipient_user_id uuid,
  scheduled_start_at timestamptz, stage text, outcome text, outbox_id uuid UNIQUE,
  created_at timestamptz DEFAULT now(),
  PRIMARY KEY(tournament_id, recipient_user_id, scheduled_start_at, stage));
CREATE TABLE public.player_lobby_favorites(user_id uuid, kind text, game_key text, club_id uuid,
  label text, active boolean, revision bigint, PRIMARY KEY(user_id, kind, game_key));
CREATE TABLE public.lobby_game_aliases(old_key text, new_key text);
CREATE TABLE public.table_seats(user_id uuid, left_at timestamptz);
-- public.fn_lobby_tournament_key as installed (pg_get_functiondef, 2026-12-31).
CREATE FUNCTION public.fn_lobby_tournament_key(t tournaments) RETURNS text LANGUAGE sql STABLE AS $f$
  SELECT CASE
    WHEN t.schedule_id IS NOT NULL THEN 'schedule:' || t.schedule_id::text
    WHEN t.satellite_target_id IS NOT NULL THEN
      'satellite:' || coalesce(
        (SELECT CASE WHEN tt.schedule_id IS NOT NULL THEN 'schedule:' || tt.schedule_id::text
                     ELSE 'tournament:' || tt.id::text END
           FROM public.tournaments tt WHERE tt.id = t.satellite_target_id),
        'tournament:' || t.satellite_target_id::text)
      || ':' || upper(coalesce(t.tournament_type, ''))
      || ':' || coalesce(t.format_contract::text, '')
      || ':' || coalesce(t.max_players::text, '')
    WHEN upper(coalesce(t.tournament_type, '')) IN ('SNG', 'SPIN')
      AND coalesce(t.format_contract::text, '') IN ('sng-v1', 'spin-v1') THEN
      'board:' || coalesce(t.club_id::text, '') || ':' || coalesce(t.union_id::text, '')
      || ':' || upper(t.tournament_type) || ':' || btrim(t.name)
    ELSE 'tournament:' || t.id::text
  END
$f$;
CREATE FUNCTION public.t_ok(p_ok boolean, p_what text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF p_ok IS NOT TRUE THEN RAISE EXCEPTION 'CASE FAILED: %', p_what; END IF;
END $f$;
CREATE FUNCTION public.t_u(n int) RETURNS uuid LANGUAGE sql IMMUTABLE AS $f$
  SELECT ('00000000-0000-0000-0000-' || lpad(n::text, 12, '0'))::uuid $f$;
