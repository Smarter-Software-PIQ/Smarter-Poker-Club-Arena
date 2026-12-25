-- real tournament fees plus the lab's cash fees
create or replace function fn_ca_promo_fee_events(p_club uuid,p_user uuid,p_from timestamptz,p_to timestamptz) returns table(earned_at timestamptz,fee_credit numeric) language sql stable as $$
 select at,credit from lab_fees where usr=p_user and at>=p_from and at<p_to union all select * from fn_ca_promo_original_entry_fee_events(p_club,p_user,p_from,p_to)$$;
create or replace function l_enter(l text,t text,a numeric,fee numeric,cat text default 'tournament_buyin') returns text language plpgsql as $$
declare b numeric:=bal(l); i uuid; r uuid; m numeric; begin
 insert into tournaments(id,name,club_id,buy_in_amount,buy_in_fee) select lt(t),t,cl(),a-fee,fee where not exists(select 1 from tournaments where id=lt(t));
 select id into r from tournament_players where tournament_id=lt(t) and user_id=lu(l);
 if r is null then insert into tournament_players(tournament_id,user_id,club_id) values(lt(t),lu(l),cl()) returning id into r; end if;
 perform set_config('app.ca_promo_wallet_debit',jsonb_build_object('user_id',lu(l),'club_id',cl(),'category',cat,'tournament_id',lt(t),'amount',a,'balance_before',b,'operation_key',gen_random_uuid())::text,true);
 update club_members set chip_balance=chip_balance-a where user_id=lu(l);
 i:=l_led(l,'player_wallet',lu(l),'prize_liability',lt(t),cat,a);
 insert into tournament_refund_entitlements(tournament_id,user_id,entitlement_kind,charge_category,refund_wallet_club_id,gross,refund_prize,refund_bounty,refund_fee,source_ledger_id,registration_id,created_at)
  values(lt(t),lu(l),'wallet_charge',cat,cl(),a,a-fee,0,fee,i,r,clock_timestamp());
 perform fn_ca_promo_record_event_charge(i); perform fn_ca_promo_integrity_consume_entry_fee(i);
 select principal_moved into m from ca_promo_funding_custody_receipts where ledger_id=i;
 return format('entered %s: promo used %s',a,m); end$$;
create or replace function l_start(t text) returns void language sql as $$update tournaments set started_at=clock_timestamp(),status='RUNNING' where id=lt(t)$$;
create or replace function l_refund(l text,t text) returns text language plpgsql as $$
declare e record; i uuid; begin
 for e in select * from tournament_refund_entitlements x where tournament_id=lt(t) and user_id=lu(l) and not exists(select 1 from tournament_refund_tranches tr where tr.entitlement_id=x.id) loop
  perform set_config('app.ca_promo_refund_entitlement',e.id::text,true);
  update club_members set chip_balance=chip_balance+e.gross where user_id=lu(l);
  i:=l_led(l,'prize_liability',lt(t),'player_wallet',lu(l),'tournament_refund',e.gross);
  insert into tournament_refund_tranches(tournament_id,user_id,source_wallet_club_id,entitlement_id,credit_ledger_id,amount_paid_before,amount_paid_now,refund_prize,refund_bounty,refund_fee,created_at) values(lt(t),lu(l),cl(),e.id,i,0,e.gross,e.refund_prize,0,e.refund_fee,clock_timestamp());
  perform fn_ca_promo_return_refunded_principal(i);
  perform set_config('app.ca_promo_refund_entitlement','',true);
 end loop; return 'refunded'; end$$;
create or replace function l_bust(l text,t text) returns numeric language plpgsql as $$declare c uuid; begin
 update tournament_players set status='eliminated',chips=0 where tournament_id=lt(t) and user_id=lu(l);
 insert into tournament_knockout_candidates(tournament_id,eliminated_user_id,table_id,seat_id,seat_joined_at,hand_id,hand_number,stack_before,stack_after) values(lt(t),lu(l),gen_random_uuid(),gen_random_uuid(),now(),gen_random_uuid(),(extract(epoch from clock_timestamp())*1000)::bigint,100,0) returning id into c;
 return fn_ca_promo_retire_busted_entry(lt(t),lu(l),c,'bust:'||c); end$$;
create or replace function l_evshow(l text) returns text language sql as $$select l_show(l)||' | in events '||(select coalesce(sum(c.amount),0) from ca_promo_principal_custody c join ca_promo_play_through_grants g on g.id=c.grant_id where g.user_id=lu(l) and g.closed_at is null and c.kind='event')||' lots '||(select coalesce(sum(x.remaining),0) from ca_promo_event_principal_lots x join ca_promo_play_through_grants g on g.id=x.grant_id where g.user_id=lu(l) and g.closed_at is null)$$;
create or replace function l_prize(l text,a numeric,cat text) returns void language plpgsql as $$begin
 update club_members set chip_balance=chip_balance+a where user_id=lu(l); perform l_led(l,'promo_wallet',cl(),'player_wallet',lu(l),cat,a); end$$;
create or replace function l_older(h int) returns void language sql as $$update ca_promo_play_through_grants set granted_at=granted_at-make_interval(hours=>h),cycle_started_at=cycle_started_at-make_interval(hours=>h) where closed_at is null$$;
