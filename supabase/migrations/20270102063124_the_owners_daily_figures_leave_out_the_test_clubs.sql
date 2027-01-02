-- 20270102063124_the_owners_daily_figures_leave_out_the_test_clubs.sql
--
-- THE OWNER'S DAILY FIGURES LEAVE OUT THE TEST CLUBS (2027-01-02).
--
-- WHY. The release checks open about 330 clubs a day, each with a full opening grant, and play and
-- cash out in one that is kept. The owner's daily email counted all of it as business. For January 1,
-- 2027, read on production:
--     figure                     said            of real clubs
--     Cashouts requested         18              0
--     Chips minted               33,000,000      100,000
--     Chips burned               33,300,010.91   500,003.90
--     Tournaments cancelled      656             99
--     Club to agent invoices     33              1
-- and "Cert RH 65929844" stood in his list of clubs by rake and by promo chips. Nothing was
-- asked whose club a row belongs to.
--
-- WHAT. smarter_private.sp_counted_club_ids() is every club and union whose owner is not a test
-- account (fn_ca_is_fixture_account), and the two functions count those. A club that is no longer
-- in public.clubs is not counted either: fn_ca_retire_certification_club is the only door that
-- deletes one, and it refuses any club but a check's own. On January 1 every ledger row of a deleted
-- club was the mint, the opening setup or the burn of such a club. A row that names no club is
-- counted, as before.
--
-- NOT CHANGED. ledger_rake_utc_day and rollup_rake_utc_day are compared with each other to find a
-- missing rake row, so both still read everything. Hands are not filtered: a hand does not say its
-- club, and the checks deal a few dozen of 83,612. Days already recorded are left as they were sent.
--
-- @replaces-md5: public.fn_sp_daily_metrics_compute(date)=05aa8b1e6ff9c71615651393a6212026
-- @replaces-md5: public.fn_ca_promo_daily_digest(date)=b18c83201d00363a942b92c00ad9038d
-- @replaces-md5: smarter_private.sp_counted_club_ids()=none
-- @live-proof: md5(pg_get_functiondef('public.fn_sp_daily_metrics_compute(date)'::regprocedure)) = '2556bbb0e0b7eebb76be17e5737b93d4'
-- @live-proof: md5(pg_get_functiondef('public.fn_ca_promo_daily_digest(date)'::regprocedure)) = 'ccfb26f769cc390bcf28a8a79011a9b3'
-- @live-proof: to_regprocedure('smarter_private.sp_counted_club_ids()') IS NOT NULL
-- @live-proof: NOT has_function_privilege('anon','smarter_private.sp_counted_club_ids()','EXECUTE') AND NOT has_function_privilege('authenticated','smarter_private.sp_counted_club_ids()','EXECUTE')

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

CREATE FUNCTION smarter_private.sp_counted_club_ids()
RETURNS uuid[]
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
  SELECT coalesce(array_agg(x.id), '{}'::uuid[])
    FROM (SELECT c.id FROM public.clubs c
           WHERE NOT coalesce(public.fn_ca_is_fixture_account(c.owner_id), false)
          UNION
          SELECT u.id FROM public.unions u) x
$$;
REVOKE ALL ON FUNCTION smarter_private.sp_counted_club_ids() FROM PUBLIC, anon, authenticated, service_role;
COMMENT ON FUNCTION smarter_private.sp_counted_club_ids() IS
  'Every club and union the owner''s daily figures count: not one owned by a test account, and not one that a release check deleted.';

DO $patch$
DECLARE
  c_fn constant regprocedure := 'public.fn_sp_daily_metrics_compute(date)'::regprocedure;
  v_def text := pg_get_functiondef(c_fn);
  v_acl aclitem[] := (SELECT proacl FROM pg_proc WHERE oid = c_fn);
  r record;
BEGIN
  IF md5(v_def) IS DISTINCT FROM '05aa8b1e6ff9c71615651393a6212026' THEN
    RAISE EXCEPTION 'DAILY_TEST_CLUBS: fn_sp_daily_metrics_compute is not the definition this was proved against';
  END IF;
  FOR r IN SELECT * FROM (VALUES
    ($o0$  v_big numeric := public.fn_sp_setting('big_diamond_move', 10000);
$o0$, $n0$  v_big numeric := public.fn_sp_setting('big_diamond_move', 10000);
  v_counted uuid[] := smarter_private.sp_counted_club_ids();
$n0$),
    ($o1$      FROM public.chip_ledger WHERE created_at >= s AND created_at < e),
  ra AS$o1$, $n1$      FROM public.chip_ledger WHERE created_at >= s AND created_at < e
       AND (club_id IS NULL OR club_id = ANY(v_counted))),
  ra AS$n1$),
    ($o2$     WHERE r.club_id IS NOT NULL AND r.created_at >= s AND r.created_at < e)
$o2$, $n2$     WHERE r.club_id = ANY(v_counted) AND r.created_at >= s AND r.created_at < e)
$n2$),
    ($o3$FROM public.tournaments WHERE started_at >= s AND started_at < e GROUP BY$o3$, $n3$FROM public.tournaments WHERE started_at >= s AND started_at < e AND (club_id IS NULL OR club_id = ANY(v_counted)) GROUP BY$n3$),
    ($o4$WHERE ended_at >= s AND ended_at < e AND status = 'COMPLETED' GROUP BY$o4$, $n4$WHERE ended_at >= s AND ended_at < e AND status = 'COMPLETED' AND (club_id IS NULL OR club_id = ANY(v_counted)) GROUP BY$n4$),
    ($o5$WHERE status = 'CANCELLED' AND updated_at >= s AND updated_at < e),$o5$, $n5$WHERE status = 'CANCELLED' AND updated_at >= s AND updated_at < e AND (club_id IS NULL OR club_id = ANY(v_counted))),$n5$),
    ($o6$WHERE ended_at >= s AND ended_at < e AND status = 'COMPLETED' ORDER BY$o6$, $n6$WHERE ended_at >= s AND ended_at < e AND status = 'COMPLETED' AND (club_id IS NULL OR club_id = ANY(v_counted)) ORDER BY$n6$),
    ($o7$FROM public.cashout_requests WHERE created_at >= s AND created_at < e),$o7$, $n7$FROM public.cashout_requests WHERE created_at >= s AND created_at < e AND (club_id IS NULL OR club_id = ANY(v_counted))),$n7$),
    ($o8$FROM public.cashout_requests WHERE completed_at >= s AND completed_at < e),$o8$, $n8$FROM public.cashout_requests WHERE completed_at >= s AND completed_at < e AND (club_id IS NULL OR club_id = ANY(v_counted))),$n8$),
    ($o9$AND invoice_type <> 'transaction_receipt' GROUP BY$o9$, $n9$AND invoice_type <> 'transaction_receipt' AND (club_id IS NULL OR club_id = ANY(v_counted)) GROUP BY$n9$),
    ($o10$FROM public.club_wallet_transactions WHERE created_at >= s AND created_at < e AND type ~* 'agent')$o10$, $n10$FROM public.club_wallet_transactions WHERE created_at >= s AND created_at < e AND type ~* 'agent' AND (club_id IS NULL OR club_id = ANY(v_counted)))$n10$),
    ($o11$FROM public.agent_commission_settlements WHERE paid_at >= s AND paid_at < e)$o11$, $n11$FROM public.agent_commission_settlements WHERE paid_at >= s AND paid_at < e AND (club_id IS NULL OR club_id = ANY(v_counted)))$n11$)
  ) AS x(was, now_is) LOOP
    IF (length(v_def) - length(replace(v_def, r.was, ''))) / length(r.was) <> 1 THEN
      RAISE EXCEPTION 'DAILY_TEST_CLUBS: a line of fn_sp_daily_metrics_compute did not match exactly once: %', left(r.was, 80);
    END IF;
    v_def := replace(v_def, r.was, r.now_is);
  END LOOP;
  EXECUTE v_def;
  IF (SELECT proacl FROM pg_proc WHERE oid = c_fn) IS DISTINCT FROM v_acl THEN
    RAISE EXCEPTION 'DAILY_TEST_CLUBS: fn_sp_daily_metrics_compute changed who may call it';
  END IF;
  IF md5(pg_get_functiondef(c_fn)) IS DISTINCT FROM '2556bbb0e0b7eebb76be17e5737b93d4' THEN
    RAISE EXCEPTION 'DAILY_TEST_CLUBS: fn_sp_daily_metrics_compute post-image mismatch: %', md5(pg_get_functiondef(c_fn));
  END IF;
END $patch$;

DO $patch$
DECLARE
  c_fn constant regprocedure := 'public.fn_ca_promo_daily_digest(date)'::regprocedure;
  v_def text := pg_get_functiondef(c_fn);
  v_acl aclitem[] := (SELECT proacl FROM pg_proc WHERE oid = c_fn);
  r record;
BEGIN
  IF md5(v_def) IS DISTINCT FROM 'b18c83201d00363a942b92c00ad9038d' THEN
    RAISE EXCEPTION 'DAILY_TEST_CLUBS: fn_ca_promo_daily_digest is not the definition this was proved against';
  END IF;
  FOR r IN SELECT * FROM (VALUES
    ($o0$rb_promo jsonb;
BEGIN
$o0$, $n0$rb_promo jsonb;
  counted uuid[] := smarter_private.sp_counted_club_ids();
BEGIN
$n0$),
    ($o1$  FROM public.ca_promo_play_through_grants g
  GROUP BY g.club_id,g.funded_from_type,g.funded_from_id
 ), unlocked_agg$o1$, $n1$  FROM public.ca_promo_play_through_grants g
  WHERE g.club_id=ANY(counted)
  GROUP BY g.club_id,g.funded_from_type,g.funded_from_id
 ), unlocked_agg$n1$),
    ($o2$  WHERE c.created_at>=lo AND c.created_at<hi AND x.amount>0
$o2$, $n2$  WHERE c.created_at>=lo AND c.created_at<hi AND x.amount>0 AND x.club_id=ANY(counted)
$n2$),
    ($o3$UNION SELECT source_club_id FROM public.ca_promo_integrity_cases WHERE created_at>=lo AND created_at<hi
$o3$, $n3$UNION SELECT source_club_id FROM public.ca_promo_integrity_cases WHERE created_at>=lo AND created_at<hi AND source_club_id=ANY(counted)
$n3$),
    ($o4$      WHERE g.source_ref LIKE 'weekly_rakeback:%' OR g.source_ref LIKE 'referral_rakeback:%'
$o4$, $n4$      WHERE (g.source_ref LIKE 'weekly_rakeback:%' OR g.source_ref LIKE 'referral_rakeback:%') AND g.club_id=ANY(counted)
$n4$),
    ($o5$    WHERE created_at>=lo AND created_at<hi GROUP BY source_club_id)f)$o5$, $n5$    WHERE created_at>=lo AND created_at<hi AND source_club_id=ANY(counted) GROUP BY source_club_id)f)$n5$)
  ) AS x(was, now_is) LOOP
    IF (length(v_def) - length(replace(v_def, r.was, ''))) / length(r.was) <> 1 THEN
      RAISE EXCEPTION 'DAILY_TEST_CLUBS: a line of fn_ca_promo_daily_digest did not match exactly once: %', left(r.was, 80);
    END IF;
    v_def := replace(v_def, r.was, r.now_is);
  END LOOP;
  EXECUTE v_def;
  IF (SELECT proacl FROM pg_proc WHERE oid = c_fn) IS DISTINCT FROM v_acl THEN
    RAISE EXCEPTION 'DAILY_TEST_CLUBS: fn_ca_promo_daily_digest changed who may call it';
  END IF;
  IF md5(pg_get_functiondef(c_fn)) IS DISTINCT FROM 'ccfb26f769cc390bcf28a8a79011a9b3' THEN
    RAISE EXCEPTION 'DAILY_TEST_CLUBS: fn_ca_promo_daily_digest post-image mismatch: %', md5(pg_get_functiondef(c_fn));
  END IF;
END $patch$;

-- Neither daily report is called: each reads a whole day and would not fit this file's budget. Their
-- changed sections run in the law test, and the install compares the whole text of both.
-- @probe-exempt: public.fn_sp_daily_metrics_compute reads a whole day of the ledger; exact post-image compared above, changed sections run on PostgreSQL in the law test
-- @probe-exempt: public.fn_ca_promo_daily_digest reads a whole day of promo chips; exact post-image compared above, changed sections run on PostgreSQL in the law test
-- @probe-for: smarter_private.sp_counted_club_ids
DO $probe$
DECLARE v_ids uuid[];
BEGIN
  v_ids := smarter_private.sp_counted_club_ids();
  -- Every club is on exactly one side. A copy of the schema with no clubs in it passes with none.
  IF v_ids IS NULL OR EXISTS (SELECT 1 FROM public.clubs c
       WHERE NOT EXISTS (SELECT 1 FROM public.unions u WHERE u.id = c.id)
         AND (c.id = ANY(v_ids)) = coalesce(public.fn_ca_is_fixture_account(c.owner_id), false)) THEN
    RAISE EXCEPTION 'DAILY_TEST_CLUBS: the counted clubs are not the real ones';
  END IF;
  -- The stuck-Horse figure and its run rule (20261215) are still in the text.
  IF position('max_degraded_run' IN pg_get_functiondef('public.fn_sp_daily_metrics_compute(date)'::regprocedure)) = 0 THEN
    RAISE EXCEPTION 'DAILY_TEST_CLUBS: the stuck Horse measurement was lost';
  END IF;
END $probe$;

COMMIT;
