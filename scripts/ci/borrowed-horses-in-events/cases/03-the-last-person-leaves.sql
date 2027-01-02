-- The only person leaves before it starts. Every Horse is out at the next look, with its whole entry.
SELECT ev.on(4, 1000) \g /dev/null
SELECT ev.event('sng', 4) AS t \gset
SELECT ev.event('spin', 3) AS s \gset
SELECT ev.enter(1, :'t');
SELECT ev.enter(2, :'s');
SELECT ev.chips() AS chips \gset
CALL ev.looks(7);
SELECT ev.is('Horses came', ev.horses(:'t') + ev.horses(:'s'), 4);
SELECT ev.is('the bank', ev.bank(), 9600::numeric);
SELECT ev.leave(1, :'t');
SELECT ev.is('nobody is pulled from the person''s own leave', ev.horses(:'t') > 0, true);
SELECT ev.ask() \g /dev/null
SELECT ev.is('Horses left behind', ev.horses(:'t'), 0);
SELECT ev.is('the other game keeps its own', ev.horses(:'s') > 0, true);
SELECT ev.leave(2, :'s');
SELECT ev.ask() \g /dev/null
SELECT ev.is('Horses in the Spin', ev.horses(:'s'), 0);
SELECT ev.is('the bank is whole', ev.bank(), 10000::numeric);
SELECT ev.all_home();
SELECT ev.is('every chip is back', ev.chips(), :chips);
SELECT ev.is('chairs left', (SELECT count(*) FROM public.table_seats s WHERE s.left_at IS NULL), 0::bigint);
