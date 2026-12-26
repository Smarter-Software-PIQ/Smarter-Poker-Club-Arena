-- 20261225171714_promo_expiry_48h_push_notification.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- WHAT THIS CHANGES, AND WHY:
--
-- Owner request, December 25, 2026: the 48-hour promo expiry warning must also
-- go out as a push notification. Previously fn_ca_promo_send_expiry_reminders
-- only sent 7-day and 24-hour reminders (recorded in ca_promo_expiry_reminders),
-- leaving the 48-hour window shown by PromoExpiryBanner without a push
-- notification.
--
-- This strictly non-engine migration adds promo_notice_expiry_48h (idempotent
-- one-row-per-grant receipt table with RLS) and extends
-- fn_ca_promo_send_expiry_reminders to also emit a 48-hour warning into
-- public.notifications (type = 'promo_play_through'), which
-- trg_mirror_notification_to_push_outbox automatically mirrors into
-- public.push_outbox for Web Push / mobile push delivery. Existing 7d and 24h
-- reminders and Plinko single-notice consolidation are preserved unchanged.
--
-- @replaces-md5: public.fn_ca_promo_send_expiry_reminders(integer)=066e193debe80c127323ecbe3d0d883f
-- @live-proof: to_regclass('public.promo_notice_expiry_48h') IS NOT NULL AND position('PROMO_EXPIRY_48H_PUSH_20261225' IN pg_get_functiondef('public.fn_ca_promo_send_expiry_reminders(integer)'::regprocedure)) > 0

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $preimage$
BEGIN
  IF md5(pg_get_functiondef('public.fn_ca_promo_send_expiry_reminders(integer)'::regprocedure)) IS DISTINCT FROM '066e193debe80c127323ecbe3d0d883f' THEN
    RAISE EXCEPTION 'promo-expiry-48h-push-20261225: pre-image drift on fn_ca_promo_send_expiry_reminders';
  END IF;
END $preimage$;

CREATE TABLE IF NOT EXISTS public.promo_notice_expiry_48h (
  grant_id uuid PRIMARY KEY,
  notification_id uuid UNIQUE,
  sent_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

ALTER TABLE public.promo_notice_expiry_48h ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.promo_notice_expiry_48h FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE public.promo_notice_expiry_48h TO service_role;

COMMENT ON TABLE public.promo_notice_expiry_48h IS
  'One row per grant for the 48-hour promo expiry push notification, ensuring idempotent delivery.';

CREATE OR REPLACE FUNCTION public.fn_ca_promo_send_expiry_reminders(p_limit integer DEFAULT 100)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  -- PROMO_EXPIRY_48H_PUSH_20261225
  -- PLINKO_ONE_NOTICE_20261223
  -- PROMO_HARDENING_20261221 / PROMO_PLAIN_WORDS_20261222
  v_now         timestamptz := clock_timestamp();
  v_sent        integer := 0;
  v_limit       integer := LEAST(GREATEST(COALESCE(p_limit, 100), 1), 100);
  v_notif_id    uuid;
  v_title       text;
  v_body        text;
  v_plinko      uuid;
  v_amount      numeric;
  v_claimed     integer;
  r             record;
BEGIN
  -- 1. Existing 7-day and 24-hour promo expiry push notifications.
  FOR r IN
    SELECT g.id AS grant_id,
           g.club_id,
           g.user_id,
           g.remaining,
           g.fee_target,
           g.source_ledger_id,
           g.expires_at,
           CASE
             WHEN g.expires_at <= v_now + interval '24 hours' THEN '24h'
             ELSE '7d'
           END AS window_kind
      FROM public.ca_promo_play_through_grants g
      JOIN public.profiles p ON p.id = g.user_id
     WHERE g.closed_at IS NULL
       AND g.remaining > 0
       AND g.expires_at > v_now
       AND g.expires_at <= v_now + interval '7 days'
       AND COALESCE((to_jsonb(p)->>'is_horse')::boolean, false) = false
       AND NOT EXISTS (
         SELECT 1
           FROM public.ca_promo_expiry_reminders rem
          WHERE rem.grant_id = g.id
            AND rem.window_kind = CASE
              WHEN g.expires_at <= v_now + interval '24 hours' THEN '24h'
              ELSE '7d'
            END
       )
     ORDER BY g.expires_at ASC, g.id ASC
     LIMIT v_limit
  LOOP
    v_notif_id := gen_random_uuid();
    INSERT INTO public.ca_promo_expiry_reminders (grant_id, window_kind, notification_id)
    VALUES (r.grant_id, r.window_kind, v_notif_id)
    ON CONFLICT (grant_id, window_kind) DO NOTHING;
    GET DIAGNOSTICS v_claimed = ROW_COUNT;

    IF v_claimed > 0 THEN
      v_amount := r.remaining;
      v_plinko := public.fn_ca_promo_plinko_award(r.source_ledger_id);
      IF v_plinko IS NOT NULL THEN
        -- The other balls of the same game share this one reminder.
        SELECT v_amount + COALESCE(sum(b.remaining), 0) INTO v_amount
          FROM public.fn_ca_promo_plinko_grants(v_plinko) b
         WHERE b.id <> r.grant_id AND b.closed_at IS NULL AND b.remaining > 0;
        INSERT INTO public.ca_promo_expiry_reminders (grant_id, window_kind, notification_id)
        SELECT b.id, r.window_kind, NULL
          FROM public.fn_ca_promo_plinko_grants(v_plinko) b
         WHERE b.id <> r.grant_id AND b.closed_at IS NULL AND b.remaining > 0
        ON CONFLICT (grant_id, window_kind) DO NOTHING;
      END IF;
      IF r.window_kind = '24h' THEN
        v_title := 'Promo Chips Expiring Within 24 Hours';
        v_body := regexp_replace(trim(to_char(v_amount, 'FM999999999999990.00')), '\.00$', '')
          || CASE WHEN v_plinko IS NULL THEN ' Free Chips Expire Within ' ELSE ' Free Chips From Plinko Start To Expire Within ' END
          || '24 Hours. Finish Paying The Fees To Keep Them.';
      ELSE
        v_title := 'Promo Chips Expiring Within 7 Days';
        v_body := regexp_replace(trim(to_char(v_amount, 'FM999999999999990.00')), '\.00$', '')
          || CASE WHEN v_plinko IS NULL THEN ' Free Chips Expire Within ' ELSE ' Free Chips From Plinko Start To Expire Within ' END
          || '7 Days. Finish Paying The Fees To Keep Them.';
      END IF;

      INSERT INTO public.notifications (id, user_id, type, title, message, link, action_url, data)
      VALUES (
        v_notif_id,
        r.user_id,
        'promo_play_through',
        v_title,
        v_body,
        '/hub/club-arena/wallet?club=' || r.club_id::text,
        '/hub/club-arena/wallet?club=' || r.club_id::text,
        jsonb_build_object(
          'club_id', r.club_id,
          'grant_id', r.grant_id,
          'milestone', 'expiry_' || r.window_kind,
          'principal', v_amount,
          'fee_target', r.fee_target,
          'expires_at', r.expires_at
        )
      );
      v_sent := v_sent + 1;
    END IF;
  END LOOP;

  -- 2. 48-hour promo expiry push notification (mirrors the 48h in-app warning banner).
  FOR r IN
    SELECT g.id AS grant_id,
           g.club_id,
           g.user_id,
           g.remaining,
           g.fee_target,
           g.source_ledger_id,
           g.expires_at
      FROM public.ca_promo_play_through_grants g
      JOIN public.profiles p ON p.id = g.user_id
     WHERE g.closed_at IS NULL
       AND g.remaining > 0
       AND g.expires_at > v_now + interval '24 hours'
       AND g.expires_at <= v_now + interval '48 hours'
       AND COALESCE((to_jsonb(p)->>'is_horse')::boolean, false) = false
       AND NOT EXISTS (
         SELECT 1
           FROM public.promo_notice_expiry_48h rem
          WHERE rem.grant_id = g.id
       )
     ORDER BY g.expires_at ASC, g.id ASC
     LIMIT v_limit
  LOOP
    v_notif_id := gen_random_uuid();
    INSERT INTO public.promo_notice_expiry_48h (grant_id, notification_id)
    VALUES (r.grant_id, v_notif_id)
    ON CONFLICT (grant_id) DO NOTHING;
    GET DIAGNOSTICS v_claimed = ROW_COUNT;

    IF v_claimed > 0 THEN
      v_amount := r.remaining;
      v_plinko := public.fn_ca_promo_plinko_award(r.source_ledger_id);
      IF v_plinko IS NOT NULL THEN
        SELECT v_amount + COALESCE(sum(b.remaining), 0) INTO v_amount
          FROM public.fn_ca_promo_plinko_grants(v_plinko) b
         WHERE b.id <> r.grant_id AND b.closed_at IS NULL AND b.remaining > 0;
        INSERT INTO public.promo_notice_expiry_48h (grant_id, notification_id)
        SELECT b.id, NULL
          FROM public.fn_ca_promo_plinko_grants(v_plinko) b
         WHERE b.id <> r.grant_id AND b.closed_at IS NULL AND b.remaining > 0
        ON CONFLICT (grant_id) DO NOTHING;
      END IF;

      v_title := 'Promo Chips Expiring Within 48 Hours';
      v_body := regexp_replace(trim(to_char(v_amount, 'FM999999999999990.00')), '\.00$', '')
        || CASE WHEN v_plinko IS NULL THEN ' Free Chips Expire Within ' ELSE ' Free Chips From Plinko Start To Expire Within ' END
        || '48 Hours. Finish Paying The Fees To Keep Them.';

      INSERT INTO public.notifications (id, user_id, type, title, message, link, action_url, data)
      VALUES (
        v_notif_id,
        r.user_id,
        'promo_play_through',
        v_title,
        v_body,
        '/hub/club-arena/wallet?club=' || r.club_id::text,
        '/hub/club-arena/wallet?club=' || r.club_id::text,
        jsonb_build_object(
          'club_id', r.club_id,
          'grant_id', r.grant_id,
          'milestone', 'expiry_48h',
          'principal', v_amount,
          'fee_target', r.fee_target,
          'expires_at', r.expires_at
        )
      );
      v_sent := v_sent + 1;
    END IF;
  END LOOP;

  RETURN v_sent;
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_ca_promo_send_expiry_reminders(integer)
  FROM PUBLIC, anon, authenticated, service_role;

-- @probe-for: public.fn_ca_promo_send_expiry_reminders
DO $probe$
BEGIN
  IF public.fn_ca_promo_send_expiry_reminders(1) < 0 THEN
    RAISE EXCEPTION 'expiry reminders returned a negative count';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

DO $postimage$
BEGIN
  IF md5(pg_get_functiondef('public.fn_ca_promo_send_expiry_reminders(integer)'::regprocedure)) IS DISTINCT FROM '979be777e710b2b5a7774603c1f204c8' THEN
    RAISE EXCEPTION 'promo-expiry-48h-push-20261225: post-image drift on fn_ca_promo_send_expiry_reminders';
  END IF;
END $postimage$;

COMMIT;
