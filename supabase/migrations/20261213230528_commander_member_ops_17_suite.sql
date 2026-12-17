-- @live-proof: prefill waiver columns, commander_sister_exclusion_hashes, comp enrollment RPC support, and commander_merge_duplicate_members RPC
-- Member Ops 17-Item Suite:
--   1. Lobby Pre-Fill digital waiver columns + bounded length CHECK on public.commander_member_prefills
--   2. Zero-PII opt-in sister-club exclusion hash table public.commander_sister_exclusion_hashes
--   3. Comp/Promo ($0) Owner/Manager PIN-approved enrollment support inside public.commander_enroll_member_with_payment
--   4. ACID Supervisor duplicate member merge RPC public.commander_merge_duplicate_members

SET LOCAL lock_timeout = '3s';

-- 1. Lobby Pre-Fill Digital Waiver Columns
ALTER TABLE public.commander_member_prefills
  ADD COLUMN IF NOT EXISTS waiver_accepted boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS waiver_version text,
  ADD COLUMN IF NOT EXISTS waiver_signer_name text,
  ADD COLUMN IF NOT EXISTS waiver_signed_at timestamptz,
  ADD COLUMN IF NOT EXISTS waiver_signature_data text;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'commander_member_prefills_waiver_sig_len_chk'
      AND conrelid = 'public.commander_member_prefills'::regclass
  ) THEN
    ALTER TABLE public.commander_member_prefills
      ADD CONSTRAINT commander_member_prefills_waiver_sig_len_chk
      CHECK (waiver_signature_data IS NULL OR length(waiver_signature_data) <= 180000) NOT VALID;
    ALTER TABLE public.commander_member_prefills
      VALIDATE CONSTRAINT commander_member_prefills_waiver_sig_len_chk;
  END IF;
END $$;

-- 2. Zero-PII Opt-In Sister-Club Ban & Self-Exclusion Hash Sync Table
CREATE TABLE IF NOT EXISTS public.commander_sister_exclusion_hashes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  source_venue_id integer NOT NULL,
  operator_group_id text NOT NULL,
  member_id uuid,
  id_hash text NOT NULL,
  hash_type text NOT NULL,
  restriction_type text NOT NULL,
  expires_at timestamptz,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  lifted_at timestamptz
);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'commander_sister_exclusion_hashes_type_chk'
      AND conrelid = 'public.commander_sister_exclusion_hashes'::regclass
  ) THEN
    ALTER TABLE public.commander_sister_exclusion_hashes
      ADD CONSTRAINT commander_sister_exclusion_hashes_type_chk
      CHECK (hash_type IN ('gov_id', 'name_dob')) NOT VALID;
    ALTER TABLE public.commander_sister_exclusion_hashes
      VALIDATE CONSTRAINT commander_sister_exclusion_hashes_type_chk;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'commander_sister_exclusion_hashes_restriction_chk'
      AND conrelid = 'public.commander_sister_exclusion_hashes'::regclass
  ) THEN
    ALTER TABLE public.commander_sister_exclusion_hashes
      ADD CONSTRAINT commander_sister_exclusion_hashes_restriction_chk
      CHECK (restriction_type IN ('venue_ban', 'self_exclusion', 'suspended')) NOT VALID;
    ALTER TABLE public.commander_sister_exclusion_hashes
      VALIDATE CONSTRAINT commander_sister_exclusion_hashes_restriction_chk;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'commander_sister_exclusion_hashes_hash_len_chk'
      AND conrelid = 'public.commander_sister_exclusion_hashes'::regclass
  ) THEN
    ALTER TABLE public.commander_sister_exclusion_hashes
      ADD CONSTRAINT commander_sister_exclusion_hashes_hash_len_chk
      CHECK (length(id_hash) = 64) NOT VALID;
    ALTER TABLE public.commander_sister_exclusion_hashes
      VALIDATE CONSTRAINT commander_sister_exclusion_hashes_hash_len_chk;
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS uq_commander_sister_exclusion_hashes_source_hash
  ON public.commander_sister_exclusion_hashes (source_venue_id, operator_group_id, hash_type, id_hash);

CREATE INDEX IF NOT EXISTS idx_commander_sister_exclusion_hashes_lookup
  ON public.commander_sister_exclusion_hashes (operator_group_id, id_hash)
  WHERE active = true;

CREATE INDEX IF NOT EXISTS idx_commander_sister_exclusion_hashes_member
  ON public.commander_sister_exclusion_hashes (source_venue_id, member_id)
  WHERE member_id IS NOT NULL;

ALTER TABLE public.commander_sister_exclusion_hashes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.commander_sister_exclusion_hashes FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.commander_sister_exclusion_hashes TO service_role;

-- 3. Update commander_enroll_member_with_payment to support Manager/Owner Comp ($0) Enrollments
CREATE OR REPLACE FUNCTION public.commander_enroll_member_with_payment(
  p_venue bigint,
  p_member jsonb,
  p_plan uuid,
  p_price numeric,
  p_method text,
  p_actor uuid,
  p_actor_name text,
  p_operation uuid,
  p_day date,
  p_timezone text
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  m public.commander_members%rowtype;
  plan public.commander_membership_plans%rowtype;
  tx public.commander_cash_transactions%rowtype;
  link public.commander_cashier_memberships%rowtype;
  sale_key text := 'cashier:' || p_venue || ':enroll_' || p_operation;
  price numeric;
  days integer;
  expires timestamptz;
  plan_name text;
  plan_tier text;
  room_open boolean;
  v_first_name text;
  v_last_name text;
  v_member_number text;
  v_qr_code text;
  v_email text;
  v_phone text;
  v_user_id uuid;
  v_phone_matches boolean;
  v_user_matches boolean;
  v_is_comp boolean;
  v_comp_reason text;
  v_comp_approved_by uuid;
  v_tx_notes text;
BEGIN
  v_is_comp := lower(trim(coalesce(p_member->>'comp_membership', ''))) IN ('true', '1', 't');
  v_comp_reason := nullif(trim(coalesce(p_member->>'comp_reason', '')), '');
  v_comp_approved_by := nullif(trim(coalesce(p_member->>'comp_approved_by', '')), '')::uuid;

  IF p_venue IS NULL OR p_member IS NULL OR p_plan IS NULL OR p_actor IS NULL OR p_operation IS NULL OR p_day IS NULL OR
     p_price IS NULL OR p_price < 0 OR p_price > 1000000 OR p_price <> round(p_price, 2) OR
     nullif(trim(p_method), '') IS NULL OR nullif(trim(p_timezone), '') IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Invalid Membership Enrollment Payment';
  END IF;

  IF v_is_comp THEN
    IF p_price <> 0 OR lower(trim(p_method)) <> 'comp' OR v_comp_reason IS NULL OR v_comp_approved_by IS NULL THEN
      RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Comp Membership Requires Manager Approval And Reason';
    END IF;
  ELSIF p_price <= 0 THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Invalid Membership Enrollment Payment';
  END IF;

  v_first_name := nullif(trim(coalesce(p_member->>'first_name', '')), '');
  v_last_name := nullif(trim(coalesce(p_member->>'last_name', '')), '');
  v_member_number := nullif(trim(coalesce(p_member->>'member_number', '')), '');
  v_qr_code := nullif(trim(coalesce(p_member->>'qr_code', '')), '');
  v_email := nullif(trim(coalesce(p_member->>'email', '')), '');
  v_phone := nullif(trim(coalesce(p_member->>'phone', '')), '');
  v_user_id := nullif(trim(coalesce(p_member->>'user_id', '')), '')::uuid;

  IF v_first_name IS NULL OR v_last_name IS NULL OR v_member_number IS NULL OR v_qr_code IS NULL OR v_email IS NULL OR v_phone IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'First Name, Last Name, Email, And Phone Are Required';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(sale_key, 0));

  SELECT * INTO tx FROM public.commander_cash_transactions WHERE venue_id = p_venue AND idempotency_key = sale_key;
  IF FOUND THEN
    SELECT * INTO link FROM public.commander_cashier_memberships WHERE transaction_id = tx.id;
    IF NOT FOUND OR link.plan_id IS DISTINCT FROM p_plan
       OR tx.amount IS DISTINCT FROM p_price OR tx.payment_method IS DISTINCT FROM p_method
       OR tx.processed_by IS DISTINCT FROM p_actor THEN
      RAISE EXCEPTION USING ERRCODE = '23505', MESSAGE = 'The Purchase Key Belongs To Another Transaction';
    END IF;
    SELECT * INTO m FROM public.commander_members WHERE id = link.member_id AND venue_id = p_venue;
    v_phone_matches := FOUND AND (
      trim(coalesce(m.phone, '')) = v_phone
      OR (m.phone IS NULL AND public.fn_sms_number_is_suppressed(v_phone))
    );
    v_user_matches := FOUND AND (
      m.user_id IS NOT DISTINCT FROM v_user_id
      OR (m.user_id IS NULL AND v_user_id IS NOT NULL)
    );
    IF NOT FOUND
       OR lower(trim(coalesce(m.first_name, ''))) IS DISTINCT FROM lower(v_first_name)
       OR lower(trim(coalesce(m.last_name, ''))) IS DISTINCT FROM lower(v_last_name)
       OR lower(trim(coalesce(m.email, ''))) IS DISTINCT FROM lower(v_email)
       OR NOT v_phone_matches
       OR NOT v_user_matches THEN
      RAISE EXCEPTION USING ERRCODE = '23505', MESSAGE = 'The Purchase Key Belongs To Another Transaction';
    END IF;
    RETURN jsonb_build_object(
      'member', to_jsonb(m),
      'transaction', to_jsonb(tx),
      'member_id', m.id,
      'plan_name', link.plan_name,
      'expires_at', link.sold_expires,
      'membership', jsonb_build_object(
        'membership_tier', m.membership_tier,
        'membership_status', m.membership_status,
        'membership_expires', m.membership_expires
      ),
      'replayed', true
    );
  END IF;

  SELECT * INTO plan FROM public.commander_membership_plans WHERE venue_id = p_venue AND id = p_plan AND is_active FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Membership Plan Is Unavailable At This Club';
  END IF;
  plan_tier := lower(trim(coalesce(plan.tier, '')));
  IF plan_tier IN ('standard', 'gold', 'platinum', 'vip') THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Earned Status Tiers Cannot Be Purchased As A Plan';
  END IF;

  SELECT s.room_open INTO room_open FROM public.commander_venue_settings s WHERE s.venue_id = p_venue FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Cage Settings Unavailable';
  END IF;
  IF room_open IS NOT TRUE AND EXISTS(SELECT FROM public.commander_day_closes WHERE venue_id = p_venue AND close_date = p_day) THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Business Day Is Closed';
  END IF;

  CASE
    WHEN plan_tier = 'daily' THEN price := plan.price_daily; days := 1;
    WHEN plan_tier = 'weekly' THEN price := plan.price_weekly; days := 7;
    WHEN plan_tier = 'monthly' THEN price := plan.price_monthly; days := 30;
    WHEN plan_tier = 'yearly' THEN price := plan.price_yearly; days := 365;
    WHEN plan.price_monthly IS NOT NULL THEN price := plan.price_monthly; days := 30;
    WHEN plan.price_yearly IS NOT NULL THEN price := plan.price_yearly; days := 365;
    WHEN plan.price_weekly IS NOT NULL THEN price := plan.price_weekly; days := 7;
    WHEN plan.price_daily IS NOT NULL THEN price := plan.price_daily; days := 1;
    ELSE price := NULL;
  END CASE;

  IF nullif(plan_tier, '') IS NULL OR days IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Membership Plan Is Unavailable At This Club';
  END IF;

  IF NOT v_is_comp THEN
    IF price IS NULL OR price <= 0 OR price IS DISTINCT FROM p_price THEN
      RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Membership Price Changed Or Is Unavailable. Refresh Pricing.';
    END IF;
  END IF;

  expires := (timezone(p_timezone, now()) + make_interval(days => days)) AT TIME ZONE p_timezone;
  plan_name := coalesce(nullif(plan.name, ''), initcap(plan_tier));

  INSERT INTO public.commander_members (
    venue_id,
    member_number,
    qr_code,
    first_name,
    last_name,
    email,
    phone,
    date_of_birth,
    id_type,
    id_number,
    id_state,
    id_expiry,
    photo_url,
    address,
    membership_tier,
    membership_status,
    membership_expires,
    membership_active,
    membership_expires_at,
    notes,
    member_type,
    user_id,
    created_by,
    last_edited_by,
    last_edited_by_staff_id,
    last_edited_at,
    waiver_signed_at,
    waiver_version,
    waiver_signer_name,
    id_exception_reason,
    id_exception_approved_by,
    id_exception_approved_at
  ) VALUES (
    p_venue::integer,
    v_member_number,
    v_qr_code,
    v_first_name,
    v_last_name,
    v_email,
    v_phone,
    nullif(trim(coalesce(p_member->>'date_of_birth', '')), '')::date,
    coalesce(nullif(trim(coalesce(p_member->>'id_type', '')), ''), 'drivers_license'),
    nullif(trim(coalesce(p_member->>'id_number', '')), ''),
    nullif(trim(coalesce(p_member->>'id_state', '')), ''),
    nullif(trim(coalesce(p_member->>'id_expiry', '')), '')::date,
    nullif(trim(coalesce(p_member->>'photo_url', '')), ''),
    CASE WHEN p_member ? 'address' AND jsonb_typeof(p_member->'address') = 'object' THEN p_member->'address' ELSE NULL END,
    plan_tier,
    'active',
    expires,
    true,
    expires,
    nullif(trim(coalesce(p_member->>'notes', '')), ''),
    coalesce(nullif(trim(coalesce(p_member->>'member_type', '')), ''), 'player'),
    v_user_id,
    nullif(trim(coalesce(p_member->>'created_by', '')), '')::uuid,
    nullif(trim(coalesce(p_actor_name, '')), ''),
    p_actor,
    now(),
    nullif(trim(coalesce(p_member->>'waiver_signed_at', '')), '')::timestamptz,
    nullif(trim(coalesce(p_member->>'waiver_version', '')), ''),
    nullif(trim(coalesce(p_member->>'waiver_signer_name', '')), ''),
    nullif(trim(coalesce(p_member->>'id_exception_reason', '')), ''),
    nullif(trim(coalesce(p_member->>'id_exception_approved_by', '')), '')::uuid,
    nullif(trim(coalesce(p_member->>'id_exception_approved_at', '')), '')::timestamptz
  )
  RETURNING * INTO m;

  IF v_is_comp THEN
    v_tx_notes := format('Comp Membership: %s (%s) (Expires %s) [MEMBER:%s]', plan_name, left(v_comp_reason, 160), timezone(p_timezone, expires)::date, m.id);
  ELSE
    v_tx_notes := format('Membership: %s (Expires %s) [MEMBER:%s]', plan_name, timezone(p_timezone, expires)::date, m.id);
  END IF;

  INSERT INTO public.commander_cash_transactions (
    venue_id,
    player_name,
    type,
    amount,
    chip_count,
    payment_method,
    processed_by,
    notes,
    idempotency_key
  ) VALUES (
    p_venue,
    trim(concat_ws(' ', m.first_name, m.last_name)),
    'membership',
    p_price,
    p_price,
    p_method,
    p_actor,
    v_tx_notes,
    sale_key
  )
  RETURNING * INTO tx;

  INSERT INTO public.commander_cashier_memberships (
    transaction_id,
    member_id,
    plan_id,
    plan_name,
    before_tier,
    before_status,
    before_expires,
    sold_expires,
    revision
  ) VALUES (
    tx.id,
    m.id,
    p_plan,
    plan_name,
    'standard',
    'expired',
    null,
    expires,
    m.cashier_membership_revision
  );

  RETURN jsonb_build_object(
    'member', to_jsonb(m),
    'transaction', to_jsonb(tx),
    'member_id', m.id,
    'plan_name', plan_name,
    'expires_at', expires,
    'comp_membership', v_is_comp,
    'membership', jsonb_build_object(
      'membership_tier', plan_tier,
      'membership_status', 'active',
      'membership_expires', expires
    ),
    'replayed', false
  );
END $$;

REVOKE ALL ON FUNCTION public.commander_enroll_member_with_payment(bigint, jsonb, uuid, numeric, text, uuid, text, uuid, date, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.commander_enroll_member_with_payment(bigint, jsonb, uuid, numeric, text, uuid, text, uuid, date, text) TO service_role;

-- 4. ACID Supervisor Duplicate Member Merge RPC
CREATE OR REPLACE FUNCTION public.commander_merge_duplicate_members(
  p_venue_id integer,
  p_source_id uuid,
  p_target_id uuid,
  p_actor_staff_id uuid,
  p_actor_name text,
  p_merge_reason text,
  p_target_patch jsonb DEFAULT '{}'::jsonb
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_src public.commander_members%rowtype;
  v_tgt public.commander_members%rowtype;
  v_updated public.commander_members%rowtype;
  v_clean_reason text := nullif(trim(coalesce(p_merge_reason, '')), '');
  v_patch jsonb := coalesce(p_target_patch, '{}'::jsonb);
  v_src_active_sessions integer := 0;
  v_tgt_active_sessions integer := 0;
  v_merged_status text;
  v_merged_active boolean;
  v_merged_expires timestamptz;
  v_merged_expires_at timestamptz;
  v_merged_last_visit timestamptz;
  v_merged_user_id uuid;
  v_merged_prev_qrs text[];
  v_merged_notes text;
  v_row_count integer;
  v_moved jsonb := '{}'::jsonb;
  v_src_comp public.commander_comp_balances%rowtype;
  v_tgt_comp public.commander_comp_balances%rowtype;
BEGIN
  IF p_venue_id IS NULL OR p_source_id IS NULL OR p_target_id IS NULL OR p_actor_staff_id IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Venue, Source Member, Target Member, And Staff Actor Are Required';
  END IF;
  IF p_source_id = p_target_id THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Cannot Merge A Member Record Into Itself';
  END IF;
  IF v_clean_reason IS NULL OR length(v_clean_reason) < 3 THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'A Merge Reason Of At Least 3 Characters Is Required';
  END IF;

  -- Lock both member rows in deterministic UUID order to prevent AB/BA deadlocks.
  PERFORM 1
  FROM public.commander_members
  WHERE venue_id = p_venue_id AND id IN (p_source_id, p_target_id)
  ORDER BY id ASC
  FOR UPDATE;

  SELECT * INTO v_src FROM public.commander_members WHERE id = p_source_id AND venue_id = p_venue_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'Source Member Record Not Found At This Venue';
  END IF;

  SELECT * INTO v_tgt FROM public.commander_members WHERE id = p_target_id AND venue_id = p_venue_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'Target Member Record Not Found At This Venue';
  END IF;

  IF coalesce(v_src.notes, '') ILIKE '%[LAWFUL-ERASURE-TOMBSTONE:%'
     OR coalesce(v_tgt.notes, '') ILIKE '%[LAWFUL-ERASURE-TOMBSTONE:%' THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Lawfully Erased Member Records Cannot Be Merged';
  END IF;

  IF v_src.user_id IS NOT NULL AND v_tgt.user_id IS NOT NULL AND v_src.user_id <> v_tgt.user_id THEN
    RAISE EXCEPTION USING ERRCODE = '23505', MESSAGE = 'Both Members Are Linked To Different Smarter.Poker Accounts. Unlink One Before Merging.';
  END IF;

  SELECT count(*) INTO v_src_active_sessions
  FROM public.commander_table_sessions
  WHERE venue_id = p_venue_id AND member_id = p_source_id AND status IN ('active', 'paused');

  SELECT count(*) INTO v_tgt_active_sessions
  FROM public.commander_table_sessions
  WHERE venue_id = p_venue_id AND member_id = p_target_id AND status IN ('active', 'paused');

  IF v_src_active_sessions > 0 AND v_tgt_active_sessions > 0 THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Both Members Have Active Table Sessions. Close One Session Before Merging.';
  END IF;

  -- Never weaken a restriction: banned > suspended > expired > active.
  IF lower(coalesce(v_src.membership_status, '')) = 'banned' OR lower(coalesce(v_tgt.membership_status, '')) = 'banned' THEN
    v_merged_status := 'banned';
    v_merged_active := false;
  ELSIF lower(coalesce(v_src.membership_status, '')) = 'suspended' OR lower(coalesce(v_tgt.membership_status, '')) = 'suspended' THEN
    v_merged_status := 'suspended';
    v_merged_active := false;
  ELSIF lower(coalesce(v_tgt.membership_status, '')) = 'active' OR lower(coalesce(v_src.membership_status, '')) = 'active' THEN
    v_merged_status := 'active';
    v_merged_active := true;
  ELSE
    v_merged_status := coalesce(nullif(v_tgt.membership_status, ''), nullif(v_src.membership_status, ''), 'expired');
    v_merged_active := coalesce(v_tgt.membership_active, false) OR coalesce(v_src.membership_active, false);
  END IF;

  v_merged_expires := GREATEST(v_tgt.membership_expires, v_src.membership_expires);
  v_merged_expires_at := GREATEST(v_tgt.membership_expires_at, v_src.membership_expires_at, v_merged_expires);
  v_merged_last_visit := GREATEST(v_tgt.last_visit, v_src.last_visit);
  v_merged_user_id := coalesce(v_tgt.user_id, v_src.user_id);

  SELECT coalesce(array_agg(DISTINCT q) FILTER (WHERE q IS NOT NULL AND length(trim(q)) > 0), ARRAY[]::text[])
  INTO v_merged_prev_qrs
  FROM unnest(
    coalesce(v_tgt.previous_qr_codes, ARRAY[]::text[])
    || coalesce(v_src.previous_qr_codes, ARRAY[]::text[])
    || CASE WHEN v_src.qr_code IS NOT NULL AND v_src.qr_code <> coalesce(v_tgt.qr_code, '') THEN ARRAY[v_src.qr_code] ELSE ARRAY[]::text[] END
  ) AS q;

  v_merged_notes := trim(concat_ws(E'\n',
    nullif(trim(coalesce(v_tgt.notes, '')), ''),
    CASE WHEN nullif(trim(coalesce(v_src.notes, '')), '') IS NOT NULL
         THEN format('[MERGED_FROM:%s] %s', coalesce(v_src.member_number, v_src.id::text), trim(v_src.notes))
         ELSE NULL END
  ));

  -- Re-point all 7 ON DELETE CASCADE FK child tables BEFORE deleting source member.
  UPDATE public.commander_member_comp_log SET member_id = p_target_id WHERE venue_id = p_venue_id AND member_id = p_source_id;
  GET DIAGNOSTICS v_row_count = ROW_COUNT;
  v_moved := v_moved || jsonb_build_object('comp_log', v_row_count);

  UPDATE public.commander_member_invites SET member_id = p_target_id WHERE venue_id = p_venue_id AND member_id = p_source_id;
  GET DIAGNOSTICS v_row_count = ROW_COUNT;
  v_moved := v_moved || jsonb_build_object('invites', v_row_count);

  UPDATE public.commander_player_reputation SET member_id = p_target_id WHERE venue_id = p_venue_id AND member_id = p_source_id;
  UPDATE public.commander_player_reputation SET player_id = p_target_id WHERE venue_id = p_venue_id AND player_id = p_source_id;

  UPDATE public.commander_reward_point_adjustments SET member_id = p_target_id WHERE venue_id = p_venue_id AND member_id = p_source_id;
  UPDATE public.commander_reward_tier_events SET member_id = p_target_id WHERE venue_id = p_venue_id AND member_id = p_source_id;

  UPDATE public.commander_self_exclusions SET member_id = p_target_id WHERE member_id = p_source_id;
  UPDATE public.commander_self_exclusions SET player_id = p_target_id WHERE player_id = p_source_id;
  GET DIAGNOSTICS v_row_count = ROW_COUNT;
  v_moved := v_moved || jsonb_build_object('self_exclusions', v_row_count);

  UPDATE public.commander_spending_limits SET member_id = p_target_id WHERE member_id = p_source_id;
  UPDATE public.commander_spending_limits SET player_id = p_target_id WHERE player_id = p_source_id;

  -- Re-point logical member_id tables.
  UPDATE public.commander_cashier_memberships SET member_id = p_target_id WHERE member_id = p_source_id;
  GET DIAGNOSTICS v_row_count = ROW_COUNT;
  v_moved := v_moved || jsonb_build_object('cashier_memberships', v_row_count);

  UPDATE public.commander_card_time_receipts SET member_id = p_target_id WHERE venue_id = p_venue_id AND member_id = p_source_id;
  GET DIAGNOSTICS v_row_count = ROW_COUNT;
  v_moved := v_moved || jsonb_build_object('card_time_receipts', v_row_count);

  UPDATE public.commander_table_sessions SET member_id = p_target_id WHERE venue_id = p_venue_id AND member_id = p_source_id;
  GET DIAGNOSTICS v_row_count = ROW_COUNT;
  v_moved := v_moved || jsonb_build_object('table_sessions', v_row_count);

  UPDATE public.commander_table_seats SET member_id = p_target_id WHERE venue_id = p_venue_id AND member_id = p_source_id;

  UPDATE public.commander_checkins SET member_id = p_target_id WHERE venue_id = p_venue_id AND member_id = p_source_id;
  GET DIAGNOSTICS v_row_count = ROW_COUNT;
  v_moved := v_moved || jsonb_build_object('checkins', v_row_count);

  UPDATE public.commander_time_purchases SET member_id = p_target_id WHERE venue_id = p_venue_id AND member_id = p_source_id;
  UPDATE public.commander_player_boxes SET member_id = p_target_id WHERE venue_id = p_venue_id AND member_id = p_source_id;
  UPDATE public.commander_satellite_tickets SET member_id = p_target_id WHERE venue_id = p_venue_id AND member_id = p_source_id;
  UPDATE public.commander_reward_seat_intervals SET member_id = p_target_id WHERE venue_id = p_venue_id AND member_id = p_source_id;
  UPDATE public.commander_activity_log SET member_id = p_target_id WHERE venue_id = p_venue_id AND member_id = p_source_id;
  UPDATE public.commander_staff SET member_id = p_target_id WHERE venue_id = p_venue_id AND member_id = p_source_id;

  -- Rewrite [MEMBER:<source_id>] tags in cashier transaction notes so member history remains complete.
  UPDATE public.commander_cash_transactions
  SET notes = replace(notes, '[MEMBER:' || p_source_id::text || ']', '[MEMBER:' || p_target_id::text || ']')
  WHERE venue_id = p_venue_id AND notes LIKE '%[MEMBER:' || p_source_id::text || ']%';
  GET DIAGNOSTICS v_row_count = ROW_COUNT;
  v_moved := v_moved || jsonb_build_object('cash_transactions_retagged', v_row_count);

  -- Replace source UUID in announcement target arrays.
  UPDATE public.commander_club_announcements
  SET target_member_ids = (
    SELECT array_agg(DISTINCT elem) FROM unnest(array_replace(target_member_ids, p_source_id, p_target_id)) AS elem
  )
  WHERE venue_id = p_venue_id AND target_member_ids @> ARRAY[p_source_id];

  -- Merge commander_comp_balances safely around (venue_id, player_id) unique constraint.
  SELECT * INTO v_src_comp FROM public.commander_comp_balances WHERE venue_id = p_venue_id AND player_id = p_source_id FOR UPDATE;
  IF FOUND THEN
    SELECT * INTO v_tgt_comp FROM public.commander_comp_balances WHERE venue_id = p_venue_id AND player_id = p_target_id FOR UPDATE;
    IF FOUND THEN
      UPDATE public.commander_comp_balances
      SET current_balance = coalesce(v_tgt_comp.current_balance, 0) + coalesce(v_src_comp.current_balance, 0),
          lifetime_earned = coalesce(v_tgt_comp.lifetime_earned, 0) + coalesce(v_src_comp.lifetime_earned, 0),
          lifetime_redeemed = coalesce(v_tgt_comp.lifetime_redeemed, 0) + coalesce(v_src_comp.lifetime_redeemed, 0),
          lifetime_expired = coalesce(v_tgt_comp.lifetime_expired, 0) + coalesce(v_src_comp.lifetime_expired, 0),
          lifetime_adjusted = coalesce(v_tgt_comp.lifetime_adjusted, 0) + coalesce(v_src_comp.lifetime_adjusted, 0),
          last_earned_at = GREATEST(v_tgt_comp.last_earned_at, v_src_comp.last_earned_at),
          last_redeemed_at = GREATEST(v_tgt_comp.last_redeemed_at, v_src_comp.last_redeemed_at),
          is_frozen = coalesce(v_tgt_comp.is_frozen, false) OR coalesce(v_src_comp.is_frozen, false),
          updated_at = now()
      WHERE id = v_tgt_comp.id;
      DELETE FROM public.commander_comp_balances WHERE id = v_src_comp.id;
    ELSE
      UPDATE public.commander_comp_balances SET player_id = p_target_id, updated_at = now() WHERE id = v_src_comp.id;
    END IF;
  END IF;

  -- Collision-safe updates on leaderboard/league/freeroll/stats tables.
  IF to_regclass('public.commander_leaderboard_entries') IS NOT NULL THEN
    DELETE FROM public.commander_leaderboard_entries s
    WHERE s.player_id = p_source_id
      AND EXISTS (SELECT 1 FROM public.commander_leaderboard_entries t WHERE t.leaderboard_id = s.leaderboard_id AND t.player_id = p_target_id);
    UPDATE public.commander_leaderboard_entries SET player_id = p_target_id WHERE player_id = p_source_id;
    UPDATE public.commander_leaderboard_entries SET member_id = p_target_id WHERE member_id = p_source_id;
  END IF;

  IF to_regclass('public.commander_league_standings') IS NOT NULL THEN
    UPDATE public.commander_league_standings SET member_id = p_target_id WHERE member_id = p_source_id;
  END IF;

  IF to_regclass('public.commander_league_event_results') IS NOT NULL THEN
    UPDATE public.commander_league_event_results SET member_id = p_target_id WHERE member_id = p_source_id;
  END IF;

  IF to_regclass('public.commander_freeroll_qualifications') IS NOT NULL THEN
    DELETE FROM public.commander_freeroll_qualifications s
    WHERE s.player_id = p_source_id
      AND EXISTS (SELECT 1 FROM public.commander_freeroll_qualifications t WHERE t.freeroll_id = s.freeroll_id AND t.player_id = p_target_id);
    UPDATE public.commander_freeroll_qualifications SET player_id = p_target_id WHERE player_id = p_source_id;
  END IF;

  IF to_regclass('public.commander_player_stats') IS NOT NULL THEN
    DELETE FROM public.commander_player_stats s
    WHERE s.venue_id = p_venue_id AND s.player_id = p_source_id
      AND EXISTS (SELECT 1 FROM public.commander_player_stats t WHERE t.venue_id = p_venue_id AND t.player_id = p_target_id);
    UPDATE public.commander_player_stats SET player_id = p_target_id WHERE venue_id = p_venue_id AND player_id = p_source_id;
  END IF;

  IF to_regclass('public.commander_player_preferences') IS NOT NULL THEN
    DELETE FROM public.commander_player_preferences s
    WHERE s.venue_id = p_venue_id AND s.player_id = p_source_id
      AND EXISTS (SELECT 1 FROM public.commander_player_preferences t WHERE t.venue_id = p_venue_id AND t.player_id = p_target_id);
    UPDATE public.commander_player_preferences SET player_id = p_target_id WHERE venue_id = p_venue_id AND player_id = p_source_id;
  END IF;

  IF to_regclass('public.commander_sister_exclusion_hashes') IS NOT NULL THEN
    UPDATE public.commander_sister_exclusion_hashes SET member_id = p_target_id WHERE source_venue_id = p_venue_id AND member_id = p_source_id;
  END IF;

  -- Delete source member FIRST (freeing unique (venue_id, user_id)) before updating target with merged user_id.
  DELETE FROM public.commander_members WHERE id = p_source_id AND venue_id = p_venue_id;

  UPDATE public.commander_members
  SET
    email = coalesce(nullif(trim(v_tgt.email), ''), nullif(trim(v_src.email), '')),
    phone = coalesce(nullif(trim(v_tgt.phone), ''), nullif(trim(v_src.phone), '')),
    date_of_birth = coalesce(v_tgt.date_of_birth, v_src.date_of_birth),
    id_type = coalesce(nullif(trim(v_tgt.id_type), ''), nullif(trim(v_src.id_type), '')),
    id_number = coalesce(nullif(trim(v_tgt.id_number), ''), nullif(trim(v_src.id_number), '')),
    id_state = coalesce(nullif(trim(v_tgt.id_state), ''), nullif(trim(v_src.id_state), '')),
    id_expiry = GREATEST(v_tgt.id_expiry, v_src.id_expiry),
    photo_url = coalesce(nullif(trim(v_tgt.photo_url), ''), nullif(trim(v_src.photo_url), '')),
    address = coalesce(v_tgt.address, v_src.address),
    user_id = v_merged_user_id,
    membership_status = v_merged_status,
    membership_active = v_merged_active,
    membership_tier = CASE
      WHEN lower(coalesce(v_tgt.membership_tier, '')) IN ('', 'standard') AND lower(coalesce(v_src.membership_tier, '')) NOT IN ('', 'standard')
      THEN v_src.membership_tier
      ELSE v_tgt.membership_tier
    END,
    membership_expires = v_merged_expires,
    membership_expires_at = v_merged_expires_at,
    time_balance_minutes = coalesce(v_tgt.time_balance_minutes, 0) + coalesce(v_src.time_balance_minutes, 0),
    comp_balance = coalesce(v_tgt.comp_balance, 0) + coalesce(v_src.comp_balance, 0),
    comp_lifetime_earned = coalesce(v_tgt.comp_lifetime_earned, 0) + coalesce(v_src.comp_lifetime_earned, 0),
    comp_lifetime_redeemed = coalesce(v_tgt.comp_lifetime_redeemed, 0) + coalesce(v_src.comp_lifetime_redeemed, 0),
    total_visits = coalesce(v_tgt.total_visits, 0) + coalesce(v_src.total_visits, 0),
    total_hours_played = coalesce(v_tgt.total_hours_played, 0) + coalesce(v_src.total_hours_played, 0),
    last_visit = v_merged_last_visit,
    previous_qr_codes = v_merged_prev_qrs,
    notes = nullif(v_merged_notes, ''),
    waiver_signed_at = coalesce(v_tgt.waiver_signed_at, v_src.waiver_signed_at),
    waiver_version = coalesce(nullif(trim(v_tgt.waiver_version), ''), nullif(trim(v_src.waiver_version), '')),
    waiver_signer_name = coalesce(nullif(trim(v_tgt.waiver_signer_name), ''), nullif(trim(v_src.waiver_signer_name), '')),
    id_front_storage_path = coalesce(nullif(trim(coalesce(v_patch->>'id_front_storage_path', '')), ''), v_tgt.id_front_storage_path),
    id_back_storage_path = coalesce(nullif(trim(coalesce(v_patch->>'id_back_storage_path', '')), ''), v_tgt.id_back_storage_path),
    waiver_signature_storage_path = coalesce(nullif(trim(coalesce(v_patch->>'waiver_signature_storage_path', '')), ''), v_tgt.waiver_signature_storage_path),
    id_images_captured_at = GREATEST(v_tgt.id_images_captured_at, v_src.id_images_captured_at),
    last_edited_by = nullif(trim(coalesce(p_actor_name, '')), ''),
    last_edited_by_staff_id = p_actor_staff_id,
    last_edited_at = now(),
    updated_at = now()
  WHERE id = p_target_id AND venue_id = p_venue_id
  RETURNING * INTO v_updated;

  -- Record immutable compliance audit trail entry inside the same ACID transaction.
  INSERT INTO public.commander_audit_logs (
    venue_id,
    staff_id,
    actor_type,
    actor_name,
    action,
    action_category,
    target_type,
    target_id,
    target_name,
    changes,
    metadata,
    status
  ) VALUES (
    p_venue_id,
    p_actor_staff_id,
    'staff',
    coalesce(nullif(trim(coalesce(p_actor_name, '')), ''), 'Supervisor'),
    'member_merged',
    'compliance',
    'member',
    p_target_id::text,
    trim(concat_ws(' ', v_updated.first_name, v_updated.last_name)),
    jsonb_build_object(
      'source_member_id', p_source_id,
      'source_member_number', v_src.member_number,
      'target_member_id', p_target_id,
      'target_member_number', v_updated.member_number,
      'reason', v_clean_reason,
      'added_time_minutes', coalesce(v_src.time_balance_minutes, 0),
      'added_comp_balance', coalesce(v_src.comp_balance, 0),
      'added_visits', coalesce(v_src.total_visits, 0),
      'merged_status', v_merged_status,
      'moved', v_moved
    ),
    jsonb_build_object(
      'actor_name', coalesce(nullif(trim(coalesce(p_actor_name, '')), ''), 'Supervisor'),
      'source_member_id', p_source_id,
      'source_member_number', v_src.member_number,
      'reason', v_clean_reason
    ),
    'success'
  );

  RETURN jsonb_build_object(
    'merged', true,
    'target_member', to_jsonb(v_updated),
    'deleted_source_id', p_source_id,
    'source_member_number', v_src.member_number,
    'moved', v_moved
  );
END $$;

REVOKE ALL ON FUNCTION public.commander_merge_duplicate_members(integer, uuid, uuid, uuid, text, text, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.commander_merge_duplicate_members(integer, uuid, uuid, uuid, text, text, jsonb) TO service_role;
