-- @live-proof: ((SELECT count(*) = 3 FROM information_schema.columns WHERE table_schema = 'public' AND ((table_name = 'commander_promotion_awards' AND column_name = 'prize_value' AND data_type = 'numeric') OR (table_name = 'commander_promotions' AND column_name IN ('prize_value', 'total_value_awarded') AND data_type = 'numeric'))) AND EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'commander_jackpot_ledger' AND column_name = 'idempotency_key') AND EXISTS (SELECT 1 FROM pg_catalog.pg_constraint con JOIN pg_catalog.pg_class c ON c.oid = con.conrelid JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relname = 'commander_jackpot_ledger' AND con.conname = 'uq_commander_jackpot_ledger_idempotency_key' AND con.contype = 'u') AND (SELECT count(*) = 6 AND count(DISTINCT p.proname) = 6 AND bool_and(NOT p.prosecdef AND 'search_path=pg_catalog, public' = ANY (COALESCE(p.proconfig, ARRAY[]::text[])) AND has_function_privilege('service_role', p.oid, 'EXECUTE') AND NOT has_function_privilege('anon', p.oid, 'EXECUTE') AND NOT has_function_privilege('authenticated', p.oid, 'EXECUTE')) FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'public' AND p.proname IN ('fn_commander_comp_liability_aging', 'fn_commander_jackpot_ledger_mutate', 'fn_commander_promo_payout_atomic', 'fn_commander_display_heartbeat_telemetry', 'fn_touch_updated_at', 'fn_commander_table_displays_touch_updated_at')) AND (SELECT count(*) = 1 FROM pg_catalog.pg_trigger t JOIN pg_catalog.pg_class c ON c.oid = t.tgrelid JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace JOIN pg_catalog.pg_proc p ON p.oid = t.tgfoid WHERE n.nspname = 'public' AND c.relname = 'commander_table_displays' AND NOT t.tgisinternal AND t.tgname = 'trg_commander_table_displays_touch' AND p.proname = 'fn_commander_table_displays_touch_updated_at') AND NOT EXISTS (SELECT 1 FROM public.commander_tax_events WHERE event_type = 'jackpot'))
-- 20261213064537_commander_phase5_atomic_rpcs_hardening
--
-- Reserved on 2026-12-13 06:45:37 UTC for Commander Phase 5 Lane P5-DB.
--
-- Why:
--   Phase 5 Commander hardening resolves six SQL and RPC durability gaps found
--   in post-Phase-4 audits:
--   1. D1 H-4: commander_promotion_awards.prize_value,
--      commander_promotions.prize_value, and
--      commander_promotions.total_value_awarded were integer columns, truncating
--      fractional-cent awards during payout.
--   2. D1 M-2 and D4 F-08: fn_touch_updated_at() used plain now(), allowing
--      sub-microsecond collisions inside the same transaction, and every 45s
--      display heartbeat bumped commander_table_displays.updated_at and
--      read-modify-wrote config JSONB, causing false 409 CAS conflicts against
--      open staff display editors.
--   3. D1 M-1: fn_commander_comp_liability_aging always returned truncated=false
--      and had no offset pagination, hiding rosters larger than member_limit.
--   4. D1 C-4 and D1 H-3: fn_commander_jackpot_ledger_mutate hardcoded invalid
--      event_type='jackpot', skipped player tin_status carryover and 24% backup
--      withholding, omitted [RECORD_ID:...] tags on W-2G drafts, lacked atomic
--      backup-drain without house top-up when primary_bbj hits zero, and forced
--      pool transfers across two separate RPC calls.
--   5. D1 C-3, D1 C-4, and D1 H-4: fn_commander_promo_payout_atomic truncated
--      award prize_value to integer, skipped player tin_status carryover and 24%
--      backup withholding, wrote linked high-hand awards outside the transaction,
--      and did not cascade-void the linked high hand, cage cash_out, and W-2G
--      draft when voiding a high-hand promotion award.
--
-- What this changes:
--   1. Widens commander_promotion_awards.prize_value,
--      commander_promotions.prize_value, and
--      commander_promotions.total_value_awarded to numeric(12,2), and adds an
--      idempotency_key column with a UNIQUE constraint on
--      commander_jackpot_ledger (allowing multiple NULLs while enforcing
--      uniqueness across non-NULL transfer keys).
--   2. Makes fn_touch_updated_at() strictly monotonic, installs heartbeat-safe
--      fn_commander_table_displays_touch_updated_at() on
--      trg_commander_table_displays_touch, and adds Law-10.5 service-role-only
--      fn_commander_display_heartbeat_telemetry(...).
--   3. Upgrades fn_commander_comp_liability_aging(...) with backward-compatible
--      p_member_offset pagination and accurate roster truncation flags.
--   4. Normalizes legacy 'jackpot' tax_events to 'bad_beat_jackpot' and
--      upgrades fn_commander_jackpot_ledger_mutate(...) with validated
--      p_tax_event_type, tin_status/24% withholding carryover, [RECORD_ID:...]
--      tagging, p_auto_drain_backup zero-house-topup drain, and deadlock-free
--      atomic 'transfer' support with idempotency replay protection.
--   5. Upgrades fn_commander_promo_payout_atomic(...) with exact-cent award
--      storage, validated tax event types, tin_status/24% withholding carryover,
--      atomic linked high-hand award insertion (p_linked_promotion_id), and
--      atomic high-hand/cage/W-2G cascade voiding on high-hand award void.
--   6. Proves all four RPCs and the display trigger under SET LOCAL ROLE
--      service_role via unwound probe-unwind blocks before COMMIT.

BEGIN;

SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

-- ============================================================================
-- 1. Exact-cent numeric prize columns and jackpot ledger idempotency key
-- ============================================================================
ALTER TABLE public.commander_promotion_awards
  ALTER COLUMN prize_value TYPE numeric(12,2) USING prize_value::numeric(12,2);

ALTER TABLE public.commander_promotions
  ALTER COLUMN prize_value TYPE numeric(12,2) USING prize_value::numeric(12,2);

ALTER TABLE public.commander_promotions
  ALTER COLUMN total_value_awarded TYPE numeric(12,2) USING total_value_awarded::numeric(12,2);

ALTER TABLE public.commander_jackpot_ledger
  ADD COLUMN IF NOT EXISTS idempotency_key text;

DO $ddl$
BEGIN
  IF NOT EXISTS (
    SELECT 1
      FROM pg_catalog.pg_constraint con
      JOIN pg_catalog.pg_class c ON c.oid = con.conrelid
      JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'public'
       AND c.relname = 'commander_jackpot_ledger'
       AND con.conname = 'uq_commander_jackpot_ledger_idempotency_key'
  ) THEN
    ALTER TABLE public.commander_jackpot_ledger
      ADD CONSTRAINT uq_commander_jackpot_ledger_idempotency_key UNIQUE (idempotency_key);
  END IF;
END $ddl$;

-- ============================================================================
-- 2. Strictly monotonic updated_at + heartbeat-safe display trigger + RPC
-- ============================================================================
CREATE OR REPLACE FUNCTION public.fn_touch_updated_at()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, public
AS $fn$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    NEW.updated_at := GREATEST(
      now(),
      COALESCE(OLD.updated_at + interval '1 microsecond', now()),
      COALESCE(NEW.updated_at, now())
    );
  ELSE
    NEW.updated_at := COALESCE(NEW.updated_at, now());
  END IF;
  RETURN NEW;
END $fn$;

REVOKE ALL ON FUNCTION public.fn_touch_updated_at() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_touch_updated_at() TO service_role;

CREATE OR REPLACE FUNCTION public.fn_commander_table_displays_touch_updated_at()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, public
AS $fn$
DECLARE
  v_new_cfg jsonb;
  v_old_cfg jsonb;
BEGIN
  IF TG_OP <> 'UPDATE' THEN
    NEW.updated_at := COALESCE(NEW.updated_at, now());
    RETURN NEW;
  END IF;

  v_new_cfg := CASE
    WHEN jsonb_typeof(COALESCE(NEW.config, '{}'::jsonb)) = 'object'
      THEN COALESCE(NEW.config, '{}'::jsonb) - 'telemetry'
    ELSE COALESCE(NEW.config, '{}'::jsonb)
  END;

  v_old_cfg := CASE
    WHEN jsonb_typeof(COALESCE(OLD.config, '{}'::jsonb)) = 'object'
      THEN COALESCE(OLD.config, '{}'::jsonb) - 'telemetry'
    ELSE COALESCE(OLD.config, '{}'::jsonb)
  END;

  IF v_new_cfg IS NOT DISTINCT FROM v_old_cfg
     AND NEW.display_mode IS NOT DISTINCT FROM OLD.display_mode
     AND NEW.device_name IS NOT DISTINCT FROM OLD.device_name
     AND NEW.device_type IS NOT DISTINCT FROM OLD.device_type
     AND NEW.table_id IS NOT DISTINCT FROM OLD.table_id
     AND NEW.rotation_interval IS NOT DISTINCT FROM OLD.rotation_interval
     AND NEW.rotation_screens IS NOT DISTINCT FROM OLD.rotation_screens
     AND NEW.clock_tournament_id IS NOT DISTINCT FROM OLD.clock_tournament_id
     AND NEW.venue_id IS NOT DISTINCT FROM OLD.venue_id
     AND NEW.device_id IS NOT DISTINCT FROM OLD.device_id THEN
    NEW.updated_at := OLD.updated_at;
  ELSE
    NEW.updated_at := GREATEST(
      now(),
      COALESCE(OLD.updated_at + interval '1 microsecond', now()),
      COALESCE(NEW.updated_at, now())
    );
  END IF;

  RETURN NEW;
END $fn$;

REVOKE ALL ON FUNCTION public.fn_commander_table_displays_touch_updated_at() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_commander_table_displays_touch_updated_at() TO service_role;

DROP TRIGGER IF EXISTS trg_commander_table_displays_touch ON public.commander_table_displays;
CREATE TRIGGER trg_commander_table_displays_touch
  BEFORE UPDATE ON public.commander_table_displays
  FOR EACH ROW
  EXECUTE FUNCTION public.fn_commander_table_displays_touch_updated_at();

CREATE OR REPLACE FUNCTION public.fn_commander_display_heartbeat_telemetry(
  p_venue_id integer,
  p_device_id text,
  p_telemetry jsonb DEFAULT '{}'::jsonb,
  p_reported_screen text DEFAULT NULL,
  p_reported_tournament_id uuid DEFAULT NULL,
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
  v_device_id text;
  v_telemetry jsonb;
  v_reported_screen text;
  v_now timestamptz;
  v_row public.commander_table_displays;
BEGIN
  SET LOCAL lock_timeout = '2s';
  SET LOCAL statement_timeout = '8s';

  IF p_venue_id IS NULL OR p_venue_id <= 0 THEN
    RAISE EXCEPTION 'fn_commander_display_heartbeat_telemetry: p_venue_id must be a positive integer'
      USING ERRCODE = '22023';
  END IF;

  v_device_id := btrim(COALESCE(p_device_id, ''));
  IF v_device_id = '' THEN
    RAISE EXCEPTION 'fn_commander_display_heartbeat_telemetry: p_device_id is required'
      USING ERRCODE = '22023';
  END IF;

  v_telemetry := CASE
    WHEN p_telemetry IS NOT NULL AND jsonb_typeof(p_telemetry) = 'object' THEN p_telemetry
    ELSE '{}'::jsonb
  END;
  v_reported_screen := NULLIF(btrim(COALESCE(p_reported_screen, '')), '');
  v_now := COALESCE(p_now, now());

  IF v_reported_screen IS NOT NULL AND p_reported_tournament_id IS NOT NULL THEN
    IF NOT EXISTS (
      SELECT 1
        FROM public.commander_tournaments t
       WHERE t.id = p_reported_tournament_id
         AND t.venue_id = p_venue_id
    ) THEN
      RAISE EXCEPTION 'fn_commander_display_heartbeat_telemetry: reported_tournament_id % does not belong to venue %',
        p_reported_tournament_id, p_venue_id
        USING ERRCODE = '22023';
    END IF;
  END IF;

  UPDATE public.commander_table_displays d
     SET is_online = true,
         last_heartbeat = v_now,
         config = jsonb_set(
           CASE
             WHEN d.config IS NOT NULL AND jsonb_typeof(d.config) = 'object' THEN d.config
             ELSE '{}'::jsonb
           END,
           '{telemetry}',
           v_telemetry,
           true
         ),
         reported_screen = CASE
           WHEN v_reported_screen IS NOT NULL THEN v_reported_screen
           ELSE d.reported_screen
         END,
         reported_tournament_id = CASE
           WHEN v_reported_screen IS NOT NULL THEN p_reported_tournament_id
           ELSE d.reported_tournament_id
         END,
         reported_at = CASE
           WHEN v_reported_screen IS NOT NULL THEN v_now
           ELSE d.reported_at
         END
   WHERE d.venue_id = p_venue_id
     AND d.device_id = v_device_id
  RETURNING d.* INTO v_row;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('found', false);
  END IF;

  RETURN jsonb_build_object(
    'found', true,
    'id', v_row.id,
    'device_id', v_row.device_id,
    'venue_id', v_row.venue_id,
    'display_mode', v_row.display_mode,
    'is_online', v_row.is_online,
    'last_heartbeat', v_row.last_heartbeat,
    'updated_at', v_row.updated_at,
    'reported_screen', v_row.reported_screen,
    'reported_tournament_id', v_row.reported_tournament_id,
    'reported_at', v_row.reported_at,
    'reload_requested_at', v_row.config->>'reload_requested_at',
    'config', v_row.config
  );
END $fn$;

REVOKE ALL ON FUNCTION public.fn_commander_display_heartbeat_telemetry(integer, text, jsonb, text, uuid, timestamptz)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_commander_display_heartbeat_telemetry(integer, text, jsonb, text, uuid, timestamptz)
  TO service_role;

COMMENT ON FUNCTION public.fn_commander_display_heartbeat_telemetry(integer, text, jsonb, text, uuid, timestamptz) IS
  'Law-10.5 service-role-only SECURITY INVOKER atomic display heartbeat and telemetry merge RPC. Updates only telemetry and observation columns without clobbering staff config keys or bumping CAS updated_at.';

-- ============================================================================
-- 3. public.fn_commander_comp_liability_aging (offset pagination + truncation)
-- ============================================================================
DROP FUNCTION IF EXISTS public.fn_commander_comp_liability_aging(integer, integer, integer, timestamptz, integer);

CREATE OR REPLACE FUNCTION public.fn_commander_comp_liability_aging(
  p_venue_id integer,
  p_expiry_days integer DEFAULT 0,
  p_warning_days integer DEFAULT 14,
  p_now timestamptz DEFAULT now(),
  p_member_limit integer DEFAULT 100,
  p_member_offset integer DEFAULT 0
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
  v_offset integer;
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
  v_offset := GREATEST(COALESCE(p_member_offset, 0), 0);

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
    LIMIT v_limit OFFSET v_offset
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
    LIMIT v_limit OFFSET v_offset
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
    'truncated_expiring_roster', (s.expiring_soon_count::bigint > (v_offset::bigint + v_limit::bigint)),
    'truncated_eligible_roster', (s.eligible_expiry_count::bigint > (v_offset::bigint + v_limit::bigint)),
    'truncated', (
      s.expiring_soon_count::bigint > (v_offset::bigint + v_limit::bigint)
      OR s.eligible_expiry_count::bigint > (v_offset::bigint + v_limit::bigint)
    ),
    'truncated_members', (
      s.expiring_soon_count::bigint > (v_offset::bigint + v_limit::bigint)
      OR s.eligible_expiry_count::bigint > (v_offset::bigint + v_limit::bigint)
    ),
    'truncated_logs', false,
    'member_limit', v_limit,
    'member_offset', v_offset,
    'source', 'rpc'
  )
  INTO v_result
  FROM summary s;

  RETURN v_result;
END $fn$;

REVOKE ALL ON FUNCTION public.fn_commander_comp_liability_aging(integer, integer, integer, timestamptz, integer, integer)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_commander_comp_liability_aging(integer, integer, integer, timestamptz, integer, integer)
  TO service_role;

COMMENT ON FUNCTION public.fn_commander_comp_liability_aging(integer, integer, integer, timestamptz, integer, integer) IS
  'Law-10.5 service-role-only STABLE SECURITY INVOKER RPC computing venue comp liability aging buckets, totals, and offset-paginated expiring-soon and eligible-for-expiry rosters with accurate truncation indicators.';

-- ============================================================================
-- 4. public.fn_commander_jackpot_ledger_mutate (W-2G TIN/event_type + drain + transfer)
-- ============================================================================
UPDATE public.commander_tax_events
   SET event_type = 'bad_beat_jackpot'
 WHERE event_type = 'jackpot';

DROP FUNCTION IF EXISTS public.fn_commander_jackpot_ledger_mutate(integer, text, text, bigint, text, text, text, bigint, text, uuid, text, uuid, date, numeric, text, timestamptz);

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
  p_now timestamptz DEFAULT now(),
  p_tax_event_type text DEFAULT 'bad_beat_jackpot',
  p_auto_drain_backup boolean DEFAULT false,
  p_target_pool_key text DEFAULT NULL,
  p_idempotency_key text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, public
SET lock_timeout = '2s'
SET statement_timeout = '8s'
AS $fn$
DECLARE
  c_no_tin_note CONSTANT text :=
    'Net Of Buy-In Under IRS W-2G Rules. Record At The Window Whether The Winner Furnished A Taxpayer ID. If It Is Refused, 24% Backup Withholding Applies To The Full Winnings. The W-2G Cannot Be Generated Until This Is Recorded.';
  v_pool_key text;
  v_entry_type text;
  v_notes text;
  v_created_by text;
  v_backup_pool_key text;
  v_effective_backup_key text := NULL;
  v_target_pool text := NULL;
  v_cage_idem text;
  v_transfer_idem text;
  v_ledger_idem text;
  v_tax_notes text;
  v_tax_source_tag text := NULL;
  v_tax_event_type text;
  v_auto_drain boolean;
  v_now timestamptz;
  v_write_now timestamptz;
  v_pool_last_at timestamptz := NULL;
  v_backup_last_at timestamptz := NULL;
  v_target_last_at timestamptz := NULL;
  v_lock_pool_a text;
  v_lock_pool_b text;
  v_seed_cents bigint;
  v_tax_threshold numeric;
  v_tax_event_date date;
  v_current_balance_cents bigint := 0;
  v_after_primary_cents bigint := 0;
  v_pool_balance_cents bigint := 0;
  v_target_balance_cents bigint := 0;
  v_after_target_cents bigint := 0;
  v_backup_balance_cents bigint := NULL;
  v_backup_transfer_cents bigint := 0;
  v_house_topup_cents bigint := 0;
  v_amount_dollars numeric := 0;
  v_entry public.commander_jackpot_ledger;
  v_existing_entry public.commander_jackpot_ledger;
  v_target_entry public.commander_jackpot_ledger;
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
  v_record_tag text;
  v_prior_tin_status text := NULL;
  v_tin_status text := NULL;
  v_tin_status_at timestamptz := NULL;
  v_withholding_required boolean := false;
  v_withholding_rate numeric := NULL;
  v_withholding_amount numeric := NULL;
  v_final_tax_notes text := NULL;
  v_in_collision_id uuid := NULL;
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
  IF v_entry_type NOT IN ('drop', 'payout', 'seed_in', 'adjustment', 'transfer') THEN
    RAISE EXCEPTION 'fn_commander_jackpot_ledger_mutate: invalid p_entry_type %',
      COALESCE(p_entry_type, '<null>')
      USING ERRCODE = '22023';
  END IF;

  IF p_amount_cents IS NULL THEN
    RAISE EXCEPTION 'fn_commander_jackpot_ledger_mutate: p_amount_cents is required'
      USING ERRCODE = '22023';
  END IF;

  IF v_entry_type IN ('drop', 'payout', 'seed_in', 'transfer') AND p_amount_cents <= 0 THEN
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

  v_tax_event_type := lower(COALESCE(NULLIF(btrim(COALESCE(p_tax_event_type, '')), ''), 'bad_beat_jackpot'));
  IF v_tax_event_type NOT IN ('high_hand', 'bad_beat_jackpot', 'cash_jackpot', 'promotion', 'tournament_win', 'other') THEN
    RAISE EXCEPTION 'fn_commander_jackpot_ledger_mutate: invalid p_tax_event_type %',
      COALESCE(p_tax_event_type, '<null>')
      USING ERRCODE = '22023';
  END IF;

  v_notes := NULLIF(btrim(COALESCE(p_notes, '')), '');
  v_created_by := NULLIF(btrim(COALESCE(p_created_by, '')), '');
  v_backup_pool_key := NULLIF(btrim(COALESCE(p_backup_pool_key, '')), '');
  v_target_pool := NULLIF(btrim(COALESCE(p_target_pool_key, '')), '');
  v_cage_idem := NULLIF(btrim(COALESCE(p_cage_idempotency_key, '')), '');
  v_transfer_idem := COALESCE(NULLIF(btrim(COALESCE(p_idempotency_key, '')), ''), v_cage_idem);
  v_tax_notes := NULLIF(btrim(COALESCE(p_tax_notes, '')), '');
  v_auto_drain := COALESCE(p_auto_drain_backup, false);
  v_now := COALESCE(p_now, now());

  IF v_entry_type = 'transfer' THEN
    IF v_target_pool IS NULL OR v_target_pool = v_pool_key THEN
      RAISE EXCEPTION 'fn_commander_jackpot_ledger_mutate: valid distinct p_target_pool_key is required for transfer'
        USING ERRCODE = '22023';
    END IF;
  END IF;

  IF v_entry_type = 'payout' THEN
    IF v_seed_cents > 0 AND v_backup_pool_key IS NOT NULL AND v_backup_pool_key = v_pool_key THEN
      RAISE EXCEPTION 'fn_commander_jackpot_ledger_mutate: p_backup_pool_key must differ from p_pool_key'
        USING ERRCODE = '22023';
    END IF;
    IF v_backup_pool_key IS NOT NULL THEN
      v_effective_backup_key := v_backup_pool_key;
    ELSIF v_auto_drain AND v_pool_key = 'primary_bbj' THEN
      v_effective_backup_key := 'backup_bbj';
    END IF;
    IF v_effective_backup_key IS NOT NULL AND v_effective_backup_key = v_pool_key THEN
      RAISE EXCEPTION 'fn_commander_jackpot_ledger_mutate: backup pool key must differ from p_pool_key'
        USING ERRCODE = '22023';
    END IF;
  END IF;

  -- Strict total-order advisory lock hierarchy: venue lock first, then
  -- canonical ordered per-pool locks to eliminate deadlocks across concurrent
  -- payouts, auto-drains, and cross-pool transfers.
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('commander_jackpot_ledger:' || p_venue_id::text, 0)
  );

  IF v_entry_type = 'transfer' THEN
    v_lock_pool_a := LEAST(v_pool_key, v_target_pool);
    v_lock_pool_b := GREATEST(v_pool_key, v_target_pool);
    PERFORM pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended('commander_jackpot_ledger:' || p_venue_id::text || ':' || v_lock_pool_a, 0)
    );
    PERFORM pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended('commander_jackpot_ledger:' || p_venue_id::text || ':' || v_lock_pool_b, 0)
    );

    IF v_transfer_idem IS NOT NULL THEN
      SELECT l.*
        INTO v_entry
        FROM public.commander_jackpot_ledger l
       WHERE l.idempotency_key = v_transfer_idem
       LIMIT 1;

      IF FOUND THEN
        SELECT l.*
          INTO v_target_entry
          FROM public.commander_jackpot_ledger l
         WHERE l.idempotency_key = v_transfer_idem || ':in'
           AND l.venue_id = p_venue_id
         LIMIT 1;

        IF v_entry.venue_id IS DISTINCT FROM p_venue_id
           OR v_entry.pool_key IS DISTINCT FROM v_pool_key
           OR v_entry.entry_type IS DISTINCT FROM 'adjustment'
           OR v_entry.amount_cents IS DISTINCT FROM (-p_amount_cents)
           OR v_target_entry.id IS NULL
           OR v_target_entry.entry_type IS DISTINCT FROM 'seed_in'
           OR v_target_entry.pool_key IS DISTINCT FROM v_target_pool
           OR v_target_entry.amount_cents IS DISTINCT FROM p_amount_cents THEN
          RAISE EXCEPTION 'fn_commander_jackpot_ledger_mutate: idempotency_key conflict'
            USING ERRCODE = '23505';
        END IF;

        RETURN jsonb_build_object(
          'entry', to_jsonb(v_entry),
          'target_entry', to_jsonb(v_target_entry),
          'balance_after_cents', v_entry.balance_after_cents,
          'target_balance_after_cents', v_target_entry.balance_after_cents,
          'pool_balance_cents', v_entry.balance_after_cents,
          'target_pool_balance_cents', v_target_entry.balance_after_cents,
          'replayed', true,
          'backup_auto_seed', NULL,
          'cage_recorded', false,
          'cage_tx_id', NULL,
          'tax_event_id', NULL,
          'backup_balance_cents', NULL
        );
      END IF;

      SELECT l.id
        INTO v_in_collision_id
        FROM public.commander_jackpot_ledger l
       WHERE l.idempotency_key = v_transfer_idem || ':in'
       LIMIT 1;
      IF v_in_collision_id IS NOT NULL THEN
        RAISE EXCEPTION 'fn_commander_jackpot_ledger_mutate: idempotency_key conflict'
          USING ERRCODE = '23505';
      END IF;
    END IF;

    SELECT l.balance_after_cents, l.created_at
      INTO v_current_balance_cents, v_pool_last_at
      FROM public.commander_jackpot_ledger l
     WHERE l.venue_id = p_venue_id
       AND l.pool_key = v_pool_key
     ORDER BY l.created_at DESC, l.id DESC
     LIMIT 1;
    v_current_balance_cents := COALESCE(v_current_balance_cents, 0);

    IF v_current_balance_cents < p_amount_cents THEN
      RAISE EXCEPTION 'Insufficient Pool Balance'
        USING ERRCODE = 'P0001';
    END IF;

    SELECT l.balance_after_cents, l.created_at
      INTO v_target_balance_cents, v_target_last_at
      FROM public.commander_jackpot_ledger l
     WHERE l.venue_id = p_venue_id
       AND l.pool_key = v_target_pool
     ORDER BY l.created_at DESC, l.id DESC
     LIMIT 1;
    v_target_balance_cents := COALESCE(v_target_balance_cents, 0);

    v_write_now := GREATEST(
      v_now,
      COALESCE(v_pool_last_at + interval '1 millisecond', v_now),
      COALESCE(v_target_last_at + interval '1 millisecond', v_now)
    );

    v_after_primary_cents := v_current_balance_cents - p_amount_cents;
    v_after_target_cents := v_target_balance_cents + p_amount_cents;

    INSERT INTO public.commander_jackpot_ledger
      (venue_id, pool_key, entry_type, amount_cents, balance_after_cents, notes, created_by, created_at, idempotency_key)
    VALUES
      (p_venue_id,
       v_pool_key,
       'adjustment',
       -p_amount_cents,
       v_after_primary_cents,
       '[TRANSFER_TO:' || v_target_pool || '] ' || COALESCE(v_notes, 'Transfer'),
       v_created_by,
       v_write_now,
       v_transfer_idem)
    RETURNING * INTO v_entry;

    INSERT INTO public.commander_jackpot_ledger
      (venue_id, pool_key, entry_type, amount_cents, balance_after_cents, notes, created_by, created_at, idempotency_key)
    VALUES
      (p_venue_id,
       v_target_pool,
       'seed_in',
       p_amount_cents,
       v_after_target_cents,
       '[TRANSFER_FROM:' || v_pool_key || '] ' || COALESCE(v_notes, 'Transfer'),
       v_created_by,
       v_write_now,
       CASE WHEN v_transfer_idem IS NOT NULL THEN v_transfer_idem || ':in' ELSE NULL END)
    RETURNING * INTO v_target_entry;

    RETURN jsonb_build_object(
      'entry', to_jsonb(v_entry),
      'target_entry', to_jsonb(v_target_entry),
      'balance_after_cents', v_after_primary_cents,
      'target_balance_after_cents', v_after_target_cents,
      'pool_balance_cents', v_after_primary_cents,
      'target_pool_balance_cents', v_after_target_cents,
      'replayed', false,
      'backup_auto_seed', NULL,
      'cage_recorded', false,
      'cage_tx_id', NULL,
      'tax_event_id', NULL,
      'backup_balance_cents', NULL
    );
  END IF;

  IF v_effective_backup_key IS NOT NULL THEN
    v_lock_pool_a := LEAST(v_pool_key, v_effective_backup_key);
    v_lock_pool_b := GREATEST(v_pool_key, v_effective_backup_key);
    PERFORM pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended('commander_jackpot_ledger:' || p_venue_id::text || ':' || v_lock_pool_a, 0)
    );
    PERFORM pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended('commander_jackpot_ledger:' || p_venue_id::text || ':' || v_lock_pool_b, 0)
    );
  ELSE
    PERFORM pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended('commander_jackpot_ledger:' || p_venue_id::text || ':' || v_pool_key, 0)
    );
  END IF;

  -- Enforce idempotency across ALL non-transfer mutations (including payout
  -- retries using p_cage_idempotency_key) before reading/mutating pool balances.
  v_ledger_idem := COALESCE(
    NULLIF(btrim(COALESCE(p_idempotency_key, '')), ''),
    CASE WHEN v_entry_type = 'payout' THEN v_cage_idem ELSE NULL END
  );

  IF v_ledger_idem IS NOT NULL THEN
    SELECT l.*
      INTO v_existing_entry
      FROM public.commander_jackpot_ledger l
     WHERE l.idempotency_key = v_ledger_idem
     LIMIT 1;

    IF FOUND THEN
      IF v_existing_entry.venue_id IS DISTINCT FROM p_venue_id
         OR v_existing_entry.pool_key IS DISTINCT FROM v_pool_key
         OR v_existing_entry.entry_type IS DISTINCT FROM v_entry_type
         OR v_existing_entry.amount_cents IS DISTINCT FROM p_amount_cents THEN
        RAISE EXCEPTION 'fn_commander_jackpot_ledger_mutate: idempotency_key conflict'
          USING ERRCODE = '23505';
      END IF;

      IF v_entry_type = 'payout' AND v_cage_idem IS NOT NULL THEN
        SELECT ct.id
          INTO v_cage_tx_id
          FROM public.commander_cash_transactions ct
         WHERE ct.idempotency_key = v_cage_idem
           AND ct.venue_id = p_venue_id
         LIMIT 1;
        v_cage_recorded := (v_cage_tx_id IS NOT NULL);
      END IF;

      IF v_entry_type = 'payout' AND p_tax_player_id IS NOT NULL THEN
        SELECT te.id
          INTO v_tax_event_id
          FROM public.commander_tax_events te
         WHERE te.venue_id = p_venue_id
           AND position('[RECORD_ID:' || v_existing_entry.id::text || ']' IN COALESCE(te.notes, '')) > 0
         ORDER BY te.created_at DESC
         LIMIT 1;
      END IF;

      SELECT l.balance_after_cents
        INTO v_pool_balance_cents
        FROM public.commander_jackpot_ledger l
       WHERE l.venue_id = p_venue_id
         AND l.pool_key = v_pool_key
       ORDER BY l.created_at DESC, l.id DESC
       LIMIT 1;
      v_pool_balance_cents := COALESCE(v_pool_balance_cents, v_existing_entry.balance_after_cents);

      IF v_effective_backup_key IS NOT NULL THEN
        SELECT l.balance_after_cents
          INTO v_backup_balance_cents
          FROM public.commander_jackpot_ledger l
         WHERE l.venue_id = p_venue_id
           AND l.pool_key = v_effective_backup_key
         ORDER BY l.created_at DESC, l.id DESC
         LIMIT 1;
      END IF;

      RETURN jsonb_build_object(
        'entry', to_jsonb(v_existing_entry),
        'backup_auto_seed', NULL,
        'cage_recorded', v_cage_recorded,
        'cage_tx_id', v_cage_tx_id,
        'tax_event_id', v_tax_event_id,
        'pool_balance_cents', v_pool_balance_cents,
        'balance_after_cents', v_existing_entry.balance_after_cents,
        'backup_balance_cents', v_backup_balance_cents,
        'replayed', true
      );
    END IF;
  END IF;

  SELECT l.balance_after_cents, l.created_at
    INTO v_current_balance_cents, v_pool_last_at
    FROM public.commander_jackpot_ledger l
   WHERE l.venue_id = p_venue_id
     AND l.pool_key = v_pool_key
   ORDER BY l.created_at DESC, l.id DESC
   LIMIT 1;
  v_current_balance_cents := COALESCE(v_current_balance_cents, 0);

  IF v_effective_backup_key IS NOT NULL THEN
    SELECT l.balance_after_cents, l.created_at
      INTO v_backup_balance_cents, v_backup_last_at
      FROM public.commander_jackpot_ledger l
     WHERE l.venue_id = p_venue_id
       AND l.pool_key = v_effective_backup_key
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
    (venue_id, pool_key, entry_type, amount_cents, balance_after_cents, notes, created_by, created_at, idempotency_key)
  VALUES
    (p_venue_id, v_pool_key, v_entry_type, p_amount_cents, v_after_primary_cents,
     v_notes, v_created_by, v_write_now, v_ledger_idem)
  RETURNING * INTO v_entry;

  v_pool_balance_cents := v_after_primary_cents;

  IF v_entry_type = 'payout' THEN
    v_amount_dollars := round(p_amount_cents / 100.0, 2);

    IF v_seed_cents > 0 THEN
      IF v_effective_backup_key IS NOT NULL THEN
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
          (p_venue_id, v_effective_backup_key, 'transfer_out', v_backup_transfer_cents, v_backup_balance_cents,
           'Auto-Seed Transfer Out To ' || v_pool_key, v_created_by, v_write_now + interval '1 millisecond')
        RETURNING id INTO v_transfer_out_id;

        INSERT INTO public.commander_jackpot_ledger
          (venue_id, pool_key, entry_type, amount_cents, balance_after_cents, notes, created_by, created_at)
        VALUES
          (p_venue_id, v_pool_key, 'seed_in', v_backup_transfer_cents, v_pool_balance_cents,
           'Auto-Seeded From ' || v_effective_backup_key, v_created_by, v_write_now + interval '1 millisecond')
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
             WHEN v_effective_backup_key IS NOT NULL THEN
               'House Top-Up Seed After Backup (' || v_effective_backup_key || ')'
             ELSE 'House Seed In'
           END,
           v_created_by, v_write_now + interval '2 milliseconds')
        RETURNING id INTO v_house_topup_id;
      END IF;

      v_backup_auto_seed := jsonb_build_object(
        'seeded', (v_backup_transfer_cents > 0 OR v_house_topup_cents > 0),
        'requested_seed_cents', v_seed_cents,
        'backup_pool_key', v_effective_backup_key,
        'main_pool_key', v_pool_key,
        'backup_transfer_cents', v_backup_transfer_cents,
        'house_topup_cents', v_house_topup_cents,
        'transfer_amount', round(v_backup_transfer_cents / 100.0, 2),
        'house_topup_amount', round(v_house_topup_cents / 100.0, 2),
        'backup_balance_cents', v_backup_balance_cents,
        'backup_seed_balance_after_cents', v_backup_balance_cents,
        'main_balance_cents', v_pool_balance_cents,
        'main_balance_after_cents', v_pool_balance_cents,
        'backup_balance_after', CASE
          WHEN v_backup_balance_cents IS NOT NULL THEN round(v_backup_balance_cents / 100.0, 2)
          ELSE NULL
        END,
        'backup_seed_balance_after', CASE
          WHEN v_backup_balance_cents IS NOT NULL THEN round(v_backup_balance_cents / 100.0, 2)
          ELSE NULL
        END,
        'main_balance_after', round(v_pool_balance_cents / 100.0, 2),
        'transfer_out_entry_id', v_transfer_out_id,
        'seed_in_entry_id', v_seed_in_id,
        'house_topup_entry_id', v_house_topup_id
      );
    ELSIF v_auto_drain AND v_after_primary_cents = 0 AND v_effective_backup_key IS NOT NULL THEN
      v_backup_transfer_cents := GREATEST(0::bigint, COALESCE(v_backup_balance_cents, 0));
      v_house_topup_cents := 0;
      v_house_topup_id := NULL;

      IF v_backup_transfer_cents > 0 THEN
        v_backup_balance_cents := v_backup_balance_cents - v_backup_transfer_cents;
        v_pool_balance_cents := v_pool_balance_cents + v_backup_transfer_cents;

        INSERT INTO public.commander_jackpot_ledger
          (venue_id, pool_key, entry_type, amount_cents, balance_after_cents, notes, created_by, created_at)
        VALUES
          (p_venue_id, v_effective_backup_key, 'transfer_out', v_backup_transfer_cents, v_backup_balance_cents,
           'Auto-Seed Transfer Out To ' || v_pool_key, v_created_by, v_write_now + interval '1 millisecond')
        RETURNING id INTO v_transfer_out_id;

        INSERT INTO public.commander_jackpot_ledger
          (venue_id, pool_key, entry_type, amount_cents, balance_after_cents, notes, created_by, created_at)
        VALUES
          (p_venue_id, v_pool_key, 'seed_in', v_backup_transfer_cents, v_pool_balance_cents,
           'Auto-Seeded From ' || v_effective_backup_key, v_created_by, v_write_now + interval '1 millisecond')
        RETURNING id INTO v_seed_in_id;
      END IF;

      v_backup_auto_seed := jsonb_build_object(
        'seeded', (v_backup_transfer_cents > 0),
        'requested_seed_cents', v_backup_transfer_cents,
        'backup_pool_key', v_effective_backup_key,
        'main_pool_key', v_pool_key,
        'backup_transfer_cents', v_backup_transfer_cents,
        'house_topup_cents', 0::bigint,
        'transfer_amount', round(v_backup_transfer_cents / 100.0, 2),
        'house_topup_amount', 0::numeric,
        'backup_balance_cents', v_backup_balance_cents,
        'backup_seed_balance_after_cents', v_backup_balance_cents,
        'main_balance_cents', v_pool_balance_cents,
        'main_balance_after_cents', v_pool_balance_cents,
        'backup_balance_after', round(COALESCE(v_backup_balance_cents, 0) / 100.0, 2),
        'backup_seed_balance_after', round(COALESCE(v_backup_balance_cents, 0) / 100.0, 2),
        'main_balance_after', round(v_pool_balance_cents / 100.0, 2),
        'transfer_out_entry_id', v_transfer_out_id,
        'seed_in_entry_id', v_seed_in_id,
        'house_topup_entry_id', NULL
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
      v_record_tag := '[RECORD_ID:' || v_entry.id::text || ']';
      v_tax_source_tag := substring(COALESCE(v_tax_notes, '') FROM '(\[Source:[^\]]+\])');

      SELECT te.id
        INTO v_tax_event_id
        FROM public.commander_tax_events te
       WHERE te.venue_id = p_venue_id
         AND te.player_id = p_tax_player_id
         AND te.event_type = v_tax_event_type
         AND te.event_date = v_tax_event_date
         AND (
           position(v_record_tag IN COALESCE(te.notes, '')) > 0
           OR (v_tax_source_tag IS NOT NULL AND position(v_tax_source_tag IN COALESCE(te.notes, '')) > 0)
         )
       ORDER BY te.created_at DESC
       LIMIT 1;

      IF v_tax_event_id IS NULL THEN
        SELECT te.tin_status
          INTO v_prior_tin_status
          FROM public.commander_tax_events te
         WHERE te.venue_id = p_venue_id
           AND te.player_id = p_tax_player_id
           AND te.tin_status IS NOT NULL
         ORDER BY COALESCE(te.tin_status_at, te.created_at) DESC, te.created_at DESC, te.id DESC
         LIMIT 1;

        IF v_prior_tin_status = 'refused' THEN
          v_tin_status := 'refused';
          v_tin_status_at := v_now;
          v_withholding_required := true;
          v_withholding_rate := 0.24;
          v_withholding_amount := round(v_amount_dollars * 0.24, 2);
        ELSIF v_prior_tin_status = 'on_file' THEN
          v_tin_status := 'on_file';
          v_tin_status_at := v_now;
          v_withholding_required := false;
          v_withholding_rate := NULL;
          v_withholding_amount := NULL;
        ELSE
          v_tin_status := NULL;
          v_tin_status_at := NULL;
          v_withholding_required := false;
          v_withholding_rate := NULL;
          v_withholding_amount := NULL;
        END IF;

        v_final_tax_notes := NULLIF(btrim(concat_ws(
          ' ',
          v_tax_notes,
          CASE
            WHEN v_tax_notes IS NULL OR position(v_record_tag IN v_tax_notes) = 0 THEN v_record_tag
            ELSE NULL
          END,
          CASE
            WHEN v_tin_status IS NULL AND (v_tax_notes IS NULL OR position(c_no_tin_note IN v_tax_notes) = 0) THEN c_no_tin_note
            ELSE NULL
          END
        )), '');

        INSERT INTO public.commander_tax_events
          (venue_id, player_id, event_type, event_date, gross_amount, buy_in, net_amount,
           tin_status, tin_status_at, withholding_required, withholding_rate, withholding_amount,
           w2g_generated, notes, created_at)
        VALUES
          (p_venue_id, p_tax_player_id, v_tax_event_type, v_tax_event_date, v_amount_dollars, 0, v_amount_dollars,
           v_tin_status, v_tin_status_at, v_withholding_required, v_withholding_rate, v_withholding_amount,
           false, v_final_tax_notes, v_now)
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
    'balance_after_cents', v_pool_balance_cents,
    'backup_balance_cents', v_backup_balance_cents,
    'replayed', false
  );
END $fn$;

REVOKE ALL ON FUNCTION public.fn_commander_jackpot_ledger_mutate(integer, text, text, bigint, text, text, text, bigint, text, uuid, text, uuid, date, numeric, text, timestamptz, text, boolean, text, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_commander_jackpot_ledger_mutate(integer, text, text, bigint, text, text, text, bigint, text, uuid, text, uuid, date, numeric, text, timestamptz, text, boolean, text, text)
  TO service_role;

COMMENT ON FUNCTION public.fn_commander_jackpot_ledger_mutate(integer, text, text, bigint, text, text, text, bigint, text, uuid, text, uuid, date, numeric, text, timestamptz, text, boolean, text, text) IS
  'Law-10.5 service-role-only SECURITY INVOKER atomic jackpot pool ledger mutation RPC. Enforces canonical lock ordering, validates W-2G event_type and TIN withholding carryover, supports zero-topup backup auto-drain, and executes atomic idempotent pool-to-pool transfers.';

-- ============================================================================
-- 5. public.fn_commander_promo_payout_atomic (exact cents + TIN + linked HH)
-- ============================================================================
DROP FUNCTION IF EXISTS public.fn_commander_promo_payout_atomic(integer, text, uuid, text, numeric, text, uuid, integer, uuid, uuid, text, text, jsonb, text, text, date, numeric, jsonb, timestamptz);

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
  p_now timestamptz DEFAULT now(),
  p_linked_promotion_id uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, public
SET lock_timeout = '2s'
SET statement_timeout = '8s'
AS $fn$
DECLARE
  c_no_tin_note CONSTANT text :=
    'Net Of Buy-In Under IRS W-2G Rules. Record At The Window Whether The Winner Furnished A Taxpayer ID. If It Is Refused, 24% Backup Withholding Applies To The Full Winnings. The W-2G Cannot Be Generated Until This Is Recorded.';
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
  v_linked_record_tag text := NULL;
  v_linked_source_tag text := NULL;
  v_amount numeric := 0;
  v_player_id uuid := NULL;
  v_player_name text := 'Winner';
  v_table_number integer := NULL;
  v_cage_label text := 'Promotion Payout';
  v_hh public.commander_high_hands;
  v_award public.commander_promotion_awards;
  v_linked_award public.commander_promotion_awards;
  v_linked_award_id uuid := NULL;
  v_linked_award_voided_count integer := 0;
  v_linked_hh_id uuid := NULL;
  v_linked_hh_text text := NULL;
  v_linked_hh_voided boolean := false;
  v_probe_award_type text := NULL;
  v_probe_meta jsonb := NULL;
  v_probe_notes text := NULL;
  v_record jsonb := NULL;
  v_cage_tx_id uuid := NULL;
  v_cage_existing_venue_id integer := NULL;
  v_cage_existing_type text := NULL;
  v_cage_existing_amount numeric := NULL;
  v_tax_event_id uuid := NULL;
  v_prior_tin_status text := NULL;
  v_tin_status text := NULL;
  v_tin_status_at timestamptz := NULL;
  v_withholding_required boolean := false;
  v_withholding_rate numeric := NULL;
  v_withholding_amount numeric := NULL;
  v_tax_deleted integer := 0;
  v_tax_annotated integer := 0;
  v_tax_voided_count integer := 0;
  v_print_job_id uuid := NULL;
  v_meta_patch jsonb;
  v_linked_promo_exists boolean := false;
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

  v_tax_type := lower(COALESCE(
    NULLIF(btrim(COALESCE(p_tax_event_type, '')), ''),
    CASE WHEN v_source_kind = 'high_hand' THEN 'high_hand' ELSE 'promotion' END
  ));
  IF v_tax_type NOT IN ('high_hand', 'bad_beat_jackpot', 'cash_jackpot', 'promotion', 'tournament_win', 'other') THEN
    RAISE EXCEPTION 'fn_commander_promo_payout_atomic: invalid p_tax_event_type %',
      COALESCE(p_tax_event_type, '<null>')
      USING ERRCODE = '22023';
  END IF;

  IF p_promotion_id IS NOT NULL AND NOT EXISTS (
    SELECT 1
      FROM public.commander_promotions p
     WHERE p.id = p_promotion_id
       AND p.venue_id = p_venue_id
  ) THEN
    RAISE EXCEPTION 'fn_commander_promo_payout_atomic: promotion_id % does not belong to venue %',
      p_promotion_id, p_venue_id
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
    -- Canonical per-high-hand advisory lock shared with linked award void path
    -- so concurrent high-hand void and linked award void cannot AB-BA deadlock.
    PERFORM pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended('cmd_hh_award_link:' || p_venue_id::text || ':' || p_record_id::text, 0)
    );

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

      IF p_linked_promotion_id IS NOT NULL THEN
        SELECT EXISTS (
          SELECT 1
            FROM public.commander_promotions p
           WHERE p.id = p_linked_promotion_id
             AND p.venue_id = p_venue_id
        ) INTO v_linked_promo_exists;

        IF NOT v_linked_promo_exists THEN
          RAISE EXCEPTION 'fn_commander_promo_payout_atomic: p_linked_promotion_id % not found for venue %',
            p_linked_promotion_id, p_venue_id
            USING ERRCODE = '22023';
        END IF;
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
             promotion_id = COALESCE(p_promotion_id, p_linked_promotion_id, h.promotion_id),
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

      IF p_linked_promotion_id IS NOT NULL THEN
        SELECT a.*
          INTO v_linked_award
          FROM public.commander_promotion_awards a
         WHERE a.venue_id = p_venue_id
           AND a.promotion_id = p_linked_promotion_id
           AND a.status IS DISTINCT FROM 'void'
           AND (
             a.metadata->>'high_hand_id' = p_record_id::text
             OR a.notes = 'High Hand ID ' || p_record_id::text
           )
         ORDER BY a.created_at DESC
         LIMIT 1
         FOR UPDATE;

        IF FOUND THEN
          IF v_linked_award.status IS DISTINCT FROM 'paid' THEN
            UPDATE public.commander_promotion_awards a
               SET status      = 'paid',
                   prize_value = v_amount,
                   player_id   = COALESCE(v_player_id, a.player_id),
                   player_name = COALESCE(NULLIF(btrim(COALESCE(p_player_name, '')), ''), a.player_name),
                   approved_by = COALESCE(a.approved_by, p_staff_id),
                   approved_at = COALESCE(a.approved_at, v_now),
                   paid_at     = COALESCE(a.paid_at, v_now),
                   metadata    = COALESCE(a.metadata, '{}'::jsonb) || COALESCE(p_metadata, '{}'::jsonb) || jsonb_build_object('high_hand_id', p_record_id)
             WHERE a.id = v_linked_award.id
               AND a.venue_id = p_venue_id
            RETURNING a.* INTO v_linked_award;
          END IF;
        ELSE
          INSERT INTO public.commander_promotion_awards
            (venue_id, promotion_id, player_id, player_name, award_type, prize_value,
             prize_description, status, approved_by, approved_at, paid_at, notes, metadata)
          VALUES
            (p_venue_id,
             p_linked_promotion_id,
             v_player_id,
             COALESCE(NULLIF(btrim(COALESCE(p_player_name, '')), ''), NULLIF(btrim(COALESCE(v_hh.player_name, '')), ''), 'Player'),
             'high_hand',
             v_amount,
             COALESCE(NULLIF(btrim(COALESCE(v_hh.hand_rank, '')), ''), 'High Hand Winner'),
             'paid',
             p_staff_id,
             v_now,
             v_now,
             'High Hand ID ' || p_record_id::text,
             COALESCE(p_metadata, '{}'::jsonb) || jsonb_build_object('high_hand_id', p_record_id))
          RETURNING * INTO v_linked_award;
        END IF;

        v_linked_award_id := v_linked_award.id;
      END IF;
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

      -- Symmetric cascade: void any venue-scoped linked high-hand promotion awards.
      UPDATE public.commander_promotion_awards a
         SET status   = 'void',
             metadata = COALESCE(a.metadata, '{}'::jsonb) || jsonb_build_object(
               'updated_by', p_staff_id,
               'updated_at', v_now_iso,
               'voided_via_high_hand', p_record_id
             )
       WHERE a.venue_id = p_venue_id
         AND a.award_type = 'high_hand'
         AND a.status IS DISTINCT FROM 'void'
         AND (
           a.metadata->>'high_hand_id' = p_record_id::text
           OR a.notes = 'High Hand ID ' || p_record_id::text
         );
      GET DIAGNOSTICS v_linked_award_voided_count = ROW_COUNT;

      v_record := to_jsonb(v_hh);
    END IF;
  ELSE
    -- Acquire canonical per-high-hand advisory lock BEFORE row-locking the
    -- award when voiding a high-hand award, matching the high_hand void lock order.
    IF v_action = 'void' THEN
      SELECT a.award_type, a.metadata, a.notes
        INTO v_probe_award_type, v_probe_meta, v_probe_notes
        FROM public.commander_promotion_awards a
       WHERE a.id = p_record_id
         AND a.venue_id = p_venue_id;

      IF FOUND AND v_probe_award_type = 'high_hand' THEN
        v_linked_hh_text := NULLIF(btrim(COALESCE(v_probe_meta->>'high_hand_id', '')), '');
        IF v_linked_hh_text IS NOT NULL
           AND v_linked_hh_text ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' THEN
          v_linked_hh_id := v_linked_hh_text::uuid;
        ELSE
          v_linked_hh_text := substring(
            COALESCE(v_probe_notes, '')
            FROM 'High Hand ID ([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})'
          );
          IF v_linked_hh_text IS NOT NULL THEN
            v_linked_hh_id := v_linked_hh_text::uuid;
          END IF;
        END IF;

        IF v_linked_hh_id IS NOT NULL THEN
          PERFORM pg_catalog.pg_advisory_xact_lock(
            pg_catalog.hashtextextended('cmd_hh_award_link:' || p_venue_id::text || ':' || v_linked_hh_id::text, 0)
          );
        END IF;
      END IF;
      v_linked_hh_id := NULL;
      v_linked_hh_text := NULL;
    END IF;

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

      v_amount := round(COALESCE(p_prize_amount, v_award.prize_value, 0), 2);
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
               WHEN p_prize_amount IS NOT NULL THEN round(p_prize_amount, 2)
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

      v_amount := round(v_award.prize_value, 2);
      v_player_id := v_award.player_id;
      v_record := to_jsonb(v_award);
    ELSE
      IF v_award.status = 'void' THEN
        RAISE EXCEPTION 'fn_commander_promo_payout_atomic: promotion award % is already void',
          p_record_id
          USING ERRCODE = 'P0001';
      END IF;

      -- Extract any linked high hand ID BEFORE updating a.notes so a staff void
      -- reason in p_notes never obscures a legacy notes-only High Hand ID link.
      IF v_award.award_type = 'high_hand' THEN
        v_linked_hh_text := NULLIF(btrim(COALESCE(v_award.metadata->>'high_hand_id', '')), '');
        IF v_linked_hh_text IS NOT NULL
           AND v_linked_hh_text ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' THEN
          v_linked_hh_id := v_linked_hh_text::uuid;
        ELSE
          v_linked_hh_text := substring(
            COALESCE(v_award.notes, '')
            FROM 'High Hand ID ([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})'
          );
          IF v_linked_hh_text IS NOT NULL THEN
            v_linked_hh_id := v_linked_hh_text::uuid;
          END IF;
        END IF;

        IF v_linked_hh_id IS NOT NULL THEN
          v_linked_record_tag := '[RECORD_ID:' || v_linked_hh_id::text || ']';
          v_linked_source_tag := '[Source: high-hand:' || v_linked_hh_id::text || ']';
          v_meta_patch := v_meta_patch || jsonb_build_object('high_hand_id', v_linked_hh_id);
        END IF;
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
        SELECT te.tin_status
          INTO v_prior_tin_status
          FROM public.commander_tax_events te
         WHERE te.venue_id = p_venue_id
           AND te.player_id = v_player_id
           AND te.tin_status IS NOT NULL
         ORDER BY COALESCE(te.tin_status_at, te.created_at) DESC, te.created_at DESC, te.id DESC
         LIMIT 1;

        IF v_prior_tin_status = 'refused' THEN
          v_tin_status := 'refused';
          v_tin_status_at := v_now;
          v_withholding_required := true;
          v_withholding_rate := 0.24;
          v_withholding_amount := round(v_amount * 0.24, 2);
        ELSIF v_prior_tin_status = 'on_file' THEN
          v_tin_status := 'on_file';
          v_tin_status_at := v_now;
          v_withholding_required := false;
          v_withholding_rate := NULL;
          v_withholding_amount := NULL;
        ELSE
          v_tin_status := NULL;
          v_tin_status_at := NULL;
          v_withholding_required := false;
          v_withholding_rate := NULL;
          v_withholding_amount := NULL;
        END IF;

        v_tax_notes := btrim(
          concat_ws(
            ' ',
            CASE WHEN v_player_name <> '' THEN '[Player: ' || v_player_name || ']' ELSE NULL END,
            v_source_tag,
            v_record_tag,
            NULLIF(btrim(COALESCE(p_notes, '')), ''),
            CASE
              WHEN v_tin_status IS NULL AND position(c_no_tin_note IN COALESCE(p_notes, '')) = 0 THEN c_no_tin_note
              ELSE NULL
            END
          )
        );

        INSERT INTO public.commander_tax_events
          (venue_id, player_id, event_type, event_date, gross_amount, buy_in, net_amount,
           tin_status, tin_status_at, withholding_required, withholding_rate, withholding_amount,
           w2g_generated, notes, created_at)
        VALUES
          (p_venue_id, v_player_id, v_tax_type, v_tax_event_date, v_amount, 0, v_amount,
           v_tin_status, v_tin_status_at, v_withholding_required, v_withholding_rate, v_withholding_amount,
           false, v_tax_notes, v_now)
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

    WITH voided_cage AS (
      UPDATE public.commander_cash_transactions ct
         SET voided_at   = v_now,
             voided_by   = p_staff_id,
             void_reason = COALESCE(
               NULLIF(btrim(COALESCE(p_notes, '')), ''),
               CASE WHEN v_source_kind = 'high_hand' THEN 'High Hand Voided' ELSE 'Promotion Award Voided' END
             )
       WHERE ct.venue_id = p_venue_id
         AND (
           ct.idempotency_key = v_effective_cage_idem
           OR (v_linked_hh_id IS NOT NULL AND ct.idempotency_key = 'promo-payout:high-hand:' || v_linked_hh_id::text)
         )
         AND ct.voided_at IS NULL
      RETURNING ct.id
    )
    SELECT vc.id
      INTO v_cage_tx_id
      FROM voided_cage vc
     ORDER BY vc.id ASC
     LIMIT 1;

    DELETE FROM public.commander_tax_events te
     WHERE te.venue_id = p_venue_id
       AND COALESCE(te.w2g_generated, false) = false
       AND (
         position(v_record_tag IN COALESCE(te.notes, '')) > 0
         OR position(v_source_tag IN COALESCE(te.notes, '')) > 0
         OR (v_linked_record_tag IS NOT NULL AND position(v_linked_record_tag IN COALESCE(te.notes, '')) > 0)
         OR (v_linked_source_tag IS NOT NULL AND position(v_linked_source_tag IN COALESCE(te.notes, '')) > 0)
       );
    GET DIAGNOSTICS v_tax_deleted = ROW_COUNT;

    UPDATE public.commander_tax_events te
       SET notes = btrim(COALESCE(te.notes, '')) || ' [VOIDED]'
     WHERE te.venue_id = p_venue_id
       AND te.w2g_generated = true
       AND (
         position(v_record_tag IN COALESCE(te.notes, '')) > 0
         OR position(v_source_tag IN COALESCE(te.notes, '')) > 0
         OR (v_linked_record_tag IS NOT NULL AND position(v_linked_record_tag IN COALESCE(te.notes, '')) > 0)
         OR (v_linked_source_tag IS NOT NULL AND position(v_linked_source_tag IN COALESCE(te.notes, '')) > 0)
       )
       AND position('[VOIDED]' IN COALESCE(te.notes, '')) = 0;
    GET DIAGNOSTICS v_tax_annotated = ROW_COUNT;

    v_tax_voided_count := v_tax_deleted + v_tax_annotated;

    IF v_linked_hh_id IS NOT NULL THEN
      UPDATE public.commander_high_hands h
         SET status      = 'rejected',
             verified    = false,
             verified_at = NULL,
             verified_by = NULL,
             updated_at  = v_now
       WHERE h.id = v_linked_hh_id
         AND h.venue_id = p_venue_id
         AND h.status IS DISTINCT FROM 'rejected';
      v_linked_hh_voided := FOUND;
    END IF;
  END IF;

  RETURN jsonb_build_object(
    'record', v_record,
    'cage_tx_id', v_cage_tx_id,
    'tax_event_id', v_tax_event_id,
    'tax_voided_count', v_tax_voided_count,
    'print_job_id', v_print_job_id,
    'linked_award_id', v_linked_award_id,
    'linked_award', CASE WHEN v_linked_award_id IS NOT NULL THEN to_jsonb(v_linked_award) ELSE NULL END,
    'linked_award_voided_count', v_linked_award_voided_count,
    'linked_high_hand_id', v_linked_hh_id,
    'linked_high_hand_voided', v_linked_hh_voided
  );
END $fn$;

REVOKE ALL ON FUNCTION public.fn_commander_promo_payout_atomic(integer, text, uuid, text, numeric, text, uuid, integer, uuid, uuid, text, text, jsonb, text, text, date, numeric, jsonb, timestamptz, uuid)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_commander_promo_payout_atomic(integer, text, uuid, text, numeric, text, uuid, integer, uuid, uuid, text, text, jsonb, text, text, date, numeric, jsonb, timestamptz, uuid)
  TO service_role;

COMMENT ON FUNCTION public.fn_commander_promo_payout_atomic(integer, text, uuid, text, numeric, text, uuid, integer, uuid, uuid, text, text, jsonb, text, text, date, numeric, jsonb, timestamptz, uuid) IS
  'Law-10.5 service-role-only SECURITY INVOKER atomic high-hand and promotion award pay/void RPC. Preserves exact-cent prize values, enforces TIN backup withholding carryover, atomically creates linked high-hand awards, and cascade-voids linked high hands, cage payouts, and W-2G records.';

-- ============================================================================
-- 6. Pre-commit execution probes (all mutations unwound via probe-unwind)
-- ============================================================================

-- @probe-for: public.fn_commander_display_heartbeat_telemetry
DO $probe$
DECLARE
  v_is_definer boolean;
  v_config text[];
  v_venue_id integer := 2026121301;
  v_device_id text := 'probe-tv-' || left(replace(gen_random_uuid()::text, '-', ''), 8);
  v_now timestamptz := '2026-12-13T06:45:00Z'::timestamptz;
  v_orig_updated_at timestamptz;
  v_after_hb_updated_at timestamptz;
  v_after_cfg_updated_at timestamptz;
  v_res jsonb;
  v_refused_bad_venue boolean := false;
  v_refused_bad_device boolean := false;
BEGIN
  SELECT p.prosecdef, p.proconfig
    INTO v_is_definer, v_config
    FROM pg_catalog.pg_proc p
    JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
   WHERE n.nspname = 'public'
     AND p.proname = 'fn_commander_display_heartbeat_telemetry'
     AND pg_catalog.pg_get_function_identity_arguments(p.oid) = 'p_venue_id integer, p_device_id text, p_telemetry jsonb, p_reported_screen text, p_reported_tournament_id uuid, p_now timestamp with time zone';

  IF v_is_definer IS DISTINCT FROM false
     OR NOT ('search_path=pg_catalog, public' = ANY (COALESCE(v_config, ARRAY[]::text[]))) THEN
    RAISE EXCEPTION 'fn_commander_display_heartbeat_telemetry header/search_path check failed';
  END IF;

  IF has_function_privilege('anon', 'public.fn_commander_display_heartbeat_telemetry(integer, text, jsonb, text, uuid, timestamptz)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.fn_commander_display_heartbeat_telemetry(integer, text, jsonb, text, uuid, timestamptz)', 'EXECUTE')
     OR NOT has_function_privilege('service_role', 'public.fn_commander_display_heartbeat_telemetry(integer, text, jsonb, text, uuid, timestamptz)', 'EXECUTE') THEN
    RAISE EXCEPTION 'fn_commander_display_heartbeat_telemetry Law 10.5 privilege check failed';
  END IF;

  INSERT INTO public.poker_venues (id, name, city, state, is_active, is_suppressed, is_sandbox, data_quality)
  VALUES (v_venue_id, 'Phase5 Display Probe Venue', 'Probe City', 'TX', false, true, true, 'name_only')
  ON CONFLICT (id) DO NOTHING;

  INSERT INTO public.commander_table_displays
    (venue_id, device_id, device_name, device_type, display_mode, is_online, config, updated_at)
  VALUES
    (v_venue_id, v_device_id, 'Probe TV 1', 'tv', 'rotation', false,
     jsonb_build_object('theme', 'dark', 'reload_requested_at', '2026-12-13T06:00:00Z'),
     v_now - interval '5 minutes')
  RETURNING updated_at INTO v_orig_updated_at;

  SET LOCAL ROLE service_role;

  v_res := public.fn_commander_display_heartbeat_telemetry(
    v_venue_id, v_device_id,
    jsonb_build_object('app_version', '2.5.0', 'is_fullscreen', true),
    'waitlist', NULL, v_now
  );

  v_after_hb_updated_at := (v_res->>'updated_at')::timestamptz;
  IF (v_res->>'found') IS DISTINCT FROM 'true'
     OR (v_res->>'is_online') IS DISTINCT FROM 'true'
     OR (v_res->>'reported_screen') IS DISTINCT FROM 'waitlist'
     OR (v_res->>'reload_requested_at') IS DISTINCT FROM '2026-12-13T06:00:00Z'
     OR (v_res->'config'->>'theme') IS DISTINCT FROM 'dark'
     OR (v_res->'config'->'telemetry'->>'app_version') IS DISTINCT FROM '2.5.0'
     OR v_after_hb_updated_at IS DISTINCT FROM v_orig_updated_at THEN
    RAISE EXCEPTION 'fn_commander_display_heartbeat_telemetry CAS/merge probe mismatch: % (orig=%)',
      v_res, v_orig_updated_at;
  END IF;

  -- Operational config change must strictly advance updated_at monotonically.
  UPDATE public.commander_table_displays
     SET display_mode = 'waitlist'
   WHERE venue_id = v_venue_id
     AND device_id = v_device_id
  RETURNING updated_at INTO v_after_cfg_updated_at;

  IF v_after_cfg_updated_at IS NULL OR v_after_cfg_updated_at <= v_orig_updated_at THEN
    RAISE EXCEPTION 'trg_commander_table_displays_touch failed monotonic advance (orig=%, after=%)',
      v_orig_updated_at, v_after_cfg_updated_at;
  END IF;

  -- Unregistered device returns found=false without raising.
  v_res := public.fn_commander_display_heartbeat_telemetry(
    v_venue_id, 'nonexistent-' || v_device_id, '{}'::jsonb, NULL, NULL, v_now
  );
  IF (v_res->>'found') IS DISTINCT FROM 'false' THEN
    RAISE EXCEPTION 'fn_commander_display_heartbeat_telemetry miss probe failed: %', v_res;
  END IF;

  BEGIN
    PERFORM public.fn_commander_display_heartbeat_telemetry(0, v_device_id, '{}'::jsonb, NULL, NULL, v_now);
  EXCEPTION WHEN invalid_parameter_value THEN
    v_refused_bad_venue := true;
  END;
  IF NOT v_refused_bad_venue THEN
    RAISE EXCEPTION 'fn_commander_display_heartbeat_telemetry must refuse venue_id <= 0 with 22023';
  END IF;

  BEGIN
    PERFORM public.fn_commander_display_heartbeat_telemetry(v_venue_id, '   ', '{}'::jsonb, NULL, NULL, v_now);
  EXCEPTION WHEN invalid_parameter_value THEN
    v_refused_bad_device := true;
  END;
  IF NOT v_refused_bad_device THEN
    RAISE EXCEPTION 'fn_commander_display_heartbeat_telemetry must refuse blank device_id with 22023';
  END IF;

  RESET ROLE;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN
    RAISE;
  END IF;
END $probe$;

-- @probe-for: public.fn_commander_comp_liability_aging
DO $probe$
DECLARE
  v_is_definer boolean;
  v_config text[];
  v_venue_id integer := -2026121311;
  v_now timestamptz := '2026-12-13T06:45:00Z'::timestamptz;
  v_m1 uuid := gen_random_uuid();
  v_m2 uuid := gen_random_uuid();
  v_m3 uuid := gen_random_uuid();
  v_m4 uuid := gen_random_uuid();
  v_res jsonb;
  v_page2 jsonb;
BEGIN
  SELECT p.prosecdef, p.proconfig
    INTO v_is_definer, v_config
    FROM pg_catalog.pg_proc p
    JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
   WHERE n.nspname = 'public'
     AND p.proname = 'fn_commander_comp_liability_aging'
     AND pg_catalog.pg_get_function_identity_arguments(p.oid) = 'p_venue_id integer, p_expiry_days integer, p_warning_days integer, p_now timestamp with time zone, p_member_limit integer, p_member_offset integer';

  IF v_is_definer IS DISTINCT FROM false
     OR NOT ('search_path=pg_catalog, public' = ANY (COALESCE(v_config, ARRAY[]::text[]))) THEN
    RAISE EXCEPTION 'fn_commander_comp_liability_aging header/search_path check failed';
  END IF;

  IF has_function_privilege('anon', 'public.fn_commander_comp_liability_aging(integer, integer, integer, timestamptz, integer, integer)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.fn_commander_comp_liability_aging(integer, integer, integer, timestamptz, integer, integer)', 'EXECUTE')
     OR NOT has_function_privilege('service_role', 'public.fn_commander_comp_liability_aging(integer, integer, integer, timestamptz, integer, integer)', 'EXECUTE') THEN
    RAISE EXCEPTION 'fn_commander_comp_liability_aging Law 10.5 privilege check failed';
  END IF;

  INSERT INTO public.poker_venues (id, name, city, state, is_active, is_suppressed, is_sandbox, data_quality)
  VALUES (v_venue_id, 'Phase5 Aging Probe Venue', 'Probe City', 'TX', false, true, true, 'name_only')
  ON CONFLICT (id) DO NOTHING;

  INSERT INTO public.commander_members
    (id, venue_id, member_number, first_name, last_name, membership_tier, membership_status,
     comp_balance, last_visit, created_at)
  VALUES
    (v_m1, v_venue_id, 'P5A1-' || left(replace(v_m1::text, '-', ''), 8),
     'Soon', 'One', 'standard', 'active', 60.00, v_now - interval '85 days', v_now - interval '200 days'),
    (v_m2, v_venue_id, 'P5A2-' || left(replace(v_m2::text, '-', ''), 8),
     'Soon', 'Two', 'standard', 'active', 40.00, v_now - interval '80 days', v_now - interval '200 days'),
    (v_m3, v_venue_id, 'P5A3-' || left(replace(v_m3::text, '-', ''), 8),
     'Elig', 'One', 'standard', 'active', 120.00, v_now - interval '120 days', v_now - interval '200 days'),
    (v_m4, v_venue_id, 'P5A4-' || left(replace(v_m4::text, '-', ''), 8),
     'Elig', 'Two', 'standard', 'active', 80.00, v_now - interval '130 days', v_now - interval '200 days');

  SET LOCAL ROLE service_role;

  -- Page 1 with limit=1, offset=0: must flag truncation on both rosters.
  v_res := public.fn_commander_comp_liability_aging(v_venue_id, 90, 14, v_now, 1, 0);
  IF (v_res->>'truncated') IS DISTINCT FROM 'true'
     OR (v_res->>'truncated_members') IS DISTINCT FROM 'true'
     OR (v_res->>'truncated_expiring_roster') IS DISTINCT FROM 'true'
     OR (v_res->>'truncated_eligible_roster') IS DISTINCT FROM 'true'
     OR (v_res->>'member_offset')::integer IS DISTINCT FROM 0
     OR (v_res->>'member_limit')::integer IS DISTINCT FROM 1
     OR jsonb_array_length(v_res->'expiring_soon_members') IS DISTINCT FROM 1
     OR jsonb_array_length(v_res->'eligible_members') IS DISTINCT FROM 1 THEN
    RAISE EXCEPTION 'fn_commander_comp_liability_aging page-1 probe mismatch: %', v_res;
  END IF;

  -- Page 2 with limit=1, offset=1: second slice, no further truncation.
  v_page2 := public.fn_commander_comp_liability_aging(v_venue_id, 90, 14, v_now, 1, 1);
  IF (v_page2->>'truncated') IS DISTINCT FROM 'false'
     OR (v_page2->>'member_offset')::integer IS DISTINCT FROM 1
     OR (v_page2->'expiring_soon_members'->0->>'id') = (v_res->'expiring_soon_members'->0->>'id')
     OR (v_page2->'eligible_members'->0->>'id') = (v_res->'eligible_members'->0->>'id') THEN
    RAISE EXCEPTION 'fn_commander_comp_liability_aging page-2 probe mismatch: % vs %', v_page2, v_res;
  END IF;

  -- 5-arg backward-compatible call must still succeed.
  v_res := public.fn_commander_comp_liability_aging(v_venue_id, 90, 14, v_now, 100);
  IF (v_res->>'truncated') IS DISTINCT FROM 'false'
     OR (v_res->>'member_offset')::integer IS DISTINCT FROM 0 THEN
    RAISE EXCEPTION 'fn_commander_comp_liability_aging 5-arg compat probe mismatch: %', v_res;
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
  v_venue_id integer := -2026121311;
  v_player_refused uuid := gen_random_uuid();
  v_player_unknown uuid := gen_random_uuid();
  v_now timestamptz := '2026-12-13T06:45:00Z'::timestamptz;
  v_transfer_idem text := 'probe-transfer-' || gen_random_uuid()::text;
  v_res jsonb;
  v_replay jsonb;
  v_tax_row public.commander_tax_events;
  v_refused_bad_type boolean := false;
  v_refused_overdraft boolean := false;
  v_refused_conflict boolean := false;
BEGIN
  SELECT p.prosecdef, p.proconfig
    INTO v_is_definer, v_config
    FROM pg_catalog.pg_proc p
    JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
   WHERE n.nspname = 'public'
     AND p.proname = 'fn_commander_jackpot_ledger_mutate'
     AND pg_catalog.pg_get_function_identity_arguments(p.oid) = 'p_venue_id integer, p_pool_key text, p_entry_type text, p_amount_cents bigint, p_notes text, p_created_by text, p_backup_pool_key text, p_seed_amount_cents bigint, p_cage_player_name text, p_cage_processed_by uuid, p_cage_idempotency_key text, p_tax_player_id uuid, p_tax_event_date date, p_tax_threshold numeric, p_tax_notes text, p_now timestamp with time zone, p_tax_event_type text, p_auto_drain_backup boolean, p_target_pool_key text, p_idempotency_key text';

  IF v_is_definer IS DISTINCT FROM false
     OR NOT ('search_path=pg_catalog, public' = ANY (COALESCE(v_config, ARRAY[]::text[]))) THEN
    RAISE EXCEPTION 'fn_commander_jackpot_ledger_mutate header/search_path check failed';
  END IF;

  IF has_function_privilege('anon', 'public.fn_commander_jackpot_ledger_mutate(integer, text, text, bigint, text, text, text, bigint, text, uuid, text, uuid, date, numeric, text, timestamptz, text, boolean, text, text)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.fn_commander_jackpot_ledger_mutate(integer, text, text, bigint, text, text, text, bigint, text, uuid, text, uuid, date, numeric, text, timestamptz, text, boolean, text, text)', 'EXECUTE')
     OR NOT has_function_privilege('service_role', 'public.fn_commander_jackpot_ledger_mutate(integer, text, text, bigint, text, text, text, bigint, text, uuid, text, uuid, date, numeric, text, timestamptz, text, boolean, text, text)', 'EXECUTE') THEN
    RAISE EXCEPTION 'fn_commander_jackpot_ledger_mutate Law 10.5 privilege check failed';
  END IF;

  INSERT INTO public.poker_venues (id, name, city, state, is_active, is_suppressed, is_sandbox, data_quality)
  VALUES (v_venue_id, 'Phase5 Jackpot Probe Venue', 'Probe City', 'TX', false, true, true, 'name_only')
  ON CONFLICT (id) DO NOTHING;

  INSERT INTO auth.users (id, email, is_sso_user, is_anonymous)
  VALUES
    (v_player_refused, 'probe-ref-' || v_player_refused::text || '@smarter.poker.local', false, false),
    (v_player_unknown, 'probe-unk-' || v_player_unknown::text || '@smarter.poker.local', false, false);

  INSERT INTO public.profiles (id, email, username)
  VALUES
    (v_player_refused, 'probe-ref-' || v_player_refused::text || '@smarter.poker.local', 'pref_' || left(replace(v_player_refused::text, '-', ''), 8)),
    (v_player_unknown, 'probe-unk-' || v_player_unknown::text || '@smarter.poker.local', 'punk_' || left(replace(v_player_unknown::text, '-', ''), 8))
  ON CONFLICT (id) DO NOTHING;

  -- Prior refused TIN history for v_player_refused.
  INSERT INTO public.commander_tax_events
    (venue_id, player_id, event_type, event_date, gross_amount, buy_in, net_amount,
     tin_status, tin_status_at, withholding_required, withholding_rate, withholding_amount, w2g_generated, created_at)
  VALUES
    (v_venue_id, v_player_refused, 'high_hand', DATE '2026-12-01', 1000.00, 0, 1000.00,
     'refused', v_now - interval '10 days', true, 0.24, 240.00, true, v_now - interval '10 days');

  SET LOCAL ROLE service_role;

  -- Seed primary (1000 USD) and backup (350 USD).
  PERFORM public.fn_commander_jackpot_ledger_mutate(
    v_venue_id, 'primary_bbj', 'drop', 100000, 'Primary drop', 'Probe Mgr',
    NULL, 0, NULL, NULL, NULL, NULL, NULL, 600, NULL, v_now - interval '2 minutes'
  );
  PERFORM public.fn_commander_jackpot_ledger_mutate(
    v_venue_id, 'backup_bbj', 'drop', 35000, 'Backup drop', 'Probe Mgr',
    NULL, 0, NULL, NULL, NULL, NULL, NULL, 600, NULL, v_now - interval '1 minute'
  );

  -- Payout draining primary to 0 with p_auto_drain_backup=true and p_seed_amount_cents=0:
  -- Must drain 35000 from backup with ZERO house top-up, write bad_beat_jackpot W-2G
  -- with 24% backup withholding carried over from prior refused TIN and [RECORD_ID:...].
  v_res := public.fn_commander_jackpot_ledger_mutate(
    v_venue_id, 'primary_bbj', 'payout', 100000, 'BBJ hit', 'Probe Mgr',
    'backup_bbj', 0, 'Refused Winner', NULL, 'probe-jp-drain-' || gen_random_uuid()::text,
    v_player_refused, DATE '2026-12-13', 600, '[Source: pool-payout:probe-drain]', v_now,
    'bad_beat_jackpot', true, NULL, NULL
  );

  IF (v_res->>'pool_balance_cents')::bigint IS DISTINCT FROM 35000
     OR (v_res->'backup_auto_seed'->>'backup_transfer_cents')::bigint IS DISTINCT FROM 35000
     OR (v_res->'backup_auto_seed'->>'house_topup_cents')::bigint IS DISTINCT FROM 0
     OR (v_res->'backup_auto_seed'->>'house_topup_entry_id') IS NOT NULL
     OR (v_res->'backup_auto_seed'->>'backup_seed_balance_after_cents')::bigint IS DISTINCT FROM 0
     OR (v_res->>'tax_event_id') IS NULL THEN
    RAISE EXCEPTION 'fn_commander_jackpot_ledger_mutate auto-drain probe mismatch: %', v_res;
  END IF;

  SELECT * INTO v_tax_row FROM public.commander_tax_events WHERE id = (v_res->>'tax_event_id')::uuid;
  IF v_tax_row.event_type IS DISTINCT FROM 'bad_beat_jackpot'
     OR v_tax_row.tin_status IS DISTINCT FROM 'refused'
     OR v_tax_row.withholding_required IS DISTINCT FROM true
     OR v_tax_row.withholding_rate IS DISTINCT FROM 0.24
     OR v_tax_row.withholding_amount IS DISTINCT FROM 240.00
     OR position('[RECORD_ID:' || (v_res->'entry'->>'id') || ']' IN COALESCE(v_tax_row.notes, '')) = 0
     OR position('[Source: pool-payout:probe-drain]' IN COALESCE(v_tax_row.notes, '')) = 0 THEN
    RAISE EXCEPTION 'fn_commander_jackpot_ledger_mutate W-2G TIN/tag probe mismatch: %', to_jsonb(v_tax_row);
  END IF;

  -- Legacy invalid event_type 'jackpot' must refuse with 22023.
  BEGIN
    PERFORM public.fn_commander_jackpot_ledger_mutate(
      v_venue_id, 'primary_bbj', 'payout', 10000, 'Bad tax type', 'Probe Mgr',
      NULL, 0, NULL, NULL, NULL, v_player_unknown, DATE '2026-12-13', 600, NULL, v_now,
      'jackpot', false, NULL, NULL
    );
  EXCEPTION WHEN invalid_parameter_value THEN
    v_refused_bad_type := true;
  END;
  IF NOT v_refused_bad_type THEN
    RAISE EXCEPTION 'fn_commander_jackpot_ledger_mutate must refuse event_type jackpot with 22023';
  END IF;

  -- Atomic transfer: 15000 cents from primary_bbj (35000 -> 20000) to backup_bbj (0 -> 15000).
  v_res := public.fn_commander_jackpot_ledger_mutate(
    v_venue_id, 'primary_bbj', 'transfer', 15000, 'Rebalance', 'Probe Mgr',
    NULL, 0, NULL, NULL, NULL, NULL, NULL, 600, NULL, v_now + interval '5 seconds',
    'bad_beat_jackpot', false, 'backup_bbj', v_transfer_idem
  );
  IF (v_res->>'replayed') IS DISTINCT FROM 'false'
     OR (v_res->>'balance_after_cents')::bigint IS DISTINCT FROM 20000
     OR (v_res->>'target_balance_after_cents')::bigint IS DISTINCT FROM 15000
     OR (v_res->'entry'->>'entry_type') IS DISTINCT FROM 'adjustment'
     OR (v_res->'target_entry'->>'entry_type') IS DISTINCT FROM 'seed_in' THEN
    RAISE EXCEPTION 'fn_commander_jackpot_ledger_mutate atomic transfer probe mismatch: %', v_res;
  END IF;

  -- Idempotent replay returns replayed=true without moving funds twice.
  v_replay := public.fn_commander_jackpot_ledger_mutate(
    v_venue_id, 'primary_bbj', 'transfer', 15000, 'Rebalance', 'Probe Mgr',
    NULL, 0, NULL, NULL, NULL, NULL, NULL, 600, NULL, v_now + interval '6 seconds',
    'bad_beat_jackpot', false, 'backup_bbj', v_transfer_idem
  );
  IF (v_replay->>'replayed') IS DISTINCT FROM 'true'
     OR (v_replay->'entry'->>'id') IS DISTINCT FROM (v_res->'entry'->>'id')
     OR (v_replay->>'balance_after_cents')::bigint IS DISTINCT FROM 20000 THEN
    RAISE EXCEPTION 'fn_commander_jackpot_ledger_mutate transfer replay probe mismatch: %', v_replay;
  END IF;

  -- Reusing same transfer key with mismatched amount must refuse with 23505.
  BEGIN
    PERFORM public.fn_commander_jackpot_ledger_mutate(
      v_venue_id, 'primary_bbj', 'transfer', 5000, 'Spoof', 'Probe Mgr',
      NULL, 0, NULL, NULL, NULL, NULL, NULL, 600, NULL, v_now + interval '7 seconds',
      'bad_beat_jackpot', false, 'backup_bbj', v_transfer_idem
    );
  EXCEPTION WHEN unique_violation THEN
    v_refused_conflict := true;
  END;
  IF NOT v_refused_conflict THEN
    RAISE EXCEPTION 'fn_commander_jackpot_ledger_mutate must refuse mismatched transfer key with 23505';
  END IF;

  -- Transfer exceeding balance must refuse with P0001.
  BEGIN
    PERFORM public.fn_commander_jackpot_ledger_mutate(
      v_venue_id, 'primary_bbj', 'transfer', 999999, 'Overdraft', 'Probe Mgr',
      NULL, 0, NULL, NULL, NULL, NULL, NULL, 600, NULL, v_now + interval '8 seconds',
      'bad_beat_jackpot', false, 'backup_bbj', NULL
    );
  EXCEPTION WHEN raise_exception THEN
    IF SQLSTATE = 'P0001' THEN
      v_refused_overdraft := true;
    ELSE
      RAISE;
    END IF;
  END;
  IF NOT v_refused_overdraft THEN
    RAISE EXCEPTION 'fn_commander_jackpot_ledger_mutate must refuse transfer overdraft with P0001';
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
  v_venue_id integer := -2026121311;
  v_player_id uuid := gen_random_uuid();
  v_promo_id uuid := gen_random_uuid();
  v_hh_id uuid := gen_random_uuid();
  v_award_cents_id uuid := gen_random_uuid();
  v_now timestamptz := '2026-12-13T06:45:00Z'::timestamptz;
  v_hh_cage_key text := 'promo-payout:high-hand:' || v_hh_id::text;
  v_aw_cage_key text := 'promo-payout:award:' || v_award_cents_id::text;
  v_res jsonb;
  v_linked_award_id uuid;
  v_hh_status text;
  v_cage_voided_at timestamptz;
  v_tax_row public.commander_tax_events;
  v_aw_prize numeric;
BEGIN
  SELECT p.prosecdef, p.proconfig
    INTO v_is_definer, v_config
    FROM pg_catalog.pg_proc p
    JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
   WHERE n.nspname = 'public'
     AND p.proname = 'fn_commander_promo_payout_atomic'
     AND pg_catalog.pg_get_function_identity_arguments(p.oid) = 'p_venue_id integer, p_source_kind text, p_record_id uuid, p_action text, p_prize_amount numeric, p_player_name text, p_player_id uuid, p_table_number integer, p_promotion_id uuid, p_staff_id uuid, p_staff_name text, p_notes text, p_metadata jsonb, p_cage_idempotency_key text, p_tax_event_type text, p_tax_event_date date, p_tax_threshold numeric, p_print_payload jsonb, p_now timestamp with time zone, p_linked_promotion_id uuid';

  IF v_is_definer IS DISTINCT FROM false
     OR NOT ('search_path=pg_catalog, public' = ANY (COALESCE(v_config, ARRAY[]::text[]))) THEN
    RAISE EXCEPTION 'fn_commander_promo_payout_atomic header/search_path check failed';
  END IF;

  IF has_function_privilege('anon', 'public.fn_commander_promo_payout_atomic(integer, text, uuid, text, numeric, text, uuid, integer, uuid, uuid, text, text, jsonb, text, text, date, numeric, jsonb, timestamptz, uuid)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.fn_commander_promo_payout_atomic(integer, text, uuid, text, numeric, text, uuid, integer, uuid, uuid, text, text, jsonb, text, text, date, numeric, jsonb, timestamptz, uuid)', 'EXECUTE')
     OR NOT has_function_privilege('service_role', 'public.fn_commander_promo_payout_atomic(integer, text, uuid, text, numeric, text, uuid, integer, uuid, uuid, text, text, jsonb, text, text, date, numeric, jsonb, timestamptz, uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION 'fn_commander_promo_payout_atomic Law 10.5 privilege check failed';
  END IF;

  INSERT INTO public.poker_venues (id, name, city, state, is_active, is_suppressed, is_sandbox, data_quality)
  VALUES (v_venue_id, 'Phase5 Promo Probe Venue', 'Probe City', 'TX', false, true, true, 'name_only')
  ON CONFLICT (id) DO NOTHING;

  INSERT INTO auth.users (id, email, is_sso_user, is_anonymous)
  VALUES (v_player_id, 'probe-p5-' || v_player_id::text || '@smarter.poker.local', false, false);

  INSERT INTO public.profiles (id, email, username)
  VALUES (v_player_id, 'probe-p5-' || v_player_id::text || '@smarter.poker.local', 'pp5_' || left(replace(v_player_id::text, '-', ''), 8))
  ON CONFLICT (id) DO NOTHING;

  INSERT INTO public.commander_promotions (id, venue_id, name, promotion_type, prize_type, prize_value, status)
  VALUES (v_promo_id, v_venue_id, 'Phase5 Exact Cents Promo', 'high_hand', 'cash', 250.50, 'active');

  INSERT INTO public.commander_high_hands
    (id, venue_id, promotion_id, player_id, player_name, hand_rank, prize_amount, table_number, verified, status)
  VALUES
    (v_hh_id, v_venue_id, v_promo_id, v_player_id, 'Linked Winner', 'Straight Flush', 750.50, 3, true, 'verified');

  INSERT INTO public.commander_promotion_awards
    (id, promotion_id, venue_id, player_id, player_name, award_type, prize_value, prize_description, status)
  VALUES
    (v_award_cents_id, v_promo_id, v_venue_id, v_player_id, 'Cents Winner', 'drawing', 250.50, 'Exact Cents', 'approved');

  SET LOCAL ROLE service_role;

  -- Exact-cent award pay ($250.50 preserved without integer rounding) and NO_TIN_NOTE on unknown TIN.
  v_res := public.fn_commander_promo_payout_atomic(
    v_venue_id, 'award', v_award_cents_id, 'pay', 250.50, 'Cents Winner', NULL, NULL,
    v_promo_id, NULL, 'Probe Mgr', 'Exact cents paid', NULL, v_aw_cage_key,
    'promotion', DATE '2026-12-13', 200, NULL, v_now, NULL
  );
  SELECT a.prize_value INTO v_aw_prize FROM public.commander_promotion_awards a WHERE a.id = v_award_cents_id;
  SELECT * INTO v_tax_row FROM public.commander_tax_events WHERE id = (v_res->>'tax_event_id')::uuid;
  IF v_aw_prize IS DISTINCT FROM 250.50
     OR v_tax_row.gross_amount IS DISTINCT FROM 250.50
     OR v_tax_row.tin_status IS NOT NULL
     OR v_tax_row.withholding_required IS DISTINCT FROM false
     OR v_tax_row.withholding_rate IS NOT NULL
     OR v_tax_row.withholding_amount IS NOT NULL
     OR position('24% Backup Withholding Applies' IN COALESCE(v_tax_row.notes, '')) = 0 THEN
    RAISE EXCEPTION 'fn_commander_promo_payout_atomic exact-cents/NO_TIN probe mismatch (prize=%, tax=%)',
      v_aw_prize, to_jsonb(v_tax_row);
  END IF;

  -- Linked high-hand pay creates linked award row atomically, then voiding the linked award
  -- cascade-voids the high-hand cage row, deletes its ungenerated W-2G, and rejects commander_high_hands.
  v_res := public.fn_commander_promo_payout_atomic(
    v_venue_id, 'high_hand', v_hh_id, 'pay', 750.50, 'Linked Winner', v_player_id, 3,
    v_promo_id, NULL, 'Probe Mgr', 'Straight Flush [PAID]', NULL, v_hh_cage_key,
    'high_hand', DATE '2026-12-13', 600, NULL, v_now, v_promo_id
  );
  v_linked_award_id := (v_res->>'linked_award_id')::uuid;
  IF v_linked_award_id IS NULL
     OR (v_res->'linked_award'->>'prize_value')::numeric IS DISTINCT FROM 750.50
     OR (v_res->>'cage_tx_id') IS NULL
     OR (v_res->>'tax_event_id') IS NULL THEN
    RAISE EXCEPTION 'fn_commander_promo_payout_atomic linked HH pay probe mismatch: %', v_res;
  END IF;

  v_res := public.fn_commander_promo_payout_atomic(
    v_venue_id, 'award', v_linked_award_id, 'void', NULL, NULL, NULL, NULL,
    NULL, NULL, 'Probe Mgr', 'Voided linked award', NULL, 'promo-payout:award:' || v_linked_award_id::text,
    NULL, NULL, 600, NULL, v_now + interval '10 seconds', NULL
  );
  SELECT h.status INTO v_hh_status FROM public.commander_high_hands h WHERE h.id = v_hh_id;
  SELECT ct.voided_at INTO v_cage_voided_at FROM public.commander_cash_transactions ct WHERE ct.idempotency_key = v_hh_cage_key;
  IF (v_res->>'linked_high_hand_id')::uuid IS DISTINCT FROM v_hh_id
     OR (v_res->>'linked_high_hand_voided') IS DISTINCT FROM 'true'
     OR (v_res->>'tax_voided_count')::integer IS DISTINCT FROM 1
     OR v_hh_status IS DISTINCT FROM 'rejected'
     OR v_cage_voided_at IS NULL THEN
    RAISE EXCEPTION 'fn_commander_promo_payout_atomic linked award void cascade probe mismatch (res=%, hh_status=%, cage_voided=%)',
      v_res, v_hh_status, v_cage_voided_at;
  END IF;

  RESET ROLE;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN
    RAISE;
  END IF;
END $probe$;

COMMIT;
