-- ═══════════════════════════════════════════════════════════════════════
-- 20261214191500_vip_signup_promo_is_earned_by_the_dollar_signup.sql
-- ═══════════════════════════════════════════════════════════════════════
-- TIER:        3
-- AUTHOR:      Claude (VIP signup promo task, 2026-12-14)
-- NOTE:        No foreign keys: a key to auth.users would lock a hot table
--              during the install (CLAUDE.md Production DDL policy rule 7).
-- AFFECTS:     tables vip_signup_promo_awards, vip_renewal_promo_awards;
--              smarter_private.send_kings_phone_offer (message text only);
--              functions fn_ca_signup_bonus, fn_sp_grant_promo_signup_chips
--              (one gate inserted in place), new fn_sp_vip_signup_promo_award,
--              fn_sp_vip_signup_promo_claim_chips, fn_sp_vip_renewal_promo_award
-- IRREVERSIBLE: no (rollback below)
--
-- WHY:
--   Dan, 2026-12-14: "Right now we are giving Players there first month free
--   500 diamonds and 25 chips when they verify there phone number, they need
--   to actually sign up for vip, with a credit card and $1 cost to get this
--   promo." and "if they verify there phone number they will still get 1
--   month vip, but only vip. no diamonds, no 25 chips." and "recurring
--   billing should award 20 promo chips and 500 diamonds."
--
--   The 25 signup chips were paid by public.fn_ca_signup_bonus (phone verify,
--   club join and KingFish triggers, the email-verify route and the Reddit
--   welcome) and by public.fn_sp_grant_promo_signup_chips (verify-otp). Both
--   now pay only to a player with a paid $1 VIP signup on record. Every
--   existing law inside them (new players only, the open window, phone
--   verified, owner review, chip dumping, one lifetime award) is unchanged:
--   each body is edited in place from its live definition with one gate line
--   inserted after the null check.
--
-- HOW (high level):
--   1. vip_signup_promo_awards: one row per player whose first VIP invoice
--      ($1 intro) was PAID, written only by the Stripe webhook through
--      fn_sp_vip_signup_promo_award. It records what that signup paid.
--   2. fn_sp_vip_signup_promo_award: records the paid signup, mints 500
--      promotional Diamonds once per account (op vip-signup:<uid>) and asks
--      the existing signup-bonus laws for the 25 chips. A player who has not
--      verified a phone yet is paid the chips by the existing phone-verified
--      trigger the moment they do.
--   3. vip_renewal_promo_awards + fn_sp_vip_renewal_promo_award: 20 promo
--      chips from the Midway Union promo wallet for each PAID renewal invoice,
--      once per Stripe invoice id (op md5('vip-renewal-chips:'||invoice)).
--      The 500 renewal Diamonds are the existing monthly VIP stipend
--      (pages/api/cron/vip-stipend.js), not paid twice here.
--   4. fn_ca_signup_bonus(uuid) and fn_sp_grant_promo_signup_chips(uuid,text)
--      carry the VIP_SIGNUP_PROMO_GATE_20261214 block. Any later definition of
--      either must keep it
--      (tests/vip-signup-promo-is-earned-by-the-dollar-signup.law.test.ts).
--   5. The KINGS CLUB second-login phone offer DM no longer promises chips or
--      Diamonds for a phone: it offers the free VIP month, or $1 VIP with 500
--      Diamonds and 25 chips. Only the message text changes.
-- ═══════════════════════════════════════════════════════════════════════

-- @live-proof: position('vip_signup_promo_qualified' IN pg_get_functiondef('public.fn_ca_signup_bonus(uuid)'::regprocedure)) > 0
-- @live-proof: position('vip_signup_promo_qualified' IN pg_get_functiondef('public.fn_sp_grant_promo_signup_chips(uuid,text)'::regprocedure)) > 0
-- @live-proof: to_regprocedure('public.fn_sp_vip_signup_promo_award(uuid,text,text,integer,timestamptz)') IS NOT NULL
-- @live-proof: to_regprocedure('public.fn_sp_vip_renewal_promo_award(uuid,text,text,integer,timestamptz)') IS NOT NULL
-- @live-proof: position('one month of VIP free' IN pg_get_functiondef('smarter_private.send_kings_phone_offer(uuid,integer)'::regprocedure)) > 0
-- @live-proof: NOT has_function_privilege('authenticated', 'public.fn_sp_vip_signup_promo_award(uuid,text,text,integer,timestamptz)', 'EXECUTE')

BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '8s';

-- Money movers are registered before they exist (fn_ca_money_rpc_registry_guard).
INSERT INTO public.ca_money_rpc_registry (proname, status, notes)
SELECT v.proname, 'approved', v.notes
  FROM (VALUES
    ('fn_sp_vip_signup_promo_award',
     'Paid $1 VIP first month (Dan, 2026-12-14): records the qualifying Stripe invoice once per account, mints 500 promotional Diamonds through fn_ca_mint (op vip-signup:<user>), then asks fn_sp_vip_signup_promo_claim_chips for the 25 signup chips. Engine-only (fn_caller_is_engine).'),
    ('fn_sp_vip_signup_promo_claim_chips',
     'Asks the existing signup-chip doors (fn_ca_signup_bonus, then fn_sp_grant_promo_signup_chips outside the KINGS window) for a $1-qualified player and records the answer. Moves nothing itself; the doors keep their once-per-account law. Engine-only.'),
    ('fn_sp_vip_renewal_promo_award',
     '20 promo chips per PAID VIP renewal invoice (Dan, 2026-12-14): once per Stripe invoice id, op md5(vip-renewal-chips:<invoice>), paid by fn_promo_disburse from the Midway Union to the player in their latest active union club. Engine-only.')
  ) v(proname, notes)
 WHERE NOT EXISTS (SELECT 1 FROM public.ca_money_rpc_registry g WHERE g.proname = v.proname);

-- 1. PRE-FLIGHT ASSERTIONS
DO $$
BEGIN
  IF to_regprocedure('public.fn_ca_signup_bonus(uuid)') IS NULL THEN
    RAISE EXCEPTION 'pre-flight failed: public.fn_ca_signup_bonus(uuid) not found';
  END IF;
  IF to_regprocedure('public.fn_sp_grant_promo_signup_chips(uuid,text)') IS NULL THEN
    RAISE EXCEPTION 'pre-flight failed: public.fn_sp_grant_promo_signup_chips(uuid,text) not found';
  END IF;
  IF to_regprocedure('public.fn_sp_vip_signup_promo_award(uuid,text,text,integer,timestamptz)') IS NOT NULL THEN
    RAISE EXCEPTION 'pre-flight failed: the VIP signup promo award already exists';
  END IF;
  IF to_regprocedure('public.fn_promo_disburse(text,uuid,text,uuid,numeric,text,uuid,uuid)') IS NULL
     OR to_regprocedure('public.fn_ca_mint(text,text,uuid,numeric,text,text,text)') IS NULL THEN
    RAISE EXCEPTION 'pre-flight failed: the promo wallet or the Mint is missing';
  END IF;
END $$;

-- 2. THE PAID-SIGNUP RECORD
CREATE TABLE public.vip_signup_promo_awards (
  user_id                uuid PRIMARY KEY,
  stripe_subscription_id text NOT NULL UNIQUE CHECK (stripe_subscription_id ~ '^sub_[A-Za-z0-9]+$'),
  stripe_invoice_id      text NOT NULL UNIQUE CHECK (stripe_invoice_id ~ '^in_[A-Za-z0-9]+$'),
  amount_paid_cents      integer NOT NULL CHECK (amount_paid_cents > 0),
  paid_at                timestamptz NOT NULL,
  diamonds               integer NOT NULL DEFAULT 500 CHECK (diamonds = 500),
  diamonds_status        text NOT NULL DEFAULT 'pending',
  diamonds_detail        jsonb,
  chips_status           text NOT NULL DEFAULT 'pending',
  chips_detail           jsonb,
  created_at             timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at             timestamptz NOT NULL DEFAULT clock_timestamp()
);
ALTER TABLE public.vip_signup_promo_awards ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.vip_signup_promo_awards FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.vip_signup_promo_awards TO service_role;
COMMENT ON TABLE public.vip_signup_promo_awards IS
  'A player whose first VIP invoice ($1 intro) was paid. The only door to the 25 signup chips and the 500 signup Diamonds (Dan, 2026-12-14). Written by fn_sp_vip_signup_promo_award only.';

CREATE TABLE public.vip_renewal_promo_awards (
  stripe_invoice_id      text PRIMARY KEY CHECK (stripe_invoice_id ~ '^in_[A-Za-z0-9]+$'),
  user_id                uuid NOT NULL,
  stripe_subscription_id text NOT NULL CHECK (stripe_subscription_id ~ '^sub_[A-Za-z0-9]+$'),
  amount_paid_cents      integer NOT NULL CHECK (amount_paid_cents > 0),
  paid_at                timestamptz NOT NULL,
  chips                  numeric NOT NULL DEFAULT 20 CHECK (chips = 20),
  status                 text NOT NULL DEFAULT 'pending',
  op_id                  uuid NOT NULL UNIQUE,
  club_id                uuid,
  transaction_id         uuid,
  last_error             text,
  awarded_at             timestamptz,
  created_at             timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at             timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX vip_renewal_promo_awards_user_idx ON public.vip_renewal_promo_awards (user_id, created_at DESC);
ALTER TABLE public.vip_renewal_promo_awards ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.vip_renewal_promo_awards FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.vip_renewal_promo_awards TO service_role;
COMMENT ON TABLE public.vip_renewal_promo_awards IS
  '20 promo chips per PAID VIP renewal invoice, once per Stripe invoice id (Dan, 2026-12-14). Written by fn_sp_vip_renewal_promo_award only.';

CREATE OR REPLACE FUNCTION smarter_private.vip_signup_promo_qualified(p_user_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT EXISTS (SELECT 1 FROM public.vip_signup_promo_awards a WHERE a.user_id = p_user_id);
$$;
REVOKE ALL ON FUNCTION smarter_private.vip_signup_promo_qualified(uuid) FROM PUBLIC, anon, authenticated;

-- Keeps the record's chip status true whichever door paid the chips
-- (the award itself, or the phone-verified trigger later).
CREATE OR REPLACE FUNCTION smarter_private.vip_signup_promo_note_chips(p_user_id uuid, p_result jsonb)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
  UPDATE public.vip_signup_promo_awards a
     SET chips_status = CASE WHEN COALESCE((p_result ->> 'success')::boolean, false)
                             THEN 'granted'
                             ELSE COALESCE(NULLIF(p_result ->> 'status', ''), 'refused') END,
         chips_detail = p_result,
         updated_at = clock_timestamp()
   WHERE a.user_id = p_user_id
     AND a.chips_status <> 'granted';
END;
$$;
REVOKE ALL ON FUNCTION smarter_private.vip_signup_promo_note_chips(uuid, jsonb) FROM PUBLIC, anon, authenticated;

-- 3. THE 25 SIGNUP CHIPS NEED THE PAID $1 SIGNUP
-- Both chip doors are edited in place from their CURRENT production body
-- (pg_get_functiondef). One gate is inserted right after the null check;
-- every other line stays as it is, so every caller (the phone-verified and
-- club-join triggers, the email route, the Reddit welcome, the bankroll
-- status read) now refuses with 'vip_signup_required' until the player has
-- paid the $1 first month. The anchor must occur exactly once, or the whole
-- migration refuses.
DO $gate$
DECLARE
  v_def text;
  v_anchor text;
  v_gate text;
BEGIN
  v_def := pg_get_functiondef('public.fn_ca_signup_bonus(uuid)'::regprocedure);
  v_anchor := E'    RETURN jsonb_build_object(''success'', false, ''status'', ''invalid_user'', ''amount'', 0);\n  END IF;\n';
  v_gate := E'  -- VIP_SIGNUP_PROMO_GATE_20261214: the 25 signup chips are part of the paid $1\n'
         || E'  -- VIP signup (Dan, 2026-12-14). Phone verification alone earns the free VIP month only.\n'
         || E'  IF NOT smarter_private.vip_signup_promo_qualified(p_user_id) THEN\n'
         || E'    RETURN jsonb_build_object(''success'', false, ''status'', ''vip_signup_required'', ''amount'', 0);\n'
         || E'  END IF;\n';
  IF (length(v_def) - length(replace(v_def, v_anchor, ''))) / length(v_anchor) <> 1 THEN
    RAISE EXCEPTION 'pre-flight failed: fn_ca_signup_bonus null-check anchor is not unique';
  END IF;
  IF position('VIP_SIGNUP_PROMO_GATE_20261214' IN v_def) = 0 THEN
    EXECUTE replace(v_def, v_anchor, v_anchor || v_gate);
  END IF;

  v_def := pg_get_functiondef('public.fn_sp_grant_promo_signup_chips(uuid,text)'::regprocedure);
  v_anchor := E'''User ID is required'');\n  END IF;\n';
  v_gate := E'\n  -- VIP_SIGNUP_PROMO_GATE_20261214: see public.fn_ca_signup_bonus.\n'
         || E'  IF NOT smarter_private.vip_signup_promo_qualified(p_user_id) THEN\n'
         || E'    RETURN jsonb_build_object(''success'', false, ''status'', ''vip_signup_required'', ''amount'', 0);\n'
         || E'  END IF;\n';
  IF (length(v_def) - length(replace(v_def, v_anchor, ''))) / length(v_anchor) <> 1 THEN
    RAISE EXCEPTION 'pre-flight failed: fn_sp_grant_promo_signup_chips null-check anchor is not unique';
  END IF;
  IF position('VIP_SIGNUP_PROMO_GATE_20261214' IN v_def) = 0 THEN
    EXECUTE replace(v_def, v_anchor, v_anchor || v_gate);
  END IF;
END
$gate$;

-- One door that asks for a qualified player's 25 chips and records the answer.
-- The $1 award calls it at once; the server asks it again after a phone
-- verification (chips still need a verified phone). Safe to repeat: the
-- signup bonus is once per account.
CREATE OR REPLACE FUNCTION public.fn_sp_vip_signup_promo_claim_chips(p_user_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_row public.vip_signup_promo_awards%ROWTYPE;
  v_chips jsonb;
  v_err text;
BEGIN
  IF NOT public.fn_caller_is_engine() THEN
    RAISE EXCEPTION 'fn_sp_vip_signup_promo_claim_chips is service_role only' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO v_row FROM public.vip_signup_promo_awards a WHERE a.user_id = p_user_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'status', 'vip_signup_required', 'amount', 0);
  END IF;
  IF v_row.chips_status = 'granted' THEN
    RETURN jsonb_build_object('success', true, 'status', 'already_granted', 'replayed', true,
      'amount', COALESCE(NULLIF(v_row.chips_detail ->> 'amount', '')::numeric, 25));
  END IF;
  BEGIN
    v_chips := public.fn_ca_signup_bonus(p_user_id);
    IF NOT COALESCE((v_chips ->> 'success')::boolean, false)
       AND v_chips ->> 'status' IN ('not_signed_up_under_kingfish', 'signed_up_before_the_law') THEN
      -- Outside the KINGS open window: the welcome-back signup chips law decides.
      v_chips := public.fn_sp_grant_promo_signup_chips(p_user_id, NULL);
    END IF;
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_err = MESSAGE_TEXT;
    v_chips := jsonb_build_object('success', false, 'status', 'error', 'error', v_err);
  END;
  PERFORM smarter_private.vip_signup_promo_note_chips(p_user_id, v_chips);
  RETURN v_chips;
END;
$$;
REVOKE ALL ON FUNCTION public.fn_sp_vip_signup_promo_claim_chips(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_sp_vip_signup_promo_claim_chips(uuid) TO service_role;

-- 4. THE PAID $1 SIGNUP AWARD (called by the Stripe webhook)
CREATE OR REPLACE FUNCTION public.fn_sp_vip_signup_promo_award(
  p_user_id uuid,
  p_stripe_subscription_id text,
  p_stripe_invoice_id text,
  p_amount_paid_cents integer,
  p_paid_at timestamptz
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_row public.vip_signup_promo_awards%ROWTYPE;
  v_mint jsonb;
  v_chips jsonb;
  v_status text;
  v_err text;
BEGIN
  IF NOT public.fn_caller_is_engine() THEN
    RAISE EXCEPTION 'fn_sp_vip_signup_promo_award is service_role only' USING ERRCODE = '42501';
  END IF;
  IF p_user_id IS NULL
     OR COALESCE(p_stripe_subscription_id, '') !~ '^sub_[A-Za-z0-9]+$'
     OR COALESCE(p_stripe_invoice_id, '') !~ '^in_[A-Za-z0-9]+$'
     OR COALESCE(p_amount_paid_cents, 0) <= 0
     OR p_paid_at IS NULL THEN
    RETURN jsonb_build_object('success', false, 'status', 'invalid_request');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = p_user_id) THEN
    RETURN jsonb_build_object('success', false, 'status', 'invalid_user');
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('vip-signup-promo:' || p_user_id::text, 0));

  INSERT INTO public.vip_signup_promo_awards
    (user_id, stripe_subscription_id, stripe_invoice_id, amount_paid_cents, paid_at)
  VALUES (p_user_id, p_stripe_subscription_id, p_stripe_invoice_id, p_amount_paid_cents, p_paid_at)
  ON CONFLICT DO NOTHING;

  SELECT * INTO v_row FROM public.vip_signup_promo_awards a WHERE a.user_id = p_user_id FOR UPDATE;
  IF NOT FOUND THEN
    -- The subscription or invoice already qualified another account.
    RETURN jsonb_build_object('success', false, 'status', 'invoice_already_used');
  END IF;
  IF v_row.stripe_invoice_id <> p_stripe_invoice_id THEN
    RETURN jsonb_build_object('success', true, 'status', 'already_qualified',
      'diamonds_status', v_row.diamonds_status, 'chips_status', v_row.chips_status);
  END IF;

  IF v_row.diamonds_status <> 'granted' THEN
    BEGIN
      v_mint := public.fn_ca_mint('diamonds', 'player', p_user_id, 500,
        'VIP $1 first month signup: 500 Diamonds', 'vip-signup:' || p_user_id::text, 'promotional');
      v_status := CASE WHEN COALESCE((v_mint ->> 'ok')::boolean, false) THEN 'granted'
                       ELSE 'refused' END;
    EXCEPTION WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS v_err = MESSAGE_TEXT;
      v_mint := jsonb_build_object('ok', false, 'error', v_err);
      v_status := 'error';
    END;
    UPDATE public.vip_signup_promo_awards
       SET diamonds_status = v_status, diamonds_detail = v_mint, updated_at = clock_timestamp()
     WHERE user_id = p_user_id;
  END IF;

  v_chips := public.fn_sp_vip_signup_promo_claim_chips(p_user_id);

  SELECT * INTO v_row FROM public.vip_signup_promo_awards a WHERE a.user_id = p_user_id;
  RETURN jsonb_build_object(
    'success', true,
    'status', 'qualified',
    'diamonds_status', v_row.diamonds_status,
    'chips_status', v_row.chips_status,
    'diamonds', CASE WHEN v_row.diamonds_status = 'granted' THEN 500 ELSE 0 END,
    'chips', CASE WHEN v_row.chips_status = 'granted'
                  THEN COALESCE(NULLIF(v_row.chips_detail ->> 'amount', '')::numeric, 25) ELSE 0 END
  );
END;
$$;
REVOKE ALL ON FUNCTION public.fn_sp_vip_signup_promo_award(uuid, text, text, integer, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_sp_vip_signup_promo_award(uuid, text, text, integer, timestamptz) TO service_role;

-- 5. THE 20 PROMO CHIPS PER PAID RENEWAL (called by the Stripe webhook)
CREATE OR REPLACE FUNCTION public.fn_sp_vip_renewal_promo_award(
  p_user_id uuid,
  p_stripe_subscription_id text,
  p_stripe_invoice_id text,
  p_amount_paid_cents integer,
  p_paid_at timestamptz
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_union constant uuid := 'fade0000-0000-0000-0000-000000000001';
  v_amount constant numeric := 20;
  v_row public.vip_renewal_promo_awards%ROWTYPE;
  v_club uuid;
  v_club_name text;
  v_payment jsonb;
  v_err text;
BEGIN
  IF NOT public.fn_caller_is_engine() THEN
    RAISE EXCEPTION 'fn_sp_vip_renewal_promo_award is service_role only' USING ERRCODE = '42501';
  END IF;
  IF p_user_id IS NULL
     OR COALESCE(p_stripe_subscription_id, '') !~ '^sub_[A-Za-z0-9]+$'
     OR COALESCE(p_stripe_invoice_id, '') !~ '^in_[A-Za-z0-9]+$'
     OR COALESCE(p_amount_paid_cents, 0) <= 0
     OR p_paid_at IS NULL THEN
    RETURN jsonb_build_object('success', false, 'status', 'invalid_request');
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('vip-renewal-chips:' || p_stripe_invoice_id, 0));

  INSERT INTO public.vip_renewal_promo_awards
    (stripe_invoice_id, user_id, stripe_subscription_id, amount_paid_cents, paid_at, op_id)
  VALUES (p_stripe_invoice_id, p_user_id, p_stripe_subscription_id, p_amount_paid_cents, p_paid_at,
          md5('vip-renewal-chips:' || p_stripe_invoice_id)::uuid)
  ON CONFLICT (stripe_invoice_id) DO NOTHING;

  SELECT * INTO v_row FROM public.vip_renewal_promo_awards a
   WHERE a.stripe_invoice_id = p_stripe_invoice_id FOR UPDATE;
  IF v_row.user_id <> p_user_id OR v_row.stripe_subscription_id <> p_stripe_subscription_id THEN
    RETURN jsonb_build_object('success', false, 'status', 'invoice_owner_mismatch');
  END IF;
  IF v_row.status = 'awarded' THEN
    RETURN jsonb_build_object('success', true, 'status', 'already_awarded', 'amount', v_row.chips,
                              'transaction_id', v_row.transaction_id);
  END IF;

  IF public.fn_platform_frozen() OR public.fn_entry_purchases_frozen() THEN
    v_err := 'frozen';
  ELSIF smarter_private.bankroll_challenge_has_chip_dumping(p_user_id) THEN
    v_err := 'chip_dumping_disqualified';
  END IF;

  IF v_err IS NULL THEN
    -- The player's own Midway Union club, most recent active membership first.
    SELECT cm.club_id INTO v_club
      FROM public.club_members cm
      JOIN public.union_clubs uc ON uc.club_id = cm.club_id AND uc.union_id = v_union
     WHERE cm.user_id = p_user_id
       AND cm.role <> 'owner' AND COALESCE(cm.is_active, true)
       AND COALESCE(cm.status, 'active') IN ('active', 'approved')
       AND COALESCE(cm.membership_lifecycle_status::text, 'active') = 'active'
     ORDER BY cm.joined_at DESC NULLS LAST, cm.created_at DESC NULLS LAST
     LIMIT 1;
    IF v_club IS NULL THEN
      v_err := 'no_union_club';
    END IF;
  END IF;

  IF v_err IS NULL THEN
    SELECT c.name INTO v_club_name FROM public.clubs c WHERE c.id = v_club;
    BEGIN
      v_payment := public.fn_promo_disburse(
        'union', v_union, 'player', p_user_id, v_amount,
        format('VIP Renewal - 20 promo chips from the Midway Union in %s', COALESCE(v_club_name, 'your club')),
        v_club, v_row.op_id);
      IF NOT COALESCE((v_payment ->> 'success')::boolean, false) THEN
        v_err := 'disburse_refused: ' || COALESCE(v_payment ->> 'error', 'unknown');
      END IF;
    EXCEPTION WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS v_err = MESSAGE_TEXT;
      v_err := 'disburse_error: ' || v_err;
    END;
  END IF;

  IF v_err IS NOT NULL THEN
    UPDATE public.vip_renewal_promo_awards
       SET status = CASE WHEN v_err IN ('frozen', 'chip_dumping_disqualified', 'no_union_club')
                         THEN v_err ELSE 'failed' END,
           club_id = v_club, last_error = v_err, updated_at = clock_timestamp()
     WHERE stripe_invoice_id = p_stripe_invoice_id;
    RETURN jsonb_build_object('success', false, 'status', v_err, 'amount', 0);
  END IF;

  UPDATE public.vip_renewal_promo_awards
     SET status = 'awarded', club_id = v_club,
         transaction_id = NULLIF(v_payment ->> 'transaction_id', '')::uuid,
         awarded_at = clock_timestamp(), last_error = NULL, updated_at = clock_timestamp()
   WHERE stripe_invoice_id = p_stripe_invoice_id;

  BEGIN
    PERFORM public.fn_raise_notification(
      p_user_id,
      'vip_renewal_chips',
      format('20 VIP Promo Chips Added To Your %s Wallet', COALESCE(v_club_name, 'Club')),
      format('Thanks For Renewing VIP. 20 Promo Chips From The Midway Union Are Ready In %s.', COALESCE(v_club_name, 'Your Club')),
      '/hub/club-arena',
      jsonb_build_object('amount', v_amount, 'club_id', v_club, 'club', v_club_name,
                         'op_id', v_row.op_id, 'stripe_invoice_id', p_stripe_invoice_id));
  EXCEPTION WHEN OTHERS THEN
    NULL;
  END;

  RETURN jsonb_build_object(
    'success', true,
    'status', CASE WHEN COALESCE((v_payment ->> 'replayed')::boolean, false) THEN 'already_awarded' ELSE 'awarded' END,
    'amount', v_amount, 'club_id', v_club, 'club', v_club_name,
    'transaction_id', NULLIF(v_payment ->> 'transaction_id', '')::uuid, 'op_id', v_row.op_id);
END;
$$;
REVOKE ALL ON FUNCTION public.fn_sp_vip_renewal_promo_award(uuid, text, text, integer, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_sp_vip_renewal_promo_award(uuid, text, text, integer, timestamptz) TO service_role;

-- 6. THE KINGS CLUB PHONE OFFER DM (message text only)
DO $kings$
DECLARE
  original text := pg_get_functiondef('smarter_private.send_kings_phone_offer(uuid,integer)'::regprocedure);
  old_text constant text := $old$'Verify your phone number and you will receive 25 chips, one month VIP and 500 Diamonds. '$old$;
  new_text constant text := $new$'Verify your phone number to get one month of VIP free. Join VIP for $1 and you also get 500 Diamonds and 25 chips. '$new$;
BEGIN
  IF position(old_text IN original) = 0 THEN
    RAISE EXCEPTION 'pre-flight failed: the KINGS phone offer text is not the expected one';
  END IF;
  EXECUTE replace(original, old_text, new_text);
END
$kings$;

-- 7. POST-APPLY ASSERTIONS
DO $$
BEGIN
  IF position('vip_signup_promo_qualified' IN pg_get_functiondef('public.fn_ca_signup_bonus(uuid)'::regprocedure)) = 0
     OR position('vip_signup_promo_qualified' IN pg_get_functiondef('public.fn_sp_grant_promo_signup_chips(uuid,text)'::regprocedure)) = 0 THEN
    RAISE EXCEPTION 'post-apply assertion failed: the signup chips are not gated';
  END IF;
  IF position('fn_promo_disburse' IN pg_get_functiondef('public.fn_ca_signup_bonus(uuid)'::regprocedure)) = 0 THEN
    RAISE EXCEPTION 'post-apply assertion failed: the signup bonus lost its body';
  END IF;
  IF has_function_privilege('authenticated', 'public.fn_sp_vip_signup_promo_award(uuid,text,text,integer,timestamptz)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.fn_sp_vip_renewal_promo_award(uuid,text,text,integer,timestamptz)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.fn_sp_vip_signup_promo_claim_chips(uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION 'post-apply assertion failed: a browser can reach a promo award';
  END IF;
  IF position('one month of VIP free' IN pg_get_functiondef('smarter_private.send_kings_phone_offer(uuid,integer)'::regprocedure)) = 0 THEN
    RAISE EXCEPTION 'post-apply assertion failed: the KINGS phone offer still promises chips for a phone';
  END IF;
END $$;

COMMIT;

-- ═══════════════════════════════════════════════════════════════════════
-- ROLLBACK (paste as a new migration to undo)
-- ═══════════════════════════════════════════════════════════════════════
-- BEGIN;
-- (the KINGS phone offer text is restored by swapping old_text and new_text in step 6)
-- (the two signup-chip gates are removed by replacing each inserted
--  VIP_SIGNUP_PROMO_GATE_20261214 block with nothing, DO-block style, as in step 3)
-- DROP FUNCTION public.fn_sp_vip_signup_promo_claim_chips(uuid);
-- DROP FUNCTION public.fn_sp_vip_signup_promo_award(uuid, text, text, integer, timestamptz);
-- DROP FUNCTION public.fn_sp_vip_renewal_promo_award(uuid, text, text, integer, timestamptz);
-- DROP FUNCTION smarter_private.vip_signup_promo_note_chips(uuid, jsonb);
-- DROP FUNCTION smarter_private.vip_signup_promo_qualified(uuid);
-- DROP TABLE public.vip_renewal_promo_awards;
-- DROP TABLE public.vip_signup_promo_awards;
-- COMMIT;
