-- A schedule can not leave a ticket with no event to enter. A real funded
-- satellite issues two 50 chip tickets; the scratch schedule is the only one that
-- charges 50. The event itself stays open: the old rule waited for it to close.
DO $price$
DECLARE c jsonb; s uuid; target uuid; q uuid[]; club uuid; tk uuid[]; r jsonb; refused boolean; seen text;
 schedule uuid:=md5('price-change-schedule')::uuid;
BEGIN
 c:=pg_temp.qualifier_case('price_change',2,false);
 s:=(c->>'tournament_id')::uuid;target:=(c->>'target_id')::uuid;
 SELECT array_agg(value::uuid) INTO q FROM jsonb_array_elements_text(c->'qualifier_ids');
 SELECT club_id INTO club FROM public.tournaments WHERE id=s;
 PERFORM set_config('session_replication_role','replica',true);
 UPDATE public.tournaments SET status='COMPLETED',prize_pool_finalized=true WHERE id=target;
 PERFORM set_config('session_replication_role','origin',true);
 PERFORM public.fn_settle_satellite_qualifiers(s,q);
 SELECT array_agg(ticket_id ORDER BY place) INTO tk FROM public.tournament_satellite_awards
  WHERE tournament_id=s AND delivery_kind='ticket';
 PERFORM set_config('session_replication_role','replica',true);
 UPDATE public.tournaments SET status='REGISTERING',prize_pool_finalized=false,union_id=club_id WHERE id=target;
 PERFORM set_config('session_replication_role','origin',true);
 INSERT INTO public.tournament_schedules(id,union_id,club_id,name,active,days_of_week,start_times_utc,config)
  VALUES(schedule,club,club,'Fifty',true,'{1}','{"20:00"}','{"buyIn":50}');
 SET CONSTRAINTS ALL IMMEDIATE;

 r:=public.fn_ca_pay_retired_value_ticket_in_chips(tk[1],'native proof');
 PERFORM pg_temp.qualifier_assert(r->>'reason'='value_ticket_remains_reusable',
  'a ticket stays a ticket while a scheduled event charges its price');
 UPDATE public.tournament_schedules SET name='Fifty Renamed' WHERE id=schedule;
 FOREACH seen IN ARRAY ARRAY['price','off','deleted'] LOOP
  refused:=false;
  BEGIN
   IF seen='price' THEN UPDATE public.tournament_schedules SET config='{"buyIn":25}' WHERE id=schedule;
   ELSIF seen='off' THEN UPDATE public.tournament_schedules SET active=false WHERE id=schedule;
   ELSE DELETE FROM public.tournament_schedules WHERE id=schedule; END IF;
  EXCEPTION WHEN check_violation THEN refused:=SQLERRM LIKE 'TICKETS_WOULD_HAVE_NO_EVENT: 2 unused%'; END;
  PERFORM pg_temp.qualifier_assert(refused,'stranding two tickets is refused: '||seen);
 END LOOP;

 SET CONSTRAINTS ALL DEFERRED;
 UPDATE public.tournament_schedules SET config='{"buyIn":25}' WHERE id=schedule;
 PERFORM pg_temp.qualifier_assert((public.fn_ca_pay_retired_value_ticket_in_chips(tk[1],'native proof')->>'ok')::boolean
  AND (public.fn_ca_pay_retired_value_ticket_in_chips(tk[2],'native proof')->>'ok')::boolean,
  'the same change may pay the tickets it retires, before their event closes');
 SET CONSTRAINTS ALL IMMEDIATE;
 PERFORM pg_temp.qualifier_assert((SELECT config->>'buyIn'='25' FROM public.tournament_schedules WHERE id=schedule)
  AND NOT EXISTS(SELECT 1 FROM public.tournament_tickets WHERE id=ANY(tk) AND status='issued'),
  'the price change lands with nobody left holding a ticket');
END;
$price$;
SELECT 'PRICE_CHANGE_STRANDS_NOBODY_PASS';
