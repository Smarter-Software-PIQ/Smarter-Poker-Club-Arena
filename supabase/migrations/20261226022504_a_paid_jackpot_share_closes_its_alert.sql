-- 20261226022504_a_paid_jackpot_share_closes_its_alert.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- A PAID JACKPOT SHARE CLOSES ITS ALERT, AND A DISPOSED HAND CLOSES ITS ECHO
--
-- WHY THEY STAYED OPEN.
--  1. processBBJPayout.share_parked (34a20141, 2026-12-03 2:07 PM Chicago) said
--     a player was owed 35.42 jackpot chips. The share was paid 39 minutes later
--     (bbj_unclaimed_shares.paid_at, payout 2889ef5a) and the alert stayed open
--     for three weeks, still saying the player was owed: no branch of
--     smarter_private.financial_alerts_proven_over reads a parked share, though
--     the engine and bbj_credit_one_recipient (bbj_share_parked) both raise one.
--  2. drift_incident:financial_alerts:postHandTasks.hand_history_failed
--     (282ab5db, critical, 2026-11-30) outlived its parent. The parent
--     (ef7dbbb9, hand #61500474) was closed by hand on 2026-12-22 on the
--     disposition row, in words that do not start with 'verified', so the echo
--     rule never accepted it.
--
-- THE FIX, inside the existing evidence resolver (no new job, no new timer):
--  (g) a parked-share alert closes only when EVERY share it names has a paid
--      bbj_unclaimed_shares row AND a bbj_payout_recipients row of the same
--      amount. One unpaid share keeps it open.
--  (d) an echo of a hand_history_failed alert that was closed by hand also closes
--      when the hand itself proves it: hand_submission_dispositions says disposed
--      with no submission, and hand_history has no row for the hand.
-- No chips move. Nothing but alert rows changes, on the resolver's next run.
--
-- Proof on real PostgreSQL: tests/unit/aPaidJackpotShareClosesItsAlert.pg.test.ts.
--
-- @live-proof: (SELECT md5(pg_get_functiondef('smarter_private.financial_alerts_proven_over(boolean,integer)'::regprocedure)) = '544ae1e3f8f87507055ae603631a322d')

BEGIN;

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '10s';
SET LOCAL timezone = 'UTC';

DO $edit$
DECLARE
  v_fn regprocedure := 'smarter_private.financial_alerts_proven_over(boolean,integer)'::regprocedure;
  v_def text := pg_get_functiondef(v_fn);
  v_old text[] := ARRAY[
$o0$--       row remains for that hand.
$o0$,
$o1$   END evidence
  FROM public.financial_alerts a$o1$,
$o2$'processBBJPayout.exhausted','FeeReconciler.exhausted')
 ) s$o2$,
$o3$      ELSE 'verified: re-measured at '$o3$,
$o4$   AND ((p.resolved IS TRUE AND (p.resolution ILIKE 'verified%' OR p.resolution ILIKE 're-measured%')) OR p.id=ANY(v_ids))$o4$,
$o5$AND p.id::text=a.context->>'alert_id' AND p.resolved IS TRUE
    AND (p.resolution ILIKE 'verified%' OR p.resolution ILIKE 're-measured%')
   RETURNING a.id)$o5$
  ];
  v_new text[] := ARRAY[
$n0$--       row remains for that hand;
--   (g) processBBJPayout.share_parked and bbj_share_parked: every share the
--       alert names has a paid bbj_unclaimed_shares row and a recipient row of
--       the same amount (2026-12-25). One unpaid share keeps the alert open.
$n0$,
$n1$   -- (g) a parked jackpot share: every share the alert names has since been paid.
   WHEN a.source='processBBJPayout.share_parked'
    AND a.context->>'tableId' ~ c_uuid AND a.context->>'handNumber' ~ c_uint
    AND jsonb_typeof(a.context->'parked')='array' THEN (
    SELECT jsonb_build_object('kind','bbj_share_paid','payout_id',p.id,'table_id',p.table_id,'hand_number',p.hand_number,
      'shares',n.named,'paid_at',n.paid_at)
     FROM public.bbj_payouts p CROSS JOIN LATERAL (
      SELECT count(*) named,count(r.user_id) paid,max(u.paid_at) paid_at FROM jsonb_array_elements(a.context->'parked') e(share)
       LEFT JOIN public.bbj_unclaimed_shares u ON u.payout_id=p.id AND u.user_id::text=e.share->>'userId'
        AND to_jsonb(u.amount)=e.share->'amount' AND u.paid_at IS NOT NULL
       LEFT JOIN public.bbj_payout_recipients r ON r.payout_id=u.payout_id AND r.user_id=u.user_id AND r.amount=u.amount) n
     WHERE p.table_id=(a.context->>'tableId')::uuid AND p.hand_number=(a.context->>'handNumber')::bigint
      AND n.named>0 AND n.paid=n.named ORDER BY p.created_at DESC LIMIT 1)
   WHEN a.source='bbj_share_parked' AND a.context->>'payout_id' ~ c_uuid AND a.context->>'user_id' ~ c_uuid THEN (
    SELECT jsonb_build_object('kind','bbj_share_paid','payout_id',u.payout_id,'table_id',u.table_id,'shares',1,'paid_at',u.paid_at)
     FROM public.bbj_unclaimed_shares u JOIN public.bbj_payout_recipients r ON r.payout_id=u.payout_id AND r.user_id=u.user_id AND r.amount=u.amount
     WHERE u.payout_id=(a.context->>'payout_id')::uuid AND u.user_id=(a.context->>'user_id')::uuid
      AND u.paid_at IS NOT NULL ORDER BY u.paid_at DESC LIMIT 1)
   END evidence
  FROM public.financial_alerts a$n1$,
$n2$'processBBJPayout.exhausted','FeeReconciler.exhausted',
     'processBBJPayout.share_parked','bbj_share_parked')
 ) s$n2$,
$n3$      WHEN 'bbj_share_paid' THEN 'verified: every parked jackpot share this alert names ('||(x.evidence->>'shares')||') was paid by '
       ||(x.evidence->>'paid_at')||' under payout '||(x.evidence->>'payout_id')||', with a recipient row of the same amount.'
      ELSE 'verified: re-measured at '$n3$,
$n4$   AND ((p.resolved IS TRUE AND (p.resolution ILIKE 'verified%' OR p.resolution ILIKE 're-measured%')) OR p.id=ANY(v_ids)
    -- A hand alert closed by hand carries its own words, not a verdict prefix:
    -- the disposition row and the absent hand are the evidence.
    OR CASE WHEN p.resolved IS TRUE AND p.source='postHandTasks.hand_history_failed'
      AND p.context->>'table_id' ~ c_uuid AND p.context->>'hand_number' ~ c_uint THEN
       EXISTS(SELECT 1 FROM smarter_private.hand_submission_dispositions d WHERE d.table_id=(p.context->>'table_id')::uuid
        AND d.hand_number=(p.context->>'hand_number')::bigint AND d.disposition='disposed' AND d.submission_id IS NULL)
       AND NOT EXISTS(SELECT 1 FROM public.hand_history h WHERE h.table_id=(p.context->>'table_id')::uuid
        AND h.hand_number=(p.context->>'hand_number')::bigint)
      ELSE false END)$n4$,
$n5$AND p.id::text=a.context->>'alert_id' AND p.resolved IS TRUE
   RETURNING a.id)$n5$
  ];
  i integer;
BEGIN
  IF md5(v_def) IS DISTINCT FROM '3864bdeea6cd29ea317fe46fac63a544' THEN
    RAISE EXCEPTION 'preimage of smarter_private.financial_alerts_proven_over changed (got %): re-read before editing', md5(v_def)
      USING ERRCODE = '55000';
  END IF;
  FOR i IN 1..array_length(v_old, 1) LOOP
    IF (length(v_def) - length(replace(v_def, v_old[i], ''))) / length(v_old[i]) <> 1 THEN
      RAISE EXCEPTION 'smarter_private.financial_alerts_proven_over must hold edit % exactly once', i
        USING ERRCODE = '55000';
    END IF;
    v_def := replace(v_def, v_old[i], v_new[i]);
  END LOOP;
  EXECUTE v_def;
  IF md5(pg_get_functiondef(v_fn)) IS DISTINCT FROM '544ae1e3f8f87507055ae603631a322d' THEN
    RAISE EXCEPTION 'post-image of smarter_private.financial_alerts_proven_over is not the qualified body (got %)', md5(pg_get_functiondef(v_fn))
      USING ERRCODE = '55000';
  END IF;
END
$edit$;

REVOKE ALL ON FUNCTION smarter_private.financial_alerts_proven_over(boolean,integer) FROM PUBLIC, anon, authenticated, service_role;

-- @probe-for: smarter_private.financial_alerts_proven_over
DO $probe$
DECLARE v_r jsonb;
BEGIN
  v_r := smarter_private.financial_alerts_proven_over(false, 1);
  IF v_r IS NULL OR NOT (v_r ? 'proven_over') OR NOT (v_r ? 'echoes_closed') THEN
    RAISE EXCEPTION 'probe expected proven_over summary jsonb, got %', v_r USING ERRCODE = '55000';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
