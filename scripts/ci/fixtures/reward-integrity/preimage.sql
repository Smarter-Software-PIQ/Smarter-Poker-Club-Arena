-- The reward report production held on 2026-12-23 (md5 ab36fd00d81344992e856bb6e382b13f), and its service door.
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
      CASE WHEN jsonb_typeof(metadata->'is_vip')='boolean'
        THEN metadata->>'is_vip'='true' ELSE NULL END AS receipt_is_vip,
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
      t.missing_reference,t.receipt_is_vip,t.receipt_amount_mismatch,
      r.origin,r.is_transfer,coalesce(c.counts_toward_daily_cap,false) AS counts_cap
    FROM ledger_sample t
    JOIN classification_rules r ON r.classifier_key=t.classifier_key
    LEFT JOIN public.diamond_reward_catalog c ON c.action_key=t.transaction_type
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
      coalesce(sum(amount) FILTER(WHERE reward_issuance),0) AS earned,
      coalesce(sum(amount) FILTER(WHERE counts_cap AND amount>0),0) AS capped,
      count(*) FILTER(WHERE counts_cap AND amount>0 AND receipt_is_vip IS NULL) AS unknown_tier,
      bool_or(counts_cap AND amount>0 AND receipt_is_vip) AS paid_as_vip
    FROM classified WHERE created_at>=v_month_start GROUP BY user_id
  ), top_users AS (
    SELECT u.*,p.username,coalesce(p.diamonds,0) balance,
      coalesce(p.is_vip AND (p.vip_tier='lifetime' OR p.vip_expires_at>v_now),false) is_vip,
      CASE WHEN u.paid_as_vip THEN 4500 ELSE 3300 END monthly_cap
    FROM monthly_users u JOIN profile_sample p ON p.id=u.user_id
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
      jsonb_build_object('key','monthly_caps','label','Calendar Reward Caps','status',CASE WHEN EXISTS(SELECT FROM monthly_users WHERE capped>4500 OR (unknown_tier=0 AND capped>CASE WHEN paid_as_vip THEN 4500 ELSE 3300 END)) THEN 'attention' WHEN a.rows>100000 OR EXISTS(SELECT FROM monthly_users WHERE unknown_tier>0) THEN 'unknown' ELSE 'pass' END,
        'count',(SELECT count(*) FROM monthly_users WHERE capped>4500 OR (unknown_tier=0 AND capped>CASE WHEN paid_as_vip THEN 4500 ELSE 3300 END)),
        'diamonds',NULL,'reason','Only catalog actions counting toward the cap, in the current America/Chicago calendar month. VIP status comes from each payment receipt; missing historical tier evidence is unknown.')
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
      'overCap',u.capped>u.monthly_cap AND u.unknown_tier=0,'overCapBy',greatest(u.capped-u.monthly_cap,0),
      'capStatus',CASE WHEN u.capped>4500 OR (u.unknown_tier=0 AND u.capped>u.monthly_cap) THEN 'review' WHEN u.unknown_tier>0 OR a.rows>100000 THEN 'unknown' ELSE 'within' END,
      'capBasis','current_calendar_month_catalog_actions') ORDER BY u.earned DESC,u.user_id) FROM top_users u),'[]'::jsonb),
    'budgets',jsonb_build_object('period',v_period,'mode','forecast','truncated',(SELECT count(*) FROM spend_sample)>100000,
      'engines',coalesce((SELECT jsonb_agg(jsonb_build_object('engine',engine,'budgetDiamonds',budget_diamonds,'spentDiamonds',actual,
        'remainingDiamonds',budget_diamonds-actual,'percentUsed',CASE WHEN budget_diamonds>0 THEN round(actual*100.0/budget_diamonds,1) ELSE NULL END,
        'planStatus',CASE WHEN budget_diamonds IS NULL THEN 'unset' WHEN actual>budget_diamonds THEN 'above_plan' ELSE 'within_plan' END) ORDER BY engine) FROM plans),'[]'::jsonb)),
    'monthlyCap',jsonb_build_object('free',3300,'vip',4500),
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
          AND t.user_id=c.user_id AND t.amount=4 AND t.transaction_type='mint' AND t.source='the_mint'
          AND m.op_id=t.reference_id AND m.asset='diamonds' AND m.action='mint' AND m.holder_type='player'
          AND m.holder_id=c.user_id AND m.amount=4) wallet_valid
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
      SELECT c.*,d.diamonds,d.funding_reason,d.items,
        t.rows,t.valid,coalesce(r.wallet_rows,0) staff_wallet_rows,r.adjustment_id IS NOT NULL staff_receipt,
        CASE WHEN r.adjustment_id IS NOT NULL AND r.target_kind='diamond_wallet' AND r.target_id=c.user_id
          AND r.amount=4 AND r.settled_at IS NOT NULL AND r.wallet_rows=1 AND r.wallet_valid=1
          AND r.receipt->>'asset'='diamonds' AND r.receipt->>'direction'='credit'
          AND r.receipt->>'status'='settled' AND r.receipt->>'ok'='true'
          AND r.receipt->>'target_kind'='diamond_wallet' AND r.receipt->>'target_id'=c.user_id::text
          AND CASE WHEN jsonb_typeof(r.receipt->'amount')='number' THEN (r.receipt->>'amount')::numeric=4 ELSE false END THEN 1 ELSE 0 END staff
      FROM cohort c LEFT JOIN smarter_private.daily_v1_days d ON d.user_id=c.user_id AND d.reward_date=c.reward_date AND d.lane='missions'
      LEFT JOIN cases r ON r.user_id=c.user_id AND r.reward_date=c.reward_date
      CROSS JOIN LATERAL (SELECT count(*) rows,count(*) FILTER(WHERE user_id=c.user_id AND amount=4 AND transaction_type='daily_v1_mission'
          AND reference_id='challenge_claim:daily_v1_mission:'||c.user_id::text||':'||c.reward_date::text) valid
        FROM public.diamond_transactions WHERE reference_id='challenge_claim:daily_v1_mission:'||c.user_id::text||':'||c.reward_date::text
          OR (user_id=c.user_id AND transaction_type='daily_v1_mission'
            AND created_at>=c.reward_date::timestamp AT TIME ZONE 'America/Chicago'
            AND created_at<(c.reward_date+1)::timestamp AT TIME ZONE 'America/Chicago')) t
    ), mission_verdict AS (
      SELECT *,coalesce(diamonds=4 AND items @> ARRAY['mission-seal','mission-diamonds']::text[] AND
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
    SELECT c.*,d.diamonds,d.funding_reason,d.items,a.native_answers,t.rows,t.valid
    FROM candidates c
    LEFT JOIN smarter_private.daily_v1_days d ON d.user_id=c.user_id AND d.reward_date=c.reward_date AND d.lane='missions'
    CROSS JOIN LATERAL (
      SELECT count(*) FILTER(WHERE owner='daily_v1') native_answers
      FROM smarter_private.daily_v1_answers a WHERE a.user_id=c.user_id AND a.reward_date=c.reward_date
    ) a
    CROSS JOIN LATERAL (
      SELECT count(*) rows,count(*) FILTER(WHERE user_id=c.user_id AND amount=4 AND transaction_type='daily_v1_mission'
        AND reference_id='challenge_claim:daily_v1_mission:'||c.user_id::text||':'||c.reward_date::text) valid
      FROM public.diamond_transactions WHERE reference_id='challenge_claim:daily_v1_mission:'||c.user_id::text||':'||c.reward_date::text
        OR (user_id=c.user_id AND transaction_type='daily_v1_mission'
          AND created_at>=c.reward_date::timestamp AT TIME ZONE 'America/Chicago'
          AND created_at<(c.reward_date+1)::timestamp AT TIME ZONE 'America/Chicago')
    ) t
  ) SELECT jsonb_build_object('rows',count(*),
    'truncated',count(*)>10000 OR (SELECT count(*) FROM answer_sample)>30000 OR (SELECT count(*) FROM day_sample)>10000,
    'mismatches',count(*) FILTER(WHERE (funding_reason='funded' AND (native_answers<2 OR diamonds IS DISTINCT FROM 4 OR rows<>1 OR valid<>1 OR NOT coalesce(items @> ARRAY['mission-seal','mission-diamonds']::text[],false)))
      OR (rows>0 AND funding_reason IS DISTINCT FROM 'funded')
      OR (diamonds>0 AND coalesce(funding_reason,'') NOT IN ('funded','staff_correction'))),
    'duplicates',count(*) FILTER(WHERE rows>1),
    'pending',count(*) FILTER(WHERE native_answers>=2 AND rows=0 AND coalesce(diamonds,0)=0
      AND (funding_reason IS NULL OR funding_reason IN ('issuer_unavailable','issuer_failed','funding_failed'))),
    'policyRefused',count(*) FILTER(WHERE funding_reason IN ('rolling_cap','accounting_limit','insufficient_allowance','daily_cap','monthly_cap','action_limit')))
  INTO v_missions FROM receipts;

  v_checks := v_result->'integrity'->'checks' || jsonb_build_array(
    jsonb_build_object('key','historical_streak','label','Historical Streak Receipts',
      'status',CASE WHEN (v_historical->>'streakCases')::int<>4 THEN 'unknown' WHEN (v_historical->>'streakInconsistent')::int>0 THEN 'attention' ELSE 'pass' END,
      'count',CASE WHEN p_streak_hashes IS NOT NULL THEN (v_historical->>'streakInconsistent')::int ELSE NULL END,'diamonds',NULL,
      'reason','Four closed incident cases require one unlocked achievement and one matching 100-diamond wallet receipt and completed 30-day progress each.'),
    jsonb_build_object('key','historical_missions','label','Historical Mission Receipts',
      'status',CASE WHEN (v_historical->>'missionCases')::int<>4 THEN 'unknown' WHEN (v_historical->>'missionUnresolved')::int>0 THEN 'attention' ELSE 'pass' END,
      'count',CASE WHEN p_mission_hashes IS NOT NULL THEN (v_historical->>'missionUnresolved')::int ELSE NULL END,
      'diamonds',CASE WHEN p_mission_hashes IS NOT NULL THEN (v_historical->>'missionUnpaid')::int*4 ELSE NULL END,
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
      'reason','Recent funded Daily Missions require native completion, progress and exactly one dated native credit. Includes alternate-reference same-day credits; historical staff closures are checked separately.'),
    jsonb_build_object('key','mission_pending','label','Missions Awaiting Issuer Recovery',
      'status',CASE WHEN (v_missions->>'pending')::int>0 THEN 'attention' WHEN (v_missions->>'truncated')::boolean THEN 'unknown' ELSE 'pass' END,
      'count',(v_missions->>'pending')::int,'diamonds',(v_missions->>'pending')::int*4,
      'reason','Native completion with explicit issuer failure or no dated journal and no credit. Valid per-user cap refusals are separate; this count never authorizes compensation.'),
    jsonb_build_object('key','recovery_installation','label','Private Recovery Installation',
      'status',CASE WHEN v_recovery_registered IS NULL THEN 'unknown' WHEN v_recovery_registered IS DISTINCT FROM v_recovery_table THEN 'attention' ELSE 'pass' END,
      'count',CASE WHEN v_recovery_registered IS NOT NULL THEN v_recovery_registered::int+v_recovery_table::int ELSE NULL END,'diamonds',NULL,
      'reason','Checks migration registration and private case-table existence independently. Installation, proposal and case registration never count as payment.')
  );
  v_result := jsonb_set(v_result,'{integrity,checks}',v_checks);
  v_result := jsonb_set(v_result,'{integrity,outstandingEarned}',jsonb_build_object(
    'cases',CASE WHEN (v_historical->>'missionCases')::int=4 THEN (v_historical->>'missionUnpaid')::int ELSE NULL END,
    'diamonds',CASE WHEN (v_historical->>'missionCases')::int=4 THEN (v_historical->>'missionUnpaid')::int*4 ELSE NULL END,
    'reviewCases',CASE WHEN (v_historical->>'missionCases')::int=4 THEN (v_historical->>'missionUnresolved')::int-(v_historical->>'missionUnpaid')::int ELSE NULL END,
    'totalComplete',(v_historical->>'missionCases')::int=4 AND (v_historical->>'missionUnresolved')::int=(v_historical->>'missionUnpaid')::int));
  IF p_mission_hashes IS NULL THEN
    v_historical := v_historical || jsonb_build_object('missionCases',NULL,'missionPaid',NULL,'missionUnpaid',NULL,'missionUnresolved',NULL,'missionDuplicate',NULL,'missionMismatch',NULL);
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
$function$

;
CREATE OR REPLACE FUNCTION public.reward_integrity_snapshot_v1(p_streak_hashes text[] DEFAULT NULL::text[], p_mission_hashes text[] DEFAULT NULL::text[])
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
 SET statement_timeout TO '7s'
 SET lock_timeout TO '1s'
AS $function$
  SELECT smarter_private.reward_integrity_snapshot_at_v1(statement_timestamp(),p_streak_hashes,p_mission_hashes);
$function$

;
REVOKE ALL ON FUNCTION public.reward_integrity_snapshot_v1(text[],text[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reward_integrity_snapshot_v1(text[],text[]) TO service_role;
