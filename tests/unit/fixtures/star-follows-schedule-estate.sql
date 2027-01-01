-- The estate the star-forwarding migration reads. One star is already stranded.
CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
CREATE TABLE public.tournament_schedules(id uuid PRIMARY KEY, name text, club_id uuid, union_id uuid, active boolean);
CREATE TABLE public.player_lobby_favorites(user_id uuid, kind text, game_key text, active boolean, PRIMARY KEY(user_id, kind, game_key));
CREATE TABLE public.lobby_game_aliases(old_key text PRIMARY KEY, new_key text NOT NULL, reason text NOT NULL, created_at timestamptz DEFAULT now());
CREATE FUNCTION public.t_ok(p_ok boolean, p_what text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN IF p_ok IS NOT TRUE THEN RAISE EXCEPTION 'CASE FAILED: %', p_what; END IF; END $f$;
CREATE FUNCTION public.t_u(n int) RETURNS uuid LANGUAGE sql IMMUTABLE AS $f$
  SELECT ('00000000-0000-0000-0000-' || lpad(n::text, 12, '0'))::uuid $f$;
INSERT INTO tournament_schedules VALUES
  (t_u(1), 'Last Chance Six-Card PLO', t_u(900), t_u(800), false),
  (t_u(2), 'Last Chance Six-Card PLO', t_u(900), t_u(800), true),
  (t_u(3), 'Nobody Starred This', t_u(900), t_u(800), false),
  (t_u(4), 'Nobody Starred This', t_u(900), t_u(800), true);
INSERT INTO player_lobby_favorites VALUES (t_u(60), 'tournament', 'schedule:' || t_u(1), true);
