CREATE OR REPLACE FUNCTION public.fn_ca_table_stall_facts(p_table_id uuid, p_silent uuid[], p_now timestamp with time zone)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  v_t public.tables%ROWTYPE; v_tr public.tournaments%ROWTYPE; v_tid uuid;
  v_siblings int := 0; v_siblings_silent int := 0; v_people boolean; v_stop timestamptz;
BEGIN
  SELECT * INTO v_t FROM public.tables WHERE id = p_table_id;
  v_tid := v_t.tournament_id;
  IF v_tid IS NULL THEN
    SELECT tp.tournament_id INTO v_tid FROM public.tournament_players tp
     WHERE tp.table_id = p_table_id ORDER BY (tp.status = 'playing') DESC LIMIT 1;
  END IF;
  IF v_tid IS NOT NULL THEN
    SELECT * INTO v_tr FROM public.tournaments WHERE id = v_tid;
    SELECT count(DISTINCT tp.table_id), count(DISTINCT tp.table_id) FILTER (WHERE tp.table_id = ANY (p_silent))
      INTO v_siblings, v_siblings_silent
      FROM public.tournament_players tp
     WHERE tp.tournament_id = v_tid AND tp.status = 'playing' AND tp.table_id IS NOT NULL AND tp.table_id <> p_table_id;
    SELECT min(a.requested_at) INTO v_stop FROM smarter_private.tournament_abort_targets a
     WHERE a.tournament_id = v_tid AND a.settled_at IS NULL;
    v_people := EXISTS (SELECT 1 FROM public.tournament_players tp LEFT JOIN public.profiles p ON p.id = tp.user_id
       WHERE tp.tournament_id = v_tid AND tp.status = 'playing' AND NOT COALESCE(p.is_horse, false));
  ELSE
    v_people := EXISTS (SELECT 1 FROM public.table_seats s JOIN public.profiles p ON p.id = s.user_id
       WHERE s.table_id = p_table_id AND s.left_at IS NULL AND s.terminal_closed_at IS NULL
         AND s.horse_id IS NULL AND NOT COALESCE(p.is_horse, false));
  END IF;
  RETURN jsonb_build_object(
    'known_table', v_t.id IS NOT NULL OR v_tid IS NOT NULL, 'tournament_id', v_tid, 'name', COALESCE(v_tr.name, v_t.name),
    'people_waiting', COALESCE(v_people, false),
    'closed_arena', EXISTS (SELECT 1 FROM public.ca_diamond_arena_owner_closure c WHERE c.closed AND c.club_id IN (v_t.club_id, v_tr.club_id)),
    'operator_halt', v_t.dealing_halted_at IS NOT NULL,
    'floor_park', v_tid IS NULL AND v_t.id IS NOT NULL AND COALESCE(public.fn_ca_operator_floor_park_holds(v_t.club_id, v_t.union_id), false),
    'cash_break_started_at', v_t.break_started_at, 'tournament_status', v_tr.status,
    'started_at', COALESCE(v_tr.started_at, v_tr.start_time), 'on_break', COALESCE(v_tr.on_break, false),
    'break_started_at', v_tr.break_started_at, 'break_ends_at', v_tr.break_ends_at,
    'addon_period_ends_at', v_tr.addon_period_ends_at, 'stop_requested_at', v_stop,
    'final_table_deal_open', v_tid IS NOT NULL AND EXISTS (SELECT 1 FROM public.tournament_final_table_deal_batches b
         WHERE b.tournament_id = v_tid AND b.settled_at IS NULL AND b.prepared_at > p_now - interval '15 minutes'),
    'sibling_tables', v_siblings, 'sibling_tables_silent', v_siblings_silent);
END;
$function$

