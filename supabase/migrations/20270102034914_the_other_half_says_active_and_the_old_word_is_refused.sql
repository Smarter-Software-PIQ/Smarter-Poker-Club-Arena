-- The second half of 20270102030635, which says what this is and why: the memberships
-- still saying `approved` say `active`, and then the table takes only the words in use.
-- The same statements, for every row that is left. Nothing else moves, or it refuses itself.
-- @install-window: daily-maintenance
-- @locks: public.club_members
-- @live-proof: NOT EXISTS (SELECT 1 FROM public.club_members WHERE status = 'approved') AND EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.club_members'::regclass AND conname = 'club_members_status_words' AND convalidated)

BEGIN;

DO $one_word$
DECLARE
  c_most  constant integer := 1000;
  v_users uuid[];
  v_clubs uuid[];
  v_rows  integer;
  v_now   jsonb;
  v_was   jsonb;
  v_pass  integer;
BEGIN
  SELECT array_agg(DISTINCT club_id) INTO v_clubs FROM public.club_members WHERE status = 'approved';
  IF v_clubs IS NULL THEN RETURN; END IF;
  -- As every cashier path does: each club's lock, then the rows. It never waits for one.
  IF EXISTS (SELECT 1 FROM unnest(v_clubs) c
              WHERE NOT pg_try_advisory_xact_lock(hashtextextended('cashier-hierarchy:' || c::text, 0))) THEN
    RAISE EXCEPTION 'a cashier move is running in one of these clubs; nothing was changed';
  END IF;
  SELECT array_agg(DISTINCT t.user_id) INTO v_users FROM (
    SELECT user_id FROM public.club_members WHERE status = 'approved' ORDER BY club_id, user_id LIMIT c_most FOR NO KEY UPDATE) t;

  IF EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = ANY (v_users) AND p.phone_verified
               AND p.created_at >= smarter_private.free_signup_chips_from())
     OR EXISTS (SELECT 1 FROM public.vip_signup_promo_awards a WHERE a.user_id = ANY (v_users)) THEN
    RAISE EXCEPTION 'one of these members can be owed signup chips, and a status change would ask for them';
  END IF;

  FOR v_pass IN 1..2 LOOP
    IF v_pass = 2 THEN
      -- The welcome message is decided at commit. Decide it here, where it is counted.
      SET CONSTRAINTS public.deliver_club_messenger_welcome, public.club_staff_notice_membership IMMEDIATE;
      UPDATE public.club_members SET status = 'active' WHERE status = 'approved' AND user_id = ANY (v_users);
      GET DIAGNOSTICS v_rows = ROW_COUNT;
    END IF;
    v_was := v_now;
    SELECT jsonb_build_object(
      'chips', (SELECT jsonb_agg(jsonb_build_array(m.club_id, m.user_id, m.chip_balance, m.promo_balance, m.held_chips, m.locked_chips, m.role, m.agent_id) ORDER BY m.club_id, m.user_id)
                  FROM public.club_members m WHERE m.user_id = ANY (v_users)),
      'chip rows', (SELECT count(*) FROM public.chip_ledger l WHERE l.created_at >= transaction_timestamp()
                     AND (l.to_entity_id = ANY (v_users) OR l.from_entity_id = ANY (v_users))),
      'diamonds', (SELECT jsonb_agg(jsonb_build_array(p.id, p.diamonds, p.diamond_balance) ORDER BY p.id)
                     FROM public.profiles p WHERE p.id = ANY (v_users)),
      'diamond wallets', (SELECT sum(d.balance) FROM public.user_diamonds d WHERE d.user_id = ANY (v_users)),
      'diamond balances', (SELECT sum(d.balance) FROM public.user_diamond_balance d WHERE d.user_id = ANY (v_users)),
      'diamond rows', (SELECT count(*) FROM public.diamond_transactions d WHERE d.user_id = ANY (v_users)
                        AND d.created_at >= transaction_timestamp()),
      'notices', (SELECT count(*) FROM public.notifications n WHERE n.user_id = ANY (v_users)
                   AND n.created_at >= transaction_timestamp()),
      'joins', (SELECT count(*) FROM public.club_join_admissions j WHERE j.member_user_id = ANY (v_users)),
      'welcomes', (SELECT count(*) FROM public.club_messenger_welcome_deliveries w WHERE w.recipient_id = ANY (v_users)),
      'held signup chips', (SELECT count(*) FROM smarter_private.signup_chips_held_by_break h WHERE h.user_id = ANY (v_users)),
      'club sizes', (SELECT jsonb_agg(jsonb_build_array(c.id, c.member_count, c.level) ORDER BY c.id)
                       FROM public.clubs c WHERE c.id = ANY (v_clubs)))
      INTO v_now;
  END LOOP;

  IF v_now IS DISTINCT FROM v_was THEN
    RAISE EXCEPTION 'more than the word changed: %', (
      SELECT string_agg(k, ', ') FROM jsonb_object_keys(v_now) k WHERE v_now -> k IS DISTINCT FROM v_was -> k);
  END IF;
  RAISE NOTICE '% memberships now say active', v_rows;
END
$one_word$;

ALTER TABLE public.club_members ADD CONSTRAINT club_members_status_words
  CHECK (status IN ('active', 'pending', 'suspended', 'banned', 'automatic')) NOT VALID;
ALTER TABLE public.club_members VALIDATE CONSTRAINT club_members_status_words;

COMMIT;
