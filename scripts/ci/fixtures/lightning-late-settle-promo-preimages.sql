-- Production's installed bodies, read 2026-12-24 with pg_get_functiondef, for
-- scripts/ci/test-a-folded-lightning-hand-settles-after-a-later-win-postgres.py.
CREATE OR REPLACE FUNCTION public.fn_ca_promo_accept_cash_hand(p_hand uuid, p_table uuid, p_stacks jsonb, p_facts jsonb, p_places jsonb DEFAULT '{}'::jsonb)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE s jsonb;r record;before_promo numeric;investment numeric;loss numeric;unused numeric;place uuid;ids uuid[];promo_investment numeric;
BEGIN
 IF EXISTS(SELECT 1 FROM public.tables WHERE id=p_table AND tournament_id IS NOT NULL) THEN
  IF to_regprocedure('public.fn_ca_promo_profit_capture_tournament_hand(uuid,uuid,jsonb)') IS NOT NULL THEN
   EXECUTE 'SELECT public.fn_ca_promo_profit_capture_tournament_hand($1::uuid,$2::uuid,$3::jsonb)' USING p_hand,p_table,p_stacks;
  ELSIF EXISTS(SELECT 1 FROM public.ca_promo_play_through_settings WHERE id AND enforced_from IS NOT NULL AND enforced_from<=clock_timestamp()) THEN
   RAISE EXCEPTION 'original_tournament_earning_source_contract_missing';
  END IF;
 END IF;
 PERFORM public.fn_ca_promo_profit_capture_cash(p_hand,p_table,p_stacks,p_facts,p_places);
 PERFORM public.fn_ca_promo_capture_cash_hand_clock(p_hand,p_table);
 IF NOT EXISTS(SELECT 1 FROM public.ca_promo_principal_custody c WHERE c.kind='table_stack' AND c.amount>0
  AND (c.entity_id=p_table OR c.entity_id IN(SELECT value::uuid FROM jsonb_each_text(p_places)))) THEN RETURN; END IF;
 IF EXISTS(SELECT 1 FROM public.tables WHERE id=p_table AND tournament_id IS NOT NULL) THEN RETURN; END IF;
 FOR s IN SELECT value FROM jsonb_array_elements(p_stacks) ORDER BY value->>'user_id' LOOP
  place:=COALESCE((p_places->>(s->>'user_id'))::uuid,p_table);
  FOR r IN SELECT DISTINCT g.club_id,g.user_id FROM public.ca_promo_principal_custody c
   JOIN public.ca_promo_play_through_grants g ON g.id=c.grant_id
   WHERE c.kind='table_stack' AND c.entity_id=place AND c.amount>0 AND g.closed_at IS NULL
    AND g.user_id=(s->>'user_id')::uuid ORDER BY g.club_id,g.user_id LOOP
   -- The table's original money owner already holds its table mutex. Lock the
   -- member's grants in FIFO order before taking one fee snapshot, so another
   -- table cannot retire the same principal from a stale snapshot.
   PERFORM 1 FROM public.ca_promo_play_through_grants g WHERE g.club_id=r.club_id AND g.user_id=r.user_id
    AND g.closed_at IS NULL ORDER BY g.granted_at,g.id FOR UPDATE;
   IF EXISTS(SELECT 1 FROM public.ca_promo_cash_hand_funding WHERE hand_id=p_hand AND club_id=r.club_id AND user_id=r.user_id) THEN CONTINUE; END IF;
   SELECT array_agg(state.grant_id) INTO ids FROM public.fn_ca_promo_play_through_state(r.club_id,r.user_id) state
    WHERE state.state IN('locked','expired_pending');
   SELECT COALESCE(sum(c.amount),0) INTO before_promo FROM public.ca_promo_principal_custody c
    WHERE c.grant_id=ANY(ids) AND c.kind='table_stack' AND c.entity_id=place;
   IF before_promo<=0 THEN CONTINUE; END IF;
   investment:=GREATEST(COALESCE((p_facts->'contributions'->>r.user_id::text)::numeric,0),0);
   -- A win does not create more promo. A later loss first consumes the free
   -- winnings/own chips in this same position, so returning to the original
   -- fifty after winning fifty still holds the original fifty principal.
   loss:=LEAST(before_promo,GREATEST(before_promo-(s->>'stack')::numeric,0));
   promo_investment:=LEAST(before_promo,GREATEST(investment-GREATEST(public.fn_ca_promo_position_stack_before(r.user_id,place,(s->>'stack_before')::numeric)-before_promo,0),0));
   INSERT INTO public.ca_promo_cash_hand_funding VALUES(p_hand,r.club_id,r.user_id,place,before_promo,
    investment,promo_investment,loss);
   PERFORM public.fn_ca_promo_integrity_source_loss(p_hand,r.club_id,r.user_id,place,ids,loss);
   unused:=public.fn_ca_promo_move_selected_custody(r.club_id,r.user_id,'table_stack',place,NULL,NULL,loss,'spent',ids);
  END LOOP;
 END LOOP;
END $function$
;

CREATE OR REPLACE FUNCTION public.fn_ca_promo_integrity_accept_hand(p_hand uuid, p_table uuid, p_stacks jsonb, p_facts jsonb, p_places jsonb, p_bank_fee numeric)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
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
  starting:=(s->>'stack_before')::numeric;ending:=(s->>'stack')::numeric;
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
END $function$
;

CREATE OR REPLACE FUNCTION public.fn_ca_promo_integrity_locked_at(p_club uuid, p_user uuid, p_kind text, p_entity uuid)
 RETURNS numeric
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
 SELECT COALESCE(sum(c.amount),0) FROM public.ca_promo_integrity_custody c
 WHERE c.club_id=p_club AND c.user_id=p_user AND c.kind=p_kind AND c.entity_id=p_entity AND c.amount>0
 AND NOT EXISTS(SELECT 1 FROM public.ca_promo_integrity_releases r WHERE r.case_id=c.case_id);
$function$
;

CREATE OR REPLACE FUNCTION public.fn_ca_promo_locked_at(p_club uuid, p_user uuid, p_kind text, p_entity uuid)
 RETURNS numeric
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  IF NOT EXISTS (
    SELECT 1
      FROM public.ca_promo_principal_custody c
      JOIN public.ca_promo_play_through_grants g ON g.id = c.grant_id
     WHERE g.club_id = p_club
       AND g.user_id = p_user
       AND g.closed_at IS NULL
       AND c.kind = p_kind
       AND c.entity_id = p_entity
       AND c.amount > 0
  ) THEN
    RETURN 0;
  END IF;

  RETURN (
    SELECT COALESCE(sum(c.amount), 0)
      FROM public.ca_promo_principal_custody c
      JOIN public.fn_ca_promo_play_through_state(p_club, p_user) s ON s.grant_id = c.grant_id
     WHERE c.kind = p_kind
       AND c.entity_id = p_entity
       AND s.state IN ('locked', 'expired_pending')
  );
END;
$function$
;

CREATE OR REPLACE FUNCTION public.fn_ca_promo_position_stack_before(p_user uuid, p_place uuid, p_stack_before numeric)
 RETURNS numeric
 LANGUAGE sql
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
$function$
;

CREATE OR REPLACE FUNCTION public.fn_ca_promo_profit_capture_cash(p_hand uuid, p_table uuid, p_stacks jsonb, p_facts jsonb, p_places jsonb)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE s jsonb;r record;club uuid;place uuid;investment numeric;principal numeric;profit numeric;review numeric;overlap numeric;
 clean numeric;profit_only_risk numeric;review_risk numeric;principal_risk numeric;scopes integer;base numeric;
BEGIN
 IF NOT EXISTS(SELECT 1 FROM public.ca_promo_play_through_settings WHERE id AND enforced_from IS NOT NULL AND enforced_from<=clock_timestamp()) THEN RETURN;END IF;
 IF EXISTS(SELECT 1 FROM public.tables WHERE id=p_table AND tournament_id IS NOT NULL) THEN RETURN;END IF;
 PERFORM public.fn_ca_promo_capture_cash_hand_clock(p_hand,p_table);
 IF EXISTS(SELECT 1 FROM public.ca_promo_cash_hand_clocks WHERE hand_id=p_hand AND profit_capture_version=1) THEN RETURN;END IF;
 -- Existing original member advisory namespaces precede grant and case locks.
 FOR r IN SELECT DISTINCT g.club_id,g.user_id FROM public.ca_promo_play_through_grants g
 WHERE g.id IN(SELECT c.grant_id FROM public.ca_promo_principal_custody c WHERE c.kind='table_stack' AND c.amount>0 AND (c.entity_id=p_table OR c.entity_id IN(SELECT value::uuid FROM jsonb_each_text(p_places)))
 UNION SELECT c.grant_id FROM public.ca_promo_profit_custody c WHERE c.kind='table_stack' AND c.amount>0 AND (c.entity_id=p_table OR c.entity_id IN(SELECT value::uuid FROM jsonb_each_text(p_places)))) ORDER BY g.club_id,g.user_id LOOP
  IF NOT pg_try_advisory_xact_lock(hashtextextended('ca_promo_play_through:'||r.club_id::text||':'||r.user_id::text,0)) THEN RAISE EXCEPTION 'original_winnings_member_scope_busy' USING ERRCODE='55P03';END IF;
 END LOOP;
 PERFORM 1 FROM public.ca_promo_play_through_grants g WHERE (g.club_id,g.user_id) IN(
 SELECT x.club_id,x.user_id FROM public.ca_promo_play_through_grants x WHERE x.id IN(
 SELECT c.grant_id FROM public.ca_promo_principal_custody c WHERE c.kind='table_stack' AND c.amount>0 AND (c.entity_id=p_table OR c.entity_id IN(SELECT value::uuid FROM jsonb_each_text(p_places)))
 UNION SELECT c.grant_id FROM public.ca_promo_profit_custody c WHERE c.kind='table_stack' AND c.amount>0 AND (c.entity_id=p_table OR c.entity_id IN(SELECT value::uuid FROM jsonb_each_text(p_places))))) ORDER BY g.granted_at,g.id FOR UPDATE NOWAIT;
 PERFORM 1 FROM public.ca_promo_integrity_cases k WHERE k.id IN(SELECT h.case_id FROM public.ca_promo_integrity_custody h WHERE h.kind='table_stack' AND h.amount>0 AND (h.entity_id=p_table OR h.entity_id IN(SELECT value::uuid FROM jsonb_each_text(p_places)))) ORDER BY k.id FOR UPDATE NOWAIT;
 -- The original accepted owner validates the entire monetary participant set.
 -- Only the player's own tracked investments are needed for their W fraction;
 -- an uncertified legacy opponent never becomes a new hand-wide refusal.
 FOR s IN SELECT value FROM jsonb_array_elements(p_stacks) ORDER BY value->>'user_id' LOOP
  place:=COALESCE((p_places->>(s->>'user_id'))::uuid,p_table);
  PERFORM 1 FROM public.ca_promo_play_through_grants g WHERE g.id IN(
   SELECT c.grant_id FROM public.ca_promo_principal_custody c WHERE c.kind='table_stack' AND c.entity_id=place AND c.amount>0
   UNION SELECT c.grant_id FROM public.ca_promo_profit_custody c WHERE c.user_id=(s->>'user_id')::uuid AND c.kind='table_stack' AND c.entity_id=place AND c.amount>0)
  AND g.user_id=(s->>'user_id')::uuid ORDER BY g.granted_at,g.id FOR UPDATE;
  SELECT count(DISTINCT q.club_id),min(q.club_id::text)::uuid INTO scopes,club FROM(
   SELECT g.club_id FROM public.ca_promo_principal_custody c JOIN public.ca_promo_play_through_grants g ON g.id=c.grant_id
   WHERE g.user_id=(s->>'user_id')::uuid AND g.closed_at IS NULL AND c.kind='table_stack' AND c.entity_id=place AND c.amount>0
   UNION SELECT c.club_id FROM public.ca_promo_profit_custody c JOIN public.ca_promo_profit_gates w ON w.grant_id=c.grant_id
   WHERE c.user_id=(s->>'user_id')::uuid AND c.kind='table_stack' AND c.entity_id=place AND c.amount>0 AND w.unlocked_at IS NULL
   AND NOT EXISTS(SELECT 1 FROM public.ca_promo_profit_overrides o WHERE o.grant_id=c.grant_id))q;
  IF scopes=0 THEN CONTINUE;END IF;
  IF scopes<>1 THEN RAISE EXCEPTION 'original_restricted_funding_account_conflict';END IF;
  principal:=public.fn_ca_promo_locked_at(club,(s->>'user_id')::uuid,'table_stack',place);
  profit:=public.fn_ca_promo_profit_locked_at(club,(s->>'user_id')::uuid,'table_stack',place);
  IF principal+profit=0 THEN CONTINUE;END IF;
  base:=public.fn_ca_promo_position_stack_before((s->>'user_id')::uuid,place,(s->>'stack_before')::numeric);
  review:=public.fn_ca_promo_integrity_locked_at(club,(s->>'user_id')::uuid,'table_stack',place);
  overlap:=public.fn_ca_promo_profit_overlap_at(club,(s->>'user_id')::uuid,'table_stack',place);
  IF principal+profit+review-overlap>base THEN RAISE EXCEPTION 'original_winnings_sources_exceed_accepted_stack';END IF;
  investment:=GREATEST(COALESCE((p_facts->'contributions'->>(s->>'user_id'))::numeric,0),0);
  IF investment=0 AND (s->>'stack')::numeric>base AND base>0 THEN investment:=base;END IF;
  clean:=base-principal-profit-review+overlap;
  profit_only_risk:=LEAST(profit-overlap,GREATEST(investment-clean,0));
  review_risk:=LEAST(review,GREATEST(investment-clean-(profit-overlap),0));
  principal_risk:=LEAST(principal,GREATEST(investment-(base-principal),0));
  WITH p AS MATERIALIZED(
   SELECT c.grant_id,LEAST(c.amount,GREATEST(principal_risk-COALESCE(sum(c.amount) OVER(ORDER BY g.granted_at,g.id ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING),0),0)) risk
   FROM public.ca_promo_principal_custody c JOIN public.ca_promo_play_through_grants g ON g.id=c.grant_id
   JOIN public.fn_ca_promo_play_through_state(club,(s->>'user_id')::uuid) st ON st.grant_id=g.id AND st.state IN('locked','expired_pending')
   WHERE g.club_id=club AND g.user_id=(s->>'user_id')::uuid AND c.kind='table_stack' AND c.entity_id=place AND c.amount>0
  ), overlap_rows AS MATERIALIZED(
   SELECT o.* FROM public.ca_promo_profit_integrity_overlap o JOIN public.ca_promo_profit_gates w ON w.grant_id=o.grant_id AND w.unlocked_at IS NULL
   WHERE o.club_id=club AND o.user_id=(s->>'user_id')::uuid AND o.kind='table_stack' AND o.entity_id=place AND o.amount>0
   AND NOT EXISTS(SELECT 1 FROM public.ca_promo_integrity_releases z WHERE z.case_id=o.case_id)
   AND NOT EXISTS(SELECT 1 FROM public.ca_promo_profit_overrides z WHERE z.grant_id=o.grant_id)
  ), w AS MATERIALIZED(
   SELECT c.grant_id,g.granted_at,c.amount-COALESCE((SELECT sum(o.amount) FROM overlap_rows o WHERE o.grant_id=c.grant_id),0) only_amount
   FROM public.ca_promo_profit_custody c JOIN public.ca_promo_play_through_grants g ON g.id=c.grant_id
   JOIN public.ca_promo_profit_gates gate ON gate.grant_id=c.grant_id AND gate.unlocked_at IS NULL
   WHERE c.club_id=club AND c.user_id=(s->>'user_id')::uuid AND c.kind='table_stack' AND c.entity_id=place AND c.amount>0
   AND NOT EXISTS(SELECT 1 FROM public.ca_promo_profit_overrides z WHERE z.grant_id=c.grant_id)
  ), only_risk AS(
   SELECT w.grant_id,LEAST(w.only_amount,GREATEST(profit_only_risk-COALESCE(sum(w.only_amount) OVER(ORDER BY w.granted_at,w.grant_id ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING),0),0)) risk FROM w
  ), h AS MATERIALIZED(
   SELECT c.case_id,c.amount,COALESCE((SELECT sum(o.amount) FROM overlap_rows o WHERE o.case_id=c.case_id),0) overlap,
   LEAST(c.amount,GREATEST(review_risk-COALESCE(sum(c.amount) OVER(ORDER BY c.case_id ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING),0),0)) risk
   FROM public.ca_promo_integrity_custody c WHERE c.club_id=club AND c.user_id=(s->>'user_id')::uuid AND c.kind='table_stack' AND c.entity_id=place AND c.amount>0
   AND NOT EXISTS(SELECT 1 FROM public.ca_promo_integrity_releases z WHERE z.case_id=c.case_id)
  ), overlap_risk AS(
   SELECT o.grant_id,LEAST(o.amount,GREATEST(LEAST(h.overlap,GREATEST(h.risk-(h.amount-h.overlap),0))-
    COALESCE(sum(o.amount) OVER(PARTITION BY o.case_id ORDER BY g.granted_at,g.id ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING),0),0)) risk
   FROM overlap_rows o JOIN h ON h.case_id=o.case_id JOIN public.ca_promo_play_through_grants g ON g.id=o.grant_id
  ), amounts AS(
   SELECT x.grant_id,sum(x.p) principal,sum(x.w) profit FROM(
    SELECT p.grant_id,p.risk p,0::numeric w FROM p UNION ALL SELECT w.grant_id,0,w.risk FROM only_risk w
    UNION ALL SELECT o.grant_id,0,o.risk FROM overlap_risk o)x GROUP BY x.grant_id
  ) INSERT INTO public.ca_promo_profit_cash_investment
  SELECT p_hand,a.grant_id,club,(s->>'user_id')::uuid,place,phase.id,a.principal,a.profit,a.principal+a.profit,investment
  FROM amounts a JOIN public.ca_promo_profit_gates gate ON gate.grant_id=a.grant_id AND gate.unlocked_at IS NULL
  CROSS JOIN LATERAL(SELECT f.id FROM public.ca_promo_profit_fee_phases f WHERE f.grant_id=a.grant_id ORDER BY f.activated_at DESC,f.id DESC LIMIT 1)phase
  WHERE a.principal+a.profit>0 AND NOT EXISTS(SELECT 1 FROM public.ca_promo_profit_overrides z WHERE z.grant_id=a.grant_id);
  IF (SELECT COALESCE(sum(x.eligible_contribution),0) FROM public.ca_promo_profit_cash_investment x WHERE x.hand_id=p_hand AND x.club_id=club AND x.user_id=(s->>'user_id')::uuid)>investment THEN RAISE EXCEPTION 'original_winnings_investment_not_conserved';END IF;
  IF profit>0 OR EXISTS(SELECT 1 FROM public.ca_promo_profit_cash_investment x WHERE x.hand_id=p_hand AND x.club_id=club AND x.user_id=(s->>'user_id')::uuid) THEN
  INSERT INTO public.ca_promo_profit_cash_positions
  SELECT p_hand,club,(s->>'user_id')::uuid,place,base,(s->>'stack')::numeric,investment,principal,profit,review,overlap,
   (SELECT COALESCE(jsonb_agg(jsonb_build_object('case_id',c.case_id,'amount',c.amount) ORDER BY c.case_id),'[]')
    FROM public.ca_promo_integrity_custody c WHERE c.club_id=club AND c.user_id=(s->>'user_id')::uuid AND c.kind='table_stack' AND c.entity_id=place AND c.amount>0
    AND NOT EXISTS(SELECT 1 FROM public.ca_promo_integrity_releases z WHERE z.case_id=c.case_id)),
   (SELECT COALESCE(jsonb_agg(jsonb_build_object('grant_id',c.grant_id,'amount',c.amount,'phase_id',(SELECT f.id FROM public.ca_promo_profit_fee_phases f WHERE f.grant_id=c.grant_id ORDER BY f.activated_at DESC,f.id DESC LIMIT 1)) ORDER BY g.granted_at,g.id),'[]')
    FROM public.ca_promo_profit_custody c JOIN public.ca_promo_play_through_grants g ON g.id=c.grant_id
    JOIN public.ca_promo_profit_gates w ON w.grant_id=c.grant_id AND w.unlocked_at IS NULL
    WHERE c.club_id=club AND c.user_id=(s->>'user_id')::uuid AND c.kind='table_stack' AND c.entity_id=place AND c.amount>0
    AND NOT EXISTS(SELECT 1 FROM public.ca_promo_profit_overrides z WHERE z.grant_id=c.grant_id)),
   (SELECT COALESCE(jsonb_agg(jsonb_build_object('grant_id',o.grant_id,'case_id',o.case_id,'amount',o.amount) ORDER BY o.case_id,o.grant_id),'[]') FROM public.ca_promo_profit_integrity_overlap o
    JOIN public.ca_promo_profit_gates w ON w.grant_id=o.grant_id AND w.unlocked_at IS NULL WHERE o.club_id=club AND o.user_id=(s->>'user_id')::uuid AND o.kind='table_stack' AND o.entity_id=place AND o.amount>0
    AND NOT EXISTS(SELECT 1 FROM public.ca_promo_integrity_releases z WHERE z.case_id=o.case_id) AND NOT EXISTS(SELECT 1 FROM public.ca_promo_profit_overrides z WHERE z.grant_id=o.grant_id));
  END IF;
 END LOOP;
 UPDATE public.ca_promo_cash_hand_clocks SET profit_capture_version=1 WHERE hand_id=p_hand AND profit_capture_version IS NULL;
 IF NOT FOUND THEN RAISE EXCEPTION 'original_accepted_winnings_clock_missing';END IF;
END $function$
;

CREATE OR REPLACE FUNCTION public.fn_ca_promo_profit_locked_at(p_club uuid, p_user uuid, p_kind text, p_entity uuid)
 RETURNS numeric
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
 SELECT COALESCE(sum(c.amount),0) FROM public.ca_promo_profit_custody c
 JOIN public.ca_promo_profit_gates g ON g.grant_id=c.grant_id AND g.unlocked_at IS NULL
 WHERE c.club_id=p_club AND c.user_id=p_user AND c.kind=p_kind AND c.entity_id=p_entity
 AND NOT EXISTS(SELECT 1 FROM public.ca_promo_profit_overrides o WHERE o.grant_id=c.grant_id);
$function$
;

CREATE OR REPLACE FUNCTION public.fn_ca_promo_profit_overlap_at(p_club uuid, p_user uuid, p_kind text, p_entity uuid)
 RETURNS numeric
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
 SELECT COALESCE(sum(o.amount),0) FROM public.ca_promo_profit_integrity_overlap o
 JOIN public.ca_promo_profit_gates g ON g.grant_id=o.grant_id AND g.unlocked_at IS NULL
 WHERE o.club_id=p_club AND o.user_id=p_user AND o.kind=p_kind AND o.entity_id=p_entity
 AND NOT EXISTS(SELECT 1 FROM public.ca_promo_integrity_releases r WHERE r.case_id=o.case_id)
 AND NOT EXISTS(SELECT 1 FROM public.ca_promo_profit_overrides z WHERE z.grant_id=o.grant_id);
$function$
;
