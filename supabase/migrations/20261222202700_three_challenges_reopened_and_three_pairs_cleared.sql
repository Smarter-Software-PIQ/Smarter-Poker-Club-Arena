-- 20261222202700_three_challenges_reopened_and_three_pairs_cleared.sql
--
-- TIER:         3
-- AUTHOR:       Claude (owner instruction, 2026-12-22)
-- AFFECTS:      rows only: three ca_bankroll_challenge_entries and three
--               collusion_tracking rows. No table, column, index, function or
--               trigger change. No chips and no Diamonds move.
-- IRREVERSIBLE: no (rollback below)
--
-- OWNER INSTRUCTION: Dan, 2026-12-22 14:16 Chicago: "YES OPEN THE BANK ROLL
--   CHALLENGES. YES CLEAR THE OPEN FLAGS", in answer to the three challenges
--   and the three open pairs named below.
--
-- 1. THE CHALLENGES. Kevin698, dead8pckt and joshua198 had their Bankroll
--    Challenge ended as chip_dumping 80 to 93 minutes after starting it, on a
--    routine evidence-only promo record of an ordinary pot. 20261222170143
--    stopped such a record from counting. The entries themselves still say
--    chip_dumping, which also keeps refusing the players every promo.
--    Each entry is corrected to what the challenge's own rules say about the
--    player from the rows at install (read-only dry run, 14:20 Chicago):
--      Kevin698   20.75 chips, only earned credits since: active again.
--      dead8pckt  10.08 chips, two tournament buy-ins since: active again.
--      joshua198  took his last 10.15 chips to a table and lost them: busted.
--    A credit that ends a challenge ('transfer') is honoured the same way. An
--    entry is left alone if a chip-dumping finding stands against its player.
--    Start time and the 45-day limit are unchanged.
--
-- 2. THE PAIRS. The three open CHIP_DUMP rows between two people (burls and
--    kingfish, Papa and Mason, BarryWhite and nevin) are cleared, not deleted.
--    Only these three rows by id: a new finding on any of them still counts.
--
-- @live-proof: NOT EXISTS (SELECT 1 FROM public.collusion_tracking ct WHERE ct.id IN ('30a99f86-6ab1-4db0-8271-8cd6771bdcd6', '33bc61f9-a53b-4afa-8b34-9f1ab7c33ed8', '261a502f-1241-40fa-b7b2-c008fac2d8f0') AND ct.status <> 'cleared')
--
-- ROLLBACK (a new migration, one BEGIN/COMMIT): set the three pairs back to
--   'open' and the two active entries back to ended / chip_dumping.

BEGIN;
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '8s';

-- 1. Clear the three pairs the owner named.
UPDATE public.collusion_tracking ct
   SET status = 'cleared',
       reviewed_at = clock_timestamp(),
       notes = 'Cleared by owner instruction 2026-12-22 (Dan).',
       updated_at = clock_timestamp()
 WHERE ct.id IN ('30a99f86-6ab1-4db0-8271-8cd6771bdcd6',
                 '33bc61f9-a53b-4afa-8b34-9f1ab7c33ed8',
                 '261a502f-1241-40fa-b7b2-c008fac2d8f0')
   AND ct.status <> 'cleared';

-- 2. Correct the three challenges. A schema-only copy has none of these rows.
WITH wronged AS (
  SELECT e.user_id,
         COALESCE((SELECT cm.chip_balance FROM public.club_members cm
                    WHERE cm.club_id = e.club_id AND cm.user_id = e.user_id), 0) AS balance,
         EXISTS (SELECT 1 FROM public.table_seats s
                  WHERE s.user_id = e.user_id AND s.left_at IS NULL AND COALESCE(s.stack, 0) > 0)
           OR EXISTS (SELECT 1 FROM public.tournament_players tp
                       WHERE tp.user_id = e.user_id AND tp.status IN ('registered', 'playing')) AS in_play,
         EXISTS (SELECT 1 FROM public.chip_ledger l
                  WHERE l.to_entity_id = e.user_id
                    AND l.to_type IN ('player_wallet', 'promo_wallet')
                    AND l.status = 'posted'
                    AND l.created_at > e.ended_at
                    AND NOT (l.club_id = e.club_id
                             AND smarter_private.bankroll_challenge_is_vip_signup_chip_credit(
                                   e.user_id, e.club_id, l.from_type, l.from_entity_id, l.to_type,
                                   l.category, l.amount,
                                   COALESCE(l.correlation_id::text, l.metadata ->> 'op_id', '')))
                    AND (l.to_type = 'promo_wallet'
                         OR NOT smarter_private.bankroll_challenge_earned_credit(l.from_type, l.category))) AS took_a_transfer
    FROM public.ca_bankroll_challenge_entries e
   WHERE e.user_id IN ('8f839331-b3cd-4d7c-bde2-e67cd5172f2d',
                       '81cf9e9b-b777-4683-85fa-978dce6ecd00',
                       'dccf7734-51a4-45c9-90a8-93bc41a5685d')
     AND e.status = 'ended'
     AND e.ended_reason = 'chip_dumping'
     AND e.ended_at >= '2026-12-22 02:00:00+00'
     AND e.ended_at <  '2026-12-22 10:00:00+00'
     AND NOT EXISTS (
       SELECT 1 FROM public.collusion_tracking ct
        WHERE (ct.player_a = e.user_id OR ct.player_b = e.user_id)
          AND ct.pattern_type = 'CHIP_DUMP'
          AND COALESCE(ct.status, 'open') IN ('open', 'reviewed', 'actioned')
          AND NOT EXISTS (
            SELECT 1 FROM public.profiles o
             WHERE o.id = CASE WHEN ct.player_a = e.user_id THEN ct.player_b ELSE ct.player_a END
               AND o.is_horse))
     AND NOT EXISTS (
       SELECT 1 FROM public.anti_cheat_flags f
        WHERE f.player_id = e.user_id
          AND lower(COALESCE(f.flag_type, '')) IN ('chip_dump', 'chip_dumping')
          AND COALESCE(f.status, 'open') <> 'dismissed')
)
UPDATE public.ca_bankroll_challenge_entries e
   SET status = CASE WHEN w.took_a_transfer OR (w.balance <= 0 AND NOT w.in_play) THEN 'ended' ELSE 'active' END,
       ended_reason = CASE WHEN w.took_a_transfer THEN 'transfer'
                           WHEN w.balance <= 0 AND NOT w.in_play THEN 'busted'
                           ELSE NULL END,
       ended_detail = CASE WHEN w.took_a_transfer OR (w.balance <= 0 AND NOT w.in_play)
                           THEN 'corrected 2026-12-22: was chip_dumping on an ordinary pot'
                           ELSE NULL END,
       ended_at = CASE WHEN w.took_a_transfer OR (w.balance <= 0 AND NOT w.in_play) THEN e.ended_at ELSE NULL END,
       peak_balance = GREATEST(e.peak_balance, w.balance),
       updated_at = clock_timestamp()
  FROM wronged w
 WHERE e.user_id = w.user_id;

-- 3. POST-APPLY: the three pairs are closed.
DO $postcheck$
BEGIN
  IF EXISTS (SELECT 1 FROM public.collusion_tracking ct
              WHERE ct.id IN ('30a99f86-6ab1-4db0-8271-8cd6771bdcd6',
                              '33bc61f9-a53b-4afa-8b34-9f1ab7c33ed8',
                              '261a502f-1241-40fa-b7b2-c008fac2d8f0')
                AND ct.status <> 'cleared') THEN
    RAISE EXCEPTION 'post-apply failed: a pair the owner cleared is still open';
  END IF;
END
$postcheck$;

COMMIT;
