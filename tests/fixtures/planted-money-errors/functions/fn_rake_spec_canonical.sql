CREATE OR REPLACE FUNCTION public.fn_rake_spec_canonical()
 RETURNS text
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  SELECT '{"caps":['
      || COALESCE((SELECT string_agg(
                     format('{"bb":"%s","dealt":%s,"cap":"%s"}',
                            round(c.bb, 2)::text, c.players_dealt, round(c.rake_cap, 2)::text),
                     ',' ORDER BY c.bb, c.players_dealt)
                     FROM public.ca_rake_schedule_caps c), '')
      || '],"rules":'
      || (SELECT format(
            '{"bbj_ineligible_variants":[%s],"bbj_min_players_dealt":%s,"bbj_min_pot_bb":%s,'
            || '"heads_up_cap_factor":"%s","heads_up_percent":"%s","max_rake_cap_bb":"%s",'
            || '"max_rake_percent":"%s","no_flop_no_drop":%s,"short_handed_cap_factor":"%s",'
            || '"short_handed_max_players":%s,"short_handed_min_seats":%s,"unscheduled_cap_bb":"%s"}',
            COALESCE((SELECT string_agg(to_json(v)::text, ',' ORDER BY v COLLATE "C")
                        FROM unnest(r.bbj_ineligible_variants) AS v), ''),
            r.bbj_min_players_dealt,
            r.bbj_min_pot_bb,
            round(r.heads_up_cap_factor, 2)::text,
            round(r.heads_up_percent, 2)::text,
            round(r.max_rake_cap_bb, 2)::text,
            round(r.max_rake_percent, 2)::text,
            CASE WHEN r.no_flop_no_drop THEN 'true' ELSE 'false' END,
            round(r.short_handed_cap_factor, 2)::text,
            r.short_handed_max_players,
            r.short_handed_min_seats,
            round(public.fn_unscheduled_cap_bb(), 2)::text)
            FROM public.ca_rake_rules r WHERE r.id = 1)
      || ',"schedule":['
      || COALESCE((SELECT string_agg(
                     format('{"sb":"%s","bb":"%s","rake_percent":"%s","rake_cap":"%s","bbj_fee_bb":"%s"}',
                            round(s.sb, 2)::text, round(s.bb, 2)::text, round(s.rake_percent, 2)::text,
                            round(s.rake_cap, 2)::text, round(s.bbj_fee_bb, 2)::text),
                     ',' ORDER BY s.bb, s.sb)
                     FROM public.ca_rake_schedule s WHERE s.source = 'engine_mirror'), '')
      || '],"tiers":['
      || COALESCE((SELECT string_agg(
                     format('{"label":%s,"min_bb":"%s","max_bb":%s,"rake_percent":"%s","rake_cap":"%s","bbj_fee_bb":"%s"}',
                            to_json(lower(t.label))::text, round(t.min_bb, 2)::text,
                            CASE WHEN t.max_bb IS NULL THEN 'null' ELSE '"' || round(t.max_bb, 2)::text || '"' END,
                            round(t.rake_percent, 2)::text, round(t.rake_cap, 2)::text, round(t.bbj_fee_bb, 2)::text),
                     ',' ORDER BY t.min_bb)
                     FROM public.ca_rake_tier t), '')
      || ']}';
$function$
