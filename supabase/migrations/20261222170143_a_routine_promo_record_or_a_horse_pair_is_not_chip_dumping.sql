-- ═══════════════════════════════════════════════════════════════════════
-- 20261222170143_a_routine_promo_record_or_a_horse_pair_is_not_chip_dumping.sql
-- ═══════════════════════════════════════════════════════════════════════
-- TIER:         3
-- AUTHOR:       Claude (chip-dumping rule and Horse ruling, 2026-12-22)
-- AFFECTS:      functions smarter_private.bankroll_challenge_has_chip_dumping(uuid) (replaced),
--               smarter_private.collusion_close_horse_pairs(text[],integer,integer),
--               smarter_private.collusion_flag_names_a_horse(uuid,text),
--               smarter_private.collusion_tracking_refuses_a_horse_pair(),
--               smarter_private.anti_cheat_flags_skip_a_horse_collusion_flag() (new);
--               triggers a_horse_pair_is_never_collusion on public.collusion_tracking and
--               a_horse_is_never_a_collusion_flag on public.anti_cheat_flags (new);
--               rows: open collusion_tracking rows whose pair includes a Horse are closed
--               (status cleared, with the reason), open collusion flags that name a Horse
--               are dismissed, and one player's (Quincy8524) two VIP signup receipts record
--               the 25 chips the owner paid by hand. No chips move. No table or column change.
-- IRREVERSIBLE: no (rollback below)
--
-- OWNER RULINGS (Dan, 2026-12-22): "there can never be collusion if its against a
--   horse" and, for Quincy8524's refused 25 VIP signup chips, "ILL PAY QUINCY MYSELF NOW".
--
-- WHAT HAPPENED: Quincy8524 paid the 1 USD VIP signup at 15:56 UTC on 2026-12-22. The
--   500 Diamonds landed; the 25 promo chips were refused as chip_dumping_disqualified.
--   His only record against another person was one six-handed hand in which another
--   player went all in for 2.84 promo chips and he called and won.
--
-- HOW IT BROKE: 20261206184148 made any unreleased ca_promo_integrity_cases row a
--   chip-dumping disqualification and, in the same file, put that check in front
--   of the 25 signup chips (fn_ca_signup_bonus), the Bankroll Challenge and its
--   bonus. fn_ca_promo_integrity_accept_hand writes one of those rows for every
--   winner of a hand in which a player lost more than half of their promo chips.
--   When the hand is not strictly heads-up it can attribute nothing, so it writes
--   attribution 'evidence_only' with amount 0 and holds no chips: a bookkeeping
--   record of an ordinary pot, not a finding. 20261214191500 added the check to
--   VIP renewal chips and 20261218024339 kept it on the paid VIP signup.
--   20261218143127 excused pairs whose other player is a Horse, which left every
--   multi-way pot between two people still disqualifying both of them. On
--   2026-12-22 that blocked four real players and ended three Bankroll Challenges.
--
-- THE RULE NOW (A_ROUTINE_RECORD_IS_NOT_A_FINDING_20261222): a promo integrity case
--   counts as chip dumping only when all of these hold: it is unreleased; the hand
--   was strictly heads-up, so the promo chips that moved are proven (attribution
--   'provable_heads_up_lower_bound'); the proven amount is above zero; and both
--   players are people. An 'evidence_only' or zero-amount record never disqualifies
--   anyone. Unchanged: an ended chip_dumping Bankroll Challenge entry, an open,
--   reviewed or actioned CHIP_DUMP pair between two people, and an undismissed
--   chip_dump flag still disqualify.
--
-- THE HORSE RULING: a Horse is a house player. A pair that includes a Horse is
--   never recorded as collusion or chip dumping. The half-hourly workers scan
--   (smarter-poker-workers, src/routes/collusion-scan.ts) files every pair it finds;
--   426,000 of the open rows it wrote name a Horse. The table now refuses such a
--   row itself: an insert is skipped (the scan's other rows still land), and an
--   update that would reopen one is an error. The same holds for a collusion flag
--   in anti_cheat_flags that names a Horse. Existing rows are closed, not deleted.
--
-- QUINCY8524: the owner sent his 25 chips by hand (chip_ledger
--   d1eeb800-43b7-4da7-b896-b7a20df6dcd8, 16:55 UTC). His award still read
--   chip_dumping_disqualified, so once the rule above is installed every retry
--   path (the status page, a club join, a phone verification, a webhook replay, a
--   claim) would have paid him a second 25. Both receipts are written first, by
--   the same mechanism 20261218024339 used for Capalot, so no path pays him twice.
--
-- @bounded-backfill: collusion_tracking is closed by one time-boxed, row-capped call (60,000 rows, 4.5 s); what is left stays open, is ignored by the rule, and is closed by a later bounded call.
-- @live-proof: position('A_ROUTINE_RECORD_IS_NOT_A_FINDING_20261222' IN pg_get_functiondef('smarter_private.bankroll_challenge_has_chip_dumping(uuid)'::regprocedure)) > 0 AND EXISTS (SELECT 1 FROM pg_trigger t WHERE t.tgrelid = 'public.collusion_tracking'::regclass AND t.tgname = 'a_horse_pair_is_never_collusion' AND t.tgenabled = 'O') AND EXISTS (SELECT 1 FROM pg_trigger t WHERE t.tgrelid = 'public.anti_cheat_flags'::regclass AND t.tgname = 'a_horse_is_never_a_collusion_flag' AND t.tgenabled = 'O')
--
-- ROLLBACK (a new migration, one BEGIN/COMMIT): drop the two triggers and the four
--   new functions, and restore bankroll_challenge_has_chip_dumping from
--   20261218143127. Leave the closed rows closed and Quincy8524's receipts as
--   they are: the owner paid him.
-- ═══════════════════════════════════════════════════════════════════════

BEGIN;
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '8s';

-- 1. PRE-FLIGHT: the installed check is exactly the one this file replaces.
DO $precheck$
BEGIN
  IF md5(pg_get_functiondef('smarter_private.bankroll_challenge_has_chip_dumping(uuid)'::regprocedure))
     IS DISTINCT FROM '6f3eeaa1874a4ceb98c8db0b0d156e58' THEN
    RAISE EXCEPTION 'pre-flight failed: bankroll_challenge_has_chip_dumping changed since it was read';
  END IF;
END
$precheck$;

-- 2. QUINCY8524 FIRST: the owner paid his 25 chips by hand. Record it on both
--    receipts before the rule changes, so no path (claim, status page, club join,
--    phone verification, webhook replay) can pay him again. Written only where the
--    owner's payment exists (production); a schema-only copy has no player rows.
DO $quincy$
DECLARE
  v_user   constant uuid := '85326e8f-65f1-4f85-ba99-083b165b3f8c';
  v_ledger constant uuid := 'd1eeb800-43b7-4da7-b896-b7a20df6dcd8';
  v_club   constant uuid := 'a41434bb-8d0c-400a-8f0d-e8b3d65afed4';
  v_award  record;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.chip_ledger l
                  WHERE l.id = v_ledger AND l.to_entity_id = v_user AND l.amount = 25
                    AND l.club_id = v_club AND l.status = 'posted') THEN
    RETURN;
  END IF;
  SELECT a.chips_status, a.chips_detail, a.diamonds_status, a.stripe_invoice_id, a.reversed_at
    INTO v_award
    FROM public.vip_signup_promo_awards a
   WHERE a.user_id = v_user
     FOR UPDATE;
  IF NOT FOUND OR v_award.reversed_at IS NOT NULL OR v_award.chips_status = 'granted' THEN
    RETURN;
  END IF;
  -- The platform's own receipt writer: marks the award granted and closes the
  -- open vip_signup_promo_chips alert for this player.
  PERFORM smarter_private.vip_signup_promo_note_chips(
    v_user,
    jsonb_build_object('success', true, 'status', 'granted_by_owner', 'amount', 25,
                       'chip_ledger_id', v_ledger, 'club_id', v_club,
                       'refused_before', v_award.chips_detail));
  INSERT INTO public.sp_signup_welcome_back_awards AS a
    (user_id, signed_up_at, status, amount, union_id, club_id, op_id, awarded_at, last_error)
  SELECT v_user, h.created_at, 'awarded', 25, 'fade0000-0000-0000-0000-000000000001',
         v_club, md5('kingfish-signup-bonus:' || v_user::text)::uuid, l.created_at, NULL
    FROM smarter_private.sp_real_humans h, public.chip_ledger l
   WHERE h.id = v_user AND l.id = v_ledger
  ON CONFLICT (user_id) DO NOTHING;
  -- The payment alert for the same invoice closes the way a normal claim closes
  -- it. A refusal here must not stop the receipts above from being written.
  IF v_award.diamonds_status = 'granted' THEN
    BEGIN
      PERFORM smarter_private.vip_resolve_paid_invoice_alert(v_award.stripe_invoice_id);
    EXCEPTION WHEN OTHERS THEN
      RAISE NOTICE 'vip_resolve_paid_invoice_alert did not run: %', SQLERRM;
    END;
  END IF;
END
$quincy$;

-- 3. THE RULE.
CREATE OR REPLACE FUNCTION smarter_private.bankroll_challenge_has_chip_dumping(p_user uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE STRICT
 SET search_path TO 'pg_catalog'
AS $function$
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
    -- Caught dumping (source_user_id) or receiving dumped chips (recipient_id)
    -- in an unreleased promo integrity case.
    -- A_ROUTINE_RECORD_IS_NOT_A_FINDING_20261222: only a proven case counts. The hand
    -- was strictly heads-up (attribution provable_heads_up_lower_bound) and the promo
    -- chips proven to have moved are above zero. An evidence_only, zero-amount record
    -- says only that promo chips changed hands in an ordinary pot.
    OR EXISTS (
      SELECT 1 FROM public.ca_promo_integrity_cases c
       WHERE (c.source_user_id = p_user OR c.recipient_id = p_user)
         AND c.amount > 0
         AND c.evidence ->> 'attribution' = 'provable_heads_up_lower_bound'
         AND NOT EXISTS (
           SELECT 1 FROM public.ca_promo_integrity_releases r
            WHERE r.case_id = c.id
         )
         AND NOT EXISTS (
           SELECT 1 FROM public.profiles o
            WHERE o.id = CASE WHEN c.source_user_id = p_user THEN c.recipient_id ELSE c.source_user_id END
              AND o.is_horse
         )
    )
$function$;

REVOKE ALL ON FUNCTION smarter_private.bankroll_challenge_has_chip_dumping(uuid) FROM PUBLIC, anon, authenticated;

-- @probe-for: smarter_private.bankroll_challenge_has_chip_dumping
DO $probe$
BEGIN
  PERFORM smarter_private.bankroll_challenge_has_chip_dumping(gen_random_uuid());
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- PROOF, on fixtures that are always undone: a routine record disqualifies
-- nobody, a proven case between two people disqualifies both, and a release
-- clears it. Any other outcome rolls the whole migration back.
DO $proof$
DECLARE
  v_loser  constant uuid := gen_random_uuid();
  v_winner constant uuid := gen_random_uuid();
  v_club   constant uuid := gen_random_uuid();
  v_case   uuid;
BEGIN
  INSERT INTO public.ca_promo_integrity_cases
    (hand_id, source_club_id, source_user_id, club_id, recipient_id, amount, evidence)
  VALUES (gen_random_uuid(), v_club, v_loser, v_club, v_winner, 0,
          jsonb_build_object('version', 1, 'attribution', 'evidence_only'));
  IF smarter_private.bankroll_challenge_has_chip_dumping(v_loser)
     OR smarter_private.bankroll_challenge_has_chip_dumping(v_winner) THEN
    RAISE EXCEPTION 'proof failed: a routine evidence-only record disqualified a player';
  END IF;
  INSERT INTO public.ca_promo_integrity_cases
    (hand_id, source_club_id, source_user_id, club_id, recipient_id, amount, evidence)
  VALUES (gen_random_uuid(), v_club, v_loser, v_club, v_winner, 0,
          jsonb_build_object('version', 1, 'attribution', 'provable_heads_up_lower_bound'));
  IF smarter_private.bankroll_challenge_has_chip_dumping(v_loser) THEN
    RAISE EXCEPTION 'proof failed: a zero-amount record disqualified a player';
  END IF;
  INSERT INTO public.ca_promo_integrity_cases
    (hand_id, source_club_id, source_user_id, club_id, recipient_id, amount, evidence)
  VALUES (gen_random_uuid(), v_club, v_loser, v_club, v_winner, 12.5,
          jsonb_build_object('version', 1, 'attribution', 'provable_heads_up_lower_bound'))
  RETURNING id INTO v_case;
  IF NOT smarter_private.bankroll_challenge_has_chip_dumping(v_loser)
     OR NOT smarter_private.bankroll_challenge_has_chip_dumping(v_winner) THEN
    RAISE EXCEPTION 'proof failed: a proven case between two people no longer counts';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END
$proof$;

-- 4. CLOSE THE HORSE ROWS, bounded. One pass over the table, closed 2,000 at a
--    time, stopping at the row cap or the time box, whichever comes first. A row
--    is closed, never deleted: the history stays readable.
CREATE OR REPLACE FUNCTION smarter_private.collusion_close_horse_pairs(
  p_patterns text[], p_max_rows integer, p_budget_ms integer)
 RETURNS integer
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog'
AS $close$
DECLARE
  v_started constant timestamptz := clock_timestamp();
  v_budget  constant interval := make_interval(secs => LEAST(GREATEST(COALESCE(p_budget_ms, 0), 0), 60000) / 1000.0);
  v_cap     constant integer := LEAST(GREATEST(COALESCE(p_max_rows, 0), 0), 500000);
  v_note    constant text := 'Closed by owner ruling 2026-12-22: a Horse is a house player, so a pair that includes a Horse is never collusion or chip dumping.';
  v_ids     uuid[] := ARRAY[]::uuid[];
  v_closed  integer := 0;
  r         record;
BEGIN
  IF p_patterns IS NULL OR cardinality(p_patterns) = 0 OR v_cap = 0 THEN
    RETURN 0;
  END IF;
  FOR r IN
    SELECT ct.id
      FROM public.collusion_tracking ct
     WHERE ct.status = 'open'
       AND ct.pattern_type = ANY (p_patterns)
       AND EXISTS (SELECT 1 FROM public.profiles o
                    WHERE o.id IN (ct.player_a, ct.player_b) AND o.is_horse)
  LOOP
    v_ids := v_ids || r.id;
    IF cardinality(v_ids) >= 2000 OR v_closed + cardinality(v_ids) >= v_cap THEN
      UPDATE public.collusion_tracking ct
         SET status = 'cleared', reviewed_at = now(), notes = v_note, updated_at = now()
       WHERE ct.id = ANY (v_ids) AND ct.status = 'open';
      v_closed := v_closed + cardinality(v_ids);
      v_ids := ARRAY[]::uuid[];
      EXIT WHEN v_closed >= v_cap OR clock_timestamp() - v_started >= v_budget;
    END IF;
  END LOOP;
  IF cardinality(v_ids) > 0 THEN
    UPDATE public.collusion_tracking ct
       SET status = 'cleared', reviewed_at = now(), notes = v_note, updated_at = now()
     WHERE ct.id = ANY (v_ids) AND ct.status = 'open';
    v_closed := v_closed + cardinality(v_ids);
  END IF;
  RETURN v_closed;
END
$close$;

REVOKE ALL ON FUNCTION smarter_private.collusion_close_horse_pairs(text[],integer,integer) FROM PUBLIC, anon, authenticated;

-- The chip-dumping, soft-play and win-rate rows first: 45,626 rows on 2026-12-22.
DO $close_now$
DECLARE
  v_closed integer;
BEGIN
  v_closed := smarter_private.collusion_close_horse_pairs(
    ARRAY['CHIP_DUMP', 'SOFT_PLAY', 'WIN_RATE_ANOMALY', 'FOLD_TO_PLAYER', 'COORDINATED_SEATING', 'CONCURRENT_IP'],
    60000, 4500);
  RAISE NOTICE 'closed % collusion rows whose pair includes a Horse', v_closed;
END
$close_now$;

-- 5. THE GUARDS. A pair that includes a Horse cannot be written again.
CREATE OR REPLACE FUNCTION smarter_private.collusion_tracking_refuses_a_horse_pair()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog'
AS $guard$
BEGIN
  -- A closed row is history and stays writable.
  IF NEW.status = 'cleared' THEN
    RETURN NEW;
  END IF;
  IF EXISTS (SELECT 1 FROM public.profiles o
              WHERE o.id IN (NEW.player_a, NEW.player_b) AND o.is_horse) THEN
    IF TG_OP = 'INSERT' THEN
      -- Skipped, not refused: the scan files many pairs in one statement and
      -- the pairs between two people in it must still land.
      RETURN NULL;
    END IF;
    RAISE EXCEPTION 'a pair that includes a Horse is never collusion or chip dumping'
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$guard$;

REVOKE ALL ON FUNCTION smarter_private.collusion_tracking_refuses_a_horse_pair() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS a_horse_pair_is_never_collusion ON public.collusion_tracking;
CREATE TRIGGER a_horse_pair_is_never_collusion
  BEFORE INSERT OR UPDATE OF player_a, player_b, status ON public.collusion_tracking
  FOR EACH ROW EXECUTE FUNCTION smarter_private.collusion_tracking_refuses_a_horse_pair();

-- A collusion flag names its pair in the reason: the detector's JSON carries
-- counterparty_user_id and the review queue's tag carries the partner's id.
CREATE OR REPLACE FUNCTION smarter_private.collusion_flag_names_a_horse(p_player uuid, p_reason text)
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SET search_path TO 'pg_catalog'
AS $names$
  SELECT EXISTS (SELECT 1 FROM public.profiles o WHERE o.id = p_player AND o.is_horse)
      OR EXISTS (
           SELECT 1
             FROM regexp_matches(COALESCE(p_reason, ''),
                    '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}', 'gi') AS m(found)
             JOIN public.profiles o ON o.id = (m.found)[1]::uuid
            WHERE o.is_horse
         )
$names$;

REVOKE ALL ON FUNCTION smarter_private.collusion_flag_names_a_horse(uuid,text) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION smarter_private.anti_cheat_flags_skip_a_horse_collusion_flag()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog'
AS $guard$
BEGIN
  IF NEW.flag_type = 'collusion' AND COALESCE(NEW.status, 'open') <> 'dismissed'
     AND smarter_private.collusion_flag_names_a_horse(NEW.player_id, NEW.reason) THEN
    IF TG_OP = 'INSERT' THEN
      RETURN NULL;
    END IF;
    RAISE EXCEPTION 'a collusion flag that names a Horse is never opened'
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$guard$;

REVOKE ALL ON FUNCTION smarter_private.anti_cheat_flags_skip_a_horse_collusion_flag() FROM PUBLIC, anon, authenticated;

-- The six open collusion flags that name a Horse (2026-12-22) are dismissed first.
UPDATE public.anti_cheat_flags f
   SET status = 'dismissed', reviewed_at = now(),
       review_notes = 'Dismissed by owner ruling 2026-12-22: a Horse is a house player, so a pair that includes a Horse is never collusion or chip dumping.'
 WHERE f.flag_type = 'collusion'
   AND f.status <> 'dismissed'
   AND smarter_private.collusion_flag_names_a_horse(f.player_id, f.reason);

DROP TRIGGER IF EXISTS a_horse_is_never_a_collusion_flag ON public.anti_cheat_flags;
CREATE TRIGGER a_horse_is_never_a_collusion_flag
  BEFORE INSERT OR UPDATE OF flag_type, status, reason, player_id ON public.anti_cheat_flags
  FOR EACH ROW EXECUTE FUNCTION smarter_private.anti_cheat_flags_skip_a_horse_collusion_flag();

-- PROOF, on real players where there are any (a schema-only copy has none) and
-- always undone: a Horse pair is not stored, a pair of two people is, and a
-- stored pair cannot be turned into a Horse pair.
DO $proof$
DECLARE
  v_horse   uuid;
  v_person  uuid;
  v_person2 uuid;
  v_id      uuid;
  v_refused boolean := false;
BEGIN
  SELECT p.id INTO v_horse FROM public.profiles p WHERE p.is_horse LIMIT 1;
  SELECT p.id INTO v_person FROM public.profiles p WHERE p.is_horse IS NOT TRUE LIMIT 1;
  SELECT p.id INTO v_person2 FROM public.profiles p WHERE p.is_horse IS NOT TRUE AND p.id <> v_person LIMIT 1;
  IF v_horse IS NULL OR v_person IS NULL OR v_person2 IS NULL THEN
    RETURN;
  END IF;
  INSERT INTO public.collusion_tracking
    (player_a, player_b, pattern_type, suspicion_score, window_start, window_end, status)
  VALUES (v_person, v_horse, 'CHIP_DUMP', 90, now() - interval '30 minutes', now(), 'open')
  RETURNING id INTO v_id;
  IF v_id IS NOT NULL THEN
    RAISE EXCEPTION 'proof failed: a pair that includes a Horse was recorded';
  END IF;
  INSERT INTO public.collusion_tracking
    (player_a, player_b, pattern_type, suspicion_score, window_start, window_end, status)
  VALUES (v_person, v_person2, 'CHIP_DUMP', 90, now() - interval '30 minutes', now(), 'open')
  RETURNING id INTO v_id;
  IF v_id IS NULL THEN
    RAISE EXCEPTION 'proof failed: a pair of two people was not recorded';
  END IF;
  BEGIN
    UPDATE public.collusion_tracking SET player_b = v_horse WHERE id = v_id;
  EXCEPTION WHEN check_violation THEN
    v_refused := true;
  END;
  IF NOT v_refused THEN
    RAISE EXCEPTION 'proof failed: a recorded pair was turned into a Horse pair';
  END IF;
  v_id := NULL;
  INSERT INTO public.anti_cheat_flags (player_id, flag_type, reason, severity, status)
  VALUES (v_person, 'collusion',
          jsonb_build_object('detector', 'chip_dump_pair_v3', 'counterparty_user_id', v_horse)::text,
          'medium', 'open')
  RETURNING id INTO v_id;
  IF v_id IS NOT NULL THEN
    RAISE EXCEPTION 'proof failed: a collusion flag that names a Horse was opened';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END
$proof$;

-- 6. POST-APPLY.
DO $postcheck$
DECLARE
  v_user   constant uuid := '85326e8f-65f1-4f85-ba99-083b165b3f8c';
  v_ledger constant uuid := 'd1eeb800-43b7-4da7-b896-b7a20df6dcd8';
BEGIN
  IF md5(pg_get_functiondef('smarter_private.bankroll_challenge_has_chip_dumping(uuid)'::regprocedure))
     IS DISTINCT FROM 'e1d60caf98d34d3e9f68d38c17b3a9fc' THEN
    RAISE EXCEPTION 'post-image mismatch: bankroll_challenge_has_chip_dumping';
  END IF;
  IF position('A_ROUTINE_RECORD_IS_NOT_A_FINDING_20261222' IN
       pg_get_functiondef('smarter_private.bankroll_challenge_has_chip_dumping(uuid)'::regprocedure)) = 0 THEN
    RAISE EXCEPTION 'post-apply failed: the chip-dumping check is not the proven-case body';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_trigger t
                  WHERE t.tgrelid = 'public.collusion_tracking'::regclass
                    AND t.tgname = 'a_horse_pair_is_never_collusion' AND t.tgenabled = 'O')
     OR NOT EXISTS (SELECT 1 FROM pg_trigger t
                     WHERE t.tgrelid = 'public.anti_cheat_flags'::regclass
                       AND t.tgname = 'a_horse_is_never_a_collusion_flag' AND t.tgenabled = 'O') THEN
    RAISE EXCEPTION 'post-apply failed: a Horse guard is missing';
  END IF;
  IF EXISTS (SELECT 1 FROM public.anti_cheat_flags f
              WHERE f.flag_type = 'collusion' AND f.status <> 'dismissed'
                AND smarter_private.collusion_flag_names_a_horse(f.player_id, f.reason)) THEN
    RAISE EXCEPTION 'post-apply failed: an open collusion flag still names a Horse';
  END IF;
  -- Quincy8524: where the owner's payment exists, both receipts must say so
  -- before this file commits, or the new rule would let a retry pay him again.
  IF EXISTS (SELECT 1 FROM public.chip_ledger l
              WHERE l.id = v_ledger AND l.to_entity_id = v_user AND l.amount = 25 AND l.status = 'posted')
     AND EXISTS (SELECT 1 FROM public.vip_signup_promo_awards a
                  WHERE a.user_id = v_user AND a.reversed_at IS NULL)
     AND ((SELECT a.chips_status FROM public.vip_signup_promo_awards a WHERE a.user_id = v_user)
            IS DISTINCT FROM 'granted'
          OR NOT EXISTS (SELECT 1 FROM public.sp_signup_welcome_back_awards w
                          WHERE w.user_id = v_user AND w.status = 'awarded')) THEN
    RAISE EXCEPTION 'post-apply failed: Quincy8524''s hand-paid chips are not recorded';
  END IF;
END
$postcheck$;

COMMIT;
