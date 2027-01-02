-- 20270102155950_woowoo_cash_only_downline_rake_and_commission_share.sql
--
-- CASH-ONLY STANDING RAKE SHARE EXTENDS TO DOWNLINES AND CASH COMMISSIONS (2027-01-02).
--
-- WHY.
--   1. Tournament fees must never be reduced by the standing 50% KingFish rake share.
--      Both rows in smarter_private.player_rake_share_rules had tournament_effective_from
--      set to 1970-01-01, reducing WooWoo and HankFrank (Mikey) tournament fee displays by
--      half. Owner direction (2027-01-02): 100% of tournament rake and tournament fees must
--      be displayed and credited as-is with zero KingFish cut; the 50% rule applies only to
--      cash games.
--   2. WooWoo's 50% cash-game rake share in KINGS CLUB must apply automatically to any and
--      all future downlines under WooWoo (direct players, sub-agents, and sub-agents' players)
--      with zero negative numbers and zero deduction lines anywhere on their totals, while
--      leaving HankFrank (Mikey) standalone (include_downline = false).
--   3. Going forward from installation, cash-game commission chips on WooWoo and any future
--      downline under WooWoo are calculated on the 50% cash basis (Option 2: on 100 raw cash
--      rake, payable cash basis is 50; WooWoo at 50% earns 25 into agent_wallet, and KingFish's
--      25 owner share plus the 50 club residual stay in KINGS CLUB chip_treasury per the
--      standing club-owner commission law, while Union Round 1 continues to account on the
--      full 100 gross cash rake).
--
-- @standalone-clubs: the same for every club, in a union or not.
-- @replaces-md5: smarter_private.fn_effective_player_rake_share_rules(uuid)=none
-- @replaces-md5: smarter_private.fn_apply_cash_rake_share_payable_contract(jsonb,numeric,text,uuid,integer)=none
-- @replaces-md5: public.ca_club_member_fee_totals(uuid,date,date,uuid)=ef01986d5447180bd0675e128539b618
-- @replaces-md5: public.ca_club_member_chicago_fee_totals(uuid,date,date,uuid)=5a1333750b1b61a32a2ec4a22b884699
-- @replaces-md5: public.fn_ca_club_pacific_member_fee_totals(uuid,date,date,uuid)=c37ddd8d25dd3e800ecaa77e525bf68f
-- @replaces-md5: public.ca_club_member_period_fee_totals(uuid,uuid[],date,timestamp with time zone)=425276516cf350b62c3876023818ce48
-- @replaces-md5: public.ca_club_member_statistics(uuid,uuid,text,date,date)=51503beb82f1e1db61afc9f1d7c325cd
-- @replaces-md5: smarter_private.fn_player_rake_share_calendar_cents(uuid,timestamp with time zone,timestamp with time zone,text)=6dff87f41b0ff534beb231285177639e
-- @replaces-md5: smarter_private.fn_player_rake_share_hand_cents(uuid,timestamp with time zone,text)=3f7f93733af85b82d15b078e214aab35
-- @replaces-md5: public.ca_player_rake_stats_calendar(uuid,integer,text,text)=4a4622f8fac091fe37d1498689f57f95
-- @replaces-md5: smarter_private.running_week_agents(uuid,timestamp with time zone)=7febc8f290b5e79fbe63defab3497aa1
-- @replaces-md5: public.fn_ca_promo_cash_payable_contract(uuid,uuid,uuid,jsonb)=6015fe0ac7158732b480046453131b4a
-- @replaces-md5: public.fn_accounting_cash_commission_plan(uuid)=15ddefcda7c0e9f9fc0d280db5d46f87
-- @replaces-md5: public.fn_post_accounting_commission_source(uuid,text,timestamp with time zone,jsonb)=b647df60b45c25183638f4cdbaec57fd
-- @replaces-md5: public.fn_accounting_union_earned_plan_v3(uuid,timestamp with time zone,timestamp with time zone)=7140ea5343f48cab7576cc82d462aa97
-- @replaces-md5: smarter_private.own_agent_interpreted_contract(jsonb,uuid,uuid,numeric,uuid,timestamp with time zone)=6bb0f7a5e4df9b7e2234c937e7794fa4
-- @replaces-md5: smarter_private.admit_own_agent_source(text,uuid)=5ce7f0b6b71cf669a9e5378ef608c358
-- @replaces-md5: smarter_private.admit_cash_atomic_contracts(uuid,jsonb)=2217ad5acf5b19340488b31cd5668dbb
-- @live-proof: md5(pg_get_functiondef('smarter_private.fn_effective_player_rake_share_rules(uuid)'::regprocedure)) = 'd89fd8b25f11f37653a5cf30cf7b4164'
-- @live-proof: md5(pg_get_functiondef('smarter_private.fn_apply_cash_rake_share_payable_contract(jsonb,numeric,text,uuid,integer)'::regprocedure)) = '37cd5bcd3817d3e17ada91e1cb2034ed'
-- @live-proof: md5(pg_get_functiondef('public.ca_club_member_fee_totals(uuid,date,date,uuid)'::regprocedure)) = 'cbd09657e9f28b64864617cde5167afa'
-- @live-proof: md5(pg_get_functiondef('public.ca_club_member_chicago_fee_totals(uuid,date,date,uuid)'::regprocedure)) = 'a24bf8c4f6d00c408cacf1d59b0205c1'
-- @live-proof: md5(pg_get_functiondef('public.fn_accounting_cash_commission_plan(uuid)'::regprocedure)) = 'fc78674e7e4419a5600fa09a56dea1fd'
-- @live-proof: md5(pg_get_functiondef('public.fn_ca_promo_cash_payable_contract(uuid,uuid,uuid,jsonb)'::regprocedure)) = '6cf41c22cb74f29ca9bd5966fd6cf338'
-- @live-proof: md5(pg_get_functiondef('public.fn_post_accounting_commission_source(uuid,text,timestamp with time zone,jsonb)'::regprocedure)) = '11594f9773ac0f9857b0f0945734c4fa'
-- @live-proof: NOT EXISTS (SELECT 1 FROM smarter_private.player_rake_share_rules WHERE rule_key IN ('woowoo-half-rake-to-kingfish-20261024', 'mikey-half-rake-to-kingfish-20261105') AND tournament_effective_from IS NOT NULL)
-- @live-proof: NOT EXISTS (SELECT 1 FROM smarter_private.player_rake_share_rules WHERE rule_key = 'woowoo-half-rake-to-kingfish-20261024' AND (NOT include_downline OR downline_effective_from IS NULL OR commission_split_from IS NULL))
-- @live-proof: NOT EXISTS (SELECT 1 FROM smarter_private.player_rake_share_rules WHERE rule_key = 'mikey-half-rake-to-kingfish-20261105' AND (include_downline OR commission_split_from IS NOT NULL))
-- @live-proof: NOT has_function_privilege('authenticated', 'smarter_private.fn_effective_player_rake_share_rules(uuid)', 'EXECUTE') AND NOT has_function_privilege('anon', 'smarter_private.fn_effective_player_rake_share_rules(uuid)', 'EXECUTE')
-- @live-proof: NOT has_function_privilege('authenticated', 'smarter_private.fn_apply_cash_rake_share_payable_contract(jsonb,numeric,text,uuid,integer)', 'EXECUTE') AND NOT has_function_privilege('service_role', 'smarter_private.fn_apply_cash_rake_share_payable_contract(jsonb,numeric,text,uuid,integer)', 'EXECUTE')

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

CREATE TEMP TABLE _rake_share_preimage_acls (
  sig text PRIMARY KEY,
  acl aclitem[]
) ON COMMIT DROP;

DO $before$
DECLARE r record;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('public.ca_club_member_fee_totals(uuid,date,date,uuid)', 'ef01986d5447180bd0675e128539b618'),
    ('public.ca_club_member_chicago_fee_totals(uuid,date,date,uuid)', '5a1333750b1b61a32a2ec4a22b884699'),
    ('public.fn_ca_club_pacific_member_fee_totals(uuid,date,date,uuid)', 'c37ddd8d25dd3e800ecaa77e525bf68f'),
    ('public.ca_club_member_period_fee_totals(uuid,uuid[],date,timestamp with time zone)', '425276516cf350b62c3876023818ce48'),
    ('public.ca_club_member_statistics(uuid,uuid,text,date,date)', '51503beb82f1e1db61afc9f1d7c325cd'),
    ('smarter_private.fn_player_rake_share_calendar_cents(uuid,timestamp with time zone,timestamp with time zone,text)', '6dff87f41b0ff534beb231285177639e'),
    ('smarter_private.fn_player_rake_share_hand_cents(uuid,timestamp with time zone,text)', '3f7f93733af85b82d15b078e214aab35'),
    ('public.ca_player_rake_stats_calendar(uuid,integer,text,text)', '4a4622f8fac091fe37d1498689f57f95'),
    ('smarter_private.running_week_agents(uuid,timestamp with time zone)', '7febc8f290b5e79fbe63defab3497aa1'),
    ('public.fn_ca_promo_cash_payable_contract(uuid,uuid,uuid,jsonb)', '6015fe0ac7158732b480046453131b4a'),
    ('public.fn_accounting_cash_commission_plan(uuid)', '15ddefcda7c0e9f9fc0d280db5d46f87'),
    ('public.fn_post_accounting_commission_source(uuid,text,timestamp with time zone,jsonb)', 'b647df60b45c25183638f4cdbaec57fd'),
    ('public.fn_accounting_union_earned_plan_v3(uuid,timestamp with time zone,timestamp with time zone)', '7140ea5343f48cab7576cc82d462aa97'),
    ('smarter_private.own_agent_interpreted_contract(jsonb,uuid,uuid,numeric,uuid,timestamp with time zone)', '6bb0f7a5e4df9b7e2234c937e7794fa4'),
    ('smarter_private.admit_own_agent_source(text,uuid)', '5ce7f0b6b71cf669a9e5378ef608c358')
  ) AS x(sig, was) LOOP
    IF md5(pg_get_functiondef(r.sig::regprocedure)) IS DISTINCT FROM r.was THEN
      RAISE EXCEPTION 'RAKE_SHARE_PREIMAGE_MISMATCH: % got % expected %',
        r.sig, md5(pg_get_functiondef(r.sig::regprocedure)), r.was;
    END IF;
    INSERT INTO pg_temp._rake_share_preimage_acls(sig, acl)
    SELECT r.sig, proacl FROM pg_proc WHERE oid = r.sig::regprocedure;
  END LOOP;

  -- 20261020145326 declared post-image c4c689544fb3781137b3809063b61f96 before
  -- 20261117001202 patched it via pg_temp.patch_payout_source to live 2217ad5acf5b19340488b31cd5668dbb.
  IF md5(pg_get_functiondef('smarter_private.admit_cash_atomic_contracts(uuid,jsonb)'::regprocedure))
     NOT IN ('2217ad5acf5b19340488b31cd5668dbb', 'c4c689544fb3781137b3809063b61f96') THEN
    RAISE EXCEPTION 'RAKE_SHARE_PREIMAGE_MISMATCH: smarter_private.admit_cash_atomic_contracts(uuid,jsonb) got %',
      md5(pg_get_functiondef('smarter_private.admit_cash_atomic_contracts(uuid,jsonb)'::regprocedure));
  END IF;
  INSERT INTO pg_temp._rake_share_preimage_acls(sig, acl)
  SELECT 'smarter_private.admit_cash_atomic_contracts(uuid,jsonb)', proacl
    FROM pg_proc
   WHERE oid = 'smarter_private.admit_cash_atomic_contracts(uuid,jsonb)'::regprocedure;
END
$before$;

ALTER TABLE smarter_private.player_rake_share_rules
  ADD COLUMN IF NOT EXISTS include_downline boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS downline_effective_from timestamp with time zone,
  ADD COLUMN IF NOT EXISTS commission_split_from timestamp with time zone;

DO $constraints$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'smarter_private.player_rake_share_rules'::regclass
       AND conname = 'player_rake_share_rules_downline_effective_from_check'
  ) THEN
    ALTER TABLE smarter_private.player_rake_share_rules
      ADD CONSTRAINT player_rake_share_rules_downline_effective_from_check
      CHECK (downline_effective_from IS NULL OR isfinite(downline_effective_from)) NOT VALID;
  END IF;
  ALTER TABLE smarter_private.player_rake_share_rules
    VALIDATE CONSTRAINT player_rake_share_rules_downline_effective_from_check;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'smarter_private.player_rake_share_rules'::regclass
       AND conname = 'player_rake_share_rules_commission_split_from_check'
  ) THEN
    ALTER TABLE smarter_private.player_rake_share_rules
      ADD CONSTRAINT player_rake_share_rules_commission_split_from_check
      CHECK (commission_split_from IS NULL OR isfinite(commission_split_from)) NOT VALID;
  END IF;
  ALTER TABLE smarter_private.player_rake_share_rules
    VALIDATE CONSTRAINT player_rake_share_rules_commission_split_from_check;
END
$constraints$;

-- 100% of tournament rake and fees remain unsplit (cash games only).
-- WooWoo's cash share extends prospectively to all future downlines and to cash commissions;
-- HankFrank (Mikey) remains standalone and reporting-only.
UPDATE smarter_private.player_rake_share_rules
   SET tournament_effective_from = NULL
 WHERE rule_key IN (
   'woowoo-half-rake-to-kingfish-20261024',
   'mikey-half-rake-to-kingfish-20261105'
 );

UPDATE smarter_private.player_rake_share_rules
   SET include_downline = true,
       downline_effective_from = COALESCE(downline_effective_from, transaction_timestamp()),
       commission_split_from = COALESCE(commission_split_from, transaction_timestamp())
 WHERE rule_key = 'woowoo-half-rake-to-kingfish-20261024';

UPDATE smarter_private.player_rake_share_rules
   SET include_downline = false,
       downline_effective_from = NULL,
       commission_split_from = NULL
 WHERE rule_key = 'mikey-half-rake-to-kingfish-20261105';

-- Expand standing rake-share rules across active club downlines when include_downline = true.
-- Standalone rules on any descendant take precedence without double-stacking, and pre-assignment
-- play before entering the agent's downline is excluded via observed agreement history / join time.
CREATE OR REPLACE FUNCTION smarter_private.fn_effective_player_rake_share_rules(p_club_id uuid DEFAULT NULL::uuid)
 RETURNS TABLE(
   rule_key text,
   club_id uuid,
   root_from_user uuid,
   from_user uuid,
   to_user uuid,
   share_bps integer,
   effective_from timestamp with time zone,
   effective_until timestamp with time zone,
   tournament_effective_from date,
   commission_split_from timestamp with time zone
 )
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_has_history boolean := to_regclass('public.accounting_agreement_history') IS NOT NULL;
  v_has_agents boolean := to_regclass('public.agents') IS NOT NULL;
BEGIN
  IF NOT EXISTS (
    SELECT 1
      FROM smarter_private.player_rake_share_rules r
     WHERE p_club_id IS NULL OR r.club_id = p_club_id
  ) THEN
    RETURN;
  END IF;

  RETURN QUERY
  SELECT r.rule_key,
         r.club_id,
         r.from_user AS root_from_user,
         r.from_user,
         r.to_user,
         r.share_bps,
         r.effective_from,
         r.effective_until,
         r.tournament_effective_from,
         r.commission_split_from
    FROM smarter_private.player_rake_share_rules r
   WHERE p_club_id IS NULL OR r.club_id = p_club_id;

  IF NOT EXISTS (
    SELECT 1
      FROM smarter_private.player_rake_share_rules r
     WHERE (p_club_id IS NULL OR r.club_id = p_club_id)
       AND r.include_downline
  ) THEN
    RETURN;
  END IF;

  IF v_has_history AND v_has_agents THEN
    RETURN QUERY
    WITH RECURSIVE roots AS MATERIALIZED (
      SELECT r.rule_key,
             r.club_id,
             r.from_user,
             r.to_user,
             r.share_bps,
             greatest(r.effective_from, COALESCE(r.downline_effective_from, r.effective_from)) AS base_from,
             r.effective_until,
             r.tournament_effective_from,
             r.commission_split_from
        FROM smarter_private.player_rake_share_rules r
       WHERE (p_club_id IS NULL OR r.club_id = p_club_id)
         AND r.include_downline
    ), raw_edges AS (
      SELECT cm.club_id,
             cm.agent_id AS parent_uid,
             cm.user_id AS child_uid,
             COALESCE(
               (SELECT max(h.observed_at)
                  FROM public.accounting_agreement_history h
                 WHERE h.club_id = cm.club_id
                   AND h.entity_type = 'club_members'
                   AND h.subject_user_id = cm.user_id
                   AND h.after_terms->>'agent_id' = cm.agent_id::text
                   AND COALESCE(h.before_terms->>'agent_id', '') IS DISTINCT FROM cm.agent_id::text),
               cm.joined_at
             ) AS assigned_at
        FROM public.club_members cm
       WHERE cm.club_id IN (SELECT DISTINCT rt.club_id FROM roots rt)
         AND cm.agent_id IS NOT NULL
         AND cm.agent_id <> cm.user_id
         AND COALESCE(cm.status, 'approved') IN ('active', 'approved')
      UNION ALL
      SELECT child.club_id,
             parent.user_id AS parent_uid,
             child.user_id AS child_uid,
             COALESCE(
               (SELECT max(h.observed_at)
                  FROM public.accounting_agreement_history h
                 WHERE h.club_id = child.club_id
                   AND h.entity_type = 'agents'
                   AND h.subject_user_id = child.user_id
                   AND h.after_terms->>'parent_agent_id' = parent.id::text
                   AND COALESCE(h.before_terms->>'parent_agent_id', '') IS DISTINCT FROM parent.id::text),
               child.joined_at,
               child.created_at
             ) AS assigned_at
        FROM public.agents child
        JOIN public.agents parent
          ON parent.id = child.parent_agent_id
         AND parent.club_id = child.club_id
       WHERE child.club_id IN (SELECT DISTINCT rt.club_id FROM roots rt)
         AND child.status = 'active'
         AND parent.status = 'active'
         AND child.user_id <> parent.user_id
         AND NOT EXISTS (
           SELECT 1
             FROM public.club_members cm2
            WHERE cm2.club_id = child.club_id
              AND cm2.user_id = child.user_id
              AND cm2.agent_id = parent.user_id
              AND COALESCE(cm2.status, 'approved') IN ('active', 'approved')
         )
    ), edges AS MATERIALIZED (
      SELECT e.club_id,
             e.parent_uid,
             e.child_uid,
             min(e.assigned_at) AS assigned_at
        FROM raw_edges e
       GROUP BY e.club_id, e.parent_uid, e.child_uid
    ), tree AS (
      SELECT rt.rule_key,
             rt.club_id,
             rt.from_user AS root_from_user,
             rt.to_user,
             rt.share_bps,
             rt.effective_until,
             rt.tournament_effective_from,
             rt.commission_split_from,
             e.child_uid AS uid,
             greatest(rt.base_from, COALESCE(e.assigned_at, '-infinity'::timestamptz)) AS eff_from,
             1 AS depth,
             ARRAY[rt.from_user, e.child_uid] AS path
        FROM roots rt
        JOIN edges e
          ON e.club_id = rt.club_id
         AND e.parent_uid = rt.from_user
      UNION ALL
      SELECT t.rule_key,
             t.club_id,
             t.root_from_user,
             t.to_user,
             t.share_bps,
             t.effective_until,
             t.tournament_effective_from,
             t.commission_split_from,
             e.child_uid AS uid,
             greatest(t.eff_from, COALESCE(e.assigned_at, '-infinity'::timestamptz)) AS eff_from,
             t.depth + 1,
             t.path || e.child_uid
        FROM tree t
        JOIN edges e
          ON e.club_id = t.club_id
         AND e.parent_uid = t.uid
       WHERE t.depth < 20
         AND NOT e.child_uid = ANY(t.path)
    ), dedup AS (
      SELECT t.rule_key,
             t.club_id,
             t.root_from_user,
             t.uid,
             t.to_user,
             t.share_bps,
             min(t.eff_from) AS eff_from,
             t.effective_until,
             t.tournament_effective_from,
             t.commission_split_from
        FROM tree t
       WHERE t.uid <> t.root_from_user
         AND t.uid <> t.to_user
         AND NOT EXISTS (
           SELECT 1
             FROM smarter_private.player_rake_share_rules direct_r
            WHERE direct_r.club_id = t.club_id
              AND direct_r.from_user = t.uid
         )
       GROUP BY t.rule_key,
                t.club_id,
                t.root_from_user,
                t.uid,
                t.to_user,
                t.share_bps,
                t.effective_until,
                t.tournament_effective_from,
                t.commission_split_from
    )
    SELECT d.rule_key || ':downline:' || d.uid::text,
           d.club_id,
           d.root_from_user,
           d.uid,
           d.to_user,
           d.share_bps,
           d.eff_from,
           d.effective_until,
           d.tournament_effective_from,
           d.commission_split_from
      FROM dedup d
     WHERE d.effective_until IS NULL OR d.eff_from < d.effective_until;
  ELSE
    RETURN QUERY
    WITH RECURSIVE roots AS MATERIALIZED (
      SELECT r.rule_key,
             r.club_id,
             r.from_user,
             r.to_user,
             r.share_bps,
             greatest(r.effective_from, COALESCE(r.downline_effective_from, r.effective_from)) AS base_from,
             r.effective_until,
             r.tournament_effective_from,
             r.commission_split_from
        FROM smarter_private.player_rake_share_rules r
       WHERE (p_club_id IS NULL OR r.club_id = p_club_id)
         AND r.include_downline
    ), edges AS MATERIALIZED (
      SELECT cm.club_id,
             cm.agent_id AS parent_uid,
             cm.user_id AS child_uid,
             min(cm.joined_at) AS assigned_at
        FROM public.club_members cm
       WHERE cm.club_id IN (SELECT DISTINCT rt.club_id FROM roots rt)
         AND cm.agent_id IS NOT NULL
         AND cm.agent_id <> cm.user_id
         AND COALESCE(cm.status, 'approved') IN ('active', 'approved')
       GROUP BY cm.club_id, cm.agent_id, cm.user_id
    ), tree AS (
      SELECT rt.rule_key,
             rt.club_id,
             rt.from_user AS root_from_user,
             rt.to_user,
             rt.share_bps,
             rt.effective_until,
             rt.tournament_effective_from,
             rt.commission_split_from,
             e.child_uid AS uid,
             greatest(rt.base_from, COALESCE(e.assigned_at, '-infinity'::timestamptz)) AS eff_from,
             1 AS depth,
             ARRAY[rt.from_user, e.child_uid] AS path
        FROM roots rt
        JOIN edges e
          ON e.club_id = rt.club_id
         AND e.parent_uid = rt.from_user
      UNION ALL
      SELECT t.rule_key,
             t.club_id,
             t.root_from_user,
             t.to_user,
             t.share_bps,
             t.effective_until,
             t.tournament_effective_from,
             t.commission_split_from,
             e.child_uid AS uid,
             greatest(t.eff_from, COALESCE(e.assigned_at, '-infinity'::timestamptz)) AS eff_from,
             t.depth + 1,
             t.path || e.child_uid
        FROM tree t
        JOIN edges e
          ON e.club_id = t.club_id
         AND e.parent_uid = t.uid
       WHERE t.depth < 20
         AND NOT e.child_uid = ANY(t.path)
    ), dedup AS (
      SELECT t.rule_key,
             t.club_id,
             t.root_from_user,
             t.uid,
             t.to_user,
             t.share_bps,
             min(t.eff_from) AS eff_from,
             t.effective_until,
             t.tournament_effective_from,
             t.commission_split_from
        FROM tree t
       WHERE t.uid <> t.root_from_user
         AND t.uid <> t.to_user
         AND NOT EXISTS (
           SELECT 1
             FROM smarter_private.player_rake_share_rules direct_r
            WHERE direct_r.club_id = t.club_id
              AND direct_r.from_user = t.uid
         )
       GROUP BY t.rule_key,
                t.club_id,
                t.root_from_user,
                t.uid,
                t.to_user,
                t.share_bps,
                t.effective_until,
                t.tournament_effective_from,
                t.commission_split_from
    )
    SELECT d.rule_key || ':downline:' || d.uid::text,
           d.club_id,
           d.root_from_user,
           d.uid,
           d.to_user,
           d.share_bps,
           d.eff_from,
           d.effective_until,
           d.tournament_effective_from,
           d.commission_split_from
      FROM dedup d
     WHERE d.effective_until IS NULL OR d.eff_from < d.effective_until;
  END IF;
END;
$function$;

REVOKE ALL ON FUNCTION smarter_private.fn_effective_player_rake_share_rules(uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION smarter_private.fn_effective_player_rake_share_rules(uuid)
  TO service_role;

-- Pure payable-contract transformer for cash-game rake-share commission splits.
-- Preserves gross rake_credit for Union Round 1 and source-conservation checks while
-- scaling payable_rake_credit and upline commission tiers to the retained cash basis,
-- leaving the club owner's share + club residual in clubs.chip_treasury.
CREATE OR REPLACE FUNCTION smarter_private.fn_apply_cash_rake_share_payable_contract(
  p_contract jsonb,
  p_share_excluded numeric,
  p_rule_key text,
  p_to_user uuid,
  p_share_bps integer
)
 RETURNS jsonb
 LANGUAGE plpgsql
 IMMUTABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  gross numeric;
  promo_excluded numeric;
  max_shareable numeric;
  eligible numeric;
  remaining numeric;
  t jsonb;
  tiers jsonb := '[]'::jsonb;
  rate numeric;
  paid numeric;
  total_paid numeric := 0;
BEGIN
  gross := (p_contract->>'rake_credit')::numeric;
  promo_excluded := COALESCE((p_contract->>'promo_excluded_credit')::numeric, 0);
  IF gross IS NULL OR gross < 0 OR gross <> round(gross, 2) OR gross::text IN ('NaN', 'Infinity', '-Infinity')
     OR promo_excluded < 0 OR promo_excluded > gross OR promo_excluded <> round(promo_excluded, 2)
     OR promo_excluded::text IN ('NaN', 'Infinity', '-Infinity')
     OR p_share_excluded IS NULL OR p_share_excluded < 0 OR p_share_excluded <> round(p_share_excluded, 2)
     OR p_share_excluded::text IN ('NaN', 'Infinity', '-Infinity')
     OR p_share_bps IS NULL OR p_share_bps < 1 OR p_share_bps > 10000
     OR jsonb_typeof(p_contract->'tiers') IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'invalid_rake_share_payable_basis' USING ERRCODE = '23514';
  END IF;
  max_shareable := gross - promo_excluded;
  IF p_share_excluded > max_shareable THEN
    RAISE EXCEPTION 'invalid_rake_share_payable_basis' USING ERRCODE = '23514';
  END IF;
  eligible := max_shareable - p_share_excluded;
  remaining := eligible;
  FOR t IN SELECT value FROM jsonb_array_elements(p_contract->'tiers') LOOP
    rate := (t->>'rate')::numeric;
    IF rate IS NULL OR rate < 0 OR rate > 1 OR rate::text IN ('NaN', 'Infinity', '-Infinity') THEN
      RAISE EXCEPTION 'invalid_rake_share_commission_rate' USING ERRCODE = '23514';
    END IF;
    paid := round(remaining * rate, 2);
    tiers := tiers || jsonb_build_array(
      t || jsonb_build_object('rake_basis', eligible, 'remaining_basis', remaining, 'amount', paid)
    );
    total_paid := total_paid + paid;
    remaining := remaining - paid;
  END LOOP;
  RETURN p_contract || jsonb_build_object(
    'tiers', tiers,
    'club_residual', gross - total_paid,
    'payable_rake_credit', eligible,
    'rake_share_basis_version', 1,
    'rake_share_excluded_credit', p_share_excluded,
    'rake_share_rule_key', p_rule_key,
    'rake_share_to_user', p_to_user,
    'rake_share_bps', p_share_bps
  );
END;
$function$;

REVOKE ALL ON FUNCTION smarter_private.fn_apply_cash_rake_share_payable_contract(jsonb, numeric, text, uuid, integer)
  FROM PUBLIC, anon, authenticated, service_role;

-- 1. public.ca_club_member_fee_totals
CREATE OR REPLACE FUNCTION public.ca_club_member_fee_totals(p_club_id uuid, p_from date DEFAULT NULL::date, p_to date DEFAULT NULL::date, p_user_id uuid DEFAULT NULL::uuid)
 RETURNS TABLE(user_id uuid, cash_fees numeric, tournament_fees numeric, total_fees numeric)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
  WITH launch AS MATERIALIZED (
    SELECT public.fn_ca_launch_accounting_cutoff('club', p_club_id) AS cutoff
  ), bounds AS MATERIALIZED (
    SELECT greatest(coalesce(p_from, public.fn_ca_fee_counting_start()),
                    public.fn_ca_fee_counting_start()) AS from_day
  ), effective_rules AS MATERIALIZED (
    SELECT er.*
      FROM smarter_private.fn_effective_player_rake_share_rules(p_club_id) er
     WHERE EXISTS (
       SELECT 1
         FROM smarter_private.player_rake_share_rules r
        WHERE r.club_id = p_club_id
     )
       AND (p_user_id IS NULL OR p_user_id IN (er.from_user, er.to_user))
  ), share AS MATERIALIZED (
    -- Whole UTC days strictly inside [effective_from, effective_until) already
    -- live in ca_club_rake_daily_user (same day key, same launch cutoff, same
    -- positive-rake filter), avoiding full-history scans of rake_attributions.
    SELECT r.club_id, r.from_user, r.to_user,
           d.day,
           round(d.rake_cents * r.share_bps / 10000.0)::bigint AS cents
      FROM effective_rules r
      CROSS JOIN bounds b
      JOIN public.ca_club_rake_daily_user d
        ON d.club_id = r.club_id
       AND d.user_id = r.from_user
       AND d.day >= greatest(
             b.from_day,
             CASE
               WHEN r.effective_from = (date_trunc('day', r.effective_from AT TIME ZONE 'UTC') AT TIME ZONE 'UTC')
               THEN (r.effective_from AT TIME ZONE 'UTC')::date
               ELSE (r.effective_from AT TIME ZONE 'UTC')::date + 1
             END
           )
       AND (r.effective_until IS NULL OR d.day < (r.effective_until AT TIME ZONE 'UTC')::date)
       AND (p_to IS NULL OR d.day <= p_to)
     WHERE d.rake_cents > 0
    UNION ALL
    -- Leading partial UTC day when effective_from is not UTC midnight.
    SELECT r.club_id, r.from_user, r.to_user,
           (ra.created_at AT TIME ZONE 'UTC')::date AS day,
           round(sum(round(ra.rake_amount * 100)) * r.share_bps / 10000.0)::bigint AS cents
      FROM effective_rules r
      CROSS JOIN launch l
      CROSS JOIN bounds b
      JOIN public.rake_attributions ra
        ON ra.club_id = r.club_id
       AND ra.player_id = r.from_user
       AND ra.created_at >= r.effective_from
       AND ra.created_at < least(
             coalesce(r.effective_until, 'infinity'::timestamptz),
             ((((r.effective_from AT TIME ZONE 'UTC')::date + 1)::timestamp) AT TIME ZONE 'UTC')
           )
     WHERE r.effective_from > (date_trunc('day', r.effective_from AT TIME ZONE 'UTC') AT TIME ZONE 'UTC')
       AND (r.effective_from AT TIME ZONE 'UTC')::date >= b.from_day
       AND (p_to IS NULL OR (r.effective_from AT TIME ZONE 'UTC')::date <= p_to)
       AND ra.rake_amount > 0
       AND (l.cutoff IS NULL OR EXISTS (
         SELECT 1 FROM public.rake_records rr
          WHERE rr.id = ra.rake_record_id
            AND rr.created_at IS NOT NULL
            AND isfinite(rr.created_at)
            AND rr.created_at >= l.cutoff))
     GROUP BY r.rule_key, r.club_id, r.from_user, r.to_user, r.share_bps, 4
    UNION ALL
    -- Trailing partial UTC day when effective_until is non-null, not UTC midnight,
    -- and falls on a later UTC day than effective_from.
    SELECT r.club_id, r.from_user, r.to_user,
           (ra.created_at AT TIME ZONE 'UTC')::date AS day,
           round(sum(round(ra.rake_amount * 100)) * r.share_bps / 10000.0)::bigint AS cents
      FROM effective_rules r
      CROSS JOIN launch l
      CROSS JOIN bounds b
      JOIN public.rake_attributions ra
        ON ra.club_id = r.club_id
       AND ra.player_id = r.from_user
       AND ra.created_at >= (((r.effective_until AT TIME ZONE 'UTC')::date::timestamp) AT TIME ZONE 'UTC')
       AND ra.created_at < r.effective_until
     WHERE r.effective_until IS NOT NULL
       AND r.effective_until > (date_trunc('day', r.effective_until AT TIME ZONE 'UTC') AT TIME ZONE 'UTC')
       AND (r.effective_until AT TIME ZONE 'UTC')::date > (r.effective_from AT TIME ZONE 'UTC')::date
       AND (r.effective_until AT TIME ZONE 'UTC')::date >= b.from_day
       AND (p_to IS NULL OR (r.effective_until AT TIME ZONE 'UTC')::date <= p_to)
       AND ra.rake_amount > 0
       AND (l.cutoff IS NULL OR EXISTS (
         SELECT 1 FROM public.rake_records rr
          WHERE rr.id = ra.rake_record_id
            AND rr.created_at IS NOT NULL
            AND isfinite(rr.created_at)
            AND rr.created_at >= l.cutoff))
     GROUP BY r.rule_key, r.club_id, r.from_user, r.to_user, r.share_bps, 4
  ), cash AS (
    SELECT d.user_id AS uid, sum(d.rake_cents)::numeric / 100 AS fees
      FROM (
        SELECT du.user_id, du.rake_cents
          FROM public.ca_club_rake_daily_user du
          CROSS JOIN bounds b
         WHERE du.club_id = p_club_id
           AND du.day >= b.from_day
           AND (p_to IS NULL OR du.day <= p_to)
           AND (p_user_id IS NULL OR du.user_id = p_user_id)
        UNION ALL
        SELECT fr.user_id, -fr.amount_cents
          FROM smarter_private.player_fee_redemptions fr
          CROSS JOIN bounds b
         WHERE fr.club_id = p_club_id
           AND fr.effective_on >= b.from_day
           AND (p_to IS NULL OR fr.effective_on <= p_to)
           AND (p_user_id IS NULL OR fr.user_id = p_user_id)
        UNION ALL
        SELECT s.from_user, -s.cents
          FROM share s
         WHERE p_user_id IS NULL OR s.from_user = p_user_id
        UNION ALL
        SELECT s.to_user, s.cents
          FROM share s
         WHERE p_user_id IS NULL OR s.to_user = p_user_id
      ) d
     GROUP BY d.user_id
  ), tournament_share AS MATERIALIZED (
    SELECT r.club_id, r.from_user, r.to_user,
           (s.charged_at AT TIME ZONE 'UTC')::date AS day,
           round(sum(s.rake_credit) * 100 * r.share_bps / 10000.0) / 100 AS fees
      FROM effective_rules r
      JOIN public.accounting_tournament_fee_sources s
        ON s.club_id = r.club_id
       AND s.player_id = r.from_user
       AND s.charged_at >= (r.tournament_effective_from::timestamp AT TIME ZONE 'UTC')
       AND (r.effective_until IS NULL OR s.charged_at < r.effective_until)
      CROSS JOIN bounds b
     WHERE r.tournament_effective_from IS NOT NULL
       AND (s.charged_at AT TIME ZONE 'UTC')::date >= b.from_day
       AND (p_to IS NULL OR (s.charged_at AT TIME ZONE 'UTC')::date <= p_to)
     GROUP BY r.rule_key, r.club_id, r.from_user, r.to_user, r.share_bps, 4
  ), mtt AS (
    SELECT t.user_id AS uid, sum(t.fees) AS fees
      FROM (
        SELECT td.user_id, td.fees
          FROM public.ca_club_member_tournament_fee_daily td
          CROSS JOIN bounds b
         WHERE td.club_id = p_club_id
           AND td.day >= b.from_day
           AND (p_to IS NULL OR td.day <= p_to)
           AND (p_user_id IS NULL OR td.user_id = p_user_id)
        UNION ALL
        SELECT ts.from_user, -ts.fees
          FROM tournament_share ts
         WHERE p_user_id IS NULL OR ts.from_user = p_user_id
        UNION ALL
        SELECT ts.to_user, ts.fees
          FROM tournament_share ts
         WHERE p_user_id IS NULL OR ts.to_user = p_user_id
      ) t
     GROUP BY t.user_id
  )
  SELECT coalesce(c.uid, m.uid),
         round(coalesce(c.fees, 0), 2),
         round(coalesce(m.fees, 0), 2),
         round(coalesce(c.fees, 0) + coalesce(m.fees, 0), 2)
    FROM cash c
    FULL JOIN mtt m ON m.uid = c.uid;
$function$;

REVOKE ALL ON FUNCTION public.ca_club_member_fee_totals(uuid, date, date, uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.ca_club_member_fee_totals(uuid, date, date, uuid)
  TO service_role;

-- 2. public.ca_club_member_chicago_fee_totals
CREATE OR REPLACE FUNCTION public.ca_club_member_chicago_fee_totals(p_club_id uuid, p_from date, p_to date, p_user_id uuid)
 RETURNS TABLE(user_id uuid, cash_fees numeric, tournament_fees numeric, total_fees numeric)
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  IF p_from IS NULL AND p_to IS NULL THEN
    RETURN QUERY SELECT * FROM public.ca_club_member_fee_totals(p_club_id, NULL, NULL, p_user_id);
    RETURN;
  END IF;

  IF to_regprocedure('smarter_private.fn_effective_player_rake_share_rules(uuid)') IS NOT NULL THEN
    RETURN QUERY
    WITH bounds AS (
      SELECT greatest(coalesce(p_from, public.fn_ca_fee_counting_start()),
                      public.fn_ca_fee_counting_start()) AS from_day,
             greatest(p_from::timestamp AT TIME ZONE 'America/Chicago',
                      public.fn_ca_fee_counting_start()::timestamp AT TIME ZONE 'UTC') AS from_at,
             (p_to + 1)::timestamp AT TIME ZONE 'America/Chicago' AS to_at
    ), effective_rules AS MATERIALIZED (
      SELECT er.*
        FROM smarter_private.fn_effective_player_rake_share_rules(p_club_id) er
       WHERE p_user_id IS NULL OR p_user_id IN (er.from_user, er.to_user)
    ), share AS (
      SELECT r.club_id, r.from_user, r.to_user,
             (ra.created_at AT TIME ZONE 'UTC')::date AS day,
             round(sum(round(ra.rake_amount * 100)) * r.share_bps / 10000.0)::bigint AS cents
        FROM effective_rules r
        CROSS JOIN bounds b
        JOIN public.rake_attributions ra
          ON ra.club_id = r.club_id AND ra.player_id = r.from_user
         AND ra.created_at >= r.effective_from
         AND (r.effective_until IS NULL OR ra.created_at < r.effective_until)
       WHERE ra.created_at >= b.from_at AND (b.to_at IS NULL OR ra.created_at < b.to_at)
         AND ra.rake_amount > 0
         AND public.fn_ca_launch_accounting_accepts(ra.club_id, (SELECT rr.created_at FROM public.rake_records rr WHERE rr.id = ra.rake_record_id))
       GROUP BY r.rule_key, r.club_id, r.from_user, r.to_user, r.share_bps, 4
    ), cash AS (
      SELECT d.user_id AS uid, sum(d.rake_cents)::numeric / 100 AS fees
        FROM (
          SELECT du.club_id, du.user_id, du.day, du.rake_cents
            FROM public.ca_club_rake_daily_user du
           WHERE du.club_id = p_club_id AND (p_user_id IS NULL OR du.user_id = p_user_id)
             AND du.day >= greatest(coalesce(p_from, public.fn_ca_fee_counting_start()), public.fn_ca_fee_counting_start())
             AND (p_to IS NULL OR du.day <= p_to + 1)
          UNION ALL
          SELECT ra.club_id, ra.player_id, (ra.created_at AT TIME ZONE 'UTC')::date,
                 -round(ra.rake_amount * 100)::bigint
            FROM bounds edge_bounds
            CROSS JOIN LATERAL (VALUES
              (greatest(p_from::timestamp AT TIME ZONE 'UTC', public.fn_ca_fee_counting_start()::timestamp AT TIME ZONE 'UTC'), edge_bounds.from_at),
              (edge_bounds.to_at, (p_to + 2)::timestamp AT TIME ZONE 'UTC')
            ) edge(start_at, end_at)
            JOIN public.rake_attributions ra
              ON ra.club_id = p_club_id
             AND (p_user_id IS NULL OR ra.player_id = p_user_id)
             AND ra.created_at >= edge.start_at AND ra.created_at < edge.end_at
           WHERE ra.rake_amount > 0
             AND public.fn_ca_launch_accounting_accepts(ra.club_id, (SELECT rr.created_at FROM public.rake_records rr WHERE rr.id = ra.rake_record_id))
          UNION ALL
          SELECT fr.club_id, fr.user_id, fr.effective_on, -fr.amount_cents
            FROM smarter_private.player_fee_redemptions fr
            CROSS JOIN bounds redemption_bounds
           WHERE (fr.effective_on::timestamp AT TIME ZONE 'UTC') >= redemption_bounds.from_at
             AND (redemption_bounds.to_at IS NULL OR (fr.effective_on::timestamp AT TIME ZONE 'UTC') < redemption_bounds.to_at)
          UNION ALL
          SELECT s.club_id, s.from_user, s.day, -s.cents FROM share s
          UNION ALL
          SELECT s.club_id, s.to_user, s.day, s.cents FROM share s
        ) d, bounds b
       WHERE d.club_id = p_club_id
         AND (p_user_id IS NULL OR d.user_id = p_user_id)
         AND d.day >= b.from_day
       GROUP BY d.user_id
    ), tournament_share AS (
      SELECT r.club_id, r.from_user, r.to_user,
             (s.charged_at AT TIME ZONE 'UTC')::date AS day,
             round(sum(s.rake_credit) * 100 * r.share_bps / 10000.0) / 100 AS fees
        FROM effective_rules r
        JOIN public.accounting_tournament_fee_sources s
          ON s.club_id = r.club_id AND s.player_id = r.from_user
         AND s.charged_at >= (r.tournament_effective_from::timestamp AT TIME ZONE 'UTC')
         AND (r.effective_until IS NULL OR s.charged_at < r.effective_until)
        CROSS JOIN bounds b
       WHERE r.tournament_effective_from IS NOT NULL
         AND s.charged_at >= b.from_at AND (b.to_at IS NULL OR s.charged_at < b.to_at)
       GROUP BY r.rule_key, r.club_id, r.from_user, r.to_user, r.share_bps, 4
    ), mtt AS (
      SELECT t.user_id AS uid, sum(t.fees) AS fees
        FROM (
          SELECT s.club_id, s.player_id AS user_id, s.rake_credit AS fees
            FROM public.accounting_tournament_fee_sources s, bounds b
           WHERE s.club_id = p_club_id AND s.charged_at >= b.from_at AND (b.to_at IS NULL OR s.charged_at < b.to_at)
          UNION ALL
          SELECT ts.club_id, ts.from_user, -ts.fees FROM tournament_share ts
          UNION ALL
          SELECT ts.club_id, ts.to_user, ts.fees FROM tournament_share ts
        ) t
       WHERE t.club_id = p_club_id AND (p_user_id IS NULL OR t.user_id = p_user_id)
       GROUP BY t.user_id
    )
    SELECT coalesce(c.uid, m.uid),
           round(coalesce(c.fees, 0), 2),
           round(coalesce(m.fees, 0), 2),
           round(coalesce(c.fees, 0) + coalesce(m.fees, 0), 2)
      FROM cash c
      FULL JOIN mtt m ON m.uid = c.uid;
  ELSE
    RETURN QUERY
    WITH bounds AS (
      SELECT greatest(coalesce(p_from, public.fn_ca_fee_counting_start()),
                      public.fn_ca_fee_counting_start()) AS from_day,
             greatest(p_from::timestamp AT TIME ZONE 'America/Chicago',
                      public.fn_ca_fee_counting_start()::timestamp AT TIME ZONE 'UTC') AS from_at,
             (p_to + 1)::timestamp AT TIME ZONE 'America/Chicago' AS to_at
    ), share AS (
      SELECT r.club_id, r.from_user, r.to_user,
             (ra.created_at AT TIME ZONE 'UTC')::date AS day,
             round(sum(round(ra.rake_amount * 100)) * r.share_bps / 10000.0)::bigint AS cents
        FROM smarter_private.player_rake_share_rules r
        CROSS JOIN bounds b
        JOIN public.rake_attributions ra
          ON ra.club_id = r.club_id AND ra.player_id = r.from_user
         AND ra.created_at >= r.effective_from
         AND (r.effective_until IS NULL OR ra.created_at < r.effective_until)
       WHERE r.club_id = p_club_id
         AND (p_user_id IS NULL OR p_user_id IN (r.from_user, r.to_user))
         AND ra.created_at >= b.from_at AND (b.to_at IS NULL OR ra.created_at < b.to_at)
         AND ra.rake_amount > 0
         AND public.fn_ca_launch_accounting_accepts(ra.club_id, (SELECT rr.created_at FROM public.rake_records rr WHERE rr.id = ra.rake_record_id))
       GROUP BY r.rule_key, r.club_id, r.from_user, r.to_user, r.share_bps, 4
    ), cash AS (
      SELECT d.user_id AS uid, sum(d.rake_cents)::numeric / 100 AS fees
        FROM (
          SELECT du.club_id, du.user_id, du.day, du.rake_cents
            FROM public.ca_club_rake_daily_user du
           WHERE du.club_id = p_club_id AND (p_user_id IS NULL OR du.user_id = p_user_id)
             AND du.day >= greatest(coalesce(p_from, public.fn_ca_fee_counting_start()), public.fn_ca_fee_counting_start())
             AND (p_to IS NULL OR du.day <= p_to + 1)
          UNION ALL
          SELECT ra.club_id, ra.player_id, (ra.created_at AT TIME ZONE 'UTC')::date,
                 -round(ra.rake_amount * 100)::bigint
            FROM bounds edge_bounds
            CROSS JOIN LATERAL (VALUES
              (greatest(p_from::timestamp AT TIME ZONE 'UTC', public.fn_ca_fee_counting_start()::timestamp AT TIME ZONE 'UTC'), edge_bounds.from_at),
              (edge_bounds.to_at, (p_to + 2)::timestamp AT TIME ZONE 'UTC')
            ) edge(start_at, end_at)
            JOIN public.rake_attributions ra
              ON ra.club_id = p_club_id
             AND (p_user_id IS NULL OR ra.player_id = p_user_id)
             AND ra.created_at >= edge.start_at AND ra.created_at < edge.end_at
           WHERE ra.rake_amount > 0
             AND public.fn_ca_launch_accounting_accepts(ra.club_id, (SELECT rr.created_at FROM public.rake_records rr WHERE rr.id = ra.rake_record_id))
          UNION ALL
          SELECT fr.club_id, fr.user_id, fr.effective_on, -fr.amount_cents
            FROM smarter_private.player_fee_redemptions fr
            CROSS JOIN bounds redemption_bounds
           WHERE (fr.effective_on::timestamp AT TIME ZONE 'UTC') >= redemption_bounds.from_at
             AND (redemption_bounds.to_at IS NULL OR (fr.effective_on::timestamp AT TIME ZONE 'UTC') < redemption_bounds.to_at)
          UNION ALL
          SELECT s.club_id, s.from_user, s.day, -s.cents FROM share s
          UNION ALL
          SELECT s.club_id, s.to_user, s.day, s.cents FROM share s
        ) d, bounds b
       WHERE d.club_id = p_club_id
         AND (p_user_id IS NULL OR d.user_id = p_user_id)
         AND d.day >= b.from_day
       GROUP BY d.user_id
    ), tournament_share AS (
      SELECT r.club_id, r.from_user, r.to_user,
             (s.charged_at AT TIME ZONE 'UTC')::date AS day,
             round(sum(s.rake_credit) * 100 * r.share_bps / 10000.0) / 100 AS fees
        FROM smarter_private.player_rake_share_rules r
        JOIN public.accounting_tournament_fee_sources s
          ON s.club_id = r.club_id AND s.player_id = r.from_user
         AND s.charged_at >= (r.tournament_effective_from::timestamp AT TIME ZONE 'UTC')
         AND (r.effective_until IS NULL OR s.charged_at < r.effective_until)
        CROSS JOIN bounds b
       WHERE r.club_id = p_club_id AND r.tournament_effective_from IS NOT NULL
         AND (p_user_id IS NULL OR p_user_id IN (r.from_user, r.to_user))
         AND s.charged_at >= b.from_at AND (b.to_at IS NULL OR s.charged_at < b.to_at)
       GROUP BY r.rule_key, r.club_id, r.from_user, r.to_user, r.share_bps, 4
    ), mtt AS (
      SELECT t.user_id AS uid, sum(t.fees) AS fees
        FROM (
          SELECT s.club_id, s.player_id AS user_id, s.rake_credit AS fees
            FROM public.accounting_tournament_fee_sources s, bounds b
           WHERE s.club_id = p_club_id AND s.charged_at >= b.from_at AND (b.to_at IS NULL OR s.charged_at < b.to_at)
          UNION ALL
          SELECT ts.club_id, ts.from_user, -ts.fees FROM tournament_share ts
          UNION ALL
          SELECT ts.club_id, ts.to_user, ts.fees FROM tournament_share ts
        ) t
       WHERE t.club_id = p_club_id AND (p_user_id IS NULL OR t.user_id = p_user_id)
       GROUP BY t.user_id
    )
    SELECT coalesce(c.uid, m.uid),
           round(coalesce(c.fees, 0), 2),
           round(coalesce(m.fees, 0), 2),
           round(coalesce(c.fees, 0) + coalesce(m.fees, 0), 2)
      FROM cash c
      FULL JOIN mtt m ON m.uid = c.uid;
  END IF;
END;
$function$;

REVOKE ALL ON FUNCTION public.ca_club_member_chicago_fee_totals(uuid, date, date, uuid)
  FROM PUBLIC, anon, authenticated, service_role;

-- 3. public.fn_ca_club_pacific_member_fee_totals
CREATE OR REPLACE FUNCTION public.fn_ca_club_pacific_member_fee_totals(p_club_id uuid, p_from date, p_to date, p_user_id uuid)
 RETURNS TABLE(user_id uuid, cash_fees numeric, tournament_fees numeric, total_fees numeric)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
 SELECT * FROM public.ca_club_member_fee_totals(p_club_id,NULL,NULL,p_user_id) WHERE p_from IS NULL AND p_to IS NULL
 UNION ALL
 SELECT * FROM (
  WITH bounds AS (
    SELECT greatest(coalesce(p_from, public.fn_ca_fee_counting_start()),
                    public.fn_ca_fee_counting_start()) AS from_day,
 greatest(p_from::timestamp AT TIME ZONE 'America/Los_Angeles',public.fn_ca_fee_counting_start()::timestamp AT TIME ZONE 'UTC') AS from_at,
 (p_to+1)::timestamp AT TIME ZONE 'America/Los_Angeles' AS to_at
  ), effective_rules AS MATERIALIZED (
    SELECT er.*
      FROM smarter_private.fn_effective_player_rake_share_rules(p_club_id) er
     WHERE p_user_id IS NULL OR p_user_id IN (er.from_user, er.to_user)
  ), share AS (
    SELECT r.club_id, r.from_user, r.to_user,
           (ra.created_at AT TIME ZONE 'UTC')::date AS day,
           round(sum(round(ra.rake_amount * 100)) * r.share_bps / 10000.0)::bigint AS cents
      FROM effective_rules r
      CROSS JOIN bounds b
      JOIN public.rake_attributions ra
        ON ra.club_id = r.club_id AND ra.player_id = r.from_user
       AND ra.created_at >= r.effective_from
       AND (r.effective_until IS NULL OR ra.created_at < r.effective_until)
     WHERE ra.created_at>=b.from_at AND (b.to_at IS NULL OR ra.created_at<b.to_at)
       AND ra.rake_amount > 0
       AND public.fn_ca_launch_accounting_accepts(ra.club_id,(SELECT rr.created_at FROM public.rake_records rr WHERE rr.id=ra.rake_record_id))
     GROUP BY r.rule_key, r.club_id, r.from_user, r.to_user, r.share_bps, 4
  ), cash AS (
    SELECT d.user_id AS uid, sum(d.rake_cents)::numeric / 100 AS fees
      FROM (
       SELECT club_id,user_id,day,rake_cents FROM public.ca_club_rake_daily_user
        WHERE club_id=p_club_id AND (p_user_id IS NULL OR user_id=p_user_id)
          AND day >= greatest(coalesce(p_from,public.fn_ca_fee_counting_start()),public.fn_ca_fee_counting_start())
          AND (p_to IS NULL OR day <= p_to+1)
       UNION ALL
       SELECT ra.club_id,ra.player_id,(ra.created_at AT TIME ZONE 'UTC')::date,
              -round(ra.rake_amount*100)::bigint
       FROM bounds edge_bounds
       CROSS JOIN LATERAL (VALUES
         (greatest(p_from::timestamp AT TIME ZONE 'UTC',public.fn_ca_fee_counting_start()::timestamp AT TIME ZONE 'UTC'),edge_bounds.from_at),
         (edge_bounds.to_at,(p_to+2)::timestamp AT TIME ZONE 'UTC')
       ) edge(start_at,end_at)
       JOIN public.rake_attributions ra ON ra.club_id=p_club_id
         AND (p_user_id IS NULL OR ra.player_id=p_user_id) AND ra.created_at>=edge.start_at AND ra.created_at<edge.end_at
       WHERE ra.rake_amount>0
         AND public.fn_ca_launch_accounting_accepts(ra.club_id,(SELECT rr.created_at FROM public.rake_records rr WHERE rr.id=ra.rake_record_id))
       UNION ALL
       SELECT club_id,user_id,effective_on,-amount_cents
         FROM smarter_private.player_fee_redemptions CROSS JOIN bounds redemption_bounds
 WHERE (effective_on::timestamp AT TIME ZONE 'UTC')>=redemption_bounds.from_at
 AND (redemption_bounds.to_at IS NULL OR (effective_on::timestamp AT TIME ZONE 'UTC')<redemption_bounds.to_at)
       UNION ALL
       SELECT club_id,from_user,day,-cents FROM share
       UNION ALL
       SELECT club_id,to_user,day,cents FROM share) d, bounds b
     WHERE d.club_id = p_club_id
       AND (p_user_id IS NULL OR d.user_id = p_user_id)
       AND d.day >= b.from_day
     GROUP BY d.user_id
  ), tournament_share AS (
    SELECT r.club_id,r.from_user,r.to_user,
           (s.charged_at AT TIME ZONE 'UTC')::date AS day,
           round(sum(s.rake_credit)*100*r.share_bps/10000.0)/100 AS fees
      FROM effective_rules r
      JOIN public.accounting_tournament_fee_sources s
        ON s.club_id=r.club_id AND s.player_id=r.from_user
       AND s.charged_at >= (r.tournament_effective_from::timestamp AT TIME ZONE 'UTC')
       AND (r.effective_until IS NULL OR s.charged_at<r.effective_until)
      CROSS JOIN bounds b
     WHERE r.tournament_effective_from IS NOT NULL
       AND s.charged_at>=b.from_at AND (b.to_at IS NULL OR s.charged_at<b.to_at)
     GROUP BY r.rule_key,r.club_id,r.from_user,r.to_user,r.share_bps,4
  ), mtt AS (
    SELECT t.user_id AS uid,sum(t.fees) AS fees
      FROM (
        SELECT club_id,player_id AS user_id,rake_credit AS fees FROM public.accounting_tournament_fee_sources,bounds b WHERE club_id=p_club_id AND charged_at>=b.from_at AND (b.to_at IS NULL OR charged_at<b.to_at)
        UNION ALL
        SELECT club_id,from_user,-fees FROM tournament_share
        UNION ALL
        SELECT club_id,to_user,fees FROM tournament_share
      ) t
     WHERE t.club_id=p_club_id AND (p_user_id IS NULL OR t.user_id=p_user_id)
     GROUP BY t.user_id
  )
  SELECT coalesce(c.uid, m.uid),
         round(coalesce(c.fees, 0), 2),
         round(coalesce(m.fees, 0), 2),
         round(coalesce(c.fees, 0) + coalesce(m.fees, 0), 2)
    FROM cash c
    FULL JOIN mtt m ON m.uid = c.uid
 ) dated WHERE p_from IS NOT NULL OR p_to IS NOT NULL;
$function$;

REVOKE ALL ON FUNCTION public.fn_ca_club_pacific_member_fee_totals(uuid, date, date, uuid)
  FROM PUBLIC, anon, authenticated, service_role;

-- 4. public.ca_club_member_period_fee_totals
CREATE OR REPLACE FUNCTION public.ca_club_member_period_fee_totals(p_club_id uuid, p_user_ids uuid[], p_from date, p_until timestamp with time zone)
 RETURNS TABLE(user_id uuid, total_fees numeric)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
 WITH bounds AS (
  SELECT greatest(coalesce(p_from,public.fn_ca_fee_counting_start()),public.fn_ca_fee_counting_start()) d,p_until e
 ), b AS MATERIALIZED (
  SELECT d,e,public.fn_ca_launch_accounting_cutoff('club',p_club_id) cutoff,CASE WHEN p_from IS NULL THEN d::timestamp AT TIME ZONE 'UTC'
   ELSE greatest(d::timestamp AT TIME ZONE 'UTC',p_from::timestamp AT TIME ZONE 'America/Chicago') END s,
   d::timestamp AT TIME ZONE 'UTC' us,
   ((e AT TIME ZONE 'UTC')::date+1)::timestamp AT TIME ZONE 'UTC' ue FROM bounds
 ), wanted AS MATERIALIZED (
  SELECT DISTINCT u uid FROM unnest(coalesce(p_user_ids,ARRAY[]::uuid[])) u WHERE u IS NOT NULL
 ), cash_daily AS (
  SELECT d.user_id uid,sum(d.rake_cents)/100.0 amount
  FROM wanted w JOIN public.ca_club_rake_daily_user d ON d.user_id=w.uid CROSS JOIN b
  WHERE d.club_id=p_club_id AND d.day>=b.d AND d.day<=(b.e AT TIME ZONE 'UTC')::date GROUP BY d.user_id
 ), mtt_daily AS (
  SELECT d.user_id uid,sum(d.fees) amount
  FROM wanted w JOIN public.ca_club_member_tournament_fee_daily d ON d.user_id=w.uid CROSS JOIN b
  WHERE d.club_id=p_club_id AND d.day>=b.d AND d.day<=(b.e AT TIME ZONE 'UTC')::date GROUP BY d.user_id
 ), share AS (
  SELECT r.from_user,r.to_user,
   round(sum(round(ra.rake_amount*100))*r.share_bps/10000.0)/100 amount
  FROM smarter_private.fn_effective_player_rake_share_rules(p_club_id) r
  JOIN public.rake_attributions ra ON ra.club_id=r.club_id AND ra.player_id=r.from_user
   AND ra.created_at>=r.effective_from AND (r.effective_until IS NULL OR ra.created_at<r.effective_until)
  CROSS JOIN b
  WHERE (r.from_user IN(SELECT uid FROM wanted) OR r.to_user IN(SELECT uid FROM wanted))
   AND ra.rake_amount>0 AND ra.created_at>=b.s AND ra.created_at<b.e
   AND CASE WHEN b.cutoff IS NULL THEN true ELSE EXISTS(
    SELECT 1 FROM public.rake_records rr WHERE rr.id=ra.rake_record_id
     AND rr.created_at IS NOT NULL AND isfinite(rr.created_at) AND rr.created_at>=b.cutoff)END
  GROUP BY r.rule_key,r.from_user,r.to_user,r.share_bps,(ra.created_at AT TIME ZONE 'UTC')::date
 ), cash_edges AS (
  SELECT ra.player_id uid,-sum(round(ra.rake_amount*100))/100 amount
  FROM wanted w CROSS JOIN b
  CROSS JOIN LATERAL(VALUES(b.us,b.s),(b.e,b.ue)) edge(start_at,end_at)
  JOIN public.rake_attributions ra ON ra.player_id=w.uid
   AND ra.created_at>=edge.start_at AND ra.created_at<edge.end_at
  WHERE ra.club_id=p_club_id AND ra.rake_amount>0
   AND CASE WHEN b.cutoff IS NULL THEN true ELSE EXISTS(
    SELECT 1 FROM public.rake_records rr WHERE rr.id=ra.rake_record_id
     AND rr.created_at IS NOT NULL AND isfinite(rr.created_at) AND rr.created_at>=b.cutoff)END
  GROUP BY ra.player_id
 ), mtt_edges AS (
  SELECT t.player_id uid,-sum(t.rake_credit) amount
  FROM wanted w CROSS JOIN b
  CROSS JOIN LATERAL(VALUES(b.us,b.s),(b.e,b.ue)) edge(start_at,end_at)
  JOIN public.accounting_tournament_fee_sources t ON t.player_id=w.uid
   AND t.charged_at>=edge.start_at AND t.charged_at<edge.end_at
  WHERE t.club_id=p_club_id GROUP BY t.player_id
 ), amounts AS (
  SELECT uid,amount FROM cash_daily UNION ALL SELECT uid,amount FROM mtt_daily
  UNION ALL SELECT from_user,-amount FROM share
  UNION ALL SELECT to_user,amount FROM share
  UNION ALL SELECT uid,amount FROM cash_edges UNION ALL SELECT uid,amount FROM mtt_edges
  UNION ALL SELECT r.user_id,-r.amount_cents/100.0
   FROM wanted w JOIN smarter_private.player_fee_redemptions r ON r.user_id=w.uid CROSS JOIN b
   WHERE r.club_id=p_club_id AND r.effective_on>=b.d AND r.effective_on<=(b.e AT TIME ZONE 'America/Chicago')::date
 ) SELECT w.uid,round(coalesce(sum(a.amount),0),2)
 FROM wanted w LEFT JOIN amounts a ON a.uid=w.uid GROUP BY w.uid;
$function$;

REVOKE ALL ON FUNCTION public.ca_club_member_period_fee_totals(uuid, uuid[], date, timestamp with time zone)
  FROM PUBLIC, anon, authenticated, service_role;

-- 5. public.ca_club_member_statistics
CREATE OR REPLACE FUNCTION public.ca_club_member_statistics(p_club_id uuid, p_user_id uuid, p_variant text DEFAULT NULL::text, p_from date DEFAULT NULL::date, p_to date DEFAULT NULL::date)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_access text := public.ca_club_roster_access(p_club_id, p_user_id);
  v_variant text := NULLIF(lower(btrim(COALESCE(p_variant, ''))), '');
  v_from timestamptz := CASE WHEN p_from IS NULL THEN NULL ELSE p_from::timestamp AT TIME ZONE 'America/Chicago' END;
  v_to timestamptz := CASE WHEN p_to IS NULL THEN NULL ELSE (p_to + 1)::timestamp AT TIME ZONE 'America/Chicago' END;
  v_viewer_is_member boolean;
  v_target_is_member boolean;
  v_variant_cash_share numeric := 0;
  v_variant_mtt_fees numeric := 0;
  v_out jsonb;
BEGIN
  IF v_access NOT IN ('staff','downline','service') THEN
    v_viewer_is_member := auth.uid() IS NOT NULL AND EXISTS (
      SELECT 1 FROM public.club_members cm
       WHERE cm.club_id = p_club_id AND cm.user_id = auth.uid()
         AND coalesce(cm.status, 'approved') IN ('active', 'approved'));
    v_target_is_member := EXISTS (
      SELECT 1 FROM public.club_members cm
       WHERE cm.club_id = p_club_id AND cm.user_id = p_user_id
         AND coalesce(cm.status, 'approved') IN ('active', 'approved'));
    RETURN jsonb_build_object(
      'authorized', false,
      'reason', CASE WHEN v_viewer_is_member AND NOT v_target_is_member
                     THEN 'not_member' ELSE 'restricted' END);
  END IF;

  IF p_from IS NOT NULL AND p_to IS NOT NULL AND p_from > p_to THEN
    RAISE EXCEPTION 'The Start Date Must Come Before The End Date' USING ERRCODE='22023';
  END IF;

  IF NOT EXISTS(SELECT 1 FROM public.club_member_daily_facts_state WHERE singleton AND initialized)
  THEN RAISE EXCEPTION 'Member daily facts are not initialized'; END IF;

  IF v_variant IS NOT NULL AND v_variant <> 'all' THEN
    IF to_regprocedure('smarter_private.fn_effective_player_rake_share_rules(uuid)') IS NOT NULL THEN
      IF EXISTS (SELECT 1 FROM smarter_private.player_rake_share_rules r WHERE r.club_id = p_club_id) THEN
        WITH rules AS MATERIALIZED (
          SELECT r.*
            FROM smarter_private.fn_effective_player_rake_share_rules(p_club_id) r
           WHERE p_user_id IN (r.from_user, r.to_user)
        ), cash_variant_share AS (
          SELECT r.from_user, r.to_user,
                 round(sum(round(hf.rake_paid * 100)) * r.share_bps / 10000.0) / 100 AS fees
            FROM rules r
            JOIN public.ca_hand_facts hf
              ON hf.user_id = r.from_user
             AND hf.tournament_id IS NULL
             AND lower(hf.game_variant) = v_variant
             AND hf.rake_paid > 0
             AND hf.played_at >= greatest(
                   r.effective_from,
                   coalesce(v_from, '-infinity'::timestamptz),
                   public.fn_ca_fee_counting_start()::timestamp AT TIME ZONE 'UTC'
                 )
             AND (r.effective_until IS NULL OR hf.played_at < r.effective_until)
             AND (v_to IS NULL OR hf.played_at < v_to)
             AND (hf.played_at AT TIME ZONE 'UTC')::date >= public.fn_ca_fee_counting_start()
           WHERE public.fn_member_record_fact_club(hf) = p_club_id
             AND public.fn_ca_launch_accounting_accepts(p_club_id, hf.played_at)
           GROUP BY r.rule_key, r.from_user, r.to_user, r.share_bps, (hf.played_at AT TIME ZONE 'UTC')::date
        )
        SELECT coalesce(sum(CASE WHEN s.from_user = p_user_id THEN -s.fees ELSE s.fees END), 0)
          INTO v_variant_cash_share
          FROM cash_variant_share s;
      END IF;

      WITH receipts AS MATERIALIZED (
        SELECT receipt.*
          FROM public.accounting_tournament_fee_sources receipt
          JOIN public.tournaments tournament ON tournament.id = receipt.tournament_id
         WHERE receipt.club_id = p_club_id
           AND lower(tournament.game_type) = v_variant
           AND receipt.charged_at >= greatest(coalesce(v_from, '-infinity'::timestamptz), public.fn_ca_fee_counting_start()::timestamp AT TIME ZONE 'UTC')
           AND (v_to IS NULL OR receipt.charged_at < v_to)
           AND (receipt.player_id = p_user_id OR receipt.player_id IN (
             SELECT r.from_user
               FROM smarter_private.fn_effective_player_rake_share_rules(p_club_id) r
              WHERE r.to_user = p_user_id AND r.tournament_effective_from IS NOT NULL
           ))
      ), tournament_share AS (
        SELECT r.rule_key, r.from_user, r.to_user,
               (receipt.charged_at AT TIME ZONE 'UTC')::date AS day,
               round(sum(receipt.rake_credit) * 100 * r.share_bps / 10000.0) / 100 AS fees
          FROM receipts receipt
          JOIN smarter_private.fn_effective_player_rake_share_rules(p_club_id) r
            ON r.club_id = receipt.club_id AND r.from_user = receipt.player_id
           AND receipt.charged_at >= (r.tournament_effective_from::timestamp AT TIME ZONE 'UTC')
           AND (r.effective_until IS NULL OR receipt.charged_at < r.effective_until)
         WHERE r.tournament_effective_from IS NOT NULL AND p_user_id IN (r.from_user, r.to_user)
         GROUP BY r.rule_key, r.from_user, r.to_user, r.share_bps, 4
      )
      SELECT coalesce(sum(credit.fees), 0)
        INTO v_variant_mtt_fees
        FROM (
          SELECT receipt.rake_credit AS fees FROM receipts receipt WHERE receipt.player_id = p_user_id
          UNION ALL
          SELECT CASE WHEN from_user = p_user_id THEN -fees ELSE fees END FROM tournament_share
        ) credit;
    ELSE
      WITH receipts AS MATERIALIZED (
        SELECT receipt.*
          FROM public.accounting_tournament_fee_sources receipt
          JOIN public.tournaments tournament ON tournament.id = receipt.tournament_id
         WHERE receipt.club_id = p_club_id
           AND lower(tournament.game_type) = v_variant
           AND receipt.charged_at >= greatest(coalesce(v_from, '-infinity'::timestamptz), public.fn_ca_fee_counting_start()::timestamp AT TIME ZONE 'UTC')
           AND (v_to IS NULL OR receipt.charged_at < v_to)
           AND (receipt.player_id = p_user_id OR receipt.player_id IN (
             SELECT r.from_user FROM smarter_private.player_rake_share_rules r
              WHERE r.club_id = p_club_id AND r.to_user = p_user_id
           ))
      ), tournament_share AS (
        SELECT r.rule_key, r.from_user, r.to_user,
               (receipt.charged_at AT TIME ZONE 'UTC')::date AS day,
               round(sum(receipt.rake_credit) * 100 * r.share_bps / 10000.0) / 100 AS fees
          FROM receipts receipt
          JOIN smarter_private.player_rake_share_rules r
            ON r.club_id = receipt.club_id AND r.from_user = receipt.player_id
           AND receipt.charged_at >= (r.tournament_effective_from::timestamp AT TIME ZONE 'UTC')
           AND (r.effective_until IS NULL OR receipt.charged_at < r.effective_until)
         WHERE r.tournament_effective_from IS NOT NULL AND p_user_id IN (r.from_user, r.to_user)
         GROUP BY r.rule_key, r.from_user, r.to_user, r.share_bps, 4
      )
      SELECT coalesce(sum(credit.fees), 0)
        INTO v_variant_mtt_fees
        FROM (
          SELECT receipt.rake_credit AS fees FROM receipts receipt WHERE receipt.player_id = p_user_id
          UNION ALL
          SELECT CASE WHEN from_user = p_user_id THEN -fees ELSE fees END FROM tournament_share
        ) credit;
    END IF;
  END IF;

  WITH agg AS (
    SELECT coalesce(sum(f.hands),0)::bigint AS hands,
           coalesce(sum(f.wins),0)::bigint AS wins,
           coalesce(sum(f.vpip_hands),0)::bigint AS vpip_hands,
           coalesce(sum(f.pfr_hands),0)::bigint AS pfr_hands,
           coalesce(sum(f.tb_hands),0)::bigint AS tb_hands,
           coalesce(sum(f.faced_tb),0)::bigint AS faced_tb,
           coalesce(sum(f.folded_tb),0)::bigint AS folded_tb,
           coalesce(sum(f.cb_hands),0)::bigint AS cb_hands,
           coalesce(sum(f.cb_opps),0)::bigint AS cb_opps,
           coalesce(sum(f.fees) FILTER (WHERE f.played_on >= public.fn_ca_fee_counting_start()),0) AS fees,
           coalesce(sum(f.net) FILTER (WHERE NOT f.is_mtt),0) AS net
      FROM public.ca_member_record_chicago_facts(p_club_id,p_user_id,p_from,p_to) f
     WHERE f.club_id=p_club_id AND f.user_id=p_user_id
       AND (v_variant IS NULL OR v_variant='all' OR f.game_variant=v_variant)
  ), vars AS (
    SELECT coalesce(jsonb_agg(v.game_variant ORDER BY v.game_variant),'[]'::jsonb) AS list
      FROM (SELECT DISTINCT f.game_variant FROM public.ca_member_record_daily_facts(p_club_id,p_user_id,NULL,NULL) f
             WHERE f.club_id=p_club_id AND f.user_id=p_user_id
               AND f.game_variant IS NOT NULL AND f.hands>0) v
  )
  SELECT jsonb_build_object(
    'authorized', true, 'variant', COALESCE(v_variant,'all'), 'variants', vars.list,
    'hands', a.hands,
    'hands_won', a.wins,
    'win_rate', COALESCE(round(100.0*a.wins/NULLIF(a.hands,0),2),0),
    'vpip', COALESCE(round(100.0*a.vpip_hands/NULLIF(a.hands,0),2),0),
    'pfr',  COALESCE(round(100.0*a.pfr_hands/NULLIF(a.hands,0),2),0),
    'three_bet', COALESCE(round(100.0*a.tb_hands/NULLIF(a.hands,0),2),0),
    'three_bet_basis', 'hands',
    'three_bets', a.tb_hands,
    'fold_to_three_bet', COALESCE(round(100.0*a.folded_tb/NULLIF(a.faced_tb,0),2),0),
    'faced_three_bets', a.faced_tb,
    'cbet', COALESCE(round(100.0*a.cb_hands/NULLIF(a.cb_opps,0),2),0),
    'cbet_opportunities', a.cb_opps,
    'net', round(a.net + public.ca_club_member_jackpot_money(p_club_id,p_user_id,v_from,v_to,v_variant) + CASE WHEN v_variant IS NULL OR v_variant='all'
      THEN coalesce(public.ca_club_member_tournament_money(p_club_id, p_user_id, v_from, v_to), 0)
      ELSE coalesce((SELECT sum(leg.signed) FROM (
             SELECT l.amount AS signed
               FROM public.chip_ledger l JOIN public.tournaments t ON t.id = l.tournament_id
              WHERE l.club_id = p_club_id AND l.to_entity_id = p_user_id
                AND l.to_type = 'player_wallet' AND l.from_type = 'prize_liability'
                AND l.tournament_id IS NOT NULL AND l.status = 'posted'
                AND (v_from IS NULL OR l.created_at >= v_from)
                AND (v_to IS NULL OR l.created_at < v_to)
                AND lower(t.game_type) = v_variant
             UNION ALL
             SELECT -l.amount
               FROM public.chip_ledger l JOIN public.tournaments t ON t.id = l.tournament_id
              WHERE l.club_id = p_club_id AND l.from_entity_id = p_user_id
                AND l.from_type = 'player_wallet' AND l.to_type = 'prize_liability'
                AND l.tournament_id IS NOT NULL AND l.status = 'posted'
                AND (v_from IS NULL OR l.created_at >= v_from)
                AND (v_to IS NULL OR l.created_at < v_to)
                AND lower(t.game_type) = v_variant) leg), 0) END, 2),
    'fees', CASE WHEN v_variant IS NULL OR v_variant='all'
                 THEN coalesce((SELECT lf.total_fees FROM public.ca_club_member_chicago_fee_totals(p_club_id, p_from, p_to, p_user_id) lf
                                 WHERE lf.user_id=p_user_id), 0)
                 ELSE round(a.fees + v_variant_cash_share + v_variant_mtt_fees, 2) END,
    'from', p_from, 'to', p_to, 'is_overall', p_from IS NULL AND p_to IS NULL
  ) INTO v_out FROM agg a CROSS JOIN vars;
  RETURN v_out;
END;
$function$;

REVOKE ALL ON FUNCTION public.ca_club_member_statistics(uuid, uuid, text, date, date)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.ca_club_member_statistics(uuid, uuid, text, date, date)
  TO authenticated, service_role;

-- 6. smarter_private.fn_player_rake_share_calendar_cents
CREATE OR REPLACE FUNCTION smarter_private.fn_player_rake_share_calendar_cents(p_user uuid, p_since timestamptz, p_until timestamptz, p_asset text)
 RETURNS TABLE(share_club_id uuid, share_day date, share_cents bigint)
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  IF p_user IS NULL OR NOT EXISTS (
    SELECT 1
      FROM smarter_private.player_rake_share_rules r
      JOIN public.clubs c ON c.id = r.club_id
     WHERE coalesce(c.asset, 'chips') = p_asset
       AND (p_user IN (r.from_user, r.to_user) OR r.include_downline)
  ) THEN
    RETURN;
  END IF;

  IF NOT EXISTS (
    SELECT 1
      FROM smarter_private.fn_effective_player_rake_share_rules(NULL) er
      JOIN public.clubs c ON c.id = er.club_id
     WHERE p_user IN (er.from_user, er.to_user)
       AND coalesce(c.asset, 'chips') = p_asset
  ) THEN
    RETURN;
  END IF;

  RETURN QUERY
  WITH rules AS MATERIALIZED (
    SELECT r.rule_key, r.club_id, r.from_user, r.to_user, r.share_bps,
           greatest(r.effective_from, coalesce(p_since, '-infinity'::timestamptz)) AS from_at,
           least(r.effective_until, p_until) AS effective_until
      FROM smarter_private.fn_effective_player_rake_share_rules(NULL) r
      JOIN public.clubs c ON c.id = r.club_id
     WHERE p_user IN (r.from_user, r.to_user)
       AND coalesce(c.asset, 'chips') = p_asset
  ), receipts AS MATERIALIZED (
    SELECT DISTINCT ON (fr.table_id, fr.account_entity_id, fr.seat_joined_at)
           fr.table_id, fr.account_entity_id, fr.seat_joined_at, fr.funding_club_id
      FROM public.cash_participant_funding_receipts fr
     WHERE fr.account_entity_id IN (SELECT rules.from_user FROM rules)
       AND fr.operation_kind = 'buyin'
     ORDER BY fr.table_id, fr.account_entity_id, fr.seat_joined_at, fr.recorded_at DESC, fr.id DESC
  ), funding AS MATERIALIZED (
    SELECT x.*, lead(x.seat_joined_at) OVER (
             PARTITION BY x.table_id, x.account_entity_id ORDER BY x.seat_joined_at) AS until_at
      FROM receipts x
  ), shared AS (
    SELECT r.rule_key, r.club_id, r.from_user, r.share_bps,
           (f.played_at AT TIME ZONE 'UTC')::date AS day,
           sum(coalesce(f.rake_paid, 0)) AS rake
      FROM rules r
      JOIN public.ca_hand_facts f
        ON f.user_id = r.from_user AND f.tournament_id IS NULL
       AND f.played_at >= r.from_at
       AND (r.effective_until IS NULL OR f.played_at < r.effective_until)
      LEFT JOIN funding x
        ON x.account_entity_id = f.user_id AND x.table_id = f.table_id
       AND f.played_at >= x.seat_joined_at AND (x.until_at IS NULL OR f.played_at < x.until_at)
      LEFT JOIN public.rake_attributions ra
        ON x.funding_club_id IS NULL AND ra.hand_id = f.hand_id AND ra.player_id = f.user_id
     WHERE coalesce(x.funding_club_id, ra.club_id, f.club_id) = r.club_id
     GROUP BY r.rule_key, r.club_id, r.from_user, r.share_bps, 5
  )
  SELECT s.club_id, s.day,
         (CASE WHEN s.from_user = p_user THEN -1 ELSE 1 END)
           * round(s.rake * s.share_bps / 100)::bigint
    FROM shared s;
END;
$function$;

REVOKE ALL ON FUNCTION smarter_private.fn_player_rake_share_calendar_cents(uuid, timestamptz, timestamptz, text)
  FROM PUBLIC, anon, authenticated, service_role;

-- 7. smarter_private.fn_player_rake_share_hand_cents
CREATE OR REPLACE FUNCTION smarter_private.fn_player_rake_share_hand_cents(p_user uuid, p_since timestamp with time zone, p_asset text)
 RETURNS TABLE(share_club_id uuid, share_day date, share_cents bigint)
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  IF p_user IS NULL OR NOT EXISTS (
    SELECT 1
      FROM smarter_private.player_rake_share_rules r
      JOIN public.clubs c ON c.id = r.club_id
     WHERE coalesce(c.asset, 'chips') = p_asset
       AND (p_user IN (r.from_user, r.to_user) OR r.include_downline)
  ) THEN
    RETURN;
  END IF;

  IF NOT EXISTS (
    SELECT 1
      FROM smarter_private.fn_effective_player_rake_share_rules(NULL) er
      JOIN public.clubs c ON c.id = er.club_id
     WHERE p_user IN (er.from_user, er.to_user)
       AND coalesce(c.asset, 'chips') = p_asset
  ) THEN
    RETURN;
  END IF;

  RETURN QUERY
  WITH rules AS MATERIALIZED (
    SELECT r.rule_key, r.club_id, r.from_user, r.to_user, r.share_bps,
           greatest(r.effective_from, coalesce(p_since, '-infinity'::timestamptz)) AS from_at,
           r.effective_until
      FROM smarter_private.fn_effective_player_rake_share_rules(NULL) r
      JOIN public.clubs c ON c.id = r.club_id
     WHERE p_user IN (r.from_user, r.to_user)
       AND coalesce(c.asset, 'chips') = p_asset
  ), receipts AS MATERIALIZED (
    SELECT DISTINCT ON (fr.table_id, fr.account_entity_id, fr.seat_joined_at)
           fr.table_id, fr.account_entity_id, fr.seat_joined_at, fr.funding_club_id
      FROM public.cash_participant_funding_receipts fr
     WHERE fr.account_entity_id IN (SELECT rules.from_user FROM rules)
       AND fr.operation_kind = 'buyin'
     ORDER BY fr.table_id, fr.account_entity_id, fr.seat_joined_at, fr.recorded_at DESC, fr.id DESC
  ), funding AS MATERIALIZED (
    SELECT x.*, lead(x.seat_joined_at) OVER (
             PARTITION BY x.table_id, x.account_entity_id ORDER BY x.seat_joined_at) AS until_at
      FROM receipts x
  ), shared AS (
    SELECT r.rule_key, r.club_id, r.from_user, r.share_bps,
           (f.played_at AT TIME ZONE 'UTC')::date AS day,
           sum(coalesce(f.rake_paid, 0)) AS rake
      FROM rules r
      JOIN public.ca_hand_facts f
        ON f.user_id = r.from_user AND f.tournament_id IS NULL
       AND f.played_at >= r.from_at
       AND (r.effective_until IS NULL OR f.played_at < r.effective_until)
      LEFT JOIN funding x
        ON x.account_entity_id = f.user_id AND x.table_id = f.table_id
       AND f.played_at >= x.seat_joined_at AND (x.until_at IS NULL OR f.played_at < x.until_at)
      LEFT JOIN public.rake_attributions ra
        ON x.funding_club_id IS NULL AND ra.hand_id = f.hand_id AND ra.player_id = f.user_id
     WHERE coalesce(x.funding_club_id, ra.club_id, f.club_id) = r.club_id
     GROUP BY r.rule_key, r.club_id, r.from_user, r.share_bps, 5
  )
  SELECT s.club_id, s.day,
         (CASE WHEN s.from_user = p_user THEN -1 ELSE 1 END)
           * round(s.rake * s.share_bps / 100)::bigint
    FROM shared s;
END;
$function$;

REVOKE ALL ON FUNCTION smarter_private.fn_player_rake_share_hand_cents(uuid, timestamp with time zone, text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION smarter_private.fn_player_rake_share_hand_cents(uuid, timestamp with time zone, text)
  TO service_role;

-- 8. public.ca_player_rake_stats_calendar
CREATE OR REPLACE FUNCTION public.ca_player_rake_stats_calendar(p_user uuid, p_days integer, p_asset text, p_tz text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_calendar_from timestamptz;
  v_calendar_to timestamptz;
  v_fee_redemption numeric := 0;
  v_rake_share numeric := 0;
  v_uid uuid;
  v_since timestamptz;
  v_hands bigint := 0;
  v_raked_hands bigint := 0;
  v_rake numeric := 0;
  v_bb numeric := 0;
  v_first timestamptz;
  v_last timestamptz;
  v_diamond_clubs uuid[];
BEGIN
  SELECT b.range_days, b.range_tz, coalesce(b.from_at, '-infinity'::timestamptz), b.to_at
    INTO p_days, p_tz, v_calendar_from, v_calendar_to
    FROM public.ca_stats_calendar_bounds(p_days, p_tz) b;
  IF p_asset IS NULL OR p_asset NOT IN ('chips', 'diamonds') THEN
    RAISE EXCEPTION 'unknown stats asset: %', p_asset USING ERRCODE = '22023';
  END IF;
  IF public.fn_caller_is_engine() THEN
    v_uid := coalesce(p_user, auth.uid());
  ELSE
    v_uid := auth.uid();
  END IF;
  IF v_uid IS NULL THEN
    RETURN jsonb_build_object(
      'hands', 0, 'raked_hands', 0, 'rake_paid', 0,
      'rake_per_100', 0, 'rake_in_bb', 0, 'days', p_days
    );
  END IF;

  v_since := v_calendar_from;
  v_diamond_clubs := COALESCE(
    ARRAY(SELECT c.id FROM public.clubs c WHERE c.asset = 'diamonds'),
    '{}'::uuid[]
  );

  SELECT count(*),
         count(*) FILTER (WHERE coalesce(f.rake_paid, 0) > 0),
         coalesce(sum(f.rake_paid), 0),
         coalesce(sum(CASE WHEN f.big_blind > 0 THEN f.rake_paid / f.big_blind ELSE 0 END), 0),
         min(f.played_at),
         max(f.played_at)
    INTO v_hands, v_raked_hands, v_rake, v_bb, v_first, v_last
    FROM public.ca_hand_facts f
   WHERE f.user_id = v_uid
     AND f.played_at >= v_since
     AND (v_calendar_to IS NULL OR f.played_at < v_calendar_to)
     AND f.tournament_id IS NULL
     AND coalesce(f.club_id = ANY(v_diamond_clubs), false) = (p_asset = 'diamonds');

  IF p_asset = 'chips' THEN
    SELECT coalesce(sum(r.amount_cents), 0)::numeric / 100
      INTO v_fee_redemption
      FROM smarter_private.player_fee_redemptions r
     WHERE r.user_id = v_uid
       AND (r.effective_on::timestamp AT TIME ZONE 'UTC') >= v_calendar_from
       AND (v_calendar_to IS NULL OR (r.effective_on::timestamp AT TIME ZONE 'UTC') < v_calendar_to);
  END IF;

  IF EXISTS (
    SELECT 1 FROM smarter_private.player_rake_share_rules r
     WHERE v_uid IN (r.from_user, r.to_user) OR r.include_downline
  ) THEN
    SELECT coalesce(sum(s.share_cents), 0)::numeric / 100
      INTO v_rake_share
      FROM smarter_private.fn_player_rake_share_calendar_cents(v_uid, v_calendar_from, v_calendar_to, p_asset) s;
  END IF;

  v_fee_redemption := v_fee_redemption - v_rake_share;
  v_rake := v_rake - v_fee_redemption;
  RETURN jsonb_build_object(
    'range_tz', p_tz,
    'range_from', CASE WHEN p_days IS NULL THEN NULL ELSE v_calendar_from END,
    'range_to', v_calendar_to,
    'fee_redemption', v_fee_redemption,
    'rake_share', v_rake_share,
    'gross_rake_paid', round(v_rake + v_fee_redemption, 2),
    'hands', v_hands,
    'raked_hands', v_raked_hands,
    'rake_paid', round(v_rake, 2),
    'rake_per_100', CASE WHEN v_hands > 0 THEN round(v_rake * 100.0 / v_hands, 2) ELSE 0 END,
    'rake_in_bb', round(v_bb, 2),
    'bb_per_100', CASE WHEN v_hands > 0 THEN round(v_bb * 100.0 / v_hands, 2) ELSE 0 END,
    'avg_rake_per_raked_hand',
      CASE WHEN v_raked_hands > 0 THEN round(v_rake / v_raked_hands, 4) ELSE 0 END,
    'first_hand_at', v_first,
    'last_hand_at', v_last,
    'days', p_days
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.ca_player_rake_stats_calendar(uuid, integer, text, text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.ca_player_rake_stats_calendar(uuid, integer, text, text)
  TO authenticated, service_role;

-- 9. smarter_private.running_week_agents
CREATE OR REPLACE FUNCTION smarter_private.running_week_agents(p_club uuid, p_from timestamp with time zone)
 RETURNS TABLE(agent_user_id uuid, role text, people bigint, rake numeric, win_loss numeric)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
 -- Everyone's play since p_from, added to each agent above them in today's tree.
 -- Cash-only rake shares apply per rule/UTC day while tournament fees remain 100% untouched.
 WITH RECURSIVE raw_facts AS MATERIALIZED (
  SELECT f.user_id, sum(f.fee) AS fee, sum(f.winnings) AS net
    FROM public.ca_club_acct_fact_ct f
   WHERE f.club_id = p_club AND f.stat_date >= public.fn_ca_accounting_day(p_from)
   GROUP BY f.user_id
 ), cash_share AS MATERIALIZED (
  SELECT r.from_user, r.to_user,
         round(sum(round(ra.rake_amount * 100)) * r.share_bps / 10000.0) / 100 AS amount
    FROM smarter_private.fn_effective_player_rake_share_rules(p_club) r
    JOIN public.rake_attributions ra
      ON ra.club_id = r.club_id
     AND ra.player_id = r.from_user
     AND ra.created_at >= greatest(p_from, r.effective_from)
     AND (r.effective_until IS NULL OR ra.created_at < r.effective_until)
   WHERE ra.rake_amount > 0
     AND public.fn_ca_launch_accounting_accepts(ra.club_id, (SELECT rr.created_at FROM public.rake_records rr WHERE rr.id = ra.rake_record_id))
   GROUP BY r.rule_key, r.from_user, r.to_user, r.share_bps, (ra.created_at AT TIME ZONE 'UTC')::date
 ), share_delta AS MATERIALIZED (
  SELECT x.uid AS user_id, sum(x.delta) AS delta
    FROM (
      SELECT cs.from_user AS uid, -cs.amount AS delta FROM cash_share cs
      UNION ALL
      SELECT cs.to_user AS uid, cs.amount AS delta FROM cash_share cs
    ) x
   GROUP BY x.uid
 ), facts AS MATERIALIZED (
  SELECT coalesce(rf.user_id, sd.user_id) AS user_id,
         coalesce(rf.fee, 0) + coalesce(sd.delta, 0) AS fee,
         coalesce(rf.net, 0) AS net,
         rf.user_id IS NOT NULL AS played
    FROM raw_facts rf
    FULL JOIN share_delta sd ON sd.user_id = rf.user_id
 ), ag AS MATERIALIZED (
  SELECT a.user_id, a.role, up.user_id AS parent
    FROM public.agents a
    LEFT JOIN public.agents up ON up.id = a.parent_agent_id
   WHERE a.club_id = p_club AND a.status = 'active'
 ), chain(person, at, path) AS (
  SELECT f.user_id, f.user_id, ARRAY[f.user_id] FROM facts f
  UNION ALL
  SELECT c.person, n.next, c.path || n.next
    FROM chain c
    CROSS JOIN LATERAL (
      SELECT coalesce(
        (SELECT ag.parent FROM ag WHERE ag.user_id = c.at),
        (SELECT m.agent_id FROM public.club_members m WHERE m.club_id = p_club AND m.user_id = c.at LIMIT 1)
      ) AS next
    ) n
   WHERE n.next IS NOT NULL AND NOT n.next = ANY(c.path) AND cardinality(c.path) < 12
 )
 SELECT ag.user_id,
        ag.role,
        count(f.user_id) FILTER (WHERE f.played),
        round(coalesce(sum(f.fee), 0), 2),
        round(coalesce(sum(f.net), 0), 2)
   FROM ag
   LEFT JOIN chain c ON c.at = ag.user_id
   LEFT JOIN facts f ON f.user_id = c.person
  GROUP BY ag.user_id, ag.role
$function$;

REVOKE ALL ON FUNCTION smarter_private.running_week_agents(uuid, timestamp with time zone)
  FROM PUBLIC, anon, authenticated, service_role;

-- 10. public.fn_ca_promo_cash_payable_contract
CREATE OR REPLACE FUNCTION public.fn_ca_promo_cash_payable_contract(p_record uuid, p_club uuid, p_user uuid, p_contract jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  starts timestamptz;
  r public.rake_records%ROWTYPE;
  contributed numeric;
  promo numeric;
  excluded numeric;
  v_out jsonb;
BEGIN
  -- Normal source contracts already carry their immutable basis. Reapply the
  -- same cut to their current tiers without re-reading the original hand.
  IF p_contract->>'promo_basis_version' = '1' THEN
    v_out := public.fn_ca_promo_payable_contract(p_contract, (p_contract->>'promo_excluded_credit')::numeric);
  ELSE
    SELECT enforced_from INTO starts FROM public.ca_promo_play_through_settings WHERE id;
    IF starts IS NULL THEN
      v_out := p_contract;
    ELSE
      SELECT * INTO r FROM public.rake_records WHERE id = p_record;
      IF NOT FOUND OR r.created_at < starts THEN
        v_out := p_contract;
      ELSE
        SELECT COALESCE(p.contribution, h.contribution),
               COALESCE(p.promo_contribution, 0) + COALESCE(h.held_contribution, 0)
          INTO contributed, promo
          FROM (SELECT contribution, promo_contribution FROM public.ca_promo_cash_hand_funding WHERE hand_id = r.hand_id AND club_id = p_club AND user_id = p_user) p
          FULL JOIN (SELECT contribution, held_contribution FROM public.ca_promo_integrity_hand_funding WHERE hand_id = r.hand_id AND club_id = p_club AND user_id = p_user) h ON true;
        IF NOT FOUND OR contributed <= 0 OR promo <= 0 THEN
          v_out := public.fn_ca_promo_payable_contract(p_contract, 0);
        ELSE
          IF p_contract->>'club_id' IS DISTINCT FROM p_club::text OR p_contract->>'player_id' IS DISTINCT FROM p_user::text THEN
            RAISE EXCEPTION 'promo_cash_original_payer_conflict' USING ERRCODE = '23514';
          END IF;
          IF promo > contributed THEN
            RAISE EXCEPTION 'original_promo_cash_funding_invalid' USING ERRCODE = '23514';
          END IF;
          excluded := round((p_contract->>'rake_credit')::numeric * promo / contributed, 2);
          v_out := public.fn_ca_promo_payable_contract(p_contract, excluded);
        END IF;
      END IF;
    END IF;
  END IF;

  IF v_out ? 'rake_share_excluded_credit' THEN
    v_out := smarter_private.fn_apply_cash_rake_share_payable_contract(
      v_out,
      (v_out->>'rake_share_excluded_credit')::numeric,
      v_out->>'rake_share_rule_key',
      NULLIF(v_out->>'rake_share_to_user', '')::uuid,
      (v_out->>'rake_share_bps')::integer
    );
  END IF;
  RETURN v_out;
END $function$;

REVOKE ALL ON FUNCTION public.fn_ca_promo_cash_payable_contract(uuid, uuid, uuid, jsonb)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.fn_ca_promo_cash_payable_contract(uuid, uuid, uuid, jsonb)
  TO service_role;

-- 11. public.fn_accounting_cash_commission_plan
CREATE OR REPLACE FUNCTION public.fn_accounting_cash_commission_plan(p_rake_record_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  source public.rake_records%ROWTYPE;
  a record;
  v_contract jsonb;
  v_share record;
  v_eligible numeric;
  v_share_cut numeric;
  players jsonb := '[]';
  allocated numeric;
  n int;
  game_union uuid;
BEGIN
  IF NOT public.fn_caller_is_engine() THEN RAISE EXCEPTION 'service_role_required' USING ERRCODE='42501'; END IF;
  SELECT * INTO source FROM public.rake_records WHERE id=p_rake_record_id;
  IF NOT FOUND OR source.hand_id IS NULL OR COALESCE(source.is_tournament,false) OR source.tournament_id IS NOT NULL
   OR source.rake_amount<=0 OR source.rake_amount::text IN('NaN','Infinity','-Infinity') OR source.rake_amount<>round(source.rake_amount,2)
  THEN RAISE EXCEPTION 'cash_commission_source_invalid' USING ERRCODE='23514'; END IF;
  IF source.metadata->>'accounting_source_version' IS DISTINCT FROM '2' OR NOT (source.metadata ? 'union_id') THEN
    RAISE EXCEPTION 'cash_game_union_stamp_missing' USING ERRCODE='23514'; END IF;
  game_union:=NULLIF(source.metadata->>'union_id','')::uuid;
  IF COALESCE((source.metadata->>'is_private')::boolean,false) AND game_union IS NOT NULL THEN
    RAISE EXCEPTION 'private_cash_rake_cannot_belong_to_union' USING ERRCODE='23514'; END IF;
  -- A receipt creates liabilities only after the matching rake disposition:
  -- a Union wallet credit, or a standalone/private retirement. Retirement is
  -- source evidence, never funding for the existing treasury-funded payout.
  IF NOT EXISTS(SELECT 1 FROM public.accounting_cash_bank_receipts b
    LEFT JOIN public.union_wallet_transactions t ON t.id=b.union_transaction_id
    LEFT JOIN public.chip_ledger l ON l.id=b.club_ledger_id
    WHERE b.rake_record_id=source.id AND b.club_id=source.club_id AND b.amount=source.rake_amount
     AND b.banked_at=source.created_at AND b.union_id IS NOT DISTINCT FROM game_union
     AND ((game_union IS NOT NULL AND t.union_id=game_union AND t.amount=b.amount AND t.created_at=b.banked_at
       AND t.wallet='rake_wallet' AND t.direction='credit' AND t.tx_type='rake' AND b.club_ledger_id IS NULL)
      OR (game_union IS NULL AND b.union_transaction_id IS NULL AND l.amount=b.amount AND l.created_at=b.banked_at
       AND l.from_type='table_stack' AND l.to_type='chip_retirement' AND l.to_entity_id IS NULL
       AND l.club_id=source.club_id AND l.category='burn')))
  THEN RAISE EXCEPTION 'cash_commission_bank_receipt_not_proven' USING ERRCODE='23514'; END IF;
  SELECT count(*),sum(weighted_rake_credit) INTO n,allocated FROM public.rake_attributions WHERE rake_record_id=source.id AND hand_id=source.hand_id;
  IF n=0 OR allocated IS DISTINCT FROM source.rake_amount OR EXISTS(SELECT 1 FROM public.rake_attributions
   WHERE hand_id=source.hand_id AND (rake_record_id IS DISTINCT FROM source.id OR club_id IS NULL OR player_id IS NULL
    OR weighted_rake_credit IS NULL OR weighted_rake_credit<0 OR weighted_rake_credit<>round(weighted_rake_credit,2)
    OR weighted_rake_credit::text IN('NaN','Infinity','-Infinity')))
  THEN RAISE EXCEPTION 'cash_commission_attribution_incomplete' USING ERRCODE='23514'; END IF;
  IF EXISTS(SELECT 1 FROM public.rake_attributions WHERE rake_record_id=source.id GROUP BY player_id HAVING count(*)<>1)
  THEN RAISE EXCEPTION 'cash_commission_attribution_ambiguous' USING ERRCODE='23514'; END IF;
  FOR a IN SELECT * FROM public.rake_attributions WHERE rake_record_id=source.id ORDER BY club_id,player_id LOOP
    IF game_union IS NULL AND a.club_id<>source.club_id THEN
      RAISE EXCEPTION 'cash_commission_earning_club_not_observed' USING ERRCODE='23514'; END IF;
    v_contract := public.fn_ca_promo_cash_payable_contract(
      source.id,
      a.club_id,
      a.player_id,
      public.fn_accounting_earning_contract(a.club_id, a.player_id, a.weighted_rake_credit, game_union, source.created_at)
    );
    -- Prospective cash-only commission split for standing rules with commission_split_from set.
    -- Matches the player directly or any descendant whose recorded earning tiers at source.created_at
    -- traverse the rule's root agent (when include_downline = true).
    SELECT CASE WHEN a.player_id = sr.from_user THEN sr.rule_key ELSE sr.rule_key || ':downline:' || a.player_id::text END AS effective_key,
           sr.to_user,
           sr.share_bps
      INTO v_share
      FROM smarter_private.player_rake_share_rules sr
     WHERE sr.club_id = a.club_id
       AND sr.commission_split_from IS NOT NULL
       AND source.created_at >= sr.commission_split_from
       AND source.created_at >= sr.effective_from
       AND (sr.effective_until IS NULL OR source.created_at < sr.effective_until)
       AND a.player_id <> sr.to_user
       AND (
         a.player_id = sr.from_user
         OR (
           sr.include_downline
           AND source.created_at >= COALESCE(sr.downline_effective_from, sr.effective_from)
           AND NOT EXISTS (
             SELECT 1 FROM smarter_private.player_rake_share_rules direct_sr
              WHERE direct_sr.club_id = a.club_id
                AND direct_sr.from_user = a.player_id
                AND source.created_at >= direct_sr.effective_from
                AND (direct_sr.effective_until IS NULL OR source.created_at < direct_sr.effective_until)
           )
           AND EXISTS (
             SELECT 1 FROM jsonb_array_elements(v_contract->'tiers') t
              WHERE t->>'user_id' = sr.from_user::text
           )
         )
       )
     ORDER BY (a.player_id = sr.from_user) DESC, sr.rule_key ASC
     LIMIT 1;

    IF FOUND THEN
      v_eligible := COALESCE((v_contract->>'payable_rake_credit')::numeric, (v_contract->>'rake_credit')::numeric);
      v_share_cut := round(v_eligible * v_share.share_bps / 10000.0, 2);
      v_contract := smarter_private.fn_apply_cash_rake_share_payable_contract(
        v_contract,
        v_share_cut,
        v_share.effective_key,
        v_share.to_user,
        v_share.share_bps
      );
    END IF;

    players := players || jsonb_build_array(v_contract || jsonb_build_object('attribution_id', a.id));
  END LOOP;
  RETURN jsonb_build_object('source_version',2,'rake_record_id',source.id,'hand_id',source.hand_id,
   'earned_at',source.created_at,'rake',source.rake_amount,'players',players);
END $function$;

REVOKE ALL ON FUNCTION public.fn_accounting_cash_commission_plan(uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.fn_accounting_cash_commission_plan(uuid)
  TO service_role;

-- 12. public.fn_post_accounting_commission_source
CREATE OR REPLACE FUNCTION public.fn_post_accounting_commission_source(p_source_id uuid, p_source_type text, p_earned_at timestamp with time zone, p_contract jsonb)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  tier jsonb;
  commission_id uuid;
  count_rows integer := 0;
  counter_rake numeric;
BEGIN
 IF NOT public.fn_caller_is_engine() THEN RAISE EXCEPTION 'service_role_required' USING ERRCODE='42501'; END IF;
 IF p_source_id IS NULL OR p_source_type NOT IN('cash_rake_accrual','tournament_fee_accrual')
  OR p_source_type IS NULL OR p_earned_at IS NULL OR NOT isfinite(p_earned_at)
  OR jsonb_typeof(p_contract->'tiers') IS DISTINCT FROM 'array'
 THEN RAISE EXCEPTION 'invalid_accounting_commission_source' USING ERRCODE='22023'; END IF;
 IF EXISTS(SELECT 1 FROM public.agent_commission_settlements s WHERE s.club_id=(p_contract->>'club_id')::uuid
  AND p_earned_at>=s.period_start AND p_earned_at<s.period_end)
 THEN RAISE EXCEPTION 'cash_accrual_closed_period_requires_adjustment' USING ERRCODE='23514'; END IF;
 counter_rake := CASE
   WHEN p_contract ? 'rake_share_excluded_credit'
   THEN COALESCE((p_contract->>'payable_rake_credit')::numeric, (p_contract->>'rake_credit')::numeric)
   ELSE (p_contract->>'rake_credit')::numeric
 END;
 FOR tier IN SELECT value FROM jsonb_array_elements(p_contract->'tiers') LOOP
   IF (tier->>'amount')::numeric>0 THEN
    INSERT INTO public.agent_commissions(club_id,user_id,amount,commission_rate,source_type,source_id,notes,created_at)
     VALUES((p_contract->>'club_id')::uuid,(tier->>'user_id')::uuid,(tier->>'amount')::numeric,(tier->>'rate')::numeric,
      p_source_type,p_source_id,'Commission from recorded earning agreement; tier '||(tier->>'depth'),p_earned_at)
     RETURNING id INTO commission_id;
    count_rows:=count_rows+1;
   END IF;
   UPDATE public.agents SET lifetime_rake_generated=COALESCE(lifetime_rake_generated,0)+counter_rake,
    weekly_rake_generated=COALESCE(weekly_rake_generated,0)+CASE WHEN public.fn_union_week_start(p_earned_at)=public.fn_union_week_start(now())
      THEN counter_rake ELSE 0 END,
    last_active_at=now(),updated_at=now()
    WHERE id=(tier->>'agent_id')::uuid AND club_id=(p_contract->>'club_id')::uuid AND user_id=(tier->>'user_id')::uuid;
 END LOOP;
 RETURN count_rows;
END $function$;

REVOKE ALL ON FUNCTION public.fn_post_accounting_commission_source(uuid, text, timestamp with time zone, jsonb)
  FROM PUBLIC, anon, authenticated, service_role;

-- 13. public.fn_accounting_union_earned_plan_v3
CREATE OR REPLACE FUNCTION public.fn_accounting_union_earned_plan_v3(p_union_id uuid, p_start timestamp with time zone, p_end timestamp with time zone)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE issue_count bigint;bank_total numeric;source_total numeric;house_total numeric;detail jsonb;fingerprint text;
BEGIN
 IF p_union_id IS NULL OR p_start IS NULL OR p_end IS NULL OR NOT isfinite(p_start) OR NOT isfinite(p_end) OR p_start>=p_end
 THEN RAISE EXCEPTION 'invalid_union_earning_source_period' USING ERRCODE='22023'; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.accounting_cash_accrual_cutover WHERE singleton AND starts_at<=p_start)
 THEN RAISE EXCEPTION 'union_earning_source_historical_week_uncertified' USING ERRCODE='55000'; END IF;
 SELECT count(*) INTO issue_count FROM public.union_wallet_transactions t
  LEFT JOIN public.accounting_cash_bank_receipts c ON c.union_transaction_id=t.id
  LEFT JOIN public.accounting_tournament_fee_recognitions f ON f.union_wallet_transaction_id=t.id
  WHERE t.union_id=p_union_id AND t.wallet='rake_wallet' AND t.direction='credit' AND t.tx_type='rake'
   AND t.created_at>=p_start AND t.created_at<p_end
   AND (((c.rake_record_id IS NOT NULL)::int+(f.tournament_id IS NOT NULL)::int)<>1
    OR (c.rake_record_id IS NOT NULL AND (c.union_id IS DISTINCT FROM p_union_id OR c.amount IS DISTINCT FROM t.amount
     OR c.banked_at IS DISTINCT FROM t.created_at OR c.club_ledger_id IS NOT NULL))
    OR (f.tournament_id IS NOT NULL AND (f.union_id IS DISTINCT FROM p_union_id OR f.net_rake IS DISTINCT FROM t.amount
     OR f.recognized_at IS DISTINCT FROM t.created_at OR f.status IS DISTINCT FROM 'recognized' OR f.bank_journal_id IS NOT NULL))
    OR t.amount IS NULL OR t.amount<=0 OR t.amount<>round(t.amount,2) OR t.amount::text IN('NaN','Infinity','-Infinity'));
 IF issue_count>0 THEN RAISE EXCEPTION 'union_rake_bank_source_unverified:%',issue_count USING ERRCODE='55000'; END IF;
 SELECT count(*) INTO issue_count FROM (
  SELECT c.union_transaction_id AS bank_id,c.banked_at AS earned_at,c.amount AS amount,c.union_id
   FROM public.accounting_cash_bank_receipts c WHERE c.union_id=p_union_id AND c.banked_at>=p_start AND c.banked_at<p_end
  UNION ALL
  SELECT f.union_wallet_transaction_id,f.recognized_at,f.net_rake,f.union_id
   FROM public.accounting_tournament_fee_recognitions f WHERE f.union_id=p_union_id AND f.net_rake>0
    AND f.recognized_at>=p_start AND f.recognized_at<p_end
 ) s LEFT JOIN public.union_wallet_transactions t ON t.id=s.bank_id
 WHERE t.id IS NULL OR t.union_id IS DISTINCT FROM s.union_id OR t.created_at IS DISTINCT FROM s.earned_at
  OR t.amount IS DISTINCT FROM s.amount OR t.wallet IS DISTINCT FROM 'rake_wallet'
  OR t.direction IS DISTINCT FROM 'credit' OR t.tx_type IS DISTINCT FROM 'rake';
 IF issue_count>0 THEN RAISE EXCEPTION 'union_rake_bank_receipt_drifted:%',issue_count USING ERRCODE='55000'; END IF;
 SELECT count(*) INTO issue_count FROM public.accounting_cash_bank_receipts c
  LEFT JOIN public.rake_records r ON r.id=c.rake_record_id
  LEFT JOIN public.accounting_cash_accrual_batches b ON b.rake_record_id=c.rake_record_id
  -- GROSS ORIGINAL RAKE HARDENING (20261124022200): match gross bank receipts and union close basis.
  LEFT JOIN LATERAL (SELECT count(*) AS n,sum(COALESCE((s.contract->>'rake_credit')::numeric,s.rake_credit)) AS total,
    count(*) FILTER(WHERE s.union_id IS DISTINCT FROM c.union_id OR s.earned_at IS DISTINCT FROM c.banked_at) AS invalid
    FROM public.accounting_payable_earning_sources s WHERE s.source_type='cash_rake_accrual' AND s.rake_record_id=c.rake_record_id) x ON true
  WHERE c.union_id=p_union_id AND c.banked_at>=p_start AND c.banked_at<p_end
   AND (r.id IS NULL OR r.rake_amount IS DISTINCT FROM c.amount OR r.created_at IS DISTINCT FROM c.banked_at
    OR r.is_tournament IS TRUE OR r.tournament_id IS NOT NULL OR b.status IS DISTINCT FROM 'accrued'
    OR b.earned_at IS DISTINCT FROM r.created_at OR x.n=0 OR x.total IS DISTINCT FROM c.amount OR x.invalid>0);
 IF issue_count>0 THEN RAISE EXCEPTION 'union_cash_sources_do_not_match_bank:%',issue_count USING ERRCODE='55000'; END IF;
 SELECT count(*) INTO issue_count FROM public.accounting_tournament_fee_recognitions f
  LEFT JOIN LATERAL (SELECT count(*) AS n,sum(COALESCE((s.contract->>'rake_credit')::numeric,s.rake_credit)) AS total
   FROM public.accounting_payable_earning_sources s WHERE s.source_type='tournament_fee_accrual'
    AND s.tournament_id=f.tournament_id AND s.union_id=p_union_id AND s.earned_at=f.recognized_at) x ON true
  WHERE f.union_id=p_union_id AND f.recognized_at>=p_start AND f.recognized_at<p_end AND f.net_rake>0
   AND (f.status IS DISTINCT FROM 'recognized' OR x.n=0 OR x.total IS DISTINCT FROM f.net_rake);
 IF issue_count>0 THEN RAISE EXCEPTION 'union_tournament_sources_do_not_match_bank:%',issue_count USING ERRCODE='55000'; END IF;
 SELECT count(*) INTO issue_count FROM public.accounting_payable_earning_sources s
  LEFT JOIN public.accounting_cash_bank_receipts c ON s.source_type='cash_rake_accrual' AND c.rake_record_id=s.rake_record_id
  LEFT JOIN public.accounting_tournament_fee_recognitions f ON s.source_type='tournament_fee_accrual' AND f.tournament_id=s.tournament_id
  WHERE s.union_id=p_union_id AND s.earned_at>=p_start AND s.earned_at<p_end
   AND ((s.source_type='cash_rake_accrual' AND (c.rake_record_id IS NULL OR c.union_id IS DISTINCT FROM s.union_id OR c.banked_at IS DISTINCT FROM s.earned_at))
    OR (s.source_type='tournament_fee_accrual' AND (f.tournament_id IS NULL OR f.union_id IS DISTINCT FROM s.union_id
      OR f.recognized_at IS DISTINCT FROM s.earned_at OR f.status IS DISTINCT FROM 'recognized'))
    OR s.source_type NOT IN('cash_rake_accrual','tournament_fee_accrual'));
 IF issue_count>0 THEN RAISE EXCEPTION 'union_earning_source_without_bank:%',issue_count USING ERRCODE='55000'; END IF;
 WITH sources AS (
  SELECT s.*,COALESCE(f.game_type,'cash') AS game_type,
   s.contract->'union_agreement' AS agreement,(s.contract->>'terms_at')::timestamptz AS terms_at,
   COALESCE((s.contract->>'is_union_house')::boolean,false) AS is_house
   FROM public.accounting_payable_earning_sources s LEFT JOIN public.accounting_tournament_fee_sources f
    ON s.source_type='tournament_fee_accrual' AND f.id=s.source_id
   WHERE s.union_id=p_union_id AND s.earned_at>=p_start AND s.earned_at<p_end
 ), checked AS (
  SELECT s.*,h.id AS history_id,h.observed_at,h.after_terms,
   COALESCE(CASE s.game_type WHEN 'cash' THEN s.agreement->'terms'->>'rate_cash'
    WHEN 'mtt' THEN s.agreement->'terms'->>'rate_mtt' WHEN 'sng' THEN s.agreement->'terms'->>'rate_sng'
    WHEN 'spin' THEN s.agreement->'terms'->>'rate_spin' WHEN 'satellite' THEN s.agreement->'terms'->>'rate_satellite' END,
    s.agreement->'terms'->>'club_commission_rate')::numeric AS rate
   FROM sources s LEFT JOIN public.accounting_agreement_history h ON h.id=(s.agreement->>'history_id')::bigint
 )
 SELECT count(*) INTO issue_count FROM checked s
 WHERE s.contract->>'club_id' IS DISTINCT FROM s.club_id::text OR s.contract->>'player_id' IS DISTINCT FROM s.player_id::text
  OR s.contract->>'union_id' IS DISTINCT FROM p_union_id::text OR s.coordinator_union_id IS DISTINCT FROM p_union_id
  OR (s.contract->>'rake_credit')::numeric IS NULL
  OR COALESCE((s.contract->>'promo_excluded_credit')::numeric,0)<0
  OR COALESCE((s.contract->>'rake_share_excluded_credit')::numeric,0)<0
  OR (s.contract->>'rake_credit')::numeric-COALESCE((s.contract->>'promo_excluded_credit')::numeric,0)-COALESCE((s.contract->>'rake_share_excluded_credit')::numeric,0) IS DISTINCT FROM s.rake_credit
  OR s.terms_at IS NULL
  -- WEEK IT STARTS (20261228): a late entry is charged after the cutoff its event is counted before.
  OR (s.terms_at>s.earned_at AND (s.source_type IS DISTINCT FROM 'tournament_fee_accrual'
   OR public.fn_accounting_tournament_charged_before_settled(s.tournament_id,s.earned_at,s.terms_at) IS NOT TRUE))
  OR (s.source_type='cash_rake_accrual' AND s.terms_at IS DISTINCT FROM s.earned_at)
  OR (s.source_type='tournament_fee_accrual' AND NOT EXISTS(SELECT 1 FROM public.accounting_tournament_fee_sources f
    WHERE f.id=s.source_id AND public.fn_accounting_tournament_source_terms_at(f.tournament_id,f.charged_at,f.contract)=s.terms_at))
  OR (s.is_house AND (s.agreement IS DISTINCT FROM 'null'::jsonb OR NOT EXISTS(SELECT 1 FROM public.clubs c
    WHERE c.id=s.club_id AND c.is_union IS TRUE AND (c.id=p_union_id OR c.union_id=p_union_id))))
  OR (NOT s.is_house AND (s.history_id IS NULL OR s.after_terms IS DISTINCT FROM s.agreement->'terms'
    OR s.agreement->'terms'->>'club_id' IS DISTINCT FROM s.club_id::text OR s.agreement->'terms'->>'union_id' IS DISTINCT FROM p_union_id::text
    OR s.observed_at>s.terms_at OR s.observed_at IS DISTINCT FROM (s.agreement->>'observed_at')::timestamptz
    OR NOT EXISTS(SELECT 1 FROM public.accounting_agreement_history h WHERE h.id=s.history_id AND h.entity_type='union_clubs'
     AND h.club_id=s.club_id AND h.entity_key=s.agreement->'terms'->>'id')
    OR EXISTS(SELECT 1 FROM public.accounting_agreement_history h JOIN public.accounting_agreement_history old ON old.id=s.history_id
      WHERE h.entity_type='union_clubs' AND h.entity_key=old.entity_key AND h.observed_at<=s.terms_at AND (h.observed_at,h.id)>(old.observed_at,old.id))
    OR s.rate IS NULL OR s.rate<0 OR s.rate>1 OR s.rate::text IN('NaN','Infinity','-Infinity')));
 IF issue_count>0 THEN RAISE EXCEPTION 'union_earning_agreement_unverified:%',issue_count USING ERRCODE='55000'; END IF;
 SELECT COALESCE(sum(amount),0) INTO bank_total FROM public.union_wallet_transactions
  WHERE union_id=p_union_id AND wallet='rake_wallet' AND direction='credit' AND tx_type='rake' AND created_at>=p_start AND created_at<p_end;
 SELECT COALESCE(sum(s.rake_credit),0),COALESCE(sum(s.rake_credit) FILTER(WHERE (s.contract->>'is_union_house')::boolean),0),
  md5(COALESCE(string_agg(md5(jsonb_build_array(s.source_type,s.source_id,s.rake_record_id,s.tournament_id,s.earned_at,s.rake_credit,s.contract)::text),
    '' ORDER BY s.source_type,s.source_id),'')) INTO source_total,house_total,fingerprint
  FROM (SELECT s.source_type,s.source_id,s.rake_record_id,s.tournament_id,s.earned_at,COALESCE((s.contract->>'rake_credit')::numeric,s.rake_credit) AS rake_credit,s.contract FROM public.accounting_payable_earning_sources s WHERE s.union_id=p_union_id AND s.earned_at>=p_start AND s.earned_at<p_end) s;
 IF source_total IS DISTINCT FROM bank_total THEN RAISE EXCEPTION 'union_earned_rake_does_not_conserve_bank' USING ERRCODE='55000'; END IF;
 WITH source_rates AS (
  SELECT s.club_id,COALESCE(f.game_type,'cash') AS game_type,COALESCE((s.contract->>'rake_credit')::numeric,s.rake_credit) AS rake_credit,
   COALESCE(CASE COALESCE(f.game_type,'cash') WHEN 'cash' THEN s.contract->'union_agreement'->'terms'->>'rate_cash'
    WHEN 'mtt' THEN s.contract->'union_agreement'->'terms'->>'rate_mtt' WHEN 'sng' THEN s.contract->'union_agreement'->'terms'->>'rate_sng'
    WHEN 'spin' THEN s.contract->'union_agreement'->'terms'->>'rate_spin' WHEN 'satellite' THEN s.contract->'union_agreement'->'terms'->>'rate_satellite' END,
    s.contract->'union_agreement'->'terms'->>'club_commission_rate')::numeric AS rate
  FROM public.accounting_payable_earning_sources s LEFT JOIN public.accounting_tournament_fee_sources f
   ON s.source_type='tournament_fee_accrual' AND f.id=s.source_id
  WHERE s.union_id=p_union_id AND s.earned_at>=p_start AND s.earned_at<p_end AND COALESCE((s.contract->>'is_union_house')::boolean,false) IS FALSE
 ), basis AS (
  SELECT club_id,game_type,sum(rake_credit) AS rake_in,
   CASE WHEN sum(rake_credit)>0 THEN sum(rake_credit*rate)/sum(rake_credit) ELSE 0 END AS rate,
   trunc(sum(rake_credit*rate),2) AS payout FROM source_rates GROUP BY club_id,game_type
 ) SELECT COALESCE(jsonb_agg(to_jsonb(b) ORDER BY club_id,game_type),'[]') INTO detail FROM basis b;
 RETURN jsonb_build_object('accounting_version',3,'union_id',p_union_id,'period_start',p_start,'period_end',p_end,
  'period_rake',bank_total,'earned_rake',source_total,'house_rake',house_total,'source_fingerprint',fingerprint,'basis_detail',detail);
END $function$;

REVOKE ALL ON FUNCTION public.fn_accounting_union_earned_plan_v3(uuid, timestamp with time zone, timestamp with time zone)
  FROM PUBLIC, anon, authenticated, service_role;

-- 14. smarter_private.own_agent_interpreted_contract
CREATE OR REPLACE FUNCTION smarter_private.own_agent_interpreted_contract(p_contract jsonb, p_club uuid, p_player uuid, p_rake numeric, p_union uuid, p_terms timestamp with time zone)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE own jsonb;canonical jsonb;
BEGIN
 IF coalesce(p_contract#>>'{membership,terms,role}','')NOT IN('super_agent','agent','sub_agent')
 OR p_contract#>>'{tiers,0,user_id}'=p_player::text
 OR ((p_contract#>>'{membership,terms,player_rakeback_pct}')::numeric=.70 AND EXISTS(SELECT FROM public.clubs c WHERE c.id=p_club AND c.owner_id=NULLIF(p_contract#>>'{membership,terms,agent_id}','')::uuid))THEN RETURN NULL;END IF;
 BEGIN own:=public.fn_accounting_agent_terms_at(p_club,p_player,p_terms);
 EXCEPTION WHEN SQLSTATE '55000' THEN IF SQLERRM IN('accounting_terms_not_observed','accounting_terms_not_active')THEN RETURN NULL;ELSE RAISE;END IF;END;
 -- GROSS ORIGINAL RAKE HARDENING (20261124022200): preserve promo and standing cash-share exclusions when re-interpreting own-agent tiers.
 canonical:=public.fn_accounting_earning_contract(p_club,p_player,p_rake,p_union,p_terms);
 IF p_contract ? 'promo_excluded_credit' THEN canonical:=public.fn_ca_promo_payable_contract(canonical,(p_contract->>'promo_excluded_credit')::numeric);END IF;
 IF p_contract ? 'rake_share_excluded_credit' THEN
   canonical:=smarter_private.fn_apply_cash_rake_share_payable_contract(
     canonical,
     (p_contract->>'rake_share_excluded_credit')::numeric,
     p_contract->>'rake_share_rule_key',
     NULLIF(p_contract->>'rake_share_to_user','')::uuid,
     (p_contract->>'rake_share_bps')::integer
   );
 END IF;
 IF canonical#>>'{tiers,0,user_id}'IS DISTINCT FROM p_player::text
 OR canonical#>'{tiers,0,agreement}'IS DISTINCT FROM own
 OR NOT((p_contract-'tiers'-'club_residual')@>(canonical-'tiers'-'club_residual'))
 THEN RAISE EXCEPTION 'own_agent_interpretation_historical_contract_disagrees' USING ERRCODE='23514';END IF;
 RETURN p_contract||jsonb_build_object('tiers',canonical->'tiers','club_residual',canonical->'club_residual');
END $function$;

REVOKE ALL ON FUNCTION smarter_private.own_agent_interpreted_contract(jsonb, uuid, uuid, numeric, uuid, timestamp with time zone)
  FROM PUBLIC, anon, authenticated, service_role;

-- 15. smarter_private.admit_own_agent_source
CREATE OR REPLACE FUNCTION smarter_private.admit_own_agent_source(p_type text, p_source uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE s record;raw jsonb;canonical jsonb;old_rows jsonb;source_proof jsonb;w_from timestamptz;w_to timestamptz;key text;old_setting text;posted int;expected int;prior_counter_rake numeric;
BEGIN
 IF NOT public.fn_caller_is_engine()OR p_type NOT IN('cash_rake_accrual','tournament_fee_accrual')OR p_type IS NULL OR p_source IS NULL THEN RAISE EXCEPTION 'own_agent_interpretation_not_authorised' USING ERRCODE='42501';END IF;
 SELECT x.*,CASE WHEN x.source_type='tournament_fee_accrual' THEN public.fn_accounting_tournament_source_terms_at(f.tournament_id,f.charged_at,f.contract)ELSE x.earned_at END terms_at
 INTO s FROM public.accounting_payable_earning_sources x LEFT JOIN public.accounting_tournament_fee_sources f ON f.id=CASE WHEN x.source_type='tournament_fee_accrual'THEN x.source_id END WHERE x.source_type=p_type AND x.source_id=p_source;
 IF NOT FOUND THEN RAISE EXCEPTION 'own_agent_interpretation_payable_source_required' USING ERRCODE='23514';END IF;
 IF EXISTS(SELECT FROM public.accounting_own_agent_interpretations a WHERE a.source_type=p_type AND a.source_id=p_source)THEN RETURN false;END IF;
 -- GROSS ORIGINAL RAKE HARDENING (20261124022200): pass gross original rake to contract check and cash proof; reverse exact posted display counter.
 canonical:=smarter_private.own_agent_interpreted_contract(s.contract,s.club_id,s.player_id,COALESCE((s.contract->>'rake_credit')::numeric,s.rake_credit),s.union_id,s.terms_at);
 IF canonical IS NULL THEN RETURN false;END IF;
 w_from:=public.fn_union_week_start(s.earned_at);w_to:=public.fn_union_week_start(w_from+interval '8 days');
 key:=CASE WHEN s.coordinator_union_id IS NULL THEN'club-accounting:'ELSE'union-accounting:'END||coalesce(s.coordinator_union_id,s.club_id)||':'||extract(epoch FROM w_from)||':'||extract(epoch FROM w_to);
 IF NOT pg_try_advisory_xact_lock(hashtextextended(key,0))THEN RAISE EXCEPTION 'own_agent_interpretation_scope_busy' USING ERRCODE='55000';END IF;
 IF p_type='cash_rake_accrual' THEN
  SELECT to_jsonb(x)INTO raw FROM public.accounting_cash_rake_sources x WHERE x.id=p_source;
  SELECT 'accounting_cash_hand:'||r.hand_id INTO key FROM public.rake_records r WHERE r.id=s.rake_record_id;
 ELSE
  SELECT to_jsonb(x)INTO raw FROM public.accounting_tournament_fee_sources x WHERE x.id=p_source;
  key:='accounting_tournament_recognition:'||s.tournament_id;
 END IF;
 IF raw IS NULL OR key IS NULL OR NOT pg_try_advisory_xact_lock(hashtextextended(key,0))THEN RAISE EXCEPTION 'own_agent_interpretation_source_busy' USING ERRCODE='55000';END IF;
 IF EXISTS(SELECT FROM public.agent_commission_settlements a WHERE a.club_id=s.club_id AND a.period_start<=s.earned_at AND a.period_end>s.earned_at)
 OR EXISTS(SELECT FROM public.accounting_routed_settlement_runs r WHERE r.period_start=w_from AND r.period_end=w_to AND((r.union_id IS NOT NULL AND r.union_id=s.coordinator_union_id)OR(r.standalone_club_id=s.club_id AND s.coordinator_union_id IS NULL)))
 OR EXISTS(SELECT FROM public.rakeback_periods r WHERE r.club_id=s.club_id AND r.period_start=(w_from AT TIME ZONE'America/Los_Angeles')::date AND r.status<>'pending')
 OR EXISTS(SELECT FROM public.rakeback_period_payouts pp JOIN public.rakeback_periods r ON r.id=pp.rakeback_period_id WHERE r.club_id=s.club_id AND r.period_start=(w_from AT TIME ZONE'America/Los_Angeles')::date)
 THEN RAISE EXCEPTION 'own_agent_interpretation_week_already_paid' USING ERRCODE='23514';END IF;
 IF p_type='cash_rake_accrual' THEN
  source_proof:=public.fn_accounting_cash_commission_plan(s.rake_record_id);
  IF NOT EXISTS(SELECT FROM jsonb_array_elements(source_proof->'players')p WHERE p->>'attribution_id'=s.contract->>'attribution_id'AND p->>'player_id'=s.player_id::text AND(p->>'rake_credit')::numeric=COALESCE((s.contract->>'rake_credit')::numeric,s.rake_credit))THEN RAISE EXCEPTION 'own_agent_interpretation_cash_capture_changed' USING ERRCODE='23514';END IF;
 ELSE
  source_proof:=public.fn_accounting_tournament_fee_net_plan(s.tournament_id);
  IF NOT(source_proof->'active_source_ids'@>jsonb_build_array(p_source))OR source_proof->>'status'IS DISTINCT FROM'proven'
  OR NOT EXISTS(SELECT FROM public.accounting_tournament_fee_recognitions r WHERE r.tournament_id=s.tournament_id AND r.status='recognized'AND r.recognized_at=s.earned_at AND r.source_fingerprint=source_proof->>'source_fingerprint')THEN RAISE EXCEPTION 'own_agent_interpretation_fee_capture_changed' USING ERRCODE='23514';END IF;
 END IF;
 PERFORM 1 FROM public.agent_commissions a WHERE a.source_type=p_type AND a.source_id=p_source FOR UPDATE;
 SELECT coalesce(jsonb_agg(to_jsonb(a)ORDER BY a.id),'[]')INTO old_rows FROM public.agent_commissions a WHERE a.source_type=p_type AND a.source_id=p_source;
 SELECT count(*)INTO expected FROM jsonb_array_elements(s.contract->'tiers')t WHERE(t->>'amount')::numeric>0;
 IF jsonb_array_length(old_rows)<>expected OR EXISTS(SELECT FROM jsonb_array_elements(old_rows)a WHERE a->>'settled_at'IS NOT NULL OR a->>'club_id'IS DISTINCT FROM s.club_id::text OR(a->>'created_at')::timestamptz IS DISTINCT FROM s.earned_at OR NOT EXISTS(SELECT FROM jsonb_array_elements(s.contract->'tiers')t WHERE t->>'user_id'=a->>'user_id'AND(t->>'amount')::numeric=(a->>'amount')::numeric AND(t->>'rate')::numeric=(a->>'commission_rate')::numeric))THEN RAISE EXCEPTION 'own_agent_interpretation_original_commissions_changed' USING ERRCODE='23514';END IF;
 IF NOT pg_try_advisory_xact_lock(hashtextextended('accounting_rakeback_period:'||s.club_id||':'||(w_from AT TIME ZONE'America/Los_Angeles')::date,0))THEN RAISE EXCEPTION 'own_agent_interpretation_period_busy' USING ERRCODE='55000';END IF;
 DELETE FROM public.accounting_close_partials WHERE union_id=coalesce(s.coordinator_union_id,s.club_id)AND period_start=w_from AND period_end=w_to
   AND (kind NOT IN('earned_plan_window','round2_union_window','round2_club_window','round3_union_window','round3_club_window')
     OR (window_start<=s.earned_at AND s.earned_at<window_end));
 DELETE FROM public.accounting_close_certificates WHERE union_id=coalesce(s.coordinator_union_id,s.club_id)AND period_start=w_from AND period_end=w_to;
 DELETE FROM public.accounting_recompute_split_parts sp WHERE sp.club_id=s.club_id AND sp.period_start=(w_from AT TIME ZONE'America/Los_Angeles')::date AND sp.period_end=(w_to AT TIME ZONE'America/Los_Angeles')::date-1 AND smarter_private.weekly_split_part_covers(sp.kind,sp.part,w_from,w_to,s.earned_at,p_type='tournament_fee_accrual');
 INSERT INTO public.accounting_own_agent_interpretations(source_type,source_id,version,club_id,player_id,earned_at,raw_source,raw_source_md5,original_contract,admitted_contract,original_commissions)VALUES(p_type,p_source,'own-agent-v1',s.club_id,s.player_id,s.earned_at,raw,md5(raw::text),s.contract,canonical,old_rows);
 old_setting:=current_setting('app.ledger_maintenance',true);PERFORM set_config('app.ledger_maintenance','own-agent-interpretation:'||p_source,true);
 DELETE FROM public.agent_commissions WHERE source_type=p_type AND source_id=p_source;
 PERFORM set_config('app.ledger_maintenance',coalesce(old_setting,''),true);
 prior_counter_rake := CASE
   WHEN s.contract ? 'rake_share_excluded_credit'
   THEN COALESCE((s.contract->>'payable_rake_credit')::numeric, (s.contract->>'rake_credit')::numeric, s.rake_credit)
   ELSE COALESCE((s.contract->>'rake_credit')::numeric, s.rake_credit)
 END;
 UPDATE public.agents a SET lifetime_rake_generated=coalesce(a.lifetime_rake_generated,0)-prior_counter_rake,weekly_rake_generated=coalesce(a.weekly_rake_generated,0)-CASE WHEN public.fn_union_week_start(s.earned_at)=public.fn_union_week_start(now())THEN prior_counter_rake ELSE 0 END WHERE a.club_id=s.club_id AND EXISTS(SELECT FROM jsonb_array_elements(s.contract->'tiers')t WHERE a.id=(t->>'agent_id')::uuid AND a.user_id=(t->>'user_id')::uuid);
 posted:=public.fn_post_accounting_commission_source(p_source,p_type,s.earned_at,canonical);
 IF posted<>(SELECT count(*)FROM jsonb_array_elements(canonical->'tiers')t WHERE(t->>'amount')::numeric>0)THEN RAISE EXCEPTION 'own_agent_interpretation_posting_incomplete' USING ERRCODE='23514';END IF;
 INSERT INTO public.accounting_period_recompute_requests(club_id,period_start,period_end)VALUES(s.club_id,(w_from AT TIME ZONE'America/Los_Angeles')::date,(w_to AT TIME ZONE'America/Los_Angeles')::date-1)ON CONFLICT(club_id,period_start,period_end)DO UPDATE SET last_requested_at=clock_timestamp(),status='pending',reason=NULL,last_result='{}';
 RETURN true;
END $function$;

REVOKE ALL ON FUNCTION smarter_private.admit_own_agent_source(text, uuid)
  FROM PUBLIC, anon, authenticated, service_role;

-- 16. smarter_private.admit_cash_atomic_contracts
CREATE OR REPLACE FUNCTION smarter_private.admit_cash_atomic_contracts(p_record uuid, p_expected jsonb)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
 SET "TimeZone" TO 'UTC'
AS $function$
DECLARE s record; canonical jsonb; plan jsonb; expectation jsonb; old_rows jsonb;
 bad_ids bigint[]; original_tier_count int; posted int; n int:=0; old_setting text;
 w_from timestamptz;w_to timestamptz;lock_key text;prior_counter_rake numeric;
BEGIN
 IF NOT public.fn_caller_is_engine() OR jsonb_typeof(p_expected) IS DISTINCT FROM 'object'
 THEN RAISE EXCEPTION 'atomic_cash_admission_not_authorised' USING ERRCODE='42501'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('accounting_cash_hand:'||(SELECT hand_id::text FROM public.rake_records WHERE id=p_record),0));
 plan:=public.fn_accounting_cash_commission_plan(p_record);
 w_from:=public.fn_union_week_start((plan->>'earned_at')::timestamptz);
 w_to:=public.fn_union_week_start(w_from+interval '8 days');
 FOR lock_key IN SELECT DISTINCT CASE WHEN p->>'coordinator_union_id' IS NOT NULL THEN 'union-accounting:' ELSE 'club-accounting:' END
  ||COALESCE(p->>'coordinator_union_id',p->>'club_id')||':'||extract(epoch FROM w_from)::text||':'||extract(epoch FROM w_to)::text
  FROM jsonb_array_elements(plan->'players')p ORDER BY 1 LOOP
  PERFORM pg_advisory_xact_lock_shared(hashtextextended(lock_key,0));
 END LOOP;
 IF EXISTS(SELECT 1 FROM jsonb_object_keys(p_expected)k WHERE NOT EXISTS(
  SELECT 1 FROM public.accounting_cash_rake_sources x WHERE x.rake_record_id=p_record AND x.id::text=k))
 THEN RAISE EXCEPTION 'atomic_cash_admission_foreign_source' USING ERRCODE='23514'; END IF;
 FOR s IN SELECT x.*,x.xmin::text original_xid FROM public.accounting_cash_rake_sources x
  WHERE x.rake_record_id=p_record AND p_expected ? x.id::text ORDER BY x.id LOOP
  expectation:=p_expected->s.id::text;
  IF md5(s.contract::text) IS DISTINCT FROM expectation->>'original_md5'
  THEN RAISE EXCEPTION 'atomic_cash_admission_original_changed' USING ERRCODE='23514'; END IF;
  SELECT a.admitted_contract INTO canonical FROM public.accounting_cash_atomic_contract_admissions a WHERE a.source_id=s.id;
  IF FOUND THEN
   IF md5(canonical::text) IS DISTINCT FROM expectation->>'admitted_md5' THEN RAISE EXCEPTION 'atomic_cash_admission_replay_conflict' USING ERRCODE='23514'; END IF;
   CONTINUE;
  END IF;
  IF EXISTS(SELECT 1 FROM public.agent_commission_settlements a WHERE a.club_id=s.club_id AND a.period_start<=s.earned_at AND a.period_end>s.earned_at)
   OR EXISTS(SELECT 1 FROM public.accounting_routed_settlement_runs r WHERE r.period_start<=s.earned_at AND r.period_end>s.earned_at
    AND ((r.union_id IS NOT NULL AND r.union_id=s.coordinator_union_id) OR(r.standalone_club_id=s.club_id AND s.coordinator_union_id IS NULL)))
   OR EXISTS(SELECT 1 FROM public.rakeback_periods r WHERE r.club_id=s.club_id AND r.user_id=s.player_id
    AND r.period_start=(w_from AT TIME ZONE 'America/Los_Angeles')::date AND r.status<>'pending')
  THEN RAISE EXCEPTION 'atomic_cash_admission_week_already_paid' USING ERRCODE='23514'; END IF;
  SELECT array_agg(DISTINCT h.id ORDER BY h.id) INTO bad_ids
  FROM (SELECT(s.contract#>>'{membership,history_id}')::bigint id
   UNION ALL SELECT(t#>>'{agreement,history_id}')::bigint FROM jsonb_array_elements(s.contract->'tiers')t
   UNION ALL SELECT(s.contract#>>'{union_agreement,history_id}')::bigint)refs
  JOIN public.accounting_agreement_history h ON h.id=refs.id
  WHERE h.transaction_id::text<>s.original_xid AND EXISTS(
   SELECT 1 FROM public.accounting_agreement_history later WHERE later.transaction_id=h.transaction_id AND later.observed_at>s.earned_at);
  IF bad_ids IS NULL THEN RAISE EXCEPTION 'atomic_cash_admission_no_unfinished_external_history' USING ERRCODE='23514'; END IF;
  SELECT p INTO STRICT canonical FROM jsonb_array_elements(plan->'players')p
   WHERE p->>'player_id'=s.player_id::text AND p->>'club_id'=s.club_id::text;
  IF md5(canonical::text) IS DISTINCT FROM expectation->>'admitted_md5'
   OR canonical=s.contract OR canonical->>'attribution_id' IS DISTINCT FROM s.contract->>'attribution_id'
   OR canonical->>'coordinator_union_id' IS DISTINCT FROM s.coordinator_union_id::text
   OR canonical->>'union_id' IS DISTINCT FROM s.union_id::text
   OR (canonical->>'rake_credit')::numeric IS DISTINCT FROM s.rake_credit
  THEN RAISE EXCEPTION 'atomic_cash_admission_canonical_changed' USING ERRCODE='23514'; END IF;
  PERFORM 1 FROM public.agent_commissions a WHERE a.source_type='cash_rake_accrual' AND a.source_id=s.id FOR UPDATE;
  SELECT COALESCE(jsonb_agg(to_jsonb(a) ORDER BY a.id),'[]') INTO old_rows FROM public.agent_commissions a
   WHERE a.source_type='cash_rake_accrual' AND a.source_id=s.id;
  SELECT count(*) INTO original_tier_count FROM jsonb_array_elements(s.contract->'tiers')t WHERE(t->>'amount')::numeric>0;
  IF jsonb_array_length(old_rows)<>original_tier_count OR EXISTS(
   SELECT 1 FROM jsonb_array_elements(old_rows)a WHERE a->>'settled_at' IS NOT NULL OR a->>'club_id' IS DISTINCT FROM s.club_id::text
    OR(a->>'created_at')::timestamptz IS DISTINCT FROM s.earned_at OR NOT EXISTS(SELECT 1 FROM jsonb_array_elements(s.contract->'tiers')t
     WHERE t->>'user_id'=a->>'user_id' AND(t->>'amount')::numeric=(a->>'amount')::numeric AND(t->>'rate')::numeric=(a->>'commission_rate')::numeric))
  THEN RAISE EXCEPTION 'atomic_cash_admission_original_commissions_changed' USING ERRCODE='23514'; END IF;
  DELETE FROM public.accounting_close_partials
   WHERE union_id=COALESCE(s.coordinator_union_id,s.club_id) AND period_start=w_from AND period_end=w_to
   AND (kind NOT IN('earned_plan_window','round2_union_window','round2_club_window','round3_union_window','round3_club_window')
     OR (window_start<=s.earned_at AND s.earned_at<window_end));
  DELETE FROM public.accounting_close_certificates
   WHERE union_id=COALESCE(s.coordinator_union_id,s.club_id) AND period_start=w_from AND period_end=w_to;
  INSERT INTO public.accounting_cash_atomic_contract_admissions(source_id,original_contract,admitted_contract,original_commissions,invalid_history_ids)
   VALUES(s.id,s.contract,canonical,old_rows,bad_ids);
  old_setting:=current_setting('app.ledger_maintenance',true);
  PERFORM set_config('app.ledger_maintenance','atomic-earning-admission:'||s.id::text,true);
  DELETE FROM public.agent_commissions WHERE source_type='cash_rake_accrual' AND source_id=s.id;
  PERFORM set_config('app.ledger_maintenance',COALESCE(old_setting,''),true);
  prior_counter_rake := CASE
    WHEN s.contract ? 'rake_share_excluded_credit'
    THEN COALESCE((s.contract->>'payable_rake_credit')::numeric, (s.contract->>'rake_credit')::numeric, s.rake_credit)
    ELSE s.rake_credit
  END;
  UPDATE public.agents a SET lifetime_rake_generated=COALESCE(a.lifetime_rake_generated,0)-prior_counter_rake,
   weekly_rake_generated=COALESCE(a.weekly_rake_generated,0)-CASE WHEN public.fn_union_week_start(s.earned_at)=public.fn_union_week_start(now()) THEN prior_counter_rake ELSE 0 END
   WHERE EXISTS(SELECT 1 FROM jsonb_array_elements(s.contract->'tiers')t WHERE a.id=(t->>'agent_id')::uuid AND a.user_id=(t->>'user_id')::uuid)
    AND a.club_id=s.club_id;
  posted:=public.fn_post_accounting_commission_source(s.id,'cash_rake_accrual',s.earned_at,canonical);
  IF posted<>(SELECT count(*) FROM jsonb_array_elements(canonical->'tiers')t WHERE(t->>'amount')::numeric>0)
  THEN RAISE EXCEPTION 'atomic_cash_admission_posting_incomplete' USING ERRCODE='23514'; END IF;
  n:=n+1;
  PERFORM pg_advisory_xact_lock(hashtextextended('accounting_rakeback_period:'||s.club_id::text||':'||(w_from AT TIME ZONE 'America/Los_Angeles')::date::text,0));
  INSERT INTO public.accounting_period_recompute_requests(club_id,period_start,period_end)
   VALUES(s.club_id,(w_from AT TIME ZONE 'America/Los_Angeles')::date,(w_to AT TIME ZONE 'America/Los_Angeles')::date-1)
   ON CONFLICT(club_id,period_start,period_end) DO UPDATE SET last_requested_at=clock_timestamp(),status='pending',reason=NULL;
 END LOOP;
 RETURN n;
END $function$;

REVOKE ALL ON FUNCTION smarter_private.admit_cash_atomic_contracts(uuid, jsonb)
  FROM PUBLIC, anon, authenticated, service_role;

-- Verify every replaced function preserved its exact ACL.
DO $after_acl$
DECLARE r record;
BEGIN
  FOR r IN SELECT sig, acl FROM pg_temp._rake_share_preimage_acls LOOP
    IF (SELECT proacl FROM pg_proc WHERE oid = r.sig::regprocedure) IS DISTINCT FROM r.acl THEN
      RAISE EXCEPTION 'RAKE_SHARE_ACL_CHANGED: %', r.sig;
    END IF;
  END LOOP;
END
$after_acl$;

-- Verify every created and replaced function installed its exact post-image definition.
DO $postimage$
DECLARE r record;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('smarter_private.fn_effective_player_rake_share_rules(uuid)', 'd89fd8b25f11f37653a5cf30cf7b4164', true),
    ('smarter_private.fn_apply_cash_rake_share_payable_contract(jsonb,numeric,text,uuid,integer)', '37cd5bcd3817d3e17ada91e1cb2034ed', false),
    ('public.ca_club_member_fee_totals(uuid,date,date,uuid)', 'cbd09657e9f28b64864617cde5167afa', false),
    ('public.ca_club_member_chicago_fee_totals(uuid,date,date,uuid)', 'a24bf8c4f6d00c408cacf1d59b0205c1', false),
    ('public.fn_ca_club_pacific_member_fee_totals(uuid,date,date,uuid)', '98e75a6cbd15de5aa109f5dc7c056abd', false),
    ('public.ca_club_member_period_fee_totals(uuid,uuid[],date,timestamp with time zone)', '70707f3bc68041b550c678b8759174cc', true),
    ('public.ca_club_member_statistics(uuid,uuid,text,date,date)', '518b22c7161df57e761ac79df5f15662', true),
    ('smarter_private.fn_player_rake_share_calendar_cents(uuid,timestamp with time zone,timestamp with time zone,text)', 'cbbdd4f9984fecfb956ab1605ae7423c', false),
    ('smarter_private.fn_player_rake_share_hand_cents(uuid,timestamp with time zone,text)', 'c82666ee3296f45b19971393296ee380', false),
    ('public.ca_player_rake_stats_calendar(uuid,integer,text,text)', '2dfc5a1d637bed9c55b4715e6f0a29c4', true),
    ('smarter_private.running_week_agents(uuid,timestamp with time zone)', 'c76028f6c860134f242ed8e48f2a1a9a', true),
    ('public.fn_ca_promo_cash_payable_contract(uuid,uuid,uuid,jsonb)', '6cf41c22cb74f29ca9bd5966fd6cf338', true),
    ('public.fn_accounting_cash_commission_plan(uuid)', 'fc78674e7e4419a5600fa09a56dea1fd', true),
    ('public.fn_post_accounting_commission_source(uuid,text,timestamp with time zone,jsonb)', '11594f9773ac0f9857b0f0945734c4fa', true),
    ('public.fn_accounting_union_earned_plan_v3(uuid,timestamp with time zone,timestamp with time zone)', 'c1654f094cb22aec525d4bdba9d88f46', true),
    ('smarter_private.own_agent_interpreted_contract(jsonb,uuid,uuid,numeric,uuid,timestamp with time zone)', 'a06acbaa378b246aa6d9611a212dd5c5', true),
    ('smarter_private.admit_own_agent_source(text,uuid)', '844b9b42bb5f9332af6530d57087b6eb', true),
    ('smarter_private.admit_cash_atomic_contracts(uuid,jsonb)', 'e2d85c7f205791ddc1cdd9a0815c80fe', true)
  ) AS t(sig, expected, secdef) LOOP
    IF md5(pg_get_functiondef(r.sig::regprocedure)) IS DISTINCT FROM r.expected THEN
      RAISE EXCEPTION 'RAKE_SHARE_POSTIMAGE_MISMATCH: % got % expected %',
        r.sig, md5(pg_get_functiondef(r.sig::regprocedure)), r.expected;
    END IF;
  END LOOP;
END
$postimage$;

-- Exercise created and replaced functions on both empty and populated catalogs, then unwind.
-- @probe-for: smarter_private.fn_effective_player_rake_share_rules
-- @probe-for: smarter_private.fn_apply_cash_rake_share_payable_contract
-- @probe-for: public.ca_club_member_fee_totals
-- @probe-for: public.ca_club_member_chicago_fee_totals
-- @probe-for: public.fn_ca_club_pacific_member_fee_totals
-- @probe-for: public.ca_club_member_period_fee_totals
-- @probe-for: public.ca_club_member_statistics
-- @probe-for: smarter_private.fn_player_rake_share_calendar_cents
-- @probe-for: smarter_private.fn_player_rake_share_hand_cents
-- @probe-for: public.ca_player_rake_stats_calendar
-- @probe-for: smarter_private.running_week_agents
-- @probe-for: public.fn_ca_promo_cash_payable_contract
-- @probe-for: public.fn_accounting_cash_commission_plan
-- @probe-for: public.fn_post_accounting_commission_source
-- @probe-for: public.fn_accounting_union_earned_plan_v3
-- @probe-for: smarter_private.own_agent_interpreted_contract
-- @probe-for: smarter_private.admit_own_agent_source
-- @probe-for: smarter_private.admit_cash_atomic_contracts
DO $probe$
DECLARE
  v_club uuid := gen_random_uuid();
  v_user uuid := gen_random_uuid();
  v_to uuid := gen_random_uuid();
  v_contract jsonb;
  v_err text;
BEGIN
  PERFORM * FROM smarter_private.fn_effective_player_rake_share_rules(v_club);
  v_contract := smarter_private.fn_apply_cash_rake_share_payable_contract(
    jsonb_build_object(
      'rake_credit', 100.00,
      'promo_excluded_credit', 0,
      'tiers', jsonb_build_array(
        jsonb_build_object('depth', 1, 'rate', 0.30, 'amount', 30.00),
        jsonb_build_object('depth', 2, 'rate', 0.50, 'amount', 35.00)
      ),
      'club_residual', 35.00
    ),
    50.00,
    'probe-rule',
    v_to,
    5000
  );
  IF (v_contract->>'payable_rake_credit')::numeric IS DISTINCT FROM 50.00
     OR (v_contract#>>'{tiers,0,amount}')::numeric IS DISTINCT FROM 15.00
     OR (v_contract#>>'{tiers,1,amount}')::numeric IS DISTINCT FROM 17.50
     OR (v_contract->>'club_residual')::numeric IS DISTINCT FROM 67.50 THEN
    RAISE EXCEPTION 'probe_apply_cash_rake_share_math_failed: %', v_contract;
  END IF;

  IF (public.fn_ca_promo_cash_payable_contract(
        gen_random_uuid(),
        v_club,
        v_user,
        v_contract || jsonb_build_object('promo_basis_version', 1, 'promo_excluded_credit', 0)
      )->>'payable_rake_credit')::numeric IS DISTINCT FROM 50.00 THEN
    RAISE EXCEPTION 'probe_promo_cash_payable_lost_rake_share';
  END IF;

  PERFORM * FROM public.ca_club_member_fee_totals(v_club, NULL, NULL, v_user);
  PERFORM * FROM public.ca_club_member_chicago_fee_totals(v_club, DATE '2026-12-28', DATE '2026-12-29', v_user);
  PERFORM * FROM public.fn_ca_club_pacific_member_fee_totals(v_club, DATE '2026-12-28', DATE '2026-12-29', v_user);
  PERFORM * FROM public.ca_club_member_period_fee_totals(v_club, ARRAY[v_user], DATE '2026-12-28', TIMESTAMPTZ '2026-12-30 00:00:00+00');
  PERFORM * FROM smarter_private.fn_player_rake_share_calendar_cents(v_user, TIMESTAMPTZ '2026-12-28 00:00:00+00', TIMESTAMPTZ '2026-12-30 00:00:00+00', 'chips');
  PERFORM * FROM smarter_private.fn_player_rake_share_hand_cents(v_user, TIMESTAMPTZ '2026-12-28 00:00:00+00', 'chips');
  PERFORM * FROM smarter_private.running_week_agents(v_club, TIMESTAMPTZ '2026-12-28 08:00:00+00');

  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
  PERFORM set_config('request.jwt.claim.sub', v_user::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_user, 'role', 'authenticated')::text, true);
  PERFORM public.ca_club_member_statistics(v_club, v_user, 'all', NULL, NULL);
  PERFORM public.ca_player_rake_stats_calendar(NULL, 7, 'chips', 'America/Chicago');

  PERFORM set_config('request.jwt.claim.role', 'service_role', true);
  PERFORM set_config('request.jwt.claims', json_build_object('role', 'service_role')::text, true);

  v_err := NULL;
  BEGIN
    PERFORM public.fn_accounting_cash_commission_plan(gen_random_uuid());
  EXCEPTION WHEN check_violation THEN v_err := SQLERRM;
  END;
  IF v_err IS DISTINCT FROM 'cash_commission_source_invalid' THEN
    RAISE EXCEPTION 'probe_cash_commission_plan_unexpected: %', v_err;
  END IF;

  v_err := NULL;
  BEGIN
    PERFORM public.fn_post_accounting_commission_source(NULL, 'cash_rake_accrual', now(), '{}'::jsonb);
  EXCEPTION WHEN invalid_parameter_value THEN v_err := SQLERRM;
  END;
  IF v_err IS DISTINCT FROM 'invalid_accounting_commission_source' THEN
    RAISE EXCEPTION 'probe_post_commission_unexpected: %', v_err;
  END IF;

  v_err := NULL;
  BEGIN
    PERFORM public.fn_accounting_union_earned_plan_v3(NULL, now(), now());
  EXCEPTION WHEN invalid_parameter_value THEN v_err := SQLERRM;
  END;
  IF v_err IS DISTINCT FROM 'invalid_union_earning_source_period' THEN
    RAISE EXCEPTION 'probe_earned_plan_v3_unexpected: %', v_err;
  END IF;

  v_contract := smarter_private.own_agent_interpreted_contract('{}'::jsonb, v_club, v_user, 10, NULL, now());
  IF v_contract IS DISTINCT FROM NULL THEN
    RAISE EXCEPTION 'probe_own_agent_interpreted_unexpected: %', v_contract;
  END IF;

  v_err := NULL;
  BEGIN
    PERFORM smarter_private.admit_own_agent_source('cash_rake_accrual', gen_random_uuid());
  EXCEPTION WHEN check_violation THEN v_err := SQLERRM;
  END;
  IF v_err IS DISTINCT FROM 'own_agent_interpretation_payable_source_required' THEN
    RAISE EXCEPTION 'probe_admit_own_agent_unexpected: %', v_err;
  END IF;

  v_err := NULL;
  BEGIN
    PERFORM smarter_private.admit_cash_atomic_contracts(gen_random_uuid(), '[]'::jsonb);
  EXCEPTION WHEN insufficient_privilege THEN v_err := SQLERRM;
  END;
  IF v_err IS DISTINCT FROM 'atomic_cash_admission_not_authorised' THEN
    RAISE EXCEPTION 'probe_admit_cash_atomic_unexpected: %', v_err;
  END IF;

  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END
$probe$;

COMMIT;
