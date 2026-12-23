-- What the Lightning prime-time evening needs from production, read-only
-- (scripts/ci/lightning-prime-time-evening.mjs): every prime-time row and the
-- configuration of each ruled game. Game configuration only: no creator, no
-- player, no balance. A missing table answers an empty list, which the
-- evening refuses as UNKNOWN.
SELECT json_build_object(
  'prime_time', coalesce((SELECT json_agg(row_to_json(r) ORDER BY r.game_id)
                            FROM public.cash_lightning_prime_time r), '[]'::json),
  'games', coalesce((SELECT json_agg(json_build_object(
              'id', g.id, 'club_id', g.club_id, 'union_id', g.union_id, 'name', g.name,
              'template_name', g.template_name, 'variant', g.variant, 'sb', g.sb, 'bb', g.bb,
              'handedness', g.handedness, 'ruleset_snapshot', g.ruleset_snapshot,
              'enabled', g.enabled, 'state', g.state, 'cap_mains', g.cap_mains,
              'allow_second_feeder', g.allow_second_feeder, 'must_move', g.must_move,
              'cluster_mode', g.cluster_mode, 'lightning_enabled', g.lightning_enabled,
              'cluster_epoch', g.cluster_epoch) ORDER BY g.id)
               FROM public.cash_games g
              WHERE g.id IN (SELECT r.game_id FROM public.cash_lightning_prime_time r)), '[]'::json));
