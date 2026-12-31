CREATE OR REPLACE FUNCTION public.fn_spin_leaderboards(p_days integer DEFAULT 7)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  with win as (
    select greatest(coalesce(p_days, 7), 1) as days
  ),
  spins as (
    select t.id                                        as tournament_id,
           coalesce(nullif(tp.username, ''), 'Player') as username,
           coalesce(t.spin_multiplier, 0)              as multiplier,
           coalesce(t.buy_in_amount, 0)                as buy_in,
           coalesce(tp.prize, 0)                       as prize,
           t.ended_at
      from public.tournaments t
      join public.tournament_players_public tp on tp.tournament_id = t.id
     cross join win
     where t.variant = 'spin'
       and t.status = 'COMPLETED'
       and t.ended_at is not null
       and t.ended_at >= now() - make_interval(days => win.days)
       and public.fn_ca_listed_player(tp.user_id)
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
    'days', (select days from win),
    'biggest_hits',
      coalesce((select jsonb_agg(to_jsonb(b) order by b.multiplier desc, b.prize desc, b.ended_at desc)
                  from biggest b), '[]'::jsonb),
    'most_spins',
      coalesce((select jsonb_agg(to_jsonb(m) order by m.spins desc) from most m), '[]'::jsonb),
    'best_net',
      coalesce((select jsonb_agg(to_jsonb(n) order by n.net desc) from net n), '[]'::jsonb)
  );
$function$
;
