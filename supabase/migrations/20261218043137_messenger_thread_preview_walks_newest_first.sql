-- 20261218043137_messenger_thread_preview_walks_newest_first.sql
-- @live-proof: position('second pass 2026-12-18' in pg_get_functiondef('public.fn_messenger_accounting_threads(uuid,uuid[])'::regprocedure)) > 0
--
-- SECOND PASS ON 20261218001243 (incidents 7c5dcaa6, f38f05ca). That file cut
-- the poll from p50 2,394 ms to 348 ms in production, but one viewer's
-- 584-message threads still cost 1.9-2.5 s: every message there is visible, and
-- Postgres computed the visibility column of the preview lateral for every row
-- before the ORDER BY ... LIMIT 1 sort, and the recipient check's visibility
-- qual was pushed down onto the thread's message scan (956 ms to find no row
-- delivered to the viewer). Every question now selects its candidate rows with
-- plain SQL and walks them, calling the visibility functions only on those and
-- returning at the first answer. Proved on production against the live body:
-- 435 viewer/conversation pairs, 0 differing rows, 13.8 s -> 1.26 s in total,
-- worst pair 1,912 ms -> 183 ms. Same signature, guards, grants and answers.
BEGIN;
SET LOCAL lock_timeout = '3s';

CREATE OR REPLACE FUNCTION public.fn_messenger_accounting_threads(p_user_id uuid, p_conversation_ids uuid[])
 RETURNS TABLE(conversation_id uuid, recipient_visible boolean, last_message_preview text, last_message_at timestamp with time zone)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_conv uuid;
  v_msg record;
  v_vis boolean;
BEGIN
 IF p_user_id IS NULL OR p_conversation_ids IS NULL OR cardinality(p_conversation_ids)>200 THEN
  RAISE EXCEPTION 'invalid_accounting_thread_request' USING ERRCODE='22023'; END IF;
 IF NOT public.fn_caller_is_engine() AND (auth.uid() IS NULL OR auth.uid()<>p_user_id) THEN
  RAISE EXCEPTION 'accounting_threads_not_authorised' USING ERRCODE='42501'; END IF;
 /* EACH QUESTION STOPS AT ITS NEWEST ANSWER (2026-12-17, second pass 2026-12-18).
    The body used to evaluate fn_messenger_message_visible_to (and the legacy
    correction identity) for every statement, delivery and message of a thread:
    1.9 to 3.0 s for one long thread, polled every 20 s by the World Hub inbox,
    which held PostgREST connections long enough to delay cash deals.
    The first pass kept the preview as ORDER BY ... LIMIT 1 over a lateral that
    called the visibility function; Postgres computed that column for every row
    before the sort, so a thread whose messages were all visible still paid for
    all of them (2.5 s for a 584-message thread). The preview is therefore an
    explicit newest-first walk that returns at its first answer. A row that
    cannot be visible is passed over with index reads before any function call:
    every delivery of the message carries an invoice addressed to an agent or
    player with no immediate delivery of that invoice to this viewer. That is
    false for fn_messenger_message_visible_to (fn_messenger_invoice_visible_to
    requires such a delivery) and for fn_accounting_correction_legacy_identity
    (it requires this message delivered to this viewer, which is such a
    delivery), so the answers are unchanged; only what they cost. */
 FOR v_conv IN
   SELECT c.conversation_id
     FROM public.accounting_conversations c
     JOIN public.social_conversation_participants p
       ON p.conversation_id = c.conversation_id
      AND p.user_id = p_user_id
    WHERE c.conversation_id = ANY(p_conversation_ids)
      AND (c.sender_id = p_user_id OR c.recipient_id = p_user_id)
 LOOP
   conversation_id := v_conv;
   /* The two recipient questions select their candidate rows with plain SQL
      first and call the visibility functions only on those, stopping at the
      first answer: a qual that names only the message was pushed down onto the
      thread's message scan, which called the function on every message of a
      584-message thread to find that none was delivered to this viewer
      (956 ms, 2026-12-18). */
   recipient_visible := false;
   FOR v_msg IN
     SELECT sm.id, sm.message_type
       FROM smarter_private.weekly_agent_statements s
       JOIN public.social_messages sm ON sm.id = s.message_id
      WHERE s.agent_user_id = p_user_id
        AND sm.conversation_id = v_conv
        AND NOT EXISTS (SELECT 1 FROM public.messenger_hidden_messages h
                         WHERE h.user_id = p_user_id AND h.message_id = sm.id)
   LOOP
     IF public.fn_messenger_message_visible_to(v_msg.id, p_user_id) THEN
       recipient_visible := true; EXIT;
     END IF;
   END LOOP;
   IF NOT recipient_visible THEN
     FOR v_msg IN
       SELECT m.id, m.message_type
         FROM public.accounting_invoice_deliveries d
         JOIN public.social_messages m ON m.id = d.message_id
        WHERE d.recipient_id = p_user_id
          AND d.delivery_mode = 'immediate'
          AND m.conversation_id = v_conv
          AND COALESCE(m.is_deleted, false) = false
     LOOP
       IF public.fn_messenger_message_visible_to(v_msg.id, p_user_id)
          OR (v_msg.message_type = 'invoice'
              AND public.fn_accounting_correction_legacy_identity(v_msg.id, p_user_id) IS NOT NULL) THEN
         recipient_visible := true; EXIT;
       END IF;
     END LOOP;
   END IF;
   last_message_preview := NULL;
   last_message_at := NULL;
   FOR v_msg IN
     SELECT m.id, m.content, m.created_at, m.message_type
       FROM public.social_messages m
       LEFT JOIN public.accounting_invoice_deliveries d ON d.message_id = m.id
      WHERE m.conversation_id = v_conv
        AND COALESCE(m.is_deleted, false) = false
        AND COALESCE(d.delivery_mode, 'immediate') <> 'weekly_detail'
      ORDER BY m.created_at DESC, m.id DESC
   LOOP
     CONTINUE WHEN EXISTS (SELECT 1 FROM public.accounting_invoice_deliveries d0 WHERE d0.message_id = v_msg.id)
       AND NOT EXISTS (
         SELECT 1 FROM public.accounting_invoice_deliveries d1
           LEFT JOIN public.settlement_invoices i1 ON i1.id = d1.invoice_id
          WHERE d1.message_id = v_msg.id
            AND (d1.invoice_id IS NULL OR i1.id IS NULL OR i1.to_entity_type IS NULL
                 OR i1.to_entity_type NOT IN ('agent','player')
                 OR EXISTS (SELECT 1 FROM public.accounting_invoice_deliveries d2
                             WHERE d2.invoice_id = d1.invoice_id AND d2.recipient_id = p_user_id
                               AND d2.delivery_mode = 'immediate')));
     v_vis := COALESCE(public.fn_messenger_message_visible_to(v_msg.id, p_user_id), false);
     IF v_vis THEN
       last_message_preview := v_msg.content;
       last_message_at := v_msg.created_at;
       EXIT;
     ELSIF v_msg.message_type = 'invoice'
       AND public.fn_accounting_correction_legacy_identity(v_msg.id, p_user_id) IS NOT NULL THEN
       last_message_preview := 'Correction receipt unavailable.';
       last_message_at := v_msg.created_at;
       EXIT;
     END IF;
   END LOOP;
   RETURN NEXT;
 END LOOP;
END $function$;

-- @probe-for: public.fn_messenger_accounting_threads
DO $probe$
DECLARE v_user uuid; v_ids uuid[]; v_rows int;
BEGIN
  SELECT c.sender_id, ARRAY[c.conversation_id] INTO v_user, v_ids
    FROM public.accounting_conversations c
    JOIN public.social_conversation_participants p
      ON p.conversation_id = c.conversation_id AND p.user_id = c.sender_id
   ORDER BY (SELECT count(*) FROM public.social_messages m WHERE m.conversation_id = c.conversation_id) DESC
   LIMIT 1;
  IF v_user IS NOT NULL THEN
    SELECT count(*) INTO v_rows FROM public.fn_messenger_accounting_threads(v_user, v_ids);
    IF v_rows <> 1 THEN RAISE EXCEPTION 'messenger threads probe returned % rows for one conversation', v_rows; END IF;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

REVOKE ALL ON FUNCTION public.fn_messenger_accounting_threads(uuid, uuid[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_messenger_accounting_threads(uuid, uuid[]) TO authenticated, service_role;

COMMIT;
