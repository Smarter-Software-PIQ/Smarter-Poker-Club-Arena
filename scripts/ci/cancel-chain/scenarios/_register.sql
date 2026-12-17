-- Humans 1..4 through fn_register_for_tournament, horses 5..6 through
-- fn_register_horse_for_tournament; player 4 unregisters and enters again.
SELECT set_config('request.jwt.claims', '{"sub":"a0000000-0000-0000-0000-000000000001","role":"authenticated","session_id":"b0000000-0000-0000-0000-000000000001"}', false) \g /dev/null
SELECT public.fn_register_for_tournament(:'tid'::uuid) ->> 'ok' AS registered_1;
SELECT set_config('request.jwt.claims', '{"sub":"a0000000-0000-0000-0000-000000000002","role":"authenticated","session_id":"b0000000-0000-0000-0000-000000000002"}', false) \g /dev/null
SELECT public.fn_register_for_tournament(:'tid'::uuid) ->> 'ok' AS registered_2;
SELECT set_config('request.jwt.claims', '{"sub":"a0000000-0000-0000-0000-000000000003","role":"authenticated","session_id":"b0000000-0000-0000-0000-000000000003"}', false) \g /dev/null
SELECT public.fn_register_for_tournament(:'tid'::uuid) ->> 'ok' AS registered_3;
SELECT set_config('request.jwt.claims', '{"sub":"a0000000-0000-0000-0000-000000000004","role":"authenticated","session_id":"b0000000-0000-0000-0000-000000000004"}', false) \g /dev/null
SELECT public.fn_register_for_tournament(:'tid'::uuid) ->> 'ok' AS registered_4;
SELECT public.fn_unregister_from_tournament(:'tid'::uuid) ->> 'ok' AS unregistered_4;
SELECT public.fn_register_for_tournament(:'tid'::uuid) ->> 'ok' AS reregistered_4;
SELECT set_config('request.jwt.claims', :'engine_claims', false) \g /dev/null
SELECT public.fn_register_horse_for_tournament(:'tid'::uuid, 'a0000000-0000-0000-0000-000000000005') ->> 'ok' AS horse_5;
SELECT public.fn_register_horse_for_tournament(:'tid'::uuid, 'a0000000-0000-0000-0000-000000000006') ->> 'ok' AS horse_6;
