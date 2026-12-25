CREATE TABLE tournaments (id uuid PRIMARY KEY, club_id uuid, name text);
CREATE TABLE tournament_ticket_entry_targets(ticket_id uuid PRIMARY KEY, club_id uuid, holder_id uuid, tournament_id uuid);
CREATE TABLE chip_ledger(club_id uuid, to_entity_id uuid, to_type text, from_type text, from_entity_id uuid, amount numeric, category text, status text);
CREATE FUNCTION fn_caller_session_is_live() RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT current_setting('test.session',true)='live' $$;
CREATE FUNCTION fn_ca_reserved_certification_identity(uuid) RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT false $$;
-- The existing wallet authorization admits staff and just one downline player for this agent.
CREATE FUNCTION fn_cashier_recipient_wallet_balances(uuid,uuid[]) RETURNS jsonb LANGUAGE sql STABLE AS $$
 SELECT jsonb_agg(jsonb_build_object('user_id',t.user_id))
 FROM club_members t JOIN club_members me ON me.club_id=t.club_id AND me.user_id=auth.uid()
 WHERE t.club_id=$1 AND t.user_id=ANY($2) AND (me.role='owner' OR (me.role='agent' AND t.role='player'))
$$;
BEGIN;
DO $cases$
DECLARE
 cid uuid:='11111111-1111-1111-1111-111111111111';
 boss uuid:='aaaaaaaa-0000-0000-0000-000000000001';
 agent uuid:='bbbbbbbb-0000-0000-0000-000000000002';
 player uuid:='cccccccc-0000-0000-0000-000000000003';
 promo uuid;
 event_id uuid:=gen_random_uuid();
 j jsonb;
BEGIN
 IF has_function_privilege('anon','fn_cashier_recipient_tickets(uuid,uuid[],text,uuid)','execute')
    OR NOT has_function_privilege('authenticated','fn_cashier_recipient_tickets(uuid,uuid[],text,uuid)','execute') THEN RAISE EXCEPTION 'grants'; END IF;
 INSERT INTO tournament_tickets(club_id,holder_id,issued_by,value) VALUES (cid,player,boss,40.25) RETURNING id INTO promo;
 INSERT INTO chip_ledger VALUES (cid,promo,'escrow','promo_wallet',boss,40.25,'ticket_issue','posted');
 INSERT INTO tournaments VALUES(event_id,cid,'Night Event');
 INSERT INTO tournament_ticket_entry_targets VALUES(promo,cid,player,event_id);
 INSERT INTO tournament_tickets(club_id,holder_id,issued_by,value,status,note)
 VALUES(cid,player,agent,10,'issued','Promo Cashier Ticket'),(cid,player,boss,12,'cancelled',NULL),(gen_random_uuid(),player,boss,900,'issued',NULL);
 INSERT INTO tournament_tickets(club_id,holder_id,issued_by,value,status,redeemed_at)
 SELECT cid,player,boss,60,'redeemed',now() FROM generate_series(1,23);
 PERFORM set_config('request.jwt.claim.sub',agent::text,true);
 BEGIN
   PERFORM fn_cashier_recipient_tickets(cid,ARRAY[player]);
   RAISE EXCEPTION 'revoked session admitted';
 EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 PERFORM set_config('test.session','live',true);
 j:=fn_cashier_recipient_tickets(cid,ARRAY[player],'issued');
 IF j#>'{balances,0}' IS DISTINCT FROM jsonb_build_object('user_id',player,'issued',2,'value','50.25','redeemed',23,'cancelled',1)
    OR jsonb_array_length(j->'tickets')<>2
    OR NOT (j->'tickets' @> jsonb_build_array(jsonb_build_object('id',promo,'promo',true,'event_name','Night Event','targeted',true)))
    OR NOT (j->'tickets' @> '[{"value":"10","promo":false}]'::jsonb)
    OR j::text LIKE '%issued_by%' OR j::text LIKE '%note%' THEN RAISE EXCEPTION 'inventory mismatch %',j; END IF;
 j:=fn_cashier_recipient_tickets(cid,ARRAY[player],'redeemed');
 IF jsonb_array_length(j->'tickets')<>21 THEN RAISE EXCEPTION 'missing overflow'; END IF;
 j:=fn_cashier_recipient_tickets(cid,ARRAY[player],'redeemed',(j#>>'{tickets,19,id}')::uuid);
 IF jsonb_array_length(j->'tickets')<>3 THEN RAISE EXCEPTION 'lost page boundary'; END IF;
 BEGIN
   PERFORM fn_cashier_recipient_tickets(cid,ARRAY[player,boss]);
   RAISE EXCEPTION 'partial scope admitted';
 EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 BEGIN
   PERFORM fn_cashier_recipient_tickets(cid,ARRAY[player],'redeemed',promo);
   RAISE EXCEPTION 'wrong cursor admitted';
 EXCEPTION WHEN invalid_parameter_value THEN NULL; END;
 PERFORM set_config('request.jwt.claim.sub',player::text,true);
 BEGIN
   PERFORM fn_cashier_recipient_tickets(cid,ARRAY[player]);
   RAISE EXCEPTION 'ordinary member admitted';
 EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 PERFORM set_config('request.jwt.claim.sub',boss::text,true);
 j:=fn_cashier_recipient_tickets(cid,ARRAY[player,agent]);
 IF jsonb_array_length(j->'balances')<>2 OR j->'tickets'<>'[]'::jsonb
    OR NOT (j->'balances' @> jsonb_build_array(jsonb_build_object('user_id',agent,'issued',0,'value','0'))) THEN RAISE EXCEPTION 'missing empty member'; END IF;
END $cases$;
ROLLBACK;
