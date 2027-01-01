CREATE OR REPLACE FUNCTION public.fn_ca_leg_accounts_since_snapshot_for(p_prev_at timestamp with time zone, p_prev_snapshot pg_snapshot, p_entities uuid[])
 RETURNS TABLE(account_key text, account_type text, entity_id uuid, club_id uuid, column_name text, net numeric, legs bigint, unkeyable bigint)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  /* THE SAME JOURNAL, READ FOR THE ACCOUNTS THAT ASKED (2026-10-03). This is
     fn_ca_leg_accounts_since_snapshot with one difference: each side reads
     only the legs of the entities in p_entities, through the entity index,
     instead of every leg since p_prev_at. Every account owned by one of
     those entities gets exactly the legs the full reader would give it; the
     caller passes every owner and, for a union, its wallet row ids. */
  WITH sides AS (
    SELECT l.to_type AS t, l.to_entity_id AS id, l.to_label AS lbl, l.from_label AS other_lbl, l.amount AS amt
      FROM public.chip_ledger l
     WHERE l.metadata->>'entry_kind' IS DISTINCT FROM 'launch_closing_position' AND l.created_at > p_prev_at - interval '15 minutes'
       AND NOT (pg_visible_in_snapshot(public.fn_ca_xid8(l.xmin), p_prev_snapshot)
                AND (public.fn_ca_xid8(l.xmin) < pg_snapshot_xmin(p_prev_snapshot)
                     OR NOT EXISTS (SELECT 1 FROM public.ca_ledger_replay_readings rr
                                     WHERE rr.read_snapshot = p_prev_snapshot::text)
                     OR l.id = ANY (SELECT unnest(rr.committed_legs) FROM public.ca_ledger_replay_readings rr
                                     WHERE rr.read_snapshot = p_prev_snapshot::text)))
       AND l.to_entity_id = ANY (p_entities)
    UNION ALL
    SELECT l.from_type, l.from_entity_id, l.from_label, l.to_label, -l.amount
      FROM public.chip_ledger l
     WHERE l.metadata->>'entry_kind' IS DISTINCT FROM 'launch_closing_position' AND l.created_at > p_prev_at - interval '15 minutes'
       AND NOT (pg_visible_in_snapshot(public.fn_ca_xid8(l.xmin), p_prev_snapshot)
                AND (public.fn_ca_xid8(l.xmin) < pg_snapshot_xmin(p_prev_snapshot)
                     OR NOT EXISTS (SELECT 1 FROM public.ca_ledger_replay_readings rr
                                     WHERE rr.read_snapshot = p_prev_snapshot::text)
                     OR l.id = ANY (SELECT unnest(rr.committed_legs) FROM public.ca_ledger_replay_readings rr
                                     WHERE rr.read_snapshot = p_prev_snapshot::text)))
       AND l.from_entity_id = ANY (p_entities)
  ), resolved AS (
    SELECT s.*,
      CASE s.t
        WHEN 'player_wallet'  THEN 'club_members.chip_balance'
        WHEN 'table_stack'    THEN 'table_seats.stack'
        WHEN 'club_treasury'  THEN 'clubs.chip_treasury'
        WHEN 'union_bank'     THEN 'union_wallets.chip_balance'
        WHEN 'spin_reserve'   THEN 'spin_bonus_pools.balance'
        WHEN 'union_wallet'   THEN COALESCE(s.lbl,
               CASE WHEN s.other_lbl LIKE '%promo%'
                         AND (EXISTS (SELECT 1 FROM public.unions u WHERE u.id = s.id)
                              OR EXISTS (SELECT 1 FROM public.union_wallets w WHERE w.id = s.id))
                    THEN 'union_wallets.promo_wallet' END)
        WHEN 'bbj_pool'       THEN s.lbl
        WHEN 'promo_wallet'   THEN COALESCE(s.lbl,
               CASE WHEN EXISTS (SELECT 1 FROM public.clubs c WHERE c.id = s.id)
                    THEN 'clubs.promo_balance'
                    WHEN EXISTS (SELECT 1 FROM public.agents a WHERE a.id = s.id OR a.user_id = s.id)
                    THEN 'agents.promo_wallet_balance'
                    WHEN EXISTS (SELECT 1 FROM public.unions u WHERE u.id = s.id)
                    THEN 'union_wallets.promo_wallet' END)
        WHEN 'agent_wallet'   THEN COALESCE(s.lbl, 'agents.agent_wallet_balance')
        ELSE NULL
      END AS col,
      CASE WHEN s.t = 'table_stack' THEN '00000000-0000-0000-0000-0000000fe17e'::uuid
           /* A UNION WALLET IS KEYED BY ITS UNION (2026-09-26). fn_ca_autoledger
              stamps a union_wallets leg with the wallet ROW id, a declaring payer
              stamps it with the union id, and fn_ca_account_balance reads the
              balance by union_id. Keyed as written, one wallet split into two
              accounts: the row-id half could never be read and was skipped, and
              the union-id half was judged without it. */
           WHEN s.t IN ('union_wallet', 'union_bank')
             THEN COALESCE((SELECT w.union_id FROM public.union_wallets w WHERE w.id = s.id), s.id)
           ELSE s.id END AS owner
      FROM sides s
     WHERE s.t <> 'prize_liability'
  )
  /* THE UNION BANK IS ONE ACCOUNT, WHOEVER NAMES IT (2026-10-04). A payer
     that declares a union wallet and names union_wallets.chip_balance moved
     the union bank, whose own legs say union_bank. fn_ca_account_balance
     reads both by column, so they are one balance and one account. */
  SELECT CASE WHEN k.t = 'union_wallet' AND k.col = 'union_wallets.chip_balance' THEN 'union_bank' ELSE k.t END
           || ':' || k.owner::text || ':' || k.col AS account_key,
         CASE WHEN k.t = 'union_wallet' AND k.col = 'union_wallets.chip_balance' THEN 'union_bank' ELSE k.t END,
         k.owner, NULL::uuid, k.col,
         round(sum(k.amt), 2), count(*), 0::bigint
    FROM resolved k
   WHERE k.col IS NOT NULL
   GROUP BY 1, 2, 3, 4, 5
  UNION ALL
  SELECT NULL, 'unkeyable', NULL, NULL, NULL, round(sum(k.amt), 2), count(*), count(*)
    FROM resolved k
   WHERE k.col IS NULL
  HAVING count(*) > 0;
$function$
