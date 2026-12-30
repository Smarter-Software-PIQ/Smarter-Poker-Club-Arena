-- WHAT WAS WRONG (measured on production 2026-12-30).
--  1. fn_bbj_reconcile adds up every leg a pool ever had each time it reads it.
--     The union pool has 14,653,340 legs and is read every hour, so
--     rake-bbj-invariant-audit-hourly spent 46 s, nearly all of it reading
--     2.6 GB of legs that cannot change. About 50,000 legs a day are new.
--  2. fn_ca_retire_certification_club deletes a certification club and leaves
--     its jackpot pool active with no club behind it. 8,387 of 8,401 active
--     pools were these. Every one held zero and never saw a hand. The meter
--     opened, walked and re-read them, 9,500 readings a day.
--
-- WHAT THIS CHANGES.
--  1. The meter reads a pool through fn_bbj_read_pool_banks: the same legs,
--     the same split by bank, the same cumulative figure, with the legs older
--     than every open transaction kept as one row per pool and only later legs
--     read. This is the rule 20261022162545 already uses for the conservation
--     sweep. Once a day each pool is still added up whole; the whole figure
--     wins and a kept figure that disagreed is written on the reading. The
--     growth test, kill switch and incident are untouched.
--  2. Retiring a certification club retires its pool in the same transaction,
--     and refuses if that pool still holds a chip. The leftover pools, empty
--     and with no club, are retired here. Nothing is deleted.

-- @replaces-md5: public.fn_bbj_meter_read_moved_pools()=76a056d6e474e167b6743a0ffbbeb74b
-- @replaces-md5: public.fn_ca_retire_certification_club(uuid,text)=c842bc2e826055af32677d4ce37c2a19
-- @live-proof: to_regprocedure('public.fn_bbj_read_pool_banks(uuid)') IS NOT NULL AND md5(pg_get_functiondef('public.fn_bbj_meter_read_moved_pools()'::regprocedure)) = '444d978c6ff5bc1df202864344deb6b7' AND md5(pg_get_functiondef('public.fn_ca_retire_certification_club(uuid,text)'::regprocedure)) = 'ea738cd650ef659dfffe24de062858de'

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $preimage$
BEGIN
  IF md5(pg_get_functiondef('public.fn_bbj_meter_read_moved_pools()'::regprocedure)) <> '76a056d6e474e167b6743a0ffbbeb74b'
     OR md5(pg_get_functiondef('public.fn_ca_retire_certification_club(uuid,text)'::regprocedure)) <> 'c842bc2e826055af32677d4ce37c2a19' THEN
    RAISE EXCEPTION 'JACKPOT_POOL_PREIMAGE_MISMATCH';
  END IF;
END $preimage$;

CREATE TABLE smarter_private.bbj_pool_kept_legs (
  pool_id uuid PRIMARY KEY,
  from_at timestamptz NOT NULL,
  through_at timestamptz NOT NULL,
  main numeric NOT NULL,
  backup numeric NOT NULL,
  promo numeric NOT NULL,
  whole_at timestamptz NOT NULL,
  CHECK (through_at >= from_at)
);
COMMENT ON TABLE smarter_private.bbj_pool_kept_legs IS
  'Signed chip_ledger legs of one jackpot pool in (from_at, through_at), by bank. Derived, never a balance: fn_bbj_read_pool_banks rebuilds it whole every day.';
ALTER TABLE smarter_private.bbj_pool_kept_legs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE smarter_private.bbj_pool_kept_legs FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.fn_bbj_read_pool_banks(p_pool_id uuid)
 RETURNS public.ca_bbj_pool_snapshots
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
 SET plan_cache_mode TO 'force_generic_plan'
AS $function$
DECLARE
  v_prev public.ca_bbj_pool_snapshots%ROWTYPE;
  v_base public.ca_bbj_pool_snapshots%ROWTYPE;
  k smarter_private.bbj_pool_kept_legs%ROWTYPE;
  v_now timestamptz := clock_timestamp();  -- not now(): two runs in one transaction must not collide
  v_horizon timestamptz;
  v_lower timestamptz;
  v_whole boolean;
  v_note text;
  v_main numeric; v_backup numeric; v_promo numeric;
  jm numeric; jb numeric; jp numeric;      -- every leg this statement read
  om numeric; ob numeric; op numeric;      -- the ones older than the horizon
  cm numeric; cb numeric; cp numeric;      -- the ones older than the kept boundary
  v_drops numeric; v_pay numeric; v_sweep numeric; v_fund numeric; v_moves numeric;
  v_fail integer := 0;
  v_row public.ca_bbj_pool_snapshots%ROWTYPE;
BEGIN
  IF NOT (current_user IN ('postgres', 'supabase_admin') OR COALESCE(auth.role(), '') = 'service_role') THEN
    RAISE EXCEPTION 'fn_bbj_read_pool_banks is service only' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO v_prev FROM public.ca_bbj_pool_snapshots WHERE pool_id = p_pool_id ORDER BY taken_at DESC LIMIT 1;
  SELECT * INTO v_base FROM public.ca_bbj_pool_snapshots
   WHERE pool_id = p_pool_id AND is_baseline ORDER BY taken_at LIMIT 1;
  IF v_base.id IS NULL THEN
    RAISE EXCEPTION 'fn_bbj_read_pool_banks: pool % has no opening balance', p_pool_id;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.bbj_pools WHERE id = p_pool_id) THEN
    RAISE EXCEPTION 'fn_bbj_read_pool_banks: pool % not found', p_pool_id;
  END IF;

  -- One reader of a pool at a time, so a kept row is never advanced twice.
  PERFORM pg_advisory_xact_lock(hashtextextended('bbj_pool_kept_legs:' || p_pool_id::text, 0));
  SELECT * INTO k FROM smarter_private.bbj_pool_kept_legs WHERE pool_id = p_pool_id;

  -- THE HORIZON (20261022162545). A leg carries its transaction's start and the
  -- journal is append only, so once every transaction that began before an
  -- instant has ended, no leg older than it can still appear.
  SELECT LEAST(now() - interval '6 hours', COALESCE(min(a.xact_start), now()) - interval '1 minute')
    INTO v_horizon FROM pg_stat_activity a WHERE a.xact_start IS NOT NULL;

  v_whole := k.pool_id IS NULL OR k.from_at <> v_base.taken_at OR k.whole_at < v_now - interval '23 hours';
  IF k.pool_id IS NOT NULL AND k.from_at = v_base.taken_at THEN
    v_horizon := GREATEST(v_horizon, k.through_at);  -- a boundary never moves back
  END IF;
  v_horizon := GREATEST(v_horizon, v_base.taken_at);
  v_lower := CASE WHEN v_whole THEN '-infinity'::timestamptz ELSE k.through_at END;

  -- ONE STATEMENT, ONE SNAPSHOT: the banks, the legs and the recent flows are
  -- read together, so a write that commits between two reads cannot show in one
  -- and not the other. The labelled side is the pool's bank and its sign is the
  -- side the label sits on; a leg with no bbj_pools label moves no bank.
  WITH legs AS (
    SELECT l.created_at, l.amount AS signed, l.to_label AS lbl
      FROM public.chip_ledger l
     WHERE l.to_entity_id = p_pool_id AND l.to_type = 'bbj_pool'
       AND l.created_at > v_base.taken_at AND l.created_at >= v_lower
       AND (l.to_label IN ('bbj_pools.main_balance', 'bbj_pools.backup_balance', 'bbj_pools.promo_balance') AND octet_length(l.to_label) <= 64)
    UNION ALL
    SELECT l.created_at,
           CASE WHEN l.to_label LIKE 'bbj_pools.%' THEN l.amount
                WHEN l.from_label LIKE 'bbj_pools.%' THEN -l.amount ELSE 0 END,
           CASE WHEN l.to_label LIKE 'bbj_pools.%' THEN l.to_label
                WHEN l.from_label LIKE 'bbj_pools.%' THEN l.from_label END
      FROM public.chip_ledger l
     WHERE l.to_entity_id = p_pool_id AND l.to_type = 'bbj_pool'
       AND l.created_at > v_base.taken_at AND l.created_at >= v_lower
       AND (l.to_label LIKE 'bbj_pools.%' OR l.from_label LIKE 'bbj_pools.%')
       AND (l.to_label IN ('bbj_pools.main_balance', 'bbj_pools.backup_balance', 'bbj_pools.promo_balance') AND octet_length(l.to_label) <= 64) IS NOT TRUE
    UNION ALL
    SELECT l.created_at,
           CASE WHEN l.to_label LIKE 'bbj_pools.%' THEN l.amount
                WHEN l.from_label LIKE 'bbj_pools.%' THEN -l.amount ELSE 0 END,
           CASE WHEN l.to_label LIKE 'bbj_pools.%' THEN l.to_label
                WHEN l.from_label LIKE 'bbj_pools.%' THEN l.from_label END
      FROM public.chip_ledger l
     WHERE l.from_entity_id = p_pool_id AND l.from_type = 'bbj_pool'
       AND (l.to_entity_id = p_pool_id AND l.to_type = 'bbj_pool') IS NOT TRUE
       AND l.created_at > v_base.taken_at AND l.created_at >= v_lower
       AND (l.to_label LIKE 'bbj_pools.%' OR l.from_label LIKE 'bbj_pools.%')
  ), sums AS (
    SELECT COALESCE(sum(signed) FILTER (WHERE lbl = 'bbj_pools.main_balance'), 0) AS m,
           COALESCE(sum(signed) FILTER (WHERE lbl = 'bbj_pools.backup_balance'), 0) AS b,
           COALESCE(sum(signed) FILTER (WHERE lbl = 'bbj_pools.promo_balance'), 0) AS p,
           COALESCE(sum(signed) FILTER (WHERE lbl = 'bbj_pools.main_balance' AND created_at < v_horizon), 0) AS hm,
           COALESCE(sum(signed) FILTER (WHERE lbl = 'bbj_pools.backup_balance' AND created_at < v_horizon), 0) AS hb,
           COALESCE(sum(signed) FILTER (WHERE lbl = 'bbj_pools.promo_balance' AND created_at < v_horizon), 0) AS hp,
           COALESCE(sum(signed) FILTER (WHERE lbl = 'bbj_pools.main_balance' AND created_at < k.through_at), 0) AS km,
           COALESCE(sum(signed) FILTER (WHERE lbl = 'bbj_pools.backup_balance' AND created_at < k.through_at), 0) AS kb,
           COALESCE(sum(signed) FILTER (WHERE lbl = 'bbj_pools.promo_balance' AND created_at < k.through_at), 0) AS kp
      FROM legs
  ), recent AS (
    SELECT COALESCE(sum(l.amount) FILTER (WHERE l.category = 'bbj_contribution' AND l.to_type = 'bbj_pool' AND l.from_type <> 'bbj_pool'), 0) AS drops,
           COALESCE(sum(l.amount) FILTER (WHERE l.category = 'bbj_payout' AND l.from_type = 'bbj_pool'), 0) AS payouts,
           COALESCE(sum(l.amount) FILTER (WHERE l.category = 'promo' AND l.from_type = 'bbj_pool'), 0) AS sweeps,
           COALESCE(sum(l.amount) FILTER (WHERE l.category = 'transfer' AND l.to_type = 'bbj_pool'), 0) AS funding,
           COALESCE(sum(l.amount) FILTER (WHERE l.from_type = 'bbj_pool' AND l.to_type = 'bbj_pool'), 0) / 2 AS moves
      FROM public.chip_ledger l
     WHERE ((l.to_entity_id = p_pool_id AND l.to_type = 'bbj_pool') OR (l.from_entity_id = p_pool_id AND l.from_type = 'bbj_pool'))
       AND l.created_at > v_base.taken_at AND l.created_at > v_prev.taken_at
       AND (l.to_label LIKE 'bbj_pools.%' OR l.from_label LIKE 'bbj_pools.%')
  ), banks AS (
    SELECT COALESCE(main_balance, 0) AS m, COALESCE(backup_balance, 0) AS b, COALESCE(promo_balance, 0) AS p
      FROM public.bbj_pools WHERE id = p_pool_id
  )
  SELECT banks.m, banks.b, banks.p, sums.m, sums.b, sums.p, sums.hm, sums.hb, sums.hp, sums.km, sums.kb, sums.kp,
         recent.drops, recent.payouts, recent.sweeps, recent.funding, recent.moves
    INTO v_main, v_backup, v_promo, jm, jb, jp, om, ob, op, cm, cb, cp, v_drops, v_pay, v_sweep, v_fund, v_moves
    FROM banks CROSS JOIN sums CROSS JOIN recent;

  IF v_whole THEN
    -- The daily whole read answers for itself. A kept figure that disagrees
    -- with it is replaced and said so, never used.
    IF k.pool_id IS NOT NULL AND k.from_at = v_base.taken_at AND (k.main, k.backup, k.promo) IS DISTINCT FROM (cm, cb, cp) THEN
      v_note := format('kept legs before %s disagreed with the whole read by main %s, backup %s, promo %s; the whole read is used',
                       k.through_at, k.main - cm, k.backup - cb, k.promo - cp);
    END IF;
  ELSE
    jm := jm + k.main; jb := jb + k.backup; jp := jp + k.promo;
    om := om + k.main; ob := ob + k.backup; op := op + k.promo;
  END IF;

  INSERT INTO smarter_private.bbj_pool_kept_legs AS t (pool_id, from_at, through_at, main, backup, promo, whole_at)
  VALUES (p_pool_id, v_base.taken_at, v_horizon, om, ob, op, v_now)
  ON CONFLICT (pool_id) DO UPDATE
    SET from_at = EXCLUDED.from_at, through_at = EXCLUDED.through_at,
        main = EXCLUDED.main, backup = EXCLUDED.backup, promo = EXCLUDED.promo,
        whole_at = CASE WHEN v_whole THEN EXCLUDED.whole_at ELSE t.whole_at END;

  SELECT count(*) INTO v_fail FROM public.ca_ledger_write_failures f
   WHERE f.occurred_at > v_prev.taken_at AND f.occurred_at <= v_now AND f.message ILIKE '%bbj_pools.%';

  INSERT INTO public.ca_bbj_pool_snapshots
    (pool_id, taken_at, is_baseline, prev_id, main, backup, promo,
     journal_main, journal_backup, journal_promo,
     drops_since, payouts_since, sweeps_since, funding_since, moves_since, write_failures,
     unexplained_main, unexplained_backup, unexplained_promo, basis_version, note)
  VALUES
    (p_pool_id, v_now, false, v_prev.id, v_main, v_backup, v_promo,
     round(jm, 2), round(jb, 2), round(jp, 2),
     round(v_drops, 2), round(v_pay, 2), round(v_sweep, 2), round(v_fund, 2), round(v_moves, 2), v_fail,
     -- CUMULATIVE SINCE THE OPENING BALANCE, not since the last reading:
     -- a boundary shows up once and is gone by the next run, a leak grows.
     round((v_main - v_base.main) - jm, 2),
     round((v_backup - v_base.backup) - jb, 2),
     round((v_promo - v_base.promo) - jp, 2),
     -- The same measurement as fn_bbj_reconcile, so readings stay comparable.
     'cumulative-since-open-v1', v_note)
  RETURNING * INTO v_row;
  RETURN v_row;
END;
$function$;
ALTER FUNCTION public.fn_bbj_read_pool_banks(uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.fn_bbj_read_pool_banks(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_bbj_read_pool_banks(uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.fn_bbj_meter_read_moved_pools()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  p record; s public.ca_bbj_pool_snapshots%ROWTYPE; prev public.ca_bbj_pool_snapshots%ROWTYPE;
  v_out jsonb := '[]'::jsonb; v_two numeric; v_prev_cum numeric := 0; v_comparable boolean := false;
  v_alerts int := 0; v_opened int := 0;
  v_unchanged int := 0; v_last_fail timestamptz;
BEGIN
  IF NOT (current_user IN ('postgres', 'supabase_admin') OR COALESCE(auth.role(), '') = 'service_role') THEN
    RAISE EXCEPTION 'fn_bbj_meter_read_moved_pools is service only' USING ERRCODE = '42501';
  END IF;
  -- A write failure names no pool, so one after a pool's reading reads that
  -- pool again, exactly as every pool was read before (2026-12-05).
  SELECT max(f.occurred_at) INTO v_last_fail FROM public.ca_ledger_write_failures f
   WHERE f.message ILIKE '%bbj_pools.%';
  FOR p IN SELECT b.id, b.union_id, b.club_id FROM public.bbj_pools b WHERE b.status = 'active' ORDER BY b.created_at LOOP
    -- A pool the meter has never seen opens its own balance (second cut).
    IF NOT EXISTS (SELECT 1 FROM public.ca_bbj_pool_snapshots x WHERE x.pool_id = p.id) THEN
      PERFORM public.fn_bbj_open_pool_baseline(p.id);
      v_opened := v_opened + 1;
    END IF;
    /* A POOL THAT CANNOT HAVE MOVED IS NOT READ AGAIN (2026-12-05). Its banks
       equal its last reading, no bbj leg touched it since six hours before
       that reading, no bbj write failure followed it, and the reading is under a
       day old on the current basis: a new reading would repeat the last one
       and the growth test would compare a number with itself. */
    IF EXISTS (
      SELECT 1
        FROM (SELECT x.taken_at, x.is_baseline, x.basis_version, x.main, x.backup, x.promo
                FROM public.ca_bbj_pool_snapshots x
               WHERE x.pool_id = p.id
               ORDER BY x.taken_at DESC LIMIT 1) last
        JOIN public.bbj_pools b ON b.id = p.id
       WHERE NOT last.is_baseline
         AND last.basis_version = 'cumulative-since-open-v1'
         AND last.taken_at > clock_timestamp() - interval '24 hours'
         AND (v_last_fail IS NULL OR v_last_fail <= last.taken_at)
         AND (COALESCE(b.main_balance, 0), COALESCE(b.backup_balance, 0), COALESCE(b.promo_balance, 0))
             IS NOT DISTINCT FROM (last.main, last.backup, last.promo)
         AND NOT EXISTS (SELECT 1 FROM public.chip_ledger l
                          WHERE l.to_entity_id = p.id AND l.to_type = 'bbj_pool'
                            AND l.created_at > last.taken_at - interval '6 hours'
                            AND (l.to_label IN ('bbj_pools.main_balance', 'bbj_pools.backup_balance', 'bbj_pools.promo_balance') AND octet_length(l.to_label) <= 64))
         AND NOT EXISTS (SELECT 1 FROM public.chip_ledger l
                          WHERE l.to_entity_id = p.id AND l.to_type = 'bbj_pool'
                            AND l.created_at > last.taken_at - interval '6 hours'
                            AND (l.to_label LIKE 'bbj_pools.%' OR l.from_label LIKE 'bbj_pools.%'))
         AND NOT EXISTS (SELECT 1 FROM public.chip_ledger l
                          WHERE l.from_entity_id = p.id AND l.from_type = 'bbj_pool'
                            AND l.created_at > last.taken_at - interval '6 hours'
                            AND (l.to_label LIKE 'bbj_pools.%' OR l.from_label LIKE 'bbj_pools.%'))
    ) THEN
      v_unchanged := v_unchanged + 1;
      CONTINUE;
    END IF;
    s := public.fn_bbj_read_pool_banks(p.id);
    SELECT * INTO prev FROM public.ca_bbj_pool_snapshots WHERE id = s.prev_id;
    -- Two consecutive snapshots: a leg that commits after a read straddles one
    -- boundary and reverses at the next, so a single-interval swing is noise
    -- and a two-interval sum is a finding.
    /* The residue is now cumulative since the pool's opening balance, so a
       drop that straddled a reading is inside the next one and the number
       comes back on its own. What cannot come back on its own is a leak, and
       a leak grows: the finding is a non-zero residue that moved FURTHER in
       the same direction than the reading before it. */
    v_two := s.unexplained_main + s.unexplained_backup + s.unexplained_promo;
    /* NOT COMPARABLE IS NOT GROWTH (2026-09-09). prev may have been taken
       before this meter changed what it measures. Two numbers from two
       different bases say nothing about each other, and calling the
       difference growth is how the basis change of 10:21 today raised two
       incidents against pools that had not moved. When the bases differ the
       reading is recorded and the growth test is skipped for that one run;
       the next run has a comparable predecessor and the test resumes. A
       write failure is a fact rather than a comparison, so it still raises
       on its own below. */
    v_comparable := (prev.id IS NOT NULL AND NOT prev.is_baseline
                     AND prev.basis_version IS NOT DISTINCT FROM s.basis_version);
    v_prev_cum := COALESCE(CASE WHEN prev.is_baseline THEN 0
                                ELSE prev.unexplained_main + prev.unexplained_backup + prev.unexplained_promo END, 0);
    IF (v_comparable AND abs(v_two) > 0.01 AND abs(v_two) > abs(v_prev_cum)
        AND sign(v_two) = COALESCE(NULLIF(sign(v_prev_cum), 0), sign(v_two)))
       OR s.write_failures > 0 THEN
      v_alerts := v_alerts + 1;
      -- PHASE 6.2 (2026-09-05): the kill switch reads every pool's two-snapshot figure.
      PERFORM public.fn_ca_kill_switch_trip('fn_bbj_reconcile', v_two,
        format('BBJ pool %s moved %s beyond the journal over two snapshots', p.id, round(v_two, 2)));
      PERFORM public.fn_ca_raise_drift_incident(
        'fn_bbj_reconcile', 'bbj_error', CASE WHEN abs(v_two) >= 100 OR s.write_failures > 0 THEN 'critical' ELSE 'warning' END,
        'bbj-meter:' || p.id::text || ':' || to_char(s.taken_at, 'YYYY-MM-DD-HH24'),
        round(v_two, 2), 0, round(v_two, 2), 'ledger', 'bbj_pools', p.id, p.club_id, p.union_id,
        NULL, NULL, NULL, NULL, NULL, NULL,
        format('BBJ pool banks are %s beyond the journal since this pool opened, up from %s at the previous reading (main %s, backup %s, promo %s; %s ledger write failure(s)): a bbj_pools write without a leg, or a leg without a write. A residue that grows in the same direction twice is not a reading boundary.',
               round(v_two, 2), round(v_prev_cum, 2), s.unexplained_main, s.unexplained_backup, s.unexplained_promo, s.write_failures),
        false,
        jsonb_build_object('snapshot_id', s.id, 'pool_id', p.id, 'unexplained_main', s.unexplained_main,
                           'unexplained_backup', s.unexplained_backup, 'unexplained_promo', s.unexplained_promo,
                           'write_failures', s.write_failures));
    END IF;
    v_out := v_out || jsonb_build_object('pool_id', p.id, 'snapshot_id', s.id,
                'main', s.main, 'backup', s.backup, 'promo', s.promo,
                'unexplained', round(s.unexplained_main + s.unexplained_backup + s.unexplained_promo, 2),
                'drops', s.drops_since, 'payouts', s.payouts_since, 'sweeps', s.sweeps_since);
  END LOOP;
  /* THIS METER RAISES UNDER A FRESH KEY EVERY HOUR, so an incident it has
     stopped reporting can never fold into a later one and can never close on
     its own: left alone it accumulates one open row per pool per hour
     forever. Recording the run lets fn_ca_resolve_cleared_incidents close
     what two consecutive readings have declined to raise. */
  INSERT INTO public.ca_detector_runs (detector, detail)
  VALUES ('fn_bbj_reconcile', jsonb_build_object('alerts', v_alerts, 'opened', v_opened, 'unchanged', v_unchanged));

  RETURN jsonb_build_object('pools', v_out, 'alerts', v_alerts, 'opened', v_opened, 'unchanged', v_unchanged);
END;
$function$;
ALTER FUNCTION public.fn_bbj_meter_read_moved_pools() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.fn_bbj_meter_read_moved_pools() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_bbj_meter_read_moved_pools() TO service_role;

CREATE OR REPLACE FUNCTION public.fn_ca_retire_certification_club(p_club_id uuid, p_reason text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_club     public.clubs%ROWTYPE;
  v_reason   text := COALESCE(NULLIF(btrim(p_reason), ''), 'cert-cleanup');
  v_retired  numeric := 0;
  v_members  integer := 0;
  v_bad      integer := 0;
  v_tx       integer := 0;
  v_ev       integer := 0;
  v_pools    integer := 0;
  v_protected uuid[] := ARRAY[
    'a0000000-0000-0000-0000-000000000001'::uuid,  -- Club JAQK
    'a41434bb-8d0c-400a-8f0d-e8b3d65afed4'::uuid,  -- SHARK CLUB
    '2a1132b9-5ba2-42e6-9f01-30a7fcffebe3'::uuid,  -- Deep Stack Society
    'fade0000-0000-0000-0000-000000000001'::uuid   -- Midway Union
  ];
BEGIN
  IF COALESCE(auth.role(), '') <> 'service_role'
     AND current_user NOT IN ('postgres', 'supabase_admin') THEN
    RAISE EXCEPTION 'service_role_only' USING ERRCODE = '42501';
  END IF;

  IF p_club_id = ANY (v_protected) THEN
    RETURN jsonb_build_object('success', false, 'error', 'that is a real Club Arena estate, not a fixture');
  END IF;

  -- @lifecycle-exclusive-lock: this function deletes the certification club it locks
  SELECT * INTO v_club FROM public.clubs WHERE id = p_club_id FOR UPDATE;
  IF v_club.id IS NULL THEN
    RETURN jsonb_build_object('success', true, 'already_gone', true, 'club_id', p_club_id);
  END IF;

  IF v_club.name NOT LIKE 'Crest Cert %' AND v_club.name NOT LIKE 'Preset Crest Cert %' THEN
    RETURN jsonb_build_object('success', false, 'error', 'not a certification fixture by name',
                              'name', v_club.name);
  END IF;
  IF v_club.union_id IS NOT NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'a fixture never belongs to a union');
  END IF;
  IF EXISTS (SELECT 1 FROM public.tables t WHERE t.club_id = p_club_id)
     OR EXISTS (SELECT 1 FROM public.tournaments t WHERE t.club_id = p_club_id)
     OR EXISTS (SELECT 1 FROM public.agents a WHERE a.club_id = p_club_id) THEN
    RETURN jsonb_build_object('success', false, 'error', 'this club has played: it is not a fixture');
  END IF;

  SELECT count(*) INTO v_members FROM public.club_members m WHERE m.club_id = p_club_id;
  SELECT count(*) INTO v_bad
    FROM public.club_members m
    LEFT JOIN auth.users u ON u.id = m.user_id
   WHERE m.club_id = p_club_id
     AND NOT (
       COALESCE(u.email, '') LIKE '%@smarter-poker.invalid'
       OR COALESCE(u.email, '') LIKE 'ca-customization-cert-postdeploy-%@example.invalid'
     );
  IF v_bad > 0 THEN
    RETURN jsonb_build_object('success', false, 'error', 'a real member holds this club',
                              'non_cert_members', v_bad);
  END IF;
  IF EXISTS (SELECT 1 FROM public.club_members m
              WHERE m.club_id = p_club_id
                AND (COALESCE(m.chip_balance, 0) <> 0 OR COALESCE(m.promo_balance, 0) <> 0)) THEN
    RETURN jsonb_build_object('success', false, 'error', 'a fixture member still holds chips');
  END IF;

  /* RETIRE THE CHIPS FIRST. chip_retirement is a non-circulating store, so the
     supply meter reads this as a burn and not as chips vanishing. */
  v_retired := round(COALESCE(v_club.chip_treasury, 0)
                   + COALESCE(v_club.chip_pool, 0)
                   + COALESCE(v_club.promo_balance, 0)
                   + COALESCE(v_club.insurance_balance, 0), 2);

  IF v_retired <> 0 THEN
    PERFORM public.fn_ca_declare_ledger('burn', 'chip_retirement', NULL, NULL,
                                        'cert-retire:' || p_club_id::text, NULL);
    UPDATE public.clubs
       SET chip_treasury     = 0,
           chip_pool         = 0,
           promo_balance     = 0,
           insurance_balance = 0,
           updated_at        = now()
     WHERE id = p_club_id;
    PERFORM set_config('app.ledger_category', '', true);
    PERFORM set_config('app.ledger_counterparty', '', true);
  END IF;

  /* Both append-only doors, opened by name and closed again below. */
  PERFORM set_config('app.ledger_maintenance', v_reason || ':' || p_club_id::text, true);
  PERFORM set_config('app.game_management_retention', 'on', true);

  /* Order matters. The journal rows go first (their club still exists, so the
     archive records a complete row). The members go next, while the club is
     still there for the event their removal emits. Then that event, and only
     then the club itself. */
  DELETE FROM public.chip_transactions WHERE club_id = p_club_id;
  GET DIAGNOSTICS v_tx = ROW_COUNT;

  DELETE FROM public.club_members WHERE club_id = p_club_id;

  DELETE FROM public.game_management_events WHERE club_id = p_club_id;
  GET DIAGNOSTICS v_ev = ROW_COUNT;

  -- The notice-access projection is current state, not history, and its
  -- foreign key would refuse the club delete (20261121005200).
  DELETE FROM public.club_notice_access_events WHERE club_id = p_club_id;

  /* THE POOL GOES WITH ITS CLUB (2026-12-30). bbj_pools has no foreign key to
     clubs, so 8,387 pools outlived the clubs they served and the jackpot meter
     read them for ever. It is retired, not deleted: its opening stays on record. */
  IF EXISTS (SELECT 1 FROM public.bbj_pools b
              WHERE b.club_id = p_club_id
                AND (COALESCE(b.main_balance, 0) <> 0 OR COALESCE(b.backup_balance, 0) <> 0
                  OR COALESCE(b.promo_balance, 0) <> 0)) THEN
    RAISE EXCEPTION 'CERTIFICATION_POOL_HOLDS_CHIPS: the jackpot pool of club % is not empty', p_club_id;
  END IF;
  UPDATE public.bbj_pools SET status = 'retired', updated_at = now()
   WHERE club_id = p_club_id AND status = 'active';
  GET DIAGNOSTICS v_pools = ROW_COUNT;

  DELETE FROM public.clubs WHERE id = p_club_id;

  PERFORM set_config('app.ledger_maintenance', '', true);
  PERFORM set_config('app.game_management_retention', '', true);

  RETURN jsonb_build_object('success', true, 'club_id', p_club_id, 'name', v_club.name,
                            'chips_retired', v_retired, 'members_removed', v_members,
                            'journal_rows_archived', v_tx, 'events_removed', v_ev,
                            'pools_retired', v_pools);
END
$function$;
ALTER FUNCTION public.fn_ca_retire_certification_club(uuid, text) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.fn_ca_retire_certification_club(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_retire_certification_club(uuid, text) TO service_role;

-- The leftover pools: active, no union, no club, no chips, never a hand.
UPDATE public.bbj_pools p
   SET status = 'retired', updated_at = now()
 WHERE p.status = 'active' AND p.union_id IS NULL AND p.club_id IS NOT NULL
   AND NOT EXISTS (SELECT 1 FROM public.clubs c WHERE c.id = p.club_id)
   AND COALESCE(p.main_balance, 0) = 0 AND COALESCE(p.backup_balance, 0) = 0 AND COALESCE(p.promo_balance, 0) = 0
   AND COALESCE(p.hands_contributed, 0) = 0;

-- @probe-for: public.fn_bbj_read_pool_banks
-- @probe-for: public.fn_ca_retire_certification_club
DO $probe$
DECLARE v_pool uuid;
BEGIN
  -- A club pool with an opening and no hands: its whole read is a few legs.
  SELECT b.id INTO v_pool FROM public.bbj_pools b
   WHERE b.status = 'active' AND b.union_id IS NULL AND COALESCE(b.hands_contributed, 0) = 0
     AND EXISTS (SELECT 1 FROM public.ca_bbj_pool_snapshots s WHERE s.pool_id = b.id AND s.is_baseline)
   LIMIT 1;
  IF v_pool IS NOT NULL THEN
    PERFORM public.fn_bbj_read_pool_banks(v_pool);  -- whole
    PERFORM public.fn_bbj_read_pool_banks(v_pool);  -- kept
  END IF;
  PERFORM public.fn_ca_retire_certification_club(gen_random_uuid(), 'probe');
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-exempt: public.fn_bbj_meter_read_moved_pools its first read of the union pool adds 14.6 million legs, past this 8 s budget; one call changed, replayed whole in jackpotPoolKeptLegs.pg.test.ts

COMMIT;
