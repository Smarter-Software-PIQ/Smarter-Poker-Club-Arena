\set ON_ERROR_STOP 1
\set club '\'11111111-1111-1111-1111-111111111111\''
\set owner '\'aaaaaaaa-0000-0000-0000-000000000001\''
\set agent '\'bbbbbbbb-0000-0000-0000-000000000002\''
\set rake '\'cccccccc-0000-0000-0000-000000000003\''
\set outsider '\'dddddddd-0000-0000-0000-000000000004\''
\set admin '\'eeeeeeee-0000-0000-0000-000000000005\''
CREATE FUNCTION pg_temp.assert(ok boolean, what text) RETURNS void LANGUAGE plpgsql AS $$ BEGIN IF ok IS NOT TRUE THEN RAISE EXCEPTION 'FAIL: %', what; END IF; RAISE NOTICE 'ok: %', what; END $$;

-- 1. A cashier ticket notifies its holder with the issuer, value, club and a link.
INSERT INTO tournament_tickets(club_id,issued_by,holder_id,value,note) VALUES (:club,:owner,:rake,35,'Cashier Ticket');
SELECT pg_temp.assert((SELECT count(*)=1 FROM notifications WHERE user_id=:rake AND type='ticket_received'
  AND message='KingFish Sent You A 35.00 Chip Ticket In Kings Club. It Is Waiting In Your Cashier Under Tickets.'
  AND link='/hub/club-arena/clubs/11111111-1111-1111-1111-111111111111/cashier?tab=tickets'), 'cashier ticket notifies holder');
-- 2. A satellite award (entry only, platform source) says "You Won" and is never limited.
INSERT INTO tournament_tickets(club_id,issued_by,holder_id,value,note,redemption_mode,source_satellite_id) VALUES (:club,:agent,:rake,200,'Satellite Award','tournament_entry_only',gen_random_uuid());
SELECT pg_temp.assert((SELECT count(*)=1 FROM notifications WHERE user_id=:rake AND message LIKE 'You Won A 200.00 Chip Tournament Entry Ticket In Kings Club.%'), 'satellite award notifies');
-- 3. A ticket to yourself, or a non-issued row, sends no notice.
INSERT INTO tournament_tickets(club_id,issued_by,holder_id,value) VALUES (:club,:owner,:owner,5);
SELECT pg_temp.assert((SELECT count(*)=0 FROM notifications WHERE user_id=:owner), 'self ticket silent');
-- 4. A broken notice never blocks the ticket.
ALTER TABLE notifications ADD CONSTRAINT boom CHECK (type <> 'ticket_received') NOT VALID;
INSERT INTO tournament_tickets(club_id,issued_by,holder_id,value) VALUES (:club,:owner,:rake,1);
SELECT pg_temp.assert((SELECT count(*)=1 FROM tournament_tickets WHERE value=1), 'ticket survives failed notice');
ALTER TABLE notifications DROP CONSTRAINT boom;

-- 5. Limit: only an owner may set it.
SELECT set_config('request.jwt.claim.sub', :agent, false);
SELECT pg_temp.assert((fn_cashier_set_ticket_send_limit(:club, 50)->>'success')::boolean = false, 'agent cannot set limit');
SELECT set_config('request.jwt.claim.sub', :owner, false);
SELECT pg_temp.assert((fn_cashier_set_ticket_send_limit(:club, 50.005)->>'success')::boolean = false, 'limit rejects thousandths');
SELECT pg_temp.assert((fn_cashier_set_ticket_send_limit(:club, 50)->>'success')::boolean, 'owner sets 50 limit');
-- 6. The agent may send up to 50 today; the next one is refused with CATL1 and nothing is written.
INSERT INTO tournament_tickets(club_id,issued_by,holder_id,value) VALUES (:club,:agent,:rake,30);
INSERT INTO tournament_tickets(club_id,issued_by,holder_id,value) VALUES (:club,:agent,:rake,20);
DO $$ BEGIN
  BEGIN
    INSERT INTO tournament_tickets(club_id,issued_by,holder_id,value) VALUES ('11111111-1111-1111-1111-111111111111','bbbbbbbb-0000-0000-0000-000000000002','cccccccc-0000-0000-0000-000000000003',0.01);
    RAISE EXCEPTION 'FAIL: over-limit ticket was written';
  EXCEPTION WHEN SQLSTATE 'CATL1' THEN
    PERFORM pg_temp.assert(SQLERRM = 'Daily Ticket Limit Reached: 0.00 Of 50.00 Chips Left Today', 'over limit refused: '||SQLERRM);
  END;
END $$;
-- 7. The satellite award from step 2 did not count; the owner is never limited.
INSERT INTO tournament_tickets(club_id,issued_by,holder_id,value) VALUES (:club,:owner,:rake,500);
SELECT pg_temp.assert(true, 'owner sends 500 past the limit');
-- 8. Yesterday's sends do not count.
UPDATE tournament_tickets SET created_at = now() - interval '2 days' WHERE issued_by=:agent AND value=30;
INSERT INTO tournament_tickets(club_id,issued_by,holder_id,value) VALUES (:club,:agent,:rake,30);
SELECT pg_temp.assert(true, 'yesterday no longer counts');

-- 9. Cancel with reason: issuer only, reason required, one notice, replay quiet.
SELECT set_config('request.jwt.claim.sub', :owner, false);
SELECT id AS rake35 FROM tournament_tickets WHERE value=35 \gset
SELECT pg_temp.assert((fn_cashier_cancel_ticket_with_reason(:'rake35', ' x ')->>'success')::boolean = false, 'short reason refused');
SELECT set_config('request.jwt.claim.sub', :agent, false);
SELECT pg_temp.assert(fn_cashier_cancel_ticket_with_reason(:'rake35', 'Sent By Mistake')->>'error' = 'Only The Issuer May Cancel A Ticket', 'non issuer refused');
SELECT set_config('request.jwt.claim.sub', :owner, false);
SELECT pg_temp.assert((fn_cashier_cancel_ticket_with_reason(:'rake35', '  Sent   By Mistake ')->>'success')::boolean, 'issuer cancels');
SELECT pg_temp.assert((SELECT status FROM tournament_tickets WHERE id=:'rake35')='cancelled', 'ticket cancelled');
SELECT pg_temp.assert((SELECT count(*)=1 FROM notifications WHERE user_id=:rake AND type='ticket_cancelled'
  AND message='KingFish Took Back Your 35.00 Chip Ticket In Kings Club. Reason: Sent By Mistake'), 'holder told who and why');
SELECT pg_temp.assert((fn_cashier_cancel_ticket_with_reason(:'rake35', 'Again')->>'replayed')::boolean, 'replay succeeds');
SELECT pg_temp.assert((SELECT count(*)=1 FROM notifications WHERE type='ticket_cancelled'), 'replay sends no second notice');
-- 10. A cancelled ticket frees the limit.
SELECT id AS a30 FROM tournament_tickets WHERE issued_by=:agent AND value=30 AND created_at > now()-interval '1 hour' \gset
SELECT set_config('request.jwt.claim.sub', :agent, false);
SELECT pg_temp.assert((fn_cashier_cancel_ticket_with_reason(:'a30', 'Wrong Player')->>'success')::boolean, 'agent cancels own');
SELECT pg_temp.assert(fn_ca_ticket_sent_today(:club, :agent) = 20, 'sent today drops to 20');

-- 11. Ticket book per viewer.
SELECT set_config('request.jwt.claim.sub', :rake, false);
SELECT fn_cashier_ticket_book(:club) AS b \gset
SELECT pg_temp.assert((:'b'::jsonb->>'held_count')::int = 5 AND (:'b'::jsonb->>'held_value')::numeric = 751, 'rake holds 5 worth 751: '||:'b');
SELECT pg_temp.assert(:'b'::jsonb->'club_outstanding_value' = 'null'::jsonb, 'player sees no club total');
SELECT pg_temp.assert(jsonb_array_length(:'b'::jsonb->'cancel_reasons') = 2, 'player sees both reasons');
SELECT set_config('request.jwt.claim.sub', :agent, false);
SELECT fn_cashier_ticket_book(:club) AS b \gset
SELECT pg_temp.assert((:'b'::jsonb->>'limit_applies')::boolean AND (:'b'::jsonb->>'sent_today')::numeric = 20 AND (:'b'::jsonb->>'daily_limit')::numeric = 50 AND (:'b'::jsonb->>'sent_open_count')::int = 3, 'agent book: '||:'b');
SELECT set_config('request.jwt.claim.sub', :admin, false);
SELECT fn_cashier_ticket_book(:club) AS b \gset
SELECT pg_temp.assert((:'b'::jsonb->>'is_management')::boolean AND (:'b'::jsonb->>'club_outstanding_count')::int = 6 AND NOT (:'b'::jsonb->>'is_owner')::boolean, 'admin sees club outstanding: '||:'b');
SELECT set_config('request.jwt.claim.sub', :outsider, false);
SELECT pg_temp.assert(fn_cashier_ticket_book(:club)->>'error' = 'Not A Member Of This Club', 'outsider refused');
SELECT set_config('request.jwt.claim.sub', '', false);
SELECT pg_temp.assert(fn_cashier_ticket_book(:club)->>'error' = 'Not Authenticated', 'anonymous refused');

-- 12. Grants: browser roles call the three doors, never the helpers or tables.
SELECT pg_temp.assert(has_function_privilege('authenticated','fn_cashier_ticket_book(uuid)','EXECUTE')
  AND has_function_privilege('authenticated','fn_cashier_cancel_ticket_with_reason(uuid,text)','EXECUTE')
  AND has_function_privilege('authenticated','fn_cashier_set_ticket_send_limit(uuid,numeric)','EXECUTE'), 'doors open to signed in');
SELECT pg_temp.assert(NOT has_function_privilege('anon','fn_cashier_ticket_book(uuid)','EXECUTE')
  AND NOT has_function_privilege('authenticated','fn_ca_ticket_sent_today(uuid,uuid)','EXECUTE')
  AND NOT has_table_privilege('authenticated','ca_ticket_cancel_reasons','SELECT')
  AND NOT has_table_privilege('anon','ca_club_ticket_send_limits','SELECT'), 'helpers and tables closed');
-- 13. Owner clears the limit.
SELECT set_config('request.jwt.claim.sub', :owner, false);
SELECT pg_temp.assert((fn_cashier_set_ticket_send_limit(:club, NULL)->>'success')::boolean, 'owner clears limit');
INSERT INTO tournament_tickets(club_id,issued_by,holder_id,value) VALUES (:club,:agent,:rake,1000);
SELECT pg_temp.assert(true, 'no limit after clearing');
SELECT 'ALL_TICKET_BOOK_CASES_PASSED';
