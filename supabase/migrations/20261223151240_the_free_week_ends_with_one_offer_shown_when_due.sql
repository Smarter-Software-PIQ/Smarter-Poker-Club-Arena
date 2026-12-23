-- 20261223151240_the_free_week_ends_with_one_offer_shown_when_due.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- WHAT THIS CHANGES, AND WHY:
--
-- The free first week ends and nothing says so. The free month before it converted
-- nobody of 996 for that reason. The owner asked for the $1 card to be put in front
-- of a player when the week runs out, in the app only.
--
-- public.fn_vip_week_offer_due(player) answers which showing is due now, and why not
-- when none is. public.fn_vip_week_offer_show(player, showing, price) asks it again and
-- writes the showing down in the same statement; only the caller that wrote the row is
-- told to show it. Two tabs or two devices therefore show it once between them, and
-- nothing about it is kept in a browser.
--
--   day_5, day_6, day_7   while the week runs, on its 5th, 6th and 7th day (24-hour
--                         days from the first seat), one a Chicago date at most
--   ended                 the first visit after it ended, whenever that is
--   day_14                one reminder, on the first visit from day 14 to the end of day 21,
--                         to somebody shown 'ended' before day 14
--   and nothing after that
--
-- NOT DUE: the free week is switched off; the player has VIP or a running pass; a card
-- subscription is open or its payment is unsettled; the player is in a seat or in a
-- Lightning pool; they were a VIP after the week ended, so the week is old news. A
-- showing that is not due now is not used up: it is asked about again.
--
-- WHO IS A VIP comes from public.fn_vip_entitlement and nowhere else. The one profile
-- date read here, vip_expires_at, is history: when a VIP already over had ended.
--
-- THE PRICE is decided by the World Hub, by the same rule its checkout charges from
-- (resolveVipIntroOffer), before a showing is recorded, and is kept on the row.
--
-- HORSES: the same code path. Every Horse holds Lifetime VIP, so none is due.
--
-- NOTHING IS DUE FOR ANYONE when this installs: the free week is off.
--
-- No foreign key on user_id, as in vip_trials: adding one locks profiles.
-- LOCKS: none on any existing table. MONEY: none is read or written. No message is sent.
-- ROLLBACK: a migration dropping the two functions and the table.
--
-- @live-proof: NOT has_function_privilege('authenticated', 'public.fn_vip_week_offer_show(uuid,text,text)', 'EXECUTE') AND NOT has_function_privilege('anon', 'public.fn_vip_week_offer_due(uuid,timestamptz)', 'EXECUTE') AND has_function_privilege('service_role', 'public.fn_vip_week_offer_show(uuid,text,text)', 'EXECUTE') AND NOT has_table_privilege('authenticated', 'public.vip_week_offers', 'SELECT') AND NOT has_table_privilege('service_role', 'public.vip_week_offers', 'INSERT')

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $pre$
BEGIN
  IF to_regprocedure('public.fn_vip_entitlement(uuid,timestamptz)') IS NULL
     OR to_regprocedure('public.fn_vip_trial_window(uuid)') IS NULL THEN
    RAISE EXCEPTION 'vip-week-offer: install 20261223065216 first';
  END IF;
END $pre$;

CREATE TABLE public.vip_week_offers (
  user_id uuid NOT NULL,
  moment text NOT NULL CHECK (moment IN ('day_5', 'day_6', 'day_7', 'ended', 'day_14')),
  price text NOT NULL CHECK (price IN ('intro', 'verify', 'regular')),
  shown_at timestamptz NOT NULL DEFAULT now(),
  shown_on date NOT NULL DEFAULT ((now() AT TIME ZONE 'America/Chicago')::date),
  PRIMARY KEY (user_id, moment)
);
CREATE UNIQUE INDEX vip_week_offers_one_a_date ON public.vip_week_offers (user_id, shown_on)
  WHERE moment IN ('day_5', 'day_6', 'day_7');
COMMENT ON TABLE public.vip_week_offers IS
  'Each time a player was shown the VIP card at the end of their free week: one row a showing, never updated. price is what the offer said: intro ($1 first month), verify ($20, $1 after a contact is verified) or regular ($20).';
ALTER TABLE public.vip_week_offers ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.vip_week_offers FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE public.vip_week_offers TO service_role;

CREATE FUNCTION public.fn_vip_week_offer_due(p_user_id uuid, p_at timestamptz DEFAULT now())
 RETURNS TABLE(moment text, reason text, starts_at timestamptz, ends_at timestamptz)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  e       record;
  v_week  record;
  v_next  text;
  v_today date := (p_at AT TIME ZONE 'America/Chicago')::date;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.vip_trial_program g WHERE g.opened_at <= p_at) THEN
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
  'Which showing of the VIP card is due to this player now at the end of their free week, or NULL and the reason. Reads only.';

CREATE FUNCTION public.fn_vip_week_offer_show(p_user_id uuid, p_moment text, p_price text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
 SET lock_timeout TO '1s'
AS $function$
DECLARE
  d       record;
  v_used  record;
  v_recap jsonb;
BEGIN
  SELECT * INTO d FROM public.fn_vip_week_offer_due(p_user_id);
  IF d.moment IS NULL OR d.moment IS DISTINCT FROM p_moment THEN
    RETURN NULL;
  END IF;
  INSERT INTO public.vip_week_offers (user_id, moment, price) VALUES (p_user_id, d.moment, p_price)
  ON CONFLICT DO NOTHING;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  -- What the player used in the week, from the counts the features charge against.
  SELECT COALESCE(sum(u.usage_count) FILTER (WHERE u.feature = 'rabbit_hunt'), 0)::integer AS hunts,
         COALESCE(sum(u.usage_count) FILTER (WHERE u.feature = 'time_bank_seconds'), 0)::integer AS seconds
    INTO v_used
    FROM public.vip_feature_usage_monthly u
   WHERE u.user_id = p_user_id AND u.month = 'trial';
  v_recap := jsonb_build_object('rabbitHunts', v_used.hunts, 'timeBanks', ceil(v_used.seconds / 20.0)::integer,
    'throwables', (SELECT count(*)::integer FROM public.throw_usage t
                    WHERE t.user_id = p_user_id AND t.created_at >= d.starts_at AND t.created_at < d.ends_at));
  RETURN jsonb_build_object('moment', d.moment, 'startsAt', d.starts_at, 'endsAt', d.ends_at,
                            'price', p_price, 'recap', v_recap);
END
$function$;
COMMENT ON FUNCTION public.fn_vip_week_offer_show(uuid, text, text) IS
  'Records that this showing is being shown and returns what it says, or NULL when it is not due or somebody else is showing it. The one writer of vip_week_offers.';

REVOKE ALL ON FUNCTION public.fn_vip_week_offer_due(uuid, timestamptz), public.fn_vip_week_offer_show(uuid, text, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_vip_week_offer_due(uuid, timestamptz), public.fn_vip_week_offer_show(uuid, text, text)
  TO service_role;

-- @probe-for: public.fn_vip_week_offer_due
-- @probe-for: public.fn_vip_week_offer_show
DO $probe$
DECLARE nobody uuid := gen_random_uuid();
BEGIN
  IF (SELECT d.moment FROM public.fn_vip_week_offer_due(nobody) d) IS NOT NULL
     OR public.fn_vip_week_offer_show(nobody, 'ended', 'intro') IS NOT NULL
     OR EXISTS (SELECT 1 FROM public.vip_week_offers) THEN
    RAISE EXCEPTION 'vip-week-offer: an unknown player was offered something';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;
COMMIT;
