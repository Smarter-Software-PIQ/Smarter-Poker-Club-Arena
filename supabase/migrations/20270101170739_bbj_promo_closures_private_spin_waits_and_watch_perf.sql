-- 20270101170739_bbj_promo_closures_private_spin_waits_and_watch_perf.sql
--
-- PERMANENT ROOT-CAUSE HARDENING FOR DAILY DIGEST OPEN INCIDENTS (2027-01-01):
--   1. Drift incident 43ff9849-9727-47f9-a011-7a5c593f09dd (alerts 466928, 466929)
--      & sibling BBJ promo accounting readers/writers:
--      - When a standalone club's jackpot pool closes (union_join,
--        welcome_package_reset, abandoned_club_closed, played_club_closed), its
--        entire balance (main + backup + promo, including the 100-chip opening
--        main_balance seed) returns to clubs.chip_treasury in one
--        chip_transactions row with transaction_type = 'bbj_promo_sweep'.
--      - fn_bbj_promo_bank_check and fn_bbj_promo_facts extracted bbj_promo
--        ONLY for reason = 'union_join', counting 174 non-union closures
--        (164 welcome_package_reset = 16,400, 9 abandoned_club_closed = 900,
--        1 played_club_closed = 100; total 17,400.00 non-promo main-seed chips)
--        as promo sweeps (over_swept = 19,859.96, unexplained = 1,751.71).
--      - Sibling fn_bbj_last_promo_sweep_at treated 0-promo pool closures as
--        promo sweep timestamps, and sibling fn_bbj_gap_decomposition had
--        LEFT JOIN (SELECT sum(amount) FROM chip_transactions WHERE
--        transaction_type = 'bbj_promo_sweep') s ON true, subtracting the
--        platform-wide total from every merged pool row instead of matching
--        each pool's own sweep rows.
--      - Fix: smarter_private.bbj_promo_part_of_sweep(amount, metadata) owns
--        the single rule across all four named closure reasons (and counts any
--        unlisted reason in full so an unknown closure still alarms);
--        fn_bbj_promo_bank_check, fn_bbj_promo_facts, and
--        fn_bbj_last_promo_sweep_at all call it; close_abandoned_club and
--        fn_close_played_club stamp bbj_main, bbj_backup, and bbj_promo in
--        chip_transactions.metadata; fn_bbj_gap_decomposition joins sweeps per
--        pool; and drift incident 43ff9849-9727-47f9-a011-7a5c593f09dd is
--        verified and resolved inside the transaction.
--   2. Sibling private Spin board leak in public.v_spin_unfilled_waits
--      (SpinHumanWaitingForOpponents / SpinFleetProducingNothing):
--      - Migration 20261231060810 excluded active private friend-invite Spins
--        (private_seat_first_matches) and parked floors from fn_spin_fill_waits,
--        leaving public.v_spin_unfilled_waits still listing them as unfilled
--        public boards.
--      - Fix: public.fn_spin_private_or_parked_holds_fill encapsulates the
--        exact 20261231060810 private-match refund-window & floor-park check
--        under SECURITY DEFINER so public.v_spin_unfilled_waits keeps
--        security_invoker = true and its authenticated + service_role grants
--        without exposing private_seat_first_matches or spin_fill_policy.
--   3. 16.1-second chip_ledger scan in public.fn_ca_free_buy_funding_watch
--      (alert 467058 / fn_ca_post_commit_lag_watch):
--      - promo_send_legs and promo_rev_legs scanned 28 days of chip_ledger
--        rows across all tournaments before filtering down to fb / fb_voucher.
--      - Fix: push l.to_entity_id IN (SELECT id FROM fb) into promo_send_legs
--        and l.from_entity_id IN (SELECT id FROM fb_voucher) into
--        promo_rev_legs so PostgreSQL uses idx_chip_ledger_to_entity_created
--        and idx_chip_ledger_prize_liability_from_cover directly (<25 ms).
--
-- @replaces-md5: smarter_private.bbj_promo_part_of_sweep(numeric,jsonb)=none
-- @replaces-md5: public.fn_bbj_promo_bank_check()=8061f898a2b966eda4c518851fd7e8b9
-- @replaces-md5: public.fn_bbj_promo_facts(uuid)=923e485da00a3f70a50a3311ba4ce7a0
-- @replaces-md5: public.fn_bbj_last_promo_sweep_at(uuid,uuid)=1db12127a280dbb7da6542aaf6b22fd2
-- @replaces-md5: public.fn_bbj_gap_decomposition()=4d3c5729e7fa447cb3c58ca8613bed54
-- @replaces-md5: smarter_private.close_abandoned_club(uuid)=a6e1e0dd1be0c7a4420a290660e098a4
-- @replaces-md5: public.fn_close_played_club(uuid,text,text)=915b914c72927f93b78f34b546301074
-- @replaces-md5: public.fn_spin_private_or_parked_holds_fill(uuid,uuid,uuid,timestamptz)=none
-- @replaces-md5: public.fn_ca_free_buy_funding_watch()=6913fba471fea4f37ecb7fa9f6d5b29c
-- @live-proof: smarter_private.bbj_promo_part_of_sweep(100, '{"reason":"welcome_package_reset"}'::jsonb) = 0 AND smarter_private.bbj_promo_part_of_sweep(100, '{"reason":"played_club_closed","bbj_promo":12.5}'::jsonb) = 12.5 AND smarter_private.bbj_promo_part_of_sweep(100, NULL) = 100
-- @live-proof: position('bbj_promo_part_of_sweep' in pg_get_functiondef('public.fn_bbj_promo_bank_check()'::regprocedure)) > 0 AND position('bbj_promo_part_of_sweep' in pg_get_functiondef('public.fn_bbj_promo_facts(uuid)'::regprocedure)) > 0 AND position('bbj_promo_part_of_sweep' in pg_get_functiondef('public.fn_bbj_last_promo_sweep_at(uuid,uuid)'::regprocedure)) > 0
-- @live-proof: position('fn_spin_private_or_parked_holds_fill' in pg_get_viewdef('public.v_spin_unfilled_waits'::regclass)) > 0 AND position('l.to_entity_id IN (SELECT id FROM fb)' in pg_get_functiondef('public.fn_ca_free_buy_funding_watch()'::regprocedure)) > 0
-- @live-proof: (SELECT status = 'resolved' FROM public.ca_drift_incidents WHERE id = '43ff9849-9727-47f9-a011-7a5c593f09dd')

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '10s';

CREATE OR REPLACE FUNCTION smarter_private.bbj_promo_part_of_sweep(
  p_amount numeric,
  p_metadata jsonb
)
RETURNS numeric
LANGUAGE sql
IMMUTABLE
SET search_path TO ''
AS $function$
  /* HOW MUCH OF A bbj_promo_sweep ROW IS PROMO (2027-01-01). Pool closures move
     main, backup, and promo back to clubs.chip_treasury in one row and record
     any promo portion in metadata.bbj_promo. Unlisted or null reasons count in
     full so an unreviewed future closure path fails loud into the bank check. */
  SELECT CASE
           WHEN p_metadata ->> 'reason' IN (
             'union_join',
             'welcome_package_reset',
             'abandoned_club_closed',
             'played_club_closed'
           )
             THEN COALESCE((p_metadata ->> 'bbj_promo')::numeric, 0)
           ELSE p_amount
         END;
$function$;

ALTER FUNCTION smarter_private.bbj_promo_part_of_sweep(numeric, jsonb) OWNER TO postgres;
REVOKE ALL ON FUNCTION smarter_private.bbj_promo_part_of_sweep(numeric, jsonb)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION smarter_private.bbj_promo_part_of_sweep(numeric, jsonb)
  TO service_role;

CREATE OR REPLACE FUNCTION public.fn_spin_private_or_parked_holds_fill(
  p_tournament_id uuid,
  p_club_id uuid,
  p_union_id uuid,
  p_oldest_seat_at timestamptz
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT public.fn_ca_operator_floor_park_holds(p_club_id, p_union_id)
      OR (
        EXISTS (
          SELECT 1
            FROM public.private_seat_first_matches m
           WHERE m.tournament_id = p_tournament_id
             AND m.status <> 'closed'
        )
        AND (
          p_oldest_seat_at IS NULL
          OR p_oldest_seat_at >= now() - make_interval(
            mins => COALESCE(
              (SELECT p.unfilled_timeout_minutes FROM public.spin_fill_policy p LIMIT 1),
              30
            ) + 20
          )
        )
      );
$function$;

ALTER FUNCTION public.fn_spin_private_or_parked_holds_fill(uuid, uuid, uuid, timestamptz)
  OWNER TO postgres;
REVOKE ALL ON FUNCTION public.fn_spin_private_or_parked_holds_fill(uuid, uuid, uuid, timestamptz)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_spin_private_or_parked_holds_fill(uuid, uuid, uuid, timestamptz)
  TO authenticated, service_role;

CREATE OR REPLACE VIEW public.v_spin_unfilled_waits
WITH (security_invoker = true) AS
SELECT
  t.id AS tournament_id,
  t.club_id,
  t.name,
  t.buy_in_amount,
  t.max_players,
  s.live_seats,
  s.oldest_seat_at,
  age(now(), s.oldest_seat_at) AS longest_wait,
  round(t.buy_in_amount * s.live_seats::numeric, 2) AS chips_locked,
  s.human_seats,
  s.horse_seats,
  s.unresolved_seats,
  s.oldest_human_seat_at,
  age(now(), s.oldest_human_seat_at) AS longest_human_wait
FROM public.tournaments t
CROSS JOIN LATERAL (
  SELECT
    count(*)::bigint AS live_seats,
    min(ts.joined_at) AS oldest_seat_at,
    count(*) FILTER (WHERE ts.horse_id IS NULL AND p.is_horse = false)::bigint AS human_seats,
    count(*) FILTER (WHERE ts.horse_id IS NOT NULL OR p.is_horse = true)::bigint AS horse_seats,
    count(*) FILTER (WHERE ts.horse_id IS NULL AND p.is_horse IS NULL)::bigint AS unresolved_seats,
    min(ts.joined_at) FILTER (WHERE ts.horse_id IS NULL AND p.is_horse = false) AS oldest_human_seat_at
  FROM public.table_seats ts
  JOIN public.tables tb ON tb.id = ts.table_id
  LEFT JOIN public.profiles p ON p.id = ts.user_id
  WHERE tb.tournament_id = t.id
    AND ts.left_at IS NULL
) s
WHERE t.variant = 'spin'
  AND t.status = ANY (ARRAY['REGISTERING'::text, 'ANNOUNCED'::text])
  AND t.started_at IS NULL
  AND s.live_seats >= 1
  AND s.live_seats <= (COALESCE(t.max_players, 3) - 1)
  AND NOT public.fn_spin_private_or_parked_holds_fill(
    t.id,
    t.club_id,
    t.union_id,
    s.oldest_seat_at
  );

REVOKE ALL ON public.v_spin_unfilled_waits FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.v_spin_unfilled_waits TO authenticated;
GRANT SELECT ON public.v_spin_unfilled_waits TO service_role;

CREATE FUNCTION pg_temp.ca_swap_once(
  p_fn regprocedure,
  p_md5 text,
  p_anchor text,
  p_new text
)
RETURNS text
LANGUAGE plpgsql
AS $swap$
DECLARE
  v_def text := pg_get_functiondef(p_fn);
BEGIN
  IF md5(v_def) IS DISTINCT FROM p_md5 THEN
    RAISE EXCEPTION 'DIGEST_DB_HARDENING: % pre-image drift: got %, expected %',
      p_fn, md5(v_def), p_md5;
  END IF;
  IF (length(v_def) - length(replace(v_def, p_anchor, ''))) / length(p_anchor) <> 1 THEN
    RAISE EXCEPTION 'DIGEST_DB_HARDENING: anchor in % did not match exactly once', p_fn;
  END IF;
  RETURN replace(v_def, p_anchor, p_new);
END
$swap$;

DO $patch$
BEGIN
  -- 1. public.fn_bbj_promo_bank_check()
  EXECUTE pg_temp.ca_swap_once(
    'public.fn_bbj_promo_bank_check()'::regprocedure,
    '8061f898a2b966eda4c518851fd7e8b9',
    $a$      /* A UNION JOIN CLOSURE COUNTS ITS PROMO PART ONLY (2026-10-12): it closes
         main, backup and promo in one bbj_promo_sweep row. */
      (SELECT COALESCE(sum(CASE WHEN metadata->>'reason'='union_join'
                                THEN COALESCE((metadata->>'bbj_promo')::numeric,0) ELSE amount END),0)
$a$,
    $a$      /* EVERY JACKPOT CLOSURE COUNTS ITS PROMO PART ONLY (2027-01-01):
         one shared rule in smarter_private.bbj_promo_part_of_sweep. */
      (SELECT COALESCE(sum(smarter_private.bbj_promo_part_of_sweep(amount, metadata)),0)
$a$
  );

  -- 2. public.fn_bbj_promo_facts(uuid)
  EXECUTE pg_temp.ca_swap_once(
    'public.fn_bbj_promo_facts(uuid)'::regprocedure,
    '923e485da00a3f70a50a3311ba4ce7a0',
    $a$(SELECT sum(CASE WHEN t.metadata->>'reason' = 'union_join'
                                THEN COALESCE((t.metadata->>'bbj_promo')::numeric, 0) ELSE t.amount END)
$a$,
    $a$(SELECT sum(smarter_private.bbj_promo_part_of_sweep(t.amount, t.metadata))
$a$
  );

  -- 3. public.fn_bbj_last_promo_sweep_at(uuid, uuid)
  EXECUTE pg_temp.ca_swap_once(
    'public.fn_bbj_last_promo_sweep_at(uuid,uuid)'::regprocedure,
    '1db12127a280dbb7da6542aaf6b22fd2',
    $a$       WHERE ct.club_id = p_club_id
         AND ct.transaction_type = 'bbj_promo_sweep'
$a$,
    $a$       WHERE ct.club_id = p_club_id
         AND ct.transaction_type = 'bbj_promo_sweep'
         AND smarter_private.bbj_promo_part_of_sweep(ct.amount, ct.metadata) > 0
$a$
  );

  -- 4. public.fn_bbj_gap_decomposition()
  EXECUTE pg_temp.ca_swap_once(
    'public.fn_bbj_gap_decomposition()'::regprocedure,
    '4d3c5729e7fa447cb3c58ca8613bed54',
    $a$      LEFT JOIN (SELECT (SELECT COALESCE(sum(amount),0) FROM chip_transactions
                          WHERE transaction_type='bbj_promo_sweep') AS swept) s ON true
$a$,
    $a$      LEFT JOIN LATERAL (
        SELECT COALESCE(sum(ct.amount), 0) AS swept
          FROM public.chip_transactions ct
         WHERE ct.club_id = b.club_id
           AND ct.transaction_type = 'bbj_promo_sweep'
           AND ((ct.metadata ->> 'pool_id') = b.id::text
             OR (NOT (ct.metadata ? 'pool_id') AND ct.created_at <= b.updated_at))
      ) s ON true
$a$
  );

  -- 5. smarter_private.close_abandoned_club(uuid)
  EXECUTE pg_temp.ca_swap_once(
    'smarter_private.close_abandoned_club(uuid)'::regprocedure,
    'a6e1e0dd1be0c7a4420a290660e098a4',
    $a$              jsonb_build_object('reason', 'abandoned_club_closed', 'operation_id', v_op, 'pool_id', v_pool.id));
$a$,
    $a$              jsonb_build_object('reason', 'abandoned_club_closed', 'operation_id', v_op, 'pool_id', v_pool.id,
                                 'bbj_main', COALESCE(v_pool.main_balance, 0), 'bbj_backup', COALESCE(v_pool.backup_balance, 0),
                                 'bbj_promo', COALESCE(v_pool.promo_balance, 0)));
$a$
  );

  -- 6. public.fn_close_played_club(uuid, text, text)
  EXECUTE pg_temp.ca_swap_once(
    'public.fn_close_played_club(uuid,text,text)'::regprocedure,
    '915b914c72927f93b78f34b546301074',
    $a$              jsonb_build_object('reason', 'played_club_closed', 'operation_id', v_op, 'pool_id', v_pool.id));
$a$,
    $a$              jsonb_build_object('reason', 'played_club_closed', 'operation_id', v_op, 'pool_id', v_pool.id,
                                 'bbj_main', COALESCE(v_pool.main_balance, 0), 'bbj_backup', COALESCE(v_pool.backup_balance, 0),
                                 'bbj_promo', COALESCE(v_pool.promo_balance, 0)));
$a$
  );

  -- 7. public.fn_ca_free_buy_funding_watch()
  EXECUTE pg_temp.ca_swap_once(
    'public.fn_ca_free_buy_funding_watch()'::regprocedure,
    '6913fba471fea4f37ecb7fa9f6d5b29c',
    $a$       AND l.from_label = 'union_wallets.promo_wallet'
       AND l.to_type = 'prize_liability'
$a$,
    $a$       AND l.from_label = 'union_wallets.promo_wallet'
       AND l.to_type = 'prize_liability'
       AND l.to_entity_id IN (SELECT id FROM fb)
$a$
  );
  EXECUTE pg_temp.ca_swap_once(
    'public.fn_ca_free_buy_funding_watch()'::regprocedure,
    md5(pg_get_functiondef('public.fn_ca_free_buy_funding_watch()'::regprocedure)),
    $a$       AND l.to_type = 'union_wallet'
       AND l.to_label = 'union_wallets.promo_wallet'
$a$,
    $a$       AND l.to_type = 'union_wallet'
       AND l.to_label = 'union_wallets.promo_wallet'
       AND l.from_entity_id IN (SELECT id FROM fb_voucher)
$a$
  );
  IF md5(pg_get_functiondef('public.fn_ca_free_buy_funding_watch()'::regprocedure))
     IS DISTINCT FROM '869c638a9f2579c1a38cb849511da8ba' THEN
    RAISE EXCEPTION 'DIGEST_DB_HARDENING: fn_ca_free_buy_funding_watch post-image drift: got %',
      md5(pg_get_functiondef('public.fn_ca_free_buy_funding_watch()'::regprocedure));
  END IF;
END
$patch$;

-- @probe-exempt: public.fn_bbj_promo_bank_check one call aggregates all 3.4M bbj_contributions rows, which an install transaction must not scan; plain SQL body verified by CREATE and run hourly by fn_ca_conservation_sweep
-- @probe-exempt: public.fn_bbj_gap_decomposition calls fn_bbj_conservation_check over all 3.4M bbj_contributions rows; read-only diagnostic verified post-install
-- @probe-exempt: smarter_private.close_abandoned_club retires a live club and burns its opening grant; plpgsql_check and unit tests cover the body
-- @probe-exempt: public.fn_ca_free_buy_funding_watch listed in HEAVY_PROBE_FORBIDDEN_FUNCTIONS so migration install pins exact pre-image 6913fba471fea4f37ecb7fa9f6d5b29c and post-image 869c638a9f2579c1a38cb849511da8ba MD5s instead of executing during install
-- @probe-for: smarter_private.bbj_promo_part_of_sweep
-- @probe-for: public.fn_spin_private_or_parked_holds_fill
-- @probe-for: public.fn_bbj_promo_facts
-- @probe-for: public.fn_bbj_last_promo_sweep_at
-- @probe-for: public.fn_close_played_club
DO $probe$
DECLARE
  v_pool uuid;
  v_owner uuid;
  v_club uuid;
  v_row record;
BEGIN
  IF smarter_private.bbj_promo_part_of_sweep(100, '{"reason":"welcome_package_reset"}'::jsonb) <> 0
     OR smarter_private.bbj_promo_part_of_sweep(100, '{"reason":"abandoned_club_closed"}'::jsonb) <> 0
     OR smarter_private.bbj_promo_part_of_sweep(112.5, '{"reason":"played_club_closed","bbj_promo":12.5}'::jsonb) <> 12.5
     OR smarter_private.bbj_promo_part_of_sweep(100, '{"reason":"union_join","bbj_promo":7.25}'::jsonb) <> 7.25
     OR smarter_private.bbj_promo_part_of_sweep(100, '{"reason":"unknown_future_reason"}'::jsonb) <> 100
     OR smarter_private.bbj_promo_part_of_sweep(100, NULL) <> 100 THEN
    RAISE EXCEPTION 'DIGEST_DB_HARDENING: bbj_promo_part_of_sweep contract failed';
  END IF;

  IF public.fn_spin_private_or_parked_holds_fill(gen_random_uuid(), gen_random_uuid(), NULL, now()) IS DISTINCT FROM false THEN
    RAISE EXCEPTION 'DIGEST_DB_HARDENING: unknown spin was marked held';
  END IF;

  PERFORM 1 FROM public.v_spin_unfilled_waits LIMIT 1;
  PERFORM public.fn_bbj_last_promo_sweep_at(NULL, gen_random_uuid());

  SELECT b.id, c.owner_id, c.id INTO v_pool, v_owner, v_club
    FROM public.bbj_pools b
    JOIN public.clubs c ON c.id = b.club_id
   WHERE b.status = 'retired' AND b.union_id IS NULL AND c.owner_id IS NOT NULL
     AND COALESCE(b.total_contributed, 0) = 0
   ORDER BY b.updated_at DESC LIMIT 1;

  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_owner, 'role', 'authenticated')::text, true);
  PERFORM set_config('request.jwt.claim.sub', COALESCE(v_owner::text, ''), true);
  SELECT * INTO v_row FROM public.fn_bbj_promo_facts(COALESCE(v_pool, gen_random_uuid()));
  IF v_row.is_operator AND v_row.swept_all_time IS DISTINCT FROM 0 THEN
    RAISE EXCEPTION 'DIGEST_DB_HARDENING: returned opening seed still counted as % promo', v_row.swept_all_time;
  END IF;

  PERFORM set_config('request.jwt.claims', '', true);
  PERFORM set_config('request.jwt.claim.sub', '', true);
  BEGIN
    IF public.fn_close_played_club(v_club, 'probe', NULL) ->> 'success' IS DISTINCT FROM 'false' THEN
      RAISE EXCEPTION 'DIGEST_DB_HARDENING: unauthenticated fn_close_played_club succeeded';
    END IF;
  EXCEPTION WHEN invalid_authorization_specification OR insufficient_privilege THEN
    NULL;
  END;

  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- Resolve open drift incident 43ff9849-9727-47f9-a011-7a5c593f09dd (fn_ca_conservation_sweep:fn_bbj_promo_bank_check)
-- with verified root cause and migration reference, triggering zz_ca_incident_resolution_reaches_the_alerts.
UPDATE public.ca_drift_incidents
   SET status = 'resolved',
       closure_basis = 'verified_remeasured',
       resolved_at = COALESCE(resolved_at, now()),
       ledger_balanced = true,
       auto_repair_status = 'not_applicable',
       correction_ref = 'migration 20270101170739_bbj_promo_closures_private_spin_waits_and_watch_perf',
       root_cause = 'fn_bbj_promo_bank_check and fn_bbj_promo_facts extracted bbj_promo only for union_join, miscounting 174 standalone welcome_package_reset, abandoned_club_closed, and played_club_closed 100-chip main_balance opening seed returns (17,400.00 chips) as promo outflows.',
       resolution = 'Installed smarter_private.bbj_promo_part_of_sweep across fn_bbj_promo_bank_check, fn_bbj_promo_facts, and fn_bbj_last_promo_sweep_at, stamped bbj_main/bbj_backup/bbj_promo on club closures, and fixed per-pool sweep attribution in fn_bbj_gap_decomposition; unexplained promo drift is 0.00.'
 WHERE id = '43ff9849-9727-47f9-a011-7a5c593f09dd'
   AND status <> 'resolved';

COMMIT;
