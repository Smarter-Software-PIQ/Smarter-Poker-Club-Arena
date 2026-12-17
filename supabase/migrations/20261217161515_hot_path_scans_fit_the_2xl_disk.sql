-- 20261217161515_hot_path_scans_fit_the_2xl_disk
-- @live-proof: (SELECT count(*) = 5 FROM pg_catalog.pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname IN ('fn_ca_prepare_unused_welcome_certification_board_games', 'fn_ca_prepare_unused_welcome_certification_schedule_spawns', 'fn_ca_prepare_unused_welcome_certification_fixture', 'fn_ca_prepare_post_reset_welcome_certification_fixture', 'fn_complete_first_archived_spin') AND position('OR h.table_id=ANY(' IN p.prosrc) = 0 AND position('OR h.tournament_id=ANY(' IN p.prosrc) = 0 AND position('WHERE tournament_id=t OR table_id=tab' IN p.prosrc) = 0 AND position('t.club_id=p_club_id OR t.schedule_id' IN p.prosrc) = 0)
--
-- AN EXISTS PROBE ON A LARGE TABLE NEVER ORS TWO KEYS
--
-- What Dan saw (2026-12-17 09:54 Chicago): "Unintended Delay Between Hands",
-- tournament all_in_showdown, 15 minutes, p95 +1,464 ms over the 250 ms budget,
-- 52% after a bust and 43% after a seat move. Cash tables breached the 2 s
-- start with slow seat writes (horse_top_ups 10.6 s, deal_manifest 5.1 s).
--
-- Why it began on 2026-12-13: the database moved 4XL -> 2XL (64 -> 32 GB RAM)
-- and the disk to 4,000 IOPS / 150 MiB/s. Reads that used to come out of page
-- cache now come off a disk that a single long scan fills. pg_stat_statements
-- since the move (4.2 days): the largest reader of the disk is
-- fn_ca_retire_welcome_certification_club (certification cleanup, run by the
-- production e2e and UI proofs about three times an hour): 306 calls, 1,515 GB
-- read, 105-119 s each. Live sampling 16:15 UTC caught it in DataFileRead with
-- fn_register_horse_for_tournament_to_target (3-11 s), the hand-history prune
-- and the stats roll-forward all waiting on the same disk; pg_stat_user_tables
-- counted five full scans of hand_history (16.9 GB heap) in four minutes.
--
-- The cause is one SQL shape. EXISTS(SELECT 1 FROM hand_history h WHERE
-- h.tournament_id = ANY(..) OR h.table_id = ANY(..)): each column has an index,
-- but PostgreSQL plans an EXISTS that ORs two different keys as a sequential
-- scan that hopes to stop at an early match (EXPLAIN (GENERIC_PLAN): Seq Scan
-- on hand_history, cost 2,161,893). A fixture that never dealt a hand has no
-- match, so the scan reads the whole table. The same shape on tournaments
-- (club_id OR schedule_id) reads 1.6 GB per call.
--
-- What this changes: six probes in five functions become two EXISTS each, one
-- per key. Each answers exactly the same boolean (A OR B over one table is
-- EXISTS(A) OR EXISTS(B)); every other byte is the production definition read
-- with pg_get_functiondef at 16:15 UTC. EXPLAIN (GENERIC_PLAN) of every probe
-- in the certification path now uses an index (idx_hand_history_tournament_created,
-- idx_hand_history_table_created, idx_tournaments_club_id, idx_tournaments_schedule_id).
-- fn_complete_first_archived_spin had the same shape and is changed the same way.
--
-- Cost: five CREATE OR REPLACE FUNCTION in one transaction (one PostgREST
-- schema reload). No table lock, no data change. Applied outside :50-:03 UTC.
--
-- Hardening: tests/an-exists-probe-on-a-large-table-never-ors-two-keys.law.test.ts
-- reads the newest definition of every function and refuses the shape on any
-- large table. Write-up: docs/changelog/2026-12-17-the-certification-cleanup-stops-reading-hand-history.md

BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '10s';

CREATE OR REPLACE FUNCTION public.fn_ca_prepare_unused_welcome_certification_board_games(p_club_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_club public.clubs%ROWTYPE;
  v_owner_email text;
  v_schedules uuid[] := '{}';
  v_schedule_tournaments uuid[] := '{}';
  v_board_tournaments uuid[] := '{}';
  v_board_tables uuid[] := '{}';
  v_expected_count integer := 0;
  v_pool_count integer := 0;
  v_changed integer := 0;
  v_fk record;
  v_fk_has_rows boolean := false;
BEGIN
  IF COALESCE(auth.role(), '') <> 'service_role'
     AND session_user NOT IN ('postgres', 'supabase_admin') THEN
    RAISE EXCEPTION 'service_role_only' USING ERRCODE='42501';
  END IF;

  PERFORM smarter_private.certification_club_admission(p_club_id);
  SELECT * INTO v_club FROM public.clubs WHERE id=p_club_id;
  IF NOT FOUND OR NOT EXISTS (
    SELECT 1 FROM public.club_welcome_entitlements e WHERE e.club_id=p_club_id
  ) THEN
    RETURN jsonb_build_object('prepared',false,'reason','no_welcome_fixture');
  END IF;
  SELECT u.email INTO v_owner_email FROM auth.users u WHERE u.id=v_club.owner_id;
  IF p_club_id=ANY(ARRAY[
       'a0000000-0000-0000-0000-000000000001'::uuid,
       'a41434bb-8d0c-400a-8f0d-e8b3d65afed4'::uuid,
       '2a1132b9-5ba2-42e6-9f01-30a7fcffebe3'::uuid,
       'fade0000-0000-0000-0000-000000000001'::uuid
     ])
     OR (v_club.name NOT LIKE 'Crest Cert %' AND v_club.name NOT LIKE 'Preset Crest Cert %')
     OR NOT (
       COALESCE(v_owner_email,'') LIKE 'club-create-cert-%@smarter-poker.invalid'
       OR COALESCE(v_owner_email,'') LIKE 'ca-customization-cert-postdeploy-%@example.invalid'
     )
     OR COALESCE(v_club.is_union,false)
     OR v_club.union_id IS NOT NULL
     OR EXISTS(SELECT 1 FROM public.union_clubs u WHERE u.club_id=p_club_id) THEN
    RAISE EXCEPTION 'WELCOME_CERTIFICATION_FIXTURE_IDENTITY_REFUSED' USING ERRCODE='42501';
  END IF;

  PERFORM 1 FROM public.club_welcome_package_items
   WHERE club_id=p_club_id ORDER BY slot_key FOR UPDATE;
  IF (SELECT count(*) FROM public.club_welcome_package_items i
       WHERE i.club_id=p_club_id AND i.retired_at IS NULL)<>10
     OR (SELECT count(*) FROM public.club_welcome_package_items i
          WHERE i.club_id=p_club_id AND i.entity_kind='cash_game'
            AND i.retired_at IS NULL)<>9
     OR (SELECT count(*) FROM public.club_welcome_package_items i
          WHERE i.club_id=p_club_id AND i.entity_kind='tournament_schedule'
            AND i.retired_at IS NULL)<>1 THEN
    RAISE EXCEPTION 'WELCOME_CERTIFICATION_BOARD_PACKAGE_LINEAGE_REFUSED' USING ERRCODE='55000';
  END IF;

  PERFORM 1 FROM public.spin_bonus_pools s
   WHERE s.club_id=p_club_id ORDER BY s.club_id FOR UPDATE;
  SELECT count(*) INTO v_pool_count FROM public.spin_bonus_pools s
   WHERE s.club_id=p_club_id
     AND s.is_active AND s.activated_at IS NOT NULL AND s.deactivated_at IS NULL
     AND s.owner_kind='club' AND s.seed_source_wallet='chip_treasury'
     AND COALESCE(s.offered_max_stake,0)=1 AND COALESCE(s.highest_stake,0)=1
     AND COALESCE(s.seeded_amount,0)=200 AND COALESCE(s.balance,0)=200
     AND COALESCE(s.total_deposited,0)=0 AND COALESCE(s.total_drawn,0)=0
     AND COALESCE(s.spin_count,0)=0 AND COALESCE(s.bonus_count,0)=0
     AND COALESCE(s.surplus_returned,0)=0
     AND (SELECT count(*) FROM public.spin_reserve_ledger l
           WHERE l.club_id=p_club_id)=2
     AND (SELECT count(*) FROM public.spin_reserve_ledger l
           WHERE l.club_id=p_club_id AND l.kind='seed'
             AND l.amount=200 AND l.balance_after=200)=1
     AND (SELECT count(*) FROM public.spin_reserve_ledger l
           WHERE l.club_id=p_club_id AND l.kind='activation'
             AND l.amount=0 AND l.balance_after=200)=1;
  IF v_pool_count<>1 THEN
    RAISE EXCEPTION 'WELCOME_CERTIFICATION_BOARD_SEED_CUSTODY_REFUSED' USING ERRCODE='55000';
  END IF;
  UPDATE public.spin_bonus_pools
     SET is_active=false,deactivated_at=now(),updated_at=now()
   WHERE club_id=p_club_id AND is_active AND activated_at IS NOT NULL
     AND deactivated_at IS NULL;
  GET DIAGNOSTICS v_changed=ROW_COUNT;
  IF v_changed<>1 THEN
    RAISE EXCEPTION 'WELCOME_CERTIFICATION_BOARD_POOL_DEACTIVATION_REFUSED' USING ERRCODE='55000';
  END IF;

  SELECT COALESCE(array_agg(i.entity_id ORDER BY i.entity_id),'{}')
    INTO v_schedules
    FROM public.club_welcome_package_items i
   WHERE i.club_id=p_club_id AND i.entity_kind='tournament_schedule'
     AND i.retired_at IS NULL;
  -- 2026-10-22: the rows to lock come from three index-served sets; the
  -- OR over the whole table read all 819k tournaments under the platform gate.
  -- @lifecycle-exclusive-lock: certification fixture retirement; locks only this fixture club's own board tournaments, which it deletes in the same transaction
  PERFORM 1 FROM public.tournaments t
   WHERE t.id IN (SELECT x.id FROM public.tournaments x WHERE x.club_id=p_club_id
                  UNION SELECT x.id FROM public.tournaments x
                         WHERE x.schedule_id=ANY(v_schedules)
                  UNION SELECT s.tournament_id FROM public.tournament_schedule_spawns s
                         WHERE s.schedule_id=ANY(v_schedules) AND s.tournament_id IS NOT NULL)
   ORDER BY t.id FOR UPDATE;
  PERFORM 1 FROM public.tables t
   WHERE t.club_id=p_club_id AND t.tournament_id IS NOT NULL
   ORDER BY t.id FOR UPDATE;

  SELECT COALESCE(array_agg(q.id ORDER BY q.id),'{}') INTO v_schedule_tournaments
    FROM (
      SELECT t.id FROM public.tournaments t WHERE t.schedule_id=ANY(v_schedules)
      UNION
      SELECT s.tournament_id FROM public.tournament_schedule_spawns s
       WHERE s.schedule_id=ANY(v_schedules) AND s.tournament_id IS NOT NULL
    ) q;

  WITH expected(name,game_type,variant,tournament_type,buy_in_amount,buy_in_fee,seats,stack) AS (
    VALUES
      ('NLH Heads-Up 1','NLH','sng','SNG',0.95::numeric,0.05::numeric,2,1000),
      ('PLO4 Heads-Up 1','PLO4','sng','SNG',0.95::numeric,0.05::numeric,2,1000),
      ('NLH Heads-Up 1 Turbo','NLH','sng','SNG',0.95::numeric,0.05::numeric,2,300),
      ('PLO4 Heads-Up 1 Turbo','PLO4','sng','SNG',0.95::numeric,0.05::numeric,2,300),
      ('1 Chip Spin NLH','NLH','spin','SPIN',1::numeric,0::numeric,3,300),
      ('1 Chip Spin PLO4','PLO4','spin','SPIN',1::numeric,0::numeric,3,300),
      ('1 Chip Spin PLO5','PLO5','spin','SPIN',1::numeric,0::numeric,3,300),
      ('1 Chip Spin PLO6','PLO6','spin','SPIN',1::numeric,0::numeric,3,300),
      ('1 Chip Deep Stack Spin NLH','NLH','spin','SPIN',1::numeric,0::numeric,3,1000),
      ('1 Chip Deep Stack Spin PLO4','PLO4','spin','SPIN',1::numeric,0::numeric,3,1000),
      ('1 Chip Deep Stack Spin PLO5','PLO5','spin','SPIN',1::numeric,0::numeric,3,1000),
      ('1 Chip Deep Stack Spin PLO6','PLO6','spin','SPIN',1::numeric,0::numeric,3,1000)
  )
  SELECT COALESCE(array_agg(t.id ORDER BY t.id),'{}'),count(DISTINCT t.name)
    INTO v_board_tournaments,v_expected_count
    FROM public.tournaments t JOIN expected e
      ON t.name=e.name AND upper(COALESCE(t.game_type,''))=e.game_type
     AND lower(COALESCE(t.variant,''))=e.variant
     AND upper(COALESCE(t.tournament_type,''))=e.tournament_type
     AND t.buy_in_amount=e.buy_in_amount AND t.buy_in_fee=e.buy_in_fee
     AND t.max_players=e.seats AND t.min_players=e.seats AND t.table_size=e.seats
     AND t.starting_chips=e.stack
   WHERE t.club_id=p_club_id AND t.union_id IS NULL AND t.schedule_id IS NULL
     AND t.restart_source_id IS NULL AND t.satellite_target_id IS NULL
     AND t.satellite_target IS NULL
     AND upper(COALESCE(t.status,''))='REGISTERING'
     AND t.current_players=0
     AND t.started_at IS NULL AND t.ended_at IS NULL
;

  IF cardinality(v_board_tournaments)<>v_expected_count
     OR cardinality(v_board_tournaments)>12
     OR EXISTS(SELECT 1 FROM public.tournaments t
                WHERE t.club_id=p_club_id
                  AND NOT(t.id=ANY(v_schedule_tournaments))
                  AND NOT(t.id=ANY(v_board_tournaments)))
     OR EXISTS(SELECT 1 FROM public.tournament_schedule_spawns s
                WHERE s.tournament_id=ANY(v_board_tournaments)) THEN
    RAISE EXCEPTION 'WELCOME_CERTIFICATION_BOARD_LINEAGE_REFUSED' USING ERRCODE='55000';
  END IF;

  PERFORM 1 FROM public.tables t
   WHERE t.tournament_id=ANY(v_board_tournaments)
   ORDER BY t.id FOR UPDATE;
  SELECT COALESCE(array_agg(t.id ORDER BY t.id),'{}') INTO v_board_tables
    FROM public.tables t WHERE t.tournament_id=ANY(v_board_tournaments);
  IF cardinality(v_board_tables)<>cardinality(v_board_tournaments)
     OR EXISTS(SELECT 1 FROM public.tables t
                JOIN public.tournaments g ON g.id=t.tournament_id
               WHERE t.tournament_id=ANY(v_board_tournaments)
                 AND (t.club_id IS DISTINCT FROM p_club_id
                   OR t.union_id IS NOT NULL OR t.cluster_id IS NOT NULL
                   OR t.game_type IS DISTINCT FROM 'tournament'
                   OR t.name IS DISTINCT FROM g.name
                   OR lower(COALESCE(t.status,''))<>'waiting'
                   OR t.current_players IS DISTINCT FROM 0
                   OR t.is_deleted IS DISTINCT FROM false
                   OR t.max_players IS DISTINCT FROM g.max_players
)) THEN
    RAISE EXCEPTION 'WELCOME_CERTIFICATION_BOARD_TABLE_LINEAGE_REFUSED' USING ERRCODE='55000';
  END IF;

  FOR v_fk IN
    SELECT child_ns.nspname AS schema_name,child.relname AS relation_name,
           child_col.attname AS column_name
      FROM pg_constraint fk
      JOIN pg_class child ON child.oid=fk.conrelid
      JOIN pg_namespace child_ns ON child_ns.oid=child.relnamespace
      JOIN pg_attribute child_col ON child_col.attrelid=fk.conrelid
                                 AND child_col.attnum=fk.conkey[1]
     WHERE fk.contype='f'
       AND fk.confrelid='public.tournaments'::regclass
       AND cardinality(fk.conkey)=1
       AND NOT (child_ns.nspname='public' AND child.relname='tables')
  LOOP
    EXECUTE format('SELECT EXISTS(SELECT 1 FROM %I.%I WHERE %I=ANY($1))',
                   v_fk.schema_name,v_fk.relation_name,v_fk.column_name)
       INTO v_fk_has_rows USING v_board_tournaments;
    IF v_fk_has_rows THEN
      RAISE EXCEPTION 'WELCOME_CERTIFICATION_BOARD_FIXTURE_HAS_ACTIVITY' USING ERRCODE='55000';
    END IF;
  END LOOP;

  PERFORM 1 FROM public.managed_game_schedules s
   WHERE (s.game_kind='tournament' AND s.game_id=ANY(v_board_tournaments))
      OR (s.game_kind='table' AND s.game_id=ANY(v_board_tables))
   ORDER BY s.schedule_id FOR UPDATE;
  IF EXISTS(SELECT 1 FROM public.tournament_players p
             WHERE p.tournament_id=ANY(v_board_tournaments))
     OR EXISTS(SELECT 1 FROM public.tournament_escrow e
                WHERE e.tournament_id=ANY(v_board_tournaments))
     OR EXISTS(SELECT 1 FROM public.tournament_payouts p
                WHERE p.tournament_id=ANY(v_board_tournaments))
     OR EXISTS(SELECT 1 FROM public.tournament_obligations o
                WHERE o.tournament_id=ANY(v_board_tournaments))
     OR EXISTS(SELECT 1 FROM public.tournament_registrations r
                WHERE r.tournament_id=ANY(v_board_tournaments))
     OR EXISTS(SELECT 1 FROM public.tournament_registration_approvals a
                WHERE a.tournament_id=ANY(v_board_tournaments))
     OR EXISTS(SELECT 1 FROM public.tournament_waitlists w
                WHERE w.tournament_id=ANY(v_board_tournaments))
     OR EXISTS(SELECT 1 FROM public.tournament_tickets k
                WHERE k.club_id=p_club_id
                   OR k.source_tournament_id=ANY(v_board_tournaments)
                   OR k.source_satellite_id=ANY(v_board_tournaments))
     OR EXISTS(SELECT 1 FROM public.table_seats s WHERE s.table_id=ANY(v_board_tables))
     OR EXISTS(SELECT 1 FROM public.table_sessions s WHERE s.table_id=ANY(v_board_tables))
     OR EXISTS(SELECT 1 FROM public.engine_table_leases l WHERE l.table_id=ANY(v_board_tables))
     OR EXISTS(SELECT 1 FROM public.engine_tournament_leases l
                WHERE l.tournament_id=ANY(v_board_tournaments))
     OR EXISTS(SELECT 1 FROM public.table_waitlist w WHERE w.table_id=ANY(v_board_tables))
     OR EXISTS(SELECT 1 FROM public.table_pending_addons a WHERE a.table_id=ANY(v_board_tables))
     OR EXISTS(SELECT 1 FROM public.table_hole_cards c WHERE c.table_id=ANY(v_board_tables))
     OR EXISTS(SELECT 1 FROM public.hand_state_snapshots s WHERE s.table_id=ANY(v_board_tables))
     OR EXISTS(SELECT 1 FROM public.table_cashout_history c WHERE c.table_id=ANY(v_board_tables))
     OR EXISTS(SELECT 1 FROM public.insurance_transactions i WHERE i.table_id=ANY(v_board_tables))
     OR EXISTS(SELECT 1 FROM public.hand_history h
                WHERE h.tournament_id=ANY(v_board_tournaments))
     OR EXISTS(SELECT 1 FROM public.hand_history h
                WHERE h.table_id=ANY(v_board_tables))
     OR EXISTS(SELECT 1 FROM public.managed_game_schedules s
                WHERE s.status='executing' AND
                  ((s.game_kind='tournament' AND s.game_id=ANY(v_board_tournaments))
                    OR (s.game_kind='table' AND s.game_id=ANY(v_board_tables)))) THEN
    RAISE EXCEPTION 'WELCOME_CERTIFICATION_BOARD_FIXTURE_HAS_ACTIVITY' USING ERRCODE='55000';
  END IF;

  UPDATE public.managed_game_schedules SET status='cancelled',completed_at=now(),
         result=jsonb_build_object('ok',false,'reason','reserved_certification_retirement')
   WHERE status='scheduled' AND
     ((game_kind='tournament' AND game_id=ANY(v_board_tournaments))
       OR (game_kind='table' AND game_id=ANY(v_board_tables)));

  INSERT INTO smarter_private.ca_welcome_certification_table_delete_permits(
    transaction_id,table_id,tournament_id,club_id
  )
  SELECT pg_current_xact_id(),t.id,t.tournament_id,t.club_id
    FROM public.tables t
   WHERE t.id=ANY(v_board_tables)
   ORDER BY t.id;
  GET DIAGNOSTICS v_changed=ROW_COUNT;
  IF v_changed<>cardinality(v_board_tables) THEN
    RAISE EXCEPTION 'WELCOME_CERTIFICATION_BOARD_DELETE_PERMIT_REFUSED' USING ERRCODE='55000';
  END IF;

  DELETE FROM public.tables WHERE id=ANY(v_board_tables);
  IF EXISTS(
    SELECT 1 FROM smarter_private.ca_welcome_certification_table_delete_permits p
     WHERE p.transaction_id=pg_current_xact_id()
       AND p.table_id=ANY(v_board_tables)
  ) THEN
    RAISE EXCEPTION 'WELCOME_CERTIFICATION_BOARD_DELETE_PERMIT_NOT_CONSUMED'
      USING ERRCODE='55000';
  END IF;
  DELETE FROM public.tournaments WHERE id=ANY(v_board_tournaments);
  IF EXISTS(SELECT 1 FROM public.tournaments WHERE id=ANY(v_board_tournaments))
     OR EXISTS(SELECT 1 FROM public.tables WHERE id=ANY(v_board_tables)) THEN
    RAISE EXCEPTION 'WELCOME_CERTIFICATION_BOARD_PREPARATION_INCOMPLETE' USING ERRCODE='55000';
  END IF;
  RETURN jsonb_build_object('prepared',true,'club_id',p_club_id,
    'tournaments_removed',cardinality(v_board_tournaments),
    'tables_removed',cardinality(v_board_tables));
END
$function$;

CREATE OR REPLACE FUNCTION public.fn_ca_prepare_unused_welcome_certification_schedule_spawns(p_club_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_club public.clubs%ROWTYPE;
  v_owner_email text;
  v_cash uuid[] := '{}';
  v_schedules uuid[] := '{}';
  v_tournaments uuid[] := '{}';
  v_tables uuid[] := '{}';
  v_changed integer := 0;
BEGIN
  IF COALESCE(auth.role(), '') <> 'service_role'
     AND current_user NOT IN ('postgres', 'supabase_admin') THEN
    RAISE EXCEPTION 'service_role_only' USING ERRCODE='42501';
  END IF;

  SELECT * INTO v_club FROM public.clubs WHERE id=p_club_id;
  IF NOT FOUND OR NOT EXISTS (
    SELECT 1 FROM public.club_welcome_entitlements e WHERE e.club_id=p_club_id
  ) THEN
    RETURN jsonb_build_object('prepared',false,'reason','no_welcome_fixture');
  END IF;
  SELECT u.email INTO v_owner_email FROM auth.users u WHERE u.id=v_club.owner_id;
  IF p_club_id=ANY(ARRAY[
       'a0000000-0000-0000-0000-000000000001'::uuid,
       'a41434bb-8d0c-400a-8f0d-e8b3d65afed4'::uuid,
       '2a1132b9-5ba2-42e6-9f01-30a7fcffebe3'::uuid,
       'fade0000-0000-0000-0000-000000000001'::uuid
     ])
     OR (v_club.name NOT LIKE 'Crest Cert %' AND v_club.name NOT LIKE 'Preset Crest Cert %')
     OR NOT (
       COALESCE(v_owner_email,'') LIKE 'club-create-cert-%@smarter-poker.invalid'
       OR COALESCE(v_owner_email,'') LIKE 'ca-customization-cert-postdeploy-%@example.invalid'
     )
     OR COALESCE(v_club.is_union,false)
     OR v_club.union_id IS NOT NULL
     OR EXISTS(SELECT 1 FROM public.union_clubs u WHERE u.club_id=p_club_id) THEN
    RAISE EXCEPTION 'WELCOME_CERTIFICATION_FIXTURE_IDENTITY_REFUSED' USING ERRCODE='42501';
  END IF;

  PERFORM 1 FROM public.club_welcome_package_items
   WHERE club_id=p_club_id ORDER BY slot_key FOR UPDATE;
  SELECT COALESCE(array_agg(i.entity_id ORDER BY i.entity_id),'{}')
    INTO v_schedules
    FROM public.club_welcome_package_items i
   WHERE i.club_id=p_club_id
     AND i.entity_kind='tournament_schedule'
     AND i.retired_at IS NULL;
  IF cardinality(v_schedules)<>1
     OR (SELECT count(*) FROM public.tournament_schedules s
          WHERE s.club_id=p_club_id AND s.id=ANY(v_schedules))<>1
     OR EXISTS(SELECT 1 FROM public.tournament_schedules s
                WHERE s.club_id=p_club_id AND NOT(s.id=ANY(v_schedules))) THEN
    RAISE EXCEPTION 'WELCOME_CERTIFICATION_SCHEDULE_LINEAGE_REFUSED' USING ERRCODE='55000';
  END IF;

  PERFORM 1 FROM public.tournament_schedules
   WHERE id=ANY(v_schedules) ORDER BY id FOR UPDATE;
  PERFORM 1 FROM public.tournament_schedule_spawns
   WHERE schedule_id=ANY(v_schedules) ORDER BY id FOR UPDATE;
  PERFORM set_config('app.game_management_retention','on',true);
  UPDATE public.tournament_schedules SET active=false,updated_at=now()
   WHERE id=ANY(v_schedules);

  SELECT COALESCE(array_agg(i.entity_id ORDER BY i.entity_id),'{}')
    INTO v_cash
    FROM public.club_welcome_package_items i
   WHERE i.club_id=p_club_id
     AND i.entity_kind='cash_game'
     AND i.retired_at IS NULL;
  IF cardinality(v_cash)<>9 THEN
    RAISE EXCEPTION 'WELCOME_CERTIFICATION_CASH_LINEAGE_REFUSED' USING ERRCODE='55000';
  END IF;
  PERFORM 1 FROM public.cash_games WHERE id=ANY(v_cash) ORDER BY id FOR UPDATE;

  SELECT COALESCE(array_agg(q.id ORDER BY q.id),'{}') INTO v_tournaments
    FROM (
      SELECT t.id FROM public.tournaments t WHERE t.schedule_id=ANY(v_schedules)
      UNION
      SELECT s.tournament_id FROM public.tournament_schedule_spawns s
       WHERE s.schedule_id=ANY(v_schedules) AND s.tournament_id IS NOT NULL
    ) q;
  -- @lifecycle-exclusive-lock: certification fixture retirement; locks only this fixture club's own board tournaments, which it deletes in the same transaction
  PERFORM 1 FROM public.tournaments WHERE id=ANY(v_tournaments) ORDER BY id FOR UPDATE;
  IF EXISTS(SELECT 1 FROM public.tournaments t
             WHERE t.club_id=p_club_id AND NOT(t.id=ANY(v_tournaments)))
     OR EXISTS(SELECT 1 FROM public.tournaments t
                WHERE t.id=ANY(v_tournaments)
                  AND (t.club_id IS DISTINCT FROM p_club_id
                    OR t.union_id IS NOT NULL
                    OR NOT(t.schedule_id=ANY(v_schedules)) AND NOT EXISTS(
                      SELECT 1 FROM public.tournament_schedule_spawns s
                       WHERE s.schedule_id=ANY(v_schedules) AND s.tournament_id=t.id
                    )))
     OR EXISTS(SELECT 1 FROM public.tournament_schedule_spawns s
                WHERE s.schedule_id=ANY(v_schedules)
                  AND ((s.tournament_id IS NULL
                        AND s.created_at > transaction_timestamp() - interval '5 minutes')
                    OR (s.tournament_id IS NOT NULL
                        AND NOT(s.tournament_id=ANY(v_tournaments))))) THEN
    RAISE EXCEPTION 'WELCOME_CERTIFICATION_TOURNAMENT_LINEAGE_REFUSED' USING ERRCODE='55000';
  END IF;

  SELECT COALESCE(array_agg(t.id ORDER BY t.id),'{}') INTO v_tables
    FROM public.tables t WHERE t.tournament_id=ANY(v_tournaments);
  PERFORM 1 FROM public.tables WHERE id=ANY(v_tables) ORDER BY id FOR UPDATE;
  IF EXISTS(SELECT 1 FROM public.tables t
             WHERE t.club_id=p_club_id AND t.tournament_id IS NOT NULL
               AND NOT(t.id=ANY(v_tables)))
     OR EXISTS(SELECT 1 FROM public.tables t
                WHERE t.id=ANY(v_tables)
                  AND (t.club_id IS DISTINCT FROM p_club_id
                    OR t.union_id IS NOT NULL OR t.cluster_id IS NOT NULL
                    OR t.game_type IS DISTINCT FROM 'tournament')) THEN
    RAISE EXCEPTION 'WELCOME_CERTIFICATION_TOURNAMENT_TABLE_LINEAGE_REFUSED' USING ERRCODE='55000';
  END IF;

  IF EXISTS(SELECT 1 FROM public.tournaments t WHERE t.id=ANY(v_tournaments)
             AND (t.started_at IS NOT NULL
               OR upper(COALESCE(t.status::text,'')) IN('RUNNING','BREAK','COMPLETING','COMPLETED')))
     OR EXISTS(SELECT 1 FROM public.tournament_players p WHERE p.tournament_id=ANY(v_tournaments))
     OR EXISTS(SELECT 1 FROM public.tournament_escrow e WHERE e.tournament_id=ANY(v_tournaments))
     OR EXISTS(SELECT 1 FROM public.tournament_payouts p WHERE p.tournament_id=ANY(v_tournaments))
     OR EXISTS(SELECT 1 FROM public.tournament_obligations o WHERE o.tournament_id=ANY(v_tournaments))
     OR EXISTS(SELECT 1 FROM public.tournament_registrations r
                WHERE r.tournament_id=ANY(v_tournaments))
     OR EXISTS(SELECT 1 FROM public.tournament_registration_approvals a
                WHERE a.tournament_id=ANY(v_tournaments))
     OR EXISTS(SELECT 1 FROM public.tournament_waitlists w WHERE w.tournament_id=ANY(v_tournaments))
     OR EXISTS(SELECT 1 FROM public.tournament_tickets k
                WHERE k.club_id=p_club_id
                   OR k.source_tournament_id=ANY(v_tournaments)
                   OR k.source_satellite_id=ANY(v_tournaments))
     OR EXISTS(SELECT 1 FROM public.tables t WHERE t.id=ANY(v_tables)
                AND COALESCE(t.current_players,0)<>0)
     OR EXISTS(SELECT 1 FROM public.table_seats s WHERE s.table_id=ANY(v_tables))
     OR EXISTS(SELECT 1 FROM public.table_sessions s WHERE s.table_id=ANY(v_tables))
     OR EXISTS(SELECT 1 FROM public.engine_table_leases l WHERE l.table_id=ANY(v_tables))
     OR EXISTS(SELECT 1 FROM public.engine_tournament_leases l
                WHERE l.tournament_id=ANY(v_tournaments))
     OR EXISTS(SELECT 1 FROM public.table_waitlist w WHERE w.table_id=ANY(v_tables))
     OR EXISTS(SELECT 1 FROM public.table_pending_addons a WHERE a.table_id=ANY(v_tables))
     OR EXISTS(SELECT 1 FROM public.table_hole_cards c WHERE c.table_id=ANY(v_tables))
     OR EXISTS(SELECT 1 FROM public.hand_state_snapshots s WHERE s.table_id=ANY(v_tables))
     OR EXISTS(SELECT 1 FROM public.table_cashout_history c WHERE c.table_id=ANY(v_tables))
     OR EXISTS(SELECT 1 FROM public.insurance_transactions i WHERE i.table_id=ANY(v_tables))
     OR EXISTS(SELECT 1 FROM public.hand_history h
                WHERE h.tournament_id=ANY(v_tournaments))
     OR EXISTS(SELECT 1 FROM public.hand_history h
                WHERE h.table_id=ANY(v_tables))
     OR EXISTS(SELECT 1 FROM public.managed_game_schedules s
                WHERE s.status='executing' AND
                  ((s.game_kind='tournament' AND s.game_id=ANY(v_tournaments))
                    OR (s.game_kind='table' AND s.game_id=ANY(v_tables)))) THEN
    RAISE EXCEPTION 'WELCOME_CERTIFICATION_SCHEDULE_FIXTURE_HAS_ACTIVITY' USING ERRCODE='55000';
  END IF;

  UPDATE public.managed_game_schedules SET status='cancelled',completed_at=now(),
         result=jsonb_build_object('ok',false,'reason','reserved_certification_retirement')
   WHERE status='scheduled' AND
     ((game_kind='tournament' AND game_id=ANY(v_tournaments))
       OR (game_kind='table' AND game_id=ANY(v_tables)));

  INSERT INTO smarter_private.ca_welcome_certification_table_delete_permits(
    transaction_id,table_id,tournament_id,club_id
  )
  SELECT pg_current_xact_id(),t.id,t.tournament_id,t.club_id
    FROM public.tables t
   WHERE t.id=ANY(v_tables)
   ORDER BY t.id;
  GET DIAGNOSTICS v_changed=ROW_COUNT;
  IF v_changed<>cardinality(v_tables) THEN
    RAISE EXCEPTION 'WELCOME_CERTIFICATION_SCHEDULE_DELETE_PERMIT_REFUSED' USING ERRCODE='55000';
  END IF;

  DELETE FROM public.tournament_schedule_spawns WHERE schedule_id=ANY(v_schedules);
  DELETE FROM public.tables WHERE id=ANY(v_tables);
  IF EXISTS(
    SELECT 1 FROM smarter_private.ca_welcome_certification_table_delete_permits p
     WHERE p.transaction_id=pg_current_xact_id()
       AND p.table_id=ANY(v_tables)
  ) THEN
    RAISE EXCEPTION 'WELCOME_CERTIFICATION_SCHEDULE_DELETE_PERMIT_NOT_CONSUMED'
      USING ERRCODE='55000';
  END IF;
  DELETE FROM public.tournaments WHERE id=ANY(v_tournaments);

  IF EXISTS(SELECT 1 FROM public.tournaments t
             WHERE t.club_id=p_club_id)
     OR EXISTS(SELECT 1 FROM public.tournaments t
             WHERE t.schedule_id=ANY(v_schedules))
     OR EXISTS(SELECT 1 FROM public.tournament_schedule_spawns s
                WHERE s.schedule_id=ANY(v_schedules))
     OR EXISTS(SELECT 1 FROM public.tables t WHERE t.tournament_id=ANY(v_tournaments)) THEN
    RAISE EXCEPTION 'WELCOME_CERTIFICATION_SCHEDULE_PREPARATION_INCOMPLETE' USING ERRCODE='55000';
  END IF;
  RETURN jsonb_build_object('prepared',true,'club_id',p_club_id,
    'tournaments_removed',cardinality(v_tournaments),
    'tables_removed',cardinality(v_tables));
END
$function$;

CREATE OR REPLACE FUNCTION public.fn_ca_prepare_unused_welcome_certification_fixture(p_club_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_club public.clubs%ROWTYPE;
  v_owner_email text;
  v_cash uuid[] := '{}';
  v_initial_tables uuid[] := '{}';
  v_tables uuid[] := '{}';
  v_schedules uuid[] := '{}';
  v_item_count integer := 0;
  v_bbj_seed numeric := 0;
  v_spin_seed numeric := 0;
  v_child_retired numeric := 0;
  v_bbj_count integer := 0;
  v_spin_count integer := 0;
  v_changed integer := 0;
BEGIN
  IF COALESCE(auth.role(), '') <> 'service_role'
     AND current_user NOT IN ('postgres', 'supabase_admin') THEN
    RAISE EXCEPTION 'service_role_only' USING ERRCODE='42501';
  END IF;

  -- Read identity first, but do not take the club lock before the cluster
  -- parents.  The cash controller locks a cash game and then needs the club FK
  -- key-share when it opens a table; reversing that order caused the production
  -- certificate deadlock this migration repairs.
  SELECT * INTO v_club FROM public.clubs WHERE id=p_club_id;
  IF NOT FOUND OR NOT EXISTS (
    SELECT 1 FROM public.club_welcome_entitlements e WHERE e.club_id=p_club_id
  ) THEN
    RETURN jsonb_build_object('prepared',false,'reason','no_welcome_fixture');
  END IF;

  SELECT u.email INTO v_owner_email FROM auth.users u WHERE u.id=v_club.owner_id;
  IF p_club_id=ANY(ARRAY[
       'a0000000-0000-0000-0000-000000000001'::uuid,
       'a41434bb-8d0c-400a-8f0d-e8b3d65afed4'::uuid,
       '2a1132b9-5ba2-42e6-9f01-30a7fcffebe3'::uuid,
       'fade0000-0000-0000-0000-000000000001'::uuid
     ])
     OR (v_club.name NOT LIKE 'Crest Cert %' AND v_club.name NOT LIKE 'Preset Crest Cert %')
     OR NOT (
       COALESCE(v_owner_email,'') LIKE 'club-create-cert-%@smarter-poker.invalid'
       OR COALESCE(v_owner_email,'') LIKE 'ca-customization-cert-postdeploy-%@example.invalid'
     )
     OR COALESCE(v_club.is_union,false)
     OR v_club.union_id IS NOT NULL
     OR EXISTS(SELECT 1 FROM public.union_clubs u WHERE u.club_id=p_club_id) THEN
    RAISE EXCEPTION 'WELCOME_CERTIFICATION_FIXTURE_IDENTITY_REFUSED' USING ERRCODE='42501';
  END IF;

  PERFORM 1
    FROM public.club_welcome_package_items
   WHERE club_id=p_club_id
   ORDER BY slot_key
   FOR UPDATE;

  SELECT count(*),
         COALESCE(array_agg(entity_id ORDER BY entity_id) FILTER(WHERE entity_kind='cash_game'),'{}'),
         COALESCE(array_agg(initial_table_id ORDER BY initial_table_id) FILTER(WHERE entity_kind='cash_game'),'{}'),
         COALESCE(array_agg(entity_id ORDER BY entity_id) FILTER(WHERE entity_kind='tournament_schedule'),'{}')
    INTO v_item_count,v_cash,v_initial_tables,v_schedules
    FROM public.club_welcome_package_items
   WHERE club_id=p_club_id AND retired_at IS NULL;

  IF v_item_count<>10 OR cardinality(v_cash)<>9 OR cardinality(v_initial_tables)<>9
     OR cardinality(v_schedules)<>1
     OR NOT EXISTS(SELECT 1 FROM public.club_welcome_package_receipts r
                   WHERE r.club_id=p_club_id AND r.package_version='welcome-v1')
     OR (SELECT count(*) FROM public.club_welcome_package_funding f
         WHERE f.club_id=p_club_id AND f.destination IN('bbj_main','spin_reserve'))<>2
     OR EXISTS(SELECT 1 FROM public.club_welcome_reset_receipts r WHERE r.club_id=p_club_id)
     OR EXISTS(SELECT 1 FROM public.club_welcome_package_items i
               WHERE i.club_id=p_club_id AND i.retired_at IS NOT NULL) THEN
    RAISE EXCEPTION 'WELCOME_CERTIFICATION_PACKAGE_SHAPE_REFUSED' USING ERRCODE='55000';
  END IF;

  -- Match the reset/fence order: package item -> schedule -> cash game ->
  -- table -> club.  Quiescing under the parent locks prevents new derived rows
  -- from appearing after the complete graph is enumerated.
  PERFORM 1 FROM public.tournament_schedules
   WHERE id=ANY(v_schedules)
   ORDER BY id
   FOR UPDATE;
  PERFORM 1 FROM public.cash_games
   WHERE id=ANY(v_cash)
   ORDER BY id
   FOR UPDATE;
  IF (SELECT count(*) FROM public.cash_games WHERE id=ANY(v_cash))<>9
     OR (SELECT count(*) FROM public.tournament_schedules WHERE id=ANY(v_schedules))<>1 THEN
    RAISE EXCEPTION 'WELCOME_CERTIFICATION_PHYSICAL_GRAPH_REFUSED' USING ERRCODE='55000';
  END IF;
  PERFORM set_config('app.game_management_retention','on',true);
  UPDATE public.tournament_schedules SET active=false,updated_at=now()
   WHERE id=ANY(v_schedules);
  UPDATE public.cash_games SET enabled=false,state='dormant',updated_at=now()
   WHERE id=ANY(v_cash);

  SELECT * INTO v_club FROM public.clubs WHERE id=p_club_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('prepared',false,'reason','already_gone');
  END IF;
  SELECT u.email INTO v_owner_email FROM auth.users u WHERE u.id=v_club.owner_id;
  IF p_club_id=ANY(ARRAY[
       'a0000000-0000-0000-0000-000000000001'::uuid,
       'a41434bb-8d0c-400a-8f0d-e8b3d65afed4'::uuid,
       '2a1132b9-5ba2-42e6-9f01-30a7fcffebe3'::uuid,
       'fade0000-0000-0000-0000-000000000001'::uuid
     ])
     OR (v_club.name NOT LIKE 'Crest Cert %' AND v_club.name NOT LIKE 'Preset Crest Cert %')
     OR NOT (
       COALESCE(v_owner_email,'') LIKE 'club-create-cert-%@smarter-poker.invalid'
       OR COALESCE(v_owner_email,'') LIKE 'ca-customization-cert-postdeploy-%@example.invalid'
     )
     OR COALESCE(v_club.is_union,false)
     OR v_club.union_id IS NOT NULL
     OR EXISTS(SELECT 1 FROM public.union_clubs u WHERE u.club_id=p_club_id) THEN
    RAISE EXCEPTION 'WELCOME_CERTIFICATION_FIXTURE_IDENTITY_REFUSED' USING ERRCODE='42501';
  END IF;
  IF (SELECT count(*) FROM public.club_members m WHERE m.club_id=p_club_id) <> 1
     OR EXISTS (
       SELECT 1 FROM public.club_members m
       WHERE m.club_id=p_club_id
         AND (m.user_id IS DISTINCT FROM v_club.owner_id
           OR COALESCE(m.chip_balance,0)<>0 OR COALESCE(m.promo_balance,0)<>0)
     )
     OR EXISTS(SELECT 1 FROM public.agents a WHERE a.club_id=p_club_id) THEN
    RAISE EXCEPTION 'WELCOME_CERTIFICATION_FIXTURE_MEMBER_OR_AGENT_REFUSED' USING ERRCODE='55000';
  END IF;

  SELECT COALESCE(array_agg(t.id ORDER BY t.id),'{}')
    INTO v_tables
    FROM public.tables t
   WHERE t.club_id=p_club_id AND t.cluster_id=ANY(v_cash);

  IF NOT (v_initial_tables <@ v_tables)
     OR EXISTS(SELECT 1 FROM public.cash_games g WHERE g.club_id=p_club_id AND NOT(g.id=ANY(v_cash)))
     OR EXISTS(SELECT 1 FROM public.tournament_schedules s
               WHERE s.club_id=p_club_id AND NOT(s.id=ANY(v_schedules)))
     OR EXISTS(SELECT 1 FROM public.tables t
               WHERE t.club_id=p_club_id
                 AND (t.cluster_id IS NULL OR NOT(t.cluster_id=ANY(v_cash))))
     OR EXISTS(SELECT 1 FROM public.tables t
               WHERE t.cluster_id=ANY(v_cash)
                 AND (t.club_id IS DISTINCT FROM p_club_id
                   OR t.union_id IS NOT NULL OR t.tournament_id IS NOT NULL
                   OR t.game_type IS DISTINCT FROM 'cash'
                   OR (NOT(t.id=ANY(v_initial_tables)) AND (
                     (t.created_by IS NOT NULL AND t.created_by IS DISTINCT FROM v_club.owner_id)
                     OR t.role IS NULL OR t.role NOT IN('main','feeder')
                     OR t.lifecycle IS NULL
                     OR t.lifecycle NOT IN('opening','live','breaking','closed')
                     OR (t.role='main' AND (t.main_index IS NULL OR t.main_index<1))
                     OR (t.role='feeder' AND t.main_index IS NOT NULL)
                   )))) THEN
    RAISE EXCEPTION 'WELCOME_CERTIFICATION_HAS_NONPACKAGE_GAMES' USING ERRCODE='55000';
  END IF;

  PERFORM 1 FROM public.tables
   WHERE id=ANY(v_tables)
   ORDER BY id
   FOR UPDATE;

  IF EXISTS(SELECT 1 FROM public.tables t WHERE t.id=ANY(v_tables)
            AND (COALESCE(t.current_players,0)<>0))
     OR EXISTS(SELECT 1 FROM public.table_seats s WHERE s.table_id=ANY(v_tables))
     OR EXISTS(SELECT 1 FROM public.table_sessions s WHERE s.table_id=ANY(v_tables))
     OR EXISTS(SELECT 1 FROM public.engine_table_leases l WHERE l.table_id=ANY(v_tables))
     OR EXISTS(SELECT 1 FROM public.table_waitlist w WHERE w.table_id=ANY(v_tables))
     OR EXISTS(SELECT 1 FROM public.cash_game_waitlist w WHERE w.game_id=ANY(v_cash))
     OR EXISTS(SELECT 1 FROM public.cash_seat_moves m WHERE m.game_id=ANY(v_cash))
     OR EXISTS(SELECT 1 FROM public.cash_seat_change_requests r WHERE r.game_id=ANY(v_cash))
     OR EXISTS(SELECT 1 FROM public.cash_game_roster r WHERE r.game_id=ANY(v_cash))
     OR EXISTS(SELECT 1 FROM public.table_pending_addons a WHERE a.table_id=ANY(v_tables))
     OR EXISTS(SELECT 1 FROM public.hand_history h WHERE h.table_id=ANY(v_tables))
     OR EXISTS(SELECT 1 FROM public.tournaments t WHERE t.club_id=p_club_id)
     OR EXISTS(SELECT 1 FROM public.tournaments t WHERE t.schedule_id=ANY(v_schedules))
     OR EXISTS(SELECT 1 FROM public.tournament_schedule_spawns s WHERE s.schedule_id=ANY(v_schedules))
     OR EXISTS(SELECT 1 FROM public.managed_game_schedules s
               WHERE s.game_kind='table' AND s.game_id=ANY(v_tables))
     OR EXISTS(SELECT 1 FROM public.cash_cluster_events e
               WHERE e.game_id=ANY(v_cash) AND e.table_id IS NOT NULL
                 AND NOT(e.table_id=ANY(v_tables))) THEN
    RAISE EXCEPTION 'WELCOME_CERTIFICATION_FIXTURE_HAS_ACTIVITY' USING ERRCODE='55000';
  END IF;

  SELECT COALESCE(sum(f.amount) FILTER(WHERE f.destination='bbj_main'),0),
         COALESCE(sum(f.amount) FILTER(WHERE f.destination='spin_reserve'),0)
    INTO v_bbj_seed,v_spin_seed
    FROM public.club_welcome_package_funding f WHERE f.club_id=p_club_id;
  PERFORM 1 FROM public.bbj_pools b WHERE b.club_id=p_club_id ORDER BY b.id FOR UPDATE;
  PERFORM 1 FROM public.spin_bonus_pools s WHERE s.club_id=p_club_id ORDER BY s.club_id FOR UPDATE;
  SELECT count(*) INTO v_bbj_count FROM public.bbj_pools b
   WHERE b.club_id=p_club_id AND COALESCE(b.main_balance,0)=v_bbj_seed
     AND COALESCE(b.backup_balance,0)=0 AND COALESCE(b.promo_balance,0)=0
     AND COALESCE(b.pool_amount,0)=0
     AND COALESCE(b.hands_contributed,0)=0 AND COALESCE(b.total_contributed,0)=0
     AND COALESCE(b.total_paid_out,0)=0 AND COALESCE(b.hit_count,0)=0
     AND NOT EXISTS(SELECT 1 FROM public.bbj_contributions c WHERE c.pool_id=b.id)
     AND NOT EXISTS(SELECT 1 FROM public.bbj_payouts p WHERE p.pool_id=b.id);
  SELECT count(*) INTO v_spin_count FROM public.spin_bonus_pools s
   WHERE s.club_id=p_club_id AND COALESCE(s.balance,0)=v_spin_seed
     AND COALESCE(s.seeded_amount,0)=v_spin_seed
     AND s.seed_source_wallet='chip_treasury' AND s.owner_kind='club'
     AND COALESCE(s.offered_max_stake,0)=1 AND COALESCE(s.highest_stake,0)=1
     AND COALESCE(s.total_deposited,0)=0 AND COALESCE(s.total_drawn,0)=0
     AND COALESCE(s.spin_count,0)=0 AND COALESCE(s.bonus_count,0)=0
     AND COALESCE(s.surplus_returned,0)=0
     AND (SELECT count(*) FROM public.spin_reserve_ledger l
           WHERE l.club_id=p_club_id)=2
     AND (SELECT count(*) FROM public.spin_reserve_ledger l
           WHERE l.club_id=p_club_id AND l.kind='seed'
             AND l.amount=v_spin_seed AND l.balance_after=v_spin_seed)=1
     AND (SELECT count(*) FROM public.spin_reserve_ledger l
           WHERE l.club_id=p_club_id AND l.kind='activation'
             AND l.amount=0 AND l.balance_after=v_spin_seed)=1;
  IF v_bbj_seed<=0 OR v_spin_seed<=0 OR v_bbj_count<>1 OR v_spin_count<>1 THEN
    RAISE EXCEPTION 'WELCOME_CERTIFICATION_SEED_CUSTODY_REFUSED' USING ERRCODE='55000';
  END IF;

  -- Burn the two seeded child stores before their parent club can cascade them
  -- away.  Each balance delta is auto-journaled to chip_retirement; the old
  -- retirement door then burns the remaining club stores.
  PERFORM public.fn_ca_declare_ledger('burn','chip_retirement',NULL,NULL,
    'cert-retire-bbj:'||p_club_id::text,NULL);
  UPDATE public.bbj_pools SET main_balance=0,updated_at=now()
   WHERE club_id=p_club_id AND main_balance=v_bbj_seed;
  GET DIAGNOSTICS v_changed=ROW_COUNT;
  IF v_changed<>1 THEN
    RAISE EXCEPTION 'WELCOME_CERTIFICATION_BBJ_RETIREMENT_REFUSED' USING ERRCODE='55000';
  END IF;
  PERFORM public.fn_ca_declare_ledger('burn','chip_retirement',NULL,NULL,
    'cert-retire-spin:'||p_club_id::text,NULL);
  UPDATE public.spin_bonus_pools SET balance=0
   WHERE club_id=p_club_id AND balance=v_spin_seed;
  GET DIAGNOSTICS v_changed=ROW_COUNT;
  IF v_changed<>1 THEN
    RAISE EXCEPTION 'WELCOME_CERTIFICATION_SPIN_RETIREMENT_REFUSED' USING ERRCODE='55000';
  END IF;
  INSERT INTO public.spin_reserve_ledger(club_id,kind,amount,balance_after,note)
  VALUES(p_club_id,'adjustment',-v_spin_seed,0,
    'Reserved Create Club certification seed retired to chip_retirement');
  v_child_retired:=round(v_bbj_seed+v_spin_seed,2);

  PERFORM set_config('app.managed_game_lifecycle','on',true);
  DELETE FROM public.cash_cluster_events WHERE game_id=ANY(v_cash);
  DELETE FROM public.tables WHERE id=ANY(v_tables);
  DELETE FROM public.cash_games WHERE id=ANY(v_cash);
  DELETE FROM public.tournament_schedules WHERE id=ANY(v_schedules);
  DELETE FROM public.club_welcome_package_funding WHERE club_id=p_club_id;
  DELETE FROM public.club_welcome_package_items WHERE club_id=p_club_id;
  DELETE FROM public.club_welcome_reset_receipts WHERE club_id=p_club_id;
  DELETE FROM public.club_welcome_package_receipts WHERE club_id=p_club_id;
  DELETE FROM public.club_welcome_entitlements WHERE club_id=p_club_id;
  DELETE FROM public.club_owner_creation_history
   WHERE owner_id=v_club.owner_id AND first_club_id=p_club_id
     AND welcome_eligible AND provenance='prospective';

  IF EXISTS(SELECT 1 FROM public.tables t WHERE t.club_id=p_club_id)
     OR EXISTS(SELECT 1 FROM public.cash_games g WHERE g.club_id=p_club_id)
     OR EXISTS(SELECT 1 FROM public.tournament_schedules s WHERE s.club_id=p_club_id)
     OR EXISTS(SELECT 1 FROM public.club_welcome_entitlements e WHERE e.club_id=p_club_id) THEN
    RAISE EXCEPTION 'WELCOME_CERTIFICATION_PREPARATION_INCOMPLETE' USING ERRCODE='55000';
  END IF;
  RETURN jsonb_build_object('prepared',true,'club_id',p_club_id,
    'cash_games_removed',cardinality(v_cash),'tables_removed',cardinality(v_tables),
    'initial_tables_removed',cardinality(v_initial_tables),
    'schedules_removed',cardinality(v_schedules),
    'child_chips_retired',v_child_retired);
END $function$;

CREATE OR REPLACE FUNCTION public.fn_ca_prepare_post_reset_welcome_certification_fixture(p_club_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_club public.clubs%ROWTYPE;
  v_owner_email text;
  v_operation uuid;
  v_result jsonb;
  v_cash uuid[] := '{}';
  v_schedules uuid[] := '{}';
  v_tournaments uuid[] := '{}';
  v_schedule_tournaments uuid[] := '{}';
  v_board_tournaments uuid[] := '{}';
  v_tables uuid[] := '{}';
  v_initial_tables uuid[] := '{}';
  v_receipt_cash uuid[] := '{}';
  v_receipt_schedules uuid[] := '{}';
  v_receipt_tournaments uuid[] := '{}';
  v_receipt_tables uuid[] := '{}';
  v_changed integer := 0;
  v_origin_count integer := 0;
  v_expected_count integer := 0;
  v_lease_count integer := 0;
  v_cutoff timestamptz := clock_timestamp()-interval '10 minutes';
  v_fk record;
  v_fk_has_rows boolean;
BEGIN
  IF COALESCE(auth.role(),'') <> 'service_role'
     AND session_user NOT IN ('postgres','supabase_admin') THEN
    RAISE EXCEPTION 'service_role_only' USING ERRCODE='42501';
  END IF;

  PERFORM smarter_private.certification_club_admission(p_club_id);
  SELECT * INTO v_club FROM public.clubs WHERE id=p_club_id FOR UPDATE;
  IF NOT FOUND OR NOT EXISTS(
    SELECT 1 FROM public.club_welcome_entitlements e WHERE e.club_id=p_club_id
  ) THEN
    RETURN jsonb_build_object('prepared',false,'reason','no_welcome_fixture');
  END IF;
  SELECT u.email INTO v_owner_email FROM auth.users u
   WHERE u.id=v_club.owner_id FOR KEY SHARE;
  IF p_club_id=ANY(ARRAY[
       'a0000000-0000-0000-0000-000000000001'::uuid,
       'a41434bb-8d0c-400a-8f0d-e8b3d65afed4'::uuid,
       '2a1132b9-5ba2-42e6-9f01-30a7fcffebe3'::uuid,
       'fade0000-0000-0000-0000-000000000001'::uuid])
     OR (v_club.name NOT LIKE 'Crest Cert %' AND v_club.name NOT LIKE 'Preset Crest Cert %')
     OR NOT (COALESCE(v_owner_email,'') LIKE 'club-create-cert-%@smarter-poker.invalid'
          OR COALESCE(v_owner_email,'') LIKE 'ca-customization-cert-postdeploy-%@example.invalid')
     OR COALESCE(v_club.is_union,false) OR v_club.union_id IS NOT NULL
     OR EXISTS(SELECT 1 FROM public.union_clubs u WHERE u.club_id=p_club_id) THEN
    RAISE EXCEPTION 'WELCOME_CERTIFICATION_FIXTURE_IDENTITY_REFUSED' USING ERRCODE='42501';
  END IF;

  PERFORM 1 FROM public.club_welcome_package_items
   WHERE club_id=p_club_id ORDER BY slot_key FOR UPDATE;
  SELECT (array_agg(reset_operation_id ORDER BY reset_operation_id))[1],
         COALESCE(array_agg(entity_id ORDER BY entity_id)
           FILTER(WHERE entity_kind='cash_game'),'{}'),
         COALESCE(array_agg(initial_table_id ORDER BY initial_table_id)
           FILTER(WHERE entity_kind='cash_game'),'{}'),
         COALESCE(array_agg(entity_id ORDER BY entity_id)
           FILTER(WHERE entity_kind='tournament_schedule'),'{}')
    INTO v_operation,v_cash,v_initial_tables,v_schedules
    FROM public.club_welcome_package_items i WHERE i.club_id=p_club_id;
  IF (SELECT count(*) FROM public.club_welcome_package_items i WHERE i.club_id=p_club_id)<>10
     OR cardinality(v_cash)<>9 OR cardinality(v_initial_tables)<>9
     OR cardinality(v_schedules)<>1 OR v_operation IS NULL
     OR EXISTS(SELECT 1 FROM public.club_welcome_package_items i
                WHERE i.club_id=p_club_id
                  AND (i.retired_at IS NULL OR i.reset_operation_id IS DISTINCT FROM v_operation))
     OR (SELECT count(*) FROM public.club_welcome_package_receipts r
          WHERE r.club_id=p_club_id AND r.package_version='welcome-v1'
            AND r.actor_id=v_club.owner_id)<>1
     OR (SELECT count(*) FROM public.club_welcome_entitlements e
          WHERE e.club_id=p_club_id AND e.owner_id=v_club.owner_id
            AND e.package_version='welcome-v1')<>1
     OR (SELECT count(*) FROM public.club_owner_creation_history h
          WHERE h.owner_id=v_club.owner_id AND h.first_club_id=p_club_id
            AND h.welcome_eligible AND h.provenance='prospective')<>1
     OR (SELECT count(*) FROM public.club_welcome_package_funding f
          WHERE f.club_id=p_club_id AND
            ((f.destination='bbj_main' AND f.amount=100)
              OR (f.destination='spin_reserve' AND f.amount=200)))<>2 THEN
    RAISE EXCEPTION 'POST_RESET_CERTIFICATION_PACKAGE_LINEAGE_REFUSED' USING ERRCODE='55000';
  END IF;

  SELECT r.result INTO v_result FROM public.club_welcome_reset_receipts r
   WHERE r.club_id=p_club_id AND r.operation_id=v_operation
     AND r.actor_id=v_club.owner_id FOR UPDATE;
  IF NOT FOUND
     OR (SELECT count(*) FROM public.club_welcome_reset_receipts r WHERE r.club_id=p_club_id)<>1
     OR COALESCE((v_result->>'ok')::boolean,false) IS NOT TRUE
     OR COALESCE((v_result->>'opening_grant_unwound')::boolean,true) IS NOT FALSE
     OR COALESCE((v_result#>>'{returned_to_treasury,bbj}')::numeric,-1)<>100
     OR COALESCE((v_result#>>'{returned_to_treasury,spin}')::numeric,-1)<>200
     OR COALESCE((v_result->>'owner_acceptance_receipts_preserved')::boolean,false) IS NOT TRUE
     OR (v_result->>'operation_id')::uuid IS DISTINCT FROM v_operation
     OR v_result->>'package_version' IS DISTINCT FROM 'welcome-v1' THEN
    RAISE EXCEPTION 'POST_RESET_CERTIFICATION_RECEIPT_REFUSED' USING ERRCODE='55000';
  END IF;
  SELECT COALESCE(array_agg(e.value::uuid ORDER BY e.value::uuid),'{}') INTO v_receipt_cash
    FROM jsonb_array_elements_text(
      COALESCE(v_result#>'{removed,cash_game_ids}','[]'::jsonb)
    ) AS e(value);
  SELECT COALESCE(array_agg(e.value::uuid ORDER BY e.value::uuid),'{}') INTO v_receipt_schedules
    FROM jsonb_array_elements_text(
      COALESCE(v_result#>'{removed,schedule_ids}','[]'::jsonb)
    ) AS e(value);
  SELECT COALESCE(array_agg(e.value::uuid ORDER BY e.value::uuid),'{}') INTO v_receipt_tournaments
    FROM jsonb_array_elements_text(
      COALESCE(v_result#>'{removed,tournament_ids}','[]'::jsonb)
    ) AS e(value);
  SELECT COALESCE(array_agg(e.value::uuid ORDER BY e.value::uuid),'{}') INTO v_receipt_tables
    FROM jsonb_array_elements_text(
      COALESCE(v_result#>'{removed,table_ids}','[]'::jsonb)
    ) AS e(value);
  IF v_receipt_cash IS DISTINCT FROM v_cash
     OR v_receipt_schedules IS DISTINCT FROM v_schedules THEN
    RAISE EXCEPTION 'POST_RESET_CERTIFICATION_RECEIPT_GRAPH_REFUSED' USING ERRCODE='55000';
  END IF;

  PERFORM 1 FROM public.cash_games WHERE id=ANY(v_cash) ORDER BY id FOR UPDATE;
  PERFORM 1 FROM public.tournament_schedules WHERE id=ANY(v_schedules) ORDER BY id FOR UPDATE;
  SELECT * INTO v_club FROM public.clubs WHERE id=p_club_id FOR UPDATE;
  IF v_club.chip_treasury IS DISTINCT FROM 100000::numeric
     OR COALESCE(v_club.chip_pool,0)<>0 OR COALESCE(v_club.promo_balance,0)<>0
     OR COALESCE(v_club.insurance_balance,0)<>0
     OR COALESCE(v_club.spins_enabled,false) OR COALESCE(v_club.bbj_enabled,false)
     OR COALESCE(v_club.bbj_rake_enabled,false)
     OR (SELECT count(*) FROM public.club_members m WHERE m.club_id=p_club_id)<>1
     OR EXISTS(SELECT 1 FROM public.club_members m WHERE m.club_id=p_club_id
                AND (m.user_id IS DISTINCT FROM v_club.owner_id
                  OR COALESCE(m.chip_balance,0)<>0 OR COALESCE(m.promo_balance,0)<>0))
     OR EXISTS(SELECT 1 FROM public.agents a WHERE a.club_id=p_club_id) THEN
    RAISE EXCEPTION 'POST_RESET_CERTIFICATION_CLUB_STATE_REFUSED' USING ERRCODE='55000';
  END IF;

  IF (SELECT count(*) FROM public.cash_games g WHERE g.id=ANY(v_cash))<>9
     OR EXISTS(SELECT 1 FROM public.cash_games g WHERE g.id=ANY(v_cash)
                AND (g.club_id IS DISTINCT FROM p_club_id OR g.enabled
                  OR g.state IS DISTINCT FROM 'dormant' OR g.closed_at IS NULL))
     OR EXISTS(SELECT 1 FROM public.cash_games g WHERE g.club_id=p_club_id AND NOT(g.id=ANY(v_cash)))
     OR (SELECT count(*) FROM public.tournament_schedules s WHERE s.id=ANY(v_schedules))<>1
     OR EXISTS(SELECT 1 FROM public.tournament_schedules s WHERE s.id=ANY(v_schedules)
                AND (s.club_id IS DISTINCT FROM p_club_id OR s.active))
     OR EXISTS(SELECT 1 FROM public.tournament_schedules s
                WHERE s.club_id=p_club_id AND NOT(s.id=ANY(v_schedules))) THEN
    RAISE EXCEPTION 'POST_RESET_CERTIFICATION_PACKAGE_GRAPH_REFUSED' USING ERRCODE='55000';
  END IF;

  SELECT COALESCE(array_agg(t.id ORDER BY t.id),'{}') INTO v_schedule_tournaments
    FROM public.tournaments t
   WHERE t.schedule_id=ANY(v_schedules)
      OR EXISTS(SELECT 1 FROM public.tournament_schedule_spawns s
                 WHERE s.schedule_id=ANY(v_schedules) AND s.tournament_id=t.id);
  PERFORM 1 FROM public.tournament_schedule_spawns s
   WHERE s.schedule_id=ANY(v_schedules) ORDER BY s.id FOR UPDATE;
  IF EXISTS(SELECT 1 FROM public.tournaments t
              WHERE t.id=ANY(v_schedule_tournaments)
                AND (t.club_id IS DISTINCT FROM p_club_id
                  OR t.union_id IS NOT NULL
                  OR (NOT(t.schedule_id=ANY(v_schedules)) AND NOT EXISTS(
                    SELECT 1 FROM public.tournament_schedule_spawns s
                     WHERE s.schedule_id=ANY(v_schedules) AND s.tournament_id=t.id))))
     OR EXISTS(SELECT 1 FROM public.tournament_schedule_spawns s
                WHERE s.schedule_id=ANY(v_schedules)
                  AND (s.tournament_id IS NULL
                    OR NOT(s.tournament_id=ANY(v_schedule_tournaments)))) THEN
    RAISE EXCEPTION 'POST_RESET_CERTIFICATION_SCHEDULE_LINEAGE_REFUSED' USING ERRCODE='55000';
  END IF;
  WITH expected(name,game_type,variant,tournament_type,buy_in_amount,buy_in_fee,seats,stack) AS (
    VALUES
      ('NLH Heads-Up 1','NLH','sng','SNG',.95::numeric,.05::numeric,2,1000),
      ('PLO4 Heads-Up 1','PLO4','sng','SNG',.95::numeric,.05::numeric,2,1000),
      ('NLH Heads-Up 1 Turbo','NLH','sng','SNG',.95::numeric,.05::numeric,2,300),
      ('PLO4 Heads-Up 1 Turbo','PLO4','sng','SNG',.95::numeric,.05::numeric,2,300),
      ('1 Chip Spin NLH','NLH','spin','SPIN',1::numeric,0::numeric,3,300),
      ('1 Chip Spin PLO4','PLO4','spin','SPIN',1::numeric,0::numeric,3,300),
      ('1 Chip Spin PLO5','PLO5','spin','SPIN',1::numeric,0::numeric,3,300),
      ('1 Chip Spin PLO6','PLO6','spin','SPIN',1::numeric,0::numeric,3,300),
      ('1 Chip Deep Stack Spin NLH','NLH','spin','SPIN',1::numeric,0::numeric,3,1000),
      ('1 Chip Deep Stack Spin PLO4','PLO4','spin','SPIN',1::numeric,0::numeric,3,1000),
      ('1 Chip Deep Stack Spin PLO5','PLO5','spin','SPIN',1::numeric,0::numeric,3,1000),
      ('1 Chip Deep Stack Spin PLO6','PLO6','spin','SPIN',1::numeric,0::numeric,3,1000)
  )
  SELECT COALESCE(array_agg(t.id ORDER BY t.id),'{}'),count(DISTINCT t.name)
    INTO v_board_tournaments,v_expected_count
    FROM public.tournaments t JOIN expected e
      ON t.name=e.name AND upper(COALESCE(t.game_type,''))=e.game_type
     AND lower(COALESCE(t.variant,''))=e.variant
     AND upper(COALESCE(t.tournament_type,''))=e.tournament_type
     AND t.buy_in_amount=e.buy_in_amount AND t.buy_in_fee=e.buy_in_fee
     AND t.max_players=e.seats AND t.min_players=e.seats
     AND t.table_size=e.seats AND t.starting_chips=e.stack
   WHERE t.club_id=p_club_id AND t.union_id IS NULL AND t.schedule_id IS NULL
     AND t.restart_source_id IS NULL AND t.satellite_target_id IS NULL
     AND t.satellite_target IS NULL;
  v_tournaments:=v_schedule_tournaments||v_board_tournaments;
  SELECT COALESCE(array_agg(x ORDER BY x),'{}') INTO v_tournaments
    FROM unnest(v_tournaments) x;
  -- @lifecycle-exclusive-lock: certification fixture retirement; locks only this fixture club's own board tournaments, which it deletes in the same transaction
  PERFORM 1 FROM public.tournaments WHERE id=ANY(v_tournaments) ORDER BY id FOR UPDATE;
  IF cardinality(v_board_tournaments) NOT IN(0,12)
     OR v_expected_count IS DISTINCT FROM cardinality(v_board_tournaments)
     OR v_receipt_tournaments IS DISTINCT FROM v_tournaments
     OR EXISTS(SELECT 1 FROM public.tournaments t WHERE t.club_id=p_club_id
                AND NOT(t.id=ANY(v_tournaments)))
     OR EXISTS(SELECT 1 FROM public.tournaments t WHERE t.id=ANY(v_tournaments)
                AND (upper(COALESCE(t.status,'')) NOT IN('CANCELLED','CANCELED')
                  OR t.ended_at IS NULL OR COALESCE(t.current_players,0)<>0
                  OR t.started_at IS NOT NULL)) THEN
    RAISE EXCEPTION 'POST_RESET_CERTIFICATION_TOURNAMENT_GRAPH_REFUSED' USING ERRCODE='55000';
  END IF;

  SELECT COALESCE(array_agg(t.id ORDER BY t.id),'{}') INTO v_tables
    FROM public.tables t WHERE t.club_id=p_club_id;
  PERFORM 1 FROM public.tables WHERE id=ANY(v_tables) ORDER BY id FOR UPDATE;
  IF v_receipt_tables IS DISTINCT FROM v_tables
     OR NOT(v_initial_tables <@ v_tables)
     OR EXISTS(SELECT 1 FROM public.tables t WHERE t.id=ANY(v_tables)
                AND (t.union_id IS NOT NULL OR COALESCE(t.current_players,0)<>0
                  OR lower(COALESCE(t.status,''))<>'closed'
                  OR (t.cluster_id IS NULL AND t.tournament_id IS NULL)
                  OR (t.cluster_id IS NOT NULL AND NOT(t.cluster_id=ANY(v_cash)))
                  OR (t.tournament_id IS NOT NULL AND NOT(t.tournament_id=ANY(v_tournaments)))))
     OR EXISTS(SELECT 1 FROM public.table_seats s WHERE s.table_id=ANY(v_tables))
     OR EXISTS(SELECT 1 FROM public.table_sessions s WHERE s.table_id=ANY(v_tables))
     OR EXISTS(SELECT 1 FROM public.table_waitlist w WHERE w.table_id=ANY(v_tables))
     OR EXISTS(SELECT 1 FROM public.table_pending_addons a WHERE a.table_id=ANY(v_tables))
     OR EXISTS(SELECT 1 FROM public.table_hole_cards c WHERE c.table_id=ANY(v_tables))
     OR EXISTS(SELECT 1 FROM public.hand_state_snapshots s WHERE s.table_id=ANY(v_tables))
     OR EXISTS(SELECT 1 FROM public.table_cashout_history c WHERE c.table_id=ANY(v_tables))
     OR EXISTS(SELECT 1 FROM public.insurance_transactions i WHERE i.table_id=ANY(v_tables))
     OR EXISTS(SELECT 1 FROM public.hand_history h
                WHERE h.table_id=ANY(v_tables))
     OR EXISTS(SELECT 1 FROM public.hand_history h
                WHERE h.tournament_id=ANY(v_tournaments))
     OR EXISTS(SELECT 1 FROM public.tournament_players p WHERE p.tournament_id=ANY(v_tournaments))
     OR EXISTS(SELECT 1 FROM public.tournament_escrow e WHERE e.tournament_id=ANY(v_tournaments))
     OR EXISTS(SELECT 1 FROM public.tournament_payouts p WHERE p.tournament_id=ANY(v_tournaments))
     OR EXISTS(SELECT 1 FROM public.tournament_obligations o WHERE o.tournament_id=ANY(v_tournaments))
     OR EXISTS(SELECT 1 FROM public.tournament_registrations r WHERE r.tournament_id=ANY(v_tournaments))
     OR EXISTS(SELECT 1 FROM public.tournament_registration_approvals a WHERE a.tournament_id=ANY(v_tournaments))
     OR EXISTS(SELECT 1 FROM public.tournament_waitlists w WHERE w.tournament_id=ANY(v_tournaments))
     OR EXISTS(SELECT 1 FROM public.tournament_tickets k
                WHERE k.club_id=p_club_id OR k.source_tournament_id=ANY(v_tournaments)
                   OR k.source_satellite_id=ANY(v_tournaments))
     OR EXISTS(SELECT 1 FROM public.cash_game_waitlist w WHERE w.game_id=ANY(v_cash))
     OR EXISTS(SELECT 1 FROM public.cash_seat_moves m WHERE m.game_id=ANY(v_cash))
     OR EXISTS(SELECT 1 FROM public.cash_seat_change_requests r WHERE r.game_id=ANY(v_cash))
     OR EXISTS(SELECT 1 FROM public.cash_game_roster r WHERE r.game_id=ANY(v_cash)) THEN
    RAISE EXCEPTION 'POST_RESET_CERTIFICATION_ACTIVITY_REFUSED' USING ERRCODE='55000';
  END IF;

  -- A reset may race only with prelaunch controller residue.  No active table
  -- lease or pending F06 custody is ever cleanup-eligible.
  IF EXISTS(SELECT 1 FROM public.engine_table_leases l WHERE l.table_id=ANY(v_tables))
     OR EXISTS(SELECT 1 FROM public.engine_tournament_leases l
                WHERE l.tournament_id=ANY(v_tournaments)
                  AND smarter_private.f06_lease_has_pending_custody(l.tournament_id,NULL)) THEN
    RAISE EXCEPTION 'POST_RESET_CERTIFICATION_ACTIVE_LEASE_REFUSED' USING ERRCODE='55000';
  END IF;
  BEGIN
    PERFORM l.tournament_id FROM public.engine_tournament_leases l
     WHERE l.tournament_id=ANY(v_tournaments)
     ORDER BY l.tournament_id FOR UPDATE NOWAIT;
  EXCEPTION WHEN lock_not_available THEN
    RAISE EXCEPTION 'POST_RESET_CERTIFICATION_ACTIVE_LEASE_REFUSED' USING ERRCODE='55000';
  END;
  SELECT count(*) INTO v_lease_count FROM public.engine_tournament_leases l
   WHERE l.tournament_id=ANY(v_tournaments);
  IF EXISTS(SELECT 1 FROM public.engine_tournament_leases l
             WHERE l.tournament_id=ANY(v_tournaments)
               AND (l.protocol_version IS DISTINCT FROM 2
                 OR l.lease_generation IS NULL
                 OR NULLIF(btrim(l.instance_id),'') IS NULL
                 OR l.acquired_at IS NULL OR l.heartbeat_at IS NULL
                 OR l.acquired_at>=v_cutoff OR l.heartbeat_at>=v_cutoff)) THEN
    RAISE EXCEPTION 'POST_RESET_CERTIFICATION_ACTIVE_LEASE_REFUSED' USING ERRCODE='55000';
  END IF;

  -- Hold every mutable child store through its zero-state proof and deletion.
  -- Product writers lock these owning rows before appending activity, so a
  -- concurrent Spin, BBJ or Diamond mutation cannot slip between admission
  -- and cleanup.
  PERFORM 1 FROM public.bbj_pools b
   WHERE b.club_id=p_club_id AND b.union_id IS NULL ORDER BY b.id FOR UPDATE;
  PERFORM 1 FROM public.spin_bonus_pools s
   WHERE s.club_id=p_club_id ORDER BY s.club_id FOR UPDATE;
  PERFORM 1 FROM public.wheel_configs w
   WHERE w.host_id=p_club_id ORDER BY w.host_id FOR UPDATE;
  PERFORM 1 FROM public.wheel_pools w
   WHERE w.host_id=p_club_id ORDER BY w.host_id FOR UPDATE;
  PERFORM 1 FROM public.diamond_game_configs d
   WHERE d.host_id=p_club_id ORDER BY d.game FOR UPDATE;
  PERFORM 1 FROM public.diamond_game_pools d
   WHERE d.host_id=p_club_id ORDER BY d.game FOR UPDATE;

  PERFORM 1 FROM public.managed_game_schedules s
   WHERE (s.game_kind='tournament' AND s.game_id=ANY(v_tournaments))
      OR (s.game_kind='table' AND s.game_id=ANY(v_tables))
   ORDER BY s.schedule_id FOR UPDATE;
  IF EXISTS(SELECT 1 FROM public.managed_game_schedules s
              WHERE ((s.game_kind='tournament' AND s.game_id=ANY(v_tournaments))
                  OR (s.game_kind='table' AND s.game_id=ANY(v_tables)))
                AND (s.status IS DISTINCT FROM 'cancelled'
                  OR s.completed_at IS NULL
                  OR s.result->>'reason' IS DISTINCT FROM 'welcome_package_reset')) THEN
    RAISE EXCEPTION 'POST_RESET_CERTIFICATION_MANAGED_COMMAND_REFUSED' USING ERRCODE='55000';
  END IF;

  IF (SELECT count(*) FROM public.bbj_pools b WHERE b.club_id=p_club_id
       AND b.union_id IS NULL AND COALESCE(b.main_balance,0)=0
       AND COALESCE(b.backup_balance,0)=0 AND COALESCE(b.promo_balance,0)=0
       AND COALESCE(b.pool_amount,0)=0 AND COALESCE(b.hands_contributed,0)=0
       AND COALESCE(b.total_contributed,0)=0 AND COALESCE(b.total_paid_out,0)=0
       AND COALESCE(b.hit_count,0)=0 AND b.status='retired')<>1
     OR EXISTS(SELECT 1 FROM public.bbj_contributions c JOIN public.bbj_pools b ON b.id=c.pool_id
                WHERE b.club_id=p_club_id)
     OR EXISTS(SELECT 1 FROM public.bbj_payouts p JOIN public.bbj_pools b ON b.id=p.pool_id
                WHERE b.club_id=p_club_id) THEN
    RAISE EXCEPTION 'POST_RESET_CERTIFICATION_BBJ_LINEAGE_REFUSED' USING ERRCODE='55000';
  END IF;
  IF (SELECT count(*) FROM public.spin_bonus_pools s WHERE s.club_id=p_club_id
       AND NOT s.is_active AND s.deactivated_at IS NOT NULL
       AND COALESCE(s.balance,0)=0 AND COALESCE(s.seeded_amount,0)=0
       AND COALESCE(s.seed_returned_amount,0)=200
       AND COALESCE(s.total_deposited,0)=0 AND COALESCE(s.total_drawn,0)=0
       AND COALESCE(s.spin_count,0)=0 AND COALESCE(s.bonus_count,0)=0
       AND COALESCE(s.surplus_returned,0)=0)<>1
     OR (SELECT count(*) FROM public.spin_reserve_ledger l WHERE l.club_id=p_club_id)<>4
     OR (SELECT count(*) FROM public.spin_reserve_ledger l WHERE l.club_id=p_club_id
          AND l.kind='seed' AND l.amount=200 AND l.balance_after=200)<>1
     OR (SELECT count(*) FROM public.spin_reserve_ledger l WHERE l.club_id=p_club_id
          AND l.kind='activation' AND l.amount=0 AND l.balance_after=200)<>1
     OR (SELECT count(*) FROM public.spin_reserve_ledger l WHERE l.club_id=p_club_id
          AND l.kind='seed_return' AND l.amount=-200 AND l.balance_after=0)<>1
     OR (SELECT count(*) FROM public.spin_reserve_ledger l WHERE l.club_id=p_club_id
          AND l.kind='deactivation' AND l.amount=0 AND l.balance_after=0)<>1
     OR (SELECT count(*) FROM public.chip_ledger l JOIN public.spin_bonus_pools s
          ON s.id=l.from_entity_id WHERE s.club_id=p_club_id
           AND l.from_type='spin_reserve' AND l.to_type='club_treasury'
           AND l.to_entity_id=p_club_id AND l.amount=200 AND l.category='reversal'
           AND l.idempotency_key='spin-deactivation-seed-return:'||p_club_id::text||':200.00')<>1
     OR (SELECT count(*) FROM public.chip_transactions x WHERE x.club_id=p_club_id
          AND x.amount=100 AND x.transaction_type='bbj_promo_sweep'
          AND x.balance_after=100000
          AND x.metadata->>'reason'='welcome_package_reset'
          AND x.metadata->>'pool_id'=(SELECT b.id::text FROM public.bbj_pools b
                                      WHERE b.club_id=p_club_id AND b.union_id IS NULL)
          AND (x.metadata->>'operation_id')::uuid=v_operation)<>1 THEN
    RAISE EXCEPTION 'POST_RESET_CERTIFICATION_SEED_RETURN_LINEAGE_REFUSED' USING ERRCODE='55000';
  END IF;

  IF (SELECT count(*) FROM public.wheel_configs w WHERE w.host_id=p_club_id
       AND w.host_kind='club' AND NOT w.enabled)<>1
     OR (SELECT count(*) FROM public.wheel_pools w WHERE w.host_id=p_club_id
       AND w.spins=0 AND w.intake_diamonds=0 AND w.chips_minted=0
       AND w.chips_paid=0 AND w.diamonds_paid=0)<>1
     OR (SELECT count(*) FROM public.diamond_game_configs d WHERE d.host_id=p_club_id
       AND d.host_kind='club' AND NOT d.enabled AND d.game IN('plinko','crash','crossing','mines'))<>4
     OR (SELECT count(*) FROM public.diamond_game_pools d WHERE d.host_id=p_club_id
       AND d.game IN('plinko','crash','crossing','mines') AND d.rounds=0
       AND d.intake_diamonds=0 AND d.chips_minted=0 AND d.chips_paid=0
       AND d.reserved_chips=0)<>4
     OR EXISTS(SELECT 1 FROM public.wheel_spins w WHERE w.host_id=p_club_id)
     OR EXISTS(SELECT 1 FROM public.plinko_drops d WHERE d.host_id=p_club_id)
     OR EXISTS(SELECT 1 FROM public.crash_rounds r WHERE r.host_id=p_club_id)
     OR EXISTS(SELECT 1 FROM public.diamond_choice_rounds r WHERE r.host_id=p_club_id) THEN
    RAISE EXCEPTION 'POST_RESET_CERTIFICATION_DIAMOND_STATE_REFUSED' USING ERRCODE='55000';
  END IF;

  -- Refuse any new FK-bearing activity relation not explicitly owned below.
  FOR v_fk IN
    SELECT ns.nspname schema_name,c.relname relation_name,a.attname column_name
      FROM pg_constraint fk JOIN pg_class c ON c.oid=fk.conrelid
      JOIN pg_namespace ns ON ns.oid=c.relnamespace
      JOIN pg_attribute a ON a.attrelid=fk.conrelid AND a.attnum=fk.conkey[1]
     WHERE fk.contype='f' AND cardinality(fk.conkey)=1
       AND fk.confrelid='public.tournaments'::regclass
       AND NOT(ns.nspname='public' AND c.relname IN
         ('tables','tournament_table_origins','tournament_schedule_spawns','engine_tournament_leases'))
  LOOP
    EXECUTE format('SELECT EXISTS(SELECT 1 FROM %I.%I WHERE %I=ANY($1))',
      v_fk.schema_name,v_fk.relation_name,v_fk.column_name)
      INTO v_fk_has_rows USING v_tournaments;
    IF v_fk_has_rows THEN
      RAISE EXCEPTION 'POST_RESET_CERTIFICATION_UNKNOWN_TOURNAMENT_ACTIVITY: %.%',
        v_fk.schema_name,v_fk.relation_name USING ERRCODE='55000';
    END IF;
  END LOOP;

  DELETE FROM public.engine_tournament_leases l
   WHERE l.tournament_id=ANY(v_tournaments)
     AND l.protocol_version=2 AND l.lease_generation IS NOT NULL
     AND NULLIF(btrim(l.instance_id),'') IS NOT NULL
     AND l.acquired_at<v_cutoff AND l.heartbeat_at<v_cutoff
     AND NOT smarter_private.f06_lease_has_pending_custody(l.tournament_id,NULL);
  GET DIAGNOSTICS v_changed=ROW_COUNT;
  IF v_changed<>v_lease_count THEN
    RAISE EXCEPTION 'POST_RESET_CERTIFICATION_LEASE_RETIREMENT_REFUSED' USING ERRCODE='55000';
  END IF;
  PERFORM 1 FROM public.tournament_table_origins o
   WHERE o.table_id=ANY(v_tables) ORDER BY o.table_id FOR UPDATE;
  SELECT count(*) INTO v_origin_count FROM public.tournament_table_origins o
   WHERE o.table_id=ANY(v_tables);
  IF v_origin_count<>(SELECT count(*) FROM public.tables t
                       WHERE t.id=ANY(v_tables) AND t.tournament_id IS NOT NULL)
     OR EXISTS(SELECT 1 FROM public.tables t
                WHERE t.id=ANY(v_tables) AND t.tournament_id IS NOT NULL
                  AND (SELECT count(*) FROM public.tournament_table_origins o
                        WHERE o.table_id=t.id)<>1)
     OR EXISTS(SELECT 1 FROM public.tournament_table_origins o
                JOIN public.tables t ON t.id=o.table_id
                WHERE o.table_id=ANY(v_tables)
                  AND (t.tournament_id IS NULL
                    OR o.tournament_id IS DISTINCT FROM t.tournament_id
                    OR o.origin_kind IS DISTINCT FROM 'prelaunch'
                    OR o.launch_id IS NOT NULL OR o.launch_lease_generation IS NOT NULL)) THEN
    RAISE EXCEPTION 'POST_RESET_CERTIFICATION_TABLE_ORIGIN_REFUSED' USING ERRCODE='55000';
  END IF;
  DELETE FROM public.tournament_table_origins WHERE table_id=ANY(v_tables)
    AND origin_kind='prelaunch' AND launch_id IS NULL AND launch_lease_generation IS NULL;
  IF EXISTS(SELECT 1 FROM public.tournament_table_origins WHERE table_id=ANY(v_tables)) THEN
    RAISE EXCEPTION 'POST_RESET_CERTIFICATION_TABLE_ORIGIN_REFUSED' USING ERRCODE='55000';
  END IF;
  PERFORM set_config('app.game_management_retention','on',true);
  PERFORM set_config('app.managed_game_lifecycle','on',true);
  DELETE FROM public.managed_game_schedules
   WHERE (game_kind='tournament' AND game_id=ANY(v_tournaments))
      OR (game_kind='table' AND game_id=ANY(v_tables));
  DELETE FROM public.tournament_schedule_spawns WHERE schedule_id=ANY(v_schedules);
  DELETE FROM public.cash_cluster_events WHERE game_id=ANY(v_cash);

  INSERT INTO smarter_private.ca_welcome_certification_table_delete_permits(
    transaction_id,table_id,tournament_id,club_id)
  SELECT pg_current_xact_id(),t.id,t.tournament_id,t.club_id
    FROM public.tables t
   WHERE t.id=ANY(v_tables) AND t.tournament_id IS NOT NULL
   ORDER BY t.id;
  GET DIAGNOSTICS v_changed=ROW_COUNT;
  IF v_changed<>(SELECT count(*) FROM public.tables t
                  WHERE t.id=ANY(v_tables) AND t.tournament_id IS NOT NULL) THEN
    RAISE EXCEPTION 'POST_RESET_CERTIFICATION_TABLE_DELETE_PERMIT_REFUSED' USING ERRCODE='55000';
  END IF;
  DELETE FROM public.tables WHERE id=ANY(v_tables);
  IF EXISTS(SELECT 1 FROM smarter_private.ca_welcome_certification_table_delete_permits p
             WHERE p.transaction_id=pg_current_xact_id()
               AND p.table_id=ANY(v_tables) AND p.tournament_id IS NOT NULL) THEN
    RAISE EXCEPTION 'POST_RESET_CERTIFICATION_TABLE_DELETE_PERMIT_NOT_CONSUMED' USING ERRCODE='55000';
  END IF;
  DELETE FROM public.tournaments WHERE id=ANY(v_tournaments);
  DELETE FROM public.cash_games WHERE id=ANY(v_cash);
  DELETE FROM public.tournament_schedules WHERE id=ANY(v_schedules);

  -- Configuration history is immutable; only the exact unused live rows go.
  DELETE FROM public.wheel_pools WHERE host_id=p_club_id;
  DELETE FROM public.wheel_configs WHERE host_id=p_club_id;
  DELETE FROM public.diamond_game_pools WHERE host_id=p_club_id;
  DELETE FROM public.diamond_game_configs WHERE host_id=p_club_id;

  DELETE FROM public.club_welcome_package_funding WHERE club_id=p_club_id;
  DELETE FROM public.club_welcome_package_items WHERE club_id=p_club_id;
  DELETE FROM public.club_welcome_reset_receipts WHERE club_id=p_club_id;
  DELETE FROM public.club_welcome_package_receipts WHERE club_id=p_club_id;
  DELETE FROM public.club_welcome_entitlements WHERE club_id=p_club_id;
  DELETE FROM public.club_owner_creation_history
   WHERE owner_id=v_club.owner_id AND first_club_id=p_club_id
     AND welcome_eligible AND provenance='prospective';

  IF EXISTS(SELECT 1 FROM public.tables t WHERE t.club_id=p_club_id)
     OR EXISTS(SELECT 1 FROM public.tournaments t WHERE t.club_id=p_club_id)
     OR EXISTS(SELECT 1 FROM public.cash_games g WHERE g.club_id=p_club_id)
     OR EXISTS(SELECT 1 FROM public.tournament_schedules s WHERE s.club_id=p_club_id)
     OR EXISTS(SELECT 1 FROM public.wheel_configs w WHERE w.host_id=p_club_id)
     OR EXISTS(SELECT 1 FROM public.diamond_game_configs d WHERE d.host_id=p_club_id)
     OR EXISTS(SELECT 1 FROM public.club_welcome_entitlements e WHERE e.club_id=p_club_id) THEN
    RAISE EXCEPTION 'POST_RESET_CERTIFICATION_PREPARATION_INCOMPLETE' USING ERRCODE='55000';
  END IF;
  RETURN jsonb_build_object('prepared',true,'state','post_reset','club_id',p_club_id,
    'tables_removed',cardinality(v_tables),'tournaments_removed',cardinality(v_tournaments),
    'cash_games_removed',cardinality(v_cash),'schedules_removed',cardinality(v_schedules),
    'financial_history_preserved',true);
END
$function$;

CREATE OR REPLACE FUNCTION public.fn_complete_first_archived_spin(p_operation_id uuid, p_expected_source_sha256 text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'smarter_private'
 SET "TimeZone" TO 'UTC'
 SET statement_timeout TO '30s'
 SET lock_timeout TO '3s'
AS $function$
DECLARE t uuid:='2aa4cba1-506f-426b-a1ba-d8e22e018533';
 winner uuid:='aef849b8-2906-4dc0-b108-251710e76d3c';
 tab uuid:='6eaddeaf-1511-4265-bb38-37811ae82ad9';
 owner_name text; admitted smarter_private.spin_archived_first_admission%ROWTYPE;
 claimed record; witness jsonb; funding jsonb; result jsonb;
BEGIN
 IF public.fn_caller_is_engine() IS DISTINCT FROM true THEN RAISE EXCEPTION 'service authority required' USING ERRCODE='28000'; END IF;
 IF p_operation_id IS NULL OR p_expected_source_sha256 IS DISTINCT FROM
  smarter_private.spin_archived_first_manifest()->>'source_sha256' THEN
  RAISE EXCEPTION 'ARCHIVED_SPIN_SOURCE_REQUIRED' USING ERRCODE='22023'; END IF;
 -- Serialize this finite entry point before reading its immutable admission.
 -- No ordinary manager consumes this operation lock. A committed replay never
 -- renews a lease or reacquires the financial writer lane.
 PERFORM pg_advisory_xact_lock(hashtextextended('archived-spin-first-operation:'||t::text,0));
 SELECT * INTO admitted FROM smarter_private.spin_archived_first_admission WHERE tournament_id=t;
 IF FOUND THEN
  IF admitted.operation_id IS DISTINCT FROM p_operation_id OR admitted.source_sha256 IS DISTINCT FROM p_expected_source_sha256 THEN
   RAISE EXCEPTION 'ARCHIVED_SPIN_REPLAY_MISMATCH' USING ERRCODE='55000'; END IF;
  result:=public.fn_ca_tournament_terminal_receipt(t,winner);
  IF (SELECT cash_receipt->'original_standings' FROM public.tournament_terminal_settlements WHERE tournament_id=t)
   IS DISTINCT FROM smarter_private.spin_archived_first_standings(t,winner) THEN
   RAISE EXCEPTION 'ARCHIVED_SPIN_TERMINAL_WITNESS_CHANGED' USING ERRCODE='P0404'; END IF;
  RETURN result;
 END IF;
 -- Match canonical launch admission before taking any event lease/lane/row.
 -- Maintenance/ABI writers must not wait behind an event lock held by a
 -- recovery transaction that is itself waiting for their admission authority.
 PERFORM pg_advisory_xact_lock_shared(530090,1);
 PERFORM public.fn_ca_lock_mtt_admission_contract();
 owner_name:='service:archived-spin-first:'||p_operation_id::text;
 SELECT * INTO claimed FROM public.claim_tournament_lease_v2(t,owner_name,'archived-database-projection-v1',p_operation_id,30);
 IF claimed.granted IS DISTINCT FROM true OR claimed.holder IS DISTINCT FROM owner_name
  OR claimed.lease_generation IS DISTINCT FROM p_operation_id THEN
  RAISE EXCEPTION 'ARCHIVED_SPIN_COMPETING_OWNER' USING ERRCODE='55000'; END IF;
 -- The actual PostgREST manager prehook holds its lease before a financial
 -- endpoint takes the settlement lane. Taking that lane before our exclusive
 -- lease claim would invert that order and can deadlock a real manager.
 PERFORM public.fn_ca_lock_settlement_lane_for_finish(t);
 IF public.fn_platform_frozen() IS DISTINCT FROM false THEN RAISE EXCEPTION 'PLATFORM_FROZEN' USING ERRCODE='55000'; END IF;
 -- The real lease claim precedes the parent row lock, including when the lease
 -- row is absent. Locking an absent row alone cannot fence a concurrent insert.
 -- Public launch ownership takes this same lease -> tournament order.
 -- @lifecycle-exclusive-lock: archived first-Spin terminal completion; locks only the one archived Spin this operation completes
 PERFORM 1 FROM public.tournaments WHERE id=t FOR UPDATE;
 -- Recheck after blocking lease/lane/parent acquisition. The dedicated finite
 -- operation lock serializes ordinary same-operation calls; this also refuses
 -- unexpected privileged admission drift instead of attempting a second write.
 SELECT * INTO admitted FROM smarter_private.spin_archived_first_admission WHERE tournament_id=t;
 IF FOUND THEN
  IF admitted.operation_id IS DISTINCT FROM p_operation_id OR admitted.source_sha256 IS DISTINCT FROM p_expected_source_sha256 THEN
   RAISE EXCEPTION 'ARCHIVED_SPIN_REPLAY_MISMATCH' USING ERRCODE='55000'; END IF;
  result:=public.fn_ca_tournament_terminal_receipt(t,winner);
  IF (SELECT cash_receipt->'original_standings' FROM public.tournament_terminal_settlements WHERE tournament_id=t)
   IS DISTINCT FROM smarter_private.spin_archived_first_standings(t,winner) THEN
   RAISE EXCEPTION 'ARCHIVED_SPIN_TERMINAL_WITNESS_CHANGED' USING ERRCODE='P0404'; END IF;
  RETURN result;
 END IF;
 PERFORM 1 FROM public.tournament_players WHERE tournament_id=t ORDER BY id FOR UPDATE;
 PERFORM 1 FROM public.tournament_obligations WHERE tournament_id=t ORDER BY kind,place,id FOR UPDATE;
 PERFORM 1 FROM public.tournament_escrow WHERE tournament_id=t FOR UPDATE;
 PERFORM 1 FROM public.tables WHERE tournament_id=t ORDER BY id FOR UPDATE;
 PERFORM s.id FROM public.table_seats s JOIN public.tables b ON b.id=s.table_id WHERE b.tournament_id=t ORDER BY s.id FOR UPDATE OF s;
 PERFORM 1 FROM public.chip_ledger WHERE tournament_id=t ORDER BY id FOR SHARE;
 PERFORM 1 FROM public.tournament_refund_entitlements WHERE tournament_id=t ORDER BY id FOR SHARE;
 PERFORM 1 FROM public.spin_reserve_ledger WHERE tournament_id=t ORDER BY id FOR SHARE;
 PERFORM 1 FROM public.managed_game_contract_versions WHERE game_id=t ORDER BY id FOR SHARE;
 IF EXISTS(SELECT 1 FROM public.hand_history WHERE tournament_id=t)
 OR EXISTS(SELECT 1 FROM public.hand_history WHERE table_id=tab)
 OR EXISTS(SELECT 1 FROM public.hand_atomic_commits WHERE table_id=tab)
 OR EXISTS(SELECT 1 FROM public.tournament_launch_receipts WHERE tournament_id=t)
 OR EXISTS(SELECT 1 FROM public.engine_table_leases WHERE table_id=tab)
 OR EXISTS(SELECT 1 FROM smarter_private.f06_hand_permits WHERE tournament_id=t)
 OR EXISTS(SELECT 1 FROM smarter_private.f06_operations WHERE tournament_id=t)
 OR EXISTS(SELECT 1 FROM public.hand_state_snapshots WHERE table_id=tab AND is_complete IS NOT TRUE)
 OR EXISTS(SELECT 1 FROM public.hand_private_state WHERE table_id=tab)
 OR EXISTS(SELECT 1 FROM public.tournament_payouts WHERE tournament_id=t)
 OR EXISTS(SELECT 1 FROM public.tournament_obligations WHERE tournament_id=t)
 OR EXISTS(SELECT 1 FROM public.tournament_place_settlement_batches WHERE tournament_id=t)
 OR EXISTS(SELECT 1 FROM public.tournament_terminal_settlements WHERE tournament_id=t)
 OR EXISTS(SELECT 1 FROM public.tournament_rake_settlements WHERE tournament_id=t)
 OR EXISTS(SELECT 1 FROM public.accounting_tournament_fee_sources WHERE tournament_id=t)
 OR EXISTS(SELECT 1 FROM public.accounting_tournament_fee_batches WHERE tournament_id=t)
 OR EXISTS(SELECT 1 FROM public.accounting_tournament_fee_recognitions WHERE tournament_id=t)
 OR EXISTS(SELECT 1 FROM public.accounting_tournament_fee_custody_obligations WHERE tournament_id=t)
 OR EXISTS(SELECT 1 FROM public.wallet_credit_idempotency
   WHERE key>='tourney:'||t::text||':' AND key<'tourney:'||t::text||';') THEN
  RAISE EXCEPTION 'ARCHIVED_SPIN_LATER_AUTHORITY' USING ERRCODE='55000'; END IF;
 witness:=smarter_private.spin_archived_first_preimage();
 PERFORM 1 FROM public.rake_records WHERE tournament_id=t ORDER BY id FOR SHARE;
 funding:=public.fn_ca_legacy_spin_original_fee_proof(t);
 IF funding IS DISTINCT FROM smarter_private.spin_archived_first_manifest()->'reviewed_fee_proof' THEN
  RAISE EXCEPTION 'ARCHIVED_SPIN_ORIGINAL_FUNDING_CHANGED' USING ERRCODE='P0404'; END IF;
 INSERT INTO smarter_private.spin_archived_first_admission(tournament_id,operation_id,lease_generation,owner_instance,source_sha256,original_fee_proof)
 VALUES(t,p_operation_id,p_operation_id,owner_name,p_expected_source_sha256,funding);
 result:=public.fn_begin_tournament_launch_atomic(t,p_operation_id,(witness->'first_history'->>'created_at')::timestamptz,p_operation_id);
 IF (result->>'ok')::boolean IS DISTINCT FROM true THEN RAISE EXCEPTION 'ARCHIVED_SPIN_LAUNCH_BEGIN_REFUSED: %',result USING ERRCODE='P0404'; END IF;
 result:=public.fn_complete_tournament_launch_atomic(t,p_operation_id,p_operation_id);
 IF (result->>'ok')::boolean IS DISTINCT FROM true THEN RAISE EXCEPTION 'ARCHIVED_SPIN_LAUNCH_COMPLETE_REFUSED: %',result USING ERRCODE='P0404'; END IF;
 result:=public.fn_complete_tournament_terminal(t,winner,'places');
 IF (result->>'ok')::boolean IS DISTINCT FROM true THEN RAISE EXCEPTION 'ARCHIVED_SPIN_TERMINAL_REFUSED: %',result USING ERRCODE='P0404'; END IF;
 RETURN result;
END $function$;

-- Probes: each function below acts only on a reserved fixture or archived operation
-- and refuses every other argument, so a probe cannot reach the changed probe.
-- The change is one EXISTS split into two over the same table; EXPLAIN (GENERIC_PLAN)
-- of every probe was checked against production (header).
-- @probe-exempt: public.fn_ca_prepare_unused_welcome_certification_board_games runs only for a reserved certification fixture club and deletes its board; any other club id raises its own refusal, so no argument reaches the changed EXISTS without a live fixture
-- @probe-exempt: public.fn_ca_prepare_unused_welcome_certification_schedule_spawns runs only for a reserved certification fixture club and deletes its schedule spawns; any other club id raises its own refusal before the changed EXISTS
-- @probe-exempt: public.fn_ca_prepare_unused_welcome_certification_fixture runs only for a reserved certification fixture club and deletes the fixture; any other club id raises its own refusal before the changed EXISTS
-- @probe-exempt: public.fn_ca_prepare_post_reset_welcome_certification_fixture runs only for a post-reset certification fixture club and deletes its rows; any other club id raises its own refusal before the changed EXISTS
-- @probe-exempt: public.fn_complete_first_archived_spin completes one archived Spin operation by id and expected source hash; any other operation id raises its own refusal before the changed EXISTS

-- Grants restated exactly as production holds them (CREATE OR REPLACE keeps
-- them; stated here so the file says who may call each function).
REVOKE ALL ON FUNCTION public.fn_ca_prepare_unused_welcome_certification_board_games(uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.fn_ca_prepare_post_reset_welcome_certification_fixture(uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.fn_ca_prepare_unused_welcome_certification_schedule_spawns(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_prepare_unused_welcome_certification_schedule_spawns(uuid) TO service_role;
REVOKE ALL ON FUNCTION public.fn_ca_prepare_unused_welcome_certification_fixture(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_prepare_unused_welcome_certification_fixture(uuid) TO service_role;
REVOKE ALL ON FUNCTION public.fn_complete_first_archived_spin(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_complete_first_archived_spin(uuid, text) TO service_role;

COMMIT;
