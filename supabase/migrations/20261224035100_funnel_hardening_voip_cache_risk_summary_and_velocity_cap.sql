-- 20261224035100_funnel_hardening_voip_cache_risk_summary_and_velocity_cap.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- FUNNEL HARDENING: VOIP LOOKUP CACHE, 4-REFERRAL RISK SUMMARY & CANDIDATES,
-- REFERRAL PAYOUT VELOCITY SOFT-CAP, CROSS-PRODUCER DM DEDUP HELPER, AND
-- REMOVAL OF REDUNDANT LOGIN #3 ARENA PHONE REMINDER ENQUEUE.
--
-- OWNER ORDER (Dan, 2026-12-23 21:47 America/Chicago):
--   Build, wire in, verify, and harden all remaining funnel improvements.
--
-- WHAT THIS DOES (ZERO HOT-TABLE LOCKS, ZERO MONEY MOVED):
--   1. Creates public.phone_line_type_cache (RLS enabled, service_role-only)
--      backing World Hub's cached Twilio Lookup v2 VoIP/app-number guard.
--   2. Creates smarter_private.social_message_already_sent(uuid, uuid, text)
--      as a reusable cross-producer duplicate-body DM guard.
--   3. Removes the redundant login #3 arena_phone_reminder enqueue from
--      smarter_private.on_auth_sign_in() (avoiding wasted queue rows/ticks).
--   4. Adds a 24-hour rolling velocity soft-cap (10 instant 10-chip Midway
--      referral payouts per inviter per 24h) in
--      smarter_private.midway_referral_settle_friend(uuid) to protect the
--      promo wallet from coordinated VoIP/bot rings.
--   5. Enhances smarter_private.notify_owner_on_referral_milestone(uuid, uuid)
--      to include live active-play count in the 4-referral owner alert.
--   6. Enhances public.fn_club_referral_owner_overview(uuid) to return
--      pending_request_count and eligible_four_plus_candidates (players who
--      reached 4+ verified referrals even before clicking Request, with
--      verified/total/active-play counts).
--
-- LOCKS: none on any existing table. MONEY: none moved.
-- ROLLBACK: drop phone_line_type_cache and social_message_already_sent, and
-- restore the four prior function bodies.
--
-- @replaces-md5: smarter_private.on_auth_sign_in()=ffcf0959efa92d27e0f7059ebcef7ee8
-- @replaces-md5: smarter_private.midway_referral_settle_friend(uuid)=cead82cc696366387405fedca1111b6a
-- @replaces-md5: smarter_private.notify_owner_on_referral_milestone(uuid,uuid)=f14a84509e86377451fc72fdab7da78e
-- @replaces-md5: public.fn_club_referral_owner_overview(uuid)=3f03489a1e92df20840ab0048fd2bce6
-- @probe-exempt: smarter_private.on_auth_sign_in Trigger function (RETURNS trigger) cannot be invoked directly outside a trigger; verified by DO $verify$ and live-proof.
-- @live-proof: to_regclass('public.phone_line_type_cache') IS NOT NULL AND to_regprocedure('smarter_private.social_message_already_sent(uuid,uuid,text)') IS NOT NULL
-- @live-proof: position('REFERRAL_VELOCITY_SOFT_CAP_20261224' in pg_get_functiondef('smarter_private.midway_referral_settle_friend(uuid)'::regprocedure)) > 0 AND position('eligible_four_plus_candidates' in pg_get_functiondef('public.fn_club_referral_owner_overview(uuid)'::regprocedure)) > 0
-- @live-proof: position('arena_phone_reminder' in pg_get_functiondef('smarter_private.on_auth_sign_in()'::regprocedure)) = 0

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $pin$
DECLARE r record;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('smarter_private.on_auth_sign_in()', 'ffcf0959efa92d27e0f7059ebcef7ee8'),
    ('smarter_private.midway_referral_settle_friend(uuid)', 'cead82cc696366387405fedca1111b6a'),
    ('smarter_private.notify_owner_on_referral_milestone(uuid,uuid)', 'f14a84509e86377451fc72fdab7da78e'),
    ('public.fn_club_referral_owner_overview(uuid)', '3f03489a1e92df20840ab0048fd2bce6')
  ) AS reviewed(signature, pin) LOOP
    IF md5(pg_get_functiondef(r.signature::regprocedure)) IS DISTINCT FROM r.pin THEN
      RAISE EXCEPTION 'funnel-hardening-20261224: pre-image drift on %: got %',
        r.signature, md5(pg_get_functiondef(r.signature::regprocedure));
    END IF;
  END LOOP;
END $pin$;

-- 1. Durable Twilio Lookup v2 line-type cache (service_role only, zero PII).
CREATE TABLE IF NOT EXISTS public.phone_line_type_cache (
  phone_hash   text PRIMARY KEY,
  line_type    text NOT NULL,
  carrier_name text,
  is_voip      boolean NOT NULL DEFAULT false,
  checked_at   timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.phone_line_type_cache ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.phone_line_type_cache FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE ON TABLE public.phone_line_type_cache TO service_role;

-- 2. Reusable cross-producer duplicate-body DM guard helper.
CREATE OR REPLACE FUNCTION smarter_private.social_message_already_sent(
  p_conversation_id uuid,
  p_sender_id uuid,
  p_body text
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $function$
  SELECT CASE
    WHEN p_conversation_id IS NULL OR p_sender_id IS NULL OR NULLIF(btrim(COALESCE(p_body, '')), '') IS NULL
      THEN false
    ELSE EXISTS (
      SELECT 1
        FROM public.social_messages m
       WHERE m.conversation_id = p_conversation_id
         AND m.sender_id = p_sender_id
         AND NOT COALESCE(m.is_deleted, false)
         AND btrim(COALESCE(m.content, '')) = btrim(p_body)
    )
  END;
$function$;

REVOKE ALL ON FUNCTION smarter_private.social_message_already_sent(uuid, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION smarter_private.social_message_already_sent(uuid, uuid, text) TO service_role;

-- 3. Surgical patches to the four existing functions, preserving exact ACLs.
DO $patch_fns$
DECLARE
  v_def text;
  v_acl aclitem[];
  v_old text;
  v_new text;
BEGIN
  -- 3a. smarter_private.on_auth_sign_in()
  v_def := pg_get_functiondef('smarter_private.on_auth_sign_in()'::regprocedure);
  SELECT p.proacl INTO v_acl FROM pg_proc p WHERE p.oid = 'smarter_private.on_auth_sign_in()'::regprocedure;
  v_old := $old$    IF v_login=2 THEN
      PERFORM smarter_private.send_kings_phone_offer(NEW.id,v_login);
    ELSIF v_login=3 THEN
      PERFORM smarter_private.enqueue_arena_message(NEW.id,'arena_phone_reminder',now());
    END IF;$old$;
  v_new := $new$    IF v_login=2 THEN
      PERFORM smarter_private.send_kings_phone_offer(NEW.id,v_login);
    END IF;$new$;
  IF strpos(v_def, v_old) = 0 THEN
    RAISE EXCEPTION 'funnel-hardening-20261224: anchor not found in on_auth_sign_in';
  END IF;
  EXECUTE replace(v_def, v_old, v_new);
  IF NOT EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid = 'smarter_private.on_auth_sign_in()'::regprocedure AND p.proacl IS NOT DISTINCT FROM v_acl) THEN
    RAISE EXCEPTION 'funnel-hardening-20261224: ACL drifted on on_auth_sign_in';
  END IF;

  -- 3b. smarter_private.midway_referral_settle_friend(uuid)
  v_def := pg_get_functiondef('smarter_private.midway_referral_settle_friend(uuid)'::regprocedure);
  SELECT p.proacl INTO v_acl FROM pg_proc p WHERE p.oid = 'smarter_private.midway_referral_settle_friend(uuid)'::regprocedure;
  v_old := $old$  IF v_id IS NOT NULL THEN PERFORM smarter_private.midway_referral_try(v_id); END IF;$old$;
  v_new := $new$  IF v_id IS NOT NULL THEN
    -- REFERRAL_VELOCITY_SOFT_CAP_20261224: max 10 instant 10-chip referral payouts per inviter per 24h.
    IF (
      SELECT count(*)
        FROM smarter_private.midway_referral_receipts r
        JOIN public.club_invite_attributions a2 ON a2.id = v_id
       WHERE r.inviter_id = a2.inviter_id
         AND r.paid_at >= now() - interval '24 hours'
    ) >= 10 THEN
      RAISE WARNING 'midway_referral_settle_friend: 24h velocity soft-cap reached for attribution %', v_id;
    ELSE
      PERFORM smarter_private.midway_referral_try(v_id);
    END IF;
  END IF;$new$;
  IF strpos(v_def, v_old) = 0 THEN
    RAISE EXCEPTION 'funnel-hardening-20261224: anchor not found in midway_referral_settle_friend';
  END IF;
  EXECUTE replace(v_def, v_old, v_new);
  IF NOT EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid = 'smarter_private.midway_referral_settle_friend(uuid)'::regprocedure AND p.proacl IS NOT DISTINCT FROM v_acl) THEN
    RAISE EXCEPTION 'funnel-hardening-20261224: ACL drifted on midway_referral_settle_friend';
  END IF;

  -- 3c. smarter_private.notify_owner_on_referral_milestone(uuid, uuid)
  v_def := pg_get_functiondef('smarter_private.notify_owner_on_referral_milestone(uuid,uuid)'::regprocedure);
  SELECT p.proacl INTO v_acl FROM pg_proc p WHERE p.oid = 'smarter_private.notify_owner_on_referral_milestone(uuid,uuid)'::regprocedure;
  v_old := $old$      v_referrer_name || ' reached ' || v_verified_count::text
        || ' verified referrals in ' || COALESCE(v_club.name, 'your club')
        || ' (40% Agent milestone). Reach out or review in Agents.',$old$;
  v_new := $new$      v_referrer_name || ' reached ' || v_verified_count::text
        || ' verified referrals ('
        || (SELECT count(*)::text FROM public.club_members cmx
             WHERE cmx.club_id = p_club_id AND cmx.invited_by = p_referrer_id AND cmx.user_id <> p_referrer_id
               AND EXISTS (SELECT 1 FROM public.chip_transactions ctx WHERE ctx.club_id = p_club_id AND (ctx.from_user_id = cmx.user_id OR ctx.to_user_id = cmx.user_id)))
        || ' active) in ' || COALESCE(v_club.name, 'your club')
        || ' (40% Agent milestone). Reach out or review in Agents.',$new$;
  IF strpos(v_def, v_old) = 0 THEN
    RAISE EXCEPTION 'funnel-hardening-20261224: anchor not found in notify_owner_on_referral_milestone';
  END IF;
  EXECUTE replace(v_def, v_old, v_new);
  IF NOT EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid = 'smarter_private.notify_owner_on_referral_milestone(uuid,uuid)'::regprocedure AND p.proacl IS NOT DISTINCT FROM v_acl) THEN
    RAISE EXCEPTION 'funnel-hardening-20261224: ACL drifted on notify_owner_on_referral_milestone';
  END IF;

  -- 3d. public.fn_club_referral_owner_overview(uuid)
  v_def := pg_get_functiondef('public.fn_club_referral_owner_overview(uuid)'::regprocedure);
  SELECT p.proacl INTO v_acl FROM pg_proc p WHERE p.oid = 'public.fn_club_referral_owner_overview(uuid)'::regprocedure;
  v_old := $old$  RETURN jsonb_build_object(
    'success', true,
    'club_id', p_club_id,
    'club_treasury', v_club.chip_treasury,
    'upcoming_monday_liability', v_upcoming_total,
    'treasury_shortfall', GREATEST(0, round(v_upcoming_total - v_club.chip_treasury, 2)),
    'unverified_held_total', v_unverified_held,
    'total_paid_to_date', v_total_paid,
    'pending_requests', v_pending_requests,
    'upcoming_payouts', v_upcoming_payouts
  );$old$;
  v_new := $new$  RETURN jsonb_build_object(
    'success', true,
    'club_id', p_club_id,
    'club_treasury', v_club.chip_treasury,
    'upcoming_monday_liability', v_upcoming_total,
    'treasury_shortfall', GREATEST(0, round(v_upcoming_total - v_club.chip_treasury, 2)),
    'unverified_held_total', v_unverified_held,
    'total_paid_to_date', v_total_paid,
    'pending_request_count', jsonb_array_length(v_pending_requests),
    'pending_requests', v_pending_requests,
    'eligible_four_plus_candidates', COALESCE((
      SELECT jsonb_agg(
        jsonb_build_object(
          'user_id', c.referrer_id,
          'username', COALESCE(NULLIF(btrim(p.username), ''), 'Player'),
          'verified_referrals', c.verified_referrals,
          'total_referrals', c.total_referrals,
          'active_referrals_with_txs', c.active_referrals_with_txs,
          'has_pending_request', EXISTS (
            SELECT 1 FROM public.club_referral_agent_requests ar
             WHERE ar.club_id = p_club_id AND ar.user_id = c.referrer_id AND ar.status = 'pending'
          )
        )
        ORDER BY c.verified_referrals DESC, c.total_referrals DESC
      )
      FROM (
        SELECT
          cm.invited_by AS referrer_id,
          COUNT(*)::integer AS total_referrals,
          COUNT(*) FILTER (
            WHERE v.fully_verified IS TRUE
              AND NOT smarter_private.users_share_verified_phone(cm.invited_by, cm.user_id)
          )::integer AS verified_referrals,
          COUNT(*) FILTER (
            WHERE EXISTS (
              SELECT 1 FROM public.chip_transactions ct
               WHERE ct.club_id = p_club_id
                 AND (ct.from_user_id = cm.user_id OR ct.to_user_id = cm.user_id)
            )
          )::integer AS active_referrals_with_txs
        FROM public.club_members cm
        CROSS JOIN LATERAL smarter_private.user_email_and_phone_verified(cm.user_id) v
        WHERE cm.club_id = p_club_id
          AND cm.invited_by IS NOT NULL
          AND cm.invited_by <> cm.user_id
          AND cm.status IN ('active', 'approved', 'automatic')
          AND NOT EXISTS (
            SELECT 1 FROM public.agents a
             WHERE a.club_id = p_club_id AND a.user_id = cm.invited_by AND a.status = 'active'
          )
        GROUP BY cm.invited_by
        HAVING COUNT(*) FILTER (
          WHERE v.fully_verified IS TRUE
            AND NOT smarter_private.users_share_verified_phone(cm.invited_by, cm.user_id)
        ) >= 4
      ) c
      LEFT JOIN public.profiles p ON p.id = c.referrer_id
    ), '[]'::jsonb),
    'upcoming_payouts', v_upcoming_payouts
  );$new$;
  IF strpos(v_def, v_old) = 0 THEN
    RAISE EXCEPTION 'funnel-hardening-20261224: anchor not found in fn_club_referral_owner_overview';
  END IF;
  EXECUTE replace(v_def, v_old, v_new);
  IF NOT EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid = 'public.fn_club_referral_owner_overview(uuid)'::regprocedure AND p.proacl IS NOT DISTINCT FROM v_acl) THEN
    RAISE EXCEPTION 'funnel-hardening-20261224: ACL drifted on fn_club_referral_owner_overview';
  END IF;
END $patch_fns$;

-- @probe-for: smarter_private.social_message_already_sent
-- @probe-for: smarter_private.midway_referral_settle_friend
-- @probe-for: smarter_private.notify_owner_on_referral_milestone
-- @probe-for: public.fn_club_referral_owner_overview
DO $verify$
DECLARE
  v_overview jsonb;
BEGIN
  BEGIN
    IF smarter_private.social_message_already_sent(NULL, NULL, NULL) IS DISTINCT FROM false THEN
      RAISE EXCEPTION 'verify: social_message_already_sent(NULL) must return false';
    END IF;

    PERFORM smarter_private.midway_referral_settle_friend(NULL);

    IF smarter_private.notify_owner_on_referral_milestone(NULL, NULL) IS DISTINCT FROM false THEN
      RAISE EXCEPTION 'verify: notify_owner_on_referral_milestone(NULL, NULL) must return false';
    END IF;

    v_overview := public.fn_club_referral_owner_overview(NULL);
    IF COALESCE((v_overview ->> 'success')::boolean, true) IS NOT FALSE THEN
      RAISE EXCEPTION 'verify: fn_club_referral_owner_overview(NULL) unexpectedly succeeded';
    END IF;

    IF has_function_privilege('authenticated', 'smarter_private.social_message_already_sent(uuid,uuid,text)', 'EXECUTE') THEN
      RAISE EXCEPTION 'verify: social_message_already_sent must not be executable by authenticated';
    END IF;

    RAISE EXCEPTION 'probe-unwind';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM IS DISTINCT FROM 'probe-unwind' THEN
      RAISE;
    END IF;
  END;
END $verify$;

DO $postimage$
DECLARE r record;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('smarter_private.on_auth_sign_in()', 'b6c5dd86a5d7defe9703bb5cb37be181'),
    ('smarter_private.midway_referral_settle_friend(uuid)', '7e28bd0bb2de4d7621cbc1f91aeb3abc'),
    ('smarter_private.notify_owner_on_referral_milestone(uuid,uuid)', 'bb2c174d36273452d6ef5bdf14210ef2'),
    ('public.fn_club_referral_owner_overview(uuid)', '342d9ae3c875b7c06f6d7754c41db2ae')
  ) AS installed(signature, pin) LOOP
    IF md5(pg_get_functiondef(r.signature::regprocedure)) IS DISTINCT FROM r.pin THEN
      RAISE EXCEPTION 'funnel-hardening-20261224: post-image mismatch on %: got %',
        r.signature, md5(pg_get_functiondef(r.signature::regprocedure));
    END IF;
  END LOOP;
END $postimage$;

COMMIT;
