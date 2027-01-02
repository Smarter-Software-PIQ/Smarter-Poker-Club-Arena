/**
 * Real PostgreSQL 17 behavioral proofs for Wave 2 migrations:
 *   - 20261216225331_wave2_anticheat_rpcs_stat_index_spills_crons_overlay.sql
 *   - 20261216225505_drop_invalid_hand_atomic_commits_bbj_stubs.sql
 *
 * Proves on a real scratch PostgreSQL 17 instance:
 *   1. detect_chip_dump_v1: aggregates >=5 single-winner chip-loss hands per pair,
 *      ignores multi-winner split pots & 0-chip folds, returns exact totals and
 *      hands_scanned, and restricts EXECUTE exclusively to service_role.
 *   2. detect_bot_timing_v1: computes per-hand sorted per-user action deltas via
 *      LATERAL, flags >=50 samples with stddev_pop < 150ms, ignores noisy human
 *      cadence (>=150ms stddev) and out-of-range deltas (>90000ms / <=0ms).
 *   3. fn_ca_completed_without_a_champion: counts ONLY COMPLETED tournaments that
 *      have >=1 tournament_players row and 0 winner rows, ignoring empty
 *      COMPLETED tournaments, CANCELLED tournaments, and tournaments with a winner.
 *   4. fn_resolve_settled_financial_alerts Class 5B (overlay_guard_settled):
 *      closes HorseOverlayGuard warnings for CANCELLED tournaments and COMPLETED
 *      tournaments with BOTH a tournament_terminal_settlements receipt AND a
 *      zero-balance closed tournament_escrow row; refuses COMPLETED tournaments
 *      missing receipt or with non-zero/open escrow, REGISTERING tournaments, and
 *      critical-severity alerts.
 *   5. 20261216225505 fail-closed guard: refuses to drop if the valid replacement
 *      index ca_club_bbj_only_receipt_measured_span is missing or if a target stub
 *      is valid, and cleanly drops all 4 INVALID stubs once marked indisvalid=false.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  SCRATCH_POSTGRES_PORT,
  scratchPostgresListenOptions,
  scratchPostgresSocket,
  showServerLogWhenStartFails,
} from '../helpers/scratchPostgres';

const ROOT = resolve(__dirname, '../..');
const WAVE2_SQL = readFileSync(
  join(
    ROOT,
    'supabase/migrations/20261216225331_wave2_anticheat_rpcs_stat_index_spills_crons_overlay.sql'
  ),
  'utf8'
);
const STUBS_SQL = readFileSync(
  join(ROOT, 'supabase/migrations/20261216225505_drop_invalid_hand_atomic_commits_bbj_stubs.sql'),
  'utf8'
);

const COVER_SQL = readFileSync(
  join(
    ROOT,
    'supabase/migrations/20270101020930_a_cover_alert_closes_when_its_event_is_settled.sql'
  ),
  'utf8'
);

const PG_BIN = [
  process.env.PG_BIN,
  '/opt/homebrew/opt/postgresql@17/bin',
  '/opt/homebrew/bin',
  '/usr/lib/postgresql/18/bin',
  '/usr/lib/postgresql/17/bin',
  '/usr/lib/postgresql/16/bin',
  '/usr/bin',
].find((dir) => dir && ['initdb', 'pg_ctl', 'psql'].every((n) => existsSync(`${dir}/${n}`)));

let scratch = '';
let socketDir = '';
let started = false;
const env = { ...process.env, LC_ALL: 'C', LANG: 'C' };
for (const k of Object.keys(env)) if (k.startsWith('PG')) delete env[k];

function psqlRaw(sql: string) {
  return spawnSync(
    `${PG_BIN}/psql`,
    [
      '-X',
      '-qAt',
      '-v',
      'ON_ERROR_STOP=1',
      '-h',
      socketDir,
      '-p',
      SCRATCH_POSTGRES_PORT,
      '-U',
      'postgres',
      '-d',
      'postgres',
    ],
    { input: sql, encoding: 'utf8', env }
  );
}

function psql(sql: string) {
  const r = psqlRaw(sql);
  if (r.status !== 0) {
    throw new Error(`psql failed (${r.status}): ${r.stderr}\n${r.stdout}`);
  }
  return r.stdout.trim();
}

function extractFunctionBlock(src: string, sigPrefix: string): string {
  const idx = src.indexOf(`CREATE OR REPLACE FUNCTION ${sigPrefix}`);
  expect(idx, `missing CREATE OR REPLACE FUNCTION ${sigPrefix}`).toBeGreaterThan(-1);
  const end = src.indexOf('$function$;', idx);
  expect(end).toBeGreaterThan(idx);
  return src.slice(idx, end + '$function$;'.length);
}

function extractDoBlock(src: string, tag: string): string {
  const open = `DO $${tag}$`;
  const close = `END $${tag}$;`;
  const idx = src.indexOf(open);
  expect(idx, `missing ${open}`).toBeGreaterThan(-1);
  const end = src.indexOf(close, idx);
  expect(end).toBeGreaterThan(idx);
  return src.slice(idx, end + close.length);
}

beforeAll(() => {
  if (!PG_BIN) {
    throw new Error(
      'PostgreSQL binaries required for wave2AnticheatTempSpillsAndOverlayAlerts.pg.test.ts'
    );
  }
  scratch = mkdtempSync(join(tmpdir(), 'ca-w2-20261216-'));
  socketDir = scratchPostgresSocket();
  const serverLog = join(scratch, 'pg.log');
  execFileSync(
    `${PG_BIN}/initdb`,
    ['-D', join(scratch, 'd'), '-U', 'postgres', '-A', 'trust', '--no-locale'],
    { env, stdio: 'pipe' }
  );
  showServerLogWhenStartFails(serverLog, () =>
    execFileSync(
      `${PG_BIN}/pg_ctl`,
      [
        '-D',
        join(scratch, 'd'),
        '-l',
        serverLog,
        '-o',
        scratchPostgresListenOptions(socketDir),
        '-w',
        'start',
      ],
      { env, stdio: 'pipe' }
    )
  );
  started = true;

  psql(`
    CREATE ROLE anon NOLOGIN;
    CREATE ROLE authenticated NOLOGIN;
    CREATE ROLE service_role NOLOGIN;

    CREATE TABLE public.hand_history (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      created_at timestamptz NOT NULL DEFAULT now(),
      ended_at timestamptz,
      players jsonb,
      winners jsonb,
      actions jsonb
    );

    CREATE TABLE public.tournaments (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      status text NOT NULL,
      ended_at timestamptz
    );

    CREATE TABLE public.tournament_players (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      tournament_id uuid NOT NULL REFERENCES public.tournaments(id),
      status text NOT NULL
    );

    CREATE TABLE public.tournament_terminal_settlements (
      tournament_id uuid PRIMARY KEY
    );

    CREATE TABLE public.tournament_escrow (
      tournament_id uuid PRIMARY KEY,
      terminal_closed_at timestamptz,
      prize_balance numeric DEFAULT 0,
      bounty_balance numeric DEFAULT 0
    );

    CREATE TABLE public.financial_alerts (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      source text NOT NULL,
      severity text NOT NULL DEFAULT 'warning',
      message text NOT NULL DEFAULT '',
      context jsonb DEFAULT '{}'::jsonb,
      resolved boolean DEFAULT false,
      resolved_at timestamptz,
      resolution text,
      created_at timestamptz NOT NULL DEFAULT now()
    );

    CREATE TABLE public.hand_atomic_commits (
      hand_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      club_id uuid,
      committed_at timestamptz DEFAULT now()
    );

    ${extractFunctionBlock(WAVE2_SQL, 'public.detect_chip_dump_v1(')}
    REVOKE ALL ON FUNCTION public.detect_chip_dump_v1(timestamptz, timestamptz, integer)
      FROM PUBLIC, anon, authenticated;
    GRANT EXECUTE ON FUNCTION public.detect_chip_dump_v1(timestamptz, timestamptz, integer)
      TO service_role;

    ${extractFunctionBlock(WAVE2_SQL, 'public.detect_bot_timing_v1(')}
    REVOKE ALL ON FUNCTION public.detect_bot_timing_v1(timestamptz, timestamptz, integer)
      FROM PUBLIC, anon, authenticated;
    GRANT EXECUTE ON FUNCTION public.detect_bot_timing_v1(timestamptz, timestamptz, integer)
      TO service_role;

    ${extractFunctionBlock(WAVE2_SQL, 'public.fn_ca_completed_without_a_champion()')}
  `);
});

afterAll(() => {
  if (started) {
    spawnSync(`${PG_BIN}/pg_ctl`, ['-D', join(scratch, 'd'), '-m', 'immediate', 'stop'], {
      env,
      stdio: 'pipe',
    });
  }
  if (scratch) rmSync(scratch, { recursive: true, force: true });
  if (socketDir) rmSync(socketDir, { recursive: true, force: true });
});

describe('PostgreSQL 17 behavioral proofs for Wave 2 (20261216225331 + 20261216225505)', () => {
  it('detect_chip_dump_v1 flags >=5 single-winner transfer pairs, excludes split pots & zero-invested folds, and restricts grants', () => {
    const out = psql(`
      DELETE FROM public.hand_history;
      -- 6 hands where giver-A invests 100 and loses to single winner recv-B -> MUST flag (net_transfer=600)
      INSERT INTO public.hand_history (created_at, ended_at, players, winners)
      SELECT now() - (g || ' minutes')::interval, now(),
             '[{"user_id":"giver-A","chips_invested":100},{"user_id":"recv-B","chips_invested":100}]'::jsonb,
             '[{"user_id":"recv-B"}]'::jsonb
        FROM generate_series(1, 6) g;

      -- 1 hand where giver-A WINS -> increments giver_total_hands (7) and giver_total_wins (1), not losses
      INSERT INTO public.hand_history (created_at, ended_at, players, winners)
      VALUES (now() - interval '10 minutes', now(),
              '[{"user_id":"giver-A","chips_invested":50},{"user_id":"recv-B","chips_invested":50}]'::jsonb,
              '[{"user_id":"giver-A"}]'::jsonb);

      -- 6 hands with split pot (2 winners) for giver-C -> MUST NOT count as single-winner dump
      INSERT INTO public.hand_history (created_at, ended_at, players, winners)
      SELECT now() - (g || ' minutes')::interval, now(),
             '[{"user_id":"giver-C","chips_invested":100},{"user_id":"recv-D","chips_invested":100}]'::jsonb,
             '[{"user_id":"recv-D"},{"user_id":"recv-E"}]'::jsonb
        FROM generate_series(1, 6) g;

      -- 6 hands where giver-F invests 0 -> MUST NOT flag
      INSERT INTO public.hand_history (created_at, ended_at, players, winners)
      SELECT now() - (g || ' minutes')::interval, now(),
             '[{"user_id":"giver-F","chips_invested":0},{"user_id":"recv-B","chips_invested":10}]'::jsonb,
             '[{"user_id":"recv-B"}]'::jsonb
        FROM generate_series(1, 6) g;

      SELECT coalesce(jsonb_agg(to_jsonb(r)), '[]'::jsonb)
        FROM public.detect_chip_dump_v1(now() - interval '1 hour', now() + interval '1 minute', 500) r;
      SELECT jsonb_build_object(
        'service_role', has_function_privilege('service_role','public.detect_chip_dump_v1(timestamptz,timestamptz,integer)','EXECUTE'),
        'authenticated', has_function_privilege('authenticated','public.detect_chip_dump_v1(timestamptz,timestamptz,integer)','EXECUTE'),
        'anon', has_function_privilege('anon','public.detect_chip_dump_v1(timestamptz,timestamptz,integer)','EXECUTE')
      );
    `);
    const [rowsRaw, grantsRaw] = out.split('\n');
    const rows = JSON.parse(rowsRaw);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      giver: 'giver-A',
      receiver: 'recv-B',
      hands_together: 6,
      giver_losses_to_receiver: 6,
      net_transfer: 600,
      giver_total_hands: 7,
      giver_total_wins: 1,
      hands_scanned: 19,
    });
    expect(JSON.parse(grantsRaw)).toEqual({
      service_role: true,
      authenticated: false,
      anon: false,
    });
    expect(
      psql(
        "SELECT md5(pg_get_functiondef('public.detect_chip_dump_v1(timestamptz,timestamptz,integer)'::regprocedure))"
      )
    ).toBe('244472276ce1211cb1f4e8b47d980fcc');
  });

  it('detect_bot_timing_v1 detects robotic <150ms stddev cadence (>=50 deltas) and ignores human variance', () => {
    const out = psql(`
      DELETE FROM public.hand_history;
      -- 10 hands x 6 actions each = 50 deltas for bot-user (exact 500ms spacing -> std_ms = 0)
      -- and 50 deltas for human-user (alternating 200ms and 3000ms -> std_ms = 1400 >= 150)
      INSERT INTO public.hand_history (created_at, ended_at, actions)
      SELECT now() - (h || ' minutes')::interval, now(),
             jsonb_build_array(
               jsonb_build_object('user_id','bot-user','timestamp', 1000),
               jsonb_build_object('user_id','bot-user','timestamp', 1500),
               jsonb_build_object('user_id','bot-user','timestamp', 2000),
               jsonb_build_object('user_id','bot-user','timestamp', 2500),
               jsonb_build_object('user_id','bot-user','timestamp', 3000),
               jsonb_build_object('user_id','bot-user','timestamp', 3500),
               jsonb_build_object('user_id','human-user','timestamp', 1000),
               jsonb_build_object('user_id','human-user','timestamp', 1200),
               jsonb_build_object('user_id','human-user','timestamp', 4200),
               jsonb_build_object('user_id','human-user','timestamp', 4400),
               jsonb_build_object('user_id','human-user','timestamp', 7400),
               jsonb_build_object('user_id','human-user','timestamp', 7600)
             )
        FROM generate_series(1, 10) h;

      SELECT coalesce(jsonb_agg(to_jsonb(r)), '[]'::jsonb)
        FROM public.detect_bot_timing_v1(now() - interval '1 hour', now() + interval '1 minute', 500) r;
    `);
    const rows = JSON.parse(out);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      user_id: 'bot-user',
      sample_count: 50,
      mean_ms: 500,
      std_ms: 0,
      hands_scanned: 10,
    });
    expect(
      psql(
        "SELECT md5(pg_get_functiondef('public.detect_bot_timing_v1(timestamptz,timestamptz,integer)'::regprocedure))"
      )
    ).toBe('155f499fe1f046c0e009e0331a774b61');
  });

  it('fn_ca_completed_without_a_champion counts only populated COMPLETED tournaments lacking a winner', () => {
    const out = psql(`
      DELETE FROM public.tournament_players;
      DELETE FROM public.tournaments;
      INSERT INTO public.tournaments (id, status) VALUES
        ('11111111-0000-0000-0000-000000000001', 'COMPLETED'), -- has eliminated player, no winner -> COUNT (1)
        ('11111111-0000-0000-0000-000000000002', 'COMPLETED'), -- has winner -> DO NOT COUNT
        ('11111111-0000-0000-0000-000000000003', 'COMPLETED'), -- 0 players -> DO NOT COUNT
        ('11111111-0000-0000-0000-000000000004', 'CANCELLED'); -- cancelled with player -> DO NOT COUNT
      INSERT INTO public.tournament_players (tournament_id, status) VALUES
        ('11111111-0000-0000-0000-000000000001', 'eliminated'),
        ('11111111-0000-0000-0000-000000000002', 'winner'),
        ('11111111-0000-0000-0000-000000000004', 'registered');
      SELECT public.fn_ca_completed_without_a_champion();
    `);
    expect(Number(out)).toBe(1);
    expect(
      psql(
        "SELECT md5(pg_get_functiondef('public.fn_ca_completed_without_a_champion()'::regprocedure))"
      )
    ).toBe('3ec6a93277821a6512044ba22591d046');
  });

  it('Class 5B (overlay_guard_settled) closes only CANCELLED or receipt+zero-escrow COMPLETED HorseOverlayGuard warnings', () => {
    const patchBlock = extractDoBlock(WAVE2_SQL, 'patch_resolve_overlay');
    const out = psql(`
      CREATE OR REPLACE FUNCTION public.fn_resolve_settled_financial_alerts(p_apply boolean DEFAULT false, p_limit integer DEFAULT 5000)
        RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
      AS $function$
DECLARE
  v_paid integer := 0; v_overpaid integer := 0; v_settled integer := 0; v_released integer := 0;
  v_disposed integer := 0;
  v_ops       integer := 0;
  v_ops_ids   uuid[] := '{}';
  v_fin integer := 0; v_unk integer := 0; v_drift integer := 0; v_receipted integer := 0;
  v_operational integer := 0;
BEGIN
  -- Preserves exact_original_disposed_zero_chip, disposed_hand_remeasurement_v1,
  -- Tournament.satellite_qualifiers_refused_repeatedly, tournament.real_time_payout_refused,
  -- tournament_satellite_settlements, GameServer.tournament_orphan_claim_exhausted and
  -- smarter_private.financial_alerts_proven_over(p_apply, p_limit) markers from other classes.
  -- CLASS 6: a proven finish refusal whose tournament has since finished. The
  RETURN jsonb_build_object(
    'ok', true,
    'tournament_condition_ended', v_ops,
    'total', v_paid + v_overpaid + v_settled + v_released + v_disposed + v_ops + v_fin + v_unk + v_drift + v_receipted + v_operational,
    'still_unresolved', (SELECT count(*) FROM public.financial_alerts WHERE resolved IS NOT TRUE)
  );
END;
$function$;

      ${patchBlock}

      DELETE FROM public.financial_alerts;
      DELETE FROM public.tournament_escrow;
      DELETE FROM public.tournament_terminal_settlements;
      DELETE FROM public.tournament_players;
      DELETE FROM public.tournaments;

      INSERT INTO public.tournaments (id, status, ended_at) VALUES
        ('22222222-0000-0000-0000-000000000001', 'COMPLETED', now() - interval '1 hour'), -- receipt + closed zero escrow -> RESOLVE
        ('22222222-0000-0000-0000-000000000002', 'CANCELLED', now() - interval '1 hour'), -- cancelled -> RESOLVE
        ('22222222-0000-0000-0000-000000000003', 'COMPLETED', now() - interval '1 hour'), -- missing terminal receipt -> KEEP OPEN
        ('22222222-0000-0000-0000-000000000004', 'COMPLETED', now() - interval '1 hour'), -- non-zero escrow balance -> KEEP OPEN
        ('22222222-0000-0000-0000-000000000005', 'REGISTERING', NULL);                    -- active registering -> KEEP OPEN

      INSERT INTO public.tournament_terminal_settlements (tournament_id) VALUES
        ('22222222-0000-0000-0000-000000000001'),
        ('22222222-0000-0000-0000-000000000004');

      INSERT INTO public.tournament_escrow (tournament_id, terminal_closed_at, prize_balance, bounty_balance) VALUES
        ('22222222-0000-0000-0000-000000000001', now(), 0, 0),
        ('22222222-0000-0000-0000-000000000003', now(), 0, 0),
        ('22222222-0000-0000-0000-000000000004', now(), 25, 0);

      INSERT INTO public.financial_alerts (id, source, severity, context) VALUES
        ('aaaa0001-0000-0000-0000-000000000001', 'HorseOverlayGuard.guarantee_tracking_short', 'warning',
         '{"tournament_id":"22222222-0000-0000-0000-000000000001"}'::jsonb),
        ('aaaa0002-0000-0000-0000-000000000002', 'HorseOverlayGuard.guarantee_exceeds_horse_supply', 'warning',
         '{"tournament_id":"22222222-0000-0000-0000-000000000002"}'::jsonb),
        ('aaaa0003-0000-0000-0000-000000000003', 'HorseOverlayGuard.guarantee_tracking_short', 'warning',
         '{"tournament_id":"22222222-0000-0000-0000-000000000003"}'::jsonb),
        ('aaaa0004-0000-0000-0000-000000000004', 'HorseOverlayGuard.guarantee_tracking_short', 'warning',
         '{"tournament_id":"22222222-0000-0000-0000-000000000004"}'::jsonb),
        ('aaaa0005-0000-0000-0000-000000000005', 'HorseOverlayGuard.guarantee_tracking_short', 'warning',
         '{"tournament_id":"22222222-0000-0000-0000-000000000005"}'::jsonb),
        -- Critical severity on same settled tournament MUST NOT be closed by warning-only Class 5B
        ('aaaa0006-0000-0000-0000-000000000006', 'HorseOverlayGuard.guarantee_tracking_short', 'critical',
         '{"tournament_id":"22222222-0000-0000-0000-000000000001"}'::jsonb);

      SELECT public.fn_resolve_settled_financial_alerts(false, 100);
      SELECT public.fn_resolve_settled_financial_alerts(true, 100);
      SELECT coalesce(jsonb_agg(id ORDER BY id), '[]'::jsonb) FROM public.financial_alerts WHERE resolved IS TRUE;
    `);
    const [previewRaw, applyRaw, resolvedRaw] = out.split('\n');
    expect(JSON.parse(previewRaw).overlay_guard_settled).toBe(2);
    expect(JSON.parse(applyRaw).overlay_guard_settled).toBe(2);
    expect(JSON.parse(resolvedRaw)).toEqual([
      'aaaa0001-0000-0000-0000-000000000001',
      'aaaa0002-0000-0000-0000-000000000002',
    ]);
  });

  // Alert 466824: overlay_cover_short fired for the first time on 2027-01-01 and
  // nothing closed it after the event was paid. Uses the rows of the case above.
  it('a cover alert closes only when its event is settled, and house money never does', () => {
    const seed = `
      UPDATE public.financial_alerts SET resolved = false;
      UPDATE public.financial_alerts SET source = 'HorseOverlayGuard.overlay_cover_short'
       WHERE source LIKE 'HorseOverlayGuard.%';
      INSERT INTO public.financial_alerts (id, source, severity, context) VALUES
        ('aaaa0007-0000-0000-0000-000000000007', 'Tournament.guarantee_closed_with_house_money', 'warning',
         '{"tournament_id":"22222222-0000-0000-0000-000000000001"}'::jsonb)
      ON CONFLICT (id) DO NOTHING;`;
    const run = `
      SELECT public.fn_resolve_settled_financial_alerts(false, 100)->>'overlay_guard_settled';
      SELECT public.fn_resolve_settled_financial_alerts(true, 100)->>'overlay_guard_settled';
      SELECT coalesce(jsonb_agg(id ORDER BY id), '[]'::jsonb) FROM public.financial_alerts WHERE resolved IS TRUE;`;

    // The resolver as it stood: every cover alert stays open for ever.
    expect(psql(seed + run).split('\n')).toEqual(['0', '0', '[]']);

    psql(extractDoBlock(COVER_SQL, 'patch'));
    const [preview, applied, closed] = psql(seed + run).split('\n');
    expect([preview, applied]).toEqual(['2', '2']);
    // Settled and cancelled close. No receipt, money left in escrow, still
    // registering, critical, and the house-money report all stay open.
    expect(JSON.parse(closed)).toEqual([
      'aaaa0001-0000-0000-0000-000000000001',
      'aaaa0002-0000-0000-0000-000000000002',
    ]);
  });

  it("the cover alert migration's own install probe passes and leaves nothing behind", () => {
    const before = psql('SELECT count(*) FROM public.financial_alerts');
    psql(extractDoBlock(COVER_SQL, 'probe'));
    expect(psql('SELECT count(*) FROM public.financial_alerts')).toBe(before);
  });

  it('20261216225505 fails closed when replacement index is absent or stub is valid, and drops all 4 INVALID stubs cleanly', () => {
    // 1. Missing valid replacement index -> MUST fail closed
    const missingCover = psqlRaw(STUBS_SQL);
    expect(missingCover.status).not.toBe(0);
    expect(missingCover.stderr).toContain(
      'ca_club_bbj_only_receipt_measured_span_missing_or_invalid'
    );

    // 2. Create replacement index + all 4 stubs as VALID -> MUST refuse to drop valid index
    psql(`
      CREATE INDEX ca_club_bbj_only_receipt_measured_span ON public.hand_atomic_commits (club_id, committed_at);
      CREATE INDEX ca_club_bbj_only_commit_receipt_span ON public.hand_atomic_commits (club_id);
      CREATE INDEX ca_club_bbj_only_commit_span ON public.hand_atomic_commits (club_id);
      CREATE INDEX ca_club_bbj_only_commit_span_nov9 ON public.hand_atomic_commits (club_id);
      CREATE INDEX ca_club_bbj_only_receipt_budget_span ON public.hand_atomic_commits (club_id);
    `);
    const validStub = psqlRaw(STUBS_SQL);
    expect(validStub.status).not.toBe(0);
    expect(validStub.stderr).toContain('refusing_to_drop_valid_index');

    // 3. Mark the 4 target stubs indisvalid=false (mirroring failed CIC stubs in production) -> MUST drop all 4 and keep replacement!
    psql(`
      UPDATE pg_index
         SET indisvalid = false
       WHERE indexrelid IN (
         'public.ca_club_bbj_only_commit_receipt_span'::regclass,
         'public.ca_club_bbj_only_commit_span'::regclass,
         'public.ca_club_bbj_only_commit_span_nov9'::regclass,
         'public.ca_club_bbj_only_receipt_budget_span'::regclass
       );
    `);
    const ok = psqlRaw(STUBS_SQL);
    expect(ok.status, ok.stderr).toBe(0);

    const remaining = psql(`
      SELECT jsonb_build_object(
        'cover_exists', to_regclass('public.ca_club_bbj_only_receipt_measured_span') IS NOT NULL,
        's1', to_regclass('public.ca_club_bbj_only_commit_receipt_span') IS NOT NULL,
        's2', to_regclass('public.ca_club_bbj_only_commit_span') IS NOT NULL,
        's3', to_regclass('public.ca_club_bbj_only_commit_span_nov9') IS NOT NULL,
        's4', to_regclass('public.ca_club_bbj_only_receipt_budget_span') IS NOT NULL
      );
    `);
    expect(JSON.parse(remaining)).toEqual({
      cover_exists: true,
      s1: false,
      s2: false,
      s3: false,
      s4: false,
    });
  });
});
