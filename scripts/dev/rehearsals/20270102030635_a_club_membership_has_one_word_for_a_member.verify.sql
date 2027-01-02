-- Plays 20270102030635 and 20270102034914 against production's own triggers in the schema-only copy, at production's size: 499
-- approved memberships (494 Horses) among 3,676. $mig$, $rest$ and $rule$ hold the migrations' own statements, byte for byte
-- (tests/a-club-membership-has-one-word.law.test.ts compares them). Everything rolls back: the pass is the final error.
DO $verify$
DECLARE
  c_block constant text := $mig$DO $one_word$
DECLARE
  c_most  constant integer := 250;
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
$one_word$;$mig$;
  c_rest constant text := $rest$DO $one_word$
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
$one_word$;$rest$;
  c_rule constant text := $rule$ALTER TABLE public.club_members ADD CONSTRAINT club_members_status_words
  CHECK (status IN ('active', 'pending', 'suspended', 'banned', 'automatic')) NOT VALID;
ALTER TABLE public.club_members VALIDATE CONSTRAINT club_members_status_words;$rule$;
  c_felt  constant uuid := 'a0000000-0000-0000-0000-000000000001';
  c_kings constant uuid := 'a41434bb-8d0c-400a-8f0d-e8b3d65afed4';
  c_union constant uuid := 'fade0000-0000-0000-0000-000000000001';
  c_owner constant uuid := '47965354-0e56-43ef-931c-ddaab82af765';
  x record; m text; n integer; t timestamptz; ms_half numeric; ms_rest numeric; ms_rule numeric;
BEGIN
  ALTER TABLE public.club_members DROP CONSTRAINT club_members_status_words;
  -- Rows are seeded the way a restore seeds them, which these tables refuse in production.
  FOR x IN SELECT tgrelid::regclass AS rel FROM pg_trigger WHERE tgname = 'aaa_ca_refuse_replica_money_write' LOOP
    EXECUTE format('ALTER TABLE %s DISABLE TRIGGER aaa_ca_refuse_replica_money_write', x.rel);
  END LOOP;
  SET LOCAL session_replication_role = replica;
  INSERT INTO public.unions (id, name, owner_id, slug) VALUES (c_union, 'Midway Union', c_owner, 'midway') ON CONFLICT DO NOTHING;
  INSERT INTO public.clubs (id, name, owner_id, union_id, asset)
    SELECT i, n_, c_owner, c_union, 'chips' FROM (VALUES (c_felt, 'The Felt Society'), (c_kings, 'KINGS CLUB'), (md5('club3')::uuid, 'Third Club')) c(i, n_)
    ON CONFLICT DO NOTHING;
  INSERT INTO public.union_clubs (union_id, club_id) SELECT c_union, id FROM public.clubs WHERE id IN (c_felt, c_kings, md5('club3')::uuid) ON CONFLICT DO NOTHING;
  INSERT INTO public.profiles (id, username, is_horse, phone_verified, created_at)
    SELECT md5('p' || i)::uuid, 'verify_' || i, i <= 494, false, '2026-03-15' FROM generate_series(1, 2300) i ON CONFLICT DO NOTHING;
  INSERT INTO public.profiles (id, username, created_at) VALUES (c_owner, 'verify_owner', '2026-01-01') ON CONFLICT DO NOTHING;
  INSERT INTO auth.users (id) SELECT p.id FROM public.profiles p ON CONFLICT DO NOTHING;
  INSERT INTO public.club_members (club_id, user_id, role, status, is_active, is_bot, chip_balance, promo_balance, agent_id, membership_lifecycle_status, joined_at, created_at)
    SELECT c_felt, md5('p' || i)::uuid, 'player', 'approved', true, i <= 494, 11217.27, 0, c_owner, 'active', '2026-04-09'::timestamptz, '2026-04-09'::timestamptz FROM generate_series(1, 495) i
    UNION ALL SELECT c_kings, md5('p' || i)::uuid, CASE WHEN i = 499 THEN 'co_owner' ELSE 'player' END, 'approved', true, false, 0, 0, c_owner, 'active', '2026-03-15'::timestamptz, '2026-03-15'::timestamptz FROM generate_series(496, 499) i
    UNION ALL SELECT c_kings, md5('p' || i)::uuid, 'player', 'active', true, false, 5, 0, c_owner, 'active', '2026-11-15'::timestamptz, '2026-11-15'::timestamptz FROM generate_series(500, 1300) i
    UNION ALL SELECT md5('club3')::uuid, md5('p' || i)::uuid, 'player', 'active', true, false, 5, 0, c_owner, 'active', '2026-11-15'::timestamptz, '2026-11-15'::timestamptz FROM generate_series(1301, 2280) i
    UNION ALL SELECT md5('club3')::uuid, md5('p' || i)::uuid, 'player', 'suspended', false, false, 0, 0, NULL::uuid, 'departed', '2026-04-09'::timestamptz, '2026-04-09'::timestamptz FROM generate_series(1, 1300) i
    UNION ALL SELECT c_felt, c_owner, 'owner', 'active', true, false, 0, 0, NULL::uuid, 'active', '2026-01-01'::timestamptz, '2026-01-01'::timestamptz
    UNION ALL SELECT c_kings, c_owner, 'owner', 'active', true, false, 0, 0, NULL::uuid, 'active', '2026-01-01'::timestamptz, '2026-01-01'::timestamptz;
  INSERT INTO public.ca_private_record_transport_state (singleton, supabase_enabled) VALUES (true, true) ON CONFLICT DO NOTHING;
  SET LOCAL session_replication_role = origin;
  ANALYZE public.club_members;
  ANALYZE public.profiles;
  PERFORM public.fn_apply_club_ladder(c_felt), public.fn_apply_club_ladder(c_kings);
  SET CONSTRAINTS ALL IMMEDIATE;
  SET CONSTRAINTS ALL DEFERRED;
  RAISE NOTICE '% approved of % memberships', (SELECT count(*) FROM public.club_members WHERE status = 'approved'), (SELECT count(*) FROM public.club_members);

  -- 1. What it must refuse, asked of every row at once. Each case is undone before the next.
  CREATE FUNCTION pg_temp.move() RETURNS trigger LANGUAGE plpgsql AS $f$
  BEGIN
    IF TG_ARGV[0] = 'notice' THEN INSERT INTO public.notifications (user_id, type, title) VALUES (NEW.user_id, 'system', 'verify');
    ELSIF TG_ARGV[0] = 'diamond' THEN UPDATE public.profiles SET diamonds = COALESCE(diamonds, 0) + 1 WHERE id = NEW.user_id;
    ELSE NEW.promo_balance := COALESCE(NEW.promo_balance, 0) + 25; END IF;
    RETURN NEW;
  END $f$;
  FOR x IN SELECT * FROM (VALUES
    ('a member owed the paid signup chips', '%can be owed signup chips%', $q$INSERT INTO public.vip_signup_promo_awards (user_id, stripe_subscription_id, stripe_invoice_id, paid_at, amount_paid_cents)
       VALUES (md5('p497')::uuid, 'sub_verify', 'in_verify', now(), 100)$q$),
    ('a member inside the free signup window', '%can be owed signup chips%', $q$UPDATE public.profiles SET phone_verified = true, created_at = now() WHERE id = md5('p497')::uuid$q$),
    ('a notice', 'more than the word changed: %notices%', $q$ALTER TABLE public.notifications DISABLE TRIGGER USER;
       CREATE TRIGGER zzzz_verify BEFORE UPDATE OF status ON public.club_members FOR EACH ROW EXECUTE FUNCTION pg_temp.move('notice')$q$),
    ('a Diamond', 'more than the word changed: %diamonds%', $q$ALTER TABLE public.profiles DISABLE TRIGGER USER;
       CREATE TRIGGER zzzz_verify BEFORE UPDATE OF status ON public.club_members FOR EACH ROW EXECUTE FUNCTION pg_temp.move('diamond')$q$),
    ('a chip', 'more than the word changed: %chips%', $q$CREATE TRIGGER zzzz_verify BEFORE UPDATE OF status ON public.club_members FOR EACH ROW EXECUTE FUNCTION pg_temp.move('chip')$q$)
  ) q(what, says, change) LOOP
    m := NULL;
    BEGIN
      SET LOCAL session_replication_role = replica;
      EXECUTE x.change;
      SET LOCAL session_replication_role = origin;
      EXECUTE c_rest;
      RAISE EXCEPTION 'it went through';
    EXCEPTION WHEN OTHERS THEN m := SQLERRM; END;
    IF m NOT LIKE x.says THEN RAISE EXCEPTION 'VERIFY FAILED %: %', x.what, m; END IF;
    RAISE NOTICE 'refused, %: %', x.what, m;
  END LOOP;

  -- 2. The change, timed with everything COMMIT would run, then the rule.
  FOR x IN SELECT tgrelid::regclass AS rel FROM pg_trigger WHERE tgname = 'aaa_ca_refuse_replica_money_write' LOOP
    EXECUTE format('ALTER TABLE %s ENABLE ALWAYS TRIGGER aaa_ca_refuse_replica_money_write', x.rel);
  END LOOP;
  t := clock_timestamp();
  EXECUTE c_block;
  SET CONSTRAINTS ALL IMMEDIATE;
  ms_half := round(extract(epoch FROM clock_timestamp() - t) * 1000);
  SELECT count(*) INTO n FROM public.club_members WHERE status = 'approved';
  IF n <> 249 THEN RAISE EXCEPTION 'VERIFY FAILED % rows left after the first half, not 249', n; END IF;
  -- The second file is a transaction of its own: what the first one signalled is forgotten.
  PERFORM set_config('ca.roster_signaled_clubs', '', true), set_config('ca.member_record_signaled_users', '', true), set_config('ca.member_record_signaled_topics', '', true);
  SET CONSTRAINTS ALL DEFERRED;
  t := clock_timestamp();
  EXECUTE c_rest;
  SET CONSTRAINTS ALL IMMEDIATE;
  ms_rest := round(extract(epoch FROM clock_timestamp() - t) * 1000);
  t := clock_timestamp();
  EXECUTE c_rule;
  ms_rule := round(extract(epoch FROM clock_timestamp() - t) * 1000);
  SELECT count(*) INTO n FROM public.club_members cm JOIN public.profiles p ON p.id = cm.user_id
    WHERE cm.status = 'active' AND cm.club_id = c_felt AND p.is_horse AND cm.chip_balance = 11217.27;
  IF n <> 494 THEN RAISE EXCEPTION 'VERIFY FAILED % Horses, not 494', n; END IF;
  SELECT count(*) INTO n FROM public.club_members WHERE status = 'active' AND user_id IN (SELECT md5('p' || i)::uuid FROM generate_series(495, 499) i);
  IF n <> 5 THEN RAISE EXCEPTION 'VERIFY FAILED % people, not 5', n; END IF;
  IF EXISTS (SELECT 1 FROM public.club_members WHERE status = 'approved') THEN RAISE EXCEPTION 'VERIFY FAILED an approved row is left'; END IF;
  IF NOT public.is_club_member(c_felt, md5('p1')::uuid) THEN RAISE EXCEPTION 'VERIFY FAILED still not a member to is_club_member'; END IF;
  RAISE NOTICE 'history %, audit %, management events %, notices %',
    (SELECT count(*) FROM public.accounting_agreement_history), (SELECT count(*) FROM public.audit_trail),
    (SELECT count(*) FROM public.game_management_events), (SELECT count(*) FROM public.notifications);

  -- 3. The word cannot come back; the words in use are taken; a second run changes nothing.
  BEGIN
    UPDATE public.club_members SET status = 'approved' WHERE user_id = md5('p1')::uuid AND club_id = c_felt;
    RAISE EXCEPTION 'VERIFY FAILED the word came back';
  EXCEPTION WHEN check_violation THEN NULL; END;
  BEGIN
    FOREACH m IN ARRAY ARRAY['suspended', 'banned', 'pending', 'active'] LOOP
      UPDATE public.club_members SET status = m WHERE user_id = md5('p2')::uuid AND club_id = c_felt;
    END LOOP;
  EXCEPTION WHEN check_violation THEN RAISE EXCEPTION 'VERIFY FAILED the rule refuses %', m; END;
  EXECUTE c_block;
  EXECUTE c_rest;

  RAISE EXCEPTION 'VERIFY PASSED 250 rows in % ms and 249 in % ms with every deferred check, the rule in % ms, 5 wrong states refused, the word refused after it', ms_half, ms_rest, ms_rule;
END $verify$;
