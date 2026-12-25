-- A promo paid back nothing until its whole 4x was paid: 0 of 191 promo-only
-- players ever got there, half of them had paid under 2 chips of about 124. The
-- same fees now free the promo a quarter at a time, oldest promo first.
-- Every unlock is written with the fees that paid for it, and the table refuses a
-- row whose fees were already spent, so an unlock nobody paid for cannot commit.
-- An entry fee counted the moment a player registered and could then be handed
-- back by unregistering. It now counts once the event starts; all 202 refunds on
-- record came before the start. 201 real players with an open promo were worked
-- out both ways on a copy first: nobody loses a chip, 21 get 17.51 at once.
-- @replaces-md5: public.fn_ca_promo_fee_state_signature(uuid,uuid)=2dde91dd877af1534da3eef48762b59c
-- @replaces-md5: public.fn_ca_promo_shared_fee_state_live(uuid,uuid)=9c89b48183360f46f8dc74d70d5a5535
-- @replaces-md5: public.fn_ca_promo_play_through_settle(uuid,uuid)=39bb787e0be5b465317dce3fc511b1aa
-- @replaces-md5: public.fn_ca_promo_profit_settle(uuid,uuid)=5da5195caa2d8bb7311e2a415f7d8802
-- @replaces-md5: public.fn_ca_promo_play_through_on_exit()=e6cc02aab239cf1cf6b75b5d11eede55
-- @replaces-md5: public.fn_ca_promo_play_through_summary(uuid,uuid)=91ad91cbe8a509f727e73a1aa0403893
-- @replaces-md5: public.fn_ca_promo_original_entry_fee_events(uuid,uuid,timestamp with time zone,timestamp with time zone)=ec6f04bb42c190f8a64767bf2c128ed7
-- @replaces-md5: public.fn_ca_promo_fee_events(uuid,uuid,timestamp with time zone,timestamp with time zone)=fd541ff18d118160e837ed9f2ac85282
-- @replaces-md5: public.fn_ca_promo_daily_digest(date)=26a44d0f46e8d39e8bb8b5f582526eb9
-- @replaces-md5: public.sp_ca_promo_profit_hourly_sweep(integer)=fbed48a3522c86f42846639b48e51c92
-- @live-proof: to_regclass('public.ca_promo_unlock_receipts') IS NOT NULL AND position('QUARTER_UNLOCKS_20261224' in pg_get_functiondef('public.fn_ca_promo_shared_fee_state_live(uuid,uuid)'::regprocedure)) > 0 AND position('ENTRY_FEES_COUNT_AT_START_20261224' in pg_get_functiondef('public.fn_ca_promo_original_entry_fee_events(uuid,uuid,timestamptz,timestamptz)'::regprocedure)) > 0
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

-- One row per unlock. The CHECK is the rule itself: a fee can be spent once, so
-- no unlock can ever be written that the fees behind it do not cover.
CREATE TABLE public.ca_promo_unlock_receipts (
  grant_id uuid NOT NULL,
  step text NOT NULL CHECK (step IN ('quarter_1', 'quarter_2', 'quarter_3', 'final', 'winnings')),
  chips numeric NOT NULL CHECK (chips >= 0),
  fees_spent numeric NOT NULL CHECK (fees_spent >= 0),
  pool_fees numeric NOT NULL,
  pool_spent_before numeric NOT NULL CHECK (pool_spent_before >= 0),
  unlocked_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (grant_id, step),
  CONSTRAINT ca_promo_unlock_is_paid_for CHECK (pool_spent_before + fees_spent <= pool_fees)
);
ALTER TABLE public.ca_promo_unlock_receipts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.ca_promo_unlock_receipts FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE public.ca_promo_unlock_receipts TO service_role;

-- What a promo has already spent of the fees paid: all 4x once it is paid off,
-- a quarter for each quarter unlocked otherwise (also after it was lost).
CREATE FUNCTION public.fn_ca_promo_fees_spent(p_grant uuid)
 RETURNS numeric
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT CASE WHEN g.close_reason = 'met' THEN g.fee_target
              ELSE COALESCE((SELECT sum(r.fees_spent) FROM public.ca_promo_unlock_receipts r
                              WHERE r.grant_id = g.id AND r.step LIKE 'quarter%'), 0) END
    FROM public.ca_promo_play_through_grants g WHERE g.id = p_grant;
$function$;

-- Where this member's pool of fees starts: the oldest promo still open or still
-- holding locked winnings, reaching back over every promo that spent fees while
-- the pool ran. NULL when nothing is pending.
CREATE FUNCTION public.fn_ca_promo_pool_start(p_club uuid, p_user uuid)
 RETURNS timestamptz
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE v_start timestamptz;
BEGIN
  SELECT min(p.activated_at) INTO v_start
    FROM public.ca_promo_profit_fee_phases p
    JOIN public.ca_promo_play_through_grants g ON g.id = p.grant_id
    JOIN public.ca_promo_profit_gates w ON w.grant_id = g.id
   WHERE g.club_id = p_club AND g.user_id = p_user
     AND (g.closed_at IS NULL
          OR (w.unlocked_at IS NULL
              AND NOT EXISTS (SELECT 1 FROM public.ca_promo_profit_overrides o WHERE o.grant_id = g.id)
              AND EXISTS (SELECT 1 FROM public.ca_promo_profit_custody c WHERE c.grant_id = g.id AND c.amount > 0)));
  IF v_start IS NOT NULL THEN
    WITH RECURSIVE started(at) AS (
      SELECT v_start
      UNION
      SELECT prior.at FROM started s CROSS JOIN LATERAL (
        SELECT min(g.granted_at) AS at FROM public.ca_promo_play_through_grants g
         WHERE g.club_id = p_club AND g.user_id = p_user
           AND g.closed_at > s.at AND g.granted_at < s.at
           AND (g.close_reason = 'met' OR EXISTS (
             SELECT 1 FROM public.ca_promo_unlock_receipts u WHERE u.grant_id = g.id))) prior
       WHERE prior.at IS NOT NULL
    )
    SELECT min(at) INTO v_start FROM started;
  END IF;
  RETURN v_start;
END;
$function$;

CREATE OR REPLACE FUNCTION public.fn_ca_promo_shared_fee_state_live(p_club uuid, p_user uuid)
 RETURNS TABLE(grant_id uuid, fee_start numeric, fees numeric, principal_target numeric, profit_target numeric, principal_state text, profit_state text, consumed_prefix numeric, phase_id uuid, phase_kind text, profit_earned numeric)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
-- FEES_COUNTED_ONCE_20261224 / QUARTER_UNLOCKS_20261224
-- One pool of fees, oldest promo first. fee_start is what this promo's own 4x
-- has received so far; fees and consumed_prefix are the whole pool's.
DECLARE
  r record;
  now_at timestamptz := clock_timestamp();
  from_at timestamptz;
  v_start timestamptz;
  v_fees numeric := 0;
  v_target numeric := 0;
  v_spent numeric := 0;
  v_free numeric := 0;
  v_own numeric := 0;
  v_winnings numeric := 0;
  v_winnings_target numeric := 0;
  v_excess numeric := 0;
  v_principal_state text;
  v_profit_state text;
  rows jsonb := '[]';
BEGIN
  SELECT min(p.activated_at) INTO from_at
    FROM public.ca_promo_profit_fee_phases p
    JOIN public.ca_promo_play_through_grants g ON g.id = p.grant_id
   WHERE g.club_id = p_club AND g.user_id = p_user;
  IF from_at IS NULL THEN RETURN; END IF;

  SELECT COALESCE(sum(c.amount), 0) INTO v_winnings
    FROM public.ca_promo_profit_custody c
    JOIN public.ca_promo_profit_gates w ON w.grant_id = c.grant_id
   WHERE c.club_id = p_club AND c.user_id = p_user AND c.amount > 0 AND w.unlocked_at IS NULL
     AND NOT EXISTS (SELECT 1 FROM public.ca_promo_profit_overrides o WHERE o.grant_id = c.grant_id);
  v_winnings_target := round(v_winnings * 2, 2);

  v_start := public.fn_ca_promo_pool_start(p_club, p_user);
  IF v_start IS NOT NULL THEN
    SELECT COALESCE(sum(e.fee_credit), 0) INTO v_fees
      FROM public.fn_ca_promo_fee_events(p_club, p_user, v_start, now_at) e;
    v_fees := GREATEST(v_fees, 0);

    SELECT COALESCE(sum(public.fn_ca_promo_fees_spent(g.id)), 0),
           COALESCE(sum(CASE WHEN g.closed_at IS NULL THEN g.fee_target
                             ELSE public.fn_ca_promo_fees_spent(g.id) END), 0)
      INTO v_spent, v_target
      FROM public.ca_promo_play_through_grants g
     WHERE g.club_id = p_club AND g.user_id = p_user
       AND (g.closed_at IS NULL OR g.closed_at > v_start);
  END IF;
  v_free := GREATEST(v_fees - v_spent, 0);
  v_excess := GREATEST(v_fees - v_target, 0);

  FOR r IN
    SELECT g.*, w.unlocked_at, o.overridden_at, p.id AS phase_id, p.source_kind AS phase_kind,
           EXISTS (SELECT 1 FROM public.ca_promo_profit_custody c WHERE c.grant_id = g.id AND c.amount > 0) AS has_winnings
      FROM public.ca_promo_profit_fee_phases p
      JOIN public.ca_promo_play_through_grants g ON g.id = p.grant_id
      JOIN public.ca_promo_profit_gates w ON w.grant_id = g.id
      LEFT JOIN public.ca_promo_profit_overrides o ON o.grant_id = g.id
     WHERE g.club_id = p_club AND g.user_id = p_user
     ORDER BY g.granted_at, g.id, p.activated_at, p.id
  LOOP
    IF NOT (r.closed_at IS NULL OR (r.unlocked_at IS NULL AND r.overridden_at IS NULL AND r.has_winnings)) THEN
      rows := rows || jsonb_build_array(jsonb_build_object(
        'grant_id', r.id, 'fee_start', 0, 'fees', 0, 'principal_target', r.fee_target, 'profit_target', 0,
        'principal_state', CASE WHEN r.close_reason = 'met' THEN 'met' ELSE 'closed' END,
        'profit_state', CASE WHEN r.unlocked_at IS NOT NULL THEN 'met' WHEN r.overridden_at IS NOT NULL THEN 'override' ELSE 'lost' END,
        'consumed_prefix', 0, 'phase_id', r.phase_id, 'phase_kind', r.phase_kind, 'profit_earned', 0));
      CONTINUE;
    END IF;

    v_own := public.fn_ca_promo_fees_spent(r.id);
    IF r.closed_at IS NULL AND r.phase_kind = 'gift' THEN
      v_own := v_own + LEAST(v_free, r.fee_target - v_own);
      v_free := v_free - (v_own - public.fn_ca_promo_fees_spent(r.id));
      v_principal_state := CASE WHEN v_own >= r.fee_target THEN 'met_pending'
                                WHEN r.expires_at <= now_at THEN 'expired_pending' ELSE 'locked' END;
    ELSE
      v_principal_state := CASE WHEN r.phase_kind = 'gift' AND r.close_reason = 'met' THEN 'met' ELSE 'closed' END;
    END IF;
    v_profit_state := CASE
      WHEN r.unlocked_at IS NOT NULL THEN 'met'
      WHEN r.overridden_at IS NOT NULL THEN 'override'
      WHEN v_fees >= v_target AND (v_winnings <= 0 OR v_excess >= v_winnings_target) THEN 'met_pending'
      ELSE 'locked' END;
    rows := rows || jsonb_build_array(jsonb_build_object(
      'grant_id', r.id, 'fee_start', v_own, 'fees', v_fees, 'principal_target', r.fee_target,
      'profit_target', v_winnings_target, 'principal_state', v_principal_state, 'profit_state', v_profit_state,
      'consumed_prefix', v_target, 'phase_id', r.phase_id, 'phase_kind', r.phase_kind,
      'profit_earned', LEAST(v_excess, v_winnings_target)));
  END LOOP;

  RETURN QUERY
  SELECT x.grant_id, x.fee_start, x.fees, x.principal_target, x.profit_target,
         x.principal_state, x.profit_state, x.consumed_prefix, x.phase_id, x.phase_kind, x.profit_earned
    FROM jsonb_to_recordset(rows) x(
      grant_id uuid, fee_start numeric, fees numeric, principal_target numeric, profit_target numeric,
      principal_state text, profit_state text, consumed_prefix numeric, phase_id uuid, phase_kind text, profit_earned numeric);
END;
$function$;

-- The only writer of an unlock: quarters, a promo paid in full, then winnings.
-- Each one spends its fees on a receipt whose CHECK refuses a fee spent twice.
-- Chips leave the promo hold where they already sit (wallet, agent wallet,
-- table); nothing changes hands. A quarter whose chips are all inside a
-- tournament waits for them to come back.
CREATE FUNCTION public.fn_ca_promo_unlock_paid(p_club uuid, p_user uuid, p_winnings boolean)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  s record;
  c record;
  v_state jsonb;
  v_quarter integer;
  v_remaining numeric;
  v_here numeric;
  v_chips numeric;
  v_left numeric;
  v_take numeric;
  v_fees numeric;
  v_spent numeric;
  v_charge numeric;
  v_quarters numeric := 0;
  v_closed integer := 0;
  v_gates integer := 0;
BEGIN
  SELECT jsonb_agg(to_jsonb(x) ORDER BY x.ord) INTO v_state
    FROM public.fn_ca_promo_shared_fee_state(p_club, p_user) WITH ORDINALITY
         AS x(grant_id, own, fees, target, winnings_target, principal_state, profit_state, pool_target, phase_id, phase_kind, winnings_paid, ord);
  IF v_state IS NULL THEN RETURN jsonb_build_object('quarter_chips', 0, 'closed', 0, 'winnings', 0); END IF;
  SELECT max((x ->> 'fees')::numeric) INTO v_fees FROM jsonb_array_elements(v_state) x;
  SELECT COALESCE(sum(public.fn_ca_promo_fees_spent(g.id)), 0) INTO v_spent
    FROM public.ca_promo_play_through_grants g
   WHERE g.club_id = p_club AND g.user_id = p_user
     AND (g.closed_at IS NULL OR g.closed_at > public.fn_ca_promo_pool_start(p_club, p_user));

  FOR s IN
    SELECT (x ->> 'grant_id')::uuid AS grant_id, (x ->> 'own')::numeric AS own, (x ->> 'target')::numeric AS target,
           x ->> 'principal_state' AS state
      FROM jsonb_array_elements(v_state) WITH ORDINALITY AS e(x, n)
     WHERE x ->> 'phase_kind' = 'gift' AND x ->> 'principal_state' IN ('locked', 'met_pending')
     ORDER BY n
  LOOP
    SELECT g.remaining INTO v_remaining FROM public.ca_promo_play_through_grants g
     WHERE g.id = s.grant_id AND g.closed_at IS NULL FOR UPDATE;
    CONTINUE WHEN NOT FOUND;

    IF s.state = 'met_pending' THEN
      v_charge := s.target - public.fn_ca_promo_fees_spent(s.grant_id);
      INSERT INTO public.ca_promo_unlock_receipts (grant_id, step, chips, fees_spent, pool_fees, pool_spent_before)
      VALUES (s.grant_id, 'final', v_remaining, v_charge, v_fees, v_spent);
      v_spent := v_spent + v_charge;
      UPDATE public.ca_promo_play_through_grants
         SET closed_at = clock_timestamp(), close_reason = 'met', remaining = 0
       WHERE id = s.grant_id AND closed_at IS NULL;
      v_closed := v_closed + 1;
      CONTINUE;
    END IF;

    FOR v_quarter IN 1..LEAST(3, floor(s.own * 4 / s.target)::integer) LOOP
      CONTINUE WHEN EXISTS (SELECT 1 FROM public.ca_promo_unlock_receipts u
                             WHERE u.grant_id = s.grant_id AND u.step = 'quarter_' || v_quarter);
      SELECT g.remaining INTO v_remaining FROM public.ca_promo_play_through_grants g WHERE g.id = s.grant_id;
      SELECT COALESCE(sum(k.amount), 0) INTO v_here FROM public.ca_promo_principal_custody k
       WHERE k.grant_id = s.grant_id AND k.amount > 0 AND k.kind IN ('player_wallet', 'agent_wallet', 'table_stack');
      EXIT WHEN v_here <= 0;
      v_chips := LEAST(trunc(v_remaining / (5 - v_quarter), 2), v_here);
      v_charge := trunc(s.target / 4, 4);
      INSERT INTO public.ca_promo_unlock_receipts (grant_id, step, chips, fees_spent, pool_fees, pool_spent_before)
      VALUES (s.grant_id, 'quarter_' || v_quarter, v_chips, v_charge, v_fees, v_spent);
      v_spent := v_spent + v_charge;
      v_left := v_chips;
      FOR c IN SELECT k.kind, k.entity_id, k.amount FROM public.ca_promo_principal_custody k
                WHERE k.grant_id = s.grant_id AND k.amount > 0 AND k.kind IN ('player_wallet', 'agent_wallet', 'table_stack')
                ORDER BY array_position(ARRAY['player_wallet', 'agent_wallet', 'table_stack'], k.kind), k.entity_id
                FOR UPDATE
      LOOP
        EXIT WHEN v_left <= 0;
        v_take := LEAST(c.amount, v_left);
        -- One statement, so the hold and the promo it belongs to never differ.
        WITH freed AS (
          UPDATE public.ca_promo_principal_custody SET amount = amount - v_take
           WHERE grant_id = s.grant_id AND kind = c.kind AND entity_id = c.entity_id RETURNING grant_id
        )
        UPDATE public.ca_promo_play_through_grants SET remaining = remaining - v_take
         WHERE id IN (SELECT grant_id FROM freed);
        v_left := v_left - v_take;
      END LOOP;
      v_quarters := v_quarters + v_chips;
    END LOOP;
  END LOOP;

  IF p_winnings THEN
    FOR s IN
      SELECT DISTINCT (x ->> 'grant_id')::uuid AS grant_id FROM jsonb_array_elements(v_state) x
       WHERE x ->> 'profit_state' = 'met_pending' ORDER BY 1
    LOOP
      CONTINUE WHEN NOT EXISTS (SELECT 1 FROM public.ca_promo_profit_gates w WHERE w.grant_id = s.grant_id AND w.unlocked_at IS NULL)
                 OR EXISTS (SELECT 1 FROM public.ca_promo_profit_overrides o WHERE o.grant_id = s.grant_id);
      SELECT COALESCE(sum(k.amount), 0) INTO v_chips FROM public.ca_promo_profit_custody k WHERE k.grant_id = s.grant_id;
      INSERT INTO public.ca_promo_unlock_receipts (grant_id, step, chips, fees_spent, pool_fees, pool_spent_before)
      VALUES (s.grant_id, 'winnings', v_chips, v_chips * 2, v_fees, v_spent);
      v_spent := v_spent + v_chips * 2;
      UPDATE public.ca_promo_profit_gates SET unlocked_at = clock_timestamp()
       WHERE grant_id = s.grant_id AND unlocked_at IS NULL;
      v_gates := v_gates + 1;
    END LOOP;
  END IF;

  IF v_quarters > 0 AND EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = p_user
       AND COALESCE((to_jsonb(p) ->> 'is_horse')::boolean, false) = false) THEN
    INSERT INTO public.notifications (user_id, type, title, message, link, action_url, data)
    VALUES (p_user, 'promo_play_through', 'Free Chips Unlocked',
      regexp_replace(trim(to_char(v_quarters, 'FM999999999999990.00')), '\.00$', '') || ' Of Your Free Chips Are Now Yours. Keep Playing To Unlock The Rest.',
      '/hub/club-arena/wallet?club=' || p_club::text, '/hub/club-arena/wallet?club=' || p_club::text,
      jsonb_build_object('club_id', p_club, 'milestone', 'quarter', 'principal', v_quarters));
  END IF;
  RETURN jsonb_build_object('quarter_chips', v_quarters, 'closed', v_closed, 'winnings', v_gates);
END;
$function$;

-- Nothing else may unlock: a promo paid off, or winnings set free, without its
-- receipt is refused by the row itself, whoever writes it.
CREATE FUNCTION public.fn_ca_promo_unlock_needs_receipt()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.ca_promo_unlock_receipts u WHERE u.grant_id = NEW.id AND u.step = 'final') THEN
    RAISE EXCEPTION 'promo_unlock_without_paid_fees' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$function$;

CREATE FUNCTION public.fn_ca_promo_winnings_need_receipt()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.ca_promo_unlock_receipts u WHERE u.grant_id = NEW.grant_id AND u.step = 'winnings') THEN
    RAISE EXCEPTION 'promo_winnings_unlock_without_paid_fees' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$function$;
CREATE TRIGGER ca_promo_met_needs_receipt BEFORE UPDATE OF closed_at ON public.ca_promo_play_through_grants
  FOR EACH ROW WHEN (OLD.closed_at IS NULL AND NEW.close_reason = 'met') EXECUTE FUNCTION public.fn_ca_promo_unlock_needs_receipt();
CREATE TRIGGER ca_promo_winnings_need_receipt BEFORE UPDATE OF unlocked_at ON public.ca_promo_profit_gates
  FOR EACH ROW WHEN (OLD.unlocked_at IS NULL AND NEW.unlocked_at IS NOT NULL) EXECUTE FUNCTION public.fn_ca_promo_winnings_need_receipt();



CREATE OR REPLACE FUNCTION public.fn_ca_promo_fee_state_signature(p_club uuid, p_user uuid)
 RETURNS text
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
 SELECT md5(
   'v4_quarters|' ||
   (SELECT count(*)::text FROM public.ca_promo_unlock_receipts u JOIN public.ca_promo_play_through_grants x ON x.id = u.grant_id
     WHERE x.club_id = p_club AND x.user_id = p_user) || '|' ||
   -- Entries whose event has not started: when one starts, its fee begins to count.
   (SELECT count(*)::text FROM public.ca_promo_event_fee_consumption_receipts f
      JOIN public.tournament_refund_entitlements e ON e.id = f.entitlement_id
      JOIN public.tournaments t ON t.id = e.tournament_id
     WHERE f.club_id = p_club AND f.player_id = p_user AND f.earned_at > clock_timestamp() - interval '7 days'
       AND t.started_at IS NULL AND t.status IN ('ANNOUNCED', 'REGISTERING')) || '|' ||
   COALESCE(
     (SELECT sum(c.amount)::text
        FROM public.ca_promo_profit_custody c
        JOIN public.ca_promo_profit_gates w ON w.grant_id = c.grant_id
       WHERE c.club_id = p_club
         AND c.user_id = p_user
         AND c.amount > 0
         AND w.unlocked_at IS NULL
         AND NOT EXISTS (SELECT 1 FROM public.ca_promo_profit_overrides o WHERE o.grant_id = c.grant_id)),
     '0'
   ) || '|' ||
   COALESCE(string_agg(jsonb_build_array(
     g.id, g.amount, g.fee_target, g.closed_at, g.close_reason, g.expires_at,
     w.unlocked_at, o.overridden_at, p.id, p.source_kind, p.activated_at, p.closed_at,
     CASE WHEN g.expires_at <= clock_timestamp()
          THEN EXISTS(SELECT 1 FROM public.ca_promo_profit_custody c WHERE c.grant_id = g.id AND c.amount > 0)
     END)::text,
     ';' ORDER BY p.activated_at, p.id), '')
 )
 FROM public.ca_promo_profit_fee_phases p
 JOIN public.ca_promo_play_through_grants g ON g.id = p.grant_id
 JOIN public.ca_promo_profit_gates w ON w.grant_id = g.id
 LEFT JOIN public.ca_promo_profit_overrides o ON o.grant_id = g.id
 WHERE g.club_id = p_club AND g.user_id = p_user;
$function$;

-- Is anything paid for and not handed over yet? Reads only.
CREATE FUNCTION public.fn_ca_promo_unlock_is_due(p_club uuid, p_user uuid, p_winnings boolean)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT EXISTS (
    SELECT 1 FROM public.fn_ca_promo_shared_fee_state(p_club, p_user) s
     WHERE (s.phase_kind = 'gift' AND (s.principal_state = 'met_pending' OR (
              s.principal_state = 'locked'
              AND LEAST(3, floor(s.fee_start * 4 / s.principal_target)) > (
                SELECT count(*) FROM public.ca_promo_unlock_receipts u WHERE u.grant_id = s.grant_id AND u.step LIKE 'quarter%')
              AND EXISTS (SELECT 1 FROM public.ca_promo_principal_custody k WHERE k.grant_id = s.grant_id AND k.amount > 0
                           AND k.kind IN ('player_wallet', 'agent_wallet', 'table_stack')))))
        OR (p_winnings AND s.profit_state = 'met_pending'
            AND EXISTS (SELECT 1 FROM public.ca_promo_profit_gates w WHERE w.grant_id = s.grant_id AND w.unlocked_at IS NULL)
            AND NOT EXISTS (SELECT 1 FROM public.ca_promo_profit_overrides o WHERE o.grant_id = s.grant_id)));
$function$;

CREATE OR REPLACE FUNCTION public.fn_ca_promo_play_through_settle(p_club_id uuid, p_user_id uuid)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_closed integer := 0;
  v_mode text := COALESCE(current_setting('app.ca_promo_fee_state', true), '');
BEGIN
  IF p_club_id IS NULL OR p_user_id IS NULL THEN
    RETURN 0;
  END IF;

  PERFORM 1 FROM public.club_members m
   WHERE m.club_id = p_club_id AND m.user_id = p_user_id
     FOR NO KEY UPDATE;

  -- Only an open grant can be met.
  IF NOT EXISTS (SELECT 1 FROM public.ca_promo_play_through_grants g
                  WHERE g.club_id = p_club_id AND g.user_id = p_user_id AND g.closed_at IS NULL) THEN
    RETURN 0;
  END IF;

  IF v_mode <> 'live' THEN
    PERFORM public.fn_ca_promo_fee_state_ensure(p_club_id, p_user_id);
    -- Cheap answer first: is a whole promo, or a quarter whose chips are here, paid for?
    IF NOT public.fn_ca_promo_unlock_is_due(p_club_id, p_user_id, false) THEN
      RETURN 0;
    END IF;
    PERFORM set_config('app.ca_promo_fee_state', 'live', true);
  END IF;

  v_closed := (public.fn_ca_promo_unlock_paid(p_club_id, p_user_id, false) ->> 'closed')::integer;

  IF v_mode <> 'live' THEN
    PERFORM set_config('app.ca_promo_fee_state', v_mode, true);
  END IF;

  RETURN v_closed;
END;
$function$;

CREATE OR REPLACE FUNCTION public.fn_ca_promo_profit_settle(p_club uuid, p_user uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_mode text := COALESCE(current_setting('app.ca_promo_fee_state', true), '');
BEGIN
  PERFORM 1
    FROM public.ca_promo_play_through_grants g
   WHERE g.club_id = p_club AND g.user_id = p_user
   ORDER BY g.granted_at, g.id
   FOR UPDATE;

  IF NOT EXISTS (
    SELECT 1
      FROM public.ca_promo_play_through_grants g
      JOIN public.ca_promo_profit_gates w ON w.grant_id = g.id
     WHERE g.club_id = p_club
       AND g.user_id = p_user
       AND w.unlocked_at IS NULL
       AND NOT EXISTS (SELECT 1 FROM public.ca_promo_profit_overrides o WHERE o.grant_id = g.id)
  ) THEN
    RETURN;
  END IF;

  IF COALESCE(current_setting('app.ca_promo_fee_state', true), '') <> 'live' THEN
    PERFORM public.fn_ca_promo_fee_state_ensure(p_club, p_user);
    IF NOT public.fn_ca_promo_unlock_is_due(p_club, p_user, true) THEN
      RETURN;
    END IF;
  END IF;

  PERFORM set_config('app.ca_promo_fee_state', 'live', true);
  PERFORM public.fn_ca_promo_unlock_paid(p_club, p_user, true);
  PERFORM set_config('app.ca_promo_fee_state', v_mode, true);
END;
$function$;

CREATE OR REPLACE FUNCTION public.fn_ca_promo_play_through_on_exit()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  source record;
  locked numeric;
  balance numeric;
  s jsonb;
BEGIN
  PERFORM set_config('app.ca_promo_fee_state', 'live', true);

  IF EXISTS (
    SELECT 1 FROM public.ca_promo_profit_custody c
    JOIN public.ca_promo_profit_gates w ON w.grant_id = c.grant_id AND w.unlocked_at IS NULL
    WHERE c.club_id = NEW.club_id AND c.user_id = NEW.from_entity_id
      AND c.kind = NEW.from_type AND c.entity_id = NEW.from_entity_id AND c.amount > 0
      AND NOT EXISTS (SELECT 1 FROM public.ca_promo_profit_overrides o WHERE o.grant_id = c.grant_id)
  ) THEN
    PERFORM public.fn_ca_promo_profit_prelock_source(NEW.club_id, NEW.from_entity_id, NEW.from_type, NEW.from_entity_id);
    FOR source IN
      SELECT DISTINCT g.club_id, g.user_id FROM public.ca_promo_profit_custody c
      JOIN public.ca_promo_profit_gates w ON w.grant_id = c.grant_id AND w.unlocked_at IS NULL
      JOIN public.ca_promo_play_through_grants g ON g.id = c.grant_id
      WHERE c.club_id = NEW.club_id AND c.user_id = NEW.from_entity_id
        AND c.kind = NEW.from_type AND c.entity_id = NEW.from_entity_id AND c.amount > 0
        AND NOT EXISTS (SELECT 1 FROM public.ca_promo_profit_overrides o WHERE o.grant_id = c.grant_id)
      ORDER BY g.club_id, g.user_id
    LOOP
      PERFORM public.fn_ca_promo_profit_settle(source.club_id, source.user_id);
    END LOOP;
  END IF;

  PERFORM public.fn_ca_promo_integrity_guard_exit(NEW.id);

  IF EXISTS (
    SELECT 1 FROM public.ca_promo_play_through_grants
     WHERE club_id = NEW.club_id AND user_id = NEW.from_entity_id AND closed_at IS NULL
  ) THEN
    PERFORM public.fn_ca_promo_play_through_settle(NEW.club_id, NEW.from_entity_id);
  END IF;

  PERFORM public.fn_ca_promo_profit_guard_exit(NEW.id);

  IF NOT EXISTS (
    SELECT 1 FROM public.ca_promo_play_through_grants
     WHERE club_id = NEW.club_id AND user_id = NEW.from_entity_id AND closed_at IS NULL
  ) THEN
    RETURN NULL;
  END IF;

  locked := public.fn_ca_promo_locked_at(NEW.club_id, NEW.from_entity_id, NEW.from_type, NEW.from_entity_id);
  IF locked <= 0 THEN RETURN NULL; END IF;

  IF NEW.from_type = 'agent_wallet' THEN
    SELECT agent_wallet_balance INTO balance FROM public.agents WHERE club_id = NEW.club_id AND user_id = NEW.from_entity_id;
  ELSE
    SELECT chip_balance INTO balance FROM public.club_members WHERE club_id = NEW.club_id AND user_id = NEW.from_entity_id;
  END IF;

  IF COALESCE(balance, 0) >= locked THEN RETURN NULL; END IF;

  IF NEW.to_type IN ('club_treasury', 'union_wallet')
     OR (NEW.to_type = 'promo_wallet' AND (NEW.category = 'reversal' OR (NEW.category = 'club_bank_claim' AND NEW.to_entity_id = NEW.club_id))) THEN
    PERFORM public.fn_ca_promo_move_custody(
      NEW.club_id, NEW.from_entity_id, NEW.from_type, NEW.from_entity_id,
      NULL, NULL, locked - GREATEST(COALESCE(balance, 0), 0), 'returned'
    );
  ELSE
    s := public.fn_ca_promo_play_through_summary(NEW.club_id, NEW.from_entity_id);
    RAISE EXCEPTION 'Promo Play Through: % Promo Chips Stay Locked Until % More Chips In Fees Are Paid.',
      trim(to_char(locked, 'FM999999999990.00')),
      trim(to_char((s ->> 'fee_remaining')::numeric, 'FM999999999990.00'))
      USING ERRCODE = 'P0001', HINT = 'promo_play_through_locked';
  END IF;
  RETURN NULL;
END;
$function$;

CREATE OR REPLACE FUNCTION public.fn_ca_promo_play_through_summary(p_club_id uuid, p_user_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_locked      numeric := 0;
  v_target      numeric := 0;
  v_fees        numeric := 0;
  v_open        integer := 0;
  v_next_expiry timestamptz;
  v_balance     numeric := 0;
  v_progress    numeric := 0;
  v_expired numeric := 0;
  v_next_fees numeric := 0;
  v_next_chips numeric := 0;
  v_unlocked numeric := 0;
BEGIN
  SELECT COALESCE(sum(s.remaining) FILTER (WHERE s.state IN ('locked', 'expired_pending')), 0),
         COALESCE(max(s.cum_target), 0),
         COALESCE(max(s.cycle_fees), 0),
         count(*) FILTER (WHERE s.state IN ('locked', 'expired_pending')),
         COALESCE(sum(s.remaining) FILTER (WHERE s.state = 'expired_pending'),0),
         min(s.expires_at) FILTER (WHERE s.state = 'locked')
    INTO v_locked, v_target, v_fees, v_open, v_expired, v_next_expiry
    FROM public.fn_ca_promo_play_through_state(p_club_id, p_user_id) s;

  SELECT COALESCE(m.chip_balance, 0) INTO v_balance
    FROM public.club_members m
   WHERE m.club_id = p_club_id AND m.user_id = p_user_id;

  v_balance  := COALESCE(v_balance, 0);
  v_progress := LEAST(v_fees, v_target);

  -- The next quarter: the first promo in line that still owes fees.
  SELECT GREATEST(s.principal_target * q.next / 4 - s.fee_start, 0),
         CASE WHEN q.next = 4 THEN g.remaining ELSE trunc(g.remaining / (5 - q.next), 2) END
    INTO v_next_fees, v_next_chips
    FROM public.fn_ca_promo_shared_fee_state(p_club_id, p_user_id) WITH ORDINALITY
         AS s(grant_id, fee_start, fees, principal_target, profit_target, principal_state, profit_state, consumed_prefix, phase_id, phase_kind, profit_earned, ord)
    JOIN public.ca_promo_play_through_grants g ON g.id = s.grant_id
    CROSS JOIN LATERAL (SELECT LEAST(4, floor(s.fee_start * 4 / s.principal_target)::integer + 1) AS next) q
   WHERE s.phase_kind = 'gift' AND s.principal_state = 'locked'
   ORDER BY s.ord LIMIT 1;
  SELECT COALESCE(sum(u.chips), 0) INTO v_unlocked
    FROM public.ca_promo_unlock_receipts u JOIN public.ca_promo_play_through_grants g ON g.id = u.grant_id
   WHERE g.club_id = p_club_id AND g.user_id = p_user_id AND g.closed_at IS NULL;

  RETURN public.fn_ca_promo_profit_summary(p_club_id,p_user_id)||jsonb_build_object(
    'locked',        v_locked,
    'next_unlock_fees', COALESCE(v_next_fees, 0),
    'next_unlock_chips', COALESCE(v_next_chips, 0),
    'unlocked_so_far', v_unlocked,
    'open_grants',   v_open,
    'fee_target',    v_target,
    'fee_progress',  v_progress,
    'fee_remaining', GREATEST(v_target - v_progress, 0),
    'percent',       CASE WHEN v_locked <= 0 THEN 100
                          WHEN v_target <= 0 THEN 0
                          ELSE LEAST(99, floor(100 * v_progress / v_target)::integer) END,
    'wallet',        v_balance,
    'cashable', GREATEST(v_balance-public.fn_ca_promo_restricted_at(p_club_id,p_user_id,'player_wallet',p_user_id),0),
    'integrity_held',public.fn_ca_promo_integrity_locked_at(p_club_id,p_user_id,'player_wallet',p_user_id),
    'agent_integrity_held',public.fn_ca_promo_integrity_locked_at(p_club_id,p_user_id,'agent_wallet',p_user_id),
    'integrity_total_held',(SELECT COALESCE(sum(c.amount),0) FROM public.ca_promo_integrity_custody c WHERE c.club_id=p_club_id AND c.user_id=p_user_id AND c.amount>0 AND NOT EXISTS(SELECT 1 FROM public.ca_promo_integrity_releases r WHERE r.case_id=c.case_id)),
    'expired_locked',v_expired,
    'wallet_locked',public.fn_ca_promo_locked_at(p_club_id,p_user_id,'player_wallet',p_user_id),
    'agent_locked',public.fn_ca_promo_locked_at(p_club_id,p_user_id,'agent_wallet',p_user_id),
    'next_expiry_at', v_next_expiry
  );
END;
$function$;

-- An entry fee counts toward a promo from the moment its event starts.
CREATE OR REPLACE FUNCTION public.fn_ca_promo_original_entry_fee_events(p_club uuid, p_user uuid, p_from timestamp with time zone, p_to timestamp with time zone)
 RETURNS TABLE(earned_at timestamp with time zone, fee_credit numeric)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
 SELECT fee.earned_at,greatest(0,fee.gross_fee-GREATEST(COALESCE((SELECT sum(tr.refund_fee) FROM public.tournament_refund_tranches tr
  WHERE tr.entitlement_id=e.id AND tr.tournament_id=e.tournament_id AND tr.user_id=e.user_id AND tr.source_wallet_club_id=e.refund_wallet_club_id),0),
  COALESCE((SELECT r.fee FROM public.ca_promo_profit_ticket_fee_returns r WHERE r.entitlement_id=e.id AND r.charge_ledger_id=fee.charge_ledger_id),0)))
 FROM (
  SELECT fee.player_id,fee.earned_at,fee.gross_fee,fee.entitlement_id,fee.charge_ledger_id
  FROM public.ca_promo_event_fee_consumption_receipts fee
  WHERE fee.club_id=p_club AND fee.player_id=p_user AND fee.earned_at>=p_from AND fee.earned_at<p_to
  ORDER BY fee.charge_ledger_id OFFSET 0
 ) fee JOIN (
  SELECT e.id,e.tournament_id,e.user_id,e.refund_wallet_club_id,e.source_ledger_id
  FROM public.tournament_refund_entitlements e WHERE e.user_id=p_user
  ORDER BY e.source_ledger_id OFFSET 0
 ) e ON e.id=fee.entitlement_id AND e.source_ledger_id=fee.charge_ledger_id AND e.user_id=fee.player_id
 -- ENTRY_FEES_COUNT_AT_START_20261224: until the event starts its fee can still be
 -- refunded, so it pays for nothing yet. Every refund on record came before the start.
 WHERE EXISTS(SELECT 1 FROM public.tournaments t WHERE t.id=e.tournament_id AND t.started_at IS NOT NULL);
$function$;

CREATE OR REPLACE FUNCTION public.fn_ca_promo_fee_events(p_club uuid, p_user uuid, p_from timestamp with time zone, p_to timestamp with time zone)
 RETURNS TABLE(earned_at timestamp with time zone, fee_credit numeric)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
 WITH cash AS MATERIALIZED (
  -- Choose between the member's own postings and the global clock window by
  -- measuring both, at every history size. Until 20261122 a member with 16,385
  -- lifetime fees was sent to the clock window unmeasured: 271 of 558 open
  -- accounts then probed every hand the platform accepted since their first
  -- grant (1,001,547 clocks for 1,483 of their own fees) and timed out inside
  -- hand post-commit envelopes (incident 9408cfd4).
  -- A fee is posted after its hand is accepted, never before it (70,590 of
  -- 70,590 measured; the latest clock trails its posting by 0.24 s), so the
  -- member's postings are read from one day before the earliest instant this
  -- reader can use: the interval start or the enforcement start, whichever is
  -- earlier. Older postings can neither fall in the interval nor be refused.
  WITH posting_floor AS MATERIALIZED (
    SELECT LEAST(p_from,(SELECT enforced_from FROM public.ca_promo_play_through_settings WHERE id))
           - interval '1 day' AS posted_from
  ), member_size AS MATERIALIZED (
    SELECT count(*) AS n FROM (
      SELECT 1 FROM public.rake_attributions
      WHERE player_id=p_user AND created_at>=(SELECT posted_from FROM posting_floor) LIMIT 16385
    ) probe
  ), route AS MATERIALIZED (
    SELECT CASE
      WHEN n<257 THEN false
      ELSE NOT EXISTS (
        SELECT 1 FROM public.hand_atomic_commits c WHERE c.committed_at>=p_from AND c.committed_at<p_to
        OFFSET (SELECT n FROM member_size) LIMIT 1
      ) AND NOT EXISTS (
        SELECT 1 FROM public.ca_promo_cash_hand_clocks c WHERE c.accepted_at>=p_from AND c.accepted_at<p_to
        OFFSET (SELECT n FROM member_size) LIMIT 1
      )
    END AS use_clock_window FROM member_size
  )
  SELECT COALESCE(h.accepted_at,CASE WHEN isfinite(original.committed_at) THEN original.committed_at END,a.created_at) AS earned_at,
    CASE WHEN h.hand_id IS NULL AND (original.committed_at IS NULL OR NOT isfinite(original.committed_at))
      AND a.rake_amount<>0 AND a.created_at>=(SELECT enforced_from FROM public.ca_promo_play_through_settings WHERE id)
      THEN public.fn_ca_promo_cash_fee_clock_missing(a.hand_id) ELSE a.rake_amount END AS fee_credit
  FROM public.rake_attributions a
  LEFT JOIN public.ca_promo_cash_hand_clocks h ON h.hand_id=a.hand_id
  LEFT JOIN LATERAL (
    SELECT o.committed_at FROM public.hand_atomic_commits o
    WHERE h.hand_id IS NULL AND o.hand_id=a.hand_id
    LIMIT 1
  ) original ON true
  WHERE NOT (SELECT use_clock_window FROM route) AND a.player_id=p_user AND a.club_id=p_club
    AND a.created_at>=(SELECT posted_from FROM posting_floor)
    AND (a.created_at<p_to OR h.accepted_at<p_to OR original.committed_at<p_to)
  UNION ALL
  SELECT by_clock.earned_at,by_clock.fee_credit FROM (
    -- A retained clock outranks the original commit, even if that commit is
    -- outside the interval or was pruned. Seek by the actual earned timestamp.
    SELECT clock.earned_at,a.rake_amount AS fee_credit
    FROM (
      SELECT h.hand_id,h.accepted_at AS earned_at
      FROM public.ca_promo_cash_hand_clocks h
      WHERE h.accepted_at>=p_from AND h.accepted_at<p_to
      UNION ALL
      SELECT original.hand_id,original.committed_at
      FROM public.hand_atomic_commits original
      WHERE original.committed_at>=p_from AND original.committed_at<p_to
        AND isfinite(original.committed_at)
        AND NOT EXISTS(SELECT 1 FROM public.ca_promo_cash_hand_clocks h
                       WHERE h.hand_id=original.hand_id)
      -- Visit adjacent B-tree keys together across the global time window.
      ORDER BY hand_id
    ) clock
    CROSS JOIN LATERAL (
      -- Probe the unique (hand_id,player_id) key for each clock in the window.
      -- Keep the parameterized lookup so a skewed player cardinality cannot
      -- pull that player's entire attribution history through both clock joins.
      SELECT r.rake_amount FROM public.rake_attributions r
      WHERE r.hand_id=clock.hand_id AND r.player_id=p_user AND r.club_id=p_club
      OFFSET 0
    ) a
    UNION ALL
    -- Without either clock the attribution timestamp is the legacy fallback.
    -- A nonzero post-enforcement fee with no clock must still refuse even
    -- when its posting predates this grant. Retain the materialization barrier
    -- so the caller's earned-at filter cannot erase the integrity check.
    SELECT a.created_at,
      CASE WHEN a.rake_amount<>0 AND a.created_at>=s.enforced_from
           THEN public.fn_ca_promo_cash_fee_clock_missing(a.hand_id)
           ELSE a.rake_amount END
    FROM public.rake_attributions a
    CROSS JOIN (SELECT (SELECT enforced_from FROM public.ca_promo_play_through_settings WHERE id) AS enforced_from) s
    WHERE a.player_id=p_user AND a.club_id=p_club
      AND a.created_at>=LEAST(p_from,s.enforced_from) AND a.created_at<p_to
      AND NOT EXISTS(SELECT 1 FROM public.ca_promo_cash_hand_clocks h WHERE h.hand_id=a.hand_id)
      AND NOT EXISTS(SELECT 1 FROM public.hand_atomic_commits original WHERE original.hand_id=a.hand_id
                     AND isfinite(original.committed_at))
    UNION ALL
    -- The old upper bound also admitted a missing clock with a minus-infinity
    -- original before p_to even when its attribution was posted later.
    SELECT a.created_at,public.fn_ca_promo_cash_fee_clock_missing(a.hand_id)
    FROM public.hand_atomic_commits original
    JOIN public.rake_attributions a ON a.hand_id=original.hand_id
    WHERE original.committed_at='-infinity'::timestamptz AND original.committed_at<p_to
      AND a.created_at>=p_to AND a.created_at>=(SELECT enforced_from FROM public.ca_promo_play_through_settings WHERE id)
      AND a.player_id=p_user AND a.club_id=p_club AND a.rake_amount<>0
      AND NOT EXISTS(SELECT 1 FROM public.ca_promo_cash_hand_clocks h WHERE h.hand_id=original.hand_id)
  ) by_clock WHERE (SELECT use_clock_window FROM route)
 ), sources AS MATERIALIZED (
  SELECT s.id,s.rake_record_id,s.tournament_id,s.charged_at,s.rake_credit
   FROM public.accounting_tournament_fee_sources s
   WHERE s.club_id=p_club AND s.player_id=p_user AND s.charged_at>=p_from AND s.charged_at<p_to AND NOT EXISTS(SELECT 1 FROM public.ca_promo_event_fee_consumption_receipts fee WHERE fee.charge_ledger_id=s.source_charge_ledger_id)
   -- ENTRY_FEES_COUNT_AT_START_20261224: before the start an entry can still be handed back.
   AND EXISTS(SELECT 1 FROM public.tournaments t WHERE t.id=s.tournament_id AND t.started_at IS NOT NULL)
 ), unregistered AS MATERIALIZED (
  SELECT u.tournament_id,u.fee_source_rake_record_ids,r.metadata
   FROM public.tournament_unregistration_receipts u
   CROSS JOIN LATERAL unnest(u.fee_reversal_ids) n(id)
   JOIN public.rake_records r ON r.id=n.id
   WHERE u.user_id=p_user AND u.fees_reversed>0
    AND u.tournament_id IN(SELECT s.tournament_id FROM sources s)
    AND r.tournament_id=u.tournament_id AND r.is_tournament AND r.rake_amount<0
    AND r.source='fn_unregister_from_tournament' AND r.metadata->>'user_id'=p_user::text
 ), cancelled AS MATERIALIZED (
  SELECT c.tournament_id,r.metadata FROM public.tournament_cancellation_receipts c
   CROSS JOIN LATERAL unnest(c.fee_reversal_ids) n(id)
   JOIN public.rake_records r ON r.id=n.id
   WHERE c.total_rake_after=0 AND c.fees_reversed=c.total_rake_before
    AND c.tournament_id IN(SELECT s.tournament_id FROM sources s)
    AND r.tournament_id=c.tournament_id AND r.is_tournament AND r.rake_amount<0
    AND r.source IN('atomic_cancel_tournament','operator_abort_tournament')
    AND r.metadata->>'user_id'=p_user::text
 )
 SELECT c.earned_at,c.fee_credit FROM cash c WHERE c.earned_at>=p_from AND c.earned_at<p_to
 UNION ALL
 SELECT s.charged_at,s.rake_credit FROM sources s
  WHERE NOT EXISTS(SELECT 1 FROM unregistered u WHERE u.tournament_id=s.tournament_id
   AND s.rake_record_id=ANY(u.fee_source_rake_record_ids)
   AND (u.metadata->>'original_rake_record_id'=s.rake_record_id::text
    OR COALESCE((u.metadata->'original_rake_record_ids') ? s.rake_record_id::text,false)))
  AND NOT EXISTS(SELECT 1 FROM cancelled c WHERE c.tournament_id=s.tournament_id
   AND (c.metadata->>'original_rake_record_id'=s.rake_record_id::text
    OR COALESCE((c.metadata->'original_rake_record_ids') ? s.rake_record_id::text,false)))
 UNION ALL SELECT paid.earned_at,paid.fee_credit FROM public.fn_ca_promo_original_entry_fee_events(p_club,p_user,p_from,p_to) paid;
$function$;

CREATE OR REPLACE FUNCTION public.fn_ca_promo_daily_digest(p_day date DEFAULT NULL::date)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE day date:=COALESCE(p_day,(clock_timestamp() AT TIME ZONE 'America/Chicago')::date-1);lo timestamptz;hi timestamptz;rows jsonb;clubs jsonb;
BEGIN
 IF day>=(clock_timestamp() AT TIME ZONE 'America/Chicago')::date OR day<(clock_timestamp() AT TIME ZONE 'America/Chicago')::date-366 THEN RAISE EXCEPTION 'promo_digest_requires_closed_day_within_year'; END IF;
 lo:=day::timestamp AT TIME ZONE 'America/Chicago';hi:=(day+1)::timestamp AT TIME ZONE 'America/Chicago';
 WITH grant_agg AS (
  SELECT g.club_id,g.funded_from_type,g.funded_from_id,
   min(g.source_ledger_id::text)::uuid sample_ledger_id,
   sum(CASE WHEN g.granted_at>=lo AND g.granted_at<hi AND COALESCE(g.source_ref,'') NOT LIKE 'refund_successor:%' THEN g.amount ELSE 0 END) given,
   sum(CASE WHEN g.closed_at IS NULL THEN g.remaining ELSE 0 END) locked_now
  FROM public.ca_promo_play_through_grants g
  GROUP BY g.club_id,g.funded_from_type,g.funded_from_id
 ), unlocked_agg AS (
  SELECT g.club_id,g.funded_from_type,g.funded_from_id,sum(COALESCE(n.principal_amount,0)) unlocked
  FROM (SELECT grant_id,principal_amount FROM public.ca_promo_notice_milestones
         WHERE milestone IN('unlocked','manual_release') AND created_at>=lo AND created_at<hi
        UNION ALL
        SELECT u.grant_id,u.chips FROM public.ca_promo_unlock_receipts u
         WHERE u.step LIKE 'quarter%' AND u.unlocked_at>=lo AND u.unlocked_at<hi) n
  JOIN public.ca_promo_play_through_grants g ON g.id=n.grant_id
  GROUP BY g.club_id,g.funded_from_type,g.funded_from_id
 ), expired_agg AS (
  SELECT g.club_id,g.funded_from_type,g.funded_from_id,sum(COALESCE(r.amount,0)) expired
  FROM public.ca_promo_principal_return_receipts r
  JOIN public.ca_promo_play_through_grants g ON g.id=r.grant_id
  WHERE r.reason='expired' AND r.created_at>=lo AND r.created_at<hi
  GROUP BY g.club_id,g.funded_from_type,g.funded_from_id
 ), stats AS (
  SELECT ga.club_id,ga.funded_from_type,ga.funded_from_id,l.from_label funding_label,
   ga.given,ga.locked_now,COALESCE(u.unlocked,0) unlocked,COALESCE(e.expired,0) expired
  FROM grant_agg ga
  LEFT JOIN public.chip_ledger l ON l.id=ga.sample_ledger_id
  LEFT JOIN unlocked_agg u ON u.club_id=ga.club_id AND u.funded_from_type IS NOT DISTINCT FROM ga.funded_from_type AND u.funded_from_id IS NOT DISTINCT FROM ga.funded_from_id
  LEFT JOIN expired_agg e ON e.club_id=ga.club_id AND e.funded_from_type IS NOT DISTINCT FROM ga.funded_from_type AND e.funded_from_id IS NOT DISTINCT FROM ga.funded_from_id
 ), flags AS (
  SELECT x.club_id,x.funded_from_type,x.funded_from_id,count(DISTINCT c.id) flagged
  FROM public.ca_promo_integrity_cases c JOIN public.ca_promo_integrity_source_grants x
   ON x.hand_id=c.hand_id AND x.club_id=c.source_club_id AND x.user_id=c.source_user_id
  WHERE c.created_at>=lo AND c.created_at<hi AND x.amount>0
  GROUP BY x.club_id,x.funded_from_type,x.funded_from_id
 ), combined AS (
  SELECT COALESCE(s.club_id,f.club_id) club_id,COALESCE(s.funded_from_type,f.funded_from_type) funded_from_type,
   COALESCE(s.funded_from_id,f.funded_from_id) funded_from_id,s.funding_label,
   COALESCE(s.given,0) given,COALESCE(s.locked_now,0) locked_now,
   COALESCE(s.unlocked,0) unlocked,COALESCE(s.expired,0) expired,COALESCE(f.flagged,0) flagged
  FROM stats s FULL JOIN flags f ON f.club_id=s.club_id
   AND f.funded_from_type IS NOT DISTINCT FROM s.funded_from_type
   AND f.funded_from_id IS NOT DISTINCT FROM s.funded_from_id
 ) SELECT COALESCE(jsonb_agg(to_jsonb(s) ORDER BY s.club_id,s.funded_from_type,s.funded_from_id),'[]') INTO rows FROM combined s;
 WITH totals AS (
  SELECT club_id,sum(given) given,sum(locked_now) locked_now,sum(unlocked) unlocked,sum(expired) expired
  FROM jsonb_to_recordset(rows) AS x(club_id uuid,given numeric,locked_now numeric,unlocked numeric,expired numeric)
  GROUP BY club_id
 ), keys AS (
  SELECT club_id FROM totals UNION SELECT source_club_id FROM public.ca_promo_integrity_cases WHERE created_at>=lo AND created_at<hi
 ) SELECT COALESCE(jsonb_agg(to_jsonb(c)),'[]') INTO clubs FROM(
  SELECT k.club_id,COALESCE(t.given,0) given,COALESCE(t.locked_now,0) locked_now,
   COALESCE(t.unlocked,0) unlocked,COALESCE(t.expired,0) expired,
   (SELECT count(*) FROM public.ca_promo_integrity_cases f WHERE f.source_club_id=k.club_id AND f.created_at>=lo AND f.created_at<hi) flagged
  FROM keys k LEFT JOIN totals t USING(club_id) ORDER BY k.club_id)c;
 RETURN jsonb_build_object('day',day,'time_zone','America/Chicago','funding_owners',rows,'clubs',clubs,
  'club_flags',(SELECT COALESCE(jsonb_agg(to_jsonb(f)),'[]') FROM
   (SELECT source_club_id club_id,count(*) flagged FROM public.ca_promo_integrity_cases
    WHERE created_at>=lo AND created_at<hi GROUP BY source_club_id)f),
  'basis','Original Grant Funding Owner; Locked Is Current Outstanding Principal; Agent Flags Use Exact Source Grant Losses');
END $function$;

CREATE OR REPLACE PROCEDURE public.sp_ca_promo_profit_hourly_sweep(IN p_budget_seconds integer DEFAULT 15)
 LANGUAGE plpgsql
AS $procedure$
DECLARE
  -- PROMO_P2_20261221
  r             record;
  t_start       timestamptz := clock_timestamp();
  t0            timestamptz;
  v_err         text;
  v_due         boolean;
  v_act_mutated boolean;
  v_paid        jsonb;
  v_budget      integer := GREATEST(5, LEAST(COALESCE(p_budget_seconds, 15), 100));
  v_key         integer := hashtext('ca-promo-profit-hourly-sweep');
BEGIN
  IF public.fn_platform_frozen() THEN RETURN; END IF;
  IF NOT pg_try_advisory_lock(v_key) THEN RETURN; END IF;

  IF (clock_timestamp() AT TIME ZONE 'America/Chicago')::time BETWEEN time '19:45' AND time '22:30' THEN
    v_budget := LEAST(v_budget, 6);
  END IF;

  FOR r IN
    SELECT a.club_id, a.user_id
      FROM (
        SELECT g.club_id, g.user_id
          FROM public.ca_promo_play_through_grants g
          JOIN public.ca_promo_profit_gates w ON w.grant_id = g.id
         WHERE w.unlocked_at IS NULL
           AND NOT EXISTS (SELECT 1 FROM public.ca_promo_profit_overrides o
                            WHERE o.grant_id = g.id)
        UNION
        SELECT g.club_id, g.user_id
          FROM public.ca_promo_play_through_grants g
         WHERE g.closed_at IS NULL
      ) a
      LEFT JOIN public.profiles p
        ON p.id = a.user_id
      LEFT JOIN public.ca_promo_profit_sweep_state s
        ON s.club_id = a.club_id AND s.user_id = a.user_id
      LEFT JOIN public.ca_promo_fee_state_cache k
        ON k.club_id = a.club_id AND k.user_id = a.user_id
      CROSS JOIN LATERAL (
        SELECT CASE
          WHEN k.club_id IS NULL
            OR k.valid_until <= clock_timestamp()
            OR k.computed_at <= clock_timestamp() - interval '6 hours'
            OR (s.last_swept_at IS NOT NULL AND k.computed_at > s.last_swept_at + interval '10 seconds')
          THEN true
          ELSE k.signature IS DISTINCT FROM public.fn_ca_promo_fee_state_signature(a.club_id, a.user_id)
        END AS sig_stale
      ) st
     WHERE s.last_swept_at IS NULL
        OR (
          st.sig_stale
          AND (s.last_error IS NULL OR s.last_swept_at <= clock_timestamp() - interval '5 minutes')
        )
        OR (
          s.last_swept_at <= clock_timestamp() - interval '1 hour'
          AND (
            EXISTS (
              SELECT 1 FROM public.rake_attributions ra
               WHERE ra.player_id = a.user_id AND ra.club_id = a.club_id
                 AND ra.created_at >= LEAST(k.computed_at, s.last_swept_at) - interval '2 minutes'
            )
            OR EXISTS (
              SELECT 1 FROM public.accounting_tournament_fee_sources fs
               WHERE fs.club_id = a.club_id AND fs.player_id = a.user_id
                 AND fs.charged_at >= LEAST(k.computed_at, s.last_swept_at) - interval '2 minutes'
            )
            OR EXISTS (
              SELECT 1 FROM public.ca_promo_event_fee_consumption_receipts cr
               WHERE cr.club_id = a.club_id AND cr.player_id = a.user_id
                 AND cr.earned_at >= LEAST(k.computed_at, s.last_swept_at) - interval '2 minutes'
            )
          )
        )
     ORDER BY
       COALESCE((to_jsonb(p)->>'is_horse')::boolean, false) ASC,
       st.sig_stale DESC,
       s.last_swept_at NULLS FIRST,
       a.club_id,
       a.user_id
  LOOP
    EXIT WHEN clock_timestamp() - t_start > make_interval(secs => v_budget);
    EXIT WHEN public.fn_platform_frozen();
    t0 := clock_timestamp();
    v_err := NULL;
    v_due := false;
    v_act_mutated := false;

    BEGIN
      IF public.fn_ca_promo_fee_state_refresh(r.club_id, r.user_id) THEN
        v_due := public.fn_ca_promo_unlock_is_due(r.club_id, r.user_id, true);
      END IF;
    EXCEPTION WHEN OTHERS THEN
      v_err := left(SQLERRM, 500);
    END;
    COMMIT;

    IF v_err IS NULL AND v_due THEN
      BEGIN
        PERFORM set_config('lock_timeout', '1s', true);
        IF pg_try_advisory_xact_lock(hashtextextended(
             'ca_promo_play_through:' || r.club_id::text || ':' || r.user_id::text, 0)) THEN
          -- The member first, then his promos: the order every other path takes.
          PERFORM 1 FROM public.club_members m
            WHERE m.club_id = r.club_id AND m.user_id = r.user_id FOR NO KEY UPDATE NOWAIT;
          PERFORM 1 FROM public.ca_promo_play_through_grants g
            WHERE g.club_id = r.club_id AND g.user_id = r.user_id
            ORDER BY g.granted_at, g.id FOR UPDATE NOWAIT;
          v_paid := public.fn_ca_promo_unlock_paid(r.club_id, r.user_id, true);
          v_act_mutated := (v_paid ->> 'quarter_chips')::numeric > 0 OR (v_paid ->> 'closed')::integer > 0
                           OR (v_paid ->> 'winnings')::integer > 0;
        ELSE
          v_err := 'busy';
        END IF;
      EXCEPTION WHEN OTHERS THEN
        v_err := CASE WHEN SQLSTATE = '55P03' THEN 'busy' ELSE left(SQLERRM, 500) END;
      END;
    END IF;

    IF v_err IS DISTINCT FROM 'busy' THEN
      INSERT INTO public.ca_promo_profit_sweep_state AS st
        (club_id, user_id, last_swept_at, last_ms, last_error)
      VALUES (r.club_id, r.user_id, clock_timestamp(),
              (extract(epoch FROM clock_timestamp() - t0) * 1000)::integer, v_err)
      ON CONFLICT (club_id, user_id) DO UPDATE
        SET last_swept_at = EXCLUDED.last_swept_at,
            last_ms       = EXCLUDED.last_ms,
            last_error    = EXCLUDED.last_error;
    END IF;
    COMMIT;

    -- POST-ACT CACHE SYNC (20261122205903)
    IF v_act_mutated AND v_err IS NULL AND NOT public.fn_platform_frozen() THEN
      IF EXISTS (
        SELECT 1 FROM public.ca_promo_play_through_grants g
         WHERE g.club_id = r.club_id AND g.user_id = r.user_id AND g.closed_at IS NULL
      ) OR EXISTS (
        SELECT 1 FROM public.ca_promo_play_through_grants g
          JOIN public.ca_promo_profit_gates w ON w.grant_id = g.id
         WHERE g.club_id = r.club_id AND g.user_id = r.user_id
           AND w.unlocked_at IS NULL
           AND NOT EXISTS (SELECT 1 FROM public.ca_promo_profit_overrides o WHERE o.grant_id = g.id)
      ) THEN
        BEGIN
          IF public.fn_ca_promo_fee_state_refresh(r.club_id, r.user_id) THEN
            UPDATE public.ca_promo_profit_sweep_state
               SET last_swept_at = clock_timestamp()
             WHERE club_id = r.club_id AND user_id = r.user_id;
          END IF;
        EXCEPTION WHEN OTHERS THEN
          NULL;
        END;
        COMMIT;
      END IF;
    END IF;
  END LOOP;

  PERFORM pg_advisory_unlock(v_key);
END
$procedure$;

REVOKE ALL ON FUNCTION public.fn_ca_promo_fee_state_signature(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_promo_fee_state_signature(uuid, uuid) TO service_role;
REVOKE ALL ON FUNCTION public.fn_ca_promo_shared_fee_state_live(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_promo_shared_fee_state_live(uuid, uuid) TO service_role;
REVOKE ALL ON FUNCTION public.fn_ca_promo_play_through_settle(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_promo_play_through_settle(uuid, uuid) TO service_role;
REVOKE ALL ON FUNCTION public.fn_ca_promo_profit_settle(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_promo_profit_settle(uuid, uuid) TO service_role;
REVOKE ALL ON FUNCTION public.fn_ca_promo_play_through_on_exit() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_promo_play_through_on_exit() TO service_role;
REVOKE ALL ON FUNCTION public.fn_ca_promo_play_through_summary(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_promo_play_through_summary(uuid, uuid) TO service_role;
REVOKE ALL ON FUNCTION public.fn_ca_promo_daily_digest(date) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_promo_daily_digest(date) TO service_role;
REVOKE ALL ON FUNCTION public.fn_ca_promo_fees_spent(uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.fn_ca_promo_pool_start(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.fn_ca_promo_unlock_paid(uuid, uuid, boolean) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.fn_ca_promo_unlock_is_due(uuid, uuid, boolean) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.fn_ca_promo_unlock_needs_receipt() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.fn_ca_promo_winnings_need_receipt() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.fn_ca_promo_original_entry_fee_events(uuid, uuid, timestamptz, timestamptz) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.fn_ca_promo_fee_events(uuid, uuid, timestamptz, timestamptz) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON PROCEDURE public.sp_ca_promo_profit_hourly_sweep(integer) FROM PUBLIC, anon, authenticated, service_role;

-- @probe-for: public.fn_ca_promo_pool_start
DO $probe$
BEGIN
  PERFORM public.fn_ca_promo_pool_start('00000000-0000-0000-0000-000000000000'::uuid, '00000000-0000-0000-0000-000000000000'::uuid);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_ca_promo_shared_fee_state_live
DO $probe$
BEGIN
  PERFORM public.fn_ca_promo_shared_fee_state_live('00000000-0000-0000-0000-000000000000'::uuid, '00000000-0000-0000-0000-000000000000'::uuid);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_ca_promo_unlock_paid
DO $probe$
BEGIN
  PERFORM public.fn_ca_promo_unlock_paid('00000000-0000-0000-0000-000000000000'::uuid, '00000000-0000-0000-0000-000000000000'::uuid, true);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_ca_promo_play_through_settle
DO $probe$
BEGIN
  PERFORM public.fn_ca_promo_play_through_settle('00000000-0000-0000-0000-000000000000'::uuid, '00000000-0000-0000-0000-000000000000'::uuid);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_ca_promo_profit_settle
DO $probe$
BEGIN
  PERFORM public.fn_ca_promo_profit_settle('00000000-0000-0000-0000-000000000000'::uuid, '00000000-0000-0000-0000-000000000000'::uuid);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_ca_promo_play_through_summary
DO $probe$
BEGIN
  PERFORM public.fn_ca_promo_play_through_summary('00000000-0000-0000-0000-000000000000'::uuid, '00000000-0000-0000-0000-000000000000'::uuid);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-exempt: public.fn_ca_promo_daily_digest a read-only daily report over every promo grant; its law runs it
COMMIT;
