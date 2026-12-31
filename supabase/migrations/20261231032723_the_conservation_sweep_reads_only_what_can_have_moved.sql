-- 20261231032723_the_conservation_sweep_reads_only_what_can_have_moved.sql
-- WHAT WAS WRONG (measured on production 2026-12-30). ca-conservation-sweep-hourly
-- takes 35 to 42 s, and two of its steps re-read rows that cannot matter:
--  - fn_union_house_club_stamp_check read all 955,606 closed tables of the union
--    house club to count none: 4,046 ms and 90,000 pages. Through the index that
--    holds only open tables the same question takes 8 ms.
--  - fn_ca_ledger_audit_checkpoint_advance probed the ledger twice for every
--    jackpot pool ever opened, 9.3 s cold, although a pool with no leg in the
--    window adds zero. The pools that changed are settled first (MATERIALIZED):
--    the first version of this file let the planner sum every pool before it
--    narrowed, 21.0 s from disk; its probe hit the 8 s limit and nothing was
--    installed. Narrowed first, the same read takes 37 ms.
-- Both answers are unchanged. No check is removed and nothing is repaired.
-- @replaces-md5: public.fn_ca_ledger_audit_checkpoint_advance()=dbb5a1efc418461bfd190e5fdeb204e4
-- @replaces-md5: public.fn_union_house_club_stamp_check()=a80378c5cc07511f4c36df4dae1c9212
-- @live-proof: md5(pg_get_functiondef('public.fn_ca_ledger_audit_checkpoint_advance()'::regprocedure)) = 'a59a99af1e0192579854ab3ddd296ecd' AND md5(pg_get_functiondef('public.fn_union_house_club_stamp_check()'::regprocedure)) = '7d1e071682ca1489c326156d9126ad64'

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

CREATE OR REPLACE FUNCTION public.fn_ca_ledger_audit_checkpoint_advance()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_horizon timestamptz; v_from timestamptz; v_through timestamptz;
  v_n bigint; v_to numeric; v_out numeric;
  v_report jsonb := '{}'::jsonb;
BEGIN
  IF NOT pg_try_advisory_xact_lock(hashtextextended('ca_ledger_audit_checkpoint_advance', 0)) THEN
    RETURN jsonb_build_object('skipped', 'another advance holds the lock');
  END IF;

  -- THE HORIZON. A leg is written with created_at = its transaction's start
  -- and the journal is append-only, so once every transaction that began
  -- before an instant has ended, no leg older than it can still appear. Six
  -- hours back, and a minute before the oldest transaction still open.
  SELECT LEAST(now() - interval '6 hours', COALESCE(min(a.xact_start), now()) - interval '1 minute')
    INTO v_horizon
    FROM pg_stat_activity a WHERE a.xact_start IS NOT NULL;

  -- 1. Member nets since the chip baseline (fn_chip_drift_since_baseline).
  SELECT min(b.taken_at) INTO v_from FROM public.ca_chip_baseline b;
  IF v_from IS NOT NULL THEN
    SELECT m.through_at INTO v_through FROM public.ca_ledger_audit_marks m
     WHERE m.metric = 'chip_drift' AND m.from_at = v_from FOR UPDATE;
    IF NOT FOUND THEN
      DELETE FROM public.ca_ledger_audit_member_net WHERE true;  -- a reset: the baseline moved, every remembered net is void
      INSERT INTO public.ca_ledger_audit_marks AS m (metric, from_at, through_at, legs, advanced_at)
      VALUES ('chip_drift', v_from, v_from, 0, now())
      ON CONFLICT (metric) DO UPDATE
        SET from_at = EXCLUDED.from_at, through_at = EXCLUDED.through_at,
            to_total = 0, from_total = 0, legs = 0, advanced_at = now();
      v_through := v_from;
    END IF;
    IF v_horizon > v_through THEN
      WITH sides AS (
        SELECT cl.club_id AS c_id, cl.to_entity_id AS u_id, cl.amount AS amt
          FROM public.chip_ledger cl
         WHERE cl.club_id IS NOT NULL AND cl.to_type = 'player_wallet'
           AND cl.created_at >= v_through AND cl.created_at < v_horizon
        UNION ALL
        SELECT cl.club_id, cl.from_entity_id, -cl.amount
          FROM public.chip_ledger cl
         WHERE cl.club_id IS NOT NULL AND cl.from_type = 'player_wallet'
           AND cl.created_at >= v_through AND cl.created_at < v_horizon
      ), d AS (
        SELECT s.c_id, s.u_id, sum(s.amt) AS net, count(*) AS n
          FROM sides s WHERE s.u_id IS NOT NULL GROUP BY 1, 2
      ), up AS (
        INSERT INTO public.ca_ledger_audit_member_net AS t (club_id, user_id, net)
        SELECT d.c_id, d.u_id, d.net FROM d
        ON CONFLICT (club_id, user_id) DO UPDATE SET net = t.net + EXCLUDED.net
        RETURNING 1
      )
      SELECT COALESCE((SELECT sum(d.n) FROM d), 0) INTO v_n;
      UPDATE public.ca_ledger_audit_marks
         SET through_at = v_horizon, legs = legs + v_n, advanced_at = now()
       WHERE metric = 'chip_drift';
      v_report := v_report || jsonb_build_object('chip_drift', jsonb_build_object('through', v_horizon, 'legs', v_n));
    END IF;
  END IF;

  -- 2. BBJ legs since the epoch (fn_bbj_conservation_check).
  SELECT min(s.taken_at) INTO v_from FROM public.ca_bbj_pool_snapshots s WHERE s.is_baseline;
  IF v_from IS NOT NULL THEN
    SELECT m.through_at INTO v_through FROM public.ca_ledger_audit_marks m
     WHERE m.metric = 'bbj_epoch' AND m.from_at = v_from FOR UPDATE;
    IF NOT FOUND THEN
      DELETE FROM public.ca_ledger_audit_bbj_pool WHERE true;  -- a reset: the epoch moved, every remembered pool total is void
      INSERT INTO public.ca_ledger_audit_marks AS m (metric, from_at, through_at, legs, advanced_at)
      VALUES ('bbj_epoch', v_from, v_from, 0, now())
      ON CONFLICT (metric) DO UPDATE
        SET from_at = EXCLUDED.from_at, through_at = EXCLUDED.through_at,
            to_total = 0, from_total = 0, legs = 0, advanced_at = now();
      v_through := v_from;
    END IF;
    IF v_horizon > v_through THEN
      -- Every pool, both directions (the epoch identity).
      SELECT COALESCE(sum(CASE WHEN l.to_type = 'bbj_pool' THEN l.amount ELSE 0 END), 0),
             COALESCE(sum(CASE WHEN l.from_type = 'bbj_pool' THEN l.amount ELSE 0 END), 0),
             count(*)
        INTO v_to, v_out, v_n
        FROM public.chip_ledger l
       WHERE (l.to_type = 'bbj_pool' OR l.from_type = 'bbj_pool')
         AND l.created_at > v_from AND l.created_at >= v_through AND l.created_at < v_horizon;

      -- The pools opened after the epoch, which is the set the check reads
      -- seeds and burns for, and every pool already kept (so a kept row is
      -- never left behind its mark). A pool that joins the set later has no
      -- row and is read whole by the check until the next advance gives it one.
      -- ONLY A POOL THAT CAN HAVE CHANGED IS READ (2026-12-30). A kept pool
      -- with no leg in this window adds zero, and its absorbed figure is
      -- already the one below, so its row would be written back unchanged.
      -- Reading every pool each hour was two probes for 8,500 pools, 8,400 of
      -- them empty pools of deleted certification clubs.
      WITH moved AS MATERIALIZED (
        SELECT DISTINCT e.pool_id
          FROM public.chip_ledger l
          CROSS JOIN LATERAL (VALUES (l.to_type, l.to_entity_id), (l.from_type, l.from_entity_id)) e(kind, pool_id)
         WHERE (l.to_type = 'bbj_pool' OR l.from_type = 'bbj_pool')
           AND l.created_at > v_from AND l.created_at >= v_through AND l.created_at < v_horizon
           AND e.kind = 'bbj_pool' AND e.pool_id IS NOT NULL
      ), late AS (
        SELECT p.id AS pool_id, (x.pool_id IS NOT NULL) AS kept, b.opened_at,
               x.absorbed AS kept_absorbed, x.absorbed_to AS kept_absorbed_to
          FROM public.bbj_pools p
          LEFT JOIN (SELECT s.pool_id, min(s.taken_at) AS opened_at
                       FROM public.ca_bbj_pool_snapshots s
                      WHERE s.is_baseline
                      GROUP BY s.pool_id) b ON b.pool_id = p.id
          LEFT JOIN public.ca_ledger_audit_bbj_pool x ON x.pool_id = p.id
         WHERE (x.pool_id IS NULL AND COALESCE(b.opened_at, p.created_at) > v_from)
            OR (x.pool_id IS NOT NULL
                AND (x.absorbed_to IS DISTINCT FROM CASE WHEN b.opened_at < v_horizon THEN b.opened_at END
                     OR p.id IN (SELECT m.pool_id FROM moved m)))
        -- MATERIALIZED: without it the planner ran the sums below for all 8,570
        -- pools (21 s from disk) and only then kept the 23 that changed.
      ), need AS MATERIALIZED (
        SELECT o.*,
               CASE WHEN o.kept THEN v_through ELSE '-infinity'::timestamptz END AS read_from,
               CASE WHEN o.opened_at < v_horizon THEN o.opened_at END AS settled_at
          FROM late o
      ), sums AS (
        -- One keyed read per pool that needs it, and none for the others. The
        -- legs an opening absorbed, (epoch, opening], are kept once the
        -- opening is older than the horizon and read again only if it moves.
        SELECT n.pool_id, COALESCE(si.amount, 0) AS seeded, COALESCE(so.amount, 0) AS burned,
               CASE WHEN n.settled_at IS NULL THEN NULL
                    WHEN n.kept_absorbed_to IS NOT DISTINCT FROM n.settled_at THEN n.kept_absorbed
                    ELSE COALESCE(ai.amount, 0) - COALESCE(ao.amount, 0) END AS absorbed,
               n.settled_at AS absorbed_to
          FROM need n
          CROSS JOIN LATERAL (SELECT sum(l.amount) AS amount FROM public.chip_ledger l
                               WHERE l.to_entity_id = n.pool_id AND l.to_type = 'bbj_pool'
                                 AND l.category <> 'bbj_contribution'
                                 AND l.created_at > v_from AND l.created_at >= n.read_from
                                 AND l.created_at < v_horizon) si
          CROSS JOIN LATERAL (SELECT sum(l.amount) AS amount FROM public.chip_ledger l
                               WHERE l.from_entity_id = n.pool_id AND l.from_type = 'bbj_pool'
                                 AND l.category NOT IN ('bbj_payout', 'promo')
                                 AND l.created_at > v_from AND l.created_at >= n.read_from
                                 AND l.created_at < v_horizon) so
          CROSS JOIN LATERAL (SELECT sum(l.amount) AS amount FROM public.chip_ledger l
                               WHERE n.kept_absorbed_to IS DISTINCT FROM n.settled_at
                                 AND l.to_entity_id = n.pool_id AND l.to_type = 'bbj_pool'
                                 AND l.created_at > v_from AND l.created_at <= n.settled_at) ai
          CROSS JOIN LATERAL (SELECT sum(l.amount) AS amount FROM public.chip_ledger l
                               WHERE n.kept_absorbed_to IS DISTINCT FROM n.settled_at
                                 AND l.from_entity_id = n.pool_id AND l.from_type = 'bbj_pool'
                                 AND l.created_at > v_from AND l.created_at <= n.settled_at) ao
      )
      INSERT INTO public.ca_ledger_audit_bbj_pool AS t (pool_id, seeded, burned, absorbed, absorbed_to)
      SELECT s.pool_id, s.seeded, s.burned, s.absorbed, s.absorbed_to FROM sums s
      ON CONFLICT (pool_id) DO UPDATE
        SET seeded = t.seeded + EXCLUDED.seeded, burned = t.burned + EXCLUDED.burned,
            absorbed = EXCLUDED.absorbed, absorbed_to = EXCLUDED.absorbed_to;

      UPDATE public.ca_ledger_audit_marks
         SET through_at = v_horizon, to_total = to_total + v_to, from_total = from_total + v_out,
             legs = legs + v_n, advanced_at = now()
       WHERE metric = 'bbj_epoch';
      v_report := v_report || jsonb_build_object('bbj_epoch', jsonb_build_object('through', v_horizon, 'legs', v_n));
    END IF;
  END IF;

  RETURN v_report;
END;
$function$;
ALTER FUNCTION public.fn_ca_ledger_audit_checkpoint_advance() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.fn_ca_ledger_audit_checkpoint_advance() FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.fn_union_house_club_stamp_check()
 RETURNS bigint
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  /* ONLY OPEN TABLES ARE READ (2026-12-30). The union house club has 955,606
     closed tables and the check read each one every hour. IS NOT TRUE and
     <> 'closed' are the same tests as before, written the way
     idx_tables_open_by_club states them, so the closed tables are never read. */
  SELECT count(*)
    FROM (
      SELECT t.id FROM tables t JOIN clubs c ON c.id = t.club_id
       WHERE COALESCE(c.is_union,false) AND c.union_id IS NOT NULL
         AND t.union_id IS NULL AND COALESCE(t.is_private,false) = false
         AND t.is_deleted IS NOT TRUE
         AND t.status <> 'closed' AND t.status <> 'deleted'
      UNION ALL
      SELECT tr.id FROM tournaments tr JOIN clubs c ON c.id = tr.club_id
       WHERE COALESCE(c.is_union,false) AND c.union_id IS NOT NULL
         AND tr.union_id IS NULL AND COALESCE(tr.is_private,false) = false
         AND tr.status IN ('ANNOUNCED','SCHEDULED','REGISTERING','LATE_REG','RUNNING')
    ) x;
$function$;
ALTER FUNCTION public.fn_union_house_club_stamp_check() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.fn_union_house_club_stamp_check() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_union_house_club_stamp_check() TO service_role;

-- @probe-for: public.fn_ca_ledger_audit_checkpoint_advance
-- @probe-for: public.fn_union_house_club_stamp_check
DO $probe$
BEGIN
  PERFORM public.fn_ca_ledger_audit_checkpoint_advance();
  PERFORM public.fn_union_house_club_stamp_check();
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
