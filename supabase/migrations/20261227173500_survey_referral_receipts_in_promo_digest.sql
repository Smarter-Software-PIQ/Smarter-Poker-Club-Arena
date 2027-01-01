-- 2026-12-27: Validate 'Player Survey Referral: 10 Chips' against its own
-- receipt table (public.player_survey_referral_chip_awards) in
-- public.fn_sp_digest_promo_chips(date), instead of flagging multi-referee
-- players as "automated promo paid twice".
--
-- Root cause (Dec 26, 2026): kingfish referred two distinct players who
-- completed the Player Survey (referees 88929a60 and b93559cd), each backed
-- by its own row in public.player_survey_referral_chip_awards (PK referee_id)
-- and distinct op_id. dup_auto only exempted 'Midway Verified Club Referral',
-- so any player referring 2+ friends to the Player Survey triggered a false
-- duplicate_automated_promo violation.
--
-- Fix: exempt 'Player Survey Referral: 10 Chips' from dup_auto and add
-- survey_referral_violations verifying every disbursement has a matching
-- (op_id, referrer_id) receipt in public.player_survey_referral_chip_awards
-- and no op_id is paid more than once.
--
-- @replaces-md5: public.fn_sp_digest_promo_chips(date)=d110535d8815e3d236730620cb14d569
-- @probe-for: public.fn_sp_digest_promo_chips
-- @live-proof: SELECT (public.fn_sp_digest_promo_chips(date '2026-12-26') ->> 'violation_count') = '0' AND md5(pg_get_functiondef('public.fn_sp_digest_promo_chips(date)'::regprocedure)) = 'ba4dc3fb0fca2da72efc36b172c7d45c'

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $edit_promo_rule$
DECLARE
  v_def text;
  v_acl aclitem[];
  v_old_dup text;
  v_new_dup text;
  v_old_cte text;
  v_new_cte text;
  v_old_union text;
  v_new_union text;
BEGIN
  v_def := pg_get_functiondef('public.fn_sp_digest_promo_chips(date)'::regprocedure);
  SELECT p.proacl INTO v_acl
    FROM pg_proc p
   WHERE p.oid = 'public.fn_sp_digest_promo_chips(date)'::regprocedure;

  v_old_dup := $q$       AND d.notes IS DISTINCT FROM 'Midway Verified Club Referral'$q$;
  v_new_dup := $q$       -- SURVEY_REFERRAL_RECEIPT_INTEGRITY_20261227: 'Player Survey Referral: 10 Chips'
       -- is a per-referee reward backed by public.player_survey_referral_chip_awards
       -- (PRIMARY KEY referee_id), validated in survey_referral_violations below.
       AND d.notes IS DISTINCT FROM 'Midway Verified Club Referral'
       AND d.notes IS DISTINCT FROM 'Player Survey Referral: 10 Chips'$q$;

  v_old_cte := $q$  ), violations AS ($q$;
  v_new_cte := $q$  ), survey_referral_violations AS (
    -- Every 'Player Survey Referral: 10 Chips' disbursement must match a receipt
    -- in public.player_survey_referral_chip_awards by op_id and referrer_id.
    SELECT d.to_user_id, d.club_id, round(sum(d.amount), 2) AS amount, max(d.created_at) AS created_at,
           format('Player Survey Referral: 10 Chips paid %s time(s) without a verified survey referral receipt', count(*)) AS detail
      FROM public.chip_transactions d
     WHERE d.transaction_type = 'promo_disbursement' AND d.from_user_id IS NULL AND d.to_user_id IS NOT NULL
       AND d.notes = 'Player Survey Referral: 10 Chips'
       AND d.created_at >= v_s AND d.created_at < v_e
       AND NOT EXISTS (
         SELECT 1 FROM public.player_survey_referral_chip_awards r
          WHERE r.op_id::text = d.metadata ->> 'op_id'
            AND r.referrer_id = d.to_user_id
       )
     GROUP BY d.to_user_id, d.club_id
    UNION ALL
    -- Same survey referral receipt (op_id) paid more than once.
    SELECT d.to_user_id, d.club_id, round(sum(d.amount), 2) AS amount, max(d.created_at) AS created_at,
           format('Player Survey Referral: 10 Chips paid %s times for the same referral receipt', count(*)) AS detail
      FROM public.chip_transactions d
     WHERE d.transaction_type = 'promo_disbursement' AND d.from_user_id IS NULL AND d.to_user_id IS NOT NULL
       AND d.notes = 'Player Survey Referral: 10 Chips'
       AND EXISTS (
         SELECT 1 FROM public.chip_transactions t
          WHERE t.transaction_type = 'promo_disbursement' AND t.from_user_id IS NULL
            AND t.to_user_id = d.to_user_id
            AND t.notes = 'Player Survey Referral: 10 Chips'
            AND t.metadata ->> 'op_id' IS NOT DISTINCT FROM d.metadata ->> 'op_id'
            AND t.created_at >= v_s AND t.created_at < v_e
       )
     GROUP BY d.to_user_id, d.club_id, d.metadata ->> 'op_id'
    HAVING count(*) > 1
  ), violations AS ($q$;

  v_old_union := $q$    UNION ALL
    SELECT 'duplicate_automated_promo', z.to_user_id, z.club_id, z.amount, z.created_at, z.detail
      FROM referral_violations z
  ),$q$;
  v_new_union := $q$    UNION ALL
    SELECT 'duplicate_automated_promo', z.to_user_id, z.club_id, z.amount, z.created_at, z.detail
      FROM referral_violations z
    UNION ALL
    SELECT 'duplicate_automated_promo', s.to_user_id, s.club_id, s.amount, s.created_at, s.detail
      FROM survey_referral_violations s
  ),$q$;

  IF (length(v_def) - length(replace(v_def, v_old_dup, ''))) / length(v_old_dup) <> 1 THEN
    RAISE EXCEPTION 'survey-referral-receipts-20261227: dup_auto referral filter is not written exactly once';
  END IF;
  IF (length(v_def) - length(replace(v_def, v_old_cte, ''))) / length(v_old_cte) <> 1 THEN
    RAISE EXCEPTION 'survey-referral-receipts-20261227: violations CTE header is not written exactly once';
  END IF;
  IF (length(v_def) - length(replace(v_def, v_old_union, ''))) / length(v_old_union) <> 1 THEN
    RAISE EXCEPTION 'survey-referral-receipts-20261227: referral_violations union is not written exactly once';
  END IF;

  v_def := replace(v_def, v_old_dup, v_new_dup);
  v_def := replace(v_def, v_old_cte, v_new_cte);
  v_def := replace(v_def, v_old_union, v_new_union);

  EXECUTE v_def;

  v_def := pg_get_functiondef('public.fn_sp_digest_promo_chips(date)'::regprocedure);
  IF strpos(v_def, 'SURVEY_REFERRAL_RECEIPT_INTEGRITY_20261227') = 0
     OR strpos(v_def, 'survey_referral_violations') = 0 THEN
    RAISE EXCEPTION 'survey-referral-receipts-20261227: fn_sp_digest_promo_chips did not take the new clauses';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_proc p
     WHERE p.oid = 'public.fn_sp_digest_promo_chips(date)'::regprocedure
       AND p.proacl IS NOT DISTINCT FROM v_acl
  ) THEN
    RAISE EXCEPTION 'survey-referral-receipts-20261227: grants changed on fn_sp_digest_promo_chips';
  END IF;
END $edit_promo_rule$;

-- @probe-for: public.fn_sp_digest_promo_chips
DO $probe$
DECLARE
  v_res jsonb;
BEGIN
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
  PERFORM set_config('request.jwt.claim.role', 'service_role', true);
  BEGIN
    v_res := public.fn_sp_digest_promo_chips('2020-01-01'::date);
    IF jsonb_typeof(v_res -> 'violations') IS DISTINCT FROM 'array'
       OR COALESCE((v_res ->> 'violation_count')::integer, -1) <> 0 THEN
      RAISE EXCEPTION 'survey-referral-receipts-20261227: fn_sp_digest_promo_chips(2020-01-01) returned %', left(v_res::text, 300);
    END IF;
    RAISE EXCEPTION 'probe-unwind';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM <> 'probe-unwind' THEN
      RAISE;
    END IF;
  END;
END $probe$;

DO $post$
DECLARE r record;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('public.fn_sp_digest_promo_chips(date)', 'ba4dc3fb0fca2da72efc36b172c7d45c')
  ) AS installed(signature, post) LOOP
    IF md5(pg_get_functiondef(r.signature::regprocedure)) IS DISTINCT FROM r.post THEN
      RAISE EXCEPTION 'survey-referral-receipts-20261227: post-image mismatch on %: %', r.signature,
        md5(pg_get_functiondef(r.signature::regprocedure));
    END IF;
  END LOOP;
END $post$;

COMMIT;
