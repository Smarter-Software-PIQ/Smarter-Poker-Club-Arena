-- PROMO RULES START NOW, AND THE CASHOUT LIMIT IS 100 TIMES (2026-12-26)
--
-- Dan, 2026-12-26 9:31 AM Central: "why would you be waiting until december 28th instead of
-- getting this done now. and increase the cap to 100x not 10x."
--
-- The deposit rules and the 7 day return were installed with a start of December 28, the day
-- their Terms named. Both start when this installs. Nothing already sent goes back early: the
-- 7 days count for promo chips sent from now. A free player's cashouts can total 100 times the
-- promo chips he was given, plus his deposits, until he has deposited 100.
--
-- The Terms that say so are accepted here first. The client that shows them is published by the
-- same merge, and the publisher asks this function before it sends them to anybody.
--
-- Four functions fell back to 10 if the setting were ever unreadable, and three comments still
-- said 10x. All say what is in force ("MAKE SURE IT SAYS 100X AND NOT 10X ANYWHERE").
--
-- With the rules on, a player who has deposited is asked about his promo chips when he sits
-- above 0.25/0.50, and the full-size ledger showed that question reading the whole fee history
-- on every such buy-in. What is locked can never be more than the promo chips and winnings he
-- holds, which three short index reads say. When his other chips cover the buy-in there is no
-- question left, so the fee history is read only when it can change the answer.
--
-- @replaces-md5: public.fn_ca_accept_terms_revision(uuid,text)=082d157fba0d58e25a447770db08a904
-- @replaces-md5: public.fn_ca_my_cashout_timeline(uuid,integer)=ccc4decebae65108fb47504b2ca38080
-- @replaces-md5: public.fn_ca_promo_cap_state(uuid)=40dcd1a97efee4db0486fc98b6016c17
-- @replaces-md5: public.fn_ca_promo_cashout_eligibility_guard(text,uuid,uuid,uuid,numeric)=35738001f5609ed235d2ea5a75ec5897
-- @replaces-md5: public.fn_cashier_player_cashout_verification(uuid,uuid)=c2bec7c80b74052b1c566920bf185adc
-- @replaces-md5: smarter_private.promo_side_door_guard(uuid)=6c49560a137645698b42a38246e5e638
-- @replaces-md5: public.fn_ca_promo_expire_principal(integer)=fe63b7edaecc1960ffbb7c1c078e50e7
-- @replaces-md5: public.fn_ca_promo_assert_table_funding(uuid,uuid,uuid,numeric,numeric)=6e45c97370cccf94773853a44398c4d2
-- @live-proof: public.fn_ca_promo_rules_follow_chips() AND (SELECT s.promo_only_max_cashout_multiplier = 100 AND s.promo_unplayed_counts_from <= now() FROM public.ca_promo_only_policy s WHERE s.id) AND position('2026-12-28-c47fc49f60793053' in pg_get_functiondef('public.fn_ca_accept_terms_revision(uuid,text)'::regprocedure)) > 0

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $check$
BEGIN
  IF (SELECT md5(p.prosrc) FROM pg_proc p WHERE p.oid = 'public.fn_ca_accept_terms_revision(uuid,text)'::regprocedure)
     <> '082d157fba0d58e25a447770db08a904' THEN
    RAISE EXCEPTION 'terms_preimage_refused';
  END IF;
END
$check$;

-- A refusal here is what a player reads as "Terms have changed. Refresh Club
-- Arena", and what PlayersLockedOutByTerms counts. Every older revision stays.
CREATE OR REPLACE FUNCTION public.fn_ca_accept_terms_revision(p_user_id uuid, p_terms_revision text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  c_accepted CONSTANT text[] := ARRAY['2026-12-23-18f2aacce0a36ac0', '2026-12-24-8dec828dc0465029', '2026-12-25-b78e4875a8dde5a0', '2026-12-26-c88157f0fe748ea6', '2026-12-27-933ec00bf051248d', '2026-12-28-c47fc49f60793053'];
  accepted_at timestamptz;
  revision text;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'terms_acceptance_service_role_required' USING ERRCODE = '42501';
  END IF;
  IF p_user_id IS NULL OR p_terms_revision IS NULL OR array_position(c_accepted, p_terms_revision) IS NULL THEN
    RAISE EXCEPTION 'current_terms_revision_required' USING ERRCODE = '22023';
  END IF;
  SELECT p.club_arena_tos_accepted_at, p.club_arena_tos_revision
    INTO accepted_at, revision
    FROM public.profiles p
   WHERE p.id = p_user_id
     FOR NO KEY UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'terms_acceptance_profile_missing' USING ERRCODE = 'P0002';
  END IF;
  IF array_position(c_accepted, revision) > array_position(c_accepted, p_terms_revision) THEN
    RAISE EXCEPTION 'current_terms_revision_required' USING ERRCODE = '22023';
  END IF;
  IF revision IS DISTINCT FROM p_terms_revision OR accepted_at IS NULL OR NOT isfinite(accepted_at) THEN
    UPDATE public.profiles
       SET club_arena_tos_accepted_at = clock_timestamp(),
           club_arena_tos_revision = p_terms_revision
     WHERE id = p_user_id
     RETURNING club_arena_tos_accepted_at, club_arena_tos_revision INTO accepted_at, revision;
  END IF;
  RETURN jsonb_build_object('termsRevision', revision, 'acceptedAt', accepted_at);
END
$function$;
REVOKE ALL ON FUNCTION public.fn_ca_accept_terms_revision(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_accept_terms_revision(uuid, text) TO service_role;

DO $edits$
DECLARE
  v_edit record; v_fn regprocedure; v_def text; v_before jsonb; v_after jsonb;
BEGIN
  FOR v_edit IN SELECT * FROM (VALUES
    (1, 'public.fn_ca_my_cashout_timeline(uuid,integer)', 'ccc4decebae65108fb47504b2ca38080',
     'v_max_mult numeric := 10;', 'v_max_mult numeric := 100;'),
    (2, 'public.fn_ca_my_cashout_timeline(uuid,integer)', NULL,
     'COALESCE(s.promo_only_max_cashout_multiplier, 10)', 'COALESCE(s.promo_only_max_cashout_multiplier, 100)'),
    (3, 'public.fn_ca_my_cashout_timeline(uuid,integer)', NULL,
     'COALESCE(v_max_mult, 10)', 'COALESCE(v_max_mult, 100)'),
    (4, 'public.fn_ca_promo_cashout_eligibility_guard(text,uuid,uuid,uuid,numeric)', '35738001f5609ed235d2ea5a75ec5897',
     'v_max_mult numeric := 10;', 'v_max_mult numeric := 100;'),
    (5, 'public.fn_ca_promo_cashout_eligibility_guard(text,uuid,uuid,uuid,numeric)', NULL,
     'COALESCE(s.promo_only_max_cashout_multiplier, 10)', 'COALESCE(s.promo_only_max_cashout_multiplier, 100)'),
    (6, 'public.fn_ca_promo_cashout_eligibility_guard(text,uuid,uuid,uuid,numeric)', NULL,
     'COALESCE(v_max_mult, 10)', 'COALESCE(v_max_mult, 100)'),
    (7, 'public.fn_ca_promo_cashout_eligibility_guard(text,uuid,uuid,uuid,numeric)', NULL,
     '-- #6: 10x lifetime limit.', '-- #6: 100x lifetime limit.'),
    (8, 'public.fn_ca_promo_cap_state(uuid)', '40dcd1a97efee4db0486fc98b6016c17',
     'WHERE s.id), 10)', 'WHERE s.id), 100)'),
    (9, 'public.fn_cashier_player_cashout_verification(uuid,uuid)', 'c2bec7c80b74052b1c566920bf185adc',
     'COALESCE(s.promo_only_max_cashout_multiplier, 10)', 'COALESCE(s.promo_only_max_cashout_multiplier, 100)'),
    (10, 'smarter_private.promo_side_door_guard(uuid)', '6c49560a137645698b42a38246e5e638',
     'must still fit the 10x limit', 'must still fit the 100x limit'),
    (11, 'public.fn_ca_promo_expire_principal(integer)', 'fe63b7edaecc1960ffbb7c1c078e50e7',
     'a Promo-Only run at 10x (#8)', 'a big Promo-Only run (#8)'),
    (12, 'public.fn_ca_promo_assert_table_funding(uuid,uuid,uuid,numeric,numeric)', '6e45c97370cccf94773853a44398c4d2',
     '  v_restricted := public.fn_ca_promo_locked_at(', $new$  -- Locked chips are never more than the promo chips and winnings he holds here. When his
  -- other chips cover the buy-in, the fee history cannot change the answer and is not read.
  IF p_amount <= COALESCE(p_before, 0)
       - COALESCE((SELECT sum(c.amount) FROM public.ca_promo_principal_custody c
                     JOIN public.ca_promo_play_through_grants g ON g.id = c.grant_id
                    WHERE c.kind = 'player_wallet' AND c.entity_id = p_user_id AND c.amount > 0
                      AND g.club_id = p_club_id AND g.user_id = p_user_id), 0)
       - COALESCE((SELECT sum(c.amount) FROM public.ca_promo_profit_custody c
                    WHERE c.club_id = p_club_id AND c.user_id = p_user_id
                      AND c.kind = 'player_wallet' AND c.entity_id = p_user_id AND c.amount > 0), 0)
       - public.fn_ca_promo_profit_overlap_at(p_club_id, p_user_id, 'player_wallet', p_user_id) THEN
    RETURN;
  END IF;
  v_restricted := public.fn_ca_promo_locked_at($new$)
  ) e(step, fn, preimage, old_text, new_text) ORDER BY step LOOP
    v_fn := v_edit.fn::regprocedure;
    v_def := pg_get_functiondef(v_fn);
    IF v_edit.preimage IS NOT NULL AND (SELECT md5(p.prosrc) FROM pg_proc p WHERE p.oid = v_fn) <> v_edit.preimage THEN
      RAISE EXCEPTION 'promo_limit_preimage_refused: %', v_edit.fn;
    END IF;
    IF (length(v_def) - length(replace(v_def, v_edit.old_text, ''))) / length(v_edit.old_text) <> 1 THEN
      RAISE EXCEPTION 'promo_limit_anchor_refused: % step %', v_edit.fn, v_edit.step;
    END IF;
    SELECT jsonb_build_array(pg_get_userbyid(p.proowner), p.prosecdef, p.provolatile, p.proacl::text, p.proconfig)
      INTO v_before FROM pg_proc p WHERE p.oid = v_fn;
    EXECUTE replace(v_def, v_edit.old_text, v_edit.new_text);
    SELECT jsonb_build_array(pg_get_userbyid(p.proowner), p.prosecdef, p.provolatile, p.proacl::text, p.proconfig)
      INTO v_after FROM pg_proc p WHERE p.oid = v_fn;
    IF v_after IS DISTINCT FROM v_before THEN
      RAISE EXCEPTION 'promo_limit_identity_changed: %', v_edit.fn;
    END IF;
  END LOOP;
END
$edits$;

ALTER TABLE public.ca_promo_only_policy ALTER COLUMN promo_only_max_cashout_multiplier SET DEFAULT 100;

DO $policy$
DECLARE
  v_rows integer;
BEGIN
  -- Every database that has this table has its one row, a new or empty copy included.
  INSERT INTO public.ca_promo_only_policy (id) VALUES (true) ON CONFLICT (id) DO NOTHING;
  UPDATE public.ca_promo_only_policy s
     SET promo_only_max_cashout_multiplier = 100,
         deposit_keeps_rules_from = LEAST(s.deposit_keeps_rules_from, clock_timestamp()),
         promo_unplayed_counts_from = LEAST(s.promo_unplayed_counts_from, clock_timestamp())
   WHERE s.id;
  GET DIAGNOSTICS v_rows = ROW_COUNT;
  IF v_rows <> 1 THEN RAISE EXCEPTION 'promo_policy_row_missing'; END IF;
END
$policy$;

-- @probe-exempt: public.fn_ca_accept_terms_revision it answers only to service_role and writes a player's acceptance; tests/legal-dates-move-with-the-words.law.test.tsx pins the revision and tests/the-promo-limit-is-one-number.law.test.ts plays it
-- @probe-exempt: public.fn_ca_promo_expire_principal running it returns real players' chips; only a comment changes here
-- @probe-exempt: smarter_private.promo_side_door_guard needs a real ledger row; only a comment changes here
-- @probe-for: public.fn_ca_promo_cap_state
-- @probe-for: public.fn_ca_promo_cashout_eligibility_guard
DO $probe$
BEGIN
  PERFORM * FROM public.fn_ca_promo_cap_state(gen_random_uuid());
  PERFORM public.fn_ca_promo_cashout_eligibility_guard('hold', gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), 60);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_ca_promo_assert_table_funding
DO $probe$
BEGIN
  PERFORM public.fn_ca_promo_assert_table_funding(g.club_id, g.user_id, t.id, 1000000000, 1)
    FROM (SELECT club_id, user_id FROM public.ca_promo_play_through_grants WHERE closed_at IS NULL LIMIT 1) g,
         (SELECT id FROM public.tables WHERE big_blind > 0.50 LIMIT 1) t;
  PERFORM public.fn_ca_promo_assert_table_funding(gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), 100, 100);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_ca_my_cashout_timeline
DO $probe$
BEGIN
  PERFORM public.fn_ca_my_cashout_timeline('00000000-0000-0000-0000-000000000000'::uuid, 1);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_cashier_player_cashout_verification
DO $probe$
BEGIN
  PERFORM public.fn_cashier_player_cashout_verification('00000000-0000-0000-0000-000000000000'::uuid, '00000000-0000-0000-0000-000000000000'::uuid);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

DO $probe$
BEGIN
  IF NOT public.fn_ca_promo_rules_follow_chips() THEN RAISE EXCEPTION 'probe_rules_not_on'; END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
