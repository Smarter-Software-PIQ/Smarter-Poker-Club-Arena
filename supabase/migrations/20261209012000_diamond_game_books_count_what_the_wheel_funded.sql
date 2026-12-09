-- Diamond game books count what the wheel funded (Dan, 2026-12-08: check for
-- every bug, gap and wiring issue in Diamond Spins and harden it).
--
-- Every earned game is funded by the wheel: the diamonds a paid spin takes in
-- are credited to the game's pool as wheel_allocated_diamonds, and the game
-- doors (fn_crash_start, fn_crash_decide, fn_diamond_game_cap_cents,
-- fn_wheel_state_v2) already measure "taken in" as intake_diamonds plus
-- wheel_allocated_diamonds. The two readers below measured direct intake only,
-- so the operator console reported Crash at a 2,418% realized return, its
-- house take as a loss, and its exposure as 24,000 chips over, and the metrics
-- invariant would have raised a false critical drift incident once a pool's
-- payouts passed direct intake plus the allowance (Mines was already past it
-- on that wrong measure). Both now read the doors' own figure. Reporting only:
-- no balance, reservation or payout changes.
-- @live-proof: position('wheel_allocated_diamonds' in pg_get_functiondef('public.fn_diamond_game_metrics(uuid,text)'::regprocedure))>0
BEGIN;
SET LOCAL lock_timeout='2s';
SET LOCAL statement_timeout='10s';

DO $patch$
DECLARE item record; body text; taken constant text:='(pool.intake_diamonds+COALESCE(pool.wheel_allocated_diamonds,0))';
BEGIN
 -- Exact production preimages.
 IF md5(pg_get_functiondef('public.fn_diamond_game_metrics(uuid,text)'::regprocedure))<>'5ec4ca01b885f3040f73a7bd87ec5186'
  OR md5(pg_get_functiondef('public.fn_diamond_game_state(uuid,text)'::regprocedure))<>'0dc3dfc4dc57550691947d9b113004c4' THEN
  RAISE EXCEPTION 'Diamond game book preimage differs'; END IF;

 -- The metrics read the pool's taken-in figure in nine places, every one of
 -- them the same quantity: replace each.
 body:=pg_get_functiondef('public.fn_diamond_game_metrics(uuid,text)'::regprocedure);
 IF (length(body)-length(replace(body,'pool.intake_diamonds','')))/length('pool.intake_diamonds')<>9 THEN
  RAISE EXCEPTION 'Metrics intake preimage differs'; END IF;
 EXECUTE replace(body,'pool.intake_diamonds',taken);

 -- The state reports raw intake and allocation separately (kept), and reads
 -- taken-in for intake_chips and realized_rtp.
 body:=pg_get_functiondef('public.fn_diamond_game_state(uuid,text)'::regprocedure);
 FOR item IN SELECT * FROM (VALUES
  ($o$'intake_chips', round(COALESCE(pool.intake_diamonds, 0)::numeric / v_rate, 2),$o$,
   $n$'intake_chips', round(COALESCE((pool.intake_diamonds+COALESCE(pool.wheel_allocated_diamonds,0)), 0)::numeric / v_rate, 2),$n$),
  ($o$'realized_rtp', CASE WHEN COALESCE(pool.intake_diamonds, 0) > 0$o$,
   $n$'realized_rtp', CASE WHEN COALESCE((pool.intake_diamonds+COALESCE(pool.wheel_allocated_diamonds,0)), 0) > 0$n$),
  ($o$/ (pool.intake_diamonds::numeric / v_rate), 4) END),$o$,
   $n$/ ((pool.intake_diamonds+COALESCE(pool.wheel_allocated_diamonds,0))::numeric / v_rate), 4) END),$n$)
 ) x(old,new) LOOP
  IF (length(body)-length(replace(body,item.old,'')))/length(item.old)<>1 THEN
   RAISE EXCEPTION 'State intake preimage differs: %',item.old; END IF;
  body:=replace(body,item.old,item.new);
 END LOOP;
 EXECUTE body;

 -- Nothing in either reader measures taken-in without the wheel's allocation.
 IF pg_get_functiondef('public.fn_diamond_game_metrics(uuid,text)'::regprocedure) ~ '[^+(]pool\.intake_diamonds[^+]'
  OR pg_get_functiondef('public.fn_diamond_game_state(uuid,text)'::regprocedure) ~ 'round\(COALESCE\(pool\.intake_diamonds, 0\)' THEN
  RAISE EXCEPTION 'A Diamond game book still reads direct intake as taken in'; END IF;
END $patch$;

-- @probe-for: public.fn_diamond_game_metrics
DO $probe$
BEGIN
  PERFORM public.fn_diamond_game_metrics(gen_random_uuid(),'crash');
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;
-- @probe-for: public.fn_diamond_game_state
DO $probe$
BEGIN
  PERFORM public.fn_diamond_game_state(gen_random_uuid(),'crash');
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;
COMMIT;
