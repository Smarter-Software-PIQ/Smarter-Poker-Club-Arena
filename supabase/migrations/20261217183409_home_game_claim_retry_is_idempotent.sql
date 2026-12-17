-- Tier 3. AUTHOR: Home Games (reliability lane). AFFECTS: rpc_hg_claim_seat only.
-- No table, row, grant or index change.
--
-- WHY. A seat claim whose response is lost (phone drops signal after the
-- commit, a double tap, a retry after "Could Not Confirm") reached the server
-- a second time and was refused: the active-seat unique index raised and the
-- function reported SEAT_TAKEN, so the client told the player "That Seat Was
-- Taken" about the seat they had just locked up. The index already prevented a
-- second reservation; the defect was that a repeat of a successful claim was
-- reported as a failure, which pushes players to pick another seat or give up.
--
-- FIX. The claim is idempotent by its natural key: a member (or the group
-- owner) asking again for the exact table and seat they already hold, as a
-- player or for their guest, gets that same reservation id back. Nothing is
-- inserted, nothing else changes, and any other occupant still raises
-- SEAT_TAKEN. A player who already holds a seat at ANOTHER table of the same
-- game now gets ALREADY_AT_TABLE ("You already have a seat") instead of
-- SEAT_TAKEN: the one-seat-per-game index (home_seat_one_person_per_event)
-- was not mapped. The body is the production definition (md5 below) with only
-- the retry block and that one condition added. Pinned by __tests__/home-game-reliability-postgres.test.mjs.
--
-- Rollback: reinstall the preimage (md5 4834e5ff7e929f0054c39908f2529c68), which is this
-- definition without the retry block.
-- @live-proof: position('ALREADY_AT_TABLE' IN pg_get_functiondef('public.rpc_hg_claim_seat(uuid,integer,boolean)'::regprocedure)) > 0
-- @live-proof: md5(pg_get_functiondef('public.rpc_hg_claim_seat(uuid,integer,boolean)'::regprocedure)) = 'f448289a2a0874696e038c8b8ab22395'
BEGIN;
SET LOCAL lock_timeout='3s';
DO $pre$
BEGIN
 IF md5(pg_get_functiondef('public.rpc_hg_claim_seat(uuid,integer,boolean)'::regprocedure)) IS DISTINCT FROM '4834e5ff7e929f0054c39908f2529c68'
 THEN RAISE EXCEPTION 'preimage drift: rpc_hg_claim_seat(uuid,integer,boolean)'; END IF;
END $pre$;

CREATE OR REPLACE FUNCTION public.rpc_hg_claim_seat(p_table_id uuid, p_seat_number integer, p_is_guest boolean DEFAULT false)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_user_id        uuid := auth.uid();
  v_table          RECORD;
  v_group_id       uuid;
  v_reservation_id uuid;
  v_caller_name    text;
  v_guest_name     text;
  v_existing_rsvp  text;
BEGIN
  IF v_user_id IS NULL THEN RAISE EXCEPTION 'AUTH_REQUIRED'; END IF;

  -- Pull the parent game's status and capacity alongside the table.
  SELECT t.id, t.game_id, t.status, t.max_seats,
         g.group_id, g.status AS game_status
    INTO v_table
    FROM public.commander_home_game_tables t
    JOIN public.commander_home_games g ON g.id = t.game_id
   WHERE t.id = p_table_id;

  IF v_table.id IS NULL THEN RAISE EXCEPTION 'TABLE_NOT_FOUND'; END IF;

  -- A retried claim (lost response, double tap, reconnect) for the seat this
  -- member already holds returns that same reservation: never a second row,
  -- never the caller's own seat reported as taken.
  SELECT r.id INTO v_reservation_id
    FROM public.commander_home_seat_reservations r
   WHERE r.table_id = p_table_id AND r.seat_number = p_seat_number
     AND r.status IN ('reserved','seated')
     AND CASE WHEN p_is_guest THEN r.is_guest AND r.claimed_by_user_id = v_user_id
              ELSE NOT r.is_guest AND r.user_id = v_user_id END
     AND (EXISTS (SELECT 1 FROM public.commander_home_members m
                   WHERE m.group_id = v_table.group_id AND m.user_id = v_user_id AND m.status = 'approved')
          OR EXISTS (SELECT 1 FROM public.commander_home_groups h
                   WHERE h.id = v_table.group_id AND h.owner_id = v_user_id));
  IF v_reservation_id IS NOT NULL THEN RETURN v_reservation_id; END IF;

  -- FIX 1: the parent game must still be live. Table status alone is not
  -- sufficient - the two are independent enums with no cascade.
  IF v_table.game_status IS NOT NULL
     AND v_table.game_status IN ('cancelled','completed') THEN
    RAISE EXCEPTION 'GAME_NOT_ACTIVE' USING HINT = v_table.game_status;
  END IF;

  IF v_table.status <> 'open_for_rsvp' THEN
    RAISE EXCEPTION 'TABLE_NOT_OPEN' USING HINT = v_table.status;
  END IF;
  IF p_seat_number < 1 OR p_seat_number > v_table.max_seats THEN
    RAISE EXCEPTION 'SEAT_OUT_OF_BOUNDS';
  END IF;

  v_group_id := v_table.group_id;

  IF NOT EXISTS (
    SELECT 1 FROM public.commander_home_members
     WHERE group_id = v_group_id AND user_id = v_user_id AND status = 'approved'
  ) AND NOT EXISTS (
    SELECT 1 FROM public.commander_home_groups
     WHERE id = v_group_id AND owner_id = v_user_id
  ) THEN
    RAISE EXCEPTION 'NOT_A_MEMBER';
  END IF;

  -- FIX 2: never let a seat claim overwrite a host-set waitlist/decline.
  SELECT response INTO v_existing_rsvp
    FROM public.commander_home_rsvps
   WHERE game_id = v_table.game_id AND user_id = v_user_id;

  IF v_existing_rsvp IN ('waitlist','no') THEN
    RAISE EXCEPTION 'WAITLISTED_CANNOT_SELF_SEAT' USING HINT = v_existing_rsvp;
  END IF;

  IF p_is_guest THEN
    -- BUG-2 fix: truncate caller display name so "{name} + Guest" never
    -- exceeds the 120-char guest_name CHECK constraint. 112 = 120 - 8
    -- (length of " + Guest").
    v_caller_name := LEFT(public.fn_hg_caller_display_name(v_user_id), 112);
    v_guest_name := v_caller_name || ' + Guest';
    BEGIN
      INSERT INTO public.commander_home_seat_reservations
        (table_id, seat_number, user_id, guest_name, is_guest, claimed_by_user_id, status)
      VALUES (p_table_id, p_seat_number, NULL, v_guest_name, true, v_user_id, 'reserved')
      RETURNING id INTO v_reservation_id;
    EXCEPTION WHEN unique_violation THEN
      -- FIX 3: map the storage-layer guards to domain errors.
      IF SQLERRM LIKE '%one_guest_per_user_per_table%' THEN
        RAISE EXCEPTION 'GUEST_ALREADY_CLAIMED';
      ELSE
        RAISE EXCEPTION 'SEAT_TAKEN';
      END IF;
    END;
  ELSE
    BEGIN
      INSERT INTO public.commander_home_seat_reservations
        (table_id, seat_number, user_id, is_guest, claimed_by_user_id, status)
      VALUES (p_table_id, p_seat_number, v_user_id, false, v_user_id, 'reserved')
      RETURNING id INTO v_reservation_id;
    EXCEPTION WHEN unique_violation THEN
      IF SQLERRM LIKE '%user_table_active%' OR SQLERRM LIKE '%one_person_per_event%' THEN
        RAISE EXCEPTION 'ALREADY_AT_TABLE';
      ELSE
        RAISE EXCEPTION 'SEAT_TAKEN';
      END IF;
    END;

    INSERT INTO public.commander_home_rsvps
      (game_id, user_id, response, seat_number, is_confirmed, responded_at)
    VALUES (v_table.game_id, v_user_id, 'yes', p_seat_number, false, now())
    ON CONFLICT (game_id, user_id) DO UPDATE
      SET response = 'yes',
          seat_number = EXCLUDED.seat_number,
          responded_at = now()
      -- Belt-and-braces on FIX 2: even under a concurrent host update, never
      -- flip a waitlist/decline to 'yes' via this path.
      WHERE public.commander_home_rsvps.response NOT IN ('waitlist','no');
  END IF;

  RETURN v_reservation_id;
END $function$;

DO $post$
BEGIN
 IF has_function_privilege('anon','public.rpc_hg_claim_seat(uuid,integer,boolean)','EXECUTE')
    OR NOT has_function_privilege('authenticated','public.rpc_hg_claim_seat(uuid,integer,boolean)','EXECUTE')
 THEN RAISE EXCEPTION 'claim seat boundary'; END IF;
END $post$;
-- The grants production already holds, named here so no replaced function can be
-- left open to a signed-out caller (Club Arena definer law).
REVOKE ALL ON FUNCTION public.rpc_hg_claim_seat(uuid,integer,boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.rpc_hg_claim_seat(uuid,integer,boolean) TO authenticated, service_role;

-- Function probes (Club Arena law a-migration-proves-its-functions-before-commit):
-- each runs the new body once as the first account found (or none), accepts the
-- function's own refusals for the made-up ids it is given, and is always undone.
-- @probe-for: public.rpc_hg_claim_seat
DO $probe$
DECLARE who uuid;
BEGIN
  IF to_regclass('auth.users') IS NOT NULL THEN
    EXECUTE 'SELECT id FROM auth.users ORDER BY id LIMIT 1' INTO who;
  END IF;
  PERFORM set_config('request.jwt.claim.sub', coalesce(who::text, ''), true);
  BEGIN
    PERFORM public.rpc_hg_claim_seat(gen_random_uuid(), 1, false);
  EXCEPTION WHEN raise_exception OR insufficient_privilege OR invalid_parameter_value OR no_data_found THEN
    NULL; -- the function refused the made-up ids: its body ran
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
