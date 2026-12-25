#!/usr/bin/env python3
"""Native PostgreSQL 17 proof for club minimum cashout (50-chip standard + per-club setting).

Verifies:
  1. Before migration: a 10-chip cashout succeeds on a Midway Union club (defect reproduced).
  2. Migration installs cleanly against the exact live production pre-image MD5 of
     public.fn_cashier_cashout_transition, with probes, ACLs, post-image MD5, and live-proof passing.
  3. After migration:
     - Midway Union carries settings.min_cashout = 50; Midway Union clubs (via clubs.union_id
       and via union_clubs) inherit 50.00 (source = 'union_default').
     - Standalone clubs without an explicit override default to 50.00 (source = 'standard_default').
     - Cashout of 49.99 on a Midway Union club is REFUSED (23514 cashier_below_min_cashout,
       DETAIL = '50.00') with zero wallet debit, zero escrow row, zero cashout_request row.
     - Cashout of 50.00 on a Midway Union club SUCCEEDS.
     - Club owner/admin raises custom minimum to 100 -> preserves other clubs.settings keys,
       records audit_trail row, refuses 75.00 (DETAIL = '100.00'), allows 100.00.
     - Club owner/admin lowers custom minimum to 25 -> refuses 24.99 (DETAIL = '25.00'),
       allows 25.00.
     - Club owner/admin sets custom minimum to 0 -> allows 1.00 cashout.
     - Club owner/admin resets to standard (NULL) -> returns to Midway Union 50.00 standard,
       refuses 25.00 (DETAIL = '50.00').
     - Existing pending 25.00 cashout created while minimum was 25 can STILL be replayed
       (same op_id), cancelled/declined/approved/expired AFTER club raises minimum to 100.
     - Non-admin player calling fn_set_club_min_cashout is refused ('not_a_club_admin').
     - Signed-out session calling fn_set_club_min_cashout or fn_cashout_request_v2 is refused (28000).
     - Invalid amounts (-1, NaN, Infinity, 12.345, 1000000001) are refused ('invalid_amount').
"""

from __future__ import annotations

import json
import os
import pathlib
import shutil
import socket
import subprocess
import sys
import tempfile

ROOT = pathlib.Path(__file__).resolve().parents[2]
MIGRATION = ROOT / "supabase/migrations/20261219211200_club_minimum_cashout_50_standard_and_per_club_setting.sql"
PG_BIN = os.environ.get("PG_BIN", "/opt/homebrew/bin")

MIDWAY_UNION = "fade0000-0000-0000-0000-000000000001"
CLUB_MIDWAY_DIRECT = "a0000000-0000-0000-0000-000000000001"  # clubs.union_id = MIDWAY_UNION
CLUB_MIDWAY_JOINED = "a0000000-0000-0000-0000-000000000002"  # via union_clubs only
CLUB_STANDALONE = "a0000000-0000-0000-0000-000000000003"     # standalone club

OWNER = "10000000-0000-4000-8000-000000000001"
ADMIN = "10000000-0000-4000-8000-000000000002"
AGENT = "10000000-0000-4000-8000-000000000003"
PLAYER = "10000000-0000-4000-8000-000000000004"
OUTSIDER = "10000000-0000-4000-8000-000000000005"

PREIMAGE_TRANSITION_SQL = r"""
CREATE OR REPLACE FUNCTION public.fn_cashier_cashout_transition(p_action text, p_club_id uuid, p_cashout_id uuid, p_amount numeric, p_expected_actor_id uuid, p_op_id uuid, p_note text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE bank_approval boolean:=false; escalated boolean:=false; actor uuid:=auth.uid();actual_role text;kind text;request_status text;v_release_type text;
 note text:=NULLIF(btrim(p_note),'');fingerprint jsonb;prior public.accounting_cashier_events%ROWTYPE;
 r public.cashout_requests%ROWTYPE;s public.chip_escrow%ROWTYPE;h public.accounting_cashier_events%ROWTYPE;
 e public.accounting_cashier_events%ROWTYPE;member public.club_members%ROWTYPE;agent public.agents%ROWTYPE;
 club public.clubs%ROWTYPE;wallet_before numeric;wallet_after numeric;agent_row_id uuid;assigned uuid;
 request_id uuid:=p_cashout_id;escrow_id uuid;event_id uuid:=gen_random_uuid();invoice_id uuid:=gen_random_uuid();tx_id uuid:=gen_random_uuid();leg_id uuid;
 at_time timestamptz:=transaction_timestamp();issue_time timestamptz;leg_count int;rows_written int;persisted numeric;
 tx_type text;tx_note text;tx_from uuid;tx_to uuid;audience uuid[];payload jsonb;result jsonb;wallet_user uuid;
 old_category text:=current_setting('app.ledger_category',true);old_cp text:=current_setting('app.ledger_counterparty',true);
 old_entity text:=current_setting('app.ledger_counterparty_entity',true);old_key text:=current_setting('app.ledger_idempotency_key',true);
 old_settlement text:=current_setting('app.ledger_settlement',true);old_tournament text:=current_setting('app.ledger_tournament',true);
 old_hand text:=current_setting('app.ledger_hand_id',true);old_tournament_id text:=current_setting('app.ledger_tournament_id',true);
BEGIN
  -- A dead session moves no money and changes no role (20261211015845).
  IF NOT public.fn_caller_session_is_live() THEN
    RAISE EXCEPTION 'SESSION_REVOKED: this session is signed out - sign in again' USING ERRCODE = '28000';
  END IF;
  -- Serialize the existing agreement before any operation/hierarchy/row lock.
  -- Nested callers reacquire the same transaction lock; no new money path.
  IF p_club_id IS NOT NULL THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('agent-agreement:'||p_club_id::text,0));
  END IF;

 IF p_action IS NULL OR p_action NOT IN('hold','approval','release','expiry_refund') OR p_club_id IS NULL OR p_op_id IS NULL
  OR (p_action='hold' AND p_cashout_id IS NOT NULL) OR (p_action<>'hold' AND p_cashout_id IS NULL)
 THEN RAISE EXCEPTION 'cashier_intent_incomplete' USING ERRCODE='22023';END IF;
 IF p_action='expiry_refund' THEN
  IF actor IS NOT NULL OR p_expected_actor_id IS NOT NULL
  THEN RAISE EXCEPTION 'cashier_system_actor_required' USING ERRCODE='42501';END IF;
 ELSE
  IF actor IS NULL OR actor IS DISTINCT FROM p_expected_actor_id
  THEN RAISE EXCEPTION 'cashier_account_changed' USING ERRCODE='42501';END IF;
 END IF;
 IF p_amount IS NULL OR p_amount::text IN('NaN','Infinity','-Infinity') OR p_amount<=0
    OR p_amount>1000000000 OR p_amount<>round(p_amount,2)
 THEN RAISE EXCEPTION 'cashier_invalid_amount' USING ERRCODE='22023';END IF;
 fingerprint:=jsonb_build_object('action',p_action,'actor',actor,'club_id',p_club_id,'cashout_id',p_cashout_id,
   'amount',round(p_amount,2)::text,'note',note);
 PERFORM pg_advisory_xact_lock(hashtextextended('cashout-op:'||COALESCE(actor::text,'system')||':'||p_op_id::text,0));
 -- Hierarchy first: never take a request or wallet row before this scope lock.
 PERFORM pg_advisory_xact_lock(hashtextextended('cashier-hierarchy:'||p_club_id::text,0));
 SELECT * INTO club FROM public.clubs WHERE id=p_club_id FOR UPDATE;
 IF NOT FOUND OR club.owner_id IS NULL THEN RAISE EXCEPTION 'cashier_club_unavailable' USING ERRCODE='23514';END IF;
 SELECT * INTO prior FROM public.accounting_cashier_events WHERE actor_user_id IS NOT DISTINCT FROM actor AND op_id=p_op_id;
 IF FOUND THEN
  IF prior.operation_fingerprint IS DISTINCT FROM fingerprint
  THEN RAISE EXCEPTION 'cashier_operation_conflict' USING ERRCODE='22023';END IF;
  RETURN public.fn_cashier_operation_receipt(prior.id,true);
 END IF;
 IF note IS NOT NULL AND length(note)>2000 THEN RAISE EXCEPTION 'cashier_note_too_long' USING ERRCODE='22023'; END IF;
 -- Legacy chips alone cannot certify a canonical hold, delivery or replay.
 IF EXISTS(SELECT 1 FROM public.chip_transactions t WHERE t.metadata->>'op_id'=p_op_id::text
   AND t.transaction_type IN('cashout_request_escrow','cashout_approved','cashout_cancelled','cashout_denied','cashout_expired_refund')
   AND (t.from_user_id=actor OR t.to_user_id=actor OR (actor IS NULL AND t.transaction_type='cashout_expired_refund')))
 THEN RAISE EXCEPTION 'cashier_legacy_operation_unverified' USING ERRCODE='23514';END IF;
 IF current_setting('app.ledger_autoskip_club_members',true)='1' OR current_setting('app.ledger_autoskip_agents',true)='1'
 THEN RAISE EXCEPTION 'cashier_journal_is_suppressed' USING ERRCODE='23514';END IF;
 IF p_action='hold' THEN
  SELECT agent_id INTO assigned FROM public.club_members WHERE club_id=p_club_id AND user_id=actor;
  PERFORM public.fn_cashier_lock_authority(p_club_id,actor,actor,COALESCE(assigned,club.owner_id));
  SELECT * INTO member FROM public.club_members WHERE club_id=p_club_id AND user_id=actor FOR UPDATE;
  IF NOT FOUND OR COALESCE(member.status,'active') NOT IN('active','approved')
    OR member.role NOT IN('owner','co_owner','admin','super_agent','agent','sub_agent','player','member')
  THEN RAISE EXCEPTION 'cashier_player_wallet_unavailable' USING ERRCODE='42501';END IF;
  actual_role:=member.role;assigned:=COALESCE(member.agent_id,club.owner_id);
  IF assigned IS NULL OR assigned=actor OR public.fn_club_cashier_can_transact(p_club_id,assigned,actor) IS NOT TRUE
    OR COALESCE(public.fn_club_bank_role(p_club_id,assigned),'') NOT IN('owner','co_owner','admin','super_agent','agent','sub_agent')
  THEN RAISE EXCEPTION 'cashier_assigned_cashier_unavailable' USING ERRCODE='42501';END IF;
  IF EXISTS(SELECT 1 FROM public.cashout_requests WHERE club_id=p_club_id AND player_id=actor AND status='pending')
  THEN RAISE EXCEPTION 'cashier_pending_request_exists' USING ERRCODE='23514';END IF;
  request_id:=gen_random_uuid();escrow_id:=gen_random_uuid();kind:='hold';request_status:='pending';wallet_user:=actor;
  wallet_before:=member.chip_balance;
 ELSE
  SELECT * INTO r FROM public.cashout_requests WHERE id=p_cashout_id FOR UPDATE;
  IF NOT FOUND OR r.club_id IS DISTINCT FROM p_club_id OR r.amount IS DISTINCT FROM p_amount
  THEN RAISE EXCEPTION 'cashier_request_intent_mismatch' USING ERRCODE='22023';END IF;
  IF r.status IS DISTINCT FROM 'pending' THEN RAISE EXCEPTION 'cashier_request_already_terminal' USING ERRCODE='23514';END IF;
  SELECT * INTO s FROM public.chip_escrow WHERE cashout_request_id=r.id FOR UPDATE;
  IF NOT FOUND OR s.club_id IS DISTINCT FROM r.club_id OR s.player_id IS DISTINCT FROM r.player_id
    OR s.amount IS DISTINCT FROM r.amount OR s.table_id IS NOT NULL OR s.released_at IS NOT NULL OR s.release_type IS NOT NULL
    OR s.locked_at IS DISTINCT FROM r.created_at
  THEN RAISE EXCEPTION 'cashier_escrow_unverified' USING ERRCODE='23514';END IF;
  SELECT * INTO h FROM public.accounting_cashier_events WHERE cashout_id=r.id AND event_slot='hold';
  IF NOT FOUND THEN RAISE EXCEPTION 'cashier_legacy_hold_unverified' USING ERRCODE='23514';END IF;
  PERFORM public.fn_cashier_operation_receipt(h.id,true);
  escrow_id:=s.id;assigned:=r.agent_id;
  PERFORM public.fn_cashier_lock_authority(p_club_id,actor,r.player_id,assigned);
  escalated:=EXISTS(SELECT 1 FROM public.club_cashout_escalations WHERE cashout_id=r.id);
  IF p_action='expiry_refund' THEN kind:='expiry_refund';actual_role:='system';
  ELSIF p_action='release' AND actor=r.player_id THEN kind:='cancellation';
  ELSE
   actual_role:=public.fn_club_bank_role(p_club_id,actor);
   IF actor=r.player_id OR COALESCE(actual_role,'') NOT IN('owner','co_owner','admin','super_agent','agent','sub_agent')
      OR public.fn_club_cashier_can_transact(p_club_id,actor,r.player_id) IS NOT TRUE
   THEN RAISE EXCEPTION 'cashier_current_authority_required' USING ERRCODE='42501';END IF;
   IF escalated AND coalesce(public.fn_club_notice_role(p_club_id,actor),'') NOT IN ('owner','co_owner','admin') THEN RAISE EXCEPTION 'Escalated Cashouts Require Club Management' USING ERRCODE='42501'; END IF;
   kind:=CASE p_action WHEN 'approval' THEN 'approval' ELSE 'decline' END;
  END IF;
  request_status:=CASE kind WHEN 'approval' THEN 'approved' WHEN 'cancellation' THEN 'cancelled' WHEN 'decline' THEN 'rejected' ELSE 'expired' END;
  v_release_type:=CASE kind WHEN 'approval' THEN 'completed' ELSE request_status END;
  bank_approval:=kind='approval' AND escalated;
  IF bank_approval THEN
   wallet_before:=club.chip_treasury;wallet_user:=p_club_id;
  ELSIF kind='approval' THEN
   agent_row_id:=public.fn_ensure_agent_row(p_club_id,actor,actual_role);
   SELECT * INTO agent FROM public.agents WHERE id=agent_row_id AND club_id=p_club_id AND user_id=actor FOR UPDATE;
   IF NOT FOUND THEN RAISE EXCEPTION 'cashier_destination_wallet_unavailable' USING ERRCODE='23503';END IF;
   wallet_before:=agent.agent_wallet_balance;wallet_user:=actor;
  ELSE
   SELECT * INTO member FROM public.club_members WHERE club_id=p_club_id AND user_id=r.player_id FOR UPDATE;
   IF NOT FOUND THEN RAISE EXCEPTION 'cashier_refund_wallet_missing' USING ERRCODE='23503';END IF;
   IF kind='cancellation' THEN
    actual_role:=member.role;
    IF actual_role IS NULL OR actual_role NOT IN('owner','co_owner','admin','super_agent','agent','sub_agent','player','member')
    THEN RAISE EXCEPTION 'cashier_player_role_unavailable' USING ERRCODE='42501';END IF;
   END IF;
   wallet_before:=member.chip_balance;wallet_user:=r.player_id;
  END IF;
 END IF;
 IF wallet_before IS NULL OR wallet_before<0 OR wallet_before::text IN('NaN','Infinity','-Infinity') OR wallet_before<>round(wallet_before,2)
   OR (kind='hold' AND wallet_before<p_amount)
 THEN RAISE EXCEPTION 'cashier_wallet_balance_unverified' USING ERRCODE='23514';END IF;
 wallet_after:=wallet_before+CASE WHEN kind='hold' THEN -p_amount ELSE p_amount END;
 -- Ambient unrelated ledger context must never contaminate this custody leg.
 PERFORM set_config('app.ledger_settlement','',true);PERFORM set_config('app.ledger_tournament','',true);
 PERFORM set_config('app.ledger_hand_id','',true);PERFORM set_config('app.ledger_tournament_id','',true);
 PERFORM public.fn_ca_declare_ledger(CASE WHEN kind='hold' THEN 'escrow_hold' ELSE 'escrow_release' END,
  'escrow',escrow_id,NULL,'cashout:'||request_id::text||CASE WHEN kind='hold' THEN ':hold' ELSE ':release' END,NULL);
 IF bank_approval THEN
  UPDATE public.clubs SET chip_treasury=wallet_after,updated_at=at_time WHERE id=p_club_id RETURNING chip_treasury INTO persisted;
 ELSIF kind='approval' THEN
  UPDATE public.agents SET agent_wallet_balance=wallet_after,updated_at=at_time WHERE id=agent.id RETURNING agent_wallet_balance INTO persisted;
 ELSE
  UPDATE public.club_members SET chip_balance=wallet_after,updated_at=at_time WHERE club_id=member.club_id AND user_id=member.user_id RETURNING chip_balance INTO persisted;
 END IF;
 GET DIAGNOSTICS rows_written=ROW_COUNT;
 IF rows_written<>1 OR persisted IS DISTINCT FROM wallet_after THEN RAISE EXCEPTION 'cashier_wallet_write_missing' USING ERRCODE='23514';END IF;
 PERFORM set_config('app.ledger_category',COALESCE(old_category,''),true);PERFORM set_config('app.ledger_counterparty',COALESCE(old_cp,''),true);
 PERFORM set_config('app.ledger_counterparty_entity',COALESCE(old_entity,''),true);PERFORM set_config('app.ledger_idempotency_key',COALESCE(old_key,''),true);
 PERFORM set_config('app.ledger_settlement',COALESCE(old_settlement,''),true);PERFORM set_config('app.ledger_tournament',COALESCE(old_tournament,''),true);
 PERFORM set_config('app.ledger_hand_id',COALESCE(old_hand,''),true);PERFORM set_config('app.ledger_tournament_id',COALESCE(old_tournament_id,''),true);
 IF kind='hold' THEN
  INSERT INTO public.cashout_requests(id,club_id,player_id,agent_id,amount,status,player_note,created_at,updated_at)
   VALUES(request_id,p_club_id,actor,assigned,p_amount,'pending',note,at_time,at_time) RETURNING * INTO r;
  IF NOT FOUND THEN RAISE EXCEPTION 'cashier_request_write_missing' USING ERRCODE='23514';END IF;
  INSERT INTO public.chip_escrow(id,cashout_request_id,club_id,player_id,amount,locked_at)
   VALUES(escrow_id,request_id,p_club_id,actor,p_amount,at_time) RETURNING * INTO s;
  IF NOT FOUND THEN RAISE EXCEPTION 'cashier_escrow_write_missing' USING ERRCODE='23514';END IF;
 ELSE
  UPDATE public.chip_escrow SET released_at=at_time,release_type=v_release_type WHERE id=escrow_id RETURNING * INTO s;
  IF NOT FOUND THEN RAISE EXCEPTION 'cashier_escrow_write_missing' USING ERRCODE='23514';END IF;
  UPDATE public.cashout_requests SET status=request_status,
   agent_note=CASE WHEN kind IN('approval','decline') THEN note ELSE agent_note END,
   acknowledged_at=CASE WHEN kind IN('approval','decline') THEN at_time ELSE NULL END,
   completed_at=CASE WHEN kind='approval' THEN at_time ELSE NULL END,
   cancelled_at=CASE WHEN kind IN('cancellation','decline','expiry_refund') THEN at_time ELSE NULL END,updated_at=at_time
   WHERE id=request_id RETURNING * INTO r;
  IF NOT FOUND THEN RAISE EXCEPTION 'cashier_request_write_missing' USING ERRCODE='23514';END IF;
 END IF;
 SELECT count(*),(array_agg(id))[1] INTO leg_count,leg_id FROM public.chip_ledger
  WHERE idempotency_key='cashout:'||request_id::text||CASE WHEN kind='hold' THEN ':hold' ELSE ':release' END;
 IF leg_count<>1 THEN RAISE EXCEPTION 'cashier_physical_ledger_missing_or_duplicate' USING ERRCODE='23514';END IF;
 tx_type:=CASE kind WHEN 'hold' THEN 'cashout_request_escrow' WHEN 'approval' THEN 'cashout_approved'
   WHEN 'cancellation' THEN 'cashout_cancelled' WHEN 'decline' THEN 'cashout_denied' ELSE 'cashout_expired_refund' END;
 tx_note:=COALESCE(note,CASE kind WHEN 'hold' THEN 'Cash Out Requested. Chips Held In Escrow'
  WHEN 'approval' THEN CASE WHEN bank_approval THEN 'Cash Out Approved. Escrow Released Into The Club Chip Bank' ELSE 'Cash Out Approved. Escrow Released Into The Agent Wallet' END
  WHEN 'cancellation' THEN 'Cash Out Cancelled. Escrow Returned To Player'
  WHEN 'decline' THEN 'Cash Out Declined. Escrow Returned To Player' ELSE 'Stale Cash Out Expired. Escrow Returned To Player' END);
 tx_from:=CASE WHEN kind IN('hold','approval') THEN r.player_id ELSE actor END;
 tx_to:=CASE kind WHEN 'hold' THEN assigned WHEN 'approval' THEN actor ELSE r.player_id END;
 INSERT INTO public.chip_transactions(id,club_id,from_user_id,to_user_id,amount,transaction_type,notes,related_cashout_id,metadata,balance_after,created_at)
  VALUES(tx_id,p_club_id,tx_from,tx_to,p_amount,tx_type,tx_note,request_id,
   jsonb_build_object('op_id',p_op_id,'cashier_document_version',1,'event_id',event_id,'assigned_agent_id',assigned,
     'actor_user_id',actor,'actor_role',actual_role)||CASE WHEN bank_approval THEN jsonb_build_object('approval_destination','club_bank','destination_club_id',p_club_id) ELSE '{}'::jsonb END,wallet_after,at_time);
 GET DIAGNOSTICS rows_written=ROW_COUNT;
 IF rows_written<>1 THEN RAISE EXCEPTION 'cashier_transaction_write_missing' USING ERRCODE='23514';END IF;
 -- Owner rule (2026-11-24): club owners never receive notifications of other
 -- agents' downline payout requests or decisions unless the owner is the
 -- assigned agent, the acting decider, the payout was escalated to the club
 -- bank, or the assigned agent profile is missing (preserving cardinality>=2).
 SELECT array_agg(DISTINCT x ORDER BY x) INTO audience FROM unnest(
   ARRAY[r.player_id]
   ||CASE WHEN kind IN('approval','decline') THEN ARRAY[actor]
          WHEN assigned IS NOT NULL AND EXISTS(SELECT 1 FROM public.profiles ap WHERE ap.id=assigned) THEN ARRAY[assigned]
          ELSE ARRAY[club.owner_id] END
   ||CASE WHEN kind IN('approval','decline') AND assigned IS NOT NULL
        AND EXISTS(SELECT 1 FROM public.profiles ap WHERE ap.id=assigned)
      THEN ARRAY[assigned] ELSE ARRAY[]::uuid[] END
   ||CASE WHEN kind<>'hold' AND escalated THEN ARRAY[club.owner_id] ELSE ARRAY[]::uuid[] END) x;
 IF cardinality(audience)<2 OR EXISTS(SELECT 1 FROM unnest(audience) x WHERE x IS NULL OR NOT EXISTS(SELECT 1 FROM public.profiles p WHERE p.id=x))
 THEN RAISE EXCEPTION 'cashier_document_audience_unavailable' USING ERRCODE='23514';END IF;
 issue_time:=clock_timestamp();
 INSERT INTO public.accounting_cashier_events(id,contract_version,cashout_id,escrow_id,source_transaction_id,source_ledger_id,invoice_id,event_slot,event_kind,
  hold_event_id,hold_invoice_id,club_id,player_id,assigned_agent_id,actor_user_id,actor_role,ledger_actor_user_id,
  issuer_representative_id,issuer_name,player_name,audience_user_ids,op_id,operation_fingerprint,accepted_note,transaction_note,amount,
  ledger_from_type,ledger_from_entity_id,ledger_to_type,ledger_to_entity_id,wallet_owner_id,wallet_before,wallet_after,occurred_at,issued_at)
 VALUES(event_id,1,request_id,escrow_id,tx_id,leg_id,invoice_id,CASE WHEN kind='hold' THEN 'hold' ELSE 'terminal' END,kind,
  h.id,h.invoice_id,p_club_id,r.player_id,assigned,actor,actual_role,COALESCE(actor,'2d1cd6c3-5700-4af9-a271-d4863fdab20d'::uuid),
  club.owner_id,COALESCE(NULLIF(btrim(club.name),''),'Club'),public.fn_notify_display_name(r.player_id),audience,p_op_id,fingerprint,note,tx_note,p_amount,
  CASE WHEN kind='hold' THEN 'player_wallet' ELSE 'escrow' END,CASE WHEN kind='hold' THEN r.player_id ELSE escrow_id END,
  CASE kind WHEN 'hold' THEN 'escrow' WHEN 'approval' THEN CASE WHEN bank_approval THEN 'club_treasury' ELSE 'agent_wallet' END ELSE 'player_wallet' END,
  CASE kind WHEN 'hold' THEN escrow_id WHEN 'approval' THEN CASE WHEN bank_approval THEN p_club_id ELSE actor END ELSE r.player_id END,wallet_user,wallet_before,wallet_after,at_time,issue_time)
 RETURNING * INTO e;
 IF NOT FOUND THEN RAISE EXCEPTION 'cashier_event_write_missing' USING ERRCODE='23514';END IF;
 payload:=public.fn_cashier_event_payload(e);
 INSERT INTO public.settlement_invoices(id,club_id,invoice_type,from_entity_type,from_entity_id,to_entity_type,to_entity_id,
  gross_amount,net_amount,deductions,breakdown,status,chips_transferred,transferred_at,source_ledger_id,notes,created_at,updated_at)
 VALUES(invoice_id,p_club_id,'cashier_cashout','club',p_club_id::text,'player',r.player_id::text,p_amount,p_amount,0,
  jsonb_build_object('kind','cashier_cashout','cashier',payload),CASE WHEN kind='hold' THEN 'generated' ELSE 'paid' END,kind<>'hold',
  CASE WHEN kind='hold' THEN NULL ELSE at_time END,leg_id,'Recorded cashier chip custody event.',issue_time,issue_time);
 GET DIAGNOSTICS rows_written=ROW_COUNT;
 IF rows_written<>1 THEN RAISE EXCEPTION 'cashier_invoice_write_missing' USING ERRCODE='23514';END IF;
 -- Read stored rows after all triggers; RETURNING alone cannot establish survival.
 IF bank_approval THEN SELECT chip_treasury INTO persisted FROM public.clubs WHERE id=p_club_id;
 ELSIF kind='approval' THEN SELECT agent_wallet_balance INTO persisted FROM public.agents WHERE id=agent.id AND club_id=p_club_id AND user_id=actor;
 ELSE SELECT chip_balance INTO persisted FROM public.club_members WHERE club_id=member.club_id AND user_id=member.user_id AND club_id=p_club_id AND user_id=wallet_user;END IF;
 IF NOT FOUND OR persisted IS DISTINCT FROM wallet_after THEN RAISE EXCEPTION 'cashier_wallet_write_changed' USING ERRCODE='23514';END IF;
 result:=public.fn_cashier_operation_receipt(event_id,false);
 RETURN result;
END $function$;
REVOKE ALL ON FUNCTION public.fn_cashier_cashout_transition(text, uuid, uuid, numeric, uuid, uuid, text) FROM PUBLIC, anon, authenticated, service_role;
"""


def pick_port() -> int:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


class Db:
    def __init__(self, port: int):
        self.port = port

    def run(self, sql: str, expect_error: bool = False) -> subprocess.CompletedProcess[str]:
        cmd = [
            f"{PG_BIN}/psql",
            "-h", "127.0.0.1",
            "-p", str(self.port),
            "-U", "postgres",
            "-d", "postgres",
            "-v", "ON_ERROR_STOP=1",
            "-At",
            "-c", sql,
        ]
        res = subprocess.run(cmd, capture_output=True, text=True)
        if not expect_error and res.returncode != 0:
            raise RuntimeError(f"psql failed:\nSTDOUT:\n{res.stdout}\nSTDERR:\n{res.stderr}")
        return res

    def scalar(self, sql: str) -> str:
        return self.run(sql).stdout.strip().splitlines()[-1]


def main() -> int:
    print_postimage_only = "--print-postimage" in sys.argv
    base_tmp = os.environ.get("TMPDIR") or tempfile.gettempdir()
    pgdata = tempfile.mkdtemp(prefix="min-cashout-pg17-", dir=base_tmp)
    port = pick_port()
    checks = 0

    def check(label: str, actual: str, expected: str) -> None:
        nonlocal checks
        checks += 1
        if actual != expected:
            raise AssertionError(f"FAIL {label}: actual={actual!r}, expected={expected!r}")
        print(f"PASS {label} (actual={actual!r})")

    try:
        subprocess.run(
            [f"{PG_BIN}/initdb", "-D", pgdata, "-U", "postgres", "-A", "trust", "--no-locale", "-E", "UTF8"],
            check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
        )
        subprocess.run(
            [f"{PG_BIN}/pg_ctl", "-D", pgdata, "-o", f"-p {port} -k '' -h 127.0.0.1", "-l", f"{pgdata}/pg.log", "start"],
            check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
        )
        db = Db(port)

        # Bootstrap minimal realistic schema matching production types and triggers.
        db.run("""
            CREATE ROLE anon NOLOGIN;
            CREATE ROLE authenticated NOLOGIN;
            CREATE ROLE service_role NOLOGIN;
            CREATE SCHEMA IF NOT EXISTS auth;
            CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
              SELECT NULLIF(current_setting('request.jwt.claim.sub', true), '')::uuid;
            $$;
            CREATE OR REPLACE FUNCTION public.fn_caller_session_is_live() RETURNS boolean LANGUAGE sql STABLE AS $$
              SELECT COALESCE(current_setting('app.test_session_live', true), '1') = '1';
            $$;
            CREATE TABLE public.profiles (
              id uuid PRIMARY KEY,
              display_name text
            );
            CREATE TABLE public.unions (
              id uuid PRIMARY KEY,
              name text NOT NULL,
              settings jsonb NOT NULL DEFAULT '{}'::jsonb,
              updated_at timestamptz DEFAULT now()
            );
            CREATE TABLE public.clubs (
              id uuid PRIMARY KEY,
              name text NOT NULL,
              owner_id uuid NOT NULL,
              union_id uuid,
              chip_treasury numeric(20,2) NOT NULL DEFAULT 0,
              settings jsonb NOT NULL DEFAULT '{"rake_cap":15,"default_rake_percent":5}'::jsonb,
              updated_at timestamptz DEFAULT now()
            );
            CREATE TABLE public.union_clubs (
              id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
              union_id uuid NOT NULL,
              club_id uuid NOT NULL,
              joined_at timestamptz NOT NULL DEFAULT now()
            );
            CREATE TABLE public.club_members (
              club_id uuid NOT NULL,
              user_id uuid NOT NULL,
              role text NOT NULL DEFAULT 'player',
              status text NOT NULL DEFAULT 'active',
              is_active boolean DEFAULT true,
              agent_id uuid,
              chip_balance numeric(20,2) NOT NULL DEFAULT 0,
              updated_at timestamptz DEFAULT now(),
              PRIMARY KEY (club_id, user_id)
            );
            CREATE TABLE public.agents (
              id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
              club_id uuid NOT NULL,
              user_id uuid NOT NULL,
              agent_wallet_balance numeric(20,2) NOT NULL DEFAULT 0,
              updated_at timestamptz DEFAULT now(),
              UNIQUE (club_id, user_id)
            );
            CREATE TABLE public.cashout_requests (
              id uuid PRIMARY KEY,
              club_id uuid NOT NULL,
              player_id uuid NOT NULL,
              agent_id uuid NOT NULL,
              amount numeric(20,2) NOT NULL,
              status text NOT NULL,
              player_note text,
              agent_note text,
              acknowledged_at timestamptz,
              completed_at timestamptz,
              cancelled_at timestamptz,
              created_at timestamptz NOT NULL,
              updated_at timestamptz NOT NULL
            );
            CREATE TABLE public.chip_escrow (
              id uuid PRIMARY KEY,
              cashout_request_id uuid NOT NULL,
              club_id uuid NOT NULL,
              player_id uuid NOT NULL,
              amount numeric(20,2) NOT NULL,
              table_id uuid,
              locked_at timestamptz NOT NULL,
              released_at timestamptz,
              release_type text
            );
            CREATE TABLE public.club_cashout_escalations (
              cashout_id uuid PRIMARY KEY
            );
            CREATE TABLE public.chip_ledger (
              id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
              idempotency_key text NOT NULL
            );
            CREATE TABLE public.chip_transactions (
              id uuid PRIMARY KEY,
              club_id uuid NOT NULL,
              from_user_id uuid,
              to_user_id uuid,
              amount numeric(20,2) NOT NULL,
              transaction_type text NOT NULL,
              notes text,
              related_cashout_id uuid,
              metadata jsonb,
              balance_after numeric(20,2),
              created_at timestamptz NOT NULL
            );
            CREATE TABLE public.accounting_cashier_events (
              id uuid PRIMARY KEY,
              contract_version int NOT NULL,
              cashout_id uuid NOT NULL,
              escrow_id uuid NOT NULL,
              source_transaction_id uuid NOT NULL,
              source_ledger_id uuid NOT NULL,
              invoice_id uuid NOT NULL,
              event_slot text NOT NULL,
              event_kind text NOT NULL,
              hold_event_id uuid,
              hold_invoice_id uuid,
              club_id uuid NOT NULL,
              player_id uuid NOT NULL,
              assigned_agent_id uuid NOT NULL,
              actor_user_id uuid,
              actor_role text NOT NULL,
              ledger_actor_user_id uuid NOT NULL,
              issuer_representative_id uuid NOT NULL,
              issuer_name text NOT NULL,
              player_name text NOT NULL,
              audience_user_ids uuid[] NOT NULL,
              op_id uuid NOT NULL,
              operation_fingerprint jsonb NOT NULL,
              accepted_note text,
              transaction_note text,
              amount numeric(20,2) NOT NULL,
              ledger_from_type text NOT NULL,
              ledger_from_entity_id uuid NOT NULL,
              ledger_to_type text NOT NULL,
              ledger_to_entity_id uuid NOT NULL,
              wallet_owner_id uuid NOT NULL,
              wallet_before numeric(20,2) NOT NULL,
              wallet_after numeric(20,2) NOT NULL,
              occurred_at timestamptz NOT NULL,
              issued_at timestamptz NOT NULL
            );
            CREATE TABLE public.settlement_invoices (
              id uuid PRIMARY KEY,
              club_id uuid NOT NULL,
              invoice_type text NOT NULL,
              from_entity_type text NOT NULL,
              from_entity_id text NOT NULL,
              to_entity_type text NOT NULL,
              to_entity_id text NOT NULL,
              gross_amount numeric(20,2) NOT NULL,
              net_amount numeric(20,2) NOT NULL,
              deductions numeric(20,2) NOT NULL,
              breakdown jsonb NOT NULL,
              status text NOT NULL,
              chips_transferred boolean NOT NULL,
              transferred_at timestamptz,
              source_ledger_id uuid,
              notes text,
              created_at timestamptz NOT NULL,
              updated_at timestamptz NOT NULL
            );
            CREATE TABLE public.audit_trail (
              id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
              actor_id uuid,
              actor_role text,
              action text,
              target_type text,
              target_id uuid,
              club_id uuid,
              before_state jsonb,
              after_state jsonb,
              created_at timestamptz DEFAULT now()
            );

            CREATE OR REPLACE FUNCTION public.fn_club_role(p_user_id uuid, p_club_id uuid) RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
              SELECT CASE WHEN EXISTS (SELECT 1 FROM public.clubs c WHERE c.id = p_club_id AND c.owner_id = p_user_id) THEN 'owner'
                     ELSE (SELECT m.role FROM public.club_members m WHERE m.user_id = p_user_id AND m.club_id = p_club_id LIMIT 1) END;
            $$;
            CREATE OR REPLACE FUNCTION public.fn_ca_is_club_staff(p_club_id uuid, p_user_id uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
              SELECT p_user_id IS NOT NULL AND (
                EXISTS (SELECT 1 FROM public.club_members m WHERE m.club_id = p_club_id AND m.user_id = p_user_id
                  AND COALESCE(m.is_active, true) AND COALESCE(m.status, 'active') IN ('active', 'approved')
                  AND m.role IN ('owner', 'co_owner', 'admin'))
                OR EXISTS (SELECT 1 FROM public.clubs c WHERE c.id = p_club_id AND c.owner_id = p_user_id)
              );
            $$;
            CREATE OR REPLACE FUNCTION public.fn_audit_actor_role(p_club_id uuid, p_actor uuid) RETURNS text LANGUAGE sql STABLE AS $$
              SELECT COALESCE(public.fn_club_role(p_actor, p_club_id), 'unknown');
            $$;
            CREATE OR REPLACE FUNCTION public.fn_audit_club_settings_change() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
            BEGIN
              IF auth.uid() IS NOT NULL AND OLD.settings IS DISTINCT FROM NEW.settings THEN
                INSERT INTO public.audit_trail(actor_id, actor_role, action, target_type, target_id, club_id, before_state, after_state)
                VALUES (auth.uid(), public.fn_audit_actor_role(NEW.id, auth.uid()), 'update_club_settings', 'club', NEW.id, NEW.id,
                        jsonb_build_object('settings', OLD.settings), jsonb_build_object('settings', NEW.settings));
              END IF;
              RETURN NEW;
            END;
            $$;
            CREATE TRIGGER trg_audit_club_settings AFTER UPDATE ON public.clubs FOR EACH ROW EXECUTE FUNCTION public.fn_audit_club_settings_change();

            -- Minimal stubs for cashier helpers called by fn_cashier_cashout_transition.
            CREATE OR REPLACE FUNCTION public.fn_cashier_lock_authority(uuid, uuid, uuid, uuid) RETURNS void LANGUAGE sql AS $$ SELECT; $$;
            CREATE OR REPLACE FUNCTION public.fn_club_cashier_can_transact(uuid, uuid, uuid) RETURNS boolean LANGUAGE sql AS $$ SELECT true; $$;
            CREATE OR REPLACE FUNCTION public.fn_club_bank_role(p_club_id uuid, p_user_id uuid) RETURNS text LANGUAGE sql AS $$
              SELECT public.fn_club_role(p_user_id, p_club_id);
            $$;
            CREATE OR REPLACE FUNCTION public.fn_club_notice_role(p_club_id uuid, p_user_id uuid) RETURNS text LANGUAGE sql AS $$
              SELECT public.fn_club_role(p_user_id, p_club_id);
            $$;
            CREATE OR REPLACE FUNCTION public.fn_ensure_agent_row(p_club_id uuid, p_user_id uuid, p_role text) RETURNS uuid LANGUAGE plpgsql AS $$
            DECLARE v_id uuid;
            BEGIN
              INSERT INTO public.agents(club_id, user_id, agent_wallet_balance) VALUES (p_club_id, p_user_id, 0)
              ON CONFLICT (club_id, user_id) DO NOTHING;
              SELECT id INTO v_id FROM public.agents WHERE club_id = p_club_id AND user_id = p_user_id;
              RETURN v_id;
            END;
            $$;
            CREATE OR REPLACE FUNCTION public.fn_ca_declare_ledger(p_cat text, p_cp text, p_entity uuid, p_meta jsonb, p_key text, p_note text) RETURNS void LANGUAGE plpgsql AS $$
            BEGIN
              PERFORM set_config('app.ledger_idempotency_key', COALESCE(p_key, ''), true);
            END;
            $$;
            CREATE OR REPLACE FUNCTION public.fn_trg_write_ledger() RETURNS trigger LANGUAGE plpgsql AS $$
            BEGIN
              IF COALESCE(current_setting('app.ledger_idempotency_key', true), '') <> '' THEN
                INSERT INTO public.chip_ledger(idempotency_key) VALUES (current_setting('app.ledger_idempotency_key', true));
              END IF;
              RETURN NEW;
            END;
            $$;
            CREATE TRIGGER trg_cm_ledger AFTER UPDATE OF chip_balance ON public.club_members FOR EACH ROW EXECUTE FUNCTION public.fn_trg_write_ledger();
            CREATE TRIGGER trg_ag_ledger AFTER UPDATE OF agent_wallet_balance ON public.agents FOR EACH ROW EXECUTE FUNCTION public.fn_trg_write_ledger();
            CREATE OR REPLACE FUNCTION public.fn_notify_display_name(p_user uuid) RETURNS text LANGUAGE sql AS $$
              SELECT COALESCE((SELECT display_name FROM public.profiles WHERE id = p_user), 'Player');
            $$;
            CREATE OR REPLACE FUNCTION public.fn_cashier_event_payload(e public.accounting_cashier_events) RETURNS jsonb LANGUAGE sql AS $$
              SELECT jsonb_build_object('event_id', e.id, 'event_kind', e.event_kind, 'amount', e.amount);
            $$;
            CREATE OR REPLACE FUNCTION public.fn_cashier_operation_receipt(p_event_id uuid, p_replayed boolean) RETURNS jsonb LANGUAGE sql AS $$
              SELECT jsonb_build_object(
                'success', true,
                'replayed', p_replayed,
                'event_id', e.id,
                'cashout_id', e.cashout_id,
                'event_kind', e.event_kind,
                'amount', round(e.amount, 2)::text
              ) FROM public.accounting_cashier_events e WHERE e.id = p_event_id;
            $$;
        """)

        db.run(PREIMAGE_TRANSITION_SQL)
        db.run("""
            CREATE OR REPLACE FUNCTION public.fn_cashout_request_v2(p_club_id uuid, p_amount numeric, p_expected_actor_id uuid, p_op_id uuid, p_note text DEFAULT NULL::text)
             RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
            AS $$ SELECT public.fn_cashier_cashout_transition('hold', p_club_id, NULL, p_amount, p_expected_actor_id, p_op_id, p_note); $$;
            CREATE OR REPLACE FUNCTION public.fn_cashout_approve_v2(p_cashout_id uuid, p_club_id uuid, p_amount numeric, p_expected_actor_id uuid, p_op_id uuid, p_note text DEFAULT NULL::text)
             RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
            AS $$ SELECT public.fn_cashier_cashout_transition('approval', p_club_id, p_cashout_id, p_amount, p_expected_actor_id, p_op_id, p_note); $$;
            CREATE OR REPLACE FUNCTION public.fn_cashout_release_v2(p_cashout_id uuid, p_club_id uuid, p_amount numeric, p_expected_actor_id uuid, p_op_id uuid, p_note text DEFAULT NULL::text)
             RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
            AS $$ SELECT public.fn_cashier_cashout_transition('release', p_club_id, p_cashout_id, p_amount, p_expected_actor_id, p_op_id, p_note); $$;
        """)

        # Verify exact pre-image MD5 matches live production!
        pre_md5 = db.scalar("SELECT md5(pg_get_functiondef('public.fn_cashier_cashout_transition(text,uuid,uuid,numeric,uuid,uuid,text)'::regprocedure))")
        check("Pre-image MD5 matches live production", pre_md5, "4199d65c561012186a472f53ba43d2b6")

        # Seed Midway Union, 2 Midway clubs (one via clubs.union_id, one via union_clubs), 1 standalone club, and users.
        db.run(f"""
            INSERT INTO public.profiles(id, display_name) VALUES
              ('{OWNER}', 'Owner'), ('{ADMIN}', 'Admin'), ('{AGENT}', 'Agent'), ('{PLAYER}', 'Player'), ('{OUTSIDER}', 'Outsider');
            INSERT INTO public.unions(id, name, settings) VALUES
              ('{MIDWAY_UNION}', 'Midway Union', '{{"eco_rate":0.1}}'::jsonb);
            INSERT INTO public.clubs(id, name, owner_id, union_id, settings) VALUES
              ('{CLUB_MIDWAY_DIRECT}', 'The Felt Society', '{OWNER}', '{MIDWAY_UNION}', '{{"rake_cap":15,"allow_straddle":true}}'::jsonb),
              ('{CLUB_MIDWAY_JOINED}', 'Joined Union Club', '{OWNER}', NULL, '{{"rake_cap":15}}'::jsonb),
              ('{CLUB_STANDALONE}', 'Standalone Club', '{OWNER}', NULL, '{{"rake_cap":15}}'::jsonb);
            INSERT INTO public.union_clubs(union_id, club_id) VALUES
              ('{MIDWAY_UNION}', '{CLUB_MIDWAY_DIRECT}'),
              ('{MIDWAY_UNION}', '{CLUB_MIDWAY_JOINED}');
            INSERT INTO public.club_members(club_id, user_id, role, agent_id, chip_balance) VALUES
              ('{CLUB_MIDWAY_DIRECT}', '{OWNER}', 'owner', NULL, 1000),
              ('{CLUB_MIDWAY_DIRECT}', '{ADMIN}', 'admin', NULL, 1000),
              ('{CLUB_MIDWAY_DIRECT}', '{AGENT}', 'agent', '{OWNER}', 1000),
              ('{CLUB_MIDWAY_DIRECT}', '{PLAYER}', 'player', '{AGENT}', 500),
              ('{CLUB_MIDWAY_JOINED}', '{OWNER}', 'owner', NULL, 1000),
              ('{CLUB_MIDWAY_JOINED}', '{PLAYER}', 'player', '{OWNER}', 500),
              ('{CLUB_STANDALONE}', '{OWNER}', 'owner', NULL, 1000),
              ('{CLUB_STANDALONE}', '{PLAYER}', 'player', '{OWNER}', 500);
        """)

        # 1. BEFORE FIX: 10-chip cashout succeeds on Midway Union club (defect reproduced).
        before_hold = json.loads(db.scalar(f"""
            SELECT set_config('request.jwt.claim.sub', '{PLAYER}', false);
            SELECT public.fn_cashout_request_v2('{CLUB_MIDWAY_DIRECT}', 10.00, '{PLAYER}', 'b0000000-0000-4000-8000-000000000001', 'before fix');
        """))
        check("BEFORE FIX: 10-chip cashout succeeds on Midway Union club (defect reproduced)", str(before_hold["success"]), "True")
        # Release that hold so player has no pending cashout before applying migration.
        db.run(f"""
            SELECT set_config('request.jwt.claim.sub', '{PLAYER}', false);
            SELECT public.fn_cashout_release_v2('{before_hold["cashout_id"]}', '{CLUB_MIDWAY_DIRECT}', 10.00, '{PLAYER}', 'b0000000-0000-4000-8000-000000000002', 'cleanup');
        """)

        if print_postimage_only:
            mig_text = MIGRATION.read_text()
            # Temporarily bypass postimage assertion to extract exact MD5.
            mig_text_no_post = mig_text.split("DO $postimage$")[0] + "\nCOMMIT;\n"
            db.run(mig_text_no_post)
            post_md5 = db.scalar("SELECT md5(pg_get_functiondef('public.fn_cashier_cashout_transition(text,uuid,uuid,numeric,uuid,uuid,text)'::regprocedure))")
            print("POSTIMAGE:", post_md5)
            return 0

        # 2. APPLY REAL MIGRATION (verifies pre-image, probes, post-image, ACLs, postcheck).
        db.run(MIGRATION.read_text())

        # Verify @live-proof passes.
        live_proof = db.scalar(f"""
            SELECT (
              to_regprocedure('public.fn_club_effective_min_cashout(uuid)') IS NOT NULL
              AND to_regprocedure('public.fn_club_min_cashout_setting(uuid)') IS NOT NULL
              AND to_regprocedure('public.fn_set_club_min_cashout(uuid,numeric)') IS NOT NULL
              AND position('CLUB_MIN_CASHOUT_50_20261219' IN pg_get_functiondef('public.fn_cashier_cashout_transition(text,uuid,uuid,numeric,uuid,uuid,text)'::regprocedure)) > 0
              AND COALESCE((SELECT (settings->>'min_cashout')::numeric FROM public.unions WHERE id = '{MIDWAY_UNION}'), 50) = 50
            );
        """)
        check("AFTER FIX: migration live-proof passes", live_proof, "t")

        # 3. Verify defaults across all 3 clubs + member/non-member visibility.
        s_direct = json.loads(db.scalar(f"""
            SELECT set_config('request.jwt.claim.sub', '{PLAYER}', false);
            SELECT public.fn_club_min_cashout_setting('{CLUB_MIDWAY_DIRECT}');
        """))
        check("Midway direct club default min_cashout = 50", f'{float(s_direct["min_cashout"]):.2f}', "50.00")
        check("Midway direct club source = union_default", s_direct["source"], "union_default")
        check("Midway direct club player can_edit = false", str(s_direct["can_edit"]), "False")

        s_joined = json.loads(db.scalar(f"""
            SELECT set_config('request.jwt.claim.sub', '{OWNER}', false);
            SELECT public.fn_club_min_cashout_setting('{CLUB_MIDWAY_JOINED}');
        """))
        check("Midway union_clubs-only club default min_cashout = 50", f'{float(s_joined["min_cashout"]):.2f}', "50.00")
        check("Midway union_clubs-only club source = union_default", s_joined["source"], "union_default")
        check("Midway union_clubs-only club owner can_edit = true", str(s_joined["can_edit"]), "True")

        s_standalone = json.loads(db.scalar(f"""
            SELECT set_config('request.jwt.claim.sub', '{OWNER}', false);
            SELECT public.fn_club_min_cashout_setting('{CLUB_STANDALONE}');
        """))
        check("Standalone club default min_cashout = 50", f'{float(s_standalone["min_cashout"]):.2f}', "50.00")
        check("Standalone club source = standard_default", s_standalone["source"], "standard_default")

        s_outsider = db.scalar(f"""
            SELECT set_config('request.jwt.claim.sub', '{OUTSIDER}', false);
            SELECT COALESCE(public.fn_club_min_cashout_setting('{CLUB_MIDWAY_DIRECT}')::text, 'NULL');
        """)
        check("Non-member receives NULL from fn_club_min_cashout_setting", s_outsider, "NULL")

        # 4. Cashout of 49.99 on Midway Union club is REFUSED with 23514 + DETAIL 50.00.
        res_4999 = db.run(f"""
            SELECT set_config('request.jwt.claim.sub', '{PLAYER}', false);
            SELECT public.fn_cashout_request_v2('{CLUB_MIDWAY_DIRECT}', 49.99, '{PLAYER}', 'c0000000-0000-4000-8000-000000000001', 'below min');
        """, expect_error=True)
        check("Cashout 49.99 refused with cashier_below_min_cashout", "cashier_below_min_cashout" in res_4999.stderr and "50.00" in res_4999.stderr, True)
        check("Refused cashout leaves player balance untouched (500.00)", db.scalar(f"SELECT chip_balance FROM public.club_members WHERE club_id='{CLUB_MIDWAY_DIRECT}' AND user_id='{PLAYER}'"), "500.00")
        check("Refused cashout creates zero pending request", db.scalar(f"SELECT count(*) FROM public.cashout_requests WHERE club_id='{CLUB_MIDWAY_DIRECT}' AND player_id='{PLAYER}' AND status='pending'"), "0")

        # 5. Cashout of 50.00 on Midway Union club SUCCEEDS.
        ok_50 = json.loads(db.scalar(f"""
            SELECT set_config('request.jwt.claim.sub', '{PLAYER}', false);
            SELECT public.fn_cashout_request_v2('{CLUB_MIDWAY_DIRECT}', 50.00, '{PLAYER}', 'c0000000-0000-4000-8000-000000000002', 'exact 50');
        """))
        check("Cashout 50.00 succeeds on Midway Union club", str(ok_50["success"]), "True")
        # Release it so player can test further amounts.
        db.run(f"""
            SELECT set_config('request.jwt.claim.sub', '{PLAYER}', false);
            SELECT public.fn_cashout_release_v2('{ok_50["cashout_id"]}', '{CLUB_MIDWAY_DIRECT}', 50.00, '{PLAYER}', 'c0000000-0000-4000-8000-000000000003', 'cancel 50');
        """)

        # 6. Club admin raises custom minimum to 100 -> preserves other settings, writes audit row.
        set_100 = json.loads(db.scalar(f"""
            SELECT set_config('request.jwt.claim.sub', '{ADMIN}', false);
            SELECT public.fn_set_club_min_cashout('{CLUB_MIDWAY_DIRECT}', 100);
        """))
        check("Club admin sets custom min_cashout = 100", f'{set_100["ok"]}|{float(set_100["min_cashout"]):.2f}|{set_100["source"]}', "True|100.00|club")
        check("Other clubs.settings keys preserved untouched", db.scalar(f"SELECT (settings->>'rake_cap') || '|' || (settings->>'allow_straddle') FROM public.clubs WHERE id='{CLUB_MIDWAY_DIRECT}'"), "15|true")
        check("Audit trail recorded update_club_settings", db.scalar(f"SELECT count(*) FROM public.audit_trail WHERE club_id='{CLUB_MIDWAY_DIRECT}' AND action='update_club_settings'"), "1")

        res_75 = db.run(f"""
            SELECT set_config('request.jwt.claim.sub', '{PLAYER}', false);
            SELECT public.fn_cashout_request_v2('{CLUB_MIDWAY_DIRECT}', 75.00, '{PLAYER}', 'c0000000-0000-4000-8000-000000000004', 'below 100');
        """, expect_error=True)
        check("Cashout 75.00 refused under 100 custom minimum", "cashier_below_min_cashout" in res_75.stderr and "100.00" in res_75.stderr, True)
        ok_100 = json.loads(db.scalar(f"""
            SELECT set_config('request.jwt.claim.sub', '{PLAYER}', false);
            SELECT public.fn_cashout_request_v2('{CLUB_MIDWAY_DIRECT}', 100.00, '{PLAYER}', 'c0000000-0000-4000-8000-000000000005', 'exact 100');
        """))
        check("Cashout 100.00 succeeds under 100 custom minimum", str(ok_100["success"]), "True")
        db.run(f"""
            SELECT set_config('request.jwt.claim.sub', '{PLAYER}', false);
            SELECT public.fn_cashout_release_v2('{ok_100["cashout_id"]}', '{CLUB_MIDWAY_DIRECT}', 100.00, '{PLAYER}', 'c0000000-0000-4000-8000-000000000006', 'cancel 100');
        """)

        # 7. Club owner lowers custom minimum to 25 -> 24.99 refused, 25 succeeds; then raises to 100 while 25 is pending -> replay & approval still work!
        set_25 = json.loads(db.scalar(f"""
            SELECT set_config('request.jwt.claim.sub', '{OWNER}', false);
            SELECT public.fn_set_club_min_cashout('{CLUB_MIDWAY_DIRECT}', 25);
        """))
        check("Club owner lowers custom min_cashout = 25", f'{set_25["ok"]}|{float(set_25["min_cashout"]):.2f}', "True|25.00")
        res_2499 = db.run(f"""
            SELECT set_config('request.jwt.claim.sub', '{PLAYER}', false);
            SELECT public.fn_cashout_request_v2('{CLUB_MIDWAY_DIRECT}', 24.99, '{PLAYER}', 'c0000000-0000-4000-8000-000000000007', 'below 25');
        """, expect_error=True)
        check("Cashout 24.99 refused under 25 custom minimum", "cashier_below_min_cashout" in res_2499.stderr and "25.00" in res_2499.stderr, True)

        ok_25 = json.loads(db.scalar(f"""
            SELECT set_config('request.jwt.claim.sub', '{PLAYER}', false);
            SELECT public.fn_cashout_request_v2('{CLUB_MIDWAY_DIRECT}', 25.00, '{PLAYER}', 'c0000000-0000-4000-8000-000000000008', 'exact 25');
        """))
        check("Cashout 25.00 succeeds under 25 custom minimum", str(ok_25["success"]), "True")

        # Raise minimum back to 100 while 25.00 hold is pending!
        db.run(f"""
            SELECT set_config('request.jwt.claim.sub', '{OWNER}', false);
            SELECT public.fn_set_club_min_cashout('{CLUB_MIDWAY_DIRECT}', 100);
        """)
        # Replay of original 25.00 hold op_id must STILL succeed!
        replay_25 = json.loads(db.scalar(f"""
            SELECT set_config('request.jwt.claim.sub', '{PLAYER}', false);
            SELECT public.fn_cashout_request_v2('{CLUB_MIDWAY_DIRECT}', 25.00, '{PLAYER}', 'c0000000-0000-4000-8000-000000000008', 'exact 25');
        """))
        check("Replay of committed 25.00 hold succeeds after minimum raised to 100", str(replay_25["replayed"]), "True")
        # Agent approval of pending 25.00 hold must STILL succeed!
        approve_25 = json.loads(db.scalar(f"""
            SELECT set_config('request.jwt.claim.sub', '{AGENT}', false);
            SELECT public.fn_cashout_approve_v2('{ok_25["cashout_id"]}', '{CLUB_MIDWAY_DIRECT}', 25.00, '{AGENT}', 'c0000000-0000-4000-8000-000000000009', 'approve 25');
        """))
        check("Approval of pending 25.00 hold succeeds after minimum raised to 100", str(approve_25["success"]), "True")

        # 8. Club owner sets custom minimum to 0 (no minimum) -> 1.00 cashout succeeds!
        set_0 = json.loads(db.scalar(f"""
            SELECT set_config('request.jwt.claim.sub', '{OWNER}', false);
            SELECT public.fn_set_club_min_cashout('{CLUB_MIDWAY_DIRECT}', 0);
        """))
        check("Club owner sets min_cashout = 0 (no minimum)", f'{set_0["ok"]}|{float(set_0["min_cashout"]):.2f}', "True|0.00")
        ok_1 = json.loads(db.scalar(f"""
            SELECT set_config('request.jwt.claim.sub', '{PLAYER}', false);
            SELECT public.fn_cashout_request_v2('{CLUB_MIDWAY_DIRECT}', 1.00, '{PLAYER}', 'c0000000-0000-4000-8000-000000000010', 'one chip');
        """))
        check("Cashout 1.00 succeeds when club minimum is 0", str(ok_1["success"]), "True")
        db.run(f"""
            SELECT set_config('request.jwt.claim.sub', '{PLAYER}', false);
            SELECT public.fn_cashout_release_v2('{ok_1["cashout_id"]}', '{CLUB_MIDWAY_DIRECT}', 1.00, '{PLAYER}', 'c0000000-0000-4000-8000-000000000011', 'cancel 1');
        """)

        # 9. Club owner resets to standard (NULL) -> returns to Midway Union 50.00 standard.
        reset_std = json.loads(db.scalar(f"""
            SELECT set_config('request.jwt.claim.sub', '{OWNER}', false);
            SELECT public.fn_set_club_min_cashout('{CLUB_MIDWAY_DIRECT}', NULL);
        """))
        check("Reset to standard restores 50.00 union_default", f'{reset_std["ok"]}|{float(reset_std["min_cashout"]):.2f}|{reset_std["source"]}', "True|50.00|union_default")
        res_25_after_reset = db.run(f"""
            SELECT set_config('request.jwt.claim.sub', '{PLAYER}', false);
            SELECT public.fn_cashout_request_v2('{CLUB_MIDWAY_DIRECT}', 25.00, '{PLAYER}', 'c0000000-0000-4000-8000-000000000012', 'below reset 50');
        """, expect_error=True)
        check("Cashout 25.00 refused after reset to Midway Union 50.00 standard", "cashier_below_min_cashout" in res_25_after_reset.stderr and "50.00" in res_25_after_reset.stderr, True)

        # 10. Non-admin player and agent refused by fn_set_club_min_cashout.
        for label, actor in [("Player", PLAYER), ("Agent", AGENT)]:
            refused = json.loads(db.scalar(f"""
                SELECT set_config('request.jwt.claim.sub', '{actor}', false);
                SELECT public.fn_set_club_min_cashout('{CLUB_MIDWAY_DIRECT}', 10);
            """))
            check(f"{label} refused by fn_set_club_min_cashout", str(refused["ok"]) + "|" + refused["reason"], "False|not_a_club_admin")

        # 11. Invalid amounts refused.
        for bad in ["-1", "'NaN'::numeric", "'Infinity'::numeric", "12.345", "1000000001"]:
            bad_res = json.loads(db.scalar(f"""
                SELECT set_config('request.jwt.claim.sub', '{OWNER}', false);
                SELECT public.fn_set_club_min_cashout('{CLUB_MIDWAY_DIRECT}', {bad});
            """))
            check(f"Invalid amount {bad} refused", str(bad_res["ok"]) + "|" + bad_res["reason"], "False|invalid_amount")

        # 12. Dead session refused by BOTH fn_set_club_min_cashout and fn_cashout_request_v2.
        dead_set = db.run(f"""
            SELECT set_config('request.jwt.claim.sub', '{OWNER}', false);
            SELECT set_config('app.test_session_live', '0', false);
            SELECT public.fn_set_club_min_cashout('{CLUB_MIDWAY_DIRECT}', 75);
        """, expect_error=True)
        check("Dead session refused by fn_set_club_min_cashout (28000)", "SESSION_REVOKED" in dead_set.stderr, True)

        dead_cashout = db.run(f"""
            SELECT set_config('request.jwt.claim.sub', '{PLAYER}', false);
            SELECT set_config('app.test_session_live', '0', false);
            SELECT public.fn_cashout_request_v2('{CLUB_MIDWAY_DIRECT}', 50.00, '{PLAYER}', 'c0000000-0000-4000-8000-000000000013', 'dead session');
        """, expect_error=True)
        check("Dead session refused by fn_cashout_request_v2 (28000)", "SESSION_REVOKED" in dead_cashout.stderr, True)

        print(json.dumps({"status": "passed", "checks": checks}))
        return 0
    finally:
        subprocess.run([f"{PG_BIN}/pg_ctl", "-D", pgdata, "stop", "-m", "immediate"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        shutil.rmtree(pgdata, ignore_errors=True)


if __name__ == "__main__":
    raise SystemExit(main())
