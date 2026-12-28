DO $test$
DECLARE u uuid:=gen_random_uuid(); c uuid:=gen_random_uuid(); p uuid:=gen_random_uuid();
 h uuid:=gen_random_uuid(); g uuid:=gen_random_uuid(); t uuid:=gen_random_uuid(); i uuid:=gen_random_uuid();
 a timestamptz:='2026-12-21 08:00Z'; z timestamptz:=a+interval '7 days'; proof jsonb; result jsonb;
BEGIN
 INSERT INTO ca_promo_play_through_grants VALUES(g,'union_promo',h,5000,a,c,p,'union_wallet',u);
 INSERT INTO ca_promo_cash_hand_clocks VALUES(h,1,a);
 INSERT INTO ca_promo_cash_hand_funding VALUES(h,t,c,p,2500);
 INSERT INTO union_pnl_cash_outcomes VALUES(h,t,1,jsonb_build_object('game_union_id',u),a,jsonb_build_object('participants',jsonb_build_array(jsonb_build_object('user_id',p,'earning_club_id',c,'observed_stack_delta',-2500))));
 INSERT INTO ca_promo_integrity_source_grants VALUES(h,c,p,g,2500,'union_wallet',u);
 INSERT INTO union_pnl_original_flows VALUES(t,jsonb_build_object('category','rebuy','from_entity_id',p,'club_id',c,'to_type','prize_liability'),jsonb_build_object('game_union_id',u),a);
 INSERT INTO ca_promo_event_fee_consumption_slices VALUES(t,g,2);
 proof:=smarter_private.union_promo_statement_basis(u,c,a,z);
 IF (proof->>'union_promo_credit')::numeric<>2502 THEN RAISE EXCEPTION 'event'; END IF;
 INSERT INTO tournament_refund_entitlements VALUES(t,t); INSERT INTO tournament_refund_tranches VALUES(t);
 UPDATE ca_promo_play_through_grants SET funded_from_type='agent_wallet';
 IF (smarter_private.union_promo_statement_basis(u,c,a,z)->>'union_promo_credit')::numeric<>0 THEN RAISE EXCEPTION 'agent'; END IF;
 UPDATE ca_promo_play_through_grants SET funded_from_type='union_wallet';
 proof:=smarter_private.union_promo_statement_basis(u,c,a,z);
 IF (proof->>'union_promo_credit')::numeric<>2500 THEN RAISE EXCEPTION 'refund'; END IF;
 INSERT INTO union_accounting_runs VALUES(u,a,z,'complete');
 INSERT INTO settlement_invoices VALUES(i,c,'union_weekly_squareup','generated',jsonb_build_object('union_id',u,'period_start',a,'period_end',z,'weekly_collection',jsonb_build_object('basis','player_result_plus_rakeback')),'club',2000);
 INSERT INTO accounting_received_payments VALUES(i,50);
 result:=smarter_private.reconcile_union_promo_statement(i,proof);
 IF (result->>'carry')::numeric<>550 OR (result->>'applied')::numeric<>1950 THEN RAISE EXCEPTION 'carry'; END IF;
 PERFORM smarter_private.reconcile_union_promo_statement(i,proof);
 IF (SELECT count(*) FROM notes)<>1 THEN RAISE EXCEPTION 'replay'; END IF;
END $test$;
