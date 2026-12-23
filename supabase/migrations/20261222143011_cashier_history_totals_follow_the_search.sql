-- 20261222143011_cashier_history_totals_follow_the_search
--
-- WHAT WAS WRONG. The Cashier's history searches the whole book on the server
-- (fn_cashier_history_feed takes p_search), but fn_cashier_history_summary
-- takes no search, so a searched list stood beside totals for a different set
-- of entries. The page has hidden the totals during a search since 2026-12-22;
-- the figures the reader wanted were never available.
--
-- WHAT THIS ADDS. One read, fn_cashier_history_search_summary: the summary's
-- answer (same modes, same fields) over exactly the entries the feed's search
-- finds. The book comes from the same fn_cashier_history_book, so a search can
-- only narrow what the caller may already read. The three spellings of a
-- search (receipt id, invoice number, part of an arena name) and the In and
-- Out rule are the feed's and the summary's own. No existing function changes,
-- so a client that has not reloaded is unaffected. Nothing is written.
--
-- COST. Every read is bounded by the club's cashier rows through the partial
-- index idx_chip_tx_club_cashier_activity (about 16,700 rows in the largest
-- club, against 1,076,313 rows of every type).
--
-- @live-proof: md5(pg_get_functiondef('public.fn_cashier_history_search_summary(uuid,text,text,text,timestamp with time zone,timestamp with time zone,uuid)'::regprocedure)) = 'e42f2e2516c7ea510fa8441c58e2cb60'

BEGIN;

SET LOCAL lock_timeout = '3s';

CREATE OR REPLACE FUNCTION public.fn_cashier_history_search_summary(
  p_club_id uuid,
  p_search text,
  p_scope text DEFAULT 'mine',
  p_kind text DEFAULT 'all',
  p_from timestamptz DEFAULT NULL,
  p_to timestamptz DEFAULT NULL,
  p_person uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
SET lock_timeout TO '5s'
AS $function$
DECLARE
  v_viewer uuid := auth.uid();
  v_kind text := lower(btrim(coalesce(p_kind, 'all')));
  v_search text := nullif(btrim(coalesce(p_search, '')), '');
  v_book text;
  v_people uuid[];
  v_subject uuid;
  v_group uuid[];
  v_ids uuid[];
  v_match uuid[];
  v_entries bigint;
  v_volume numeric;
  v_paid numeric;
  v_in numeric;
  v_out numeric;
BEGIN
  IF v_viewer IS NULL OR p_club_id IS NULL THEN RETURN NULL; END IF;
  IF v_search IS NULL THEN
    RAISE EXCEPTION 'transaction_history_search_required' USING ERRCODE = '22023';
  END IF;
  IF v_kind NOT IN ('all', 'cashout', 'transfer', 'game') THEN
    RAISE EXCEPTION 'transaction_history_kind_invalid' USING ERRCODE = '22023';
  END IF;
  IF p_from IS NOT NULL AND p_to IS NOT NULL AND p_from > p_to THEN
    RAISE EXCEPTION 'transaction_history_range_invalid' USING ERRCODE = '22023';
  END IF;

  SELECT b.book, b.people, b.subject INTO v_book, v_people, v_subject
    FROM public.fn_cashier_history_book(p_club_id, v_viewer, p_scope, p_person) b;
  IF v_book IS NULL THEN RETURN NULL; END IF;
  v_group := CASE v_book WHEN 'club' THEN NULL WHEN 'downline' THEN v_people ELSE ARRAY[v_subject] END;

  -- The feed's three searches. An empty array finds nothing, as the feed does.
  IF length(v_search) < 2 THEN
    v_ids := ARRAY[]::uuid[];
  ELSIF v_search ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
    v_ids := ARRAY[v_search::uuid];
  ELSIF v_search ~* '^CA-[0-9]{4}-[0-9]+$' THEN
    SELECT coalesce(array_agg(e.source_transaction_id), ARRAY[]::uuid[]) INTO v_ids
      FROM public.settlement_invoices i
      JOIN public.accounting_cashier_events e ON e.invoice_id = i.id
     WHERE i.invoice_number = upper(v_search) AND i.club_id = p_club_id
       AND e.source_transaction_id IS NOT NULL;
  ELSE
    SELECT coalesce(array_agg(m.user_id), ARRAY[]::uuid[]) INTO v_match
      FROM (
        SELECT DISTINCT cm.user_id
          FROM public.club_members cm
          JOIN public.profiles pr ON pr.id = cm.user_id
         WHERE cm.club_id = p_club_id
           AND public.fn_arena_name(pr.alias, pr.username, pr.display_name, pr.first_name, pr.last_name, pr.full_name)
               ILIKE '%' || replace(replace(replace(v_search, '\', '\\'), '%', '\%'), '_', '\_') || '%'
         LIMIT 200
      ) m;
  END IF;

  WITH picked AS (
    SELECT ct.amount, ct.transaction_type, ct.from_user_id, ct.to_user_id
      FROM public.chip_transactions ct
     WHERE ct.club_id = p_club_id
       AND ct.transaction_type = ANY ('{cashout_request_escrow,cashout_approved,cashout_denied,cashout_cancelled,cashout_expired_refund,agent_wallet_send,agent_wallet_claim_back,agent_wallet_self_stake,club_bank_send,horse_treasury_funding,club_bank_claim,club_bank_reversal,admin_removal,mint,treasury_mint,treasury_burn,treasury_debit,treasury_credit,peer_transfer,promo_wallet_send,club_promo_send,promo_disbursement,club_opening_grant,rakeback,commission_claim,overlay_funding,overlay_rebank,union_transfer,union_transfer_reversal,union_promo_send,union_promo_to_club,union_promo_clawback,union_clawback,leave_club_chip_return,default_mint_correction,promo_closed_on_union_join,tournament_ticket_issue,tournament_ticket_cancel,transfer}'::text[])
       AND CASE v_kind
             WHEN 'all' THEN true
             WHEN 'cashout' THEN ct.transaction_type = ANY ('{cashout_request_escrow,cashout_approved,cashout_denied,cashout_cancelled,cashout_expired_refund}'::text[])
             WHEN 'transfer' THEN ct.transaction_type <> ALL ('{cashout_request_escrow,cashout_approved,cashout_denied,cashout_cancelled,cashout_expired_refund}'::text[])
             ELSE false END
       AND (p_from IS NULL OR ct.created_at >= p_from)
       AND (p_to IS NULL OR ct.created_at < p_to)
       AND (v_group IS NULL OR ct.from_user_id = ANY (v_group) OR ct.to_user_id = ANY (v_group))
       AND (v_ids IS NULL OR ct.id = ANY (v_ids))
       AND (v_match IS NULL OR ct.from_user_id = ANY (v_match) OR ct.to_user_id = ANY (v_match))
  ), classified AS (
    -- fn_cashier_history_summary's direction rule, for the same group.
    SELECT amount, transaction_type,
           CASE
             WHEN v_group IS NULL THEN 'managed'
             WHEN transaction_type = 'cashout_request_escrow'
               THEN CASE WHEN from_user_id = ANY (v_group) AND NOT (to_user_id = ANY (v_group) AND v_book = 'downline') THEN 'out' ELSE 'managed' END
             WHEN transaction_type IN ('cashout_approved', 'cashout_denied', 'cashout_cancelled', 'cashout_expired_refund')
               THEN CASE WHEN to_user_id = ANY (v_group) AND NOT (from_user_id = ANY (v_group) AND v_book = 'downline') THEN 'in' ELSE 'managed' END
             WHEN transaction_type IN ('union_promo_to_club', 'union_promo_clawback', 'mint', 'treasury_mint', 'treasury_burn') THEN 'managed'
             WHEN to_user_id = ANY (v_group) AND NOT coalesce(from_user_id = ANY (v_group), false) THEN 'in'
             WHEN from_user_id = ANY (v_group) AND NOT coalesce(to_user_id = ANY (v_group), false) THEN 'out'
             ELSE 'managed'
           END AS direction
      FROM picked
  )
  SELECT count(*), coalesce(sum(abs(amount)), 0),
         coalesce(sum(abs(amount)) FILTER (WHERE transaction_type = 'cashout_approved'), 0),
         coalesce(sum(abs(amount)) FILTER (WHERE direction = 'in'), 0),
         coalesce(sum(abs(amount)) FILTER (WHERE direction = 'out'), 0)
    INTO v_entries, v_volume, v_paid, v_in, v_out
    FROM classified;

  IF v_book = 'club' THEN
    RETURN jsonb_build_object('mode', 'club', 'entries', v_entries,
      'volume', round(v_volume, 2)::text, 'cashouts_paid', round(v_paid, 2)::text,
      'complete', true);
  END IF;
  RETURN jsonb_build_object(
    'mode', CASE WHEN v_book = 'downline' THEN 'group' ELSE 'wallet' END,
    'subject', v_subject,
    'incoming', round(v_in, 2)::text, 'outgoing', round(v_out, 2)::text,
    'net', round(v_in - v_out, 2)::text, 'entries', v_entries);
END
$function$;

COMMENT ON FUNCTION public.fn_cashier_history_search_summary(uuid, text, text, text, timestamptz, timestamptz, uuid) IS
  'Cashier history totals over exactly the entries fn_cashier_history_feed finds for p_search, in the book fn_cashier_history_book allows the caller. Reads only.';

REVOKE ALL ON FUNCTION public.fn_cashier_history_search_summary(uuid, text, text, text, timestamptz, timestamptz, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_cashier_history_search_summary(uuid, text, text, text, timestamptz, timestamptz, uuid) TO authenticated, service_role;

-- The new definer runs once here and is undone: with a real club its totals are
-- checked against the search they describe; on an empty copy, signed out, it
-- answers nothing.
-- @probe-for: public.fn_cashier_history_search_summary
DO $probe$
DECLARE v record; v_out jsonb; v_rows bigint; v_sum numeric;
BEGIN
  SELECT c.id AS club_id, c.owner_id, ct.id AS receipt INTO v
    FROM public.clubs c
    JOIN LATERAL (SELECT t.id FROM public.chip_transactions t
                   WHERE t.club_id = c.id AND t.transaction_type = 'club_bank_send'
                   ORDER BY t.created_at DESC LIMIT 1) ct ON true
   WHERE c.owner_id IS NOT NULL
   LIMIT 1;
  IF FOUND THEN
    PERFORM set_config('request.jwt.claim.sub', v.owner_id::text, true);
    PERFORM set_config('request.jwt.claims',
      jsonb_build_object('sub', v.owner_id, 'role', 'authenticated')::text, true);
    v_out := public.fn_cashier_history_search_summary(v.club_id, v.receipt::text, 'club');
    SELECT count(*), coalesce(sum(abs(f.amount)), 0) INTO v_rows, v_sum
      FROM public.fn_cashier_history_feed(v.club_id, 'club', 'all', NULL, NULL, NULL, v.receipt::text) f;
    IF v_out->>'mode' IS DISTINCT FROM 'club' OR (v_out->>'entries')::bigint IS DISTINCT FROM v_rows
       OR (v_out->>'volume')::numeric IS DISTINCT FROM round(v_sum, 2) THEN
      RAISE EXCEPTION 'search totals % do not match the search: % entries, %', v_out, v_rows, v_sum;
    END IF;
  ELSIF public.fn_cashier_history_search_summary(gen_random_uuid(), 'probe') IS NOT NULL THEN
    RAISE EXCEPTION 'signed-out search totals were answered';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
