-- 20261227072442_a_free_month_that_ends_shows_the_one_dollar_card_once.sql
--
-- THE LAST FREE MONTHS END, AND THE $1 CARD IS SHOWN ONCE WHEN THEY DO (owner, 2026-12-26: "Build the pop-up").
--
-- 20261223151240 shows the VIP card when a free WEEK ends. The members still on a free MONTH from before it were
-- left out: they have held VIP, so they have no week, and fn_vip_week_offer_due answered no_week. Their month ended
-- and nothing said so. The last of those months ends on January 23, 2027.
--
-- public.fn_vip_free_month_end(player) answers when the player's free month ended, or NULL. It is NULL while the
-- month runs, for a month that ended before December 24, 2026 (the day the $1 card was launched), and for anybody
-- with a paid record of any kind: a subscription row, a paid VIP invoice or award, VIP bought with Diamonds, a
-- redeemed gift, or Lifetime. The paid records are the ones public.vip_running_term_is_complimentary reads; that
-- function answers for a term still running and cannot answer for one that is over.
--
-- public.fn_vip_week_offer_due then answers 'month_ended' on the first visit after it, once, by the same rules as
-- 'ended': not over a pass, an open or unsettled card, a seat or a Lightning pool, and none of those uses it up.
-- There is no reminder. fn_vip_week_offer_show is unchanged: it records the showing before it is answered.
--
-- INSTALL AFTER the World Hub route that knows 'month_ended' is live. The older route records whatever is due, and
-- the older screens do not know this one, so the member's one showing would be spent on nothing.
--
-- LOCKS: vip_week_offers for the CHECK, a table of a few rows that only this offer writes. No profile, seat, chip or
-- Diamond is written. No message is sent. HORSES: every Horse holds Lifetime VIP, so none is due.
-- ROLLBACK: a migration restoring the 20261223151240 body. Rows already written stay; keep the wider CHECK.
--
-- @replaces-md5: public.fn_vip_week_offer_due(uuid,timestamp with time zone)=744c5b676c57da60f1678354cf77a577
-- @live-proof: NOT has_function_privilege('authenticated', 'public.fn_vip_free_month_end(uuid,timestamptz)', 'EXECUTE') AND NOT has_function_privilege('anon', 'public.fn_vip_week_offer_due(uuid,timestamptz)', 'EXECUTE') AND has_function_privilege('service_role', 'public.fn_vip_week_offer_due(uuid,timestamptz)', 'EXECUTE') AND position('month_ended' in pg_get_functiondef('public.fn_vip_week_offer_due(uuid,timestamptz)'::regprocedure)) > 0

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

ALTER TABLE public.vip_week_offers DROP CONSTRAINT vip_week_offers_moment_check;
ALTER TABLE public.vip_week_offers ADD CONSTRAINT vip_week_offers_moment_check
  CHECK (moment IN ('day_5', 'day_6', 'day_7', 'ended', 'day_14', 'month_ended')) NOT VALID;
ALTER TABLE public.vip_week_offers VALIDATE CONSTRAINT vip_week_offers_moment_check;
COMMENT ON TABLE public.vip_week_offers IS
  'Each time a player was shown the VIP card at the end of their free week, or of the free month before it (month_ended): one row a showing, never updated. price is what the offer said: intro ($1 first month), verify ($20, $1 after a contact is verified) or regular ($20).';

CREATE FUNCTION public.fn_vip_free_month_end(p_user_id uuid, p_at timestamptz DEFAULT now())
 RETURNS timestamptz
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
  SELECT p.vip_expires_at
    FROM public.profiles p
   WHERE p.id = p_user_id
     AND p.vip_expires_at <= p_at
     AND p.vip_expires_at >= timestamptz '2026-12-24 00:00:00 America/Chicago'
     AND (p.vip_tier IS NULL OR p.vip_tier = 'monthly')
     AND p.vip_gift_id IS NULL AND p.lifetime_vip_since IS NULL AND p.vip_lifetime_card_purchase_id IS NULL
     AND NOT EXISTS (SELECT 1 FROM public.vip_subscriptions s WHERE s.user_id = p.id)
     AND NOT EXISTS (SELECT 1 FROM public.vip_signup_promo_awards a WHERE a.user_id = p.id)
     AND NOT EXISTS (SELECT 1 FROM public.vip_paid_invoice_terms t WHERE t.user_id = p.id)
     AND NOT EXISTS (SELECT 1 FROM public.vip_lifetime_purchases l
                      WHERE l.user_id = p.id AND l.entitlement_acquired_at IS NOT NULL)
     AND NOT EXISTS (SELECT 1 FROM public.vip_gifts g WHERE g.recipient_id = p.id AND g.redeemed_at IS NOT NULL)
     AND NOT EXISTS (SELECT 1 FROM public.vip_diamond_purchase_requests r WHERE r.user_id = p.id)
     AND NOT EXISTS (SELECT 1 FROM public.diamond_transactions d
                      WHERE d.user_id = p.id AND (d.transaction_type = 'vip_membership' OR d.type = 'vip_membership'))
$function$;
COMMENT ON FUNCTION public.fn_vip_free_month_end(uuid, timestamptz) IS
  'When this player''s free VIP month ended, or NULL: it is still running, it ended before December 24, 2026, or they have a paid VIP record of any kind. Reads only.';

CREATE OR REPLACE FUNCTION public.fn_vip_week_offer_due(p_user_id uuid, p_at timestamptz DEFAULT now())
 RETURNS TABLE(moment text, reason text, starts_at timestamptz, ends_at timestamptz)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  e       record;
  v_week  record;
  v_next  text;
  v_month timestamptz := public.fn_vip_free_month_end(p_user_id, p_at);
  v_today date := (p_at AT TIME ZONE 'America/Chicago')::date;
BEGIN
  -- The switch is the free week's. A free month was given before it and ends whatever it says.
  IF v_month IS NULL AND NOT EXISTS (SELECT 1 FROM public.vip_trial_program g WHERE g.opened_at <= p_at) THEN
    RETURN QUERY SELECT NULL::text, 'week_off'::text, NULL::timestamptz, NULL::timestamptz;
    RETURN;
  END IF;
  SELECT * INTO e FROM public.fn_vip_entitlement(p_user_id, p_at);
  IF NOT FOUND OR e.state NOT IN ('trial', 'none') THEN
    RETURN QUERY SELECT NULL::text, COALESCE('has_' || e.state, 'no_player'), NULL::timestamptz, NULL::timestamptz;
    RETURN;
  END IF;

  IF e.state = 'trial' THEN
    SELECT e.starts_at AS s, e.ends_at AS f INTO v_week;
  ELSIF v_month IS NOT NULL THEN
    SELECT NULL::timestamptz AS s, v_month AS f INTO v_week;
  ELSE
    SELECT w.started_at AS s, w.ends_at AS f INTO v_week
      FROM public.fn_vip_trial_window(p_user_id) w WHERE w.ends_at <= p_at;
    IF NOT FOUND THEN
      RETURN QUERY SELECT NULL::text, 'no_week'::text, NULL::timestamptz, NULL::timestamptz;
      RETURN;
    END IF;
  END IF;

  -- Which showing the clock points at.
  IF e.state = 'trial' THEN
    v_next := 'day_' || (floor(extract(epoch FROM p_at - v_week.s) / 86400) + 1)::integer;
    IF v_next NOT IN ('day_5', 'day_6', 'day_7') THEN
      v_next := NULL;
    ELSIF EXISTS (SELECT 1 FROM public.vip_week_offers o
                   WHERE o.user_id = p_user_id AND o.moment IN ('day_5', 'day_6', 'day_7')
                     AND (o.moment = v_next OR o.shown_on = v_today)) THEN
      RETURN QUERY SELECT NULL::text, 'shown'::text, v_week.s, v_week.f;
      RETURN;
    END IF;
  ELSIF v_month IS NOT NULL THEN
    -- Once, and nothing after it.
    IF NOT EXISTS (SELECT 1 FROM public.vip_week_offers o WHERE o.user_id = p_user_id AND o.moment = 'month_ended') THEN
      v_next := 'month_ended';
    END IF;
  ELSIF EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = p_user_id AND p.vip_expires_at > v_week.f) THEN
    RETURN QUERY SELECT NULL::text, 'was_vip_since'::text, v_week.s, v_week.f;
    RETURN;
  ELSIF NOT EXISTS (SELECT 1 FROM public.vip_week_offers o WHERE o.user_id = p_user_id AND o.moment = 'ended') THEN
    v_next := 'ended';
  ELSIF p_at >= v_week.s + interval '312 hours' AND p_at < v_week.s + interval '504 hours'
    AND NOT EXISTS (SELECT 1 FROM public.vip_week_offers o
                     WHERE o.user_id = p_user_id
                       AND (o.moment = 'day_14'
                            OR (o.moment = 'ended' AND o.shown_at >= v_week.s + interval '312 hours'))) THEN
    v_next := 'day_14';
  END IF;
  IF v_next IS NULL THEN
    RETURN QUERY SELECT NULL::text, 'nothing_due'::text, v_week.s, v_week.f;
    RETURN;
  END IF;

  -- Due, but not now. None of these uses the showing up.
  IF EXISTS (SELECT 1 FROM public.vip_subscriptions s
              WHERE s.user_id = p_user_id
                AND s.status IN ('active', 'trialing', 'past_due', 'unpaid', 'incomplete', 'paused')) THEN
    RETURN QUERY SELECT NULL::text, 'billing_open'::text, v_week.s, v_week.f;
    RETURN;
  END IF;
  IF EXISTS (SELECT 1 FROM public.table_seats t WHERE t.user_id = p_user_id AND t.left_at IS NULL)
     OR EXISTS (SELECT 1 FROM public.lightning_pool_session l WHERE l.player_id = p_user_id AND l.exited_at IS NULL) THEN
    RETURN QUERY SELECT NULL::text, 'seated'::text, v_week.s, v_week.f;
    RETURN;
  END IF;
  RETURN QUERY SELECT v_next, 'due'::text, v_week.s, v_week.f;
END
$function$;
COMMENT ON FUNCTION public.fn_vip_week_offer_due(uuid, timestamptz) IS
  'Which showing of the VIP card is due to this player now at the end of their free week or free month, or NULL and the reason. Reads only.';

REVOKE ALL ON FUNCTION public.fn_vip_free_month_end(uuid, timestamptz), public.fn_vip_week_offer_due(uuid, timestamptz)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_vip_free_month_end(uuid, timestamptz), public.fn_vip_week_offer_due(uuid, timestamptz)
  TO service_role;

-- @probe-for: public.fn_vip_free_month_end
-- @probe-for: public.fn_vip_week_offer_due
DO $probe$
DECLARE nobody uuid := gen_random_uuid();
BEGIN
  IF public.fn_vip_free_month_end(nobody) IS NOT NULL
     OR (SELECT d.moment FROM public.fn_vip_week_offer_due(nobody) d) IS NOT NULL
     OR public.fn_vip_week_offer_show(nobody, 'month_ended', 'intro') IS NOT NULL THEN
    RAISE EXCEPTION 'vip-month-offer: an unknown player was offered something';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;
COMMIT;
