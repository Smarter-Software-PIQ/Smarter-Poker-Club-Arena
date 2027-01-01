BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL statement_timeout = '45s';
-- Run as an authorized operator. Read only. Never translate historical variance
-- into a new issuance, player debit or revised opening balance.
-- Positive = meter increased more than registered issuance less burns.
WITH cuts AS MATERIALIZED (
  SELECT id, taken_at, round(total,2) AS meter FROM public.ca_supply_snapshots
  WHERE id IN (130,296,941,942)
), intervals AS (
  SELECT a.id AS lo, b.id AS hi, b.meter-a.meter AS measured,
         (SELECT sum(CASE action WHEN 'mint' THEN amount ELSE -amount END)
          FROM public.ca_mint_ledger
          WHERE asset='chips' AND created_at>a.taken_at AND created_at<=b.taken_at) AS issued
  FROM cuts a JOIN cuts b ON (a.id,b.id) IN ((130,296),(296,941),(941,942))
)
SELECT lo,hi,measured,issued,measured-issued AS variance,
       m.meter_taken_at,m.difference AS live_gap,
       CASE WHEN count(*) OVER ()=3 THEN m.difference-sum(measured-issued) OVER () END AS outside_windows
FROM intervals CROSS JOIN public.fn_ca_mint_register_vs_supply() m ORDER BY lo;

-- Independently decompose the September interval into measured stores less
-- journal flows. Suspense isn't a spendable store. Keep unmatched kinds visible.
WITH cuts AS MATERIALIZED (
 SELECT id,taken_at,total,jsonb_build_object(
  'player_wallet',member_wallets,'table_stack',felt+coalesce(pending_addons,0),
  'prize_liability',tournament_liability,'club_treasury',treasuries,
  'spin_reserve',spin_pools,'bbj_pool',bbj_pools,'union_wallet',union_wallets,
  'escrow',coalesce(ticket_escrow,0),'promo_wallet',club_promo+member_promo,
  'settlement_suspense',0) stores
 FROM public.ca_supply_snapshots WHERE id IN (130,296)
), flows AS MATERIALIZED (
 SELECT from_type f,to_type t,sum(amount) a FROM public.chip_ledger
 WHERE created_at>(SELECT taken_at FROM cuts WHERE id=130)
   AND created_at<=(SELECT taken_at FROM cuts WHERE id=296)
 GROUP BY 1,2
), journal AS (
 SELECT CASE k WHEN 'union_bank' THEN 'union_wallet' ELSE k END store,sum(v) net
 FROM (SELECT f k,-a v FROM flows UNION ALL SELECT t,a FROM flows) x
 WHERE k NOT IN ('chip_retirement','issuance_reserve') GROUP BY 1
), measured AS (
 SELECT k store,sum(CASE id WHEN 130 THEN -v::numeric ELSE v::numeric END) delta
 FROM cuts CROSS JOIN LATERAL jsonb_each_text(stores) p(k,v) GROUP BY 1
)
SELECT store,delta,net,delta-net AS variance,sum(delta-net) OVER () AS total_variance
FROM measured FULL JOIN journal USING(store) ORDER BY store;

-- Cancelled, fully refunded, unpaid Spins. Require all three reserve receipts
-- and check each event individually. A partial prize (a2e30c1f) is distinct.
WITH cancellations AS (
 SELECT e.tournament_id,e.gross_in,e.reserve_in,e.reserve_out,
        e.prize_balance+e.fee_balance+e.bounty_balance AS held,
        e.refund_prize+e.refund_fee+e.refund_bounty AS refunded
 FROM public.tournament_escrow e JOIN public.tournaments t ON t.id=e.tournament_id
 WHERE e.opened_at>(SELECT taken_at FROM public.ca_supply_snapshots WHERE id=130)
 AND t.ended_at<=(SELECT taken_at FROM public.ca_supply_snapshots WHERE id=296)
 AND t.status='CANCELLED' AND t.tournament_type='SPIN'
 AND e.reserve_in>0 AND e.prize_out=0 AND e.bounty_out=0 AND e.fee_out=0
), proof AS (
 SELECT c.*, r.*
 FROM cancellations c CROSS JOIN LATERAL (
   SELECT count(*) legs, sum(amount) FILTER (WHERE kind='jackpot_draw') draw,
          sum(amount) FILTER (WHERE kind='surplus_return') returned,
          sum(amount) FILTER (WHERE kind='contribution') contribution
   FROM public.spin_reserve_ledger WHERE tournament_id=c.tournament_id
 ) r
)
SELECT count(*) events,sum(gross_in) entries,sum(refunded) refunds,
 sum(contribution) retained,sum(held) unclosed,sum(returned) returned,
 count(*) FILTER (WHERE (legs=3 AND gross_in=refunded AND reserve_in=-draw
  AND returned=reserve_in AND reserve_out=contribution AND held+contribution=returned)
  IS NOT TRUE) invalid
FROM proof;

-- One funded drop per table and hand. The old retry took the UUID
-- after a NULL-ID booking. Check every pairing and report differences.
-- Compare gross rake records to actual bank legs and failed journal writes.
WITH h AS MATERIALIZED (
 SELECT table_id,metadata->>'hand_number' AS n,count(*) copies,count(hand_id) named,
        min(rake_amount) rake,max(rake_amount) largest,sum(rake_amount) gross,
        min(bbj_contribution) bbj
 FROM public.rake_records
 WHERE created_at>'2026-09-05 09:05:01.025254+00' and created_at<='2026-09-12 05:05:00.174953+00' AND NOT is_tournament
 GROUP BY 1,2
), bank AS (
 SELECT sum(amount) AS legs FROM public.chip_ledger
 WHERE created_at>'2026-09-05 09:05:01.025254+00' and created_at<='2026-09-12 05:05:00.174953+00' AND category='rake' AND from_type='table_stack'
), missing AS (
 SELECT sum(delta) unposted FROM public.ca_ledger_write_failures
 WHERE occurred_at>'2026-09-05 09:05:01.025254+00' and occurred_at<='2026-09-12 05:05:00.174953+00' AND message LIKE 'atomic_distribute_rake:%'
), drops AS (
 SELECT count(*) FILTER (WHERE b.hand_id IS NULL AND h.bbj=b.amount) AS repeated,
        sum(b.amount) FILTER (WHERE b.hand_id IS NULL AND h.bbj=b.amount) AS matched,
        sum(b.amount) AS collected
 FROM public.bbj_contributions b LEFT JOIN h ON h.table_id=b.table_id AND h.n=b.hand_number::text
 WHERE created_at>'2026-09-05 09:05:01.025254+00' and created_at<='2026-09-12 05:05:00.174953+00'
)
SELECT count(*) FILTER (WHERE copies>1) duplicate_hands,sum(copies-1) excess_rows,
       count(*) FILTER (WHERE named<>1 OR n IS NULL OR rake<>largest) exceptions,
       sum(gross-rake) excess_records,legs-sum(rake) excess_legs,unposted,
       sum(gross)-legs-unposted AS not_banked,
       repeated,matched,collected-sum(bbj) AS bbj_over_rake_records
FROM h CROSS JOIN bank CROSS JOIN missing CROSS JOIN drops
GROUP BY legs,unposted,repeated,matched,collected;

-- A mid-hand debit excluded by the old meter but applied before cut 296.
SELECT count(*) AS open_at_130,sum(amount) AS pending,sum(applied_to_stack) AS applied,
       sum(refunded) AS refunded
FROM public.table_pending_addons
WHERE created_at<=(SELECT taken_at FROM public.ca_supply_snapshots WHERE id=130)
AND resolved_at>(SELECT taken_at FROM public.ca_supply_snapshots WHERE id=130)
AND resolved_at<=(SELECT taken_at FROM public.ca_supply_snapshots WHERE id=296);

-- Lost settlement payloads with banked rake. The amounts are hand drops,
-- not instructions to settle a second time.
WITH lost AS (
 SELECT context->'payload' AS p FROM public.financial_alerts
 WHERE created_at>'2026-09-05 09:05:01.025254+00' and created_at<='2026-09-12 05:05:00.174953+00' AND source='DB.settle_hand_stacks_unreachable'
 AND resolution LIKE 'Reviewed%NOT settled%'
)
SELECT p->>'p_hand_number' AS hand_number,
 (SELECT sum((s->>'stack_before')::numeric-(s->>'stack')::numeric)
 FROM jsonb_array_elements(p->'p_stacks') s) AS refused_drop,
 (SELECT sum(rake_amount+bbj_contribution) FROM public.rake_records
 WHERE created_at>'2026-09-05 09:05:01.025254+00' and created_at<='2026-09-12 05:05:00.174953+00' AND table_id=(p->>'p_table_id')::uuid
 AND metadata->>'hand_number'=p->>'p_hand_number') AS banked
FROM lost WHERE (p->>'p_rake')::numeric>0;

-- Net supply above register in September, from separate sources:
-- 56 draws returned after refunds = 4,479.48 retained contributions + 851.52
-- unclosed escrow. The 5,331.00 is one effect, not three.
-- Cash: 387.41 duplicate rake records less 3.00 not banked, plus 60.33
-- duplicate BBJ deposits, plus 77.94 + 182.05 - 238.66 unmatched drops,
-- plus 6.77 opening add-on float = 472.84. The 2.78 unposted treasury
-- credits are in the banked figure. The two lost examples above are part
-- of the 25 failed settlements, never extra adjustments.
-- Cross-check: 967,325.44 non-drop journal + 6.77 pending - 983,440.05
-- settled drops = -16,107.84 measured change on the felt.
-- Nothing here asserts a debt or authorizes a payment.
WITH cash AS (
  SELECT sum(CASE WHEN to_type='table_stack' THEN amount ELSE -amount END)
           FILTER (WHERE category NOT IN ('rake','bbj_contribution')
             AND NOT (category='correction' AND to_type='bbj_pool')) AS non_drop,
         sum(amount) FILTER (WHERE category='rake' AND from_type='table_stack') rake_legs,
         sum(amount) FILTER (WHERE category='bbj_contribution') bbj_legs
  FROM public.chip_ledger WHERE created_at>'2026-09-05 09:05:01.025254+00' and created_at<='2026-09-12 05:05:00.174953+00'
  AND 'table_stack' IN (from_type,to_type)
)
SELECT * FROM cash;

-- Cash hand keys were md5('ca-hand:<table>:<number>') during this interval.
-- Compare each named rake record to the committed stack drop. A missing
-- receipt proves an unmatched booking, not the identity of a creditor.
-- Replays can cross midnight. Match the full interval before aggregating.
WITH hands AS MATERIALIZED (
  SELECT table_id,hand_id,
    CASE WHEN status='succeeded' THEN (result->>'rake')::numeric END AS rake,
    CASE WHEN status='succeeded' THEN (result->>'bbj')::numeric END AS bbj,
    status
  FROM public.settlement_idempotency_keys
  WHERE first_attempt_at>'2026-09-05 09:05:01.025254+00'
    AND first_attempt_at<='2026-09-12 05:05:00.174953+00'
    AND (status='failed' OR (result->>'rake')::numeric>0 OR (result->>'bbj')::numeric>0)
), named AS MATERIALIZED (
  SELECT table_id,md5('ca-hand:'||table_id||':'||(metadata->>'hand_number'))::uuid hand_id,
         rake_amount,bbj_contribution
  FROM public.rake_records WHERE created_at>'2026-09-05 09:05:01.025254+00' and created_at<='2026-09-12 05:05:00.174953+00'
    AND NOT is_tournament AND hand_id IS NOT NULL
), bbj_only AS MATERIALIZED (
  SELECT b.table_id,md5('ca-hand:'||b.table_id||':'||b.hand_number)::uuid hand_id,b.amount
  FROM public.bbj_contributions b
  WHERE b.created_at>'2026-09-05 09:05:01.025254+00' and b.created_at<='2026-09-12 05:05:00.174953+00'
    AND b.hand_id IS NOT NULL AND b.amount=0.01 AND b.hand_number IS NOT NULL
), matches AS (
  SELECT CASE
      WHEN h.status='failed' THEN 'rejected settlement'
      WHEN h.status IS NULL THEN 'no positive drop receipt'
      WHEN n.rake_amount IS NULL AND h.rake=0 AND h.bbj=b.amount THEN 'jackpot only'
      WHEN n.rake_amount IS NULL THEN 'drop without named booking'
      WHEN n.rake_amount=h.rake AND n.bbj_contribution=h.bbj THEN 'matched'
      ELSE 'different amounts' END AS kind,
    coalesce(n.rake_amount,0)-coalesce(h.rake,0) AS rake_gap,
    coalesce(n.bbj_contribution,CASE WHEN h.rake=0 AND b.amount=h.bbj THEN b.amount END,0)
      -coalesce(h.bbj,0) AS bbj_gap
  FROM hands h FULL JOIN named n USING(table_id,hand_id)
  LEFT JOIN bbj_only b USING(table_id,hand_id)
  JOIN public.tables t ON t.id=coalesce(h.table_id,n.table_id)
  WHERE t.tournament_id IS NULL AND (h.status IS DISTINCT FROM 'failed' OR n.rake_amount IS NOT NULL)
)
SELECT kind,count(*) AS hands,sum(rake_gap) AS rake,sum(bbj_gap) AS bbj,
 sum(rake_gap+bbj_gap) AS variance
FROM matches GROUP BY kind ORDER BY kind;

-- A later issuance raises both meter and register and cannot cancel the
-- original unjournalled reduction. Match the later credits independently.
-- Read only. Each row must resolve exactly once, no compensation is issued.
WITH evidence(prior_event, next_event, restore_key, principal) AS (
  VALUES
      (42225428::bigint, 42346932::bigint, 'retired_completed_cash_base:a991531f-00a8-48d3-b0e0-bb340133e114', 33.31::numeric),
      (42219090::bigint, NULL::bigint, 'retired_completed_cash_base:f3464c75-9af7-4c96-b900-5dd1222f4bd1', 193.95::numeric),
      (42223976::bigint, 42227220::bigint, 'retired_cash_base:30d27cae-9d58-44b4-8890-29fc266d50c4:bb88e05e-82f4-4b1d-aaec-8b4304275291', 25.67::numeric),
      (42224615::bigint, 42407664::bigint, 'retired_completed_cash_base:bca4f4e4-3ed8-40dd-a242-18630f84111f', 97.04::numeric),
      (42225415::bigint, 45688930::bigint, 'retired_completed_cash_base:b8175ddd-e464-4e22-9e3d-c94c34ad9177', 40.95::numeric),
      (42225190::bigint, 42607253::bigint, 'retired_completed_cash_base:1c190c1d-a514-4c4e-97a5-7432ddf8f421', 108.11::numeric),
      (42225418::bigint, 42586570::bigint, 'retired_completed_cash_base:161f324c-a74e-4661-87ba-6b5763b332c9', 46.94::numeric),
      (42224942::bigint, 42963055::bigint, 'retired_completed_cash_base:e4cb210f-0347-4bb5-843f-8d6ead005ddb', 75.06::numeric),
      (42225145::bigint, 42963026::bigint, 'retired_completed_cash_base:d7064a1d-6f8f-4553-930a-068d82f8814a', 116.35::numeric),
      (42224078::bigint, 42227812::bigint, 'retired_completed_cash_base:0ead40a9-7a12-45c1-b22e-26c7c7185b52', 398.15::numeric),
      (42222889::bigint, 42226993::bigint, 'retired_cash_base:be28131f-b4f6-4945-8155-325cba88fc80:13b77968-ff66-4e84-bb45-af9deb2393ba', 185.30::numeric),
      (42216019::bigint, 42227249::bigint, 'retired_cash_base:59bed650-414f-4387-8447-899219821d2a:d100a53c-9f2d-44ba-bb95-4733dc8319c2', 203.70::numeric),
      (42224438::bigint, 42243062::bigint, 'retired_completed_cash_base:f725f93f-4736-4f85-bead-0803cdaa3d72', 189.23::numeric),
      (42224079::bigint, 42227803::bigint, 'retired_completed_cash_base:b8b46d89-83af-4aff-8609-36837f4a4d57', 50.27::numeric),
      (42225348::bigint, 42242972::bigint, 'retired_completed_cash_base:b1a47c0f-5f3b-4fc8-b509-3df012bcb0d6', 1907.15::numeric),
      (42224637::bigint, 42228620::bigint, 'retired_completed_cash_base:7d3838d3-8469-4027-a621-d9f8ee21edb3', 291.20::numeric),
      (42220318::bigint, 42248461::bigint, 'retired_completed_cash_base:4c894eed-a387-49ab-8b09-8ddcd9e934e7', 222.70::numeric),
      (42215160::bigint, 42226309::bigint, 'retired_cash_base:5b38a47f-ed3a-46ed-a017-ffe6b5d0d06e:3e83d443-0ad3-4897-89d2-374f7753ae2a', 644.25::numeric),
      (42225991::bigint, 42227823::bigint, 'retired_completed_cash_base:c3a142a1-c91b-41d1-b278-8426161e8645', 621.80::numeric),
      (42224617::bigint, 42228606::bigint, 'retired_completed_cash_base:c10f8be7-d151-4b37-92bf-14ace0175810', 688.83::numeric),
      (42225256::bigint, NULL::bigint, 'retired_completed_cash_base:e9d17d8c-a6b7-4f3a-8a3e-e221f25918fd', 482.25::numeric),
      (42224450::bigint, 42227019::bigint, 'retired_completed_cash_base:f7af6fb0-9d30-410b-8e36-6268af147dc8', 383.90::numeric),
      (42225031::bigint, 42280617::bigint, 'retired_completed_cash_base:25f182ef-1246-4683-b6ef-a22484dddbc2', 125.38::numeric),
      (42225994::bigint, 42227127::bigint, 'retired_completed_cash_base:595f0948-6af9-4926-b10c-e19b0fa02128', 139.55::numeric),
      (42225619::bigint, 42227199::bigint, 'retired_completed_cash_base:1920892b-33ca-402c-8154-485e957e8ee7', 142.30::numeric),
      (42225050::bigint, 42226904::bigint, 'retired_cash_base:238b18b1-4a66-45ec-8b78-c0791c6d8367:a8d58981-d2d3-413a-a076-565628e4d59d', 100.00::numeric),
      (42223835::bigint, 42231138::bigint, 'retired_completed_cash_base:90efc416-91be-4a7c-a4c0-da6ecc13175c', 794.86::numeric),
      (42224786::bigint, 42227094::bigint, 'retired_cash_base:8d43eeeb-2b30-4350-bd7f-7cda0e3b94c4:d42f1dc7-6f65-4ab1-8c77-cf8196128747', 173.00::numeric),
      (42215269::bigint, 42243051::bigint, 'retired_completed_cash_base:397e84e5-5d6c-407a-8dba-3dda54281325', 1127.83::numeric),
      (42224788::bigint, 42227102::bigint, 'retired_cash_base:8d43eeeb-2b30-4350-bd7f-7cda0e3b94c4:ceb44c7b-4b08-4d20-8cab-c91d30feddd1', 448.73::numeric),
      (42225423::bigint, 42226972::bigint, 'retired_cash_base:342aed62-7c7b-42e6-9d96-dd0abbe93ae5:4af8a9d3-31b8-4ea9-a3d6-9e88d8dc8a9b', 496.75::numeric),
      (42223531::bigint, 42626673::bigint, 'retired_completed_cash_base:ce8fd21b-5ada-400a-99a8-588c7ace4bf6', 1226.98::numeric),
      (42223574::bigint, 42309154::bigint, 'retired_completed_cash_base:cd822e0f-41eb-4017-b073-d43d911d2a67', 297.50::numeric),
      (42224921::bigint, 42227114::bigint, 'retired_completed_cash_base:beca90c8-4f58-474e-b53c-3c2442a142ae', 171.09::numeric),
      (42225159::bigint, 42227067::bigint, 'retired_cash_base:16cd2682-cca3-4ea4-a8d9-04931a5153ba:db96bbc7-e883-4ec2-bb22-bd7718581daa', 83.10::numeric),
      (42224901::bigint, 42256370::bigint, 'retired_completed_cash_base:ba12de64-627d-43f5-9943-6f7d5bd310ea', 54.30::numeric),
      (42221306::bigint, 42226990::bigint, 'retired_cash_base:9e9598e3-faa1-4488-af2a-22171c15789a:83a8f00d-0646-4713-bb0b-6fba662dbcba', 58.25::numeric),
      (42226027::bigint, 42399949::bigint, 'retired_completed_cash_base:da89bc4c-f938-4d31-b1ad-9ac6535c9231', 35.99::numeric),
      (42225173::bigint, 42227009::bigint, 'retired_cash_base:be28131f-b4f6-4945-8155-325cba88fc80:883d0f87-efea-4d72-a9cf-cad8615388cb', 125.65::numeric),
      (42222096::bigint, 42229002::bigint, 'retired_completed_cash_base:e1a668c1-091a-4e7a-92ed-ff8b009955a7', 813.14::numeric),
      (42219354::bigint, 42228613::bigint, 'retired_completed_cash_base:4247e47b-4727-405f-9afb-ce1e4d86dbf4', 374.49::numeric),
      (42223479::bigint, 42227260::bigint, 'retired_cash_base:59bed650-414f-4387-8447-899219821d2a:1936e56a-5d32-4361-bda0-62287b6ea45d', 286.45::numeric)
), inputs AS (
  SELECT e.*, p.after_row AS a,
         CASE WHEN e.next_event IS NOT NULL THEN n.before_row
              ELSE jsonb_build_object('user_id',s.user_id,'stack',s.stack,'occupancy_id',s.occupancy_id,'left_at',s.left_at,'table_id',s.table_id,'club_id',s.club_id) END AS z
    FROM evidence e
    LEFT JOIN public.union_pnl_inventory_events p
      ON p.event_id = e.prior_event AND p.source_name = 'table_seats'
    LEFT JOIN public.union_pnl_inventory_events n
      ON n.event_id = e.next_event AND n.row_id = p.row_id AND n.source_name = 'table_seats'
    LEFT JOIN public.table_seats s
      ON e.next_event IS NULL AND s.id = p.row_id::uuid AND s.occupancy_id = (p.after_row->>'occupancy_id')::uuid
), verified AS (
 SELECT i.*, m.chip_ledger_id, m.holder_id, m.created_at, m.balance_after - m.balance_before AS actual,
        (a->>'left_at' IS NULL AND t.id IS NOT NULL AND t.tournament_id IS NULL
         AND (z->>'left_at')::timestamptz >= '2026-10-06 15:33:04+00'::timestamptz
         AND (z->>'left_at')::timestamptz < '2026-10-06 15:33:10+00'::timestamptz
         AND z->>'occupancy_id' = a->>'occupancy_id' AND z->>'user_id' = a->>'user_id'
         AND z->>'table_id' = a->>'table_id' AND z->>'club_id' = a->>'club_id'
         AND (z->>'stack')::numeric = i.principal AND (a->>'stack')::numeric = i.principal
         AND right(i.restore_key,37) = ':' || (a->>'occupancy_id') AND r.cohort = 'horse'
         AND m.holder_type = 'player' AND m.holder_id = (a->>'user_id')::uuid
         AND m.action = 'mint' AND m.asset = 'chips' AND m.amount = i.principal
         AND m.balance_after - m.balance_before = i.principal
         AND l.to_entity_id = m.holder_id AND l.club_id = (a->>'club_id')::uuid
         AND l.amount = i.principal AND l.idempotency_key = i.restore_key
         AND l.category = 'refund' AND l.from_type = 'issuance_reserve' AND l.to_type = 'player_wallet'
         AND w.user_id = m.holder_id AND w.amount = i.principal) AS ok
  FROM inputs i
  LEFT JOIN public.tables t ON t.id = (a->>'table_id')::uuid
  LEFT JOIN smarter_private.patterned_identity_retirements r ON r.old_id = (a->>'user_id')::uuid
  LEFT JOIN public.ca_mint_ledger m ON m.op_id = i.restore_key
  LEFT JOIN public.chip_ledger l ON l.id = m.chip_ledger_id
  LEFT JOIN public.wallet_credit_idempotency w ON w.key = i.restore_key
), moved AS (
 SELECT dst.after_row->>'user_id' AS owner_id, (dst.after_row->>'stack')::numeric AS moved_amount,
        (dst.transaction_id = src.transaction_id AND src.transaction_id = closed.transaction_id
         AND dst.transaction_id = '960856307'::xid8
         AND dst.source_name='table_seats' AND src.source_name='table_seats'
         AND closed.source_name='table_seats' AND witness.source_name='table_seats'
         AND dst.before_row->>'left_at' IS NOT NULL AND dst.after_row->>'left_at' IS NULL
         AND src.before_row->>'left_at' IS NULL AND closed.after_row->>'left_at' IS NOT NULL
         AND src.before_row->>'user_id' = dst.after_row->>'user_id'
         AND src.before_row->>'joined_at' = dst.after_row->>'joined_at'
         AND src.before_row->>'club_id' = dst.after_row->>'club_id'
         AND src.before_row->>'occupancy_id' = '5747def2-f0dd-4a9e-9cd3-bb2151cb2701'
         AND dst.after_row->>'occupancy_id' = 'ea2cfe53-4897-41cf-a580-ec47709d707d'
         AND src.after_row->>'occupancy_id' = closed.after_row->>'occupancy_id'
         AND src.row_id = closed.row_id AND dst.row_id = witness.row_id
         AND witness.before_row->>'occupancy_id' = dst.after_row->>'occupancy_id'
         AND witness.before_row->>'user_id' = dst.after_row->>'user_id'
         AND (src.before_row->>'stack')::numeric = 285.07 AND (dst.after_row->>'stack')::numeric = 285.07
         AND (witness.before_row->>'stack')::numeric = 285.07
         AND (src.after_row->>'stack')::numeric = 0 AND (closed.after_row->>'stack')::numeric = 0
         AND NOT EXISTS (SELECT FROM smarter_private.patterned_identity_retirements r
                          WHERE r.old_id=(src.before_row->>'user_id')::uuid)) AS ok
   FROM public.union_pnl_inventory_events dst, public.union_pnl_inventory_events src,
        public.union_pnl_inventory_events closed, public.union_pnl_inventory_events witness
  WHERE dst.event_id=42226309 AND src.event_id=42226310 AND closed.event_id=42226311 AND witness.event_id=43892410
)
SELECT count(*) AS seats, count(*) FILTER (WHERE ok) AS verified,
       count(DISTINCT holder_id) AS owners, count(DISTINCT chip_ledger_id) AS legs,
       count(DISTINCT a->>'occupancy_id') AS occupancies,
       sum(principal) AS removed, sum(actual) AS restored,
       sum(principal) FILTER (WHERE ok AND split_part(restore_key,':',1)='retired_cash_base') AS custody_12,
       sum(principal) FILTER (WHERE ok AND split_part(restore_key,':',1)='retired_completed_cash_base'
                                AND (created_at AT TIME ZONE 'UTC')::date='2026-10-07') AS completed_23,
       sum(principal) FILTER (WHERE ok AND split_part(restore_key,':',1)='retired_completed_cash_base'
                                AND (created_at AT TIME ZONE 'UTC')::date='2026-10-13') AS later_7,
       (SELECT moved_amount FROM moved WHERE ok) AS internal_transfer,
       count(*) FILTER (WHERE NOT coalesce(ok,false)) AS invalid
 FROM verified;

-- Expect no rows. Each money store must have both statement-level guards.
SELECT tgrelid::regclass AS store
FROM pg_catalog.pg_trigger
WHERE tgfoid='public.fn_ca_refuse_replica_money_write()'::regprocedure
GROUP BY tgrelid
HAVING count(*)<>2 OR count(DISTINCT tgtype)<>2
 OR NOT bool_and(tgenabled='A' AND tgtype IN (30,34) AND tgqual IS NULL);
COMMIT;
