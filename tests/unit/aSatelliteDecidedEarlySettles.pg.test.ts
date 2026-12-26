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
 * A SATELLITE DECIDED EARLY SETTLES, AND A SHORT ONE IS FILLED (2026-12-25),
 * on real isolated PostgreSQL.
 *
 * The guarantee functions are the images captured from production
 * (fixtures/guarantee-entry-close) with their real migrations on top, the
 * satellite start trigger is the real one, and the callees are small stubs.
 * The stub settlement gate keeps production's refusal of an unfinalized pool.
 */
const FIX = 'tests/unit/fixtures/guarantee-entry-close';
const M1 =
  'supabase/migrations/20261114161610_a_guarantee_moves_no_chips_until_every_entry_window_closes.sql';
const M2 =
  'supabase/migrations/20261114161611_the_ledger_refuses_overlay_chips_before_entry_close.sql';
const M_START =
  'supabase/migrations/20261225182843_a_satellite_whose_seats_are_funded_at_entry_close_can_start_.sql';
const M3 =
  'supabase/migrations/20261226045607_a_satellite_decided_early_settles_and_a_short_one_is_filled.sql';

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
CREATE TABLE public.clubs (id uuid PRIMARY KEY, asset text DEFAULT 'chips', chip_treasury numeric DEFAULT 0, updated_at timestamptz);
CREATE TABLE public.union_wallets (union_id uuid PRIMARY KEY, chip_balance numeric DEFAULT 0, promo_wallet numeric DEFAULT 0, updated_at timestamptz);
CREATE TABLE public.tournaments (
  id uuid PRIMARY KEY, name text, status text, club_id uuid, union_id uuid, is_private boolean DEFAULT false,
  format_contract text DEFAULT 'mtt-v2', start_time timestamptz DEFAULT now(), current_players integer DEFAULT 0,
  is_bounty boolean DEFAULT false, is_pko boolean DEFAULT false, bounty_amount numeric DEFAULT 0,
  prize_pool numeric DEFAULT 0, prize_pool_finalized boolean DEFAULT false, guaranteed_prize numeric DEFAULT 0,
  bounty_pool numeric DEFAULT 0, late_reg_levels integer, rebuy_levels integer, late_reg_mins integer DEFAULT 0,
  current_level integer DEFAULT 0, started_at timestamptz, add_on_available boolean DEFAULT false,
  addon_from_start boolean DEFAULT false, addon_period_started_at timestamptz, addon_period_ends_at timestamptz,
  addon_period_triggered boolean DEFAULT false, is_rebuy boolean DEFAULT false, is_reentry boolean DEFAULT false,
  max_players integer, satellite_seats integer DEFAULT 0, variant text, tournament_type text DEFAULT 'MTT',
  satellite_target_id uuid, satellite_target uuid, buy_in_amount numeric DEFAULT 0, buy_in_fee numeric DEFAULT 0,
  payout_structure text, payout_depth_percent numeric, payout_percent numeric, is_mystery_bounty boolean DEFAULT false);
CREATE TABLE public.tournament_players (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tournament_id uuid, user_id uuid DEFAULT gen_random_uuid(), rebuys integer DEFAULT 0, status text DEFAULT 'playing');
CREATE TABLE public.tournament_satellite_economic_snapshots (
  tournament_id uuid PRIMARY KEY, target_tournament_id uuid, configured_seats integer NOT NULL CHECK (configured_seats >= 0),
  ticket_value numeric NOT NULL CHECK (ticket_value >= 0), promised_seat_value numeric NOT NULL CHECK (promised_seat_value >= 0),
  funded_source_pool numeric, source_contract_hash text NOT NULL, target_contract_hash text,
  source_started_at timestamptz, capture_source text NOT NULL,
  CONSTRAINT tournament_satellite_economic_snapshots_check2 CHECK ((funded_source_pool IS NULL) OR (funded_source_pool >= promised_seat_value))
);
CREATE TABLE public.tournament_satellite_settlements (tournament_id uuid PRIMARY KEY, winner_id uuid);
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
CREATE FUNCTION public.fn_tournament_entry_split(numeric, numeric, numeric, boolean)
  RETURNS TABLE(prize_share numeric, bounty_share numeric, fee_share numeric)
  LANGUAGE sql AS $$ SELECT $1, 0::numeric, $2 $$;
CREATE FUNCTION public.fn_managed_game_contract_document(text, jsonb) RETURNS jsonb LANGUAGE sql AS $$ SELECT $2 $$;
CREATE FUNCTION public.fn_managed_game_contract_hash(jsonb) RETURNS text LANGUAGE sql AS $$ SELECT md5($1::text) $$;
CREATE FUNCTION public.fn_ca_lock_settlement_lane_for_tournament(uuid) RETURNS void LANGUAGE sql AS $$ SELECT $$;
CREATE FUNCTION public.fn_ca_lock_settlement_lane_for_satellite_finish(uuid) RETURNS void LANGUAGE sql AS $$ SELECT $$;
CREATE FUNCTION public.fn_settle_satellite_tournament_pre_money_path_gate(p_tournament_id uuid, p_observed_winner_id uuid)
RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE
  v_t public.tournaments%ROWTYPE;
  v_snap public.tournament_satellite_economic_snapshots%ROWTYPE;
BEGIN
  SELECT * INTO v_t FROM public.tournaments WHERE id = p_tournament_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'tournament % does not exist', p_tournament_id USING ERRCODE = 'P0002';
  END IF;
  IF NOT COALESCE(v_t.prize_pool_finalized, false) THEN
    RAISE EXCEPTION 'satellite % prize pool is not finalized; guarantee funding is not proven', p_tournament_id USING ERRCODE = '55000';
  END IF;
  SELECT * INTO v_snap FROM public.tournament_satellite_economic_snapshots WHERE tournament_id = p_tournament_id;
  IF FOUND AND round(COALESCE(v_t.prize_pool, 0), 2) < v_snap.promised_seat_value THEN
    RAISE EXCEPTION 'satellite % pool % below promised %', p_tournament_id, v_t.prize_pool, v_snap.promised_seat_value USING ERRCODE = '55000';
  END IF;
  INSERT INTO public.tournament_satellite_settlements (tournament_id, winner_id) VALUES (p_tournament_id, p_observed_winner_id)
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
CREATE FUNCTION public.fn_ca_fund_union_guarantee_promo_locked(uuid) RETURNS numeric LANGUAGE sql AS $$ SELECT 0::numeric $$;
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
  RETURN r || jsonb_build_object('entry_closed', true, 'finalized', true, 'close_mode', p_close_mode);
END $$;
`;

it('settles a satellite decided before entry closes, once, and lists a seat guarantee that is short', () => {
  const root = resolve(__dirname, '../..');
  const bin = [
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
  const cache = asRoot ? tmpdir() : resolve(root, 'node_modules/.cache');
  mkdirSync(cache, { recursive: true });
  const scratch = mkdtempSync(resolve(cache, 'satellite-decided-early-'));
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
    run('initdb', ['-D', data, '-A', 'trust']);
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
         $function$;`);
    sql(`INSERT INTO ca_money_rpc_registry (proname, status) VALUES
           ('fn_settle_satellite_tournament', 'approved'),
           ('fn_apply_prize_guarantee', 'approved'), ('fn_ca_fund_overlay_on_lock', 'approved'),
           ('fn_ca_apply_prize_guarantee_core', 'approved');
         CREATE EVENT TRIGGER ab_ca_money_rpc_registered ON ddl_command_end
           EXECUTE FUNCTION public.fn_ca_money_rpc_registry_guard();`);
    sql(`INSERT INTO clubs (id, chip_treasury) VALUES ('${CLUB}', 100000);
         INSERT INTO union_wallets (union_id, chip_balance) VALUES ('${UNION}', 100000);`);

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
    sql(
      readFileSync(resolve(root, M_START), 'utf8').replace(
        '9a39bb425387ade0232c76f78267d598',
        md5('public.trg_capture_satellite_economics_on_start()')
      )
    );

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

    const TGT = 'f0000000-0000-0000-0000-000000000009';
    ev(TGT, `status, buy_in_amount, buy_in_fee|'REGISTERING', 45, 5`);
    // 1. Down to one player before the entry period ends.
    const SE = 'f0000000-0000-0000-0000-000000000004';
    const WINNER = '11111111-1111-4111-8111-111111111111';
    const BUSTED = '22222222-2222-4222-8222-222222222222';
    ev(
      SE,
      `status, variant, tournament_type, satellite_seats, satellite_target_id, late_reg_levels, rebuy_levels, current_level, is_rebuy, add_on_available, prize_pool|'REGISTERING', 'satellite', 'MTT', 3, '${TGT}', 9, 12, 3, true, true, 60`
    );
    sql(`UPDATE tournaments SET status='RUNNING', started_at=now() WHERE id='${SE}';`);
    expect(legs(SE)).toBe(0);
    sql(`INSERT INTO tournament_players (tournament_id, user_id, status) VALUES
           ('${SE}', '${WINNER}', 'playing'),
           ('${SE}', '${BUSTED}', 'playing');`);
    sql(
      `UPDATE tournament_players SET status='eliminated' WHERE tournament_id='${SE}' AND user_id='${BUSTED}';`
    );
    // The fault: the event is over and cannot be settled.
    expect(() => one(`SELECT fn_settle_satellite_tournament('${SE}', '${WINNER}')`)).toThrow(
      /prize pool is not finalized/
    );
    sql(`UPDATE tournament_players SET status='playing' WHERE tournament_id='${SE}';`);
    let early = readFileSync(resolve(root, M3), 'utf8');
    for (const [image, fn] of [
      ['e4af2ae76eff01e45cb80729e2e3ac46', 'fn_apply_prize_guarantee(uuid,text)'],
      ['88abb3b6e51ef1b753e295dd07b24caa', 'fn_ca_fund_satellite_seats_at_close_locked(uuid)'],
      ['5537ad0729a9a2cd9d14c961de5fcee2', 'fn_settle_satellite_tournament(uuid,uuid)'],
      ['c67cf06323b076c2daa51c8aec66c7b2', 'fn_overlay_at_risk(uuid)'],
    ] as const)
      early = early.replace(image, md5(`public.${fn}`));
    sql(early);

    // Two players live: still refused, and no chips move.
    expect(() => one(`SELECT fn_settle_satellite_tournament('${SE}', '${WINNER}')`)).toThrow(
      /prize pool is not finalized/
    );
    expect(legs(SE)).toBe(0);
    // One player live, but not the one observed: refused, and no chips move.
    sql(
      `UPDATE tournament_players SET status = 'eliminated' WHERE tournament_id='${SE}' AND user_id='${BUSTED}';`
    );
    expect(() => one(`SELECT fn_settle_satellite_tournament('${SE}', '${BUSTED}')`)).toThrow(
      /prize pool is not finalized/
    );
    expect(legs(SE)).toBe(0);
    // Neither bank can cover the seats: the close is refused, not locked short.
    sql(`UPDATE union_wallets SET chip_balance = 10; UPDATE clubs SET chip_treasury = 10;`);
    expect(() => one(`SELECT fn_settle_satellite_tournament('${SE}', '${WINNER}')`)).toThrow(
      /satellite_seats_unfunded: .* needs 90\.00 chips/
    );
    expect(one(`SELECT prize_pool_finalized IS TRUE FROM tournaments WHERE id='${SE}'`)).toBe('f');
    expect(legs(SE)).toBe(0);
    // Refilled, the same close goes through.
    sql(`UPDATE union_wallets SET chip_balance = 100000; UPDATE clubs SET chip_treasury = 100000;`);
    // The winner: the 90.00 shortfall is funded and the event settles, once.
    const settled = JSON.parse(one(`SELECT fn_settle_satellite_tournament('${SE}', '${WINNER}')`));
    expect(settled).toMatchObject({
      ok: true,
      tournament_id: SE,
      winner_id: WINNER,
      final_prize_pool: 150,
    });
    expect(legs(SE)).toBe(1);
    expect(
      one(
        `SELECT amount FROM chip_ledger WHERE idempotency_key='tourney:${SE}:satellite_seat_overlay'`
      )
    ).toBe('90.00');
    expect(one(`SELECT status FROM tournaments WHERE id='${SE}'`)).toBe('COMPLETED');
    one(`SELECT fn_settle_satellite_tournament('${SE}', '${WINNER}')`);
    expect(legs(SE)).toBe(1);
    expect(Number(one(`SELECT prize_pool FROM tournaments WHERE id='${SE}'`))).toBe(150);

    // 2. fn_overlay_at_risk covers MTT guaranteed-seat satellites at buy_in_amount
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
}, 120_000);
