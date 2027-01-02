-- A 3-handed Sit & Go: one person, two Horses, one at a time. Played out; a Horse wins, the person is second.
SELECT ev.on(3, 1000) \g /dev/null
SELECT ev.event('sng', 3) AS t \gset
SELECT ev.is('Horses before anybody enters', ev.ask(2), 0);
SELECT ev.enter(1, :'t');
SELECT ev.chips() AS chips \gset
SELECT ev.is('Horses after one look', ev.ask(1), 1);
SELECT ev.is('the bank has lent one entry', ev.bank(), 9900::numeric);
SELECT ev.is('the Horse holds nothing', ev.held(), 0::numeric);
SELECT ev.is('the field after the second look', ev.ask(1) + 1, 2);
SELECT ev.is('nobody is asked into a full game', ev.ask(2), 0);
SELECT ev.is('state', ev.state() - ARRAY['bank','enabled_at','refusal','stopped_at','stopped_reason'],
  '{"success":true,"available":true,"enabled":true,"max_horses":3,"max_chips":1000,"playing":2,"chips_out":200,"at_risk":200,"lost_7_days":0,"limit_days":7,"owner_max_chips":1000,"may_raise":false,"result":0,"waiting_for":null,"events_available":true,"events_enabled":true,"events_waiting":2,"events_finishing":0,"events_waiting_for":null}'::jsonb);
CALL ev.launch(:'t');
SELECT ev.is('events finishing', (ev.state() ->> 'events_finishing')::integer, 2);
SELECT array_agg(user_id ORDER BY user_id) AS h FROM public.tournament_players WHERE tournament_id = :'t' AND user_id <> ev.p(1) \gset
-- Off while it is played: nobody is pulled out of a game people paid for.
SELECT ev.as(0) \g /dev/null
SELECT ev.is('off leaves the two in the game', (public.fn_club_horses_set(ev.club(), false, NULL, NULL) ->> 'events_finishing')::integer, 2);
SELECT ev.play(:'t', (:'h'::uuid[])[1], ARRAY[(:'h'::uuid[])[2], ev.p(1)]);
SELECT ev.finish(:'t', (:'h'::uuid[])[1]);
-- 300 in, 30 in fees, 270 in prizes: 189 to the winner, 81 to the person.
SELECT ev.is('the person''s wallet', (SELECT chip_balance FROM public.club_members WHERE club_id = ev.club() AND user_id = ev.p(1)), 981::numeric);
SELECT ev.is('the winner''s prize is already in the bank', ev.held(), 0::numeric);
SELECT ev.is('the bank', ev.bank(), 9800 + 189::numeric);
SELECT ev.all_home();
SELECT ev.is('the visits', (SELECT jsonb_agg(jsonb_build_array(lent, returned + late_returned) ORDER BY returned + late_returned) FROM smarter_private.club_horse_visits), '[[100,0],[100,189]]'::jsonb);
