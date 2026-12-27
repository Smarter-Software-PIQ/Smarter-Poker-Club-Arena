-- 20261227013435_confirmed_chip_dump_official_player_notices
--
-- Reserved by scripts/new-migration.mjs on 2026-12-27 01:34:35 UTC.
--
-- Dan, 2026-12-25 / 2026-12-26:
--   "I've confirmed the chip dump, send notifications to both players through
--    the smarter.poker official account"
--   "ONCE YOU ARE COMPLETED AND VERIFIED THAT EVERY SINGLE FIX WAS HARD CODED
--    AND FIXED (WITHOUT PATCHES) YOU NEED TO GO BACK THROUGH EACH ONE, FIGURE
--    OUT WHY IT BROKE AND HOW. THEN HARDEN EACH AND EVERY ONE OF THE ISSUES
--    THAT YOU FIXED SO THEY CAN'T BREAK OR REGRESS AGAIN!"
--
-- WHY THIS BROKE
-- 1. public.fn_ca_chip_dump_confirm(uuid, text) only inserted a single bell
--    notification for k.recipient_id when fn_ca_chip_dump_held_by(p_case,
--    k.recipient_id) > 0. On production case ab1db8c4-7ba8-4b56-b1cf-e1b02c4ade6e
--    (Shawn954 -> hbre3zy, 22.69 promo chips), hbre3zy had already moved the
--    remaining 1.50 held lot onto another position (winner_held_now = 0.00,
--    total_held_now = 1.50), so confirming the dump notified NEITHER player.
-- 2. Even when recipient_id still held > 0 chips, fn_ca_chip_dump_confirm never
--    notified k.source_user_id (the chip dumper) and never sent a direct
--    Messenger notice from Smarter.Poker Official (2d1cd6c3-5700-4af9-a271-d4863fdab20d),
--    even though confirming a dump permanently bars BOTH source_user_id and
--    recipient_id from Free Signup / Promotional Chips and the Bankroll Challenge.
--
-- WHAT THIS CHANGES
-- 1. Adds public.fn_ca_chip_dump_notify_confirmed_players(p_case uuid)
--    (SECURITY DEFINER, service_role only), which resolves the canonical
--    Smarter.Poker Official sender (invoice_reminder_settings.system_sender_id,
--    falling back to bug_report_routing.sender_user_id), opens or reuses each
--    non-Horse player's direct 1-on-1 main-inbox Messenger thread
--    (is_group = false, is_request = false), sends an idempotent official
--    Messenger notice via fn_send_message_once keyed by
--    md5('chip-dump-confirmed-official:' || case_id || ':' || user_id)::uuid,
--    and inserts an idempotent in-app bell notification (actor_id = official
--    sender, linked to the Messenger thread, mirrored to push_outbox) for BOTH
--    source_user_id and recipient_id regardless of current per-user held balance.
-- 2. Wires public.fn_ca_chip_dump_confirm(uuid, text) to invoke
--    public.fn_ca_chip_dump_notify_confirmed_players(p_case) atomically when a
--    chip dump is confirmed, and backfills any confirmed case in
--    public.ca_chip_dump_confirmations idempotently on install.
--
-- REFUSED AT INSTALL 2026-12-27 01:22 Chicago (23505, nothing applied), then
-- edited in place: both players of case ab1db8c4 had been sent the notice by hand
-- on 2026-12-25 21:14 Chicago under this same request key with other punctuation.
-- A delivered notice is now recognised by its receipt.
--
-- @replaces-md5: public.fn_ca_chip_dump_confirm(uuid,text)=ac46a5ea0b7f22d3812f668f5cd51470
-- @live-proof: to_regprocedure('public.fn_ca_chip_dump_notify_confirmed_players(uuid)') IS NOT NULL AND position('fn_ca_chip_dump_notify_confirmed_players' in pg_get_functiondef('public.fn_ca_chip_dump_confirm(uuid,text)'::regprocedure)) > 0

BEGIN;

SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $precheck$
BEGIN
  IF (SELECT md5(p.prosrc) FROM pg_proc p WHERE p.oid = 'public.fn_ca_chip_dump_confirm(uuid,text)'::regprocedure)
     <> 'ac46a5ea0b7f22d3812f668f5cd51470' THEN
    RAISE EXCEPTION 'chip_dump_confirm_preimage_refused: public.fn_ca_chip_dump_confirm(uuid,text)';
  END IF;
END
$precheck$;

CREATE OR REPLACE FUNCTION public.fn_ca_chip_dump_notify_confirmed_players(p_case uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  k public.ca_promo_integrity_cases%ROWTYPE;
  v_sender uuid;
  v_club_name text := 'Club Arena';
  v_table_name text := 'Cash Table';
  v_hand_no bigint;
  v_loser_name text := 'Player';
  v_winner_name text := 'Player';
  v_amount_txt text;
  v_when_txt text;
  v_has_conv boolean := to_regclass('public.social_conversations') IS NOT NULL
                        AND to_regclass('public.social_conversation_participants') IS NOT NULL;
  v_has_blocked boolean := to_regclass('public.messenger_blocked') IS NOT NULL;
  v_has_send_once boolean;
  v_has_notif_actor boolean;
  v_has_notif_is_read boolean;
  v_has_push_mirror boolean;
  rec record;
  v_user_held numeric;
  v_held_sentence text;
  v_dm_body text;
  v_bell_body text;
  v_conv uuid;
  v_req uuid;
  v_meta jsonb;
  v_send jsonb;
  v_msg_id uuid;
  v_notif_id uuid;
  v_url text;
  v_notif_data jsonb;
  v_notified integer := 0;
BEGIN
  IF p_case IS NULL THEN
    RETURN jsonb_build_object('notified', 0, 'reason', 'null_case');
  END IF;

  SELECT * INTO k FROM public.ca_promo_integrity_cases WHERE id = p_case;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('notified', 0, 'reason', 'case_not_found');
  END IF;

  IF NOT EXISTS (SELECT 1 FROM public.ca_chip_dump_confirmations c WHERE c.case_id = p_case) THEN
    RETURN jsonb_build_object('notified', 0, 'reason', 'case_not_confirmed');
  END IF;

  IF to_regclass('public.invoice_reminder_settings') IS NOT NULL THEN
    EXECUTE 'SELECT s.system_sender_id FROM public.invoice_reminder_settings s WHERE s.id LIMIT 1'
      INTO v_sender;
  END IF;
  IF v_sender IS NULL AND to_regclass('public.bug_report_routing') IS NOT NULL THEN
    SELECT r.sender_user_id INTO v_sender FROM public.bug_report_routing r WHERE r.id LIMIT 1;
  END IF;

  SELECT COALESCE(NULLIF(btrim(c.name), ''), 'Club Arena')
    INTO v_club_name FROM public.clubs c WHERE c.id = k.club_id;
  v_club_name := COALESCE(v_club_name, 'Club Arena');

  SELECT COALESCE(NULLIF(btrim(t.name), ''), 'Table')
    INTO v_table_name
    FROM public.tables t
   WHERE t.id = NULLIF(k.evidence->'accepted_request'->>'table', '')::uuid;
  v_table_name := COALESCE(v_table_name, 'Table');

  IF k.hand_id IS NOT NULL AND to_regclass('public.hand_history') IS NOT NULL THEN
    EXECUTE 'SELECT h.hand_number FROM public.hand_history h WHERE h.id = $1'
      INTO v_hand_no USING k.hand_id;
  END IF;

  SELECT COALESCE(NULLIF(btrim(p.username), ''), 'Player')
    INTO v_loser_name FROM public.profiles p WHERE p.id = k.source_user_id;
  SELECT COALESCE(NULLIF(btrim(p.username), ''), 'Player')
    INTO v_winner_name FROM public.profiles p WHERE p.id = k.recipient_id;
  v_loser_name := COALESCE(v_loser_name, 'Player');
  v_winner_name := COALESCE(v_winner_name, 'Player');

  v_amount_txt := regexp_replace(to_char(k.amount, 'FM999999999990.00'), '\.00$', '');
  v_when_txt := to_char(k.created_at AT TIME ZONE 'America/Chicago', 'Mon FMDD, FMHH12:MI AM') || ' Chicago';

  SELECT EXISTS (
    SELECT 1
      FROM pg_proc p
      JOIN pg_namespace ns ON ns.oid = p.pronamespace
     WHERE ns.nspname = 'public'
       AND p.proname = 'fn_send_message_once'
       AND p.pronargs = 6
  ) INTO v_has_send_once;

  SELECT EXISTS (
    SELECT 1 FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = 'notifications' AND column_name = 'actor_id'
  ) INTO v_has_notif_actor;

  SELECT EXISTS (
    SELECT 1 FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = 'notifications' AND column_name = 'is_read'
  ) INTO v_has_notif_is_read;

  SELECT EXISTS (
    SELECT 1 FROM pg_trigger
     WHERE tgrelid = 'public.notifications'::regclass
       AND tgname = 'trg_mirror_notification_to_push_outbox'
       AND NOT tgisinternal
  ) INTO v_has_push_mirror;

  FOR rec IN
    SELECT DISTINCT ON (t.user_id) t.user_id, t.role, t.counterpart_name, t.verb_phrase
      FROM (
        VALUES
          (k.source_user_id, 'source'::text, v_winner_name, 'Transferred To ' || v_winner_name),
          (k.recipient_id, 'recipient'::text, v_loser_name, 'Received From ' || v_loser_name)
      ) AS t(user_id, role, counterpart_name, verb_phrase)
     WHERE t.user_id IS NOT NULL
     ORDER BY t.user_id, (t.role = 'source') DESC
  LOOP
    CONTINUE WHEN v_sender IS NOT NULL AND rec.user_id = v_sender;
    CONTINUE WHEN EXISTS (
      SELECT 1 FROM public.profiles hp WHERE hp.id = rec.user_id AND COALESCE(hp.is_horse, false)
    );

    v_user_held := COALESCE(public.fn_ca_chip_dump_held_by(p_case, rec.user_id), 0);
    IF v_user_held > 0 THEN
      v_held_sentence := regexp_replace(to_char(v_user_held, 'FM999999999990.00'), '\.00$', '')
        || ' Chips Stay On Hold And Cannot Be Cashed Out';
    ELSE
      v_held_sentence := 'Any Held Chips Stay On Hold And Cannot Be Cashed Out';
    END IF;

    v_dm_body :=
      'OFFICIAL NOTICE: Confirmed Promo Chip Dump' || E'\n\n'
      || CASE WHEN v_hand_no IS NOT NULL THEN 'Hand #' || v_hand_no::text || ' At ' ELSE 'A Hand At ' END
      || v_club_name
      || ' (' || v_table_name || ', ' || v_when_txt || ') Involved '
      || v_amount_txt || ' Promo Chips ' || rec.verb_phrase
      || ' And Has Been Confirmed As A Promo Chip Dump Following Integrity Review.' || E'\n\n'
      || 'Under Smarter.Poker Integrity Rules:' || E'\n'
      || '- Any Remaining Chips Held From This Case Stay Permanently On Hold And Cannot Be Cashed Out.' || E'\n'
      || '- Your Account Is Permanently Ineligible For Free Signup / Promotional Chips And The Bankroll Challenge.' || E'\n\n'
      || 'If You Believe This Determination Was Made In Error, Reply Here Or Contact Your Club Management For Review.';

    v_bell_body :=
      'Your ' || v_amount_txt || ' Promo Chip Hand With ' || rec.counterpart_name
      || ' At ' || v_club_name || ' Was Confirmed As A Chip Dump. '
      || v_held_sentence
      || ', And Your Account Is No Longer Eligible For Signup Promo Chips Or The Bankroll Challenge. '
      || 'Open Messenger To Read The Full Notice From Smarter.Poker Official.';

    v_conv := NULL;
    v_msg_id := NULL;
    v_meta := jsonb_build_object(
      'kind', 'chip_dump_confirmed_notice',
      'case_id', k.id,
      'club_id', k.club_id,
      'hand_id', k.hand_id,
      'role', rec.role,
      'amount', k.amount
    );

    IF v_sender IS NOT NULL THEN
      IF v_has_conv THEN
        PERFORM pg_advisory_xact_lock(hashtextextended(
          'club-welcome-pair:' || least(v_sender::text, rec.user_id::text) || ':' || greatest(v_sender::text, rec.user_id::text),
          0
        ));

        EXECUTE $q$
          SELECT c.id
            FROM public.social_conversations c
            JOIN public.social_conversation_participants self
              ON self.conversation_id = c.id AND self.user_id = $1
            JOIN public.social_conversation_participants member
              ON member.conversation_id = c.id AND member.user_id = $2
           WHERE NOT c.is_group
             AND NOT COALESCE(c.is_request, false)
             AND c.context_entity_id IS NULL
             AND self.context_entity_id IS NULL
             AND member.context_entity_id IS NULL
             AND (SELECT count(*) FROM public.social_conversation_participants p WHERE p.conversation_id = c.id) = 2
           ORDER BY c.created_at, c.id
           LIMIT 1
           FOR UPDATE OF c
        $q$ INTO v_conv USING v_sender, rec.user_id;

        IF v_conv IS NULL THEN
          EXECUTE 'INSERT INTO public.social_conversations (is_group, is_request) VALUES (false, false) RETURNING id'
            INTO v_conv;
          EXECUTE 'INSERT INTO public.social_conversation_participants (conversation_id, user_id) VALUES ($1, $2), ($1, $3)'
            USING v_conv, v_sender, rec.user_id;
        END IF;
      ELSE
        v_conv := md5('chip-dump-official-conv:' || v_sender::text || ':' || rec.user_id::text)::uuid;
      END IF;

      v_req := md5('chip-dump-confirmed-official:' || p_case::text || ':' || rec.user_id::text)::uuid;

      IF NOT v_has_blocked OR NOT EXISTS (
        SELECT 1 FROM public.messenger_blocked b
         WHERE (b.blocker_id = rec.user_id AND b.blocked_id = v_sender)
            OR (b.blocker_id = v_sender AND b.blocked_id = rec.user_id)
      ) THEN
        IF v_has_send_once AND v_has_conv THEN
          -- One notice per case and player, whatever its wording. The body
          -- carries names that can change, and fn_send_message_once refuses the
          -- same request with other text (23505), so a delivered notice is
          -- found by its receipt and never offered again.
          SELECT r.message_id INTO v_msg_id
            FROM public.messenger_send_requests r
           WHERE r.sender_id = v_sender AND r.request_id = v_req;
          IF v_msg_id IS NULL THEN
            v_send := public.fn_send_message_once(
              v_conv, v_sender, v_req, v_dm_body, 'system'::text, v_meta
            );
            v_msg_id := (v_send->>'message_id')::uuid;
          END IF;
        ELSIF to_regclass('public.social_messages') IS NOT NULL THEN
          SELECT m.id INTO v_msg_id
            FROM public.social_messages m
           WHERE m.conversation_id = v_conv
             AND m.sender_id = v_sender
             AND m.media_metadata->>'kind' = 'chip_dump_confirmed_notice'
             AND m.media_metadata->>'case_id' = k.id::text
             AND m.media_metadata->>'role' = rec.role
           LIMIT 1;
          IF v_msg_id IS NULL THEN
            INSERT INTO public.social_messages (conversation_id, sender_id, content, message_type, media_metadata)
            VALUES (v_conv, v_sender, v_dm_body, 'system', v_meta)
            RETURNING id INTO v_msg_id;
          END IF;
        END IF;
      END IF;
    END IF;

    v_notif_id := md5('chip-dump-confirmed-notif:' || p_case::text || ':' || rec.user_id::text)::uuid;
    v_url := CASE WHEN v_conv IS NOT NULL THEN '/hub/messenger?c=' || v_conv::text
                  ELSE '/hub/club-arena/wallet?club=' || k.club_id::text END;
    v_notif_data := jsonb_build_object(
      'event', 'source_review_confirmed',
      'review_case_id', k.id,
      'club_id', k.club_id,
      'hand_id', k.hand_id,
      'role', rec.role,
      'amount', k.amount,
      'held_amount', v_user_held,
      'senderId', v_sender,
      'conversationId', v_conv,
      'conversation_id', v_conv,
      'message_id', v_msg_id
    );

    IF NOT EXISTS (
      SELECT 1 FROM public.notifications n
       WHERE n.id = v_notif_id
          OR (n.user_id = rec.user_id
              AND n.data->>'event' = 'source_review_confirmed'
              AND n.data->>'review_case_id' = k.id::text)
    ) THEN
      IF v_has_notif_actor AND v_has_notif_is_read THEN
        EXECUTE $q$
          INSERT INTO public.notifications (
            id, user_id, actor_id, type, title, message, link, action_url, read, is_read, data
          )
          VALUES ($1, $2, $3, 'promo_play_through', 'Official Notice: Confirmed Promo Chip Dump', $4, $5, $5, false, false, $6)
        $q$ USING v_notif_id, rec.user_id, v_sender, v_bell_body, v_url, v_notif_data;
      ELSE
        INSERT INTO public.notifications (id, user_id, type, title, message, link, action_url, data)
        VALUES (
          v_notif_id,
          rec.user_id,
          'promo_play_through',
          'Official Notice: Confirmed Promo Chip Dump',
          v_bell_body,
          v_url,
          v_url,
          v_notif_data
        );
      END IF;
    END IF;

    IF NOT v_has_push_mirror AND to_regclass('public.push_outbox') IS NOT NULL THEN
      INSERT INTO public.push_outbox (
        id, recipient_user_id, title, body, url, event, tag, status, related_entity_id
      )
      SELECT
        v_notif_id,
        rec.user_id,
        'Official Notice: Confirmed Promo Chip Dump',
        left(v_bell_body, 500),
        v_url,
        'promo_play_through',
        'promo_play_through:' || COALESCE(v_conv::text, v_notif_id::text),
        'pending',
        v_notif_id
      WHERE NOT EXISTS (
        SELECT 1 FROM public.push_outbox o WHERE o.id = v_notif_id OR o.related_entity_id = v_notif_id
      );
    END IF;

    v_notified := v_notified + 1;
  END LOOP;

  RETURN jsonb_build_object(
    'notified', v_notified,
    'sender_id', v_sender,
    'case_id', k.id
  );
END;
$function$;
REVOKE ALL ON FUNCTION public.fn_ca_chip_dump_notify_confirmed_players(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_chip_dump_notify_confirmed_players(uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.fn_ca_chip_dump_confirm(p_case uuid, p_note text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  me uuid := auth.uid();
  k public.ca_promo_integrity_cases%ROWTYPE;
  v_note text := left(COALESCE(NULLIF(btrim(p_note), ''), 'Confirmed Chip Dump'), 500);
  v_notify jsonb;
BEGIN
  IF me IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Not Authenticated');
  END IF;
  -- @lifecycle-exclusive-lock: this one case, the same row a release locks
  SELECT * INTO k FROM public.ca_promo_integrity_cases WHERE id = p_case FOR UPDATE;
  IF NOT FOUND OR NOT public.fn_ca_may_review_chip_dump(k.club_id, me) THEN
    RETURN jsonb_build_object('success', false, 'error', 'This Review Is Not Available To You');
  END IF;
  IF EXISTS (SELECT 1 FROM public.ca_promo_integrity_releases WHERE case_id = p_case) THEN
    RETURN jsonb_build_object('success', false, 'error', 'These Chips Were Already Released');
  END IF;
  IF EXISTS (SELECT 1 FROM public.ca_chip_dump_confirmations WHERE case_id = p_case) THEN
    PERFORM public.fn_ca_chip_dump_notify_confirmed_players(p_case);
    RETURN jsonb_build_object('success', true, 'case_id', p_case, 'already_confirmed', true);
  END IF;

  INSERT INTO public.ca_chip_dump_confirmations (case_id, confirmed_by, note)
  VALUES (p_case, me, v_note);

  v_notify := public.fn_ca_chip_dump_notify_confirmed_players(p_case);

  RETURN jsonb_build_object(
    'success', true,
    'case_id', p_case,
    'held', public.fn_ca_chip_dump_held_by(p_case, NULL),
    'notified_players', COALESCE((v_notify->>'notified')::integer, 0)
  );
END;
$function$;
REVOKE ALL ON FUNCTION public.fn_ca_chip_dump_confirm(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_ca_chip_dump_confirm(uuid, text) TO authenticated, service_role;

-- Idempotent backfill for any already-confirmed chip dump case.
SELECT public.fn_ca_chip_dump_notify_confirmed_players(c.case_id)
  FROM public.ca_chip_dump_confirmations c;

-- @probe-for: public.fn_ca_chip_dump_notify_confirmed_players
-- @probe-for: public.fn_ca_chip_dump_confirm
DO $probe$
DECLARE
  v_res jsonb;
BEGIN
  v_res := public.fn_ca_chip_dump_notify_confirmed_players(gen_random_uuid());
  IF COALESCE((v_res->>'notified')::integer, -1) <> 0 THEN
    RAISE EXCEPTION 'probe_missing_case_must_notify_zero';
  END IF;
  v_res := public.fn_ca_chip_dump_confirm(gen_random_uuid(), 'probe');
  IF COALESCE((v_res->>'success')::boolean, true) IS DISTINCT FROM false THEN
    RAISE EXCEPTION 'probe_unauthenticated_confirm_must_refuse';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
