ALTER TABLE public.commander_tournaments
  DROP CONSTRAINT IF EXISTS commander_tournaments_tournament_type_check;

ALTER TABLE public.commander_tournaments
  ADD CONSTRAINT commander_tournaments_tournament_type_check
  CHECK (tournament_type = ANY (ARRAY[
    'freezeout'::text,
    'rebuy'::text,
    'reentry'::text,
    'bounty'::text,
    'pko'::text,
    'mystery_bounty'::text,
    'satellite'::text,
    'survivor'::text,
    'shootout'::text,
    'turbo'::text,
    'hyper'::text,
    'deepstack'::text,
    'plo'::text,
    'mixed'::text,
    'freeroll'::text,
    'high_roller'::text
  ]));