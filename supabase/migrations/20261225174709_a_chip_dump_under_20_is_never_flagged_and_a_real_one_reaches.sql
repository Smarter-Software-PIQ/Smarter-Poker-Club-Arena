-- A CHIP DUMP UNDER 20 IS NEVER FLAGGED, AND A REAL ONE REACHES THE OWNER.
--
-- Dan, 2026-12-25: "any chip dump under 20 chips should never be flagged ever",
-- "release the hold on the 3.90 and never send me anything smaller then 20 again",
-- and "chips flagged for dumping should immideatly be sent to my smarter poker
-- messenger as a critical message that needs to be reviewed".
--
-- WHY THIS BROKE. Nothing had a floor and nothing told anybody. The hand door
-- wrote a case for every hand in which a player lost over half of their promo
-- chips: 387 cases, 381 of them under 20 chips, most of them 0. Holds as small
-- as 3.90 locked real players' chips, a 6.78 case refused two players their
-- signup chips and the VIP promo, and 11 of the 12 holds were against a Horse,
-- which Dan ruled on 2026-12-22 can never be collusion. The only case between two
-- people above the floor (22.69) sat for nine hours with no message sent.
--
-- WHAT IT DOES
-- 1. One floor, chip_dump_min_chips = 20, which a CHECK keeps from going lower,
--    and one question, fn_ca_is_chip_dump. All five places that find dumping ask it.
-- 2. Every open case under the floor or against a Horse is released, the 3.90
--    among them. The rows stay as the record of what was held.
-- 3. A case that counts sends the owner a critical Messenger message and a push
--    when its hand commits, and tells the player whose chips are held. A failed
--    send never touches the hand: the five minute payout clock sends it again.
-- 4. The owner decides on one page: release the chips, or confirm the dump.
--
-- @replaces-md5: public.fn_ca_promo_integrity_accept_hand(uuid,uuid,jsonb,jsonb,jsonb,numeric)=7efab8d470f828f0aba226587a786128
-- @replaces-md5: public.detect_chip_dump_v2(timestamptz,timestamptz,integer)=90ba80d30df17d43833994a4a862f608
-- @replaces-md5: public.fn_ca_integrity_chip_dump_pairs(uuid,timestamptz,timestamptz,integer,integer)=ee5d5ce4c8daa93ba40b5df3e6e171b5
-- @replaces-md5: public.fn_union_transfer_counts_as_dump(public.chip_transactions)=5579bc296771baa1980907532f6ec4af
-- @replaces-md5: smarter_private.bankroll_challenge_has_chip_dumping(uuid)=4234a5bfe5e4ca63f30f9ca644fe9e4e
-- @replaces-md5: public.fn_ca_promo_integrity_read(uuid,uuid)=a2a69354d11ee5060c7ac12b98b40ab9
-- @replaces-md5: public.fn_ca_promo_integrity_release(uuid,text)=f71c842920d9ff2ac975845e18eac6d2
-- @replaces-md5: public.fn_notify_overdue_cashouts(integer,integer)=fcdcf2b5295b53f97969b8aa63b9cd81
-- @live-proof: to_regprocedure('public.fn_ca_is_chip_dump(numeric,uuid,uuid)') IS NOT NULL AND position('fn_ca_is_chip_dump' in pg_get_functiondef('public.fn_ca_promo_integrity_accept_hand(uuid,uuid,jsonb,jsonb,jsonb,numeric)'::regprocedure)) > 0 AND position('fn_ca_chip_dump_alert_drain' in pg_get_functiondef('public.fn_notify_overdue_cashouts(integer,integer)'::regprocedure)) > 0 AND EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'zz_chip_dump_case_alert' AND tgrelid = 'public.ca_promo_integrity_cases'::regclass)

BEGIN;

SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

ALTER TABLE public.ca_promo_only_policy
  ADD COLUMN chip_dump_min_chips numeric NOT NULL DEFAULT 20 CHECK (chip_dump_min_chips >= 20);

CREATE FUNCTION public.fn_ca_chip_dump_min_chips()
 RETURNS numeric
 LANGUAGE sql
 STABLE
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  -- A missing or unreadable row never lowers the floor.
  SELECT GREATEST(COALESCE((SELECT p.chip_dump_min_chips FROM public.ca_promo_only_policy p WHERE p.id), 20), 20)
$function$;
REVOKE ALL ON FUNCTION public.fn_ca_chip_dump_min_chips() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_chip_dump_min_chips() TO service_role;

CREATE FUNCTION public.fn_ca_is_chip_dump(p_amount numeric, p_from uuid, p_to uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  -- Dan 2026-12-25: nothing under 20 chips, ever. Dan 2026-12-22: nothing with a Horse in it.
  SELECT COALESCE(p_amount, 0) >= public.fn_ca_chip_dump_min_chips()
     AND NOT EXISTS (SELECT 1 FROM public.profiles h WHERE h.id IN (p_from, p_to) AND h.is_horse)
     -- Dan 2026-10: anti-cheat never flags his test accounts, the platform account or an admin.
     AND NOT COALESCE(public.fn_anti_cheat_is_staff(p_from), false)
     AND NOT COALESCE(public.fn_anti_cheat_is_staff(p_to), false)
$function$;
REVOKE ALL ON FUNCTION public.fn_ca_is_chip_dump(numeric, uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_is_chip_dump(numeric, uuid, uuid) TO service_role;

-- What was sent about each case, and what the owner decided when it was a dump.
CREATE TABLE public.ca_chip_dump_alerts (
  case_id uuid PRIMARY KEY REFERENCES public.ca_promo_integrity_cases(id),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'delivered')),
  attempts integer NOT NULL DEFAULT 0,
  last_error text,
  conversation_id uuid,
  message_id uuid,
  push_outbox_id uuid,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  delivered_at timestamptz
);
CREATE INDEX ca_chip_dump_alerts_pending ON public.ca_chip_dump_alerts (created_at) WHERE status = 'pending';
ALTER TABLE public.ca_chip_dump_alerts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.ca_chip_dump_alerts FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.ca_chip_dump_alerts TO service_role;

CREATE TABLE public.ca_chip_dump_confirmations (
  case_id uuid PRIMARY KEY REFERENCES public.ca_promo_integrity_cases(id),
  confirmed_by uuid NOT NULL,
  note text NOT NULL CHECK (length(btrim(note)) BETWEEN 1 AND 500),
  confirmed_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
ALTER TABLE public.ca_chip_dump_confirmations ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.ca_chip_dump_confirmations FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.ca_chip_dump_confirmations TO service_role;

CREATE FUNCTION public.fn_ca_may_review_chip_dump(p_club uuid, p_user uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT p_user IS NOT NULL AND (
    EXISTS (SELECT 1 FROM public.club_members m
             WHERE m.club_id = p_club AND m.user_id = p_user AND m.role IN ('owner', 'co_owner', 'admin'))
    -- The person every flag is sent to can always act on it.
    OR EXISTS (SELECT 1 FROM public.bug_report_routing r WHERE r.id AND r.recipient_user_id = p_user))
$function$;
REVOKE ALL ON FUNCTION public.fn_ca_may_review_chip_dump(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_may_review_chip_dump(uuid, uuid) TO service_role;

CREATE FUNCTION public.fn_ca_chip_dump_held_by(p_case uuid, p_user uuid)
 RETURNS numeric
 LANGUAGE sql
 STABLE
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT COALESCE(sum(c.amount), 0) FROM public.ca_promo_integrity_custody c
   WHERE c.case_id = p_case AND (p_user IS NULL OR c.user_id = p_user)
$function$;
REVOKE ALL ON FUNCTION public.fn_ca_chip_dump_held_by(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_chip_dump_held_by(uuid, uuid) TO service_role;

-- Sends one flag once. It waits for no lock longer than a quarter second,
-- because it can run as a hand commits.
CREATE FUNCTION public.fn_ca_chip_dump_alert_send(p_case uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
 SET lock_timeout TO '250ms'
AS $function$
DECLARE
  k public.ca_promo_integrity_cases%ROWTYPE;
  cfg public.bug_report_routing%ROWTYPE;
  v_status text; v_from text; v_to text; v_amount text; v_club text; v_table text;
  v_held numeric; v_message uuid; v_push uuid; v_push_status text; v_push_reason text;
  v_page text := '/hub/club-arena/chip-review/' || p_case::text;
BEGIN
  SELECT a.status INTO v_status FROM public.ca_chip_dump_alerts a WHERE a.case_id = p_case FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'chip_dump_alert_missing'; END IF;
  IF v_status = 'delivered' THEN RETURN true; END IF;
  SELECT * INTO STRICT k FROM public.ca_promo_integrity_cases WHERE id = p_case;
  SELECT * INTO cfg FROM public.bug_report_routing WHERE id;
  IF NOT FOUND OR cfg.conversation_id IS NULL THEN RAISE EXCEPTION 'chip_dump_alert_has_no_owner_conversation'; END IF;

  SELECT COALESCE(NULLIF(btrim(p.username), ''), 'Unknown Player') INTO v_from FROM public.profiles p WHERE p.id = k.source_user_id;
  SELECT COALESCE(NULLIF(btrim(p.username), ''), 'Unknown Player') INTO v_to FROM public.profiles p WHERE p.id = k.recipient_id;
  SELECT c.name INTO v_club FROM public.clubs c WHERE c.id = k.club_id;
  SELECT t.name INTO v_table FROM public.tables t WHERE t.id = NULLIF(k.evidence->'accepted_request'->>'table', '')::uuid;
  v_from := COALESCE(v_from, 'Unknown Player'); v_to := COALESCE(v_to, 'Unknown Player');
  v_amount := regexp_replace(to_char(k.amount, 'FM999999999990.00'), '\.00$', '');
  v_held := public.fn_ca_chip_dump_held_by(p_case, NULL);

  INSERT INTO public.social_messages (conversation_id, sender_id, content, message_type, media_metadata)
  VALUES (cfg.conversation_id, cfg.sender_user_id,
    'CRITICAL: Possible Chip Dump, Needs Your Review' || E'\n\n'
    || v_from || ' Lost ' || v_amount || ' Promo Chips To ' || v_to || E' In One Heads-Up Hand.\n'
    || 'Club: ' || COALESCE(v_club, 'Unknown') || E'\n'
    || 'Table: ' || COALESCE(v_table, 'Unknown') || E'\n'
    || 'When: ' || to_char(k.created_at AT TIME ZONE 'America/Chicago', 'Mon FMDD, FMHH12:MI AM') || E' Chicago\n'
    || 'Still On Hold: ' || regexp_replace(to_char(v_held, 'FM999999999990.00'), '\.00$', '') || E' Chips\n\n'
    || 'Release The Chips Or Confirm The Dump: https://smarter.poker' || v_page,
    'text',
    jsonb_build_object('kind', 'chip_dump_review', 'priority', 'critical', 'case_id', k.id, 'club_id', k.club_id,
      'hand_id', k.hand_id, 'source_user_id', k.source_user_id, 'recipient_id', k.recipient_id, 'amount', k.amount))
  RETURNING id INTO v_message;

  INSERT INTO public.push_outbox (recipient_user_id, title, body, url, event, tag, status, related_entity_id)
  VALUES (cfg.recipient_user_id, 'CRITICAL: Possible Chip Dump',
    v_from || ' Lost ' || v_amount || ' Promo Chips To ' || v_to || '. Review It Now.',
    v_page, 'chip_dump_review', 'chip_dump:' || k.id::text, 'pending', k.id)
  RETURNING id, status, failure_reason INTO v_push, v_push_status, v_push_reason;
  IF v_push_status IS DISTINCT FROM 'pending' THEN
    RAISE EXCEPTION 'chip_dump_push_refused_by_guard: % (%)', v_push_status, COALESCE(v_push_reason, 'no reason');
  END IF;

  -- The player hears it from us, not from a cashout that will not go through.
  v_held := public.fn_ca_chip_dump_held_by(p_case, k.recipient_id);
  IF v_held > 0 THEN
    INSERT INTO public.notifications (user_id, type, title, message, link, action_url, data)
    VALUES (k.recipient_id, 'promo_play_through', 'Some Of Your Chips Are Being Reviewed',
      regexp_replace(to_char(v_held, 'FM999999999990.00'), '\.00$', '')
        || ' Chips You Won In A Hand Are On Hold While We Review It. You Can Still Play With Them, But You Cannot Cash Them Out Until The Review Is Finished. We Will Tell You When It Is.',
      '/hub/club-arena/wallet?club=' || k.club_id::text, '/hub/club-arena/wallet?club=' || k.club_id::text,
      jsonb_build_object('event', 'source_review_opened', 'review_case_id', k.id, 'club_id', k.club_id, 'held_amount', v_held));
  END IF;

  UPDATE public.ca_chip_dump_alerts
     SET status = 'delivered', attempts = attempts + 1, last_error = NULL, conversation_id = cfg.conversation_id,
         message_id = v_message, push_outbox_id = v_push, delivered_at = clock_timestamp()
   WHERE case_id = p_case;
  RETURN true;
END;
$function$;
REVOKE ALL ON FUNCTION public.fn_ca_chip_dump_alert_send(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_chip_dump_alert_send(uuid) TO service_role;

-- Sends whatever could not be sent as its hand committed.
CREATE FUNCTION public.fn_ca_chip_dump_alert_drain(p_limit integer DEFAULT 20)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE v_case uuid; v_sent integer := 0; v_reviewed boolean;
BEGIN
  FOR v_case IN SELECT a.case_id FROM public.ca_chip_dump_alerts a WHERE a.status = 'pending'
                 ORDER BY a.created_at LIMIT GREATEST(1, LEAST(COALESCE(p_limit, 20), 100)) LOOP
    BEGIN
      PERFORM public.fn_ca_chip_dump_alert_send(v_case);
      v_sent := v_sent + 1;
    EXCEPTION WHEN OTHERS THEN
      UPDATE public.ca_chip_dump_alerts SET attempts = attempts + 1, last_error = left(SQLERRM, 500) WHERE case_id = v_case;
      PERFORM public.fn_ca_promo_step_failed('chip_dump_alert', SQLSTATE, SQLERRM);
    END;
  END LOOP;
  RETURN v_sent;
END;
$function$;
REVOKE ALL ON FUNCTION public.fn_ca_chip_dump_alert_drain(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_chip_dump_alert_drain(integer) TO service_role;

CREATE FUNCTION public.fn_ca_chip_dump_case_alert()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  IF NOT public.fn_ca_is_chip_dump(NEW.amount, NEW.source_user_id, NEW.recipient_id) THEN RETURN NULL; END IF;
  INSERT INTO public.ca_chip_dump_alerts (case_id) VALUES (NEW.id) ON CONFLICT DO NOTHING;
  BEGIN
    PERFORM public.fn_ca_chip_dump_alert_send(NEW.id);
  EXCEPTION WHEN OTHERS THEN
    -- The hand is worth more than the message. The row stays pending and the
    -- five minute clock sends it, and reports it if it still cannot.
    UPDATE public.ca_chip_dump_alerts SET attempts = attempts + 1, last_error = left(SQLERRM, 500) WHERE case_id = NEW.id;
  END;
  RETURN NULL;
END;
$function$;
REVOKE ALL ON FUNCTION public.fn_ca_chip_dump_case_alert() FROM PUBLIC, anon, authenticated, service_role;

-- At commit, so the held chips are already recorded and no lock is kept through the hand.
CREATE CONSTRAINT TRIGGER zz_chip_dump_case_alert
  AFTER INSERT ON public.ca_promo_integrity_cases
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION public.fn_ca_chip_dump_case_alert();

-- One case, for the page the message links to.
CREATE FUNCTION public.fn_ca_chip_dump_review(p_case uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  me uuid := auth.uid(); k public.ca_promo_integrity_cases%ROWTYPE;
  r public.ca_promo_integrity_releases%ROWTYPE; c public.ca_chip_dump_confirmations%ROWTYPE;
BEGIN
  IF me IS NULL THEN RETURN jsonb_build_object('success', false, 'error', 'Not Authenticated'); END IF;
  SELECT * INTO k FROM public.ca_promo_integrity_cases WHERE id = p_case;
  -- A stranger learns nothing, not even whether the case exists.
  IF NOT FOUND OR NOT public.fn_ca_may_review_chip_dump(k.club_id, me) THEN
    RETURN jsonb_build_object('success', false, 'error', 'This Review Is Not Available To You'); END IF;
  SELECT * INTO r FROM public.ca_promo_integrity_releases WHERE case_id = p_case;
  SELECT * INTO c FROM public.ca_chip_dump_confirmations WHERE case_id = p_case;
  RETURN jsonb_build_object('success', true, 'case_id', k.id, 'hand_id', k.hand_id, 'club_id', k.club_id,
    'club_name', (SELECT name FROM public.clubs WHERE id = k.club_id),
    'table_name', (SELECT t.name FROM public.tables t WHERE t.id = NULLIF(k.evidence->'accepted_request'->>'table', '')::uuid),
    'loser_id', k.source_user_id, 'loser', (SELECT username FROM public.profiles WHERE id = k.source_user_id),
    'winner_id', k.recipient_id, 'winner', (SELECT username FROM public.profiles WHERE id = k.recipient_id),
    'amount', k.amount, 'promo_before', (k.evidence->>'source_principal_before')::numeric,
    'promo_lost', (k.evidence->>'source_principal_lost')::numeric,
    'held', public.fn_ca_chip_dump_held_by(k.id, NULL), 'created_at', k.created_at,
    'status', CASE WHEN r.case_id IS NOT NULL THEN 'released' WHEN c.case_id IS NOT NULL THEN 'confirmed' ELSE 'pending' END,
    'decided_at', COALESCE(r.reviewed_at, c.confirmed_at),
    -- Hands these two played against each other that also moved promo chips.
    'between_them', (SELECT COALESCE(jsonb_agg(jsonb_build_object('case_id', o.id, 'created_at', o.created_at,
        'loser_id', o.source_user_id, 'amount', o.amount) ORDER BY o.created_at DESC), '[]'::jsonb)
      FROM (SELECT * FROM public.ca_promo_integrity_cases o1
             WHERE o1.id <> k.id AND o1.amount > 0 AND o1.created_at > k.created_at - interval '30 days'
               AND ((o1.source_user_id = k.source_user_id AND o1.recipient_id = k.recipient_id)
                 OR (o1.source_user_id = k.recipient_id AND o1.recipient_id = k.source_user_id))
             ORDER BY o1.created_at DESC LIMIT 10) o));
END;
$function$;
REVOKE ALL ON FUNCTION public.fn_ca_chip_dump_review(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_ca_chip_dump_review(uuid) TO authenticated, service_role;

CREATE FUNCTION public.fn_ca_chip_dump_confirm(p_case uuid, p_note text DEFAULT NULL)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE me uuid := auth.uid(); k public.ca_promo_integrity_cases%ROWTYPE;
  v_note text := left(COALESCE(NULLIF(btrim(p_note), ''), 'Confirmed Chip Dump'), 500); v_held numeric;
BEGIN
  IF me IS NULL THEN RETURN jsonb_build_object('success', false, 'error', 'Not Authenticated'); END IF;
  -- @lifecycle-exclusive-lock: this one case, the same row a release locks
  SELECT * INTO k FROM public.ca_promo_integrity_cases WHERE id = p_case FOR UPDATE;
  IF NOT FOUND OR NOT public.fn_ca_may_review_chip_dump(k.club_id, me) THEN
    RETURN jsonb_build_object('success', false, 'error', 'This Review Is Not Available To You'); END IF;
  IF EXISTS (SELECT 1 FROM public.ca_promo_integrity_releases WHERE case_id = p_case) THEN
    RETURN jsonb_build_object('success', false, 'error', 'These Chips Were Already Released'); END IF;
  IF EXISTS (SELECT 1 FROM public.ca_chip_dump_confirmations WHERE case_id = p_case) THEN
    RETURN jsonb_build_object('success', true, 'case_id', p_case, 'already_confirmed', true); END IF;
  INSERT INTO public.ca_chip_dump_confirmations (case_id, confirmed_by, note) VALUES (p_case, me, v_note);
  v_held := public.fn_ca_chip_dump_held_by(p_case, k.recipient_id);
  IF v_held > 0 AND NOT EXISTS (SELECT 1 FROM public.profiles h WHERE h.id = k.recipient_id AND h.is_horse) THEN
    INSERT INTO public.notifications (user_id, type, title, message, link, action_url, data)
    VALUES (k.recipient_id, 'promo_play_through', 'Your Chip Review Is Finished',
      regexp_replace(to_char(v_held, 'FM999999999990.00'), '\.00$', '')
        || ' Chips Stay On Hold And Cannot Be Cashed Out. Message Your Club If You Think This Is Wrong.',
      '/hub/club-arena/wallet?club=' || k.club_id::text, '/hub/club-arena/wallet?club=' || k.club_id::text,
      jsonb_build_object('event', 'source_review_confirmed', 'review_case_id', k.id, 'club_id', k.club_id, 'held_amount', v_held));
  END IF;
  RETURN jsonb_build_object('success', true, 'case_id', p_case, 'held', public.fn_ca_chip_dump_held_by(p_case, NULL));
END;
$function$;
REVOKE ALL ON FUNCTION public.fn_ca_chip_dump_confirm(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_ca_chip_dump_confirm(uuid, text) TO authenticated, service_role;

-- Every place that finds dumping, edited from its exact live body. Owner,
-- security, settings and grants stay.
DO $migration$
DECLARE
  v_edit record; v_fn regprocedure; v_def text; v_before jsonb; v_after jsonb;
BEGIN
  FOR v_edit IN SELECT * FROM (VALUES
    (1, 'public.fn_ca_promo_integrity_accept_hand(uuid,uuid,jsonb,jsonb,jsonb,numeric)', '7efab8d470f828f0aba226587a786128',
     $o$THEN LEAST(capacity,donation) ELSE 0 END;
$o$, $n$THEN LEAST(capacity,donation) ELSE 0 END;
   -- Under 20 chips, or with a Horse in it, is not a dump: no case and no hold.
   CONTINUE WHEN NOT public.fn_ca_is_chip_dump(exact_amount,fund.user_id,(s->>'user_id')::uuid);
$n$),
    (2, 'public.detect_chip_dump_v2(timestamptz,timestamptz,integer)', '90ba80d30df17d43833994a4a862f608',
     '       AND n.net_chips > 0', '       AND n.net_chips >= public.fn_ca_chip_dump_min_chips()'),
    (3, 'public.fn_ca_integrity_chip_dump_pairs(uuid,timestamptz,timestamptz,integer,integer)', 'ee5d5ce4c8daa93ba40b5df3e6e171b5',
     '       AND one_way_bb >= 40', E'       AND one_way_bb >= 40\n       AND one_way - back >= public.fn_ca_chip_dump_min_chips()'),
    (4, 'public.fn_ca_integrity_chip_dump_pairs(uuid,timestamptz,timestamptz,integer,integer)', NULL,
     '    HAVING count(*) >= 2', '    HAVING count(*) >= 2 AND sum(amount) >= public.fn_ca_chip_dump_min_chips()'),
    (5, 'public.fn_union_transfer_counts_as_dump(public.chip_transactions)', '5579bc296771baa1980907532f6ec4af',
     '  SELECT p_ct.from_user_id IS NOT NULL', E'  SELECT p_ct.amount >= public.fn_ca_chip_dump_min_chips()\n     AND p_ct.from_user_id IS NOT NULL'),
    (6, 'smarter_private.bankroll_challenge_has_chip_dumping(uuid)', '4234a5bfe5e4ca63f30f9ca644fe9e4e',
     '         AND c.amount > 0', '         AND c.amount >= public.fn_ca_chip_dump_min_chips()'),
    (7, 'public.fn_ca_promo_integrity_read(uuid,uuid)', 'a2a69354d11ee5060c7ac12b98b40ab9',
     $o$'reason','Promo Source Review'$o$,
     $n$'reason',CASE WHEN EXISTS(SELECT 1 FROM public.ca_chip_dump_confirmations y WHERE y.case_id=k.id) THEN 'Confirmed Chip Dump' ELSE 'Promo Source Review' END$n$),
    (8, 'public.fn_ca_promo_integrity_release(uuid,text)', 'f71c842920d9ff2ac975845e18eac6d2',
     $o$NOT EXISTS(SELECT 1 FROM public.club_members m WHERE m.club_id=k.club_id AND m.user_id=me
  AND m.role IN('owner','co_owner','admin'))$o$, 'NOT public.fn_ca_may_review_chip_dump(k.club_id,me)'),
    (9, 'public.fn_notify_overdue_cashouts(integer,integer)', 'fcdcf2b5295b53f97969b8aa63b9cd81',
     $o$    PERFORM public.fn_ca_promo_step_failed('job_watch', SQLSTATE, SQLERRM);
  END;
$o$, $n$    PERFORM public.fn_ca_promo_step_failed('job_watch', SQLSTATE, SQLERRM);
  END;

  -- And it sends any chip dump message that could not go out with its hand.
  BEGIN
    PERFORM public.fn_ca_chip_dump_alert_drain(20);
  EXCEPTION WHEN OTHERS THEN
    PERFORM public.fn_ca_promo_step_failed('chip_dump_alert', SQLSTATE, SQLERRM);
  END;
$n$)
  ) e(step, fn, preimage, old_text, new_text) ORDER BY step LOOP
    v_fn := v_edit.fn::regprocedure;
    v_def := pg_get_functiondef(v_fn);
    SELECT jsonb_build_array(pg_get_userbyid(p.proowner), p.prosecdef, p.provolatile, p.proacl::text, p.proconfig)
      INTO v_before FROM pg_proc p WHERE p.oid = v_fn;
    IF v_edit.preimage IS NOT NULL AND (SELECT md5(p.prosrc) FROM pg_proc p WHERE p.oid = v_fn) <> v_edit.preimage THEN
      RAISE EXCEPTION 'chip_dump_floor_preimage_refused: %', v_edit.fn;
    END IF;
    IF (length(v_def) - length(replace(v_def, v_edit.old_text, ''))) / length(v_edit.old_text) <> 1 THEN
      RAISE EXCEPTION 'chip_dump_floor_anchor_refused: % step %', v_edit.fn, v_edit.step;
    END IF;
    EXECUTE replace(v_def, v_edit.old_text, v_edit.new_text);
    SELECT jsonb_build_array(pg_get_userbyid(p.proowner), p.prosecdef, p.provolatile, p.proacl::text, p.proconfig)
      INTO v_after FROM pg_proc p WHERE p.oid = v_fn;
    IF v_after IS DISTINCT FROM v_before THEN
      RAISE EXCEPTION 'chip_dump_floor_identity_changed: %', v_edit.fn;
    END IF;
  END LOOP;
END
$migration$;

-- Dan 2026-12-25: release the 3.90. Every open case that is not a dump under the
-- rule goes the same way, through the same record a review writes.
WITH small AS MATERIALIZED (
  SELECT k.id FROM public.ca_promo_integrity_cases k
   WHERE NOT EXISTS (SELECT 1 FROM public.ca_promo_integrity_releases r WHERE r.case_id = k.id)
     AND NOT public.fn_ca_is_chip_dump(k.amount, k.source_user_id, k.recipient_id)
   ORDER BY k.id FOR UPDATE OF k
)
INSERT INTO public.ca_promo_integrity_releases (case_id, reviewed_by, reason, released_amount)
SELECT s.id, r.recipient_user_id,
       'Owner Rule 2026-12-25: Under 20 Chips, Or Against A Horse, Is Never A Chip Dump',
       public.fn_ca_chip_dump_held_by(s.id, NULL)
  FROM small s CROSS JOIN public.bug_report_routing r WHERE r.id;

-- The flags still open have never been sent. The next run of the clock sends them.
INSERT INTO public.ca_chip_dump_alerts (case_id)
SELECT k.id FROM public.ca_promo_integrity_cases k
 WHERE NOT EXISTS (SELECT 1 FROM public.ca_promo_integrity_releases r WHERE r.case_id = k.id)
ON CONFLICT DO NOTHING;

-- @probe-for: public.fn_ca_promo_integrity_accept_hand
-- @probe-for: public.fn_ca_promo_integrity_read
-- @probe-for: public.fn_ca_promo_integrity_release
-- @probe-for: public.fn_ca_chip_dump_review
-- @probe-for: public.fn_ca_chip_dump_confirm
-- @probe-for: public.fn_ca_chip_dump_alert_drain
-- @probe-for: public.fn_ca_chip_dump_alert_send
-- @probe-for: public.fn_ca_is_chip_dump
-- @probe-for: public.fn_ca_chip_dump_min_chips
-- @probe-for: public.fn_ca_may_review_chip_dump
-- @probe-for: public.fn_ca_chip_dump_held_by
-- @probe-exempt: public.fn_ca_chip_dump_case_alert: it answers only to the insert of a case, which no probe may write; tests/a-chip-dump-under-20-is-never-flagged.law.test.ts plays it on PostgreSQL
-- @probe-exempt: public.detect_chip_dump_v2: running it moves the live scan mark; the law test pins the edit and the body is unchanged beyond it
-- @probe-exempt: public.fn_notify_overdue_cashouts: running it sends real payout notices; the drain it gained is probed above
DO $probe$
BEGIN
  IF public.fn_ca_chip_dump_min_chips() < 20 OR public.fn_ca_is_chip_dump(19.99, gen_random_uuid(), gen_random_uuid())
     OR NOT public.fn_ca_is_chip_dump(20, gen_random_uuid(), gen_random_uuid()) THEN
    RAISE EXCEPTION 'probe_chip_dump_floor_is_wrong';
  END IF;
  -- No promo chips at a table that does not exist: the door returns.
  PERFORM public.fn_ca_promo_integrity_accept_hand(gen_random_uuid(), gen_random_uuid(), '[]'::jsonb, '{}'::jsonb, '{}'::jsonb, 0);
  PERFORM public.fn_ca_promo_integrity_read(gen_random_uuid(), NULL);
  PERFORM public.fn_ca_promo_integrity_release(gen_random_uuid(), 'probe');
  PERFORM public.fn_ca_chip_dump_review(gen_random_uuid());
  PERFORM public.fn_ca_chip_dump_confirm(gen_random_uuid());
  PERFORM public.fn_ca_may_review_chip_dump(gen_random_uuid(), gen_random_uuid());
  IF public.fn_ca_chip_dump_held_by(gen_random_uuid(), NULL) <> 0 THEN RAISE EXCEPTION 'probe_held_by_is_wrong'; END IF;
  -- The real first message, written and taken back.
  -- Called by itself, because the drain catches what a send refuses.
  PERFORM public.fn_ca_chip_dump_alert_send(a.case_id) FROM public.ca_chip_dump_alerts a;
  PERFORM public.fn_ca_chip_dump_alert_drain(1);
  BEGIN
    PERFORM public.fn_ca_chip_dump_alert_send(gen_random_uuid());
    RAISE EXCEPTION 'probe_send_accepted_a_case_that_is_not_there';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'chip_dump_alert_missing' THEN RAISE; END IF;
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
