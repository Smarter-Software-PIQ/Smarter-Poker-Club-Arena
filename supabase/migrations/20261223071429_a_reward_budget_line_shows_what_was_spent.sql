-- 20261223071429_a_reward_budget_line_shows_what_was_spent.sql
--
-- A REWARD BUDGET LINE SHOWS WHAT WAS SPENT
--
-- WHAT WAS WRONG. Every line of diamond_reward_budgets read 0 spent, in every month from October. The
-- spending was counted: ca_diamond_engine_spend has one row per award, 8,443,497 diamonds in December.
-- The column beside the plan was not that count. Until 2026-09-08 each award added to it, and one row
-- per engine per month lost 5,860 awards to lock timeouts, so the count moved to the append-only
-- ledger (the budget stops being one row). The old column stayed, under its old name, as a frozen
-- opening figure: right for five September lines and 0 for every line opened since. A comment said so.
-- A column called spent_diamonds that holds 0 is read as "nothing was spent", and it was, by the VIP
-- and diamond rewards audit of 2026-12-22.
--
-- WHAT THIS DOES.
--   1. The column is named for what it holds: issued_before_ledger. Nothing called "spent" is left on
--      the table that is not the spending, so a reader of the old name gets an error, not a 0. The
--      spending has one definition, fn_ca_diamond_engine_spent (the opening figure plus the ledger),
--      which fn_ca_diamond_budget_reality, the trial balance and the health report already read.
--   2. The plans are set from what the engines really issue. December is the month so far carried to
--      its end. January is what the approved limits of 20261223065439 allow, and every later month
--      carries it forward.
--
-- WHAT A BUDGET DOES WHEN IT IS PASSED: it reports, and refuses nobody. Ruling 21 (Dan, 2026-09-08:
-- "ONLY A USER BUDGET"): a pot shared between players would refuse whoever came last for what others
-- earned. A referral paid is owed whatever the line says. The controls that refuse are per person: the
-- combined activity cap, once-per-person grants and the per-engine daily caps. fn_ca_diamond_budget_reality
-- and the health report name a line that is over its plan.
--
-- Renaming a column locks the table exclusively, and every diamond award writes to it, the horse claim
-- run for up to 45 seconds of each minute. So this waits for the daily break.
--
-- @install-window: daily-maintenance
-- @locks: public.diamond_reward_budgets
-- @replaces-md5: public.fn_ca_diamond_earn_ledger()=44fba4e20ffdd7405e2ca3672ec88704
-- @replaces-md5: public.fn_ca_diamond_engine_spent(text,text)=33f009cd0d89b001476dd20313338368
-- @probe-exempt: public.fn_ca_diamond_earn_ledger is the journal trigger. The PostgreSQL contract pays through it and opens a new budget line.
-- @probe-for: public.fn_ca_diamond_engine_spent
-- @live-proof: NOT EXISTS (SELECT FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'diamond_reward_budgets' AND column_name = 'spent_diamonds')
-- @live-proof: position('issued_before_ledger' in pg_get_functiondef('public.fn_ca_diamond_engine_spent(text,text)'::regprocedure)) > 0 AND position('spent_diamonds' in pg_get_functiondef('public.fn_ca_diamond_earn_ledger()'::regprocedure)) = 0
-- @live-proof: (SELECT count(*) = 8 FROM public.diamond_reward_budgets WHERE period = '2027-01' AND budget_diamonds IS NOT NULL)
BEGIN;
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '5s';

DO $pin$
DECLARE r record;
BEGIN
 FOR r IN SELECT * FROM (VALUES
  ('public.fn_ca_diamond_earn_ledger()','44fba4e20ffdd7405e2ca3672ec88704'),
  ('public.fn_ca_diamond_engine_spent(text,text)','33f009cd0d89b001476dd20313338368')
 ) AS reviewed(signature,pin) LOOP
  IF md5(pg_get_functiondef(r.signature::regprocedure)) <> r.pin THEN
   RAISE EXCEPTION 'Review the installed % before renaming the column it reads', r.signature;
  END IF;
 END LOOP;
END $pin$;

ALTER TABLE public.diamond_reward_budgets RENAME COLUMN spent_diamonds TO issued_before_ledger;
COMMENT ON COLUMN public.diamond_reward_budgets.issued_before_ledger IS
 'Diamonds this engine issued in this month before the append-only ledger began on 2026-09-08. Not the spending: read public.fn_ca_diamond_engine_spent(period, engine).';

CREATE OR REPLACE FUNCTION public.fn_ca_diamond_engine_spent(p_period text, p_engine text)
 RETURNS bigint
 LANGUAGE sql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
  -- What an engine issued in a month: the opening figure plus everything appended since. One number,
  -- one definition, read by every report.
  SELECT COALESCE((SELECT b.issued_before_ledger FROM public.diamond_reward_budgets b
                    WHERE b.period = p_period AND b.engine = p_engine), 0)
       + COALESCE((SELECT SUM(s.amount) FROM public.ca_diamond_engine_spend s
                    WHERE s.period = p_period AND s.engine = p_engine), 0);
$function$;

-- The journal trigger opens a month's line without naming a figure for it.
DO $in_place$
DECLARE definition text := pg_get_functiondef('public.fn_ca_diamond_earn_ledger()'::regprocedure); edited text; e record; prior_acl aclitem[];
BEGIN
 SELECT p.proacl INTO prior_acl FROM pg_proc p WHERE p.oid='public.fn_ca_diamond_earn_ledger()'::regprocedure;
 edited:=definition;
 FOR e IN SELECT * FROM (VALUES
  ('(period, engine, budget_diamonds, spent_diamonds, updated_at)','(period, engine, budget_diamonds, updated_at)'),
  ('                  ORDER BY b.period DESC LIMIT 1),
                0, now())','                  ORDER BY b.period DESC LIMIT 1),
                now())')
 ) AS edits(before_text,after_text) LOOP
  IF length(edited)-length(replace(edited,e.before_text,''))<>length(e.before_text) THEN
   RAISE EXCEPTION 'The budget line insert was not found exactly once';
  END IF;
  edited:=replace(edited,e.before_text,e.after_text);
 END LOOP;
 EXECUTE edited;
 IF pg_get_functiondef('public.fn_ca_diamond_earn_ledger()'::regprocedure) IS DISTINCT FROM edited
    OR NOT EXISTS (SELECT FROM pg_proc p WHERE p.oid='public.fn_ca_diamond_earn_ledger()'::regprocedure AND p.proacl IS NOT DISTINCT FROM prior_acl) THEN
  RAISE EXCEPTION 'Unrelated source or grants changed on the journal trigger';
 END IF;
END $in_place$;

-- The plans. Issued: October, November, 1 to 23 December (production, 2026-12-23).
--   daily_challenges          5,955,174  6,317,995  4,885,008   the activity cap bounds 1,000 horses at 6,000 each
--   daily_mission_milestones  1,111,650  1,377,050  1,176,900   milestones now 250 / 500 / 1,000
--   catalog_v2                  271,717    125,111     52,168   check-in ladder and missions included from January
--   mint                    102,040,000  2,171,300  2,181,000   October seeded the horses; the horse lifetime grant stops,
--                                                               leaving 24 members at 2,000, renewals and bonus spins
--   signup                       20,000     13,500     69,000
--   qualified_referrals          33,000     24,500     64,500   unlimited per person (ruled 2026-09-14)
--   referrals                     6,600      4,900     12,900
--   trivia                           35         24         83
INSERT INTO public.diamond_reward_budgets AS b (period, engine, budget_diamonds) VALUES
 ('2026-12','daily_challenges',6600000),        ('2027-01','daily_challenges',6000000),
 ('2026-12','daily_mission_milestones',1300000),('2027-01','daily_mission_milestones',1000000),
 ('2026-12','catalog_v2',80000),                ('2027-01','catalog_v2',150000),
 ('2026-12','mint',2250000),                    ('2027-01','mint',100000),
 ('2026-12','signup',95000),                    ('2027-01','signup',100000),
 ('2026-12','qualified_referrals',90000),       ('2027-01','qualified_referrals',100000),
 ('2026-12','referrals',18000),                 ('2027-01','referrals',20000),
 ('2026-12','trivia',1000),                     ('2027-01','trivia',5000)
ON CONFLICT (period, engine) DO UPDATE SET budget_diamonds = EXCLUDED.budget_diamonds, updated_at = now();

DO $probe$
BEGIN
 IF public.fn_ca_diamond_engine_spent('1999-01','no_such_engine') <> 0 THEN
  RAISE EXCEPTION 'An engine that issued nothing must read 0';
 END IF;
END $probe$;

DO $post$
DECLARE r record;
BEGIN
 FOR r IN SELECT * FROM (VALUES
  ('public.fn_ca_diamond_earn_ledger()','31b255777252b9204923b562f1ccc4f6'),
  ('public.fn_ca_diamond_engine_spent(text,text)','ce7ea7e3cc11ed623a6e64cda564c9c1')
 ) AS installed(signature,post) LOOP
  IF md5(pg_get_functiondef(r.signature::regprocedure)) IS DISTINCT FROM r.post THEN
   RAISE EXCEPTION 'Post-image mismatch on %: %', r.signature, md5(pg_get_functiondef(r.signature::regprocedure));
  END IF;
 END LOOP;
END $post$;
COMMIT;
