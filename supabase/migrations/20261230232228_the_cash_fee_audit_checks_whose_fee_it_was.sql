-- The hourly cash fee audit added up each hand's credits and compared the total.
-- One player's fee credited to another, or a jackpot drop paid into another
-- club's pool, keeps the total and was read as clean. Each player's credit is now
-- compared with the split of the hand's own contributions, and each drop with the
-- pool of the game it came from. Measured 2026-12-30 over six hours of production
-- (5,103 raked hands, 4,910 drops): no hand differs, so this raises nothing today.
-- @replaces-md5: public.fn_rake_bbj_invariants(integer)=8370acdcd7e82c1fa321c60ec9fdd1b7
-- @live-proof: position('wrong_shares' in pg_get_functiondef('public.fn_rake_bbj_invariants(integer)'::regprocedure)) > 0 AND position('misplaced' in pg_get_functiondef('public.fn_rake_bbj_invariants(integer)'::regprocedure)) > 0
BEGIN;
SET LOCAL lock_timeout='2s';
SET LOCAL statement_timeout='8s';
CREATE OR REPLACE FUNCTION public.fn_rake_bbj_invariants(p_hours integer DEFAULT 2)
 RETURNS TABLE(check_name text, violations bigint, detail jsonb)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_since timestamptz := now() - make_interval(hours => GREATEST(COALESCE(p_hours, 2), 1));
  -- Rule checks: settlement is not instant, but nothing heals a broken rule.
  v_grace timestamptz := now() - interval '5 minutes';
  /* THE GRACE BELONGS TO THE WRITER, NOT TO A REPAIR SCHEDULE (2026-09-22).
     I5 and I7 used to ask the job scheduler when a repair job last ran. A
     retired job answered NULL, the fallback was now() - 2 hours, and with
     p_hours = 2 that window is empty, so I5 read zero by construction. The
     rake and the BBJ drop of an accepted hand are owed by its post-commit
     envelope, committed with the hand, and banked in one transaction by
     fn_ca_process_hand_post_commit_obligations. Five minutes is that
     writer's own bound: a hand still owed after it is I9, a hand owed by
     nothing is I7. */
  v_min_dealt integer;
  v_inelig text[];
BEGIN
  SELECT r.bbj_min_players_dealt, r.bbj_ineligible_variants INTO v_min_dealt, v_inelig
    FROM public.ca_rake_rules r WHERE r.id = 1;

  RETURN QUERY
  WITH scope AS (
    SELECT r.hand_id, r.rake_amount, COALESCE(r.bbj_contribution, 0) AS bbj,
           r.pot_size, COALESCE(jsonb_array_length(CASE WHEN jsonb_typeof(hh.players) = 'array' THEN hh.players END), r.num_players) AS num_players, r.rake_method, r.player_contributions,
           r.created_at, hh.created_at AS hand_at, hh.cash_rake_policy,
           hh.rake_amount AS taken_rake, hh.bbj_amount AS taken_bbj,
           r.id AS rake_record_id, r.club_id AS booked_club, t.union_id AS game_union,
           t.id AS tid, t.small_blind, t.big_blind, t.club_id,
           lower(COALESCE(hh.game_variant, t.game_variant::text)) AS variant,
           COALESCE(array_length(hh.community_cards, 1), 0) AS board
      FROM rake_records r
      JOIN tables t ON t.id = r.table_id
      LEFT JOIN hand_history hh ON hh.id = r.hand_id
     WHERE r.source = 'atomic_distribute_rake'
       AND r.created_at >= v_since AND r.created_at < v_grace
       AND t.tournament_id IS NULL AND r.is_tournament IS NOT TRUE
  )
  SELECT 'I1_drop_under_3_dealt'::text, count(*)::bigint,
         COALESCE(jsonb_agg(jsonb_build_object('hand', hand_id, 'n', num_players)) FILTER (WHERE true), '[]'::jsonb)
    FROM (SELECT hand_id, num_players FROM scope
           WHERE bbj > 0 AND num_players IS NOT NULL AND num_players < v_min_dealt LIMIT 20) x
  UNION ALL
  SELECT 'I2_drop_on_ineligible_variant', count(*)::bigint,
         COALESCE(jsonb_agg(jsonb_build_object('hand', hand_id, 'variant', variant)), '[]'::jsonb)
    FROM (SELECT hand_id, variant FROM scope
           WHERE bbj > 0 AND variant = ANY (v_inelig) LIMIT 20) x
  UNION ALL
  SELECT 'I3_deductions_exceed_pot', count(*)::bigint,
         COALESCE(jsonb_agg(jsonb_build_object('hand', hand_id, 'pot', pot_size, 'take', take)), '[]'::jsonb)
    FROM (SELECT hand_id, pot_size, rake_amount + bbj AS take FROM scope
           WHERE pot_size IS NOT NULL AND pot_size > 0
             AND rake_amount + bbj > pot_size + 0.001 LIMIT 20) x
  UNION ALL
  SELECT 'I4_eligible_flop_no_drop', count(*)::bigint,
         COALESCE(jsonb_agg(jsonb_build_object('hand', hand_id, 'n', num_players, 'board', board, 'expected', expected)), '[]'::jsonb)
    FROM (SELECT s.hand_id, s.num_players, s.board,
                 CASE
                   WHEN (s.cash_rake_policy ? 'bbj_rake_enabled')
                        AND (s.cash_rake_policy->>'bbj_rake_enabled')::boolean IS FALSE
                     THEN 0::numeric
                   ELSE public.fn_effective_bbj_drop(
                          s.big_blind, s.num_players, s.board >= 3,
                          CASE
                            WHEN (s.cash_rake_policy ? 'bbj_rake_enabled')
                                 AND (s.cash_rake_policy->>'bbj_rake_enabled')::boolean IS TRUE
                              THEN NULL::uuid
                            ELSE s.club_id
                          END,
                          s.tid, s.variant, s.small_blind, s.pot_size, s.rake_amount)
                 END AS expected
            FROM scope s
           WHERE s.bbj = 0 AND s.board >= 3
             AND NOT EXISTS (
                   SELECT 1 FROM public.clubs rc
                    WHERE rc.id = s.club_id
                      AND rc.lifecycle_status = 'retired')
             AND CASE
                   WHEN (s.cash_rake_policy ? 'bbj_rake_enabled')
                        AND (s.cash_rake_policy->>'bbj_rake_enabled')::boolean IS FALSE
                     THEN 0::numeric
                   ELSE public.fn_effective_bbj_drop(
                          s.big_blind, s.num_players, s.board >= 3,
                          CASE
                            WHEN (s.cash_rake_policy ? 'bbj_rake_enabled')
                                 AND (s.cash_rake_policy->>'bbj_rake_enabled')::boolean IS TRUE
                              THEN NULL::uuid
                            ELSE s.club_id
                          END,
                          s.tid, s.variant, s.small_blind, s.pot_size, s.rake_amount)
                 END > 0
           LIMIT 20) x
  UNION ALL
  SELECT 'I5_drop_not_banked_to_pool', count(*)::bigint,
         jsonb_build_object('grace_until', v_grace, 'grace_source', 'writer',
                            'owner', 'fn_ca_process_hand_post_commit_obligations',
                            'hands', COALESCE(jsonb_agg(jsonb_build_object('hand', hand_id, 'bbj', bbj,
                               'taken', taken_bbj, 'banked', banked)), '[]'::jsonb))
    FROM (SELECT s.hand_id, s.bbj, s.taken_bbj, pool.banked FROM scope s
           CROSS JOIN LATERAL (
             /* WHOSE POOL, NOT ONLY HOW MUCH (2026-12-30). A drop paid into
                another club's or union's pool balances to the cent. */
             SELECT COALESCE(sum(b.amount), 0) AS banked,
                    COALESCE(bool_or(b.club_id IS DISTINCT FROM s.booked_club
                      OR p.id IS NULL
                      OR (p.union_id IS NOT NULL AND p.union_id IS DISTINCT FROM s.game_union)
                      OR (p.union_id IS NULL AND p.club_id IS DISTINCT FROM s.booked_club)
                      OR COALESCE(b.main_portion, 0) + COALESCE(b.backup_portion, 0)
                         + COALESCE(b.promo_portion, 0) <> b.amount), false) AS misplaced
               FROM bbj_contributions b LEFT JOIN public.bbj_pools p ON p.id = b.pool_id
              WHERE b.hand_id = s.hand_id
           ) pool
           WHERE s.hand_id IS NOT NULL
             AND (pool.banked <> s.bbj OR COALESCE(s.taken_bbj, s.bbj) <> s.bbj OR pool.misplaced)
             -- A DROP WAITING IN hand_bank_obligation_pending IS OWED, NOT
             -- LOST (20261118071728); a row older than the grace is I9.
             AND NOT EXISTS (SELECT 1 FROM hand_bank_obligation_pending bp
                              WHERE bp.hand_id = s.hand_id
                                AND bp.kind = 'bbj_contribution') LIMIT 20) x
  UNION ALL
  SELECT 'I6_ledger_not_reconciled', count(*)::bigint,
         COALESCE(jsonb_agg(jsonb_build_object('hand', hand_id, 'rake', rake_amount,
            'alloc', alloc, 'posted', posted, 'player_mismatch', player_mismatch,
            'wrong_shares', wrong_shares)), '[]'::jsonb)
    FROM (SELECT s.hand_id, s.rake_amount, a.alloc, a.posted, a.player_mismatch, who.wrong_shares
            FROM scope s
            CROSS JOIN LATERAL (
              SELECT COALESCE(sum(ra.weighted_rake_credit), 0) AS alloc,
                     COALESCE(sum(ra.rake_amount), 0) AS posted,
                     bool_or(ra.rake_amount IS DISTINCT FROM ra.weighted_rake_credit
                             OR ra.rake_amount < 0) AS player_mismatch
                FROM rake_attributions ra WHERE ra.hand_id = s.hand_id
            ) a
            /* EACH PLAYER'S OWN SHARE (2026-12-30). The sums above agree when
               one player's fee is credited to another, or to somebody who was
               not in the pot. Every credit is compared with the split of the
               hand's own recorded contributions. */
            CROSS JOIN LATERAL (
              SELECT count(*) AS wrong_shares
                FROM public.fn_allocate_rake_credits(s.rake_amount, s.player_contributions, s.rake_method) e
                LEFT JOIN public.fn_allocate_rake_credits(s.bbj, s.player_contributions, s.rake_method) b
                  ON b.user_id = e.user_id
                FULL JOIN (SELECT * FROM rake_attributions ra WHERE ra.hand_id = s.hand_id) p
                  ON p.player_id = e.user_id
               WHERE e.user_id IS NULL OR p.player_id IS NULL
                  OR p.weighted_rake_credit IS DISTINCT FROM e.credit
                  OR p.eligible_contribution IS DISTINCT FROM (s.player_contributions->>e.user_id::text)::numeric
                  OR p.bbj_attributed_contribution IS DISTINCT FROM COALESCE(b.credit, 0)
            ) who
           WHERE s.rake_method = 'WEIGHTED_CONTRIBUTED' AND s.hand_id IS NOT NULL
             AND (a.alloc <> s.rake_amount OR a.posted <> s.rake_amount OR a.player_mismatch
                  OR who.wrong_shares > 0)
           LIMIT 20) x
  UNION ALL
  SELECT 'I7_raked_hand_never_banked', count(*)::bigint,
         jsonb_build_object('grace_until', v_grace, 'grace_source', 'writer',
                            'owner', 'fn_ca_process_hand_post_commit_obligations',
                            'means', 'A settled cash hand has missing or inconsistent bank evidence. Check the hand and receipts before taking action.',
                            'hands', COALESCE(jsonb_agg(jsonb_build_object('hand', id, 'rake', rake_amount,
                              'recorded', recorded, 'banked', banked)), '[]'::jsonb))
    FROM (SELECT s.hand_id AS id, COALESCE(s.taken_rake,s.rake_amount) AS rake_amount,
                 s.rake_amount AS recorded, b.amount AS banked
            FROM scope s
            LEFT JOIN public.accounting_cash_bank_receipts b ON b.rake_record_id = s.rake_record_id
           WHERE (s.taken_rake IS NOT NULL AND s.rake_amount IS DISTINCT FROM s.taken_rake)
              OR (s.hand_id IS NOT NULL AND s.rake_amount > 0 AND (b.amount IS DISTINCT FROM s.rake_amount
                  OR b.club_id IS DISTINCT FROM s.booked_club))
          UNION ALL
          SELECT hh.id, hh.rake_amount, NULL::numeric, NULL::numeric
            FROM hand_history hh
            JOIN tables t ON t.id = hh.table_id
           WHERE hh.tournament_id IS NULL AND t.tournament_id IS NULL
             AND t.club_id IS NOT NULL AND (hh.rake_amount > 0 OR hh.bbj_amount > 0)
             AND hh.created_at >= v_since
             AND hh.created_at < v_grace
             AND NOT EXISTS (SELECT 1 FROM rake_records rr WHERE rr.hand_id = hh.id)
             -- Only unlinked legacy rows may stand in for the hand ID.
             AND NOT EXISTS (SELECT 1 FROM rake_records rr2
                              LEFT JOIN public.accounting_cash_bank_receipts old_bank ON old_bank.rake_record_id=rr2.id
                              WHERE rr2.table_id = hh.table_id AND rr2.hand_id IS NULL
                                AND rr2.is_tournament IS NOT TRUE
                                AND rr2.created_at BETWEEN hh.created_at - interval '2 hours'
                                                       AND hh.created_at + interval '12 hours'
                                AND rr2.metadata->>'hand_number' = hh.hand_number::text
                             HAVING count(*) = 1 AND sum(rr2.rake_amount) = hh.rake_amount
                                AND sum(old_bank.amount) = hh.rake_amount
                                AND bool_and(old_bank.club_id = rr2.club_id)
                                AND sum(COALESCE(rr2.bbj_contribution, 0)) = COALESCE(hh.bbj_amount, 0))
             -- A DIAMOND CLUB BANKS ITS RAKE IN ca_diamond_rake_accrual, NOT
             -- rake_records (2026-10-08). The post-commit consumer refuses chip
             -- obligations on a diamond hand (diamond_hand_has_chip_obligations),
             -- so such a hand never has a rake_records row. It is banked when its
             -- accrual rows sum to exactly the hand's rake; anything less stays I7.
             AND NOT EXISTS (SELECT 1 FROM clubs dc
                              WHERE dc.id = t.club_id
                                AND dc.asset = 'diamonds'
                                AND (SELECT COALESCE(sum(a.amount), 0)
                                       FROM ca_diamond_rake_accrual a
                                      WHERE a.table_id = hh.table_id
                                        AND a.hand_number = hh.hand_number
                                        AND a.kind = 'rake') = hh.rake_amount)
             AND NOT EXISTS (SELECT 1 FROM hand_atomic_commits c
                              WHERE c.hand_id = hh.id
                                AND c.post_commit_payload IS NOT NULL
                                AND c.post_commit_completed_at IS NULL)
             -- A RAKE WAITING IN cash_rake_pending IS OWED, NOT LOST (20261118):
             -- the completed envelope stored it there and the hand's projection
             -- continuation banks it. A row older than the grace is I9.
             AND NOT EXISTS (SELECT 1 FROM cash_rake_pending rp WHERE rp.hand_id = hh.id)
             AND NOT EXISTS (SELECT 1 FROM hand_bank_obligation_pending bp
                              WHERE bp.hand_id = hh.id AND bp.kind = 'bbj_contribution'
                                AND COALESCE(hh.rake_amount,0) = 0)
           LIMIT 20) x
  UNION ALL
  SELECT 'I9_rake_owed_by_a_pending_envelope', count(*)::bigint,
         jsonb_build_object('grace_until', v_grace,
                            'owner', 'fn_ca_process_hand_post_commit_obligations',
                            'means', 'an accepted hand whose post-commit envelope still owes its rake or BBJ drop more than five minutes after the hand committed. Late, not lost: the envelope is the record, and only fn_ca_process_hand_post_commit_obligations may bank it, with the contributions that attribute it. Nothing else banks it, so a hand stays here until the engine or its successor drains the envelope.',
                            'hands', COALESCE(jsonb_agg(jsonb_build_object('hand', hand_id, 'table', table_id,
                                               'hand_number', hand_number, 'committed_at', committed_at)), '[]'::jsonb))
    FROM (SELECT c.hand_id, c.table_id, c.hand_number, c.committed_at
            FROM hand_atomic_commits c
           WHERE c.post_commit_payload IS NOT NULL
             AND c.post_commit_completed_at IS NULL
             AND c.committed_at < v_grace
             AND (jsonb_typeof(c.post_commit_payload->'rake') = 'object'
                  OR jsonb_typeof(c.post_commit_payload->'bbj_contribution') = 'object')
          UNION ALL
          -- 20261118: a completed envelope's rake still waiting to be banked.
          SELECT rp.hand_id, rp.table_id, rp.hand_number, rp.created_at
            FROM cash_rake_pending rp
           WHERE rp.created_at < v_grace
          UNION ALL
          -- 20261118071728: a completed envelope's BBJ drop or insurance leg
          -- still waiting to be banked.
          -- One line per hand: a hand already listed above for its rake is not
          -- counted again.
          SELECT bp.hand_id, bp.table_id, bp.hand_number, min(bp.created_at)
            FROM hand_bank_obligation_pending bp
           WHERE bp.created_at < v_grace
             AND NOT EXISTS (SELECT 1 FROM cash_rake_pending rp
                              WHERE rp.hand_id = bp.hand_id AND rp.created_at < v_grace)
           GROUP BY 1, 2, 3
           ORDER BY 4
           LIMIT 20) x
  UNION ALL
  /* I8: HOW LATE THE LIVE PATH BANKED. A measurement beside the two alarms:
     I7 says a raked hand is owed by nothing, I9 says an envelope still owes
     it, and I8 counts the hands whose rake landed more than five minutes after
     the hand. It carries violations 0 on purpose: lateness that has already
     resolved is read, not paged on. */
  SELECT 'I8_rake_banked_late', 0::bigint,
         jsonb_build_object(
           'hands', (SELECT count(*) FROM scope s
                      WHERE s.hand_at IS NOT NULL
                        AND s.created_at - s.hand_at > interval '5 minutes'),
           'chips', (SELECT COALESCE(round(sum(s.rake_amount), 2), 0) FROM scope s
                      WHERE s.hand_at IS NOT NULL
                        AND s.created_at - s.hand_at > interval '5 minutes'),
           'window_hours', p_hours,
           'means', 'rake banked more than five minutes after its hand was recorded: an envelope that completed late. Counted here, never raised.',
           'raises', 'never - this is a measurement, not an alarm. I7 and I9 are the alarms.');
END $function$;
REVOKE ALL ON FUNCTION public.fn_rake_bbj_invariants(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_rake_bbj_invariants(integer) TO service_role;
-- @probe-for: public.fn_rake_bbj_invariants
DO $probe$
BEGIN
  PERFORM * FROM public.fn_rake_bbj_invariants(1);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;
COMMIT;
