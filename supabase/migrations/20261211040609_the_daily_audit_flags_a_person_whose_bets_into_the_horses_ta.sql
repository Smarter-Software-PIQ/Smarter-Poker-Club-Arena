-- 20261211040609_the_daily_audit_flags_a_person_whose_bets_into_the_horses_ta.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- THE DAILY AUDIT FLAGS A PERSON WHOSE BETS INTO THE HORSES TAKE MORE POTS
-- THAN THEIR PRICE (2026-12-10)
--
-- WHAT THIS CHANGES, AND WHY:
--
-- From Dec 8 7:34 PM to Dec 10 the top PLO5 player bet the turn and river
-- into the Horses and took the pot uncontested far more often than his bets'
-- price needed (24 h to Dec 10 4:14 PM Chicago: turn 184 bets, 61% vs a 46%
-- break-even, z +4.2; river 71 bets, 66% vs 42%, z +4.3), and Horse calls of
-- those bets earned +92.6 +/- 19.9 bb each (n 102). Nothing compared a
-- bettor's uncontested share with his price, so it went unseen for two days
-- (docs/horse-root-causes.d/nothing-compared-a-bettors-uncontested-share-with-his-price.md).
--
-- This file adds a per-person exploit alarm and nothing that acts on it:
--
--   1. fn_horse_person_exploit_events(p_since, p_until): SECURITY INVOKER,
--      STABLE, read-only. Walks every people hand in the range (cash PLO4,
--      PLO5, PLO6, Hold'em, Lightning = hand ids in lightning_hand_player,
--      and NLH tournaments) and returns one row per event: a person's flop,
--      turn or river bet or raise when every other live player is a Horse
--      (its street, bet or raise, size bucket, break-even fold share =
--      what it risks / (pot before it + what it risks), and whether every
--      Horse responder folded and the hand ended); each Horse call of such
--      a bet with the Horse's chips from the call onward (realised, and
--      luck-adjusted with ca_hand_facts.ev_net_bb); each spot where the
--      person was checked to or first to act into Horses only; each of his
--      hands with ca_hand_facts net_bb and ev_net_bb.
--   2. fn_horse_person_exploit_cells(p_until, p_since, p_last, p_min, p_z):
--      SECURITY INVOKER, STABLE, read-only. Per person and game, his last
--      p_last such bets and his last 24 h, per street x size bucket, per
--      street and in total: n, uncontested share, mean break-even, excess
--      +/- SE (Poisson-binomial: each bet wins at its own break-even under
--      the null), z, flagged (z > p_z with n >= p_min), Horse calls of those
--      bets (n, mean +/- SE from the call onward, split bet / raise so the
--      two are never pooled), his bet share when checked to per street and
--      his luck-adjusted result over the same span.
--   3. fn_audit_person_exploit(p_day): one finding, person_exploit_alarm,
--      for the 14 days to the end of the audited UTC day: warn with every
--      flagged window (person keyed by left(md5(id), 10), never a name) and
--      info when none is flagged. A failure is returned as one warn finding
--      (person_exploit_section_failed), never raised, so this section can
--      never take the nightly audit down.
--   4. fn_run_horse_daily_audit appends it (surgical, anchored, guarded edit
--      after the per-horse brain coverage line, the 20261114003037 pattern).
--   5. fn_horse_daily_audit_watch_status reports per day person_exploit
--      (flagged | clear | failed | missing | not_run) and person_exploit_flags
--      (flagged windows), so a missing or failed section shows like the others.
--   6. fn_horse_daily_audit_watchdog raises one alert per day with flags
--      through fn_horse_daily_audit_raise_alert (kind person_exploit,
--      severity warning, deduplicated per day and kind like every other
--      kind). It is resolved by an operator, never automatically.
--
-- A flag is a trigger to price that person's bets against his own shown
-- hands of the same cell, never a switch change by itself: a value-heavy
-- bettor flags too. docs/ops/horse-exploit-alarm-and-option-guard.md.
--
-- No behaviour change for players: no table, no column, no schedule, no
-- Horse decision. No hot table is locked (function definitions only), so this
-- file does not wait for the daily break. Cost added to the nightly run: one
-- walk of 14 days of people hands (about 15,000 hands, measured 5-6 s on a
-- PostgreSQL 17 copy of the same rows).
--
-- @live-proof: (SELECT to_regprocedure('public.fn_horse_person_exploit_cells(timestamptz,timestamptz,integer,integer,double precision)') IS NOT NULL AND position('v_findings := v_findings || fn_audit_person_exploit(p_day);' in pg_get_functiondef('public.fn_run_horse_daily_audit(date)'::regprocedure)) > 0 AND position('person_exploit' in pg_get_functiondef('public.fn_horse_daily_audit_watchdog()'::regprocedure)) > 0 AND NOT has_function_privilege('anon', 'public.fn_horse_person_exploit_events(timestamptz,timestamptz)', 'EXECUTE') AND NOT has_function_privilege('authenticated', 'public.fn_horse_person_exploit_cells(timestamptz,timestamptz,integer,integer,double precision)', 'EXECUTE'))

BEGIN;

-- Function definitions only; no hot table is locked. A short lock_timeout all the same.
SET LOCAL lock_timeout = '3s';

-- == 1. THE WALK: ONE ROW PER EVENT ==========================================

CREATE FUNCTION public.fn_horse_person_exploit_events(p_since timestamptz, p_until timestamptz)
RETURNS TABLE (
  ev text,            -- bet | call | chance | hand
  hand_id uuid,
  person_id uuid,     -- the person (for a call: the person whose bet the Horse called)
  game text,          -- plo4 plo5 plo6 nlh, lightning-<variant>, nlh-tournament
  at timestamptz,     -- the hand's created_at
  ord integer,        -- the bet's index in the hand's street actions (a call carries its bet's)
  street text,        -- flop turn river
  kind text,          -- bet | raise (bet, call); bet | check (chance)
  size text,          -- <=33 34-55 56-80 81-100 >pot (bet, call)
  be double precision,  -- break-even fold share of the bet
  unc boolean,          -- bet: every Horse responder folded and the hand ended; chance: he bet
  val double precision, -- call: Horse chips from the call on, bb; hand: net_bb
  adj double precision  -- call: the same, luck-adjusted (ev_net_bb); hand: ev_net_bb
)
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path TO 'public'
AS $function$
declare
  h record;
  p jsonb;
  n integer;
  i integer;
  j integer;
  s integer;
  q integer;
  ac text;
  st text;
  cur text;
  amt double precision;
  bb double precision;
  v_user text[];
  v_horse boolean[];
  v_seen boolean[];
  inv double precision[];
  stc double precision[];
  folded boolean[];
  a_seat integer[];
  a_act text[];
  a_amt double precision[];
  a_st text[];
  in_hand boolean[];
  bad boolean;
  mx double precision;
  k integer;
  tocall double precision;
  added double precision;
  potb double precision;
  live_n integer;
  others_horse boolean;
  v_person uuid;
  resp_n integer;
  all_fold boolean;
  later boolean;
  a2 text;
  fx jsonb;
  o_person uuid;
  o_ord integer;
  o_kind text;
  o_size text;
  o_be double precision;
  v_size double precision;
begin
  if p_since is null or p_until is null or p_until <= p_since or p_until - p_since > interval '31 days' then
    raise exception 'fn_horse_person_exploit_events: a range of at most 31 days is required';
  end if;
  for h in
    select hh.id, hh.created_at, hh.big_blind, hh.actions,
           case when hh.tournament_id is not null then 'nlh-tournament'
                when exists (select 1 from public.lightning_hand_player l where l.hand_id = hh.id)
                  then 'lightning-' || hh.game_variant
                else hh.game_variant end as game,
           (select jsonb_agg(jsonb_build_object('s', (pl->>'seat')::int, 'u', pl->>'userId',
                                                'h', coalesce(pr.is_horse, false)))
              from jsonb_array_elements(hh.players) pl
              left join public.profiles pr
                on pr.id = case when pl->>'userId' ~ '^[0-9a-f-]{36}$' then (pl->>'userId')::uuid end) as pl,
           (select jsonb_object_agg(f.user_id::text, jsonb_build_array(f.invested, f.returned, f.net_bb, f.ev_net_bb))
              from public.ca_hand_facts f where f.hand_id = hh.id) as fx
      from public.hand_history hh
     where hh.has_human
       and hh.created_at >= p_since and hh.created_at < p_until
       and hh.game_variant in ('plo4', 'plo5', 'plo6', 'nlh')
       and (hh.tournament_id is null or hh.game_variant = 'nlh')
       and hh.big_blind > 0
       and jsonb_typeof(hh.actions) = 'array'
       and jsonb_typeof(hh.players) = 'array'
  loop
    bb := h.big_blind::double precision;
    fx := coalesce(h.fx, '{}'::jsonb);
    v_user := array_fill(null::text, array[16], array[0]);
    v_horse := array_fill(false, array[16], array[0]);
    v_seen := array_fill(false, array[16], array[0]);
    inv := array_fill(0::double precision, array[16], array[0]);
    stc := array_fill(0::double precision, array[16], array[0]);
    folded := array_fill(false, array[16], array[0]);
    continue when h.pl is null;
    continue when exists (select 1 from jsonb_array_elements(h.pl) x
                           where (x->>'s') is null or (x->>'s')::int < 0 or (x->>'s')::int > 15);
    for p in select * from jsonb_array_elements(h.pl) loop
      s := (p->>'s')::int;
      v_user[s] := p->>'u';
      v_horse[s] := (p->>'h')::boolean;
      v_seen[s] := true;
    end loop;

    -- his hands, for the luck-adjusted result
    for s in 0..15 loop
      if v_seen[s] and not v_horse[s] and v_user[s] ~ '^[0-9a-f-]{36}$' and fx ? v_user[s] then
        ev := 'hand'; hand_id := h.id; person_id := v_user[s]::uuid; game := h.game; at := h.created_at;
        ord := null; street := null; kind := null; size := null; be := null; unc := null;
        val := (fx->v_user[s]->>2)::double precision;
        adj := coalesce((fx->v_user[s]->>3)::double precision, val);
        return next;
      end if;
    end loop;

    -- the hand's actions as arrays (one read of the JSON, no per-action query)
    select coalesce(array_agg(case when (x.a->>'seat') ~ '^[0-9]+$' then (x.a->>'seat')::int else -1 end order by x.o), '{}'),
           coalesce(array_agg(coalesce(x.a->>'action', '') order by x.o), '{}'),
           coalesce(array_agg(coalesce(case when jsonb_typeof(x.a->'amount') in ('number', 'string')
                                            then (x.a->>'amount')::double precision end, 0) order by x.o), '{}'),
           coalesce(array_agg(x.a->>'stage' order by x.o), '{}')
      into a_seat, a_act, a_amt, a_st
      from jsonb_array_elements(h.actions) with ordinality x(a, o)
     where x.a->>'stage' in ('preflop', 'flop', 'turn', 'river')
       and coalesce(x.a->>'action', '') not like 'rit%';
    n := coalesce(array_length(a_seat, 1), 0);
    continue when n = 0;
    -- the seats dealt in: every seat that acted preflop
    in_hand := array_fill(false, array[16], array[0]);
    bad := false;
    for i in 1..n loop
      if a_st[i] = 'preflop' and a_seat[i] >= 0 then
        if a_seat[i] > 15 then bad := true; else in_hand[a_seat[i]] := true; end if;
      end if;
    end loop;
    continue when bad;
    cur := null;
    o_person := null;

    for i in 1..n loop
      s := a_seat[i];
      continue when s < 0 or s > 15;
      ac := a_act[i];
      st := a_st[i];
      amt := a_amt[i];
      if cur is distinct from st then
        cur := st;
        stc := array_fill(0::double precision, array[16], array[0]);
        o_person := null;
      end if;
      if ac in ('sb', 'bb', 'post', 'post_sb', 'post_bb', 'blind', 'straddle', 'ante', 'bomb_ante', 'dead') then
        inv[s] := inv[s] + amt;
        if ac not in ('ante', 'bomb_ante') then stc[s] := stc[s] + amt; end if;
        continue;
      end if;
      if ac = 'return' then
        inv[s] := inv[s] - amt;
        continue;
      end if;

      mx := 0;
      for q in 0..15 loop
        if stc[q] > mx then mx := stc[q]; end if;
      end loop;
      tocall := mx - stc[s];
      added := case when ac in ('bet', 'raise', 'all_in', 'allin') then
                 case when amt - stc[s] < 0 then amt else amt - stc[s] end end;

      if st in ('flop', 'turn', 'river') and v_seen[s] and not v_horse[s]
         and coalesce(v_user[s], '') <> '' then
        live_n := 0;
        others_horse := true;
        for q in 0..15 loop
          if in_hand[q] and not folded[q] then
            live_n := live_n + 1;
            if q <> s and not v_horse[q] then others_horse := false; end if;
          end if;
        end loop;
        if live_n >= 2 and others_horse and v_user[s] ~ '^[0-9a-f-]{36}$' then
          v_person := v_user[s]::uuid;
          if tocall <= 1e-9 then
            ev := 'chance'; hand_id := h.id; person_id := v_person; game := h.game; at := h.created_at;
            ord := i - 1; street := st; size := null; be := null; val := null; adj := null;
            unc := ac in ('bet', 'raise', 'all_in', 'allin');
            kind := case when unc then 'bet' else 'check' end;
            return next;
          end if;
          if added is not null and added > tocall + 1e-9 then
            potb := 0;
            for q in 0..15 loop potb := potb + inv[q]; end loop;
            v_size := (added - tocall) / greatest(potb + tocall, 1e-9);
            -- responders: the rest of this street until someone calls, bets or raises
            resp_n := 0; all_fold := true; j := i + 1;
            while j <= n and a_st[j] = st loop
              a2 := a_act[j];
              if a2 in ('return', 'show', 'muck') then j := j + 1; continue; end if;
              resp_n := resp_n + 1;
              if a2 <> 'fold' then all_fold := false; end if;
              exit when a2 in ('call', 'raise', 'bet', 'all_in', 'allin');
              j := j + 1;
            end loop;
            if resp_n > 0 and not all_fold then j := j + 1; end if;
            -- the hand ended there: no flop, turn or river action after the responders
            later := false;
            for k in j..n loop
              if a_st[k] in ('flop', 'turn', 'river') and a_act[k] not in ('return', 'show', 'muck') then
                later := true;
                exit;
              end if;
            end loop;
            ev := 'bet'; hand_id := h.id; person_id := v_person; game := h.game; at := h.created_at;
            ord := i - 1; street := st;
            kind := case when tocall <= 1e-9 then 'bet' else 'raise' end;
            size := case when v_size <= 0.36 then '<=33' when v_size <= 0.58 then '34-55'
                         when v_size <= 0.83 then '56-80' when v_size <= 1.05 then '81-100' else '>pot' end;
            be := added / greatest(potb + added, 1e-9);
            unc := resp_n > 0 and all_fold and not later;
            val := null; adj := null;
            return next;
            o_person := v_person; o_ord := i - 1; o_kind := kind; o_size := size; o_be := be;
            -- apply the bet here: it opens the bet the Horses respond to
            inv[s] := inv[s] + added;
            stc[s] := greatest(stc[s], amt);
            continue;
          end if;
        end if;
      end if;

      -- a Horse calls the open bet of a person into Horses only
      if o_person is not null and v_seen[s] and v_horse[s]
         and (ac = 'call' or (added is not null and added <= tocall + 1e-9))
         and fx ? v_user[s] then
        ev := 'call'; hand_id := h.id; person_id := o_person; game := h.game; at := h.created_at;
        ord := o_ord; street := st; kind := o_kind; size := o_size; be := o_be; unc := null;
        val := ((fx->v_user[s]->>1)::double precision - (fx->v_user[s]->>0)::double precision + inv[s]) / bb;
        adj := coalesce((fx->v_user[s]->>3)::double precision,
                        ((fx->v_user[s]->>1)::double precision - (fx->v_user[s]->>0)::double precision) / bb)
               + inv[s] / bb;
        return next;
      end if;

      if added is not null then
        if added > tocall + 1e-9 then o_person := null; end if;  -- anyone else's bet or raise closes it
        inv[s] := inv[s] + added;
        stc[s] := greatest(stc[s], amt);
      elsif ac = 'call' then
        inv[s] := inv[s] + amt;
        stc[s] := stc[s] + amt;
      elsif ac = 'fold' then
        folded[s] := true;
      end if;
    end loop;
  end loop;
  return;
end
$function$;

-- == 2. THE CELLS: PER PERSON, GAME, WINDOW, STREET AND SIZE =================

CREATE FUNCTION public.fn_horse_person_exploit_cells(
  p_until timestamptz DEFAULT now(),
  p_since timestamptz DEFAULT NULL,
  p_last integer DEFAULT 100,
  p_min integer DEFAULT 30,
  p_z double precision DEFAULT 2
)
RETURNS TABLE (
  person_id uuid, game text, win text, street text, size text,
  n integer, uncontested double precision, break_even double precision,
  excess double precision, se double precision, z double precision, flagged boolean,
  span_from timestamptz, span_to timestamptz,
  horse_calls jsonb,     -- {n, adj_mean, adj_se, net_mean, bet:{n,adj_mean,adj_se}, raise:{...}}
  checked_to jsonb,      -- ALL/ALL rows only: {flop:{bets,chances}, turn:..., river:...}
  hands integer, ev_bb double precision, ev_bb100 double precision, ev_bb100_se double precision, net_bb double precision
)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path TO 'public'
-- The planner cannot see how many rows the walk returns and picks nested
-- loops over it (measured 9 s against 4 s with hash joins on 14 days).
SET enable_nestloop TO 'off'
AS $function$
  with e as materialized (
    select * from public.fn_horse_person_exploit_events(coalesce(p_since, p_until - interval '14 days'), p_until)
  ), bets as (
    select e.*,
           row_number() over (partition by e.person_id, e.game order by e.at desc, e.ord desc) as rn,
           count(*) over (partition by e.person_id, e.game) as tot
      from e where e.ev = 'bet'
  ), w as (
    select 'last ' || p_last as win, b.* from bets b where b.tot >= p_min and b.rn <= p_last
    union all
    select 'last 24 h', b.* from bets b where b.tot >= p_min and b.at >= p_until - interval '24 hours'
  ), span as (
    select w.person_id, w.game, w.win, min(w.at) as span_from, max(w.at) as span_to
      from w group by 1, 2, 3
  ), c as (
    select w.person_id, w.game, w.win,
           case when grouping(w.street) = 1 then 'ALL' else w.street end as street,
           case when grouping(w.size) = 1 then 'ALL' else w.size end as size,
           count(*)::int as n,
           count(*) filter (where w.unc)::double precision as u,
           sum(w.be) as bs,
           sum(w.be * (1 - w.be)) as bv
      from w
     group by grouping sets ((w.person_id, w.game, w.win, w.street, w.size),
                             (w.person_id, w.game, w.win, w.street),
                             (w.person_id, w.game, w.win))
  ), calls as (
    select w.person_id, w.game, w.win, w.street, w.size, w.kind, k.val, k.adj
      from w join e k on k.ev = 'call' and k.hand_id = w.hand_id and k.ord = w.ord and k.person_id = w.person_id
  ), ck as (
    select x.person_id, x.game, x.win, x.street, x.size, x.kind,
           count(*)::int as cn, avg(x.adj) as am,
           case when count(*) > 1 then stddev_samp(x.adj) / sqrt(count(*)) end as ase,
           avg(x.val) as nm
      from (select person_id, game, win, street, size, kind, val, adj from calls
            union all select person_id, game, win, street, 'ALL', kind, val, adj from calls
            union all select person_id, game, win, 'ALL', 'ALL', kind, val, adj from calls
            union all select person_id, game, win, street, size, 'ALL', val, adj from calls
            union all select person_id, game, win, street, 'ALL', 'ALL', val, adj from calls
            union all select person_id, game, win, 'ALL', 'ALL', 'ALL', val, adj from calls) x
     group by 1, 2, 3, 4, 5, 6
  ), hc as (
    select ck.person_id, ck.game, ck.win, ck.street, ck.size,
           jsonb_build_object('n', max(ck.cn) filter (where ck.kind = 'ALL'),
                              'adj_mean', max(ck.am) filter (where ck.kind = 'ALL'),
                              'adj_se', max(ck.ase) filter (where ck.kind = 'ALL'),
                              'net_mean', max(ck.nm) filter (where ck.kind = 'ALL'))
             || coalesce(jsonb_object_agg(ck.kind, jsonb_build_object('n', ck.cn, 'adj_mean', ck.am, 'adj_se', ck.ase))
                           filter (where ck.kind <> 'ALL'), '{}'::jsonb) as horse_calls
      from ck group by 1, 2, 3, 4, 5
  ), pc as (
    select sp.person_id, sp.game, sp.win, ch.street,
           count(*) filter (where ch.unc)::int as b, count(*)::int as c
      from span sp
      join e ch on ch.ev = 'chance' and ch.person_id = sp.person_id and ch.game = sp.game and ch.at >= sp.span_from
     group by 1, 2, 3, 4
  ), pct as (
    select pc.person_id, pc.game, pc.win,
           jsonb_object_agg(pc.street, jsonb_build_object('bets', pc.b, 'chances', pc.c)) as checked_to
      from pc group by 1, 2, 3
  ), ph as (
    select sp.person_id, sp.game, sp.win, count(*)::int as hands, sum(x.adj) as ev_bb, avg(x.adj) as ev_mean,
           stddev_samp(x.adj) as ev_sd, sum(x.val) as net_bb
      from span sp
      join e x on x.ev = 'hand' and x.person_id = sp.person_id and x.game = sp.game and x.at >= sp.span_from
     group by 1, 2, 3
  ), person as (
    select sp.person_id, sp.game, sp.win, pct.checked_to, ph.hands, ph.ev_bb, ph.ev_mean, ph.ev_sd, ph.net_bb
      from span sp
      left join pct using (person_id, game, win)
      left join ph using (person_id, game, win)
  )
  select c.person_id, c.game, c.win, c.street, c.size, c.n,
         c.u / c.n, c.bs / c.n, (c.u - c.bs) / c.n,
         case when c.bv > 0 then sqrt(c.bv) / c.n end,
         case when c.bv > 0 then (c.u - c.bs) / sqrt(c.bv) end,
         c.n >= p_min and c.bv > 0 and (c.u - c.bs) / sqrt(c.bv) > p_z,
         sp.span_from, sp.span_to,
         coalesce(hc.horse_calls, jsonb_build_object('n', 0)),
         case when c.street = 'ALL' and c.size = 'ALL' then pe.checked_to end,
         case when c.street = 'ALL' and c.size = 'ALL' then pe.hands end,
         case when c.street = 'ALL' and c.size = 'ALL' then pe.ev_bb end,
         case when c.street = 'ALL' and c.size = 'ALL' then 100 * pe.ev_mean end,
         case when c.street = 'ALL' and c.size = 'ALL' and pe.hands > 1 then 100 * pe.ev_sd / sqrt(pe.hands) end,
         case when c.street = 'ALL' and c.size = 'ALL' then pe.net_bb end
    from c
    join span sp using (person_id, game, win)
    left join hc using (person_id, game, win, street, size)
    left join person pe using (person_id, game, win)
$function$;

-- == 3. THE AUDIT SECTION ====================================================

CREATE FUNCTION public.fn_audit_person_exploit(p_day date)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
declare
  v_until timestamptz := (p_day + 1)::timestamp at time zone 'UTC';
  v_pg integer := 0;        -- person-games with at least 30 bets into Horses only
  v_tests integer := 0;     -- cells with n >= 30 (each a test at z > 2)
  v_fw integer := 0;        -- flagged windows (person x game x window)
  v_list jsonb := '[]'::jsonb;
begin
  with c as (select * from public.fn_horse_person_exploit_cells(v_until, null, 100, 30, 2)),
  fw as (
    select c.person_id, c.game, c.win from c where c.flagged group by 1, 2, 3
  )
  select (select count(distinct (c.person_id, c.game)) from c),
         (select count(*) from c where c.n >= 30),
         (select count(*) from fw),
         coalesce((select jsonb_agg(jsonb_build_object(
             'person_key', left(md5(t.person_id::text), 10),
             'game', t.game, 'window', t.win,
             'span_utc', jsonb_build_array(t.span_from, t.span_to),
             'all_streets', jsonb_build_object('n', t.n, 'uncontested', round(t.uncontested::numeric, 3),
                                               'break_even', round(t.break_even::numeric, 3),
                                               'excess', round(t.excess::numeric, 3), 'se', round(t.se::numeric, 3),
                                               'z', round(t.z::numeric, 2)),
             'bet_when_checked_to', t.checked_to,
             'hands', t.hands, 'ev_bb100', round(t.ev_bb100::numeric, 1), 'ev_bb100_se', round(t.ev_bb100_se::numeric, 1),
             'flagged_cells', (select jsonb_agg(jsonb_build_object(
                                   'street', x.street, 'size', x.size, 'n', x.n,
                                   'uncontested', round(x.uncontested::numeric, 3),
                                   'break_even', round(x.break_even::numeric, 3),
                                   'excess', round(x.excess::numeric, 3), 'se', round(x.se::numeric, 3),
                                   'z', round(x.z::numeric, 2), 'horse_calls', x.horse_calls) order by x.z desc)
                                 from c x where x.flagged and x.person_id = t.person_id and x.game = t.game and x.win = t.win))
             order by t.z desc)
             from c t join fw using (person_id, game, win)
            where t.street = 'ALL' and t.size = 'ALL'), '[]'::jsonb)
    into v_pg, v_tests, v_fw, v_list;

  return jsonb_build_array(jsonb_build_object(
    'severity', case when v_fw > 0 then 'warn' else 'info' end,
    'category', 'exploit', 'code', 'person_exploit_alarm',
    'title', case when v_fw > 0
                  then v_fw || ' person-game window' || case when v_fw = 1 then '' else 's' end
                       || ' bet into the Horses and took the pot uncontested more than 2 SE above its price'
                  else 'No person bets into the Horses take the pot uncontested more than 2 SE above its price' end,
    'evidence', jsonb_build_object(
      'audited_day', p_day, 'range_end_utc', v_until, 'range_days', 14, 'last_bets', 100, 'min_n', 30, 'z', 2,
      'person_games_scanned', v_pg, 'tests_with_min_n', v_tests,
      'expected_false_flags', round(v_tests * 0.0228, 1),
      'flagged_windows', v_fw, 'flagged', v_list),
    'recommendation', 'A flag means a pure bluff of that street and size shows a profit against the Horses. It is an exploit only if his bets there include bluffs: a value-heavy bettor flags too. Read horse_calls on each flagged cell (Horse calls of his bets, chips from the call on, luck-adjusted): winning calls with a high uncontested share mean his bets there are bluff-heavy and the Horses fold too much. Then price his bets against his own shown hands of the same cell (scripts/ops/horse-exploit-report.mjs --by person; docs/ops/horse-exploit-alarm-and-option-guard.md). A flag is never a switch change by itself.'));
exception when others then
  return jsonb_build_array(jsonb_build_object(
    'severity', 'warn', 'category', 'schema', 'code', 'person_exploit_section_failed',
    'title', 'The per-person exploit alarm could not be read',
    'evidence', jsonb_build_object('sqlstate', sqlstate, 'message', sqlerrm, 'audited_day', p_day),
    'recommendation', 'fn_audit_person_exploit failed and returned this finding instead of raising, so the rest of the audit is intact. Read the message, fix the function, and re-run the audit for this day.'));
end
$function$;

-- The section's body runs once before COMMIT, on a day with no hands (an index
-- read of nothing): every statement of it executes, nothing is written.
-- @probe-for: public.fn_audit_person_exploit
DO $probe$
DECLARE
  v jsonb;
BEGIN
  v := public.fn_audit_person_exploit(date '2000-01-01');
  IF v->0->>'code' IS DISTINCT FROM 'person_exploit_alarm' THEN
    RAISE EXCEPTION 'person exploit probe failed: %', v;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- == 4. GRANTS ===============================================================
-- GRANT and REVOKE do not trigger a PostgREST schema reload (CLAUDE.md DDL
-- policy rule 5). Person ids leave these functions only to service_role.

REVOKE ALL ON FUNCTION public.fn_horse_person_exploit_events(timestamptz, timestamptz) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fn_horse_person_exploit_cells(timestamptz, timestamptz, integer, integer, double precision) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fn_audit_person_exploit(date) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_horse_person_exploit_events(timestamptz, timestamptz) TO service_role;
GRANT EXECUTE ON FUNCTION public.fn_horse_person_exploit_cells(timestamptz, timestamptz, integer, integer, double precision) TO service_role;
GRANT EXECUTE ON FUNCTION public.fn_audit_person_exploit(date) TO service_role;

-- == 5. WIRE IT INTO THE NIGHTLY AUDIT (surgical, anchored, guarded) =========

DO $mig$
DECLARE
  v_def text;
  v_anchor text := 'v_findings := v_findings || fn_audit_per_horse_brain_coverage(p_day);';
  v_new text;
BEGIN
  v_new := v_anchor || E'\n' ||
    '  -- 2026-12-10: nothing compared a person''s uncontested share with his' || E'\n' ||
    '  -- price, so the Dec 8-10 over-fold went unseen for two days. Read-only.' || E'\n' ||
    '  -- 20261211040609.' || E'\n' ||
    '  v_findings := v_findings || fn_audit_person_exploit(p_day);';
  IF to_regprocedure('public.fn_run_horse_daily_audit(date)') IS NULL THEN
    RAISE EXCEPTION 'fn_run_horse_daily_audit(date) is not installed';
  END IF;
  v_def := pg_get_functiondef('public.fn_run_horse_daily_audit(date)'::regprocedure);
  IF (length(v_def) - length(replace(v_def, v_anchor, ''))) <> length(v_anchor) THEN
    RAISE EXCEPTION 'per-horse brain coverage anchor is not present exactly once - refusing to edit blind';
  END IF;
  IF position('fn_audit_person_exploit' in v_def) <> 0 THEN
    RAISE EXCEPTION 'person exploit lines already wired in';
  END IF;
  EXECUTE replace(v_def, v_anchor, v_new);
END
$mig$;

-- == 6. THE WATCH STATUS SHOWS THE SECTION AND ITS FLAG COUNT ================

CREATE OR REPLACE FUNCTION public.fn_horse_daily_audit_watch_status(p_days integer DEFAULT 14)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  WITH days AS (
    SELECT gs::date AS day
      FROM generate_series((now() AT TIME ZONE 'utc')::date - least(greatest(coalesce(p_days,14),1),90),
                           (now() AT TIME ZONE 'utc')::date - 1, interval '1 day') gs
  ), per_day AS (
    SELECT d.day, a.generated_at, a.stats->'provenance'->>'mode' AS mode,
           a.stats IS NOT NULL AND a.stats <> '{}'::jsonb AS audit_present,
           a.agent_analysis IS NOT NULL AS analysis_present,
           a.agent_analysis->>'tier' AS analysis_tier,
           j.claimed_at, j.claimed_by,
           lr.status AS last_status, lr.error AS last_error, lr.started_at AS last_attempt_at,
           (SELECT count(*) FROM horse_daily_audit_runs x WHERE x.day = d.day AND x.stage = 'machine_audit' AND x.status = 'failed') AS failed_attempts,
           EXISTS (SELECT 1 FROM horse_daily_audit_runs x WHERE x.day = d.day AND x.stage = 'machine_audit' AND x.status = 'succeeded'
                     AND x.run_source IN ('watchdog','fallback','backfill','manual')) AS recovered_run,
           EXISTS (SELECT 1 FROM horse_daily_audit_analysis_submissions s WHERE s.day = d.day AND s.outcome = 'pending_machine_audit') AS analysis_pending,
           now() > ((d.day + interval '1 day 8 hours') AT TIME ZONE 'UTC') AS audit_due,
           now() > ((d.day + interval '1 day 14 hours') AT TIME ZONE 'UTC') AS analysis_due,
           pe.code AS pe_code, pe.flags AS pe_flags
      FROM days d
      LEFT JOIN horse_daily_audit a ON a.day = d.day
      LEFT JOIN horse_job_runs j ON j.job = 'daily_audit' AND j.run_date = d.day
      LEFT JOIN LATERAL (SELECT r.status, r.error, r.started_at FROM horse_daily_audit_runs r
                          WHERE r.day = d.day AND r.stage = 'machine_audit' ORDER BY r.started_at DESC LIMIT 1) lr ON true
      LEFT JOIN LATERAL (SELECT f->>'code' AS code, (f->'evidence'->>'flagged_windows')::int AS flags
                           FROM jsonb_array_elements(CASE WHEN jsonb_typeof(a.findings) = 'array' THEN a.findings ELSE '[]'::jsonb END) f
                          WHERE f->>'code' IN ('person_exploit_alarm', 'person_exploit_section_failed')
                          ORDER BY (f->>'code' = 'person_exploit_section_failed') DESC LIMIT 1) pe ON true
  )
  SELECT jsonb_build_object(
    'checked_at', now(),
    'watchdog_last_pass_at', (SELECT max(started_at) FROM horse_daily_audit_runs WHERE stage = 'watchdog_pass' AND status = 'succeeded'),
    'watchdog_stale', coalesce((SELECT max(started_at) FROM horse_daily_audit_runs WHERE stage = 'watchdog_pass' AND status = 'succeeded') < now() - interval '7 hours', true),
    'person_exploit_flags_latest', (SELECT pe_flags FROM per_day WHERE pe_code = 'person_exploit_alarm' ORDER BY day DESC LIMIT 1),
    'days', coalesce(jsonb_agg(jsonb_build_object(
      'day', day,
      'machine_audit', CASE
          WHEN audit_present AND (mode = 'backfill' OR recovered_run) THEN 'recovered'
          WHEN audit_present THEN 'completed'
          WHEN last_status = 'running' THEN 'running'
          WHEN last_status = 'failed' THEN 'failed'
          WHEN audit_due THEN 'missing'
          ELSE 'not_due' END,
      'analysis', CASE
          WHEN analysis_present AND analysis_tier = 'reconstruction' THEN 'reconstructed'
          WHEN analysis_present THEN 'stored'
          WHEN analysis_pending THEN 'pending_machine_audit'
          WHEN analysis_due THEN 'missing'
          ELSE 'not_due' END,
      -- 20261211040609: the per-person exploit alarm. not_run = the audit row
      -- predates the section; missing = a row written after it shipped without it.
      'person_exploit', CASE
          WHEN pe_code = 'person_exploit_section_failed' THEN 'failed'
          WHEN pe_code = 'person_exploit_alarm' AND coalesce(pe_flags, 0) > 0 THEN 'flagged'
          WHEN pe_code = 'person_exploit_alarm' THEN 'clear'
          WHEN audit_present AND generated_at >= timestamptz '2026-12-12 00:00+00' THEN 'missing'
          WHEN audit_present THEN 'not_run'
          ELSE NULL END,
      'person_exploit_flags', CASE WHEN pe_code = 'person_exploit_alarm' THEN coalesce(pe_flags, 0) END,
      'engine_claimed_at', claimed_at, 'engine_claimed_by', claimed_by,
      'generated_at', generated_at, 'mode', mode,
      'failed_attempts', failed_attempts, 'last_error', last_error, 'last_attempt_at', last_attempt_at)
      ORDER BY day DESC), '[]'::jsonb))
  FROM per_day
$function$;

-- Production holds it for service_role only (read 2026-12-10); the replace keeps that, said explicitly.
REVOKE ALL ON FUNCTION public.fn_horse_daily_audit_watch_status(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_horse_daily_audit_watch_status(integer) TO service_role;

-- == 7. THE WATCHDOG RAISES THE FLAG THROUGH THE EXISTING ALERT PATH =========

DO $mig$
DECLARE
  v_def text;
  v_anchor text := '  UPDATE public.financial_alerts f SET resolved = true, resolved_at = now(), resolution = ''audit row present''';
  v_new text;
BEGIN
  v_new :=
    '  -- 20261211040609: a day whose audit flagged a person''s bets into the' || E'\n' ||
    '  -- Horses raises one alert (kind person_exploit). An operator resolves it.' || E'\n' ||
    '  FOR r IN' || E'\n' ||
    '    SELECT a.day, (f->''evidence''->>''flagged_windows'')::int AS n,' || E'\n' ||
    '           (SELECT jsonb_agg(DISTINCT x->>''person_key'') FROM jsonb_array_elements(f->''evidence''->''flagged'') x) AS keys' || E'\n' ||
    '      FROM public.horse_daily_audit a' || E'\n' ||
    '      CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(a.findings) = ''array'' THEN a.findings ELSE ''[]''::jsonb END) f' || E'\n' ||
    '     WHERE a.day >= (now() AT TIME ZONE ''utc'')::date - 7' || E'\n' ||
    '       AND f->>''code'' = ''person_exploit_alarm''' || E'\n' ||
    '       AND coalesce((f->''evidence''->>''flagged_windows'')::int, 0) > 0' || E'\n' ||
    '  LOOP' || E'\n' ||
    '    PERFORM public.fn_horse_daily_audit_raise_alert(r.day, ''person_exploit'', ''warning'',' || E'\n' ||
    '      ''Horse exploit alarm for '' || r.day || '': '' || r.n || '' person-game window(s) bet into the Horses and took the pot uncontested more than 2 SE above the price (n >= 30). Price each against his own shown bets before any switch change.'',' || E'\n' ||
    '      jsonb_build_object(''flagged_windows'', r.n, ''person_keys'', r.keys));' || E'\n' ||
    '  END LOOP;' || E'\n' ||
    E'\n' || v_anchor;
  IF to_regprocedure('public.fn_horse_daily_audit_watchdog()') IS NULL THEN
    RAISE EXCEPTION 'fn_horse_daily_audit_watchdog() is not installed';
  END IF;
  v_def := pg_get_functiondef('public.fn_horse_daily_audit_watchdog()'::regprocedure);
  IF (length(v_def) - length(replace(v_def, v_anchor, ''))) <> length(v_anchor) THEN
    RAISE EXCEPTION 'watchdog resolve anchor is not present exactly once - refusing to edit blind';
  END IF;
  IF position('person_exploit' in v_def) <> 0 THEN
    RAISE EXCEPTION 'person exploit alert already wired in';
  END IF;
  EXECUTE replace(v_def, v_anchor, v_new);
END
$mig$;

-- Both are edited by one anchored line each and are proven on PostgreSQL 17 by
-- scripts/ci/test-person-exploit-alarm.py (the audit, the alert, the status):
-- @probe-exempt: public.fn_run_horse_daily_audit running it executes every audit section over a full day of production rows (minutes), which an install transaction under its budget must not hold; the nightly run executes it, and the native proof runs the edited line
-- @probe-exempt: public.fn_horse_daily_audit_watchdog running it re-runs every missing audit day of the last week (minutes) inside the install transaction; its own cron runs it every six hours, and the native proof runs the edited loop

-- == 8. SELF-VERIFY (structural only: no audit run, no row written) ==========

DO $verify$
DECLARE
  v_def text;
  v_line text := 'v_findings := v_findings || fn_audit_person_exploit(p_day);';
BEGIN
  v_def := pg_get_functiondef('public.fn_run_horse_daily_audit(date)'::regprocedure);
  IF (length(v_def) - length(replace(v_def, v_line, ''))) <> length(v_line) THEN
    RAISE EXCEPTION 'PERSON_EXPLOIT_NOT_WIRED_EXACTLY_ONCE';
  END IF;
  IF position('person_exploit' in pg_get_functiondef('public.fn_horse_daily_audit_watchdog()'::regprocedure)) = 0 THEN
    RAISE EXCEPTION 'PERSON_EXPLOIT_ALERT_NOT_WIRED';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_proc
              WHERE oid IN ('public.fn_horse_person_exploit_events(timestamptz,timestamptz)'::regprocedure,
                            'public.fn_horse_person_exploit_cells(timestamptz,timestamptz,integer,integer,double precision)'::regprocedure,
                            'public.fn_audit_person_exploit(date)'::regprocedure)
                AND provolatile <> 's') THEN
    RAISE EXCEPTION 'PERSON_EXPLOIT_MUST_BE_READ_ONLY';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_proc
              WHERE oid IN ('public.fn_horse_person_exploit_events(timestamptz,timestamptz)'::regprocedure,
                            'public.fn_horse_person_exploit_cells(timestamptz,timestamptz,integer,integer,double precision)'::regprocedure)
                AND prosecdef) THEN
    RAISE EXCEPTION 'PERSON_EXPLOIT_ARITHMETIC_MUST_BE_SECURITY_INVOKER';
  END IF;
END
$verify$;

COMMIT;
