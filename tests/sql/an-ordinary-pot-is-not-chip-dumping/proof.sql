-- Behaviour proof for 20261222161221. Every RAISE is a failed expectation.
-- The last line printed is PROOF-OK and nothing else may print it.
DO $proof$
DECLARE
  -- An ordinary pot: one person lost promo chips to another in one hand.
  u_lost      uuid := '10000000-0000-0000-0000-000000000001';
  u_won       uuid := '10000000-0000-0000-0000-000000000002';
  -- A provable heads-up pot with a custody amount is still one pot.
  u_hu_lost   uuid := '10000000-0000-0000-0000-000000000003';
  u_hu_won    uuid := '10000000-0000-0000-0000-000000000004';
  -- Findings.
  u_dumper    uuid := '10000000-0000-0000-0000-000000000005';
  u_receiver  uuid := '10000000-0000-0000-0000-000000000006';
  u_flagged   uuid := '10000000-0000-0000-0000-000000000007';
  u_ruled     uuid := '10000000-0000-0000-0000-000000000008';
  -- Horse pairs and cleared rows.
  u_horse     uuid := '10000000-0000-0000-0000-000000000009';
  u_beat      uuid := '10000000-0000-0000-0000-000000000010';
  u_cleared   uuid := '10000000-0000-0000-0000-000000000011';
  u_clean     uuid := '10000000-0000-0000-0000-000000000012';
  u uuid;
BEGIN
  INSERT INTO public.profiles(id, is_horse)
  SELECT x, x = u_horse FROM unnest(ARRAY[u_lost, u_won, u_hu_lost, u_hu_won, u_dumper, u_receiver,
    u_flagged, u_ruled, u_horse, u_beat, u_cleared, u_clean]) AS x;

  -- 1. THE REGRESSION: unreleased promo integrity cases between two people.
  INSERT INTO public.ca_promo_integrity_cases(source_user_id, recipient_id, amount, evidence) VALUES
    (u_lost, u_won, 0, '{"attribution":"evidence_only"}'),
    (u_hu_lost, u_hu_won, 12.5, '{"attribution":"provable_heads_up_lower_bound"}');
  FOREACH u IN ARRAY ARRAY[u_lost, u_won, u_hu_lost, u_hu_won] LOOP
    IF smarter_private.bankroll_challenge_has_chip_dumping(u) THEN
      RAISE EXCEPTION 'an ordinary pot disqualified %', u;
    END IF;
  END LOOP;

  -- 2. A pair finding between two people disqualifies both.
  INSERT INTO public.collusion_tracking VALUES (u_dumper, u_receiver, 'CHIP_DUMP', 'open');
  IF NOT smarter_private.bankroll_challenge_has_chip_dumping(u_dumper)
     OR NOT smarter_private.bankroll_challenge_has_chip_dumping(u_receiver) THEN
    RAISE EXCEPTION 'a pair finding between two people must disqualify both';
  END IF;

  -- 3. An anti-cheat flag and an owner ruling disqualify.
  INSERT INTO public.anti_cheat_flags VALUES (u_flagged, 'chip_dumping', 'actioned');
  INSERT INTO public.ca_bankroll_challenge_entries VALUES (u_ruled, 'ended', 'chip_dumping');
  IF NOT smarter_private.bankroll_challenge_has_chip_dumping(u_flagged)
     OR NOT smarter_private.bankroll_challenge_has_chip_dumping(u_ruled) THEN
    RAISE EXCEPTION 'an anti-cheat flag and an owner ruling must disqualify';
  END IF;

  -- 4. A pair finding with a horse, and cleared or dismissed rows, do not.
  INSERT INTO public.collusion_tracking VALUES
    (u_horse, u_beat, 'CHIP_DUMP', 'open'),
    (u_cleared, u_clean, 'CHIP_DUMP', 'cleared');
  INSERT INTO public.anti_cheat_flags VALUES (u_cleared, 'chip_dumping', 'dismissed');
  INSERT INTO public.ca_bankroll_challenge_entries VALUES (u_cleared, 'ended', 'busted');
  FOREACH u IN ARRAY ARRAY[u_beat, u_cleared, u_clean] LOOP
    IF smarter_private.bankroll_challenge_has_chip_dumping(u) THEN
      RAISE EXCEPTION 'a horse pair or a cleared row disqualified %', u;
    END IF;
  END LOOP;

  -- 5. A browser role cannot call the check.
  IF has_function_privilege('anon', 'smarter_private.bankroll_challenge_has_chip_dumping(uuid)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'smarter_private.bankroll_challenge_has_chip_dumping(uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION 'the check is callable by a browser role';
  END IF;
END
$proof$;
SELECT 'PROOF-OK';
