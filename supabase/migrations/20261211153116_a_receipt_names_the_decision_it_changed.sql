-- 20261211153116_a_receipt_names_the_decision_it_changed.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- @live-proof: (SELECT relrowsecurity FROM pg_class WHERE oid='public.ca_horse_hand_receipt_decisions'::regclass) AND has_table_privilege('service_role','public.ca_horse_hand_receipt_decisions','INSERT') AND has_table_privilege('service_role','public.ca_horse_hand_receipt_decisions','SELECT') AND NOT has_table_privilege('service_role','public.ca_horse_hand_receipt_decisions','UPDATE') AND NOT has_table_privilege('service_role','public.ca_horse_hand_receipt_decisions','DELETE') AND NOT has_table_privilege('anon','public.ca_horse_hand_receipt_decisions','SELECT') AND NOT has_table_privilege('authenticated','public.ca_horse_hand_receipt_decisions','SELECT') AND NOT EXISTS (SELECT 1 FROM pg_policy WHERE polrelid='public.ca_horse_hand_receipt_decisions'::regclass) AND NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public.ca_horse_hand_receipt_decisions'::regclass AND contype='f')
--
-- WHAT THIS CHANGES, AND WHY:
--
-- A RECEIPT NAMES THE DECISION IT CHANGED (2026-12-11, PLO lead-18 worker
-- guard-v2).
--
-- The per-hand receipt table (migration 20261126004403) holds one row per (hand,
-- receipt): an option changed some decision of the hand, and how many. It does
-- not say WHICH. When the option's Horse acted more than once with the same
-- action, the option guard (scripts/ops/horse-option-guard.mjs) could not tell
-- which decision to value, and on Dec 10 most changes of 13 of the 22 recently
-- switched-on options came back unvalued for that reason or because the OFF
-- line was unknown.
--
-- public.ca_horse_hand_receipt_decisions holds one row per (hand, accepted
-- Horse decision, receipt) for hands a real person was dealt into: the
-- decision's street, the deciding Horse's seat, the accepted action's ordinal
-- in the hand's full action list (hand_history.actions, zero-based), and the
-- OFF action KIND the option was given (the receipt's own `before`; null when
-- the option produced the action itself). The engine notes it after the
-- action was accepted, from numbers already there, and writes it after the
-- hand's own commit (server/src/services/HorseHandReceiptDecisions.ts). A
-- companion table, not a column: the receipt rows and their writer are not
-- touched, so an engine that writes pointers before this table exists loses
-- only pointers, never a receipt.
--
-- NO CARD, AMOUNT OR PERSON. A street word, a seat number, an ordinal, the
-- receipt text (option name and two action words) and an action word. The
-- CHECKs refuse anything else.
--
-- RETENTION FOLLOWS hand_history WITH NO PRUNER, as for the receipts: rows
-- are written only for hands with a person, which are kept for good.
--
-- NO HOT TABLE IS TOUCHED. A new empty table and nothing else: no foreign key
-- (hand_history is a hot table), no trigger, no function, no index beyond the
-- primary key, no ALTER of any existing relation. It needs no install window.
--
-- NO BROWSER ACCESS. RLS on with no policy; PUBLIC, anon and authenticated
-- hold nothing; service_role inserts and reads and cannot update or delete.
--
-- NO HORSE DECISION CHANGES. Nothing on the decision path reads this table.
--
-- One transaction, one schema-cache reload.

BEGIN;
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '8s';

CREATE TABLE public.ca_horse_hand_receipt_decisions (
  hand_id        uuid     NOT NULL,
  action_ordinal smallint NOT NULL,
  receipt        text     NOT NULL,
  street         text     NOT NULL,
  seat           smallint NOT NULL,
  off_action     text,
  CONSTRAINT ca_horse_hand_receipt_decisions_pkey PRIMARY KEY (hand_id, action_ordinal, receipt),
  CONSTRAINT ca_horse_hand_receipt_decisions_receipt_is_option_and_action_kinds CHECK (
    receipt ~ '^[A-Za-z][A-Za-z0-9]{0,63}:(none|fold|check|call|bet|raise|all_in)>(fold|check|call|bet|raise|all_in)$'
  ),
  CONSTRAINT ca_horse_hand_receipt_decisions_street CHECK (street IN ('preflop', 'flop', 'turn', 'river')),
  CONSTRAINT ca_horse_hand_receipt_decisions_seat CHECK (seat BETWEEN 0 AND 15),
  CONSTRAINT ca_horse_hand_receipt_decisions_ordinal CHECK (action_ordinal BETWEEN 0 AND 9999),
  CONSTRAINT ca_horse_hand_receipt_decisions_off_action CHECK (
    off_action IS NULL OR off_action IN ('fold', 'check', 'call', 'bet', 'raise', 'all_in')
  )
);

COMMENT ON TABLE public.ca_horse_hand_receipt_decisions IS
  'One row per (hand, accepted Horse decision, option receipt) for hands a person was dealt into: street, seat, the action''s ordinal in hand_history.actions and the OFF action kind. Never a card, amount or person. hand_id is hand_history.id (no foreign key: hand_history is a hot table). Service role only. Written by server/src/services/HorseHandReceiptDecisions.ts; read by scripts/ops/horse-option-guard-v2-lib.mjs.';

ALTER TABLE public.ca_horse_hand_receipt_decisions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.ca_horse_hand_receipt_decisions FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT ON TABLE public.ca_horse_hand_receipt_decisions TO service_role;

DO $verify$
BEGIN
  IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.ca_horse_hand_receipt_decisions'::regclass) THEN
    RAISE EXCEPTION 'ca_horse_hand_receipt_decisions must keep row level security on';
  END IF;
  IF NOT has_table_privilege('service_role', 'public.ca_horse_hand_receipt_decisions', 'INSERT')
     OR NOT has_table_privilege('service_role', 'public.ca_horse_hand_receipt_decisions', 'SELECT')
     OR has_table_privilege('service_role', 'public.ca_horse_hand_receipt_decisions', 'UPDATE')
     OR has_table_privilege('service_role', 'public.ca_horse_hand_receipt_decisions', 'DELETE')
     OR has_table_privilege('anon', 'public.ca_horse_hand_receipt_decisions', 'SELECT')
     OR has_table_privilege('anon', 'public.ca_horse_hand_receipt_decisions', 'INSERT')
     OR has_table_privilege('authenticated', 'public.ca_horse_hand_receipt_decisions', 'SELECT')
     OR has_table_privilege('authenticated', 'public.ca_horse_hand_receipt_decisions', 'INSERT') THEN
    RAISE EXCEPTION 'ca_horse_hand_receipt_decisions grants are not service-role insert and read only';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_constraint
              WHERE conrelid = 'public.ca_horse_hand_receipt_decisions'::regclass AND contype = 'f') THEN
    RAISE EXCEPTION 'ca_horse_hand_receipt_decisions must carry no foreign key';
  END IF;
END
$verify$;

COMMIT;
