-- Recorded Training tables at V4 admission. V3 and legacy V1 proofs are unchanged.
-- Validate the actual seats, payments and frozen utility before the V3 field
-- projection. The original complete V4 node remains the only checksum input.
-- No registration, solve, question approval or active player state changes.
-- @live-proof: md5(pg_get_functiondef('public.fn_gto_v31_source_node_v4_valid(jsonb)'::regprocedure))='5964861919e87ef4fddfe5e67501d166' AND md5(pg_get_functiondef('public.fn_gto_v31_recorded_table_valid(jsonb)'::regprocedure))='50e31c429abfc58554cb0fcf408912ba'
BEGIN;
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '10s';

CREATE FUNCTION public.fn_gto_v31_recorded_table_valid(p_node jsonb)
RETURNS boolean LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog AS $fn$
DECLARE
  proof jsonb:=p_node->'line_proof';
  state jsonb:=p_node->'complete_public_state';
  ctx jsonb:=p_node->'node_context';
  tab jsonb:=proof->'table_start';
  line jsonb:=proof->'preflop_line';
  frozen jsonb:=proof->'icm_source_snapshot';
  model jsonb:=state#>'{utility,icm_model}';
  family text:=ctx->>'game_family';
  objective text:=ctx->>'objective';
  utility text:=ctx->>'utility_context';
  n integer;
  bb numeric;
  ante numeric;
  opened numeric;
  max_safe CONSTANT numeric:=9007199254740991;
  opener text:=line->>'opener'; caller text:=line->>'caller';
  oop text:=state#>>'{positions,0}'; ip text:=state#>>'{positions,1}';
  preflop text[]; postflop text[];
  seat jsonb; pos text; paid numeric; starting numeric; remaining numeric;
  pot numeric:=0; total numeric:=0; cap numeric:=max_safe;
  seen text[]:='{}'; starts numeric[]:='{}'; indexes integer[]:='{}';
  raw bytea; decoded text; snap jsonb; stacks jsonb; payouts jsonb;
  field_size integer; idx integer; amount jsonb; previous numeric;
  field_chips numeric:=0; pool numeric:=0; normalization numeric; rate numeric;
BEGIN
  n:=(ctx->>'table_size')::integer;
  bb:=(proof->>'chips_per_bb')::numeric;
  ante:=CASE WHEN family='cash' THEN 0 ELSE bb END;
  opened:=(line->>'open_chips')::numeric;
  IF (p_node->>'schema'='smarter-poker.pio-policy.v4'
      AND proof->>'schema'='smarter-poker.pio-line-proof.v2'
      AND (SELECT count(*) FROM jsonb_object_keys(proof))=10
      AND proof ?& ARRAY['table_start','preflop_line','icm_source_snapshot']
      AND ctx->>'pot_type'='srp' AND n BETWEEN 2 AND 7
      AND public.fn_gto_v31_json_safe_integer(proof->'chips_per_bb',2,max_safe) AND mod(bb,2)=0
      AND public.fn_gto_v31_json_safe_integer(proof->'preflop_aggressor_solver_player',0,1)
      AND (SELECT count(*) FROM jsonb_object_keys(tab))=4
      AND tab->>'schema'='smarter-poker.pio-table-start.v1'
      AND tab->'chips_per_bb'=to_jsonb(bb) AND tab->'big_blind_ante_chips'=to_jsonb(ante)
      AND jsonb_array_length(tab->'seats')=n
      AND (SELECT count(*) FROM jsonb_object_keys(line))=5
      AND line->>'pot_type'='srp' AND line->'ante_chips'=to_jsonb(ante)
      AND public.fn_gto_v31_json_safe_integer(line->'open_chips',2*bb,max_safe)
      AND opener<>caller AND opener IN (oop,ip) AND caller IN (oop,ip)
      AND state->'positions'->((proof->>'preflop_aggressor_solver_player')::integer)=line->'opener'
      AND ((family='cash' AND objective='cash_ev' AND utility='cash_ev')
        OR (family IN ('spin','tourney_ev') AND objective='chip_ev' AND utility='chip_ev')
        OR (family='spin' AND objective='icm' AND utility='spin_ladder')
        OR (family='tourney_icm' AND objective='icm' AND utility IN ('bubble','final_table','in_money','ladder')))
     ) IS NOT TRUE THEN RETURN false; END IF;

  preflop:=CASE n WHEN 6 THEN ARRAY['UTG','HJ','CO','BTN','SB','BB']
    ELSE (ARRAY['UTG','MP','HJ','CO','BTN','SB','BB'])[8-n:7] END;
  postflop:=CASE WHEN n=2 THEN ARRAY['BB','SB'] ELSE ARRAY['SB','BB','UTG','MP','HJ','CO','BTN'] END;
  IF (array_position(preflop,opener)<array_position(preflop,caller)
      AND array_position(postflop,oop)<array_position(postflop,ip)) IS NOT TRUE THEN RETURN false; END IF;

  IF objective='icm' THEN
    IF (jsonb_typeof(frozen->'base64')='string' AND length(frozen->>'base64') BETWEEN 1 AND 87384
        AND (SELECT count(*) FROM jsonb_object_keys(frozen))=2
        AND frozen->'checksum'=model->'source_snapshot_checksum') IS NOT TRUE THEN RETURN false; END IF;
    raw:=decode(frozen->>'base64','base64');
    IF length(raw)>65536 OR replace(encode(raw,'base64'),E'\n','')<>frozen->>'base64'
       OR encode(sha256(raw),'hex')<>frozen->>'checksum' THEN RETURN false; END IF;
    decoded:=convert_from(raw,'UTF8');
    IF decoded IS NOT JSON OBJECT WITH UNIQUE KEYS THEN RETURN false; END IF;
    snap:=decoded::jsonb;
    stacks:=snap->'field_stacks_chips'; payouts:=snap->'payouts'; field_size:=jsonb_array_length(stacks);
    IF ((SELECT count(*) FROM jsonb_object_keys(snap))=7
        AND snap->>'contract'='smarter-poker.horse-solver-v31-icm-snapshot.v1'
        AND snap->>'utility_unit'='payout' AND snap->'root_pot_chips'=proof->'root_pot_chips'
        AND field_size BETWEEN n AND 10 AND jsonb_array_length(payouts) BETWEEN 1 AND field_size
        AND public.fn_gto_v31_json_safe_integer(snap->'oop_index',0,field_size-1)
        AND public.fn_gto_v31_json_safe_integer(snap->'ip_index',0,field_size-1)
        AND snap->'oop_index'<>snap->'ip_index') IS NOT TRUE THEN RETURN false; END IF;
    FOR amount IN SELECT value FROM jsonb_array_elements(stacks) LOOP
      IF NOT public.fn_gto_v31_json_safe_integer(amount,1,max_safe) THEN RETURN false; END IF;
      field_chips:=field_chips+amount::numeric;
    END LOOP;
    FOR amount IN SELECT value FROM jsonb_array_elements(payouts) LOOP
      IF jsonb_typeof(amount)<>'number' OR amount::numeric<0 OR amount::numeric>previous THEN RETURN false; END IF;
      previous:=amount::numeric; pool:=pool+previous;
    END LOOP;
    IF pool<=0 OR pool::double precision<=0 THEN RETURN false; END IF;
  ELSIF frozen IS DISTINCT FROM 'null'::jsonb OR model IS DISTINCT FROM 'null'::jsonb THEN
    RETURN false;
  END IF;

  FOR seat IN SELECT value FROM jsonb_array_elements(tab->'seats') LOOP
    pos:=seat->>'position';
    IF (pos=ANY(preflop) AND NOT pos=ANY(seen)
        AND public.fn_gto_v31_json_safe_integer(seat->'starting_chips',1,max_safe)
        AND (SELECT count(*) FROM jsonb_object_keys(seat))=CASE WHEN objective='icm' THEN 3 ELSE 2 END
       ) IS NOT TRUE THEN RETURN false; END IF;
    starting:=(seat->>'starting_chips')::numeric;
    IF starting=ANY(starts) THEN RETURN false; END IF;
    seen:=array_append(seen,pos); starts:=array_append(starts,starting);
    total:=total+starting;
    -- The BB ante is dead money even when BB calls the raise.
    paid:=CASE WHEN pos IN (oop,ip) THEN opened WHEN pos='SB' THEN bb/2 WHEN pos='BB' THEN bb ELSE 0 END
      +CASE WHEN pos='BB' THEN ante ELSE 0 END;
    remaining:=starting-paid;
    IF remaining<=0 OR total>max_safe THEN RETURN false; END IF;
    pot:=pot+paid;
    IF pos IN (oop,ip) THEN cap:=least(cap,remaining); END IF;
    IF objective='icm' THEN
      IF NOT public.fn_gto_v31_json_safe_integer(seat->'icm_field_index',0,field_size-1) THEN RETURN false; END IF;
      idx:=(seat->>'icm_field_index')::integer;
      IF idx=ANY(indexes) OR stacks->idx IS DISTINCT FROM to_jsonb(remaining)
         OR (pos=oop AND (snap->'oop_index'<>to_jsonb(idx) OR model->'oop_stack_chips' IS DISTINCT FROM to_jsonb(remaining)))
         OR (pos=ip AND (snap->'ip_index'<>to_jsonb(idx) OR model->'ip_stack_chips' IS DISTINCT FROM to_jsonb(remaining)))
         THEN RETURN false; END IF;
      indexes:=array_append(indexes,idx);
    END IF;
  END LOOP;
  IF proof->'root_pot_chips' IS DISTINCT FROM to_jsonb(pot)
     OR proof->'effective_stack_chips' IS DISTINCT FROM to_jsonb(cap)
     OR field_chips+pot>max_safe THEN RETURN false; END IF;
  IF objective='icm' THEN
    normalization:=pool/(field_chips+pot);
    rate:=(model->>'payout_per_chip')::numeric;
    RETURN (normalization::double precision>0 AND rate::double precision>0 AND
      abs(rate-normalization)<=greatest(1e-12,1e-9*greatest(rate,normalization))) IS TRUE;
  END IF;
  RETURN true;
EXCEPTION WHEN OTHERS THEN RETURN false;
END;
$fn$;
REVOKE ALL ON FUNCTION public.fn_gto_v31_recorded_table_valid(jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.fn_gto_v31_recorded_table_valid(jsonb) TO service_role;

-- Guard the exact post-20261031215525 validator. Only the compatibility
-- projection changes. Never rewrite the signed node, its hash or the V3 reader.
DO $install$
DECLARE
  def text:=pg_get_functiondef('public.fn_gto_v31_source_node_v4_valid(jsonb)'::regprocedure);
  anchor text:=' IF NOT public.fn_gto_v31_source_node_v3_fields_valid(projected) THEN RETURN false; END IF;';
BEGIN
  IF md5(def)<>'45e1d9b287654e6aab57114d344f424e' OR strpos(def,anchor)=0 THEN
    RAISE EXCEPTION 'unexpected V4 validator revision';
  END IF;
  EXECUTE replace(def,anchor,$body$ IF p_node#>>'{line_proof,schema}'='smarter-poker.pio-line-proof.v2' THEN
   IF public.fn_gto_v31_recorded_table_valid(p_node) IS NOT TRUE THEN RETURN false; END IF;
   projected:=jsonb_set(projected,'{line_proof}',
     ((p_node->'line_proof')-ARRAY['table_start','preflop_line','icm_source_snapshot'])
      ||jsonb_build_object('schema','smarter-poker.pio-line-proof.v1'));
 END IF;
$body$||anchor);
END;
$install$;
-- @probe-for: public.fn_gto_v31_source_node_v4_valid
DO $probe$
DECLARE
  fixture jsonb:='{
    "schema":"smarter-poker.pio-policy.v4",
    "node_context":{"game_family":"cash","objective":"cash_ev","utility_context":"cash_ev","table_size":2,"pot_type":"srp"},
    "complete_public_state":{"positions":["BB","SB"],"utility":{"icm_model":null}},
    "line_proof":{"schema":"smarter-poker.pio-line-proof.v2","chips_per_bb":4,"effective_stack_chips":80,
      "manifest_checksum":"fixture","hero_solver_player":0,"preflop_aggressor_solver_player":1,"root_pot_chips":16,
      "icm_source_snapshot":null,
      "preflop_line":{"pot_type":"srp","opener":"SB","caller":"BB","open_chips":8,"ante_chips":0},
      "table_start":{"schema":"smarter-poker.pio-table-start.v1","chips_per_bb":4,"big_blind_ante_chips":0,
        "seats":[{"position":"SB","starting_chips":88},{"position":"BB","starting_chips":95}]}}}';
BEGIN
  -- A reconciled table alone must never qualify an unsigned, incomplete node.
  IF public.fn_gto_v31_recorded_table_valid(fixture) IS NOT TRUE
     OR public.fn_gto_v31_source_node_v4_valid(fixture) IS DISTINCT FROM false
     OR public.fn_gto_v31_recorded_table_valid(jsonb_set(fixture,'{line_proof,root_pot_chips}','15')) IS DISTINCT FROM false THEN
    RAISE EXCEPTION 'recorded source admission failed its accounting or signature boundary';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;
COMMIT;
