-- Production's bodies of the functions these migrations replace, as they were on 2027-01-01.
CREATE OR REPLACE FUNCTION public.fn_ca_horse_club_refusal(p_horse uuid, p_host uuid, p_wallet uuid, p_membership boolean)
 RETURNS text
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE v_phase text := public.fn_ca_horse_split_phase(); v_home uuid;
BEGIN
  IF v_phase = 'inactive' THEN RETURN NULL; END IF;
  -- The platform arena is not a club; its entitlement rules govern it (20261102191900).
  IF EXISTS (SELECT 1 FROM public.clubs c WHERE c.id = p_host AND coalesce(c.is_platform, false)) THEN RETURN NULL; END IF;
  IF v_phase IN ('draining','executing') THEN
    -- The operation itself writes memberships (departures) under its own flag.
    IF coalesce(current_setting('app.horse_club_split_operation', true), '') <> '' THEN RETURN NULL; END IF;
    RETURN 'HORSE_CLUB_SPLIT_IN_PROGRESS: Horses Are Paused While Their Clubs Are Reassigned';
  END IF;
  v_home := public.fn_ca_horse_assigned_club(p_horse);
  IF v_home IS NULL THEN
    RETURN 'HORSE_HAS_NO_ASSIGNED_CLUB: This Horse Is Not On The Club Manifest';
  END IF;
  IF p_host = 'a41434bb-8d0c-400a-8f0d-e8b3d65afed4'::uuid THEN
    RETURN 'HORSE_NOT_ADMITTED_TO_KINGS_CLUB: Kings Club Has No Horses';
  END IF;
  IF p_membership THEN
    IF p_host IS DISTINCT FROM v_home THEN
      RETURN 'HORSE_ONE_CLUB_ONLY: A Horse Belongs Only To Its Assigned Club';
    END IF;
  ELSIF p_host IS DISTINCT FROM v_home
     AND NOT EXISTS (SELECT 1 FROM public.clubs u
                       JOIN public.union_clubs uc ON uc.union_id = u.union_id AND uc.club_id = v_home
                      WHERE u.id = p_host AND coalesce(u.is_union, false)) THEN
    RETURN 'HORSE_ONE_CLUB_ONLY: A Horse Plays Only In Its Assigned Club Or Its Union';
  END IF;
  IF p_wallet IS NOT NULL AND p_wallet IS DISTINCT FROM v_home THEN
    RETURN 'HORSE_ONE_CLUB_ONLY: A Horse Is Funded Only From Its Assigned Club';
  END IF;
  RETURN NULL;
END $function$
;

CREATE OR REPLACE FUNCTION public.fn_ca_horse_roster_seat_guard()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  v_game uuid;
BEGIN
  IF NEW.left_at IS NOT NULL THEN RETURN NEW; END IF;
  IF TG_OP='UPDATE' AND OLD.left_at IS NULL
     AND OLD.user_id IS NOT DISTINCT FROM NEW.user_id
     AND OLD.table_id IS NOT DISTINCT FROM NEW.table_id THEN RETURN NEW; END IF;
  PERFORM public.fn_cash_hourly_table_admit(NEW.table_id,NEW.user_id);
  -- Existing seats and settlement updates remain legal. Tournaments are unchanged.
  IF NOT EXISTS (SELECT 1 FROM public.profiles p WHERE p.id=NEW.user_id AND p.is_horse)
     OR EXISTS (SELECT 1 FROM public.tables t WHERE t.id=NEW.table_id AND t.tournament_id IS NOT NULL)
  THEN RETURN NEW; END IF;

  -- Restrictions precede roster exemptions. An already-owned same-game move finishes,
  -- then the normal rotator exits; existing stack updates and exits remain legal.
  IF EXISTS (SELECT 1 FROM public.tables t WHERE t.id=NEW.table_id
    AND NOT public.fn_horse_cash_game_allowed(t.game_variant,t.small_blind,t.big_blind,t.tournament_id))
    AND NOT (NEW.active_game_scope IS NOT NULL AND EXISTS (
      SELECT 1 FROM public.table_seats s WHERE s.user_id=NEW.user_id AND s.left_at IS NULL
      AND s.active_game_scope=NEW.active_game_scope AND s.table_id IS DISTINCT FROM NEW.table_id))
  THEN
    RAISE EXCEPTION USING ERRCODE='42501',
      MESSAGE='horse_cash_game_restricted: owner cash game and PLO stake policy';
  END IF;
  -- Diamond cash is a distinct asset, never inferred from a caller's club id.
  -- A malformed platform/union identity cannot widen the Club Arena roster.
  IF EXISTS (
    SELECT 1 FROM public.tables t
    JOIN public.clubs c ON c.id=t.club_id
    JOIN public.profiles p ON p.id=NEW.user_id
    JOIN public.ca_horse_fleet_register r ON r.horse_id=p.id AND r.retired_at IS NULL
    WHERE t.id=NEW.table_id AND t.tournament_id IS NULL AND t.union_id IS NULL
      AND c.asset='diamonds' AND c.is_platform IS TRUE AND c.union_id IS NULL
      AND p.is_horse AND coalesce(p.status,'active')='active'
      AND coalesce(p.horse_status,'available') <> 'disabled'
  ) THEN RETURN NEW; END IF;
  -- A game's already-owned seat move must complete before the normal safe exit.
  IF NEW.active_game_scope IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.table_seats s WHERE s.user_id=NEW.user_id AND s.left_at IS NULL
      AND s.active_game_scope=NEW.active_game_scope AND s.table_id IS DISTINCT FROM NEW.table_id)
  THEN RETURN NEW; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.ca_horse_active_roster r WHERE r.horse_id=NEW.user_id) THEN
    RAISE EXCEPTION USING ERRCODE='42501',
      MESSAGE='horse_not_on_cash_roster: only the selected cash performance roster plays Club Arena cash games';
  END IF;

  IF EXISTS(SELECT 1 FROM public.tables t JOIN public.cash_games g ON g.id=t.cluster_id
    WHERE t.id=NEW.table_id AND g.id='c79d8ec2-2281-411d-b4e1-42b5610849e2'::uuid
      AND g.enabled AND g.lightning_enabled AND g.variant='plo4' AND g.sb=1 AND g.bb=2)
  THEN
    PERFORM public.fn_plo_lightning_horse_admit(NEW.table_id,NEW.user_id,clock_timestamp());
  ELSIF EXISTS(SELECT 1 FROM public.tables t JOIN public.cash_games g ON g.id=t.cluster_id
    WHERE t.id=NEW.table_id AND g.enabled AND g.lightning_enabled)
  THEN
    -- A LIGHTNING POOL IS SIZED TO ITS PEOPLE (20261206000259): a pool that
    -- already holds one ring per person plus two takes no further Horse.
    v_game := (SELECT t.cluster_id FROM public.tables t WHERE t.id=NEW.table_id);
    IF public.fn_ca_horse_lightning_pool_full(v_game, NEW.user_id) THEN
      RAISE EXCEPTION USING ERRCODE='P0001',
        MESSAGE='LIGHTNING_ADMISSION_DEMAND: the pool already holds the players its people need';
    END IF;
    -- Every other Lightning game: one Horse at a time (20261111214248).
    -- A GAME HORSES START SEATS ITS FIRST FIFTEEN AT ONCE (20261218170931):
    -- the one-at-a-time clock starts with a person, or at the sixteenth Horse.
    IF NOT public.fn_cash_horse_start_unpaced(NEW.table_id,NEW.user_id) THEN
      PERFORM public.fn_lightning_horse_admit_paced(NEW.table_id,NEW.user_id,clock_timestamp());
    END IF;
  END IF;
  RETURN NEW;
END
$function$
;

CREATE OR REPLACE FUNCTION public.fn_ca_horse_split_return_late_credit()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_deadline timestamptz := clock_timestamp() + interval '200 milliseconds';
  v_table uuid;
  v_state text;
  v_message text;
  v_busy boolean;
BEGIN
  IF coalesce(NEW.chip_balance, 0) <= 0 OR NEW.membership_lifecycle_status IS DISTINCT FROM 'departed' THEN
    RETURN NULL;
  END IF;
  -- A HAND NEVER WAITS ON THE CLUB BANK (20261118161644). The return takes the
  -- bank NOWAIT. Inside a hand a busy bank stores it for the table's own
  -- post-commit continuation (fn_ca_bank_pending_wallet_returns): it is banked
  -- by the next pass and never strands. Outside a hand it retries for the
  -- 200 ms it always waited, then keeps its designed fallback.
  LOOP
    v_busy := false;
    BEGIN
      PERFORM public.fn_ca_horse_split_return_now(NEW.club_id, NEW.user_id);
      RETURN NULL;
    EXCEPTION
      WHEN lock_not_available THEN
        GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE, v_message = MESSAGE_TEXT;
        v_busy := true;
      WHEN OTHERS THEN
        GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE, v_message = MESSAGE_TEXT;
    END;
    EXIT WHEN NOT v_busy;
    v_table := public.fn_ca_hand_context_table();
    IF v_table IS NOT NULL THEN
      INSERT INTO public.hand_wallet_return_pending (table_id, club_id, user_id, kind)
      VALUES (v_table, NEW.club_id, NEW.user_id, 'horse_split_late_credit')
      ON CONFLICT DO NOTHING;
      RETURN NULL;
    END IF;
    EXIT WHEN clock_timestamp() >= v_deadline;
    PERFORM pg_sleep(0.02);
  END LOOP;
  -- Everything the return wrote rolled back with its subtransaction: the
  -- credit stays on the record and fn_ca_horse_club_split_late_claims
  -- returns it later (the 2026-11-03 design, unchanged outside a hand).
  BEGIN
    INSERT INTO public.financial_alerts(severity, source, message, context)
    VALUES ('warning', 'horse_split.late_return_deferred',
            'A late prize on a split-departed horse record stayed on the record; the split late claim returns it after its events finish.',
            jsonb_build_object('club_id', NEW.club_id, 'horse_id', NEW.user_id, 'amount', NEW.chip_balance,
                               'sqlstate', v_state, 'error', v_message));
  EXCEPTION WHEN OTHERS THEN
    NULL; -- a note that cannot be written never blocks the payment it describes
  END;
  RETURN NULL;
END;
$function$
;

CREATE OR REPLACE FUNCTION public.fn_ca_horse_split_return_now(p_club uuid, p_user uuid)
 RETURNS numeric
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  c_op constant uuid := '5b11c1b0-2026-1102-0000-000000000001';
  c_keys constant text[] := ARRAY['app.ledger_category', 'app.ledger_counterparty',
    'app.ledger_counterparty_entity', 'app.ledger_counterparty_label', 'app.ledger_settlement',
    'app.ledger_idempotency_key', 'app.ledger_correlation', 'app.ledger_autoskip_clubs',
    'app.ledger_autoskip_club_members'];
  v_amount numeric;
  v_status text;
  v_saved text[] := ARRAY[]::text[];
  v_key uuid;
  v_bank_before numeric;
  v_bank_after numeric;
  v_after numeric;
  i integer;
BEGIN
  SELECT coalesce(m.chip_balance, 0), m.membership_lifecycle_status INTO v_amount, v_status
    FROM public.club_members m WHERE m.club_id = p_club AND m.user_id = p_user FOR NO KEY UPDATE NOWAIT;
  IF NOT FOUND OR v_amount <= 0 OR v_status IS DISTINCT FROM 'departed' THEN
    RETURN 0;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.ca_horse_club_split_receipts d
                  WHERE d.operation_id = c_op AND d.kind = 'departed'
                    AND d.horse_id = p_user AND d.club_id = p_club)
     OR public.fn_ca_horse_assigned_club(p_user) IS NOT DISTINCT FROM p_club THEN
    RETURN 0;
  END IF;

  FOR i IN 1 .. array_length(c_keys, 1) LOOP
    v_saved := v_saved || coalesce(current_setting(c_keys[i], true), '');
  END LOOP;

  v_key := md5('horse-split-late-return:' || p_club::text || ':' || p_user::text || ':'
               || txid_current()::text || ':' || clock_timestamp()::text || ':' || v_amount::text)::uuid;
  SELECT coalesce(c.chip_treasury, 0) INTO v_bank_before FROM public.clubs c WHERE c.id = p_club FOR NO KEY UPDATE NOWAIT;
  IF v_bank_before IS NULL THEN RAISE EXCEPTION 'horse_split_late_return_club_missing %', p_club; END IF;
  PERFORM public.fn_ca_declare_ledger('club_bank_claim', 'club_treasury', p_club, NULL,
    'club_bank_claim:' || v_key::text, ARRAY['clubs']);
  PERFORM set_config('app.ledger_correlation', v_key::text, true);
  PERFORM set_config('app.ledger_autoskip_club_members', '', true);
  UPDATE public.club_members SET chip_balance = coalesce(chip_balance, 0) - v_amount, updated_at = now()
   WHERE club_id = p_club AND user_id = p_user RETURNING chip_balance INTO v_after;
  IF v_after IS DISTINCT FROM 0 THEN
    RAISE EXCEPTION 'horse_split_late_return_balance_moved % % %', p_club, p_user, v_after;
  END IF;
  UPDATE public.clubs SET chip_treasury = coalesce(chip_treasury, 0) + v_amount, updated_at = now()
   WHERE id = p_club RETURNING chip_treasury INTO v_bank_after;
  PERFORM set_config('app.ledger_autoskip_clubs', '', true);
  PERFORM set_config('app.ledger_autoskip_club_members', '', true);
  INSERT INTO public.chip_transactions(club_id, from_user_id, to_user_id, amount, transaction_type, notes, metadata, balance_after)
  VALUES (p_club, p_user, NULL, v_amount, 'club_bank_claim',
          'Horse Club Split: Late Prize Returned To The Club Bank (Dan, 2026-11-03)',
          jsonb_build_object('op_id', v_key, 'operation', 'horse-club-split-20261102', 'operation_id', c_op,
            'leg', 'late_return', 'actor', 'horse_club_split_late_return',
            'source', 'player_wallet', 'destination', 'club_bank',
            'bank_before', v_bank_before, 'bank_after', v_bank_after,
            'holder_balance_before', v_amount, 'holder_balance_after', v_after),
          v_bank_after);
  INSERT INTO public.ca_horse_club_split_late_returns(club_id, horse_id, amount, op_id, bank_before, bank_after)
  VALUES (p_club, p_user, v_amount, v_key, v_bank_before, v_bank_after);

  FOR i IN 1 .. array_length(c_keys, 1) LOOP
    PERFORM set_config(c_keys[i], v_saved[i], true);
  END LOOP;
  RETURN v_amount;
END;
$function$
;

CREATE OR REPLACE FUNCTION public.fn_ca_refuse_restricted_transfer()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
BEGIN
  IF TG_TABLE_NAME='chip_transactions' THEN
    IF NEW.transaction_type IN ('transfer','peer_transfer','user_transfer') AND NEW.amount>0 THEN
      PERFORM public.fn_ca_assert_player_action(NEW.from_user_id,'transfers',TG_TABLE_NAME);
    END IF;
  ELSIF TG_TABLE_NAME='wallet_transactions' THEN
    IF NEW.type='debit' AND NEW.category='transfer' AND NEW.amount>0 THEN
      PERFORM public.fn_ca_assert_player_action(NEW.user_id,'transfers',TG_TABLE_NAME);
    END IF;
  ELSIF NEW.amount<0 AND NEW.source IN ('wallet_transfer','wallet_diamond_transfer','stream_gift') THEN
    PERFORM public.fn_ca_assert_player_action(NEW.user_id,'transfers',TG_TABLE_NAME);
  END IF;
  RETURN NEW;
END $function$
;

CREATE OR REPLACE FUNCTION public.fn_ca_reject_automated_user_club_row()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_club_id uuid;
  v_user_id uuid;
  v_automated boolean := false;
  v_is_horse boolean := false;
  v_refusal text;
  v_tournament_seat boolean := false;
BEGIN
  IF TG_TABLE_NAME = 'club_members' THEN
    v_club_id := NEW.club_id;
    v_user_id := NEW.user_id;
    v_automated := COALESCE(NEW.is_bot, false);
  ELSIF TG_TABLE_NAME = 'agents' THEN
    v_club_id := NEW.club_id;
    v_user_id := NEW.user_id;
  ELSIF TG_TABLE_NAME = 'table_seats' THEN
    -- A historical/departed seat remains immutable evidence. Only a live seat
    -- can put an automated player back onto a user-created club table.
    IF NEW.left_at IS NOT NULL THEN RETURN NEW; END IF;
    SELECT t.club_id, t.tournament_id IS NOT NULL INTO v_club_id, v_tournament_seat FROM public.tables t WHERE t.id = NEW.table_id;
    v_user_id := NEW.user_id;
  ELSIF TG_TABLE_NAME = 'tournament_players' THEN
    SELECT t.club_id INTO v_club_id
      FROM public.tournaments t WHERE t.id = NEW.tournament_id;
    v_user_id := NEW.user_id;
  ELSE
    RAISE EXCEPTION 'Unsupported Automated-Club Guard Table: %', TG_TABLE_NAME;
  END IF;

  v_is_horse := COALESCE(
    (SELECT p.is_horse FROM public.profiles p WHERE p.id = v_user_id), false
  );
  v_automated := v_automated OR v_is_horse;

  IF v_automated AND NOT public.fn_ca_house_board_allows_automation(v_club_id) THEN
    RAISE EXCEPTION 'AUTOMATED_PLAYER_HOUSE_BOARD_ONLY: Automated Players Cannot Enter A User-Created Club'
      USING ERRCODE = '42501';
  END IF;

  -- HORSES BELONG TO ONE ASSIGNED CLUB (20261102141229). Agents rows follow
  -- their membership; a departed membership update (lifecycle) is judged by
  -- fn_guard_membership_lifecycle_write instead.
  -- A tournament seat belongs to an entry that was admitted when it was made;
  -- the event seats, moves and re-seats it in any phase (20261102191900).
  IF v_is_horse AND TG_TABLE_NAME <> 'agents' AND NOT v_tournament_seat THEN
    v_refusal := public.fn_ca_horse_club_refusal(
      v_user_id, v_club_id,
      CASE WHEN TG_TABLE_NAME = 'tournament_players' THEN NEW.club_id END,
      TG_TABLE_NAME = 'club_members');
    IF v_refusal IS NOT NULL THEN
      RAISE EXCEPTION '%', v_refusal USING ERRCODE = '42501';
    END IF;
  END IF;
  RETURN NEW;
END;
$function$
;

CREATE OR REPLACE FUNCTION public.fn_capture_club_messenger_admission()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE prior uuid; v_active boolean; v_previous boolean:=false; v_assignment_changed boolean:=false;
BEGIN
 v_active:=NEW.is_active=true AND NEW.status IN ('active','approved') AND NEW.membership_lifecycle_status='active';
 IF TG_OP='UPDATE' THEN
  v_previous:=OLD.is_active=true AND OLD.status IN ('active','approved') AND OLD.membership_lifecycle_status='active';
  v_assignment_changed:=NEW.agent_id IS DISTINCT FROM OLD.agent_id;
 END IF;
 IF v_active AND (NOT v_previous OR v_assignment_changed) THEN
  INSERT INTO public.club_messenger_admissions AS current_admission(club_id,user_id,active) VALUES(NEW.club_id,NEW.user_id,true)
  ON CONFLICT(club_id,user_id) DO UPDATE SET generation=EXCLUDED.generation,
   owner_generation=CASE WHEN v_previous
     THEN coalesce(current_admission.owner_generation,current_admission.generation)
     ELSE EXCLUDED.generation END,
   active=true,transaction_id=txid_current(),started_at=now();
 ELSIF NOT v_active THEN
  UPDATE public.club_messenger_admissions SET active=false WHERE club_id=NEW.club_id AND user_id=NEW.user_id;
 END IF;
 BEGIN
  -- Suspensions/reactivation and edits to joined_at do not constitute a new join.
  IF TG_OP='INSERT' OR NEW.membership_lifecycle_status='departed' OR NEW.departed_at IS NOT NULL
     OR NEW.status IN ('left','removed','kicked') THEN
    UPDATE public.club_join_admissions SET closed_at=clock_timestamp()
      WHERE club_id=NEW.club_id AND member_user_id=NEW.user_id AND closed_at IS NULL RETURNING admission_id INTO prior;
    UPDATE public.notifications n SET data=n.data||jsonb_build_object('join_closed',true,'join_detail_version',clock_timestamp())
      FROM public.club_join_deliveries j
      WHERE j.club_id=NEW.club_id AND j.member_user_id=NEW.user_id
        AND j.admission_id=COALESCE(prior,'00000000-0000-0000-0000-000000000000')
        AND n.id=j.notification_id AND n.user_id=j.recipient_user_id;

  END IF;
  IF NEW.status IN ('active','approved','automatic') AND NEW.is_active IS TRUE
     AND COALESCE(NEW.membership_lifecycle_status::text,'active')='active' AND NEW.role<>'owner' AND NEW.departed_at IS NULL
     AND (TG_OP='INSERT' OR OLD.status IN ('pending','left','removed','kicked') OR OLD.departed_at IS NOT NULL OR OLD.membership_lifecycle_status='departed') THEN
    -- Leave the existing Messenger generation and membership decisions intact.
    IF public.fn_ca_is_fixture_account(NEW.user_id) THEN RETURN NEW; END IF;
    -- Pending approvals and real lifecycle rejoins are fresh transitions even
    -- when the original member row is old. Imports have no such transition.
    IF TG_OP='INSERT' AND (COALESCE(NEW.joined_at,NEW.created_at) IS NULL
       OR COALESCE(NEW.joined_at,NEW.created_at) < transaction_timestamp()-interval '5 minutes'
       OR NEW.created_at < transaction_timestamp()-interval '5 minutes') THEN RETURN NEW; END IF;
    INSERT INTO public.club_join_admissions(club_id,member_user_id,entry_point)
      VALUES(NEW.club_id,NEW.user_id,CASE
        WHEN TG_OP='UPDATE' AND OLD.status='pending' THEN 'approval'
        WHEN TG_OP='UPDATE' THEN 'rejoin'
        WHEN current_setting('request.path',true) LIKE '%/rpc/hub_join_by_code' THEN 'hub_code'
        WHEN current_setting('request.path',true) LIKE '%/rpc/fn_join_club_atomic' THEN 'shared_join'
        ELSE 'membership' END) ON CONFLICT DO NOTHING;
    IF TG_OP='UPDATE' AND OLD.status='pending' THEN
      PERFORM smarter_private.club_join_admins(NEW.club_id,NEW.user_id);
    END IF;
  END IF;
 EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'club join capture failed SQLSTATE=%',SQLSTATE;
 END;
 RETURN NEW;
END $function$
;

CREATE OR REPLACE FUNCTION public.fn_close_played_club(p_club_id uuid, p_confirm_name text, p_reason text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
 SET lock_timeout TO '5s'
AS $function$
DECLARE
  v_me uuid := auth.uid();
  c public.clubs%ROWTYPE;
  v_reason text;
  v_op uuid := gen_random_uuid();
  v_before numeric;
  v_bank numeric;
  v_wallet numeric;
  v_pool public.bbj_pools%ROWTYPE;
  v_jackpot numeric;
  v_spins numeric;
  v_after numeric;
  v_event uuid;
  v_events integer := 0;
  v_saved jsonb;
  v_result jsonb;
BEGIN
  -- A dead session moves no money and changes no role (20261211015845).
  IF NOT public.fn_caller_session_is_live() THEN
    RAISE EXCEPTION 'SESSION_REVOKED: this session is signed out - sign in again' USING ERRCODE = '28000';
  END IF;
  IF v_me IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Authentication Required');
  END IF;
  IF p_club_id IS NULL OR NULLIF(btrim(COALESCE(p_confirm_name, '')), '') IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Confirm The Club Name');
  END IF;
  IF length(COALESCE(p_reason, '')) > 500 THEN
    RETURN jsonb_build_object('success', false, 'error', 'The Reason Is Too Long');
  END IF;
  IF public.fn_platform_frozen() THEN
    RETURN jsonb_build_object('success', false, 'error', 'The Platform Is On A Short Break. Try Again In A Few Minutes.');
  END IF;

  -- The order every club-wide money door takes: lane, cashier, spawns, club.
  PERFORM public.fn_ca_lock_settlement_lane_for_club(p_club_id);
  PERFORM pg_advisory_xact_lock(hashtextextended('cashier-hierarchy:' || p_club_id::text, 0));
  PERFORM 1 FROM public.tournament_schedule_spawns sp
    JOIN public.tournament_schedules s ON s.id = sp.schedule_id
   WHERE s.club_id = p_club_id ORDER BY sp.id FOR UPDATE OF sp;
  -- @lifecycle-exclusive-lock: a player joining, sitting or registering now waits here and then meets a closed club.
  SELECT * INTO c FROM public.clubs WHERE id = p_club_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'Club Not Found');
  END IF;
  IF c.owner_id IS DISTINCT FROM v_me THEN
    RETURN jsonb_build_object('success', false, 'error', 'Only The Club Owner Can Close This Club');
  END IF;
  IF btrim(p_confirm_name) IS DISTINCT FROM btrim(c.name) THEN
    RETURN jsonb_build_object('success', false, 'error', 'The Club Name Confirmation Does Not Match');
  END IF;
  IF c.lifecycle_status = 'retired' THEN
    RETURN jsonb_build_object('success', true, 'already_retired', true, 'club_id', c.id, 'retired_at', c.retired_at);
  END IF;
  PERFORM 1 FROM public.club_members WHERE club_id = c.id ORDER BY user_id FOR UPDATE;
  PERFORM 1 FROM public.agents WHERE club_id = c.id ORDER BY id FOR UPDATE;
  v_reason := smarter_private.played_club_close_reason(c.id);
  IF v_reason IS NOT NULL THEN
    RETURN jsonb_build_object('success', false, 'error', v_reason);
  END IF;
  v_before := (public.fn_club_retirement_impact(c.id) ->> 'wallet_chips')::numeric;

  -- Stop everything that makes new games, then cancel the ones nobody entered.
  UPDATE public.tournament_schedules SET active = false, updated_at = now() WHERE club_id = c.id AND active;
  UPDATE public.wheel_configs SET enabled = false, updated_at = now(), updated_by = v_me
   WHERE host_kind = 'club' AND host_id = c.id AND enabled;
  UPDATE public.diamond_game_configs SET enabled = false, updated_at = now(), updated_by = v_me
   WHERE host_kind = 'club' AND host_id = c.id AND enabled;
  UPDATE public.clubs SET spins_enabled = false, bbj_enabled = false, bbj_rake_enabled = false, updated_at = now()
   WHERE id = c.id;
  UPDATE public.spin_bonus_pools SET is_active = false, deactivated_at = now(), updated_at = now()
   WHERE club_id = c.id AND is_active;
  PERFORM set_config('app.managed_game_lifecycle', 'on', true);
  UPDATE public.cash_games SET enabled = false, state = 'dormant', closed_at = COALESCE(closed_at, now()),
         closed_by = v_me, updated_at = now()
   WHERE club_id = c.id AND (enabled OR state <> 'dormant');
  FOR v_event IN
    SELECT t.id FROM public.tournaments t
     WHERE t.club_id = c.id AND upper(COALESCE(t.status::text, '')) NOT IN ('COMPLETED', 'CANCELLED')
     ORDER BY t.id
  LOOP
    v_result := public.atomic_cancel_tournament(v_event, v_me);
    IF v_result ->> 'ok' IS DISTINCT FROM 'true' OR v_result ->> 'fully_settled' IS DISTINCT FROM 'true'
       OR v_result ->> 'status' IS DISTINCT FROM 'CANCELLED' THEN
      RAISE EXCEPTION 'CLOSE_CLUB: event % did not cancel: %', v_event, v_result USING ERRCODE = '55000';
    END IF;
    v_events := v_events + 1;
  END LOOP;
  UPDATE public.tables SET status = 'closed', current_players = 0, updated_at = now()
   WHERE club_id = c.id AND lower(COALESCE(status, '')) NOT IN ('closed', 'deleted');
  UPDATE public.managed_game_schedules ms SET status = 'cancelled', completed_at = now(),
         result = jsonb_build_object('ok', false, 'reason', 'club_closed')
   WHERE ms.status IN ('scheduled', 'executing')
     AND ((ms.game_kind = 'table' AND EXISTS (SELECT 1 FROM public.tables t WHERE t.id = ms.game_id AND t.club_id = c.id))
       OR (ms.game_kind = 'tournament' AND EXISTS (SELECT 1 FROM public.tournaments t WHERE t.id = ms.game_id AND t.club_id = c.id)));

  -- The Spins seed goes back to the bank through its own door, and the jackpot
  -- follows it. What play added to either stays the club's own until here.
  IF EXISTS (SELECT 1 FROM public.spin_bonus_pools s WHERE s.club_id = c.id) THEN
    PERFORM public.fn_spin_deactivate(c.id, v_me);
  END IF;
  SELECT * INTO v_pool FROM public.bbj_pools
   WHERE club_id = c.id AND union_id IS NULL AND COALESCE(status, 'active') <> 'retired' FOR UPDATE;
  IF v_pool.id IS NOT NULL THEN
    v_jackpot := COALESCE(v_pool.main_balance, 0) + COALESCE(v_pool.backup_balance, 0) + COALESCE(v_pool.promo_balance, 0);
    v_saved := public.fn_ca_ledger_declaration_save(ARRAY['bbj_pools']);
    IF v_jackpot > 0 THEN
      PERFORM public.fn_ca_declare_ledger('treasury_transfer', 'bbj_pool', v_pool.id, NULL, NULL, ARRAY['bbj_pools']);
      PERFORM set_config('app.ledger_counterparty_label', 'bbj_pools.main_balance', true);
      v_after := public.fn_spin_move_owner_wallet(c.id, 'club', 'chip_treasury', v_jackpot);
      IF v_after IS NULL THEN
        RAISE EXCEPTION 'CLOSE_CLUB: the jackpot did not return to the bank' USING ERRCODE = '55000';
      END IF;
      INSERT INTO public.chip_transactions (id, club_id, amount, transaction_type, notes, balance_after, metadata)
      VALUES (gen_random_uuid(), c.id, v_jackpot, 'bbj_promo_sweep',
              'Jackpot returned to the club bank before its owner closed the club', v_after,
              jsonb_build_object('reason', 'played_club_closed', 'operation_id', v_op, 'pool_id', v_pool.id));
    END IF;
    UPDATE public.bbj_pools SET main_balance = 0, backup_balance = 0, promo_balance = 0, status = 'retired', updated_at = now()
     WHERE id = v_pool.id;
    PERFORM public.fn_ca_ledger_declaration_restore(v_saved);
  END IF;

  -- The welcome package is finished with here, so the door below is told it is done.
  UPDATE public.club_welcome_package_items SET retired_at = now(), reset_operation_id = v_op
   WHERE club_id = c.id AND retired_at IS NULL;
  IF EXISTS (SELECT 1 FROM public.club_welcome_package_receipts WHERE club_id = c.id)
     AND NOT EXISTS (SELECT 1 FROM public.club_welcome_reset_receipts r
                      WHERE r.club_id = c.id AND COALESCE((r.result ->> 'ok')::boolean, false)) THEN
    INSERT INTO public.club_welcome_reset_receipts (club_id, operation_id, actor_id, result)
    VALUES (c.id, v_op, v_me, jsonb_build_object('ok', true, 'replayed', false, 'club_id', c.id,
      'package_version', 'welcome-v1', 'operation_id', v_op, 'opening_grant_unwound', false,
      'reason', 'played_club_closed', 'completed_at', transaction_timestamp()));
  END IF;

  -- Everything left is the club's own. It leaves circulation, to the cent.
  v_saved := public.fn_ca_ledger_declaration_save(ARRAY[]::text[]);
  PERFORM public.fn_ca_declare_ledger('burn', 'chip_retirement', NULL, NULL, 'closed-club-spins:' || c.id, NULL);
  SELECT COALESCE(sum(balance), 0) INTO v_spins FROM public.spin_bonus_pools WHERE club_id = c.id;
  IF v_spins <> 0 THEN
    UPDATE public.spin_bonus_pools SET balance = 0, seeded_amount = 0, updated_at = now() WHERE club_id = c.id;
  END IF;
  PERFORM public.fn_ca_declare_ledger('burn', 'chip_retirement', NULL, NULL, 'closed-club-wallet:' || c.id, NULL);
  SELECT COALESCE(sum(chip_balance), 0) INTO v_wallet FROM public.club_wallets WHERE club_id = c.id;
  IF v_wallet <> 0 THEN
    UPDATE public.club_wallets SET chip_balance = 0 WHERE club_id = c.id AND chip_balance <> 0;
  END IF;
  SELECT COALESCE(chip_treasury, 0) + COALESCE(chip_pool, 0) + COALESCE(promo_balance, 0) + COALESCE(insurance_balance, 0)
    INTO v_bank FROM public.clubs WHERE id = c.id;
  IF v_bank + v_spins + v_wallet IS DISTINCT FROM v_before OR v_bank < 0 THEN
    RAISE EXCEPTION 'CLOSE_CLUB: chips do not reconcile: had %, bank %, Spins %, wallet %', v_before, v_bank, v_spins, v_wallet
      USING ERRCODE = '55000';
  END IF;
  PERFORM public.fn_ca_declare_ledger('burn', 'chip_retirement', NULL, NULL, 'closed-club-bank:' || c.id, NULL);
  IF COALESCE(c.chip_pool, 0) <> 0 THEN
    PERFORM set_config('app.bypass_wallet_guard', 'on', true);
  END IF;
  UPDATE public.clubs SET chip_treasury = 0, chip_pool = 0, promo_balance = 0, insurance_balance = 0, updated_at = now()
   WHERE id = c.id;
  PERFORM set_config('app.bypass_wallet_guard', '', true);
  PERFORM public.fn_ca_ledger_declaration_restore(v_saved);

  v_result := public.fn_retire_settled_club(c.id, c.name, COALESCE(NULLIF(btrim(p_reason), ''), 'Closed By Its Owner'));
  IF v_result ->> 'success' IS DISTINCT FROM 'true' THEN
    RAISE EXCEPTION 'CLOSE_CLUB: the club door refused: %', v_result USING ERRCODE = '55000';
  END IF;
  PERFORM set_config('app.managed_game_lifecycle', '', true);
  RETURN v_result || jsonb_build_object('chips_retired', v_before, 'events_cancelled', v_events);
END
$function$
;

CREATE OR REPLACE FUNCTION public.fn_club_union_join_blockers(p_club_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_treasury    numeric := 0;
  v_club_promo  numeric := 0;
  v_people      numeric := 0;
  v_people_n    int     := 0;
  v_horses      numeric := 0;
  v_horses_n    int     := 0;
  v_agents      numeric := 0;
  v_agents_n    int     := 0;
  v_felt        numeric := 0;
  v_felt_n      int     := 0;
  v_bbj         numeric := 0;
  v_spins       numeric := 0;
  v_waiting     numeric := 0;
  v_waiting_n   int     := 0;
  v_tickets     numeric := 0;
  v_tickets_n   int     := 0;
  v_insurance   numeric := 0;
  v_other       numeric := 0;
  v_prizes      numeric := 0;
  v_hands       int     := 0;
  v_addons      numeric := 0;
  v_old_cover   numeric := 0;
  v_total       numeric := 0;
  v_steps       text[]  := '{}';
BEGIN
  SELECT COALESCE(chip_treasury, 0), COALESCE(promo_balance, 0), COALESCE(insurance_balance, 0), COALESCE(chip_pool, 0)
    INTO v_treasury, v_club_promo, v_insurance, v_other
    FROM clubs WHERE id = p_club_id;
  v_other := COALESCE(v_other, 0) + COALESCE((SELECT SUM(w.chip_balance) FROM club_wallets w WHERE w.club_id = p_club_id), 0);
  v_old_cover := COALESCE((SELECT SUM(w.insurance_balance) FROM club_wallets w WHERE w.club_id = p_club_id), 0);
  v_insurance := COALESCE(v_insurance, 0) + v_old_cover;

  SELECT COALESCE(SUM(bal), 0), COUNT(*) FILTER (WHERE bal <> 0)
    INTO v_people, v_people_n
    FROM (
      SELECT COALESCE(cm.chip_balance,0) + COALESCE(cm.held_chips,0)
           + COALESCE(cm.locked_chips,0) + COALESCE(cm.promo_balance,0) AS bal
        FROM club_members cm
        LEFT JOIN profiles p ON p.id = cm.user_id
       WHERE cm.club_id = p_club_id
         AND NOT COALESCE(cm.is_bot, false)
         AND NOT COALESCE(p.is_horse, false)
    ) s;

  -- Reported, never blocking. Dan 2026-08-26: "horses keep all there chips."
  SELECT COALESCE(SUM(bal), 0), COUNT(*) FILTER (WHERE bal <> 0)
    INTO v_horses, v_horses_n
    FROM (
      SELECT COALESCE(cm.chip_balance,0) + COALESCE(cm.held_chips,0)
           + COALESCE(cm.locked_chips,0) + COALESCE(cm.promo_balance,0) AS bal
        FROM club_members cm
        LEFT JOIN profiles p ON p.id = cm.user_id
       WHERE cm.club_id = p_club_id
         AND (COALESCE(cm.is_bot, false) OR COALESCE(p.is_horse, false))
    ) s;

  SELECT COALESCE(SUM(bal), 0), COUNT(*) FILTER (WHERE bal <> 0)
    INTO v_agents, v_agents_n
    FROM (
      SELECT COALESCE(a.business_balance,0) + COALESCE(a.player_balance,0)
           + COALESCE(a.promo_balance,0) AS bal
        FROM agents a WHERE a.club_id = p_club_id
    ) s;

  -- Chips on the felt still block: a hand in progress is a player's money.
  -- A horse's seat is excluded along with the rest of its bankroll.
  SELECT COALESCE(SUM(ts.stack), 0), COUNT(*)
    INTO v_felt, v_felt_n
    FROM table_seats ts
    JOIN tables t ON t.id = ts.table_id
    LEFT JOIN profiles p ON p.id = ts.user_id
   WHERE t.club_id = p_club_id
     AND ts.left_at IS NULL
     AND COALESCE(ts.stack, 0) <> 0
     AND NOT COALESCE(p.is_horse, false);

  SELECT COALESCE(SUM(COALESCE(main_balance,0) + COALESCE(backup_balance,0)
                    + COALESCE(promo_balance,0)), 0)
    INTO v_bbj
    FROM bbj_pools WHERE club_id = p_club_id AND union_id IS NULL;

  -- v_horses is deliberately absent from this sum.
  -- The join pays this pool into the club's main bank, so it is the club's money.
  SELECT COALESCE(SUM(s.balance), 0) INTO v_spins
    FROM spin_bonus_pools s WHERE s.club_id = p_club_id;

  -- A cashout nobody answered left the wallet, and goes back to it if it is refused.
  SELECT COALESCE(SUM(w.amount), 0), COUNT(*) INTO v_waiting, v_waiting_n
    FROM (
      SELECT e.amount, e.player_id FROM chip_escrow e
        JOIN cashout_requests r ON r.id = e.cashout_request_id
       WHERE r.club_id = p_club_id AND e.released_at IS NULL
      UNION ALL
      SELECT h.amount, h.user_id FROM chip_escrow_holds h
       WHERE h.club_id = p_club_id AND h.status = 'held'
    ) w
    LEFT JOIN profiles p ON p.id = w.player_id
   WHERE NOT COALESCE(p.is_horse, false);

  SELECT COALESCE(SUM(k.value), 0), COUNT(*) INTO v_tickets, v_tickets_n
    FROM tournament_tickets k
    LEFT JOIN profiles p ON p.id = k.holder_id
   WHERE k.club_id = p_club_id AND k.status = 'issued' AND NOT COALESCE(p.is_horse, false);

  -- Chips a player has paid in at a table, for the next hand. They left the wallet and are on no stack.
  SELECT COALESCE(SUM(a.amount), 0) INTO v_addons
    FROM table_pending_addons a JOIN tables t ON t.id = a.table_id
    LEFT JOIN profiles p ON p.id = a.user_id
   WHERE t.club_id = p_club_id AND a.resolved_at IS NULL AND NOT COALESCE(p.is_horse, false);

  -- Prize money an event of this club still owes, and prize money the club set aside for a leaderboard.
  SELECT COALESCE(SUM(COALESCE(e.prize_balance, 0) + COALESCE(e.bounty_balance, 0) + COALESCE(e.fee_balance, 0)), 0)
    INTO v_prizes
    FROM tournament_escrow e JOIN tournaments t ON t.id = e.tournament_id
   WHERE t.club_id = p_club_id;
  v_prizes := v_prizes + COALESCE((SELECT SUM(o.leaderboard_seed_remaining) FROM club_opening_setups o WHERE o.club_id = p_club_id), 0);

  -- A hand whose money has not all landed. What it still moves is not a balance yet, so it is a count.
  SELECT (SELECT COUNT(*) FROM cash_rake_pending o JOIN tables t ON t.id = o.table_id WHERE t.club_id = p_club_id)
       + (SELECT COUNT(*) FROM hand_bank_obligation_pending o JOIN tables t ON t.id = o.table_id WHERE t.club_id = p_club_id)
       + (SELECT COUNT(*) FROM hand_wallet_return_pending w WHERE w.club_id = p_club_id)
    INTO v_hands;

  v_total := v_treasury + v_club_promo + v_people + v_agents + v_felt + v_bbj
           + v_spins + v_waiting + v_tickets + v_insurance + v_other + v_prizes + v_addons;

  -- What to do, in the order that works: players first, the club's own money last.
  IF v_felt <> 0 THEN
    v_steps := v_steps || format('%s Chips Are On Your Tables. Ask Every Player To Leave, Then Close The Tables.', to_char(v_felt, 'FM999,999,999,990.00'));
  END IF;
  IF v_addons <> 0 THEN
    v_steps := v_steps || format('%s Chips Are Add Ons Waiting For The Next Hand. They Go Back To The Player When The Table Closes.', to_char(v_addons, 'FM999,999,999,990.00'));
  END IF;
  IF v_hands > 0 THEN
    v_steps := v_steps || 'The Last Hand Is Still Being Settled. Try Again In A Minute.'::text;
  END IF;
  IF v_prizes <> 0 THEN
    v_steps := v_steps || format('%s Chips Are Prize Money Not Paid Yet. Finish Or Cancel The Events That Owe It.', to_char(v_prizes, 'FM999,999,999,990.00'));
  END IF;
  IF v_waiting <> 0 THEN
    v_steps := v_steps || format('%s Chips Are In Cash Outs Waiting For An Answer. Approve Or Decline Each One.', to_char(v_waiting, 'FM999,999,999,990.00'));
  END IF;
  IF v_tickets <> 0 THEN
    v_steps := v_steps || format('%s Chips Are In Unused Tournament Tickets. Redeem Or Cancel Each One.', to_char(v_tickets, 'FM999,999,999,990.00'));
  END IF;
  IF v_people <> 0 THEN
    v_steps := v_steps || format('%s Chips Are In Player Wallets, Yours Included. Claim Them Back To The Club Bank.', to_char(v_people, 'FM999,999,999,990.00'));
  END IF;
  IF v_agents <> 0 THEN
    v_steps := v_steps || format('%s Chips Are In Agent Wallets. Claim Them Back To The Club Bank.', to_char(v_agents, 'FM999,999,999,990.00'));
  END IF;
  IF v_spins <> 0 THEN
    v_steps := v_steps || format('%s Chips Are In The Spins Wallet. Turn Spins Off When No Spin Is Running.', to_char(v_spins, 'FM999,999,999,990.00'));
  END IF;
  IF v_treasury + v_club_promo + v_bbj + v_insurance + v_other <> 0 THEN
    v_steps := v_steps || format('%s Chips Are The Club''s Own: Bank %s, Promo %s, Jackpot %s, Insurance %s. The Club Cannot Join While It Holds Them.',
      to_char(v_treasury + v_club_promo + v_bbj + v_insurance + v_other, 'FM999,999,999,990.00'),
      to_char(v_treasury + v_other, 'FM999,999,999,990.00'), to_char(v_club_promo, 'FM999,999,999,990.00'),
      to_char(v_bbj, 'FM999,999,999,990.00'), to_char(v_insurance, 'FM999,999,999,990.00'));
  END IF;

  RETURN jsonb_build_object(
    'club_id',         p_club_id,
    'is_empty',        (v_total = 0 AND v_hands = 0),
    'total',           v_total,
    'club_treasury',   v_treasury,
    'club_promo',      v_club_promo,
    'member_wallets',  v_people,
    'member_count',    v_people_n,
    'horse_wallets',   v_horses,
    'horse_count',     v_horses_n,
    'horses_block',    false,
    'agent_wallets',   v_agents,
    'agent_count',     v_agents_n,
    'chips_on_felt',   v_felt,
    'open_seats',      v_felt_n,
    'bbj_pool',        v_bbj,
    'spins_pool',      v_spins,
    'cashouts_waiting', v_waiting,
    'cashout_count',   v_waiting_n,
    'open_tickets',    v_tickets,
    'ticket_count',    v_tickets_n,
    'insurance_bank',  v_insurance,
    'old_wallet_insurance', v_old_cover,
    'other_stores',    v_other,
    'prizes_owed',     v_prizes,
    'hands_settling',  v_hands,
    'addons_waiting',  v_addons,
    'rake_this_week',  smarter_private.club_rake_recorded(p_club_id, NULL, public.fn_union_week_start(now()), 'infinity'),
    'steps',           to_jsonb(v_steps)
  );
END;
$function$
;

CREATE OR REPLACE FUNCTION public.fn_horse_fund_from_treasury_before_maintenance_gate(p_table_id uuid, p_user_id uuid, p_amount numeric, p_op_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  v_original_ledger uuid;
  v_club_id uuid;
  v_fund_club uuid;
  v_treasury numeric;
  v_new_stack numeric;
  v_wallet numeric;
  v_from_wallet numeric := 0;
  v_from_treasury numeric := 0;
  v_wallet_after numeric;
  v_prior public.chip_ledger;
  v_skip text := COALESCE(current_setting('app.ledger_autoskip_clubs', true), '');
  v_cat text;
  v_cp text;
  v_cpe text;
BEGIN
  IF p_table_id IS NULL OR p_user_id IS NULL OR p_amount IS NULL OR p_amount <= 0
     OR p_amount::text IN ('NaN', 'Infinity', '-Infinity')
     OR p_amount <> round(p_amount, 2) THEN
    RETURN jsonb_build_object(
      'success', false,
      'error', 'table, user and positive amount required'
    );
  END IF;

  SELECT club_id
    INTO v_club_id
    FROM public.tables
   WHERE id = p_table_id;
  IF v_club_id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'table has no club');
  END IF;

  -- THE CLUB THE SEAT REPRESENTS PAYS (lane E, 2026-09-11). A union table's
  -- tables.club_id is the union row, which holds no treasury; the seat was
  -- bought from a member club's wallet (table_seats.club_id) and that club is
  -- the one whose wallet and treasury reload it - the same club the cash-out
  -- credits.
  SELECT ts.club_id
    INTO v_fund_club
    FROM public.table_seats ts
   WHERE ts.table_id = p_table_id
     AND ts.user_id = p_user_id
     AND ts.left_at IS NULL
   ORDER BY ts.joined_at DESC
   LIMIT 1;
  v_fund_club := COALESCE(v_fund_club, v_club_id);

  IF NOT public.fn_actor_can_manage_club_treasury(v_fund_club) THEN
    RETURN jsonb_build_object(
      'success', false,
      'error', 'not authorized to fund from club treasury'
    );
  END IF;

  IF p_op_id IS NOT NULL THEN
    PERFORM pg_advisory_xact_lock(
      hashtextextended('horse_fund:' || p_op_id::text, 0)
    );
    -- A keyed call is answered once, whichever account paid it. The public
    -- door answers replays from its immutable receipt before it reaches this
    -- body; this is the money core's own second line.
    SELECT *
      INTO v_prior
      FROM public.chip_ledger
     WHERE idempotency_key = 'horse_fund:' || p_op_id::text;
    IF FOUND OR EXISTS (
      SELECT 1 FROM public.cash_participant_funding_receipts r
       WHERE r.operation_kind = 'addon'
         AND r.operation_key = 'horse_fund_wallet:' || p_op_id::text
    ) THEN
      IF v_prior.id IS NOT NULL AND (
         v_prior.table_id IS DISTINCT FROM p_table_id
         OR v_prior.club_id IS DISTINCT FROM v_fund_club
         OR COALESCE((v_prior.metadata->>'requested_amount')::numeric, v_prior.amount)
              IS DISTINCT FROM p_amount
         OR v_prior.metadata->>'user_id' IS DISTINCT FROM p_user_id::text
         OR v_prior.category IS DISTINCT FROM 'horse_funding'
         OR v_prior.from_type IS DISTINCT FROM 'club_treasury'
         OR v_prior.to_type IS DISTINCT FROM 'table_stack') THEN
        RAISE EXCEPTION 'Horse funding identity reused with different payload'
          USING ERRCODE = '22023';
      END IF;
      SELECT ts.stack INTO v_new_stack
        FROM public.table_seats ts
       WHERE ts.table_id = p_table_id AND ts.user_id = p_user_id AND ts.left_at IS NULL
       LIMIT 1;
      RETURN jsonb_build_object(
        'success', true,
        'replayed', true,
        'op_id', p_op_id,
        'table_id', p_table_id,
        'user_id', p_user_id,
        'club_id', v_club_id,
        'treasury_club_id', v_fund_club,
        'amount', p_amount,
        'new_stack', COALESCE((v_prior.metadata->>'new_stack')::numeric, v_new_stack),
        'treasury_after', v_prior.metadata->'treasury_after'
      );
    END IF;
  END IF;

  /* A HORSE REBUYS FROM ITS OWN WALLET FIRST (2026-10-02). Its buy-in already
     left its club wallet and every cash-out lands back in that wallet, so the
     wallet is its roll - the same one horseRebuyAmount sizes this rebuy from.
     Until today every rebuy was paid by the club treasury instead, so the
     treasury paid for each bust and the winnings it funded cashed out to the
     horse's wallet: Deep Stack Society paid 104,403.00 in 879 rebuys in 24 h
     while its 416 horses held 5,491,527.72 in their wallets, and its treasury
     reached zero within a day. The wallet part goes through the same add-on
     door a human uses (CLAUDE.md 10.5); only a shortfall the wallet cannot
     cover is drawn from the treasury, as before. */
  SELECT GREATEST(COALESCE(cm.chip_balance, 0), 0)
    INTO v_wallet
    FROM public.club_members cm
   WHERE cm.user_id = p_user_id
     AND cm.club_id = v_fund_club;
  v_from_wallet := LEAST(COALESCE(v_wallet, 0), p_amount);
  v_from_treasury := p_amount - v_from_wallet;

  -- Lock order is unchanged: the treasury row before the seat, and only when
  -- the treasury actually pays.
  IF v_from_treasury > 0 THEN
    SELECT COALESCE(chip_treasury, 0)
      INTO v_treasury
      FROM public.clubs
     WHERE id = v_fund_club
     FOR UPDATE;
    IF v_treasury IS NULL THEN
      RETURN jsonb_build_object('success', false, 'error', 'club not found');
    END IF;
    IF v_treasury < v_from_treasury THEN
      RETURN jsonb_build_object(
        'success', false,
        'error', 'insufficient club treasury',
        'treasury', v_treasury,
        'needed', v_from_treasury,
        'wallet', v_from_wallet,
        'treasury_club_id', v_fund_club
      );
    END IF;
  END IF;

  PERFORM 1
    FROM public.table_seats ts
   WHERE ts.table_id = p_table_id
     AND ts.user_id = p_user_id
     AND ts.left_at IS NULL
   FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object(
      'success', false,
      'error', 'no active seat for user at table'
    );
  END IF;

  /* ONE PURCHASE AT A TIME ACROSS EVERY RELOAD DOOR (20261129045324): never
     buy over an unresolved table_pending_addons row or a pending Lightning
     top-up intent on this seat (incident b1d02d32). Return deferred=true so
     the caller preserves the seat without double-funding or standing it up. */
  IF EXISTS (
    SELECT 1
      FROM public.table_pending_addons a
     WHERE a.table_id = p_table_id
       AND a.user_id = p_user_id
       AND a.resolved_at IS NULL
  ) OR EXISTS (
    SELECT 1
      FROM smarter_private.lightning_top_up_intents i
     WHERE i.table_id = p_table_id
       AND i.user_id = p_user_id
       AND i.status = 'pending'
  ) THEN
    RETURN jsonb_build_object(
      'success', false,
      'deferred', true,
      'error', 'pending_addon_in_flight'
    );
  END IF;

  /* DO NOT MUTATE A LIGHTNING ANCHOR STACK WHILE IN A LIVE HAND (2026-12-03):
     trg_table_seats_lightning_anchor_guard raises SQLSTATE PLT01
     (LIGHTNING_HAND_IN_PROGRESS) when atomic_table_addon or the treasury
     UPDATE writes table_seats.stack while this seat is in a live Lightning
     hand. Defer cleanly here so the outer door releases its purchase claim
     and wallets.ts avoids 3x retries and DB.horse_treasury_rebuy_unknown. */
  IF smarter_private.lightning_addon_blocked_by_other_live_hand(p_table_id, p_user_id) THEN
    RETURN jsonb_build_object(
      'success', false,
      'deferred', true,
      'error', 'lightning_hand_in_progress'
    );
  END IF;

  IF v_from_wallet > 0 THEN
    v_cat := COALESCE(current_setting('app.ledger_category', true), '');
    v_cp := COALESCE(current_setting('app.ledger_counterparty', true), '');
    v_cpe := COALESCE(current_setting('app.ledger_counterparty_entity', true), '');
    -- The human add-on door: club wallet -> seat, its ledger leg, its wallet
    -- journal, the chip-continuity baseline and its funding receipt.
    v_wallet_after := public.atomic_table_addon_before_maintenance_announcement_gate(
      p_user_id, p_table_id, v_from_wallet, true,
      CASE WHEN p_op_id IS NULL THEN NULL ELSE 'horse_fund_wallet:' || p_op_id::text END
    );
    PERFORM set_config('app.ledger_category', v_cat, true);
    PERFORM set_config('app.ledger_counterparty', v_cp, true);
    PERFORM set_config('app.ledger_counterparty_entity', v_cpe, true);
  END IF;

  IF v_from_treasury > 0 THEN
    UPDATE public.table_seats
       SET stack = COALESCE(stack, 0) + v_from_treasury
     WHERE table_id = p_table_id
       AND user_id = p_user_id
       AND left_at IS NULL;

    PERFORM public.fn_cash_session_add_baseline(p_user_id, p_table_id, v_from_treasury);

    PERFORM set_config('app.ledger_autoskip_clubs', '1', true);
    UPDATE public.clubs
       SET chip_treasury = COALESCE(chip_treasury, 0) - v_from_treasury,
           updated_at = NOW()
     WHERE id = v_fund_club;
    PERFORM set_config('app.ledger_autoskip_clubs', v_skip, true);
  END IF;

  SELECT ts.stack
    INTO v_new_stack
    FROM public.table_seats ts
   WHERE ts.table_id = p_table_id
     AND ts.user_id = p_user_id
     AND ts.left_at IS NULL;

  IF v_from_treasury > 0 THEN
    INSERT INTO public.chip_transactions (
      id,
      club_id,
      from_user_id,
      to_user_id,
      amount,
      transaction_type,
      notes,
      balance_after,
      created_at
    ) VALUES (
      gen_random_uuid(),
      v_fund_club,
      NULL,
      p_user_id,
      v_from_treasury,
      'horse_treasury_funding',
      CASE WHEN v_from_wallet > 0
           THEN 'Horse rebuy shortfall funded from club treasury (wallet paid '
                || v_from_wallet::text || ')'
           ELSE 'Horse buy-in/rebuy funded from club treasury' END,
      v_treasury - v_from_treasury,
      NOW()
    );

    BEGIN
      INSERT INTO public.chip_ledger (
        performed_by,
        from_type,
        from_entity_id,
        to_type,
        to_entity_id,
        amount,
        category,
        club_id,
        table_id,
        description,
        idempotency_key,
        metadata
      ) VALUES (
        COALESCE(auth.uid(), '2d1cd6c3-5700-4af9-a271-d4863fdab20d'::uuid),
        'club_treasury',
        v_fund_club,
        'table_stack',
        p_table_id,
        v_from_treasury,
        'horse_funding',
        v_fund_club,
        p_table_id,
        'Buy-in/rebuy shortfall funded from club treasury (fn_horse_fund_from_treasury) for '
          || p_user_id::text,
        CASE
          WHEN p_op_id IS NULL THEN NULL
          ELSE 'horse_fund:' || p_op_id::text
        END,
        jsonb_build_object(
          'user_id', p_user_id,
          'op_id', p_op_id,
          'door', 'fn_horse_fund_from_treasury',
          'table_club_id', v_club_id,
          'new_stack', v_new_stack,
          'treasury_after', v_treasury - v_from_treasury,
          'requested_amount', p_amount,
          'wallet_amount', v_from_wallet
        )
      ) RETURNING id INTO v_original_ledger;
      PERFORM public.fn_cash_record_original_funding('horse_funding',p_op_id::text,p_user_id,p_table_id,
        v_original_ledger,NULL,v_fund_club,v_from_treasury,v_treasury-v_from_treasury,NULL);
    EXCEPTION WHEN OTHERS THEN
      -- A journal failure aborts the entire chip movement. Bare RAISE preserves
      -- the original SQLSTATE, DETAIL, HINT and context for the caller's retry.
      RAISE;
    END;
  END IF;

  RETURN jsonb_build_object(
    'success', true,
    'new_stack', v_new_stack,
    'treasury_after', CASE WHEN v_from_treasury > 0 THEN v_treasury - v_from_treasury END,
    'op_id', p_op_id,
    'table_id', p_table_id,
    'user_id', p_user_id,
    'club_id', v_club_id,
    'treasury_club_id', v_fund_club,
    'amount', p_amount,
    'wallet_amount', v_from_wallet,
    'treasury_amount', v_from_treasury,
    'wallet_after', v_wallet_after
  );
END;
$function$
;

CREATE OR REPLACE FUNCTION public.fn_note_human_seat_seen()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  uid uuid := COALESCE(NEW.user_id, OLD.user_id);
  tid uuid := COALESCE(NEW.table_id, OLD.table_id);
BEGIN
  IF uid IS NOT NULL AND tid IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.profiles p
    WHERE p.id = uid AND COALESCE(p.is_horse, false) = false
  ) THEN
    UPDATE public.tables SET last_human_seen_at = now() WHERE id = tid;
  END IF;
  RETURN COALESCE(NEW, OLD);
END;
$function$
;

CREATE OR REPLACE FUNCTION public.fn_require_explicit_club_membership_source()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE v_source text:=coalesce(current_setting('app.club_membership_source',true),''); admission jsonb;
BEGIN
 IF v_source='historical_rakeback_wallet' THEN
  admission:=smarter_private.historical_rakeback_wallet_admission(nullif(current_setting('app.historical_rakeback_period',true),'')::uuid,
   nullif(current_setting('app.historical_rakeback_certificate',true),'')::bigint,nullif(current_setting('app.historical_rakeback_start',true),'')::timestamptz,nullif(current_setting('app.historical_rakeback_end',true),'')::timestamptz);
  IF NEW.club_id IS DISTINCT FROM(admission->>'club_id')::uuid OR NEW.user_id IS DISTINCT FROM(admission->>'user_id')::uuid
  OR NEW.role IS DISTINCT FROM 'player' OR NEW.status IS DISTINCT FROM 'suspended' OR NEW.is_active IS DISTINCT FROM false
  OR NEW.membership_lifecycle_status IS DISTINCT FROM 'departed' OR NEW.departed_at IS NULL
  OR NEW.departure_reason IS DISTINCT FROM 'historical_rakeback:'||(admission->>'period_id')||':'||(admission->>'certificate_id')
  OR NEW.chip_balance IS DISTINCT FROM 0::numeric OR NEW.promo_balance IS DISTINCT FROM 0::numeric
  OR NEW.held_chips IS DISTINCT FROM 0::numeric OR NEW.locked_chips IS DISTINCT FROM 0
  OR NEW.credit_limit IS DISTINCT FROM 0::numeric OR NEW.credit_used IS DISTINCT FROM 0::numeric
  OR NEW.commission_rate IS DISTINCT FROM 0::numeric OR NEW.rakeback_rate IS DISTINCT FROM 0::numeric OR NEW.player_rakeback_pct IS DISTINCT FROM 0::numeric
  OR NEW.agent_id IS NOT NULL OR NEW.parent_agent_id IS NOT NULL
  THEN RAISE EXCEPTION 'historical_wallet_source_shape_refused' USING ERRCODE='42501'; END IF;
  RETURN NEW;
 END IF;
 IF v_source NOT IN('join_club','club_owner_create','union_owner_membership') THEN
  RAISE EXCEPTION 'MEMBERSHIP_REQUIRES_JOIN: Club Members Can Only Be Added Through Join A Club' USING ERRCODE='42501'; END IF;
 RETURN NEW;
END $function$
;

CREATE OR REPLACE FUNCTION public.fn_seed_horses_to_floor(p_club_id uuid, p_floor numeric)
 RETURNS TABLE(horses_funded integer, chips_moved numeric, treasury_after numeric)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_needed numeric;
    v_count  integer;
    v_bank   numeric;
    v_run    uuid;
    v_batch  jsonb;
BEGIN
    IF p_floor IS NULL OR p_floor <= 0 OR p_floor <> round(p_floor, 2) THEN
        RAISE EXCEPTION 'floor must be positive whole cents, got %', p_floor;
    END IF;
    PERFORM pg_advisory_xact_lock(hashtext('ca-horse-top-up'));

    -- ONE SNAPSHOT (2026-10-15): the club, then every horse wallet this call
    -- reads, locked before the first read.
    PERFORM 1 FROM public.clubs WHERE id = p_club_id FOR NO KEY UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'club % not found', p_club_id;
    END IF;
    SELECT r.id INTO v_run FROM smarter_private.horse_top_up_runs r WHERE r.club_id = p_club_id AND r.status = 'open';

    IF v_run IS NULL THEN
        PERFORM 1 FROM public.club_members cm JOIN public.profiles p ON p.id = cm.user_id
         WHERE cm.club_id = p_club_id AND p.is_horse
         ORDER BY cm.user_id
           FOR NO KEY UPDATE OF cm;
        SELECT coalesce(chip_treasury, 0) INTO v_bank FROM public.clubs WHERE id = p_club_id;
        SELECT count(*), coalesce(sum(p_floor - cm.chip_balance), 0) INTO v_count, v_needed
          FROM public.club_members cm JOIN public.profiles p ON p.id = cm.user_id
         WHERE cm.club_id = p_club_id AND p.is_horse AND cm.chip_balance < p_floor
           AND coalesce(cm.membership_lifecycle_status, 'active') = 'active';
        IF v_count = 0 THEN
            UPDATE public.operational_alert_events e SET status = 'resolved', last_received_at = clock_timestamp(),
               payload = e.payload || jsonb_build_object('resolved_at', clock_timestamp(), 'resolution', 'no horse in the club is short')
             WHERE e.source = 'horse-top-up' AND e.status = 'firing' AND e.payload ->> 'club_id' = p_club_id::text;
            RETURN QUERY SELECT 0, 0::numeric, v_bank;
            RETURN;
        END IF;
        -- The bank covers the whole request or none of it is planned.
        IF v_bank < v_needed THEN
            RAISE EXCEPTION 'treasury % cannot cover % for % horses (floor %) - mint first', v_bank, v_needed, v_count, p_floor;
        END IF;
        INSERT INTO smarter_private.horse_top_up_runs (club_id, floor, horses_planned, chips_planned)
        VALUES (p_club_id, p_floor, v_count, v_needed) RETURNING id INTO v_run;
        INSERT INTO smarter_private.horse_top_up_items (run_id, user_id, amount)
        SELECT v_run, cm.user_id, p_floor - cm.chip_balance
          FROM public.club_members cm JOIN public.profiles p ON p.id = cm.user_id
         WHERE cm.club_id = p_club_id AND p.is_horse AND cm.chip_balance < p_floor
           AND coalesce(cm.membership_lifecycle_status, 'active') = 'active';
    END IF;

    v_batch := public.fn_horse_top_up_batch(v_run);
    RAISE NOTICE 'horse top-up run %: %', v_run, v_batch;
    -- What THIS call moved. The rest of the run is paid every five minutes.
    RETURN QUERY SELECT (v_batch ->> 'horses')::integer, (v_batch ->> 'chips')::numeric,
                        (SELECT c.chip_treasury FROM public.clubs c WHERE c.id = p_club_id);
END;
$function$
;

CREATE OR REPLACE FUNCTION public.trg_fn_close_session_when_seat_vacated()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE v_now timestamptz := clock_timestamp();
BEGIN
  -- Diamond Arena seats are admission receipts, not chip cash sessions. Keep
  -- the exclusion installed by 20260910023541 when replacing this trigger.
  IF EXISTS (
    SELECT 1 FROM public.tables t JOIN public.clubs c ON c.id=t.club_id
     WHERE t.id=NEW.table_id AND c.asset='diamonds'
  ) THEN
    RETURN NULL;
  END IF;
  IF OLD.left_at IS NULL AND NEW.left_at IS NOT NULL
     AND EXISTS (SELECT 1 FROM public.tables t WHERE t.id=NEW.table_id AND t.tournament_id IS NULL) THEN
    UPDATE public.cash_player_session
       SET closed_at=v_now, closed_reason='seat_vacated',
           final_stack=CASE WHEN NEW.stack IS NULL THEN NULL ELSE round(greatest(NEW.stack,0),2) END,
           final_stack_captured_at=CASE WHEN NEW.stack IS NULL THEN NULL ELSE v_now END,
           financial_capture_status=CASE WHEN NEW.stack IS NULL THEN 'partial' ELSE 'exact' END,
           close_table_id=NEW.table_id
     WHERE player_id=NEW.user_id AND scope_type='table'
       AND scope_id=NEW.table_id AND closed_at IS NULL;
  END IF;
  RETURN NULL;
END;
$function$
;

CREATE OR REPLACE FUNCTION smarter_private.played_club_close_reason(p_club_id uuid)
 RETURNS text
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  c public.clubs%ROWTYPE;
  n bigint;
  v numeric;
BEGIN
  SELECT * INTO c FROM public.clubs WHERE id = p_club_id;
  IF NOT FOUND OR c.lifecycle_status IS DISTINCT FROM 'active' THEN
    RETURN 'This Club Is Already Closed.';
  END IF;
  IF c.union_id IS NOT NULL OR COALESCE(c.is_union, false) OR COALESCE(c.is_platform, false)
     OR c.asset IS DISTINCT FROM 'chips'
     OR EXISTS (SELECT 1 FROM public.unions u WHERE u.id = c.id)
     OR EXISTS (SELECT 1 FROM public.union_clubs uc WHERE uc.club_id = c.id OR uc.union_id = c.id) THEN
    RETURN 'Leave The Union Before Closing This Club.';
  END IF;

  SELECT count(*) INTO n FROM public.table_seats s JOIN public.tables t ON t.id = s.table_id
   WHERE t.club_id = c.id AND s.left_at IS NULL;
  IF n > 0 THEN
    RETURN format('%s %s Still Seated. Close Their Tables First.', n, CASE n WHEN 1 THEN 'Player Is' ELSE 'Players Are' END);
  END IF;
  SELECT count(DISTINCT t.id) INTO n FROM public.tournaments t
    LEFT JOIN public.tournament_players p ON p.tournament_id = t.id
   WHERE t.club_id = c.id AND upper(COALESCE(t.status::text, '')) NOT IN ('COMPLETED', 'CANCELLED')
     AND (p.id IS NOT NULL OR t.started_at IS NOT NULL
       OR upper(COALESCE(t.status::text, '')) IN ('RUNNING', 'BREAK', 'COMPLETING'));
  IF n > 0 THEN
    RETURN format('%s %s Players In. Finish Or Cancel %s First.', n,
      CASE n WHEN 1 THEN 'Tournament Has' ELSE 'Tournaments Have' END, CASE n WHEN 1 THEN 'It' ELSE 'Them' END);
  END IF;
  IF EXISTS (SELECT 1 FROM public.hand_bank_obligation_pending o JOIN public.tables t ON t.id = o.table_id
                 WHERE t.club_id = c.id)
     OR EXISTS (SELECT 1 FROM public.cash_rake_pending o JOIN public.tables t ON t.id = o.table_id
                 WHERE t.club_id = c.id)
     OR EXISTS (SELECT 1 FROM public.hand_wallet_return_pending w WHERE w.club_id = c.id) THEN
    RETURN 'The Last Hand Is Still Being Settled. Try Again In A Minute.';
  END IF;

  SELECT count(*) INTO n FROM public.cashout_requests r
   WHERE r.club_id = c.id AND (r.status = 'pending' OR (r.status = 'approved' AND r.completed_at IS NULL));
  IF n > 0 THEN
    RETURN format('%s Cash %s Waiting. Approve Or Decline %s First.', n,
      CASE n WHEN 1 THEN 'Out Is' ELSE 'Outs Are' END, CASE n WHEN 1 THEN 'It' ELSE 'Them' END);
  END IF;
  SELECT count(*) INTO n FROM public.chip_requests r WHERE r.club_id = c.id AND r.status = 'pending';
  IF n > 0 THEN
    RETURN format('%s Chip %s Waiting. Answer %s First.', n,
      CASE n WHEN 1 THEN 'Request Is' ELSE 'Requests Are' END, CASE n WHEN 1 THEN 'It' ELSE 'Them' END);
  END IF;
  SELECT (SELECT COALESCE(sum(abs(COALESCE(m.credit_used, 0))), 0) FROM public.club_members m WHERE m.club_id = c.id)
       + (SELECT COALESCE(sum(abs(COALESCE(a.credit_used, 0))), 0) FROM public.agents a WHERE a.club_id = c.id) INTO v;
  IF v <> 0 OR EXISTS (SELECT 1 FROM public.credit_invoices i JOIN public.agents a ON a.id = i.agent_id
                        WHERE a.club_id = c.id AND lower(COALESCE(i.status::text, '')) IN ('pending', 'partial', 'overdue', 'disputed')) THEN
    RETURN 'Settle Every Open Credit Line First.';
  END IF;
  SELECT (SELECT COALESCE(sum(abs(COALESCE(m.chip_balance, 0)) + abs(COALESCE(m.held_chips, 0))
                            + abs(COALESCE(m.locked_chips, 0)) + abs(COALESCE(m.promo_balance, 0))), 0)
            FROM public.club_members m WHERE m.club_id = c.id)
       + (SELECT COALESCE(sum(abs(COALESCE(a.agent_wallet_balance, 0)) + abs(COALESCE(a.promo_wallet_balance, 0))), 0)
            FROM public.agents a WHERE a.club_id = c.id)
       + (SELECT COALESCE(sum(abs(COALESCE(h.amount, 0))), 0) FROM public.chip_escrow_holds h
           WHERE h.club_id = c.id AND h.status = 'held')
       + (SELECT COALESCE(sum(abs(COALESCE(e.amount, 0))), 0) FROM public.chip_escrow e
            JOIN public.cashout_requests r ON r.id = e.cashout_request_id
           WHERE r.club_id = c.id AND e.released_at IS NULL) INTO v;
  IF v <> 0 THEN
    RETURN format('Players, Agents Or You Still Hold %s Chips Here. Claim Them Back To The Club Bank First.',
      to_char(v, 'FM999,999,999,990.00'));
  END IF;
  SELECT count(*) INTO n FROM public.tournament_tickets k WHERE k.club_id = c.id AND k.status = 'issued';
  IF n > 0 THEN
    RETURN format('%s Tournament %s Still Unused. Cancel %s First.', n,
      CASE n WHEN 1 THEN 'Ticket Is' ELSE 'Tickets Are' END, CASE n WHEN 1 THEN 'It' ELSE 'Them' END);
  END IF;
  IF EXISTS (SELECT 1 FROM public.club_diamond_wallets d WHERE d.club_id = c.id AND COALESCE(d.balance, 0) <> 0)
     OR EXISTS (SELECT 1 FROM public.club_members m WHERE m.club_id = c.id AND COALESCE(m.diamonds, 0) <> 0) THEN
    RETURN 'Move Or Redeem The Diamonds Held In This Club First.';
  END IF;
  IF EXISTS (SELECT 1 FROM public.promo_vault_inventory i WHERE i.club_id = c.id AND COALESCE(i.quantity, 0) <> 0) THEN
    RETURN 'Give Out Or Return The Items In The Promo Vault First.';
  END IF;
  IF EXISTS (SELECT 1 FROM public.diamond_game_pools g WHERE g.host_id = c.id AND COALESCE(g.reserved_chips, 0) <> 0) THEN
    RETURN 'A Diamond Game Round Is Still Open. Try Again When It Ends.';
  END IF;
  IF EXISTS (SELECT 1 FROM public.club_opening_setups o WHERE o.club_id = c.id AND COALESCE(o.leaderboard_seed_remaining, 0) <> 0) THEN
    RETURN 'Pay Out The Leaderboard Prize Money First.';
  END IF;
  IF EXISTS (SELECT 1 FROM public.settlement_periods s WHERE s.club_id = c.id
              AND lower(COALESCE(s.status::text, '')) IN ('open', 'processing', 'disputed')) THEN
    RETURN 'This Week''s Accounting Is Being Closed. Try Again When It Is Done.';
  END IF;
  RETURN NULL;
END
$function$
;
