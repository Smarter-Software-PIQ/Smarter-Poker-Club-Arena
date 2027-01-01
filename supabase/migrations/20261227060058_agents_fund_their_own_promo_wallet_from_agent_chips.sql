-- An agent can fund their own promo wallet. Same-wallet sends stay refused.
-- @replaces-md5: public.fn_agent_wallet_send_core_20260830(uuid,uuid,numeric,text,text,uuid)=1be629d658718f5bcb799fe8c0796f7a
-- @replaces-md5: public.fn_agent_wallet_send_phase2_core_20260831(uuid,uuid,numeric,text,text,uuid)=a3a1a52cce8ca177b13cf049747c5054
-- @live-proof: (SELECT md5(prosrc)='cc82df8110a6a5453b5634882ace9857' FROM pg_proc WHERE oid='public.fn_agent_wallet_send_core_20260830(uuid,uuid,numeric,text,text,uuid)'::regprocedure)
-- @live-proof: position('v_destination not in (''player_wallet'',''promo_wallet'')' in pg_get_functiondef('public.fn_agent_wallet_send_phase2_core_20260831(uuid,uuid,numeric,text,text,uuid)'::regprocedure)) > 0
BEGIN;
SET LOCAL lock_timeout='1s';
SET LOCAL statement_timeout='8s';
DO $patch$
DECLARE
 core text := pg_get_functiondef('public.fn_agent_wallet_send_core_20260830(uuid,uuid,numeric,text,text,uuid)'::regprocedure);
 gate text := pg_get_functiondef('public.fn_agent_wallet_send_phase2_core_20260831(uuid,uuid,numeric,text,text,uuid)'::regprocedure);
BEGIN
 IF position($a$p_to_user_id=v_actor and v_destination<>'player_wallet'$a$ in gate)=0 OR
    position($b$p_to_user_id = v_actor and v_dest <> 'player_wallet'$b$ in core)=0 THEN
   RAISE EXCEPTION 'Agent wallet self-send predicates changed';
 END IF;
 EXECUTE replace(gate,$a$p_to_user_id=v_actor and v_destination<>'player_wallet'$a$,
   $a$p_to_user_id=v_actor and v_destination not in ('player_wallet','promo_wallet')$a$);
 EXECUTE replace(core,$b$p_to_user_id = v_actor and v_dest <> 'player_wallet'$b$,
   $b$p_to_user_id = v_actor and v_dest not in ('player_wallet', 'promo_wallet')$b$);
END $patch$;

-- @probe-for: public.fn_agent_wallet_send_phase2_core_20260831
-- @probe-for: public.fn_agent_wallet_send_core_20260830
DO $probe$
BEGIN
 IF public.fn_agent_wallet_send_phase2_core_20260831(NULL,NULL,1,'promo_wallet')->>'success' IS DISTINCT FROM 'false'
 OR public.fn_agent_wallet_send_core_20260830(NULL,NULL,1,'promo_wallet')->>'success' IS DISTINCT FROM 'false' THEN
   RAISE EXCEPTION 'Invalid agent send accepted';
 END IF;
 RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
 IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;
COMMIT;
