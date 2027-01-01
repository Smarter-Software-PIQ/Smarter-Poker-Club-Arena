-- A ticket whose price is retired is paid in chips by one door, once. The ticket
-- comes from a real funded satellite. The real price rule is exercised first (a
-- 50 chip ticket stays reusable); the fixture then retires this one target.
DO $retired$
DECLARE c jsonb; s uuid; target uuid; q uuid[]; u uuid; tk uuid; other uuid; club uuid;
 r jsonb; before_state jsonb; receipt jsonb; refused boolean; v_before numeric;
BEGIN
 c:=pg_temp.qualifier_case('retired_price',2,false);
 s:=(c->>'tournament_id')::uuid;target:=(c->>'target_id')::uuid;
 SELECT array_agg(value::uuid) INTO q FROM jsonb_array_elements_text(c->'qualifier_ids');
 SELECT club_id INTO club FROM public.tournaments WHERE id=s;
 PERFORM set_config('session_replication_role','replica',true);
 UPDATE public.tournaments SET status='COMPLETED',prize_pool_finalized=true WHERE id=target;
 PERFORM set_config('session_replication_role','origin',true);
 receipt:=public.fn_settle_satellite_qualifiers(s,q);
 u:=q[1];
 SELECT ticket_id INTO tk FROM public.tournament_satellite_awards WHERE tournament_id=s AND user_id=u;
 SELECT ticket_id INTO other FROM public.tournament_satellite_awards WHERE tournament_id=s AND user_id=q[2];

 before_state:=pg_temp.qualifier_financial_state();
 r:=public.fn_ca_pay_retired_value_ticket_in_chips(tk,'native proof');
 PERFORM pg_temp.qualifier_assert(r->>'reason'='value_ticket_remains_reusable'
  AND before_state=pg_temp.qualifier_financial_state(),'any other price stays a reusable ticket');
 refused:=false;
 BEGIN
  PERFORM set_config('app.ca_value_ticket_chips',tk::text,true);
  UPDATE public.tournament_tickets SET status='redeemed',redeemed_at=transaction_timestamp() WHERE id=tk;
 EXCEPTION WHEN insufficient_privilege THEN refused:=true; END;
 PERFORM set_config('app.ca_value_ticket_chips','',true);
 PERFORM pg_temp.qualifier_assert(refused,'naming a ticket without its payment never redeems it');

 EXECUTE format('CREATE OR REPLACE FUNCTION public.fn_ca_value_ticket_price_is_retired(p_ticket_id uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO ''public'',''pg_temp'' AS $f$ SELECT EXISTS(SELECT 1 FROM public.tournament_tickets WHERE id=p_ticket_id AND source_tournament_id=%L) $f$',target);
 SELECT chip_balance INTO v_before FROM public.club_members WHERE user_id=u AND club_id=club;
 r:=public.fn_ca_pay_retired_value_ticket_in_chips(tk,'native proof');
 PERFORM pg_temp.qualifier_assert((r->>'ok')::boolean AND (r->>'amount')::numeric=50
  AND (SELECT chip_balance=v_before+50 FROM public.club_members WHERE user_id=u AND club_id=club),
  'the holder receives exactly the ticket value');
 PERFORM pg_temp.qualifier_assert((SELECT status='redeemed' FROM public.tournament_tickets WHERE id=tk)
  AND (SELECT count(*)=1 AND sum(amount)=50 FROM public.chip_ledger WHERE from_type='escrow' AND from_entity_id=tk),
  'one leg empties the ticket escrow');
 PERFORM pg_temp.qualifier_assert(public.fn_tournament_conservation_delta(target)=0
  AND public.fn_tournament_conservation_deltas('-infinity','infinity')=0 AND public.fn_pay_backed_payout_shortfalls(false,1)=0,
  'a ticket paid in chips never reads as a seat that arrived');
 before_state:=pg_temp.qualifier_financial_state();
 r:=public.fn_ca_pay_retired_value_ticket_in_chips(tk,'native proof again');
 PERFORM pg_temp.qualifier_assert(r->>'replayed'='true' AND before_state=pg_temp.qualifier_financial_state(),
  'a second call pays nothing');
 PERFORM pg_temp.qualifier_assert(public.fn_ca_register_for_tournament_with_ticket_for(target,tk,u)->>'ok' IS DISTINCT FROM 'true'
  AND before_state=pg_temp.qualifier_financial_state(),'a paid ticket can never also enter an event');
 PERFORM pg_temp.qualifier_assert(public.fn_ca_assert_satellite_value_ticket(tk)='chips'
  AND public.fn_settle_satellite_qualifiers(s,q)=receipt,'the satellite receipt is unchanged and still proven');
 PERFORM pg_temp.qualifier_assert((SELECT status='issued' FROM public.tournament_tickets WHERE id=other),
  'the other winner keeps an untouched ticket');
END;
$retired$;
SELECT 'RETIRED_PRICE_CHIPS_PASS';
