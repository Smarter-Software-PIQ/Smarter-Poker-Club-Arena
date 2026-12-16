-- 20261216163100_wave7c_messenger_threads_and_continuity_batch.sql
--
-- WAVE 7C (PART 2): MESSENGER ACCOUNTING THREADS & CONTINUITY READ BATCHING
--
-- 1. public.fn_messenger_accounting_threads(uuid, uuid[]):
--      * Pre-aggregates matching conversation_ids once in materialized CTEs
--        (scoped + visible_convs) instead of O(N*M) correlated EXISTS scans.
--      * Strictly short-circuits fn_accounting_correction_legacy_identity so
--        it executes ONLY when m.message_type = 'invoice' AND
--        NOT fn_messenger_message_visible_to(m.id, p_user_id).
--      * Preserves exact authorization checks, visibility semantics, and
--        'Correction receipt unavailable.' placeholder for unverified legacy
--        corrections. Does not alter fn_messenger_message_visible_to,
--        fn_messenger_invoice_visible_to, fn_accounting_correction_is_unverified,
--        or fn_accounting_credit_change_contract_v1.
-- 2. public.fn_messenger_continuity_read(uuid, uuid[], timestamptz, uuid):
--      * Batch-checks all candidate accounting conversations in a single call
--        to fn_messenger_private_accounting_threads instead of invoking it
--        once per conversation in a loop (up to 100x per read).
--      * Preserves exact 'Private Conversation Authority Unavailable' (55000)
--        fail-closed check, club membership rules, request-sender gating, and
--        saved-message visibility.
--
-- @replaces-md5: public.fn_messenger_accounting_threads(uuid,uuid[])=df0eed8e1387b50568502ff1f003407c
-- @replaces-md5: public.fn_messenger_continuity_read(uuid,uuid[],timestamp with time zone,uuid)=3f98580f2ea6e9f65b3483129872414b
-- @live-proof: (SELECT md5(pg_get_functiondef('public.fn_messenger_accounting_threads(uuid,uuid[])'::regprocedure)) = '643421889ba3046841c9df0c289e9127' AND md5(pg_get_functiondef('public.fn_messenger_continuity_read(uuid,uuid[],timestamp with time zone,uuid)'::regprocedure)) = 'b5587b1597f37a3999ab10117cd4765f' AND EXISTS (SELECT 1 FROM pg_proc WHERE oid = 'public.fn_messenger_accounting_threads(uuid,uuid[])'::regprocedure AND cardinality(proacl) = 3 AND proacl::text[] @> ARRAY['postgres=X/postgres','service_role=X/postgres','authenticated=X/postgres']) AND EXISTS (SELECT 1 FROM pg_proc WHERE oid = 'public.fn_messenger_continuity_read(uuid,uuid[],timestamp with time zone,uuid)'::regprocedure AND cardinality(proacl) = 2 AND proacl::text[] @> ARRAY['postgres=X/postgres','service_role=X/postgres']))

BEGIN;

SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $preimage$
DECLARE
  v_got text;
BEGIN
  v_got := md5(pg_get_functiondef('public.fn_messenger_accounting_threads(uuid,uuid[])'::regprocedure));
  IF v_got IS DISTINCT FROM 'df0eed8e1387b50568502ff1f003407c' THEN
    RAISE EXCEPTION 'pre-image drift on public.fn_messenger_accounting_threads(uuid,uuid[]): got %', v_got
      USING ERRCODE = '55000';
  END IF;

  v_got := md5(pg_get_functiondef('public.fn_messenger_continuity_read(uuid,uuid[],timestamp with time zone,uuid)'::regprocedure));
  IF v_got IS DISTINCT FROM '3f98580f2ea6e9f65b3483129872414b' THEN
    RAISE EXCEPTION 'pre-image drift on public.fn_messenger_continuity_read(uuid,uuid[],timestamptz,uuid): got %', v_got
      USING ERRCODE = '55000';
  END IF;
END $preimage$;

CREATE OR REPLACE FUNCTION public.fn_messenger_accounting_threads(p_user_id uuid, p_conversation_ids uuid[])
 RETURNS TABLE(conversation_id uuid, recipient_visible boolean, last_message_preview text, last_message_at timestamp with time zone)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $$
BEGIN
 IF p_user_id IS NULL OR p_conversation_ids IS NULL OR cardinality(p_conversation_ids)>200 THEN
  RAISE EXCEPTION 'invalid_accounting_thread_request' USING ERRCODE='22023'; END IF;
 IF NOT public.fn_caller_is_engine() AND (auth.uid() IS NULL OR auth.uid()<>p_user_id) THEN
  RAISE EXCEPTION 'accounting_threads_not_authorised' USING ERRCODE='42501'; END IF;
 RETURN QUERY
 WITH scoped AS MATERIALIZED (
   SELECT c.conversation_id
     FROM public.accounting_conversations c
     JOIN public.social_conversation_participants p
       ON p.conversation_id = c.conversation_id
      AND p.user_id = p_user_id
    WHERE c.conversation_id = ANY(p_conversation_ids)
      AND (c.sender_id = p_user_id OR c.recipient_id = p_user_id)
 ),
 visible_convs AS MATERIALIZED (
   SELECT DISTINCT sm.conversation_id
     FROM smarter_private.weekly_agent_statements s
     JOIN public.social_messages sm ON sm.id = s.message_id
     JOIN scoped sc ON sc.conversation_id = sm.conversation_id
    WHERE s.agent_user_id = p_user_id
      AND public.fn_messenger_message_visible_to(sm.id, p_user_id)
      AND NOT EXISTS (
        SELECT 1
          FROM public.messenger_hidden_messages h
         WHERE h.user_id = p_user_id
           AND h.message_id = sm.id
      )
   UNION
   SELECT DISTINCT m.conversation_id
     FROM public.accounting_invoice_deliveries d
     JOIN public.social_messages m ON m.id = d.message_id
     JOIN scoped sc ON sc.conversation_id = m.conversation_id
    WHERE d.recipient_id = p_user_id
      AND d.delivery_mode = 'immediate'
      AND COALESCE(m.is_deleted, false) = false
      AND CASE
            WHEN public.fn_messenger_message_visible_to(m.id, p_user_id) THEN true
            WHEN m.message_type = 'invoice'
              THEN public.fn_accounting_correction_legacy_identity(m.id, p_user_id) IS NOT NULL
            ELSE false
          END
 )
 SELECT sc.conversation_id,
        (vc.conversation_id IS NOT NULL) AS recipient_visible,
        visible.content,
        visible.created_at
   FROM scoped sc
   LEFT JOIN visible_convs vc ON vc.conversation_id = sc.conversation_id
   LEFT JOIN LATERAL (
     SELECT CASE WHEN mv.msg_visible THEN m.content ELSE 'Correction receipt unavailable.' END AS content,
            m.created_at
       FROM public.social_messages m
       LEFT JOIN public.accounting_invoice_deliveries d ON d.message_id = m.id
       CROSS JOIN LATERAL (
         SELECT COALESCE(public.fn_messenger_message_visible_to(m.id, p_user_id), false) AS msg_visible
         OFFSET 0
       ) mv
      WHERE m.conversation_id = sc.conversation_id
        AND COALESCE(m.is_deleted, false) = false
        AND COALESCE(d.delivery_mode, 'immediate') <> 'weekly_detail'
        AND CASE
              WHEN mv.msg_visible THEN true
              WHEN m.message_type = 'invoice'
                THEN public.fn_accounting_correction_legacy_identity(m.id, p_user_id) IS NOT NULL
              ELSE false
            END
      ORDER BY m.created_at DESC, m.id DESC
      LIMIT 1
   ) visible ON true;
END $$;

REVOKE ALL ON FUNCTION public.fn_messenger_accounting_threads(uuid, uuid[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_messenger_accounting_threads(uuid, uuid[]) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.fn_messenger_continuity_read(
  p_user_id uuid,
  p_conversation_ids uuid[],
  p_before timestamp with time zone DEFAULT NULL::timestamp with time zone,
  p_before_id uuid DEFAULT NULL::uuid
)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $$
DECLARE
  v_acct_ids uuid[];
  v_acct_vis jsonb := '{}'::jsonb;
  v_acct_found integer := 0;
  v_allowed uuid[];
  v_states jsonb;
  v_saved jsonb;
BEGIN
  IF p_user_id IS NULL OR p_conversation_ids IS NULL OR cardinality(p_conversation_ids) > 100
    OR (p_before IS NULL) <> (p_before_id IS NULL) THEN
    RAISE EXCEPTION 'Invalid Continuity Request' USING ERRCODE = '22023';
  END IF;

  -- Batch-check all participant accounting conversations in one call instead of
  -- calling fn_messenger_private_accounting_threads per conversation in a loop.
  SELECT COALESCE(array_agg(DISTINCT req.id), '{}'::uuid[])
    INTO v_acct_ids
    FROM unnest(p_conversation_ids) AS req(id)
    JOIN public.social_conversation_participants p
      ON p.user_id = p_user_id AND p.conversation_id = req.id
    JOIN public.social_conversations c
      ON c.id = req.id AND (NOT COALESCE(c.is_request, false) OR c.request_sender_id = p_user_id)
    JOIN public.accounting_conversations ac
      ON ac.conversation_id = req.id;

  IF cardinality(v_acct_ids) > 0 THEN
    SELECT COALESCE(jsonb_object_agg(t.conversation_id::text, COALESCE(t.recipient_visible, false)), '{}'::jsonb),
           count(*)
      INTO v_acct_vis, v_acct_found
      FROM public.fn_messenger_private_accounting_threads(p_user_id, v_acct_ids) t;
    IF v_acct_found < cardinality(v_acct_ids) THEN
      RAISE EXCEPTION 'Private Conversation Authority Unavailable' USING ERRCODE = '55000';
    END IF;
  END IF;

  SELECT COALESCE(array_agg(DISTINCT cand.id), '{}'::uuid[])
    INTO v_allowed
    FROM (
      SELECT req.id,
             CASE
               WHEN ac.conversation_id IS NOT NULL THEN ac.scope_id
               WHEN p.context_entity_id IS NOT NULL THEN sp.linked_entity_id::uuid
               ELSE NULL::uuid
             END AS club_id
        FROM unnest(p_conversation_ids) AS req(id)
        JOIN public.social_conversation_participants p
          ON p.user_id = p_user_id AND p.conversation_id = req.id
        JOIN public.social_conversations c
          ON c.id = req.id AND (NOT COALESCE(c.is_request, false) OR c.request_sender_id = p_user_id)
        LEFT JOIN public.accounting_conversations ac
          ON ac.conversation_id = req.id
        LEFT JOIN public.social_pages sp
          ON ac.conversation_id IS NULL
         AND p.context_entity_id IS NOT NULL
         AND sp.id = p.context_entity_id
         AND sp.linked_entity_type = 'club'
       WHERE (
         ac.conversation_id IS NOT NULL
         AND (
           (ac.recipient_id = p_user_id AND COALESCE((v_acct_vis ->> req.id::text)::boolean, false))
           OR (ac.sender_id = p_user_id AND ac.last_discussion_at IS NOT NULL)
         )
       ) OR (
         ac.conversation_id IS NULL
         AND (p.context_entity_id IS NULL OR sp.id IS NOT NULL)
       )
    ) cand
   WHERE cand.club_id IS NULL
      OR EXISTS (
        SELECT 1
          FROM public.club_members cm
         WHERE cm.user_id = p_user_id
           AND cm.club_id = cand.club_id
           AND cm.is_active
           AND cm.membership_lifecycle_status = 'active'
           AND cm.status IN ('active', 'approved')
      );

  SELECT COALESCE(jsonb_object_agg(ids.id::text, public.fn_messenger_continuity_state(s)), '{}'::jsonb)
    INTO v_states
    FROM unnest(v_allowed) ids(id)
    LEFT JOIN public.messenger_conversation_state s
      ON s.user_id = p_user_id AND s.conversation_id = ids.id;

  SELECT COALESCE(jsonb_agg(to_jsonb(items) ORDER BY items."createdAt" DESC, items."messageId" DESC), '[]'::jsonb)
    INTO v_saved
    FROM (
      SELECT s.message_id AS "messageId", s.conversation_id AS "conversationId",
             s.revision, s.is_saved AS saved, s.created_at AS "createdAt"
        FROM public.messenger_saved_messages s
       WHERE s.user_id = p_user_id
         AND s.conversation_id = ANY(v_allowed)
         AND s.is_saved
         AND (p_before IS NULL OR (s.created_at, s.message_id) < (p_before, p_before_id))
         AND EXISTS (
           SELECT 1
             FROM public.fn_messenger_continuity_visible(p_user_id, s.conversation_id) m
            WHERE m.id = s.message_id
         )
       ORDER BY s.created_at DESC, s.message_id DESC
       LIMIT 51
    ) items;

  RETURN jsonb_build_object('success', true, 'states', v_states, 'saved', v_saved);
END $$;

REVOKE ALL ON FUNCTION public.fn_messenger_continuity_read(uuid, uuid[], timestamp with time zone, uuid)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_messenger_continuity_read(uuid, uuid[], timestamp with time zone, uuid)
  TO service_role;

DO $post$
DECLARE
  v_got text;
BEGIN
  v_got := md5(pg_get_functiondef('public.fn_messenger_accounting_threads(uuid,uuid[])'::regprocedure));
  IF v_got IS DISTINCT FROM '643421889ba3046841c9df0c289e9127' THEN
    RAISE EXCEPTION 'post-image mismatch on public.fn_messenger_accounting_threads(uuid,uuid[]): got %', v_got
      USING ERRCODE = '55000';
  END IF;

  v_got := md5(pg_get_functiondef('public.fn_messenger_continuity_read(uuid,uuid[],timestamp with time zone,uuid)'::regprocedure));
  IF v_got IS DISTINCT FROM 'b5587b1597f37a3999ab10117cd4765f' THEN
    RAISE EXCEPTION 'post-image mismatch on public.fn_messenger_continuity_read(uuid,uuid[],timestamptz,uuid): got %', v_got
      USING ERRCODE = '55000';
  END IF;

  IF NOT EXISTS (
       SELECT 1 FROM pg_proc
        WHERE oid = 'public.fn_messenger_accounting_threads(uuid,uuid[])'::regprocedure
          AND cardinality(proacl) = 3
          AND proacl::text[] @> ARRAY['postgres=X/postgres','service_role=X/postgres','authenticated=X/postgres']
     )
     OR NOT EXISTS (
       SELECT 1 FROM pg_proc
        WHERE oid = 'public.fn_messenger_continuity_read(uuid,uuid[],timestamp with time zone,uuid)'::regprocedure
          AND cardinality(proacl) = 2
          AND proacl::text[] @> ARRAY['postgres=X/postgres','service_role=X/postgres']
     ) THEN
    RAISE EXCEPTION 'unexpected ACL drift on Wave 7C messenger functions'
      USING ERRCODE = '42501';
  END IF;
END $post$;

-- @probe-for: public.fn_messenger_accounting_threads
DO $probe$
BEGIN
  PERFORM * FROM public.fn_messenger_accounting_threads(gen_random_uuid(), ARRAY[]::uuid[]);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_messenger_continuity_read
DO $probe$
BEGIN
  PERFORM public.fn_messenger_continuity_read(gen_random_uuid(), ARRAY[]::uuid[], NULL, NULL);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
