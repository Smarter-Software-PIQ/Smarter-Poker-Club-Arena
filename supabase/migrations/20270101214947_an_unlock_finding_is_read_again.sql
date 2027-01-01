-- 20270101214947_an_unlock_finding_is_read_again.sql
--
-- A PROMO UNLOCK FINDING IS READ AGAIN BEFORE HE HEARS OF IT (2027-01-01).
-- WHY THE 7.44 OF DECEMBER 30 WAS SENT. Nothing could read that check a second time, so the
-- door sent it on one reading. The recount has told its own rule from missing chips since
-- 20261230232826, and that morning's finding is a warning now. What was left: when its
-- comparison fails once, it files the same critical, and that went out at once.
-- NOW the door reads the recount and its comparison again, out of the installed recount, for
-- the player and the days of the finding. Every fee on a raw record: nothing is missing and
-- the agents keep it. A fee without one, or a second failure: sent. The limit is unchanged.
--
-- It follows 20270101190500, which changes the same two functions.
--
-- @replaces-md5: smarter_private.ca_money_second_look_after(text,jsonb)=3f08ee56afbb8aeccc55319022d144ec
-- @replaces-md5: smarter_private.ca_money_finding_read(public.ca_drift_incidents)=c217817ef4c5bb4e164de02df01678fc
-- @live-proof: md5(pg_get_functiondef('smarter_private.ca_money_second_look_after(text,jsonb)'::regprocedure)) = 'f7018f0780dab418a629820812759dc4'
-- @live-proof: md5(pg_get_functiondef('smarter_private.ca_money_finding_read(public.ca_drift_incidents)'::regprocedure)) = 'f88f6d9441ac3c34bc959069ac9f12d4'

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $pre$
DECLARE r record;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('smarter_private.ca_money_second_look_after(text,jsonb)', '3f08ee56afbb8aeccc55319022d144ec'),
    ('smarter_private.ca_money_finding_read(public.ca_drift_incidents)', 'c217817ef4c5bb4e164de02df01678fc')
  ) AS installed(signature, body) LOOP
    IF md5(pg_get_functiondef(r.signature::regprocedure)) IS DISTINCT FROM r.body THEN
      RAISE EXCEPTION 'AN_UNLOCK_FINDING_IS_READ_AGAIN_20270101: pre-image drift on %: %', r.signature, md5(pg_get_functiondef(r.signature::regprocedure));
    END IF;
  END LOOP;
END
$pre$;

CREATE FUNCTION pg_temp.ca_unlock_subst(p_signature regprocedure, p_old text[], p_new text[])
RETURNS void LANGUAGE plpgsql AS $h$
DECLARE
  v_def text := pg_get_functiondef(p_signature);
BEGIN
  FOR i IN 1..array_length(p_old, 1) LOOP
    IF (length(v_def) - length(replace(v_def, p_old[i], ''))) / length(p_old[i]) <> 1 THEN
      RAISE EXCEPTION 'AN_UNLOCK_FINDING_IS_READ_AGAIN_20270101: anchor % of % is not there once', i, p_signature;
    END IF;
    v_def := replace(v_def, p_old[i], p_new[i]);
  END LOOP;
  EXECUTE v_def;
END $h$;

SELECT pg_temp.ca_unlock_subst('smarter_private.ca_money_second_look_after(text,jsonb)'::regprocedure,
  ARRAY[$o1$    WHEN p_source = 'money-alert-drill' THEN interval '30 seconds'
$o1$],
  ARRAY[$n1$    WHEN p_source = 'money-alert-drill' THEN interval '30 seconds'
    WHEN p_source = 'promo_job:unlock_recount' AND p_metadata ?& ARRAY['user_id', 'player_club', 'pool_from', 'last_unlock', 'fees_claimed', 'fees_spent'] THEN interval '30 seconds'
$n1$]);
REVOKE ALL ON FUNCTION smarter_private.ca_money_second_look_after(text, jsonb) FROM PUBLIC, anon, authenticated;

SELECT pg_temp.ca_unlock_subst('smarter_private.ca_money_finding_read(public.ca_drift_incidents)'::regprocedure,
  ARRAY[$o1$  v_call text[];
$o1$, $o2$  RETURN jsonb_build_object('state', 'unreadable', 'why', 'nothing reads this check again');$o2$],
  ARRAY[$n1$  v_call text[];
  v_fees numeric;
  v_claimed numeric;
  v_spent numeric;
  v_unlock numeric;
  v_unproven numeric;
  v_gap numeric;
$n1$, $n2$  IF p_inc.source = 'promo_job:unlock_recount' THEN
    -- The recount and its comparison, read from the installed recount, for the
    -- player and the days of the finding. A fee that was posted after it counts.
    SELECT replace(replace(replace(replace(t.total, 'r.club_id', '$1'), 'r.user_id', '$2'), 'r.pool_from', '$3'), 'r.last_at', '$4'),
           replace(replace(replace(replace(t.compared, 'r.club_id', '$1'), 'r.user_id', '$2'), 'r.pool_from', '$3'), 'r.last_at', '$4')
      INTO v_sql, v_check
      FROM (SELECT (regexp_match(p.prosrc, '(SELECT COALESCE\(\(SELECT sum\(a\.rake_amount\).*?)\s+INTO v_fees;'))[1] AS total,
                   (regexp_match(p.prosrc, '(WITH paid AS MATERIALIZED.*?)\s+INTO v_payer, v_unproven, v_gap, v_charges;'))[1] AS compared
              FROM pg_proc p WHERE p.oid = 'public.fn_ca_promo_recount_unlocks(integer)'::regprocedure) t;
    IF v_sql IS NULL OR v_check IS NULL THEN RETURN jsonb_build_object('state', 'unreadable', 'why', 'the recount no longer reads this way'); END IF;
    v_claimed := (p_inc.metadata ->> 'fees_claimed')::numeric;
    v_spent := (p_inc.metadata ->> 'fees_spent')::numeric;
    EXECUTE v_sql INTO v_fees USING (p_inc.metadata ->> 'player_club')::uuid, (p_inc.metadata ->> 'user_id')::uuid,
      (p_inc.metadata ->> 'pool_from')::timestamptz, (p_inc.metadata ->> 'last_unlock')::timestamptz;
    v_amount := greatest(v_spent, v_claimed) - v_fees;
    IF v_amount < 0.01 THEN RETURN jsonb_build_object('state', 'gone'); END IF;
    EXECUTE v_check INTO v_unlock, v_unproven, v_gap, v_rows USING (p_inc.metadata ->> 'player_club')::uuid, (p_inc.metadata ->> 'user_id')::uuid,
      (p_inc.metadata ->> 'pool_from')::timestamptz, (p_inc.metadata ->> 'last_unlock')::timestamptz;
    -- The five things the recount itself asks before it calls the difference its own rule.
    IF COALESCE(v_spent < v_claimed + 0.01 AND v_unlock > v_claimed - 0.01 AND v_unproven < 0.01
                AND abs(v_gap - (v_unlock - v_fees)) < 0.01 AND v_rows IS NOT NULL, false) THEN
      RETURN jsonb_build_object('state', 'stands', 'amount', 0, 'why', 'every fee behind this unlock is on a raw record, and only the rule of the recount is behind');
    END IF;
    RETURN jsonb_build_object('state', 'stands', 'amount', v_amount);
  END IF;

  RETURN jsonb_build_object('state', 'unreadable', 'why', 'nothing reads this check again');$n2$]);
REVOKE ALL ON FUNCTION smarter_private.ca_money_finding_read(public.ca_drift_incidents) FROM PUBLIC, anon, authenticated;

-- @probe-for: smarter_private.ca_money_second_look_after
-- @probe-for: smarter_private.ca_money_finding_read
DO $probe$
DECLARE
  v_wait interval;
  v_read jsonb;
BEGIN
  v_wait := smarter_private.ca_money_second_look_after('promo_job:unlock_recount', '{"user_id": 1, "player_club": 1, "pool_from": 1, "last_unlock": 1, "fees_claimed": 1, "fees_spent": 1}');
  -- Nobody, in a day long ago: one chip claimed, no fee and no record.
  v_read := smarter_private.ca_money_finding_read(jsonb_populate_record(NULL::public.ca_drift_incidents, jsonb_build_object('source', 'promo_job:unlock_recount',
    'metadata', jsonb_build_object('user_id', gen_random_uuid(), 'player_club', gen_random_uuid(), 'pool_from', '2020-01-01T00:00:00Z', 'last_unlock', '2020-01-02T00:00:00Z', 'fees_claimed', 1, 'fees_spent', 0))));
  IF v_wait IS NULL OR v_read ->> 'state' IS DISTINCT FROM 'stands' OR (v_read ->> 'amount')::numeric IS DISTINCT FROM 1 THEN
    RAISE EXCEPTION 'an unlock without a fee is not read as missing: % %', v_wait, v_read;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

DO $post$
DECLARE r record;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('smarter_private.ca_money_second_look_after(text,jsonb)', 'f7018f0780dab418a629820812759dc4'),
    ('smarter_private.ca_money_finding_read(public.ca_drift_incidents)', 'f88f6d9441ac3c34bc959069ac9f12d4')
  ) AS installed(signature, body) LOOP
    IF md5(pg_get_functiondef(r.signature::regprocedure)) IS DISTINCT FROM r.body THEN
      RAISE EXCEPTION 'AN_UNLOCK_FINDING_IS_READ_AGAIN_20270101: post-image mismatch on %: %', r.signature, md5(pg_get_functiondef(r.signature::regprocedure));
    END IF;
  END LOOP;
END
$post$;

COMMIT;
