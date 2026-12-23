-- 20261223131443_the_reward_report_judges_by_the_terms_in_force.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- WHAT THIS CHANGES, AND WHY:
--
-- The Reward Integrity report (public.reward_integrity_snapshot_v1, read by the World
-- Hub page /hub/admin/diamond-liability and by nothing else: no cron, digest or push)
-- judged a mission as right only at 4 diamonds and a month only against 3,300 / 4,500.
-- 20261223045500 changes the amounts from 2026-12-24 and 20261223065439 replaced the
-- caps, so every correct payment from that date would have been reported as wrong, and
-- the new check-in payments were not looked at.
--
-- It now holds no amount and no limit. Each payment is judged by the terms in force on
-- the date it was earned:
--   missions and check-ins  smarter_private.daily_v1_reward_terms, at the member's streak
--                           day and the rate they held when paid (a VIP, or a player on
--                           the free week once 20261223065216 is installed)
--   the activity cap        smarter_private.diamond_activity_terms, for each of the last
--                           30 dates: the date, the 30 dates ending on it, and social
--   the December 6 and 7 cases  the mission amount of their own date
-- One check is added, checkin_receipts. Every other check, key and field is unchanged,
-- including capBasis, whose exact text the World Hub requires. monthlyCap is now the
-- 30-date limit in force. The 100 in the four closed streak cases stays: it is the
-- settled receipt of an achievement, which has no terms.
--
-- LOCKS: none on any table. One body is replaced, three private helpers are created.
-- MONEY: reads only. Nothing is paid, corrected or recorded.
-- INSTALLS AFTER 20261223065439, which it refuses without.
-- ROLLBACK: a new migration restoring the former body.
--
-- @replaces-md5: smarter_private.reward_integrity_snapshot_at_v1(timestamp with time zone,text[],text[])=ab36fd00d81344992e856bb6e382b13f
-- @live-proof: md5(pg_get_functiondef('smarter_private.reward_integrity_snapshot_at_v1(timestamptz,text[],text[])'::regprocedure)) = 'abb29c2137d504c3869b172b12e4861d'
-- @live-proof: NOT has_function_privilege('service_role','smarter_private.reward_integrity_snapshot_at_v1(timestamptz,text[],text[])','EXECUTE') AND NOT has_function_privilege('authenticated','smarter_private.diamond_activity_over_cap(timestamptz)','EXECUTE') AND NOT has_function_privilege('authenticated','public.reward_integrity_snapshot_v1(text[],text[])','EXECUTE')

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '30s';

DO $pre$
BEGIN
 IF to_regprocedure('smarter_private.diamond_activity_terms_on(date)') IS NULL
    OR to_regprocedure('smarter_private.daily_v1_amount(uuid,text,date,boolean)') IS NULL THEN
  RAISE EXCEPTION 'Install 20261223045500 and 20261223065439 first: the terms this report judges by are not here';
 END IF;
 IF md5(pg_get_functiondef('smarter_private.reward_integrity_snapshot_at_v1(timestamptz,text[],text[])'::regprocedure))
    IS DISTINCT FROM 'ab36fd00d81344992e856bb6e382b13f' THEN
  RAISE EXCEPTION 'Review the installed reward report before replacing it';
 END IF;
END $pre$;

-- The rate a member held when a payment was made: the receipt says who was a VIP, and a player on the
-- free first week is paid at the VIP rate without being one (20261223065216). NULL: no evidence.
CREATE FUNCTION smarter_private.reward_paid_as_vip(u uuid, receipt jsonb, paid_at timestamptz) RETURNS boolean
LANGUAGE plpgsql STABLE SET search_path='' AS $rate$
DECLARE member boolean := CASE WHEN jsonb_typeof(receipt->'is_vip')='boolean' THEN (receipt->>'is_vip')::boolean END;
 on_week boolean := false;
BEGIN
 IF member IS TRUE THEN RETURN true; END IF;
 IF to_regprocedure('public.fn_vip_trial_window(uuid)') IS NOT NULL THEN
  EXECUTE 'SELECT EXISTS(SELECT FROM public.fn_vip_trial_window($1) w WHERE w.started_at<=$2 AND w.ends_at>$2)'
   INTO on_week USING u, paid_at;
 END IF;
 RETURN CASE WHEN on_week THEN true ELSE member END;
END $rate$;

-- Is this what the terms in force on date d owed: the amount for that kind, streak day and rate, or
-- what was left of the member's programme limits when it was paid. A staff correction can be written
-- into an earlier date afterwards, so the room is worked out with and without corrections.
CREATE FUNCTION smarter_private.daily_v1_paid_right(u uuid, kind text, d date, paid bigint, paid_at timestamptz, receipt jsonb)
RETURNS boolean LANGUAGE sql STABLE SET search_path='' AS $right$
 WITH rate AS MATERIALIZED (
  SELECT coalesce(smarter_private.reward_paid_as_vip(u,receipt,paid_at),false) AS vip
 ), owed AS (
  SELECT smarter_private.daily_v1_amount(u,kind,d,rate.vip) AS full_amount,
         CASE WHEN rate.vip THEN t.daily_limit_vip ELSE t.daily_limit END AS per_day,
         CASE WHEN rate.vip THEN t.window7_limit_vip ELSE t.window7_limit END AS per_week,
         CASE WHEN rate.vip THEN t.window30_limit_vip ELSE t.window30_limit END AS per_month
  FROM rate, smarter_private.daily_v1_terms(d) t
 ), before AS (
  SELECT j.reward_date,j.diamonds,coalesce(j.funding_reason,'')='staff_correction' AS corrected
  FROM smarter_private.daily_v1_days j
  WHERE j.user_id=u AND j.reward_date BETWEEN d-29 AND d AND j.diamonds>0
   AND (j.reward_date<d OR EXISTS (SELECT FROM public.diamond_transactions w
    WHERE (j.lane='missions') IS DISTINCT FROM (kind='mission') AND w.created_at<=paid_at
     AND w.reference_id=CASE kind WHEN 'mission' THEN 'daily_v1_checkin:' ELSE 'challenge_claim:daily_v1_mission:' END||u||':'||d))
 ), room AS (
  SELECT least(o.per_day-coalesce(sum(b.diamonds) FILTER (WHERE b.reward_date=d),0),
               o.per_month-coalesce(sum(b.diamonds),0),
               o.per_week-coalesce(sum(b.diamonds) FILTER (WHERE b.reward_date>=d-6),0)) AS left_over
  FROM owed o CROSS JOIN (VALUES (true),(false)) AS counted(corrections)
  LEFT JOIN before b ON counted.corrections OR NOT b.corrected
  GROUP BY counted.corrections,o.per_day,o.per_week,o.per_month
 )
 SELECT coalesce(paid>0 AND EXISTS (SELECT FROM owed o, room r WHERE paid=least(o.full_amount,r.left_over)),false);
$right$;

-- Every date of the last 30 on which somebody was paid more than the activity terms in force on it
-- allow their rate: over_cap true, or NULL when nothing says which rate they held.
CREATE FUNCTION smarter_private.diamond_activity_over_cap(p_now timestamptz)
RETURNS TABLE(user_id uuid, earned_on date, over_cap boolean) LANGUAGE sql STABLE SET search_path='' AS $over$
 WITH bounds AS (SELECT (p_now AT TIME ZONE 'America/Chicago')::date AS today
 ), terms AS MATERIALIZED (
  SELECT g.at::date AS d,t.* FROM bounds, generate_series(bounds.today-29,bounds.today,interval '1 day') g(at)
  CROSS JOIN LATERAL smarter_private.diamond_activity_terms_on(g.at::date) t WHERE t.version IS NOT NULL
 ), dated AS (
  SELECT a.user_id,a.earned_on,sum(a.awarded) AS on_date,coalesce(sum(a.awarded) FILTER (WHERE a.kind='social'),0) AS social
  FROM smarter_private.diamond_activity_days a, bounds WHERE a.earned_on BETWEEN bounds.today-58 AND bounds.today
  GROUP BY a.user_id,a.earned_on
 ), rolled AS (
  SELECT x.*,sum(x.on_date) OVER (PARTITION BY x.user_id ORDER BY x.earned_on RANGE BETWEEN interval '29 days' PRECEDING AND CURRENT ROW) AS in_window
  FROM dated x
 ), beyond_free AS MATERIALIZED (
  SELECT r.user_id,r.earned_on,
   r.on_date>t.daily_limit_vip OR r.in_window>t.window30_limit_vip OR r.social>t.social_daily_limit AS beyond_any,
   coalesce(p.is_vip AND p.vip_tier='lifetime' AND (p.lifetime_vip_since IS NULL OR (p.lifetime_vip_since AT TIME ZONE 'America/Chicago')::date<=r.earned_on),false) AS lifetime
  FROM rolled r JOIN terms t ON t.d=r.earned_on LEFT JOIN public.profiles p ON p.id=r.user_id
  WHERE r.on_date>0 AND (r.on_date>t.daily_limit OR r.in_window>t.window30_limit OR r.social>t.social_daily_limit)
 )
 SELECT b.user_id,b.earned_on,true FROM beyond_free b WHERE b.beyond_any
 UNION ALL
 SELECT b.user_id,b.earned_on,NOT rate.vip FROM (SELECT * FROM beyond_free f WHERE NOT f.beyond_any AND NOT f.lifetime) b
 CROSS JOIN LATERAL (
  SELECT bool_or(smarter_private.reward_paid_as_vip(b.user_id,w.metadata,w.created_at)) AS vip
  FROM public.diamond_transactions w WHERE w.user_id=b.user_id AND w.amount>0
   AND w.created_at>=b.earned_on::timestamp AT TIME ZONE 'America/Chicago'
   AND w.created_at<(b.earned_on+1)::timestamp AT TIME ZONE 'America/Chicago'
 ) rate WHERE rate.vip IS NOT TRUE;
$over$;

REVOKE ALL ON FUNCTION smarter_private.reward_paid_as_vip(uuid,jsonb,timestamptz) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION smarter_private.daily_v1_paid_right(uuid,text,date,bigint,timestamptz,jsonb) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION smarter_private.diamond_activity_over_cap(timestamptz) FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION smarter_private.reward_integrity_snapshot_at_v1(p_now timestamp with time zone, p_streak_hashes text[], p_mission_hashes text[])
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  v_now timestamptz := p_now;
  v_today date := (v_now AT TIME ZONE 'America/Chicago')::date;
  v_month_start timestamptz := date_trunc('month', v_now AT TIME ZONE 'America/Chicago') AT TIME ZONE 'America/Chicago';
  v_period text := to_char(v_now AT TIME ZONE 'America/Chicago', 'YYYY-MM');
  v_since timestamptz := v_now - interval '30 days';
  v_result jsonb;
  v_historical jsonb;
  v_missions jsonb;
  v_checkins jsonb;
  -- Every amount and limit below is read from the versioned terms in force on the date it was earned.
  v_activity smarter_private.diamond_activity_terms := smarter_private.diamond_activity_terms_on((p_now AT TIME ZONE 'America/Chicago')::date);
  v_cases text;
  v_checks jsonb := '[]'::jsonb;
  v_recovery_table boolean := to_regclass('smarter_private.daily_v1_recovery_cases') IS NOT NULL;
  v_recovery_registered boolean := NULL;
BEGIN
  -- This private implementation has no client EXECUTE grants. The public
  -- service-only wrapper supplies server time. Private incident selectors are
  -- supplied by server configuration; they are never embedded in public source.
  IF p_now IS NULL OR (p_streak_hashes IS NOT NULL AND (cardinality(p_streak_hashes)<>4
    OR (SELECT count(DISTINCT h) FROM unnest(p_streak_hashes) h WHERE h ~ '^[a-f0-9]{32}$')<>4))
    OR (p_mission_hashes IS NOT NULL AND (cardinality(p_mission_hashes)<>4
    OR (SELECT count(DISTINCT h) FROM unnest(p_mission_hashes) h WHERE h ~ '^[a-f0-9]{32}$')<>4)) THEN
    RAISE EXCEPTION 'invalid internal reward snapshot input';
  END IF;
  IF to_regclass('supabase_migrations.schema_migrations') IS NOT NULL THEN
    BEGIN
      EXECUTE 'SELECT EXISTS(SELECT FROM supabase_migrations.schema_migrations WHERE version=$1)'
        INTO v_recovery_registered USING '20261207235143';
    EXCEPTION WHEN undefined_table OR undefined_column OR insufficient_privilege THEN
      v_recovery_registered := NULL;
    END;
  END IF;
  WITH profile_sample AS MATERIALIZED (
    SELECT id, username, diamonds, diamond_balance, is_vip, vip_tier, vip_expires_at
    FROM public.profiles ORDER BY id LIMIT 25001
  ), profile_totals AS (
    SELECT count(*) AS users, coalesce(sum(diamonds),0) AS diamonds,
      count(*) FILTER (WHERE diamonds IS DISTINCT FROM diamond_balance) AS mirrors,
      count(*) FILTER (WHERE diamonds < 0) AS negative
    FROM profile_sample
  ), ledger_sample AS MATERIALIZED (
    -- Keep only the facts consumed below. Copying entire metadata/reference
    -- payloads through three materialized CTEs caused unnecessary temp I/O.
    SELECT id,user_id,transaction_type,source,issuance_class,amount,created_at,
      coalesce(nullif(btrim(transaction_type),''),type,'unknown') AS kind,
      amount<>0 AND nullif(btrim(reference_id),'') IS NULL AS missing_reference,
      amount>0 AND metadata ? 'awarded' AND
        CASE WHEN jsonb_typeof(metadata->'awarded')='number'
          THEN (metadata->>'awarded')::numeric<>amount ELSE true END AS receipt_amount_mismatch,
      jsonb_build_array(type,transaction_type,source,issuance_class,amount) AS classifier_key
    FROM public.diamond_transactions
    WHERE created_at >= least(v_since,v_month_start) AND created_at <= v_now
    ORDER BY created_at DESC,id DESC LIMIT 100001
  ), classification_rules AS MATERIALIZED (
    -- These native functions are IMMUTABLE. Evaluate once for each exact input
    -- tuple, including the full amount and SQL NULLs, without duplicating their
    -- accounting rules or assuming that only an amount's sign matters.
    SELECT k.classifier_key,
      public.fn_ca_diamond_journal_origin(k.classifier_key->>0,k.classifier_key->>1,
        k.classifier_key->>2,k.classifier_key->>3,(k.classifier_key->>4)::numeric) AS origin,
      public.fn_ca_diamond_journal_is_transfer(k.classifier_key->>0,k.classifier_key->>1,
        k.classifier_key->>2,k.classifier_key->>3) AS is_transfer
    FROM (SELECT DISTINCT classifier_key FROM ledger_sample) k
  ), ledger AS MATERIALIZED (
    SELECT t.user_id,t.source,t.issuance_class,t.amount,t.created_at,t.kind,
      t.missing_reference,t.receipt_amount_mismatch,
      r.origin,r.is_transfer
    FROM ledger_sample t
    JOIN classification_rules r ON r.classifier_key=t.classifier_key
  ), classified AS MATERIALIZED (
    SELECT l.*,
      amount>0 AND issuance_class IS NOT NULL AND issuance_class<>'unknown' AND NOT is_transfer AND coalesce(source,'')<>'journal_backfill'
        AND kind NOT IN ('arena_deposit','arena_withdraw')
        AND (origin IN ('purchase','promotion','reward','adjustment','arena')
          OR source IN ('the_mint','handle_new_user') OR kind='signup_bonus') AS new_issuance,
      amount>0 AND issuance_class IN ('promotional','earned','seeded') AND NOT is_transfer AND (origin IN ('promotion','reward') OR kind='signup_bonus') AS reward_issuance,
      CASE WHEN is_transfer OR kind IN ('arena_deposit','arena_withdraw') THEN 'transfers'
        WHEN origin='adjustment' OR issuance_class IN ('refund','deletion') THEN 'clawbacks'
        WHEN kind IN ('tournament_entry','arcade_entry') THEN 'recirculated'
        WHEN origin='spend' OR issuance_class='spend' THEN 'leaked'
        ELSE 'unclassified' END AS outflow_bucket
    FROM ledger l
  ), amounts AS (
    SELECT count(*) AS rows,
      coalesce(sum(amount) FILTER(WHERE amount>0 AND created_at>=v_since),0) credits30,
      coalesce(sum(amount) FILTER(WHERE amount>0 AND created_at>=v_now-interval '24 hours'),0) credits24,
      coalesce(sum(-amount) FILTER(WHERE amount<0 AND created_at>=v_since),0) debits30,
      coalesce(sum(-amount) FILTER(WHERE amount<0 AND created_at>=v_now-interval '24 hours'),0) debits24,
      coalesce(sum(amount) FILTER(WHERE new_issuance AND created_at>=v_since),0) issued30,
      coalesce(sum(amount) FILTER(WHERE new_issuance AND created_at>=v_now-interval '24 hours'),0) issued24,
      coalesce(sum(-amount) FILTER(WHERE amount<0 AND outflow_bucket IN ('recirculated','leaked') AND created_at>=v_since),0) redeemed30,
      coalesce(sum(-amount) FILTER(WHERE amount<0 AND outflow_bucket IN ('recirculated','leaked') AND created_at>=v_now-interval '24 hours'),0) redeemed24,
      coalesce(sum(amount) FILTER(WHERE amount>0 AND origin='purchase' AND created_at>=v_since),0) purchased30,
      coalesce(sum(amount) FILTER(WHERE amount>0 AND origin='purchase' AND created_at>=v_now-interval '24 hours'),0) purchased24,
      coalesce(sum(amount) FILTER(WHERE reward_issuance AND created_at>=v_since),0) rewards30,
      coalesce(sum(amount) FILTER(WHERE reward_issuance AND created_at>=v_now-interval '24 hours'),0) rewards24,
      coalesce(sum(amount) FILTER(WHERE amount>0 AND origin='refund' AND created_at>=v_since),0) refunds30,
      coalesce(sum(amount) FILTER(WHERE amount>0 AND origin='refund' AND created_at>=v_now-interval '24 hours'),0) refunds24,
      coalesce(sum(amount) FILTER(WHERE amount>0 AND is_transfer AND created_at>=v_since),0) transfers30,
      coalesce(sum(amount) FILTER(WHERE amount>0 AND is_transfer AND created_at>=v_now-interval '24 hours'),0) transfers24,
      count(*) FILTER(WHERE missing_reference) AS missing_reference,
      count(*) FILTER(WHERE amount<>0 AND (issuance_class IS NULL OR issuance_class='unknown')) AS unknown_class,
      count(*) FILTER(WHERE receipt_amount_mismatch) AS receipt_amount_mismatch
    FROM classified
  ), outflows AS (
    SELECT kind AS type,outflow_bucket AS bucket,sum(-amount) AS diamonds
    FROM classified WHERE amount<0 AND created_at>=v_since GROUP BY kind,outflow_bucket
  ), monthly_users AS (
    SELECT user_id,
      coalesce(sum(amount) FILTER(WHERE reward_issuance),0) AS earned
    FROM classified WHERE created_at>=v_month_start GROUP BY user_id
  ), over_cap AS MATERIALIZED (
    SELECT o.user_id,bool_or(o.over_cap) AS over_cap FROM smarter_private.diamond_activity_over_cap(v_now) o GROUP BY o.user_id
  ), top_users AS (
    SELECT u.*,p.username,coalesce(p.diamonds,0) balance,
      coalesce(p.is_vip AND (p.vip_tier='lifetime' OR p.vip_expires_at>v_now),false) is_vip,
      CASE WHEN smarter_private.daily_v1_is_vip(u.user_id) THEN v_activity.window30_limit_vip ELSE v_activity.window30_limit END monthly_cap,
      coalesce((SELECT sum(a.awarded) FROM smarter_private.diamond_activity_days a
        WHERE a.user_id=u.user_id AND a.earned_on BETWEEN v_today-29 AND v_today),0) capped,
      o.user_id IS NOT NULL AND o.over_cap IS TRUE over_cap,o.user_id IS NOT NULL AND o.over_cap IS NULL unknown_tier
    FROM monthly_users u JOIN profile_sample p ON p.id=u.user_id LEFT JOIN over_cap o ON o.user_id=u.user_id
    WHERE u.earned>0 ORDER BY u.earned DESC,u.user_id LIMIT 10
  ), spend_sample AS MATERIALIZED (
    SELECT s.engine,s.amount,s.journal_id,s.user_id,s.at FROM public.ca_diamond_engine_spend s
    WHERE s.period=v_period AND s.at<=v_now ORDER BY s.id DESC LIMIT 100001
  ), spend AS (
    SELECT s.engine,sum(s.amount) actual,
      count(*) FILTER(WHERE coalesce(cached.id,fallback.id) IS NULL
        OR (CASE WHEN cached.id IS NOT NULL THEN cached.amount ELSE fallback.amount END) IS DISTINCT FROM s.amount
        OR (CASE WHEN cached.id IS NOT NULL THEN cached.user_id ELSE fallback.user_id END) IS DISTINCT FROM s.user_id
        OR s.at<v_month_start) mismatches
    FROM spend_sample s
    LEFT JOIN ledger_sample cached ON cached.id=s.journal_id
    LEFT JOIN LATERAL (
      -- Reuse the same wallet snapshot; older/out-of-window receipts still get
      -- an exact primary-key lookup. LIMIT 1 matches the existing unique PK.
      SELECT t.id,t.user_id,t.amount FROM public.diamond_transactions t
      WHERE cached.id IS NULL AND t.id=s.journal_id LIMIT 1
    ) fallback ON true
    GROUP BY s.engine
  ), plans AS (
    SELECT coalesce(b.engine,s.engine) engine,b.budget_diamonds,coalesce(s.actual,0) actual
    FROM (SELECT engine,budget_diamonds FROM public.diamond_reward_budgets WHERE period=v_period) b
    FULL JOIN spend s ON b.engine=s.engine
  ), checks AS (
    SELECT jsonb_build_array(
      jsonb_build_object('key','coverage','label','Snapshot Coverage','status',CASE WHEN a.rows>100000 OR p.users>25000 OR (SELECT count(*) FROM spend_sample)>100000 THEN 'unknown' ELSE 'pass' END,
        'count',a.rows,'diamonds',NULL,'reason','One database snapshot. Ledger and spend reads stop at 100,001 rows; profile reads stop at 25,001. Limits never produce a healthy verdict.'),
      jsonb_build_object('key','balance_mirrors','label','Canonical Wallet Mirrors','status',CASE WHEN p.mirrors>0 THEN 'attention' WHEN p.users>25000 THEN 'unknown' ELSE 'pass' END,
        'count',p.mirrors,'diamonds',NULL,'reason','Compares profiles.diamonds with its maintained mirror. This is not a complete lifetime balance reconstruction.'),
      jsonb_build_object('key','negative_balances','label','Negative Diamond Wallets','status',CASE WHEN p.negative>0 THEN 'attention' WHEN p.users>25000 THEN 'unknown' ELSE 'pass' END,
        'count',p.negative,'diamonds',NULL,'reason','Reports negative canonical diamond wallets without changing balances.'),
      jsonb_build_object('key','references','label','Missing Transaction References','status',CASE WHEN a.missing_reference>0 THEN 'attention' WHEN a.rows>100000 THEN 'unknown' ELSE 'pass' END,
        'count',a.missing_reference,'diamonds',NULL,'reason','Counts nonzero entries without a stable reference in the observed window.'),
      jsonb_build_object('key','classification','label','Unclassified Wallet Entries','status',CASE WHEN a.unknown_class>0 THEN 'attention' WHEN a.rows>100000 THEN 'unknown' ELSE 'pass' END,
        'count',a.unknown_class,'diamonds',NULL,'reason','Uses persisted native currency classifications; unknown records remain explicit.'),
      jsonb_build_object('key','receipt_amount','label','Declared Award And Wallet Amount','status',CASE WHEN a.receipt_amount_mismatch>0 THEN 'attention' WHEN a.rows>100000 THEN 'unknown' ELSE 'pass' END,
        'count',a.receipt_amount_mismatch,'diamonds',NULL,'reason','An issuer-declared awarded amount must equal the immutable wallet credit. Entries without award metadata are outside this check.'),
      jsonb_build_object('key','budget_receipts','label','Engine Spend Receipt Links','status',CASE WHEN coalesce((SELECT sum(mismatches) FROM spend),0)>0 THEN 'attention' WHEN (SELECT count(*) FROM spend_sample)>100000 THEN 'unknown' ELSE 'pass' END,
        'count',coalesce((SELECT sum(mismatches) FROM spend),0),'diamonds',NULL,'reason','Month-to-date engine spend must link to an actual diamond transaction with the same amount.'),
      jsonb_build_object('key','monthly_caps','label','Activity Reward Caps','status',CASE WHEN EXISTS(SELECT FROM over_cap o WHERE o.over_cap) THEN 'attention' WHEN v_activity.version IS NULL OR EXISTS(SELECT FROM over_cap o WHERE o.over_cap IS NULL) THEN 'unknown' ELSE 'pass' END,
        'count',(SELECT count(*) FROM over_cap o WHERE o.over_cap),
        'diamonds',NULL,'reason','Each of the last 30 Chicago dates against the activity terms in force on it: the date, the 30 dates ending on it, and social. Counted from the date the combined cap began. The rate is the one the member held when paid; missing evidence is unknown.')
    ) value FROM amounts a CROSS JOIN profile_totals p
  )
  SELECT jsonb_build_object(
    'schemaVersion','reward-integrity-v1','generatedAt',v_now,'timezone','America/Chicago','period',v_period,
    'outstanding',jsonb_build_object('diamonds',p.diamonds,'users',p.users,'truncated',p.users>25000),
    'flow',jsonb_build_object('issued24h',a.issued24,'issued30d',a.issued30,'redeemed24h',a.redeemed24,'redeemed30d',a.redeemed30,
      'credits24h',a.credits24,'credits30d',a.credits30,'debits24h',a.debits24,'debits30d',a.debits30,
      'netFlow24h',a.credits24-a.debits24,'netFlow30d',a.credits30-a.debits30,
      'purchased24h',a.purchased24,'purchased30d',a.purchased30,'rewardIssued24h',a.rewards24,'rewardIssued30d',a.rewards30,
      'refundCredits24h',a.refunds24,'refundCredits30d',a.refunds30,'transferCredits24h',a.transfers24,'transferCredits30d',a.transfers30,
      'ledgerRows',a.rows,'truncated',a.rows>100000),
    'recirculation',jsonb_build_object('windowDays',30,
      'recirculated',coalesce((SELECT sum(diamonds) FROM outflows WHERE bucket='recirculated'),0),
      'leaked',coalesce((SELECT sum(diamonds) FROM outflows WHERE bucket='leaked'),0),
      'transfers',coalesce((SELECT sum(diamonds) FROM outflows WHERE bucket='transfers'),0),
      'clawbacks',coalesce((SELECT sum(diamonds) FROM outflows WHERE bucket='clawbacks'),0),
      'unclassified',coalesce((SELECT sum(diamonds) FROM outflows WHERE bucket='unclassified'),0),
      'unclassifiedTypes',coalesce((SELECT jsonb_agg(type ORDER BY type) FROM outflows WHERE bucket='unclassified'),'[]'::jsonb),
      'byType',coalesce((SELECT jsonb_agg(to_jsonb(o) ORDER BY diamonds DESC,type) FROM outflows o),'[]'::jsonb)),
    'topEarners',coalesce((SELECT jsonb_agg(jsonb_build_object('userId',u.user_id,'username',u.username,'isVip',u.is_vip,
      'diamonds',u.earned,'periodDiamonds',u.earned,'cappedDiamonds',u.capped,'balance',u.balance,'monthlyCap',u.monthly_cap,
      'overCap',u.over_cap,'overCapBy',greatest(u.capped-u.monthly_cap,0),
      'capStatus',CASE WHEN u.over_cap THEN 'review' WHEN u.unknown_tier OR v_activity.version IS NULL THEN 'unknown' ELSE 'within' END,
      'capBasis','current_calendar_month_catalog_actions') ORDER BY u.earned DESC,u.user_id) FROM top_users u),'[]'::jsonb),
    'budgets',jsonb_build_object('period',v_period,'mode','forecast','truncated',(SELECT count(*) FROM spend_sample)>100000,
      'engines',coalesce((SELECT jsonb_agg(jsonb_build_object('engine',engine,'budgetDiamonds',budget_diamonds,'spentDiamonds',actual,
        'remainingDiamonds',budget_diamonds-actual,'percentUsed',CASE WHEN budget_diamonds>0 THEN round(actual*100.0/budget_diamonds,1) ELSE NULL END,
        'planStatus',CASE WHEN budget_diamonds IS NULL THEN 'unset' WHEN actual>budget_diamonds THEN 'above_plan' ELSE 'within_plan' END) ORDER BY engine) FROM plans),'[]'::jsonb)),
    'monthlyCap',jsonb_build_object('free',v_activity.window30_limit,'vip',v_activity.window30_limit_vip),
    'integrity',jsonb_build_object('checks',(SELECT value FROM checks),'coverage',jsonb_build_array(
      'Diamond wallet and receipt accounting for the last 30 days and current Central calendar month.',
      'Canonical wallet mirrors, native ledger classifications, engine spend links and catalog cap evidence.',
      'Exact Dec 7 incident cohorts plus current Daily Missions journal receipt links.',
      'Does not certify every chip, ticket, tournament, external payment or lifetime financial record.')),
    'notes',jsonb_build_array('Shared engine budgets are forecasts and never authorize withholding an earned payout.',
      'New issuance excludes peer transfers, refunds, arena custody moves and historical journal backfills. Purchases are shown separately from earned rewards.',
      'Wallet net movement includes all credits and debits; it is not simply new issuance minus redemption.')
  ) INTO v_result FROM amounts a CROSS JOIN profile_totals p;

  -- Optional recovery registration is never itself a payment. The only staff
  -- evidence accepted is the immutable settlement receipt linked by the case.
  v_cases := CASE WHEN v_recovery_table THEN $cases$
    SELECT c.user_id,c.reward_date,r.adjustment_id,r.target_kind,r.target_id,r.amount,r.settled_at,r.receipt,
      (SELECT count(*) FROM public.diamond_transactions t WHERE t.reference_id='diamond-adjustment:'||c.adjustment_id::text||':mint:player') wallet_rows,
      (SELECT count(*) FROM public.diamond_transactions t JOIN public.ca_mint_ledger m ON m.diamond_tx_id=t.id
        WHERE t.reference_id='diamond-adjustment:'||c.adjustment_id::text||':mint:player'
          AND t.user_id=c.user_id AND t.amount=(smarter_private.daily_v1_terms(c.reward_date)).mission AND t.transaction_type='mint' AND t.source='the_mint'
          AND m.op_id=t.reference_id AND m.asset='diamonds' AND m.action='mint' AND m.holder_type='player'
          AND m.holder_id=c.user_id AND m.amount=(smarter_private.daily_v1_terms(c.reward_date)).mission) wallet_valid
    FROM smarter_private.daily_v1_recovery_cases c
    LEFT JOIN public.ca_diamond_adjustment_receipts r ON r.adjustment_id=c.adjustment_id
    WHERE c.reward_date IN ('2026-12-06'::date,'2026-12-07'::date)
      AND md5('Dec7-mission-recovery:'||c.user_id::text||':'||c.reward_date::text)=ANY($1)
  $cases$ ELSE $cases$
    SELECT NULL::uuid user_id,NULL::date reward_date,NULL::uuid adjustment_id,NULL::text target_kind,
      NULL::uuid target_id,NULL::numeric amount,NULL::timestamptz settled_at,NULL::jsonb receipt,0::bigint wallet_rows,0::bigint wallet_valid WHERE false
  $cases$ END;
  EXECUTE format($q$
    WITH cases AS (%s), cohort AS (
      SELECT a.user_id,a.reward_date,count(*) FILTER(WHERE owner='daily_v1') native_answers
      FROM smarter_private.daily_v1_answers a
      WHERE a.reward_date IN ('2026-12-06'::date,'2026-12-07'::date)
        AND md5('Dec7-mission-recovery:'||a.user_id::text||':'||a.reward_date::text)=ANY($1)
      GROUP BY a.user_id,a.reward_date
    ), mission AS (
      SELECT c.*,(smarter_private.daily_v1_terms(c.reward_date)).mission owed,d.diamonds,d.funding_reason,d.items,
        t.rows,t.valid,coalesce(r.wallet_rows,0) staff_wallet_rows,r.adjustment_id IS NOT NULL staff_receipt,
        CASE WHEN r.adjustment_id IS NOT NULL AND r.target_kind='diamond_wallet' AND r.target_id=c.user_id
          AND r.amount=(smarter_private.daily_v1_terms(c.reward_date)).mission AND r.settled_at IS NOT NULL AND r.wallet_rows=1 AND r.wallet_valid=1
          AND r.receipt->>'asset'='diamonds' AND r.receipt->>'direction'='credit'
          AND r.receipt->>'status'='settled' AND r.receipt->>'ok'='true'
          AND r.receipt->>'target_kind'='diamond_wallet' AND r.receipt->>'target_id'=c.user_id::text
          AND CASE WHEN jsonb_typeof(r.receipt->'amount')='number' THEN (r.receipt->>'amount')::numeric=(smarter_private.daily_v1_terms(c.reward_date)).mission ELSE false END THEN 1 ELSE 0 END staff
      FROM cohort c LEFT JOIN smarter_private.daily_v1_days d ON d.user_id=c.user_id AND d.reward_date=c.reward_date AND d.lane='missions'
      LEFT JOIN cases r ON r.user_id=c.user_id AND r.reward_date=c.reward_date
      CROSS JOIN LATERAL (SELECT count(*) rows,count(*) FILTER(WHERE user_id=c.user_id AND amount=(smarter_private.daily_v1_terms(c.reward_date)).mission AND transaction_type='daily_v1_mission'
          AND reference_id='challenge_claim:daily_v1_mission:'||c.user_id::text||':'||c.reward_date::text) valid
        FROM public.diamond_transactions WHERE reference_id='challenge_claim:daily_v1_mission:'||c.user_id::text||':'||c.reward_date::text
          OR (user_id=c.user_id AND transaction_type='daily_v1_mission'
            AND created_at>=c.reward_date::timestamp AT TIME ZONE 'America/Chicago'
            AND created_at<(c.reward_date+1)::timestamp AT TIME ZONE 'America/Chicago')) t
    ), mission_verdict AS (
      SELECT *,coalesce(diamonds=owed AND items @> ARRAY['mission-seal','mission-diamonds']::text[] AND
        ((funding_reason='funded' AND native_answers>=2 AND rows=1 AND valid=1 AND staff_wallet_rows=0 AND NOT staff_receipt)
         OR (funding_reason='staff_correction' AND rows=0 AND staff=1)),false) paid FROM mission
    ), streak_cohort AS (
      SELECT id FROM public.profiles WHERE md5('Dec7-streak-30-recovery:'||id::text)=ANY($2)
    ), streak AS (
      SELECT c.id,a.rows achievement_rows,a.unlocked,t.rows receipt_rows,t.valid
      FROM streak_cohort c
      CROSS JOIN LATERAL (SELECT count(*) rows,count(*) FILTER(WHERE unlocked AND progress>=30 AND target=30) unlocked FROM public.training_user_achievements
        WHERE user_id=c.id AND (achievement_id='streak_30' OR achievement_key='streak_30')) a
      CROSS JOIN LATERAL (SELECT count(*) rows,count(*) FILTER(WHERE user_id=c.id AND amount=100 AND transaction_type='achievement') valid
        FROM public.diamond_transactions WHERE reference_id='achievement:streak_30:'||c.id::text) t
    ) SELECT jsonb_build_object(
      'missionCases',(SELECT count(*) FROM mission_verdict),'missionPaid',(SELECT count(*) FROM mission_verdict WHERE paid),
      'missionUnresolved',(SELECT count(*) FROM mission_verdict WHERE NOT paid),
      'missionUnpaid',(SELECT count(*) FROM mission_verdict WHERE rows=0 AND staff_wallet_rows=0 AND NOT staff_receipt),
      'missionUnpaidDiamonds',(SELECT coalesce(sum(owed),0) FROM mission_verdict WHERE rows=0 AND staff_wallet_rows=0 AND NOT staff_receipt),
      'missionDuplicate',(SELECT count(*) FROM mission_verdict WHERE rows+staff_wallet_rows>1),
      'missionMismatch',(SELECT count(*) FROM mission_verdict WHERE (rows>0 OR staff_wallet_rows>0 OR staff_receipt OR diamonds>0) AND NOT paid),
      'streakCases',(SELECT count(*) FROM streak),'streakPaid',(SELECT count(*) FROM streak WHERE achievement_rows=1 AND unlocked=1 AND receipt_rows=1 AND valid=1),
      'streakInconsistent',(SELECT count(*) FROM streak WHERE achievement_rows<>1 OR unlocked<>1 OR receipt_rows<>1 OR valid<>1))
  $q$,v_cases) INTO v_historical USING p_mission_hashes,p_streak_hashes;

  -- Begin with persisted answers as well as journals: a missing journal must
  -- not make an earned completion disappear. Bounded candidate scans are
  -- explicitly incomplete when their limits are reached.
  WITH answer_sample AS MATERIALIZED (
    SELECT user_id,reward_date,objective FROM smarter_private.daily_v1_answers
    WHERE reward_date>=v_today-30 AND reward_date<=v_today
    ORDER BY reward_date DESC,user_id,objective LIMIT 30001
  ), day_sample AS MATERIALIZED (
    SELECT user_id,reward_date FROM smarter_private.daily_v1_days
    WHERE lane='missions' AND reward_date>=v_today-30 AND reward_date<=v_today
    ORDER BY reward_date DESC,user_id LIMIT 10001
  ), candidates AS MATERIALIZED (
    SELECT user_id,reward_date FROM (
      SELECT user_id,reward_date FROM answer_sample UNION SELECT user_id,reward_date FROM day_sample
    ) c ORDER BY reward_date DESC,user_id LIMIT 10001
  ), receipts AS (
    SELECT c.*,d.diamonds,d.funding_reason,d.items,a.native_answers,t.rows,t.valid,t.paid
    FROM candidates c
    LEFT JOIN smarter_private.daily_v1_days d ON d.user_id=c.user_id AND d.reward_date=c.reward_date AND d.lane='missions'
    CROSS JOIN LATERAL (
      SELECT count(*) FILTER(WHERE owner='daily_v1') native_answers
      FROM smarter_private.daily_v1_answers a WHERE a.user_id=c.user_id AND a.reward_date=c.reward_date
    ) a
    CROSS JOIN LATERAL (
      SELECT count(*) rows,min(amount) paid,count(*) FILTER(WHERE user_id=c.user_id AND transaction_type='daily_v1_mission'
        AND reference_id='challenge_claim:daily_v1_mission:'||c.user_id::text||':'||c.reward_date::text
        AND smarter_private.daily_v1_paid_right(c.user_id,'mission',c.reward_date,amount,created_at,metadata)) valid
      FROM public.diamond_transactions WHERE reference_id='challenge_claim:daily_v1_mission:'||c.user_id::text||':'||c.reward_date::text
        OR (user_id=c.user_id AND transaction_type='daily_v1_mission'
          AND created_at>=c.reward_date::timestamp AT TIME ZONE 'America/Chicago'
          AND created_at<(c.reward_date+1)::timestamp AT TIME ZONE 'America/Chicago')
    ) t
  ) SELECT jsonb_build_object('rows',count(*),
    'truncated',count(*)>10000 OR (SELECT count(*) FROM answer_sample)>30000 OR (SELECT count(*) FROM day_sample)>10000,
    'mismatches',count(*) FILTER(WHERE (funding_reason='funded' AND (native_answers<2 OR diamonds IS DISTINCT FROM paid OR rows<>1 OR valid<>1 OR NOT coalesce(items @> ARRAY['mission-seal','mission-diamonds']::text[],false)))
      OR (rows>0 AND funding_reason IS DISTINCT FROM 'funded')
      OR (diamonds>0 AND coalesce(funding_reason,'') NOT IN ('funded','staff_correction'))),
    'duplicates',count(*) FILTER(WHERE rows>1),
    'pending',count(*) FILTER(WHERE native_answers>=2 AND rows=0 AND coalesce(diamonds,0)=0
      AND (funding_reason IS NULL OR funding_reason IN ('issuer_unavailable','issuer_failed','funding_failed'))),
    'pendingDiamonds',(coalesce(sum(smarter_private.daily_v1_amount(user_id,'mission',reward_date,smarter_private.daily_v1_is_vip(user_id))) FILTER(WHERE native_answers>=2 AND rows=0 AND coalesce(diamonds,0)=0
      AND (funding_reason IS NULL OR funding_reason IN ('issuer_unavailable','issuer_failed','funding_failed'))),0))::int,
    'policyRefused',count(*) FILTER(WHERE funding_reason IN ('rolling_cap','accounting_limit','insufficient_allowance','daily_cap','monthly_cap','action_limit')))
  INTO v_missions FROM receipts;

  -- The weekly check-in ladder: one payment a date, at the amount for that streak day and rate.
  WITH visits AS MATERIALIZED (
    SELECT user_id,reward_date,diamonds,funding_reason FROM smarter_private.daily_v1_days
    WHERE lane IN ('hub','arena') AND reward_date>=v_today-30 AND reward_date<=v_today
    ORDER BY reward_date DESC,user_id,lane LIMIT 30001
  ), dated AS (
    SELECT user_id,reward_date,sum(diamonds) diamonds,count(*) FILTER(WHERE diamonds>0) paid_lanes,
      bool_or((diamonds>0) IS DISTINCT FROM (coalesce(funding_reason,'')='funded')) unexplained
    FROM visits GROUP BY user_id,reward_date
  ), receipts AS (
    SELECT d.*,t.id IS NOT NULL credited,t.amount,
      coalesce(t.user_id=d.user_id AND t.transaction_type='daily_v1_checkin'
        AND smarter_private.daily_v1_paid_right(d.user_id,'checkin',d.reward_date,t.amount,t.created_at,t.metadata),false) valid
    FROM dated d LEFT JOIN public.diamond_transactions t
      ON t.reference_id='daily_v1_checkin:'||d.user_id::text||':'||d.reward_date::text
  ) SELECT jsonb_build_object('truncated',(SELECT count(*) FROM visits)>30000,
    'mismatches',count(*) FILTER(WHERE unexplained OR paid_lanes>1 OR credited IS DISTINCT FROM (diamonds>0)
      OR (credited AND (diamonds IS DISTINCT FROM amount OR NOT valid))))
  INTO v_checkins FROM receipts;

  v_checks := v_result->'integrity'->'checks' || jsonb_build_array(
    jsonb_build_object('key','historical_streak','label','Historical Streak Receipts',
      'status',CASE WHEN (v_historical->>'streakCases')::int<>4 THEN 'unknown' WHEN (v_historical->>'streakInconsistent')::int>0 THEN 'attention' ELSE 'pass' END,
      'count',CASE WHEN p_streak_hashes IS NOT NULL THEN (v_historical->>'streakInconsistent')::int ELSE NULL END,'diamonds',NULL,
      'reason','Four closed incident cases require one unlocked achievement and one matching 100-diamond wallet receipt and completed 30-day progress each.'),
    jsonb_build_object('key','historical_missions','label','Historical Mission Receipts',
      'status',CASE WHEN (v_historical->>'missionCases')::int<>4 THEN 'unknown' WHEN (v_historical->>'missionUnresolved')::int>0 THEN 'attention' ELSE 'pass' END,
      'count',CASE WHEN p_mission_hashes IS NOT NULL THEN (v_historical->>'missionUnresolved')::int ELSE NULL END,
      'diamonds',CASE WHEN p_mission_hashes IS NOT NULL THEN (v_historical->>'missionUnpaidDiamonds')::int ELSE NULL END,
      'reason','Unresolved closures are distinct from unpaid amounts: only zero-credit validated cases contribute diamonds. A dated journal and one exact native credit or linked settled correction are required. Registration never pays.'),
    jsonb_build_object('key','historical_duplicates','label','Duplicate Historical Credits',
      'status',CASE WHEN (v_historical->>'missionDuplicate')::int>0 THEN 'attention' WHEN (v_historical->>'missionCases')::int<>4 THEN 'unknown' ELSE 'pass' END,
      'count',CASE WHEN p_mission_hashes IS NOT NULL THEN (v_historical->>'missionDuplicate')::int ELSE NULL END,'diamonds',NULL,'reason','Detects duplicate native credits and native plus staff double payment.'),
    jsonb_build_object('key','historical_mismatch','label','Historical Currency And Progress',
      'status',CASE WHEN (v_historical->>'missionMismatch')::int>0 THEN 'attention' WHEN (v_historical->>'missionCases')::int<>4 THEN 'unknown' ELSE 'pass' END,
      'count',CASE WHEN p_mission_hashes IS NOT NULL THEN (v_historical->>'missionMismatch')::int ELSE NULL END,'diamonds',NULL,'reason','Wallet amount, recipient, dated mission journal, seal and funding reason must agree.'),
    jsonb_build_object('key','mission_receipts','label','Daily Mission Receipt Links',
      'status',CASE WHEN (v_missions->>'mismatches')::int>0 THEN 'attention' WHEN (v_missions->>'truncated')::boolean THEN 'unknown' ELSE 'pass' END,
      'count',(v_missions->>'mismatches')::int,'diamonds',NULL,
      'reason','Recent funded Daily Missions require native completion, progress and exactly one dated native credit at the amount in force on that date. Includes alternate-reference same-day credits; historical staff closures are checked separately.'),
    jsonb_build_object('key','checkin_receipts','label','Daily Check-In Receipt Links',
      'status',CASE WHEN (v_checkins->>'mismatches')::int>0 THEN 'attention' WHEN (v_checkins->>'truncated')::boolean THEN 'unknown' ELSE 'pass' END,
      'count',(v_checkins->>'mismatches')::int,'diamonds',NULL,
      'reason','Recent paid check-ins require one dated native credit a date, equal to the ladder amount in force for that streak day and the rate the member held.'),
    jsonb_build_object('key','mission_pending','label','Missions Awaiting Issuer Recovery',
      'status',CASE WHEN (v_missions->>'pending')::int>0 THEN 'attention' WHEN (v_missions->>'truncated')::boolean THEN 'unknown' ELSE 'pass' END,
      'count',(v_missions->>'pending')::int,'diamonds',(v_missions->>'pendingDiamonds')::int,
      'reason','Native completion with explicit issuer failure or no dated journal and no credit. Valid per-user cap refusals are separate; this count never authorizes compensation.'),
    jsonb_build_object('key','recovery_installation','label','Private Recovery Installation',
      'status',CASE WHEN v_recovery_registered IS NULL THEN 'unknown' WHEN v_recovery_registered IS DISTINCT FROM v_recovery_table THEN 'attention' ELSE 'pass' END,
      'count',CASE WHEN v_recovery_registered IS NOT NULL THEN v_recovery_registered::int+v_recovery_table::int ELSE NULL END,'diamonds',NULL,
      'reason','Checks migration registration and private case-table existence independently. Installation, proposal and case registration never count as payment.')
  );
  v_result := jsonb_set(v_result,'{integrity,checks}',v_checks);
  v_result := jsonb_set(v_result,'{integrity,outstandingEarned}',jsonb_build_object(
    'cases',CASE WHEN (v_historical->>'missionCases')::int=4 THEN (v_historical->>'missionUnpaid')::int ELSE NULL END,
    'diamonds',CASE WHEN (v_historical->>'missionCases')::int=4 THEN (v_historical->>'missionUnpaidDiamonds')::int ELSE NULL END,
    'reviewCases',CASE WHEN (v_historical->>'missionCases')::int=4 THEN (v_historical->>'missionUnresolved')::int-(v_historical->>'missionUnpaid')::int ELSE NULL END,
    'totalComplete',(v_historical->>'missionCases')::int=4 AND (v_historical->>'missionUnresolved')::int=(v_historical->>'missionUnpaid')::int));
  IF p_mission_hashes IS NULL THEN
    v_historical := v_historical || jsonb_build_object('missionCases',NULL,'missionPaid',NULL,'missionUnpaid',NULL,'missionUnpaidDiamonds',NULL,'missionUnresolved',NULL,'missionDuplicate',NULL,'missionMismatch',NULL);
  END IF;
  IF p_streak_hashes IS NULL THEN
    v_historical := v_historical || jsonb_build_object('streakCases',NULL,'streakPaid',NULL,'streakInconsistent',NULL);
  END IF;
  v_result := jsonb_set(v_result,'{integrity,historical}',v_historical || jsonb_build_object(
    'recoveryInstalled',v_recovery_registered AND v_recovery_table,
    'recoveryTableExists',v_recovery_table,'recoveryMigrationRegistered',v_recovery_registered));
  v_result := jsonb_set(v_result,'{integrity,missionPolicyRefusals}',v_missions->'policyRefused');
  RETURN v_result;
END;
$function$;
REVOKE ALL ON FUNCTION smarter_private.reward_integrity_snapshot_at_v1(timestamptz,text[],text[]) FROM PUBLIC, anon, authenticated, service_role;

-- @probe-for: smarter_private.reward_paid_as_vip
-- @probe-for: smarter_private.daily_v1_paid_right
-- @probe-for: smarter_private.diamond_activity_over_cap
-- @probe-for: smarter_private.reward_integrity_snapshot_at_v1
-- The report itself is asked about 2020, before any reward: every statement in it runs and nothing is scanned.
DO $probe$
DECLARE nobody uuid := gen_random_uuid(); report jsonb;
BEGIN
 IF smarter_private.reward_paid_as_vip(nobody,'{"is_vip":true}',now()) IS NOT TRUE
    OR smarter_private.reward_paid_as_vip(nobody,'{"is_vip":false}',now()) IS NOT FALSE
    OR smarter_private.reward_paid_as_vip(nobody,'{}',now()) IS NOT NULL THEN
  RAISE EXCEPTION 'The rate a payment was made at is misread'; END IF;
 -- A copy of the schema without its rows has no terms to judge by: both answers are then no.
 IF smarter_private.daily_v1_paid_right(nobody,'mission','2026-12-10',4,now(),'{"is_vip":false}')
     IS DISTINCT FROM EXISTS(SELECT FROM smarter_private.daily_v1_reward_terms)
    OR smarter_private.daily_v1_paid_right(nobody,'mission','2026-12-10',5,now(),'{"is_vip":false}') THEN
  RAISE EXCEPTION 'A mission is not judged by the terms of its own date'; END IF;
 PERFORM * FROM smarter_private.diamond_activity_over_cap('2020-01-15T12:00:00Z');
 report:=smarter_private.reward_integrity_snapshot_at_v1('2020-01-15T12:00:00Z',NULL,NULL);
 IF (SELECT count(*) FROM jsonb_array_elements(report->'integrity'->'checks') c
      WHERE c->>'key' IN ('mission_receipts','checkin_receipts') AND c->>'status'='pass')<>2 THEN
  RAISE EXCEPTION 'The report does not carry its two reward checks'; END IF;
 RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
 IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

DO $post$
BEGIN
 IF md5(pg_get_functiondef('smarter_private.reward_integrity_snapshot_at_v1(timestamptz,text[],text[])'::regprocedure))
    IS DISTINCT FROM 'abb29c2137d504c3869b172b12e4861d' THEN
  RAISE EXCEPTION 'Post-image mismatch: %', md5(pg_get_functiondef('smarter_private.reward_integrity_snapshot_at_v1(timestamptz,text[],text[])'::regprocedure));
 END IF;
END $post$;
COMMIT;
