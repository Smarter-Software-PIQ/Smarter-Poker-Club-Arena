-- Off until the owner says so, only while Horses are on, remembered by the same owner and forgotten by the next.
SELECT ev.as(0) \g /dev/null
SELECT ev.is('events before Horses', public.fn_club_horses_set_events(ev.club(), true) ->> 'error', 'Turn On Horses First');
SELECT ev.is('Horses on leaves events off', public.fn_club_horses_set(ev.club(), true, 3, 1000) ->> 'events_enabled', 'false');
SELECT ev.event('sng', 3) AS t \gset
SELECT ev.enter(1, :'t');
CALL ev.looks(3);
SELECT ev.is('nobody is sent while events are off', ev.horses(:'t') + ev.expected(), 0);
SELECT ev.as(0) \g /dev/null
SELECT ev.is('on', public.fn_club_horses_set_events(ev.club(), true) ->> 'events_enabled', 'true');
SELECT ev.is('the change is on the record', (SELECT after_state ->> 'horses_in_events' FROM public.audit_trail WHERE club_id = ev.club() ORDER BY created_at DESC LIMIT 1), 'true');
SELECT ev.is('Horses off reads as events off', public.fn_club_horses_set(ev.club(), false, NULL, NULL) ->> 'events_enabled', 'false');
SELECT ev.is('and back on remembers', public.fn_club_horses_set(ev.club(), true, 3, 1000) ->> 'events_enabled', 'true');
-- A new owner. Nothing is lent on the last one's word, and his own yes to Horses is not a yes to events.
SELECT set_config('session_replication_role', 'replica', false) \g /dev/null
UPDATE public.clubs SET owner_id = ev.p(2) WHERE id = ev.club();
UPDATE public.club_members SET role = CASE WHEN user_id = ev.p(2) THEN 'owner' ELSE 'player' END WHERE club_id = ev.club() AND user_id IN (ev.p(0), ev.p(2));
SELECT set_config('session_replication_role', 'origin', false) \g /dev/null
CALL ev.looks(3);
SELECT ev.is('nobody is sent for an owner who has not asked', ev.horses(:'t') + ev.expected(), 0);
SELECT ev.as(2) \g /dev/null
SELECT ev.is('the new owner turns Horses on', public.fn_club_horses_set(ev.club(), true, 3, 1000) ->> 'enabled', 'true');
SELECT ev.is('and events stay off', public.fn_club_horses_state(ev.club()) ->> 'events_enabled', 'false');
