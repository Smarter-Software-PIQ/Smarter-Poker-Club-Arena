-- 20270101041527_only_a_clubs_players_reach_its_games.sql
--
-- ONLY A CLUB'S PLAYERS REACH ITS GAMES (2026-12-31)
--
-- Found by asking every read and every door in the database, as a signed-in
-- account in no club, about one private standalone club. Row security on tables
-- and tournaments already keeps a club's games to its members. These functions
-- run past row security and did not ask:
--
--  * fn_seat_club_for_user: a player who was not in a standalone club was charged
--    from his wallet in ANOTHER club and seated at its cash table, so one club's
--    chips could be won in another. Nobody had done it (no such seat in 120 days).
--  * fn_set_club_rules, fn_update_table_bomb_settings, fn_request_manual_bomb_pot:
--    somebody with no row in the club has no role, "not (owner or role in staff)"
--    is then unknown, and an unknown test does not refuse. Any signed-in account
--    could rewrite any club's rules and change or start a bomb pot at its tables.
--    fn_launch_table_from_template let staff who had left open tables.
--  * fn_ca_entry_scope_ok: a membership still waiting for approval, or one that
--    had ended, could enter the club's free tournaments.
--  * fn_cash_game_join, fn_table_waitlist_join: an outsider could take a place on
--    the waiting list, and hold a chair, in any club that is not private.
--  * fn_cash_game_lobby answered who is seated and for how much;
--    fn_diamond_game_floor who won and how much; fn_wheel_state,
--    fn_diamond_game_state and fn_spin_owner_state the club's bank and reserve;
--    fn_ca_tournament_prize_funding its entry money and fees, signed in or not;
--    fn_lightning_pool_status and fn_spin_tier_availability the rest.
--  * fn_community_search listed the games of clubs that are not public.
--  * ca_can_view_club counted an unanswered join request as a member, and with it
--    the club's activity, rake, games and player board. fn_promo_vault_visible,
--    fn_ca_can_review_integrity and ca_promo_vault_grant let
--    other ended or waiting memberships through.
--  * four helpers told any account which club any other account plays in.
--
-- One question now answers for all of them: smarter_private.caller_may_see_club.
-- Members, union players and the Diamond Arena see what they saw. No row changes.
--
-- Regression: tests/unit/onlyAClubsPlayersReachItsGames.pg.test.ts.
--
-- @replaces-md5: public.fn_seat_club_for_user(uuid,uuid,uuid)=821ddcdf4478a6cc6355499fd15e2b32
-- @replaces-md5: public.fn_ca_entry_scope_ok(uuid,uuid)=22e286701d8e4ce9a256efb74ae1dbb5
-- @replaces-md5: public.fn_table_waitlist_join(uuid)=56af0488cef7381b8c99b7ee487f6bc6
-- @replaces-md5: public.fn_cash_game_join(uuid)=0bf8b5610c620ad6a4fae80030fb7a3b
-- @replaces-md5: public.fn_cash_game_lobby(uuid)=84e691e70d43e333b11053473b032aa8
-- @replaces-md5: public.fn_diamond_game_floor(uuid,integer)=7a4165893c853995053036994f7591fa
-- @replaces-md5: public.fn_wheel_state(uuid)=8e75d553282fab605e988474a2e948e4
-- @replaces-md5: public.fn_diamond_game_state(uuid,text)=c94dfcfff47f40d9eae23c53c106a77f
-- @replaces-md5: public.fn_spin_owner_state(uuid)=ba008f6a64b967bbac07c1ee13def37e
-- @replaces-md5: public.fn_spin_tier_availability()=14e66ca76ab442d0cd0fe08dd8817150
-- @replaces-md5: public.fn_lightning_pool_status(uuid)=6343609223db5145447ebfc4909fa2f7
-- @replaces-md5: public.fn_ca_tournament_prize_funding(uuid)=152c5f4fb03c218aafade411f491c253
-- @replaces-md5: public.fn_community_search(text,text,integer)=c230dba7af0b0fb736d271dba75bbd58
-- @replaces-md5: public.ca_can_view_club(uuid)=0fa2974fd5b8d2b3b8089a1c172cbd7a
-- @replaces-md5: public.fn_ca_can_review_integrity(uuid)=467eefb60b03c014b554e68b5f0bc789
-- @replaces-md5: public.fn_set_club_rules(uuid,text)=153fe3fb1bd153179d9be0826f90d10c
-- @replaces-md5: public.ca_promo_vault_grant(uuid,text,uuid,integer,text,uuid)=609100591a32ac6347a5ec4c9601528f
-- @replaces-md5: public.fn_promo_vault_visible(uuid)=7e8782ec40764f999a3ebe19ed268554
-- @replaces-md5: public.fn_update_table_bomb_settings(uuid,jsonb)=90eb0aee3a028d2a1f8cbcc64754b5e6
-- @replaces-md5: public.fn_request_manual_bomb_pot(uuid)=922484ef9f907b2297e145dad69076a8
-- @replaces-md5: public.fn_launch_table_from_template(uuid)=7d05917680ba1a9e3a18a7cc3d41ac3e
-- @live-proof: to_regprocedure('smarter_private.caller_may_see_club(uuid)') IS NOT NULL AND position('v_cash' in pg_get_functiondef('public.fn_seat_club_for_user(uuid,uuid,uuid)'::regprocedure)) > 0

BEGIN;

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '8s';

DO $pre$
DECLARE r record;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('public.fn_seat_club_for_user(uuid,uuid,uuid)', '821ddcdf4478a6cc6355499fd15e2b32'),
    ('public.fn_ca_entry_scope_ok(uuid,uuid)', '22e286701d8e4ce9a256efb74ae1dbb5'),
    ('public.fn_table_waitlist_join(uuid)', '56af0488cef7381b8c99b7ee487f6bc6'),
    ('public.fn_cash_game_join(uuid)', '0bf8b5610c620ad6a4fae80030fb7a3b'),
    ('public.fn_cash_game_lobby(uuid)', '84e691e70d43e333b11053473b032aa8'),
    ('public.fn_diamond_game_floor(uuid,integer)', '7a4165893c853995053036994f7591fa'),
    ('public.fn_wheel_state(uuid)', '8e75d553282fab605e988474a2e948e4'),
    ('public.fn_diamond_game_state(uuid,text)', 'c94dfcfff47f40d9eae23c53c106a77f'),
    ('public.fn_spin_owner_state(uuid)', 'ba008f6a64b967bbac07c1ee13def37e'),
    ('public.fn_spin_tier_availability()', '14e66ca76ab442d0cd0fe08dd8817150'),
    ('public.fn_lightning_pool_status(uuid)', '6343609223db5145447ebfc4909fa2f7'),
    ('public.fn_ca_tournament_prize_funding(uuid)', '152c5f4fb03c218aafade411f491c253'),
    ('public.fn_community_search(text,text,integer)', 'c230dba7af0b0fb736d271dba75bbd58'),
    ('public.ca_can_view_club(uuid)', '0fa2974fd5b8d2b3b8089a1c172cbd7a'),
    ('public.fn_ca_can_review_integrity(uuid)', '467eefb60b03c014b554e68b5f0bc789'),
    ('public.fn_set_club_rules(uuid,text)', '153fe3fb1bd153179d9be0826f90d10c'),
    ('public.ca_promo_vault_grant(uuid,text,uuid,integer,text,uuid)', '609100591a32ac6347a5ec4c9601528f'),
    ('public.fn_promo_vault_visible(uuid)', '7e8782ec40764f999a3ebe19ed268554'),
    ('public.fn_update_table_bomb_settings(uuid,jsonb)', '90eb0aee3a028d2a1f8cbcc64754b5e6'),
    ('public.fn_request_manual_bomb_pot(uuid)', '922484ef9f907b2297e145dad69076a8'),
    ('public.fn_launch_table_from_template(uuid)', '7d05917680ba1a9e3a18a7cc3d41ac3e')
  ) v(sig, want) LOOP
    IF md5(pg_get_functiondef(r.sig::regprocedure)) <> r.want THEN
      RAISE EXCEPTION '% is not the reviewed definition', r.sig;
    END IF;
  END LOOP;
END $pre$;

-- The one question: does the caller belong to this club, or to a club of this
-- union? The Diamond Arena is open to every player, the server and platform
-- staff see every club, and a game of no club belongs to nobody.
CREATE OR REPLACE FUNCTION smarter_private.caller_may_see_club(p_scope uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
  SELECT p_scope IS NULL
      OR public.fn_caller_is_engine()
      OR COALESCE(public.fn_poker_can_read_games(p_scope), false)
      OR EXISTS (SELECT 1 FROM public.clubs c WHERE c.id = p_scope AND c.owner_id = auth.uid())
      OR COALESCE(public.fn_is_platform_admin(), false)
$function$;

REVOKE ALL ON FUNCTION smarter_private.caller_may_see_club(uuid) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.fn_seat_club_for_user(p_user_id uuid, p_table_id uuid, p_preferred_club uuid DEFAULT NULL::uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE v_union uuid; v_table_club uuid; v_cash boolean;
BEGIN
  SELECT t.union_id, t.club_id, t.tournament_id IS NULL INTO v_union, v_table_club, v_cash
    FROM public.tables t WHERE t.id = p_table_id;
  -- A DIAMOND TOURNAMENT CHAIR SITS IN THE ARENA (2026-09-29). A Diamond
  -- chair's money is custody held by the arena, and the deferred seat guard
  -- (zzz_diamond_seat_keeps_custody: P0812 and its cash arm) matches that
  -- custody to the chair's club at COMMIT. Diamond membership is automatic
  -- and has no club_members row, so the lookups below never find the arena:
  -- they answered a chip club or none, and every Diamond chair was refused.
  -- A table whose club plays in Diamonds seats every player in that club.
  IF EXISTS (SELECT 1 FROM public.clubs c
              WHERE c.id = v_table_club AND c.asset = 'diamonds') THEN
    RETURN v_table_club;
  END IF;
  IF v_union IS NULL THEN
    IF EXISTS (
      SELECT 1 FROM public.club_members cm
       WHERE cm.user_id = p_user_id AND cm.club_id = v_table_club
         AND cm.status IN ('active','approved')
    ) THEN RETURN v_table_club; END IF;
    /* A CLUB'S CASH TABLE TAKES THAT CLUB'S CHIPS ONLY (20270101041527). This
       fell through to the player's wallet in any other club, so somebody who
       had never joined could sit here with another club's chips. */
    IF v_table_club IS NOT NULL AND v_cash THEN RETURN NULL; END IF;
    RETURN public.fn_player_home_club(p_user_id, p_preferred_club);
  END IF;
  RETURN public.fn_seat_club_for_user_membership_unchecked(
    p_user_id, p_table_id, p_preferred_club
  );
END;
$function$;

CREATE OR REPLACE FUNCTION public.fn_ca_entry_scope_ok(p_user_id uuid, p_tournament_club uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_is_union boolean; v_club_union uuid;
  /* A player's own entry needs a membership in force: a request still waiting,
     or a membership that ended, kept its row and was let in (20270101041527).
     The server's own writes to a game already under way are left alone. */
  v_any boolean := auth.uid() IS DISTINCT FROM p_user_id;
BEGIN
  IF p_user_id IS NULL OR p_tournament_club IS NULL THEN
    RETURN false;
  END IF;
  -- The Diamond arena has no membership rows by design: every account with a
  -- profile is a member. A retired or missing profile is not.
  IF EXISTS (SELECT 1 FROM public.clubs c
              WHERE c.id = p_tournament_club AND c.asset = 'diamonds'
                AND c.is_platform IS TRUE AND c.union_id IS NULL) THEN
    RETURN EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = p_user_id);
  END IF;
  SELECT EXISTS (SELECT 1 FROM public.unions u WHERE u.id = p_tournament_club) INTO v_is_union;
  IF v_is_union THEN
    -- Union-scoped tournament: member of any club in that union.
    RETURN EXISTS (
      SELECT 1 FROM public.club_members cm JOIN public.clubs c ON c.id = cm.club_id
       WHERE cm.user_id = p_user_id
         AND (v_any OR cm.status IN ('active', 'approved'))
         AND (c.union_id = p_tournament_club
              OR EXISTS (SELECT 1 FROM public.union_clubs uc
                          WHERE uc.club_id = c.id AND uc.union_id = p_tournament_club)));
  END IF;
  SELECT c.union_id INTO v_club_union FROM public.clubs c WHERE c.id = p_tournament_club;
  IF v_club_union IS NOT NULL THEN
    -- Club in a union: member of the club itself or any sibling club in the union.
    RETURN EXISTS (
      SELECT 1 FROM public.club_members cm JOIN public.clubs c ON c.id = cm.club_id
       WHERE cm.user_id = p_user_id
         AND (v_any OR cm.status IN ('active', 'approved'))
         AND (c.id = p_tournament_club
              OR c.union_id = v_club_union
              OR EXISTS (SELECT 1 FROM public.union_clubs uc
                          WHERE uc.club_id = c.id AND uc.union_id = v_club_union)));
  END IF;
  -- Standalone club: members only.
  RETURN EXISTS (SELECT 1 FROM public.club_members cm
                  WHERE cm.user_id = p_user_id
         AND (v_any OR cm.status IN ('active', 'approved')) AND cm.club_id = p_tournament_club);
END $function$;

CREATE OR REPLACE FUNCTION public.fn_table_waitlist_join(p_table_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  t record; w record;
  v_pos integer;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'NOT_AUTHENTICATED: sign in first' USING ERRCODE = '28000';
  END IF;
  SELECT id, club_id, union_id, tournament_id, status, lifecycle, coalesce(is_deleted, false) AS is_deleted
    INTO t FROM public.tables WHERE id = p_table_id;
  IF NOT FOUND OR t.is_deleted OR t.status IN ('closed', 'deleted') OR t.lifecycle = 'closed' THEN
    RAISE EXCEPTION 'WAITLIST_TABLE_CLOSED: that table is not open' USING ERRCODE = 'check_violation';
  END IF;
  IF NOT smarter_private.caller_may_see_club(COALESCE(t.union_id, t.club_id)) THEN
    RAISE EXCEPTION 'PRIVATE_MEMBERSHIP_REQUIRED: approved club membership required' USING ERRCODE = '42501';
  END IF;
  IF t.tournament_id IS NOT NULL THEN
    RAISE EXCEPTION 'WAITLIST_TOURNAMENT_TABLE: a tournament table has no waiting list' USING ERRCODE = 'check_violation';
  END IF;
  IF EXISTS (SELECT 1 FROM public.table_seats s WHERE s.table_id = p_table_id AND s.user_id = v_uid AND s.left_at IS NULL) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'already_seated');
  END IF;

  -- Idempotent: a live row of theirs at this table is the answer.
  SELECT * INTO w FROM public.table_waitlist
   WHERE table_id = p_table_id AND user_id = v_uid AND status IN ('waiting', 'notified')
   ORDER BY created_at LIMIT 1;
  IF FOUND THEN
    RETURN jsonb_build_object('ok', true, 'already_on_waitlist', true, 'entry', to_jsonb(w));
  END IF;

  -- position is vestigial (order is created_at everywhere that reads this
  -- table) but NOT NULL; the next number in the line, as join_waitlist does.
  SELECT coalesce(max(position), 0) + 1 INTO v_pos FROM public.table_waitlist
   WHERE table_id = p_table_id AND status IN ('waiting', 'notified');
  INSERT INTO public.table_waitlist (table_id, user_id, position, status, created_at)
  VALUES (p_table_id, v_uid, v_pos, 'waiting', now())
  RETURNING * INTO w;
  RETURN jsonb_build_object('ok', true, 'already_on_waitlist', false, 'entry', to_jsonb(w));
END;
$function$;

CREATE OR REPLACE FUNCTION public.fn_cash_game_join(p_game_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  g record; s record; t record; h record;
  v_position integer; v_count integer;
  v_hold_ttl CONSTANT interval := interval '60 seconds';
  v_hold_until timestamptz;
  v_probe_table uuid;
  v_need numeric;
  v_never_moves boolean := false;
  v_is_horse boolean := false;
  v_recent_terminal integer := 0;
  v_recent_expired integer := 0;
  v_last_expired_at timestamptz;
  v_cooldown_seconds integer;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'NOT_AUTHENTICATED: sign in to join a game' USING ERRCODE = '28000';
  END IF;

  IF coalesce((SELECT target.id FROM public.cash_games source
 JOIN public.cash_games target
  ON target.id::text=source.ruleset_snapshot->>'canonical_lightning_game_id'
  AND target.club_id=source.club_id AND target.variant=source.variant
  AND target.sb=source.sb AND target.bb=source.bb
  AND target.closed_at IS NULL
 WHERE ((source.template_name IN ('action','madness') AND target.template_name IN ('action','madness'))
  OR (source.variant='pineapple' AND source.template_name='classic' AND target.template_name='classic' AND NOT source.enabled AND target.enabled))
 AND source.id=p_game_id ),p_game_id) IS DISTINCT FROM p_game_id
     AND public.fn_cash_game_barred_seconds(p_game_id,v_uid) IS NOT NULL THEN
    RAISE EXCEPTION 'GAME_BARRED:%',public.fn_cash_game_barred_seconds(p_game_id,v_uid)
      USING ERRCODE='check_violation';
  END IF;
  p_game_id := coalesce((SELECT target.id FROM public.cash_games source
 JOIN public.cash_games target
  ON target.id::text=source.ruleset_snapshot->>'canonical_lightning_game_id'
  AND target.club_id=source.club_id AND target.variant=source.variant
  AND target.sb=source.sb AND target.bb=source.bb
  AND target.closed_at IS NULL
 WHERE ((source.template_name IN ('action','madness') AND target.template_name IN ('action','madness'))
  OR (source.variant='pineapple' AND source.template_name='classic' AND target.template_name='classic' AND NOT source.enabled AND target.enabled))
 AND source.id=p_game_id ),p_game_id);
  SELECT * INTO g FROM public.cash_games WHERE id = p_game_id FOR NO KEY UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'GAME_NOT_FOUND: %', p_game_id; END IF;
  -- Any club's game, not only a private club's (20270101041527).
  IF NOT smarter_private.caller_may_see_club(COALESCE(g.union_id, g.club_id)) THEN
    RAISE EXCEPTION 'PRIVATE_MEMBERSHIP_REQUIRED: approved club membership required'
      USING ERRCODE='42501';
  END IF;
  -- A CLASSIC GAME NEVER MOVES ITS PLAYERS (Dan 2026-10-24): its fullest table
  -- with an open chair fills first, whatever its role.
  v_never_moves := public.fn_cash_game_never_moves_players(g.template_name, g.ruleset_snapshot);

  -- Share the offer-user claim before reading/expiring holds. A vacancy on
  -- another table cannot create a second hold between this read and insert.
  -- The offer takes this key nonblocking while it owns a table claim.
  PERFORM pg_advisory_xact_lock(hashtextextended('waitlist_offer_user:' || v_uid::text,0));
  -- A private game is a club boundary, not permission to use another club wallet.
  IF (coalesce((g.ruleset_snapshot #>> '{options,is_private}')::boolean, false)
      OR EXISTS(SELECT 1 FROM public.clubs c WHERE c.id=g.club_id AND c.is_public=false))
     AND NOT EXISTS(SELECT 1 FROM public.clubs c WHERE c.id=g.club_id AND c.owner_id=v_uid)
     AND NOT EXISTS(SELECT 1 FROM public.club_members cm WHERE cm.club_id=g.club_id
                    AND cm.user_id=v_uid AND cm.status IN ('active','approved')) THEN
    RAISE EXCEPTION 'PRIVATE_MEMBERSHIP_REQUIRED: approved club membership required'
      USING ERRCODE='42501';
  END IF;
  IF NOT g.enabled THEN
    RAISE EXCEPTION 'GAME_CLOSED: this game is not taking players' USING ERRCODE = 'check_violation';
  END IF;
  IF EXISTS(SELECT 1 FROM public.clubs c WHERE c.id=g.club_id AND c.asset='diamonds') THEN
    IF NOT public.fn_caller_session_is_live() THEN
      RAISE EXCEPTION 'SESSION_REVOKED: sign in again to join this game' USING ERRCODE='28000';
    END IF;
  END IF;
  -- Booted for low VPIP: no seat in this game until the bar lifts (Dan 2026-09-05).
  IF public.fn_cash_game_barred_seconds(g.id, v_uid) IS NOT NULL THEN
    RAISE EXCEPTION 'GAME_BARRED:%', public.fn_cash_game_barred_seconds(g.id, v_uid) USING ERRCODE = 'check_violation';
  END IF;

  -- Already in the game: say where.
  SELECT ts.table_id, ts.seat_number, tb.name, tb.role, tb.main_index
    INTO s
    FROM public.table_seats ts JOIN public.tables tb ON tb.id = ts.table_id
   WHERE ts.user_id = v_uid AND ts.left_at IS NULL AND tb.cluster_id = g.id AND tb.lifecycle <> 'closed'
   LIMIT 1;
  IF FOUND THEN
    UPDATE public.cash_game_waitlist SET status = 'seated', updated_at = now()
     WHERE game_id = g.id AND user_id = v_uid AND status IN ('waiting', 'notified');
    RETURN jsonb_build_object('ok', true, 'action', 'seated', 'table_id', s.table_id,
                              'seat_number', s.seat_number, 'table_name', s.name,
                              'role', s.role, 'main_index', s.main_index);
  END IF;

  -- A STOPPED LIGHTNING GAME SAYS SO (2026-10-24): no hold, no new table,
  -- for a player not already seated (answered above).
  IF g.cluster_mode = 'lightning' AND NOT public.fn_lightning_joins_enabled(g.id) THEN
    RAISE EXCEPTION 'LIGHTNING_JOINS_DISABLED: Lightning is not taking new players right now'
      USING ERRCODE = 'check_violation';
  END IF;
  -- LIGHTNING NAMES ITS CHAIR (2026-10-24): every Lightning 'seat' answer
  -- below carries seat_number, the lowest free chair on the held table.

  IF EXISTS(SELECT 1 FROM public.clubs c WHERE c.id=g.club_id AND c.asset='diamonds')
     AND g.cluster_mode IS DISTINCT FROM 'must_move' THEN
    RAISE EXCEPTION 'GAME_CLOSED: this Diamond game is not taking new players' USING ERRCODE='23514';
  END IF;
  -- NO CHAIR IS HELD FOR A PLAYER WHO CANNOT PAY FOR IT (Dan 2026-10-12: "A
  -- player should not be able to hold a seat if they don't have sufficient
  -- chips. That should be checked before the seat is reserved."). The door
  -- used to hold a chair for sixty seconds first and let the buy-in refuse
  -- afterwards, which kept the chair from everyone behind them for nothing.
  -- Any wallet the buy-in could spend counts (fn_ca_cash_wallet_covers), and
  -- the figure is the game's own minimum for this player, rejoin floor
  -- included. Nothing has been written yet, so the refusal leaves no hold and
  -- no place in line.
  SELECT tb.id INTO v_probe_table
    FROM public.tables tb
   WHERE tb.cluster_id = g.id AND coalesce(tb.is_deleted, false) = false
     AND tb.lifecycle <> 'closed'
   ORDER BY (tb.lifecycle IN ('live', 'opening')) DESC, tb.created_at ASC
   LIMIT 1;
  IF v_probe_table IS NOT NULL THEN
    v_need := public.fn_ca_cash_entry_need(v_uid, v_probe_table);
    IF NOT public.fn_ca_cash_wallet_covers(v_uid, v_probe_table, NULL, v_need) THEN
      IF EXISTS(SELECT 1 FROM public.clubs c WHERE c.id=g.club_id AND c.asset='diamonds') THEN
        IF EXISTS(SELECT 1 FROM public.diamond_debts d WHERE d.user_id=v_uid
           AND d.settled_at IS NULL AND d.amount>0) THEN
          RAISE EXCEPTION 'diamond_debt_requires_settlement' USING ERRCODE='55000';
        END IF;
        RAISE EXCEPTION 'INSUFFICIENT_SETTLED_DIAMONDS:%',v_need
          USING ERRCODE='check_violation',HINT='Settle or add Diamonds through the Diamond Wallet, then join the game.';
      END IF;
      RAISE EXCEPTION 'INSUFFICIENT_CHIPS:%', v_need
        USING ERRCODE = 'check_violation',
              HINT = 'Add chips through the cashier, then join the game.';
    END IF;
  END IF;

  -- THE DOOR HOLDS THE CHAIR IT HANDS OUT (2026-09-10). A 'seat' answer used
  -- to hold nothing, so two players told about the same last chair both got
  -- it and the second was refused at the buy-in door. The chair is held now
  -- with the same row the open-seat offer writes (notified, 60 s), which the
  -- buy-in gate, the open-seat count and the census already honour.
  --
  -- ASKING TWICE IS ONE HOLD. A caller already holding a live chair in this
  -- game is told the same table again and the hold is refreshed. (Their own
  -- hold is subtracted by fn_cash_game_open_seats, so without this a second
  -- click would move them to another table while the first hold stood.)
  SELECT w.id, w.table_id, tb.name, tb.role, tb.main_index
    INTO h
    FROM public.table_waitlist w JOIN public.tables tb ON tb.id = w.table_id
   WHERE w.user_id = v_uid AND w.status = 'notified' AND w.hold_expires_at > now()
     AND tb.cluster_id = g.id AND coalesce(tb.is_deleted, false) = false
     AND tb.status IN ('waiting', 'running', 'active') AND tb.lifecycle IN ('live', 'opening')
   ORDER BY w.hold_expires_at DESC LIMIT 1;
  IF FOUND THEN
    v_hold_until := now() + v_hold_ttl;
    UPDATE public.table_waitlist SET hold_expires_at = v_hold_until WHERE id = h.id;
    -- ONE LIVE HOLD PER PLAYER PER GAME, on this branch too: any other hold
    -- of theirs in this game lapses now.
    UPDATE public.table_waitlist w SET status = 'expired'
      FROM public.tables tb
     WHERE tb.id = w.table_id AND tb.cluster_id = g.id AND w.id <> h.id
       AND w.user_id = v_uid AND w.status = 'notified';
    UPDATE public.cash_game_waitlist SET status = 'notified', updated_at = now()
     WHERE game_id = g.id AND user_id = v_uid AND status IN ('waiting', 'notified');
    RETURN jsonb_build_object('ok', true, 'action', 'seat', 'table_id', h.table_id, 'table_name', h.name,
                              'role', h.role, 'main_index', h.main_index,
                              -- the chairs open TO THIS CALLER: the one they hold counts
                              'open_seats', public.fn_cash_game_open_seats(h.table_id) + 1,
                              'hold_expires_at', v_hold_until,
                              'seat_number', CASE WHEN g.cluster_mode = 'lightning'
                                THEN (SELECT lj_f.lj_n FROM (SELECT lj_n, row_number() OVER (ORDER BY lj_n) AS lj_rn
                FROM public.tables lj_tb, generate_series(1, lj_tb.max_players) AS lj_n
               WHERE lj_tb.id = h.table_id
                 AND NOT EXISTS (SELECT 1 FROM public.table_seats lj_ts
                                  WHERE lj_ts.table_id = h.table_id AND lj_ts.left_at IS NULL
                                    AND lj_ts.seat_number = lj_n)) lj_f
       WHERE lj_f.lj_rn = 1 + (SELECT count(*) FROM public.table_waitlist lj_w
                              WHERE lj_w.table_id = h.table_id AND lj_w.user_id <> v_uid
                                AND lj_w.status = 'notified' AND lj_w.hold_expires_at > now()
                                AND lj_w.notified_at < coalesce((SELECT max(lj_x.notified_at)
                                      FROM public.table_waitlist lj_x
                                     WHERE lj_x.table_id = h.table_id AND lj_x.user_id = v_uid
                                       AND lj_x.status = 'notified'), now()))) END);
  END IF;

  -- The shortest live Main with an unreserved open chair, then the feeder
  -- (opening or live). Never a breaking or closed table. Each candidate is
  -- LOCKED on the key the buy-in gate takes for that table and re-read under
  -- the lock, so two callers in the same instant cannot both be handed the
  -- last chair: the second sees the first's hold and moves to the next
  -- candidate, or to the waitlist.
  FOR t IN
    SELECT tb.id, tb.name, tb.role, tb.main_index,
           (SELECT count(*) FROM public.table_seats ts WHERE ts.table_id = tb.id AND ts.left_at IS NULL) AS seated
      FROM public.tables tb
     WHERE tb.cluster_id = g.id AND coalesce(tb.is_deleted, false) = false
       AND tb.status IN ('waiting', 'running', 'active') AND tb.lifecycle IN ('live', 'opening')
       AND public.fn_cash_game_open_seats(tb.id) > 0
     -- A LIGHTNING POOL FILLS ITS FULLEST TABLE FIRST (20261201153659): in
     -- pool mode a chair is only an anchor, so the next one goes to the
     -- fullest table with a free chair and a sparse table is never refilled.
     ORDER BY CASE WHEN g.cluster_mode = 'lightning'
                   THEN -(SELECT count(*) FROM public.table_seats ts3 WHERE ts3.table_id = tb.id AND ts3.left_at IS NULL)
                   ELSE 0 END ASC,
              (tb.role = 'feeder' AND NOT v_never_moves) ASC,
              (CASE WHEN v_never_moves THEN -1 ELSE 1 END)
                * (SELECT count(*) FROM public.table_seats ts2 WHERE ts2.table_id = tb.id AND ts2.left_at IS NULL) ASC,
              tb.main_index ASC NULLS LAST, tb.created_at ASC
  LOOP
    PERFORM pg_advisory_xact_lock(hashtextextended('table_seat:' || t.id::text, 0));
    CONTINUE WHEN public.fn_cash_game_open_seats(t.id) <= 0;
    CONTINUE WHEN NOT EXISTS (SELECT 1 FROM public.tables tb WHERE tb.id = t.id
                                 AND tb.status IN ('waiting', 'running', 'active')
                                 AND tb.lifecycle IN ('live', 'opening'));
    v_hold_until := now() + v_hold_ttl;
    -- ONE LIVE HOLD PER PLAYER PER GAME: a hold of theirs on any other table
    -- of this game lapses now.
    UPDATE public.table_waitlist w SET status = 'expired'
      FROM public.tables tb
     WHERE tb.id = w.table_id AND tb.cluster_id = g.id AND w.table_id <> t.id
       AND w.user_id = v_uid AND w.status = 'notified';
    -- The hold: a live row of theirs at this table becomes it (keeping the
    -- place in line it already had), else one is written with position 0 -
    -- a line is 1-based, so 0 says "the join door's hold" without a schema change.
    UPDATE public.table_waitlist
       SET status = 'notified', notified_at = now(), hold_expires_at = v_hold_until
     WHERE table_id = t.id AND user_id = v_uid AND status IN ('waiting', 'notified');
    IF NOT FOUND THEN
      INSERT INTO public.table_waitlist (table_id, user_id, position, status, notified_at, hold_expires_at)
      VALUES (t.id, v_uid, 0, 'notified', now(), v_hold_until);
    END IF;
    UPDATE public.cash_game_waitlist SET status = 'notified', updated_at = now()
     WHERE game_id = g.id AND user_id = v_uid AND status IN ('waiting', 'notified');
    RETURN jsonb_build_object('ok', true, 'action', 'seat', 'table_id', t.id, 'table_name', t.name,
                              'role', t.role, 'main_index', t.main_index,
                              'open_seats', public.fn_cash_game_open_seats(t.id) + 1,
                              'hold_expires_at', v_hold_until,
                              'seat_number', CASE WHEN g.cluster_mode = 'lightning'
                                THEN (SELECT lj_f.lj_n FROM (SELECT lj_n, row_number() OVER (ORDER BY lj_n) AS lj_rn
                FROM public.tables lj_tb, generate_series(1, lj_tb.max_players) AS lj_n
               WHERE lj_tb.id = t.id
                 AND NOT EXISTS (SELECT 1 FROM public.table_seats lj_ts
                                  WHERE lj_ts.table_id = t.id AND lj_ts.left_at IS NULL
                                    AND lj_ts.seat_number = lj_n)) lj_f
       WHERE lj_f.lj_rn = 1 + (SELECT count(*) FROM public.table_waitlist lj_w
                              WHERE lj_w.table_id = t.id AND lj_w.user_id <> v_uid
                                AND lj_w.status = 'notified' AND lj_w.hold_expires_at > now()
                                AND lj_w.notified_at < coalesce((SELECT max(lj_x.notified_at)
                                      FROM public.table_waitlist lj_x
                                     WHERE lj_x.table_id = t.id AND lj_x.user_id = v_uid
                                       AND lj_x.status = 'notified'), now()))) END);
  END LOOP;

  -- LIGHTNING NEVER QUEUES (Dan 2026-10-24: "PLAYER BUYS IN AND GETS DEALT
  -- INTO A NEW TABLE ASAP, NO WAITING"). No chair is open anywhere in this
  -- Lightning game, so the game gets one more live table and the caller holds
  -- a chair on it, exactly as the seat branch above holds one. The game row is
  -- held for the whole join, so two joiners cannot both open a table: the
  -- second sees this table's free chairs in the loop above.
  IF g.cluster_mode = 'lightning' THEN
    v_probe_table := public.fn_cash_cluster_open_table(g.id, 'feeder', NULL, 'live', NULL);
    PERFORM pg_advisory_xact_lock(hashtextextended('table_seat:' || v_probe_table::text, 0));
    v_hold_until := now() + v_hold_ttl;
    UPDATE public.table_waitlist w SET status = 'expired'
      FROM public.tables tb
     WHERE tb.id = w.table_id AND tb.cluster_id = g.id AND w.table_id <> v_probe_table
       AND w.user_id = v_uid AND w.status = 'notified';
    INSERT INTO public.table_waitlist (table_id, user_id, position, status, notified_at, hold_expires_at)
    VALUES (v_probe_table, v_uid, 0, 'notified', now(), v_hold_until);
    UPDATE public.cash_game_waitlist SET status = 'notified', updated_at = now()
     WHERE game_id = g.id AND user_id = v_uid AND status IN ('waiting', 'notified');
    INSERT INTO public.cash_cluster_events (game_id, table_id, kind, payload)
    VALUES (g.id, v_probe_table, 'lightning_table_opened_for_join', jsonb_build_object('player_id', v_uid));
    SELECT tb.id, tb.name, tb.role, tb.main_index INTO t FROM public.tables tb WHERE tb.id = v_probe_table;
    RETURN jsonb_build_object('ok', true, 'action', 'seat', 'table_id', t.id, 'table_name', t.name,
                              'role', t.role, 'main_index', t.main_index,
                              'open_seats', public.fn_cash_game_open_seats(t.id) + 1,
                              'hold_expires_at', v_hold_until, 'table_opened', true,
                              'seat_number', (SELECT lj_f.lj_n FROM (SELECT lj_n, row_number() OVER (ORDER BY lj_n) AS lj_rn
                FROM public.tables lj_tb, generate_series(1, lj_tb.max_players) AS lj_n
               WHERE lj_tb.id = t.id
                 AND NOT EXISTS (SELECT 1 FROM public.table_seats lj_ts
                                  WHERE lj_ts.table_id = t.id AND lj_ts.left_at IS NULL
                                    AND lj_ts.seat_number = lj_n)) lj_f
       WHERE lj_f.lj_rn = 1 + (SELECT count(*) FROM public.table_waitlist lj_w
                              WHERE lj_w.table_id = t.id AND lj_w.user_id <> v_uid
                                AND lj_w.status = 'notified' AND lj_w.hold_expires_at > now()
                                AND lj_w.notified_at < coalesce((SELECT max(lj_x.notified_at)
                                      FROM public.table_waitlist lj_x
                                     WHERE lj_x.table_id = t.id AND lj_x.user_id = v_uid
                                       AND lj_x.status = 'notified'), now()))));
  END IF;

  -- A LAPSED GAME OFFER IS NOT A PLACE IN LINE (2026-10-23). The caller sits
  -- nowhere in this game (answered above) and holds no live chair in it, so a
  -- 'notified' row of theirs is an offer that lapsed. It expires here and the
  -- caller joins the line afresh below, instead of being told 'waitlisted'
  -- by a row no offer pass will ever pick up again.
  UPDATE public.cash_game_waitlist w SET status = 'expired', updated_at = now()
   WHERE w.game_id = g.id AND w.user_id = v_uid AND w.status = 'notified'
     AND NOT EXISTS (SELECT 1 FROM public.table_waitlist hw JOIN public.tables tb ON tb.id = hw.table_id
                      WHERE hw.user_id = v_uid AND hw.status = 'notified'
                        AND coalesce(hw.hold_expires_at, hw.notified_at + v_hold_ttl) > now()
                        AND tb.cluster_id = g.id AND coalesce(tb.is_deleted, false) = false
                        AND tb.lifecycle <> 'closed');

  -- Existing funding, membership, game lock and live-hold guards ran above.
  -- An old waiting row must not block the caller's explicit fresh request.
  UPDATE public.cash_game_waitlist w SET status = 'expired', updated_at = now()
   WHERE w.game_id = g.id AND w.user_id = v_uid AND w.status = 'waiting'
     AND w.created_at <= now() - interval '24 hours';
  -- CONSECUTIVE-TIMEOUT ANTI-STALL COOLDOWN (2026-12-08): before queuing a
  -- human into cash_game_waitlist, check smarter_private.cash_seat_receipts
  -- for this user + game over the last 10 minutes. If the last 2 terminal
  -- offer_ended rows were expired_unseen / expired / expired_seen_not_accepted
  -- with no seated/accepted receipt since, and the most recent was < 120s ago,
  -- return waitlist_cooldown instead of re-queuing.
  SELECT coalesce(p.is_horse, false) INTO v_is_horse
    FROM public.profiles p WHERE p.id = v_uid;
  IF NOT coalesce(v_is_horse, false) THEN
    SELECT count(*),
           count(*) FILTER (WHERE r.reason IN ('expired_unseen', 'expired', 'expired_seen_not_accepted')),
           max(r.at)
      INTO v_recent_terminal, v_recent_expired, v_last_expired_at
      FROM (
        SELECT r.reason, r.at
          FROM smarter_private.cash_seat_receipts r
         WHERE r.user_id = v_uid
           AND r.game_id = g.id
           AND r.at >= now() - interval '10 minutes'
           AND r.stage = 'offer_ended'
           AND r.reason IS DISTINCT FROM 'superseded'
         ORDER BY r.at DESC, r.id DESC
         LIMIT 2
      ) r;
    IF v_recent_terminal = 2
       AND v_recent_expired = 2
       AND v_last_expired_at > now() - interval '120 seconds'
       AND NOT EXISTS (
         SELECT 1 FROM smarter_private.cash_seat_receipts r2
          WHERE r2.user_id = v_uid
            AND r2.game_id = g.id
            AND r2.at >= v_last_expired_at
            AND (r2.stage = 'seated' OR r2.reason IN ('seated', 'accepted'))
       ) THEN
      v_cooldown_seconds := GREATEST(
        1,
        CEIL(EXTRACT(EPOCH FROM (v_last_expired_at + interval '120 seconds' - now())))::integer
      );
      RETURN jsonb_build_object(
        'ok', false,
        'error', 'waitlist_cooldown',
        'cooldown_seconds', v_cooldown_seconds
      );
    END IF;
  END IF;

  -- Nothing open anywhere: hold the place. One live row per game per player.
  INSERT INTO public.cash_game_waitlist (game_id, user_id, status, last_heartbeat_at)
  VALUES (g.id, v_uid, 'waiting', now())
  ON CONFLICT DO NOTHING;
  UPDATE public.cash_game_waitlist
     SET last_heartbeat_at = now(),
         updated_at = now()
   WHERE game_id = g.id
     AND user_id = v_uid
     AND status = 'waiting';
  SELECT (state->>'position')::integer, (state->>'waiting')::integer
    INTO v_position, v_count
    FROM (SELECT public.fn_cash_game_waitlist_position(g.id) AS state OFFSET 0) effective_queue;
  RETURN jsonb_build_object('ok', true, 'action', 'waitlisted', 'position', v_position, 'waiting', v_count,
                            'opening_hold_since', g.opening_hold_since,
                            'tables', (SELECT count(*) FROM public.tables tb WHERE tb.cluster_id = g.id AND tb.lifecycle <> 'closed'
                                          AND coalesce(tb.is_deleted, false) = false));
END;
$function$;

CREATE OR REPLACE FUNCTION public.fn_cash_game_lobby(p_game_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  g record;
  me record;
  v_tables jsonb;
  v_list jsonb;
  v_me jsonb := 'null'::jsonb;
  v_req record;
  v_move record;
  v_roster record;
  v_position integer;
BEGIN
  SELECT * INTO g FROM public.cash_games WHERE id = p_game_id;
  IF NOT FOUND OR NOT smarter_private.caller_may_see_club(COALESCE(g.union_id, g.club_id)) THEN
    RAISE EXCEPTION 'GAME_NOT_FOUND: %', p_game_id;
  END IF;

  SELECT coalesce(jsonb_agg(jsonb_build_object(
           'id', t.id, 'name', t.name, 'role', t.role, 'main_index', t.main_index,
           'lifecycle', t.lifecycle, 'status', t.status, 'max_players', coalesce(t.max_players, 9),
           'seated', (SELECT count(*) FROM public.table_seats ts WHERE ts.table_id = t.id AND ts.left_at IS NULL),
           'open_seats', public.fn_cash_game_open_seats(t.id),
           'seat_change_queue', (SELECT count(*) FROM public.cash_seat_change_requests q
                                  WHERE q.game_id = g.id AND q.status = 'requested' AND q.to_table_id = t.id),
           'seats', (SELECT coalesce(jsonb_agg(jsonb_build_object(
                        'seat_number', ts.seat_number, 'user_id', ts.user_id,
                        'occupancy_id', ts.occupancy_id,
                        'alias', public.fn_player_display_name(ts.user_id),
                        'stack', ts.stack, 'is_sitting_out', ts.is_sitting_out,
                        'leave_pending', coalesce(ts.leave_pending, false),
                        'hr_blind_off', (coalesce(cps.hr_blind_off, false) AND coalesce(cps.hands_remaining, 0) > 0),
                        'hr_hands_remaining', coalesce(cps.hands_remaining, 0),
                        'joined_game_at', (SELECT r.joined_at FROM public.cash_game_roster r
                                            WHERE r.game_id = g.id AND r.user_id = ts.user_id AND r.left_at IS NULL))
                        ORDER BY ts.seat_number), '[]'::jsonb)
                       FROM public.table_seats ts
                       LEFT JOIN LATERAL (
                         SELECT s.hr_blind_off,
                                greatest(
                                  CASE WHEN coalesce(ts.leave_pending, false)
                                            AND s.hr_started_at IS NOT NULL
                                            AND EXISTS (
                                              SELECT 1 FROM public.seat_departure_requests d
                                               WHERE d.occupancy_id = ts.occupancy_id
                                                 AND d.user_id = ts.user_id
                                                 AND d.table_id = ts.table_id
                                                 AND d.seat_number = ts.seat_number
                                                 AND d.leave_mode = 'voluntary'
                                                 AND d.created_at <= s.hr_started_at)
                                       THEN 0
                                       ELSE coalesce(public.fn_cash_hit_run_hands_remaining(
                                              s.hr_hands_required, s.hr_hands_played, s.hr_completed,
                                              s.hr_engine_ack, ts.stack, s.baseline), 0)
                                  END,
                                  CASE WHEN coalesce(ts.leave_pending, false)
                                            AND s.hr_big_win_at IS NOT NULL
                                            AND EXISTS (
                                              SELECT 1 FROM public.seat_departure_requests d
                                               WHERE d.occupancy_id = ts.occupancy_id
                                                 AND d.user_id = ts.user_id
                                                 AND d.table_id = ts.table_id
                                                 AND d.seat_number = ts.seat_number
                                                 AND d.leave_mode = 'voluntary'
                                                 AND d.created_at <= s.hr_big_win_at)
                                       THEN 0
                                       ELSE coalesce(public.fn_cash_big_win_hands_remaining(
                                              s.hr_big_win_required, s.hr_big_win_played,
                                              s.hr_engine_ack, ts.stack), 0)
                                  END) AS hands_remaining
                           FROM public.cash_player_session s
                          WHERE s.player_id = ts.user_id
                            AND s.scope_type = 'table'
                            AND s.scope_id = ts.table_id
                            AND s.closed_at IS NULL
                          ORDER BY s.opened_at DESC, s.id DESC
                          LIMIT 1
                       ) cps ON true
                      WHERE ts.table_id = t.id AND ts.left_at IS NULL)
         ) ORDER BY (t.role = 'feeder'), t.main_index NULLS LAST, t.created_at), '[]'::jsonb)
    INTO v_tables
    FROM public.tables t
   WHERE t.cluster_id = g.id AND coalesce(t.is_deleted, false) = false
     -- ONE DEFINITION (20260906163151): the same predicate as
     -- fn_cash_cluster_census and get_club_home. Without the status test this
     -- listed a table the controller does not consider part of the game.
     AND coalesce(t.lifecycle, '') <> 'closed';

  SELECT coalesce(jsonb_agg(jsonb_build_object(
           'position', l.pos, 'user_id', l.user_id, 'alias', l.alias,
           'table_id', l.table_id, 'table_name', l.table_name, 'role', l.role,
           'main_index', l.main_index, 'joined_at', l.joined_at) ORDER BY l.pos), '[]'::jsonb)
    INTO v_list
    FROM public.fn_cash_game_must_move_list(g.id) l;

  IF v_uid IS NOT NULL THEN
    SELECT ts.table_id, ts.seat_number, ts.stack, t.role, t.main_index, t.lifecycle
      INTO me
      FROM public.table_seats ts JOIN public.tables t ON t.id = ts.table_id
     WHERE ts.user_id = v_uid AND ts.left_at IS NULL AND t.cluster_id = g.id AND t.lifecycle <> 'closed'
     LIMIT 1;
    SELECT * INTO v_roster FROM public.cash_game_roster r
     WHERE r.game_id = g.id AND r.user_id = v_uid AND r.left_at IS NULL;
    SELECT l.pos INTO v_position FROM public.fn_cash_game_must_move_list(g.id) l WHERE l.user_id = v_uid;
    SELECT * INTO v_req FROM public.cash_seat_change_requests q
     WHERE q.game_id = g.id AND q.user_id = v_uid AND q.status = 'requested';
    SELECT m.id, m.to_table_id, m.reason, m.announced_at, m.ready_at, m.swap_move_id, t.name AS to_table_name,
           t.role AS to_role, t.main_index AS to_main_index
      INTO v_move
      FROM public.cash_seat_moves m JOIN public.tables t ON t.id = m.to_table_id
     WHERE m.game_id = g.id AND m.player_id = v_uid AND m.state = 'pending' AND m.expires_at > clock_timestamp()
     ORDER BY m.created_at DESC LIMIT 1;

    v_me := jsonb_build_object(
      'user_id', v_uid,
      'seated', me.table_id IS NOT NULL,
      'table_id', me.table_id, 'seat_number', me.seat_number, 'stack', me.stack,
      'role', me.role, 'main_index', me.main_index, 'lifecycle', me.lifecycle,
      'on_main_one', (me.table_id = public.fn_cash_cluster_front_table(g.id)),
      'joined_game_at', v_roster.joined_at,
      'must_move_position', v_position,
      'seat_change', jsonb_build_object(
         -- The button: seated somewhere other than Main 1, not used, nothing
         -- pending, and the table is not already closing under them.
         'available', (me.table_id IS NOT NULL AND me.table_id IS DISTINCT FROM public.fn_cash_cluster_front_table(g.id)
                       AND v_roster.seat_change_used_at IS NULL AND v_req.id IS NULL AND v_move.id IS NULL
                       AND me.lifecycle NOT IN ('breaking', 'closed')),
         'used_at', v_roster.seat_change_used_at,
         'request', CASE WHEN v_req.id IS NULL THEN NULL ELSE jsonb_build_object(
            'id', v_req.id, 'to_table_id', v_req.to_table_id, 'created_at', v_req.created_at,
            'position', (SELECT count(*) + 1 FROM public.cash_seat_change_requests q
                          WHERE q.game_id = g.id AND q.status = 'requested' AND q.created_at < v_req.created_at
                            AND (v_req.to_table_id IS NULL OR q.to_table_id IS NULL OR q.to_table_id = v_req.to_table_id))) END),
      -- Not seated: their place on the game's waitlist, if any (Gate 4).
      'waitlist', CASE WHEN me.table_id IS NULL THEN public.fn_cash_game_waitlist_position(g.id) ELSE NULL END,
      'pending_move', CASE WHEN v_move.id IS NULL THEN NULL ELSE jsonb_build_object(
         'id', v_move.id, 'to_table_id', v_move.to_table_id, 'to_table_name', v_move.to_table_name,
         'to_role', v_move.to_role, 'to_main_index', v_move.to_main_index, 'reason', v_move.reason,
         'announced', v_move.announced_at IS NOT NULL, 'swap', v_move.swap_move_id IS NOT NULL,
         'held', v_move.ready_at IS NOT NULL) END);
  END IF;

  RETURN jsonb_build_object(
    'game', jsonb_build_object('id', g.id, 'club_id', g.club_id, 'union_id', g.union_id,
                               'name', g.name, 'template_name', g.template_name,
                               'variant', g.variant, 'sb', g.sb, 'bb', g.bb, 'handedness', g.handedness,
                               'state', g.state, 'must_move', g.must_move, 'enabled', g.enabled,
                               'last_tick_at', g.last_tick_at,
                               'never_moves_players', public.fn_cash_game_never_moves_players(g.template_name, g.ruleset_snapshot)),
    -- ONE DEFINITION OF THE MODE (Lightning Phase 1 remediation).
    -- The lobby represents one Cluster, so it answers for the
    -- Cluster's mode too - through the single reader, never through
    -- its own copy of the rule.
    'lightning', public.fn_cash_cluster_lightning_state(g.id),
    'front_table_id', public.fn_cash_cluster_front_table(g.id),
    'tables', v_tables,
    'must_move_list', v_list,
    'waitlist', jsonb_build_object(
      'waiting', (public.fn_cash_game_waitlist_position(g.id)->>'waiting')::integer,
      -- Names behind the count (2026-11-07): join order, live rows only.
      'players', coalesce((
        SELECT jsonb_agg(jsonb_build_object('position', w.pos, 'user_id', w.user_id,
                                            'alias', public.fn_player_display_name(w.user_id))
                         ORDER BY w.pos)
          FROM (SELECT q.user_id, row_number() OVER (ORDER BY q.created_at, q.id) AS pos
                  FROM public.cash_game_waitlist q
                 WHERE q.game_id = g.id
                   AND ((q.status = 'waiting' AND q.created_at > now() - interval '24 hours')
                     OR (q.status = 'notified' AND q.updated_at > now() - interval '3 minutes'))
                 ORDER BY q.created_at, q.id
                 LIMIT 30) w), '[]'::jsonb)),
    'seat_changes_requested', (SELECT count(*) FROM public.cash_seat_change_requests q
                                WHERE q.game_id = g.id AND q.status = 'requested'),
    'me', v_me,
    'as_of', clock_timestamp());
END;
$function$;

CREATE OR REPLACE FUNCTION public.fn_diamond_game_floor(p_club_id uuid, p_limit integer DEFAULT 20)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_host uuid;
  v_lim integer;
  v_wins jsonb;
  v_points jsonb;
  v_top jsonb;
BEGIN
  IF auth.uid() IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Sign In To See The Floor');
  END IF;
  SELECT h.host_id INTO v_host FROM public.fn_wheel_host(p_club_id) h;
  IF v_host IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'That Club Could Not Be Found');
  END IF;
  IF NOT smarter_private.caller_may_see_club(v_host) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Join The Club To See The Floor');
  END IF;
  v_lim := LEAST(GREATEST(COALESCE(p_limit, 20), 1), 50);

  WITH rounds AS (
    SELECT 'wheel'::text AS game, s.created_at AS at, s.user_id,
           s.outcome_kind::text AS kind, s.outcome_amount::numeric AS amount,
           s.prize_value_chips::numeric AS value_chips, NULL::integer AS multiplier_cents
      FROM public.wheel_spins s
     WHERE s.host_id = v_host AND s.outcome_kind::text NOT IN ('nothing', 'bonus', 'upgrade') AND NOT COALESCE(s.is_fixture, false)
    UNION ALL
    SELECT r.game,r.settled_at,r.user_id,'chips',r.payout_chips,r.payout_chips,r.multiplier_cents
    FROM public.diamond_game_round_book r WHERE r.host_id=v_host AND NOT r.is_fixture AND r.status='cashed' AND r.payout_chips>0
  ), recent AS (
    SELECT * FROM rounds ORDER BY at DESC LIMIT v_lim
  )
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
           'game', r.game,
           'at', r.at,
           'kind', r.kind,
           'amount', r.amount,
           'value_chips', r.value_chips,
           'multiplier_cents', r.multiplier_cents,
           'name', COALESCE(public.fn_arena_name(pr.alias, pr.username, pr.display_name, pr.first_name, pr.last_name, pr.full_name), 'Player'),
           'avatar', NULLIF(pr.arena_avatar_url, ''),
           'mine', r.user_id = auth.uid()
         ) ORDER BY r.at DESC), '[]'::jsonb)
    INTO v_wins
    FROM recent r
    LEFT JOIN public.profiles pr ON pr.id = r.user_id;

  SELECT COALESCE(jsonb_agg(jsonb_build_object(
           'crash_cents', x.crash_cents,
           'cashed', x.status = 'cashed',
           'at', x.settled_at
         ) ORDER BY x.settled_at DESC), '[]'::jsonb)
    INTO v_points
    FROM (SELECT c.crash_cents, c.status, c.settled_at
            FROM public.crash_rounds c
           WHERE c.host_id = v_host AND c.status <> 'open' AND NOT COALESCE(c.is_fixture, false)
           ORDER BY c.settled_at DESC
           LIMIT 20) x;

  -- the week's biggest: the same rounds, the last seven days, by what they paid
  WITH rounds AS (
    SELECT 'wheel'::text AS game, s.created_at AS at, s.user_id,
           s.outcome_kind::text AS kind, s.outcome_amount::numeric AS amount,
           s.prize_value_chips::numeric AS value_chips, NULL::integer AS multiplier_cents
      FROM public.wheel_spins s
     WHERE s.host_id = v_host AND s.outcome_kind::text NOT IN ('nothing', 'bonus', 'upgrade') AND NOT COALESCE(s.is_fixture, false)
       AND s.created_at >= now() - interval '7 days'
    UNION ALL
    SELECT r.game,r.settled_at,r.user_id,'chips',r.payout_chips,r.payout_chips,r.multiplier_cents
    FROM public.diamond_game_round_book r WHERE r.host_id=v_host AND NOT r.is_fixture AND r.status='cashed' AND r.payout_chips>0 AND r.settled_at>=now()-interval '7 days'
  ), biggest AS (
    SELECT * FROM rounds ORDER BY value_chips DESC, at DESC LIMIT 5
  )
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
           'game', b.game,
           'at', b.at,
           'kind', b.kind,
           'amount', b.amount,
           'value_chips', b.value_chips,
           'multiplier_cents', b.multiplier_cents,
           'name', COALESCE(public.fn_arena_name(pr.alias, pr.username, pr.display_name, pr.first_name, pr.last_name, pr.full_name), 'Player'),
           'avatar', NULLIF(pr.arena_avatar_url, ''),
           'mine', b.user_id = auth.uid()
         ) ORDER BY b.value_chips DESC, b.at DESC), '[]'::jsonb)
    INTO v_top
    FROM biggest b
    LEFT JOIN public.profiles pr ON pr.id = b.user_id;

  RETURN jsonb_build_object('ok', true, 'host_id', v_host, 'wins', v_wins, 'crash_points', v_points,
                            'top_week', v_top);
END $function$;

CREATE OR REPLACE FUNCTION public.fn_wheel_state(p_club_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_user uuid := auth.uid();
  v_host uuid; v_kind text;
  cfg public.wheel_configs%ROWTYPE;
  pool public.wheel_pools%ROWTYPE;
  v_rate integer := public.fn_ca_bridge_rate();
  v_mult integer;
  v_bank numeric := 0;
  v_intake numeric; v_dia_now numeric; v_intake_chips numeric;
  v_owner uuid; v_owner_dia numeric;
  v_segments jsonb;
  v_diamonds numeric := 0; v_purchased bigint := 0; v_spendable bigint := 0;
  v_today integer := 0; v_last timestamptz; v_wait integer := 0;
  v_member boolean := false; v_member_chips numeric;
  v_frozen boolean;
  a record;
BEGIN
  IF v_user IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Sign In To Spin');
  END IF;
  SELECT h.host_id, h.host_kind INTO v_host, v_kind FROM public.fn_wheel_host(p_club_id) h;
  IF v_host IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'That Club Could Not Be Found');
  END IF;
  IF NOT smarter_private.caller_may_see_club(v_host) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Join The Club Before You Spin');
  END IF;
  SELECT * INTO cfg FROM public.wheel_configs WHERE host_id = v_host;
  IF cfg.host_id IS NULL THEN
    RETURN jsonb_build_object('ok', true, 'available', false, 'reason', 'not_configured',
                              'host_id', v_host, 'host_kind', v_kind);
  END IF;
  SELECT * INTO pool FROM public.wheel_pools WHERE host_id = v_host;
  SELECT x.* INTO a FROM public.fn_wheel_segments_audit(cfg.segment_version) x;
  SELECT cfg.spin_price_diamonds / v.spin_price_diamonds INTO v_mult
    FROM public.wheel_segment_versions v WHERE v.version = cfg.segment_version;
  v_intake   := cfg.spin_price_diamonds::numeric / v_rate;
  v_dia_now  := cfg.spin_price_diamonds;
  v_intake_chips := round((COALESCE(pool.intake_diamonds, 0) + cfg.spin_price_diamonds)::numeric / v_rate, 2);
  -- The prizes come out of the host's PROMO WALLET, its own bank behind that,
  -- and its owner's diamonds. v_bank is the cover: the two wallets together.
  v_bank  := public.fn_diamond_game_cover(v_host, v_kind);
  v_owner := public.fn_diamond_game_owner(v_host, v_kind);
  SELECT COALESCE(p.diamonds, 0) INTO v_owner_dia FROM public.profiles p WHERE p.id = v_owner;
  v_owner_dia := COALESCE(v_owner_dia, 0);

  SELECT jsonb_agg(jsonb_build_object(
           'ord', g.ord, 'label', g.label, 'kind', g.kind,
           'amount', g.amount * v_mult,
           'value_chips', CASE g.kind WHEN 'chips' THEN g.amount * v_mult
                                      WHEN 'diamonds' THEN round(g.amount * v_mult / v_rate, 4) ELSE 0 END,
           'weight', g.weight,
           'probability', round(g.weight::numeric / a.weight_total, 6),
           'locked', CASE
              WHEN g.kind = 'chips' AND (
                     COALESCE(pool.chips_paid, 0) + g.amount * v_mult
                       > v_intake_chips + cfg.exposure_allowance_chips
                  OR v_bank < g.amount * v_mult) THEN true
              WHEN g.kind = 'diamonds' AND (COALESCE(pool.diamond_float, 0) + v_dia_now < g.amount * v_mult
                  OR v_owner_dia + cfg.spin_price_diamonds < g.amount * v_mult) THEN true
              ELSE false END,
           'unlocks_at', CASE
              WHEN g.kind = 'chips' THEN round(GREATEST(
                     COALESCE(pool.chips_paid, 0) + g.amount * v_mult - cfg.exposure_allowance_chips,
                     g.amount * v_mult), 2)
              WHEN g.kind = 'diamonds' THEN round(g.amount * v_mult - v_dia_now, 0)
              ELSE NULL END
         ) ORDER BY g.ord)
    INTO v_segments
    FROM public.wheel_segments g WHERE g.version = cfg.segment_version;

  SELECT COALESCE(p.diamonds, 0) INTO v_diamonds FROM public.profiles p WHERE p.id = v_user;
  v_purchased := public.fn_wheel_purchased_balance(v_user);
  v_spendable := CASE WHEN cfg.purchased_only THEN LEAST(v_diamonds, v_purchased)::bigint ELSE v_diamonds::bigint END;

  SELECT count(*)::integer, max(s.created_at) INTO v_today, v_last
    FROM public.wheel_spins s
   WHERE s.user_id = v_user AND s.host_id = v_host
     AND (s.created_at AT TIME ZONE 'America/Chicago')::date = (now() AT TIME ZONE 'America/Chicago')::date;
  IF v_last IS NOT NULL THEN
    v_wait := GREATEST(0, cfg.min_seconds_between_spins - floor(extract(epoch FROM (now() - v_last)))::integer);
  END IF;
  SELECT true, COALESCE(cm.chip_balance, 0) INTO v_member, v_member_chips
    FROM public.club_members cm
   WHERE cm.club_id = p_club_id AND cm.user_id = v_user
     AND COALESCE(cm.status, 'active') IN ('active', 'approved') LIMIT 1;
  v_frozen := public.fn_platform_frozen()
           OR EXISTS (SELECT 1 FROM public.ca_payout_freeze f WHERE f.scope = 'wheel' AND f.cleared_at IS NULL);

  RETURN public.fn_diamond_player_payload(jsonb_build_object(
    'ok', true, 'available', cfg.enabled, 'host_id', v_host, 'host_kind', v_kind, 'club_id', p_club_id,
    'config', jsonb_build_object(
      'spin_price_diamonds', cfg.spin_price_diamonds, 'diamonds_per_chip', v_rate,
      'spin_price_chips', v_intake, 'segment_version', cfg.segment_version, 'multiplier', v_mult,
      'purchased_only', cfg.purchased_only, 'max_spins_per_player_per_day', cfg.max_spins_per_player_per_day,
      'min_seconds_between_spins', cfg.min_seconds_between_spins,
      -- THE CONSOLE COULD NOT SEE ITS OWN SWITCH (2026-09-11). Neither of these
      -- was ever in this payload, so the operations page read undefined: the
      -- welcome pill always said Off however the switch was actually set, "Turn
      -- It Off" always posted ON, and the window field always showed the 30 day
      -- default, so an operator who had set 7 and then saved the budget silently
      -- put it back to 30.
      'welcome_spin_enabled', COALESCE(cfg.welcome_spin_enabled, false),
      'welcome_budget_period_days', COALESCE(cfg.welcome_budget_period_days, 0),
      'spec_rtp', a.spec_rtp, 'chip_share', a.chip_share, 'diamond_share', a.diamond_share,
      'house_share', a.house_share, 'hit_rate', a.hit_rate),
    'segments', COALESCE(v_segments, '[]'::jsonb),
    'pool', jsonb_build_object(
      'spins', COALESCE(pool.spins, 0), 'intake_diamonds', COALESCE(pool.intake_diamonds, 0),
      'chips_paid', COALESCE(pool.chips_paid, 0),
      'promo_wallet_chips', public.fn_diamond_game_promo(v_host, v_kind),
      'bank_chips', public.fn_diamond_game_bank(v_host, v_kind),
      'cover_chips', v_bank,
      'welcome_chips_paid', COALESCE(pool.welcome_chips_paid, 0),
      'welcome_budget_chips', COALESCE(cfg.welcome_budget_chips, 0),
      'welcome_spins', COALESCE(pool.welcome_spins, 0),
      'intake_chips', round(COALESCE(pool.intake_diamonds, 0)::numeric / v_rate, 2),
      'diamond_float', COALESCE(pool.diamond_float, 0), 'diamonds_paid', COALESCE(pool.diamonds_paid, 0),
      'realized_rtp', CASE WHEN COALESCE(pool.intake_diamonds, 0) > 0
                           THEN round((COALESCE(pool.chips_paid, 0) + COALESCE(pool.diamonds_paid, 0)::numeric / v_rate)
                                      / (pool.intake_diamonds::numeric / v_rate), 4) END),
    'player', jsonb_build_object(
      'diamonds', v_diamonds, 'purchased_available', v_purchased, 'spendable', v_spendable,
      'spins_today', v_today, 'seconds_until_next', v_wait,
      -- WHAT THE DAY HAS COST (2026-09-11). One figure across all three games
      -- at this host, because the player's diamonds are one wallet and the day
      -- is the day the caps are counted on.
      'diamonds_today', public.fn_diamond_games_spent_today(v_host, v_user),
      'is_member', COALESCE(v_member, false), 'member_chips', v_member_chips),
    'frozen', v_frozen),v_host,v_kind);
END $function$;

CREATE OR REPLACE FUNCTION public.fn_diamond_game_state(p_club_id uuid, p_game text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_user uuid := auth.uid();
  v_host uuid; v_kind text;
  cfg public.diamond_game_configs%ROWTYPE;
  pool public.diamond_game_pools%ROWTYPE;
  v_rate integer := public.fn_ca_bridge_rate();
  v_bank numeric := 0;
  v_diamonds numeric := 0; v_purchased bigint := 0; v_spendable bigint := 0;
  v_today integer := 0; v_last timestamptz; v_wait integer := 0;
  v_member boolean := false; v_member_chips numeric;
  v_frozen boolean;
  v_bets jsonb; v_tables jsonb; v_open jsonb;
  r public.crash_rounds;
BEGIN
  IF v_user IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Sign In To Play');
  END IF;
  IF p_game IS NULL OR p_game NOT IN ('plinko', 'crash', 'crossing', 'mines') THEN
    RETURN jsonb_build_object('ok', false, 'error', 'That Game Does Not Exist');
  END IF;
  SELECT h.host_id, h.host_kind INTO v_host, v_kind FROM public.fn_wheel_host(p_club_id) h;
  IF v_host IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'That Club Could Not Be Found');
  END IF;
  IF NOT smarter_private.caller_may_see_club(v_host) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Join The Club Before You Play');
  END IF;
  SELECT * INTO cfg FROM public.diamond_game_configs WHERE host_id = v_host AND game = p_game;
  IF cfg.host_id IS NULL THEN
    RETURN jsonb_build_object('ok', true, 'available', false, 'reason', 'not_configured',
                              'game', p_game, 'host_id', v_host, 'host_kind', v_kind);
  END IF;

  -- Time settles what it has decided before anybody reads the headroom.
  IF p_game = 'crash' THEN
    PERFORM 1 FROM public.diamond_game_configs WHERE host_id = v_host AND game = 'crash' FOR UPDATE;
    PERFORM public.fn_crash_settle_decided(v_host);
    SELECT * INTO r FROM public.crash_rounds c WHERE c.host_id = v_host AND c.club_id=p_club_id AND c.user_id = v_user AND c.status = 'open'
     ORDER BY c.started_at DESC LIMIT 1;
    IF r.id IS NOT NULL THEN
      v_open := public.fn_crash_round_result(r);
    END IF;
  END IF;
  SELECT * INTO pool FROM public.diamond_game_pools WHERE host_id = v_host AND game = p_game;

  -- The bank a prize comes out of is the host's PROMO WALLET (Dan 2026-09-10).
  -- Cover: the promo wallet the payouts come out of first, and the host's own
  -- chip bank standing behind it (Dan 2026-09-10).
  v_bank := public.fn_diamond_game_cover(v_host, v_kind);

  -- Every bet option with the cap the pool can promise on it right now.
  SELECT jsonb_agg(jsonb_build_object(
           'bet_diamonds', b, 'bet_chips', round(b::numeric / v_rate, 2),
           'cap_cents', public.fn_diamond_game_cap_cents(cfg, pool, v_bank, b::numeric / v_rate, cfg.max_multiplier_cents),
           'playable', public.fn_diamond_game_cap_cents(cfg, pool, v_bank, b::numeric / v_rate, cfg.max_multiplier_cents) >= 101)
         ORDER BY b)
    INTO v_bets
    FROM unnest(cfg.bet_options) b
   WHERE b BETWEEN cfg.min_bet_diamonds AND cfg.max_bet_diamonds;

  IF p_game = 'plinko' THEN
    SELECT jsonb_agg(jsonb_build_object(
             'version', t.version, 'name', t.name, 'rows', t.board_rows,
             'multipliers_cents', to_jsonb(t.multipliers_cents),
             'max_multiplier_cents', t.max_multiplier_cents,
             'sd_chips', t.sd_chips)
           ORDER BY t.version)
      INTO v_tables
      FROM public.plinko_tables t WHERE t.activated_at IS NOT NULL;
  END IF;

  SELECT COALESCE(p.diamonds, 0) INTO v_diamonds FROM public.profiles p WHERE p.id = v_user;
  v_purchased := public.fn_wheel_purchased_balance(v_user);
  v_spendable := CASE WHEN cfg.purchased_only THEN LEAST(v_diamonds, v_purchased)::bigint ELSE v_diamonds::bigint END;

  SELECT count(*)::integer,max(created_at) INTO v_today,v_last FROM public.diamond_game_round_book
   WHERE host_id=v_host AND user_id=v_user AND game=p_game
   AND (created_at AT TIME ZONE 'America/Chicago')::date=(now() AT TIME ZONE 'America/Chicago')::date;
  IF v_last IS NOT NULL THEN
    v_wait := GREATEST(0, cfg.min_seconds_between_rounds - floor(extract(epoch FROM (now() - v_last)))::integer);
  END IF;
  SELECT true, COALESCE(cm.chip_balance, 0) INTO v_member, v_member_chips
    FROM public.club_members cm
   WHERE cm.club_id = p_club_id AND cm.user_id = v_user
     AND COALESCE(cm.status, 'active') IN ('active', 'approved') LIMIT 1;
  v_frozen := public.fn_platform_frozen()
           OR EXISTS (SELECT 1 FROM public.ca_payout_freeze f WHERE f.scope = p_game AND f.cleared_at IS NULL);

  RETURN public.fn_diamond_player_payload(jsonb_build_object(
    'ok', true, 'available', cfg.enabled AND public.fn_diamond_spins_owner_agreed(v_host,v_kind), 'game', p_game, 'host_id', v_host, 'host_kind', v_kind, 'club_id', p_club_id,
    'config', jsonb_build_object(
      'diamonds_per_chip', v_rate, 'min_bet_diamonds', cfg.min_bet_diamonds, 'max_bet_diamonds', cfg.max_bet_diamonds,
      'exposure_allowance_chips', cfg.exposure_allowance_chips, 'cap_fraction', cfg.cap_fraction,
      'max_multiplier_cents', cfg.max_multiplier_cents, 'growth_k', cfg.growth_k, 'payout_version', CASE WHEN p_game = 'crash' THEN 7 END,
      'purchased_only', cfg.purchased_only, 'max_rounds_per_player_per_day', cfg.max_rounds_per_player_per_day,
      'min_seconds_between_rounds', cfg.min_seconds_between_rounds),
    'bets', COALESCE(v_bets, '[]'::jsonb),
    'tables', COALESCE(v_tables, '[]'::jsonb),
    'open_round', v_open,
    'pool', jsonb_build_object(
      'rounds', COALESCE(pool.rounds, 0), 'intake_diamonds', COALESCE(pool.intake_diamonds, 0),'wheel_allocated_diamonds',COALESCE(pool.wheel_allocated_diamonds,0),
      'chips_paid', COALESCE(pool.chips_paid, 0),
      'reserved_chips', COALESCE(pool.reserved_chips, 0),
      'intake_chips', round(COALESCE((pool.intake_diamonds+COALESCE(pool.wheel_allocated_diamonds,0)), 0)::numeric / v_rate, 2),
      'promo_wallet_chips', public.fn_diamond_game_promo(v_host, v_kind),
      'bank_chips', public.fn_diamond_game_bank(v_host, v_kind),
      'cover_chips', v_bank,
      'headroom_chips', round((COALESCE(pool.intake_diamonds, 0)+COALESCE(pool.wheel_allocated_diamonds,0))::numeric / v_rate, 2) + cfg.exposure_allowance_chips - COALESCE(pool.chips_paid, 0) - COALESCE(pool.reserved_chips, 0),
      'realized_rtp', CASE WHEN COALESCE((pool.intake_diamonds+COALESCE(pool.wheel_allocated_diamonds,0)), 0) > 0
                           THEN round(COALESCE(pool.chips_paid, 0) / ((pool.intake_diamonds+COALESCE(pool.wheel_allocated_diamonds,0))::numeric / v_rate), 4) END),
    'player', jsonb_build_object(
      'diamonds', v_diamonds, 'purchased_available', v_purchased, 'spendable', v_spendable,
      'rounds_today', v_today, 'seconds_until_next', v_wait,
      -- The same one figure the wheel shows, from the same helper.
      'diamonds_today', public.fn_diamond_games_spent_today(v_host, v_user),
      'is_member', COALESCE(v_member, false), 'member_chips', v_member_chips),
    'frozen', v_frozen),v_host,v_kind);
END $function$;

CREATE OR REPLACE FUNCTION public.fn_spin_owner_state(p_club_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE v_owner uuid; v_r public.spin_bonus_pools%ROWTYPE; v_required numeric; v_floor numeric;
BEGIN
  v_owner := public.fn_spin_reserve_owner(p_club_id);
  IF NOT smarter_private.caller_may_see_club(v_owner) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_a_member');
  END IF;
  SELECT * INTO v_r FROM public.spin_bonus_pools WHERE club_id = v_owner;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', true, 'owner_id', v_owner,
      'owner_kind', public.fn_spin_owner_kind(v_owner),
      'is_active', false, 'balance', 0, 'offered_max_stake', 0,
      'required_seed', 0, 'seeded_amount', 0, 'seed_returned_amount', 0,
      'seed_repayable_in', 0, 'collected_from_play', 0, 'total_drawn', 0,
      'spin_count', 0, 'bonus_count', 0, 'seed_is_repayable', true,
      'repay_floor', 0, 'repay_trigger_at', 0, 'next_instalment', 0);
  END IF;

  v_required := CASE
    WHEN v_r.seeded_amount > 0 AND v_r.required_seed_at_activation > 0
      THEN v_r.required_seed_at_activation
    ELSE public.fn_spin_required_seed(v_r.offered_max_stake)
  END;
  -- The floor is the board's, not the loan's: it is what the pool must always
  -- hold to pay its biggest advertised prize, whether or not anything is owed.
  v_floor := COALESCE(NULLIF(v_r.required_seed_at_activation, 0), v_required);

  RETURN jsonb_build_object(
    'ok', true, 'owner_id', v_owner, 'owner_kind', v_r.owner_kind,
    'is_active', v_r.is_active AND v_r.activated_at IS NOT NULL,
    'activated_at', v_r.activated_at, 'balance', v_r.balance,
    'offered_max_stake', v_r.offered_max_stake, 'required_seed', v_required,
    'seeded_amount', v_r.seeded_amount, 'seed_source_wallet', v_r.seed_source_wallet,
    'seed_returned_amount', v_r.seed_returned_amount,
    'seed_returned_at', v_r.seed_returned_at,
    'seed_repayable_in', CASE WHEN v_r.seeded_amount > 0
                              THEN GREATEST(round(v_floor * 1.25, 2) - v_r.balance, 0)
                              ELSE 0 END,
    'seed_is_repayable', (v_r.seeded_amount = 0 OR v_r.seed_source_wallet IS NOT NULL),
    'repay_floor', v_floor,
    'repay_trigger_at', round(v_floor * 1.25, 2),
    'next_instalment', public.fn_spin_seed_instalment(v_r.balance, v_r.seeded_amount, v_floor),
    'collected_from_play', v_r.total_deposited, 'total_drawn', v_r.total_drawn,
    'spin_count', v_r.spin_count, 'bonus_count', v_r.bonus_count);
END;
$function$;

CREATE OR REPLACE FUNCTION public.fn_spin_tier_availability()
 RETURNS TABLE(club_id uuid, can_draw_100x boolean)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
  SELECT c.id AS club_id,
         p.balance >= (p.highest_stake * 100::numeric * 1.5) AS can_draw_100x
    FROM public.clubs c
    JOIN public.spin_bonus_pools p ON p.club_id = public.fn_spin_reserve_owner(c.id)
   WHERE (SELECT auth.uid()) IS NOT NULL
     AND smarter_private.caller_may_see_club(c.id);
$function$;

CREATE OR REPLACE FUNCTION public.fn_lightning_pool_status(p_cluster_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid     uuid := auth.uid();
  v_service boolean := coalesce(auth.role(), '') = 'service_role';
  g         record;
  v_health  jsonb;
  v_cfg     jsonb;
  v_live    integer;
  v_status  text;
  v_ar_used  integer;
  v_ar_total numeric;
BEGIN
  IF p_cluster_id IS NULL OR (v_uid IS NULL AND NOT v_service) THEN
    RETURN NULL;
  END IF;
  -- THE LOBBY'S OWN RULE (policy cash_games_read): visible unless the
  -- ruleset marks it private, and a private Cluster to members of its club.
  SELECT cg.id, cg.cluster_mode, cg.enabled, cg.lightning_enabled INTO g
    FROM public.cash_games cg
   WHERE cg.id = p_cluster_id
     AND (v_service
          OR (NOT coalesce(((cg.ruleset_snapshot -> 'options') ->> 'is_private')::boolean, false)
              AND smarter_private.caller_may_see_club(COALESCE(cg.union_id, cg.club_id)))
          OR EXISTS (SELECT 1 FROM public.clubs c WHERE c.id = cg.club_id AND c.owner_id = v_uid)
          OR EXISTS (SELECT 1 FROM public.club_members cm
                      WHERE cm.club_id = cg.club_id AND cm.user_id = v_uid
                        AND cm.status IN ('active', 'approved')));
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  v_health := public.fn_cash_cluster_pool_health(p_cluster_id, clock_timestamp());
  v_live := CASE WHEN coalesce((v_health ->> 'ok')::boolean, false)
                 THEN coalesce((v_health ->> 'live_eligible')::integer, 0) ELSE 0 END;
  v_cfg := public.fn_lightning_config(p_cluster_id);
  v_status := CASE
    WHEN g.cluster_mode = 'pending_off' THEN 'THIN'
    WHEN g.cluster_mode IS DISTINCT FROM 'lightning' THEN 'BUILDING'
    WHEN v_live >= (v_cfg ->> 'diversity_large_min')::integer THEN 'HOT'
    WHEN v_live >= (v_cfg ->> 'diversity_medium_min')::integer THEN 'ACTIVE'
    ELSE 'THIN' END;
  -- 20261008043021: THE CLIENT CONTRACT IS {players, status, joinable,
  -- multi_table_limit}. cluster_mode leaked frozen, paused and the pending
  -- states to players; the lobby-facing facts are whether the pool can be
  -- entered right now and the per-platform limits the entry door enforces.
  -- LIGHTNING PHASE 12 (20261009143757): THE AUTO-REBUY STATUS LINE. The
  -- client cannot read fn_lightning_config (service_role only, and it stays
  -- so); this door already reads it as its owner, so the settings come from
  -- there (its clamps, its validation) and the usage from the CALLER'S OWN
  -- open pool session in this Cluster, null without one.
  SELECT ps.auto_rebuys, ps.auto_rebuy_total INTO v_ar_used, v_ar_total
    FROM public.lightning_pool_session ps
   WHERE ps.cluster_id = g.id AND ps.player_id = v_uid AND ps.exited_at IS NULL
   ORDER BY ps.entered_at DESC, ps.id
   LIMIT 1;
  RETURN jsonb_build_object('players', v_live, 'status', v_status,
    'joinable', (g.cluster_mode = 'lightning' AND coalesce(g.lightning_enabled, false) AND g.enabled IS TRUE
                 AND coalesce((v_cfg ->> 'lightning_joins_enabled')::boolean, true)),
    -- LIGHTNING PHASE 13 (20261009235505): the pool closed to newcomers by an
    -- operator, and Lightning ending (an emergency drain in flight).
    'joins_enabled', coalesce((v_cfg ->> 'lightning_joins_enabled')::boolean, true),
    'draining', (g.cluster_mode = 'draining'
                 OR EXISTS (SELECT 1 FROM public.lightning_cluster_drain d
                             WHERE d.cluster_id = g.id AND d.completed_at IS NULL)),
    'multi_table_limit', v_cfg -> 'multi_table_limit',
    'auto_rebuy', jsonb_build_object(
      'enabled', v_cfg -> 'auto_rebuy_enabled',
      'trigger', v_cfg -> 'auto_rebuy_trigger',
      'threshold_bb', v_cfg -> 'auto_rebuy_threshold_bb',
      'threshold_pct', v_cfg -> 'auto_rebuy_threshold_pct',
      'target', v_cfg -> 'auto_rebuy_target',
      'max_count', v_cfg -> 'auto_rebuy_max_count',
      'session_cap', v_cfg -> 'auto_rebuy_session_cap',
      'used_count', to_jsonb(v_ar_used),
      'used_total', to_jsonb(v_ar_total)));
END
$function$;

CREATE OR REPLACE FUNCTION public.fn_ca_tournament_prize_funding(p_tournament_id uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT jsonb_build_object(
    'tournament_id', t.id,
    'collected', greatest(0, round(e.gross_in - e.fee_entries_in + e.satellite_in
                                   - e.refund_prize - e.refund_bounty, 2)),
    'overlay', greatest(0, round(e.overlay_in, 2)))
    || public.fn_ca_guarantee_funding(t.id)
    || jsonb_build_object('prize_pool', round(coalesce(t.prize_pool, 0), 2),
         'bounty_pool', round(coalesce(t.bounty_pool, 0), 2),
         'rake', round(coalesce(t.total_rake, 0), 2),
         'finalized', coalesce(t.prize_pool_finalized, false))
  FROM public.tournaments t JOIN public.tournament_escrow e ON e.tournament_id=t.id
  WHERE t.id=p_tournament_id AND e.enforced
    AND public.fn_ca_can_read_tournament_roster(t.id);
$function$;

CREATE OR REPLACE FUNCTION public.fn_community_search(p_query text, p_scope text DEFAULT 'all'::text, p_limit integer DEFAULT 12)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'extensions', 'pg_temp'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_query text := lower(regexp_replace(btrim(coalesce(p_query, '')), '\s+', ' ', 'g'));
  v_limit integer := least(greatest(coalesce(p_limit, 12), 1), 40);
  v_tokens text[];
  v_fuzzy boolean;
  v_clubs jsonb := '[]'::jsonb;
  v_tables jsonb := '[]'::jsonb;
  v_tournaments jsonb := '[]'::jsonb;
  v_club_total integer := 0;
  v_table_total integer := 0;
  v_tournament_total integer := 0;
  v_health jsonb;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '28000';
  END IF;
  IF p_scope IS NULL OR p_scope NOT IN ('all', 'clubs', 'tables', 'tournaments') THEN
    RAISE EXCEPTION 'Invalid search scope' USING ERRCODE = '22023';
  END IF;
  IF length(v_query) > 64 THEN
    RAISE EXCEPTION 'Search must be 64 characters or fewer' USING ERRCODE = '22023';
  END IF;

  SELECT coalesce(array_agg(t), '{}'::text[])
    INTO v_tokens
    FROM (
      SELECT t FROM unnest(string_to_array(v_query, ' ')) AS t
       WHERE t <> ''
       LIMIT 6
    ) s;
  v_fuzzy := length(v_query) >= 3;

  -- Index health is measured on every call. It is what "Live Indexes" shows.
  SELECT jsonb_build_object(
    'clubs', (SELECT count(*) FROM public.clubs c WHERE coalesce(c.status, 'active') = 'active'),
    'players', (
      SELECT count(*)
        FROM public.profiles p
        LEFT JOIN public.player_search_preferences sp ON sp.user_id = p.id
       WHERE coalesce(sp.discoverable, true) AND public.fn_ca_listed_player(p.id)
    ),
    'tables', (
      SELECT count(*) FROM public.tables t
       WHERE t.is_deleted = false AND t.status <> 'closed' AND t.tournament_id IS NULL
    ),
    'tournaments', (
      SELECT count(*) FROM public.tournaments t
       WHERE t.status IN ('ANNOUNCED', 'REGISTERING', 'RUNNING')
    )
  ) INTO v_health;

  IF cardinality(v_tokens) = 0 THEN
    RETURN jsonb_build_object(
      'query', v_query, 'scope', p_scope, 'fuzzy', false, 'limit', v_limit,
      'clubs', v_clubs, 'tables', v_tables, 'tournaments', v_tournaments,
      'totals', jsonb_build_object('clubs', 0, 'tables', 0, 'tournaments', 0),
      'index_health', v_health
    );
  END IF;

  -- CLUBS (and unions: a union's lobby row lives in clubs with is_union)
  IF p_scope IN ('all', 'clubs') THEN
    WITH matched AS (
      SELECT c.*,
             public.fn_community_search_score(
               concat_ws(' ', c.name, c.slug, c.code, c.club_id::text, c.tagline),
               v_tokens, v_fuzzy
             ) AS score
        FROM public.clubs c
       WHERE coalesce(c.status, 'active') = 'active'
    ),
    ranked AS (
      SELECT m.*,
             row_number() OVER (
               ORDER BY m.score DESC, coalesce(m.is_union, false) DESC,
                        m.member_count DESC NULLS LAST, m.name
             ) AS ord
        FROM matched m
       WHERE m.score IS NOT NULL
    ),
    picked AS (
      SELECT r.*,
             CASE
               WHEN coalesce(r.is_union, false) THEN
                 (SELECT u.member_count FROM public.fn_batch_union_realtime_member_counts(ARRAY[r.id]) u)
               ELSE
                 (SELECT k.member_count FROM public.fn_batch_club_realtime_member_counts(ARRAY[r.id]) k)
             END AS live_member_count,
             (
               SELECT count(*)
                 FROM public.tables t
                WHERE t.is_deleted = false AND t.status <> 'closed' AND t.tournament_id IS NULL
                  AND coalesce(t.is_private, false) = false
                  AND (t.club_id = r.id
                       OR (coalesce(r.is_union, false)
                           AND t.club_id IN (SELECT uc.club_id FROM public.union_clubs uc WHERE uc.union_id = r.id)))
             ) AS live_table_count,
             (
               SELECT coalesce(sum(t.current_players), 0)
                 FROM public.tables t
                WHERE t.is_deleted = false AND t.status <> 'closed' AND t.tournament_id IS NULL
                  AND coalesce(t.is_private, false) = false
                  AND (t.club_id = r.id
                       OR (coalesce(r.is_union, false)
                           AND t.club_id IN (SELECT uc.club_id FROM public.union_clubs uc WHERE uc.union_id = r.id)))
             ) AS live_seated,
             (
               SELECT count(*) FROM public.tournaments tt
                WHERE tt.status IN ('ANNOUNCED', 'REGISTERING', 'RUNNING')
                  AND coalesce(tt.is_private, false) = false
                  AND (tt.club_id = r.id OR tt.union_id = r.id)
             ) AS live_tournament_count,
             (
               SELECT cm.status FROM public.club_members cm
                WHERE cm.club_id = r.id AND cm.user_id = v_uid
                LIMIT 1
             ) AS viewer_status,
             (SELECT pu.name FROM public.clubs pu WHERE pu.id = r.union_id AND pu.id <> r.id) AS union_name
        FROM ranked r
       WHERE r.ord <= v_limit
    )
    SELECT (SELECT count(*) FROM ranked)::integer,
           (SELECT coalesce(jsonb_agg(jsonb_build_object(
              'id', p.id,
              'slug', p.slug,
              'club_number', p.club_id,
              'name', p.name,
              'tagline', p.tagline,
              'description', p.description,
              'image_url', coalesce(nullif(p.logo_url, ''), nullif(p.avatar_url, ''), nullif(p.logo, '')),
              'card_image_url', nullif(p.card_image_url, ''),
              'is_union', coalesce(p.is_union, false),
              'union_id', p.union_id,
              'union_name', p.union_name,
              'member_count', coalesce(p.live_member_count, p.member_count, 0),
              'online_count', coalesce(p.online_count, 0),
              'table_count', p.live_table_count,
              'seated_count', p.live_seated,
              'tournament_count', p.live_tournament_count,
              'level', p.level,
              'is_public', coalesce(p.is_public, true),
              'requires_approval', coalesce(p.requires_approval, false),
              'viewer_status', p.viewer_status,
              'match_score', round(p.score::numeric, 3)
            ) ORDER BY p.ord), '[]'::jsonb) FROM picked p)
      INTO v_club_total, v_clubs;
  END IF;

  -- TABLES (cash / open ring games)
  IF p_scope IN ('all', 'tables') THEN
    WITH visible AS (
      SELECT t.id, t.name, t.game_variant, t.game_type, t.stakes, t.small_blind, t.big_blind,
             t.current_players, t.max_players, t.status, t.club_id, t.is_featured, t.label_as_new,
             t.hide_club_name, t.created_at,
             c.name AS club_name, c.slug AS club_slug, c.is_union AS club_is_union
        FROM public.tables t
        LEFT JOIN public.clubs c ON c.id = t.club_id
       WHERE t.is_deleted = false
         AND t.status <> 'closed'
         AND t.tournament_id IS NULL
         AND coalesce(t.is_template, false) = false
         AND (
           coalesce(t.is_private, false) = false
           OR t.club_id IS NULL
           OR public.is_club_member(t.club_id, v_uid)
           OR c.owner_id = v_uid
           OR public.fn_union_oversees_club(t.club_id, v_uid)
         )
         AND (t.club_id IS NULL OR c.is_public IS NOT FALSE
              OR smarter_private.caller_may_see_club(COALESCE(t.union_id, t.club_id)))
    ),
    matched AS (
      SELECT v.*,
             coalesce(
               public.fn_community_search_score(
                 concat_ws(' ', v.name, v.game_variant, v.game_type, v.stakes), v_tokens, v_fuzzy),
               0.7 * public.fn_community_search_score(
                 concat_ws(' ', v.name, v.game_variant, v.game_type, v.stakes, v.club_name), v_tokens, v_fuzzy)
             ) AS score
        FROM visible v
    ),
    ranked AS (
      SELECT m.*,
             row_number() OVER (
               ORDER BY m.score DESC, m.current_players DESC NULLS LAST,
                        (m.status = 'running') DESC, m.name
             ) AS ord
        FROM matched m
       WHERE m.score IS NOT NULL
    )
    SELECT (SELECT count(*) FROM ranked)::integer,
           (SELECT coalesce(jsonb_agg(jsonb_build_object(
              'id', r.id,
              'name', r.name,
              'game_variant', r.game_variant,
              'game_type', r.game_type,
              'stakes', r.stakes,
              'small_blind', r.small_blind,
              'big_blind', r.big_blind,
              'current_players', coalesce(r.current_players, 0),
              'max_players', coalesce(r.max_players, 9),
              'status', r.status,
              'is_featured', coalesce(r.is_featured, false),
              'is_new', coalesce(r.label_as_new, false),
              'club_id', r.club_id,
              'club_name', CASE WHEN coalesce(r.hide_club_name, false) THEN NULL ELSE r.club_name END,
              'club_slug', r.club_slug,
              'club_is_union', coalesce(r.club_is_union, false),
              'match_score', round(r.score::numeric, 3)
            ) ORDER BY r.ord), '[]'::jsonb) FROM ranked r WHERE r.ord <= v_limit)
      INTO v_table_total, v_tables;
  END IF;

  -- TOURNAMENTS (announced, registering, running)
  IF p_scope IN ('all', 'tournaments') THEN
    WITH visible AS (
      SELECT t.id, t.name, t.status, t.tournament_type, t.variant, t.game_type,
             t.buy_in_amount, t.buy_in_fee, t.guaranteed_prize, t.prize_pool,
             t.current_players, t.max_players, t.format_contract, t.start_time, t.club_id, t.union_id,
             t.is_bounty, t.is_pko, t.is_mystery_bounty, t.is_turbo, t.hide_club_name,
             c.name AS club_name, c.slug AS club_slug
        FROM public.tournaments t
        LEFT JOIN public.clubs c ON c.id = t.club_id
       WHERE t.status IN ('ANNOUNCED', 'REGISTERING', 'RUNNING')
         AND (
           coalesce(t.is_private, false) = false
           OR t.club_id IS NULL
           OR public.is_club_member(t.club_id, v_uid)
           OR c.owner_id = v_uid
         )
         AND (t.club_id IS NULL OR c.is_public IS NOT FALSE
              OR smarter_private.caller_may_see_club(COALESCE(t.union_id, t.club_id)))
    ),
    matched AS (
      SELECT v.*,
             coalesce(
               public.fn_community_search_score(
                 concat_ws(' ', v.name, v.variant, v.game_type, v.tournament_type), v_tokens, v_fuzzy),
               0.7 * public.fn_community_search_score(
                 concat_ws(' ', v.name, v.variant, v.game_type, v.tournament_type, v.club_name), v_tokens, v_fuzzy)
             ) AS score
        FROM visible v
    ),
    ranked AS (
      SELECT m.*,
             row_number() OVER (
               ORDER BY m.score DESC,
                        CASE m.status WHEN 'RUNNING' THEN 0 WHEN 'REGISTERING' THEN 1 ELSE 2 END,
                        m.start_time ASC NULLS LAST, m.name
             ) AS ord
        FROM matched m
       WHERE m.score IS NOT NULL
    )
    SELECT (SELECT count(*) FROM ranked)::integer,
           (SELECT coalesce(jsonb_agg(jsonb_build_object(
              'id', r.id,
              'name', r.name,
              'status', r.status,
              'tournament_type', r.tournament_type,
              'format_contract', r.format_contract,
              'variant', r.variant,
              'buy_in_amount', coalesce(r.buy_in_amount, 0),
              'buy_in_fee', coalesce(r.buy_in_fee, 0),
              'guaranteed_prize', coalesce(r.guaranteed_prize, 0),
              'prize_pool', coalesce(r.prize_pool, 0),
              'current_players', coalesce(r.current_players, 0),
              'max_players', r.max_players,
              'start_time', r.start_time,
              'is_bounty', coalesce(r.is_bounty, false) OR coalesce(r.is_pko, false) OR coalesce(r.is_mystery_bounty, false),
              'is_turbo', coalesce(r.is_turbo, false),
              'club_id', r.club_id,
              'club_name', CASE WHEN coalesce(r.hide_club_name, false) THEN NULL ELSE r.club_name END,
              'club_slug', r.club_slug,
              'is_registered', EXISTS (
                SELECT 1 FROM public.tournament_players tp
                 WHERE tp.tournament_id = r.id AND tp.user_id = v_uid
                   AND tp.status IN ('registered', 'playing')
              ),
              'match_score', round(r.score::numeric, 3)
            ) ORDER BY r.ord), '[]'::jsonb) FROM ranked r WHERE r.ord <= v_limit)
      INTO v_tournament_total, v_tournaments;
  END IF;

  RETURN jsonb_build_object(
    'query', v_query,
    'scope', p_scope,
    'fuzzy', v_fuzzy,
    'limit', v_limit,
    'clubs', v_clubs,
    'tables', v_tables,
    'tournaments', v_tournaments,
    'totals', jsonb_build_object(
      'clubs', v_club_total, 'tables', v_table_total, 'tournaments', v_tournament_total
    ),
    'index_health', v_health
  );
END;
$function$;

CREATE OR REPLACE FUNCTION public.ca_can_view_club(p_club_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT
    session_user IN ('postgres', 'supabase_admin')
    OR coalesce(auth.role(), '') = 'service_role'
    OR (
      auth.uid() IS NOT NULL
      AND (
        EXISTS (
          SELECT 1 FROM club_members cm
          WHERE cm.club_id = p_club_id
            AND cm.user_id = auth.uid()
            AND coalesce(cm.status, 'active') IN ('active', 'approved')
        )
        OR EXISTS (
          SELECT 1 FROM clubs c WHERE c.id = p_club_id AND c.owner_id = auth.uid()
        )
        OR EXISTS (
          SELECT 1 FROM profiles pr
          WHERE pr.id = auth.uid() AND coalesce(pr.is_admin, false)
        )
      )
    );
$function$;

CREATE OR REPLACE FUNCTION public.fn_ca_can_review_integrity(p_club_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT p_club_id IS NOT NULL
     AND auth.uid() IS NOT NULL
     AND (
       coalesce(fn_is_platform_admin(), false)
       OR EXISTS (SELECT 1 FROM clubs c WHERE c.id = p_club_id AND c.owner_id = auth.uid())
       OR EXISTS (
         SELECT 1 FROM club_members cm
          WHERE cm.club_id = p_club_id
            AND cm.user_id = auth.uid()
            AND cm.role IN ('owner', 'co_owner', 'admin')
            AND coalesce(cm.status, 'active') IN ('active', 'approved')
       )
     );
$function$;

CREATE OR REPLACE FUNCTION public.fn_set_club_rules(p_club_id uuid, p_rules text)
 RETURNS TABLE(club_id uuid, rules_text text, updated_at timestamp with time zone)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_uid   uuid := auth.uid();
  v_role  text;
  v_text  text;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'not_authenticated' USING ERRCODE = '28000';
  END IF;
  IF p_club_id IS NULL THEN
    RAISE EXCEPTION 'no club was named' USING ERRCODE = '22004';
  END IF;

  -- Owner, co-owner or admin. The owner is checked separately because a club's
  -- owner is not required to hold a `club_members` row.
  SELECT lower(cm.role) INTO v_role
    FROM public.club_members cm
   WHERE cm.club_id = p_club_id AND cm.user_id = v_uid
     AND coalesce(cm.status, 'approved') IN ('active', 'approved');

  IF NOT (EXISTS (SELECT 1 FROM public.clubs c
                   WHERE c.id = p_club_id AND c.owner_id = v_uid)
          OR COALESCE(v_role IN ('owner', 'co_owner', 'admin'), false)) THEN
    RAISE EXCEPTION 'only an owner, co-owner or admin can change the club rules'
      USING ERRCODE = '42501';
  END IF;

  -- 60,000 characters is the page's own cap. Enforced here as well, because a
  -- limit that lives only in a text area is not a limit.
  v_text := left(coalesce(p_rules, ''), 60000);

  -- ONE KEY. Never a read-modify-write of the whole document: everything else
  -- in `settings` is left exactly as the row holds it at the moment of the
  -- write, so a concurrent buy-in change cannot be rolled back by a rules save.
  UPDATE public.clubs c
     SET settings = jsonb_set(
           coalesce(c.settings, '{}'::jsonb), '{rules_text}', to_jsonb(v_text), true)
   WHERE c.id = p_club_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'no club with that id' USING ERRCODE = 'P0002';
  END IF;

  RETURN QUERY
  SELECT c.id, c.settings ->> 'rules_text', c.updated_at
    FROM public.clubs c WHERE c.id = p_club_id;
END;
$function$;

CREATE OR REPLACE FUNCTION public.ca_promo_vault_grant(p_club_id uuid, p_item_key text, p_recipient_user_id uuid, p_quantity integer, p_note text DEFAULT NULL::text, p_op_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_scope     uuid[];
  v_held      int;
  v_qty       int;
  v_remaining int;
  v_del       record;
  v_prior     record;
  v_purchase  uuid;
  v_expires   timestamptz;
BEGIN
  -- A dead session moves no money and changes no role (20261211015845).
  IF NOT public.fn_caller_session_is_live() THEN
    RAISE EXCEPTION 'SESSION_REVOKED: this session is signed out - sign in again' USING ERRCODE = '28000';
  END IF;
  IF auth.uid() IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'You Must Be Signed In To Send Items.');
  END IF;

  IF NOT public.fn_promo_vault_can_manage(p_club_id) THEN
    RETURN jsonb_build_object(
      'success', false,
      'error', 'Only An Owner, Co-Owner Or Admin Can Send From This Vault.'
    );
  END IF;

  -- A REPEAT UNDER THE SAME KEY REPLAYS. Checked before anything is read for
  -- update, so a retry costs nothing and cannot send twice.
  IF p_op_id IS NOT NULL THEN
    SELECT r.id, r.item_key, r.quantity, r.recipient_user_id, r.delivered_ref
      INTO v_prior
      FROM public.promo_vault_records r
     WHERE r.club_id = p_club_id AND r.op_id = p_op_id;
    IF FOUND THEN
      RETURN jsonb_build_object(
        'success', true, 'error', NULL, 'replayed', true,
        'record_id', v_prior.id, 'item_key', v_prior.item_key,
        'quantity', v_prior.quantity, 'delivered_ref', v_prior.delivered_ref,
        'remaining', (SELECT quantity FROM public.promo_vault_inventory
                       WHERE club_id = p_club_id AND item_key = v_prior.item_key));
    END IF;
  END IF;

  v_qty := coalesce(p_quantity, 0);
  IF v_qty <= 0 THEN
    RETURN jsonb_build_object('success', false, 'error', 'Choose At Least One Item To Send.');
  END IF;
  IF v_qty > 999 THEN
    RETURN jsonb_build_object('success', false, 'error', 'You Can Send At Most 999 At A Time.');
  END IF;

  IF p_recipient_user_id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Choose A Player To Send This To.');
  END IF;

  -- CAN THIS ITEM REACH A PLAYER AT ALL? Asked BEFORE the stock is touched, so
  -- a refusal leaves the shelf exactly as it was.
  SELECT * INTO v_del FROM public.fn_promo_vault_delivery_for(p_item_key);
  IF v_del.why_not IS NOT NULL THEN
    RETURN jsonb_build_object('success', false, 'error', v_del.why_not, 'undeliverable', true);
  END IF;

  v_scope := public.fn_club_scope_ids(p_club_id);
  IF NOT EXISTS (
    SELECT 1 FROM public.club_members cm
    WHERE cm.user_id = p_recipient_user_id
      AND cm.club_id = ANY(v_scope)
      AND coalesce(cm.status, 'approved') IN ('active', 'approved')
  ) THEN
    RETURN jsonb_build_object(
      'success', false,
      'error', 'That Player Is Not A Member Of This Club Or Union.'
    );
  END IF;

  SELECT quantity INTO v_held
  FROM public.promo_vault_inventory
  WHERE club_id = p_club_id AND item_key = p_item_key
  FOR UPDATE;

  IF NOT FOUND OR coalesce(v_held, 0) < v_qty THEN
    RETURN jsonb_build_object(
      'success', false,
      'error', format(
        'Not Enough In The Vault. You Hold %s Of This Item.',
        coalesce(v_held, 0)::text
      ),
      'remaining', coalesce(v_held, 0)
    );
  END IF;

  UPDATE public.promo_vault_inventory
  SET quantity = quantity - v_qty,
      updated_at = now()
  WHERE club_id = p_club_id AND item_key = p_item_key
  RETURNING quantity INTO v_remaining;

  -- THE DELIVERY. One row per grant, carrying the whole pack, in the same
  -- transaction as the decrement - so the stock and the entitlement move
  -- together or neither moves.
  IF v_del.duration_days IS NOT NULL THEN
    v_expires := now() + make_interval(days => v_del.duration_days);
  END IF;

  INSERT INTO public.feature_purchases
    (user_id, feature, cost, usage_type, uses_remaining, expires_at)
  VALUES
    (p_recipient_user_id, v_del.feature, 0, 'per_use',
     v_del.uses_per_unit * v_qty, v_expires)
  RETURNING id INTO v_purchase;

  INSERT INTO public.promo_vault_records
    (club_id, item_key, action, quantity, diamonds_spent, actor_user_id,
     recipient_user_id, note, op_id, delivered_ref)
  VALUES
    (p_club_id, p_item_key, 'grant', v_qty, 0, auth.uid(),
     p_recipient_user_id, nullif(btrim(p_note), ''), p_op_id, v_purchase);

  RETURN jsonb_build_object(
    'success', true, 'error', NULL, 'replayed', false,
    'remaining', v_remaining,
    'delivered_ref', v_purchase,
    'delivered_feature', v_del.feature,
    'delivered_uses', v_del.uses_per_unit * v_qty,
    'expires_at', v_expires);
END;
$function$;

CREATE OR REPLACE FUNCTION public.fn_promo_vault_visible(p_club_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT EXISTS (
    SELECT 1
    FROM public.club_members cm
    WHERE cm.user_id = auth.uid()
      AND COALESCE(cm.status, 'active') IN ('active', 'approved')
      AND (
        cm.club_id = p_club_id
        OR p_club_id = ANY(public.fn_club_scope_ids(cm.club_id))
      )
  )
  OR EXISTS (
    SELECT 1 FROM public.clubs c
    WHERE c.owner_id = auth.uid()
      AND (c.id = p_club_id OR p_club_id = ANY(public.fn_club_scope_ids(c.id)))
  );
$function$;

CREATE OR REPLACE FUNCTION public.fn_update_table_bomb_settings(p_table_id uuid, p_settings jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_uid   uuid := auth.uid();
  v_club  uuid;
  v_role  text;
  v_owner boolean := false;
  v_before jsonb;
  v_after  jsonb;
  v_enabled   boolean;
  v_mode      text;
  v_freq      int;
  v_interval  int;
  v_boards    int;
  v_minp      int;
  v_anteBBraw numeric;
  v_anteBB    int;
  v_anteFix   numeric;
  v_variant   text;
  v_button    text;
  v_announce  int;
BEGIN
  IF v_uid IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'not_authenticated');
  END IF;

  SELECT club_id INTO v_club FROM public.tables WHERE id = p_table_id;
  IF v_club IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'table_not_found');
  END IF;

  SELECT EXISTS (SELECT 1 FROM public.clubs c WHERE c.id = v_club AND c.owner_id = v_uid)
    INTO v_owner;
  SELECT lower(cm.role) INTO v_role
  FROM public.club_members cm
  WHERE cm.club_id = v_club AND cm.user_id = v_uid
    AND COALESCE(cm.status, 'active') IN ('active', 'approved')
  LIMIT 1;

  IF NOT COALESCE(v_owner OR v_role IN ('owner', 'co_owner', 'admin'), false) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'not_authorized');
  END IF;

  -- THE TEMPLATE IS THE ONE AUTHORITY (launch audit 2026-10-05). A table that
  -- belongs to a cash game has these columns written back from the game's
  -- ruleset on every cluster tick, so an edit here was undone within seconds
  -- after wiping the bomb schedule. Refused before anything is written.
  IF EXISTS (
    SELECT 1 FROM public.tables t WHERE t.id = p_table_id AND t.cluster_id IS NOT NULL
  ) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'set_by_the_game_template');
  END IF;

  v_enabled := COALESCE((p_settings ->> 'bomb_pot_enabled')::boolean, false);

  v_mode := lower(COALESCE(p_settings ->> 'bomb_pot_trigger_mode', 'every_n_hands'));
  IF v_mode NOT IN ('every_n_hands', 'once_per_orbit', 'timed', 'bomb_pot_only') THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'bad_trigger_mode');
  END IF;

  v_freq := GREATEST(COALESCE((p_settings ->> 'bomb_pot_frequency')::int, 0), 0);
  IF v_enabled AND v_mode = 'every_n_hands' AND v_freq < 1 THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'frequency_must_be_at_least_1');
  END IF;

  v_interval := COALESCE((p_settings ->> 'bomb_pot_interval_seconds')::int, 0);
  IF v_enabled AND v_mode = 'timed' AND v_interval < 60 THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'interval_must_be_at_least_60s');
  END IF;

  v_boards := LEAST(GREATEST(COALESCE((p_settings ->> 'bomb_pot_board_count')::int, 1), 1), 3);
  v_minp   := LEAST(GREATEST(COALESCE((p_settings ->> 'bomb_pot_min_players')::int, 3), 2), 10);

  -- WHOLE BIG BLINDS. The column is an integer; rounding here rather than on
  -- assignment means the caller is TOLD what was stored (ante_multiplier_rounded
  -- in the return) instead of discovering it later at the table.
  v_anteBBraw := GREATEST(COALESCE((p_settings ->> 'bomb_pot_ante_multiplier')::numeric, 0), 0);
  v_anteBB    := LEAST(round(v_anteBBraw)::int, 100);

  v_anteFix := NULLIF(GREATEST(COALESCE((p_settings ->> 'bomb_pot_ante_fixed')::numeric, 0), 0), 0);

  v_variant := NULLIF(lower(COALESCE(p_settings ->> 'bomb_pot_variant', '')), '');
  IF v_variant IS NOT NULL AND v_variant NOT IN ('nlh', 'plo4', 'plo5', 'plo6') THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'bad_variant');
  END IF;

  v_button := lower(COALESCE(p_settings ->> 'bomb_pot_button_policy', 'regular'));
  IF v_button NOT IN ('regular', 'separate') THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'bad_button_policy');
  END IF;

  v_announce := GREATEST(COALESCE((p_settings ->> 'bomb_pot_announce_seconds')::int, 0), 0);

  SELECT to_jsonb(t) INTO v_before
  FROM (
    SELECT bomb_pot_enabled, bomb_pot_trigger_mode, bomb_pot_frequency,
           bomb_pot_interval_seconds, bomb_pot_board_count, bomb_pot_min_players,
           bomb_pot_ante_multiplier, bomb_pot_ante_fixed, bomb_pot_variant,
           bomb_pot_button_policy, bomb_pot_announce_seconds, bomb_pot_double_board
    FROM public.tables WHERE id = p_table_id
  ) t;

  UPDATE public.tables SET
    bomb_pot_enabled           = v_enabled,
    bomb_pot_trigger_mode      = CASE WHEN v_enabled THEN v_mode ELSE 'every_n_hands' END,
    bomb_pot_frequency         = CASE WHEN v_enabled THEN v_freq ELSE 0 END,
    bomb_pot_interval_seconds  = CASE WHEN v_enabled AND v_mode = 'timed' THEN 1800 ELSE NULL END,
    bomb_pot_board_count       = CASE WHEN v_enabled THEN v_boards ELSE 1 END,
    bomb_pot_min_players       = CASE WHEN v_enabled THEN v_minp ELSE 3 END,
    bomb_pot_ante_multiplier   = CASE WHEN v_enabled THEN v_anteBB ELSE 0 END,
    bomb_pot_ante_fixed        = CASE WHEN v_enabled THEN v_anteFix ELSE NULL END,
    bomb_pot_variant           = CASE WHEN v_enabled THEN v_variant ELSE NULL END,
    bomb_pot_button_policy     = CASE WHEN v_enabled THEN v_button ELSE 'regular' END,
    bomb_pot_announce_seconds  = CASE WHEN v_enabled AND v_mode = 'timed' AND v_announce > 0
                                      THEN v_announce ELSE NULL END,
    bomb_pot_double_board      = v_enabled AND v_boards >= 2,
    bomb_pot_sched_state       = NULL,
    bomb_pot_next_due_at       = NULL,
    bomb_pot_manual_pending    = false
  WHERE id = p_table_id;

  SELECT to_jsonb(t) INTO v_after
  FROM (
    SELECT bomb_pot_enabled, bomb_pot_trigger_mode, bomb_pot_frequency,
           bomb_pot_interval_seconds, bomb_pot_board_count, bomb_pot_min_players,
           bomb_pot_ante_multiplier, bomb_pot_ante_fixed, bomb_pot_variant,
           bomb_pot_button_policy, bomb_pot_announce_seconds, bomb_pot_double_board
    FROM public.tables WHERE id = p_table_id
  ) t;

  IF v_before IS DISTINCT FROM v_after THEN
    INSERT INTO public.table_settings_changes (table_id, club_id, changed_by, before, after)
    VALUES (p_table_id, v_club, v_uid, v_before, v_after);
  END IF;

  RETURN jsonb_build_object(
    'ok', true,
    'changed', v_before IS DISTINCT FROM v_after,
    -- Say so when the ante was not stored as asked, rather than letting the
    -- caller find out from the felt.
    'ante_multiplier_rounded', v_anteBBraw IS DISTINCT FROM v_anteBB::numeric,
    'settings', v_after);
END;
$function$;

CREATE OR REPLACE FUNCTION public.fn_request_manual_bomb_pot(p_table_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_club uuid;
  v_enabled boolean;
  v_role text;
  v_is_owner boolean := false;
BEGIN
  IF v_uid IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'not_authenticated');
  END IF;

  SELECT club_id, bomb_pot_enabled INTO v_club, v_enabled
  FROM public.tables WHERE id = p_table_id;

  IF v_club IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'table_not_found');
  END IF;
  IF v_enabled IS DISTINCT FROM true THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'bomb_pots_disabled');
  END IF;

  SELECT EXISTS (SELECT 1 FROM public.clubs c WHERE c.id = v_club AND c.owner_id = v_uid)
    INTO v_is_owner;
  SELECT lower(cm.role) INTO v_role
  FROM public.club_members cm
  WHERE cm.club_id = v_club AND cm.user_id = v_uid
    AND COALESCE(cm.status, 'active') IN ('active', 'approved')
  LIMIT 1;

  IF NOT COALESCE(v_is_owner OR v_role IN ('owner', 'co_owner', 'admin'), false) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'not_authorized');
  END IF;

  UPDATE public.tables SET bomb_pot_manual_pending = true WHERE id = p_table_id;
  INSERT INTO public.bomb_pot_manual_requests (table_id, club_id, requested_by)
  VALUES (p_table_id, v_club, v_uid);

  BEGIN
    PERFORM realtime.send(
      jsonb_build_object('table_id', p_table_id, 'requested_by', v_uid),
      'bomb_pot_manual_requested',
      'engine:bomb-requests',
      false
    );
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'fn_request_manual_bomb_pot: realtime.send failed: %', SQLERRM;
  END;

  RETURN jsonb_build_object('ok', true);
END;
$function$;

CREATE OR REPLACE FUNCTION public.fn_launch_table_from_template(p_template_id uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid  uuid := auth.uid();
  v_club uuid;
  v_new  uuid;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'fn_launch_table_from_template requires an authenticated caller'
      USING ERRCODE = '28000';
  END IF;

  SELECT t.club_id INTO v_club FROM public.tables t
   WHERE t.id = p_template_id AND COALESCE(t.is_template, false) = true LIMIT 1;
  IF v_club IS NULL AND NOT EXISTS (
    SELECT 1 FROM public.tables t
     WHERE t.id = p_template_id AND COALESCE(t.is_template, false) = true) THEN
    RAISE EXCEPTION 'TEMPLATE_NOT_FOUND: % is not a table template', p_template_id;
  END IF;

  IF NOT (
    EXISTS (SELECT 1 FROM public.club_members cm
             WHERE cm.club_id = v_club AND cm.user_id = v_uid
               AND COALESCE(cm.status, 'active') IN ('active', 'approved')
               AND cm.role IN ('owner', 'co_owner', 'admin', 'manager', 'agent'))
    OR EXISTS (SELECT 1 FROM public.clubs c
                WHERE c.id = v_club AND c.owner_id = v_uid)
  ) THEN
    RAISE EXCEPTION 'NOT_CLUB_STAFF: only club staff may launch a table';
  END IF;

  v_new := public.fn_clone_table_row(p_template_id, NULL);
  UPDATE public.tables SET status = 'active', created_by = v_uid WHERE id = v_new;
  RETURN v_new;
END;
$function$;

-- Both ask who is calling now, so somebody signed out has nothing to ask.
REVOKE ALL ON FUNCTION public.fn_spin_owner_state(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_spin_owner_state(uuid) TO authenticated, service_role;
REVOKE ALL ON FUNCTION public.fn_ca_tournament_prize_funding(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_ca_tournament_prize_funding(uuid) TO authenticated, service_role;

-- Which club an account plays in is the server's question. No page asks it.
REVOKE ALL ON FUNCTION public.fn_player_home_club(uuid,uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fn_ensure_club_wallet(uuid,uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fn_seat_club_for_user(uuid,uuid,uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fn_tournament_club_for_user(uuid,uuid,uuid) FROM PUBLIC, anon, authenticated;

DO $post$
DECLARE r record;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('public.fn_seat_club_for_user(uuid,uuid,uuid)', 'e09b408c743388e17ee9d757e92f6c0d'),
    ('public.fn_ca_entry_scope_ok(uuid,uuid)', '4a40c1f2c2c784e08788615808329cad'),
    ('public.fn_table_waitlist_join(uuid)', 'bd46a5ade63b9eed005d39fcfcdb44a4'),
    ('public.fn_cash_game_join(uuid)', '9561680619c22a4955be822d589fdd49'),
    ('public.fn_cash_game_lobby(uuid)', 'bb9fd69de9baf3709e0065682c40c576'),
    ('public.fn_diamond_game_floor(uuid,integer)', '44902bfb6fdfd99a6708983c767ac58b'),
    ('public.fn_wheel_state(uuid)', '4b6485916dc139a86c4bbba86e15e4b6'),
    ('public.fn_diamond_game_state(uuid,text)', '0eb6e350789d6126cfc2f5bd9e14f4ff'),
    ('public.fn_spin_owner_state(uuid)', 'e8728521b3e706d51a083f745a97dfa5'),
    ('public.fn_spin_tier_availability()', 'a7390ef24a6d600c64caae70190a5a8c'),
    ('public.fn_lightning_pool_status(uuid)', '9d2c4af4342fd470ad0839d9df5bc4b7'),
    ('public.fn_ca_tournament_prize_funding(uuid)', 'c00278c1119b485cdca19b0cd2d26d88'),
    ('public.fn_community_search(text,text,integer)', '1cecbb7903ef64a3379aafcfa6d17b60'),
    ('public.ca_can_view_club(uuid)', '4e9564a1b5ded1aac1e99f4820c672af'),
    ('public.fn_ca_can_review_integrity(uuid)', '5362b167c66d8d409fe36e4223baf544'),
    ('public.fn_set_club_rules(uuid,text)', '838c1bfd3c5f9a76c7351e776e253476'),
    ('public.ca_promo_vault_grant(uuid,text,uuid,integer,text,uuid)', '66eb65a318420b2158c3c87456d72796'),
    ('public.fn_promo_vault_visible(uuid)', 'be75f3e22e511e72a47af492d6f38165'),
    ('public.fn_update_table_bomb_settings(uuid,jsonb)', 'eef737bdf616b137e34a6ea2010bce1a'),
    ('public.fn_request_manual_bomb_pot(uuid)', 'b7913499f78c6863440a9b774ae42dba'),
    ('public.fn_launch_table_from_template(uuid)', 'ce7c7683f6562a923c174bdf1acdee73')
  ) v(sig, want) LOOP
    IF md5(pg_get_functiondef(r.sig::regprocedure)) <> r.want THEN
      RAISE EXCEPTION 'installed % as %', r.sig, md5(pg_get_functiondef(r.sig::regprocedure));
    END IF;
  END LOOP;
END $post$;

-- Reads and refusals only: a caller in no club, and games that do not exist.
-- @probe-for: public.fn_seat_club_for_user
-- @probe-for: public.fn_ca_entry_scope_ok
-- @probe-for: public.fn_table_waitlist_join
-- @probe-for: public.fn_cash_game_join
-- @probe-for: public.fn_cash_game_lobby
-- @probe-for: public.fn_diamond_game_floor
-- @probe-for: public.fn_wheel_state
-- @probe-for: public.fn_diamond_game_state
-- @probe-for: public.fn_spin_owner_state
-- @probe-for: public.fn_spin_tier_availability
-- @probe-for: public.fn_lightning_pool_status
-- @probe-for: public.fn_ca_tournament_prize_funding
-- @probe-for: public.fn_community_search
-- @probe-for: public.ca_can_view_club
-- @probe-for: public.fn_ca_can_review_integrity
-- @probe-for: public.fn_set_club_rules
-- @probe-for: public.ca_promo_vault_grant
-- @probe-for: public.fn_promo_vault_visible
-- @probe-for: public.fn_update_table_bomb_settings
-- @probe-for: public.fn_request_manual_bomb_pot
-- @probe-for: public.fn_launch_table_from_template
-- @probe-for: smarter_private.caller_may_see_club
DO $probe$
DECLARE v_nobody uuid := gen_random_uuid(); v_club uuid := gen_random_uuid(); v text;
BEGIN
  PERFORM set_config('request.jwt.claims',
    jsonb_build_object('sub', v_nobody, 'role', 'authenticated')::text, true);
  IF smarter_private.caller_may_see_club(v_club)
     OR NOT smarter_private.caller_may_see_club(NULL)
     OR public.fn_ca_entry_scope_ok(v_nobody, v_club)
     OR public.fn_seat_club_for_user(v_nobody, v_club) IS NOT NULL
     OR public.fn_promo_vault_visible(v_club)
     OR public.fn_ca_can_review_integrity(v_club)
     OR public.fn_spin_owner_state(v_club) ->> 'error' IS DISTINCT FROM 'not_a_member'
     OR public.fn_wheel_state(v_club) ->> 'ok' IS DISTINCT FROM 'false'
     OR public.fn_diamond_game_state(v_club, 'plinko') ->> 'ok' IS DISTINCT FROM 'false'
     OR public.fn_diamond_game_floor(v_club) ->> 'ok' IS DISTINCT FROM 'false'
     OR public.fn_lightning_pool_status(v_club) IS NOT NULL
     OR public.fn_ca_tournament_prize_funding(v_club) IS NOT NULL
     OR EXISTS (SELECT 1 FROM public.fn_spin_tier_availability())
     OR (public.fn_community_search('a name nobody has') -> 'totals' ->> 'tables')::integer <> 0 THEN
    RAISE EXCEPTION 'somebody in no club was let in';
  END IF;
  -- Runs the body; a manual session is the server, so it answers true here.
  PERFORM public.ca_can_view_club(v_club);
  BEGIN PERFORM public.fn_cash_game_lobby(v_club); v := 'answered'; EXCEPTION WHEN raise_exception THEN v := SQLERRM; END;
  IF v NOT LIKE 'GAME_NOT_FOUND%' THEN RAISE EXCEPTION 'lobby: %', v; END IF;
  BEGIN PERFORM public.fn_cash_game_join(v_club); v := 'answered'; EXCEPTION WHEN raise_exception THEN v := SQLERRM; END;
  IF v NOT LIKE 'GAME_NOT_FOUND%' THEN RAISE EXCEPTION 'join: %', v; END IF;
  BEGIN PERFORM public.fn_table_waitlist_join(v_club); v := 'answered'; EXCEPTION WHEN check_violation THEN v := SQLERRM; END;
  IF v NOT LIKE 'WAITLIST_TABLE_CLOSED%' THEN RAISE EXCEPTION 'waitlist: %', v; END IF;
  BEGIN PERFORM public.fn_set_club_rules(v_club, ''); v := 'answered'; EXCEPTION WHEN insufficient_privilege THEN v := 'refused'; END;
  IF v <> 'refused' THEN RAISE EXCEPTION 'rules: %', v; END IF;
  IF public.fn_update_table_bomb_settings(v_club, '{}') ->> 'reason' IS DISTINCT FROM 'table_not_found'
     OR public.fn_request_manual_bomb_pot(v_club) ->> 'reason' IS DISTINCT FROM 'table_not_found' THEN
    RAISE EXCEPTION 'a bomb pot door answered for no table';
  END IF;
  BEGIN PERFORM public.fn_launch_table_from_template(v_club); v := 'answered'; EXCEPTION WHEN raise_exception THEN v := SQLERRM; END;
  IF v NOT LIKE 'TEMPLATE_NOT_FOUND%' THEN RAISE EXCEPTION 'template: %', v; END IF;
  BEGIN PERFORM public.ca_promo_vault_grant(v_club, 'x', v_nobody, 1, NULL, NULL); EXCEPTION WHEN insufficient_privilege OR invalid_authorization_specification THEN NULL; END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
