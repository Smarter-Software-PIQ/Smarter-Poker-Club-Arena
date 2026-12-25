-- What this proof needs beside the Daily Member Rewards fixture: the production bodies the migration
-- edits, read with pg_get_functiondef on 2026-12-23, and the smallest tables and stand-ins they touch.
-- Every body between the markers is byte for byte what production returned; the proof checks its md5.
SET check_function_bodies=off;
CREATE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS $$
 SELECT coalesce(nullif(current_setting('request.jwt.claims',true),'')::jsonb->>'role','service_role') $$;
ALTER TABLE public.profiles ADD COLUMN lifetime_vip_since timestamptz;
ALTER TABLE public.profiles ALTER COLUMN phone SET DEFAULT NULL;
ALTER TABLE public.user_daily_challenges ALTER COLUMN id SET DEFAULT gen_random_uuid(), ADD PRIMARY KEY (id),
 ADD COLUMN progress integer NOT NULL DEFAULT 1, ADD COLUMN requirement_snapshot integer NOT NULL DEFAULT 1,
 ADD COLUMN claimed boolean NOT NULL DEFAULT false, ADD COLUMN claimed_at timestamptz, ADD COLUMN expired_at timestamptz,
 ADD COLUMN created_at timestamptz DEFAULT now(), ADD COLUMN diamond_reward_snapshot integer NOT NULL DEFAULT 0,
 ADD COLUMN challenge_name_snapshot text, ADD COLUMN challenge_description_snapshot text, ADD COLUMN challenge_type_snapshot text;
ALTER TABLE public.daily_challenge_claim_batches ADD PRIMARY KEY (user_id,request_id);
ALTER TABLE public.diamond_transactions ADD PRIMARY KEY (id);
CREATE TABLE public.diamond_engine_daily_caps(engine text PRIMARY KEY,max_per_user_per_day integer,max_per_user_per_day_vip integer,note text);
INSERT INTO public.diamond_engine_daily_caps VALUES ('catalog_v2',500,500),('daily_challenges',4000,4000),('daily_missions',500,500),
 ('trivia',2000,2000),('club_arena_daily',110,150),('daily_mission_milestones',6000,6000),('referrals',1500,1500),('wheel',10000,10000);
CREATE TABLE public.diamond_user_daily_awards(user_id uuid,engine text,day date,awarded bigint,updated_at timestamptz,PRIMARY KEY(user_id,engine,day));
CREATE TABLE public.diamond_reward_budgets(period text,engine text,budget_diamonds bigint,spent_diamonds bigint NOT NULL DEFAULT 0,updated_at timestamptz,PRIMARY KEY(period,engine));
CREATE TABLE public.ca_diamond_engine_spend(id bigserial PRIMARY KEY,period text NOT NULL,engine text NOT NULL,user_id uuid,amount bigint NOT NULL,journal_id uuid NOT NULL UNIQUE,at timestamptz NOT NULL DEFAULT now());
CREATE TABLE public.wheel_prize_financing(award_id uuid,player_id uuid,issued bigint,prize bigint);
CREATE TABLE public.wheel_card_awards(id uuid,status text,paid_diamonds bigint);
CREATE TABLE public.diamond_debts(id uuid DEFAULT gen_random_uuid(),user_id uuid,purchase_id uuid,amount integer,reason text,created_at timestamptz,settled_at timestamptz,settled_by text);
CREATE TABLE public.test_incidents(rule text,severity text,user_id uuid,detail jsonb);
CREATE FUNCTION public.fn_ca_diamond_incident(text,text,uuid,numeric,text,jsonb) RETURNS void LANGUAGE sql AS $$ INSERT INTO public.test_incidents VALUES($1,$2,$3,$6) $$;
CREATE FUNCTION public.fn_ca_diamond_rule_mode(text) RETURNS text LANGUAGE sql AS $$ SELECT 'refuse'::text $$;
CREATE FUNCTION public.fn_ca_consume_purchase_lots(uuid,bigint) RETURNS void LANGUAGE sql AS $$ SELECT $$;
CREATE FUNCTION public.fn_ca_daily_bonus_boost_extra(uuid,integer,text) RETURNS jsonb LANGUAGE sql AS $$ SELECT NULL::jsonb $$;
CREATE FUNCTION public.get_or_assign_challenges(text,text[],text,text[],text,text[]) RETURNS TABLE(id uuid) LANGUAGE sql AS $$ SELECT NULL::uuid WHERE false $$;
CREATE FUNCTION public.get_challenge_streak(uuid) RETURNS jsonb LANGUAGE sql AS $$ SELECT '{"streak":0}'::jsonb $$;
-- Trivia: the run is graded by these in production; here the grade is what the test submits.
CREATE TABLE public.trivia_sessions(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),user_id uuid,mode text,status text DEFAULT 'open',engine_version text DEFAULT 'v3',
 created_at timestamptz DEFAULT now(),expires_at timestamptz DEFAULT now()+interval '1 hour',submitted_at timestamptz,score integer,correct_count integer,diamonds_awarded integer,
 entry_state text DEFAULT 'charged',question_ids uuid[],settlement_result jsonb,settlement_request_id uuid,test_grade jsonb);
CREATE TABLE public.trivia_scores(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),user_id uuid,username text,mode text,score integer,correct_count integer,total_questions integer,
 diamonds_earned integer,play_date date,session_id uuid,server_verified boolean,created_at timestamptz DEFAULT now());
CREATE TABLE public.trivia_streaks(user_id uuid PRIMARY KEY,current_streak integer,best_streak integer,last_play_date date,total_games_played integer,total_correct integer,updated_at timestamptz);
CREATE TABLE public.trivia_session_answers(session_id uuid,outcome text,server_voided_at timestamptz);
CREATE TABLE public.trivia_prize_wheel_spins(id uuid DEFAULT gen_random_uuid(),user_id uuid,score_id uuid UNIQUE,prize_id text,prize_type text,prize_amount integer,multiplier numeric,created_at timestamptz DEFAULT now());
CREATE TABLE public.trivia_user_items(user_id uuid,item_type text,quantity integer,created_at timestamptz,updated_at timestamptz,PRIMARY KEY(user_id,item_type));
CREATE TABLE public.trivia_item_transactions(user_id uuid,item_type text,amount integer,balance_after integer,transaction_type text,reference_id text,metadata jsonb);
CREATE FUNCTION public.trivia_p8_lock_and_void_session_questions_v1(uuid) RETURNS jsonb LANGUAGE sql AS $$ SELECT '{"success":true}'::jsonb $$;
CREATE FUNCTION public.trivia_p8_legacy_grade_locked_v1(uuid) RETURNS jsonb LANGUAGE sql AS $$ SELECT '{"success":true}'::jsonb $$;
CREATE FUNCTION public.trivia_p3_grade(uuid) RETURNS jsonb LANGUAGE sql AS $$ SELECT test_grade||'{"success":true}'::jsonb FROM public.trivia_sessions WHERE id=$1 $$;
CREATE FUNCTION public.trivia_streak_apply_daily_v1(uuid,date) RETURNS jsonb LANGUAGE sql AS $$ SELECT '{"success":true}'::jsonb $$;
CREATE FUNCTION public.trivia_solo_credit(p_user_id uuid,p_amount integer,p_kind text,p_description text,p_reference text,p_source_type text,p_source_id text,p_mode text)
 RETURNS jsonb LANGUAGE sql AS $$ SELECT public.add_diamonds_to_balance(p_user_id,p_amount,p_kind,p_description,p_reference) $$;
-- Purchases.
CREATE TABLE public.diamond_packages(package_key text PRIMARY KEY,display_name text,diamonds integer,bonus_diamonds integer,price_usd numeric,sort integer);
INSERT INTO public.diamond_packages VALUES('starter','Starter',100,0,1,1);
CREATE TABLE public.diamond_purchases(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),user_id uuid,package_name text,diamonds_amount integer,bonus_diamonds integer,price_usd numeric,
 status text DEFAULT 'pending',stripe_checkout_session_id text,stripe_payment_intent_id text,completed_at timestamptz,updated_at timestamptz,metadata jsonb);
CREATE TABLE public.diamond_purchase_lots(user_id uuid,purchase_id uuid UNIQUE,issued integer,settled_at timestamptz);
CREATE FUNCTION smarter_private.resolve_paid_stripe_checkout_alert(text) RETURNS void LANGUAGE sql AS $$ SELECT $$;
CREATE TABLE public.lifetime_vip_diamond_lots(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),user_id uuid,grant_month date,granted_amount integer DEFAULT 2000,remaining_amount integer DEFAULT 2000,
 status text DEFAULT 'issuing',issued_at timestamptz,expires_at timestamptz,mint_op_id text,mint_transaction_id uuid,updated_at timestamptz,UNIQUE(user_id,grant_month));
-- >>> production bodies
CREATE OR REPLACE FUNCTION public.fn_ca_daily_bonus_caps(p_user_id uuid, p_is_vip boolean)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_now         timestamptz := now();
  v_today       date := (v_now AT TIME ZONE 'America/Chicago')::date;
  v_day_start   timestamptz := v_today::timestamp AT TIME ZONE 'America/Chicago';
  v_day_end     timestamptz := (v_today + 1)::timestamp AT TIME ZONE 'America/Chicago';
  v_month_start timestamptz := date_trunc('month', v_today::timestamp) AT TIME ZONE 'America/Chicago';
  v_month_end   timestamptz := (date_trunc('month', v_today::timestamp) + interval '1 month') AT TIME ZONE 'America/Chicago';
  v_daily_cap   integer := CASE WHEN p_is_vip THEN 150 ELSE 110 END;
  v_monthly_cap integer := CASE WHEN p_is_vip THEN 4500 ELSE 3300 END;
  v_family_cap  integer := 3750;
  v_daily_used  integer;
  v_month_used  integer;
  v_family_used integer;
BEGIN
  SELECT cap_usage.daily::int, cap_usage.monthly::int
    INTO v_daily_used, v_month_used
    FROM smarter_private.daily_v1_cap_usage(p_user_id, v_today) cap_usage;
  SELECT COALESCE(SUM(t.amount), 0)::int INTO v_family_used
    FROM public.diamond_transactions t
   WHERE t.user_id = p_user_id AND t.amount > 0 AND t.transaction_type = 'daily_bonus'
     AND t.created_at >= v_month_start AND t.created_at < v_month_end;
  RETURN jsonb_build_object(
    'daily_cap', v_daily_cap,
    'daily_used', v_daily_used,
    'daily_remaining', GREATEST(v_daily_cap - v_daily_used, 0),
    'monthly_cap', v_monthly_cap,
    'monthly_used', v_month_used,
    'monthly_remaining', GREATEST(v_monthly_cap - v_month_used, 0),
    'bonus_monthly_cap', v_family_cap,
    'bonus_monthly_used', v_family_used,
    'bonus_monthly_remaining', GREATEST(v_family_cap - v_family_used, 0),
    'frozen', EXISTS (SELECT 1 FROM public.ca_payout_freeze f WHERE f.scope = 'diamond_issuance' AND f.cleared_at IS NULL)
  );
END;
$function$;
CREATE OR REPLACE FUNCTION public.fn_ca_diamond_engine_of(p_type text, p_transaction_type text, p_source text, p_description text, p_reference_id text)
 RETURNS text
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
    SELECT CASE
        WHEN COALESCE(p_transaction_type, p_type) = 'pvp_win' THEN 'trivia_pvp'
        WHEN COALESCE(p_transaction_type,p_type)='referral_qualified' THEN 'qualified_referrals'
        WHEN starts_with(p_reference_id, 'ca_daily_bonus:')   THEN 'club_arena_daily'
        WHEN starts_with(p_reference_id, 'wheel:')            THEN 'wheel'
        WHEN starts_with(p_reference_id, 'trivia_tourn_')     THEN 'trivia_tournaments'
        WHEN starts_with(p_reference_id, 'trivia_session_')   THEN 'trivia'
        WHEN starts_with(p_reference_id, 'trivia_wheel_')     THEN 'trivia'
        WHEN starts_with(p_reference_id, 'challenge_claim')   THEN 'daily_challenges'
        WHEN starts_with(p_reference_id, 'daily_mission_milestones:') THEN 'daily_mission_milestones'
        WHEN starts_with(p_reference_id, 'daily-missions-historical-multiplier:') THEN 'daily_missions'
        WHEN starts_with(p_reference_id, 'daily_mission_')    THEN 'daily_missions'
        WHEN starts_with(p_reference_id, 'streak_milestone_') THEN 'share_streak'
        WHEN starts_with(p_reference_id, 'streak_')           THEN 'catalog_v2'
        WHEN starts_with(p_reference_id, 'signup:')           THEN 'signup'
        WHEN starts_with(p_reference_id, 'easter_egg_')       THEN 'catalog_v2'
        WHEN starts_with(p_reference_id, 'video_favorite_')   THEN 'catalog_v2'
        WHEN starts_with(p_reference_id, 'vip_stipend_')      THEN 'catalog_v2'
        WHEN starts_with(p_reference_id, 'hotd_')             THEN 'catalog_v2'
        WHEN starts_with(p_reference_id, 'progress_')         THEN 'catalog_v2'
        WHEN starts_with(p_reference_id, 'customization-cert-fund') THEN 'cert_fixture'
        WHEN p_source = 'complete_daily_challenge' THEN 'memory_game'
        WHEN p_source = 'handle_new_user'          THEN 'signup'
        WHEN p_source = 'union'                    THEN 'union_grant'
        WHEN p_source = 'the_mint'                 THEN 'mint'
        WHEN COALESCE(p_transaction_type, p_type) IN ('wheel_prize', 'wheel_spin','wheel_prize_underwriting') THEN 'wheel'
        WHEN COALESCE(p_transaction_type, p_type) IN (
                'referral_bonus', 'referral_bonus_reversal', 'referral_qualified',
                'referral_referee', 'referral_vip_conversion',
                'referral_milestone', 'referral_reward')                    THEN 'referrals'
        WHEN COALESCE(p_transaction_type, p_type) = 'signup_bonus'         THEN 'signup'
        WHEN COALESCE(p_transaction_type, p_type) = 'union_grant'          THEN 'union_grant'
        WHEN COALESCE(p_transaction_type, p_type) IN (
                'pvp_refund', 'pvp_tie_refund', 'trivia_run',
                'trivia_daily_bonus', 'daily_trivia', 'trivia_reward',
                'trivia_prize_wheel', 'endless_reward', 'survival_reward',
                'mixed_reward', 'time_attack_reward', 'trivia_double_win')  THEN 'trivia'
        WHEN COALESCE(p_transaction_type, p_type) IN (
                'tournament_prize', 'tournament_entry_refund',
                'tournament_cancel_refund')                                THEN 'trivia_tournaments'
        WHEN COALESCE(p_transaction_type, p_type) IN ('daily_challenge_claim') THEN 'daily_challenges'
        WHEN COALESCE(p_transaction_type, p_type) = 'daily_mission_milestone' THEN 'daily_mission_milestones'
        WHEN COALESCE(p_transaction_type, p_type) = 'daily_mission_reward' THEN 'daily_missions'
        WHEN COALESCE(p_transaction_type, p_type) = 'streak_reward'        THEN 'share_streak'
        WHEN COALESCE(p_transaction_type, p_type) IN (
                'daily_login', 'easter_egg', 'training_reward',
                'video_favorite', 'vip_stipend')                           THEN 'catalog_v2'
        WHEN COALESCE(p_transaction_type, p_type) IN ('credit', 'earn', 'bonus') THEN 'legacy_credit'
        WHEN p_description LIKE 'Diamond Rewards v2:%'                      THEN 'catalog_v2'
        ELSE 'other'
    END;
$function$;
CREATE OR REPLACE FUNCTION public.fn_ca_diamond_earn_ledger()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_engine text; v_period text; v_day date; v_budget bigint; v_spent bigint; v_awarded bigint;
    v_cap integer; v_cap_vip integer; v_is_vip boolean := false; v_at timestamptz;
    v_refuse text; v_refuse_detail text; v_armed boolean;
BEGIN
    BEGIN
        IF COALESCE(NEW.issuance_class, '') IN ('purchased', 'transferred', 'refund', 'admin', 'arena', 'spend', 'deletion', 'bridge') THEN
            RETURN NULL;
        END IF;
        IF COALESCE(NEW.type, '') = 'purchase' OR COALESCE(NEW.transaction_type, '') = 'purchase' THEN
            RETURN NULL;
        END IF;
        -- Fixture accounts are not players (2026-09-07 review DEF-03): their issuance is not
        -- promotional spend. Horses ARE players and are counted.
        IF public.fn_ca_is_fixture_account(NEW.user_id) THEN
            RETURN NULL;
        END IF;

        v_at     := COALESCE(NEW.created_at, now());
        v_engine := CASE WHEN NEW.issuance_class IS NULL THEN 'unclassified'
                         ELSE public.fn_ca_diamond_engine_of(NEW.type, NEW.transaction_type, NEW.source,
                                                             NEW.description, NEW.reference_id) END;
        v_period := to_char((v_at AT TIME ZONE 'America/Chicago'), 'YYYY-MM');
        v_day    := (v_at AT TIME ZONE 'America/Chicago')::date;

        -- THE PER-USER ROW FIRST. It is keyed (user_id, engine, day), so it contends only with the
        -- same player's own concurrent awards - which is to say, essentially never. It used to sit
        -- after the budget write and was therefore lost every time the budget write timed out,
        -- taking the per-user cap figure down with it.
        INSERT INTO public.diamond_user_daily_awards (user_id, engine, day, awarded, updated_at)
        VALUES (NEW.user_id, v_engine, v_day, NEW.amount, now())
        ON CONFLICT (user_id, engine, day) DO UPDATE
           SET awarded = diamond_user_daily_awards.awarded + EXCLUDED.awarded, updated_at = now()
        RETURNING awarded INTO v_awarded;

        -- THE BUDGET LINE EXISTS, BUT ITS TOTAL IS NO LONGER MAINTAINED HERE. This upsert touches
        -- the row only when the line is missing for a new period, so it is a once-a-month write,
        -- not a once-an-award one.
        INSERT INTO public.diamond_reward_budgets (period, engine, budget_diamonds, spent_diamonds, updated_at)
        VALUES (v_period, v_engine,
                -- CLAUDE.md 10.86 rule 1: "I could not tell" is a distinct outcome
                -- and must have its own name. A new period carries forward the last
                -- plan somebody set for this engine; when nobody ever set one the
                -- line is created UNSET (NULL, which ca_budget_is_a_number_or_nothing
                -- admits) and fn_ca_diamond_budget_reality reports "NO PLAN SET"
                -- instead of judging real issuance against a plan no one approved.
                -- This used to fall back to a hard-coded two and a half million
                -- Diamonds that nobody had approved and that read, afterwards, as
                -- an approved plan.
                (SELECT b.budget_diamonds FROM public.diamond_reward_budgets b
                  WHERE b.engine = v_engine AND b.period < v_period
                  ORDER BY b.period DESC LIMIT 1),
                0, now())
        ON CONFLICT (period, engine) DO NOTHING;

        -- ONE INSERT, NO CONTENTION. Two awards never touch the same row, so there is nothing to
        -- wait behind. This is the whole fix.
        INSERT INTO public.ca_diamond_engine_spend (period, engine, user_id, amount, journal_id, at)
        VALUES (v_period, v_engine, NEW.user_id, NEW.amount, NEW.id, v_at)
        ON CONFLICT (journal_id) DO NOTHING;

        -- RULING 21: THE ENGINE'S MONTHLY TOTAL IS A FORECAST, NOT A GATE. It is a pot shared
        -- between players, so refusing on it punishes whoever arrives last for what everybody
        -- else earned. The spend row appended above is the measurement, and the economy report
        -- reads it; nothing here refuses, and no incident is filed per award - daily_missions is
        -- 4.2x its line today, so one would fire on every single award and be muted inside a day
        -- (10.84). The only cap that refuses is the per-user one below.

        SELECT c.max_per_user_per_day, c.max_per_user_per_day_vip INTO v_cap, v_cap_vip
          FROM public.diamond_engine_daily_caps c WHERE c.engine = v_engine;
        IF v_cap_vip IS NOT NULL THEN
            SELECT COALESCE(p.is_vip, false) AND (COALESCE(p.vip_tier, '') = 'lifetime'
                     OR (p.vip_expires_at IS NOT NULL AND p.vip_expires_at > now()))
              INTO v_is_vip FROM public.profiles p WHERE p.id = NEW.user_id;
            IF COALESCE(v_is_vip, false) THEN v_cap := v_cap_vip; END IF;
        END IF;

        IF v_cap IS NOT NULL AND v_awarded>v_cap AND NOT (
    NEW.transaction_type IS NOT DISTINCT FROM 'wheel_prize_underwriting' AND EXISTS(
     SELECT 1 FROM public.wheel_prize_financing f WHERE f.player_id=NEW.user_id AND f.issued=NEW.amount
      AND NEW.reference_id='wheel-cards:'||f.award_id||':issued')
   ) THEN
            IF public.fn_ca_diamond_rule_mode('DR7:user_over_daily_cap') = 'refuse' THEN
                v_refuse := COALESCE(v_refuse, 'DR7:user_over_daily_cap');
                v_refuse_detail := COALESCE(v_refuse_detail, format('engine %s day %s cap %s awarded %s', v_engine, v_day, v_cap, v_awarded));
            END IF;
            PERFORM public.fn_ca_diamond_incident('DR7:user_over_daily_cap', 'warning', NEW.user_id, NEW.amount,
                'fn_ca_diamond_earn_ledger',
                jsonb_build_object('engine', v_engine, 'day', v_day, 'is_vip', v_is_vip,
                                   'max_per_user_per_day', v_cap, 'awarded_today', v_awarded,
                                   'journal_id', NEW.id, 'reference_id', NEW.reference_id));
        END IF;
    EXCEPTION WHEN OTHERS THEN
        -- A FAILURE HERE MEANS A GUARD DID NOT RUN, and that is a different thing from a counter
        -- being late. While both rules are in `log` it is a warning; the moment either is armed to
        -- refuse, a write that could not complete is the guard failing OPEN, so it is CRITICAL and
        -- says so. The award is still paid: a player never loses an earned reward because our
        -- bookkeeping stumbled (10.9 rule 3), and "I could not tell" gets its own severity rather
        -- than being folded into silence (10.86).
        -- Only the per-user cap can refuse now (ruling 21), so it alone decides whether a
        -- write that could not complete means a guard failed open. The engine pot is a forecast
        -- and its rule row is deleted below; consulting a rule that no longer exists would read
        -- as armed while being nothing at all.
        v_armed := public.fn_ca_diamond_rule_mode('DR7:user_over_daily_cap') = 'refuse';
        PERFORM public.fn_ca_diamond_incident('DR7:ledger_write_failed',
            CASE WHEN v_armed THEN 'critical' ELSE 'warning' END, NEW.user_id, NEW.amount,
            'fn_ca_diamond_earn_ledger',
            jsonb_build_object('sqlstate', SQLSTATE, 'sqlerrm', SQLERRM, 'journal_id', NEW.id,
                               'reference_id', NEW.reference_id, 'rules_armed', v_armed,
                               'note', CASE WHEN v_armed
                                            THEN 'A rule is armed to refuse and this write did not complete, so neither cap was evaluated for this award. The guard failed OPEN.'
                                            ELSE 'Both rules are in log mode; nothing was refused either way.' END));
    END;
    -- DIAMOND-RULINGS 17/18: a flipped DR7 refuses the credit. Raising here aborts the writer's
    -- whole transaction (balance, journal, ledger rows), so nothing is issued and nothing is
    -- half-written. The incident above rolls back with it; the writer's error carries the reason.
    IF v_refuse IS NOT NULL THEN
        RAISE EXCEPTION '%: promotional issuance refused (%)', v_refuse, v_refuse_detail
            USING ERRCODE = 'P0407';
    END IF;
    RETURN NULL;
END;
$function$;
CREATE OR REPLACE FUNCTION public.add_diamonds_to_balance(p_user_id uuid, p_wide_amount bigint, p_type text DEFAULT 'bonus'::text, p_description text DEFAULT NULL::text, p_reference_id text DEFAULT NULL::text, p_counterparty_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  v_old_balance bigint;
  v_new_balance bigint;
  v_txn_id uuid;
  v_multiplier numeric(4,2) := 1.00;
  v_raw_amount bigint := COALESCE(p_wide_amount, 0);
  v_actual_amount bigint;
  v_exact_type boolean;
  v_type_key text := COALESCE(p_type, 'unknown');
  v_issuance_class text;
  v_counterparty text;
  v_settled bigint := 0;
  v_settled_ids uuid[] := '{}';
  v_debt record;
  v_take bigint;
  v_settle_ref text;
BEGIN
  IF p_type='wheel_prize_underwriting' AND NOT EXISTS (
     SELECT 1 FROM public.wheel_prize_financing f JOIN public.wheel_card_awards a ON a.id=f.award_id
     WHERE f.player_id=p_user_id AND f.issued=p_wide_amount AND f.issued>0
      AND p_reference_id='wheel-cards:'||a.id||':issued' AND a.status='picked' AND a.paid_diamonds=f.prize
   ) THEN RAISE EXCEPTION 'Unmatched wheel prize underwriting'; END IF;
   v_exact_type := p_type IN ('wheel_prize_underwriting','wheel_prize_house',
    'trivia_entry', 'trivia_run', 'trivia_daily_bonus', 'trivia_prize_wheel',
    'pvp_stake', 'pvp_win', 'pvp_refund', 'pvp_tie_refund',
    'tournament_entry', 'tournament_entry_refund',
    'tournament_cancel_refund', 'tournament_prize',
    'daily_mission_milestone', 'arena_withdraw'
  );

  IF p_reference_id IS NULL AND v_exact_type THEN
    RETURN jsonb_build_object('success', false, 'error', 'reference_id_required', 'reference_required', true);
  END IF;

  IF p_reference_id IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.diamond_transactions WHERE user_id = p_user_id AND reference_id = p_reference_id
  ) THEN
    SELECT balance_after INTO v_new_balance FROM public.diamond_transactions
     WHERE user_id = p_user_id AND reference_id = p_reference_id LIMIT 1;
    RETURN jsonb_build_object('success', false, 'error', 'duplicate_reference', 'duplicate', true, 'new_balance', v_new_balance);
  END IF;

  -- DR4 (DIAMOND-RULINGS 17): a positive credit without a reference is refused once the rule
  -- is flipped in ca_diamond_rule_modes. Until then it is journaled and filed below.
  IF COALESCE(p_wide_amount, 0) > 0 AND p_reference_id IS NULL
     AND public.fn_ca_diamond_rule_mode('DR4:credit_without_reference') = 'refuse' THEN
    RETURN jsonb_build_object('success', false, 'error', 'reference_id_required',
                              'reference_required', true, 'refused_by', 'DR4:credit_without_reference');
  END IF;

  SELECT COALESCE(diamonds, 0), COALESCE(diamond_multiplier, 1.00)
    INTO v_old_balance, v_multiplier
    FROM public.profiles WHERE id = p_user_id FOR NO KEY UPDATE;
    -- NO KEY UPDATE, not UPDATE (20261021234940): it still serializes every
    -- writer of this wallet (FOR UPDATE, NO KEY UPDATE and UPDATE all
    -- refuse it), and it no longer refuses the FOR KEY SHARE that a
    -- foreign-key check from a row pointing at this profile takes.
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'profile_not_found');
  END IF;

  IF v_raw_amount > 0 AND NOT v_exact_type
     AND p_type NOT IN ('purchase', 'deduction', 'adjustment', 'refund', 'transfer',
                        'diamond_gift_received', 'diamond_gift_sent', 'diamond_gift_refund',
                        'diamond_received', 'live_gift_received', 'live_gift_sent',
                        'vip_daily', 'vip_stipend')
     AND v_multiplier > 1.00 THEN
    v_actual_amount := round(v_raw_amount * v_multiplier);
  ELSE
    v_actual_amount := v_raw_amount;
    v_multiplier := 1.00;
  END IF;



  v_new_balance := v_old_balance + v_actual_amount;
  IF v_new_balance < 0 THEN
    RETURN jsonb_build_object('success', false, 'error', 'insufficient_diamonds', 'new_balance', v_old_balance);
  END IF;


  IF v_type_key='wheel_prize_house' THEN
    v_issuance_class := 'transferred'; v_counterparty := 'house:diamond_house';
   ELSIF v_type_key = 'arena_withdraw' THEN
    v_issuance_class := 'arena'; v_counterparty := 'arena_custody:' || p_reference_id;
  ELSIF v_type_key = 'purchase' THEN
    v_issuance_class := 'purchased'; v_counterparty := 'purchase_clearing';
  ELSIF v_type_key = 'refund' OR right(v_type_key, 7) = '_refund' THEN
    v_issuance_class := 'refund'; v_counterparty := 'revenue:' || v_type_key;
  ELSIF v_type_key IN ('transfer', 'diamond_gift_received', 'live_gift_received', 'diamond_received') THEN
    -- NAME THE OTHER SIDE. ab_ca_diamond_transfer_names_its_counterparty refuses
    -- a transfer that cannot, because the register skips a transfer on the row's own
    -- word that a matching leg exists somewhere.
    v_issuance_class := 'transferred';
    v_counterparty := 'player:' || COALESCE(p_counterparty_id::text, 'unknown');
  ELSIF v_type_key = 'adjustment' THEN
    v_issuance_class := 'admin'; v_counterparty := 'adjustment';
  ELSIF v_type_key IN ('union_grant', 'signup_bonus') THEN
    v_issuance_class := 'promotional'; v_counterparty := 'promo_budget:' || v_type_key;
  ELSIF v_actual_amount < 0 THEN
    v_issuance_class := 'spend'; v_counterparty := 'revenue:' || v_type_key;
  ELSE
    v_issuance_class := 'earned'; v_counterparty := 'promo_budget:' || v_type_key;
  END IF;

  -- Kill switch (standard 3.4 layer 6, review D11): a human-opened diamond_issuance freeze refuses
  -- promotional and earned credits. Purchases, refunds, transfers and adjustments are not issuance.
  IF v_actual_amount > 0 AND v_issuance_class IN ('earned', 'promotional')
     AND EXISTS (SELECT 1 FROM public.ca_payout_freeze f WHERE f.scope = 'diamond_issuance' AND f.cleared_at IS NULL) THEN
    RETURN jsonb_build_object('success', false, 'error', 'diamond_issuance_frozen', 'new_balance', v_old_balance);
  END IF;

  -- DIAMOND-RULINGS 2: a chargeback the balance could not cover is a receivable, never a
  -- negative balance, and the next positive credit of any class settles open receivables
  -- oldest first before the player sees the rest. A debt larger than the credit is split:
  -- the paid part becomes its own settled row, the residual stays open.
  IF v_actual_amount > 0 THEN
    FOR v_debt IN
      SELECT d.id, d.amount FROM public.diamond_debts d
       WHERE d.user_id = p_user_id AND d.settled_at IS NULL
       ORDER BY d.created_at, d.id
       FOR UPDATE
    LOOP
      EXIT WHEN v_settled >= v_actual_amount;
      v_take := LEAST(v_debt.amount, v_actual_amount - v_settled);
      IF v_take >= v_debt.amount THEN
        UPDATE public.diamond_debts SET settled_at = now(), settled_by = 'add_diamonds_to_balance'
         WHERE id = v_debt.id;
      ELSE
        UPDATE public.diamond_debts SET amount = amount - v_take WHERE id = v_debt.id;
        INSERT INTO public.diamond_debts (user_id, purchase_id, amount, reason, created_at, settled_at, settled_by)
        SELECT d.user_id, d.purchase_id, v_take,
               d.reason || ' (partial settlement of ' || d.id::text || ')',
               d.created_at, now(), 'add_diamonds_to_balance'
          FROM public.diamond_debts d WHERE d.id = v_debt.id;
      END IF;
      v_settled := v_settled + v_take;
      v_settled_ids := v_settled_ids || v_debt.id;
    END LOOP;
  END IF;

  UPDATE public.profiles
     SET diamonds = v_new_balance - v_settled, diamond_balance = v_new_balance - v_settled, updated_at = now()
   WHERE id = p_user_id;

  INSERT INTO public.diamond_transactions (
    user_id, amount, transaction_type, type, description, balance_after, reference_id, metadata,
    counterparty, issuance_class
  ) VALUES (
    p_user_id, v_actual_amount, p_type, p_type,
    CASE WHEN v_actual_amount <> v_raw_amount
         THEN COALESCE(p_description, '') || format(' [%sx boost]', v_multiplier)
         ELSE p_description END,
    v_new_balance, p_reference_id,
    jsonb_build_object('reference_id', p_reference_id, 'raw_amount', v_raw_amount,
                       'multiplier', v_multiplier, 'exact_value', v_exact_type),
    v_counterparty, v_issuance_class
  ) RETURNING id INTO v_txn_id;

  IF v_settled > 0 THEN
    -- The settlement is its own journal row (class spend, counterparty the receivable), so the
    -- register retires what the reversed purchase had issued and the player's statement shows
    -- both the credit and what it paid off.
    v_settle_ref := 'debt-settlement:' || v_txn_id::text;
    INSERT INTO public.diamond_transactions (
      user_id, amount, transaction_type, type, description, balance_after, reference_id, metadata,
      counterparty, issuance_class
    ) VALUES (
      p_user_id, -v_settled, 'debt_settlement', 'debt_settlement',
      'Settled ' || v_settled::text || ' diamonds owed after a reversed purchase',
      v_new_balance - v_settled, v_settle_ref,
      jsonb_build_object('reference_id', v_settle_ref, 'credit_transaction_id', v_txn_id,
                         'settled_debt_ids', to_jsonb(v_settled_ids), 'raw_amount', -v_settled,
                         'multiplier', 1.00, 'exact_value', true),
      'receivable:diamond_debts', 'spend'
    );
  END IF;

  -- DIAMOND-RULINGS 1: a debit through this door consumes purchased lots first (FIFO).
  IF v_actual_amount < 0 THEN
    PERFORM public.fn_ca_consume_purchase_lots(p_user_id, -v_actual_amount);
  END IF;

  IF COALESCE(p_wide_amount, 0) > 0 AND p_reference_id IS NULL THEN
    BEGIN
      PERFORM public.fn_ca_diamond_incident('DR4:credit_without_reference', 'warning', p_user_id, p_wide_amount,
        'add_diamonds_to_balance', jsonb_build_object('type', p_type, 'description', p_description));
    EXCEPTION WHEN OTHERS THEN NULL;
    END;
  END IF;

  RETURN jsonb_build_object('success', true, 'old_balance', v_old_balance,
                            'new_balance', v_new_balance - v_settled,
                            'amount', v_actual_amount, 'multiplier', v_multiplier, 'transaction_id', v_txn_id,
                            'debt_settled', v_settled);
END;
$function$;
CREATE OR REPLACE FUNCTION public.add_diamonds_to_balance(p_user_id uuid, p_wide_amount bigint, p_type text DEFAULT 'bonus'::text, p_description text DEFAULT NULL::text, p_reference_id text DEFAULT NULL::text, p_counterparty_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  v_old_balance bigint;
  v_new_balance bigint;
  v_txn_id uuid;
  v_multiplier numeric(4,2) := 1.00;
  v_raw_amount bigint := COALESCE(p_wide_amount, 0);
  v_actual_amount bigint;
  v_exact_type boolean;
  v_type_key text := COALESCE(p_type, 'unknown');
  v_issuance_class text;
  v_counterparty text;
  v_settled bigint := 0;
  v_settled_ids uuid[] := '{}';
  v_debt record;
  v_take bigint;
  v_settle_ref text;
BEGIN
  IF p_type='wheel_prize_underwriting' AND NOT EXISTS (
     SELECT 1 FROM public.wheel_prize_financing f JOIN public.wheel_card_awards a ON a.id=f.award_id
     WHERE f.player_id=p_user_id AND f.issued=p_wide_amount AND f.issued>0
      AND p_reference_id='wheel-cards:'||a.id||':issued' AND a.status='picked' AND a.paid_diamonds=f.prize
   ) THEN RAISE EXCEPTION 'Unmatched wheel prize underwriting'; END IF;
   v_exact_type := p_type IN ('wheel_prize_underwriting','wheel_prize_house',
    'trivia_entry', 'trivia_run', 'trivia_daily_bonus', 'trivia_prize_wheel',
    'pvp_stake', 'pvp_win', 'pvp_refund', 'pvp_tie_refund',
    'tournament_entry', 'tournament_entry_refund',
    'tournament_cancel_refund', 'tournament_prize',
    'daily_mission_milestone', 'arena_withdraw'
  );

  IF p_reference_id IS NULL AND v_exact_type THEN
    RETURN jsonb_build_object('success', false, 'error', 'reference_id_required', 'reference_required', true);
  END IF;

  IF p_reference_id IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.diamond_transactions WHERE user_id = p_user_id AND reference_id = p_reference_id
  ) THEN
    SELECT balance_after INTO v_new_balance FROM public.diamond_transactions
     WHERE user_id = p_user_id AND reference_id = p_reference_id LIMIT 1;
    RETURN jsonb_build_object('success', false, 'error', 'duplicate_reference', 'duplicate', true, 'new_balance', v_new_balance);
  END IF;

  -- DR4 (DIAMOND-RULINGS 17): a positive credit without a reference is refused once the rule
  -- is flipped in ca_diamond_rule_modes. Until then it is journaled and filed below.
  IF COALESCE(p_wide_amount, 0) > 0 AND p_reference_id IS NULL
     AND public.fn_ca_diamond_rule_mode('DR4:credit_without_reference') = 'refuse' THEN
    RETURN jsonb_build_object('success', false, 'error', 'reference_id_required',
                              'reference_required', true, 'refused_by', 'DR4:credit_without_reference');
  END IF;

  SELECT COALESCE(diamonds, 0), COALESCE(diamond_multiplier, 1.00)
    INTO v_old_balance, v_multiplier
    FROM public.profiles WHERE id = p_user_id FOR NO KEY UPDATE;
    -- NO KEY UPDATE, not UPDATE (20261021234940): it still serializes every
    -- writer of this wallet (FOR UPDATE, NO KEY UPDATE and UPDATE all
    -- refuse it), and it no longer refuses the FOR KEY SHARE that a
    -- foreign-key check from a row pointing at this profile takes.
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'profile_not_found');
  END IF;

  IF v_raw_amount > 0 AND NOT v_exact_type
     AND p_type NOT IN ('purchase', 'deduction', 'adjustment', 'refund', 'transfer',
                        'diamond_gift_received', 'diamond_gift_sent', 'diamond_gift_refund',
                        'diamond_received', 'live_gift_received', 'live_gift_sent',
                        'vip_daily', 'vip_stipend')
     AND v_multiplier > 1.00 THEN
    v_actual_amount := round(v_raw_amount * v_multiplier);
  ELSE
    v_actual_amount := v_raw_amount;
    v_multiplier := 1.00;
  END IF;



  v_new_balance := v_old_balance + v_actual_amount;
  IF v_new_balance < 0 THEN
    RETURN jsonb_build_object('success', false, 'error', 'insufficient_diamonds', 'new_balance', v_old_balance);
  END IF;


  IF v_type_key='wheel_prize_house' THEN
    v_issuance_class := 'transferred'; v_counterparty := 'house:diamond_house';
   ELSIF v_type_key = 'arena_withdraw' THEN
    v_issuance_class := 'arena'; v_counterparty := 'arena_custody:' || p_reference_id;
  ELSIF v_type_key = 'purchase' THEN
    v_issuance_class := 'purchased'; v_counterparty := 'purchase_clearing';
  ELSIF v_type_key = 'refund' OR right(v_type_key, 7) = '_refund' THEN
    v_issuance_class := 'refund'; v_counterparty := 'revenue:' || v_type_key;
  ELSIF v_type_key IN ('transfer', 'diamond_gift_received', 'live_gift_received', 'diamond_received') THEN
    -- NAME THE OTHER SIDE. ab_ca_diamond_transfer_names_its_counterparty refuses
    -- a transfer that cannot, because the register skips a transfer on the row's own
    -- word that a matching leg exists somewhere.
    v_issuance_class := 'transferred';
    v_counterparty := 'player:' || COALESCE(p_counterparty_id::text, 'unknown');
  ELSIF v_type_key = 'adjustment' THEN
    v_issuance_class := 'admin'; v_counterparty := 'adjustment';
  ELSIF v_type_key IN ('union_grant', 'signup_bonus') THEN
    v_issuance_class := 'promotional'; v_counterparty := 'promo_budget:' || v_type_key;
  ELSIF v_actual_amount < 0 THEN
    v_issuance_class := 'spend'; v_counterparty := 'revenue:' || v_type_key;
  ELSE
    v_issuance_class := 'earned'; v_counterparty := 'promo_budget:' || v_type_key;
  END IF;

  -- Kill switch (standard 3.4 layer 6, review D11): a human-opened diamond_issuance freeze refuses
  -- promotional and earned credits. Purchases, refunds, transfers and adjustments are not issuance.
  IF v_actual_amount > 0 AND v_issuance_class IN ('earned', 'promotional')
     AND EXISTS (SELECT 1 FROM public.ca_payout_freeze f WHERE f.scope = 'diamond_issuance' AND f.cleared_at IS NULL) THEN
    RETURN jsonb_build_object('success', false, 'error', 'diamond_issuance_frozen', 'new_balance', v_old_balance);
  END IF;

  -- DIAMOND-RULINGS 2: a chargeback the balance could not cover is a receivable, never a
  -- negative balance, and the next positive credit of any class settles open receivables
  -- oldest first before the player sees the rest. A debt larger than the credit is split:
  -- the paid part becomes its own settled row, the residual stays open.
  IF v_actual_amount > 0 THEN
    FOR v_debt IN
      SELECT d.id, d.amount FROM public.diamond_debts d
       WHERE d.user_id = p_user_id AND d.settled_at IS NULL
       ORDER BY d.created_at, d.id
       FOR UPDATE
    LOOP
      EXIT WHEN v_settled >= v_actual_amount;
      v_take := LEAST(v_debt.amount, v_actual_amount - v_settled);
      IF v_take >= v_debt.amount THEN
        UPDATE public.diamond_debts SET settled_at = now(), settled_by = 'add_diamonds_to_balance'
         WHERE id = v_debt.id;
      ELSE
        UPDATE public.diamond_debts SET amount = amount - v_take WHERE id = v_debt.id;
        INSERT INTO public.diamond_debts (user_id, purchase_id, amount, reason, created_at, settled_at, settled_by)
        SELECT d.user_id, d.purchase_id, v_take,
               d.reason || ' (partial settlement of ' || d.id::text || ')',
               d.created_at, now(), 'add_diamonds_to_balance'
          FROM public.diamond_debts d WHERE d.id = v_debt.id;
      END IF;
      v_settled := v_settled + v_take;
      v_settled_ids := v_settled_ids || v_debt.id;
    END LOOP;
  END IF;

  UPDATE public.profiles
     SET diamonds = v_new_balance - v_settled, diamond_balance = v_new_balance - v_settled, updated_at = now()
   WHERE id = p_user_id;

  INSERT INTO public.diamond_transactions (
    user_id, amount, transaction_type, type, description, balance_after, reference_id, metadata,
    counterparty, issuance_class
  ) VALUES (
    p_user_id, v_actual_amount, p_type, p_type,
    CASE WHEN v_actual_amount <> v_raw_amount
         THEN COALESCE(p_description, '') || format(' [%sx boost]', v_multiplier)
         ELSE p_description END,
    v_new_balance, p_reference_id,
    jsonb_build_object('reference_id', p_reference_id, 'raw_amount', v_raw_amount,
                       'multiplier', v_multiplier, 'exact_value', v_exact_type),
    v_counterparty, v_issuance_class
  ) RETURNING id INTO v_txn_id;

  IF v_settled > 0 THEN
    -- The settlement is its own journal row (class spend, counterparty the receivable), so the
    -- register retires what the reversed purchase had issued and the player's statement shows
    -- both the credit and what it paid off.
    v_settle_ref := 'debt-settlement:' || v_txn_id::text;
    INSERT INTO public.diamond_transactions (
      user_id, amount, transaction_type, type, description, balance_after, reference_id, metadata,
      counterparty, issuance_class
    ) VALUES (
      p_user_id, -v_settled, 'debt_settlement', 'debt_settlement',
      'Settled ' || v_settled::text || ' diamonds owed after a reversed purchase',
      v_new_balance - v_settled, v_settle_ref,
      jsonb_build_object('reference_id', v_settle_ref, 'credit_transaction_id', v_txn_id,
                         'settled_debt_ids', to_jsonb(v_settled_ids), 'raw_amount', -v_settled,
                         'multiplier', 1.00, 'exact_value', true),
      'receivable:diamond_debts', 'spend'
    );
  END IF;

  -- DIAMOND-RULINGS 1: a debit through this door consumes purchased lots first (FIFO).
  IF v_actual_amount < 0 THEN
    PERFORM public.fn_ca_consume_purchase_lots(p_user_id, -v_actual_amount);
  END IF;

  IF COALESCE(p_wide_amount, 0) > 0 AND p_reference_id IS NULL THEN
    BEGIN
      PERFORM public.fn_ca_diamond_incident('DR4:credit_without_reference', 'warning', p_user_id, p_wide_amount,
        'add_diamonds_to_balance', jsonb_build_object('type', p_type, 'description', p_description));
    EXCEPTION WHEN OTHERS THEN NULL;
    END;
  END IF;

  RETURN jsonb_build_object('success', true, 'old_balance', v_old_balance,
                            'new_balance', v_new_balance - v_settled,
                            'amount', v_actual_amount, 'multiplier', v_multiplier, 'transaction_id', v_txn_id,
                            'debt_settled', v_settled);
END;
$function$;
CREATE OR REPLACE FUNCTION public.fn_lock_daily_mission_user(p_user_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
BEGIN
  IF p_user_id IS NULL THEN
    RAISE EXCEPTION 'A Daily Missions player is required';
  END IF;

  PERFORM pg_advisory_xact_lock(
    hashtextextended('daily-missions-user:' || p_user_id::text, 0)
  );

  PERFORM 1
  FROM public.profiles
  WHERE id = p_user_id
  FOR NO KEY UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Daily Missions profile not found for player %', p_user_id;
  END IF;
END;
$function$;
CREATE OR REPLACE FUNCTION public.claim_daily_challenge_serialized_body(p_user_id uuid, p_challenge_row_id uuid, p_reward_amount numeric DEFAULT NULL::numeric)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_row public.user_daily_challenges%ROWTYPE;
  v_new_diamonds integer;
BEGIN
  IF v_uid IS NULL AND public.fn_caller_is_engine() THEN
    v_uid := p_user_id;
  END IF;
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '28000';
  END IF;
  IF p_user_id IS NULL OR p_user_id <> v_uid THEN
    RAISE EXCEPTION 'Cannot claim a challenge for another user' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_row
  FROM public.user_daily_challenges
  WHERE id = p_challenge_row_id AND user_id = v_uid
  FOR UPDATE;

  IF NOT FOUND THEN RAISE EXCEPTION 'Challenge not found'; END IF;
  IF v_row.claimed THEN
    RETURN jsonb_build_object(
      'claimed', false,
      'alreadyClaimed', true,
      'chips', 0,
      'diamonds', 0,
      'diamondBalance', (SELECT COALESCE(diamonds, 0) FROM public.profiles WHERE id = v_uid)
    );
  END IF;
  IF NOT v_row.completed THEN RAISE EXCEPTION 'Challenge not completed yet'; END IF;
  -- DIAMOND-RULINGS 3: a completed reward is claimable for seven days, for everyone. The stamp
  -- (expired_at) is what the dashboard reads; the clock is what this refuses by, so the rule
  -- holds whether or not the daily stamp has run.
  IF v_row.expired_at IS NOT NULL
     OR (v_row.completed_at IS NOT NULL AND v_row.completed_at < now() - interval '7 days') THEN
    RAISE EXCEPTION 'Challenge reward expired' USING ERRCODE = 'P0430';
  END IF;
  IF v_row.progress < v_row.requirement_snapshot THEN
    RAISE EXCEPTION 'Challenge progress %/% does not meet the assigned requirement',
      v_row.progress, v_row.requirement_snapshot;
  END IF;

  /* The optimistic-concurrency check used to compare against the CHIP snapshot,
     which is now always 0 and therefore no longer identifies anything. It reads
     the diamond snapshot - the reward the player is actually being paid - so a
     card that changed underneath the player still stops the claim. */
  IF p_reward_amount IS NOT NULL
     AND p_reward_amount IS DISTINCT FROM v_row.diamond_reward_snapshot
  THEN
    RAISE EXCEPTION 'Challenge reward changed; refresh and try again';
  END IF;

  UPDATE public.user_daily_challenges
  SET claimed = true, claimed_at = now()
  WHERE id = p_challenge_row_id;

  /* NO CHIP CREDIT. This is where `atomic_credit_wallet_and_log` stood until
     2026-09-05, paying chip_reward_snapshot into club_members.chip_balance. A
     mission reward is diamonds. Removed rather than guarded on a zeroed column,
     so a stale snapshot arriving from anywhere cannot mint a chip. */

  IF v_row.diamond_reward_snapshot > 0 THEN
    UPDATE public.profiles
    SET diamonds = COALESCE(diamonds, 0) + v_row.diamond_reward_snapshot,
        diamond_balance = COALESCE(diamonds, 0) + v_row.diamond_reward_snapshot,
        updated_at = now()
    WHERE id = v_uid
    RETURNING diamonds INTO v_new_diamonds;

    IF v_new_diamonds IS NULL THEN
      RAISE EXCEPTION 'Profile not found for user % - diamond credit failed', v_uid;
    END IF;

    INSERT INTO public.diamond_transactions (
      user_id, amount, transaction_type, type, description,
      balance_after, metadata, reference_id, created_at, counterparty, issuance_class
    ) VALUES (
      v_uid,
      v_row.diamond_reward_snapshot,
      'daily_challenge_claim',
      'daily_challenge_claim',
      'Challenge reward: ' || v_row.challenge_id,
      v_new_diamonds,
      jsonb_build_object(
        'challenge_row_id', p_challenge_row_id,
        'challenge_id', v_row.challenge_id,
        'assigned_diamond_reward', v_row.diamond_reward_snapshot
      ),
      'challenge_claim:' || p_challenge_row_id::text || ':diamonds',
      now(),
      'promo_budget:daily_challenges', 'earned'
    );
  ELSE
    SELECT COALESCE(diamonds, 0) INTO v_new_diamonds
    FROM public.profiles
    WHERE id = v_uid;
  END IF;

  RETURN jsonb_build_object(
    'claimed', true,
    'alreadyClaimed', false,
    'challengeId', v_row.challenge_id,
    'chips', 0,
    'diamonds', v_row.diamond_reward_snapshot,
    'diamondBalance', COALESCE(v_new_diamonds, 0)
  );
END;
$function$;
CREATE OR REPLACE FUNCTION public.claim_daily_challenges_serialized_body(p_user_id uuid, p_challenge_row_ids uuid[], p_request_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_requested_ids uuid[];
  v_owned_ids uuid[] := ARRAY[]::uuid[];
  v_claimed_ids uuid[] := ARRAY[]::uuid[];
  v_already_claimed_ids uuid[] := ARRAY[]::uuid[];
  v_inserted integer := 0;
  v_existing jsonb;
  v_diamonds integer := 0;
  v_diamond_balance integer := 0;
  v_vault_count bigint := 0;
  v_vault_diamonds bigint := 0;
  v_vault_items jsonb := '[]'::jsonb;
  v_total_claimed bigint := 0;
  v_total_diamonds bigint := 0;
  v_result jsonb;
  v_boost jsonb := NULL;
  VAULT_PAGE_SIZE constant integer := 100;
BEGIN
  IF v_uid IS NULL AND public.fn_caller_is_engine() THEN
    v_uid := p_user_id;
  END IF;
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '28000';
  END IF;
  IF p_user_id IS NULL OR p_user_id <> v_uid THEN
    RAISE EXCEPTION 'Cannot claim challenges for another user' USING ERRCODE = '42501';
  END IF;
  IF p_request_id IS NULL THEN
    RAISE EXCEPTION 'A claim request id is required';
  END IF;
  IF p_challenge_row_ids IS NULL OR cardinality(p_challenge_row_ids) = 0 THEN
    RAISE EXCEPTION 'At least one challenge is required';
  END IF;
  IF cardinality(p_challenge_row_ids) > VAULT_PAGE_SIZE THEN
    RAISE EXCEPTION 'At most % challenges can be claimed at once', VAULT_PAGE_SIZE;
  END IF;
  IF array_position(p_challenge_row_ids, NULL) IS NOT NULL THEN
    RAISE EXCEPTION 'Challenge ids cannot be null';
  END IF;

  SELECT array_agg(id ORDER BY id)
    INTO v_requested_ids
    FROM (SELECT DISTINCT unnest(p_challenge_row_ids) AS id) requested;

  INSERT INTO public.daily_challenge_claim_batches (user_id, request_id)
  VALUES (v_uid, p_request_id)
  ON CONFLICT (user_id, request_id) DO NOTHING;
  GET DIAGNOSTICS v_inserted = ROW_COUNT;

  IF v_inserted = 0 THEN
    SELECT result INTO v_existing
      FROM public.daily_challenge_claim_batches
     WHERE user_id = v_uid AND request_id = p_request_id
     FOR UPDATE;
    IF v_existing IS NULL THEN
      RAISE EXCEPTION 'The prior claim request did not finish';
    END IF;
    RETURN v_existing || jsonb_build_object('replayed', true);
  END IF;

  SELECT COALESCE(array_agg(locked.id ORDER BY locked.id), ARRAY[]::uuid[])
    INTO v_owned_ids
    FROM (
      SELECT id
        FROM public.user_daily_challenges
       WHERE user_id = v_uid
         AND id = ANY(v_requested_ids)
       ORDER BY id
       FOR UPDATE
    ) locked;

  IF cardinality(v_owned_ids) <> cardinality(v_requested_ids) THEN
    RAISE EXCEPTION 'One or more challenges do not belong to this player' USING ERRCODE = '42501';
  END IF;
  IF EXISTS (
    SELECT 1
      FROM public.user_daily_challenges
     WHERE id = ANY(v_owned_ids)
       AND (NOT completed OR progress < requirement_snapshot)
  ) THEN
    RAISE EXCEPTION 'One or more challenges are not complete';
  END IF;
  -- DIAMOND-RULINGS 3: seven days to claim, for everyone.
  IF EXISTS (
    SELECT 1
      FROM public.user_daily_challenges
     WHERE id = ANY(v_owned_ids)
       AND NOT claimed
       AND (expired_at IS NOT NULL OR completed_at < now() - interval '7 days')
  ) THEN
    RAISE EXCEPTION 'One or more challenge rewards have expired' USING ERRCODE = 'P0430';
  END IF;

  SELECT COALESCE(array_agg(id ORDER BY id) FILTER (WHERE NOT claimed), ARRAY[]::uuid[]),
         COALESCE(array_agg(id ORDER BY id) FILTER (WHERE claimed), ARRAY[]::uuid[]),
         COALESCE(sum(diamond_reward_snapshot) FILTER (WHERE NOT claimed), 0)
    INTO v_claimed_ids, v_already_claimed_ids, v_diamonds
    FROM public.user_daily_challenges
   WHERE id = ANY(v_owned_ids);

  IF cardinality(v_claimed_ids) > 0 THEN
    UPDATE public.user_daily_challenges
       SET claimed = true,
           claimed_at = now()
     WHERE id = ANY(v_claimed_ids)
       AND user_id = v_uid
       AND claimed = false;

    /* NO CHIP CREDIT. Until 2026-09-05 this summed chip_reward_snapshot across
       the whole batch and paid it through atomic_credit_wallet_and_log. With
       425,819,000 chips sitting completed-and-unclaimed and a page size of 100
       rows per call, this was the single largest unintended mint on the
       platform. A mission reward is diamonds. */

    IF v_diamonds > 0 THEN
      UPDATE public.profiles
         SET diamonds = COALESCE(diamonds, 0) + v_diamonds,
             diamond_balance = COALESCE(diamonds, 0) + v_diamonds,
             updated_at = now()
       WHERE id = v_uid
       RETURNING diamonds INTO v_diamond_balance;

      IF v_diamond_balance IS NULL THEN
        RAISE EXCEPTION 'Profile not found - diamond rewards could not be credited';
      END IF;

      INSERT INTO public.diamond_transactions (
        user_id, amount, transaction_type, type, description,
        balance_after, metadata, reference_id, created_at, counterparty, issuance_class
      ) VALUES (
        v_uid,
        v_diamonds,
        'daily_challenge_claim',
        'daily_challenge_claim',
        'Daily Missions batch reward',
        v_diamond_balance,
        jsonb_build_object(
          'challenge_row_ids', to_jsonb(v_claimed_ids),
          'request_id', p_request_id,
          'assigned_diamond_reward', v_diamonds
        ),
        'challenge_claim_batch:' || p_request_id::text || ':diamonds',
        now(),
        'promo_budget:daily_challenges', 'earned'
      );

      -- DAILY CLUB ARENA BONUS, PHASE 3: a live Mission Boost pays its extra
      -- through the diamond engine, inside the player's daily and monthly caps.
      v_boost := public.fn_ca_daily_bonus_boost_extra(v_uid, v_diamonds,
                   'challenge_claim_batch:' || p_request_id::text);
      IF COALESCE((v_boost->>'awarded')::int, 0) > 0 THEN
        v_diamond_balance := COALESCE((v_boost->>'balance_after')::int, v_diamond_balance);
      END IF;
    END IF;
  END IF;

  IF v_diamond_balance IS NULL OR v_diamond_balance = 0 THEN
    SELECT COALESCE(diamonds, 0)::integer INTO v_diamond_balance
      FROM public.profiles
     WHERE id = v_uid;
  END IF;

  SELECT count(*), COALESCE(sum(diamond_reward_snapshot), 0)
    INTO v_vault_count, v_vault_diamonds
    FROM public.user_daily_challenges
   WHERE user_id = v_uid
     AND completed = true
     AND claimed = false
     AND expired_at IS NULL
     AND completed_at >= now() - interval '7 days';

  SELECT COALESCE(jsonb_agg(
           jsonb_build_object(
             'id', vault.id,
             'challenge_id', vault.challenge_id,
             'assigned_date', vault.assigned_date,
             'progress', vault.progress,
             'completed', vault.completed,
             'claimed', vault.claimed,
             'completed_at', vault.completed_at,
             'name', vault.challenge_name_snapshot,
             'description', vault.challenge_description_snapshot,
             'challenge_type', vault.challenge_type_snapshot,
             'requirement', vault.requirement_snapshot,
             'chip_reward', 0,
             'diamond_reward', vault.diamond_reward_snapshot,
             'tier', vault.tier_snapshot
           )
           ORDER BY vault.completed_at DESC NULLS LAST, vault.id
         ), '[]'::jsonb)
    INTO v_vault_items
    FROM (
      SELECT *
        FROM public.user_daily_challenges
       WHERE user_id = v_uid
         AND completed = true
         AND claimed = false
         AND expired_at IS NULL
         AND completed_at >= now() - interval '7 days'
       ORDER BY completed_at DESC NULLS LAST, created_at DESC, id
       LIMIT VAULT_PAGE_SIZE
    ) vault;

  SELECT count(*), COALESCE(sum(diamond_reward_snapshot), 0)
    INTO v_total_claimed, v_total_diamonds
    FROM public.user_daily_challenges
   WHERE user_id = v_uid
     AND claimed = true;

  v_result := jsonb_build_object(
    'success', true,
    'replayed', false,
    'claimedIds', to_jsonb(v_claimed_ids),
    'alreadyClaimedIds', to_jsonb(v_already_claimed_ids),
    'chips', 0,
    'diamonds', v_diamonds,
    'diamondBalance', COALESCE(v_diamond_balance, 0),
    'boost', v_boost,
    'stats', jsonb_build_object(
      'totalClaimed', v_total_claimed,
      'totalChipsEarned', 0,
      'totalDiamondsEarned', v_total_diamonds
    ),
    'vault', jsonb_build_object(
      'count', v_vault_count,
      'chips', 0,
      'diamonds', v_vault_diamonds,
      'items', v_vault_items,
      'pageSize', VAULT_PAGE_SIZE,
      'hasMore', v_vault_count > VAULT_PAGE_SIZE
    )
  );

  UPDATE public.daily_challenge_claim_batches
     SET result = v_result
   WHERE user_id = v_uid AND request_id = p_request_id;

  RETURN v_result;
END;
$function$;
CREATE OR REPLACE FUNCTION public.claim_daily_challenges(p_user_id uuid, p_challenge_row_ids uuid[], p_request_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_requested_ids uuid[];
  v_bound_ids uuid[];
  v_receipt_found boolean;
  v_stored_result jsonb;
  v_result jsonb;
  v_challenge_diamonds numeric := 0;
  v_milestone_diamonds numeric := 0;
  v_diamonds_credited numeric := 0;
  v_milestones_before numeric := 0;
  v_milestones_after numeric := 0;
  v_total_challenge_diamonds numeric := 0;
  v_total_diamonds_earned numeric := 0;
  v_opening_diamond_balance numeric;
  v_diamond_balance numeric;
BEGIN
  IF v_uid IS NULL AND public.fn_caller_is_engine() THEN
    v_uid := p_user_id;
  END IF;
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '28000';
  END IF;
  IF p_user_id IS NULL OR p_user_id <> v_uid THEN
    RAISE EXCEPTION 'Cannot claim challenges for another user' USING ERRCODE = '42501';
  END IF;
  IF smarter_private.daily_v1_uses_program(v_uid,(now() AT TIME ZONE 'America/Chicago')::date)
   AND EXISTS (SELECT 1 FROM public.user_daily_challenges dc CROSS JOIN smarter_private.daily_v1_rollout r
      WHERE dc.user_id=v_uid AND dc.id=ANY(p_challenge_row_ids) AND dc.tier_snapshot='daily'
      AND dc.assigned_date>=r.starts_on::text
      AND (dc.completed_at IS NULL OR dc.completed_at >= (r.starts_on::timestamp AT TIME ZONE 'America/Chicago'))) THEN
    RAISE EXCEPTION 'Use The Daily Mission Board For This Date' USING ERRCODE='P0405';
  END IF;
  IF p_request_id IS NULL THEN
    RAISE EXCEPTION 'A claim request id is required';
  END IF;
  IF p_challenge_row_ids IS NULL OR cardinality(p_challenge_row_ids) = 0 THEN
    RAISE EXCEPTION 'At least one challenge is required';
  END IF;
  IF cardinality(p_challenge_row_ids) > 100 THEN
    RAISE EXCEPTION 'At most 100 challenges can be claimed at once';
  END IF;
  IF array_position(p_challenge_row_ids, NULL) IS NOT NULL THEN
    RAISE EXCEPTION 'Challenge ids cannot be null';
  END IF;

  SELECT array_agg(id ORDER BY id)
  INTO v_requested_ids
  FROM (SELECT DISTINCT unnest(p_challenge_row_ids) AS id) requested;

  PERFORM public.fn_lock_daily_mission_user(v_uid);

  SELECT challenge_row_ids, result
  INTO v_bound_ids, v_stored_result
  FROM public.daily_challenge_claim_batches
  WHERE user_id = v_uid
    AND request_id = p_request_id
  FOR UPDATE;
  v_receipt_found := FOUND;

  IF v_receipt_found AND v_bound_ids IS DISTINCT FROM v_requested_ids THEN
    RAISE EXCEPTION 'Claim request id is already bound to another challenge set';
  END IF;

  IF v_receipt_found THEN
    IF v_stored_result IS NULL THEN
      RAISE EXCEPTION 'The prior claim request did not finish';
    END IF;

    IF (v_stored_result ->> 'settlementVersion') = '2'
       AND NOT (v_stored_result ?& ARRAY[
         'challengeDiamonds',
         'milestoneDiamonds',
         'diamondsCredited',
         'diamondBalance',
         'settlementDiamondBalance',
         'settlementVersion'
       ])
    THEN
      RAISE EXCEPTION 'The prior claim request has an incomplete v2 settlement receipt';
    END IF;

    SELECT COALESCE(diamonds, 0)
    INTO v_diamond_balance
    FROM public.profiles
    WHERE id = v_uid;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Profile not found - replay balance could not be reconciled';
    END IF;

    RETURN v_stored_result || jsonb_build_object(
      'replayed', true,
      'settlementDiamondBalance', COALESCE(
        (v_stored_result ->> 'settlementDiamondBalance')::numeric,
        (v_stored_result ->> 'diamondBalance')::numeric
      ),
      'diamondBalance', v_diamond_balance
    );
  END IF;

  SELECT COALESCE(diamonds, 0)
  INTO v_opening_diamond_balance
  FROM public.profiles
  WHERE id = v_uid
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Profile not found - opening claim balance could not be locked';
  END IF;

  SELECT COALESCE(sum(amount), 0)
  INTO v_milestones_before
  FROM public.diamond_transactions
  WHERE user_id = v_uid
    AND transaction_type = 'daily_mission_milestone';

  v_result := public.claim_daily_challenges_serialized_body(
    p_user_id,
    p_challenge_row_ids,
    p_request_id
  );

  SELECT COALESCE(diamonds, 0)
  INTO v_diamond_balance
  FROM public.profiles
  WHERE id = v_uid;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Profile not found - claim receipt could not be finalized';
  END IF;

  v_challenge_diamonds := COALESCE((v_result ->> 'diamonds')::numeric, 0);
  SELECT COALESCE(sum(amount), 0)
  INTO v_milestones_after
  FROM public.diamond_transactions
  WHERE user_id = v_uid
    AND transaction_type = 'daily_mission_milestone';
  v_milestone_diamonds := v_milestones_after - v_milestones_before;
  v_diamonds_credited := v_challenge_diamonds + v_milestone_diamonds;

  SELECT COALESCE(sum(diamond_reward_snapshot), 0)
  INTO v_total_challenge_diamonds
  FROM public.user_daily_challenges
  WHERE user_id = v_uid
    AND claimed = true;
  v_total_diamonds_earned := v_total_challenge_diamonds + v_milestones_after;

  IF v_challenge_diamonds < 0
     OR v_milestone_diamonds < 0
     OR v_diamonds_credited <> v_challenge_diamonds + v_milestone_diamonds
     OR v_diamond_balance - v_opening_diamond_balance <> v_diamonds_credited
  THEN
    RAISE EXCEPTION 'Claim Diamond settlement does not reconcile with the wallet';
  END IF;

  v_result := jsonb_set(
    v_result,
    '{stats,totalDiamondsEarned}',
    to_jsonb(v_total_diamonds_earned),
    true
  ) || jsonb_build_object(
    'challengeDiamonds', v_challenge_diamonds,
    'milestoneDiamonds', v_milestone_diamonds,
    'diamondsCredited', v_diamonds_credited,
    'diamondBalance', v_diamond_balance,
    'settlementDiamondBalance', v_diamond_balance,
    'settlementVersion', 2
  );

  UPDATE public.daily_challenge_claim_batches
  SET challenge_row_ids = COALESCE(challenge_row_ids, v_requested_ids),
      result = v_result
  WHERE user_id = v_uid
    AND request_id = p_request_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Claim request receipt was not persisted';
  END IF;

  SELECT challenge_row_ids, result
  INTO v_bound_ids, v_stored_result
  FROM public.daily_challenge_claim_batches
  WHERE user_id = v_uid
    AND request_id = p_request_id;

  IF NOT FOUND
     OR v_bound_ids IS DISTINCT FROM v_requested_ids
     OR v_stored_result IS DISTINCT FROM v_result
  THEN
    RAISE EXCEPTION 'Claim request receipt did not preserve its exact settlement';
  END IF;

  RETURN v_result;
END;
$function$;
CREATE OR REPLACE FUNCTION public.get_daily_challenge_dashboard_serialized_body(p_daily_key text, p_daily_ids text[], p_weekly_key text, p_weekly_ids text[], p_monthly_key text, p_monthly_ids text[])
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_missions jsonb := '[]'::jsonb;
  v_streak_receipt jsonb;
  v_streak integer := 0;
  v_total_completed bigint := 0;
  v_total_claimed bigint := 0;
  v_total_diamonds bigint := 0;
  v_vault_count bigint := 0;
  v_vault_diamonds bigint := 0;
  v_vault_items jsonb := '[]'::jsonb;
  v_diamond_balance integer := 0;
  v_previous_milestone integer := 0;
  v_next_milestone integer;
  v_milestone_reward numeric;
  v_max_milestone integer;
  v_milestone_progress numeric := 0;
  VAULT_PAGE_SIZE constant integer := 100;
  POST_CENTURY_INTERVAL constant integer := 30;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '28000';
  END IF;

  SELECT COALESCE(jsonb_agg(to_jsonb(m)), '[]'::jsonb)
    INTO v_missions
    FROM public.get_or_assign_challenges(
      p_daily_key, p_daily_ids, p_weekly_key, p_weekly_ids, p_monthly_key, p_monthly_ids
    ) m;

  v_streak_receipt := public.get_challenge_streak(v_uid);
  v_streak := COALESCE((v_streak_receipt->>'streak')::integer, 0);

  SELECT count(*) FILTER (WHERE completed),
         count(*) FILTER (WHERE claimed),
         COALESCE(sum(diamond_reward_snapshot) FILTER (WHERE claimed), 0)
    INTO v_total_completed, v_total_claimed, v_total_diamonds
    FROM public.user_daily_challenges
   WHERE user_id = v_uid;

  SELECT count(*), COALESCE(sum(diamond_reward_snapshot), 0)
    INTO v_vault_count, v_vault_diamonds
    FROM public.user_daily_challenges
   WHERE user_id = v_uid AND completed = true AND claimed = false
     AND expired_at IS NULL AND completed_at >= now() - interval '7 days';

  SELECT COALESCE(jsonb_agg(
           jsonb_build_object(
             'id', vault.id,
             'challenge_id', vault.challenge_id,
             'assigned_date', vault.assigned_date,
             'progress', vault.progress,
             'completed', vault.completed,
             'claimed', vault.claimed,
             'completed_at', vault.completed_at,
             'name', vault.challenge_name_snapshot,
             'description', vault.challenge_description_snapshot,
             'challenge_type', vault.challenge_type_snapshot,
             'requirement', vault.requirement_snapshot,
             'chip_reward', 0,
             'diamond_reward', vault.diamond_reward_snapshot,
             'tier', vault.tier_snapshot
           )
           ORDER BY vault.completed_at DESC NULLS LAST, vault.id
         ), '[]'::jsonb)
    INTO v_vault_items
    FROM (
      SELECT *
      FROM public.user_daily_challenges
      WHERE user_id = v_uid AND completed = true AND claimed = false
        AND expired_at IS NULL AND completed_at >= now() - interval '7 days'
      ORDER BY completed_at DESC NULLS LAST, created_at DESC, id
      LIMIT VAULT_PAGE_SIZE
    ) vault;

  SELECT COALESCE(diamonds, 0) INTO v_diamond_balance FROM public.profiles WHERE id = v_uid;
  v_diamond_balance := COALESCE(v_diamond_balance, 0);

  SELECT max(days) INTO v_max_milestone FROM public.daily_challenge_milestones;

  IF v_streak >= v_max_milestone THEN
    v_previous_milestone := v_max_milestone
      + ((v_streak - v_max_milestone) / POST_CENTURY_INTERVAL) * POST_CENTURY_INTERVAL;
    v_next_milestone := v_previous_milestone + POST_CENTURY_INTERVAL;
    SELECT reward_diamonds INTO v_milestone_reward
    FROM public.daily_challenge_milestones
    WHERE days = v_max_milestone;
  ELSE
    SELECT COALESCE(max(days), 0)
      INTO v_previous_milestone
      FROM public.daily_challenge_milestones
     WHERE days <= v_streak;

    SELECT days, reward_diamonds
      INTO v_next_milestone, v_milestone_reward
      FROM public.daily_challenge_milestones
     WHERE days > v_streak
     ORDER BY days
     LIMIT 1;
  END IF;

  IF v_next_milestone > v_previous_milestone THEN
    v_milestone_progress := round(
      ((v_streak - v_previous_milestone)::numeric
        / (v_next_milestone - v_previous_milestone)::numeric) * 100,
      2
    );
  END IF;

  RETURN jsonb_build_object(
    'missions', v_missions,
    'stats', jsonb_build_object(
      'totalCompleted', v_total_completed,
      'totalClaimed', v_total_claimed,
      'currentStreak', v_streak,
      'totalChipsEarned', 0,
      'totalDiamondsEarned', v_total_diamonds,
      'milestoneStart', v_previous_milestone,
      'nextMilestone', v_next_milestone,
      -- Diamonds since 2026-09-05. The key keeps its name so the client
      -- contract is unchanged; `milestoneRewardCurrency` says so out loud.
      'milestoneReward', v_milestone_reward,
      'milestoneRewardCurrency', 'diamonds',
      'milestoneProgressPercent', v_milestone_progress,
      'daysToMilestone', GREATEST(v_next_milestone - v_streak, 0)
    ),
    'streak', v_streak_receipt,
    'diamondBalance', v_diamond_balance,
    'vault', jsonb_build_object(
      'count', v_vault_count,
      'chips', 0,
      'diamonds', v_vault_diamonds,
      'items', v_vault_items,
      'pageSize', VAULT_PAGE_SIZE,
      'hasMore', v_vault_count > VAULT_PAGE_SIZE
    ),
    'syncedAt', to_char(clock_timestamp() AT TIME ZONE 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
  );
END;
$function$;
CREATE OR REPLACE FUNCTION public.award_trivia_run(p_session_id uuid, p_score integer, p_correct integer, p_total integer, p_diamonds integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
    v_session public.trivia_sessions%ROWTYPE;
    v_score integer := GREATEST(0, COALESCE(p_score, 0));
    v_correct integer := GREATEST(0, COALESCE(p_correct, 0));
    v_total integer := GREATEST(0, COALESCE(p_total, 0));
    v_award integer := GREATEST(0, COALESCE(p_diamonds, 0));
    v_result jsonb;
    v_now timestamptz;
BEGIN
    IF (SELECT auth.role()) IS DISTINCT FROM 'service_role' THEN
        RAISE EXCEPTION 'service_role required';
    END IF;
    IF p_session_id IS NULL THEN
        RETURN jsonb_build_object('success', false, 'error', 'missing_session_id');
    END IF;
    IF v_correct > v_total THEN
        RETURN jsonb_build_object('success', false, 'error', 'correct_exceeds_total');
    END IF;

    -- One sampled wall-clock instant is used by both assignment and predicate;
    -- separate VOLATILE calls could straddle the exact deadline.
    v_now := clock_timestamp();
    -- A solo engine-3 run (ledger row 182) settles on the answers recorded
    -- before its deadline whenever it is settled: on time, late, or by the
    -- hourly deadline settlement. It is recorded as submitted at the deadline.
    UPDATE public.trivia_sessions
       SET status = 'submitted', submitted_at = LEAST(v_now, expires_at), score = v_score,
           correct_count = v_correct, diamonds_awarded = v_award
     WHERE id = p_session_id
       AND status = 'open'
       AND expires_at IS NOT NULL
       AND (expires_at >= v_now
            OR (engine_version IS NOT NULL AND mode NOT IN ('pvp', 'tournaments')))
     RETURNING * INTO v_session;

    IF NOT FOUND THEN
        SELECT * INTO v_session
          FROM public.trivia_sessions
         WHERE id = p_session_id
         FOR UPDATE;
        IF NOT FOUND THEN
            RETURN jsonb_build_object('success', false, 'error', 'session_not_found');
        END IF;
        v_now := clock_timestamp();
        IF v_session.status = 'open'
           AND (v_session.expires_at IS NULL OR v_session.expires_at < v_now) THEN
            UPDATE public.trivia_sessions
               SET status = 'expired'
             WHERE id = p_session_id
               AND status = 'open'
               AND (expires_at IS NULL OR expires_at < v_now);
            RETURN jsonb_build_object(
                'success', false,
                'error', 'session_expired',
                'expires_at', v_session.expires_at,
                'deadline_missing', v_session.expires_at IS NULL
            );
        END IF;
        RETURN jsonb_build_object('success', false, 'error',
            CASE WHEN v_session.status = 'submitted' THEN 'already_submitted' ELSE 'session_closed' END);
    END IF;

    IF v_award > 0 THEN
        -- Phase 2: switch-aware reward credit (identical platform call while solo_journal is off)
        SELECT public.trivia_solo_credit(
            v_session.user_id, v_award, 'trivia_run',
            'Trivia run reward (' || COALESCE(v_session.mode, 'unknown') || ')',
            'trivia_session_' || p_session_id::text, 'trivia_session', p_session_id::text, v_session.mode
        ) INTO v_result;
        IF COALESCE((v_result ->> 'success')::boolean, false) IS NOT TRUE
           AND COALESCE((v_result ->> 'duplicate')::boolean, false) IS NOT TRUE THEN
            RAISE EXCEPTION 'trivia payout rejected: %', COALESCE(v_result ->> 'error', 'unknown');
        END IF;
    END IF;
    RETURN jsonb_build_object(
        'success', true, 'session_id', p_session_id, 'score', v_score,
        'correct_count', v_correct, 'diamonds_awarded', v_award,
        'deduped', COALESCE((v_result ->> 'duplicate')::boolean, false),
        'new_balance', v_result -> 'new_balance'
    );
END;
$function$;
CREATE OR REPLACE FUNCTION public.award_trivia_run_before_phase9_v4(p_session_id uuid, p_score integer, p_correct integer, p_total integer, p_answered integer, p_diamonds integer, p_completion_total integer, p_completion_answered integer, p_request_id uuid, p_settlement_snapshot jsonb DEFAULT NULL::jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'extensions', 'pg_temp'
AS $function$
DECLARE
    v_session public.trivia_sessions%ROWTYPE;
    v_award jsonb;
    v_bonus jsonb;
    v_result jsonb;
    v_score_id uuid;
    v_existing public.trivia_scores%ROWTYPE;
    v_streak public.trivia_streaks%ROWTYPE;
    v_streak_apply jsonb;
    v_was_open boolean;
    v_play_date date;
    v_total_for_stats integer;
    v_mode_cap integer;
    v_earned_today integer;
    v_clamped integer;
    v_bonus_amount integer := 0;
    v_snapshot_correct integer;
    v_snapshot_voided integer;
    v_api_snapshot jsonb;
    v_authority jsonb;
    v_grade jsonb;
BEGIN
    IF p_request_id IS NULL THEN RETURN jsonb_build_object('success', false, 'error', 'request_id_required'); END IF;
    SELECT * INTO v_session FROM public.trivia_sessions WHERE id = p_session_id FOR UPDATE;
    IF NOT FOUND THEN RETURN jsonb_build_object('success', false, 'error', 'session_not_found'); END IF;
    IF v_session.user_id IS NULL THEN RETURN jsonb_build_object('success', false, 'error', 'session_owner_missing'); END IF;
    v_was_open := v_session.status = 'open';
    IF v_session.created_at IS NULL THEN
        RETURN jsonb_build_object('success', false, 'error', 'session_created_at_missing');
    END IF;
    v_play_date := (v_session.created_at AT TIME ZONE 'America/Chicago')::date;
    IF v_session.status = 'submitted' THEN
        IF v_session.settlement_result IS NOT NULL THEN
            RETURN v_session.settlement_result || jsonb_build_object('replayed', true);
        END IF;
        SELECT id INTO v_score_id FROM public.trivia_scores WHERE session_id = p_session_id LIMIT 1;
        RETURN jsonb_build_object('success', true, 'replayed', true, 'session_id', p_session_id,
            'score', v_session.score, 'correct_count', v_session.correct_count,
            'diamonds_awarded', coalesce(v_session.diamonds_awarded, 0), 'score_id', v_score_id);
    END IF;
    IF coalesce(p_score, 0) < 0 OR coalesce(p_correct, 0) < 0 OR coalesce(p_total, 0) < 0
       OR coalesce(p_answered, 0) < 0 OR coalesce(p_diamonds, 0) < 0
       OR coalesce(p_completion_total, 0) < 0 OR coalesce(p_completion_answered, 0) < 0
       OR coalesce(p_correct, 0) > coalesce(p_total, 0)
       OR coalesce(p_total, 0) > coalesce(p_completion_total, 0)
       OR coalesce(p_completion_answered, 0) > coalesce(p_completion_total, 0) THEN
        RETURN jsonb_build_object('success', false, 'error', 'invalid_settlement_facts');
    END IF;

    -- Legacy grading still happens in the trusted API, but the review basis is
    -- independently rebuilt from locked database evidence in this payout
    -- transaction. The API values below are only an equality assertion.
    IF v_session.engine_version IS NULL THEN
        IF p_settlement_snapshot IS NULL
           OR jsonb_typeof(p_settlement_snapshot) IS DISTINCT FROM 'object' THEN
            RETURN jsonb_build_object('success', false, 'error', 'settlement_snapshot_invalid');
        END IF;
        IF jsonb_typeof(p_settlement_snapshot -> 'perQuestion') IS DISTINCT FROM 'array' THEN
            RETURN jsonb_build_object('success', false, 'error', 'settlement_snapshot_invalid');
        END IF;
        IF jsonb_array_length(p_settlement_snapshot -> 'perQuestion')
                <> coalesce(cardinality(v_session.question_ids), 0)
           OR coalesce(p_completion_total, -1) <> coalesce(cardinality(v_session.question_ids), 0)
           OR (p_settlement_snapshot ? 'deadlinePassed'
               AND p_settlement_snapshot -> 'deadlinePassed' NOT IN ('true'::jsonb, 'false'::jsonb)) THEN
            RETURN jsonb_build_object('success', false, 'error', 'settlement_snapshot_invalid');
        END IF;
        IF EXISTS (
            SELECT 1
              FROM jsonb_array_elements(p_settlement_snapshot -> 'perQuestion')
                   WITH ORDINALITY item(value, ordinality)
             WHERE jsonb_typeof(item.value) IS DISTINCT FROM 'object'
                OR item.value ->> 'questionId'
                    IS DISTINCT FROM v_session.question_ids[item.ordinality::integer]::text
                OR jsonb_typeof(item.value -> 'wasCorrect') IS DISTINCT FROM 'boolean'
                OR jsonb_typeof(item.value -> 'correctDisplayIndex') IS DISTINCT FROM 'number'
                OR coalesce(item.value ->> 'correctDisplayIndex', '') !~ '^-?[0-9]+$'
                OR coalesce(item.value ->> 'outcome', '') NOT IN ('correct','wrong','voided')
                OR jsonb_typeof(item.value -> 'voided') IS DISTINCT FROM 'boolean'
                OR CASE WHEN item.value -> 'voided' = 'true'::jsonb THEN
                         item.value -> 'wasCorrect' <> 'false'::jsonb
                         OR item.value ->> 'correctDisplayIndex' <> '-1'
                         OR item.value ->> 'outcome' <> 'voided'
                        ELSE
                         item.value ->> 'outcome' <> CASE
                             WHEN item.value -> 'wasCorrect' = 'true'::jsonb THEN 'correct' ELSE 'wrong' END
                     END) THEN
            RETURN jsonb_build_object('success', false, 'error', 'settlement_snapshot_invalid');
        END IF;
        SELECT count(*) FILTER (WHERE item.value -> 'wasCorrect' = 'true'::jsonb),
               count(*) FILTER (WHERE item.value -> 'voided' = 'true'::jsonb)
          INTO v_snapshot_correct, v_snapshot_voided
          FROM jsonb_array_elements(p_settlement_snapshot -> 'perQuestion') item(value);
        IF v_snapshot_correct <> coalesce(p_correct, 0)
           OR v_snapshot_voided <> coalesce(p_completion_total, 0) - coalesce(p_total, 0) THEN
            RETURN jsonb_build_object('success', false, 'error', 'settlement_snapshot_invalid');
        END IF;
        v_grade := public.trivia_p8_legacy_grade_locked_v1(p_session_id);
        IF coalesce((v_grade ->> 'success')::boolean, false) IS NOT TRUE THEN RETURN v_grade; END IF;
        IF coalesce(p_score, -1) <> (v_grade ->> 'score')::integer
           OR coalesce(p_correct, -1) <> (v_grade ->> 'correct')::integer
           OR coalesce(p_total, -1) <> (v_grade ->> 'graded_total')::integer
           OR coalesce(p_answered, -1) <> (v_grade ->> 'answered')::integer
           OR coalesce(p_completion_total, -1) <> (v_grade ->> 'total')::integer
           OR coalesce(p_completion_answered, -1) <> (v_grade ->> 'completion_answered')::integer
           OR p_settlement_snapshot -> 'perQuestion' IS DISTINCT FROM v_grade -> 'per_question' THEN
            RETURN jsonb_build_object('success', false, 'error', 'grade_changed');
        END IF;
    ELSIF p_settlement_snapshot IS NOT NULL THEN
        RETURN jsonb_build_object('success', false, 'error', 'settlement_snapshot_not_applicable');
    ELSE
        v_authority := public.trivia_p8_lock_and_void_session_questions_v1(p_session_id);
        IF coalesce((v_authority ->> 'success')::boolean, false) IS NOT TRUE THEN RETURN v_authority; END IF;
        v_grade := public.trivia_p3_grade(p_session_id);
        IF coalesce((v_grade ->> 'success')::boolean, false) IS NOT TRUE THEN RETURN v_grade; END IF;
        SELECT count(*) FILTER (WHERE a.outcome IS NOT NULL OR a.server_voided_at IS NOT NULL)
          INTO v_snapshot_correct
          FROM public.trivia_session_answers a WHERE a.session_id = p_session_id;
        IF coalesce(p_score, -1) <> (v_grade ->> 'score')::integer
           OR coalesce(p_correct, -1) <> (v_grade ->> 'correct')::integer
           OR coalesce(p_total, -1) <> (v_grade ->> 'graded_total')::integer
           OR coalesce(p_answered, -1) <> (v_grade ->> 'answered')::integer
           OR coalesce(p_completion_total, -1) <> (v_grade ->> 'total')::integer
           OR coalesce(p_completion_answered, -1) <> coalesce(v_snapshot_correct, 0) THEN
            RETURN jsonb_build_object('success', false, 'error', 'grade_changed');
        END IF;
    END IF;
    IF v_session.status <> 'open' THEN RETURN jsonb_build_object('success', false, 'error', 'session_closed'); END IF;

    IF v_session.mode IN ('arcade','mtt','cash','icm','gto','mixed','endless','survival','time-attack')
       AND v_session.entry_state NOT IN ('charged','vip','continuation','ticket') THEN
        RETURN jsonb_build_object('success', false, 'error', 'entry_not_verified');
    END IF;
    v_total_for_stats := CASE WHEN v_session.mode IN ('endless','time-attack')
        THEN greatest(coalesce(p_answered, 0), coalesce(p_correct, 0))
        ELSE greatest(coalesce(p_total, 0), coalesce(p_correct, 0)) END;

    PERFORM pg_advisory_xact_lock(hashtextextended(
        v_session.user_id::text || ':' || v_session.mode || ':' || v_play_date::text, 0));
    v_mode_cap := CASE v_session.mode
        WHEN 'daily' THEN 10 WHEN 'history' THEN 10 WHEN 'rules' THEN 10 WHEN 'pro' THEN 10
        WHEN 'arcade' THEN 40 WHEN 'survival' THEN 80 WHEN 'mtt' THEN 40
        WHEN 'cash' THEN 40 WHEN 'icm' THEN 40 WHEN 'gto' THEN 60
        WHEN 'mixed' THEN 40 WHEN 'endless' THEN 40 WHEN 'time-attack' THEN 40 ELSE 0 END;
    SELECT coalesce(sum(diamonds_awarded), 0)::integer INTO v_earned_today
      FROM public.trivia_sessions
     WHERE user_id = v_session.user_id AND mode = v_session.mode
       AND status = 'submitted'
       AND (created_at AT TIME ZONE 'America/Chicago')::date = v_play_date;
    v_clamped := least(greatest(coalesce(p_diamonds, 0), 0), greatest(v_mode_cap - v_earned_today, 0));

    SELECT public.award_trivia_run(p_session_id, p_score, p_correct, p_total, v_clamped) INTO v_award;
    IF coalesce((v_award ->> 'success')::boolean, false) IS NOT TRUE THEN RETURN v_award; END IF;

    IF v_session.mode = 'daily' THEN
        SELECT * INTO v_existing FROM public.trivia_scores
         WHERE user_id = v_session.user_id AND mode = 'daily' AND play_date = v_play_date
         ORDER BY created_at LIMIT 1 FOR UPDATE;
        IF FOUND THEN
            IF v_existing.server_verified IS NOT TRUE OR coalesce(p_score, 0) > coalesce(v_existing.score, 0) THEN
                UPDATE public.trivia_scores
                   SET score = greatest(coalesce(p_score, 0), 0),
                       correct_count = greatest(coalesce(p_correct, 0), 0),
                       total_questions = v_total_for_stats, diamonds_earned = v_clamped,
                       session_id = p_session_id, server_verified = true
                 WHERE id = v_existing.id RETURNING id INTO v_score_id;
            ELSE
                v_score_id := v_existing.id;
            END IF;
        ELSE
            INSERT INTO public.trivia_scores(user_id, username, mode, score, correct_count, total_questions,
                diamonds_earned, play_date, session_id, server_verified)
            SELECT v_session.user_id, p.username, 'daily', greatest(coalesce(p_score, 0), 0),
                greatest(coalesce(p_correct, 0), 0), v_total_for_stats, v_clamped, v_play_date,
                p_session_id, true
              FROM public.profiles p WHERE p.id = v_session.user_id RETURNING id INTO v_score_id;
        END IF;
    ELSE
        INSERT INTO public.trivia_scores(user_id, username, mode, score, correct_count, total_questions,
            diamonds_earned, play_date, session_id, server_verified)
        SELECT v_session.user_id, p.username, v_session.mode, greatest(coalesce(p_score, 0), 0),
            greatest(coalesce(p_correct, 0), 0), v_total_for_stats, v_clamped, v_play_date,
            p_session_id, true
          FROM public.profiles p WHERE p.id = v_session.user_id RETURNING id INTO v_score_id;
    END IF;
    IF v_score_id IS NULL THEN RAISE EXCEPTION 'profile_not_found_for_trivia_score'; END IF;

    IF v_session.mode = 'daily' THEN
        -- Delegate daily streak progression & automatic freeze consumption to the
        -- authoritative single-writer RPC so trivia_streak_freeze_consumptions is
        -- always recorded atomically in this settlement transaction.
        v_streak_apply := public.trivia_streak_apply_daily_v1(v_session.user_id, v_play_date);
        IF coalesce((v_streak_apply ->> 'success')::boolean, false) IS NOT TRUE THEN
            RAISE EXCEPTION 'daily streak apply failed: %', coalesce(v_streak_apply ->> 'error', 'unknown');
        END IF;
        UPDATE public.trivia_streaks
           SET total_games_played = coalesce(total_games_played, 0)
                   + CASE WHEN coalesce(v_streak_apply ->> 'action', '') = 'initialized' THEN 0 ELSE 1 END,
               total_correct = coalesce(total_correct, 0) + greatest(coalesce(p_correct, 0), 0),
               updated_at = now()
         WHERE user_id = v_session.user_id;
    ELSE
        SELECT * INTO v_streak FROM public.trivia_streaks WHERE user_id = v_session.user_id FOR UPDATE;
        IF NOT FOUND THEN
            INSERT INTO public.trivia_streaks(user_id, current_streak, best_streak, last_play_date,
                total_games_played, total_correct, updated_at)
            VALUES (v_session.user_id, 0, 0, NULL, 1, greatest(coalesce(p_correct, 0), 0), now());
        ELSE
            UPDATE public.trivia_streaks
               SET total_games_played = coalesce(total_games_played, 0) + 1,
                   total_correct = coalesce(total_correct, 0) + greatest(coalesce(p_correct, 0), 0),
                   updated_at = now()
             WHERE user_id = v_session.user_id;
        END IF;
    END IF;

    IF v_was_open AND v_session.mode = 'daily'
       AND coalesce(p_completion_total, 0) >= 10
       AND coalesce(p_completion_answered, 0) >= p_completion_total THEN
        SELECT public.trivia_solo_credit(v_session.user_id, 10, 'trivia_daily_bonus',
            'Daily trivia completion bonus',
            'trivia_daily_bonus_' || v_session.user_id::text || '_' || v_play_date::text,
            'trivia_daily_bonus',
            'trivia_daily_bonus_' || v_session.user_id::text || '_' || v_play_date::text,
            'daily') INTO v_bonus;
        IF coalesce((v_bonus ->> 'success')::boolean, false) IS TRUE THEN
            v_bonus_amount := 10;
        ELSIF coalesce((v_bonus ->> 'duplicate')::boolean, false) IS NOT TRUE THEN
            RAISE EXCEPTION 'daily bonus rejected: %', coalesce(v_bonus ->> 'error', 'unknown');
        END IF;
    END IF;

    v_result := v_award || jsonb_build_object(
        'score_id', v_score_id,
        'daily_bonus_awarded', v_bonus_amount,
        'new_balance', coalesce(v_bonus -> 'new_balance', v_award -> 'new_balance'),
        'replayed', false);
    IF v_session.engine_version IS NULL THEN
        v_api_snapshot := jsonb_build_object(
            'success', true,
            'sessionId', p_session_id,
            'mode', v_session.mode,
            'correct', greatest(coalesce(p_correct, 0), 0),
            'total', greatest(coalesce(p_total, 0), 0),
            'servedTotal', greatest(coalesce(p_completion_total, 0), 0),
            'voided', greatest(coalesce(p_completion_total, 0) - coalesce(p_total, 0), 0),
            'score', greatest(coalesce(p_score, 0), 0),
            'scoreId', v_score_id,
            'diamondsAwarded', v_clamped,
            'dailyBonusAwarded', v_bonus_amount,
            'newBalance', coalesce(v_bonus -> 'new_balance', v_award -> 'new_balance'),
            'replayed', false,
            'deadlinePassed', coalesce(p_settlement_snapshot -> 'deadlinePassed', 'false'::jsonb),
            'perQuestion', p_settlement_snapshot -> 'perQuestion');
        v_result := v_result || jsonb_build_object('api_response_v1', v_api_snapshot);
    END IF;
    UPDATE public.trivia_sessions
       SET settlement_result = v_result, settlement_request_id = p_request_id
     WHERE id = p_session_id AND status = 'submitted' AND settlement_request_id IS NULL;
    IF NOT FOUND THEN RAISE EXCEPTION 'successful trivia settlement did not seal request identity'; END IF;
    RETURN v_result;
END
$function$;
CREATE OR REPLACE FUNCTION public.fn_trivia_prize_wheel_spin(p_score_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
    v_user uuid:=(SELECT auth.uid());
    v_score record;
    v_existing public.trivia_prize_wheel_spins%ROWTYPE;
    v_roll int; v_prize_id text; v_type text; v_base int;
    v_streak int:=0; v_mult numeric(4,2):=1; v_amount int;
    v_credit jsonb; v_item_qty int;
BEGIN
    IF (SELECT auth.role())='service_role' THEN
        SELECT user_id INTO v_user FROM public.trivia_scores WHERE id=p_score_id;
    END IF;
    IF v_user IS NULL THEN RETURN jsonb_build_object('success',false,'error','not_authenticated'); END IF;
    SELECT s.id,s.user_id,s.correct_count,s.total_questions,s.created_at,s.session_id,s.server_verified
      INTO v_score FROM public.trivia_scores s WHERE s.id=p_score_id FOR UPDATE;
    IF NOT FOUND THEN RETURN jsonb_build_object('success',false,'error','score_not_found'); END IF;
    IF v_score.user_id IS DISTINCT FROM v_user THEN RETURN jsonb_build_object('success',false,'error','not_your_score'); END IF;
    IF v_score.server_verified IS NOT TRUE OR v_score.session_id IS NULL OR NOT EXISTS(
        SELECT 1 FROM public.trivia_sessions ts WHERE ts.id=v_score.session_id
         AND ts.user_id=v_user AND ts.status='submitted' AND ts.correct_count=v_score.correct_count
    ) THEN RETURN jsonb_build_object('success',false,'error','score_not_server_verified'); END IF;
    IF COALESCE(v_score.total_questions,0)<5 OR v_score.correct_count IS DISTINCT FROM v_score.total_questions THEN
        RETURN jsonb_build_object('success',false,'error','not_a_perfect_game');
    END IF;
    IF v_score.created_at<now()-interval '30 minutes' THEN RETURN jsonb_build_object('success',false,'error','spin_window_expired'); END IF;
    SELECT * INTO v_existing FROM public.trivia_prize_wheel_spins WHERE score_id=p_score_id;
    IF FOUND THEN RETURN jsonb_build_object('success',true,'deduped',true,'prize_id',v_existing.prize_id,
        'prize_type',v_existing.prize_type,'prize_amount',v_existing.prize_amount,'multiplier',v_existing.multiplier); END IF;
    v_roll:=floor(random()*100)::int;
    IF v_roll<30 THEN v_prize_id:='diamond_5';v_type:='diamonds';v_base:=5;
    ELSIF v_roll<55 THEN v_prize_id:='diamond_10';v_type:='diamonds';v_base:=10;
    ELSIF v_roll<70 THEN v_prize_id:='diamond_25';v_type:='diamonds';v_base:=25;
    ELSIF v_roll<80 THEN v_prize_id:='diamond_50';v_type:='diamonds';v_base:=50;
    ELSIF v_roll<85 THEN v_prize_id:='diamond_100';v_type:='diamonds';v_base:=100;
    ELSIF v_roll<93 THEN v_prize_id:='streak_shield';v_type:='streak_shield';v_base:=1;
    ELSIF v_roll<98 THEN v_prize_id:='free_entry';v_type:='arcade_ticket';v_base:=1;
    ELSE v_prize_id:='mystery';v_type:='diamonds';v_base:=15; END IF;
    SELECT COALESCE(current_streak,0) INTO v_streak FROM public.trivia_streaks WHERE user_id=v_user;
    v_mult:=CASE WHEN v_streak>=100 THEN 5 WHEN v_streak>=30 THEN 3 WHEN v_streak>=14 THEN 2.5 WHEN v_streak>=7 THEN 2 ELSE 1 END;
    IF v_type='diamonds' THEN v_amount:=floor(v_base*v_mult)::int; ELSE v_amount:=v_base;v_mult:=1; END IF;
    INSERT INTO public.trivia_prize_wheel_spins(user_id,score_id,prize_id,prize_type,prize_amount,multiplier)
    VALUES(v_user,p_score_id,v_prize_id,v_type,v_amount,v_mult);
    IF v_type='diamonds' THEN
        -- Phase 2: switch-aware wheel credit (identical platform call while solo_journal is off)
        SELECT public.trivia_solo_credit(v_user,v_amount,'trivia_prize_wheel',
            'Prize Wheel - '||v_prize_id,'trivia_wheel_'||p_score_id::text,'trivia_prize_wheel_spin',p_score_id::text,NULL) INTO v_credit;
        IF COALESCE((v_credit->>'success')::boolean,false) IS NOT TRUE
           AND COALESCE((v_credit->>'duplicate')::boolean,false) IS NOT TRUE THEN
            RAISE EXCEPTION 'wheel credit rejected: %',COALESCE(v_credit->>'error','unknown');
        END IF;
    ELSE
        INSERT INTO public.trivia_user_items AS i(user_id,item_type,quantity,created_at,updated_at)
        VALUES(v_user,v_type,v_amount,now(),now()) ON CONFLICT(user_id,item_type)
        DO UPDATE SET quantity=i.quantity+v_amount,updated_at=now() RETURNING quantity INTO v_item_qty;
        INSERT INTO public.trivia_item_transactions(user_id,item_type,amount,balance_after,
            transaction_type,reference_id,metadata)
        VALUES(v_user,v_type,v_amount,v_item_qty,'prize_wheel','trivia_wheel_item_'||p_score_id::text,
            jsonb_build_object('score_id',p_score_id,'prize_id',v_prize_id));
    END IF;
    RETURN jsonb_build_object('success',true,'deduped',false,'prize_id',v_prize_id,
        'prize_type',v_type,'prize_amount',v_amount,'multiplier',v_mult,'credit',v_credit);
END;
$function$;
CREATE OR REPLACE FUNCTION public.settle_diamond_card_purchase_atomic(p_purchase_id uuid, p_session_id text, p_payment_intent_id text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  v_pre_user uuid;
  v_purchase public.diamond_purchases%ROWTYPE;
  v_credit jsonb;
  v_redemption jsonb;
  v_intent jsonb;
  v_total integer;
  v_new_balance integer;
  v_kind text;
  v_pkg public.diamond_packages%ROWTYPE;
  v_pkg_found boolean := false;
  v_refuse text;
  v_state text;
BEGIN
  SELECT dp.user_id INTO v_pre_user
    FROM public.diamond_purchases dp
   WHERE dp.id = p_purchase_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'purchase_not_found');
  END IF;

  IF v_pre_user IS NOT NULL THEN
    PERFORM 1 FROM public.profiles p WHERE p.id = v_pre_user FOR NO KEY UPDATE;
  END IF;

  SELECT * INTO v_purchase FROM public.diamond_purchases WHERE id = p_purchase_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'purchase_not_found');
  END IF;

  IF v_purchase.status = 'completed' THEN
    IF v_purchase.stripe_checkout_session_id IS DISTINCT FROM p_session_id THEN
      RETURN jsonb_build_object('success', false, 'error', 'settlement_conflict');
    END IF;
    PERFORM smarter_private.resolve_paid_stripe_checkout_alert('diamond:' || v_purchase.id::text);
    IF p_session_id IS NOT NULL THEN
      PERFORM smarter_private.resolve_paid_stripe_checkout_alert('session:' || p_session_id);
    END IF;
    RETURN jsonb_build_object('success', true, 'duplicate', true, 'purchase_id', v_purchase.id,
      'redemption_status', v_purchase.metadata ->> 'redemption_status');
  END IF;

  IF v_purchase.status = 'refunded'
     AND COALESCE((v_purchase.metadata ->> 'refund_before_settlement')::boolean, false) THEN
    IF v_purchase.stripe_checkout_session_id IS NOT NULL
       AND v_purchase.stripe_checkout_session_id IS DISTINCT FROM p_session_id THEN
      RETURN jsonb_build_object('success', false, 'error', 'settlement_conflict');
    END IF;
    IF v_purchase.stripe_payment_intent_id IS NOT NULL
       AND v_purchase.stripe_payment_intent_id IS DISTINCT FROM p_payment_intent_id THEN
      RETURN jsonb_build_object('success', false, 'error', 'settlement_conflict');
    END IF;
    UPDATE public.diamond_purchases
       SET stripe_checkout_session_id = COALESCE(stripe_checkout_session_id, p_session_id),
           stripe_payment_intent_id = COALESCE(stripe_payment_intent_id, p_payment_intent_id),
           metadata = COALESCE(metadata, '{}'::jsonb)
             || jsonb_build_object('terminal_settlement_acknowledged_at', now()),
           updated_at = now()
     WHERE id = v_purchase.id;
    PERFORM smarter_private.resolve_paid_stripe_checkout_alert('diamond:' || v_purchase.id::text);
    IF p_session_id IS NOT NULL THEN
      PERFORM smarter_private.resolve_paid_stripe_checkout_alert('session:' || p_session_id);
    END IF;
    RETURN jsonb_build_object('success', true, 'duplicate', true, 'terminal_refund', true,
      'purchase_id', v_purchase.id, 'redemption_status', 'not_requested');
  END IF;
  IF v_purchase.status <> 'pending' THEN
    RETURN jsonb_build_object('success', false, 'error', 'purchase_not_pending');
  END IF;

  v_total := COALESCE(v_purchase.diamonds_amount, 0) + COALESCE(v_purchase.bonus_diamonds, 0);

  BEGIN
    IF p_session_id IS NOT NULL AND left(p_session_id, 8) = 'cs_test_' THEN
      PERFORM public.fn_ca_diamond_incident(
        'DR7:test_mode_session_settled', 'warning', v_purchase.user_id, v_total,
        'settle_diamond_card_purchase_atomic',
        jsonb_build_object('purchase_id', v_purchase.id, 'session_id', p_session_id,
          'package_name', v_purchase.package_name, 'price_usd', v_purchase.price_usd,
          'note', 'Stripe test-mode session credited real diamonds. Log-only by Dan risk rule 12.'));
      IF public.fn_ca_diamond_rule_mode('DR7:test_mode_session_settled') = 'refuse' THEN
        v_refuse := 'DR20:test_mode_session';
      END IF;
    END IF;
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE;
    IF v_state IN ('40P01', '40001', '55P03', '57014', '53300', '57P01', '57P02', '57P03') THEN
      RAISE;
    END IF;
  END;

  BEGIN
    SELECT * INTO v_pkg FROM public.diamond_packages
     WHERE package_key = lower(COALESCE(v_purchase.package_name, ''))
        OR lower(display_name) = lower(COALESCE(v_purchase.package_name, ''))
     ORDER BY sort LIMIT 1;
    v_pkg_found := FOUND;

    IF NOT v_pkg_found THEN
      IF public.fn_ca_diamond_rule_mode('DR8:purchase_price_disagrees_with_package') = 'refuse' THEN
        v_refuse := COALESCE(v_refuse, 'DR8:purchase_price_disagrees_with_package');
      END IF;
      PERFORM public.fn_ca_diamond_incident(
        'DR8:purchase_price_disagrees_with_package', 'warning', v_purchase.user_id, v_total,
        'settle_diamond_card_purchase_atomic',
        jsonb_build_object('purchase_id', v_purchase.id, 'reason', 'unknown_package',
          'package_name', v_purchase.package_name,
          'row', jsonb_build_object('diamonds', v_purchase.diamonds_amount,
            'bonus', v_purchase.bonus_diamonds, 'price_usd', v_purchase.price_usd)));
    ELSIF COALESCE(v_purchase.diamonds_amount, -1) <> v_pkg.diamonds
       OR COALESCE(v_purchase.bonus_diamonds, -1) <> v_pkg.bonus_diamonds
       OR COALESCE(v_purchase.price_usd, -1) <> v_pkg.price_usd THEN
      IF public.fn_ca_diamond_rule_mode('DR8:purchase_price_disagrees_with_package') = 'refuse' THEN
        v_refuse := COALESCE(v_refuse, 'DR8:purchase_price_disagrees_with_package');
      END IF;
      PERFORM public.fn_ca_diamond_incident(
        'DR8:purchase_price_disagrees_with_package', 'warning', v_purchase.user_id, v_total,
        'settle_diamond_card_purchase_atomic',
        jsonb_build_object('purchase_id', v_purchase.id, 'reason', 'value_mismatch',
          'package_key', v_pkg.package_key,
          'row', jsonb_build_object('diamonds', v_purchase.diamonds_amount,
            'bonus', v_purchase.bonus_diamonds, 'price_usd', v_purchase.price_usd),
          'package', jsonb_build_object('diamonds', v_pkg.diamonds,
            'bonus', v_pkg.bonus_diamonds, 'price_usd', v_pkg.price_usd)));
    END IF;
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE;
    IF v_state IN ('40P01', '40001', '55P03', '57014', '53300', '57P01', '57P02', '57P03') THEN
      RAISE;
    END IF;
  END;

  IF v_refuse IS NOT NULL THEN
    UPDATE public.diamond_purchases
       SET metadata = COALESCE(metadata, '{}'::jsonb) || jsonb_build_object(
             'settlement_refused_at', now(), 'settlement_refused_by', v_refuse,
             'settlement_refused_session', p_session_id,
             'settlement_refused_payment_intent', p_payment_intent_id),
           updated_at = now()
     WHERE id = v_purchase.id;
    RETURN jsonb_build_object('success', false, 'error', 'settlement_refused', 'refused_by', v_refuse,
      'purchase_id', v_purchase.id, 'diamonds', v_total);
  END IF;

  v_credit := public.add_diamonds_to_balance(v_purchase.user_id, v_total, 'purchase',
    'Purchased ' || COALESCE(v_purchase.package_name, 'Diamond package') || ' (' || v_total || ' diamonds)',
    v_purchase.id::text);
  IF COALESCE((v_credit ->> 'success')::boolean, false) IS NOT TRUE
     AND COALESCE((v_credit ->> 'duplicate')::boolean, false) IS NOT TRUE THEN
    RAISE EXCEPTION 'diamond_credit_failed:%', COALESCE(v_credit ->> 'error', 'unknown');
  END IF;

  -- DR9: propagate transient concurrency/cancellation SQLSTATEs so the outer
  -- transaction retries atomically instead of committing without a sub-ledger lot row.
  BEGIN
    INSERT INTO public.diamond_purchase_lots (user_id, purchase_id, issued, settled_at)
    VALUES (v_purchase.user_id, v_purchase.id, v_total, now())
    ON CONFLICT (purchase_id) DO NOTHING;

    UPDATE public.diamond_transactions
       SET counterparty = 'purchase_clearing', issuance_class = 'purchased'
     WHERE reference_id = v_purchase.id::text
       AND user_id = v_purchase.user_id
       AND counterparty IS NULL;
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE;
    IF v_state IN ('40P01', '40001', '55P03', '57014', '53300', '57P01', '57P02', '57P03') THEN
      RAISE;
    END IF;
    BEGIN
      PERFORM public.fn_ca_diamond_incident(
        'DR9:purchase_lot_write_failed', 'critical', v_purchase.user_id, v_total,
        'settle_diamond_card_purchase_atomic',
        jsonb_build_object('purchase_id', v_purchase.id, 'sqlstate', v_state, 'message', SQLERRM));
    EXCEPTION WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE;
      IF v_state IN ('40P01', '40001', '55P03', '57014', '53300', '57P01', '57P02', '57P03') THEN
        RAISE;
      END IF;
    END;
  END;

  v_intent := COALESCE(v_purchase.metadata -> 'redemption_intent', '{}'::jsonb);
  v_kind := v_intent ->> 'kind';
  IF v_kind = 'club_shop' THEN
    v_redemption := public.fn_purchase_club_shop_item_diamonds(
      (v_intent ->> 'club_id')::uuid, v_purchase.user_id, (v_intent ->> 'item_id')::uuid,
      'card-redemption:' || v_purchase.id::text);
  ELSIF v_kind = 'vip_daily' THEN
    v_redemption := public.purchase_vip_with_diamonds_atomic_v2(
      v_purchase.user_id, 150, 1, 'daily', 'card-redemption:' || v_purchase.id::text,
      'VIP Daily Pass (Card Funded)');
  ELSE
    v_redemption := jsonb_build_object('success', true, 'skipped', true);
  END IF;

  SELECT COALESCE(diamonds, 0) INTO v_new_balance FROM public.profiles WHERE id = v_purchase.user_id;
  UPDATE public.diamond_purchases
     SET status = 'completed', stripe_checkout_session_id = p_session_id,
         stripe_payment_intent_id = p_payment_intent_id, completed_at = now(),
         metadata = COALESCE(metadata, '{}'::jsonb) || jsonb_build_object(
           'redemption_status', CASE WHEN v_kind IS NULL THEN 'not_requested'
             WHEN COALESCE((v_redemption ->> 'success')::boolean, false) THEN 'completed'
             ELSE 'needs_review' END,
           'redemption_error', CASE WHEN COALESCE((v_redemption ->> 'success')::boolean, false)
             THEN NULL ELSE v_redemption ->> 'error' END,
           'redemption_result', v_redemption, 'settled_at', now())
   WHERE id = v_purchase.id;

  PERFORM smarter_private.resolve_paid_stripe_checkout_alert('diamond:' || v_purchase.id::text);
  IF p_session_id IS NOT NULL THEN
    PERFORM smarter_private.resolve_paid_stripe_checkout_alert('session:' || p_session_id);
  END IF;

  RETURN jsonb_build_object('success', true, 'duplicate', false, 'purchase_id', v_purchase.id,
    'new_balance', v_new_balance,
    'redemption_status', CASE WHEN v_kind IS NULL THEN 'not_requested'
      WHEN COALESCE((v_redemption ->> 'success')::boolean, false) THEN 'completed'
      ELSE 'needs_review' END,
    'redemption', v_redemption);
END;
$function$;
CREATE OR REPLACE FUNCTION public.grant_lifetime_vip_monthly_diamonds(p_user_id uuid, p_grant_month date)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_profile public.profiles%ROWTYPE;
  v_lot public.lifetime_vip_diamond_lots%ROWTYPE;
  v_now timestamptz := now();
  v_current_month date := date_trunc(
    'month', v_now AT TIME ZONE 'America/Chicago'
  )::date;
  v_op_id text;
  v_mint jsonb;
  v_tx uuid;
BEGIN
  IF COALESCE(auth.role(), '') <> 'service_role' THEN
    RETURN jsonb_build_object('success', false, 'error', 'service_role_required');
  END IF;
  IF p_user_id IS NULL
     OR p_grant_month IS NULL
     OR p_grant_month <> date_trunc('month', p_grant_month::timestamp)::date
     OR p_grant_month <> v_current_month THEN
    RETURN jsonb_build_object('success', false, 'error', 'invalid_grant_month');
  END IF;

  PERFORM pg_advisory_xact_lock(
    hashtextextended('lifetime-vip-monthly:' || p_user_id::text || ':' || p_grant_month::text, 0)
  );
  SELECT * INTO v_lot
    FROM public.lifetime_vip_diamond_lots
   WHERE user_id = p_user_id
     AND grant_month = p_grant_month;
  IF FOUND THEN
    RETURN jsonb_build_object(
      'success', true,
      'duplicate', true,
      'lot_id', v_lot.id,
      'amount', v_lot.granted_amount,
      'remaining', v_lot.remaining_amount,
      'expires_at', v_lot.expires_at
    );
  END IF;

  SELECT * INTO v_profile
    FROM public.profiles
   WHERE id = p_user_id
   FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'profile_not_found');
  END IF;
  IF COALESCE(v_profile.is_vip, false) IS NOT TRUE
     OR v_profile.vip_tier IS DISTINCT FROM 'lifetime'
     OR v_profile.lifetime_vip_since IS NULL
     OR v_profile.lifetime_vip_since >
       (p_grant_month::timestamp AT TIME ZONE 'America/Chicago') THEN
    RETURN jsonb_build_object('success', false, 'error', 'not_eligible');
  END IF;

  v_op_id := 'lifetime-vip-monthly:' || p_user_id::text || ':' || to_char(p_grant_month, 'YYYY-MM');
  INSERT INTO public.lifetime_vip_diamond_lots(user_id, grant_month, mint_op_id)
  VALUES (p_user_id, p_grant_month, v_op_id)
  RETURNING * INTO v_lot;

  v_mint := public.fn_ca_mint(
    'diamonds', 'player', p_user_id, 2000,
    'Lifetime VIP Monthly Diamond Benefit', v_op_id, 'promotional'
  );
  IF COALESCE((v_mint ->> 'ok')::boolean, false) IS NOT TRUE THEN
    RAISE EXCEPTION 'Lifetime VIP monthly Diamond mint refused: %',
      COALESCE(v_mint ->> 'reason', 'unknown_error');
  END IF;

  SELECT id INTO v_tx
    FROM public.diamond_transactions
   WHERE user_id = p_user_id
     AND reference_id = v_op_id
   LIMIT 1;
  IF v_tx IS NULL THEN
    RAISE EXCEPTION 'Lifetime VIP monthly Diamond mint has no journal receipt';
  END IF;

  UPDATE public.lifetime_vip_diamond_lots
     SET status = 'active',
         issued_at = v_now,
         expires_at = ((v_now AT TIME ZONE 'UTC') + interval '90 days') AT TIME ZONE 'UTC',
         mint_transaction_id = v_tx,
         updated_at = v_now
   WHERE id = v_lot.id
   RETURNING * INTO v_lot;

  RETURN jsonb_build_object(
    'success', true,
    'duplicate', false,
    'lot_id', v_lot.id,
    'amount', 2000,
    'remaining', 2000,
    'expires_at', v_lot.expires_at,
    'balance_after', v_mint -> 'balance_after'
  );
END;
$function$;
CREATE OR REPLACE FUNCTION public.economy_invariants()
 RETURNS TABLE(check_name text, ok boolean, detail text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
 SET statement_timeout TO '120s'
AS $function$
DECLARE
    v_src text;
    c_write constant text := 'INSERT, UPDATE, DELETE, TRUNCATE';
BEGIN
    SELECT prosrc INTO v_src FROM pg_proc WHERE proname = 'deduct_diamonds' LIMIT 1;
    check_name := 'deduct_diamonds_writes_both_balance_columns';
    ok := v_src IS NOT NULL AND position('diamond_balance' in v_src) > 0;
    detail := 'profiles.diamonds and profiles.diamond_balance must be written together or they drift';
    RETURN NEXT;

    SELECT prosrc INTO v_src FROM pg_proc WHERE proname = 'add_diamonds_to_balance' LIMIT 1;
    check_name := 'add_diamonds_writes_both_balance_columns';
    ok := v_src IS NOT NULL AND position('diamond_balance' in v_src) > 0;
    detail := 'credits must keep both balance columns in step';
    RETURN NEXT;

    SELECT regexp_replace(prosrc, '--[^' || chr(10) || ']*', '', 'g') INTO v_src
      FROM pg_proc WHERE proname = 'initialize_player_profile' LIMIT 1;
    check_name := 'signup_seeds_both_diamond_columns';
    ok := v_src IS NOT NULL AND position('diamond_balance' in v_src) > 0;
    detail := 'initialize_player_profile must seed profiles.diamond_balance alongside profiles.diamonds. Granting the welcome bonus to one half of the pair makes every new account violate no_profiles_balance_drift, which blocks deploys estate-wide.';
    RETURN NEXT;

    check_name := 'signup_allocates_a_free_player_number';
    ok := v_src IS NOT NULL
          AND position('fn_next_player_number' in v_src) > 0
          AND position('public_player_number_seq' in v_src) = 0;
    detail := 'profiles.player_number is UNIQUE across everyone and only fn_next_player_number() loops until it finds a free value. A raw nextval made initialize_player_profile raise uq_profiles_player_number and swallow it into success=false, so profile creation failed silently.';
    RETURN NEXT;

    check_name := 'no_profiles_balance_drift';
    SELECT COUNT(*) = 0 INTO ok FROM public.profiles WHERE diamonds IS DISTINCT FROM diamond_balance;
    detail := 'profiles where diamonds <> diamond_balance';
    RETURN NEXT;

    check_name := 'balance_rpcs_not_executable_by_clients';
    SELECT bool_and(NOT has_function_privilege(r.role, p.oid, 'EXECUTE'))
      INTO ok
      FROM pg_proc p
      JOIN pg_namespace n ON n.oid = p.pronamespace
      CROSS JOIN (VALUES ('anon'), ('authenticated')) AS r(role)
     WHERE n.nspname = 'public'
       AND p.proname IN ('add_diamonds_to_balance', 'deduct_diamonds',
                         'award_diamonds', 'award_diamonds_v2');
    ok := COALESCE(ok, true);
    detail := 'a browser-executable balance mutator is a mint';
    RETURN NEXT;

    check_name := 'award_v2_executable_by_service_role';
    SELECT bool_and(has_function_privilege('service_role', p.oid, 'EXECUTE'))
      INTO ok
      FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'public' AND p.proname = 'award_diamonds_v2';
    ok := COALESCE(ok, false);
    detail := 'if this is false, all rewards are DOWN';
    RETURN NEXT;

    check_name := 'profiles_economic_column_guard_trigger_present';
    SELECT COUNT(*) > 0 INTO ok
      FROM pg_trigger
     WHERE tgrelid = 'public.profiles'::regclass
       AND NOT tgisinternal
       AND tgname = 'trg_guard_profile_privileged_columns';
    detail := 'blocks self-granted diamonds / is_vip / vip_tier via PostgREST';
    RETURN NEXT;

    check_name := 'authenticated_cannot_update_economic_columns';
    SELECT COUNT(*) = 0 INTO ok
      FROM unnest(ARRAY['diamonds', 'diamond_balance', 'diamond_multiplier',
                        'is_vip', 'vip_tier', 'vip_expires_at']) AS col
     WHERE has_column_privilege('authenticated', 'public.profiles', col, 'UPDATE');
    detail := 'column-level UPDATE grants on the money/VIP columns';
    RETURN NEXT;

    SELECT prosrc INTO v_src FROM pg_proc WHERE proname = 'award_diamonds_v2' LIMIT 1;
    check_name := 'award_v2_vip_check_is_null_safe';
    ok := v_src IS NOT NULL AND position('COALESCE(v_vip_tier' in v_src) > 0;
    detail := 'VIP tier comparison must COALESCE or it fails open on NULL';
    RETURN NEXT;

    check_name := 'easter_eggs_exempt_from_daily_cap';
    SELECT COALESCE(bool_and(NOT counts_toward_daily_cap), true) INTO ok
      FROM public.diamond_reward_catalog WHERE action_key = 'easter_egg';
    detail := 'the store promises eggs pay on top of the daily cap';
    RETURN NEXT;

    check_name := 'no_client_writable_views';
    SELECT COUNT(*) = 0 INTO ok
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace AND n.nspname = 'public'
     WHERE c.relkind = 'v'
       AND c.relname NOT IN ('geography_columns', 'geometry_columns')
       AND (has_table_privilege('anon', c.oid, c_write)
         OR has_table_privilege('authenticated', c.oid, c_write));
    detail := 'a definer view with write grants is an RLS bypass';
    RETURN NEXT;

    check_name := 'anon_mutating_definer_functions_check_auth_uid';
    SELECT COUNT(*) = 0 INTO ok
      FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'public'
       AND p.prosecdef
       AND has_function_privilege('anon', p.oid, 'EXECUTE')
       AND p.prosrc ~* '\m(insert|update|delete)\M'
       AND p.prosrc !~* 'auth\.uid\(\)';
    detail := 'anon-callable definer functions that write without checking auth.uid()';
    RETURN NEXT;

    check_name := 'no_rls_off_tables_writable_by_clients';
    SELECT COUNT(*) = 0 INTO ok
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace AND n.nspname = 'public'
     WHERE c.relkind = 'r'
       AND NOT c.relrowsecurity
       AND c.relname <> 'spatial_ref_sys'
       AND (has_table_privilege('anon', c.oid, c_write)
         OR has_table_privilege('authenticated', c.oid, c_write));
    detail := 'tables with RLS disabled that clients can still write to';
    RETURN NEXT;

    RETURN;
END;
$function$;
CREATE OR REPLACE FUNCTION public.fn_ca_diamond_cap_headroom(p_days integer DEFAULT 14)
 RETURNS TABLE(engine text, cap_now integer, cap_vip integer, binding_cap integer, design_ceiling bigint, observed_max bigint, observed_p99 bigint, user_days bigint, would_refuse bigint, verdict text)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE v_from date := current_date - GREATEST(COALESCE(p_days, 14), 1);
BEGIN
  IF COALESCE(auth.role(), 'service_role') <> 'service_role' THEN
    RAISE EXCEPTION 'service_role required';
  END IF;

  RETURN QUERY
  WITH awarded AS (
    SELECT a.engine AS eng, a.awarded AS amt,
           -- The cap that applies to THIS player. fn_ca_diamond_earn_ledger substitutes the VIP
           -- column outright when the player is VIP, so reading only the standard column certifies
           -- a limit that will never be used. That is how a 2,000 VIP cap read as "1.61x healthy"
           -- under a 4,000 standard cap on 2026-09-08.
           (COALESCE(p.is_vip, false)
            AND (COALESCE(p.vip_tier, '') = 'lifetime'
                 OR (p.vip_expires_at IS NOT NULL AND p.vip_expires_at > now()))) AS vip
      FROM public.diamond_user_daily_awards a
      JOIN public.profiles p ON p.id = a.user_id
     WHERE a.day >= v_from AND a.awarded > 0),
  ceiling AS (
    SELECT 'daily_challenges'::text AS eng, max(possible)::bigint AS ceil
      FROM (SELECT sum(u.diamond_reward_snapshot) AS possible
              FROM public.user_daily_challenges u
             WHERE u.created_at >= now() - make_interval(days => GREATEST(COALESCE(p_days, 14), 1))
             GROUP BY u.user_id, (u.created_at AT TIME ZONE 'America/Chicago')::date) s),
  rolled AS (
    SELECT c.engine AS eng,
           c.max_per_user_per_day AS cap_std,
           c.max_per_user_per_day_vip AS cap_v,
           LEAST(COALESCE(c.max_per_user_per_day, 2147483647),
                 COALESCE(c.max_per_user_per_day_vip, 2147483647)) AS cap_bind,
           cl.ceil AS ceil,
           COALESCE(max(w.amt), 0)::bigint AS obs_max,
           COALESCE(percentile_disc(0.99) WITHIN GROUP (ORDER BY w.amt), 0)::bigint AS obs_p99,
           count(w.amt) AS days,
           count(*) FILTER (
             WHERE w.amt > CASE WHEN w.vip
                                THEN COALESCE(c.max_per_user_per_day_vip, c.max_per_user_per_day)
                                ELSE c.max_per_user_per_day END) AS refused
      FROM public.diamond_engine_daily_caps c
      LEFT JOIN awarded w ON w.eng = c.engine
      LEFT JOIN ceiling cl ON cl.eng = c.engine
     GROUP BY c.engine, c.max_per_user_per_day, c.max_per_user_per_day_vip, cl.ceil)
  SELECT r.eng, r.cap_std, r.cap_v, r.cap_bind, r.ceil, r.obs_max, r.obs_p99, r.days, r.refused,
         CASE
           WHEN r.cap_std IS NULL AND r.cap_v IS NULL THEN
             'NO CAP. Nothing limits one account on this engine.'
           WHEN r.cap_v IS NOT NULL AND r.cap_std IS NOT NULL AND r.cap_v < r.cap_std THEN
             'VIP CAP IS LOWER (' || r.cap_v || ' vs ' || r.cap_std || '). The VIP column is what '
             || 'applies to a VIP, so that is the real limit and paying for VIP is a downgrade.'
           WHEN r.ceil IS NOT NULL AND r.cap_bind <= r.ceil THEN
             'BELOW THE DESIGN CEILING (' || r.ceil || '). This refuses a player who completed '
             || 'everything the game assigned them.'
           WHEN r.refused > 0 THEN
             'REFUSES REAL DAYS: ' || r.refused || ' of ' || r.days || ' user-days in the window are '
             || 'over the cap that applies to that player.'
           WHEN r.days = 0 THEN 'NO ACTIVITY in the window; nothing to judge it against.'
           ELSE 'HEALTHY. ' || r.days || ' user-days, highest ' || r.obs_max || ', binding cap '
                || r.cap_bind || ' - ' || round(r.cap_bind::numeric / NULLIF(r.obs_max, 0), 2)
                || 'x headroom.'
         END
    FROM rolled r
   ORDER BY r.refused DESC, r.eng;
END $function$;
-- <<< production bodies
RESET check_function_bodies;
CREATE TRIGGER trg_ca_diamond_earn_ledger AFTER INSERT ON public.diamond_transactions FOR EACH ROW WHEN (NEW.amount>0)
 EXECUTE FUNCTION public.fn_ca_diamond_earn_ledger();
INSERT INTO public.diamond_reward_catalog(action_key,diamonds,max_per_day,counts_toward_daily_cap,lifetime,category,active) VALUES
 ('social_post',10,2,true,false,'social',true),('share_content',10,2,true,false,'social',true),('strategy_comment',3,3,true,false,'social',true),
 ('reaction',1,5,true,false,'social',true),('video_watch',3,3,true,false,'video',true),('venue_review',25,1,true,false,'community',true),
 ('gto_chart_study',5,2,true,false,'training',true),('training_reward',0,NULL,false,false,'training',true),('challenge',0,NULL,false,false,'training',true),
 ('easter_egg',0,3,false,false,'easter_egg',true),('achievement',0,NULL,false,false,'training',true),('phone_verified',500,1,false,true,'profile',true),
 ('player_profile_survey',1000,1,false,true,'profile',true),('first_purchase',25,1,false,true,'profile',true),('referral_qualified',500,NULL,false,false,'referral',true),
 ('first_training_session',15,1,true,true,'training',true)
ON CONFLICT (action_key) DO UPDATE SET diamonds=EXCLUDED.diamonds,max_per_day=EXCLUDED.max_per_day,counts_toward_daily_cap=EXCLUDED.counts_toward_daily_cap,
 lifetime=EXCLUDED.lifetime,category=EXCLUDED.category,active=EXCLUDED.active;
