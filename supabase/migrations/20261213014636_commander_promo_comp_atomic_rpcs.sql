-- @live-proof: (SELECT count(*) = 3 AND bool_and(NOT p.prosecdef AND 'search_path=pg_catalog, public' = ANY (COALESCE(p.proconfig, ARRAY[]::text[])) AND has_function_privilege('service_role', p.oid, 'EXECUTE') AND NOT has_function_privilege('anon', p.oid, 'EXECUTE') AND NOT has_function_privilege('authenticated', p.oid, 'EXECUTE')) FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'public' AND ((p.proname = 'fn_commander_comp_liability_aging' AND pg_catalog.pg_get_function_identity_arguments(p.oid) = 'p_venue_id integer, p_expiry_days integer, p_warning_days integer, p_now timestamp with time zone, p_member_limit integer') OR (p.proname = 'fn_commander_jackpot_ledger_mutate' AND pg_catalog.pg_get_function_identity_arguments(p.oid) = 'p_venue_id integer, p_pool_key text, p_entry_type text, p_amount_cents bigint, p_notes text, p_created_by text, p_backup_pool_key text, p_seed_amount_cents bigint, p_cage_player_name text, p_cage_processed_by uuid, p_cage_idempotency_key text, p_tax_player_id uuid, p_tax_event_date date, p_tax_threshold numeric, p_tax_notes text, p_now timestamp with time zone') OR (p.proname = 'fn_commander_promo_payout_atomic' AND pg_catalog.pg_get_function_identity_arguments(p.oid) = 'p_venue_id integer, p_source_kind text, p_record_id uuid, p_action text, p_prize_amount numeric, p_player_name text, p_player_id uuid, p_table_number integer, p_promotion_id uuid, p_staff_id uuid, p_staff_name text, p_notes text, p_metadata jsonb, p_cage_idempotency_key text, p_tax_event_type text, p_tax_event_date date, p_tax_threshold numeric, p_print_payload jsonb, p_now timestamp with time zone')))
-- 20261213014636_commander_promo_comp_atomic_rpcs
--
-- Reserved by scripts/reserve-migration-version.sh on 2026-12-13 01:46:36 UTC.
--
-- Why:
--   Phase 4 of Club Commander hardening replaces multi-step API-tier scans and
--   non-atomic multi-table payout mutations with single-round-trip, locked
--   PostgreSQL RPCs:
--   1. pages/api/comps/expiry.js previously paged up to 50,000 members and
--      200,000 commander_member_comp_log rows into Node.js to compute comp
--      inactivity aging, risking truncation on high-volume venues.
--   2. pages/api/promotions/jackpot-ledger.js previously wrote jackpot ledger
--      rows, backup auto-seed transfers, cage cash_out rows, and W-2G draft
--      tax events across separate HTTP calls without a single DB transaction.
--   3. pages/api/high-hands/[id].js and pages/api/promotions/[id]/awards/[awardId].js
--      previously updated the winning row, inserted/voided cage payouts,
--      drafted/voided W-2G tax events, and enqueued thermal print jobs across
--      separate round trips where partial failures could leave split state.
--
-- What this changes:
--   1. Adds public.fn_commander_comp_liability_aging(...) STABLE SECURITY
--      INVOKER RPC matching summarizeCompLiabilityAging() in Commander
--      src/lib/commander/compExpiry.js field-for-field and bucket-for-bucket.
--   2. Adds public.fn_commander_jackpot_ledger_mutate(...) SECURITY INVOKER
--      RPC serialized per venue via pg_advisory_xact_lock with atomic backup
--      auto-seed transfer + house top-up, idempotent cage cash_out insert, and
--      idempotent W-2G tax event draft insert.
--   3. Adds public.fn_commander_promo_payout_atomic(...) SECURITY INVOKER RPC
--      locking the target high hand or promotion award FOR UPDATE, enforcing
--      status transitions, and atomically handling pay and void side effects
--      across commander_cash_transactions, commander_tax_events, and
--      commander_print_jobs.
--   4. Enforces Law 10.5 least privilege (REVOKE ALL FROM PUBLIC, anon,
--      authenticated; GRANT EXECUTE TO service_role) and proves all three RPCs
--      under SET LOCAL ROLE service_role via unwound probe-unwind blocks.

BEGIN;

SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

-- ============================================================================
-- 1. public.fn_commander_comp_liability_aging
-- ============================================================================
CREATE OR REPLACE FUNCTION public.fn_commander_comp_liability_aging(
  p_venue_id integer,
  p_expiry_days integer DEFAULT 0,
  p_warning_days integer DEFAULT 14,
  p_now timestamptz DEFAULT now(),
  p_member_limit integer DEFAULT 100
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = pg_catalog, public
SET lock_timeout = '2s'
SET statement_timeout = '8s'
AS $fn$
DECLARE
  v_expiry_days integer;
  v_warning_days integer;
  v_now timestamptz;
  v_limit integer;
  v_result jsonb;
BEGIN
  IF p_venue_id IS NULL THEN
    RAISE EXCEPTION 'fn_commander_comp_liability_aging: p_venue_id is required'
      USING ERRCODE = '22023';
  END IF;

  IF p_expiry_days IS NOT NULL AND p_expiry_days < 0 THEN
    RAISE EXCEPTION 'fn_commander_comp_liability_aging: p_expiry_days must be >= 0'
      USING ERRCODE = '22023';
  END IF;

  IF p_warning_days IS NOT NULL AND p_warning_days < 0 THEN
    RAISE EXCEPTION 'fn_commander_comp_liability_aging: p_warning_days must be >= 0'
      USING ERRCODE = '22023';
  END IF;

  v_expiry_days := COALESCE(p_expiry_days, 0);
  v_warning_days := COALESCE(p_warning_days, 14);
  v_now := COALESCE(p_now, now());
  v_limit := LEAST(GREATEST(COALESCE(p_member_limit, 100), 0), 500);

  WITH last_logs AS (
    SELECT
      l.member_id,
      MAX(l.created_at) AS last_log_at
    FROM public.commander_member_comp_log l
    WHERE l.venue_id = p_venue_id
      AND COALESCE(l.type, '') NOT IN ('void', 'expired')
      AND l.created_at IS NOT NULL
    GROUP BY l.member_id
  ),
  base AS (
    SELECT
      m.id,
      m.user_id,
      COALESCE(m.first_name, '') AS first_name,
      COALESCE(m.last_name, '') AS last_name,
      COALESCE(
        NULLIF(btrim(COALESCE(m.first_name, '') || ' ' || COALESCE(m.last_name, '')), ''),
        'Member'
      ) AS member_name,
      NULLIF(m.member_number, '') AS member_number,
      NULLIF(m.email, '') AS email,
      NULLIF(m.phone, '') AS phone,
      round(COALESCE(m.comp_balance, 0), 2) AS comp_balance,
      COALESCE(GREATEST(m.last_visit, ll.last_log_at), m.created_at) AS last_activity_at
    FROM public.commander_members m
    LEFT JOIN last_logs ll
      ON ll.member_id = m.id
    WHERE m.venue_id = p_venue_id
      AND COALESCE(m.comp_balance, 0) > 0
      AND round(COALESCE(m.comp_balance, 0), 2) > 0
  ),
  aged AS (
    SELECT
      b.id,
      b.user_id,
      b.first_name,
      b.last_name,
      b.member_name,
      b.member_number,
      b.email,
      b.phone,
      b.comp_balance,
      b.last_activity_at,
      CASE
        WHEN b.last_activity_at IS NOT NULL THEN
          GREATEST(0, floor(extract(epoch FROM (v_now - b.last_activity_at)) / 86400.0)::integer)
        ELSE 0
      END AS inactive_days
    FROM base b
  ),
  classified AS (
    SELECT
      a.id,
      a.user_id,
      a.first_name,
      a.last_name,
      a.member_name,
      a.member_number,
      a.email,
      a.phone,
      a.comp_balance,
      a.last_activity_at,
      a.inactive_days,
      CASE
        WHEN v_expiry_days > 0 AND a.last_activity_at IS NOT NULL THEN
          GREATEST(0, v_expiry_days - a.inactive_days)
        ELSE NULL::integer
      END AS days_until_expiry,
      (
        v_expiry_days > 0
        AND a.last_activity_at IS NOT NULL
        AND (v_expiry_days - a.inactive_days) <= 0
      ) AS eligible_for_expiry,
      (
        v_expiry_days > 0
        AND a.last_activity_at IS NOT NULL
        AND (v_expiry_days - a.inactive_days) > 0
        AND (v_expiry_days - a.inactive_days) <= v_warning_days
      ) AS expiring_soon,
      CASE
        WHEN v_expiry_days > 0 AND a.last_activity_at IS NOT NULL AND (v_expiry_days - a.inactive_days) <= 0 THEN
          'eligible_for_expiry'
        WHEN v_expiry_days > 0 AND a.last_activity_at IS NOT NULL AND (v_expiry_days - a.inactive_days) <= v_warning_days THEN
          'expiring_soon'
        ELSE 'active'
      END AS status
    FROM aged a
  ),
  summary AS (
    SELECT
      round(COALESCE(SUM(c.comp_balance), 0), 2) AS total_liability,
      COUNT(*)::integer AS active_member_count,
      COUNT(*) FILTER (WHERE c.expiring_soon)::integer AS expiring_soon_count,
      round(COALESCE(SUM(c.comp_balance) FILTER (WHERE c.expiring_soon), 0), 2) AS expiring_soon_amount,
      COUNT(*) FILTER (WHERE c.eligible_for_expiry)::integer AS eligible_expiry_count,
      round(COALESCE(SUM(c.comp_balance) FILTER (WHERE c.eligible_for_expiry), 0), 2) AS eligible_expiry_amount,
      round(COALESCE(SUM(c.comp_balance) FILTER (WHERE c.inactive_days < 30), 0), 2) AS under_30,
      round(COALESCE(SUM(c.comp_balance) FILTER (WHERE c.inactive_days >= 30 AND c.inactive_days < 90), 0), 2) AS days_30_89,
      round(COALESCE(SUM(c.comp_balance) FILTER (WHERE c.inactive_days >= 90 AND c.inactive_days < 180), 0), 2) AS days_90_179,
      round(COALESCE(SUM(c.comp_balance) FILTER (WHERE c.inactive_days >= 180), 0), 2) AS days_180_plus
    FROM classified c
  ),
  expiring_top AS (
    SELECT
      jsonb_build_object(
        'id', c.id,
        'user_id', c.user_id,
        'first_name', c.first_name,
        'last_name', c.last_name,
        'member_name', c.member_name,
        'member_number', c.member_number,
        'email', c.email,
        'phone', c.phone,
        'comp_balance', c.comp_balance,
        'last_activity_at', CASE
          WHEN c.last_activity_at IS NOT NULL THEN
            to_char(c.last_activity_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
          ELSE NULL
        END,
        'inactive_days', c.inactive_days,
        'days_until_expiry', c.days_until_expiry,
        'status', c.status,
        'eligible_for_expiry', c.eligible_for_expiry,
        'expiring_soon', c.expiring_soon
      ) AS item,
      COALESCE(c.days_until_expiry, 9999) AS sort_days,
      c.comp_balance AS sort_balance,
      c.id AS sort_id
    FROM classified c
    WHERE c.expiring_soon
    ORDER BY COALESCE(c.days_until_expiry, 9999) ASC, c.comp_balance DESC, c.id ASC
    LIMIT v_limit
  ),
  eligible_top AS (
    SELECT
      jsonb_build_object(
        'id', c.id,
        'user_id', c.user_id,
        'first_name', c.first_name,
        'last_name', c.last_name,
        'member_name', c.member_name,
        'member_number', c.member_number,
        'email', c.email,
        'phone', c.phone,
        'comp_balance', c.comp_balance,
        'last_activity_at', CASE
          WHEN c.last_activity_at IS NOT NULL THEN
            to_char(c.last_activity_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
          ELSE NULL
        END,
        'inactive_days', c.inactive_days,
        'days_until_expiry', c.days_until_expiry,
        'status', c.status,
        'eligible_for_expiry', c.eligible_for_expiry,
        'expiring_soon', c.expiring_soon
      ) AS item,
      c.comp_balance AS sort_balance,
      c.inactive_days AS sort_inactive,
      c.id AS sort_id
    FROM classified c
    WHERE c.eligible_for_expiry
    ORDER BY c.comp_balance DESC, c.inactive_days DESC, c.id ASC
    LIMIT v_limit
  )
  SELECT jsonb_build_object(
    'policy', jsonb_build_object(
      'comp_expiry_days', v_expiry_days,
      'comp_expiry_warning_days', v_warning_days
    ),
    'total_liability', s.total_liability,
    'active_member_count', s.active_member_count,
    'expiring_soon_count', s.expiring_soon_count,
    'expiring_soon_amount', s.expiring_soon_amount,
    'eligible_expiry_count', s.eligible_expiry_count,
    'eligible_expiry_amount', s.eligible_expiry_amount,
    'aging_buckets', jsonb_build_object(
      'under_30', s.under_30,
      'days_30_89', s.days_30_89,
      'days_90_179', s.days_90_179,
      'days_180_plus', s.days_180_plus
    ),
    'expiring_soon_members', COALESCE(
      (SELECT jsonb_agg(et.item ORDER BY et.sort_days ASC, et.sort_balance DESC, et.sort_id ASC) FROM expiring_top et),
      '[]'::jsonb
    ),
    'eligible_members', COALESCE(
      (SELECT jsonb_agg(el.item ORDER BY el.sort_balance DESC, el.sort_inactive DESC, el.sort_id ASC) FROM eligible_top el),
      '[]'::jsonb
    ),
    'truncated', false,
    'truncated_members', false,
    'truncated_logs', false,
    'member_limit', v_limit,
    'source', 'rpc'
  )
  INTO v_result
  FROM summary s;

  RETURN v_result;
END $fn$;

REVOKE ALL ON FUNCTION public.fn_commander_comp_liability_aging(integer, integer, integer, timestamptz, integer)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_commander_comp_liability_aging(integer, integer, integer, timestamptz, integer)
  TO service_role;

COMMENT ON FUNCTION public.fn_commander_comp_liability_aging(integer, integer, integer, timestamptz, integer) IS
  'Law-10.5 service-role-only STABLE SECURITY INVOKER RPC computing venue comp liability aging buckets, totals, expiring-soon roster, and eligible-for-expiry roster matching Commander src/lib/commander/compExpiry.js.';

-- ============================================================================
-- 2. public.fn_commander_jackpot_ledger_mutate
-- ============================================================================
CREATE OR REPLACE FUNCTION public.fn_commander_jackpot_ledger_mutate(
  p_venue_id integer,
  p_pool_key text,
  p_entry_type text,
  p_amount_cents bigint,
  p_notes text DEFAULT NULL,
  p_created_by text DEFAULT NULL,
  p_backup_pool_key text DEFAULT NULL,
  p_seed_amount_cents bigint DEFAULT 0,
  p_cage_player_name text DEFAULT NULL,
  p_cage_processed_by uuid DEFAULT NULL,
  p_cage_idempotency_key text DEFAULT NULL,
  p_tax_player_id uuid DEFAULT NULL,
  p_tax_event_date date DEFAULT NULL,
  p_tax_threshold numeric DEFAULT 600,
  p_tax_notes text DEFAULT NULL,
  p_now timestamptz DEFAULT now()
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, public
SET lock_timeout = '2s'
SET statement_timeout = '8s'
AS $fn$
DECLARE
  v_pool_key text;
  v_entry_type text;
  v_notes text;
  v_created_by text;
  v_backup_pool_key text;
  v_cage_idem text;
  v_tax_notes text;
  v_now timestamptz;
  v_write_now timestamptz;
  v_pool_last_at timestamptz := NULL;
  v_backup_last_at timestamptz := NULL;
  v_seed_cents bigint;
  v_tax_threshold numeric;
  v_tax_event_date date;
  v_current_balance_cents bigint := 0;
  v_after_primary_cents bigint := 0;
  v_pool_balance_cents bigint := 0;
  v_backup_balance_cents bigint := NULL;
  v_backup_transfer_cents bigint := 0;
  v_house_topup_cents bigint := 0;
  v_amount_dollars numeric := 0;
  v_entry public.commander_jackpot_ledger;
  v_transfer_out_id uuid := NULL;
  v_seed_in_id uuid := NULL;
  v_house_topup_id uuid := NULL;
  v_backup_auto_seed jsonb := NULL;
  v_cage_tx_id uuid := NULL;
  v_cage_existing_venue_id integer := NULL;
  v_cage_existing_type text := NULL;
  v_cage_existing_amount numeric := NULL;
  v_cage_recorded boolean := false;
  v_tax_event_id uuid := NULL;
BEGIN
  SET LOCAL lock_timeout = '2s';
  SET LOCAL statement_timeout = '8s';

  IF p_venue_id IS NULL THEN
    RAISE EXCEPTION 'fn_commander_jackpot_ledger_mutate: p_venue_id is required'
      USING ERRCODE = '22023';
  END IF;

  v_pool_key := btrim(COALESCE(p_pool_key, ''));
  IF v_pool_key = '' THEN
    RAISE EXCEPTION 'fn_commander_jackpot_ledger_mutate: p_pool_key is required'
      USING ERRCODE = '22023';
  END IF;

  v_entry_type := lower(btrim(COALESCE(p_entry_type, '')));
  IF v_entry_type NOT IN ('drop', 'payout', 'seed_in', 'adjustment') THEN
    RAISE EXCEPTION 'fn_commander_jackpot_ledger_mutate: invalid p_entry_type %',
      COALESCE(p_entry_type, '<null>')
      USING ERRCODE = '22023';
  END IF;

  IF p_amount_cents IS NULL THEN
    RAISE EXCEPTION 'fn_commander_jackpot_ledger_mutate: p_amount_cents is required'
      USING ERRCODE = '22023';
  END IF;

  IF v_entry_type IN ('drop', 'payout', 'seed_in') AND p_amount_cents <= 0 THEN
    RAISE EXCEPTION 'fn_commander_jackpot_ledger_mutate: p_amount_cents must be positive for %',
      v_entry_type
      USING ERRCODE = '22023';
  END IF;

  IF v_entry_type = 'adjustment' AND p_amount_cents = 0 THEN
    RAISE EXCEPTION 'fn_commander_jackpot_ledger_mutate: p_amount_cents must be non-zero for adjustment'
      USING ERRCODE = '22023';
  END IF;

  v_seed_cents := COALESCE(p_seed_amount_cents, 0);
  IF v_seed_cents < 0 THEN
    RAISE EXCEPTION 'fn_commander_jackpot_ledger_mutate: p_seed_amount_cents must be >= 0'
      USING ERRCODE = '22023';
  END IF;

  v_tax_threshold := COALESCE(p_tax_threshold, 600);
  IF v_tax_threshold < 0 THEN
    RAISE EXCEPTION 'fn_commander_jackpot_ledger_mutate: p_tax_threshold must be >= 0'
      USING ERRCODE = '22023';
  END IF;

  v_notes := NULLIF(btrim(COALESCE(p_notes, '')), '');
  v_created_by := NULLIF(btrim(COALESCE(p_created_by, '')), '');
  v_backup_pool_key := NULLIF(btrim(COALESCE(p_backup_pool_key, '')), '');
  v_cage_idem := NULLIF(btrim(COALESCE(p_cage_idempotency_key, '')), '');
  v_tax_notes := NULLIF(btrim(COALESCE(p_tax_notes, '')), '');
  v_now := COALESCE(p_now, now());

  IF v_entry_type = 'payout' AND v_seed_cents > 0 AND v_backup_pool_key IS NOT NULL AND v_backup_pool_key = v_pool_key THEN
    RAISE EXCEPTION 'fn_commander_jackpot_ledger_mutate: p_backup_pool_key must differ from p_pool_key'
      USING ERRCODE = '22023';
  END IF;

  -- Serialize all jackpot pool ledger mutations for this venue inside this transaction.
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('commander_jackpot_ledger:' || p_venue_id::text, 0)
  );

  SELECT l.balance_after_cents, l.created_at
    INTO v_current_balance_cents, v_pool_last_at
    FROM public.commander_jackpot_ledger l
   WHERE l.venue_id = p_venue_id
     AND l.pool_key = v_pool_key
   ORDER BY l.created_at DESC, l.id DESC
   LIMIT 1;
  v_current_balance_cents := COALESCE(v_current_balance_cents, 0);

  IF v_backup_pool_key IS NOT NULL THEN
    SELECT l.balance_after_cents, l.created_at
      INTO v_backup_balance_cents, v_backup_last_at
      FROM public.commander_jackpot_ledger l
     WHERE l.venue_id = p_venue_id
       AND l.pool_key = v_backup_pool_key
     ORDER BY l.created_at DESC, l.id DESC
     LIMIT 1;
    v_backup_balance_cents := GREATEST(0::bigint, COALESCE(v_backup_balance_cents, 0));
  END IF;

  -- Guarantee strictly monotonic ledger timestamps under the venue lock so
  -- lock-wait inversion or +2ms auto-seed entries never mask a later mutation.
  v_write_now := GREATEST(
    v_now,
    COALESCE(v_pool_last_at + interval '1 millisecond', v_now),
    COALESCE(v_backup_last_at + interval '1 millisecond', v_now)
  );

  IF v_entry_type = 'payout' THEN
    v_after_primary_cents := v_current_balance_cents - p_amount_cents;
  ELSE
    v_after_primary_cents := v_current_balance_cents + p_amount_cents;
  END IF;

  IF v_after_primary_cents < 0 THEN
    RAISE EXCEPTION 'fn_commander_jackpot_ledger_mutate: resulting balance cannot be negative for pool % (current %, change %)',
      v_pool_key, v_current_balance_cents, p_amount_cents
      USING ERRCODE = 'P0001';
  END IF;

  INSERT INTO public.commander_jackpot_ledger
    (venue_id, pool_key, entry_type, amount_cents, balance_after_cents, notes, created_by, created_at)
  VALUES
    (p_venue_id, v_pool_key, v_entry_type, p_amount_cents, v_after_primary_cents,
     v_notes, v_created_by, v_write_now)
  RETURNING * INTO v_entry;

  v_pool_balance_cents := v_after_primary_cents;

  IF v_entry_type = 'payout' THEN
    v_amount_dollars := round(p_amount_cents / 100.0, 2);

    IF v_seed_cents > 0 THEN
      IF v_backup_pool_key IS NOT NULL THEN
        v_backup_transfer_cents := LEAST(v_seed_cents, COALESCE(v_backup_balance_cents, 0));
      ELSE
        v_backup_transfer_cents := 0;
      END IF;

      IF v_backup_transfer_cents > 0 THEN
        v_backup_balance_cents := v_backup_balance_cents - v_backup_transfer_cents;
        v_pool_balance_cents := v_pool_balance_cents + v_backup_transfer_cents;

        INSERT INTO public.commander_jackpot_ledger
          (venue_id, pool_key, entry_type, amount_cents, balance_after_cents, notes, created_by, created_at)
        VALUES
          (p_venue_id, v_backup_pool_key, 'transfer_out', v_backup_transfer_cents, v_backup_balance_cents,
           'Auto-Seed Transfer Out To ' || v_pool_key, v_created_by, v_write_now + interval '1 millisecond')
        RETURNING id INTO v_transfer_out_id;

        INSERT INTO public.commander_jackpot_ledger
          (venue_id, pool_key, entry_type, amount_cents, balance_after_cents, notes, created_by, created_at)
        VALUES
          (p_venue_id, v_pool_key, 'seed_in', v_backup_transfer_cents, v_pool_balance_cents,
           'Auto-Seeded From ' || v_backup_pool_key, v_created_by, v_write_now + interval '1 millisecond')
        RETURNING id INTO v_seed_in_id;
      END IF;

      v_house_topup_cents := v_seed_cents - v_backup_transfer_cents;
      IF v_house_topup_cents > 0 THEN
        v_pool_balance_cents := v_pool_balance_cents + v_house_topup_cents;

        INSERT INTO public.commander_jackpot_ledger
          (venue_id, pool_key, entry_type, amount_cents, balance_after_cents, notes, created_by, created_at)
        VALUES
          (p_venue_id, v_pool_key, 'seed_in', v_house_topup_cents, v_pool_balance_cents,
           CASE
             WHEN v_backup_pool_key IS NOT NULL THEN
               'House Top-Up Seed After Backup (' || v_backup_pool_key || ')'
             ELSE 'House Seed In'
           END,
           v_created_by, v_write_now + interval '2 milliseconds')
        RETURNING id INTO v_house_topup_id;
      END IF;

      v_backup_auto_seed := jsonb_build_object(
        'seeded', (v_backup_transfer_cents > 0 OR v_house_topup_cents > 0),
        'requested_seed_cents', v_seed_cents,
        'backup_pool_key', v_backup_pool_key,
        'main_pool_key', v_pool_key,
        'backup_transfer_cents', v_backup_transfer_cents,
        'house_topup_cents', v_house_topup_cents,
        'transfer_amount', round(v_backup_transfer_cents / 100.0, 2),
        'house_topup_amount', round(v_house_topup_cents / 100.0, 2),
        'backup_balance_cents', v_backup_balance_cents,
        'main_balance_cents', v_pool_balance_cents,
        'backup_balance_after', CASE
          WHEN v_backup_balance_cents IS NOT NULL THEN round(v_backup_balance_cents / 100.0, 2)
          ELSE NULL
        END,
        'main_balance_after', round(v_pool_balance_cents / 100.0, 2),
        'transfer_out_entry_id', v_transfer_out_id,
        'seed_in_entry_id', v_seed_in_id,
        'house_topup_entry_id', v_house_topup_id
      );
    END IF;

    IF v_cage_idem IS NOT NULL THEN
      INSERT INTO public.commander_cash_transactions
        (venue_id, player_name, type, amount, payment_method, processed_by, notes, idempotency_key, created_at)
      VALUES
        (p_venue_id,
         left(COALESCE(NULLIF(btrim(COALESCE(p_cage_player_name, '')), ''), 'Jackpot Winner'), 120),
         'cash_out',
         v_amount_dollars,
         'cash',
         p_cage_processed_by,
         left('[PROMO PAYOUT] ' || COALESCE(v_notes, v_pool_key), 500),
         v_cage_idem,
         v_now)
      ON CONFLICT (idempotency_key) WHERE idempotency_key IS NOT NULL DO NOTHING
      RETURNING id INTO v_cage_tx_id;

      IF v_cage_tx_id IS NULL THEN
        SELECT ct.id, ct.venue_id, ct.type, ct.amount
          INTO v_cage_tx_id, v_cage_existing_venue_id, v_cage_existing_type, v_cage_existing_amount
          FROM public.commander_cash_transactions ct
         WHERE ct.idempotency_key = v_cage_idem
         LIMIT 1;

        IF v_cage_tx_id IS NULL
           OR v_cage_existing_venue_id IS DISTINCT FROM p_venue_id
           OR v_cage_existing_type IS DISTINCT FROM 'cash_out'
           OR round(COALESCE(v_cage_existing_amount, 0), 2) IS DISTINCT FROM v_amount_dollars THEN
          RAISE EXCEPTION 'fn_commander_jackpot_ledger_mutate: idempotency_key conflict'
            USING ERRCODE = '23505';
        END IF;
      END IF;
      v_cage_recorded := (v_cage_tx_id IS NOT NULL);
    END IF;

    IF p_tax_player_id IS NOT NULL AND (p_amount_cents / 100.0) >= v_tax_threshold THEN
      v_tax_event_date := COALESCE(p_tax_event_date, (v_now AT TIME ZONE 'UTC')::date);

      IF v_tax_notes IS NOT NULL THEN
        SELECT te.id
          INTO v_tax_event_id
          FROM public.commander_tax_events te
         WHERE te.venue_id = p_venue_id
           AND te.player_id = p_tax_player_id
           AND te.event_type = 'jackpot'
           AND te.event_date = v_tax_event_date
           AND te.notes = v_tax_notes
         ORDER BY te.created_at DESC
         LIMIT 1;
      ELSE
        SELECT te.id
          INTO v_tax_event_id
          FROM public.commander_tax_events te
         WHERE te.venue_id = p_venue_id
           AND te.player_id = p_tax_player_id
           AND te.event_type = 'jackpot'
           AND te.event_date = v_tax_event_date
           AND te.gross_amount = v_amount_dollars
           AND te.notes IS NULL
           AND te.created_at = v_now
         ORDER BY te.created_at DESC
         LIMIT 1;
      END IF;

      IF v_tax_event_id IS NULL THEN
        INSERT INTO public.commander_tax_events
          (venue_id, player_id, event_type, event_date, gross_amount, buy_in, net_amount,
           withholding_required, withholding_amount, w2g_generated, notes, created_at)
        VALUES
          (p_venue_id, p_tax_player_id, 'jackpot', v_tax_event_date, v_amount_dollars, 0, v_amount_dollars,
           false, 0, false, v_tax_notes, v_now)
        RETURNING id INTO v_tax_event_id;
      END IF;
    END IF;
  END IF;

  RETURN jsonb_build_object(
    'entry', to_jsonb(v_entry),
    'backup_auto_seed', v_backup_auto_seed,
    'cage_recorded', v_cage_recorded,
    'cage_tx_id', v_cage_tx_id,
    'tax_event_id', v_tax_event_id,
    'pool_balance_cents', v_pool_balance_cents,
    'backup_balance_cents', v_backup_balance_cents
  );
END $fn$;

REVOKE ALL ON FUNCTION public.fn_commander_jackpot_ledger_mutate(integer, text, text, bigint, text, text, text, bigint, text, uuid, text, uuid, date, numeric, text, timestamptz)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_commander_jackpot_ledger_mutate(integer, text, text, bigint, text, text, text, bigint, text, uuid, text, uuid, date, numeric, text, timestamptz)
  TO service_role;

COMMENT ON FUNCTION public.fn_commander_jackpot_ledger_mutate(integer, text, text, bigint, text, text, text, bigint, text, uuid, text, uuid, date, numeric, text, timestamptz) IS
  'Law-10.5 service-role-only SECURITY INVOKER atomic jackpot pool ledger mutation RPC. Serializes per-venue writes via pg_advisory_xact_lock, enforces non-negative pool balances, atomically handles backup auto-seed transfer and house top-up, and idempotently records cage cash_out and W-2G draft tax events.';

-- ============================================================================
-- 3. public.fn_commander_promo_payout_atomic
-- ============================================================================
CREATE OR REPLACE FUNCTION public.fn_commander_promo_payout_atomic(
  p_venue_id integer,
  p_source_kind text,
  p_record_id uuid,
  p_action text,
  p_prize_amount numeric DEFAULT NULL,
  p_player_name text DEFAULT NULL,
  p_player_id uuid DEFAULT NULL,
  p_table_number integer DEFAULT NULL,
  p_promotion_id uuid DEFAULT NULL,
  p_staff_id uuid DEFAULT NULL,
  p_staff_name text DEFAULT NULL,
  p_notes text DEFAULT NULL,
  p_metadata jsonb DEFAULT NULL,
  p_cage_idempotency_key text DEFAULT NULL,
  p_tax_event_type text DEFAULT NULL,
  p_tax_event_date date DEFAULT NULL,
  p_tax_threshold numeric DEFAULT 600,
  p_print_payload jsonb DEFAULT NULL,
  p_now timestamptz DEFAULT now()
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, public
SET lock_timeout = '2s'
SET statement_timeout = '8s'
AS $fn$
DECLARE
  v_source_kind text;
  v_action text;
  v_now timestamptz;
  v_now_iso text;
  v_cage_idem text;
  v_effective_cage_idem text;
  v_tax_threshold numeric;
  v_tax_event_date date;
  v_tax_type text;
  v_tax_notes text;
  v_record_tag text;
  v_source_tag text;
  v_amount numeric := 0;
  v_player_id uuid := NULL;
  v_player_name text := 'Winner';
  v_table_number integer := NULL;
  v_cage_label text := 'Promotion Payout';
  v_hh public.commander_high_hands;
  v_award public.commander_promotion_awards;
  v_record jsonb := NULL;
  v_cage_tx_id uuid := NULL;
  v_cage_existing_venue_id integer := NULL;
  v_cage_existing_type text := NULL;
  v_cage_existing_amount numeric := NULL;
  v_tax_event_id uuid := NULL;
  v_tax_deleted integer := 0;
  v_tax_annotated integer := 0;
  v_tax_voided_count integer := 0;
  v_print_job_id uuid := NULL;
  v_meta_patch jsonb;
BEGIN
  SET LOCAL lock_timeout = '2s';
  SET LOCAL statement_timeout = '8s';

  IF p_venue_id IS NULL OR p_record_id IS NULL THEN
    RAISE EXCEPTION 'fn_commander_promo_payout_atomic: p_venue_id and p_record_id are required'
      USING ERRCODE = '22023';
  END IF;

  v_source_kind := lower(btrim(COALESCE(p_source_kind, '')));
  IF v_source_kind NOT IN ('high_hand', 'award') THEN
    RAISE EXCEPTION 'fn_commander_promo_payout_atomic: invalid p_source_kind %',
      COALESCE(p_source_kind, '<null>')
      USING ERRCODE = '22023';
  END IF;

  v_action := lower(btrim(COALESCE(p_action, '')));
  IF v_action NOT IN ('pay', 'void') THEN
    RAISE EXCEPTION 'fn_commander_promo_payout_atomic: invalid p_action %',
      COALESCE(p_action, '<null>')
      USING ERRCODE = '22023';
  END IF;

  IF p_prize_amount IS NOT NULL AND p_prize_amount < 0 THEN
    RAISE EXCEPTION 'fn_commander_promo_payout_atomic: p_prize_amount must be >= 0'
      USING ERRCODE = '22023';
  END IF;

  v_tax_threshold := COALESCE(p_tax_threshold, 600);
  IF v_tax_threshold < 0 THEN
    RAISE EXCEPTION 'fn_commander_promo_payout_atomic: p_tax_threshold must be >= 0'
      USING ERRCODE = '22023';
  END IF;

  IF p_metadata IS NOT NULL AND jsonb_typeof(p_metadata) <> 'object' THEN
    RAISE EXCEPTION 'fn_commander_promo_payout_atomic: p_metadata must be a JSON object'
      USING ERRCODE = '22023';
  END IF;

  v_now := COALESCE(p_now, now());
  v_now_iso := to_char(v_now AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');
  v_cage_idem := NULLIF(btrim(COALESCE(p_cage_idempotency_key, '')), '');
  v_record_tag := '[RECORD_ID:' || p_record_id::text || ']';
  v_source_tag := CASE
    WHEN v_source_kind = 'high_hand' THEN '[Source: high-hand:' || p_record_id::text || ']'
    ELSE '[Source: award:' || p_record_id::text || ']'
  END;

  IF v_source_kind = 'high_hand' THEN
    SELECT *
      INTO v_hh
      FROM public.commander_high_hands h
     WHERE h.id = p_record_id
       AND h.venue_id = p_venue_id
     FOR UPDATE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'fn_commander_promo_payout_atomic: high hand % not found for venue %',
        p_record_id, p_venue_id
        USING ERRCODE = 'P0002';
    END IF;

    IF v_action = 'pay' THEN
      IF v_hh.status = 'paid' OR COALESCE(v_hh.notes, '') LIKE '%[PAID%' THEN
        RAISE EXCEPTION 'fn_commander_promo_payout_atomic: high hand % is already paid',
          p_record_id
          USING ERRCODE = 'P0001';
      END IF;
      IF v_hh.status = 'rejected' THEN
        RAISE EXCEPTION 'fn_commander_promo_payout_atomic: rejected high hand % cannot be paid',
          p_record_id
          USING ERRCODE = 'P0001';
      END IF;

      v_amount := round(COALESCE(p_prize_amount, v_hh.prize_amount, 0), 2);
      v_player_name := COALESCE(
        NULLIF(btrim(COALESCE(p_player_name, '')), ''),
        NULLIF(btrim(COALESCE(v_hh.player_name, '')), ''),
        'High Hand Winner'
      );
      v_table_number := COALESCE(p_table_number, v_hh.table_number);
      v_cage_label := 'High Hand' || CASE
        WHEN v_table_number IS NOT NULL AND v_table_number > 0 THEN ' Table ' || v_table_number::text
        ELSE ''
      END;

      UPDATE public.commander_high_hands h
         SET status       = 'paid',
             verified     = true,
             verified_by  = COALESCE(h.verified_by, p_staff_id),
             verified_at  = COALESCE(h.verified_at, v_now),
             prize_amount = v_amount,
             promotion_id = COALESCE(p_promotion_id, h.promotion_id),
             player_name  = COALESCE(NULLIF(btrim(COALESCE(p_player_name, '')), ''), h.player_name),
             player_id    = COALESCE(p_player_id, h.player_id),
             table_number = v_table_number,
             notes        = COALESCE(p_notes, h.notes),
             updated_at   = v_now
       WHERE h.id = p_record_id
         AND h.venue_id = p_venue_id
      RETURNING h.* INTO v_hh;

      v_player_id := v_hh.player_id;
      v_record := to_jsonb(v_hh);
    ELSE
      IF v_hh.status = 'rejected' THEN
        RAISE EXCEPTION 'fn_commander_promo_payout_atomic: high hand % is already rejected',
          p_record_id
          USING ERRCODE = 'P0001';
      END IF;

      UPDATE public.commander_high_hands h
         SET status      = 'rejected',
             verified    = false,
             verified_at = NULL,
             verified_by = NULL,
             notes       = COALESCE(p_notes, h.notes),
             updated_at  = v_now
       WHERE h.id = p_record_id
         AND h.venue_id = p_venue_id
      RETURNING h.* INTO v_hh;

      v_record := to_jsonb(v_hh);
    END IF;
  ELSE
    SELECT *
      INTO v_award
      FROM public.commander_promotion_awards a
     WHERE a.id = p_record_id
       AND a.venue_id = p_venue_id
     FOR UPDATE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'fn_commander_promo_payout_atomic: promotion award % not found for venue %',
        p_record_id, p_venue_id
        USING ERRCODE = 'P0002';
    END IF;

    v_meta_patch := COALESCE(p_metadata, '{}'::jsonb) || jsonb_build_object(
      'updated_by', p_staff_id,
      'updated_at', v_now_iso
    );
    IF NULLIF(btrim(COALESCE(p_staff_name, '')), '') IS NOT NULL THEN
      v_meta_patch := v_meta_patch || jsonb_build_object('updated_by_name', btrim(p_staff_name));
    END IF;

    IF v_action = 'pay' THEN
      IF v_award.status = 'paid' THEN
        RAISE EXCEPTION 'fn_commander_promo_payout_atomic: promotion award % is already paid',
          p_record_id
          USING ERRCODE = 'P0001';
      END IF;
      IF v_award.status = 'void' THEN
        RAISE EXCEPTION 'fn_commander_promo_payout_atomic: void promotion award % cannot be paid',
          p_record_id
          USING ERRCODE = 'P0001';
      END IF;

      v_amount := round(COALESCE(p_prize_amount, v_award.prize_value::numeric, 0), 2);
      v_player_name := COALESCE(
        NULLIF(btrim(COALESCE(p_player_name, '')), ''),
        NULLIF(btrim(COALESCE(v_award.player_name, '')), ''),
        'Promotion Winner'
      );
      v_table_number := p_table_number;
      v_cage_label := COALESCE(
        NULLIF(btrim(COALESCE(v_award.prize_description, '')), ''),
        'Promotion Payout'
      );

      UPDATE public.commander_promotion_awards a
         SET status      = 'paid',
             prize_value = CASE
               WHEN p_prize_amount IS NOT NULL THEN round(p_prize_amount)::integer
               ELSE a.prize_value
             END,
             approved_by = COALESCE(a.approved_by, p_staff_id),
             approved_at = COALESCE(a.approved_at, v_now),
             paid_at     = v_now,
             player_name = COALESCE(NULLIF(btrim(COALESCE(p_player_name, '')), ''), a.player_name),
             player_id   = COALESCE(p_player_id, a.player_id),
             notes       = COALESCE(p_notes, a.notes),
             metadata    = COALESCE(a.metadata, '{}'::jsonb) || v_meta_patch
       WHERE a.id = p_record_id
         AND a.venue_id = p_venue_id
      RETURNING a.* INTO v_award;

      -- Align cage cash_out and W-2G gross amount with the stored integer award prize_value.
      v_amount := round(v_award.prize_value::numeric, 2);
      v_player_id := v_award.player_id;
      v_record := to_jsonb(v_award);
    ELSE
      IF v_award.status = 'void' THEN
        RAISE EXCEPTION 'fn_commander_promo_payout_atomic: promotion award % is already void',
          p_record_id
          USING ERRCODE = 'P0001';
      END IF;

      UPDATE public.commander_promotion_awards a
         SET status   = 'void',
             notes    = COALESCE(p_notes, a.notes),
             metadata = COALESCE(a.metadata, '{}'::jsonb) || v_meta_patch
       WHERE a.id = p_record_id
         AND a.venue_id = p_venue_id
      RETURNING a.* INTO v_award;

      v_record := to_jsonb(v_award);
    END IF;
  END IF;

  IF v_action = 'pay' THEN
    IF v_amount > 0 AND v_cage_idem IS NOT NULL THEN
      INSERT INTO public.commander_cash_transactions
        (venue_id, player_name, table_number, type, amount, payment_method, processed_by, notes, idempotency_key, created_at)
      VALUES
        (p_venue_id,
         left(v_player_name, 120),
         CASE WHEN v_table_number IS NOT NULL AND v_table_number > 0 THEN v_table_number ELSE NULL END,
         'cash_out',
         v_amount,
         'cash',
         p_staff_id,
         left('[PROMO PAYOUT] ' || v_cage_label, 500),
         v_cage_idem,
         v_now)
      ON CONFLICT (idempotency_key) WHERE idempotency_key IS NOT NULL DO NOTHING
      RETURNING id INTO v_cage_tx_id;

      IF v_cage_tx_id IS NULL THEN
        SELECT ct.id, ct.venue_id, ct.type, ct.amount
          INTO v_cage_tx_id, v_cage_existing_venue_id, v_cage_existing_type, v_cage_existing_amount
          FROM public.commander_cash_transactions ct
         WHERE ct.idempotency_key = v_cage_idem
         LIMIT 1;

        IF v_cage_tx_id IS NULL
           OR v_cage_existing_venue_id IS DISTINCT FROM p_venue_id
           OR v_cage_existing_type IS DISTINCT FROM 'cash_out'
           OR round(COALESCE(v_cage_existing_amount, 0), 2) IS DISTINCT FROM v_amount THEN
          RAISE EXCEPTION 'fn_commander_promo_payout_atomic: idempotency_key conflict'
            USING ERRCODE = '23505';
        END IF;
      END IF;
    END IF;

    IF v_player_id IS NOT NULL AND v_amount >= v_tax_threshold THEN
      v_tax_type := COALESCE(
        NULLIF(btrim(COALESCE(p_tax_event_type, '')), ''),
        CASE WHEN v_source_kind = 'high_hand' THEN 'high_hand' ELSE 'promotion' END
      );
      v_tax_event_date := COALESCE(p_tax_event_date, (v_now AT TIME ZONE 'UTC')::date);

      SELECT te.id
        INTO v_tax_event_id
        FROM public.commander_tax_events te
       WHERE te.venue_id = p_venue_id
         AND (
           position(v_record_tag IN COALESCE(te.notes, '')) > 0
           OR position(v_source_tag IN COALESCE(te.notes, '')) > 0
         )
       ORDER BY te.created_at DESC
       LIMIT 1;

      IF v_tax_event_id IS NULL THEN
        v_tax_notes := btrim(
          concat_ws(
            ' ',
            CASE WHEN v_player_name <> '' THEN '[Player: ' || v_player_name || ']' ELSE NULL END,
            v_source_tag,
            v_record_tag,
            NULLIF(btrim(COALESCE(p_notes, '')), '')
          )
        );
        INSERT INTO public.commander_tax_events
          (venue_id, player_id, event_type, event_date, gross_amount, buy_in, net_amount,
           withholding_required, withholding_amount, w2g_generated, notes, created_at)
        VALUES
          (p_venue_id, v_player_id, v_tax_type, v_tax_event_date, v_amount, 0, v_amount,
           false, 0, false, v_tax_notes, v_now)
        RETURNING id INTO v_tax_event_id;
      END IF;
    END IF;

    IF p_print_payload IS NOT NULL THEN
      INSERT INTO public.commander_print_jobs
        (venue_id, job_type, status, title, payload, receipt_count, source, table_number, created_by, created_at)
      VALUES
        (p_venue_id,
         'payout',
         'queued',
         COALESCE(
           NULLIF(btrim(COALESCE(p_print_payload->>'title', '')), ''),
           CASE WHEN v_source_kind = 'high_hand' THEN 'High Hand Payout: ' ELSE 'Promotion Payout: ' END || v_player_name
         ),
         p_print_payload,
         CASE
           WHEN jsonb_typeof(p_print_payload->'receipts') = 'array' THEN
             GREATEST(1, jsonb_array_length(p_print_payload->'receipts'))
           ELSE 1
         END,
         COALESCE(NULLIF(btrim(COALESCE(p_print_payload->>'source', '')), ''), 'promotions_payout'),
         CASE WHEN v_table_number IS NOT NULL AND v_table_number > 0 THEN v_table_number ELSE NULL END,
         p_staff_id,
         v_now)
      RETURNING id INTO v_print_job_id;
    END IF;
  ELSE
    v_effective_cage_idem := COALESCE(
      v_cage_idem,
      CASE
        WHEN v_source_kind = 'high_hand' THEN 'promo-payout:high-hand:' || p_record_id::text
        ELSE 'promo-payout:award:' || p_record_id::text
      END
    );

    UPDATE public.commander_cash_transactions ct
       SET voided_at   = v_now,
           voided_by   = p_staff_id,
           void_reason = COALESCE(
             NULLIF(btrim(COALESCE(p_notes, '')), ''),
             CASE WHEN v_source_kind = 'high_hand' THEN 'High Hand Voided' ELSE 'Promotion Award Voided' END
           )
     WHERE ct.venue_id = p_venue_id
       AND ct.idempotency_key = v_effective_cage_idem
       AND ct.voided_at IS NULL
    RETURNING ct.id INTO v_cage_tx_id;

    DELETE FROM public.commander_tax_events te
     WHERE te.venue_id = p_venue_id
       AND COALESCE(te.w2g_generated, false) = false
       AND (
         position(v_record_tag IN COALESCE(te.notes, '')) > 0
         OR position(v_source_tag IN COALESCE(te.notes, '')) > 0
       );
    GET DIAGNOSTICS v_tax_deleted = ROW_COUNT;

    UPDATE public.commander_tax_events te
       SET notes = btrim(COALESCE(te.notes, '')) || ' [VOIDED]'
     WHERE te.venue_id = p_venue_id
       AND te.w2g_generated = true
       AND (
         position(v_record_tag IN COALESCE(te.notes, '')) > 0
         OR position(v_source_tag IN COALESCE(te.notes, '')) > 0
       )
       AND position('[VOIDED]' IN COALESCE(te.notes, '')) = 0;
    GET DIAGNOSTICS v_tax_annotated = ROW_COUNT;

    v_tax_voided_count := v_tax_deleted + v_tax_annotated;
  END IF;

  RETURN jsonb_build_object(
    'record', v_record,
    'cage_tx_id', v_cage_tx_id,
    'tax_event_id', v_tax_event_id,
    'tax_voided_count', v_tax_voided_count,
    'print_job_id', v_print_job_id
  );
END $fn$;

REVOKE ALL ON FUNCTION public.fn_commander_promo_payout_atomic(integer, text, uuid, text, numeric, text, uuid, integer, uuid, uuid, text, text, jsonb, text, text, date, numeric, jsonb, timestamptz)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_commander_promo_payout_atomic(integer, text, uuid, text, numeric, text, uuid, integer, uuid, uuid, text, text, jsonb, text, text, date, numeric, jsonb, timestamptz)
  TO service_role;

COMMENT ON FUNCTION public.fn_commander_promo_payout_atomic(integer, text, uuid, text, numeric, text, uuid, integer, uuid, uuid, text, text, jsonb, text, text, date, numeric, jsonb, timestamptz) IS
  'Law-10.5 service-role-only SECURITY INVOKER atomic high-hand and promotion award pay/void RPC. Locks the winning row FOR UPDATE, enforces status transitions, and atomically manages cage cash_out rows, W-2G draft/voided tax events, and queued thermal payout print jobs.';

-- ============================================================================
-- 4. Pre-commit execution probes (all mutations unwound via probe-unwind)
-- ============================================================================

-- @probe-for: public.fn_commander_comp_liability_aging
DO $probe$
DECLARE
  v_is_definer boolean;
  v_config text[];
  v_venue_id integer := -2026121301;
  v_now timestamptz := '2026-12-13T00:00:00Z'::timestamptz;
  v_m_active uuid := gen_random_uuid();
  v_m_soon uuid := gen_random_uuid();
  v_m_eligible uuid := gen_random_uuid();
  v_m_zero uuid := gen_random_uuid();
  v_res jsonb;
  v_refused_null boolean := false;
BEGIN
  SELECT p.prosecdef, p.proconfig
    INTO v_is_definer, v_config
    FROM pg_catalog.pg_proc p
    JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
   WHERE n.nspname = 'public'
     AND p.proname = 'fn_commander_comp_liability_aging'
     AND pg_catalog.pg_get_function_identity_arguments(p.oid) = 'p_venue_id integer, p_expiry_days integer, p_warning_days integer, p_now timestamp with time zone, p_member_limit integer';

  IF v_is_definer IS DISTINCT FROM false
     OR NOT ('search_path=pg_catalog, public' = ANY (COALESCE(v_config, ARRAY[]::text[]))) THEN
    RAISE EXCEPTION 'fn_commander_comp_liability_aging header/search_path check failed';
  END IF;

  IF has_function_privilege('anon', 'public.fn_commander_comp_liability_aging(integer, integer, integer, timestamptz, integer)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.fn_commander_comp_liability_aging(integer, integer, integer, timestamptz, integer)', 'EXECUTE')
     OR NOT has_function_privilege('service_role', 'public.fn_commander_comp_liability_aging(integer, integer, integer, timestamptz, integer)', 'EXECUTE') THEN
    RAISE EXCEPTION 'fn_commander_comp_liability_aging Law 10.5 privilege check failed';
  END IF;

  INSERT INTO public.poker_venues (id, name, city, state, is_active, is_suppressed, is_sandbox, data_quality)
  VALUES (v_venue_id, 'Aging Probe Venue', 'Probe City', 'TX', false, true, true, 'name_only')
  ON CONFLICT (id) DO NOTHING;

  INSERT INTO public.commander_members
    (id, venue_id, member_number, first_name, last_name, membership_tier, membership_status,
     comp_balance, last_visit, created_at)
  VALUES
    (v_m_active, v_venue_id, 'PA1-' || left(replace(v_m_active::text, '-', ''), 8),
     'Active', 'Player', 'standard', 'active', 25.50, v_now - interval '10 days', v_now - interval '200 days'),
    (v_m_soon, v_venue_id, 'PA2-' || left(replace(v_m_soon::text, '-', ''), 8),
     'Soon', 'Player', 'standard', 'active', 40.00, v_now - interval '100 days', v_now - interval '200 days'),
    (v_m_eligible, v_venue_id, 'PA3-' || left(replace(v_m_eligible::text, '-', ''), 8),
     'Old', 'Player', 'standard', 'active', 100.00, v_now - interval '195 days', v_now - interval '250 days'),
    (v_m_zero, v_venue_id, 'PA4-' || left(replace(v_m_zero::text, '-', ''), 8),
     'Zero', 'Player', 'standard', 'active', 0.00, v_now - interval '200 days', v_now - interval '250 days');

  -- Recent valid comp log moves v_m_soon to 80 days inactive (10 days remaining -> expiring_soon).
  -- Ignored void/expired logs on v_m_eligible must NOT refresh activity.
  INSERT INTO public.commander_member_comp_log (venue_id, member_id, amount, type, created_at)
  VALUES
    (v_venue_id, v_m_soon, 10.00, 'award', v_now - interval '80 days'),
    (v_venue_id, v_m_eligible, -10.00, 'void', v_now - interval '2 days'),
    (v_venue_id, v_m_eligible, -5.00, 'expired', v_now - interval '1 day');

  SET LOCAL ROLE service_role;

  v_res := public.fn_commander_comp_liability_aging(v_venue_id, 90, 14, v_now, 100);
  IF v_res IS NULL
     OR (v_res->>'source') IS DISTINCT FROM 'rpc'
     OR (v_res->>'truncated') IS DISTINCT FROM 'false'
     OR (v_res->>'active_member_count')::integer IS DISTINCT FROM 3
     OR (v_res->>'total_liability')::numeric IS DISTINCT FROM 165.50
     OR (v_res->>'expiring_soon_count')::integer IS DISTINCT FROM 1
     OR (v_res->>'expiring_soon_amount')::numeric IS DISTINCT FROM 40.00
     OR (v_res->>'eligible_expiry_count')::integer IS DISTINCT FROM 1
     OR (v_res->>'eligible_expiry_amount')::numeric IS DISTINCT FROM 100.00
     OR (v_res->'aging_buckets'->>'under_30')::numeric IS DISTINCT FROM 25.50
     OR (v_res->'aging_buckets'->>'days_30_89')::numeric IS DISTINCT FROM 40.00
     OR (v_res->'aging_buckets'->>'days_90_179')::numeric IS DISTINCT FROM 0
     OR (v_res->'aging_buckets'->>'days_180_plus')::numeric IS DISTINCT FROM 100.00 THEN
    RAISE EXCEPTION 'fn_commander_comp_liability_aging probe mismatch: %', v_res;
  END IF;

  BEGIN
    PERFORM public.fn_commander_comp_liability_aging(NULL, 90, 14, v_now, 100);
  EXCEPTION WHEN invalid_parameter_value THEN
    v_refused_null := true;
  END;
  IF NOT v_refused_null THEN
    RAISE EXCEPTION 'fn_commander_comp_liability_aging must refuse NULL venue_id with 22023';
  END IF;

  RESET ROLE;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN
    RAISE;
  END IF;
END $probe$;

-- @probe-for: public.fn_commander_jackpot_ledger_mutate
DO $probe$
DECLARE
  v_is_definer boolean;
  v_config text[];
  v_venue_id integer := -2026121301;
  v_venue_2 integer := -2026121302;
  v_player_id uuid := gen_random_uuid();
  v_now timestamptz := '2026-12-13T01:00:00Z'::timestamptz;
  v_cage_key text := 'probe-jp-cage-' || gen_random_uuid()::text;
  v_res jsonb;
  v_topup_at timestamptz;
  v_drop_at timestamptz;
  v_refused_neg boolean := false;
  v_refused_cross_venue boolean := false;
  v_refused_amt_conflict boolean := false;
BEGIN
  SELECT p.prosecdef, p.proconfig
    INTO v_is_definer, v_config
    FROM pg_catalog.pg_proc p
    JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
   WHERE n.nspname = 'public'
     AND p.proname = 'fn_commander_jackpot_ledger_mutate'
     AND pg_catalog.pg_get_function_identity_arguments(p.oid) = 'p_venue_id integer, p_pool_key text, p_entry_type text, p_amount_cents bigint, p_notes text, p_created_by text, p_backup_pool_key text, p_seed_amount_cents bigint, p_cage_player_name text, p_cage_processed_by uuid, p_cage_idempotency_key text, p_tax_player_id uuid, p_tax_event_date date, p_tax_threshold numeric, p_tax_notes text, p_now timestamp with time zone';

  IF v_is_definer IS DISTINCT FROM false
     OR NOT ('search_path=pg_catalog, public' = ANY (COALESCE(v_config, ARRAY[]::text[]))) THEN
    RAISE EXCEPTION 'fn_commander_jackpot_ledger_mutate header/search_path check failed';
  END IF;

  IF has_function_privilege('anon', 'public.fn_commander_jackpot_ledger_mutate(integer, text, text, bigint, text, text, text, bigint, text, uuid, text, uuid, date, numeric, text, timestamptz)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.fn_commander_jackpot_ledger_mutate(integer, text, text, bigint, text, text, text, bigint, text, uuid, text, uuid, date, numeric, text, timestamptz)', 'EXECUTE')
     OR NOT has_function_privilege('service_role', 'public.fn_commander_jackpot_ledger_mutate(integer, text, text, bigint, text, text, text, bigint, text, uuid, text, uuid, date, numeric, text, timestamptz)', 'EXECUTE') THEN
    RAISE EXCEPTION 'fn_commander_jackpot_ledger_mutate Law 10.5 privilege check failed';
  END IF;

  INSERT INTO public.poker_venues (id, name, city, state, is_active, is_suppressed, is_sandbox, data_quality)
  VALUES
    (v_venue_id, 'Jackpot Probe Venue 1', 'Probe City', 'TX', false, true, true, 'name_only'),
    (v_venue_2, 'Jackpot Probe Venue 2', 'Probe City', 'TX', false, true, true, 'name_only')
  ON CONFLICT (id) DO NOTHING;

  INSERT INTO auth.users (id, email, is_sso_user, is_anonymous)
  VALUES (v_player_id, 'probe-' || v_player_id::text || '@smarter.poker.local', false, false);

  INSERT INTO public.profiles (id, email, username)
  VALUES (v_player_id, 'probe-' || v_player_id::text || '@smarter.poker.local', 'probe_' || left(replace(v_player_id::text, '-', ''), 8))
  ON CONFLICT (id) DO NOTHING;

  SET LOCAL ROLE service_role;

  -- Seed main (1000 USD) and backup (300 USD), then payout 1000 USD with 500 USD seed (300 backup + 200 house).
  PERFORM public.fn_commander_jackpot_ledger_mutate(
    v_venue_id, 'primary_bbj', 'drop', 100000, 'Probe drop', 'Probe Mgr',
    NULL, 0, NULL, NULL, NULL, NULL, NULL, 600, NULL, v_now - interval '2 minutes'
  );
  PERFORM public.fn_commander_jackpot_ledger_mutate(
    v_venue_id, 'backup_bbj', 'drop', 30000, 'Probe backup drop', 'Probe Mgr',
    NULL, 0, NULL, NULL, NULL, NULL, NULL, 600, NULL, v_now - interval '1 minute'
  );

  v_res := public.fn_commander_jackpot_ledger_mutate(
    v_venue_id, 'primary_bbj', 'payout', 100000, 'Probe BBJ hit', 'Probe Mgr',
    'backup_bbj', 50000, 'Probe Winner', NULL, v_cage_key,
    v_player_id, DATE '2026-12-13', 600, '  [Source: pool-payout:probe]  ', v_now
  );

  IF (v_res->>'pool_balance_cents')::bigint IS DISTINCT FROM 50000
     OR (v_res->>'backup_balance_cents')::bigint IS DISTINCT FROM 0
     OR (v_res->>'cage_recorded') IS DISTINCT FROM 'true'
     OR (v_res->>'cage_tx_id') IS NULL
     OR (v_res->>'tax_event_id') IS NULL
     OR (v_res->'backup_auto_seed'->>'backup_transfer_cents')::bigint IS DISTINCT FROM 30000
     OR (v_res->'backup_auto_seed'->>'house_topup_cents')::bigint IS DISTINCT FROM 20000 THEN
    RAISE EXCEPTION 'fn_commander_jackpot_ledger_mutate payout probe mismatch: %', v_res;
  END IF;

  -- Monotonic timestamp proof: even when the next drop supplies an earlier p_now,
  -- its written created_at must sort strictly after the +2ms house top-up entry.
  SELECT l.created_at
    INTO v_topup_at
    FROM public.commander_jackpot_ledger l
   WHERE l.id = (v_res->'backup_auto_seed'->>'house_topup_entry_id')::uuid;

  v_res := public.fn_commander_jackpot_ledger_mutate(
    v_venue_id, 'primary_bbj', 'drop', 10000, 'Out-of-order clock drop', 'Probe Mgr',
    NULL, 0, NULL, NULL, NULL, NULL, NULL, 600, NULL, v_now - interval '5 seconds'
  );
  v_drop_at := (v_res->'entry'->>'created_at')::timestamptz;
  IF v_drop_at IS NULL OR v_topup_at IS NULL OR v_drop_at <= v_topup_at
     OR (v_res->>'pool_balance_cents')::bigint IS DISTINCT FROM 60000 THEN
    RAISE EXCEPTION 'fn_commander_jackpot_ledger_mutate monotonic timestamp check failed (drop_at=%, topup_at=%, res=%)',
      v_drop_at, v_topup_at, v_res;
  END IF;

  -- Cross-venue cage idempotency_key reuse must refuse with 23505.
  PERFORM public.fn_commander_jackpot_ledger_mutate(
    v_venue_2, 'primary_bbj', 'drop', 100000, 'Venue 2 drop', 'Probe Mgr',
    NULL, 0, NULL, NULL, NULL, NULL, NULL, 600, NULL, v_now
  );
  BEGIN
    PERFORM public.fn_commander_jackpot_ledger_mutate(
      v_venue_2, 'primary_bbj', 'payout', 100000, 'Cross-venue spoof', 'Probe Mgr',
      NULL, 0, 'Spoof Winner', NULL, v_cage_key,
      NULL, NULL, 600, NULL, v_now + interval '1 second'
    );
  EXCEPTION WHEN unique_violation THEN
    IF SQLERRM = 'fn_commander_jackpot_ledger_mutate: idempotency_key conflict' THEN
      v_refused_cross_venue := true;
    ELSE
      RAISE;
    END IF;
  END;
  IF NOT v_refused_cross_venue THEN
    RAISE EXCEPTION 'fn_commander_jackpot_ledger_mutate must refuse cross-venue cage idempotency_key with 23505';
  END IF;

  -- Same-venue cage idempotency_key reuse with mismatched amount must refuse with 23505.
  BEGIN
    PERFORM public.fn_commander_jackpot_ledger_mutate(
      v_venue_id, 'primary_bbj', 'payout', 50000, 'Amount spoof', 'Probe Mgr',
      NULL, 0, 'Probe Winner', NULL, v_cage_key,
      NULL, NULL, 600, NULL, v_now + interval '2 seconds'
    );
  EXCEPTION WHEN unique_violation THEN
    IF SQLERRM = 'fn_commander_jackpot_ledger_mutate: idempotency_key conflict' THEN
      v_refused_amt_conflict := true;
    ELSE
      RAISE;
    END IF;
  END;
  IF NOT v_refused_amt_conflict THEN
    RAISE EXCEPTION 'fn_commander_jackpot_ledger_mutate must refuse mismatched cage amount with 23505';
  END IF;

  -- Over-payout must refuse with P0001.
  BEGIN
    PERFORM public.fn_commander_jackpot_ledger_mutate(
      v_venue_id, 'primary_bbj', 'payout', 999999, 'Overdraft', 'Probe Mgr',
      NULL, 0, NULL, NULL, NULL, NULL, NULL, 600, NULL, v_now + interval '1 minute'
    );
  EXCEPTION WHEN raise_exception THEN
    IF SQLSTATE = 'P0001' THEN
      v_refused_neg := true;
    ELSE
      RAISE;
    END IF;
  END;
  IF NOT v_refused_neg THEN
    RAISE EXCEPTION 'fn_commander_jackpot_ledger_mutate must refuse negative balance with P0001';
  END IF;

  RESET ROLE;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN
    RAISE;
  END IF;
END $probe$;

-- @probe-for: public.fn_commander_promo_payout_atomic
DO $probe$
DECLARE
  v_is_definer boolean;
  v_config text[];
  v_venue_id integer := -2026121301;
  v_venue_2 integer := -2026121302;
  v_player_id uuid := gen_random_uuid();
  v_promo_id uuid := gen_random_uuid();
  v_promo_2 uuid := gen_random_uuid();
  v_hh_id uuid := gen_random_uuid();
  v_hh_2_id uuid := gen_random_uuid();
  v_award_id uuid := gen_random_uuid();
  v_now timestamptz := '2026-12-13T01:05:00Z'::timestamptz;
  v_hh_cage_key text := 'promo-payout:high-hand:' || v_hh_id::text;
  v_aw_cage_key text := 'promo-payout:award:' || v_award_id::text;
  v_res jsonb;
  v_hh_tax_id uuid;
  v_hh_tax_notes text;
  v_aw_cage_amt numeric;
  v_aw_tax_amt numeric;
  v_refused_double_pay boolean := false;
  v_refused_missing boolean := false;
  v_refused_cross_venue boolean := false;
  v_refused_bad_meta boolean := false;
BEGIN
  SELECT p.prosecdef, p.proconfig
    INTO v_is_definer, v_config
    FROM pg_catalog.pg_proc p
    JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
   WHERE n.nspname = 'public'
     AND p.proname = 'fn_commander_promo_payout_atomic'
     AND pg_catalog.pg_get_function_identity_arguments(p.oid) = 'p_venue_id integer, p_source_kind text, p_record_id uuid, p_action text, p_prize_amount numeric, p_player_name text, p_player_id uuid, p_table_number integer, p_promotion_id uuid, p_staff_id uuid, p_staff_name text, p_notes text, p_metadata jsonb, p_cage_idempotency_key text, p_tax_event_type text, p_tax_event_date date, p_tax_threshold numeric, p_print_payload jsonb, p_now timestamp with time zone';

  IF v_is_definer IS DISTINCT FROM false
     OR NOT ('search_path=pg_catalog, public' = ANY (COALESCE(v_config, ARRAY[]::text[]))) THEN
    RAISE EXCEPTION 'fn_commander_promo_payout_atomic header/search_path check failed';
  END IF;

  IF has_function_privilege('anon', 'public.fn_commander_promo_payout_atomic(integer, text, uuid, text, numeric, text, uuid, integer, uuid, uuid, text, text, jsonb, text, text, date, numeric, jsonb, timestamptz)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.fn_commander_promo_payout_atomic(integer, text, uuid, text, numeric, text, uuid, integer, uuid, uuid, text, text, jsonb, text, text, date, numeric, jsonb, timestamptz)', 'EXECUTE')
     OR NOT has_function_privilege('service_role', 'public.fn_commander_promo_payout_atomic(integer, text, uuid, text, numeric, text, uuid, integer, uuid, uuid, text, text, jsonb, text, text, date, numeric, jsonb, timestamptz)', 'EXECUTE') THEN
    RAISE EXCEPTION 'fn_commander_promo_payout_atomic Law 10.5 privilege check failed';
  END IF;

  INSERT INTO public.poker_venues (id, name, city, state, is_active, is_suppressed, is_sandbox, data_quality)
  VALUES
    (v_venue_id, 'Promo Payout Probe Venue 1', 'Probe City', 'TX', false, true, true, 'name_only'),
    (v_venue_2, 'Promo Payout Probe Venue 2', 'Probe City', 'TX', false, true, true, 'name_only')
  ON CONFLICT (id) DO NOTHING;

  INSERT INTO auth.users (id, email, is_sso_user, is_anonymous)
  VALUES (v_player_id, 'probe-' || v_player_id::text || '@smarter.poker.local', false, false);

  INSERT INTO public.profiles (id, email, username)
  VALUES (v_player_id, 'probe-' || v_player_id::text || '@smarter.poker.local', 'probe_' || left(replace(v_player_id::text, '-', ''), 8))
  ON CONFLICT (id) DO NOTHING;

  INSERT INTO public.commander_promotions (id, venue_id, name, promotion_type, prize_type, status)
  VALUES
    (v_promo_id, v_venue_id, 'Probe Promo 1', 'high_hand', 'cash', 'active'),
    (v_promo_2, v_venue_2, 'Probe Promo 2', 'high_hand', 'cash', 'active');

  INSERT INTO public.commander_high_hands
    (id, venue_id, promotion_id, player_id, player_name, hand_rank, prize_amount, table_number, verified, status)
  VALUES
    (v_hh_id, v_venue_id, v_promo_id, v_player_id, 'Probe Winner', 'Four Of A Kind', 750.00, 4, true, 'verified'),
    (v_hh_2_id, v_venue_2, v_promo_2, v_player_id, 'Probe Winner 2', 'Four Of A Kind', 750.00, 2, true, 'verified');

  INSERT INTO public.commander_promotion_awards
    (id, promotion_id, venue_id, player_id, player_name, award_type, prize_value, prize_description, status)
  VALUES
    (v_award_id, v_promo_id, v_venue_id, v_player_id, 'Probe Winner', 'drawing', 800, 'Probe Drawing', 'approved');

  SET LOCAL ROLE service_role;

  -- Pay high hand with p_player_id => NULL: must still resolve stored player_id and draft W-2G.
  v_res := public.fn_commander_promo_payout_atomic(
    v_venue_id, 'high_hand', v_hh_id, 'pay', 750.00, 'Probe Winner', NULL, 4,
    v_promo_id, NULL, 'Probe Mgr', 'Quad Aces [PAID 750 USD]', NULL, v_hh_cage_key,
    'high_hand', DATE '2026-12-13', 600,
    jsonb_build_object('title', 'High Hand Payout', 'receipts', jsonb_build_array(jsonb_build_object('amount', 750))),
    v_now
  );
  IF (v_res->'record'->>'status') IS DISTINCT FROM 'paid'
     OR (v_res->>'cage_tx_id') IS NULL
     OR (v_res->>'tax_event_id') IS NULL
     OR (v_res->>'print_job_id') IS NULL THEN
    RAISE EXCEPTION 'fn_commander_promo_payout_atomic high_hand pay probe mismatch: %', v_res;
  END IF;
  v_hh_tax_id := (v_res->>'tax_event_id')::uuid;

  -- Cross-venue cage idempotency_key reuse must refuse with 23505.
  BEGIN
    PERFORM public.fn_commander_promo_payout_atomic(
      v_venue_2, 'high_hand', v_hh_2_id, 'pay', 750.00, 'Probe Winner 2', v_player_id, 2,
      v_promo_2, NULL, 'Probe Mgr', 'Cross-venue spoof', NULL, v_hh_cage_key,
      'high_hand', DATE '2026-12-13', 600, NULL, v_now
    );
  EXCEPTION WHEN unique_violation THEN
    IF SQLERRM = 'fn_commander_promo_payout_atomic: idempotency_key conflict' THEN
      v_refused_cross_venue := true;
    ELSE
      RAISE;
    END IF;
  END;
  IF NOT v_refused_cross_venue THEN
    RAISE EXCEPTION 'fn_commander_promo_payout_atomic must refuse cross-venue cage idempotency_key with 23505';
  END IF;

  -- Non-object p_metadata must refuse with 22023.
  BEGIN
    PERFORM public.fn_commander_promo_payout_atomic(
      v_venue_id, 'award', v_award_id, 'pay', 800, 'Probe Winner', NULL, NULL,
      v_promo_id, NULL, 'Probe Mgr', NULL, '[]'::jsonb, v_aw_cage_key,
      'promotion', DATE '2026-12-13', 600, NULL, v_now
    );
  EXCEPTION WHEN invalid_parameter_value THEN
    v_refused_bad_meta := true;
  END;
  IF NOT v_refused_bad_meta THEN
    RAISE EXCEPTION 'fn_commander_promo_payout_atomic must refuse non-object p_metadata with 22023';
  END IF;

  -- Second pay on paid high hand must refuse with P0001.
  BEGIN
    PERFORM public.fn_commander_promo_payout_atomic(
      v_venue_id, 'high_hand', v_hh_id, 'pay', 750.00, 'Probe Winner', v_player_id, 4,
      v_promo_id, NULL, 'Probe Mgr', NULL, NULL, v_hh_cage_key,
      'high_hand', DATE '2026-12-13', 600, NULL, v_now
    );
  EXCEPTION WHEN raise_exception THEN
    IF SQLSTATE = 'P0001' THEN
      v_refused_double_pay := true;
    ELSE
      RAISE;
    END IF;
  END;
  IF NOT v_refused_double_pay THEN
    RAISE EXCEPTION 'fn_commander_promo_payout_atomic must refuse double pay with P0001';
  END IF;

  -- Mark high hand W-2G as generated, then void -> row retained with [VOIDED] appended.
  UPDATE public.commander_tax_events
     SET w2g_generated = true
   WHERE id = v_hh_tax_id;

  v_res := public.fn_commander_promo_payout_atomic(
    v_venue_id, 'high_hand', v_hh_id, 'void', NULL, NULL, NULL, NULL,
    NULL, NULL, 'Probe Mgr', 'Voided after W-2G', NULL, v_hh_cage_key,
    NULL, NULL, 600, NULL, v_now + interval '30 seconds'
  );
  SELECT te.notes
    INTO v_hh_tax_notes
    FROM public.commander_tax_events te
   WHERE te.id = v_hh_tax_id;
  IF (v_res->'record'->>'status') IS DISTINCT FROM 'rejected'
     OR (v_res->>'tax_voided_count')::integer IS DISTINCT FROM 1
     OR v_hh_tax_notes IS NULL
     OR position('[VOIDED]' IN v_hh_tax_notes) = 0 THEN
    RAISE EXCEPTION 'fn_commander_promo_payout_atomic generated W-2G void probe mismatch (res=%, notes=%)',
      v_res, v_hh_tax_notes;
  END IF;

  -- Pay award with fractional amount (800.40 -> rounded integer 800 aligned across award, cage, tax),
  -- then void award -> voids cage row and deletes ungenerated draft tax event.
  v_res := public.fn_commander_promo_payout_atomic(
    v_venue_id, 'award', v_award_id, 'pay', 800.40, 'Probe Winner', NULL, NULL,
    v_promo_id, NULL, 'Probe Mgr', 'Award paid', jsonb_build_object('probe', true),
    v_aw_cage_key, 'promotion', DATE '2026-12-13', 600, NULL, v_now
  );
  SELECT ct.amount INTO v_aw_cage_amt FROM public.commander_cash_transactions ct WHERE ct.id = (v_res->>'cage_tx_id')::uuid;
  SELECT te.gross_amount INTO v_aw_tax_amt FROM public.commander_tax_events te WHERE te.id = (v_res->>'tax_event_id')::uuid;
  IF (v_res->'record'->>'status') IS DISTINCT FROM 'paid'
     OR (v_res->'record'->>'prize_value')::integer IS DISTINCT FROM 800
     OR v_aw_cage_amt IS DISTINCT FROM 800.00
     OR v_aw_tax_amt IS DISTINCT FROM 800.00 THEN
    RAISE EXCEPTION 'fn_commander_promo_payout_atomic award pay alignment probe mismatch (res=%, cage=%, tax=%)',
      v_res, v_aw_cage_amt, v_aw_tax_amt;
  END IF;

  v_res := public.fn_commander_promo_payout_atomic(
    v_venue_id, 'award', v_award_id, 'void', NULL, NULL, NULL, NULL,
    NULL, NULL, 'Probe Mgr', 'Voided in probe', NULL, v_aw_cage_key,
    NULL, NULL, 600, NULL, v_now + interval '1 minute'
  );
  IF (v_res->'record'->>'status') IS DISTINCT FROM 'void'
     OR (v_res->>'cage_tx_id') IS NULL
     OR (v_res->>'tax_voided_count')::integer IS DISTINCT FROM 1 THEN
    RAISE EXCEPTION 'fn_commander_promo_payout_atomic award void probe mismatch: %', v_res;
  END IF;

  -- Missing record must raise P0002.
  BEGIN
    PERFORM public.fn_commander_promo_payout_atomic(
      v_venue_id, 'award', gen_random_uuid(), 'pay', 100, NULL, NULL, NULL,
      NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 600, NULL, v_now
    );
  EXCEPTION WHEN no_data_found THEN
    v_refused_missing := true;
  END;
  IF NOT v_refused_missing THEN
    RAISE EXCEPTION 'fn_commander_promo_payout_atomic must refuse missing row with P0002';
  END IF;

  RESET ROLE;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN
    RAISE;
  END IF;
END $probe$;

COMMIT;
