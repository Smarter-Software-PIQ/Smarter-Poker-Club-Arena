-- THE UNION STATEMENT BOARD SIGNS EACH INVOICE BY ITS DIRECTION (owner, 2026-12-14).
-- Dan, verbatim: "THIS WEEKS INVOICE SHOULD OF SHOWN MIDWAY UNION PAYING, NOT
-- COLLECTING" and "MAKE SURE IT NEVER 'CARRY OVER' LIKE THAT".
--
-- settlement_invoices.net_amount on a weekly square-up is the document's
-- magnitude; who pays is breakdown.direction and the from/to party. The board
-- summed the bare magnitude, so MIDWAY-2026-000064 (Midway Union owes The Felt
-- Society 5,140.57) was counted as a club paying the union: Clubs Owe
-- 25,426.32, Union Owes 0.00, Net 25,426.32, Collected 25,426.32, and the
-- week's history total 25,426.32. The truth is Clubs Owe 20,285.75, Union Owes
-- 5,140.57, Net 15,145.18; 20,285.75 collected from clubs and 5,140.57 paid out.
--
-- Root fix: each board row's amount, the totals and the history total are
-- signed by the stored direction (positive: the club owes the union). The
-- board says so in amount_sign_convention, and totals split what was collected
-- from clubs from what the union paid out. 'collected' keeps its old meaning
-- (every payment recorded) for readers deployed before this file. Issued
-- invoices are not touched; no chips, wallets or payments move.
-- @live-proof: position('''amount_sign_convention'', ''positive_club_owes_union''' IN pg_get_functiondef('public.ca_union_statement_board(uuid,date,integer)'::regprocedure)) > 0
-- @live-proof: position('''paid_to_clubs''' IN pg_get_functiondef('public.ca_union_statement_board(uuid,date,integer)'::regprocedure)) > 0
BEGIN;
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '8s';

DO $board$
DECLARE
  original text := pg_get_functiondef('public.ca_union_statement_board(uuid,date,integer)'::regprocedure);
  v text := original;
  edits text[][] := ARRAY[
    -- 1. Each club row: signed by its direction, positive when the club owes.
    ARRAY[
      E'           COALESCE(i.net_amount, 0)       AS amount,\n',
      E'           CASE WHEN i.id IS NULL THEN 0\n'
      || E'                WHEN i.breakdown->>''direction'' = ''union owes club'' THEN -abs(COALESCE(i.net_amount, 0))\n'
      || E'                WHEN i.breakdown->>''direction'' = ''club owes union'' THEN abs(COALESCE(i.net_amount, 0))\n'
      || E'                ELSE COALESCE(i.net_amount, 0) END AS amount,\n'
    ],
    -- 2. The week's history total is the signed net, not a sum of magnitudes.
    ARRAY[
      E'           round(SUM(s.net_amount), 2)               AS total_amount,\n',
      E'           round(SUM(CASE s.breakdown->>''direction''\n'
      || E'                       WHEN ''union owes club'' THEN -abs(s.net_amount)\n'
      || E'                       WHEN ''club owes union'' THEN abs(s.net_amount)\n'
      || E'                       ELSE s.net_amount END), 2) AS total_amount,\n'
    ],
    -- 3. Money in from clubs and money out to clubs are never one figure.
    ARRAY[
      E'''collected'', CASE WHEN coalesce(bool_and(b.payment_details_available),true) THEN round(COALESCE(SUM(b.paid_total), 0), 2) END,\n',
      E'''collected'', CASE WHEN coalesce(bool_and(b.payment_details_available),true) THEN round(COALESCE(SUM(b.paid_total), 0), 2) END,\n'
      || E'                 ''collected_from_clubs'', CASE WHEN coalesce(bool_and(b.payment_details_available),true) THEN round(COALESCE(SUM(b.paid_total) FILTER (WHERE b.amount > 0), 0), 2) END,\n'
      || E'                 ''paid_to_clubs'', CASE WHEN coalesce(bool_and(b.payment_details_available),true) THEN round(COALESCE(SUM(b.paid_total) FILTER (WHERE b.amount < 0), 0), 2) END,\n'
    ],
    -- 4. The board names its sign convention so a reader can refuse the old one.
    ARRAY[
      E'    ''union_id'', p_union_id,\n',
      E'    ''union_id'', p_union_id,\n    ''amount_sign_convention'', ''positive_club_owes_union'',\n'
    ]
  ];
  i int;
BEGIN
  IF position('amount_sign_convention' IN original) > 0 THEN
    RAISE EXCEPTION 'UNION_BOARD_ALREADY_SIGNED';
  END IF;
  FOR i IN 1 .. array_length(edits, 1) LOOP
    IF array_length(string_to_array(v, edits[i][1]), 1) IS DISTINCT FROM 2 THEN
      RAISE EXCEPTION 'UNION_BOARD_SOURCE_CHANGED (edit %)', i;
    END IF;
    v := replace(v, edits[i][1], edits[i][2]);
  END LOOP;
  EXECUTE v;
END;
$board$;

-- Prove it inside the install transaction on the Midway Union board as its
-- owner: every union-owes-club row is negative, every club-owes-union row is
-- positive, and the totals are the signed sums. Nothing is returned or logged.
-- @probe-for: public.ca_union_statement_board
DO $probe$
DECLARE
  b jsonb;
  bad int;
  owner_id uuid;
BEGIN
  SELECT u.owner_id INTO owner_id FROM public.unions u
   WHERE u.id = 'fade0000-0000-0000-0000-000000000001'::uuid;
  IF owner_id IS NOT NULL THEN
    PERFORM set_config('request.jwt.claims',
      jsonb_build_object('sub', owner_id, 'role', 'authenticated')::text, true);
    b := public.ca_union_statement_board('fade0000-0000-0000-0000-000000000001'::uuid, NULL, 8);
    SELECT count(*) INTO bad FROM jsonb_array_elements(b->'clubs') c
     WHERE (c->>'direction' = 'union owes club' AND (c->>'amount')::numeric >= 0)
        OR (c->>'direction' = 'club owes union' AND (c->>'amount')::numeric <= 0);
    IF bad > 0
       OR (b#>>'{totals,net}')::numeric IS DISTINCT FROM
          (SELECT round(COALESCE(sum((c->>'amount')::numeric), 0), 2) FROM jsonb_array_elements(b->'clubs') c)
       OR (b#>>'{totals,union_owes}')::numeric IS DISTINCT FROM
          (SELECT round(COALESCE(sum(-(c->>'amount')::numeric) FILTER (WHERE (c->>'amount')::numeric < 0), 0), 2) FROM jsonb_array_elements(b->'clubs') c)
       OR b->>'amount_sign_convention' IS DISTINCT FROM 'positive_club_owes_union' THEN
      RAISE EXCEPTION 'UNION_BOARD_SIGN_PROBE_FAILED';
    END IF;
    PERFORM set_config('request.jwt.claims', '', true);
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;
COMMIT;
