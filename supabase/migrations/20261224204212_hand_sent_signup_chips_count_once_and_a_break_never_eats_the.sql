-- 20261224204212_hand_sent_signup_chips_count_once_and_a_break_never_eats_the.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- HAND SENT SIGNUP CHIPS COUNT ONCE, AND A BREAK NEVER EATS SIGNUP CHIPS.
--
-- OWNER ORDER (Dan, 2026-12-24): find out why one new player did not get his 25
-- chip bonus by itself and fix it at the root.
--
-- WHAT WAS WRONG IN THIS DATABASE
--   1. The owner sent him his 25 by hand at 20:21:31 UTC. fn_ca_signup_bonus,
--      the one door every path pays the free December chips through, asks only
--      sp_signup_welcome_back_awards and the KINGS ad offer whether a player was
--      paid. It never reads the owner's send, so it would pay him again the
--      moment he verified a phone. It had already done that to five
--      players. Nothing is taken back.
--   2. The same door answers 'frozen' during an engine break and forgets. No
--      record was kept, so nothing could finish the payment. One player verified
--      at 10:04:31 UTC on Dec 24, inside a break, and was never paid.
--   3. For a December signup the free 25 and the 1 USD VIP 25 are two payments,
--      but the free one was written on the VIP receipt as if it were the VIP
--      one. A December player who paid 1 USD before verifying lost the VIP 25.
--
-- THE HAND SENT RULE, IN FULL. A send counts as the free December signup chips
-- only when every line holds:
--   a. the player signed up Dec 23 to 31, 2026 (America/Chicago);
--   b. it is a promo_wallet_send of exactly 25 in a Midway Union club;
--   c. the sender owns that club;
--   d. it was sent within 24 hours after the account was made;
--   e. it was not reversed and not clawed back.
-- Anything else (another amount, an agent's send, a cashier send, a later gift)
-- is an ordinary send and never touches the bonus. The first send that counts is
-- written on the player's signup award with its transaction, so the reason is
-- on record. The 1 USD VIP chips are separate and still pay.
--
-- WHAT CHANGES
--   * smarter_private.is_december_free_signup(uuid): the window, in one place.
--   * smarter_private.record_hand_sent_signup_chips(uuid): the rule above.
--   * smarter_private.signup_chips_held_by_break: what a break refused, written
--     in the refusal's own transaction.
--   * public.fn_ca_finish_break_held_signup_chips(): asks the same door again for
--     the players on that record. The engine calls it from onReleased, the event
--     that ends the break. There is no schedule.
--   * fn_ca_signup_bonus, fn_sp_vip_signup_promo_claim_chips and
--     vip_note_welcome_chips take the edits.
--
-- MONEY: none moved here. The players already owed are paid by the next file.
--
-- LOCKS: none on an existing table. ROLLBACK: a new migration restoring the three
-- prior bodies.
--
-- @replaces-md5: public.fn_ca_signup_bonus(uuid)=ce11c525a88d1ea98c695774d4b476b7
-- @replaces-md5: public.fn_sp_vip_signup_promo_claim_chips(uuid)=c554f2cd7cf54128bfae5a6dffd3da95
-- @replaces-md5: smarter_private.vip_note_welcome_chips()=932592c22c58f5617f0560cb1c9162b4
-- @probe-exempt: smarter_private.vip_note_welcome_chips Trigger function (RETURNS trigger), not callable outside a trigger; executed in tests/hand-sent-signup-chips-count-once.law.test.ts.
-- @live-proof: position('HAND_SENT_SIGNUP_CHIPS_20261224' in pg_get_functiondef('public.fn_ca_signup_bonus(uuid)'::regprocedure)) > 0 AND position('hold_signup_chips_for_break' in pg_get_functiondef('public.fn_sp_vip_signup_promo_claim_chips(uuid)'::regprocedure)) > 0
-- @live-proof: has_function_privilege('service_role', 'public.fn_ca_finish_break_held_signup_chips()', 'EXECUTE') AND NOT has_function_privilege('authenticated', 'public.fn_ca_finish_break_held_signup_chips()', 'EXECUTE') AND NOT has_function_privilege('anon', 'public.fn_ca_finish_break_held_signup_chips()', 'EXECUTE')

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $pin$
DECLARE r record;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('public.fn_ca_signup_bonus(uuid)', 'ce11c525a88d1ea98c695774d4b476b7'),
    ('public.fn_sp_vip_signup_promo_claim_chips(uuid)', 'c554f2cd7cf54128bfae5a6dffd3da95'),
    ('smarter_private.vip_note_welcome_chips()', '932592c22c58f5617f0560cb1c9162b4')
  ) AS reviewed(signature, pin) LOOP
    IF md5(pg_get_functiondef(r.signature::regprocedure)) IS DISTINCT FROM r.pin THEN
      RAISE EXCEPTION 'hand-sent-signup-20261224: pre-image drift on %: got %',
        r.signature, md5(pg_get_functiondef(r.signature::regprocedure));
    END IF;
  END LOOP;
END $pin$;

CREATE OR REPLACE FUNCTION smarter_private.is_december_free_signup(p_user_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $fn$
  SELECT EXISTS (
    SELECT 1 FROM public.profiles p JOIN auth.users u ON u.id = p.id
     WHERE p.id = p_user_id
       AND LEAST(p.created_at, u.created_at) >= '2026-12-23 06:00:00+00'::timestamptz
       AND LEAST(p.created_at, u.created_at) <  '2027-01-01 06:00:00+00'::timestamptz);
$fn$;
REVOKE ALL ON FUNCTION smarter_private.is_december_free_signup(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- True when the owner already sent this player the free December chips by hand.
-- Writes the send on the signup award, under the send's own transaction and key,
-- so it is never read as a payment of the 1 USD VIP chips. Moves no chips.
CREATE OR REPLACE FUNCTION smarter_private.record_hand_sent_signup_chips(p_user_id uuid)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $fn$
DECLARE
  v_union constant uuid := 'fade0000-0000-0000-0000-000000000001';
  v_signed_up timestamptz;
  v_send record;
BEGIN
  IF NOT smarter_private.is_december_free_signup(p_user_id) THEN RETURN false; END IF;
  SELECT LEAST(p.created_at, u.created_at) INTO v_signed_up
    FROM public.profiles p JOIN auth.users u ON u.id = p.id WHERE p.id = p_user_id;
  SELECT t.id, t.amount, t.club_id, t.created_at INTO v_send
    FROM public.chip_transactions t
    JOIN public.clubs c ON c.id = t.club_id AND c.owner_id = t.from_user_id
    JOIN public.union_clubs uc ON uc.club_id = t.club_id AND uc.union_id = v_union
   WHERE t.to_user_id = p_user_id
     AND t.transaction_type = 'promo_wallet_send'
     AND t.amount = 25
     AND t.created_at >= v_signed_up
     AND t.created_at < v_signed_up + interval '24 hours'
     AND NOT COALESCE(t.is_reversed, false)
     AND NOT COALESCE(t.clawed_back, false)
   ORDER BY t.created_at, t.id
   LIMIT 1;
  IF NOT FOUND THEN RETURN false; END IF;
  INSERT INTO public.sp_signup_welcome_back_awards AS a
    (user_id, signed_up_at, status, amount, union_id, club_id, op_id, transaction_id, awarded_at, last_error)
  VALUES
    (p_user_id, v_signed_up, 'awarded', v_send.amount, v_union, v_send.club_id,
     md5('hand-sent-signup-chips:' || p_user_id::text)::uuid, v_send.id, v_send.created_at,
     'sent by the club owner by hand')
  ON CONFLICT (user_id) DO UPDATE
    SET status = 'awarded', amount = EXCLUDED.amount, union_id = EXCLUDED.union_id,
        club_id = EXCLUDED.club_id, op_id = EXCLUDED.op_id, transaction_id = EXCLUDED.transaction_id,
        awarded_at = EXCLUDED.awarded_at, last_error = EXCLUDED.last_error, failed_at = NULL,
        updated_at = clock_timestamp()
    WHERE a.status <> 'awarded';
  RETURN true;
END
$fn$;
REVOKE ALL ON FUNCTION smarter_private.record_hand_sent_signup_chips(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- What a break refused. Written by the refusal itself, finished by the release.
CREATE TABLE IF NOT EXISTS smarter_private.signup_chips_held_by_break (
  user_id    uuid PRIMARY KEY,
  held_at    timestamptz NOT NULL DEFAULT clock_timestamp(),
  settled_at timestamptz,
  outcome    text
);
ALTER TABLE smarter_private.signup_chips_held_by_break ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE smarter_private.signup_chips_held_by_break FROM PUBLIC, anon, authenticated, service_role;

-- Only a refusal that a break alone caused is held: the chips are otherwise owed.
CREATE OR REPLACE FUNCTION smarter_private.hold_signup_chips_for_break(p_user_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $fn$
BEGIN
  IF EXISTS (SELECT 1 FROM public.vip_signup_promo_awards a
              WHERE a.user_id = p_user_id AND a.reversed_at IS NULL
                AND a.amount_paid_cents = 100 AND a.chips_status <> 'granted')
     OR (smarter_private.is_december_free_signup(p_user_id)
         AND NOT EXISTS (SELECT 1 FROM public.sp_signup_welcome_back_awards w
                          WHERE w.user_id = p_user_id AND w.status = 'awarded')) THEN
    INSERT INTO smarter_private.signup_chips_held_by_break AS h (user_id) VALUES (p_user_id)
    ON CONFLICT (user_id) DO UPDATE SET held_at = clock_timestamp(), settled_at = NULL, outcome = NULL
      WHERE h.settled_at IS NOT NULL;
  END IF;
END
$fn$;
REVOKE ALL ON FUNCTION smarter_private.hold_signup_chips_for_break(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- The break has ended: ask the same door again for the players it held. The door
-- decides, pays under its fixed keys and can answer already_claimed. A player it
-- cannot settle stays on the record for the next release and for the player's own
-- app open.
CREATE OR REPLACE FUNCTION public.fn_ca_finish_break_held_signup_chips()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
SET lock_timeout TO '2s'
AS $fn$
DECLARE
  v_row record;
  v_result jsonb;
  v_status text;
  v_settled integer := 0;
  v_left integer := 0;
BEGIN
  IF NOT public.fn_caller_is_engine() THEN
    RAISE EXCEPTION 'fn_ca_finish_break_held_signup_chips is service_role only' USING ERRCODE = '42501';
  END IF;
  IF public.fn_platform_frozen() IS NOT FALSE OR public.fn_entry_purchases_frozen() IS NOT FALSE THEN
    RETURN jsonb_build_object('ok', false, 'status', 'frozen', 'settled', 0);
  END IF;
  FOR v_row IN
    SELECT h.user_id FROM smarter_private.signup_chips_held_by_break h
     WHERE h.settled_at IS NULL ORDER BY h.held_at, h.user_id LIMIT 10
     FOR UPDATE SKIP LOCKED
  LOOP
    BEGIN
      v_result := public.fn_sp_vip_signup_promo_claim_chips(v_row.user_id);
      v_status := COALESCE(v_result ->> 'status', 'unknown');
      IF v_status IN ('frozen', 'disburse_refused', 'error', 'unknown') THEN
        v_left := v_left + 1;
      ELSE
        UPDATE smarter_private.signup_chips_held_by_break h
           SET settled_at = clock_timestamp(), outcome = v_status WHERE h.user_id = v_row.user_id;
        v_settled := v_settled + 1;
      END IF;
    EXCEPTION WHEN OTHERS THEN
      v_left := v_left + 1;
      RAISE WARNING 'signup chips held by a break for % are still owed: % (%)', v_row.user_id, SQLERRM, SQLSTATE;
    END;
  END LOOP;
  RETURN jsonb_build_object('ok', true, 'settled', v_settled, 'left', v_left,
    'more', v_settled > 0 AND v_left = 0 AND EXISTS (
      SELECT 1 FROM smarter_private.signup_chips_held_by_break h WHERE h.settled_at IS NULL));
END
$fn$;
REVOKE ALL ON FUNCTION public.fn_ca_finish_break_held_signup_chips() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_finish_break_held_signup_chips() TO service_role;

INSERT INTO public.ca_money_rpc_registry (proname, status, notes)
SELECT 'fn_ca_finish_break_held_signup_chips', 'system',
       'Called by the engine when a maintenance break releases. Asks fn_sp_vip_signup_promo_claim_chips again for the players whose signup chips that break refused. Moves nothing itself; the door keeps its once per account keys. Engine only.'
 WHERE NOT EXISTS (SELECT 1 FROM public.ca_money_rpc_registry g WHERE g.proname = 'fn_ca_finish_break_held_signup_chips');

DO $edit$
DECLARE
  v_def text;
  v_acl aclitem[];
  r record;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    -- A break's refusal is written down before it is answered.
    (1, 'public.fn_ca_signup_bonus(uuid)',
$q$  IF public.fn_platform_frozen() OR public.fn_entry_purchases_frozen() THEN
    RETURN jsonb_build_object('success', false, 'status', 'frozen', 'amount', 0);$q$,
$q$  IF public.fn_platform_frozen() OR public.fn_entry_purchases_frozen() THEN
    PERFORM smarter_private.hold_signup_chips_for_break(p_user_id);
    RETURN jsonb_build_object('success', false, 'status', 'frozen', 'amount', 0);$q$),
    -- A December signup's free chips are not its 1 USD VIP chips.
    (2, 'public.fn_ca_signup_bonus(uuid)',
$q$  IF FOUND THEN
    IF EXISTS (
      SELECT 1 FROM public.vip_signup_promo_awards va$q$,
$q$  IF FOUND THEN
    IF NOT smarter_private.is_december_free_signup(p_user_id) AND EXISTS (
      SELECT 1 FROM public.vip_signup_promo_awards va$q$),
    (3, 'public.fn_ca_signup_bonus(uuid)',
$q$  IF NOT (
       v_auth_created IS NOT NULL
       AND LEAST(v_profile.created_at, v_auth_created) >=$q$,
$q$  -- HAND_SENT_SIGNUP_CHIPS_20261224: the owner already sent these chips by hand.
  -- The full rule is in record_hand_sent_signup_chips; an ordinary send never counts.
  IF smarter_private.record_hand_sent_signup_chips(p_user_id) THEN
    RETURN jsonb_build_object('success', false, 'status', 'already_claimed', 'amount', 0);
  END IF;
  IF NOT (
       v_auth_created IS NOT NULL
       AND LEAST(v_profile.created_at, v_auth_created) >=$q$),
    (4, 'public.fn_sp_vip_signup_promo_claim_chips(uuid)',
$q$      ELSIF public.fn_platform_frozen() OR public.fn_entry_purchases_frozen() THEN
        v_chips :=$q$,
$q$      ELSIF public.fn_platform_frozen() OR public.fn_entry_purchases_frozen() THEN
        PERFORM smarter_private.hold_signup_chips_for_break(p_user_id);
        v_chips :=$q$),
    (5, 'smarter_private.vip_note_welcome_chips()',
$q$  IF NEW.amount = 25
     AND NEW.union_id =$q$,
$q$  IF NEW.amount = 25
     AND NOT smarter_private.is_december_free_signup(NEW.user_id)
     AND NEW.union_id =$q$)
  ) AS e(n, signature, old_text, new_text) ORDER BY n LOOP
    v_def := pg_get_functiondef(r.signature::regprocedure);
    SELECT p.proacl INTO v_acl FROM pg_proc p WHERE p.oid = r.signature::regprocedure;
    IF (length(v_def) - length(replace(v_def, r.old_text, ''))) / length(r.old_text) <> 1 THEN
      RAISE EXCEPTION 'hand-sent-signup-20261224: edit % does not fit exactly once in %', r.n, r.signature;
    END IF;
    EXECUTE replace(v_def, r.old_text, r.new_text);
    IF NOT EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid = r.signature::regprocedure
                    AND p.proacl IS NOT DISTINCT FROM v_acl) THEN
      RAISE EXCEPTION 'hand-sent-signup-20261224: grants changed on %', r.signature;
    END IF;
  END LOOP;
END $edit$;

DO $post$
DECLARE r record;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('public.fn_ca_signup_bonus(uuid)', 'bfd5697db6202561a1851c2fb42f1118'),
    ('public.fn_sp_vip_signup_promo_claim_chips(uuid)', 'ba2c1d74c35fd1f18a26ed81ab6ff2ef'),
    ('smarter_private.vip_note_welcome_chips()', 'df1f23eb337cd5dbcec7db2b1a81928a')
  ) AS installed(signature, post) LOOP
    IF md5(pg_get_functiondef(r.signature::regprocedure)) IS DISTINCT FROM r.post THEN
      RAISE EXCEPTION 'hand-sent-signup-20261224: post-image mismatch on %: %', r.signature,
        md5(pg_get_functiondef(r.signature::regprocedure));
    END IF;
  END LOOP;
END $post$;

-- @probe-for: public.fn_ca_signup_bonus
-- @probe-for: public.fn_sp_vip_signup_promo_claim_chips
-- @probe-for: public.fn_ca_finish_break_held_signup_chips
-- @probe-for: smarter_private.is_december_free_signup
-- @probe-for: smarter_private.record_hand_sent_signup_chips
-- @probe-for: smarter_private.hold_signup_chips_for_break
DO $probe$
DECLARE
  v_nobody constant uuid := '00000000-0000-0000-0000-00000000dead';
  v_res jsonb;
BEGIN
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
  PERFORM set_config('request.jwt.claim.role', 'service_role', true);
  BEGIN
    v_res := public.fn_ca_signup_bonus(NULL::uuid);
    IF v_res ->> 'status' IS DISTINCT FROM 'invalid_user' THEN
      RAISE EXCEPTION 'hand-sent-signup-20261224: fn_ca_signup_bonus(NULL) returned %', v_res;
    END IF;
    v_res := public.fn_sp_vip_signup_promo_claim_chips(NULL::uuid);
    IF v_res ->> 'status' IS DISTINCT FROM 'vip_signup_required' THEN
      RAISE EXCEPTION 'hand-sent-signup-20261224: claim_chips(NULL) returned %', v_res;
    END IF;
    IF smarter_private.is_december_free_signup(v_nobody)
       OR smarter_private.record_hand_sent_signup_chips(v_nobody) THEN
      RAISE EXCEPTION 'hand-sent-signup-20261224: an unknown account was recognized';
    END IF;
    PERFORM smarter_private.hold_signup_chips_for_break(v_nobody);
    IF EXISTS (SELECT 1 FROM smarter_private.signup_chips_held_by_break) THEN
      RAISE EXCEPTION 'hand-sent-signup-20261224: an unknown account was held';
    END IF;
    v_res := public.fn_ca_finish_break_held_signup_chips();
    IF COALESCE((v_res ->> 'settled')::integer, -1) <> 0 THEN
      RAISE EXCEPTION 'hand-sent-signup-20261224: finish settled an empty record: %', v_res;
    END IF;
    RAISE EXCEPTION 'probe-unwind';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
  END;
END $probe$;

-- Every December signup the owner has already paid by hand is on record now
-- (one player on 2026-12-24), so no later door can pay it again. Moves no chips.
DO $record$
DECLARE r record;
BEGIN
  FOR r IN
    SELECT DISTINCT t.to_user_id AS user_id
      FROM public.chip_transactions t
     WHERE t.transaction_type = 'promo_wallet_send' AND t.amount = 25
       AND t.created_at >= '2026-12-23 06:00:00+00'::timestamptz
       AND t.to_user_id IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM public.sp_signup_welcome_back_awards w
                        WHERE w.user_id = t.to_user_id AND w.status = 'awarded')
       AND NOT EXISTS (SELECT 1 FROM public.club_invite_ticket_queue q
                        WHERE q.user_id = t.to_user_id AND q.offer_type = 'chips25'
                          AND (q.auto_payout_status = 'auto_issued' OR q.auto_payout_transaction_id IS NOT NULL))
  LOOP
    PERFORM smarter_private.record_hand_sent_signup_chips(r.user_id);
  END LOOP;
END $record$;

COMMIT;
