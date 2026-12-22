-- 20261222192437_promo_notices_say_it_in_plain_words.sql
--
-- WHAT THIS CHANGES, AND WHY:
--
-- Owner request, December 22, 2026: players find the promo chip rules
-- confusing. The rules page and wallet say it in plain words; these are the
-- in-app and push notices, written by three functions. WORDS ONLY: every
-- amount, target, milestone, lock, dedupe key, recipient and grant is
-- unchanged, and no notice already sent is rewritten.
--
-- The gift notice now also names the fees that unlock winnings (amount * 2,
-- the figure fn_ca_promo_notice_profit_unlocked already uses). Whole amounts
-- drop their ".00".
--
-- @replaces-md5: public.fn_ca_promo_emit_notice(uuid,text,numeric,numeric,numeric)=9b17def62f1979ca168ba41b522a1ff5
-- @replaces-md5: public.fn_ca_promo_notice_profit_unlocked(uuid,timestamp with time zone)=5fef75ca19067096f6aae19c9dd4b7b5
-- @replaces-md5: public.fn_ca_promo_send_expiry_reminders(integer)=f237d53cd87e7b61a753ad3ca97a523b
-- @live-proof: position('PROMO_PLAIN_WORDS_20261222' IN pg_get_functiondef('public.fn_ca_promo_emit_notice(uuid,text,numeric,numeric,numeric)'::regprocedure)) > 0 AND position('PROMO_PLAIN_WORDS_20261222' IN pg_get_functiondef('public.fn_ca_promo_notice_profit_unlocked(uuid,timestamp with time zone)'::regprocedure)) > 0 AND position('PROMO_PLAIN_WORDS_20261222' IN pg_get_functiondef('public.fn_ca_promo_send_expiry_reminders(integer)'::regprocedure)) > 0

BEGIN;
SET LOCAL lock_timeout = '3s';

DO $preimage$
BEGIN
  IF md5(pg_get_functiondef('public.fn_ca_promo_emit_notice(uuid,text,numeric,numeric,numeric)'::regprocedure)) IS DISTINCT FROM '9b17def62f1979ca168ba41b522a1ff5' THEN
    RAISE EXCEPTION 'promo-plain-words-20261222: pre-image drift on fn_ca_promo_emit_notice';
  END IF;
  IF md5(pg_get_functiondef('public.fn_ca_promo_notice_profit_unlocked(uuid,timestamp with time zone)'::regprocedure)) IS DISTINCT FROM '5fef75ca19067096f6aae19c9dd4b7b5' THEN
    RAISE EXCEPTION 'promo-plain-words-20261222: pre-image drift on fn_ca_promo_notice_profit_unlocked';
  END IF;
  IF md5(pg_get_functiondef('public.fn_ca_promo_send_expiry_reminders(integer)'::regprocedure)) IS DISTINCT FROM 'f237d53cd87e7b61a753ad3ca97a523b' THEN
    RAISE EXCEPTION 'promo-plain-words-20261222: pre-image drift on fn_ca_promo_send_expiry_reminders';
  END IF;
END $preimage$;

CREATE OR REPLACE FUNCTION public.fn_ca_promo_emit_notice(p_grant uuid, p_milestone text, p_principal numeric, p_progress numeric, p_target numeric)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE g public.ca_promo_play_through_grants%ROWTYPE;n uuid:=gen_random_uuid();title text;body text;
BEGIN
 -- PROMO_HARDENING_20261221 / PROMO_PLAIN_WORDS_20261222
 SELECT * INTO STRICT g FROM public.ca_promo_play_through_grants WHERE id=p_grant;
 -- Orphan grant history and AI Horse accounts preserve the accounting milestone
 -- without writing unread rows into public.notifications.
 IF NOT EXISTS(
   SELECT 1 FROM public.profiles p
    WHERE p.id=g.user_id
      AND COALESCE((to_jsonb(p)->>'is_horse')::boolean, false)=false
 ) THEN n:=NULL; END IF;
 IF p_milestone='received' THEN
  title:='Promo Chips Received';
  body:='You Got '||regexp_replace(trim(to_char(p_principal,'FM999999999999990.00')),'\.00$','')||' Free Chips. Pay '||regexp_replace(trim(to_char(g.amount*2,'FM999999999999990.00')),'\.00$','')||' In Fees To Cash Out Your Winnings, '||regexp_replace(trim(to_char(p_target,'FM999999999999990.00')),'\.00$','')||' To Cash Out The Chips.';
 ELSIF p_milestone='unlocked' THEN
  IF g.closed_at IS NULL OR g.close_reason<>'met' THEN RAISE EXCEPTION 'promo_unlock_notice_requires_completed_grant'; END IF;
  title:='Your Free Chips Are Unlocked';
  body:=regexp_replace(trim(to_char(p_principal,'FM999999999999990.00')),'\.00$','')||' Free Chips Are Now Unlocked.';
 ELSE
  IF p_milestone NOT IN('half','near') OR g.closed_at IS NOT NULL THEN RETURN false; END IF;
  -- Optional progress snapshots never wait across original money owners.
  -- A busy snapshot is observed by a later actual fee, without a repair task.
  IF NOT pg_try_advisory_xact_lock(hashtextextended('ca-promo-progress-notice:'||p_grant::text,0)) THEN RETURN false; END IF;
  -- A jump to ninety gets one useful push, and a later refund cannot create
  -- an out-of-order fifty-percent message after the near-completion receipt.
  IF p_milestone='half' AND EXISTS(SELECT 1 FROM public.ca_promo_notice_milestones WHERE grant_id=p_grant AND milestone='near') THEN RETURN false; END IF;
  title:=CASE p_milestone WHEN 'near' THEN 'Your Free Chips Are Almost Unlocked' ELSE 'Halfway To Unlocking Your Free Chips' END;
  body:='You Paid '||regexp_replace(trim(to_char(LEAST(p_progress,p_target),'FM999999999999990.00')),'\.00$','')||' Of '||regexp_replace(trim(to_char(p_target,'FM999999999999990.00')),'\.00$','')||' In Fees. Pay '||regexp_replace(trim(to_char(GREATEST(p_target-p_progress,0),'FM999999999999990.00')),'\.00$','')||' More To Cash Out Your Free Chips.';
 END IF;
 INSERT INTO public.ca_promo_notice_milestones(grant_id,milestone,notification_id,principal_amount,fee_progress,fee_target)
 VALUES(g.id,p_milestone,n,p_principal,p_progress,p_target) ON CONFLICT(grant_id,milestone) DO NOTHING;
 IF NOT FOUND OR n IS NULL THEN RETURN false; END IF;
 INSERT INTO public.notifications(id,user_id,type,title,message,link,action_url,data)
 VALUES(n,g.user_id,'promo_play_through',title,body,'/hub/club-arena/wallet?club='||g.club_id::text,'/hub/club-arena/wallet?club='||g.club_id::text,
  jsonb_build_object('club_id',g.club_id,'grant_id',g.id,'milestone',p_milestone,'principal',p_principal,
   'fee_progress',p_progress,'fee_target',p_target));
 RETURN true;
END $function$;

REVOKE ALL ON FUNCTION public.fn_ca_promo_emit_notice(uuid,text,numeric,numeric,numeric)
  FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.fn_ca_promo_notice_profit_unlocked(
  p_grant       uuid,
  p_unlocked_at timestamp with time zone
)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  -- PROMO_P2_20261221 / PROMO_PLAIN_WORDS_20261222
  g            public.ca_promo_play_through_grants%ROWTYPE;
  actual_at    timestamptz;
  n            uuid := gen_random_uuid();
  profit       numeric;
  holder_clubs jsonb;
  notice_club  uuid;
  target       numeric;
BEGIN
  IF p_grant IS NULL OR p_unlocked_at IS NULL OR NOT isfinite(p_unlocked_at) THEN
    RAISE EXCEPTION 'original_profit_earned_transition_required' USING ERRCODE = '22023';
  END IF;
  EXECUTE 'SELECT unlocked_at FROM public.ca_promo_profit_gates WHERE grant_id=$1'
    INTO actual_at USING p_grant;
  IF actual_at IS DISTINCT FROM p_unlocked_at THEN
    RAISE EXCEPTION 'original_profit_earned_transition_required' USING ERRCODE = '23514';
  END IF;
  SELECT * INTO STRICT g FROM public.ca_promo_play_through_grants WHERE id = p_grant;
  EXECUTE 'SELECT COALESCE(sum(amount),0),COALESCE(jsonb_agg(DISTINCT club_id),''[]''::jsonb),
 COALESCE(min(club_id::text) FILTER(WHERE kind IN(''player_wallet'',''agent_wallet'')),min(club_id::text))::uuid
 FROM public.ca_promo_profit_custody WHERE grant_id=$1 AND user_id=$2 AND amount>0'
    INTO profit, holder_clubs, notice_club USING p_grant, g.user_id;
  notice_club := COALESCE(notice_club, g.club_id);
  target := g.amount * 2;
  -- Skip inserting unread notifications for AI Horse accounts while still
  -- recording the authoritative profit_unlocked milestone row.
  IF NOT EXISTS (
    SELECT 1 FROM public.profiles p
     WHERE p.id = g.user_id
       AND COALESCE((to_jsonb(p)->>'is_horse')::boolean, false) = false
  ) THEN
    n := NULL;
  END IF;
  -- This is not released original principal and never enters its digest total.
  INSERT INTO public.ca_promo_notice_milestones (
    grant_id, milestone, notification_id, principal_amount, fee_progress, fee_target
  ) VALUES (
    g.id, 'profit_unlocked', n, 0, target, target
  ) ON CONFLICT (grant_id, milestone) DO NOTHING;
  IF NOT FOUND OR n IS NULL THEN
    RETURN false;
  END IF;
  INSERT INTO public.notifications (id, user_id, type, title, message, link, action_url, data)
  VALUES (
    n, g.user_id, 'promo_play_through', 'Your Promo Winnings Are Unlocked',
    'You Paid '||regexp_replace(trim(to_char(target,'FM999999999999990.00')),'\.00$','')||' In Fees, So What You Won With Your Promo Chips Is Unlocked. Chips Held For Review Stay Locked.',
    '/hub/club-arena/wallet?club=' || notice_club::text,
    '/hub/club-arena/wallet?club=' || notice_club::text,
    jsonb_build_object(
      'club_id', notice_club,
      'source_club_id', g.club_id,
      'holder_club_ids', holder_clubs,
      'grant_id', g.id,
      'milestone', 'profit_unlocked',
      'profit_amount', profit,
      'fee_target', target,
      'earned_at', p_unlocked_at
    )
  );
  RETURN true;
END $function$;

REVOKE ALL ON FUNCTION public.fn_ca_promo_notice_profit_unlocked(uuid,timestamp with time zone)
  FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.fn_ca_promo_send_expiry_reminders(p_limit integer DEFAULT 100)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  -- PROMO_HARDENING_20261221 / PROMO_PLAIN_WORDS_20261222
  v_now         timestamptz := clock_timestamp();
  v_sent        integer := 0;
  v_limit       integer := LEAST(GREATEST(COALESCE(p_limit, 100), 1), 100);
  v_notif_id    uuid;
  v_title       text;
  v_body        text;
  r             record;
BEGIN
  FOR r IN
    SELECT g.id AS grant_id,
           g.club_id,
           g.user_id,
           g.remaining,
           g.fee_target,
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

    IF FOUND THEN
      IF r.window_kind = '24h' THEN
        v_title := 'Promo Chips Expiring Within 24 Hours';
        v_body := regexp_replace(trim(to_char(r.remaining, 'FM999999999999990.00')), '\.00$', '')
          || ' Free Chips Expire Within 24 Hours. Finish Paying The Fees To Keep Them.';
      ELSE
        v_title := 'Promo Chips Expiring Within 7 Days';
        v_body := regexp_replace(trim(to_char(r.remaining, 'FM999999999999990.00')), '\.00$', '')
          || ' Free Chips Expire Within 7 Days. Finish Paying The Fees To Keep Them.';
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
          'principal', r.remaining,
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

-- @probe-for: public.fn_ca_promo_emit_notice
DO $probe$
BEGIN
  BEGIN
    PERFORM public.fn_ca_promo_emit_notice(gen_random_uuid(), 'received', 10, 0, 40);
  EXCEPTION WHEN no_data_found THEN
    NULL;
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_ca_promo_send_expiry_reminders
DO $probe$
DECLARE v_sent integer;
BEGIN
  v_sent := public.fn_ca_promo_send_expiry_reminders(1);
  IF v_sent IS NULL OR v_sent < 0 THEN
    RAISE EXCEPTION 'fn_ca_promo_send_expiry_reminders probe unexpected: %', v_sent;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_ca_promo_notice_profit_unlocked
DO $probe$
BEGIN
  BEGIN
    PERFORM public.fn_ca_promo_notice_profit_unlocked(NULL::uuid, NULL::timestamptz);
  EXCEPTION WHEN invalid_parameter_value THEN
    NULL;
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

DO $postimage$
DECLARE r record;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('public.fn_ca_promo_emit_notice(uuid,text,numeric,numeric,numeric)', 'a8c2eefb66cc60c17ac4542845f76ec4'),
    ('public.fn_ca_promo_notice_profit_unlocked(uuid,timestamp with time zone)', 'dc331811c96e80f9d7de0863b8e9f112'),
    ('public.fn_ca_promo_send_expiry_reminders(integer)', 'ed1b344d95380dec96d1a56ae8180f64')
  ) AS t(sig, expected) LOOP
    IF md5(pg_get_functiondef(r.sig::regprocedure)) IS DISTINCT FROM r.expected THEN
      RAISE EXCEPTION 'promo-plain-words-20261222: post-image drift on %', r.sig;
    END IF;
  END LOOP;
END $postimage$;

COMMIT;
