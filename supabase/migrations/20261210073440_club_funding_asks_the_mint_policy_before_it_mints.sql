-- @live-proof: (SELECT prosrc ~ 'ca_mint_ledger:chips' AND prosrc ~ 'per_operation_cap_chips' AND prosrc ~ 'rolling_24h_cap_chips' FROM pg_proc WHERE oid = 'public.fn_ca_fund_club(uuid,numeric,text,text)'::regprocedure)
--
-- 20261210073440_club_funding_asks_the_mint_policy_before_it_mints.sql
--
-- Version reserved by scripts/new-migration.mjs.
--
-- CLUB FUNDING ASKS THE MINT POLICY BEFORE IT MINTS (2026-12-10).
-- Continuation of the 2026-12-08 security review (fn_ca_fund_club versus
-- ca_mint_policy). Read from production's catalog on 2026-12-10 (functions,
-- triggers and the single policy row; no user rows).
--
-- WHAT WAS TRUE:
--   fn_ca_fund_club (service role only) credits a club treasury with a leg
--   system_mint -> club_treasury and registers it in ca_mint_ledger. For policy
--   purposes that IS a mint: system_mint is one of
--   fn_ca_noncirculating_chip_stores(), so the deferred constraint trigger
--   zz_ca_issuance_leg_is_registered on chip_ledger already applies the
--   per-operation and rolling 24-hour chip ceilings of ca_mint_policy to every
--   funding leg at COMMIT. Two things were still wrong:
--   1. Nothing serialised a funding against fn_ca_mint or another funding.
--      fn_ca_mint holds pg_advisory_xact_lock(hashtext('ca_mint_ledger:chips'))
--      while it reads the 24-hour total; fn_ca_fund_club took no lock, and the
--      commit check counts only rows already committed, so two fundings (or a
--      funding and a mint) committing together could each fit under the
--      rolling ceiling and together pass it.
--   2. An over-policy funding did all its writes and was refused only by the
--      deferred trigger at commit, with an error naming a chip_ledger leg.
--
-- WHAT THIS CHANGES (an anchored edit of the definition read on 2026-12-10,
-- md5 pinned; nothing else in the function moves):
--   - the same advisory lock fn_ca_mint takes, before the club row is locked
--     (fn_ca_mint also takes it before the treasury row, so the lock order
--     is the same and the two cannot deadlock);
--   - after the replay check, the per-operation and rolling 24-hour chip
--     ceilings read from ca_mint_policy, with fn_ca_mint_issued_24h('chips'),
--     the same sum the mint and the commit trigger use. Over either, it raises
--     P0403 (the trigger's code) before anything is written.
--   A funding inside the policy writes exactly the rows it wrote before (the
--   native proof compares them). A replayed key still answers "replayed".
--
-- THE NUMBERS (2026-12-10): ca_mint_policy per_operation_cap_chips 10,000,000,
-- rolling_24h_cap_chips 25,000,000 (unchanged since 2026-10-06). Fourteen
-- fundings are registered, the largest 688,458.55 and the median 228.50, so no
-- routine owner funding is refused; one over 10,000,000 already failed at
-- commit and now fails first, with the reason.
--
-- WHY NOT THE WINDOW: one function body. The function already locks one clubs
-- row while it runs; this migration takes no table lock.
-- Nothing here writes a row that outlives its probe. periodic-work: none added.

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '10s';

-- @live-proof: SELECT md5(pg_get_functiondef('public.fn_ca_fund_club(uuid,numeric,text,text)'::regprocedure)) = 'f5127576776caa4ab14290e2c02b9f7d'; -- post-image read on native PostgreSQL 16 after installing this file over production's preimage d5ba2137
DO $preimage$
BEGIN
  IF md5(pg_get_functiondef('public.fn_ca_fund_club(uuid,numeric,text,text)'::regprocedure))
     IS DISTINCT FROM 'd5ba21370956aeef876a130f26ff08f8' THEN
    RAISE EXCEPTION 'ACCESS_RULES_PREIMAGE_CHANGED: public.fn_ca_fund_club(uuid,numeric,text,text) is no longer the definition this migration read'
      USING ERRCODE = '55000';
  END IF;
END $preimage$;

DO $fund$
DECLARE
  s text;
  a1 constant text := $a$  SELECT * INTO v_club FROM public.clubs WHERE id = p_club_id FOR NO KEY UPDATE;$a$;
  r1 constant text := $r$  -- THE MINT POLICY (2026-12-10): one issuance at a time, as in fn_ca_mint,
  -- which takes this lock before it locks a treasury row too.
  PERFORM pg_advisory_xact_lock(hashtext('ca_mint_ledger:chips'));
  SELECT * INTO v_club FROM public.clubs WHERE id = p_club_id FOR NO KEY UPDATE;$r$;
  a2 constant text := $a$  v_before := COALESCE(v_club.chip_treasury, 0);$a$;
  r2 constant text := $r$  -- THE MINT POLICY (2026-12-10): a funding is a chip issuance, so it meets
  -- the ceilings fn_ca_mint and the commit trigger apply, before any write.
  IF p_amount > (SELECT pol.per_operation_cap_chips FROM public.ca_mint_policy pol WHERE pol.id = 1) THEN
    RAISE EXCEPTION 'fund_club refused: % chips is over the per-operation ceiling of % (ca_mint_policy)',
      p_amount, (SELECT pol.per_operation_cap_chips FROM public.ca_mint_policy pol WHERE pol.id = 1)
      USING ERRCODE = 'P0403';
  END IF;
  IF public.fn_ca_mint_issued_24h('chips') + p_amount
     > (SELECT pol.rolling_24h_cap_chips FROM public.ca_mint_policy pol WHERE pol.id = 1) THEN
    RAISE EXCEPTION 'fund_club refused: % chips would bring the last 24 hours to %, over the rolling ceiling of % (ca_mint_policy)',
      p_amount, public.fn_ca_mint_issued_24h('chips') + p_amount,
      (SELECT pol.rolling_24h_cap_chips FROM public.ca_mint_policy pol WHERE pol.id = 1)
      USING ERRCODE = 'P0403';
  END IF;
  v_before := COALESCE(v_club.chip_treasury, 0);$r$;
BEGIN
  s := pg_get_functiondef('public.fn_ca_fund_club(uuid,numeric,text,text)'::regprocedure);
  IF (length(s) - length(replace(s, a1, ''))) / length(a1) <> 1
     OR (length(s) - length(replace(s, a2, ''))) / length(a2) <> 1 THEN
    RAISE EXCEPTION 'fn_ca_fund_club: each anchor must appear exactly once' USING ERRCODE = '55000';
  END IF;
  EXECUTE replace(replace(s, a1, r1), a2, r2);
END $fund$;

-- Probes (scripts/ci/templates/function-probe.sql): each body runs once before
-- COMMIT inside a subtransaction that is always undone, with arguments that
-- reach the changed code; anything but the expected answer rolls the whole
-- migration back.

-- @probe-for: public.fn_ca_fund_club
DO $probe$
BEGIN
  -- A club id no club uses: the edited body takes the mint lock, finds no
  -- club and refuses before any write. Undone with the block (the lock too).
  BEGIN
    PERFORM public.fn_ca_fund_club(gen_random_uuid(), 1, 'migration probe, never committed', NULL);
    RAISE EXCEPTION 'fn_ca_fund_club probe funded a club that does not exist';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM NOT LIKE 'fund_club refused: unknown club %' THEN RAISE; END IF;
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
