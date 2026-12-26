import { expect, it } from 'vitest';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import {
  SCRATCH_POSTGRES_PORT,
  scratchPostgresListenOptions,
  scratchPostgresSocket,
  showServerLogWhenStartFails,
} from '../helpers/scratchPostgres';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';

/**
 * NO OVERLAY CHIPS BEFORE THE ENTRY PERIOD ENDS (owner law, Dan 2026-11-14:
 * "NO CHIPS ARE EVER EVER EVER SUPPOSED TO GO TO ANY TOURNAMENT 'FOR
 * OVERLAYS' UNTIL THE REGISTRATION / REBUY / ADD ON PERIOD HAS OFFICALLY
 * ENDED"), on real isolated PostgreSQL.
 *
 * The five functions the migrations read or replace are installed from the
 * images captured from production on 2026-11-14 (fixtures/guarantee-entry-
 * close). Their callees are small stubs. Both migrations are installed: the
 * function migration (20261114161610) and the daily-window trigger
 * (20261114161611).
 */
const FIX = 'tests/unit/fixtures/guarantee-entry-close';
const M1 =
  'supabase/migrations/20261114161610_a_guarantee_moves_no_chips_until_every_entry_window_closes.sql';
const M2 =
  'supabase/migrations/20261114161611_the_ledger_refuses_overlay_chips_before_entry_close.sql';
const M3 =
  'supabase/migrations/20261225192630_satellite_start_close_early_finish_overlay_and_alert_hardening.sql';

const UNION = 'fade0000-0000-0000-0000-000000000001';
const CLUB = 'c1000000-0000-0000-0000-000000000001';

const STUB = `
DO $r$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='postgres') THEN CREATE ROLE postgres SUPERUSER LOGIN; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='anon') THEN CREATE ROLE anon; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='authenticated') THEN CREATE ROLE authenticated; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='service_role') THEN CREATE ROLE service_role; END IF;
END $r$;
CREATE SCHEMA auth;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS $$ SELECT NULL::uuid $$;
CREATE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS $$
  SELECT COALESCE(
    NULLIF(current_setting('request.jwt.claim.role', true), ''),
    (NULLIF(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role')
  )::text
$$;
CREATE TABLE public.clubs (id uuid PRIMARY KEY, asset text DEFAULT 'chips', chip_treasury numeric DEFAULT 0, updated_at timestamptz);
CREATE TABLE public.union_wallets (union_id uuid PRIMARY KEY, chip_balance numeric DEFAULT 0, promo_wallet numeric DEFAULT 0, updated_at timestamptz);
CREATE TABLE public.tournaments (
  id uuid PRIMARY KEY, name text, status text, club_id uuid, union_id uuid, is_private boolean DEFAULT false,
  format_contract text DEFAULT 'mtt-v2', start_time timestamptz DEFAULT now(), current_players integer DEFAULT 0,
  is_bounty boolean DEFAULT false, is_pko boolean DEFAULT false, bounty_amount numeric DEFAULT 0,
  prize_pool numeric DEFAULT 0, total_rake numeric DEFAULT 0, prize_pool_finalized boolean DEFAULT false, guaranteed_prize numeric DEFAULT 0,
  bounty_pool numeric DEFAULT 0, late_reg_levels integer, rebuy_levels integer, late_reg_mins integer DEFAULT 0,
  current_level integer DEFAULT 0, started_at timestamptz, add_on_available boolean DEFAULT false,
  addon_from_start boolean DEFAULT false, addon_period_started_at timestamptz, addon_period_ends_at timestamptz,
  addon_period_triggered boolean DEFAULT false, is_rebuy boolean DEFAULT false, is_reentry boolean DEFAULT false,
  max_players integer, satellite_seats integer DEFAULT 0, variant text, tournament_type text DEFAULT 'MTT',
  satellite_target_id uuid, satellite_target uuid, buy_in_amount numeric DEFAULT 0, buy_in_fee numeric DEFAULT 0,
  payout_structure text, payout_depth_percent numeric, payout_percent numeric, is_mystery_bounty boolean DEFAULT false);
CREATE TABLE public.tournament_players (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tournament_id uuid, user_id uuid DEFAULT gen_random_uuid(), rebuys integer DEFAULT 0, chips numeric DEFAULT 5000, status text DEFAULT 'playing');
CREATE TABLE public.tournament_satellite_economic_snapshots (
  tournament_id uuid PRIMARY KEY, target_tournament_id uuid, configured_seats integer NOT NULL CHECK (configured_seats >= 0),
  ticket_value numeric NOT NULL CHECK (ticket_value >= 0), promised_seat_value numeric NOT NULL CHECK (promised_seat_value >= 0),
  funded_source_pool numeric, source_contract_hash text NOT NULL, target_contract_hash text,
  source_started_at timestamptz, capture_source text NOT NULL,
  CONSTRAINT tournament_satellite_economic_snapshots_check2 CHECK ((funded_source_pool IS NULL) OR (funded_source_pool >= promised_seat_value))
);
CREATE TABLE public.tournament_satellite_settlements (
  tournament_id uuid PRIMARY KEY, winner_id uuid, receipt_version integer DEFAULT 2, qualifier_ids uuid[]
);
CREATE TABLE public.tournament_entry_close_receipts (
  tournament_id uuid PRIMARY KEY, close_mode text, entry_closed_at timestamptz DEFAULT clock_timestamp(),
  final_prize_pool numeric NOT NULL
);
CREATE TABLE public.tournament_satellite_entitlements (
  tournament_id uuid NOT NULL, position integer NOT NULL, target_tournament_id uuid,
  award_kind text NOT NULL, ticket_value numeric NOT NULL, remainder_value numeric NOT NULL,
  source_pool numeric NOT NULL, entry_closed_at timestamptz NOT NULL,
  PRIMARY KEY (tournament_id, position)
);
CREATE TABLE public.tournament_knockout_candidates (tournament_id uuid, state text);
CREATE TABLE public.tables (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tournament_id uuid);
CREATE TABLE public.hand_atomic_commits (table_id uuid, post_commit_completed_at timestamptz);
CREATE SCHEMA smarter_private;
CREATE TABLE smarter_private.nov3_tournament_attendance (tournament_id uuid PRIMARY KEY, attendance_floor integer);
CREATE TABLE public.ca_owner_page_state (
  kind text PRIMARY KEY, last_firing_at timestamptz, last_paged_at timestamptz,
  held_since_page integer DEFAULT 0, pages_sent bigint DEFAULT 0,
  window_started_at timestamptz, pages_in_window integer DEFAULT 0);
ALTER TABLE public.clubs ADD COLUMN union_id uuid;
CREATE TABLE public.tournament_escrow (tournament_id uuid PRIMARY KEY, prize_balance numeric DEFAULT 0, enforced boolean DEFAULT true);
CREATE TABLE public.chip_ledger (
  id bigserial PRIMARY KEY, performed_by uuid, from_type text, from_entity_id uuid, from_label text,
  to_type text, to_entity_id uuid, to_label text, amount numeric, category text, club_id uuid, tournament_id uuid,
  idempotency_key text, description text, metadata jsonb, status text DEFAULT 'posted', created_at timestamptz DEFAULT now());
CREATE UNIQUE INDEX chip_ledger_key ON public.chip_ledger (idempotency_key) WHERE idempotency_key IS NOT NULL;
CREATE TABLE public.alerts (sev text, src text, msg text);
CREATE TABLE public.ca_declared_money_triggers (table_name text, trigger_name text, note text);
CREATE TABLE public.ca_money_rpc_registry (proname text PRIMARY KEY, status text, notes text);
CREATE TABLE public.ca_mtt_admission_contract (singleton boolean PRIMARY KEY, abi text);
-- The production money-function registry guard (ab_ca_money_rpc_registered),
-- so the install proves every function that writes a balance is registered.
CREATE FUNCTION public.fn_ca_money_rpc_balance_columns() RETURNS text[] LANGUAGE sql AS $$
  SELECT ARRAY['chip_balance','held_chips','locked_chips','credit_used','stack','balance','chips','prize','bounty_winnings','chip_treasury','promo_wallet'] $$;
CREATE FUNCTION public.fn_ca_money_rpc_writes_balances(p_src text) RETURNS boolean LANGUAGE sql AS $$
  SELECT COALESCE(
    p_src ~* 'UPDATE\\s+(public\\.)?(club_members|club_wallets|union_wallets|unions|table_seats|bbj_pools|clubs|agents|wallets|spin_bonus_pools|tournament_players)\\y'
    OR p_src ~* 'INSERT\\s+INTO\\s+(public\\.)?(club_members|club_wallets|union_wallets|unions|bbj_pools|clubs|agents|wallets|spin_bonus_pools)\\y', false)
  AND COALESCE(p_src ~* ('\\y(' || array_to_string(public.fn_ca_money_rpc_balance_columns(), '|') || ')\\y'), false) $$;
CREATE FUNCTION public.fn_ca_money_rpc_registry_guard() RETURNS event_trigger LANGUAGE plpgsql AS $$
DECLARE obj record; v_name text; v_src text;
BEGIN
  FOR obj IN SELECT * FROM pg_event_trigger_ddl_commands() LOOP
    IF obj.object_type <> 'function' OR obj.schema_name IS DISTINCT FROM 'public' THEN CONTINUE; END IF;
    SELECT p.proname, p.prosrc INTO v_name, v_src FROM pg_proc p WHERE p.oid = obj.objid AND p.prokind = 'f';
    IF v_name IS NULL OR NOT public.fn_ca_money_rpc_writes_balances(v_src) THEN CONTINUE; END IF;
    IF EXISTS (SELECT 1 FROM public.ca_money_rpc_registry g WHERE g.proname = v_name) THEN CONTINUE; END IF;
    RAISE EXCEPTION 'REFUSED: % writes balance columns and is not in ca_money_rpc_registry', v_name;
  END LOOP;
END $$;

CREATE FUNCTION public.fn_ca_tournament_is_unlimited(uuid) RETURNS boolean LANGUAGE sql AS $$ SELECT true $$;
CREATE FUNCTION public.fn_ca_read_mtt_admission_contract() RETURNS text LANGUAGE sql AS $$ SELECT 'unlimited-mtt-v2'::text $$;
CREATE FUNCTION public.fn_ca_lock_mtt_admission_contract() RETURNS text LANGUAGE sql AS $$
  SELECT COALESCE((SELECT abi FROM public.ca_mtt_admission_contract WHERE singleton), '')::text
$$;
CREATE FUNCTION public.fn_ca_lock_satellite_answer_lane(uuid) RETURNS void LANGUAGE sql AS $$ SELECT $$;
CREATE FUNCTION public.fn_ca_is_fixed_sng_satellite(jsonb) RETURNS boolean LANGUAGE sql AS $$ SELECT false $$;
CREATE FUNCTION public.fn_ca_satellite_settlement_receipt(uuid, uuid) RETURNS jsonb LANGUAGE sql AS $$ SELECT jsonb_build_object('ok', true) $$;
CREATE FUNCTION public.fn_ca_satellite_cohort_receipt(uuid, uuid[]) RETURNS jsonb LANGUAGE sql AS $$ SELECT jsonb_build_object('ok', true) $$;
CREATE FUNCTION public.fn_poker_diamond_tournament(uuid) RETURNS boolean LANGUAGE sql AS $$ SELECT false $$;
CREATE FUNCTION public.fn_ca_escrow_apply(p_tid uuid, p_note text, p_gross_in numeric DEFAULT 0, p_bounty_in numeric DEFAULT 0, p_overlay_in numeric DEFAULT 0)
RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO public.tournament_escrow (tournament_id, prize_balance, enforced)
  VALUES (p_tid, COALESCE(p_gross_in, 0) + COALESCE(p_overlay_in, 0), true)
  ON CONFLICT (tournament_id) DO UPDATE
    SET prize_balance = public.tournament_escrow.prize_balance + COALESCE(p_gross_in, 0) + COALESCE(p_overlay_in, 0);
END $$;
CREATE FUNCTION public.fn_ca_guarantee_funding(p_tid uuid) RETURNS jsonb LANGUAGE sql AS $$
  SELECT jsonb_build_object(
    'guarantee', round(COALESCE(t.guaranteed_prize, 0), 2),
    'house_due', GREATEST(
      0,
      round(
        COALESCE(t.guaranteed_prize, 0) - COALESCE(t.prize_pool, 0),
        2
      )
    )
  )
  FROM public.tournaments t WHERE t.id = p_tid
$$;
CREATE FUNCTION public.fn_tournament_entry_split(numeric, numeric, numeric, boolean)
  RETURNS TABLE(prize_share numeric, bounty_share numeric, fee_share numeric)
  LANGUAGE sql AS $$ SELECT $1, 0::numeric, $2 $$;
CREATE FUNCTION public.fn_managed_game_contract_document(text, jsonb) RETURNS jsonb LANGUAGE sql AS $$ SELECT $2 $$;
CREATE FUNCTION public.fn_managed_game_contract_hash(jsonb) RETURNS text LANGUAGE sql AS $$ SELECT md5($1::text) $$;
CREATE FUNCTION public.fn_ca_lock_settlement_lane_for_tournament(uuid) RETURNS void LANGUAGE sql AS $$ SELECT $$;
CREATE FUNCTION public.fn_ca_lock_settlement_lane_for_satellite_finish(uuid) RETURNS void LANGUAGE sql AS $$ SELECT $$;
CREATE FUNCTION public.fn_materialize_satellite_entitlements_locked(p_tournament_id uuid)
RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE
  v_t public.tournaments%ROWTYPE;
  v_snap public.tournament_satellite_economic_snapshots%ROWTYPE;
  v_rc public.tournament_entry_close_receipts%ROWTYPE;
  v_field integer;
  v_seats integer := 0;
  v_rem numeric := 0;
  v_rem_pos integer;
  i integer;
BEGIN
  SELECT * INTO v_t FROM public.tournaments WHERE id = p_tournament_id FOR UPDATE;
  SELECT * INTO v_snap FROM public.tournament_satellite_economic_snapshots WHERE tournament_id = p_tournament_id;
  SELECT * INTO v_rc FROM public.tournament_entry_close_receipts WHERE tournament_id = p_tournament_id;
  IF NOT FOUND OR NOT COALESCE(v_t.prize_pool_finalized, false) THEN
    RETURN jsonb_build_object('ok', true, 'is_satellite', true, 'ready', false, 'reason', 'entry_window_not_finalized');
  END IF;
  SELECT count(*)::integer INTO v_field FROM public.tournament_players WHERE tournament_id = p_tournament_id;
  IF v_snap.ticket_value > 0 THEN
    v_seats := LEAST(v_field, GREATEST(v_snap.configured_seats, floor(v_rc.final_prize_pool / v_snap.ticket_value)::integer));
  END IF;
  v_rem := GREATEST(round(v_rc.final_prize_pool - v_seats * v_snap.ticket_value, 2), 0);
  v_rem_pos := CASE WHEN v_rem > 0 AND v_seats > 0 THEN LEAST(v_seats + 1, v_field) ELSE NULL END;
  IF NOT EXISTS (SELECT 1 FROM public.tournament_satellite_entitlements WHERE tournament_id = p_tournament_id) THEN
    FOR i IN 1..v_seats LOOP
      INSERT INTO public.tournament_satellite_entitlements (
        tournament_id, position, target_tournament_id, award_kind, ticket_value, remainder_value, source_pool, entry_closed_at
      ) VALUES (
        p_tournament_id, i, v_snap.target_tournament_id, 'seat_or_cash', v_snap.ticket_value,
        CASE WHEN v_rem_pos = i THEN v_rem ELSE 0 END, v_rc.final_prize_pool, v_rc.entry_closed_at
      );
    END LOOP;
    IF v_rem_pos IS NOT NULL AND v_rem_pos > v_seats THEN
      INSERT INTO public.tournament_satellite_entitlements (
        tournament_id, position, target_tournament_id, award_kind, ticket_value, remainder_value, source_pool, entry_closed_at
      ) VALUES (
        p_tournament_id, v_rem_pos, NULL, 'cash', 0, v_rem, v_rc.final_prize_pool, v_rc.entry_closed_at
      );
    END IF;
  END IF;
  RETURN jsonb_build_object('ok', true, 'is_satellite', true, 'ready', true, 'ticket_value', v_snap.ticket_value, 'source_pool', v_rc.final_prize_pool);
END $$;
CREATE FUNCTION public.fn_settle_satellite_tournament_pre_money_path_gate(p_tournament_id uuid, p_observed_winner_id uuid)
RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE
  v_t public.tournaments%ROWTYPE;
  v_snap public.tournament_satellite_economic_snapshots%ROWTYPE;
  v_field_size integer;
  v_ticket_award_count integer := 0;
  v_remainder numeric := 0;
BEGIN
  SELECT * INTO v_t FROM public.tournaments WHERE id = p_tournament_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'tournament % does not exist', p_tournament_id USING ERRCODE = 'P0002';
  END IF;
  IF NOT COALESCE(v_t.prize_pool_finalized, false) THEN
    RAISE EXCEPTION 'satellite % prize pool is not finalized; guarantee funding is not proven', p_tournament_id USING ERRCODE = '55000';
  END IF;
  SELECT count(*)::integer INTO v_field_size FROM public.tournament_players WHERE tournament_id = p_tournament_id;
  SELECT * INTO v_snap FROM public.tournament_satellite_economic_snapshots WHERE tournament_id = p_tournament_id;
  IF FOUND THEN
    IF round(COALESCE(v_t.prize_pool, 0), 2) < v_snap.promised_seat_value THEN
      RAISE EXCEPTION 'satellite % pool % below promised %', p_tournament_id, v_t.prize_pool, v_snap.promised_seat_value USING ERRCODE = '55000';
    END IF;
    IF v_snap.ticket_value > 0 THEN
      v_ticket_award_count := floor(round(COALESCE(v_t.prize_pool, 0), 2) / v_snap.ticket_value)::integer;
      v_remainder := round(round(COALESCE(v_t.prize_pool, 0), 2) - v_ticket_award_count * v_snap.ticket_value, 2);
      -- Real 23514 single-winner gate check: receipt_version = 2 does not clamp ticket_award_count to field_size!
      IF (v_ticket_award_count + CASE WHEN v_remainder > 0 THEN 1 ELSE 0 END) > v_field_size THEN
        RAISE EXCEPTION 'satellite % pool needs % ticket/remainder finishers but field has %',
          p_tournament_id, v_ticket_award_count + CASE WHEN v_remainder > 0 THEN 1 ELSE 0 END, v_field_size
          USING ERRCODE = '23514';
      END IF;
    END IF;
  END IF;
  INSERT INTO public.tournament_satellite_settlements (tournament_id, winner_id, receipt_version) VALUES (p_tournament_id, p_observed_winner_id, 2)
    ON CONFLICT (tournament_id) DO NOTHING;
  UPDATE public.tournaments SET status = 'COMPLETED' WHERE id = p_tournament_id;
  RETURN jsonb_build_object('ok', true, 'tournament_id', p_tournament_id, 'winner_id', p_observed_winner_id, 'final_prize_pool', v_t.prize_pool);
END $$;
CREATE FUNCTION public.fn_raise_server_financial_alert(text, text, text, jsonb, text) RETURNS void
  LANGUAGE sql AS $$ INSERT INTO public.alerts VALUES ($1, $2, $3) $$;
CREATE FUNCTION public.fn_tournament_payout_terms_committed_v1(uuid) RETURNS boolean LANGUAGE sql AS $$ SELECT false $$;
CREATE FUNCTION public.fn_ca_place_guarantee(numeric, numeric) RETURNS numeric LANGUAGE sql AS $$ SELECT coalesce($1, 0) $$;
CREATE FUNCTION public.fn_ca_guarantee_place_floor(uuid, numeric, numeric, numeric) RETURNS numeric
  LANGUAGE sql AS $$ SELECT coalesce($3, 0) $$;
CREATE FUNCTION public.fn_ca_return_excess_start_overlay_locked(uuid) RETURNS jsonb LANGUAGE sql AS $$ SELECT NULL::jsonb $$;
CREATE FUNCTION public.fn_ca_fund_free_buy_at_cutoff_locked(uuid) RETURNS numeric LANGUAGE sql AS $$ SELECT 0::numeric $$;
CREATE FUNCTION public.fn_ca_return_excess_guarantee_promo_locked(uuid) RETURNS numeric LANGUAGE sql AS $$ SELECT 0::numeric $$;
CREATE FUNCTION public.fn_ca_fund_union_guarantee_promo_locked(p_tournament_id uuid)
RETURNS numeric LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $fn$
DECLARE
  t public.tournaments%ROWTYPE; due numeric; k text;
  before_bank numeric; after_bank numeric; before_escrow numeric;
BEGIN
  PERFORM public.fn_ca_lock_settlement_lane_for_tournament(p_tournament_id);
  SELECT * INTO t FROM public.tournaments WHERE id = p_tournament_id FOR UPDATE;
  IF NOT FOUND OR coalesce(t.prize_pool_finalized, false) OR t.union_id IS NULL
     OR coalesce(t.is_private, false) OR coalesce(t.guaranteed_prize, 0) <= 0
     OR public.fn_poker_diamond_tournament(p_tournament_id) THEN RETURN 0; END IF;
  due := round((public.fn_ca_guarantee_funding(p_tournament_id)->>'house_due')::numeric, 2);
  IF due IS NULL OR due <= 0 THEN RETURN 0; END IF;
  IF public.fn_tournament_late_registration_open(t.id) THEN
    RAISE EXCEPTION 'guarantee promo cannot fund before registration closes';
  END IF;
  k := 'tourney:' || p_tournament_id::text || ':net_guarantee_promo';
  IF EXISTS (SELECT 1 FROM public.chip_ledger WHERE idempotency_key = k) THEN
    RAISE EXCEPTION 'existing guarantee promo receipt conflicts with outstanding shortfall';
  END IF;
  PERFORM public.fn_ca_escrow_apply(p_tournament_id, 'Net guarantee promo prelock');
  SELECT prize_balance INTO STRICT before_escrow FROM public.tournament_escrow WHERE tournament_id = p_tournament_id FOR UPDATE;
  SELECT promo_wallet INTO STRICT before_bank FROM public.union_wallets WHERE union_id = t.union_id FOR UPDATE;
  IF before_bank < due THEN RAISE EXCEPTION 'union promo wallet cannot fund guarantee shortfall'; END IF;
  UPDATE public.union_wallets SET promo_wallet = promo_wallet - due WHERE union_id = t.union_id RETURNING promo_wallet INTO after_bank;
  INSERT INTO public.chip_ledger (
    from_type, from_entity_id, from_label, to_type, to_entity_id, to_label,
    amount, category, club_id, tournament_id, idempotency_key, description
  ) VALUES (
    'union_wallet', t.union_id, 'union_wallets.promo_wallet', 'prize_liability', t.id, 'tournament_escrow.prize_balance',
    due, 'promo_send', t.club_id, t.id, k, 'Union Promo Funds Net Tournament Guarantee At Registration Close'
  );
  PERFORM public.fn_ca_escrow_apply(t.id, 'Net guarantee promo', p_gross_in => due);
  UPDATE public.tournaments SET prize_pool = coalesce(prize_pool, 0) + due WHERE id = t.id;
  RETURN due;
END $fn$;
CREATE FUNCTION public.fn_get_satellite_qualifier_state(p_tournament_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $fn$
DECLARE t public.tournaments%ROWTYPE;
BEGIN
  SELECT * INTO t FROM public.tournaments WHERE id = p_tournament_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'satellite qualifier source format unproven' USING ERRCODE = '55000'; END IF;
  IF NOT coalesce(t.prize_pool_finalized, false) THEN
    RETURN jsonb_build_object('ok', true, 'state', 'entry_open', 'tournament_id', p_tournament_id);
  END IF;
  RETURN jsonb_build_object('ok', true, 'state', 'continuing', 'tournament_id', p_tournament_id);
END $fn$;
-- The guarantee core: fund max(0, G - pool) from the union bank, journal it, finalize.
CREATE FUNCTION public.fn_ca_apply_prize_guarantee_core(p_tournament_id uuid, p_source text)
RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE t public.tournaments%ROWTYPE; v numeric; e numeric;
BEGIN
  SELECT * INTO t FROM public.tournaments WHERE id = p_tournament_id FOR UPDATE;
  v := round(greatest(0, coalesce(t.guaranteed_prize, 0) - coalesce(t.prize_pool, 0)), 2);
  IF v > 0 THEN
    UPDATE public.union_wallets SET chip_balance = chip_balance - v WHERE union_id = t.union_id;
    INSERT INTO public.chip_ledger (from_type, from_entity_id, to_type, to_entity_id, amount, category, club_id, tournament_id, idempotency_key)
    VALUES ('union_bank', t.union_id, 'prize_liability', t.id, v, 'overlay', t.club_id, t.id, 'tourney:' || t.id || ':guarantee_overlay');
    INSERT INTO public.tournament_escrow (tournament_id, prize_balance) VALUES (t.id, v)
      ON CONFLICT (tournament_id) DO UPDATE SET prize_balance = public.tournament_escrow.prize_balance + v;
  END IF;
  UPDATE public.tournaments SET prize_pool = prize_pool + v, prize_pool_finalized = true WHERE id = t.id;
  SELECT prize_balance INTO e FROM public.tournament_escrow WHERE tournament_id = t.id;
  RETURN jsonb_build_object('ok', true, 'prize_pool', t.prize_pool + v, 'overlay', v,
    'bank_type', 'union', 'bank_entity_id', t.union_id, 'escrow_after', e);
END $$;
CREATE FUNCTION public.fn_finalize_tournament_entry_pool_locked(p_tournament_id uuid, p_source text, p_close_mode text)
RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE r jsonb;
BEGIN
  r := public.fn_apply_prize_guarantee(p_tournament_id, p_source);
  IF coalesce((r->>'ok')::boolean, false) IS NOT TRUE THEN
    RAISE EXCEPTION 'Entry close could not fund/finalize its prize pool: %', r->>'reason';
  END IF;
  INSERT INTO public.tournament_entry_close_receipts (tournament_id, close_mode, final_prize_pool)
  VALUES (p_tournament_id, p_close_mode, (r->>'prize_pool')::numeric)
  ON CONFLICT (tournament_id) DO NOTHING;
  RETURN r || jsonb_build_object('entry_closed', true, 'finalized', true, 'close_mode', p_close_mode);
END $$;
`;

it('moves no guarantee chips until registration, rebuys and the add-on have all ended', () => {
  const root = resolve(__dirname, '../..');
  const bin = [
    '/opt/homebrew/opt/postgresql@17/bin',
    '/opt/homebrew/bin',
    '/usr/lib/postgresql/18/bin',
    '/usr/lib/postgresql/17/bin',
    '/usr/lib/postgresql/16/bin',
    '/usr/bin',
  ].find((dir) => ['initdb', 'pg_ctl', 'psql'].every((name) => existsSync(`${dir}/${name}`)));
  if (!bin)
    throw new Error('PostgreSQL binaries are required for the guarantee entry-close regression');
  const asRoot = typeof process.getuid === 'function' && process.getuid() === 0;
  const serverUser = 'nobody';
  const cache = tmpdir();
  mkdirSync(cache, { recursive: true });
  const scratch = mkdtempSync(resolve(cache, 'guarantee-entry-close-'));
  if (asRoot) chmodSync(scratch, 0o777);
  const socket = scratchPostgresSocket();
  const data = resolve(scratch, 'data');
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    LC_ALL: process.env.LC_ALL || 'C',
    PGHOST: socket,
    PGPORT: SCRATCH_POSTGRES_PORT,
    PGDATABASE: 'postgres',
    PGUSER: asRoot ? serverUser : process.env.USER || 'runner',
    PGSSLMODE: 'disable',
  };
  delete env.PGSERVICE;
  delete env.PGSERVICEFILE;
  const server = (cmd: string) => cmd === 'initdb' || cmd === 'pg_ctl';
  const run = (cmd: string, args: string[], input?: string) =>
    asRoot && server(cmd)
      ? execFileSync('runuser', ['-u', serverUser, '--', `${bin}/${cmd}`, ...args], {
          cwd: scratch,
          env,
          input,
          encoding: 'utf8',
          stdio: ['pipe', 'pipe', 'pipe'],
        })
      : execFileSync(`${bin}/${cmd}`, args, {
          cwd: root,
          env,
          input,
          encoding: 'utf8',
          stdio: ['pipe', 'pipe', 'pipe'],
        });
  const sql = (text: string) => run('psql', ['-X', '-v', 'ON_ERROR_STOP=1', '-q'], text);
  const one = (text: string) =>
    run('psql', ['-X', '-At', '-v', 'ON_ERROR_STOP=1', '-c', text]).trim();
  const fixture = (name: string) =>
    readFileSync(resolve(root, FIX, `installed-${name}.sql`), 'utf8');
  let started = false;
  try {
    run('initdb', ['-D', data, '-A', 'trust', '--no-locale', '-N']);
    showServerLogWhenStartFails(resolve(scratch, 'postgres.log'), () =>
      run('pg_ctl', [
        '-D',
        data,
        '-l',
        resolve(scratch, 'postgres.log'),
        '-o',
        scratchPostgresListenOptions(socket),
        '-w',
        'start',
      ])
    );
    started = true;
    sql(STUB);
    for (const name of ['late', 'rebuy', 'close', 'apply', 'lock']) sql(`${fixture(name)};`);
    sql(`CREATE TRIGGER zz_ca_fund_overlay_on_lock BEFORE UPDATE OF status ON public.tournaments
           FOR EACH ROW EXECUTE FUNCTION public.fn_ca_fund_overlay_on_lock();`);
    // Attach the real start economics snapshot trigger from 20260908042300 too,
    // which previously ran after zz_ca_fund_overlay_on_lock in production and
    // was missing from this test harness (hiding the 4522f699 start refusal).
    const satSnapSql = readFileSync(
      resolve(
        root,
        'supabase/migrations/20260908042300_a_satellite_finish_pays_one_frozen_entitlement_plan.sql'
      ),
      'utf8'
    );
    const capStart = satSnapSql.indexOf(
      'CREATE OR REPLACE FUNCTION public.trg_capture_satellite_economics_on_start()'
    );
    const capEnd =
      satSnapSql.indexOf('$function$;', satSnapSql.indexOf('AS $function$', capStart)) +
      '$function$;'.length;
    sql(satSnapSql.slice(capStart, capEnd));
    sql(`CREATE TRIGGER zzzz_capture_satellite_economics_on_start
           BEFORE INSERT OR UPDATE OF status ON public.tournaments
           FOR EACH ROW EXECUTE FUNCTION public.trg_capture_satellite_economics_on_start();`);
    sql(`CREATE OR REPLACE FUNCTION public.fn_settle_satellite_tournament(p_tournament_id uuid, p_observed_winner_id uuid)
         RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' SET statement_timeout TO '30s' AS $function$
         DECLARE v_prior_path text := COALESCE(current_setting('app.money_path',true),''); v_result jsonb;
         BEGIN
           PERFORM set_config('app.money_path','fn_settle_satellite_tournament',true);
           v_result := public.fn_settle_satellite_tournament_pre_money_path_gate(p_tournament_id,p_observed_winner_id);
           PERFORM set_config('app.money_path',v_prior_path,true);
           RETURN v_result;
         END; $function$;
         CREATE OR REPLACE FUNCTION public.fn_overlay_at_risk(p_union uuid DEFAULT NULL::uuid)
         RETURNS TABLE(tournament_id uuid, name text, club_id uuid, status text, start_time timestamptz, buy_in numeric, guaranteed_prize numeric, entries_needed integer, current_players integer, shortfall integer, max_players integer, minutes_to_start numeric)
         LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $function$
           SELECT t.id, t.name, t.club_id, t.status, t.start_time, t.buy_in_amount, t.guaranteed_prize, 0, 0, 0, 0, 0::numeric FROM public.tournaments t WHERE false;
         $function$;
         CREATE OR REPLACE FUNCTION public.fn_ca_a_real_alert_reaches_the_owner()
         RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'pg_catalog', 'public' AS $function$
         BEGIN RETURN NULL; END; $function$;`);
    sql(`INSERT INTO ca_money_rpc_registry (proname, status) VALUES
           ('fn_settle_satellite_tournament', 'approved'),
           ('fn_ca_fund_union_guarantee_promo_locked', 'approved'),
           ('fn_apply_prize_guarantee', 'approved'), ('fn_ca_fund_overlay_on_lock', 'approved'),
           ('fn_ca_apply_prize_guarantee_core', 'approved');
         INSERT INTO ca_mtt_admission_contract (singleton, abi) VALUES (true, 'unlimited-mtt-v2');
         CREATE EVENT TRIGGER ab_ca_money_rpc_registered ON ddl_command_end
           EXECUTE FUNCTION public.fn_ca_money_rpc_registry_guard();`);
    sql(`INSERT INTO clubs (id, chip_treasury) VALUES ('${CLUB}', 100000);
         INSERT INTO union_wallets (union_id, chip_balance, promo_wallet) VALUES ('${UNION}', 100000, 100000);`);

    // The guard refuses an installed image it was not written against.
    const m1 = readFileSync(resolve(root, M1), 'utf8');
    const md5 = (fn: string) => one(`SELECT md5(pg_get_functiondef('${fn}'::regprocedure))`);
    const live = {
      close: md5('public.fn_close_tournament_entry_window(uuid,text)'),
      apply: md5('public.fn_apply_prize_guarantee(uuid,text)'),
      lock: md5('public.fn_ca_fund_overlay_on_lock()'),
    };
    sql(`CREATE OR REPLACE FUNCTION public.fn_close_tournament_entry_window(p_tournament_id uuid, p_source text DEFAULT 'x'::text)
         RETURNS jsonb LANGUAGE sql AS $$ SELECT '{}'::jsonb $$;`);
    expect(() => sql(m1)).toThrow(/GUARANTEE_ENTRY_CLOSE_SOURCE_CHANGED/);
    sql(`${fixture('close')};`);
    const pointed = m1
      .replace('5ed928768855a0a51aafd8c2132dcef4', live.close)
      .replace('b7d1bbad342cb57717d8b6f24be03e08', live.apply)
      .replace('8d9f9f1d6f6806bac9aec0202de08997', live.lock);
    sql(pointed);
    sql(readFileSync(resolve(root, M2), 'utf8'));
    // Prove FAIL-BEFORE on 20261114161610 + 20261114161611 alone when both real
    // triggers (zz_ca_fund_overlay_on_lock and zzzz_capture_satellite_economics_on_start)
    // are attached: an under-subscribed deferred satellite is refused at start!
    const FAIL_TGT = 'f0000000-0000-0000-0000-000000000099';
    const FAIL_SAT = 'f0000000-0000-0000-0000-000000000098';
    const FAIL_UNION_MTT = 'f0000000-0000-0000-0000-000000000097';
    sql(`INSERT INTO tournaments (id, name, club_id, union_id, status, buy_in_amount, buy_in_fee)
         VALUES ('${FAIL_TGT}', 'Sunday 200', '${CLUB}', '${UNION}', 'REGISTERING', 180, 20);
         INSERT INTO tournaments (id, name, club_id, union_id, status, variant, tournament_type, satellite_seats, satellite_target_id, late_reg_levels, prize_pool)
         VALUES ('${FAIL_SAT}', 'Satellite Into Sunday 200', '${CLUB}', '${UNION}', 'REGISTERING', 'satellite', 'MTT', 3, '${FAIL_TGT}', 9, 427.50);
         INSERT INTO tournaments (id, name, club_id, union_id, status, late_reg_levels, current_level, guaranteed_prize, prize_pool, started_at)
         VALUES ('${FAIL_UNION_MTT}', 'Early Union Guaranteed MTT', '${CLUB}', '${UNION}', 'RUNNING', 9, 3, 300, 100, now());`);
    expect(() =>
      sql(`UPDATE tournaments SET status='RUNNING', started_at=now() WHERE id='${FAIL_SAT}';`)
    ).toThrow(
      /satellite cannot start: funded pool 427\.50 is below advertised seat promise 600\.00/
    );
    // Also prove FAIL-BEFORE on early-decided union guaranteed MTT before 20261225192630:
    // fn_ca_fund_union_guarantee_promo_locked rejected early finish while late registration was open!
    expect(() =>
      one(
        `SELECT fn_apply_prize_guarantee('${FAIL_UNION_MTT}', 'engine.fn_settle_tournament_places')`
      )
    ).toThrow(/guarantee promo cannot fund before registration closes/);
    sql(`DELETE FROM tournaments WHERE id IN ('${FAIL_SAT}', '${FAIL_TGT}', '${FAIL_UNION_MTT}');`);

    // Now apply 20261225192630 (re-pointing pre-image MD5s to this harness's scratch definitions).
    const m3Raw = readFileSync(resolve(root, M3), 'utf8');
    const m3Pointed = m3Raw
      .replace(
        '9a39bb425387ade0232c76f78267d598',
        md5('public.trg_capture_satellite_economics_on_start()')
      )
      .replace(
        'e4af2ae76eff01e45cb80729e2e3ac46',
        md5('public.fn_apply_prize_guarantee(uuid,text)')
      )
      .replace(
        '88abb3b6e51ef1b753e295dd07b24caa',
        md5('public.fn_ca_fund_satellite_seats_at_close_locked(uuid)')
      )
      .replace(
        '23798a4253ba93f5e540fafb5ca7d43f',
        md5('public.fn_ca_fund_union_guarantee_promo_locked(uuid)')
      )
      .replace(
        '5537ad0729a9a2cd9d14c961de5fcee2',
        md5('public.fn_settle_satellite_tournament(uuid,uuid)')
      )
      .replace(
        '3d7d6152ba1406ba9865fa5450b5505f',
        md5('public.fn_get_satellite_qualifier_state(uuid)')
      )
      .replace('c67cf06323b076c2daa51c8aec66c7b2', md5('public.fn_overlay_at_risk(uuid)'))
      .replace(
        '81ff25ad9fdfe8ea86e5374859fe50c9',
        md5('public.fn_ca_a_real_alert_reaches_the_owner()')
      );
    sql(m3Pointed);
    // The money-moving function is registered before it exists.
    expect(
      one(
        `SELECT status FROM ca_money_rpc_registry WHERE proname='fn_ca_fund_satellite_seats_at_close_locked'`
      )
    ).toBe('approved');

    const ev = (id: string, cols: string) =>
      sql(`INSERT INTO tournaments (id, name, club_id, union_id, ${cols.split('|')[0]})
           VALUES ('${id}', 'event ${id.slice(0, 4)}', '${CLUB}', '${UNION}', ${cols.split('|')[1]});`);
    const legs = (id: string) =>
      Number(
        one(
          `SELECT count(*) FROM chip_ledger WHERE to_entity_id='${id}' AND category IN ('overlay','promo_send')`
        )
      );
    const houseLeg = (id: string, key = 'NULL') =>
      sql(`INSERT INTO chip_ledger (from_type, from_entity_id, to_type, to_entity_id, amount, category, tournament_id, idempotency_key)
           VALUES ('union_bank', '${UNION}', 'prize_liability', '${id}', 10, 'overlay', '${id}', ${key});`);

    // 1. The Bankroll Builder shape: 9 late-registration levels, 12 rebuy
    //    levels, no add-on. Late registration closes at 9; the pool does not.
    const BB = 'b0000000-0000-0000-0000-000000000001';
    ev(
      BB,
      `status, is_private, late_reg_levels, rebuy_levels, current_level, is_rebuy, guaranteed_prize, prize_pool, started_at|'RUNNING', true, 9, 12, 9, true, 1000, 600, now() - interval '2 hours'`
    );
    // Level 8: registration is still open; the pool is open for that reason.
    sql(`UPDATE tournaments SET current_level = 8 WHERE id='${BB}';`);
    expect(one(`SELECT fn_tournament_late_registration_open('${BB}')`)).toBe('t');
    const stillEntering = JSON.parse(
      one(`SELECT fn_close_tournament_entry_window('${BB}', 'engine.test')`)
    );
    expect(stillEntering).toMatchObject({ ok: true, entry_closed: false });
    expect(stillEntering.reason).toBeUndefined();
    // Level 9: registration stops at its configured deadline.
    sql(`UPDATE tournaments SET current_level = 9 WHERE id='${BB}';`);
    expect(one(`SELECT fn_tournament_late_registration_open('${BB}')`)).toBe('f');
    const deferred = JSON.parse(
      one(`SELECT fn_close_tournament_entry_window('${BB}', 'engine.test')`)
    );
    expect(deferred).toMatchObject({ ok: true, entry_closed: false, reason: 'rebuy_window_open' });
    expect(one(`SELECT prize_pool_finalized FROM tournaments WHERE id='${BB}'`)).toBe('f');
    expect(legs(BB)).toBe(0);
    expect(
      JSON.parse(one(`SELECT fn_apply_prize_guarantee('${BB}', 'engine.test')`))
    ).toMatchObject({
      ok: false,
      reason: 'entry_period_open',
    });
    expect(legs(BB)).toBe(0);
    expect(() => houseLeg(BB)).toThrow(/GUARANTEE_CHIPS_BEFORE_ENTRY_CLOSE/);
    // A rebuy is still possible at level 10 and 11.
    expect(JSON.parse(one(`SELECT fn_ca_tournament_rebuy_window('${BB}')`)).open).toBe(true);
    // Level 12: the rebuy window closes and the guarantee is funded once.
    sql(`UPDATE tournaments SET current_level = 12 WHERE id='${BB}';`);
    const closed = JSON.parse(
      one(`SELECT fn_close_tournament_entry_window('${BB}', 'engine.test')`)
    );
    expect(closed).toMatchObject({ ok: true, entry_closed: true, finalized: true, overlay: 400 });
    expect(legs(BB)).toBe(1);
    expect(Number(one(`SELECT prize_pool FROM tournaments WHERE id='${BB}'`))).toBe(1000);
    // Retries, restarts and duplicate calls fund nothing a second time.
    expect(JSON.parse(one(`SELECT fn_apply_prize_guarantee('${BB}', 'engine.test')`)).ok).toBe(
      true
    );
    expect(
      JSON.parse(one(`SELECT fn_close_tournament_entry_window('${BB}', 'engine.test')`)).ok
    ).toBe(true);
    expect(legs(BB)).toBe(1);
    expect(Number(one(`SELECT prize_pool FROM tournaments WHERE id='${BB}'`))).toBe(1000);
    // Once the pool is final, no rebuy is offered.
    expect(JSON.parse(one(`SELECT fn_ca_tournament_rebuy_window('${BB}')`)).open).toBe(false);

    // 2. An add-on event ends at the actual add-on end, not before.
    const AO = 'a0000000-0000-0000-0000-000000000001';
    ev(
      AO,
      `status, is_private, late_reg_levels, rebuy_levels, current_level, is_rebuy, add_on_available, addon_period_triggered, addon_period_started_at, addon_period_ends_at, guaranteed_prize, prize_pool, started_at|'RUNNING', true, 10, 12, 10, true, true, true, now(), now() + interval '1 minute', 20000, 12000, now() - interval '2 hours'`
    );
    expect(one(`SELECT fn_ca_guarantee_entry_period_ended('${AO}')`)).toBe('f');
    // Rebuys and late registration stay open through the actual add-on end.
    expect(JSON.parse(one(`SELECT fn_ca_tournament_rebuy_window('${AO}')`)).open).toBe(true);
    expect(() => houseLeg(AO)).toThrow(/GUARANTEE_CHIPS_BEFORE_ENTRY_CLOSE/);
    expect(
      JSON.parse(one(`SELECT fn_apply_prize_guarantee('${AO}', 'engine.addon_period_end')`)).reason
    ).toBe('entry_period_open');
    sql(
      `UPDATE tournaments SET addon_period_ends_at = now() - interval '1 second' WHERE id='${AO}';`
    );
    expect(one(`SELECT fn_ca_guarantee_entry_period_ended('${AO}')`)).toBe('t');
    expect(
      JSON.parse(one(`SELECT fn_apply_prize_guarantee('${AO}', 'engine.addon_period_end')`))
    ).toMatchObject({
      ok: true,
      overlay: 8000,
    });

    // 3. A registering event has not started its period; a completed one has
    //    ended it (a later correction may post); a Free Buy entry's bounty
    //    part booked at sign-up is entry funding, not an overlay.
    const RG = 'c0000000-0000-0000-0000-000000000001';
    ev(RG, `status, late_reg_levels, guaranteed_prize|'REGISTERING', 6, 500`);
    expect(() => houseLeg(RG)).toThrow(/GUARANTEE_CHIPS_BEFORE_ENTRY_CLOSE/);
    houseLeg(RG, `'tourney:${RG}:promo_head:${'d'.repeat(8)}'`);
    expect(legs(RG)).toBe(1);
    const CP = 'c0000000-0000-0000-0000-000000000002';
    ev(
      CP,
      `status, late_reg_levels, guaranteed_prize, prize_pool_finalized|'COMPLETED', 6, 500, true`
    );
    houseLeg(CP);
    expect(legs(CP)).toBe(1);

    // 4. The settlement authorities close a finished event even when it
    //    finished inside its late-registration levels (funded from union promo_wallet!).
    const EF = 'e0000000-0000-0000-0000-000000000001';
    ev(
      EF,
      `status, late_reg_levels, current_level, guaranteed_prize, prize_pool, started_at|'RUNNING', 9, 3, 300, 100, now()`
    );
    expect(one(`SELECT fn_ca_guarantee_entry_period_ended('${EF}')`)).toBe('f');
    expect(
      JSON.parse(
        one(`SELECT fn_apply_prize_guarantee('${EF}', 'engine.fn_settle_tournament_places')`)
      )
    ).toMatchObject({
      ok: true,
      prize_pool: 300,
      overlay: 0,
    });
    expect(
      one(`SELECT amount FROM chip_ledger WHERE idempotency_key='tourney:${EF}:net_guarantee_promo'`)
    ).toBe('200.00');

    // 5. A satellite with late registration is not funded at its start; its
    //    seats are funded at its close. One with no entry period after the
    //    start is funded at the start, which is its close.
    const TGT = 'f0000000-0000-0000-0000-000000000009';
    ev(TGT, `status, buy_in_amount, buy_in_fee|'REGISTERING', 45, 5`);
    const SW = 'f0000000-0000-0000-0000-000000000001';
    ev(
      SW,
      `status, variant, tournament_type, satellite_seats, satellite_target_id, late_reg_levels, prize_pool|'REGISTERING', 'satellite', 'SATELLITE', 3, '${TGT}', 5, 60`
    );
    sql(`UPDATE tournaments SET status='RUNNING', started_at=now() WHERE id='${SW}';`);
    expect(legs(SW)).toBe(0);
    expect(Number(one(`SELECT prize_pool FROM tournaments WHERE id='${SW}'`))).toBe(60);
    sql(`UPDATE tournaments SET current_level = 5 WHERE id='${SW}';`);
    const sat = JSON.parse(one(`SELECT fn_close_tournament_entry_window('${SW}', 'engine.test')`));
    expect(sat).toMatchObject({ ok: true, entry_closed: true, finalized: true });
    expect(
      one(
        `SELECT amount FROM chip_ledger WHERE idempotency_key='tourney:${SW}:satellite_seat_overlay'`
      )
    ).toBe('90.00');
    expect(Number(one(`SELECT prize_pool FROM tournaments WHERE id='${SW}'`))).toBe(150);
    expect(JSON.parse(one(`SELECT fn_apply_prize_guarantee('${SW}', 'engine.test')`)).ok).toBe(
      true
    );
    expect(one(`SELECT fn_ca_fund_satellite_seats_at_close_locked('${SW}')`)).toBe('0');
    expect(legs(SW)).toBe(1);
    expect(Number(one(`SELECT prize_pool FROM tournaments WHERE id='${SW}'`))).toBe(150);

    const SN = 'f0000000-0000-0000-0000-000000000002';
    ev(
      SN,
      `status, variant, tournament_type, satellite_seats, satellite_target_id, late_reg_levels, rebuy_levels, prize_pool|'REGISTERING', 'satellite', 'SATELLITE', 2, '${TGT}', 0, 4, 40`
    );
    sql(`UPDATE tournaments SET status='RUNNING', started_at=now() WHERE id='${SN}';`);
    expect(legs(SN)).toBe(1);
    expect(Number(one(`SELECT prize_pool FROM tournaments WHERE id='${SN}'`))).toBe(100);
    expect(
      one(
        `SELECT funded_source_pool FROM tournament_satellite_economic_snapshots WHERE tournament_id='${SW}'`
      )
    ).toBe('');
    expect(
      one(
        `SELECT funded_source_pool FROM tournament_satellite_economic_snapshots WHERE tournament_id='${SN}'`
      )
    ).toBe('100.00');

    // 6. An immediate-close under-subscribed satellite whose bank cannot fund the
    //    seats at start is STILL refused by trg_capture_satellite_economics_on_start.
    sql(`UPDATE union_wallets SET chip_balance = 0 WHERE union_id = '${UNION}';
         UPDATE clubs SET chip_treasury = 0 WHERE id = '${CLUB}';`);
    const SI = 'f0000000-0000-0000-0000-000000000003';
    ev(
      SI,
      `status, variant, tournament_type, satellite_seats, satellite_target_id, late_reg_levels, rebuy_levels, prize_pool|'REGISTERING', 'satellite', 'SATELLITE', 2, '${TGT}', 0, 4, 40`
    );
    expect(() =>
      sql(`UPDATE tournaments SET status='RUNNING', started_at=now() WHERE id='${SI}';`)
    ).toThrow(
      /satellite cannot start: funded pool 40\.00 is below advertised seat promise 100\.00/
    );
    sql(`UPDATE union_wallets SET chip_balance = 100000 WHERE union_id = '${UNION}';
         UPDATE clubs SET chip_treasury = 100000 WHERE id = '${CLUB}';`);

    // 7a. A deferred single-seat / 2-seat satellite (field >= seats) that busts down
    //     to 1 lone survivor BEFORE its entry/rebuy/add-on window closes finalizes
    //     and funds its guaranteed seats atomically inside fn_settle_satellite_tournament.
    const SE = 'f0000000-0000-0000-0000-000000000004';
    const WINNER = '11111111-1111-4111-8111-111111111111';
    const BUSTED = '22222222-2222-4222-8222-222222222222';
    ev(
      SE,
      `status, format_contract, variant, tournament_type, satellite_seats, satellite_target_id, late_reg_levels, rebuy_levels, current_level, is_rebuy, add_on_available, prize_pool|'REGISTERING', 'mtt-v1', 'satellite', 'MTT', 2, '${TGT}', 9, 12, 3, true, true, 40`
    );
    sql(`UPDATE tournaments SET status='RUNNING', started_at=now() WHERE id='${SE}';`);
    expect(legs(SE)).toBe(0);
    sql(`INSERT INTO tournament_players (tournament_id, user_id, status, chips) VALUES
           ('${SE}', '${WINNER}', 'playing', 10000),
           ('${SE}', '${BUSTED}', 'playing', 10000);`);
    // While 2 players are still playing and entry is open, early settlement is refused!
    expect(() => one(`SELECT fn_settle_satellite_tournament('${SE}', '${WINNER}')`)).toThrow(
      /prize pool is not finalized/
    );
    expect(legs(SE)).toBe(0);
    // Once busted down to 1 survivor, fn_settle_satellite_tournament atomically
    // finalizes + funds the 60.00 seat shortfall (40 -> 100 for 2 seats * 50) and completes!
    sql(
      `UPDATE tournament_players SET status = 'eliminated', chips = 0 WHERE tournament_id='${SE}' AND user_id='${BUSTED}';`
    );
    const settled = JSON.parse(one(`SELECT fn_settle_satellite_tournament('${SE}', '${WINNER}')`));
    expect(settled).toMatchObject({
      ok: true,
      tournament_id: SE,
      winner_id: WINNER,
      final_prize_pool: 100,
    });
    expect(legs(SE)).toBe(1);
    expect(
      one(
        `SELECT amount FROM chip_ledger WHERE idempotency_key='tourney:${SE}:satellite_seat_overlay'`
      )
    ).toBe('60.00');
    expect(one(`SELECT status FROM tournaments WHERE id='${SE}'`)).toBe('COMPLETED');

    // 7b. A deferred multi-seat COHORT satellite (mtt-v2, 3 guaranteed seats = 150.00,
    //     only 2 entrants = 60.00) where 1 busts early CANNOT use receipt_version = 2
    //     fn_settle_satellite_tournament (which would fail 23514: 3 > 2 field), and
    //     instead atomically finalizes, funds 90.00 seat overlay, materializes 2 capped
    //     seat_or_cash entitlements (with 50.00 remainder on slot 2), and answers
    //     state = 'qualifying' inside fn_get_satellite_qualifier_state!
    const SC = 'f0000000-0000-0000-0000-000000000005';
    ev(
      SC,
      `status, format_contract, variant, tournament_type, satellite_seats, satellite_target_id, late_reg_levels, rebuy_levels, current_level, is_rebuy, add_on_available, prize_pool|'REGISTERING', 'mtt-v2', 'satellite', 'MTT', 3, '${TGT}', 9, 12, 2, true, true, 60`
    );
    sql(`UPDATE tournaments SET status='RUNNING', started_at=now() WHERE id='${SC}';
         INSERT INTO tournament_players (tournament_id, user_id, status, chips) VALUES
           ('${SC}', '${WINNER}', 'playing', 10000),
           ('${SC}', '${BUSTED}', 'playing', 10000);`);
    // With 2 live players and entry open, fn_get_satellite_qualifier_state stays entry_open:
    const openState = JSON.parse(
      one(
        `SELECT set_config('request.jwt.claim.role', 'service_role', true) IS NOT NULL; SELECT fn_get_satellite_qualifier_state('${SC}');`
      )
        .split('\n')
        .pop()!
    );
    expect(openState).toMatchObject({ ok: true, state: 'entry_open', tournament_id: SC });
    expect(legs(SC)).toBe(0);
    // Once busted down to 1 survivor, fn_get_satellite_qualifier_state atomically closes,
    // funds 90.00 -> 150.00, caps seat_or_cash entitlements at field_size = 2, and answers qualifying!
    sql(
      `UPDATE tournament_players SET status = 'eliminated', chips = 0 WHERE tournament_id='${SC}' AND user_id='${BUSTED}';`
    );
    const qualState = JSON.parse(
      one(
        `SELECT set_config('request.jwt.claim.role', 'service_role', true) IS NOT NULL; SELECT fn_get_satellite_qualifier_state('${SC}');`
      )
        .split('\n')
        .pop()!
    );
    expect(qualState).toMatchObject({
      ok: true,
      state: 'qualifying',
      tournament_id: SC,
      full_ticket_count: 2,
      qualifier_ids: [WINNER],
    });
    expect(
      one(
        `SELECT amount FROM chip_ledger WHERE idempotency_key='tourney:${SC}:satellite_seat_overlay'`
      )
    ).toBe('90.00');
    expect(one(`SELECT prize_pool_finalized FROM tournaments WHERE id='${SC}'`)).toBe('t');
    // And prove why receipt_version = 2 fn_settle_satellite_tournament would have crashed 23514 on SC:
    expect(() => one(`SELECT fn_settle_satellite_tournament('${SC}', '${WINNER}')`)).toThrow(
      /pool needs 3 ticket\/remainder finishers but field has 2/
    );

    // 8. fn_overlay_at_risk covers MTT guaranteed-seat satellites at buy_in_amount
    //    (4522f699 shape: 3 seats * 200 = 600 promise, 22.50 buy_in => 27 entries_needed, 8 shortfall at 19 players),
    //    and ignores sng-v1 seat-first satellites.
    sql(`UPDATE clubs SET union_id = '${UNION}' WHERE id = '${CLUB}';`);
    const RISK_TGT = 'f0000000-0000-0000-0000-000000000010';
    const RISK_MTT = '4522f699-8c6e-41bc-8751-004cf0085d4b';
    const RISK_SNG = 'f0000000-0000-0000-0000-000000000011';
    sql(`INSERT INTO tournaments (id, name, club_id, union_id, status, buy_in_amount, buy_in_fee)
         VALUES ('${RISK_TGT}', 'Sunday 200 Deep Stack', '${CLUB}', '${UNION}', 'REGISTERING', 180, 20);
         INSERT INTO tournaments (id, name, club_id, union_id, status, format_contract, variant, tournament_type, buy_in_amount, buy_in_fee, guaranteed_prize, satellite_seats, satellite_target_id, current_players, start_time)
         VALUES
           ('${RISK_MTT}', 'Satellite Into Sunday 200 Deep Stack', '${CLUB}', '${UNION}', 'REGISTERING', 'mtt-v2', 'satellite', 'MTT', 22.50, 2.50, 0, 3, '${RISK_TGT}', 19, now() + interval '20 minutes'),
           ('${RISK_SNG}', 'Fixed SNG Satellite', '${CLUB}', '${UNION}', 'REGISTERING', 'sng-v1', 'satellite', 'SNG', 22.50, 2.50, 0, 1, '${RISK_TGT}', 1, now() + interval '20 minutes');`);
    const riskRows = JSON.parse(
      one(
        `SELECT coalesce(jsonb_agg(r), '[]'::jsonb) FROM fn_overlay_at_risk('${UNION}') r WHERE r.tournament_id IN ('${RISK_MTT}', '${RISK_SNG}')`
      )
    );
    expect(riskRows).toHaveLength(1);
    expect(riskRows[0]).toMatchObject({
      tournament_id: RISK_MTT,
      guaranteed_prize: 600,
      entries_needed: 27,
      current_players: 19,
      shortfall: 8,
    });
  } finally {
    if (started) {
      try {
        run('pg_ctl', ['-D', data, '-m', 'immediate', 'stop']);
      } catch {
        // already stopped
      }
    }
    rmSync(scratch, { recursive: true, force: true });
    rmSync(socket, { recursive: true, force: true });
  }
}, 240_000);
