-- A CERTIFICATION CLUB THAT HANDED EVERY CHIP BACK ISSUED NOTHING (2026-12-18)
--
-- Every client publish creates real test clubs through the real Create Club
-- door. Each one receives the declared 100,000-chip opening grant and, minutes
-- later, hands all of it back to chip_retirement when it is deleted. Chips in
-- circulation end where they started.
--
-- Three readers saw only half of that:
--
-- 1. fn_ca_mint_issued_24h (the rolling 25,000,000 issuance ceiling) counted
--    the grant and never its return. #13541 (2026-12-17) split the post-deploy
--    browser sweep into four shards, each with its own club. By that evening
--    24.4 million of the 24.5 million counted chips belonged to clubs that no
--    longer existed, and the ceiling refused new clubs about 80 times. The
--    sweep could not create its own club, fell back to a real one, and reported
--    dozens of failures against a healthy product. A player creating a club in
--    those hours would have been refused too.
-- 2. fn_ca_mint_velocity_watch left the declared grant out of minting and
--    counted its declared return as burning, so a busy publishing hour filed
--    "chips burned in 10 minutes" incidents nobody could act on.
-- 3. fn_sp_daily_metrics_compute listed the scheduled Diamond Spins daily net
--    settlement as a movement to look into, every day it passed 10,000.
--
-- The exclusion needs both halves in the journal, to the chip. A grant still
-- held, a partial return, or a return by any other door is counted exactly as
-- before, so the ceiling and the watch keep their teeth for everything else.
--
-- @live-proof: to_regprocedure('smarter_private.fn_ca_certification_grant_is_closed(uuid)') IS NOT NULL AND (SELECT prosrc LIKE '%fn_ca_certification_grant_is_closed%' FROM pg_proc WHERE oid = 'public.fn_ca_mint_issued_24h(text,uuid)'::regprocedure) AND (SELECT prosrc LIKE '%cert_retirement_chips_10m%' FROM pg_proc WHERE oid = 'public.fn_ca_mint_velocity_watch()'::regprocedure) AND (SELECT prosrc LIKE '%diamond_spin_days%' FROM pg_proc WHERE proname = 'fn_sp_daily_metrics_compute')

BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '20s';

CREATE OR REPLACE FUNCTION smarter_private.fn_ca_certification_grant_is_closed(p_club uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SET search_path TO ''
AS $fn$
  -- The three keys are written only by fn_ca_retire_certification_club and
  -- fn_ca_prepare_unused_welcome_certification_fixture, which refuse any club
  -- that is not a certification fixture.
  SELECT EXISTS (
           SELECT 1 FROM public.ca_mint_ledger m
            WHERE m.op_id = 'club-opening-grant:' || p_club::text
              AND m.action = 'mint' AND m.asset = 'chips'
              AND m.holder_type = 'club' AND m.holder_id = p_club
              AND m.amount = 100000)
     AND COALESCE((
           SELECT sum(l.amount) FROM public.chip_ledger l
            WHERE l.idempotency_key IN ('cert-retire:'      || p_club::text,
                                        'cert-retire-bbj:'  || p_club::text,
                                        'cert-retire-spin:' || p_club::text)
              AND l.to_type = 'chip_retirement'
              AND l.category = 'burn'
              AND l.status = 'posted'), 0) = 100000;
$fn$;
REVOKE ALL ON FUNCTION smarter_private.fn_ca_certification_grant_is_closed(uuid) FROM PUBLIC, anon, authenticated;

-- One exact replacement in one live body, or nothing at all.
CREATE FUNCTION pg_temp.replace_once(s text, o text, r text, label text)
RETURNS text LANGUAGE plpgsql AS $fn$
BEGIN
  IF (length(s) - length(replace(s, o, ''))) / length(o) <> 1 THEN
    RAISE EXCEPTION '%: the expected text is not there exactly once', label;
  END IF;
  RETURN replace(s, o, r);
END $fn$;

DO $issued$
DECLARE
  f constant regprocedure := 'public.fn_ca_mint_issued_24h(text,uuid)'::regprocedure;
  s text := pg_get_functiondef(f);
BEGIN
  IF s NOT LIKE '%fn_ca_certification_grant_is_closed%' THEN
    EXECUTE pg_temp.replace_once(s,
      $o$     AND (p_except_leg IS NULL OR m.chip_ledger_id IS DISTINCT FROM p_except_leg);$o$,
      $r$     AND (p_except_leg IS NULL OR m.chip_ledger_id IS DISTINCT FROM p_except_leg)
     /* A certification club that returned its whole grant issued nothing
        (2026-12-18). One chip short and the grant counts in full. */
     AND NOT (m.asset = 'chips' AND m.origin = 'opening-grant'
              AND smarter_private.fn_ca_certification_grant_is_closed(m.holder_id));$r$,
      'fn_ca_mint_issued_24h');
  END IF;
END $issued$;

DO $watch$
DECLARE
  f constant regprocedure := 'public.fn_ca_mint_velocity_watch()'::regprocedure;
  s text := pg_get_functiondef(f);
BEGIN
  IF s NOT LIKE '%cert_retirement_chips_10m%' THEN
    s := pg_temp.replace_once(s,
      $o$v_launch_mint numeric; v_launch_burn numeric;$o$,
      $r$v_launch_mint numeric; v_launch_burn numeric; v_cert_burn numeric;$r$, 'watch declare');
    s := pg_temp.replace_once(s,
      $o$WHERE l.to_type   IN ('system_burn','chip_retirement') AND NOT x.launch_receipt), 0),$o$,
      $r$WHERE l.to_type   IN ('system_burn','chip_retirement') AND NOT x.launch_receipt AND NOT r.declared_cert_retirement), 0),$r$,
      'watch burn');
    s := pg_temp.replace_once(s,
      $o$COALESCE(sum(l.amount) FILTER(WHERE x.launch_receipt AND l.to_type='chip_retirement'),0)$o$,
      $r$COALESCE(sum(l.amount) FILTER(WHERE x.launch_receipt AND l.to_type='chip_retirement'),0), COALESCE(sum(l.amount) FILTER(WHERE r.declared_cert_retirement),0)$r$,
      'watch select');
    s := pg_temp.replace_once(s,
      $o$v_launch_mint, v_launch_burn
    FROM public.chip_ledger l$o$,
      $r$v_launch_mint, v_launch_burn, v_cert_burn
    FROM public.chip_ledger l$r$, 'watch into');
    s := pg_temp.replace_once(s,
      $o$    ) o
   WHERE l.created_at$o$,
      $r$    ) o
    /* THE OTHER HALF OF THE OPENING GRANT (2026-12-18). The grant is left out
       of minting above; its full return is left out of burning here, and only
       when the whole 100,000 is back. It rides along as metadata. */
    CROSS JOIN LATERAL (
      SELECT (l.to_type = 'chip_retirement' AND l.club_id IS NOT NULL
          AND l.idempotency_key IN ('cert-retire:'      || l.club_id::text,
                                    'cert-retire-bbj:'  || l.club_id::text,
                                    'cert-retire-spin:' || l.club_id::text)
          AND smarter_private.fn_ca_certification_grant_is_closed(l.club_id)) IS TRUE AS declared_cert_retirement
    ) r
   WHERE l.created_at$r$, 'watch lateral');
    s := replace(s, $o$'declared_launch_burn_chips_10m',v_launch_burn)$o$,
                    $r$'declared_launch_burn_chips_10m',v_launch_burn,'cert_retirement_chips_10m',round(v_cert_burn,2))$r$);
    EXECUTE s;
  END IF;
END $watch$;

DO $digest$
DECLARE
  f oid;
  s text;
BEGIN
  SELECT p.oid INTO STRICT f FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
   WHERE n.nspname = 'public' AND p.proname = 'fn_sp_daily_metrics_compute';
  s := pg_get_functiondef(f);
  IF s NOT LIKE '%diamond_spin_days%' THEN
    s := pg_temp.replace_once(s,
      $o$  WITH dt AS MATERIALIZED (
    SELECT user_id,$o$,
      $r$  WITH dt AS MATERIALIZED (
    SELECT id, user_id,$r$, 'digest dt');
    s := pg_temp.replace_once(s,
      $o$          WHERE abs(dt.amount) > v_big AND dt.tt NOT IN ('arena_deposit','arena_withdraw')$o$,
      $r$          WHERE abs(dt.amount) > v_big AND dt.tt NOT IN ('arena_deposit','arena_withdraw')
            /* A settled Diamond Spins day is a scheduled payout with its own
               receipt (2026-12-18). Without the matching receipt it is listed. */
            AND NOT (dt.tt = 'diamond_spins_daily_net' AND EXISTS (
                  SELECT 1 FROM public.diamond_spin_days dsd
                   WHERE dsd.wallet_transaction_id = dt.id AND dsd.status = 'settled'
                     AND dsd.credited_net = dt.amount))$r$, 'digest big movements');
    EXECUTE s;
  END IF;
END $digest$;

-- Both directions, read from the journal as it stands. Nothing is written.
DO $verify$
DECLARE
  v_open uuid;
BEGIN
  SELECT m.holder_id INTO v_open FROM public.ca_mint_ledger m
   WHERE m.origin = 'opening-grant' AND m.asset = 'chips'
     AND NOT EXISTS (SELECT 1 FROM public.chip_ledger l
                      WHERE l.idempotency_key = 'cert-retire:' || m.holder_id::text)
   ORDER BY m.created_at DESC LIMIT 1;
  IF v_open IS NOT NULL AND smarter_private.fn_ca_certification_grant_is_closed(v_open) THEN
    RAISE EXCEPTION 'a club that returned nothing is read as closed';
  END IF;
  IF smarter_private.fn_ca_certification_grant_is_closed('00000000-0000-0000-0000-000000000000') THEN
    RAISE EXCEPTION 'a club that never had a grant is read as closed';
  END IF;
  IF public.fn_ca_mint_issued_24h('chips') IS NULL THEN
    RAISE EXCEPTION 'the issuance reader answered nothing';
  END IF;
END $verify$;

COMMIT;
