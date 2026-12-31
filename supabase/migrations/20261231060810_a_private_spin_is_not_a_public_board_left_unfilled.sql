-- 20261231060810_a_private_spin_is_not_a_public_board_left_unfilled.sql
--
-- A PRIVATE SPIN IS NOT A PUBLIC BOARD LEFT UNFILLED (2026-12-31).
--
-- Private Spin 1c65760c was opened at 03:40:49Z with its creator seated
-- and two seats held for invited friends. SpinHumanWaitingForOpponents and
-- SpinFleetProducingNothing, both critical, fired on it six times by 06:01Z
-- (alert rows 466334, 466353, 466359, 466381, 466391, 466405) while every
-- public board was filling as designed.
--
-- fn_spin_fill_waits counted it as a public board a horse should have joined.
-- fn_private_game_entry_refusal refuses every horse and every uninvited player
-- a seat in a private match, so the 3-7 minute arrival promise and the ladder
-- never apply to it.
--
-- WHAT CHANGES: a private Spin leaves the four figures until its own promise,
-- the unfilled refund at spin_fill_policy.unfilled_timeout_minutes (160), is
-- 20 minutes overdue. From then it counts exactly as before, so chips stuck in
-- a private match still page. Public boards, thresholds and grants are as they
-- were. Read only: this function writes nothing.
--
-- @replaces-md5: public.fn_spin_fill_waits()=843a3573544625f3c494f1115777beaa
-- @live-proof: md5(pg_get_functiondef('public.fn_spin_fill_waits()'::regprocedure)) = 'd6e1f248960cdc9330c6da24086d9138'

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $pre$
BEGIN
  IF md5(pg_get_functiondef('public.fn_spin_fill_waits()'::regprocedure))
       <> '843a3573544625f3c494f1115777beaa' THEN
    RAISE EXCEPTION 'SPIN_FILL_WAITS_PREIMAGE_MISMATCH';
  END IF;
END $pre$;

CREATE OR REPLACE FUNCTION public.fn_spin_fill_waits()
 RETURNS TABLE(human_unfilled_waits bigint, human_oldest_wait_seconds numeric, unfilled_past_window bigint, unfilled_oldest_wait_seconds numeric)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  with open_spins as (
    select t.id, coalesce(t.max_players, 3) as cap, t.start_time,
           -- A PRIVATE SPIN WAITS FOR ITS INVITED FRIENDS (2026-12-31). No
           -- horse may join it (fn_private_game_entry_refusal), so nobody
           -- owes it an opponent in 3-7 minutes and it is not on the ladder.
           exists (select 1 from public.private_seat_first_matches m
                   where m.tournament_id = t.id and m.status <> 'closed') as is_private
    from public.tournaments t
    where t.variant = 'spin'
      and t.status in ('REGISTERING', 'ANNOUNCED')
      and t.started_at is null
      -- A Spin an owner floor park refuses to start is held, not unfilled
      -- (2026-10-15, migration 20261015222118).
      and not public.fn_ca_operator_floor_park_holds(t.club_id, t.union_id)
  ),
  seats as (
    select o.id as tournament_id, o.cap, o.start_time, o.is_private, s.joined_at,
           -- A PERSON IS IDENTIFIED, NEVER ASSUMED (2026-11-10). This was
           -- `not coalesce(p.is_horse, false)`, which read a seat with no
           -- user_id - or a user_id with no profiles row - as a person. The
           -- gauge below is the trip wire for a critical page and the ladder
           -- holds a horse-only board for up to 140 minutes, so one
           -- unresolvable seat would have paged every minute for ever.
           -- NULL here means unresolved; `filter (where is_human)` counts it
           -- as neither, which is what v_spin_unfilled_waits.unresolved_seats
           -- is for.
           (s.horse_id is null and p.is_horse = false) as is_human
    from open_spins o
    join public.tables tb on tb.tournament_id = o.id
    join public.table_seats s on s.table_id = tb.id and s.left_at is null
    left join public.profiles p on p.id = s.user_id
  ),
  boards as (
    select tournament_id,
           min(start_time) as window_ends,
           min(joined_at) as oldest_seat_at,
           min(joined_at) filter (where is_human) as oldest_human_seat_at
    from seats
    group by tournament_id, cap, is_private
    having count(*) between 1 and cap - 1
       -- What it IS owed is its refund: fn_spin_expire_unfilled, every ten
       -- minutes, cancels it at unfilled_timeout_minutes. Twenty minutes past
       -- that the chips are stuck and the board counts like any other.
       and (not is_private or min(joined_at) < now() - make_interval(mins =>
            coalesce((select p.unfilled_timeout_minutes
                        from public.spin_fill_policy p limit 1), 30) + 20))
  )
  select
    count(*) filter (where oldest_human_seat_at is not null)::bigint,
    coalesce(round(extract(epoch from now() - min(oldest_human_seat_at))::numeric), 0),
    count(*) filter (where window_ends < now() - interval '120 seconds')::bigint,
    coalesce(round(extract(epoch from now() - min(oldest_seat_at))::numeric), 0)
  from boards;
$function$;

ALTER FUNCTION public.fn_spin_fill_waits() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.fn_spin_fill_waits() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_spin_fill_waits() TO service_role;

-- @probe-for: public.fn_spin_fill_waits
DO $probe$
BEGIN
  IF md5(pg_get_functiondef('public.fn_spin_fill_waits()'::regprocedure)) <> 'd6e1f248960cdc9330c6da24086d9138' THEN
    RAISE EXCEPTION 'SPIN_FILL_WAITS_POSTIMAGE_MISMATCH';
  END IF;
  PERFORM * FROM public.fn_spin_fill_waits();
END $probe$;

COMMIT;
