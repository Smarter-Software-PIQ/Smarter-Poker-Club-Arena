-- PROMO CHIPS UNLOCK FIVE PERCENT AT A TIME, FOR THE SAME 4X.
--
-- Dan, December 25, 2026, 10:36 Chicago: build the list, unlocking every 5%
-- instead of every 25%, with the same 4x total. Of 245 real players given 10 or
-- more promo chips, 11 had paid the first quarter of a promo; 47 had paid 5%.
--
-- A promo of 5 chips or more unlocks in 20 equal steps. A smaller one keeps its
-- quarters: 5% of a 1 chip prize is 0.05 for 0.20 in fees, a write for almost
-- every hand. fn_ca_promo_unlock_parts is the one place that says which.
-- A quarter already unlocked counts as five steps, so nobody goes back.
--
-- One receipt now covers every step paid for since the last one; its fees and the
-- table's own CHECK are unchanged: no unlock without fees behind it.
-- "Is it due" now asks exactly what the unlock would do, so the sweep never comes
-- back to an account it cannot free anything for.
-- The player hears of his first step and of each quarter, not of every step.
-- The next Terms revision is accepted here, before the app asks for it.
--
-- LOCKS: ca_promo_unlock_receipts, for one CHECK on about 2,500 rows.
-- No chips move in this file.
--
-- @replaces-md5: public.fn_ca_promo_unlock_paid(uuid,uuid,boolean)=8e67566faf106e80fa91c40d9b8422dc
-- @replaces-md5: public.fn_ca_promo_unlock_is_due(uuid,uuid,boolean)=66f60e1f7a69ee3fbf1b1bef2921b296
-- @replaces-md5: public.fn_ca_promo_fees_spent(uuid)=9fe3e6c4670f270c224ecbfb5297f3d6
-- @replaces-md5: public.fn_ca_promo_play_through_summary(uuid,uuid)=646d8c7232b09ef933fd043c27b81187
-- @replaces-md5: public.fn_ca_promo_daily_digest(date)=048be698383e23bda19ba7a7a670a2bb
-- @replaces-md5: public.fn_ca_accept_terms_revision(uuid,text)=6622fa978a73b53eef7c66ac1edce82e
-- @replaces-md5: smarter_private.promo_rule_words(text,uuid,uuid,uuid[],text,numeric,numeric)=c9cb219d7962f70b54f807a4c01e262e
-- @live-proof: position('STEPS_20261225' in pg_get_functiondef('public.fn_ca_promo_unlock_paid(uuid,uuid,boolean)'::regprocedure)) > 0

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

ALTER TABLE public.ca_promo_unlock_receipts DROP CONSTRAINT ca_promo_unlock_receipts_step_check;
ALTER TABLE public.ca_promo_unlock_receipts ADD CONSTRAINT ca_promo_unlock_receipts_step_check
  CHECK (step IN ('final', 'winnings') OR step ~ '^quarter_[1-3]$' OR step ~ '^step_([1-9]|1[0-9])$');

CREATE OR REPLACE FUNCTION public.fn_ca_promo_unlock_parts(p_amount numeric)
 RETURNS integer
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT CASE WHEN p_amount >= 5 THEN 20 ELSE 4 END;
$function$;
COMMENT ON FUNCTION public.fn_ca_promo_unlock_parts(numeric) IS
  'Into how many equal parts a promo of this size unlocks: 20 from 5 chips up, 4 below.';

CREATE OR REPLACE FUNCTION public.fn_ca_promo_unlock_progress(p_grant uuid)
 RETURNS TABLE(parts integer, paid integer, remaining numeric)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  -- The furthest part reached. A quarter is a quarter of whatever the parts are.
  SELECT x.parts, COALESCE((
           SELECT max(CASE WHEN u.step LIKE 'quarter%' THEN split_part(u.step, '_', 2)::integer * x.parts / 4
                           ELSE split_part(u.step, '_', 2)::integer END)
             FROM public.ca_promo_unlock_receipts u
            WHERE u.grant_id = g.id AND u.step NOT IN ('final', 'winnings')), 0)::integer, g.remaining
    FROM public.ca_promo_play_through_grants g
    CROSS JOIN LATERAL (SELECT public.fn_ca_promo_unlock_parts(g.amount) AS parts) x
   WHERE g.id = p_grant;
$function$;

CREATE OR REPLACE FUNCTION public.fn_ca_promo_fees_spent(p_grant uuid)
 RETURNS numeric
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT CASE WHEN g.close_reason = 'met' THEN g.fee_target
              ELSE COALESCE((SELECT sum(r.fees_spent) FROM public.ca_promo_unlock_receipts r
                              WHERE r.grant_id = g.id AND r.step NOT IN ('final', 'winnings')), 0) END
    FROM public.ca_promo_play_through_grants g WHERE g.id = p_grant;
$function$;

CREATE OR REPLACE FUNCTION public.fn_ca_promo_unlock_is_due(p_club uuid, p_user uuid, p_winnings boolean)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT EXISTS (
    SELECT 1 FROM public.fn_ca_promo_shared_fee_state(p_club, p_user) s
     WHERE (s.phase_kind = 'gift' AND (s.principal_state = 'met_pending' OR (
              s.principal_state = 'locked'
              AND EXISTS (
                SELECT 1 FROM public.fn_ca_promo_unlock_progress(s.grant_id) p
                  CROSS JOIN LATERAL (SELECT LEAST(p.parts - 1, floor(s.fee_start * p.parts / s.principal_target)::integer) AS due) d
                 WHERE d.due > p.paid
                   -- Only when it would free a chip that is here, exactly as the unlock decides.
                   AND trunc(p.remaining * (d.due - p.paid) / (p.parts - p.paid), 2) > 0)
              AND EXISTS (SELECT 1 FROM public.ca_promo_principal_custody k WHERE k.grant_id = s.grant_id AND k.amount > 0
                           AND k.kind IN ('player_wallet', 'agent_wallet', 'table_stack')))))
        OR (p_winnings AND s.profit_state = 'met_pending'
            AND EXISTS (SELECT 1 FROM public.ca_promo_profit_gates w WHERE w.grant_id = s.grant_id AND w.unlocked_at IS NULL)
            AND NOT EXISTS (SELECT 1 FROM public.ca_promo_profit_overrides o WHERE o.grant_id = s.grant_id)));
$function$;

CREATE OR REPLACE FUNCTION public.fn_ca_promo_unlock_paid(p_club uuid, p_user uuid, p_winnings boolean)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  s record;
  c record;
  v_state jsonb;
  v_parts integer;
  v_paid_parts integer;
  v_due integer;
  v_told numeric := 0;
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

    -- STEPS_20261225: one receipt covers every step paid for since the last one.
    SELECT p.parts, p.paid INTO v_parts, v_paid_parts
      FROM public.fn_ca_promo_unlock_progress(s.grant_id) p;
    v_due := LEAST(v_parts - 1, floor(s.own * v_parts / s.target)::integer);
    CONTINUE WHEN v_due <= v_paid_parts;
    SELECT COALESCE(sum(k.amount), 0) INTO v_here FROM public.ca_promo_principal_custody k
     WHERE k.grant_id = s.grant_id AND k.amount > 0 AND k.kind IN ('player_wallet', 'agent_wallet', 'table_stack');
    v_chips := LEAST(trunc(v_remaining * (v_due - v_paid_parts) / (v_parts - v_paid_parts), 2), v_here);
    CONTINUE WHEN v_chips <= 0;
    v_charge := trunc(s.target * v_due / v_parts, 4) - public.fn_ca_promo_fees_spent(s.grant_id);
    INSERT INTO public.ca_promo_unlock_receipts (grant_id, step, chips, fees_spent, pool_fees, pool_spent_before)
    VALUES (s.grant_id, CASE WHEN v_parts = 4 THEN 'quarter_' ELSE 'step_' END || v_due, v_chips, v_charge, v_fees, v_spent);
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
    -- He hears of the first step and of each quarter reached, with the total so far.
    IF v_paid_parts = 0 OR v_due * 4 / v_parts > v_paid_parts * 4 / v_parts THEN
      SELECT v_told + sum(u.chips) INTO v_told FROM public.ca_promo_unlock_receipts u WHERE u.grant_id = s.grant_id;
    END IF;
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

  IF v_told > 0 AND EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = p_user
       AND COALESCE((to_jsonb(p) ->> 'is_horse')::boolean, false) = false) THEN
    INSERT INTO public.notifications (user_id, type, title, message, link, action_url, data)
    VALUES (p_user, 'promo_play_through', 'Free Chips Unlocked',
      regexp_replace(trim(to_char(v_told, 'FM999999999999990.00')), '\.00$', '') || ' Of Your Free Chips Are Now Yours. Keep Playing To Unlock The Rest.',
      '/hub/club-arena/wallet?club=' || p_club::text, '/hub/club-arena/wallet?club=' || p_club::text,
      jsonb_build_object('club_id', p_club, 'milestone', 'quarter', 'principal', v_told));
  END IF;
  RETURN jsonb_build_object('quarter_chips', v_quarters, 'closed', v_closed, 'winnings', v_gates);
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
  v_parts integer;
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

  -- The next step: the first promo in line that still owes fees.
  SELECT GREATEST(s.principal_target * q.next / p.parts - s.fee_start, 0),
         CASE WHEN q.next = p.parts THEN g.remaining
              ELSE trunc(g.remaining * (q.next - p.paid) / (p.parts - p.paid), 2) END,
         p.parts
    INTO v_next_fees, v_next_chips, v_parts
    FROM public.fn_ca_promo_shared_fee_state(p_club_id, p_user_id) WITH ORDINALITY
         AS s(grant_id, fee_start, fees, principal_target, profit_target, principal_state, profit_state, consumed_prefix, phase_id, phase_kind, profit_earned, ord)
    JOIN public.ca_promo_play_through_grants g ON g.id = s.grant_id
    CROSS JOIN LATERAL public.fn_ca_promo_unlock_progress(s.grant_id) p
    CROSS JOIN LATERAL (SELECT LEAST(p.parts, floor(s.fee_start * p.parts / s.principal_target)::integer + 1) AS next) q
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
    'unlock_steps', v_parts,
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

CREATE OR REPLACE FUNCTION smarter_private.promo_rule_words(p_milestone text, p_club uuid, p_user uuid, p_grants uuid[], p_from text, p_chips numeric, p_fees numeric)
RETURNS text LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $fn$
DECLARE
  v_x numeric := smarter_private.promo_winnings_play_through();
  v_held numeric;
  v_others boolean;
  v_parts integer;
  v_step numeric;
BEGIN
  IF p_milestone = 'received' THEN
    SELECT min(public.fn_ca_promo_unlock_parts(g.amount)) INTO v_parts
      FROM public.ca_promo_play_through_grants g WHERE g.id = ANY (p_grants);
    v_step := trunc(p_chips / COALESCE(v_parts, 4), 2);
    -- Another lot still open, or paid off with its winnings still held, is on the same bill.
    SELECT EXISTS (SELECT 1 FROM public.ca_promo_play_through_grants g
      WHERE g.club_id = p_club AND g.user_id = p_user AND NOT g.id = ANY (p_grants)
        AND (g.closed_at IS NULL OR EXISTS (SELECT 1 FROM public.ca_promo_profit_custody c JOIN public.ca_promo_profit_gates w ON w.grant_id = c.grant_id
               WHERE c.grant_id = g.id AND c.amount > 0 AND w.unlocked_at IS NULL
                 AND NOT EXISTS (SELECT 1 FROM public.ca_promo_profit_overrides o WHERE o.grant_id = g.id)))) INTO v_others;
    RETURN 'You Got ' || trim_scale(p_chips)::text || ' Free Chips' || COALESCE(' From ' || p_from, '') || '.'
      -- STEP_WORDS_20261225: the step this promo really unlocks by.
      || CASE WHEN v_step > 0 THEN ' Every ' || trim_scale(round(p_fees / COALESCE(v_parts, 4), 2))::text || ' In Fees Unlocks ' || trim_scale(v_step)::text || '.' ELSE '' END
      || ' Pay ' || trim_scale(p_fees)::text || ' In Fees'
      || CASE WHEN v_others THEN ', On Top Of What You Still Owe On Your Other Promo Chips,' ELSE '' END
      || ' To Cash Them All Out, Then ' || trim_scale(v_x)::text || 'x In Fees On What You Win With Them.';
  END IF;
  -- The winnings the check holds: every locked lot in this club, wherever the chips are now.
  SELECT COALESCE(sum(c.amount), 0) INTO v_held FROM public.ca_promo_profit_custody c JOIN public.ca_promo_profit_gates w ON w.grant_id = c.grant_id
   WHERE c.club_id = p_club AND c.user_id = p_user AND c.amount > 0 AND w.unlocked_at IS NULL
     AND NOT EXISTS (SELECT 1 FROM public.ca_promo_profit_overrides o WHERE o.grant_id = c.grant_id);
  IF p_milestone = 'unlocked' THEN
    RETURN trim_scale(p_chips)::text || ' Free Chips' || COALESCE(' From ' || p_from, '') || ' Are Now Unlocked.'
      || CASE WHEN v_held > 0 THEN ' The ' || trim_scale(v_held)::text || ' You Won With Your Promo Chips Unlocks After ' || trim_scale(v_x)::text
           || 'x That In Fees, ' || trim_scale(round(v_held * v_x, 2))::text || ' In All.' ELSE '' END;
  END IF;
  RETURN 'Pay ' || trim_scale(p_fees)::text || ' More In Fees To Cash Out The Rest Of Your Free Chips'
    || CASE WHEN v_held > 0 THEN ', Then ' || trim_scale(round(v_held * v_x, 2))::text || ' To Cash Out The ' || trim_scale(v_held)::text || ' You Won With Them' ELSE '' END || '.';
END
$fn$;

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
         WHERE u.step NOT IN ('final', 'winnings') AND u.unlocked_at>=lo AND u.unlocked_at<hi) n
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

CREATE OR REPLACE FUNCTION public.fn_ca_accept_terms_revision(p_user_id uuid, p_terms_revision text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  c_accepted CONSTANT text[] := ARRAY['2026-12-23-18f2aacce0a36ac0', '2026-12-24-8dec828dc0465029', '2026-12-25-b78e4875a8dde5a0', '2026-12-26-9e0915088af3e27f'];
  accepted_at timestamptz;
  revision text;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'terms_acceptance_service_role_required' USING ERRCODE = '42501';
  END IF;
  IF p_user_id IS NULL OR p_terms_revision IS NULL OR array_position(c_accepted, p_terms_revision) IS NULL THEN
    RAISE EXCEPTION 'current_terms_revision_required' USING ERRCODE = '22023';
  END IF;
  SELECT p.club_arena_tos_accepted_at, p.club_arena_tos_revision
    INTO accepted_at, revision
    FROM public.profiles p
   WHERE p.id = p_user_id
     FOR NO KEY UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'terms_acceptance_profile_missing' USING ERRCODE = 'P0002';
  END IF;
  IF array_position(c_accepted, revision) > array_position(c_accepted, p_terms_revision) THEN
    RAISE EXCEPTION 'current_terms_revision_required' USING ERRCODE = '22023';
  END IF;
  IF revision IS DISTINCT FROM p_terms_revision OR accepted_at IS NULL OR NOT isfinite(accepted_at) THEN
    UPDATE public.profiles
       SET club_arena_tos_accepted_at = clock_timestamp(),
           club_arena_tos_revision = p_terms_revision
     WHERE id = p_user_id
     RETURNING club_arena_tos_accepted_at, club_arena_tos_revision INTO accepted_at, revision;
  END IF;
  RETURN jsonb_build_object('termsRevision', revision, 'acceptedAt', accepted_at);
END
$function$;

REVOKE ALL ON FUNCTION public.fn_ca_promo_unlock_parts(numeric) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fn_ca_promo_unlock_progress(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fn_ca_promo_fees_spent(uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.fn_ca_promo_unlock_is_due(uuid, uuid, boolean) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.fn_ca_promo_unlock_paid(uuid, uuid, boolean) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION smarter_private.promo_rule_words(text, uuid, uuid, uuid[], text, numeric, numeric) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.fn_ca_promo_play_through_summary(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_promo_play_through_summary(uuid, uuid) TO service_role;
REVOKE ALL ON FUNCTION public.fn_ca_promo_daily_digest(date) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_promo_daily_digest(date) TO service_role;
REVOKE ALL ON FUNCTION public.fn_ca_accept_terms_revision(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_accept_terms_revision(uuid, text) TO service_role;

-- @probe-exempt: public.fn_ca_promo_unlock_paid and the functions it reads move real promos; tests/promo-unlock-rules.law.test.ts plays them
-- @probe-exempt: public.fn_ca_promo_unlock_parts tests/promo-unlock-rules.law.test.ts
-- @probe-exempt: public.fn_ca_promo_unlock_progress tests/promo-unlock-rules.law.test.ts
-- @probe-exempt: public.fn_ca_promo_fees_spent tests/promo-unlock-rules.law.test.ts
-- @probe-exempt: public.fn_ca_promo_unlock_is_due tests/promo-unlock-rules.law.test.ts
-- @probe-exempt: public.fn_ca_promo_daily_digest tests/promo-unlock-rules.law.test.ts
-- @probe-exempt: public.fn_ca_accept_terms_revision tests/promo-unlock-rules.law.test.ts
-- @probe-exempt: smarter_private.promo_rule_words tests/promo-unlock-rules.law.test.ts
-- @probe-for: public.fn_ca_promo_play_through_summary
DO $probe$
DECLARE r record;
BEGIN
  SELECT g.club_id, g.user_id INTO r FROM public.ca_promo_play_through_grants g WHERE g.closed_at IS NULL LIMIT 1;
  IF FOUND THEN PERFORM public.fn_ca_promo_play_through_summary(r.club_id, r.user_id); END IF;
END $probe$;

COMMIT;
