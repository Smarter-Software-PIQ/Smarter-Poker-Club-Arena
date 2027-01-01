CREATE OR REPLACE FUNCTION public.fn_wheel_award_receipt(p_commit uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
 SELECT COALESCE((SELECT jsonb_build_object('award_id',a.id,'bonus',jsonb_build_object('id',e.id,'award_id',a.id,'game',a.game,
 'entry_diamonds',a.entry_diamonds,'boost_multiplier',a.boost_multiplier,'base_diamonds',a.base_diamonds,'added_diamonds',e.added_diamonds,'total_diamonds',e.total_diamonds))
 FROM public.wheel_bonus_awards a JOIN public.diamond_bonus_entries e ON e.wheel_award_id=a.id AND e.commit_id=a.commit_id WHERE a.commit_id=p_commit),'{}'::jsonb)
 || COALESCE((SELECT public.fn_wheel_bonus_guarantee(a) FROM public.wheel_bonus_awards a WHERE a.commit_id=p_commit),'{}'::jsonb)
$function$;
