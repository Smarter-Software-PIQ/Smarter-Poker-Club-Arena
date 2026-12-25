-- Production's own chip-dump bodies on 2026-12-25, before 20 chips became the floor, and the
-- tables they reach that the promo stories did not have. Bodies match pg_proc by md5. Not a migration.
set check_function_bodies=off;
alter database postgres set check_function_bodies=off;
create table if not exists public.bug_report_routing(id boolean default true primary key, recipient_user_id uuid, sender_user_id uuid, conversation_id uuid, updated_at timestamptz default clock_timestamp());
create table if not exists public.push_outbox(id uuid default gen_random_uuid() primary key, recipient_user_id uuid, title text, body text, url text, tag text, status text default 'pending', failure_reason text, related_entity_id uuid, event text, created_at timestamptz default now());
create table if not exists public.social_messages(id uuid default gen_random_uuid() primary key, conversation_id uuid, sender_id uuid, content text, message_type text default 'text', created_at timestamptz default clock_timestamp(), media_metadata jsonb);
create table if not exists public.collusion_tracking(id uuid default gen_random_uuid() primary key, player_a uuid, player_b uuid, pattern_type text, evidence jsonb, status text default 'open', created_at timestamptz default now());
create table if not exists public.anti_cheat_flags(id uuid default gen_random_uuid() primary key, player_id uuid, flag_type text, status text default 'open');
create table if not exists public.chip_transactions(id uuid default gen_random_uuid() primary key, club_id uuid, from_user_id uuid, to_user_id uuid, amount numeric(14,2), transaction_type text, metadata jsonb default '{}', created_at timestamptz default now());
create table if not exists public.ca_bankroll_challenge_entries(user_id uuid primary key, club_id uuid, status text default 'active', ended_reason text);
create table if not exists public.cash_hand_provenance_receipts(table_id uuid, hand_number bigint, hand_id uuid, status text, participants jsonb, all_players_included boolean, funding_provenance_complete boolean, primary key(table_id, hand_number));
create table if not exists public.lightning_settlement_marker(txid xid8, hand_id uuid, player_id uuid, anchor_table_id uuid);

CREATE OR REPLACE FUNCTION public.fn_ca_promo_integrity_accept_hand(p_hand uuid, p_table uuid, p_stacks jsonb, p_facts jsonb, p_places jsonb, p_bank_fee numeric)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE request jsonb;prior jsonb;positions jsonb;r jsonb;s jsonb;k record;fund record;
 held numeric;promo_before numeric;promo_after numeric;ending numeric;starting numeric;investment numeric;
 lost numeric;forwarded numeric;unused numeric;place uuid;winner uuid;winner_place uuid;winner_club uuid;
 gain numeric;capacity numeric;safe_pair boolean;case_id uuid;donation numeric;exact_amount numeric;
 place_ids uuid[];
BEGIN
 IF NOT EXISTS(SELECT 1 FROM public.ca_promo_play_through_settings WHERE id AND enforced_from<=clock_timestamp()) THEN RETURN; END IF;
 IF EXISTS(SELECT 1 FROM public.tables WHERE id=p_table AND tournament_id IS NOT NULL) THEN RETURN; END IF;
 -- Retain only original monetary inputs, never the best-effort hand stats.
 request:=jsonb_build_object('table',p_table,'stacks',p_stacks,
  'facts',jsonb_build_object('contributions',p_facts->'contributions','returned_uncalled',p_facts->'returned_uncalled',
   'insurance_present',COALESCE(p_facts->'insurance','[]'::jsonb) NOT IN('[]'::jsonb,'null'::jsonb)),
  'places',p_places,'bank_fee',p_bank_fee);
 SELECT h.request INTO prior FROM public.ca_promo_integrity_hand_receipts h WHERE h.hand_id=p_hand;
 IF FOUND THEN
  IF prior IS DISTINCT FROM request THEN RAISE EXCEPTION 'original_integrity_hand_conflict'; END IF;
  RETURN;
 END IF;
 p_stacks:=public.fn_ca_promo_position_stacks(p_stacks,p_table,p_places);
 place_ids:=ARRAY[p_table] || COALESCE((
  SELECT array_agg(DISTINCT kv.v::uuid)
    FROM jsonb_each_text(CASE WHEN jsonb_typeof(p_places)='object' THEN p_places ELSE '{}'::jsonb END) AS kv(k,v)
   WHERE kv.v ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
 ), ARRAY[]::uuid[]);
 -- Ordinary unrestricted hands need no enduring integrity receipt.
 IF NOT EXISTS(SELECT 1 FROM public.ca_promo_integrity_custody h WHERE h.kind='table_stack'
   AND h.entity_id=ANY(place_ids)
   AND h.entity_id=COALESCE((p_places->>h.user_id::text)::uuid,p_table)
   AND h.amount>0 AND NOT EXISTS(SELECT 1 FROM public.ca_promo_integrity_releases x WHERE x.case_id=h.case_id)
   AND (
     EXISTS(SELECT 1 FROM jsonb_array_elements(p_stacks) e WHERE e->>'user_id'=h.user_id::text)
     OR (p_places ? h.user_id::text)
     OR COALESCE((p_facts->'contributions'->>h.user_id::text)::numeric,0)<>0
     OR COALESCE((p_facts->'returned_uncalled'->>h.user_id::text)::numeric,0)<>0
   ))
  AND NOT EXISTS(SELECT 1 FROM public.ca_promo_cash_hand_funding f WHERE f.hand_id=p_hand
   AND f.principal_lost>f.principal_before/2 AND f.principal_lost>0) AND NOT EXISTS(SELECT 1 FROM public.ca_promo_profit_cash_positions WHERE hand_id=p_hand AND profit_before>0) THEN RETURN; END IF;
 IF p_bank_fee IS NULL OR p_bank_fee<0 OR p_bank_fee::text IN('NaN','Infinity','-Infinity') THEN
  RAISE EXCEPTION 'original_integrity_bank_fee_required'; END IF;
 PERFORM 1 FROM public.ca_promo_integrity_cases c WHERE c.id IN(
  SELECT h.case_id FROM public.ca_promo_integrity_custody h WHERE h.kind='table_stack'
   AND h.entity_id=ANY(place_ids)
   AND h.entity_id=COALESCE((p_places->>h.user_id::text)::uuid,p_table) AND h.amount>0
   AND (
     EXISTS(SELECT 1 FROM jsonb_array_elements(p_stacks) e WHERE e->>'user_id'=h.user_id::text)
     OR (p_places ? h.user_id::text)
     OR COALESCE((p_facts->'contributions'->>h.user_id::text)::numeric,0)<>0
     OR COALESCE((p_facts->'returned_uncalled'->>h.user_id::text)::numeric,0)<>0
   ))
  ORDER BY c.id FOR UPDATE;
 -- Freeze original H positions before any incoming winnings acquire a hold.
 SELECT COALESCE(jsonb_agg(to_jsonb(q)),'[]') INTO positions FROM (
  SELECT c.club_id,c.user_id,c.entity_id,sum(c.amount) AS amount
  FROM public.ca_promo_integrity_custody c
  WHERE c.kind='table_stack' AND c.entity_id=ANY(place_ids)
   AND c.entity_id=COALESCE((p_places->>c.user_id::text)::uuid,p_table)
   AND c.amount>0 AND NOT EXISTS(SELECT 1 FROM public.ca_promo_integrity_releases x WHERE x.case_id=c.case_id)
   AND (
     EXISTS(SELECT 1 FROM jsonb_array_elements(p_stacks) e WHERE e->>'user_id'=c.user_id::text)
     OR (p_places ? c.user_id::text)
     OR COALESCE((p_facts->'contributions'->>c.user_id::text)::numeric,0)<>0
     OR COALESCE((p_facts->'returned_uncalled'->>c.user_id::text)::numeric,0)<>0
   )
  GROUP BY c.club_id,c.user_id,c.entity_id) q;
 SELECT (value->>'user_id')::uuid,(value->>'stack')::numeric-(value->>'stack_before')::numeric
 INTO winner,gain FROM jsonb_array_elements(p_stacks)
 WHERE (value->>'stack')::numeric>(value->>'stack_before')::numeric ORDER BY value->>'user_id' LIMIT 1;
 safe_pair:=jsonb_array_length(p_stacks)=2 AND gain>0
  AND COALESCE(p_facts->'insurance','[]'::jsonb) IN('[]'::jsonb,'null'::jsonb)
  AND (SELECT count(*) FROM jsonb_array_elements(p_stacks) WHERE (value->>'stack')::numeric>(value->>'stack_before')::numeric)=1
  AND (SELECT sum((value->>'stack')::numeric-(value->>'stack_before')::numeric) FROM jsonb_array_elements(p_stacks))=-p_bank_fee;
 winner_place:=COALESCE((p_places->>winner::text)::uuid,p_table);
 -- The original accepted provenance binds the recipient's actual funding
 -- club. Never infer a payer from current club membership or best-effort stats.
 SELECT min(f->>'funding_club_id')::uuid INTO winner_club
 FROM public.cash_hand_provenance_receipts h
 CROSS JOIN LATERAL jsonb_array_elements(h.participants) participant
 CROSS JOIN LATERAL jsonb_array_elements(participant->'funding_receipts') f
 WHERE h.hand_id=p_hand AND h.status='captured' AND h.all_players_included AND h.funding_provenance_complete
  AND participant->>'user_id'=winner::text
 HAVING count(DISTINCT f->>'funding_club_id')=1;
 safe_pair:=COALESCE(safe_pair,false) AND winner_club IS NOT NULL;
 capacity:=COALESCE(gain,0);
 FOR r IN SELECT value FROM jsonb_array_elements(positions) ORDER BY value->>'club_id',value->>'user_id' LOOP
  SELECT value INTO s FROM jsonb_array_elements(p_stacks) WHERE value->>'user_id'=r->>'user_id';
  IF s IS NULL THEN
   IF (p_places ? (r->>'user_id'))
    OR COALESCE((p_facts->'contributions'->>(r->>'user_id'))::numeric,0)<>0
    OR COALESCE((p_facts->'returned_uncalled'->>(r->>'user_id'))::numeric,0)<>0 THEN
    RAISE EXCEPTION 'held_original_hand_participant_missing';
   END IF;
   CONTINUE;
  END IF;
  place:=(r->>'entity_id')::uuid;held:=(r->>'amount')::numeric;
  starting:=public.fn_ca_promo_position_stack_before((r->>'user_id')::uuid,place,(s->>'stack_before')::numeric);ending:=(s->>'stack')::numeric;
  SELECT COALESCE(f.principal_before,0) INTO promo_before FROM public.ca_promo_cash_hand_funding f
   WHERE f.hand_id=p_hand AND f.club_id=(r->>'club_id')::uuid AND f.user_id=(r->>'user_id')::uuid;
  promo_before:=COALESCE(promo_before,0);
  promo_after:=public.fn_ca_promo_locked_at((r->>'club_id')::uuid,(r->>'user_id')::uuid,'table_stack',place);
  IF held+promo_before>starting THEN RAISE EXCEPTION 'restricted_hand_principal_exceeds_original_stack'; END IF;
  investment:=GREATEST(COALESCE((p_facts->'contributions'->>(r->>'user_id'))::numeric,0),0);
  lost:=held-LEAST(held,GREATEST(ending-promo_after,0));
  INSERT INTO public.ca_promo_integrity_hand_funding VALUES(p_hand,(r->>'club_id')::uuid,(r->>'user_id')::uuid,place,
   investment,LEAST(held,GREATEST(investment-GREATEST(starting-promo_before-held,0),0)),held,lost);
  forwarded:=0;
  IF safe_pair AND (r->>'user_id')::uuid<>winner THEN
   forwarded:=LEAST(capacity,GREATEST(lost-p_bank_fee,0));
   unused:=public.fn_ca_promo_integrity_move((r->>'club_id')::uuid,(r->>'user_id')::uuid,'table_stack',place,
    'table_stack',winner_place,forwarded,winner_club,winner);
   capacity:=capacity-forwarded;
  END IF;
  unused:=public.fn_ca_promo_integrity_move((r->>'club_id')::uuid,(r->>'user_id')::uuid,'table_stack',place,NULL,NULL,lost-forwarded);
 END LOOP;
 PERFORM public.fn_ca_promo_profit_retire_cash(p_hand);
 FOR fund IN WITH w AS(SELECT club_id,user_id,sum(profit_before-overlap_before) before,sum(profit_lost-overlap_lost) lost FROM public.ca_promo_profit_cash_loss_slices WHERE hand_id=p_hand GROUP BY club_id,user_id),p AS(SELECT * FROM public.ca_promo_cash_hand_funding WHERE hand_id=p_hand)
 SELECT COALESCE(p.club_id,w.club_id) club_id,COALESCE(p.user_id,w.user_id) user_id,COALESCE(p.principal_before,0)+COALESCE(w.before,0) principal_before,COALESCE(p.principal_lost,0)+COALESCE(w.lost,0) principal_lost FROM p FULL JOIN w USING(club_id,user_id)
 WHERE COALESCE(p.principal_lost,0)+COALESCE(w.lost,0)>(COALESCE(p.principal_before,0)+COALESCE(w.before,0))/2 AND COALESCE(p.principal_lost,0)+COALESCE(w.lost,0)>0 ORDER BY 1,2 LOOP
  FOR s IN SELECT value FROM jsonb_array_elements(p_stacks)
   WHERE (value->>'stack')::numeric>(value->>'stack_before')::numeric AND (value->>'user_id')::uuid<>fund.user_id LOOP
   donation:=GREATEST(fund.principal_lost-p_bank_fee,0);
   exact_amount:=CASE WHEN safe_pair AND (s->>'user_id')::uuid=winner THEN LEAST(capacity,donation) ELSE 0 END;
   INSERT INTO public.ca_promo_integrity_cases(hand_id,source_club_id,source_user_id,club_id,recipient_id,amount,evidence)
    VALUES(p_hand,fund.club_id,fund.user_id,COALESCE(winner_club,fund.club_id),(s->>'user_id')::uuid,exact_amount,
     jsonb_build_object('version',1,'source_principal_before',fund.principal_before,'source_principal_lost',fund.principal_lost,
      'source_winnings',(SELECT COALESCE(jsonb_agg(to_jsonb(x) ORDER BY x.grant_id),'[]') FROM public.ca_promo_profit_cash_loss_slices x WHERE x.hand_id=p_hand AND x.club_id=fund.club_id AND x.user_id=fund.user_id),'bank_fee',p_bank_fee,'recipient_net_gain',(s->>'stack')::numeric-(s->>'stack_before')::numeric,
      'attribution',CASE WHEN safe_pair THEN 'provable_heads_up_lower_bound' ELSE 'evidence_only' END,
      'source_grants',(SELECT COALESCE(jsonb_agg(to_jsonb(x) ORDER BY x.grant_id),'[]') FROM public.ca_promo_integrity_source_grants x
        WHERE x.hand_id=p_hand AND x.club_id=fund.club_id AND x.user_id=fund.user_id),'accepted_request',request))
    RETURNING id INTO case_id;
   IF exact_amount>0 THEN
    INSERT INTO public.ca_promo_integrity_custody VALUES(case_id,winner_club,winner,'table_stack',winner_place,exact_amount);
    capacity:=capacity-exact_amount;
   END IF;
  END LOOP;
 END LOOP;
 INSERT INTO public.ca_promo_integrity_hand_receipts VALUES(p_hand,request);
END $$;

CREATE OR REPLACE FUNCTION public.detect_chip_dump_v2(
  p_since timestamptz,
  p_until timestamptz DEFAULT now(),
  p_max_hands integer DEFAULT 10000
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'pg_temp'
SET statement_timeout TO '10s'
SET work_mem TO '64MB'
AS $fn$
DECLARE
  -- A hand row commits within seconds of its created_at (6.5 s at most,
  -- measured), so two minutes back nothing can still appear behind the mark.
  v_settled    timestamptz := now() - interval '2 minutes';
  v_cap        integer := LEAST(GREATEST(COALESCE(p_max_hands, 10000), 1), 10000);
  v_state      smarter_private.chip_dump_scan_state%ROWTYPE;
  v_scanned    integer;
  v_reconciled integer;
  v_chips      numeric;
  v_last_at    timestamptz;
  v_last_id    uuid;
  v_start      timestamptz;
  v_end        timestamptz;
  v_compared   integer;
  v_pairs      jsonb;
BEGIN
  IF p_since IS NULL OR p_until IS NULL OR p_until <= p_since THEN
    RAISE EXCEPTION 'a chip-dump window needs since before until' USING ERRCODE = '22023';
  END IF;

  -- One run at a time: an overlapping call waits here, then reads what is new.
  SELECT s.* INTO STRICT v_state FROM smarter_private.chip_dump_scan_state s WHERE s.id FOR UPDATE;

  WITH fresh AS MATERIALIZED (
    SELECT h.id, h.created_at, h.pot_size, h.big_blind, h.players, h.winners, h.actions
      FROM public.hand_history h
     WHERE h.created_at >= v_state.scanned_through
       AND h.created_at < v_settled
       AND (h.created_at, h.id) > (v_state.scanned_through, v_state.scanned_id)
       AND h.tournament_id IS NULL
       AND h.ended_at IS NOT NULL
     ORDER BY h.created_at, h.id
     LIMIT v_cap
  ),
  spent AS MATERIALIZED (
    SELECT f.id, i.user_id, i.invested
      FROM fresh f
      CROSS JOIN LATERAL smarter_private.hand_chips_invested(f.actions) i
  ),
  -- Only a hand whose chips add up to its own pot is counted for anybody.
  reconciled AS MATERIALIZED (
    SELECT f.id, date_trunc('hour', f.created_at) AS hour, f.big_blind, f.players, w.winner_ids
      FROM fresh f
      JOIN (SELECT s.id, sum(s.invested) AS total FROM spent s GROUP BY s.id) t ON t.id = f.id
      CROSS JOIN LATERAL (
        SELECT array_agg(DISTINCT (x->>'userId')::uuid) FILTER (WHERE x->>'userId' IS NOT NULL) AS winner_ids
          FROM jsonb_array_elements(
                 CASE WHEN jsonb_typeof(f.winners) = 'array' THEN f.winners ELSE '[]'::jsonb END) x
      ) w
     WHERE abs(t.total - f.pot_size) <= 0.01
  ),
  pair_write AS (
    INSERT INTO smarter_private.chip_dump_pair_hours AS p (hour, giver, receiver, hands, chips, big_blinds)
    SELECT r.hour, s.user_id, r.winner_ids[1], count(*)::integer, sum(s.invested),
           COALESCE(sum(s.invested / NULLIF(r.big_blind, 0)), 0)
      FROM reconciled r
      JOIN spent s ON s.id = r.id
     WHERE cardinality(r.winner_ids) = 1
       AND s.user_id <> r.winner_ids[1]
       AND s.invested > 0
     GROUP BY 1, 2, 3
    ON CONFLICT (hour, giver, receiver) DO UPDATE
      SET hands = p.hands + EXCLUDED.hands,
          chips = p.chips + EXCLUDED.chips,
          big_blinds = p.big_blinds + EXCLUDED.big_blinds
  ),
  player_write AS (
    INSERT INTO smarter_private.chip_dump_player_hours AS p (hour, player, hands, wins)
    SELECT r.hour, d.player, count(*)::integer, count(*) FILTER (WHERE d.player = ANY (r.winner_ids))::integer
      FROM reconciled r
      CROSS JOIN LATERAL (
        SELECT DISTINCT (x->>'userId')::uuid AS player
          FROM jsonb_array_elements(
                 CASE WHEN jsonb_typeof(r.players) = 'array' THEN r.players ELSE '[]'::jsonb END) x
         WHERE x->>'userId' IS NOT NULL
      ) d
     GROUP BY 1, 2
    ON CONFLICT (hour, player) DO UPDATE
      SET hands = p.hands + EXCLUDED.hands,
          wins = p.wins + EXCLUDED.wins
  )
  SELECT (SELECT count(*) FROM fresh),
         (SELECT count(*) FROM reconciled),
         (SELECT COALESCE(sum(s.invested), 0) FROM spent s),
         l.created_at, l.id
    INTO v_scanned, v_reconciled, v_chips, v_last_at, v_last_id
    FROM (SELECT 1) one
    LEFT JOIN LATERAL (
      SELECT f.created_at, f.id FROM fresh f ORDER BY f.created_at DESC, f.id DESC LIMIT 1
    ) l ON true;

  -- A scan that cannot see chips has not looked. Both refusals roll the whole
  -- run back, so the same hands are read again once the cause is fixed.
  IF v_scanned > 0 AND v_chips <= 0 THEN
    RAISE EXCEPTION 'chip-dump scan is blind: % hands scanned, no invested chips found in hand_history.actions', v_scanned
      USING ERRCODE = '55000';
  END IF;
  IF v_reconciled * 2 < v_scanned THEN
    RAISE EXCEPTION 'chip-dump scan cannot read the hand record: only % of % hands add up to their own pot', v_reconciled, v_scanned
      USING ERRCODE = '55000';
  END IF;

  IF v_scanned < v_cap THEN
    v_last_at := GREATEST(v_settled, v_state.scanned_through);
    v_last_id := CASE WHEN v_last_at = v_state.scanned_through THEN v_state.scanned_id
                      ELSE '00000000-0000-0000-0000-000000000000'::uuid END;
  END IF;

  UPDATE smarter_private.chip_dump_scan_state s
     SET scanned_through = v_last_at,
         scanned_id = v_last_id,
         last_run_at = now(),
         last_hands_scanned = v_scanned
   WHERE s.id;

  -- The longest window a caller may ask for is 14 days.
  DELETE FROM smarter_private.chip_dump_pair_hours p WHERE p.hour < now() - interval '15 days';
  DELETE FROM smarter_private.chip_dump_player_hours p WHERE p.hour < now() - interval '15 days';

  -- The window ends where the scan ends, so a run that is catching up after an
  -- outage still looks at every day it reads instead of skipping to today.
  v_end := LEAST(p_until, v_last_at);
  v_start := date_trunc('hour', v_end - (p_until - p_since));

  WITH directed AS MATERIALIZED (
    SELECT p.giver, p.receiver, sum(p.hands)::integer AS hands,
           sum(p.chips) AS chips, sum(p.big_blinds) AS big_blinds
      FROM smarter_private.chip_dump_pair_hours p
     WHERE p.hour >= v_start AND p.hour < v_end
     GROUP BY p.giver, p.receiver
  ),
  netted AS MATERIALIZED (
    SELECT d.giver, d.receiver,
           d.hands AS giver_losses,
           COALESCE(b.hands, 0) AS receiver_losses,
           d.chips - COALESCE(b.chips, 0) AS net_chips,
           d.big_blinds - COALESCE(b.big_blinds, 0) AS net_bb
      FROM directed d
      LEFT JOIN directed b ON b.giver = d.receiver AND b.receiver = d.giver
  ),
  -- Wider than any caller's bar (30 hands, 80% one way), so the caller decides.
  lopsided AS (
    SELECT n.*
      FROM netted n
     WHERE n.giver_losses + n.receiver_losses >= 15
       AND n.giver_losses >= 0.7 * (n.giver_losses + n.receiver_losses)
       AND n.net_chips > 0
     ORDER BY n.net_bb DESC, n.giver, n.receiver
     LIMIT 500
  )
  SELECT (SELECT count(*) FROM netted),
         COALESCE((
           SELECT jsonb_agg(jsonb_build_object(
                    'giver', l.giver,
                    'receiver', l.receiver,
                    'giver_is_horse', COALESCE(pg.is_horse, false),
                    'receiver_is_horse', COALESCE(pr.is_horse, false),
                    'hands_together', l.giver_losses + l.receiver_losses,
                    'giver_losses_to_receiver', l.giver_losses,
                    'receiver_losses_to_giver', l.receiver_losses,
                    'net_transfer', round(l.net_chips, 2),
                    'net_transfer_bb', round(l.net_bb, 1),
                    'giver_total_hands', COALESCE(t.hands, 0),
                    'giver_total_wins', COALESCE(t.wins, 0)
                  ) ORDER BY l.net_bb DESC, l.giver, l.receiver)
             FROM lopsided l
             LEFT JOIN public.profiles pg ON pg.id = l.giver
             LEFT JOIN public.profiles pr ON pr.id = l.receiver
             LEFT JOIN LATERAL (
               SELECT sum(x.hands)::integer AS hands, sum(x.wins)::integer AS wins
                 FROM smarter_private.chip_dump_player_hours x
                WHERE x.player = l.giver AND x.hour >= v_start AND x.hour < v_end
             ) t ON true
         ), '[]'::jsonb)
    INTO v_compared, v_pairs;

  RETURN jsonb_build_object(
    'hands_scanned', v_scanned,
    'hands_reconciled', v_reconciled,
    'chips_invested', v_chips,
    'scanned_from', v_state.scanned_through,
    'scanned_through', v_last_at,
    'catching_up', v_scanned >= v_cap,
    'window_start', v_start,
    'window_end', v_end,
    'covered_from', v_state.covered_from,
    'window_fully_covered', v_start >= v_state.covered_from AND v_end > v_start,
    'pairs_compared', v_compared,
    'pairs', v_pairs
  );
END
$fn$;

CREATE OR REPLACE FUNCTION public.fn_ca_integrity_chip_dump_pairs(
  p_club_id   uuid,
  p_since     timestamptz,
  p_until     timestamptz,
  p_max_hands integer DEFAULT 5000,
  p_min_hands integer DEFAULT 8
)
RETURNS TABLE (
  from_player          uuid,
  to_player            uuid,
  hands_together       integer,
  chips_one_way        numeric,
  chips_back           numeric,
  one_way_bb           numeric,
  direction_ratio      numeric,
  giver_fold_hands     integer,
  giver_small_bet_folds integer,
  giver_weak_showdowns integer,
  giver_hands_read     integer,
  cashier_chains       integer,
  cashier_chain_chips  numeric,
  score                integer,
  signals              text[],
  from_is_horse        boolean,
  to_is_horse          boolean,
  sample_hand_ids      uuid[]
)
LANGUAGE sql
STABLE
SET search_path = public, pg_temp
AS $fn$
  WITH hands AS MATERIALIZED (
    SELECT w.hand_id
      FROM public.fn_ca_integrity_window_hands(p_club_id, p_since, p_until, p_max_hands) w
  ),
  tr AS MATERIALIZED (
    SELECT x.hand_id,
           x.loser_id  AS giver,
           x.winner_id AS taker,
           x.amount,
           x.amount / nullif(h.big_blind, 0) AS amount_bb
      FROM hands s
      JOIN public.hand_history h ON h.id = s.hand_id
      JOIN public.ca_hand_transfers x ON x.hand_id = s.hand_id
     WHERE x.loser_id IS NOT NULL
       AND x.winner_id IS NOT NULL
       AND x.loser_id <> x.winner_id
       AND x.amount > 0
  ),
  pair AS (
    SELECT least(giver, taker)    AS a,
           greatest(giver, taker) AS b,
           coalesce(sum(amount)    FILTER (WHERE giver < taker), 0) AS a_to_b,
           coalesce(sum(amount)    FILTER (WHERE giver > taker), 0) AS b_to_a,
           coalesce(sum(amount_bb) FILTER (WHERE giver < taker), 0) AS a_to_b_bb,
           coalesce(sum(amount_bb) FILTER (WHERE giver > taker), 0) AS b_to_a_bb,
           count(DISTINCT hand_id)::integer AS hands
      FROM tr
     GROUP BY 1, 2
  ),
  flow AS (
    SELECT CASE WHEN a_to_b >= b_to_a THEN a ELSE b END AS from_id,
           CASE WHEN a_to_b >= b_to_a THEN b ELSE a END AS to_id,
           greatest(a_to_b, b_to_a) AS one_way,
           least(a_to_b, b_to_a)    AS back,
           CASE WHEN a_to_b >= b_to_a THEN a_to_b_bb ELSE b_to_a_bb END
             - CASE WHEN a_to_b >= b_to_a THEN b_to_a_bb ELSE a_to_b_bb END AS one_way_bb,
           hands,
           greatest(a_to_b, b_to_a) / nullif(a_to_b + b_to_a, 0) AS ratio
      FROM pair
  ),
  qual_hand AS MATERIALIZED (
    SELECT *
      FROM flow
     WHERE hands >= greatest(coalesce(p_min_hands, 8), 2)
       AND ratio >= 0.85
       AND one_way_bb >= 40
     ORDER BY one_way_bb DESC
     LIMIT 100
  ),
  beh AS (
    SELECT q.from_id, q.to_id,
           count(DISTINCT t.hand_id) FILTER (WHERE la.act = 'fold')::integer AS folds,
           count(DISTINCT t.hand_id) FILTER (
             WHERE la.act = 'fold' AND la.pot > 0 AND la.to_call IS NOT NULL
               AND la.to_call <= la.pot / 3.0)::integer AS small_bet_folds,
           count(DISTINCT t.hand_id) FILTER (WHERE sd.weak)::integer AS weak_showdowns,
           count(DISTINCT t.hand_id)::integer AS read_hands,
           (array_agg(DISTINCT t.hand_id))[1:5] AS sample
      FROM qual_hand q
      CROSS JOIN LATERAL (
        -- The giver's behaviour is read from at most 40 of the pair's
        -- transfer hands, so one pair with thousands cannot spend the budget.
        SELECT DISTINCT t0.hand_id
          FROM tr t0
         WHERE t0.giver = q.from_id AND t0.taker = q.to_id
         LIMIT 40
      ) t
      JOIN public.hand_history h ON h.id = t.hand_id
      LEFT JOIN LATERAL (
        SELECT e.a ->> 'action' AS act,
               CASE WHEN (e.a -> 'publicNode' ->> 'toCall') ~ '^[0-9]+(\.[0-9]+)?$'
                    THEN (e.a -> 'publicNode' ->> 'toCall')::numeric END AS to_call,
               CASE WHEN (e.a -> 'publicNode' ->> 'pot') ~ '^[0-9]+(\.[0-9]+)?$'
                    THEN (e.a -> 'publicNode' ->> 'pot')::numeric END AS pot
          FROM jsonb_array_elements(
                 CASE WHEN jsonb_typeof(h.actions) = 'array' THEN h.actions ELSE '[]'::jsonb END
               ) WITH ORDINALITY AS e(a, n)
         WHERE e.a ->> 'userId' = q.from_id::text
         ORDER BY e.n DESC
         LIMIT 1
      ) la ON true
      LEFT JOIN LATERAL (
        SELECT bool_or(lower(coalesce(s.v ->> 'hand_name', '')) IN ('high card', 'pair', 'one pair')) AS weak
          FROM jsonb_array_elements(
                 CASE WHEN jsonb_typeof(h.showdown) = 'array' THEN h.showdown ELSE '[]'::jsonb END
               ) AS s(v)
         WHERE s.v ->> 'user_id' = q.from_id::text
           AND NOT coalesce((s.v ->> 'mucked')::boolean, false)
      ) sd ON true
     GROUP BY q.from_id, q.to_id
  ),
  legs AS MATERIALIZED (
    -- Two plain scans rather than one OR, so each direction reads the club's
    -- player-wallet legs by its (club_id, created_at) index.
    SELECT l.id, l.created_at, l.from_type, l.from_entity_id, l.to_entity_id, l.amount
      FROM public.chip_ledger l
     WHERE l.club_id = p_club_id
       AND l.created_at > p_since AND l.created_at <= p_until
       AND l.from_type = 'player_wallet' AND l.to_type = 'agent_wallet'
       AND l.status = 'posted' AND l.amount > 0
       AND l.from_entity_id IS NOT NULL AND l.to_entity_id IS NOT NULL
    UNION ALL
    SELECT l.id, l.created_at, l.from_type, l.from_entity_id, l.to_entity_id, l.amount
      FROM public.chip_ledger l
     WHERE l.club_id = p_club_id
       AND l.created_at > p_since AND l.created_at <= p_until
       AND l.from_type = 'agent_wallet' AND l.to_type = 'player_wallet'
       AND l.status = 'posted' AND l.amount > 0
       AND l.from_entity_id IS NOT NULL AND l.to_entity_id IS NOT NULL
  ),
  chain AS (
    SELECT DISTINCT ON (l1.id)
           l1.from_entity_id AS from_id,
           l2.to_entity_id   AS to_id,
           l1.amount
      FROM legs l1
      JOIN legs l2
        ON l2.from_type = 'agent_wallet'
       AND l2.from_entity_id = l1.to_entity_id
       AND l2.created_at >= l1.created_at
       AND l2.created_at <= l1.created_at + interval '24 hours'
       AND l2.amount BETWEEN l1.amount * 0.95 AND l1.amount * 1.05
       AND l2.to_entity_id <> l1.from_entity_id
     WHERE l1.from_type = 'player_wallet'
     ORDER BY l1.id, l2.created_at
  ),
  chain_pair AS (
    SELECT from_id, to_id, count(*)::integer AS n, sum(amount) AS chips
      FROM chain
     GROUP BY 1, 2
    HAVING count(*) >= 2
  ),
  merged AS (
    SELECT coalesce(q.from_id, c.from_id) AS from_id,
           coalesce(q.to_id, c.to_id)     AS to_id,
           q.hands, q.one_way, q.back, q.one_way_bb, q.ratio,
           b.folds, b.small_bet_folds, b.weak_showdowns, b.read_hands, b.sample,
           c.n AS chains, c.chips AS chain_chips
      FROM qual_hand q
      LEFT JOIN beh b ON b.from_id = q.from_id AND b.to_id = q.to_id
      FULL JOIN chain_pair c ON c.from_id = q.from_id AND c.to_id = q.to_id
  )
  SELECT m.from_id,
         m.to_id,
         coalesce(m.hands, 0),
         round(coalesce(m.one_way, 0), 2),
         round(coalesce(m.back, 0), 2),
         round(coalesce(m.one_way_bb, 0), 1),
         round(coalesce(m.ratio, 0), 3),
         coalesce(m.folds, 0),
         coalesce(m.small_bet_folds, 0),
         coalesce(m.weak_showdowns, 0),
         coalesce(m.read_hands, 0),
         coalesce(m.chains, 0),
         round(coalesce(m.chain_chips, 0), 2),
         least(100, (
             CASE WHEN m.hands IS NULL THEN 0
                  ELSE 40 + least(m.one_way_bb, 400) / 400.0 * 20
                       + least(1, (coalesce(m.small_bet_folds, 0) + coalesce(m.weak_showdowns, 0))::numeric
                         / greatest(m.read_hands, 1)) * 20 END
           + least(coalesce(m.chains, 0), 4) * 10))::integer,
         array_remove(ARRAY[
           CASE WHEN m.hands IS NOT NULL THEN 'one_way_hand_flow' END,
           CASE WHEN coalesce(m.small_bet_folds, 0) * 3 >= greatest(m.read_hands, 1) AND m.small_bet_folds > 0 THEN 'folds_to_small_bets' END,
           CASE WHEN coalesce(m.weak_showdowns, 0) * 3 >= greatest(m.read_hands, 1) AND m.weak_showdowns > 0 THEN 'weak_showdowns' END,
           CASE WHEN m.chains IS NOT NULL THEN 'cashier_chain' END
         ], NULL),
         coalesce(pf.is_horse, false),
         coalesce(pt.is_horse, false),
         coalesce(m.sample, '{}'::uuid[])
    FROM merged m
    LEFT JOIN public.profiles pf ON pf.id = m.from_id
    LEFT JOIN public.profiles pt ON pt.id = m.to_id
   ORDER BY 14 DESC, 6 DESC
   LIMIT 100;
$fn$;

CREATE OR REPLACE FUNCTION smarter_private.bankroll_challenge_has_chip_dumping(p_user uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE STRICT
 SET search_path TO 'pg_catalog'
AS $function$
  SELECT
    -- Previously disqualified for chip dumping in the Bankroll Challenge itself
    EXISTS (
      SELECT 1 FROM public.ca_bankroll_challenge_entries e
       WHERE e.user_id = p_user
         AND e.status = 'ended'
         AND e.ended_reason = 'chip_dumping'
    )
    -- Caught dumping or receiving dumped chips in collusion_tracking (player_a OR player_b)
    OR EXISTS (
      SELECT 1 FROM public.collusion_tracking ct
       WHERE (ct.player_a = p_user OR ct.player_b = p_user)
         AND ct.pattern_type = 'CHIP_DUMP'
         AND COALESCE(ct.status, 'open') IN ('open', 'reviewed', 'actioned')
         -- A_HORSE_IS_NO_ACCOMPLICE_20261218: a horse is a house player. Beating one,
         -- or losing to one, is poker, not chip dumping between two people.
         AND NOT EXISTS (
           SELECT 1 FROM public.profiles o
            WHERE o.id = CASE WHEN ct.player_a = p_user THEN ct.player_b ELSE ct.player_a END
              AND o.is_horse
         )
    )
    -- Caught chip dumping via anti_cheat_flags (open, reviewed, or actioned; not dismissed)
    OR EXISTS (
      SELECT 1 FROM public.anti_cheat_flags f
       WHERE f.player_id = p_user
         AND lower(COALESCE(f.flag_type, '')) IN ('chip_dump', 'chip_dumping')
         AND COALESCE(f.status, 'open') <> 'dismissed'
    )
    -- Caught dumping (source_user_id) or receiving dumped chips (recipient_id)
    -- in an unreleased promo integrity case.
    -- A_ROUTINE_RECORD_IS_NOT_A_FINDING_20261222: only a proven case counts. The hand
    -- was strictly heads-up (attribution provable_heads_up_lower_bound) and the promo
    -- chips proven to have moved are above zero. An evidence_only, zero-amount record
    -- says only that promo chips changed hands in an ordinary pot.
    OR EXISTS (
      SELECT 1 FROM public.ca_promo_integrity_cases c
       WHERE (c.source_user_id = p_user OR c.recipient_id = p_user)
         AND c.amount > 0
         AND c.evidence ->> 'attribution' = 'provable_heads_up_lower_bound'
         AND NOT EXISTS (
           SELECT 1 FROM public.ca_promo_integrity_releases r
            WHERE r.case_id = c.id
         )
         AND NOT EXISTS (
           SELECT 1 FROM public.profiles o
            WHERE o.id = CASE WHEN c.source_user_id = p_user THEN c.recipient_id ELSE c.source_user_id END
              AND o.is_horse
         )
    )
$function$;

CREATE OR REPLACE FUNCTION public.fn_ca_promo_integrity_read(p_club uuid,p_user uuid DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='public','pg_temp' AS $$
DECLARE me uuid:=auth.uid();target uuid;manager boolean;cases jsonb;
BEGIN
 IF me IS NULL THEN RETURN jsonb_build_object('success',false,'error','Not Authenticated'); END IF;
 target:=COALESCE(p_user,me);
 SELECT EXISTS(SELECT 1 FROM public.club_members WHERE club_id=p_club AND user_id=me
  AND role IN('owner','co_owner','admin')) INTO manager;
 IF NOT EXISTS(SELECT 1 FROM public.club_members WHERE club_id=p_club AND user_id=me) OR (target<>me AND NOT manager) THEN
  RETURN jsonb_build_object('success',false,'error','Not Authorized'); END IF;
 SELECT COALESCE(jsonb_agg(q.value ORDER BY q.created_at,q.id),'[]') INTO cases FROM (
  SELECT k.id,k.created_at,jsonb_build_object('case_id',k.id,'created_at',k.created_at,'original_amount',k.amount,
   'review_club_id',k.club_id,'can_release',EXISTS(SELECT 1 FROM public.club_members m WHERE m.club_id=k.club_id
     AND m.user_id=me AND m.role IN('owner','co_owner','admin')),
   'held',(SELECT COALESCE(sum(c.amount),0) FROM public.ca_promo_integrity_custody c
     WHERE c.case_id=k.id AND c.club_id=p_club AND c.user_id=target AND c.amount>0),
   'status','pending_review','reason','Promo Source Review',
   'evidence',CASE WHEN manager THEN k.evidence-'accepted_request' ELSE NULL END) value
  FROM public.ca_promo_integrity_cases k JOIN (
   SELECT id FROM public.ca_promo_integrity_cases WHERE club_id=p_club AND recipient_id=target
   UNION SELECT case_id FROM public.ca_promo_integrity_custody WHERE club_id=p_club AND user_id=target AND amount>0
  ) selected ON selected.id=k.id
  WHERE NOT EXISTS(SELECT 1 FROM public.ca_promo_integrity_releases x WHERE x.case_id=k.id)) q;
 RETURN jsonb_build_object('success',true,'club_id',p_club,'user_id',target,'cases',cases,
  'wallet_held',public.fn_ca_promo_integrity_locked_at(p_club,target,'player_wallet',target),
  'agent_held',public.fn_ca_promo_integrity_locked_at(p_club,target,'agent_wallet',target));
END $$;

CREATE OR REPLACE FUNCTION public.fn_ca_promo_integrity_release(p_case uuid,p_reason text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='public','pg_temp' AS $$
DECLARE me uuid:=auth.uid();k public.ca_promo_integrity_cases%ROWTYPE;prior public.ca_promo_integrity_releases%ROWTYPE;released numeric;
BEGIN
 IF me IS NULL THEN RETURN jsonb_build_object('success',false,'error','Not Authenticated'); END IF;
 IF p_reason IS NULL OR length(btrim(p_reason)) NOT BETWEEN 1 AND 500 THEN
  RETURN jsonb_build_object('success',false,'error','A Review Reason Is Required'); END IF;
 SELECT * INTO k FROM public.ca_promo_integrity_cases WHERE id=p_case FOR UPDATE;
 IF NOT FOUND OR NOT EXISTS(SELECT 1 FROM public.club_members m WHERE m.club_id=k.club_id AND m.user_id=me
  AND m.role IN('owner','co_owner','admin')) THEN
  RETURN jsonb_build_object('success',false,'error','Only The Club Owner Or An Admin May Release This Hold'); END IF;
 SELECT * INTO prior FROM public.ca_promo_integrity_releases WHERE case_id=p_case;
 IF FOUND THEN RETURN jsonb_build_object('success',true,'already_reviewed',true,'case_id',p_case,'released_amount',prior.released_amount); END IF;
 SELECT COALESCE(sum(amount),0) INTO released FROM public.ca_promo_integrity_custody WHERE case_id=p_case;
 INSERT INTO public.ca_promo_integrity_releases VALUES(p_case,me,btrim(p_reason),released,clock_timestamp());
 RETURN jsonb_build_object('success',true,'case_id',p_case,'released_amount',released);
END $$;

CREATE OR REPLACE FUNCTION public.fn_ca_promo_integrity_release_notice()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
-- PROMO_PLAIN_WORDS_2_20261222
DECLARE holder record;observed numeric;
BEGIN
 SELECT COALESCE(sum(c.amount),0) INTO observed FROM public.ca_promo_integrity_custody c
  WHERE c.case_id=NEW.case_id AND c.amount>0;
 IF observed IS DISTINCT FROM NEW.released_amount THEN
  RAISE EXCEPTION 'source_review_notice_original_amount_mismatch' USING ERRCODE='23514'; END IF;
 FOR holder IN SELECT c.user_id,sum(c.amount) amount,jsonb_agg(DISTINCT c.club_id) clubs
  FROM public.ca_promo_integrity_custody c JOIN public.profiles profile ON profile.id=c.user_id
  WHERE c.case_id=NEW.case_id AND c.amount>0
  GROUP BY c.user_id ORDER BY c.user_id LOOP
  INSERT INTO public.notifications(user_id,type,title,message,link,action_url,data)
  VALUES(holder.user_id,'promo_play_through','Your Chip Review Is Finished',
   'We Finished Reviewing '||regexp_replace(trim(to_char(holder.amount,'FM999999999999990.00')),'\.00$','')||' Of Your Chips. Promo Chips Still Need Their Fees Paid Before You Can Cash Them Out.',
   '/hub/club-arena/wallet'||CASE WHEN jsonb_array_length(holder.clubs)=1 THEN '?club='||(holder.clubs->>0) ELSE '' END,
   '/hub/club-arena/wallet'||CASE WHEN jsonb_array_length(holder.clubs)=1 THEN '?club='||(holder.clubs->>0) ELSE '' END,
   jsonb_build_object('event','source_review_released','review_case_id',NEW.case_id,
    'club_id',CASE WHEN jsonb_array_length(holder.clubs)=1 THEN holder.clubs->>0 ELSE NULL END,
    'club_ids',holder.clubs,'released_amount',holder.amount));
 END LOOP;
 RETURN NULL;
END $function$;

CREATE OR REPLACE FUNCTION public.fn_ca_promo_position_stack_before(p_user uuid, p_place uuid, p_stack_before numeric)
 RETURNS numeric
 LANGUAGE sql
 VOLATILE
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
 -- The promo position's stack before this hand. For a physical hand that is
 -- the hand's own stack_before. For a Lightning hand being settled in this
 -- transaction (its lightning_settlement_marker rows name it), the pool stack
 -- the hand was dealt with excludes chips the same player still has committed
 -- in EARLIER hands of the same sitting that have not settled and had not
 -- already been voided when this hand was formed (still running, or voided
 -- afterwards); those chips are on the anchor seat, and so is their promo
 -- custody. A settled earlier hand already charged its loss to the custody,
 -- and a hand voided before cur.formed_at already refunded its chips into
 -- cur's pool stack, so neither is counted twice.
 SELECT p_stack_before + COALESCE((
   SELECT sum(hp.committed_at_fold)
     FROM public.lightning_settlement_marker m
     JOIN public.lightning_hand cur ON cur.hand_id = m.hand_id
     JOIN public.lightning_hand_player me ON me.hand_id = m.hand_id AND me.player_id = m.player_id
     JOIN public.lightning_hand_player hp ON hp.pool_slot_id = me.pool_slot_id
                                        AND hp.player_id = m.player_id
                                        AND hp.hand_id <> m.hand_id
     JOIN public.lightning_hand lh ON lh.hand_id = hp.hand_id
    WHERE m.txid = pg_current_xact_id()
      AND m.player_id = p_user
      AND m.anchor_table_id = p_place
      AND lh.settled_at IS NULL
      AND (lh.voided_at IS NULL OR lh.voided_at > cur.formed_at)
      AND lh.formed_at < cur.formed_at
      AND hp.folded_at IS NOT NULL
      AND hp.committed_at_fold > 0), 0);
$function$;

CREATE OR REPLACE FUNCTION public.fn_ca_promo_position_stacks(p_stacks jsonb, p_table uuid, p_places jsonb)
 RETURNS jsonb
 LANGUAGE sql
 VOLATILE
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
 -- A hand formed after this one, in the same sitting, that has already settled
 -- moved the anchor seat and the promo custody on it. This hand was dealt
 -- before that, so both its ends are carried forward by those results.
 SELECT CASE WHEN jsonb_typeof(p_stacks) IS DISTINCT FROM 'array'
   OR NOT EXISTS (SELECT 1 FROM public.lightning_settlement_marker m WHERE m.txid = pg_current_xact_id())
  THEN p_stacks
  ELSE COALESCE((
   SELECT jsonb_agg(CASE WHEN later.net = 0 THEN e.value
            ELSE e.value || jsonb_build_object(
              'stack_before', (e.value->>'stack_before')::numeric + later.net,
              'stack', (e.value->>'stack')::numeric + later.net) END ORDER BY e.ordinality)
     FROM jsonb_array_elements(p_stacks) WITH ORDINALITY e
     CROSS JOIN LATERAL (
       SELECT COALESCE(sum(hp.net_result), 0) AS net
         FROM public.lightning_settlement_marker m
         JOIN public.lightning_hand cur ON cur.hand_id = m.hand_id
         JOIN public.lightning_hand_player me ON me.hand_id = m.hand_id AND me.player_id = m.player_id
         JOIN public.lightning_hand_player hp ON hp.pool_slot_id = me.pool_slot_id
                                            AND hp.player_id = m.player_id
                                            AND hp.hand_id <> m.hand_id
         JOIN public.lightning_hand lh ON lh.hand_id = hp.hand_id
        WHERE m.txid = pg_current_xact_id()
          AND m.player_id = (e.value->>'user_id')::uuid
          AND m.anchor_table_id = COALESCE((p_places->>(e.value->>'user_id'))::uuid, p_table)
          AND lh.settled_at IS NOT NULL
          AND lh.formed_at > cur.formed_at) later), p_stacks) END;
$function$;

CREATE OR REPLACE FUNCTION public.fn_union_transfer_counts_as_dump(p_ct chip_transactions)
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  SELECT p_ct.from_user_id IS NOT NULL AND p_ct.to_user_id IS NOT NULL
     AND p_ct.transaction_type NOT IN ('agent_to_player_transfer','rakeback','buyin','cashout',
       -- A club bank claim or send names the owner as the face of the bank
       -- (2026-10-12, 2026-10-16): not a player transfer.
       'club_bank_claim','club_bank_send',
       -- A CASHOUT TO YOUR OWN AGENT IS NOT A CHIP DUMP (20261118165323): the
       -- cashier's documents move a player's cashout to the club's cashier
       -- (the assigned agent, or the owner or agent who approved it). They are
       -- the cashout itself, which was always excluded as 'cashout'.
       'cashout_request_escrow','cashout_approved','cashout_denied')
     -- A TICKET THE UNION PAID FOR IS NOT A PLAYER'S CHIPS (20261223003952): the
     -- sender on it is the platform's own account. One paid from a player's or an
     -- agent's wallet is judged as before.
     AND NOT (p_ct.transaction_type = 'tournament_ticket_issue'
              AND p_ct.metadata->>'funding_source' IS NOT DISTINCT FROM 'union_promo_wallet')
     -- An agent sending to a player is the agent route, not a dump.
     AND NOT EXISTS (SELECT 1 FROM public.agents a
                      WHERE a.user_id = p_ct.from_user_id AND a.club_id = p_ct.club_id)
     -- The agent credit route (an agent claiming credit back, and any other
     -- movement to the agent the club assigned this player) is not a dump.
     AND NOT EXISTS (SELECT 1 FROM public.club_members m
                      WHERE m.user_id = p_ct.from_user_id AND m.club_id = p_ct.club_id
                        AND m.agent_id = p_ct.to_user_id)
     AND (p_ct.metadata->>'assigned_agent_id') IS DISTINCT FROM p_ct.to_user_id::text
$function$;


-- The people, the conversation and one verb: x_hand.
alter table profiles add column if not exists is_horse boolean default false;
alter table clubs add column if not exists name text;
alter table notifications add column if not exists link text, add column if not exists action_url text, add column if not exists data jsonb;
update ca_promo_play_through_settings set enforced_from=now()-interval '1 day';
insert into profiles(id,username,created_at,is_horse)
 select lu(n),n,now()-interval '60 days',n='horse' from unnest(array['dan','horse','hbre','shawn','joshua','fish','donkey',
  'p1','p2','p3','p4','p5','p6','p7','p8','p9','p10','p11','p12']) n on conflict do nothing;
insert into bug_report_routing(id,recipient_user_id,sender_user_id,conversation_id) values(true,lu('dan'),lu('arena'),md5('conversation')::uuid);
create or replace function fn_anti_cheat_is_staff(p_player uuid) returns boolean language sql as $$select p_player=lu('dan')$$;
create or replace function x_hand(k text,l text,w text,lost numeric,third text default '') returns void language plpgsql as $$
declare h uuid:=md5(k)::uuid; t uuid:=lt('small'); st jsonb; begin
 insert into ca_promo_cash_hand_funding(hand_id,club_id,user_id,table_id,principal_before,contribution,promo_contribution,principal_lost)
  values(h,cl(),lu(l),t,lost,lost,lost,lost);
 insert into cash_hand_provenance_receipts(table_id,hand_number,hand_id,status,participants,all_players_included,funding_provenance_complete)
  values(t,(random()*1e12)::bigint,h,'captured',jsonb_build_array(jsonb_build_object('user_id',lu(w),'funding_receipts',
   jsonb_build_array(jsonb_build_object('funding_club_id',cl())))),true,true);
 st:=jsonb_build_array(jsonb_build_object('user_id',lu(l),'stack_before',lost,'stack',0),
  jsonb_build_object('user_id',lu(w),'stack_before',10,'stack',10+lost));
 if third<>'' then st:=st||jsonb_build_object('user_id',lu(third),'stack_before',10,'stack',10); end if;
 perform fn_ca_promo_integrity_accept_hand(h,t,st,jsonb_build_object('contributions',jsonb_build_object(lu(l)::text,lost,lu(w)::text,lost)),'{}',0);
 -- They stand up: a held chip leaves the table with whoever holds it.
 update ca_promo_integrity_custody set kind='player_wallet',entity_id=user_id where kind='table_stack' and amount>0;
end$$;
