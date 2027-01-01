CREATE OR REPLACE FUNCTION public.fn_wheel_bonus_public_award(a wheel_bonus_awards, p_double boolean)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
 SELECT jsonb_build_object('id',a.id,'game',a.game,'club_id',a.club_id,'entry_diamonds',a.entry_diamonds,'base_diamonds',a.base_diamonds,'boost_multiplier',a.boost_multiplier,
 'bet_diamonds',a.base_diamonds+CASE WHEN p_double THEN a.entry_diamonds ELSE 0 END,'added_diamonds',CASE WHEN p_double THEN a.entry_diamonds ELSE 0 END,
 'cap_cents',floor(a.cap_cents*a.base_diamonds::numeric/(a.base_diamonds+CASE WHEN p_double THEN a.entry_diamonds ELSE 0 END)),
 'original_cap_cents',a.cap_cents,'reserved_chips',a.reserved_chips,'status',a.status,'commit_id',a.commit_id,'result',public.fn_wheel_bonus_current_result(a),'created_at',a.created_at,'won_order',public.fn_wheel_prize_order(a.spin_id)) || public.fn_wheel_bonus_guarantee(a)
$function$;
