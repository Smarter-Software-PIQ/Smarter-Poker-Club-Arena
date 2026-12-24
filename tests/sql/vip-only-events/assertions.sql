\set ON_ERROR_STOP on
CREATE FUNCTION pg_temp.ok(p_name text, p_pass boolean, p_detail text DEFAULT NULL)
 RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF p_pass IS NOT TRUE THEN RAISE EXCEPTION 'FAILED %: %', p_name, p_detail; END IF;
  RAISE NOTICE 'ok %', p_name;
END $$;
-- 'till' when the door let the player through to the money, else the reason it gave.
CREATE FUNCTION pg_temp.knock(p_door text, p_event uuid, p_user uuid) RETURNS text LANGUAGE plpgsql AS $$
DECLARE r jsonb;
BEGIN
  PERFORM set_config('request.jwt.claim.sub', p_user::text, true);
  IF p_door = 'horse' THEN
    UPDATE public.profiles SET is_horse = true WHERE id = p_user;
    r := public.fn_register_horse_for_tournament_before_maintenance_gate(p_event, p_user);
  ELSIF p_door = 'rematch' THEN
    r := public.fn_ca_rematch_register_core_for_payer(p_event, false, p_user);
  ELSE
    r := public.fn_register_for_tournament_before_atomic_capacity_20260907(p_event, false);
  END IF;
  RETURN r->>'reason';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM = 'reached the till' THEN RETURN 'till'; END IF;
  RAISE;
END $$;

INSERT INTO public.tournaments (id, status, buy_in_amount, buy_in_fee, club_id, name, start_time, is_vip_only) VALUES
  ('eeeeeeee-0000-4000-8000-000000000001', 'REGISTERING', 0, 0, 'cccccccc-0000-4000-8000-000000000001', 'VIP', now() + interval '1 hour', true),
  ('eeeeeeee-0000-4000-8000-000000000002', 'REGISTERING', 0, 0, 'cccccccc-0000-4000-8000-000000000001', 'Open', now() + interval '1 hour', false);
INSERT INTO public.profiles (id, is_vip, vip_tier, vip_expires_at) VALUES
  ('aaaaaaaa-0000-4000-8000-000000000001', true,  'monthly',  now() + interval '9 days'),
  ('aaaaaaaa-0000-4000-8000-000000000002', true,  'lifetime', now() - interval '9 days'),
  ('aaaaaaaa-0000-4000-8000-000000000003', false, NULL, NULL),
  ('aaaaaaaa-0000-4000-8000-000000000004', true,  'monthly',  now() - interval '1 day'),
  ('aaaaaaaa-0000-4000-8000-000000000005', false, NULL, NULL),
  ('aaaaaaaa-0000-4000-8000-000000000006', false, NULL, NULL),
  ('aaaaaaaa-0000-4000-8000-000000000007', false, NULL, NULL);
INSERT INTO public.fixture_trials VALUES
  ('aaaaaaaa-0000-4000-8000-000000000005', now() - interval '1 day', now() + interval '6 days');
INSERT INTO public.premium_feature_access (user_id, feature_key, expires_at) VALUES
  ('aaaaaaaa-0000-4000-8000-000000000006', 'daily_unlock_all', now() + interval '7 days');
INSERT INTO public.club_members VALUES
  ('cccccccc-0000-4000-8000-000000000001', 'aaaaaaaa-0000-4000-8000-000000000007', 'owner');

DO $$
DECLARE
  v_door text; w record; got text;
  vip constant uuid := 'eeeeeeee-0000-4000-8000-000000000001';
  open constant uuid := 'eeeeeeee-0000-4000-8000-000000000002';
BEGIN
  FOREACH v_door IN ARRAY ARRAY['self', 'rematch', 'horse'] LOOP
    FOR w IN SELECT * FROM (VALUES
      (1, 'a paid VIP', 'till'), (2, 'a Lifetime member whose old end date has passed', 'till'),
      (3, 'a player without VIP', 'vip_only'), (4, 'an ended VIP', 'vip_only'),
      (5, 'a player on the free first week', 'vip_only'), (6, 'a player on a week pass', 'vip_only'),
      (7, 'the club''s own owner without VIP', 'vip_only')) AS who(n, name, want) LOOP
      got := pg_temp.knock(v_door, vip, ('aaaaaaaa-0000-4000-8000-00000000000' || w.n)::uuid);
      IF got IS DISTINCT FROM w.want THEN
        RAISE EXCEPTION 'FAILED % at the % door: % instead of %', w.name, v_door, got, w.want;
      END IF;
      got := pg_temp.knock(v_door, open, ('aaaaaaaa-0000-4000-8000-00000000000' || w.n)::uuid);
      IF got IS DISTINCT FROM 'till' THEN
        RAISE EXCEPTION 'FAILED % was refused an open event at the % door: %', w.name, v_door, got;
      END IF;
    END LOOP;
    PERFORM pg_temp.ok('the ' || v_door || ' door admits members only to a VIP-only event, and everybody to another', true);
  END LOOP;
  PERFORM pg_temp.ok('a refusal records nothing',
    NOT EXISTS (SELECT 1 FROM public.tournament_players)
    AND (SELECT bool_and(current_players = 0) FROM public.tournaments));
  PERFORM pg_temp.ok('the ticket door asks the same question',
    (SELECT prosrc LIKE '%AND NOT public.fn_vip_only_event_admits(v_uid) THEN%' AND prosrc NOT LIKE '%pr.is_vip%'
       FROM pg_proc WHERE proname = 'fn_ca_register_for_tournament_with_ticket_for'));
  PERFORM pg_temp.ok('the weekly freeroll is on the schedule, VIP only, switched off, with no prize',
    (SELECT count(*) = 1 AND bool_and(NOT active AND (config->>'isVipOnly')::boolean AND config->>'buyIn' = '0'
                                      AND config->>'guaranteedPrize' = '0' AND days_of_week = ARRAY[0])
       FROM public.tournament_schedules));
END $$;
