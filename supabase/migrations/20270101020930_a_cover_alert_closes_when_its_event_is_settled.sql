-- 20270101020930_a_cover_alert_closes_when_its_event_is_settled.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- A COVER ALERT CLOSES WHEN ITS EVENT IS SETTLED (operational alert 466824).
--
-- WHAT WAS TRUE. HorseOverlayGuard raises three warnings about a short
-- guarantee. CLASS 5B of public.fn_resolve_settled_financial_alerts closes two
-- of them once the event is CANCELLED, or COMPLETED with its terminal receipt
-- and its escrow closed at zero. It did not list the third,
-- 'HorseOverlayGuard.overlay_cover_short', because that alert had never fired.
-- It fired for the first time on 2027-01-01 01:43:36Z (Cert RH Guaranteed,
-- d0a3f2c7-17c2-4643-adef-77df8c6efeba). The event completed and was paid in
-- full 38 seconds later; its two sibling warnings closed at 02:04Z and this one
-- stayed open, with nothing anywhere that would ever close it.
--
-- WHAT THIS CHANGES (one transaction, one function body, no table DDL): the
-- third source joins both CLASS 5B predicates (the preview SELECT and the
-- UPDATE that repeats it). The settlement proof they require is unchanged, so
-- an event still running, or completed without its receipt, keeps its alert.
--
-- No chips, seats, rosters, escrow or tournament rows are written.
--
-- @replaces-md5: public.fn_resolve_settled_financial_alerts(boolean,integer)=4dbd832af4425752ee0d2377a25976f5
-- @live-proof: strpos(pg_get_functiondef('public.fn_resolve_settled_financial_alerts(boolean,integer)'::regprocedure), 'A_COVER_ALERT_CLOSES_WHEN_ITS_EVENT_IS_SETTLED_20270101') > 0
-- @live-proof: (length(pg_get_functiondef('public.fn_resolve_settled_financial_alerts(boolean,integer)'::regprocedure)) - length(replace(pg_get_functiondef('public.fn_resolve_settled_financial_alerts(boolean,integer)'::regprocedure), '''HorseOverlayGuard.overlay_cover_short''', ''))) / length('''HorseOverlayGuard.overlay_cover_short''') = 2
-- @live-proof: md5(pg_get_functiondef('public.fn_resolve_settled_financial_alerts(boolean,integer)'::regprocedure)) = 'e09f91bc4ae8029c0cf5915cebe910e1'

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $pre$
BEGIN
  IF md5(pg_get_functiondef('public.fn_resolve_settled_financial_alerts(boolean,integer)'::regprocedure)) IS DISTINCT FROM '4dbd832af4425752ee0d2377a25976f5' THEN
    RAISE EXCEPTION 'COVER_ALERT_20270101: fn_resolve_settled_financial_alerts pre-image drift';
  END IF;
END
$pre$;

-- Patched into the installed body at anchors that must each match exactly once.
DO $patch$
DECLARE
  v_def text := pg_get_functiondef('public.fn_resolve_settled_financial_alerts(boolean,integer)'::regprocedure);
  c_preview constant text := $a$       AND a.source IN ('HorseOverlayGuard.guarantee_tracking_short',
                        'HorseOverlayGuard.guarantee_exceeds_horse_supply')
$a$;
  c_preview_new constant text := $a$       AND a.source IN ('HorseOverlayGuard.guarantee_tracking_short',
                        'HorseOverlayGuard.guarantee_exceeds_horse_supply',
                        'HorseOverlayGuard.overlay_cover_short')
$a$;
  c_update constant text := $a$         AND a.source IN ('HorseOverlayGuard.guarantee_tracking_short',
                          'HorseOverlayGuard.guarantee_exceeds_horse_supply')
$a$;
  c_update_new constant text := $a$         AND a.source IN ('HorseOverlayGuard.guarantee_tracking_short',
                          'HorseOverlayGuard.guarantee_exceeds_horse_supply',
                          'HorseOverlayGuard.overlay_cover_short')
$a$;
  c_note constant text := $a$  -- receipt and zero-balance closed escrow. Active/registering tournaments
  -- stay open.
$a$;
  c_note_new constant text := $a$  -- receipt and zero-balance closed escrow. Active/registering tournaments
  -- stay open.
  -- A_COVER_ALERT_CLOSES_WHEN_ITS_EVENT_IS_SETTLED_20270101: the third source,
  -- a closing-window ask for Horses that came up short, ends the same way.
  -- Keep it in BOTH predicates below. House money that was really paid is a
  -- different source (Tournament.guarantee_closed_with_house_money) and is
  -- never closed here: the engine would raise it again after a restart.
$a$;
  v_anchor text;
BEGIN
  FOREACH v_anchor IN ARRAY ARRAY[c_preview, c_update, c_note] LOOP
    IF (length(v_def) - length(replace(v_def, v_anchor, ''))) / length(v_anchor) <> 1 THEN
      RAISE EXCEPTION 'fn_resolve_settled_financial_alerts anchor did not match exactly once: %', v_anchor;
    END IF;
  END LOOP;
  v_def := replace(v_def, c_preview, c_preview_new);
  v_def := replace(v_def, c_update, c_update_new);
  v_def := replace(v_def, c_note, c_note_new);
  -- The classes earlier changes added are still in the body this installs.
  IF position('exact_original_disposed_zero_chip' in v_def) = 0
     OR position('disposed_hand_remeasurement_v1' in v_def) = 0
     OR position('Tournament.satellite_qualifiers_refused_repeatedly' in v_def) = 0
     OR position('tournament.real_time_payout_refused' in v_def) = 0
     OR position('tournament_satellite_settlements' in v_def) = 0
     OR position('GameServer.tournament_orphan_claim_exhausted' in v_def) = 0
     OR position('overlay_guard_settled' in v_def) = 0
     OR position('smarter_private.financial_alerts_proven_over(p_apply, p_limit)' in v_def) = 0 THEN
    RAISE EXCEPTION 'fn_resolve_settled_financial_alerts patch lost an earlier class';
  END IF;
  EXECUTE v_def;
END $patch$;

-- Unchanged by CREATE OR REPLACE; stated again so the newest file that
-- rewrites the resolver also says who may run it. No reload: not DDL.
REVOKE ALL ON FUNCTION public.fn_resolve_settled_financial_alerts(boolean, integer)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_resolve_settled_financial_alerts(boolean, integer)
  TO service_role;

-- @probe-exempt: public.fn_resolve_settled_financial_alerts one whole resolver pass reads the entire financial_alerts ledger and every other class, which an install must not do (full-ledger gate, pull request 15404); the probe below reads the CLASS 5B UPDATE back out of the installed body and executes it against its own synthetic alerts alone
-- Everything the probe writes is unwound:
--   an alert for a COMPLETED event with its receipt and a zero escrow closes;
--   an alert for an event still RUNNING or REGISTERING stays open;
--   an alert naming an event that does not exist stays open;
--   a house-money report for the settled event stays open.
-- A case whose fixture does not exist at install time is skipped and said so.
DO $probe$
DECLARE
  c_source constant text := 'HorseOverlayGuard.overlay_cover_short';
  v_def text := pg_get_functiondef('public.fn_resolve_settled_financial_alerts(boolean,integer)'::regprocedure);
  v_from integer;
  v_to integer;
  v_update text;
  v_settled uuid;
  v_active uuid;
  v_a_settled uuid;
  v_a_active uuid;
  v_a_unknown uuid;
  v_a_house uuid;
  v_closed uuid[];
  v_expected uuid[];
BEGIN
  v_from := strpos(v_def, 'WITH overlay_changed AS (');
  v_to := strpos(v_def, 'SELECT COALESCE(array_agg(id), ''{}'') INTO v_overlay_ids FROM overlay_changed;');
  IF v_from = 0 OR v_to <= v_from THEN
    RAISE EXCEPTION 'cover alert probe: the CLASS 5B UPDATE was not found';
  END IF;
  v_update := substr(v_def, v_from, v_to - v_from);
  IF (length(v_update) - length(replace(v_update, 'a.id = ANY(v_overlay_ids)', ''))) / length('a.id = ANY(v_overlay_ids)') <> 1 THEN
    RAISE EXCEPTION 'cover alert probe: the CLASS 5B UPDATE is not bound the way the probe expects';
  END IF;
  v_update := replace(v_update, 'a.id = ANY(v_overlay_ids)', 'a.id = ANY($1)')
           || 'SELECT COALESCE(array_agg(id), ''{}'') FROM overlay_changed';
  IF v_update ~ '\m(v_[a-z_]+|p_apply|p_limit)\M' THEN
    RAISE EXCEPTION 'cover alert probe: the CLASS 5B UPDATE still names a resolver variable';
  END IF;

  -- At most fifty settled events, each looked up by key: never a scan.
  SELECT s.tournament_id INTO v_settled
    FROM (SELECT x.tournament_id FROM public.tournament_terminal_settlements x LIMIT 50) s
   CROSS JOIN LATERAL (
     SELECT 1 FROM public.tournaments t
      WHERE t.id = s.tournament_id AND t.status = 'COMPLETED' LIMIT 1) done
   CROSS JOIN LATERAL (
     SELECT 1 FROM public.tournament_escrow e
      WHERE e.tournament_id = s.tournament_id AND e.terminal_closed_at IS NOT NULL
        AND COALESCE(e.prize_balance, 0) = 0 AND COALESCE(e.bounty_balance, 0) = 0 LIMIT 1) paid
   LIMIT 1;
  SELECT t.id INTO v_active FROM public.tournaments t
   WHERE t.status IN ('RUNNING', 'REGISTERING') LIMIT 1;

  IF v_settled IS NOT NULL THEN
    INSERT INTO public.financial_alerts (severity, source, message, context)
    VALUES ('warning', c_source, 'probe: cover alert for a settled event',
            jsonb_build_object('tournament_id', v_settled, 'probe', 'cover-alert-20270101'))
    RETURNING id INTO v_a_settled;
    INSERT INTO public.financial_alerts (severity, source, message, context)
    VALUES ('warning', 'Tournament.guarantee_closed_with_house_money', 'probe: house money for a settled event',
            jsonb_build_object('tournament_id', v_settled, 'probe', 'cover-alert-20270101'))
    RETURNING id INTO v_a_house;
  END IF;
  IF v_active IS NOT NULL THEN
    INSERT INTO public.financial_alerts (severity, source, message, context)
    VALUES ('warning', c_source, 'probe: cover alert for an event still open',
            jsonb_build_object('tournament_id', v_active, 'probe', 'cover-alert-20270101'))
    RETURNING id INTO v_a_active;
  END IF;
  INSERT INTO public.financial_alerts (severity, source, message, context)
  VALUES ('warning', c_source, 'probe: cover alert for an event that does not exist',
          jsonb_build_object('tournament_id', gen_random_uuid(), 'probe', 'cover-alert-20270101'))
  RETURNING id INTO v_a_unknown;

  v_expected := array_remove(ARRAY[v_a_settled], NULL);
  EXECUTE v_update INTO v_closed
    USING array_remove(ARRAY[v_a_settled, v_a_active, v_a_unknown, v_a_house], NULL);
  IF NOT (v_closed @> v_expected AND v_expected @> v_closed) THEN
    RAISE EXCEPTION 'the CLASS 5B UPDATE closed % of the probe alerts, expected %', v_closed, v_expected;
  END IF;

  RAISE NOTICE 'cover alert probe: settled=% open=% unknown=ran',
    CASE WHEN v_a_settled IS NULL THEN 'skipped' ELSE 'ran' END,
    CASE WHEN v_a_active IS NULL THEN 'skipped' ELSE 'ran' END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- The image this change leaves installed (computed from the installed body with
-- the same replacements, 2027-01-01).
DO $post$
BEGIN
  IF md5(pg_get_functiondef('public.fn_resolve_settled_financial_alerts(boolean,integer)'::regprocedure)) IS DISTINCT FROM 'e09f91bc4ae8029c0cf5915cebe910e1' THEN
    RAISE EXCEPTION 'COVER_ALERT_20270101: post-image mismatch: %', md5(pg_get_functiondef('public.fn_resolve_settled_financial_alerts(boolean,integer)'::regprocedure));
  END IF;
END $post$;

COMMIT;
