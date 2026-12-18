-- 20261218001243_messenger_accounting_threads_stop_at_the_newest_answer.sql
-- @live-proof: position('EACH QUESTION STOPS AT ITS NEWEST ANSWER' in pg_get_functiondef('public.fn_messenger_accounting_threads(uuid,uuid[])'::regprocedure)) > 0
--
-- WHAT THIS CHANGES, AND WHY (incidents 7c5dcaa6 fn_ca_hand_gap_watch and
-- f38f05ca ClubArenaFleetNextHandGapPhaseSlow, 2026-12-17):
--
-- Cash hands that ended on a fold reached their next deal 2.7 to 4.0 s late at
-- p95, in two waves (23:42-23:45 and 23:53-23:55 UTC) on three tables at once.
-- The engine's roster read runs 0.84 ms in Postgres; the wait was PostgREST's
-- pool. In those windows the edge p95 for every call rose from ~200 to ~850 ms
-- with 5xx, and the largest holder was fn_messenger_private_accounting_threads:
-- 629 calls in 7 minutes, 141 of them 8 s timeouts, ~3,000 s of database time
-- (113,053 calls averaging 530 ms since 2026-12-13, the largest consumer
-- measured). The World Hub inbox polls it every ~20 s with four requests.
--
-- Cause: for every conversation the body evaluated
-- fn_messenger_message_visible_to (two SECURITY DEFINER calls deep) and the
-- legacy correction identity for every statement, every delivery and, for the
-- preview, every message until one passed. Measured on production with
-- PostgREST's role: 1.9 to 3.0 s for one 711-message thread from either side.
--
-- Fix: each of the three questions is an existence or newest-row question, so
-- each stops at its first answer, and a message that cannot be visible is
-- passed over with index reads first (proof in the function's comment). The
-- returned rows are unchanged: same signature, grants, guards and answers.
-- Owner and grants are kept by CREATE OR REPLACE.
BEGIN;
SET LOCAL lock_timeout = '3s';

CREATE OR REPLACE FUNCTION public.fn_messenger_accounting_threads(p_user_id uuid, p_conversation_ids uuid[])
 RETURNS TABLE(conversation_id uuid, recipient_visible boolean, last_message_preview text, last_message_at timestamp with time zone)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
BEGIN
 IF p_user_id IS NULL OR p_conversation_ids IS NULL OR cardinality(p_conversation_ids)>200 THEN
  RAISE EXCEPTION 'invalid_accounting_thread_request' USING ERRCODE='22023'; END IF;
 IF NOT public.fn_caller_is_engine() AND (auth.uid() IS NULL OR auth.uid()<>p_user_id) THEN
  RAISE EXCEPTION 'accounting_threads_not_authorised' USING ERRCODE='42501'; END IF;
 /* EACH QUESTION STOPS AT ITS NEWEST ANSWER (2026-12-17). The body used to
    evaluate fn_messenger_message_visible_to (and the legacy correction
    identity) for every statement, every delivery and, for the last-message
    preview, every message of a thread until one passed: 1.9 to 3.0 s for one
    long thread (711 messages), polled every 20 s by the World Hub inbox, which
    held PostgREST connections long enough to delay cash deals on the engine.
    Each of the three questions is an existence or newest-row question, so each
    now reads newest first and stops at its first answer. A row that cannot be
    visible is passed over with index reads before any function call: every
    delivery of the message carries an invoice addressed to an agent or player
    with no immediate delivery of that invoice to this viewer. That is false for
    fn_messenger_message_visible_to (fn_messenger_invoice_visible_to requires
    such a delivery) and for fn_accounting_correction_legacy_identity (it
    requires this message delivered to this viewer, which is such a delivery),
    so the answers are unchanged; only what they cost. */
 RETURN QUERY
 WITH scoped AS MATERIALIZED (
   SELECT c.conversation_id
     FROM public.accounting_conversations c
     JOIN public.social_conversation_participants p
       ON p.conversation_id = c.conversation_id
      AND p.user_id = p_user_id
    WHERE c.conversation_id = ANY(p_conversation_ids)
      AND (c.sender_id = p_user_id OR c.recipient_id = p_user_id)
 )
 SELECT sc.conversation_id,
        (EXISTS (
           SELECT 1
             FROM smarter_private.weekly_agent_statements s
             JOIN public.social_messages sm ON sm.id = s.message_id
            WHERE s.agent_user_id = p_user_id
              AND sm.conversation_id = sc.conversation_id
              AND NOT EXISTS (SELECT 1 FROM public.messenger_hidden_messages h
                               WHERE h.user_id = p_user_id AND h.message_id = sm.id)
              AND CASE
                    WHEN EXISTS (SELECT 1 FROM public.accounting_invoice_deliveries d0 WHERE d0.message_id = sm.id)
                     AND NOT EXISTS (
                       SELECT 1 FROM public.accounting_invoice_deliveries d1
                         LEFT JOIN public.settlement_invoices i1 ON i1.id = d1.invoice_id
                        WHERE d1.message_id = sm.id
                          AND (d1.invoice_id IS NULL OR i1.id IS NULL OR i1.to_entity_type IS NULL
                               OR i1.to_entity_type NOT IN ('agent','player')
                               OR EXISTS (SELECT 1 FROM public.accounting_invoice_deliveries d2
                                           WHERE d2.invoice_id = d1.invoice_id AND d2.recipient_id = p_user_id
                                             AND d2.delivery_mode = 'immediate')))
                      THEN false
                    ELSE public.fn_messenger_message_visible_to(sm.id, p_user_id)
                  END)
         OR EXISTS (
           SELECT 1
             FROM public.accounting_invoice_deliveries d
             JOIN public.social_messages m ON m.id = d.message_id
            WHERE d.recipient_id = p_user_id
              AND d.delivery_mode = 'immediate'
              AND m.conversation_id = sc.conversation_id
              AND COALESCE(m.is_deleted, false) = false
              AND CASE
                    WHEN public.fn_messenger_message_visible_to(m.id, p_user_id) THEN true
                    WHEN m.message_type = 'invoice'
                      THEN public.fn_accounting_correction_legacy_identity(m.id, p_user_id) IS NOT NULL
                    ELSE false
                  END)) AS recipient_visible,
        visible.content,
        visible.created_at
   FROM scoped sc
   LEFT JOIN LATERAL (
     SELECT CASE WHEN mv.msg_visible THEN m.content ELSE 'Correction receipt unavailable.' END AS content,
            m.created_at
       FROM public.social_messages m
       LEFT JOIN public.accounting_invoice_deliveries d ON d.message_id = m.id
       CROSS JOIN LATERAL (
         SELECT CASE
                  WHEN EXISTS (SELECT 1 FROM public.accounting_invoice_deliveries d0 WHERE d0.message_id = m.id)
                   AND NOT EXISTS (
                     SELECT 1 FROM public.accounting_invoice_deliveries d1
                       LEFT JOIN public.settlement_invoices i1 ON i1.id = d1.invoice_id
                      WHERE d1.message_id = m.id
                        AND (d1.invoice_id IS NULL OR i1.id IS NULL OR i1.to_entity_type IS NULL
                             OR i1.to_entity_type NOT IN ('agent','player')
                             OR EXISTS (SELECT 1 FROM public.accounting_invoice_deliveries d2
                                         WHERE d2.invoice_id = d1.invoice_id AND d2.recipient_id = p_user_id
                                           AND d2.delivery_mode = 'immediate')))
                    THEN NULL::boolean
                  ELSE COALESCE(public.fn_messenger_message_visible_to(m.id, p_user_id), false)
                END AS msg_visible
         OFFSET 0
       ) mv
      WHERE m.conversation_id = sc.conversation_id
        AND COALESCE(m.is_deleted, false) = false
        AND COALESCE(d.delivery_mode, 'immediate') <> 'weekly_detail'
        AND mv.msg_visible IS NOT NULL
        AND CASE
              WHEN mv.msg_visible THEN true
              WHEN m.message_type = 'invoice'
                THEN public.fn_accounting_correction_legacy_identity(m.id, p_user_id) IS NOT NULL
              ELSE false
            END
      ORDER BY m.created_at DESC, m.id DESC
      LIMIT 1
   ) visible ON true;
END $function$;

-- @probe-for: public.fn_messenger_accounting_threads
DO $probe$
DECLARE v_user uuid; v_ids uuid[]; v_rows int;
BEGIN
  -- The longest accounting thread, read from its sender's side: the shape that
  -- cost 1.9-3.0 s. The new body must run and return one row for it.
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

-- The grants production holds today (postgres, service_role, authenticated),
-- stated so the definer hardening rule can read them.
REVOKE ALL ON FUNCTION public.fn_messenger_accounting_threads(uuid, uuid[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_messenger_accounting_threads(uuid, uuid[]) TO authenticated, service_role;

COMMIT;
