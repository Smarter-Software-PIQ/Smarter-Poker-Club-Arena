-- A rolling seven-day limit on agent sends was also applied to play.
-- The existing entry, stake and table funding guards all define zero as
-- unlimited. Keep the transfer controls and promo custody ledger intact.
-- @replaces-md5: public.fn_ca_promo_send_play_notices(integer)=dd53df37695e3404ad65ef2b45da31a0
-- @replaces-md5: public.fn_ca_accept_terms_revision(uuid,text)=6e107f02fbb5c97559f429ed9e0afe27
-- @live-proof: EXISTS (SELECT 1 FROM public.ca_promo_only_policy WHERE id AND promo_max_tournament_entry = 0 AND promo_only_max_big_blind = 0) AND EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.ca_promo_only_policy'::regclass AND conname = 'promo_play_is_unlimited' AND convalidated) AND position('2026-12-30-32230ede92f20add' in pg_get_functiondef('public.fn_ca_accept_terms_revision(uuid,text)'::regprocedure)) > 0 AND position('Promo Fee Target Reached' in pg_get_functiondef('public.fn_ca_promo_send_play_notices(integer)'::regprocedure)) > 0

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

CREATE OR REPLACE FUNCTION public.fn_ca_promo_send_play_notices(p_limit integer DEFAULT 50)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_now timestamptz := clock_timestamp();
  v_limit integer := LEAST(GREATEST(COALESCE(p_limit, 50), 1), 200);
  v_from timestamptz;
  v_days integer;
  v_lift numeric := public.fn_ca_promo_cap_lift_deposit();
  v_id uuid;
  v_sent integer := 0;
  v_title text;
  v_body text;
  v_link text;
  v_claim jsonb;
  r record;
BEGIN
  IF NOT public.fn_caller_is_engine() THEN
    RAISE EXCEPTION 'service_role_required' USING ERRCODE = '42501';
  END IF;
  SELECT s.promo_unplayed_counts_from, s.promo_unplayed_return_days
    INTO v_from, v_days FROM public.ca_promo_only_policy s WHERE s.id;
  IF v_from IS NULL OR v_now < v_from THEN RETURN 0; END IF;

  FOR r IN
    WITH people AS NOT MATERIALIZED (
      SELECT p.id FROM public.profiles p
       WHERE NOT COALESCE(p.is_horse, false)
         -- Someone who asked for a break from playing is never asked to play.
         AND NOT EXISTS (SELECT 1 FROM public.responsible_gaming_limits x
                          WHERE x.user_id = p.id AND GREATEST(x.self_excluded_until, x.cooling_off_until) > v_now)
    ), waiting AS (
      SELECT g.club_id, g.user_id, d.due_at::date AS due_day, sum(g.amount) AS amount, min(d.due_at) AS due_at
        FROM public.ca_promo_play_through_grants g
        JOIN people p ON p.id = g.user_id
        CROSS JOIN LATERAL (SELECT public.fn_ca_promo_unplayed_due_at(g.id) AS due_at OFFSET 0) d
       WHERE g.closed_at IS NULL AND g.remaining = g.amount AND g.granted_at >= v_from
         AND g.source_kind IN ('union_promo', 'club_promo', 'agent_promo')
         AND d.due_at > v_now AND d.due_at <= v_now + interval '2 days'
       GROUP BY 1, 2, 3
    ), gone AS (
      SELECT g.club_id, g.user_id, g.closed_at::date AS due_day, sum(g.amount) AS amount, max(g.closed_at) AS due_at
        FROM public.ca_promo_play_through_grants g
        JOIN people p ON p.id = g.user_id
       WHERE g.closed_at > v_now - interval '1 day' AND g.close_reason = 'returned' AND g.close_note LIKE '%: unplayed:%'
       GROUP BY 1, 2, 3
    ), unlocked AS MATERIALIZED (
      SELECT g.club_id, g.user_id, sum(u.chips) AS amount
        FROM public.ca_promo_unlock_receipts u
        JOIN public.ca_promo_play_through_grants g ON g.id = u.grant_id
        JOIN people p ON p.id = g.user_id
       WHERE u.unlocked_at > v_now - interval '3 days' AND u.unlocked_at >= v_from
       GROUP BY 1, 2 HAVING sum(u.chips) >= 1
    ), granted AS MATERIALIZED (
      SELECT g.club_id, g.user_id, sum(g.amount) AS promo
        FROM public.ca_promo_play_through_grants g JOIN people p ON p.id = g.user_id
       GROUP BY 1, 2
    ), rich AS MATERIALIZED (
      -- MATERIALIZED, like the lists above: each deposit question reads a player's ledger, so it
      -- is asked only of the few this leaves, never of every player or every Horse.
      SELECT x.club_id, x.user_id, m.chip_balance
        FROM granted x
        JOIN public.club_members m ON m.club_id = x.club_id AND m.user_id = x.user_id AND m.chip_balance >= x.promo * 4
       WHERE v_lift > 0
    ), near AS (
      SELECT x.club_id, x.user_id, c.cap, GREATEST(c.cap - c.used, 0) AS amount
        FROM rich x
        CROSS JOIN LATERAL public.fn_ca_promo_cap_state(x.user_id) c
       WHERE public.fn_ca_promo_is_capped(x.club_id, x.user_id)
         AND c.cap > 0 AND x.chip_balance + c.used >= c.cap * 0.8
    ), said AS (
      SELECT 'first_hand_2d' AS kind,
             w.club_id || ':' || w.user_id || ':' || w.due_day AS subject, w.club_id, w.user_id, w.amount, w.due_at FROM waiting w
      UNION ALL
      SELECT 'first_hand_back', o.club_id || ':' || o.user_id || ':' || o.due_day, o.club_id, o.user_id, o.amount, o.due_at FROM gone o
      UNION ALL
      SELECT 'first_unlock', u.club_id || ':' || u.user_id, u.club_id, u.user_id, u.amount, NULL FROM unlocked u
       WHERE public.fn_ca_is_promo_only_player(u.club_id, u.user_id)
      UNION ALL
      SELECT 'cap_near', n.user_id::text, n.club_id, n.user_id, n.amount, NULL FROM near n
    )
    SELECT s.* FROM said s
     WHERE NOT EXISTS (SELECT 1 FROM public.ca_promo_rule_notices n WHERE n.kind = s.kind AND n.subject = s.subject)
     ORDER BY s.due_at NULLS LAST, s.subject LIMIT v_limit
  LOOP
    v_claim := NULL;
    IF r.kind IN ('first_unlock', 'cap_near') THEN
      -- One promotional message a player a day, whoever sends it. Told already
      -- today: he is asked about again on a later run. A deadline on chips he
      -- already holds, and that they went back, are never held up by it.
      v_claim := public.fn_promo_message_claim(r.user_id, r.kind, r.subject, 'push', true, r.club_id);
      CONTINUE WHEN (v_claim ->> 'ok')::boolean IS NOT TRUE;
    END IF;
    v_id := gen_random_uuid();
    INSERT INTO public.ca_promo_rule_notices (kind, subject, user_id, notification_id)
    VALUES (r.kind, r.subject, r.user_id, v_id) ON CONFLICT DO NOTHING;
    CONTINUE WHEN NOT FOUND;
    v_link := '/hub/club-arena/wallet?club=' || r.club_id;
    v_body := regexp_replace(to_char(r.amount, 'FM999999999990.00'), '\.00$', '');
    CASE r.kind
      WHEN 'first_hand_2d' THEN
        v_title := 'Your Free Chips Go Back Soon';
        v_body := v_body || ' Free Chips Go Back On ' || to_char(r.due_at AT TIME ZONE 'America/Chicago', 'FMMonth FMDD')
          || ' Unless You Play One Hand Or Event First.';
        v_link := '/hub/club-arena/clubs/' || r.club_id;
      WHEN 'first_hand_back' THEN
        v_title := 'Your Free Chips Went Back';
        v_body := v_body || ' Free Chips Went Back Because They Were Not Played Within ' || v_days || ' Days.';
      WHEN 'first_unlock' THEN
        v_title := 'Promo Fee Target Reached';
        v_body := 'You Paid The Fees On ' || v_body || ' Free Chips. Check Your Cashier For Your Cashout Balance.';
      ELSE
        v_title := 'You Are Close To Your Cashout Limit';
        v_body := 'You Can Cash Out ' || v_body || ' More Chips From Free Play. Once You Have Deposited '
          || trim(to_char(v_lift, 'FM999999')) || ' Chips, That Limit Ends.';
    END CASE;
    INSERT INTO public.notifications (id, user_id, type, title, message, link, action_url, data)
    VALUES (v_id, r.user_id, 'promo_play_through', v_title, v_body, v_link, v_link,
      jsonb_build_object('club_id', r.club_id, 'milestone', r.kind, 'amount', r.amount, 'expires_at', r.due_at));
    IF v_claim IS NOT NULL THEN
      PERFORM public.fn_promo_message_finish((v_claim ->> 'id')::uuid, 'push', 'sent');
    END IF;
    v_sent := v_sent + 1;
  END LOOP;
  RETURN v_sent;
END;
$function$;
REVOKE ALL ON FUNCTION public.fn_ca_promo_send_play_notices(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_promo_send_play_notices(integer) TO service_role;

-- The acceptance endpoint translates current_terms_revision_required into
-- "Terms have changed. Refresh Club Arena" for PlayersLockedOutByTerms.
-- Preserve every earlier revision for clients still serving the old terms.
CREATE OR REPLACE FUNCTION public.fn_ca_accept_terms_revision(p_user_id uuid, p_terms_revision text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  c_accepted CONSTANT text[] := ARRAY[
    '2026-12-23-18f2aacce0a36ac0',
    '2026-12-24-8dec828dc0465029',
    '2026-12-25-b78e4875a8dde5a0',
    '2026-12-26-c88157f0fe748ea6',
    '2026-12-27-933ec00bf051248d',
    '2026-12-28-c47fc49f60793053',
    '2026-12-29-ca4c1f3f27a805e6',
    '2026-12-30-32230ede92f20add'
  ];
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
END;
$function$;
REVOKE ALL ON FUNCTION public.fn_ca_accept_terms_revision(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_accept_terms_revision(uuid, text) TO service_role;

-- @probe-for: public.fn_ca_promo_send_play_notices
-- @probe-exempt: public.fn_ca_accept_terms_revision writes a real player's agreement; tests/the-promo-limit-is-one-number.law.test.ts exercises the acceptance on isolated PostgreSQL
DO $probe$
BEGIN
  PERFORM public.fn_ca_promo_send_play_notices(1);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

ALTER TABLE public.ca_promo_only_policy
  ALTER COLUMN promo_max_tournament_entry SET DEFAULT 0,
  ALTER COLUMN promo_only_max_big_blind SET DEFAULT 0;

INSERT INTO public.ca_promo_only_policy (id) VALUES (true)
ON CONFLICT (id) DO UPDATE SET promo_max_tournament_entry = 0, promo_only_max_big_blind = 0;

ALTER TABLE public.ca_promo_only_policy ADD CONSTRAINT promo_play_is_unlimited
  CHECK (promo_max_tournament_entry = 0 AND promo_only_max_big_blind = 0) NOT VALID;
ALTER TABLE public.ca_promo_only_policy VALIDATE CONSTRAINT promo_play_is_unlimited;

COMMIT;
