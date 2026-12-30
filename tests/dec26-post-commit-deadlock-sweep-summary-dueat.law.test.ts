/**
 * LAW: DEC 26 POST-COMMIT LOCK ORDER, PROMO SWEEP BUDGET, MONEY SUMMARY
 * ATTRIBUTION, AND O21 LATE-WINDOW DUE-AT HARDENING (2026-12-27)
 *
 * Registry: docs/laws.d/dec26-post-commit-deadlock-sweep-summary-dueat.md
 *
 * Permanently prevents regression of four production root causes from
 * 2026-12-26:
 *   1. AB-BA deadlock between fn_ca_commit_hand_submission (tables ->
 *      hand_atomic_commits) and fn_ca_hand_post_commit_with_f06_receipt
 *      (hand_atomic_commits -> tables) — 25 deadlocks in 24h.
 *   2. 34.3s Prime Time CPU stall in sp_ca_promo_profit_hourly_sweep's
 *      unbudgeted FOR-loop cursor calling fn_ca_promo_fee_state_signature and
 *      3 fee-table EXISTS probes before entering the 6s budget loop.
 *   3. False-critical MergedMigrationNotInstalled pages during O21 deferral
 *      for migrations merged with <=15 minutes left before deferral opens
 *      (2026-12-26 04:15:33-04:17:52 Central before 04:30-07:10 deferral).
 *   4. Wrong financial_alerts attribution in MONEY INTEGRITY DAILY SUMMARY
 *      when multiple alerts share a source (ignoring financial_alert_id,
 *      table_id, and severity).
 */
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { migrationCorpus } from './helpers/migrationCorpus';
import {
  SCRATCH_POSTGRES_PORT,
  scratchPostgresListenOptions,
  scratchPostgresSocket,
  showServerLogWhenStartFails,
} from './helpers/scratchPostgres';

function newestDef(pattern: RegExp, delimiter: '$function$' | '$procedure$'): string {
  const last = migrationCorpus()
    .filter(({ sql }) => pattern.test(sql))
    .pop();
  expect(last, `no migration matches ${pattern}`).toBeDefined();
  const sql = last!.sql;
  const start = sql.search(pattern);
  const open = sql.indexOf(delimiter, start);
  const close = sql.indexOf(delimiter, open + delimiter.length);
  expect(open).toBeGreaterThan(start);
  expect(close).toBeGreaterThan(open);
  return sql.slice(start, close + delimiter.length) + ';';
}

const F06_POST_COMMIT =
  /create\s+or\s+replace\s+function\s+public\.fn_ca_hand_post_commit_with_f06_receipt\s*\(/i;
const PROMO_SWEEP =
  /create\s+or\s+replace\s+procedure\s+public\.sp_ca_promo_profit_hourly_sweep\s*\(/i;
const DUE_AT =
  /create\s+or\s+replace\s+function\s+smarter_private\.ca_merged_migration_install_due_at\s*\(/i;
const INCIDENT_LINE =
  /create\s+or\s+replace\s+function\s+smarter_private\.ca_owner_money_incident_line\s*\(/i;
const THREE_HOURLY =
  /create\s+or\s+replace\s+function\s+smarter_private\.ca_three_hourly_deferral_clears_at\s*\(/i;
const FREEZE =
  /create\s+or\s+replace\s+function\s+smarter_private\.ca_release_schema_freeze_holds\s*\(/i;

describe('Dec 26 root-cause hardening laws (static corpus invariants)', () => {
  it('fn_ca_hand_post_commit_with_f06_receipt acquires fn_ca_f06_share_table_lane before post-commit obligations', () => {
    const body = newestDef(F06_POST_COMMIT, '$function$');
    const prelockPos = body.indexOf('fn_ca_f06_share_table_lane(');
    const obligationsPos = body.indexOf('fn_ca_process_hand_post_commit_obligations(');
    const finishPos = body.indexOf('fn_f06_finish_hand(');
    expect(prelockPos).toBeGreaterThan(-1);
    expect(obligationsPos).toBeGreaterThan(prelockPos);
    expect(finishPos).toBeGreaterThan(obligationsPos);
    // Stale lease errors during pre-lock must be caught so obligations still commit.
    expect(body.slice(prelockPos, obligationsPos)).toMatch(/EXCEPTION\s+WHEN\s+OTHERS/i);
  });

  it('sp_ca_promo_profit_hourly_sweep never calls fn_ca_promo_fee_state_signature or fee-table probes in its FOR-loop cursor', () => {
    const body = newestDef(PROMO_SWEEP, '$procedure$');
    const forStart = body.search(/FOR\s+r\s+IN\b/i);
    const loopPos = body.indexOf('\n  LOOP', forStart);
    expect(forStart).toBeGreaterThan(-1);
    expect(loopPos).toBeGreaterThan(forStart);
    const cursorSql = body.slice(forStart, loopPos);
    const loopBody = body.slice(loopPos);
    expect(cursorSql).not.toContain('fn_ca_promo_fee_state_signature');
    expect(cursorSql).not.toContain('rake_attributions');
    expect(cursorSql).not.toContain('accounting_tournament_fee_sources');
    expect(cursorSql).not.toContain('ca_promo_event_fee_consumption_receipts');
    // Budget check must precede signature and activity checks inside the loop.
    const exitPos = loopBody.indexOf('EXIT WHEN clock_timestamp() - t_start');
    const sigPos = loopBody.indexOf('fn_ca_promo_fee_state_signature(');
    expect(exitPos).toBeGreaterThan(-1);
    expect(sigPos).toBeGreaterThan(exitPos);
  });

  it('ca_merged_migration_install_due_at defers late-window merges within 15 minutes of an O21 deferral', () => {
    const body = newestDef(DUE_AT, '$function$');
    expect(body).toContain("ca_three_hourly_deferral_clears_at(p_clock + interval '15 minutes')");
  });

  it('ca_owner_money_incident_line matches financial_alerts by exact financial_alert_id first, then table_id and severity', () => {
    const body = newestDef(INCIDENT_LINE, '$function$');
    const idLookup = body.indexOf("i.latest_evidence->>'financial_alert_id'");
    const exactWhere = body.indexOf('WHERE f.id = v_alert_id');
    const fallbackWhere = body.indexOf('WHERE f.source = v_name');
    expect(idLookup).toBeGreaterThan(-1);
    expect(exactWhere).toBeGreaterThan(idLookup);
    expect(fallbackWhere).toBeGreaterThan(exactWhere);
    expect(body.slice(fallbackWhere)).toContain("f.context->>'table_id'");
    expect(body.slice(fallbackWhere)).toContain('f.severity IS NOT DISTINCT FROM i.severity');
  });
});

describe('Dec 26 root-cause hardening proofs (isolated PostgreSQL)', () => {
  it('proves canonical F06 lock order, stale-lease durability, exact money-summary alert matching, and O21 due-at boundaries', () => {
    const bin = [
      '/opt/homebrew/opt/postgresql@17/bin',
      '/opt/homebrew/bin',
      '/usr/lib/postgresql/17/bin',
      '/usr/lib/postgresql/18/bin',
      '/usr/lib/postgresql/16/bin',
      '/usr/bin',
    ].find((dir) => ['initdb', 'pg_ctl', 'psql'].every((name) => existsSync(`${dir}/${name}`)));
    if (!bin) throw new Error('PostgreSQL binaries are required for Dec 26 hardening proof');

    const root = resolve(__dirname, '..');
    const asRoot = typeof process.getuid === 'function' && process.getuid() === 0;
    const cache = asRoot ? tmpdir() : resolve(root, 'node_modules/.cache');
    mkdirSync(cache, { recursive: true });
    const scratch = mkdtempSync(resolve(cache, 'dec26-hardening-'));
    if (asRoot) chmodSync(scratch, 0o777);
    const socket = scratchPostgresSocket();
    const data = resolve(scratch, 'data');
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      LC_ALL: 'C',
      PGHOST: socket,
      PGPORT: SCRATCH_POSTGRES_PORT,
      PGDATABASE: 'postgres',
      PGUSER: asRoot ? 'nobody' : process.env.USER || 'runner',
      PGSSLMODE: 'disable',
    };
    delete env.PGSERVICE;
    delete env.PGSERVICEFILE;

    const run = (cmd: string, args: string[], input?: string) => {
      const drop = asRoot && cmd !== 'psql';
      return execFileSync(
        drop ? 'su' : `${bin}/${cmd}`,
        drop
          ? [
              '-s',
              '/bin/sh',
              'nobody',
              '-c',
              `"${bin}/${cmd}" ${args.map((a) => `'${a.replace(/'/g, "'\\''")}'`).join(' ')}`,
            ]
          : args,
        { env, input, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }
      );
    };
    const sql = (q: string) => run('psql', ['-q', '-X', '-v', 'ON_ERROR_STOP=1', '-tA'], q).trim();

    const f06Def = newestDef(F06_POST_COMMIT, '$function$');
    const dueAtDef = newestDef(DUE_AT, '$function$');
    const threeHourlyDef = newestDef(THREE_HOURLY, '$function$');
    const freezeDef = newestDef(FREEZE, '$function$');
    const incidentLineDef = newestDef(INCIDENT_LINE, '$function$');

    try {
      run('initdb', ['-D', data, '--auth=trust', '--encoding=UTF8', '--locale=C']);
      try {
        run('pg_ctl', [
          '-D',
          data,
          '-l',
          resolve(scratch, 'pg.log'),
          '-o',
          scratchPostgresListenOptions(socket),
          'start',
        ]);
      } catch (e) {
        showServerLogWhenStartFails(resolve(scratch, 'pg.log'), e);
      }

      sql(`
        CREATE SCHEMA IF NOT EXISTS smarter_private;
        CREATE SCHEMA IF NOT EXISTS extensions;
        CREATE TABLE public.call_log (seq serial primary key, step text);
        CREATE TABLE smarter_private.f06_hand_permits (permit_id uuid primary key, table_id uuid);
        CREATE TABLE public.hand_atomic_commits (hand_id uuid primary key, table_id uuid);
        CREATE OR REPLACE FUNCTION public.fn_ca_f06_share_table_lane(p_t uuid, p_g uuid, p_tid uuid)
        RETURNS void LANGUAGE plpgsql AS $$
        BEGIN
          INSERT INTO public.call_log(step) VALUES ('share_table_lane:' || p_tid::text);
          IF p_g = '00000000-0000-4000-8000-000000000099'::uuid THEN
            RAISE EXCEPTION 'F06_LEASE_LOST' USING ERRCODE = '55000';
          END IF;
        END $$;
        CREATE OR REPLACE FUNCTION public.fn_ca_process_hand_post_commit_obligations(p_hand_id uuid)
        RETURNS jsonb LANGUAGE plpgsql AS $$
        BEGIN
          INSERT INTO public.call_log(step) VALUES ('post_commit_obligations:' || p_hand_id::text);
          RETURN jsonb_build_object('ok', true, 'hand_id', p_hand_id);
        END $$;
        CREATE OR REPLACE FUNCTION public.fn_f06_finish_hand(p_t uuid, p_g uuid, p_p uuid, p_o text, p_h uuid)
        RETURNS jsonb LANGUAGE plpgsql AS $$
        BEGIN
          INSERT INTO public.call_log(step) VALUES ('f06_finish_hand:' || p_p::text);
          RETURN jsonb_build_object('permit_id', p_p, 'state', p_o);
        END $$;

        CREATE TABLE public.clubs (id uuid primary key, name text);
        CREATE TABLE public.profiles (id uuid primary key, display_name text, username text);
        CREATE TABLE public.tournaments (id uuid primary key, name text, club_id uuid);
        CREATE TABLE public.tables (id uuid primary key, name text, club_id uuid, tournament_id uuid);
        CREATE TABLE public.financial_alerts (id uuid primary key, source text, severity text, message text, context jsonb, created_at timestamptz);
        CREATE TABLE smarter_private.reliability_incidents (id uuid primary key, title text, alertname text, severity text, status text, opened_at timestamptz, latest_evidence jsonb,
          fingerprint text, scope jsonb, last_firing_received_at timestamptz, last_resolved_at timestamptz);
        CREATE TABLE smarter_private.reliability_alert_members (member_key text, fingerprint text, status text, last_firing_at timestamptz);
        CREATE TABLE smarter_private.reliability_incident_claims (incident_id uuid, expires_at timestamptz);
        CREATE FUNCTION smarter_private.reliability_one_line(p_text text, p_max integer) RETURNS text LANGUAGE sql IMMUTABLE AS $$
          SELECT left(btrim(regexp_replace(coalesce(p_text, ''), '[[:cntrl:]]+', ' ', 'g')), p_max) $$;

        ${freezeDef}
        ${threeHourlyDef}
        ${dueAtDef}
        ${f06Def}
        ${incidentLineDef}
      `);

      // 1. Canonical lock order proof for fn_ca_hand_post_commit_with_f06_receipt
      const orderOk = sql(`
        INSERT INTO smarter_private.f06_hand_permits VALUES
          ('10000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000001');
        SELECT public.fn_ca_hand_post_commit_with_f06_receipt(
          '30000000-0000-4000-8000-000000000001',
          '40000000-0000-4000-8000-000000000001',
          '50000000-0000-4000-8000-000000000001',
          '10000000-0000-4000-8000-000000000001'
        )->>'ok';
        SELECT string_agg(split_part(step, ':', 1), ',' ORDER BY seq) FROM public.call_log;
      `);
      expect(orderOk.split('\n')).toEqual([
        'true',
        'share_table_lane,post_commit_obligations,f06_finish_hand',
      ]);

      // 1b. Stale lease still commits post-commit obligations and returns f06_error
      const staleRes = sql(`
        TRUNCATE public.call_log;
        SELECT public.fn_ca_hand_post_commit_with_f06_receipt(
          '30000000-0000-4000-8000-000000000002',
          '40000000-0000-4000-8000-000000000001',
          '00000000-0000-4000-8000-000000000099',
          '10000000-0000-4000-8000-000000000001'
        )::text;
        SELECT string_agg(split_part(step, ':', 1), ',' ORDER BY seq) FROM public.call_log;
      `);
      const [staleJson, staleSteps] = staleRes.split('\n');
      expect(JSON.parse(staleJson)).toMatchObject({
        ok: true,
        f06_error: { code: '55000', message: 'F06_LEASE_LOST' },
      });
      expect(staleSteps).toBe('post_commit_obligations');

      // 2. O21 late-window due-at boundary proof
      const dueChecks = sql(`
        SELECT json_build_array(
          smarter_private.ca_merged_migration_install_due_at('2026-12-26 10:17:52+00') = '2026-12-26 14:10:00+00',
          smarter_private.ca_merged_migration_install_due_at('2026-12-26 10:15:33+00') = '2026-12-26 14:10:00+00',
          smarter_private.ca_merged_migration_install_due_at('2026-12-26 13:10:00+00') = '2026-12-26 14:10:00+00',
          smarter_private.ca_merged_migration_install_due_at('2026-12-26 13:20:00+00') = '2026-12-26 17:10:00+00',
          smarter_private.ca_merged_migration_install_due_at('2026-11-22 21:35:11+00') = '2026-11-22 23:10:00+00',
          smarter_private.ca_merged_migration_install_due_at('2026-11-19 05:30:00+00') = '2026-11-19 11:15:00+00'
        )::text;
      `);
      expect(JSON.parse(dueChecks)).toEqual([true, true, true, true, true, true]);

      // 3. Exact Dec 26 MONEY INTEGRITY DAILY SUMMARY replay
      const summaryLines = sql(`
        INSERT INTO public.clubs VALUES ('fade0000-0000-0000-0000-000000000001', 'Midway Union');
        INSERT INTO public.tournaments VALUES ('b987acbe-45e2-499b-9e0b-805f3bfae1de', 'Prime Time Free Buy (NLH)', 'fade0000-0000-0000-0000-000000000001');
        INSERT INTO public.tables VALUES
          ('10000000-0000-4000-8000-000000000015', 'Prime Time Free Buy (NLH) - Table 15', 'fade0000-0000-0000-0000-000000000001', 'b987acbe-45e2-499b-9e0b-805f3bfae1de'),
          ('2bcc0701-ae1d-4e02-a1b6-5013b058e5ba', 'PLO4 0.50/1.00 Lightning Games', 'fade0000-0000-0000-0000-000000000001', NULL),
          ('1149c912-f2c9-453b-a8e6-4183c0b84bf7', 'NLH 0.50/1.00 Lightning Games', 'fade0000-0000-0000-0000-000000000001', NULL);
        INSERT INTO public.financial_alerts VALUES
          ('2024cc05-b90d-4cf1-a9d7-c5044698a7e8', 'fn_ca_post_commit_lag_watch', 'warning', 'Post-commit work is slowing hands down: p95 above 2 s.', '{"table_id":"10000000-0000-4000-8000-000000000015"}', '2026-12-27 02:44:01+00'),
          ('88b46f1f-47a4-43e7-bcbf-a052502dd91f', 'fn_ca_post_commit_lag_watch', 'critical', 'Hands are waiting on their post-commit work: p95 above 15 s.', '{"table_id":"2bcc0701-ae1d-4e02-a1b6-5013b058e5ba"}', '2026-12-27 02:45:00+00'),
          ('f0af86ad-d260-43a0-b503-a12b0d3b5ad0', 'fn_ca_post_commit_lag_watch', 'critical', 'Hands are waiting on their post-commit work: p95 above 15 s.', '{"table_id":"1149c912-f2c9-453b-a8e6-4183c0b84bf7"}', '2026-12-27 02:45:00+00');
        INSERT INTO smarter_private.reliability_incidents VALUES
          ('28881420-2111-4f42-a797-2ed36eeae25f', 'fn_ca_post_commit_lag_watch (money integrity)', 'drift_incident:financial_alerts:fn_ca_post_commit_lag_watch', 'critical', 'escalated', '2026-12-27 02:44:01+00', '{"financial_alert_id":"88b46f1f-47a4-43e7-bcbf-a052502dd91f","labels":{"table_id":"2bcc0701-ae1d-4e02-a1b6-5013b058e5ba"}}'),
          ('b73a0e9e-103e-4496-ba43-7ab9f341663d', 'fn_ca_post_commit_lag_watch (money integrity)', 'financial_alerts:fn_ca_post_commit_lag_watch', 'critical', 'escalated', '2026-12-27 02:45:02+00', '{"financial_alert_id":"f0af86ad-d260-43a0-b503-a12b0d3b5ad0","labels":{"table_id":"1149c912-f2c9-453b-a8e6-4183c0b84bf7"}}');
        SELECT json_build_array(
          smarter_private.ca_owner_money_incident_line('28881420-2111-4f42-a797-2ed36eeae25f'),
          smarter_private.ca_owner_money_incident_line('b73a0e9e-103e-4496-ba43-7ab9f341663d')
        )::text;
      `);
      const [linePlo4, lineNlh] = JSON.parse(summaryLines);
      expect(linePlo4).toContain('Hands are waiting on their post-commit work');
      expect(linePlo4).toContain('PLO4 0.50/1.00 Lightning Games');
      expect(linePlo4).not.toContain('Prime Time Free Buy');
      expect(lineNlh).toContain('Hands are waiting on their post-commit work');
      expect(lineNlh).toContain('NLH 0.50/1.00 Lightning Games');
      expect(lineNlh).not.toContain('PLO4');
    } finally {
      try {
        run('pg_ctl', ['-D', data, '-m', 'immediate', 'stop']);
      } catch {
        // ignore if never started
      }
      rmSync(scratch, { recursive: true, force: true });
    }
  }, 60_000);
});
