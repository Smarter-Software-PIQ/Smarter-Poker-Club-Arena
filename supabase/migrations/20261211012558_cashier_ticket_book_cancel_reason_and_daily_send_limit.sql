-- @live-proof: to_regclass('public.ca_ticket_cancel_reasons') IS NOT NULL AND to_regclass('public.ca_club_ticket_send_limits') IS NOT NULL AND has_function_privilege('authenticated', 'public.fn_cashier_ticket_book(uuid)', 'EXECUTE') AND has_function_privilege('authenticated', 'public.fn_cashier_cancel_ticket_with_reason(uuid,text)', 'EXECUTE') AND has_function_privilege('authenticated', 'public.fn_cashier_set_ticket_send_limit(uuid,numeric)', 'EXECUTE') AND NOT has_function_privilege('anon', 'public.fn_cashier_ticket_book(uuid)', 'EXECUTE') AND NOT has_table_privilege('authenticated', 'public.ca_ticket_cancel_reasons', 'SELECT') AND to_regprocedure('public.fn_ca_ticket_send_limit_guard()') IS NOT NULL AND to_regprocedure('public.fn_ca_ticket_tells_its_holder()') IS NOT NULL
--
-- 20261211012558_cashier_ticket_book_cancel_reason_and_daily_send_limit.sql
--
-- Version reserved by scripts/new-migration.mjs.
--
-- THE CASHIER TICKET BOOK, A REASON ON EVERY TAKE-BACK, AND AN OWNER'S DAILY
-- TICKET LIMIT (Dan, 2026-12-10).
--
-- Dan, verbatim: "make it more clear in the cashier page where to find the
-- tickets, and how many you have", then the follow-up list he ordered built:
-- tell the player when a ticket is taken back and why, show tickets
-- outstanding on the club's books, and let the owner cap what an agent can
-- send in tickets per day.
--
-- WHAT WAS WRONG:
--   1. fn_cancel_tournament_ticket takes a ticket back with no reason and
--      tells nobody. On 2026-12-10 TheRake's 35.00 Cashier Ticket simply left
--      his Cashier.
--   2. Nothing limited how much an agent could send in tickets in a day. A
--      ticket is cashable chips (redemption_mode wallet_chips) paid out of the
--      sender's wallet into escrow, so it is a send like any other.
--   3. The Cashier counted held tickets only. An issuer could not see what he
--      had out, and management could not see the club's outstanding tickets
--      with their value (ca_club_operations_overview counts them, no value).
--
-- WHAT THIS ADDS (functions and two new side tables only; no existing table
-- or function is altered, so this installs at merge):
--   public.ca_ticket_cancel_reasons     one row per ticket taken back through
--                                       the new door: who, why, when.
--   public.ca_club_ticket_send_limits   one row per club: the owner's daily
--                                       ticket limit for everyone but the
--                                       owners (null or no row = no limit).
--   fn_cashier_ticket_book(club)        the viewer's ticket book: held, sent
--                                       and open, sent today against the
--                                       limit, the club's outstanding tickets
--                                       for management, and recent reasons.
--   fn_cashier_cancel_ticket_with_reason(ticket, reason)
--                                       the one cancel door the Cashier uses:
--                                       the existing fn_cancel_tournament_ticket
--                                       moves the escrow exactly as before, then
--                                       the reason is kept and the holder gets a
--                                       notification saying who and why.
--   fn_cashier_set_ticket_send_limit(club, limit)
--                                       owners only.
--   fn_ca_ticket_send_limit_guard()     the BEFORE INSERT trigger function for
--                                       public.tournament_tickets. Its trigger
--                                       is created by 20261211012603 in the
--                                       daily window (CREATE TRIGGER locks the
--                                       table); until then nothing calls it.
--   fn_ca_ticket_tells_its_holder()     the AFTER INSERT trigger function, same.
--
-- MONEY: nothing here moves a chip. The cancel door calls the existing
-- fn_cancel_tournament_ticket unchanged, so its escrow refund, ledger receipt
-- and replay are exactly what they were. The limit only refuses a new
-- cashier-issued ticket before its row exists. Satellite awards, refund
-- entitlements and tournament-sourced tickets are never limited.
--
-- HORSES (CLAUDE.md 10.5): no branch reads is_horse. A horse that holds a
-- ticket is notified like anyone, and an agent's limit is the same whoever
-- receives the ticket.
--
-- No foreign keys: both new tables only name rows in hot money tables, and a
-- foreign key would lock them (CLAUDE.md section 2 rule 7). An orphan reason
-- row is harmless.
-- periodic-work: none added.

BEGIN;
SET LOCAL lock_timeout = '1s';

CREATE TABLE IF NOT EXISTS public.ca_ticket_cancel_reasons (
  ticket_id uuid PRIMARY KEY,
  club_id uuid NOT NULL,
  cancelled_by uuid NOT NULL,
  holder_id uuid NOT NULL,
  value numeric(14, 2) NOT NULL,
  reason text NOT NULL CHECK (char_length(btrim(reason)) BETWEEN 3 AND 200),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ca_ticket_cancel_reasons_holder_idx
  ON public.ca_ticket_cancel_reasons (holder_id, created_at DESC);
CREATE INDEX IF NOT EXISTS ca_ticket_cancel_reasons_issuer_idx
  ON public.ca_ticket_cancel_reasons (cancelled_by, created_at DESC);
ALTER TABLE public.ca_ticket_cancel_reasons ENABLE ROW LEVEL SECURITY;
-- Every read and write goes through the definer functions below, which run
-- as the owner. The service role may read it for reports, nothing more.
REVOKE ALL ON public.ca_ticket_cancel_reasons FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.ca_ticket_cancel_reasons TO service_role;
COMMENT ON TABLE public.ca_ticket_cancel_reasons IS
  'Why an issuer took a ticket back (fn_cashier_cancel_ticket_with_reason). Read through fn_cashier_ticket_book only.';

CREATE TABLE IF NOT EXISTS public.ca_club_ticket_send_limits (
  club_id uuid PRIMARY KEY,
  daily_limit numeric(14, 2)
    CHECK (daily_limit IS NULL OR (daily_limit > 0 AND daily_limit <= 1000000000)),
  updated_by uuid NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.ca_club_ticket_send_limits ENABLE ROW LEVEL SECURITY;
-- Every read and write goes through the definer functions below, which run
-- as the owner. The service role may read it for reports, nothing more.
REVOKE ALL ON public.ca_club_ticket_send_limits FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.ca_club_ticket_send_limits TO service_role;
COMMENT ON TABLE public.ca_club_ticket_send_limits IS
  'Owner-set daily ticket limit per club, for every sender but the owners. Null or no row means no limit.';

-- Owners (the club row's owner_id, or an active owner / co_owner membership)
-- are never limited; they set the limit.
CREATE OR REPLACE FUNCTION public.fn_ca_ticket_sender_is_owner(p_club_id uuid, p_user_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT EXISTS (SELECT 1 FROM public.clubs c WHERE c.id = p_club_id AND c.owner_id = p_user_id)
      OR EXISTS (SELECT 1 FROM public.club_members m
                  WHERE m.club_id = p_club_id AND m.user_id = p_user_id
                    AND m.role IN ('owner', 'co_owner')
                    AND COALESCE(m.status, 'active') IN ('active', 'approved'));
$$;
REVOKE ALL ON FUNCTION public.fn_ca_ticket_sender_is_owner(uuid, uuid) FROM PUBLIC, anon, authenticated;

-- Management sees the club's outstanding tickets: the owners and admins.
CREATE OR REPLACE FUNCTION public.fn_ca_ticket_viewer_is_management(p_club_id uuid, p_user_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT public.fn_ca_ticket_sender_is_owner(p_club_id, p_user_id)
      OR EXISTS (SELECT 1 FROM public.club_members m
                  WHERE m.club_id = p_club_id AND m.user_id = p_user_id
                    AND m.role = 'admin'
                    AND COALESCE(m.status, 'active') IN ('active', 'approved'));
$$;
REVOKE ALL ON FUNCTION public.fn_ca_ticket_viewer_is_management(uuid, uuid) FROM PUBLIC, anon, authenticated;

-- What one sender has sent in cashier tickets in this club since midnight
-- America/Chicago. A ticket taken back no longer counts. Tickets the platform
-- issued (satellite awards, refund entitlements, tournament sources) are not
-- sends and never count.
CREATE OR REPLACE FUNCTION public.fn_ca_ticket_sent_today(p_club_id uuid, p_issuer_id uuid)
RETURNS numeric
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT COALESCE(sum(t.value), 0)::numeric(14, 2)
    FROM public.tournament_tickets t
   WHERE t.club_id = p_club_id
     AND t.issued_by = p_issuer_id
     AND t.status <> 'cancelled'
     AND t.source_tournament_id IS NULL
     AND t.source_satellite_id IS NULL
     AND t.source_refund_entitlement_id IS NULL
     AND t.created_at >= (date_trunc('day', now() AT TIME ZONE 'America/Chicago')
                          AT TIME ZONE 'America/Chicago');
$$;
REVOKE ALL ON FUNCTION public.fn_ca_ticket_sent_today(uuid, uuid) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.fn_cashier_ticket_book(p_club_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_me uuid := auth.uid();
  v_owner boolean;
  v_management boolean;
  v_limit numeric;
  v_held_count integer;
  v_held_value numeric;
  v_sent_count integer;
  v_sent_value numeric;
  v_club_count integer;
  v_club_value numeric;
  v_reasons jsonb;
BEGIN
  IF v_me IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Not Authenticated');
  END IF;
  IF p_club_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Choose A Club');
  END IF;
  v_owner := public.fn_ca_ticket_sender_is_owner(p_club_id, v_me);
  IF NOT v_owner AND NOT EXISTS (
    SELECT 1 FROM public.club_members m
     WHERE m.club_id = p_club_id AND m.user_id = v_me
       AND COALESCE(m.status, 'active') IN ('active', 'approved')) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Not A Member Of This Club');
  END IF;
  v_management := public.fn_ca_ticket_viewer_is_management(p_club_id, v_me);

  SELECT count(*), COALESCE(sum(t.value), 0)
    INTO v_held_count, v_held_value
    FROM public.tournament_tickets t
   WHERE t.club_id = p_club_id AND t.holder_id = v_me AND t.status = 'issued';

  SELECT count(*), COALESCE(sum(t.value), 0)
    INTO v_sent_count, v_sent_value
    FROM public.tournament_tickets t
   WHERE t.club_id = p_club_id AND t.issued_by = v_me AND t.holder_id <> v_me
     AND t.status = 'issued';

  IF v_management THEN
    SELECT count(*), COALESCE(sum(t.value), 0)
      INTO v_club_count, v_club_value
      FROM public.tournament_tickets t
     WHERE t.club_id = p_club_id AND t.status = 'issued';
  END IF;

  SELECT l.daily_limit INTO v_limit
    FROM public.ca_club_ticket_send_limits l WHERE l.club_id = p_club_id;

  SELECT COALESCE(jsonb_agg(jsonb_build_object(
           'ticket_id', r.ticket_id, 'reason', r.reason,
           'cancelled_at', r.created_at) ORDER BY r.created_at DESC), '[]'::jsonb)
    INTO v_reasons
    FROM (SELECT * FROM public.ca_ticket_cancel_reasons r
           WHERE r.club_id = p_club_id
             AND (r.holder_id = v_me OR r.cancelled_by = v_me)
           ORDER BY r.created_at DESC
           LIMIT 100) r;

  RETURN jsonb_build_object(
    'ok', true,
    'held_count', v_held_count,
    'held_value', v_held_value,
    'sent_open_count', v_sent_count,
    'sent_open_value', v_sent_value,
    'is_owner', v_owner,
    'is_management', v_management,
    'club_outstanding_count', CASE WHEN v_management THEN v_club_count END,
    'club_outstanding_value', CASE WHEN v_management THEN v_club_value END,
    'daily_limit', v_limit,
    'limit_applies', v_limit IS NOT NULL AND NOT v_owner,
    'sent_today', public.fn_ca_ticket_sent_today(p_club_id, v_me),
    'cancel_reasons', v_reasons);
END;
$$;
REVOKE ALL ON FUNCTION public.fn_cashier_ticket_book(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_cashier_ticket_book(uuid) TO authenticated;

-- @probe-for: public.fn_cashier_ticket_book
DO $probe$
DECLARE
  v jsonb;
BEGIN
  -- A signed-in stranger reaches past the sign-in check into the body: the
  -- refusal it returns is the expected answer, and nothing is written.
  PERFORM set_config('request.jwt.claim.sub', gen_random_uuid()::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', current_setting('request.jwt.claim.sub'))::text, true);
  v := public.fn_cashier_ticket_book(gen_random_uuid());
  IF v ->> 'error' IS DISTINCT FROM 'Not A Member Of This Club' THEN
    RAISE EXCEPTION 'TICKET_BOOK_PROBE: unexpected %', v;
  END IF;
  PERFORM set_config('request.jwt.claim.sub', '', true);
  PERFORM set_config('request.jwt.claims', '', true);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

CREATE OR REPLACE FUNCTION public.fn_cashier_cancel_ticket_with_reason(p_ticket_id uuid, p_reason text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_me uuid := auth.uid();
  v_reason text := btrim(regexp_replace(COALESCE(p_reason, ''), '\s+', ' ', 'g'));
  v_t public.tournament_tickets%ROWTYPE;
  v_result jsonb;
  v_recorded uuid;
  v_club_name text;
BEGIN
  IF v_me IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Not Authenticated');
  END IF;
  IF char_length(v_reason) < 3 OR char_length(v_reason) > 200 THEN
    RETURN jsonb_build_object('success', false, 'error', 'Give A Reason Between 3 And 200 Characters');
  END IF;
  SELECT * INTO v_t FROM public.tournament_tickets WHERE id = p_ticket_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'Ticket Not Found');
  END IF;
  IF v_t.issued_by IS DISTINCT FROM v_me THEN
    RETURN jsonb_build_object('success', false, 'error', 'Only The Issuer May Cancel A Ticket');
  END IF;

  -- The existing door moves the escrow, writes the receipt and replays.
  v_result := public.fn_cancel_tournament_ticket(p_ticket_id);
  IF COALESCE((v_result ->> 'success')::boolean, false) IS NOT TRUE THEN
    RETURN v_result;
  END IF;

  INSERT INTO public.ca_ticket_cancel_reasons
    (ticket_id, club_id, cancelled_by, holder_id, value, reason)
  VALUES (v_t.id, v_t.club_id, v_me, v_t.holder_id, v_t.value, v_reason)
  ON CONFLICT (ticket_id) DO NOTHING
  RETURNING ticket_id INTO v_recorded;

  -- One notice per take-back: a replay finds the reason already kept.
  IF v_recorded IS NOT NULL AND v_t.holder_id IS DISTINCT FROM v_me THEN
    BEGIN
      SELECT c.name INTO v_club_name FROM public.clubs c WHERE c.id = v_t.club_id;
      INSERT INTO public.notifications (user_id, type, title, message, link, data, actor_id)
      VALUES (
        v_t.holder_id,
        'ticket_cancelled',
        'Ticket Taken Back',
        format('%s Took Back Your %s Chip Ticket In %s. Reason: %s',
               COALESCE(public.fn_player_display_name(v_me), 'Your Agent'),
               to_char(v_t.value, 'FM999,999,999,990.00'),
               COALESCE(v_club_name, 'Your Club'),
               v_reason),
        '/hub/club-arena/clubs/' || v_t.club_id::text || '/cashier?tab=tickets',
        jsonb_build_object('ticket_id', v_t.id, 'club_id', v_t.club_id,
                           'value', v_t.value, 'reason', v_reason),
        v_me);
    EXCEPTION WHEN OTHERS THEN
      -- The take-back is complete and its reason is kept; a notice that cannot
      -- be written must not undo it. It is reported, not hidden.
      RAISE WARNING 'ticket % taken back but its holder notice failed: % %',
        v_t.id, SQLSTATE, SQLERRM;
    END;
  END IF;

  RETURN v_result || jsonb_build_object('reason', v_reason);
END;
$$;
REVOKE ALL ON FUNCTION public.fn_cashier_cancel_ticket_with_reason(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_cashier_cancel_ticket_with_reason(uuid, text) TO authenticated;

-- @probe-for: public.fn_cashier_cancel_ticket_with_reason
DO $probe$
DECLARE
  v jsonb;
BEGIN
  -- A signed-in stranger reaches past the sign-in check into the body: the
  -- refusal it returns is the expected answer, and nothing is written.
  PERFORM set_config('request.jwt.claim.sub', gen_random_uuid()::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', current_setting('request.jwt.claim.sub'))::text, true);
  v := public.fn_cashier_cancel_ticket_with_reason(gen_random_uuid(), ' x ');
  IF v ->> 'error' IS DISTINCT FROM 'Give A Reason Between 3 And 200 Characters' THEN
    RAISE EXCEPTION 'TICKET_CANCEL_PROBE: unexpected %', v;
  END IF;
  v := public.fn_cashier_cancel_ticket_with_reason(gen_random_uuid(), 'Probe Reason');
  IF v ->> 'error' IS DISTINCT FROM 'Ticket Not Found' THEN
    RAISE EXCEPTION 'TICKET_CANCEL_PROBE: unexpected %', v;
  END IF;
  PERFORM set_config('request.jwt.claim.sub', '', true);
  PERFORM set_config('request.jwt.claims', '', true);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

CREATE OR REPLACE FUNCTION public.fn_cashier_set_ticket_send_limit(p_club_id uuid, p_daily_limit numeric)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_me uuid := auth.uid();
BEGIN
  IF v_me IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Not Authenticated');
  END IF;
  IF p_club_id IS NULL OR NOT public.fn_ca_ticket_sender_is_owner(p_club_id, v_me) THEN
    RETURN jsonb_build_object('success', false, 'error', 'Only The Club Owner May Set The Ticket Limit');
  END IF;
  IF p_daily_limit IS NOT NULL
     AND (p_daily_limit <= 0 OR p_daily_limit > 1000000000
          OR p_daily_limit <> round(p_daily_limit, 2)) THEN
    RETURN jsonb_build_object('success', false,
      'error', 'The Limit Must Be Positive And Use Hundredths At Most');
  END IF;
  INSERT INTO public.ca_club_ticket_send_limits (club_id, daily_limit, updated_by, updated_at)
  VALUES (p_club_id, p_daily_limit, v_me, now())
  ON CONFLICT (club_id) DO UPDATE
     SET daily_limit = EXCLUDED.daily_limit,
         updated_by = EXCLUDED.updated_by,
         updated_at = EXCLUDED.updated_at;
  RETURN jsonb_build_object('success', true, 'daily_limit', p_daily_limit);
END;
$$;
REVOKE ALL ON FUNCTION public.fn_cashier_set_ticket_send_limit(uuid, numeric) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_cashier_set_ticket_send_limit(uuid, numeric) TO authenticated;

-- @probe-for: public.fn_cashier_set_ticket_send_limit
DO $probe$
DECLARE
  v jsonb;
BEGIN
  -- A signed-in stranger reaches past the sign-in check into the body: the
  -- refusal it returns is the expected answer, and nothing is written.
  PERFORM set_config('request.jwt.claim.sub', gen_random_uuid()::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', current_setting('request.jwt.claim.sub'))::text, true);
  v := public.fn_cashier_set_ticket_send_limit(gen_random_uuid(), 50);
  IF v ->> 'error' IS DISTINCT FROM 'Only The Club Owner May Set The Ticket Limit' THEN
    RAISE EXCEPTION 'TICKET_LIMIT_PROBE: unexpected %', v;
  END IF;
  PERFORM set_config('request.jwt.claim.sub', '', true);
  PERFORM set_config('request.jwt.claims', '', true);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- BEFORE INSERT on public.tournament_tickets (trigger made by 20261211012603).
-- Refuses a cashier ticket that would take its sender past the club's daily
-- limit, before the row exists, so the send that carries it rolls back whole
-- (fn_cashier_batch_transfer reports that one recipient as refused with this
-- SQLSTATE and sends the rest). One sender's tickets in one club queue on a
-- transaction lock so two concurrent sends cannot both fit under the limit.
CREATE OR REPLACE FUNCTION public.fn_ca_ticket_send_limit_guard()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_limit numeric;
  v_sent numeric;
BEGIN
  IF NEW.issued_by IS NULL
     OR NEW.source_tournament_id IS NOT NULL
     OR NEW.source_satellite_id IS NOT NULL
     OR NEW.source_refund_entitlement_id IS NOT NULL
     OR COALESCE(NEW.status, 'issued') <> 'issued' THEN
    RETURN NEW;
  END IF;
  SELECT l.daily_limit INTO v_limit
    FROM public.ca_club_ticket_send_limits l WHERE l.club_id = NEW.club_id;
  IF v_limit IS NULL OR public.fn_ca_ticket_sender_is_owner(NEW.club_id, NEW.issued_by) THEN
    RETURN NEW;
  END IF;
  PERFORM pg_advisory_xact_lock(
    hashtext('ca_ticket_send_limit'), hashtext(NEW.club_id::text || ':' || NEW.issued_by::text));
  v_sent := public.fn_ca_ticket_sent_today(NEW.club_id, NEW.issued_by);
  IF v_sent + NEW.value > v_limit THEN
    RAISE EXCEPTION 'Daily Ticket Limit Reached: % Of % Chips Left Today',
      to_char(GREATEST(v_limit - v_sent, 0), 'FM999,999,999,990.00'),
      to_char(v_limit, 'FM999,999,999,990.00')
      USING ERRCODE = 'CATL1';
  END IF;
  RETURN NEW;
END;
$$;
-- A trigger function is never called directly by a browser role.
REVOKE ALL ON FUNCTION public.fn_ca_ticket_send_limit_guard() FROM PUBLIC, anon, authenticated;

-- AFTER INSERT on public.tournament_tickets (trigger made by 20261211012603).
-- Every new ticket tells its holder where it is, whatever door issued it.
CREATE OR REPLACE FUNCTION public.fn_ca_ticket_tells_its_holder()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_club_name text;
  v_value text;
BEGIN
  IF NEW.holder_id IS NULL OR COALESCE(NEW.status, 'issued') <> 'issued'
     OR NEW.holder_id IS NOT DISTINCT FROM NEW.issued_by THEN
    RETURN NULL;
  END IF;
  BEGIN
    SELECT c.name INTO v_club_name FROM public.clubs c WHERE c.id = NEW.club_id;
    v_value := to_char(NEW.value, 'FM999,999,999,990.00');
    INSERT INTO public.notifications (user_id, type, title, message, link, data, actor_id)
    VALUES (
      NEW.holder_id,
      'ticket_received',
      'Ticket Received',
      CASE
        WHEN NEW.redemption_mode = 'tournament_entry_only' THEN
          format('You Won A %s Chip Tournament Entry Ticket In %s. It Is Waiting In Your Cashier Under Tickets.',
                 v_value, COALESCE(v_club_name, 'Your Club'))
        ELSE
          format('%s Sent You A %s Chip Ticket In %s. It Is Waiting In Your Cashier Under Tickets.',
                 COALESCE(public.fn_player_display_name(NEW.issued_by), 'Your Club'),
                 v_value, COALESCE(v_club_name, 'Your Club'))
      END,
      '/hub/club-arena/clubs/' || NEW.club_id::text || '/cashier?tab=tickets',
      jsonb_build_object('ticket_id', NEW.id, 'club_id', NEW.club_id, 'value', NEW.value,
                         'redemption_mode', NEW.redemption_mode),
      NEW.issued_by);
  EXCEPTION WHEN OTHERS THEN
    -- The ticket is the money; the notice is not. A notice that cannot be
    -- written never rolls back a send or a satellite award. Reported.
    RAISE WARNING 'ticket % issued but its holder notice failed: % %', NEW.id, SQLSTATE, SQLERRM;
  END;
  RETURN NULL;
END;
$$;
-- A trigger function is never called directly by a browser role.
REVOKE ALL ON FUNCTION public.fn_ca_ticket_tells_its_holder() FROM PUBLIC, anon, authenticated;

COMMIT;
