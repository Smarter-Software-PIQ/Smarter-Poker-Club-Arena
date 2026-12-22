-- 20261222161221_an_ordinary_pot_is_not_chip_dumping.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- TIER:         3
-- AUTHOR:       Claude (money integrity incident a2a10fe1, 2026-12-22)
-- AFFECTS:      function smarter_private.bankroll_challenge_has_chip_dumping(uuid);
--               rows: three ca_bankroll_challenge_entries ended in error.
--               No table, column, index or trigger change. No chips move.
-- IRREVERSIBLE: no (rollback below)
--
-- OWNER RULINGS: Dan, 2026-12-06: a player "caught dumping chips or receiving
--   dumped chips" loses the Bankroll Challenge. Dan, 2026-12-17: "fix this so it
--   never happens to anyone ever again". Dan, 2026-12-22: fix each alert at its
--   root cause, find the similar ones, then harden them.
--
-- WHAT FIRED: 2026-12-22 15:56 UTC, critical financial_alerts row
--   9b561ec1 (vip_signup_promo_chips): Quincy8524 paid the 1 USD VIP signup and
--   was refused the 25 promo chips as chip_dumping_disqualified.
--
-- WHAT WAS WRONG (read from rows, 2026-12-22 16:00 UTC):
--   The chip-dumping check treated every unreleased ca_promo_integrity_cases
--   row between two people as a player being caught. That table is not a
--   finding. fn_ca_promo_integrity_accept_hand writes one row per winner of
--   any cash hand in which a seat loses more than half of its promo chips, so
--   the 4x play-through can follow the chips. It is bookkeeping for an ordinary
--   pot. 220 of its 226 rows carry amount 0 and attribution evidence_only, and
--   no row has ever been released, because nothing ever reviews them.
--   Quincy8524's row is a six-seat hand with four players in the pot, won from
--   a player who put in his last 2.84 chips.
--   20261218143127 removed this for pairs with a horse. The same defect stayed
--   for two people, and became common once freeroll winnings and VIP chips were
--   paid as promo chips (20261219204119).
--   Measured: 7 of 383 real players were flagged on such a row alone, on pots
--   of 1.21 to 7.91 chips. One was refused paid VIP chips. Three had their
--   Bankroll Challenge ended as chip dumping 80 to 93 minutes after starting it.
--
-- THE RULE NOW:
--   1. A promo integrity case never counts as chip dumping, for anyone. The
--      case is still written and still moves the play-through with the chips.
--   2. A player is caught by the pair detector (collusion_tracking CHIP_DUMP
--      between two people, which needs a run of one-way pots), by an
--      anti_cheat_flags row, or by an owner disqualification. Those still
--      refuse, exactly as before. BarryWhite and nevin, the one pair whose
--      cases look like real dumping (82 and 157 chips, twice in three hours),
--      stay disqualified by their collusion_tracking row.
--   3. The three challenges ended on such a row alone are corrected to what the
--      rules say about each player as the rows stand at install:
--        Kevin698   20.75 chips, only earned credits since: back in his challenge.
--        dead8pckt  10.08 chips, two tournament buy-ins since: back in his challenge.
--        joshua198  took his last 10.15 chips to a table and lost them: 'busted'.
--      A player who has since taken a credit that ends a challenge is recorded
--      as 'transfer', and one with no chips left as 'busted'.
--   4. Quincy8524's 25 chips are paid after install through the same door the
--      payment webhook uses (fn_sp_vip_signup_promo_claim_chips), which closes
--      the alert itself. No chips move in this file.
--
-- @live-proof: position('AN_ORDINARY_POT_IS_NOT_CHIP_DUMPING_20261222' IN pg_get_functiondef('smarter_private.bankroll_challenge_has_chip_dumping(uuid)'::regprocedure)) > 0 AND position('FROM public.ca_promo_integrity_cases' IN pg_get_functiondef('smarter_private.bankroll_challenge_has_chip_dumping(uuid)'::regprocedure)) = 0
--
-- ROLLBACK (a new migration, one BEGIN/COMMIT): restore the body pinned in the
--   pre-flight from 20261218143127.
--
-- Law: tests/an-ordinary-pot-is-not-chip-dumping.law.test.ts
-- Behaviour proof: scripts/ci/test-an-ordinary-pot-is-not-chip-dumping.sh

BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '10s';

-- 1. PRE-FLIGHT: the installed body is exactly the one this file replaces.
DO $precheck$
BEGIN
  IF md5(pg_get_functiondef('smarter_private.bankroll_challenge_has_chip_dumping(uuid)'::regprocedure))
     IS DISTINCT FROM '6f3eeaa1874a4ceb98c8db0b0d156e58' THEN
    RAISE EXCEPTION 'pre-flight failed: bankroll_challenge_has_chip_dumping changed since it was read';
  END IF;
END
$precheck$;

-- 2. CAUGHT MEANS A FINDING. A HAND'S PLAY-THROUGH RECORD IS NOT ONE.
CREATE OR REPLACE FUNCTION smarter_private.bankroll_challenge_has_chip_dumping(p_user uuid)
RETURNS boolean
LANGUAGE sql
STABLE
STRICT
SET search_path = pg_catalog
AS $dumping$
  SELECT
    -- Previously disqualified for chip dumping in the Bankroll Challenge itself
    EXISTS (
      SELECT 1 FROM public.ca_bankroll_challenge_entries e
       WHERE e.user_id = p_user
         AND e.status = 'ended'
         AND e.ended_reason = 'chip_dumping'
    )
    -- Caught dumping or receiving dumped chips in collusion_tracking (player_a OR player_b)
    OR EXISTS (
      SELECT 1 FROM public.collusion_tracking ct
       WHERE (ct.player_a = p_user OR ct.player_b = p_user)
         AND ct.pattern_type = 'CHIP_DUMP'
         AND COALESCE(ct.status, 'open') IN ('open', 'reviewed', 'actioned')
         -- A_HORSE_IS_NO_ACCOMPLICE_20261218: a horse is a house player. Beating one,
         -- or losing to one, is poker, not chip dumping between two people.
         AND NOT EXISTS (
           SELECT 1 FROM public.profiles o
            WHERE o.id = CASE WHEN ct.player_a = p_user THEN ct.player_b ELSE ct.player_a END
              AND o.is_horse
         )
    )
    -- Caught chip dumping via anti_cheat_flags (open, reviewed, or actioned; not dismissed)
    OR EXISTS (
      SELECT 1 FROM public.anti_cheat_flags f
       WHERE f.player_id = p_user
         AND lower(COALESCE(f.flag_type, '')) IN ('chip_dump', 'chip_dumping')
         AND COALESCE(f.status, 'open') <> 'dismissed'
    )
    -- AN_ORDINARY_POT_IS_NOT_CHIP_DUMPING_20261222: the promo integrity case
    -- table is NOT read here. Promo play-through files a case for every winner
    -- of a hand in which a seat loses more than half of its promo chips. That
    -- is one pot of poker, never a player being caught. Do not add it back:
    -- tests/an-ordinary-pot-is-not-chip-dumping.law.test.ts.
$dumping$;

REVOKE ALL ON FUNCTION smarter_private.bankroll_challenge_has_chip_dumping(uuid) FROM PUBLIC, anon, authenticated;

-- @probe-for: smarter_private.bankroll_challenge_has_chip_dumping
DO $probe$
BEGIN
  PERFORM smarter_private.bankroll_challenge_has_chip_dumping(gen_random_uuid());
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- 3. THE THREE CHALLENGES ENDED ON AN ORDINARY POT ALONE. Each entry must still
--    be in the state that was read, and no finding may stand against the player.
--    The outcome is decided from the rows as they are at install, by the
--    challenge's own rules. A schema-only copy has none of these rows.
WITH wronged AS (
  SELECT e.user_id, e.club_id, e.ended_at,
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
     AND e.ended_detail IN ('chip_dumping_detected', 'chip_dumping_detected_on_status')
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

-- 4. POST-APPLY.
DO $postcheck$
BEGIN
  IF md5(pg_get_functiondef('smarter_private.bankroll_challenge_has_chip_dumping(uuid)'::regprocedure))
     IS DISTINCT FROM '985f51671af217306389ba3fb84063c7' THEN
    RAISE EXCEPTION 'post-image mismatch: bankroll_challenge_has_chip_dumping';
  END IF;
  IF position('AN_ORDINARY_POT_IS_NOT_CHIP_DUMPING_20261222' IN pg_get_functiondef('smarter_private.bankroll_challenge_has_chip_dumping(uuid)'::regprocedure)) = 0
     OR position('FROM public.ca_promo_integrity_cases' IN pg_get_functiondef('smarter_private.bankroll_challenge_has_chip_dumping(uuid)'::regprocedure)) > 0
     OR position('A_HORSE_IS_NO_ACCOMPLICE_20261218' IN pg_get_functiondef('smarter_private.bankroll_challenge_has_chip_dumping(uuid)'::regprocedure)) = 0 THEN
    RAISE EXCEPTION 'post-apply failed: the chip-dumping check is not the body this file installs';
  END IF;
  IF has_function_privilege('anon', 'smarter_private.bankroll_challenge_has_chip_dumping(uuid)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'smarter_private.bankroll_challenge_has_chip_dumping(uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION 'post-apply failed: the chip-dumping check is callable by a browser role';
  END IF;
END
$postcheck$;

COMMIT;
