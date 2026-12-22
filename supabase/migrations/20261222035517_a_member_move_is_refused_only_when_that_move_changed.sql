-- 20261222035517_a_member_move_is_refused_only_when_that_move_changed
--
-- Four Cashier and agent functions answered wrongly. Each line that did is
-- replaced; nothing else in the bodies changes (sources: 20261021180032,
-- 20261102201013, 20260920060705, 20260923131325, each compared with the live
-- body by md5 on 2026-12-22 before this was written).
--
-- 1. fn_preview_club_assignment hashed EVERY member of the club into the review
--    token. Any unrelated join, role or status change between preview and Save
--    refused the move with "This Player Changed". Seen live 2026-12-22 02:54:57
--    UTC (Post-Deploy E2E 50956976825, assignment_review_changed_preview_again).
--    The token now covers the selected members, their downline, and the
--    destination with its upline: everything the move reads. The apply still
--    repeats every authority, activity, rank and cycle rule under its lock.
-- 2. fn_my_wallet_ledger returned null agent and promo balances to anyone with
--    no agents row, so the Player Wallet printed "Unavailable" for an empty
--    wallet. 75 active clubs have such an owner (measured 2026-12-22).
-- 3. The dispute duplicate check ignored the club, so an open dispute in one
--    club refused an unrelated one in another.
-- 4. The 92-day statement limit was measured in elapsed hours, so a 92-day
--    range holding the November clock change (one extra hour) was refused.
--
-- Function bodies only: no table, index or row changes, access restated as it
-- already stands. No money moves.
--
-- @replaces-md5: public.fn_preview_club_assignment(uuid,uuid[],uuid,uuid)=5769e47289c145734163f8cef1432529
-- @replaces-md5: public.fn_my_wallet_ledger(uuid,integer,integer)=c9dc6280dd607a4e0d14878bdc8a3dc7
-- @replaces-md5: public.fn_dispute_submit_receipt_core_20261006(text,text,uuid,numeric,text)=338d12d063e0ee667b4b6901a61197fa
-- @replaces-md5: public.fn_cashier_statement_filters(timestamp with time zone,timestamp with time zone,jsonb)=e6117573c33ba2cfbaf8060f083b906d
-- @live-proof: md5(pg_get_functiondef('public.fn_preview_club_assignment(uuid,uuid[],uuid,uuid)'::regprocedure)) = '79c7853ebac8a65274905d6bf1d26613' AND md5(pg_get_functiondef('public.fn_my_wallet_ledger(uuid,integer,integer)'::regprocedure)) = 'c930df8963019bf6b9f015d3f96901a9' AND md5(pg_get_functiondef('public.fn_dispute_submit_receipt_core_20261006(text,text,uuid,numeric,text)'::regprocedure)) = '3ff875e1e9d1f256b09a97e221cea540' AND md5(pg_get_functiondef('public.fn_cashier_statement_filters(timestamp with time zone,timestamp with time zone,jsonb)'::regprocedure)) = '8cdc8d080e2ea5219c92501bd310dfb4'
BEGIN;
SET LOCAL lock_timeout = '3s';

CREATE OR REPLACE FUNCTION public.fn_preview_club_assignment(p_club_id uuid,p_member_user_ids uuid[],p_agent_user_id uuid,p_expected_agent_user_id uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE ids uuid[]; snapshot jsonb; fingerprint text; affected integer; destination jsonb;
BEGIN
 IF auth.uid() IS NULL OR NOT COALESCE(public.fn_can_manage_club_assignments(p_club_id),false) THEN
  RAISE EXCEPTION 'not_authorised' USING ERRCODE='42501'; END IF;
 ids:=ARRAY(SELECT DISTINCT x FROM unnest(p_member_user_ids) x WHERE x IS NOT NULL ORDER BY x);
 IF cardinality(ids)<1 OR cardinality(ids)>10000 OR p_agent_user_id IS NULL THEN
  RAISE EXCEPTION 'invalid_assignment_selection' USING ERRCODE='22023'; END IF;
 IF p_agent_user_id=ANY(ids) THEN RAISE EXCEPTION 'agent_cannot_report_to_itself' USING ERRCODE='22023'; END IF;
 SELECT jsonb_build_object('user_id',m.user_id,'name',COALESCE(NULLIF(btrim(p.alias),''),NULLIF(btrim(p.username),''),'Player'),'role',m.role)
 INTO destination FROM public.club_members m JOIN public.agents a ON a.club_id=m.club_id AND a.user_id=m.user_id
 LEFT JOIN public.profiles p ON p.id=m.user_id
 WHERE m.club_id=p_club_id AND m.user_id=p_agent_user_id AND a.status='active' AND m.role IN ('super_agent','agent','sub_agent')
 AND public.fn_cashier_member_is_active(m.club_id,m.user_id);
 IF destination IS NULL THEN RAISE EXCEPTION 'agent_not_active_in_club' USING ERRCODE='22023'; END IF;
 IF (SELECT count(*) FROM public.club_members m WHERE m.club_id=p_club_id AND m.user_id=ANY(ids)
  AND public.fn_cashier_member_is_active(m.club_id,m.user_id) AND m.role IN ('member','player','super_agent','agent','sub_agent'))<>cardinality(ids) THEN
  RAISE EXCEPTION 'member_not_active_in_club' USING ERRCODE='22023'; END IF;
 IF p_expected_agent_user_id IS NOT NULL AND EXISTS(SELECT 1 FROM public.club_members m WHERE m.club_id=p_club_id AND m.user_id=ANY(ids)
  AND m.agent_id IS DISTINCT FROM p_expected_agent_user_id) THEN RAISE EXCEPTION 'assignment_changed_reload_members' USING ERRCODE='22023'; END IF;
 IF EXISTS(SELECT 1 FROM unnest(ids) x WHERE public.fn_club_is_in_downline(p_club_id,x,p_agent_user_id)) THEN
  RAISE EXCEPTION 'would_create_cycle' USING ERRCODE='22023'; END IF;
 IF EXISTS(SELECT 1 FROM public.club_members m WHERE m.club_id=p_club_id AND m.user_id=ANY(ids)
  AND m.role IN ('super_agent','agent','sub_agent') AND public.fn_club_role_rank(m.role)>=public.fn_club_role_rank(destination->>'role')) THEN
  RAISE EXCEPTION 'upline_role_must_rank_above_downline' USING ERRCODE='22023'; END IF;
 SELECT jsonb_agg(jsonb_build_object('user_id',m.user_id,'name',COALESCE(NULLIF(btrim(p.alias),''),NULLIF(btrim(p.username),''),'Player'),
  'role',m.role,'source_user_id',m.agent_id,'source_name',COALESCE(NULLIF(btrim(source.alias),''),NULLIF(btrim(source.username),''),'Unassigned')) ORDER BY m.user_id)
 INTO snapshot FROM public.club_members m LEFT JOIN public.profiles p ON p.id=m.user_id LEFT JOIN public.profiles source ON source.id=m.agent_id
 WHERE m.club_id=p_club_id AND m.user_id=ANY(ids);
 WITH RECURSIVE descendants(user_id,path,depth) AS (
  SELECT x,ARRAY[x],0 FROM unnest(ids) x
  UNION ALL
  SELECT m.user_id,d.path||m.user_id,d.depth+1 FROM descendants d JOIN public.club_members m ON m.club_id=p_club_id AND m.agent_id=d.user_id
  WHERE d.depth<20 AND NOT m.user_id=ANY(d.path) AND public.fn_cashier_member_is_active(m.club_id,m.user_id)
 ) SELECT count(DISTINCT user_id) INTO affected FROM descendants;
 -- The token covers what this review showed: the selected members, everyone
 -- beneath them, and the destination with everyone above it. A member outside
 -- that move cannot change its outcome, so cannot refuse it. Chip changes never
 -- participate, and the apply repeats every rule above under its lock.
 WITH RECURSIVE below(user_id,path) AS (
  SELECT x,ARRAY[x] FROM unnest(ids) x
  UNION ALL
  SELECT m.user_id,b.path||m.user_id FROM below b JOIN public.club_members m ON m.club_id=p_club_id AND m.agent_id=b.user_id
  WHERE cardinality(b.path)<=20 AND NOT m.user_id=ANY(b.path)
 ), above(user_id,path) AS (
  SELECT p_agent_user_id,ARRAY[p_agent_user_id]
  UNION ALL
  SELECT m.agent_id,a.path||m.agent_id FROM above a JOIN public.club_members m ON m.club_id=p_club_id AND m.user_id=a.user_id
  WHERE m.agent_id IS NOT NULL AND cardinality(a.path)<=20 AND NOT m.agent_id=ANY(a.path)
 ), involved AS (SELECT user_id FROM below UNION SELECT user_id FROM above)
 SELECT md5(jsonb_build_object('club',p_club_id,'ids',ids,'target',p_agent_user_id,'source',p_expected_agent_user_id,
  'hierarchy',jsonb_agg(jsonb_build_array(m.user_id,m.agent_id,m.role,m.status,a.status,COALESCE(profile_state.status='deleted',false)) ORDER BY m.user_id))::text)
 INTO fingerprint FROM involved i JOIN public.club_members m ON m.club_id=p_club_id AND m.user_id=i.user_id LEFT JOIN public.agents a ON a.club_id=m.club_id AND a.user_id=m.user_id LEFT JOIN public.profiles profile_state ON profile_state.id=m.user_id;
 RETURN jsonb_build_object('club_id',p_club_id,'review_token',fingerprint,'destination',destination,'members',snapshot,'selected_count',cardinality(ids),'affected_count',affected);
END $$;

CREATE OR REPLACE FUNCTION public.fn_my_wallet_ledger(p_club_id uuid, p_limit integer DEFAULT 40, p_offset integer DEFAULT 0)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  v_actor   uuid := auth.uid();
  v_limit   int := least(greatest(coalesce(p_limit, 40), 1), 200);
  v_offset  int := greatest(coalesce(p_offset, 0), 0);
  v_role    text;
  v_chips   numeric := 0;
  v_agent_wallet numeric := 0;
  v_promo_wallet numeric := 0;
  v_total   bigint;
  v_in      numeric;
  v_out     numeric;
  v_rows    jsonb;
begin
  if v_actor is null then
    return jsonb_build_object('authorized', false, 'error', 'Not Authenticated');
  end if;

  select cm.role, coalesce(cm.chip_balance, 0) into v_role, v_chips
    from club_members cm
   where cm.club_id = p_club_id
     and cm.user_id = v_actor
     and coalesce(cm.status, 'active') in ('active', 'approved')
   limit 1;
  if v_role is null then
    if exists (select 1 from clubs c where c.id = p_club_id and c.owner_id = v_actor) then
      v_role := 'owner';
    else
      return jsonb_build_object('authorized', false,
        'error', 'You Are Not An Active Member Of This Club');
    end if;
  end if;

  select coalesce(a.agent_wallet_balance, 0), coalesce(a.promo_wallet_balance, 0)
    into v_agent_wallet, v_promo_wallet
    from agents a
   where a.club_id = p_club_id and a.user_id = v_actor;

  -- SELECT INTO that finds no row sets its targets to NULL, defaults included.
  -- No agents row (or no membership row, for an owner) is an empty wallet.
  v_chips        := coalesce(v_chips, 0);
  v_agent_wallet := coalesce(v_agent_wallet, 0);
  v_promo_wallet := coalesce(v_promo_wallet, 0);

  -- Every line: chip_transactions, plus the agent-wallet movements that are
  -- written to chip_ledger alone (weekly commission, rakeback paid from the
  -- agent wallet, club treasury transfers). No movement is in both.
  with lines as (
    select t.id, t.created_at, coalesce(t.amount, 0) as amount, t.transaction_type, t.notes,
           coalesce(t.metadata, '{}'::jsonb) as metadata, coalesce(t.is_reversed, false) as is_reversed,
           case when t.to_user_id = v_actor then 'in' else 'out' end as direction,
           t.from_user_id as from_user, t.to_user_id as to_user,
           t.to_user_id = v_actor as is_in, t.from_user_id = v_actor as is_out
      from chip_transactions t
     where t.club_id = p_club_id
       and (t.from_user_id = v_actor or t.to_user_id = v_actor)
    union all
    select l.id, l.created_at, coalesce(l.amount, 0),
           case l.category when 'commission' then 'agent_commission'
                           when 'rakeback' then 'agent_wallet_rakeback'
                           else 'agent_treasury_transfer' end,
           l.description,
           jsonb_build_object('source', 'chip_ledger', 'category', l.category,
                              'from_wallet', l.from_type, 'to_wallet', l.to_type),
           false,
           case when l.to_type = 'agent_wallet' and l.to_entity_id = v_actor then 'in' else 'out' end,
           case when l.from_type in ('agent_wallet', 'player_wallet') then l.from_entity_id end,
           case when l.to_type in ('agent_wallet', 'player_wallet') then l.to_entity_id end,
           l.to_type = 'agent_wallet' and l.to_entity_id = v_actor,
           l.from_type = 'agent_wallet' and l.from_entity_id = v_actor
      from chip_ledger l
     where l.club_id = p_club_id
       and l.status = 'posted'
       and l.category in ('commission', 'rakeback', 'treasury_transfer')
       and ((l.to_type = 'agent_wallet' and l.to_entity_id = v_actor)
         or (l.from_type = 'agent_wallet' and l.from_entity_id = v_actor))
  )
  select count(*),
         coalesce(sum(amount) filter (where is_in), 0),
         coalesce(sum(amount) filter (where is_out), 0),
         coalesce((
           select jsonb_agg(r order by r->>'created_at' desc)
             from (
               select jsonb_build_object(
                        'id', x.id,
                        'created_at', x.created_at,
                        'amount', round(x.amount, 2),
                        'transaction_type', x.transaction_type,
                        'notes', x.notes,
                        'metadata', x.metadata,
                        'is_reversed', x.is_reversed,
                        'direction', x.direction,
                        'from_name', case when x.from_user is not null then
                                       public.fn_arena_name(pf.alias, pf.username, pf.display_name,
                                                            pf.first_name, pf.last_name, pf.full_name) end,
                        'to_name', case when x.to_user is not null then
                                     public.fn_arena_name(pt.alias, pt.username, pt.display_name,
                                                          pt.first_name, pt.last_name, pt.full_name) end
                      ) as r
                 from (select * from lines order by created_at desc limit v_limit offset v_offset) x
                 left join profiles pf on pf.id = x.from_user
                 left join profiles pt on pt.id = x.to_user
             ) s
         ), '[]'::jsonb)
    into v_total, v_in, v_out, v_rows
    from lines;

  return jsonb_build_object(
    'authorized', true,
    'role', v_role,
    'total', v_total,
    'limit', v_limit,
    'offset', v_offset,
    'balances', jsonb_build_object(
      'player_wallet', round(v_chips, 2),
      'agent_wallet', round(v_agent_wallet, 2),
      'promo_wallet', round(v_promo_wallet, 2)),
    'totals', jsonb_build_object(
      'received', round(v_in, 2),
      'sent', round(v_out, 2),
      'net', round(v_in - v_out, 2)),
    'rows', v_rows);
end
$function$;

CREATE OR REPLACE FUNCTION public.fn_dispute_submit_receipt_core_20261006(
  p_target_type text,
  p_target_id   text,
  p_club_id     uuid,
  p_amount      numeric,
  p_reason      text
) RETURNS jsonb
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path TO 'public'
AS $function$
DECLARE
  v_caller   uuid := auth.uid();
  v_reason   text := nullif(btrim(coalesce(p_reason, '')), '');
  v_amount   numeric := coalesce(p_amount, 0);
  v_existing uuid;
  v_id       uuid;
BEGIN
  IF v_caller IS NULL THEN
    RAISE EXCEPTION 'a dispute must be filed by a signed-in account'
      USING ERRCODE = '42501';
  END IF;

  IF p_target_type IS NULL
     OR p_target_type NOT IN ('agent_settlement', 'cashout_request',
                              'credit_invoice', 'commission_payout') THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'invalid_target_type');
  END IF;

  IF nullif(btrim(coalesce(p_target_id, '')), '') IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'target_required');
  END IF;

  IF v_reason IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'reason_required');
  END IF;

  -- An amount is what is in dispute, and fn_resolve_dispute caps any
  -- adjustment at it. A negative one would cap nothing.
  IF v_amount < 0 THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'invalid_amount');
  END IF;

  IF p_club_id IS NULL
     OR NOT EXISTS (SELECT 1 FROM public.clubs c WHERE c.id = p_club_id) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'club_not_found');
  END IF;

  -- Standing: a member of the club, an admin of it, or platform staff. A
  -- stranger cannot open a dispute against a club they have no relationship
  -- with, which is the only authorisation question this entry point can
  -- answer on its own. Whether the disputed target belongs to the caller is
  -- the reviewer's job, and fn_resolve_dispute already holds the money.
  IF NOT (public.fn_is_club_member_uid(p_club_id)
          OR public.fn_is_club_admin_uid(p_club_id)
          OR public.fn_is_platform_admin()) THEN
    RAISE EXCEPTION 'not a member of this club'
      USING ERRCODE = '42501';
  END IF;

  -- One live dispute per caller per target. A second press of the button is a
  -- duplicate, not a new grievance, and an admin queue full of the same row
  -- five times is how a real one gets missed.
  SELECT d.id INTO v_existing
    FROM public.disputes d
   WHERE d.submitted_by = v_caller
     AND d.target_type  = p_target_type
     AND d.target_id    = p_target_id
     AND d.club_id      = p_club_id
     AND d.status IN ('open', 'under_review')
   LIMIT 1;

  IF v_existing IS NOT NULL THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'already_open',
                              'dispute_id', v_existing);
  END IF;

  INSERT INTO public.disputes (
    submitted_by, submitter_name, target_type, target_id,
    club_id, amount, reason, status
  ) VALUES (
    v_caller,
    coalesce(public.fn_player_display_name(v_caller), 'Unknown'),
    p_target_type, p_target_id,
    p_club_id, v_amount, v_reason, 'open'
  )
  RETURNING id INTO v_id;

  RETURN jsonb_build_object('ok', true, 'dispute_id', v_id, 'status', 'open');
END;
$function$;

CREATE OR REPLACE FUNCTION public.fn_cashier_statement_filters(p_from timestamp with time zone, p_to timestamp with time zone, p_filters jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 IMMUTABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_filters jsonb := coalesce(p_filters, '{}'::jsonb);
  v_key text;
  v_wallet text;
  v_direction text;
  v_state text;
  v_operation text;
  v_counterparty text;
  v_reference text;
BEGIN
  IF p_from IS NULL OR p_to IS NULL OR NOT isfinite(p_from) OR NOT isfinite(p_to) THEN
    RAISE EXCEPTION 'statement range needs a finite from and to' USING ERRCODE = '22023';
  END IF;
  IF p_from >= p_to THEN
    RAISE EXCEPTION 'statement range must start before it ends' USING ERRCODE = '22023';
  END IF;
  -- Counted in accounting days (Pacific), so the hour a November clock change
  -- adds does not turn 92 days into a refusal.
  IF (p_to AT TIME ZONE 'America/Los_Angeles') - (p_from AT TIME ZONE 'America/Los_Angeles')
     > interval '92 days' THEN
    RAISE EXCEPTION 'statement range is limited to 92 days' USING ERRCODE = '22023';
  END IF;
  IF jsonb_typeof(v_filters) <> 'object' THEN
    RAISE EXCEPTION 'statement filters must be an object' USING ERRCODE = '22023';
  END IF;

  FOR v_key IN SELECT jsonb_object_keys(v_filters) LOOP
    IF v_key NOT IN ('wallet', 'direction', 'operation', 'counterparty', 'state', 'reference') THEN
      RAISE EXCEPTION 'unknown statement filter: %', left(v_key, 32) USING ERRCODE = '22023';
    END IF;
    IF jsonb_typeof(v_filters -> v_key) NOT IN ('string', 'null') THEN
      RAISE EXCEPTION 'statement filter % must be text', v_key USING ERRCODE = '22023';
    END IF;
  END LOOP;

  v_wallet := lower(nullif(btrim(v_filters ->> 'wallet'), ''));
  v_direction := lower(nullif(btrim(v_filters ->> 'direction'), ''));
  v_state := lower(nullif(btrim(v_filters ->> 'state'), ''));
  v_operation := nullif(btrim(v_filters ->> 'operation'), '');
  v_counterparty := nullif(btrim(v_filters ->> 'counterparty'), '');
  v_reference := nullif(btrim(v_filters ->> 'reference'), '');

  IF coalesce(v_wallet, 'any') NOT IN ('any', 'player', 'agent', 'promo', 'bank', 'union', 'table', 'ticket', 'cashout', 'other') THEN
    RAISE EXCEPTION 'unknown wallet filter' USING ERRCODE = '22023';
  END IF;
  IF coalesce(v_direction, 'any') NOT IN ('any', 'in', 'out', 'managed') THEN
    RAISE EXCEPTION 'unknown direction filter' USING ERRCODE = '22023';
  END IF;
  IF coalesce(v_state, 'any') NOT IN ('any', 'reversible', 'reversed', 'clawed_back', 'pending', 'posted') THEN
    RAISE EXCEPTION 'unknown state filter' USING ERRCODE = '22023';
  END IF;
  IF v_operation IS NOT NULL AND (length(v_operation) > 64 OR v_operation ~ '[[:cntrl:]]') THEN
    RAISE EXCEPTION 'operation filter must be at most 64 printable characters' USING ERRCODE = '22023';
  END IF;
  IF v_counterparty IS NOT NULL THEN
    IF v_counterparty ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
      v_counterparty := lower(v_counterparty);
    ELSIF length(v_counterparty) < 2 OR length(v_counterparty) > 64 OR v_counterparty ~ '[[:cntrl:]]' THEN
      RAISE EXCEPTION 'counterparty filter must be an id or 2 to 64 printable characters' USING ERRCODE = '22023';
    END IF;
  END IF;
  IF v_reference IS NOT NULL THEN
    IF length(v_reference) > 128 OR v_reference ~ '[[:cntrl:]]' THEN
      RAISE EXCEPTION 'reference filter must be at most 128 printable characters' USING ERRCODE = '22023';
    END IF;
    IF v_reference ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
      v_reference := lower(v_reference);
    END IF;
  END IF;

  RETURN jsonb_build_object(
    'wallet', coalesce(v_wallet, 'any'),
    'direction', coalesce(v_direction, 'any'),
    'state', coalesce(v_state, 'any'),
    'operation', v_operation,
    'counterparty', v_counterparty,
    'reference', v_reference
  );
END;
$function$;

-- Exactly the access each has live today (read 2026-12-22), restated so a fresh
-- install cannot open one. The dispute core is reached only through
-- fn_dispute_submit, the statement filter only through its readers.
REVOKE ALL ON FUNCTION public.fn_preview_club_assignment(uuid, uuid[], uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_preview_club_assignment(uuid, uuid[], uuid, uuid) TO authenticated, service_role;
REVOKE ALL ON FUNCTION public.fn_my_wallet_ledger(uuid, integer, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_my_wallet_ledger(uuid, integer, integer) TO authenticated, service_role;
REVOKE ALL ON FUNCTION public.fn_dispute_submit_receipt_core_20261006(text, text, uuid, numeric, text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.fn_cashier_statement_filters(timestamptz, timestamptz, jsonb) FROM PUBLIC, anon, authenticated, service_role;

-- Each corrected definer runs once here, and everything it did is undone. With a
-- real club the probe reaches the corrected lines; on an empty copy it proves
-- the refusal. Nothing a probe reads or writes outlives its block.

-- @probe-for: public.fn_preview_club_assignment
DO $probe$
DECLARE v record; v_out jsonb;
BEGIN
  SELECT c.id AS club_id, c.owner_id, a.user_id AS agent_id, m.user_id AS member_id INTO v
    FROM public.agents a
    JOIN public.clubs c ON c.id = a.club_id AND c.owner_id IS NOT NULL
    JOIN public.club_members am ON am.club_id = a.club_id AND am.user_id = a.user_id
     AND am.role IN ('super_agent', 'agent', 'sub_agent')
    JOIN public.club_members m ON m.club_id = a.club_id AND m.role IN ('member', 'player')
     AND m.user_id <> a.user_id
   WHERE a.status = 'active'
     AND public.fn_cashier_member_is_active(am.club_id, am.user_id)
     AND public.fn_cashier_member_is_active(m.club_id, m.user_id)
   LIMIT 1;
  IF FOUND THEN
    PERFORM set_config('request.jwt.claim.sub', v.owner_id::text, true);
    PERFORM set_config('request.jwt.claims',
      jsonb_build_object('sub', v.owner_id, 'role', 'authenticated')::text, true);
    v_out := public.fn_preview_club_assignment(v.club_id, ARRAY[v.member_id], v.agent_id);
    IF nullif(v_out->>'review_token', '') IS NULL OR (v_out->>'selected_count')::int <> 1 THEN
      RAISE EXCEPTION 'the assignment preview returned no review';
    END IF;
  ELSE
    BEGIN
      PERFORM public.fn_preview_club_assignment(gen_random_uuid(), ARRAY[gen_random_uuid()], gen_random_uuid());
      RAISE EXCEPTION 'a signed-out assignment preview succeeded';
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_my_wallet_ledger
DO $probe$
DECLARE v record; v_out jsonb;
BEGIN
  -- An owner with no agents row: the case that answered null.
  SELECT c.id AS club_id, c.owner_id INTO v
    FROM public.clubs c
   WHERE c.owner_id IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM public.agents a WHERE a.club_id = c.id AND a.user_id = c.owner_id)
   LIMIT 1;
  IF FOUND THEN
    PERFORM set_config('request.jwt.claim.sub', v.owner_id::text, true);
    PERFORM set_config('request.jwt.claims',
      jsonb_build_object('sub', v.owner_id, 'role', 'authenticated')::text, true);
    v_out := public.fn_my_wallet_ledger(v.club_id, 5, 0);
    IF (v_out->>'authorized')::boolean IS NOT TRUE
       OR jsonb_path_exists(v_out->'balances', '$.* ? (@ == null)') THEN
      RAISE EXCEPTION 'an owner with no agent wallet read a balance as unknown';
    END IF;
  ELSE
    v_out := public.fn_my_wallet_ledger(gen_random_uuid(), 5, 0);
    IF (v_out->>'authorized')::boolean IS NOT FALSE THEN
      RAISE EXCEPTION 'a signed-out wallet statement succeeded';
    END IF;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_dispute_submit_receipt_core_20261006
DO $probe$
DECLARE v record; v_first jsonb; v_again jsonb;
BEGIN
  SELECT c.id AS club_id, c.owner_id INTO v
    FROM public.clubs c
    JOIN public.club_members m ON m.club_id = c.id AND m.user_id = c.owner_id AND m.status = 'active'
   LIMIT 1;
  PERFORM set_config('request.jwt.claim.sub', COALESCE(v.owner_id, gen_random_uuid())::text, true);
  PERFORM set_config('request.jwt.claims',
    jsonb_build_object('sub', current_setting('request.jwt.claim.sub'), 'role', 'authenticated')::text, true);
  IF v.club_id IS NOT NULL THEN
    v_first := public.fn_dispute_submit_receipt_core_20261006(
      'agent_settlement', 'probe-20261222035517', v.club_id, 0, 'migration probe, undone');
    v_again := public.fn_dispute_submit_receipt_core_20261006(
      'agent_settlement', 'probe-20261222035517', v.club_id, 0, 'migration probe, undone');
    IF (v_first->>'ok')::boolean IS NOT TRUE OR v_again->>'reason' IS DISTINCT FROM 'already_open' THEN
      RAISE EXCEPTION 'the dispute duplicate check did not hold: % then %', v_first, v_again;
    END IF;
  ELSE
    v_first := public.fn_dispute_submit_receipt_core_20261006(
      'agent_settlement', 'probe-20261222035517', gen_random_uuid(), 0, 'migration probe, undone');
    IF v_first->>'reason' IS DISTINCT FROM 'club_not_found' THEN
      RAISE EXCEPTION 'a dispute against no club was not refused: %', v_first;
    END IF;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
