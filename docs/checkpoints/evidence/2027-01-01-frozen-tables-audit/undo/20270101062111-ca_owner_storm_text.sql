CREATE OR REPLACE FUNCTION smarter_private.ca_owner_storm_text(p_kind text, p_games text[])
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
  WITH named AS (
    SELECT g.game, g.n,
           CASE WHEN i.id = 'cash' THEN 'Cash tables'
                WHEN t.id IS NOT NULL THEN format('%s (%s)', left(t.name, 60), COALESCE(left(c.name, 40), 'unknown club'))
                WHEN tb.id IS NOT NULL THEN format('%s (%s)', left(tb.name, 60), COALESCE(left(c.name, 40), 'unknown club'))
                ELSE format('a game that could not be read (%s)', left(i.id, 8)) END
           || CASE WHEN g.game LIKE '%:not\_started:%' THEN ', not started' ELSE '' END AS said
      FROM unnest(p_games) WITH ORDINALITY AS g(game, n)
     CROSS JOIN LATERAL (SELECT substring(g.game FROM '[^:]*$') AS id) i
      LEFT JOIN public.tournaments t ON t.id = CASE WHEN pg_input_is_valid(i.id, 'uuid') THEN i.id::uuid END
      LEFT JOIN public.tables tb ON tb.id = CASE WHEN pg_input_is_valid(i.id, 'uuid') THEN i.id::uuid END AND t.id IS NULL
      LEFT JOIN public.clubs c ON c.id = COALESCE(t.club_id, tb.club_id)
  ), fits AS (
    SELECT x.*, sum(length(x.said) + 2) OVER (ORDER BY x.n) <= 1200 AS shown FROM named x
  ), whole AS (
    SELECT count(*) AS total, count(*) FILTER (WHERE f.shown) AS shown,
           string_agg(f.said, '; ' ORDER BY f.n) FILTER (WHERE f.shown) AS names,
           jsonb_agg(f.game ORDER BY f.n) FILTER (WHERE f.shown) AS games
      FROM fits f
  )
  SELECT jsonb_build_object(
      'headline', w.total || CASE p_kind
          WHEN 'tournament_frozen' THEN CASE WHEN w.total = 1 THEN ' Tournament Is Frozen' ELSE ' Tournaments Are Frozen' END
          WHEN 'settlement_blocked' THEN CASE WHEN w.total = 1 THEN ' Game Is Stuck After A Hand' ELSE ' Games Are Stuck After A Hand' END
          WHEN 'stage_held' THEN CASE WHEN w.total = 1 THEN ' Tournament Day Is Held' ELSE ' Tournament Days Are Held' END
          ELSE CASE WHEN w.total = 1 THEN ' Game Has Stopped' ELSE ' Games Have Stopped' END END,
      'detail', 'These raised alerts close together, so they are in one message: ' || w.names
          || CASE WHEN w.total > w.shown THEN format('; and %s more', w.total - w.shown) ELSE '' END
          || '. Any other one in the next 10 minutes is added to this list.',
      'shown', w.games)
    FROM whole w;
$function$;
