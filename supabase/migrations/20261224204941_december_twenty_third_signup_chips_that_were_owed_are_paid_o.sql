-- 20261224204941_december_twenty_third_signup_chips_that_were_owed_are_paid_o.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- THE DECEMBER 23 SIGNUP CHIPS THAT WERE OWED ARE PAID ONCE.
--
-- MONEY MOVED BY THIS FILE (CLAUDE.md 10.9). Dan, 2026-12-23 14:30 Chicago: "give
-- all players who sign up in december free 25 chips when they join. and another
-- 25 chips if they do the 1 USD vip. don't back fill anything besides today. and
-- moving forward." Everyone below signed up on Dec 23 Chicago or later, so the
-- ruling names them. All are paid by the live doors under their fixed keys, 25
-- promo chips each from the Midway Union promo wallet.
--   * Free 25, phone verified and in KINGS CLUB, never paid by any door or hand:
--     ten players who verified before 20261223203314 was installed, and one who
--     was refused by a break.
--   * The other 25 of the two: four players who paid 1 USD before 20261223203314
--     was installed and were given one 25 for both. A fifth in the same place was
--     also sent 25 by the owner, has both already, and is not paid.
--   A player who was paid in the meantime answers already_claimed or
--   already_granted and gets nothing more.
--
-- PROVED 2026-12-24 20:50 UTC in one rolled back transaction on production: all
-- fifteen were granted 25, one play through grant each, and a second call paid
-- none of them again.
--
-- LOCKS: none on a table. ROLLBACK: a paid chip is not taken back.
--
-- @already-made-whole-guard: each player is skipped when a 25 chip promo send or a payment under the same key has reached them since they signed up
-- @live-proof: NOT EXISTS (SELECT 1 FROM public.vip_signup_promo_awards a WHERE a.chips_status = 'pending' AND a.chips_detail ? 'one_payment_was_on_both_receipts')

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

-- The players the ruling names, through the live doors (see MONEY above).
DO $settle$
DECLARE
  r record;
  v_res jsonb;
  v_prior_claims text := current_setting('request.jwt.claims', true);
  v_prior_role text := current_setting('request.jwt.claim.role', true);
BEGIN
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
  PERFORM set_config('request.jwt.claim.role', 'service_role', true);
  FOR r IN SELECT * FROM (VALUES
    ('dd93a33f-1963-448f-b817-717d159f34fa'::uuid, 'free'),
    ('4186ac36-c39f-4705-a429-44aea01cf758'::uuid, 'free'),
    ('349171fd-1382-4dd0-bbda-06ff23e2bb34'::uuid, 'free'),
    ('43a002be-9fe9-46fc-a8e3-8428c54c87a7'::uuid, 'free'),
    ('0a0ce456-9e8f-4a49-82ad-31894d18ae16'::uuid, 'free'),
    ('0e8825d3-465a-49e8-94d6-9bb0118d3db4'::uuid, 'free'),
    ('afb1e68f-14e7-4c77-b608-45f2dd6fba7c'::uuid, 'free'),
    ('fe6922c8-f967-4292-8717-4b0552e5843d'::uuid, 'free'),
    ('1e224000-16da-4dc8-94c0-6493c396f536'::uuid, 'free'),
    ('f80c261e-53d1-4964-b6df-27f0261b8c89'::uuid, 'free'),
    ('7480498f-597d-41b4-974c-0b63d3767c5d'::uuid, 'free'),
    ('8e1eeea2-a5aa-4db2-8186-257f5b0059bc'::uuid, 'vip'),
    ('b7957bc0-9441-46df-b0fe-a053c19542af'::uuid, 'vip'),
    ('1ec67a74-5b0e-4e0c-835a-16e9d23d2da8'::uuid, 'vip'),
    ('3dbe38ab-cb50-4077-ab7f-929f15bf3616'::uuid, 'vip')
  ) AS owed(user_id, kind) LOOP
    -- Still a December signup, and nothing already made it whole.
    CONTINUE WHEN NOT EXISTS (SELECT 1 FROM public.profiles p
                               WHERE p.id = r.user_id AND p.phone_verified IS TRUE)
      OR NOT smarter_private.is_december_free_signup(r.user_id)
      OR EXISTS (SELECT 1 FROM public.chip_transactions t
                  WHERE t.to_user_id = r.user_id AND t.amount = 25
                    AND t.transaction_type IN ('promo_wallet_send', 'club_promo_send', 'union_promo_send',
                                               'agent_wallet_send', 'club_bank_send')
                    AND NOT COALESCE(t.is_reversed, false));
    IF r.kind = 'vip' THEN
      -- One 25 was written on both receipts. The free one keeps it; the VIP one is
      -- open again, with what it said kept on it, and the door pays it. Skipped if
      -- the VIP key has already paid.
      UPDATE public.vip_signup_promo_awards a
         SET chips_status = 'pending',
             chips_detail = jsonb_build_object('status', 'pending', 'one_payment_was_on_both_receipts', a.chips_detail),
             updated_at = clock_timestamp()
       WHERE a.user_id = r.user_id AND a.reversed_at IS NULL AND a.amount_paid_cents = 100
         AND a.chips_status = 'granted'
         AND a.chips_detail ->> 'transaction_id' = (SELECT w.transaction_id::text
               FROM public.sp_signup_welcome_back_awards w WHERE w.user_id = r.user_id AND w.status = 'awarded');
      CONTINUE WHEN NOT FOUND;
    END IF;
    v_res := public.fn_sp_vip_signup_promo_claim_chips(r.user_id);
    -- The door may still refuse one player for a rule of its own; a break or an
    -- error stops the file, which is then sent again whole.
    IF COALESCE(v_res ->> 'status', 'unknown') IN ('frozen', 'error', 'disburse_refused', 'unknown') THEN
      RAISE EXCEPTION 'dec-23-signup-chips-20261224: % was not settled: %', r.user_id, v_res;
    END IF;
    RAISE NOTICE 'dec-23-signup-chips-20261224: % %', r.user_id, v_res ->> 'status';
  END LOOP;
  PERFORM set_config('request.jwt.claims', COALESCE(v_prior_claims, ''), true);
  PERFORM set_config('request.jwt.claim.role', COALESCE(v_prior_role, ''), true);
END $settle$;

COMMIT;
