-- The Spin leaderboards are planned for the days they cover.
--
-- WHY. fn_spin_leaderboards(7) hit the 8 s statement limit on every request in
-- the last 24 hours. It hid its date in a WITH query, and PostgreSQL 17 plans a
-- SQL function without its argument, so the planner took "since then" to be a
-- third of history: 192,458 Spins expected, 335 real. It therefore read all
-- 3.4 million rows of tournament_players and, since 2026-12-29, asked
-- fn_ca_listed_player about each one.
-- WHAT. The date is a plpgsql value planned as itself (force_custom_plan), and
-- who may be listed is asked once per player. Who is listed, the boards and
-- every number stay as they are. Measured on production, read only: the same
-- 1,005 seats and 607 players in 511 ms. Who may call it is unchanged.
-- @replaces-md5: public.fn_spin_leaderboards(integer)=17c94db762cec1fb7d8a7df6834f1849
-- @live-proof: md5(pg_get_functiondef('public.fn_spin_leaderboards(integer)'::regprocedure)) = '325032127f993a5c842f47d155ae8f5a'
-- @live-proof: NOT has_function_privilege('anon','public.fn_spin_leaderboards(integer)','EXECUTE') AND has_function_privilege('authenticated','public.fn_spin_leaderboards(integer)','EXECUTE') AND has_function_privilege('service_role','public.fn_spin_leaderboards(integer)','EXECUTE')
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $guard$
BEGIN
  IF md5(pg_get_functiondef('public.fn_spin_leaderboards(integer)'::regprocedure)) <> '17c94db762cec1fb7d8a7df6834f1849' THEN
    RAISE EXCEPTION 'SPIN_LEADERBOARDS_PREIMAGE_MISMATCH';
  END IF;
END
$guard$;

CREATE OR REPLACE FUNCTION public.fn_spin_leaderboards(p_days integer DEFAULT 7)
RETURNS jsonb
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
SET plan_cache_mode TO 'force_custom_plan'
AS $function$
DECLARE
  v_days integer := greatest(coalesce(p_days, 7), 1);
  -- A value the planner can see. Hidden in a query, it was planned as a third
  -- of all history and every tournament entry ever made was read.
  v_since timestamptz := now() - make_interval(days => v_days);
  v_boards jsonb;
BEGIN
  with seats as materialized (
    select t.id                                        as tournament_id,
           tp.user_id,
           coalesce(nullif(tp.username, ''), 'Player') as username,
           coalesce(t.spin_multiplier, 0)              as multiplier,
           coalesce(t.buy_in_amount, 0)                as buy_in,
           coalesce(tp.prize, 0)                       as prize,
           t.ended_at
      from public.tournaments t
      join public.tournament_players_public tp on tp.tournament_id = t.id
     where t.variant = 'spin'
       and t.status = 'COMPLETED'
       and t.ended_at is not null
       and t.ended_at >= v_since
  ),
  /* Who may be listed is asked once per player, not once per seat. */
  listed as materialized (
    select d.user_id
      from (select distinct s.user_id from seats s offset 0) d
     where public.fn_ca_listed_player(d.user_id)
  ),
  spins as (
    select s.* from seats s join listed l on l.user_id = s.user_id
  ),
  /* One paid seat per spin: the largest payout, which is first place. */
  winner_seat as (
    select distinct on (s.tournament_id)
           s.tournament_id, s.username, s.multiplier, s.buy_in, s.prize, s.ended_at
      from spins s
     where s.prize > 0
     order by s.tournament_id, s.prize desc
  ),
  biggest as (
    select w.username, w.multiplier, w.buy_in, w.prize, w.ended_at
      from winner_seat w
     order by w.multiplier desc, w.prize desc, w.ended_at desc
     limit 10
  ),
  most as (
    select s.username, count(*) as spins
      from spins s
     group by s.username
     order by count(*) desc
     limit 10
  ),
  net as (
    select s.username,
           round(sum(s.prize) - sum(s.buy_in), 2) as net,
           count(*)                               as spins
      from spins s
     group by s.username
    having round(sum(s.prize) - sum(s.buy_in), 2) > 0
     order by round(sum(s.prize) - sum(s.buy_in), 2) desc
     limit 10
  )
  select jsonb_build_object(
    'ok', true,
    'days', v_days,
    'biggest_hits',
      coalesce((select jsonb_agg(to_jsonb(b) order by b.multiplier desc, b.prize desc, b.ended_at desc)
                  from biggest b), '[]'::jsonb),
    'most_spins',
      coalesce((select jsonb_agg(to_jsonb(m) order by m.spins desc) from most m), '[]'::jsonb),
    'best_net',
      coalesce((select jsonb_agg(to_jsonb(n) order by n.net desc) from net n), '[]'::jsonb)
  ) into v_boards;
  RETURN v_boards;
END
$function$;

-- As production already has it: signed-in players and the service, nobody else.
REVOKE ALL ON FUNCTION public.fn_spin_leaderboards(integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_spin_leaderboards(integer) TO authenticated, service_role;

DO $proof$
BEGIN
  IF md5(pg_get_functiondef('public.fn_spin_leaderboards(integer)'::regprocedure)) <> '325032127f993a5c842f47d155ae8f5a' THEN
    RAISE EXCEPTION 'SPIN_LEADERBOARDS_POSTIMAGE_MISMATCH';
  END IF;
END
$proof$;

-- @probe-for: public.fn_spin_leaderboards
DO $probe$
BEGIN
  PERFORM set_config('request.jwt.claims',json_build_object('role','authenticated','sub',COALESCE((SELECT c.owner_id FROM public.clubs c WHERE c.id='a41434bb-8d0c-400a-8f0d-e8b3d65afed4'),'00000000-0000-4000-8000-000000000001'::uuid))::text,true);
  BEGIN
    PERFORM public.fn_spin_leaderboards(7);
  EXCEPTION WHEN insufficient_privilege THEN
    -- Only a copy without the KINGS CLUB owner may be refused.
    IF (SELECT c.owner_id FROM public.clubs c WHERE c.id='a41434bb-8d0c-400a-8f0d-e8b3d65afed4') IS NOT NULL THEN RAISE; END IF;
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
