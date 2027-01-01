-- Synthetic NORMAL traffic shaped on production's last 30 days (read-only
-- aggregates, 2026-12-11; docs/security/MONEY-TRIPWIRE.md): eight days ending
-- 2026-12-10 18:00 UTC, about 140,000 legs a day (production carries about
-- 40,000), with every legitimate extreme the thresholds were derived around:
--   * the Monday rakeback: 358,005.30 from a club treasury into one agent at
--     14:20 UTC, paid out to 250 players by 16:28 (the flow a calendar-day
--     reading hid, and the reason owner funding of agents is not agent inflow);
--   * an owner club-bank send hour: 600,000 into three agents plus a 25,000
--     promo batch to 1,000 players (production's largest hour: 627,024.05);
--   * a 16,795.80 tournament prize to one player (production's largest
--     player day, 17,196.72 rolling);
--   * plinko prizes: 50 identical 0.80 legs to one player inside ten minutes.
-- Players p1..p2000, agents a1..a20, Horses are players h1..h200 and play
-- exactly like people (CLAUDE.md 10.5). No randomness: every amount derives
-- from the row number, so the run is the same every time.
CREATE OR REPLACE FUNCTION pg_temp.u(p text) RETURNS uuid LANGUAGE sql IMMUTABLE AS $$ SELECT md5(p)::uuid $$;
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS is_horse boolean NOT NULL DEFAULT false;
INSERT INTO public.profiles (id, role, is_horse)
SELECT pg_temp.u('p' || g), 'player', false FROM generate_series(1, 2000) g
UNION ALL SELECT pg_temp.u('h' || g), 'player', true FROM generate_series(1, 200) g
UNION ALL SELECT pg_temp.u('a' || g), 'agent', false FROM generate_series(1, 20) g
UNION ALL SELECT pg_temp.u('owner'), 'god', false;

CREATE TEMP TABLE seat AS
SELECT g AS n, CASE WHEN g % 11 = 0 THEN pg_temp.u('h' || (g % 200 + 1)) ELSE pg_temp.u('p' || (g % 2000 + 1)) END AS player
  FROM generate_series(1, 2200) g;

-- Cash tables: 60,000 buy-ins and 60,000 cash-outs a day for eight days.
INSERT INTO public.chip_ledger (from_type, from_entity_id, to_type, to_entity_id, amount, category, club_id, created_at)
SELECT 'player_wallet', s.player, 'table_stack', pg_temp.u('t' || (i % 300)), 100 + (i % 200), 'buyin', pg_temp.u('c1'),
       timestamptz '2026-12-02 18:00:00+00' + (i * interval '1 second' * 1.44)
  FROM generate_series(1, 480000) i JOIN seat s ON s.n = i % 2200 + 1;
INSERT INTO public.chip_ledger (from_type, from_entity_id, to_type, to_entity_id, amount, category, club_id, created_at)
SELECT 'table_stack', pg_temp.u('t' || (i % 300)), 'player_wallet', s.player, round((100 + (i % 200)) * (0.5 + (i % 101) / 100.0), 2), 'table_cashout', pg_temp.u('c1'),
       timestamptz '2026-12-02 18:00:00+00' + (i * interval '1 second' * 1.44) + interval '40 minutes'
  FROM generate_series(1, 480000) i JOIN seat s ON s.n = (i * 7) % 2200 + 1;
-- Tournaments: 10,000 entries and 6,000 prizes and bounties a day.
INSERT INTO public.chip_ledger (from_type, from_entity_id, to_type, to_entity_id, amount, category, club_id, created_at)
SELECT 'player_wallet', s.player, 'prize_liability', pg_temp.u('mtt' || (i % 500)), 20, 'tournament_buyin', pg_temp.u('c1'),
       timestamptz '2026-12-02 18:00:00+00' + (i * interval '1 second' * 8.64)
  FROM generate_series(1, 80000) i JOIN seat s ON s.n = (i * 3) % 2200 + 1;
INSERT INTO public.chip_ledger (from_type, from_entity_id, to_type, to_entity_id, amount, category, club_id, created_at)
SELECT 'prize_liability', pg_temp.u('mtt' || (i % 500)), 'player_wallet', s.player, 5 + (i % 300), CASE WHEN i % 3 = 0 THEN 'tournament_prize' ELSE 'bounty' END, pg_temp.u('c1'),
       timestamptz '2026-12-02 18:00:00+00' + (i * interval '1 second' * 14.4)
  FROM generate_series(1, 48000) i JOIN seat s ON s.n = (i * 13) % 2200 + 1;
-- Promo and plinko from the union wallet, agent rakeback and sends.
INSERT INTO public.chip_ledger (from_type, from_entity_id, to_type, to_entity_id, amount, category, club_id, created_at)
SELECT 'union_wallet', pg_temp.u('u1'), 'player_wallet', s.player, 25, 'promo', pg_temp.u('c1'),
       timestamptz '2026-12-02 18:00:00+00' + (i * interval '1 second' * 43.2)
  FROM generate_series(1, 16000) i JOIN seat s ON s.n = (i * 17) % 2200 + 1;
INSERT INTO public.chip_ledger (from_type, from_entity_id, to_type, to_entity_id, amount, category, club_id, created_at)
SELECT 'union_wallet', pg_temp.u('u1'), 'player_wallet', pg_temp.u('p' || (i / 50 % 2000 + 1)), 0.80, 'plinko_prize', pg_temp.u('c1'),
       timestamptz '2026-12-02 18:00:00+00' + (i / 50) * interval '1 hour' + (i % 50) * interval '10 seconds'
  FROM generate_series(1, 8000) i;
INSERT INTO public.chip_ledger (from_type, from_entity_id, to_type, to_entity_id, amount, category, club_id, created_at)
SELECT 'agent_wallet', pg_temp.u('a' || (i % 20 + 1)), 'player_wallet', s.player, 20 + (i % 30), 'rakeback', pg_temp.u('c1'),
       timestamptz '2026-12-02 18:00:00+00' + (i * interval '1 second' * 86.4)
  FROM generate_series(1, 8000) i JOIN seat s ON s.n = (i * 19) % 2200 + 1;
INSERT INTO public.chip_ledger (from_type, from_entity_id, to_type, to_entity_id, amount, category, club_id, created_at)
SELECT 'club_treasury', pg_temp.u('c1'), 'agent_wallet', pg_temp.u('a' || (i % 20 + 1)), 2000, 'club_bank_send', pg_temp.u('c1'),
       timestamptz '2026-12-02 18:00:00+00' + (i * interval '1 hour' * 4)
  FROM generate_series(1, 48) i;

-- The legitimate extremes.
-- Monday rakeback: 358,005.30 in at 14:20, out to 250 players by 16:28.
INSERT INTO public.chip_ledger (from_type, from_entity_id, to_type, to_entity_id, amount, category, club_id, created_at)
VALUES ('club_treasury', pg_temp.u('c1'), 'agent_wallet', pg_temp.u('a1'), 358005.30, 'club_bank_send', pg_temp.u('c1'), '2026-12-07 14:20:00+00');
INSERT INTO public.chip_ledger (from_type, from_entity_id, to_type, to_entity_id, amount, category, club_id, created_at)
SELECT 'agent_wallet', pg_temp.u('a1'), 'player_wallet', pg_temp.u('p' || g), 1432.02, 'rakeback', pg_temp.u('c1'),
       timestamptz '2026-12-07 16:28:00+00' + g * interval '100 milliseconds'
  FROM generate_series(1, 250) g;
-- The owner send hour: 600,000 into three agents and a 1,000-player promo batch.
INSERT INTO public.chip_ledger (from_type, from_entity_id, to_type, to_entity_id, amount, category, club_id, created_at)
SELECT 'club_treasury', pg_temp.u('c1'), 'agent_wallet', pg_temp.u('a' || (g + 1)), 200000, 'club_bank_send', pg_temp.u('c1'),
       timestamptz '2026-12-08 10:05:00+00' + g * interval '10 minutes'
  FROM generate_series(1, 3) g;
INSERT INTO public.chip_ledger (from_type, from_entity_id, to_type, to_entity_id, amount, category, club_id, created_at)
SELECT 'union_wallet', pg_temp.u('u1'), 'player_wallet', pg_temp.u('p' || g), 25, 'promo', pg_temp.u('c1'),
       timestamptz '2026-12-08 10:30:00+00' + g * interval '1 second'
  FROM generate_series(1, 1000) g;
-- The agents pass it on within the day, as production's do.
INSERT INTO public.chip_ledger (from_type, from_entity_id, to_type, to_entity_id, amount, category, club_id, created_at)
SELECT 'agent_wallet', pg_temp.u('a' || (g % 3 + 2)), 'player_wallet', pg_temp.u('p' || (g + 300)), 1000, 'agent_send', pg_temp.u('c1'),
       timestamptz '2026-12-08 13:00:00+00' + g * interval '5 seconds'
  FROM generate_series(1, 600) g;
-- The biggest player day: a 16,795.80 tournament win.
INSERT INTO public.chip_ledger (from_type, from_entity_id, to_type, to_entity_id, amount, category, club_id, created_at)
VALUES ('prize_liability', pg_temp.u('mtt-sunday'), 'player_wallet', pg_temp.u('p5'), 16795.80, 'tournament_prize', pg_temp.u('c1'), '2026-12-09 03:10:00+00');
ANALYZE public.chip_ledger;
