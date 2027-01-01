-- Production's own table and functions, installed by World Hub 20261225164518 and
-- 20261225164550 and 20261226071745 (read December 26, 2026). The law checks each function's md5.
CREATE TABLE public.low_chip_notices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL,
  club_id uuid,
  stage text NOT NULL CHECK (stage ~ '^[a-z][a-z0-9_]{1,39}$'),
  bust_key uuid NOT NULL,
  code text NOT NULL DEFAULT left(replace(gen_random_uuid()::text, '-', ''), 12) UNIQUE,
  channels jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  message_key text CHECK (length(message_key) BETWEEN 1 AND 200),
  opened jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(opened) = 'object'),
  UNIQUE (user_id, stage, bust_key)
);

CREATE FUNCTION public.fn_promo_texts_used_up(p_user uuid, p_except uuid DEFAULT NULL)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $fn$
  SELECT count(*) >= 2 FROM public.low_chip_notices x
   WHERE x.user_id = p_user AND x.id IS DISTINCT FROM p_except AND x.created_at > now() - interval '30 days'
     AND (x.channels ->> 'sms' IN ('sent', 'claimed')
       OR (x.channels = '{}'::jsonb AND x.created_at > now() - interval '10 minutes'))
$fn$;

CREATE OR REPLACE FUNCTION public.fn_promo_told_today(p_user uuid, p_except uuid DEFAULT NULL)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $function$
  SELECT EXISTS (SELECT 1 FROM public.low_chip_notices x
                  WHERE x.user_id = p_user AND x.created_at > now() - interval '24 hours'
                    AND x.id IS DISTINCT FROM p_except
                    -- NEWS_TAKES_NO_DAY_20261226: chips arrived, or something of his is about to end.
                    AND x.stage NOT IN ('welcome_back_chips', 'ad_offer_paid', 'ad_offer_verify', 'ad_offer_expiring', 'ticket_ready')
                    AND (x.channels = '{}'::jsonb OR EXISTS (SELECT 1 FROM jsonb_each_text(x.channels) c WHERE c.value NOT LIKE 'failed%' AND c.value NOT LIKE 'not sent%')))
$function$;

CREATE OR REPLACE FUNCTION public.fn_promo_message_claim(p_user uuid, p_stage text, p_key text, p_channel text, p_limited boolean DEFAULT true, p_club uuid DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  v_same public.low_chip_notices;
  v_id uuid;
BEGIN
  IF p_user IS NULL OR p_key IS NULL OR p_channel IS NULL OR p_channel NOT IN ('email', 'sms', 'push')
     OR p_stage IN ('out', 'low', 'promo', 'first_play') THEN
    RAISE EXCEPTION 'a promotional message needs a player, a key, a channel and its own stage' USING ERRCODE = '22023';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('low_chips:' || p_user::text, 0));
  SELECT * INTO v_same FROM public.low_chip_notices x
   WHERE x.user_id = p_user AND x.stage = p_stage AND x.message_key = p_key AND x.created_at > now() - interval '24 hours'
   ORDER BY x.created_at DESC LIMIT 1;
  IF v_same.channels ->> p_channel = 'sent' THEN RETURN jsonb_build_object('ok', false, 'reason', 'already_sent'); END IF;
  -- Another run is sending it, or died sending it: one missed beats two sent.
  IF v_same.channels ->> p_channel = 'claimed' THEN RETURN jsonb_build_object('ok', false, 'reason', 'in_progress'); END IF;
  IF p_limited AND public.fn_promo_told_today(p_user, v_same.id) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'told_today');
  END IF;
  -- TWO_TEXTS_A_MONTH_20261226: every sender's, an announcement's too.
  IF p_channel = 'sms' AND public.fn_promo_texts_used_up(p_user, v_same.id) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'text_cap');
  END IF;
  IF v_same.id IS NOT NULL THEN
    UPDATE public.low_chip_notices SET channels = channels || jsonb_build_object(p_channel, 'claimed') WHERE id = v_same.id RETURNING id INTO v_id;
  ELSE
    INSERT INTO public.low_chip_notices (user_id, club_id, stage, bust_key, message_key, channels)
    VALUES (p_user, p_club, p_stage, gen_random_uuid(), p_key, jsonb_build_object(p_channel, 'claimed')) RETURNING id INTO v_id;
  END IF;
  RETURN jsonb_build_object('ok', true, 'id', v_id);
END
$function$;

CREATE OR REPLACE FUNCTION public.fn_promo_message_finish(p_id uuid, p_channel text, p_result text)
 RETURNS void
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
  UPDATE public.low_chip_notices SET channels = channels || jsonb_build_object(p_channel, left(p_result, 200)), finished_at = now()
   WHERE id = p_id AND message_key IS NOT NULL AND channels ->> p_channel = 'claimed'
$function$;
