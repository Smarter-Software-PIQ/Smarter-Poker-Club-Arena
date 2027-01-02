-- A rebuy tournament of six: two people and four Horses. A Horse cannot buy back in, and the one that wins brings the prize home.
SELECT ev.on(6, 1000) \g /dev/null
SELECT ev.event('mtt', NULL, 6, '30 minutes', '{"isRebuy":true,"rebuyCost":100,"rebuyChips":1000,"rebuyLevels":4,"maxRebuys":2,"lateRegistrationLevels":4,"payoutPercent":15}') AS t \gset
SELECT ev.enter(1, :'t');
SELECT ev.enter(2, :'t');
SELECT ev.starts(:'t', '110 seconds');
CALL ev.looks(6);
SELECT ev.is('four came', ev.horses(:'t'), 4);
CALL ev.launch(:'t');
SELECT array_agg(user_id ORDER BY user_id) AS h FROM public.tournament_players WHERE tournament_id = :'t' AND user_id > ev.p(9) \gset
-- Every rebuy, add-on and re-entry is paid from the wallet by this one primitive, and a Horse's wallet is empty.
SELECT ev.is('a rebuy has nothing to pay with', public.atomic_deduct_wallet_and_log((:'h'::uuid[])[2], 100, 'rebuy', 'Tournament rebuy', NULL, NULL, :'t'), false);
SELECT ev.is('the bank lent nothing for it', ev.bank(), 9600::numeric);
SELECT ev.play(:'t', (:'h'::uuid[])[1], ARRAY[(:'h'::uuid[])[2], (:'h'::uuid[])[3], ev.p(1), (:'h'::uuid[])[4], ev.p(2)]);
SELECT ev.finish(:'t', (:'h'::uuid[])[1]);
SELECT ev.is('places paid', (SELECT count(*) FROM public.tournament_payouts), 1::bigint);
SELECT ev.is('chips in Horse wallets', ev.held(), 0::numeric);
SELECT sum(amount) AS won FROM public.tournament_payouts WHERE user_id > ev.p(9) \gset
SELECT ev.is('the bank has every prize a Horse won', ev.bank(), 9600 + :won);
SELECT ev.all_home();
SELECT ev.is('every prize was paid once', (SELECT sum(amount) FROM public.tournament_payouts), 540::numeric);
