-- A bounty tournament of at least five, four minutes away, with two people in it: three Horses are sent, in time, and no
-- more. Then it starts, and a bounty paid to a
-- Horse on the way goes home at once while the Horse plays on.
SELECT ev.on(3, 250) \g /dev/null
SELECT ev.event('progressive_bounty', NULL, 5, '30 minutes', '{"bountyAmount":40,"isRebuy":true,"rebuyCost":100,"rebuyChips":1000,"rebuyLevels":4,"maxRebuys":2,"lateRegistrationLevels":4}') AS t \gset
SELECT ev.enter(1, :'t');
SELECT ev.enter(2, :'t');
CALL ev.looks(3);
SELECT ev.is('nobody is sent half an hour early', ev.horses(:'t') + ev.expected(), 0);
SELECT ev.starts(:'t', '210 seconds');
CALL ev.looks(3);
SELECT ev.is('nobody is sent when the limit does not cover all three', ev.horses(:'t') + ev.expected(), 0);
SELECT ev.is('and the owner is told why', ev.state() ->> 'events_waiting_for', 'limit');
SELECT ev.on(2, 1000) \g /dev/null
CALL ev.looks(3);
SELECT ev.is('nor when two Horses cannot make three', ev.horses(:'t') + ev.expected(), 0);
SELECT ev.on(5, 1000) \g /dev/null
SELECT ev.starts(:'t', '110 seconds');
CALL ev.looks(6);
SELECT ev.is('three came', ev.horses(:'t'), 3);
SELECT ev.is('and nobody more', ev.expected(), 0);
SELECT ev.is('the bank', ev.bank(), 9700::numeric);
CALL ev.launch(:'t');
SELECT array_agg(user_id ORDER BY user_id) AS h FROM public.tournament_players WHERE tournament_id = :'t' AND user_id > ev.p(9) \gset
-- A bounty on the way, by the payer every prize, bounty and correction goes through.
SELECT ev.is('the bounty was paid', public.fn_credit_and_log((:'h'::uuid[])[1], 20, 'tourney:' || :'t' || ':bounty:proof', 'bounty', 'A bounty', :'t'), true);
SELECT ev.is('the bounty is in the bank', ev.bank(), 9720::numeric);
SELECT ev.is('the Horse holds nothing', ev.held(), 0::numeric);
SELECT ev.is('and it is still in the event', (SELECT status || ' ' || returned FROM smarter_private.club_horse_visits WHERE horse_id = (:'h'::uuid[])[1]), 'open 20.00');
SELECT ev.is('what is at risk still counts the whole entry', (ev.state() ->> 'chips_out')::numeric, 300::numeric);
SELECT ev.books();

-- Somebody else holds the club's bank at the moment of the next bounty. The payment is neither refused nor made to wait: the
-- chips stay in the Horse's wallet, and the first look that finds the bank free takes them home.
CREATE EXTENSION IF NOT EXISTS dblink SCHEMA public;
SELECT public.dblink_connect('other', 'user=' || current_user || ' dbname=' || current_database() || ' host=' || split_part(current_setting('unix_socket_directories'), ',', 1) || ' port=' || current_setting('port')) \g /dev/null
SELECT public.dblink_exec('other', 'BEGIN') \g /dev/null
SELECT * FROM public.dblink('other', format('SELECT id FROM public.clubs WHERE id = %L FOR NO KEY UPDATE', ev.club())) x(id uuid) \g /dev/null
SELECT clock_timestamp() AS began \gset
SELECT ev.is('paid while the bank is held', public.fn_credit_and_log((:'h'::uuid[])[2], 20, 'tourney:' || :'t' || ':bounty:proof2', 'bounty', 'A bounty', :'t'), true);
SELECT ev.is('without a wait', clock_timestamp() - :'began'::timestamptz < interval '2 seconds', true);
SELECT ev.is('it waits in the wallet', ev.held(), 20::numeric);
SELECT ev.ask() \g /dev/null
SELECT ev.is('still, while the bank is held', ev.held(), 20::numeric);
SELECT public.dblink_exec('other', 'ROLLBACK') \g /dev/null
SELECT ev.ask() \g /dev/null
SELECT ev.is('and is home at the next look', ev.held(), 0::numeric);
SELECT ev.is('the bank', ev.bank(), 9740::numeric);
SELECT ev.is('still in the event', (SELECT status || ' ' || returned FROM smarter_private.club_horse_visits WHERE horse_id = (:'h'::uuid[])[2]), 'open 20.00');
SELECT ev.books();
