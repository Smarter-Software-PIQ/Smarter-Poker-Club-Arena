/**
 * LAW: A MONEY DRAIN TRIPS THE WIRE WHILE IT IS HAPPENING, AND THE LEDGER'S
 * DAILY FINGERPRINT LIVES WHERE THE DATABASE CANNOT REACH IT (2026-12-11).
 *
 * Security programme, money tripwire lane. Dan approved it end to end ("FULLY
 * BUILD, FIX AND ENHANCE ... FULLY WIRED IN AND TESTED BEFORE CLAIMING
 * SUCCESS"). Pins, without a database:
 *   1. the tripwire migration (20261211213707): four signals read from
 *      chip_ledger with thresholds in a settings table, one alert per episode
 *      as a fleet-addressed warning that never pages the owner, and the
 *      emergency freeze tripped ONLY by the platform_outflow freeze tier, once
 *      per cooldown, switchable by one row, never cleared by the tripwire;
 *   2. it refuses to install without the emergency freeze (20261211141935);
 *   3. Humans and Horses are the same (CLAUDE.md 10.5): no is_horse;
 *   4. the ledger fingerprint: hashed in the runner from plain SELECTs, chained,
 *      appended to the ledger-fingerprints branch by a workflow that rides the
 *      existing hourly audit (no new timer) and never force-pushes.
 * The behaviour is proven against PostgreSQL by
 * tests/sql/money-tripwire-2026-12-11/run.sh and
 * tests/sql/ledger-fingerprint-2026-12-11/run.sh.
 */
import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const ROOT = resolve(__dirname, '..');
const read = (p: string) => readFileSync(resolve(ROOT, p), 'utf8');
const MIG = 'supabase/migrations/20261211213707_a_money_drain_trips_the_wire_while_it_happens.sql';
const sql = read(MIG);
const body = sql.slice(
  sql.indexOf('CREATE OR REPLACE FUNCTION public.fn_ca_money_tripwire('),
  sql.indexOf('$function$;', sql.indexOf('CREATE OR REPLACE FUNCTION public.fn_ca_money_tripwire('))
);
const code = (s: string) => s.replace(/--[^\n]*/g, '');

describe('a money drain trips the wire while it happens', () => {
  it('is one transaction with bounded timeouts, a probe and a live proof', () => {
    expect(sql).toMatch(/^BEGIN;$/m);
    expect(sql.trimEnd().endsWith('COMMIT;')).toBe(true);
    expect(sql).toMatch(/SET LOCAL statement_timeout = '10s';/);
    expect(sql).toMatch(/SET LOCAL lock_timeout = '2s';/);
    expect(sql).toMatch(/^-- @probe-for: public\.fn_ca_money_tripwire$/m);
    expect(sql).toMatch(/^-- @live-proof: .+fn_ca_money_tripwire.+/m);
    expect(sql).toMatch(/^-- periodic-work: .{40,}/m);
  });

  it('refuses to install while the emergency freeze is missing, naming it', () => {
    const guard = sql.indexOf('MONEY_TRIPWIRE_NEEDS_EMERGENCY_FREEZE');
    expect(guard).toBeGreaterThan(0);
    expect(guard).toBeLessThan(
      sql.indexOf('CREATE TABLE smarter_private.ca_money_tripwire_settings')
    );
    expect(sql).toContain(
      "to_regprocedure('public.fn_ca_emergency_money_freeze_open(text)') IS NULL"
    );
    expect(sql).toContain('20261211141935');
  });

  it('reads all four signals from chip_ledger through created_at windows', () => {
    for (const signal of ['account_credit', 'fan_in', 'platform_outflow', 'replay']) {
      expect(body).toContain(`'signal', '${signal}'`);
    }
    const windows = code(body).match(/l\.created_at >= v_at - make_interval\(/g) ?? [];
    expect(windows.length).toBeGreaterThanOrEqual(5);
    expect(code(body)).not.toMatch(/FROM public\.chip_ledger(?![^;]*created_at >= v_at)/);
  });

  it('keeps every threshold in one settings row with its evidence, the freeze installed ON', () => {
    const rows = sql.match(/^ \('[a-z0-9_]+', [0-9.]+, '/gm) ?? [];
    expect(rows.length).toBe(27);
    expect(sql).toMatch(/\('auto_freeze_enabled', 1, /);
    expect(sql).toMatch(/\('auto_freeze_cooldown_hours', 24, /);
    expect(sql).toMatch(/\('outflow_freeze_floor', 2000000, /);
    expect(sql).toMatch(/\('account_player_wallet_floor', 20000, /);
    expect(sql).toMatch(/\('fan_in_min_senders', 8, /);
    expect(sql).toMatch(/\('replay_min_repeats', 5, /);
    expect(body).toContain('FROM smarter_private.ca_money_tripwire_settings');
  });

  it('opens the freeze only for the platform_outflow freeze tier, once per cooldown, and never clears it', () => {
    const c = code(body);
    const calls = c.match(/fn_ca_emergency_money_freeze_open\(/g) ?? [];
    expect(calls.length).toBe(1);
    const at = c.indexOf('fn_ca_emergency_money_freeze_open(');
    const gate = c.lastIndexOf(
      "IF h ->> 'signal' = 'platform_outflow' AND h ->> 'tier' = 'freeze'",
      at
    );
    expect(gate).toBeGreaterThan(0);
    const between = c.slice(gate, at);
    expect(between).toContain("(s ->> 'auto_freeze_enabled')::numeric, 0) <> 1");
    expect(between).toContain(
      "make_interval(hours => (s ->> 'auto_freeze_cooldown_hours')::integer)"
    );
    expect(between).toContain('ca_money_tripwire_freeze_trips t WHERE t.incident_id = v_inc.id');
    expect(c).not.toMatch(/fn_ca_emergency_money_freeze_clear/);
    expect(sql).toMatch(/incident_id uuid NOT NULL UNIQUE/);
  });

  it('raises one Production Alerts warning per episode, addressed to the fleet, never an owner page', () => {
    const c = code(body);
    expect(c.match(/fn_record_operational_alert\(/g)?.length).toBe(1);
    expect(c).toContain("v_alert, 'firing', 'warning', jsonb_build_object(");
    expect(c).toMatch(/'target_task_id', '01a09b86-5ba8-7290-8657-1041f13dd3ca'\)\);/);
    expect(c).not.toMatch(/'critical'/);
    expect(sql).toContain(
      "public.fn_ca_owner_page_kind('money-tripwire', 'MoneyTripwirePlatformOutflow', 'warning') IS NOT NULL"
    );
    expect(sql).toContain(
      "SELECT 100, 'money-tripwire', 'MoneyTripwire%', '%', 'money_integrity', 'warning', false, true,"
    );
    expect(sql).toContain(
      "SELECT 100, 'ledger-fingerprint', 'LedgerFingerprintMismatch', '%', 'money_integrity', 'warning', false, true,"
    );
    expect(sql).toMatch(
      /CREATE UNIQUE INDEX ca_money_tripwire_incidents_one_open\s+ON smarter_private\.ca_money_tripwire_incidents \(episode_key\) WHERE resolved_at IS NULL;/
    );
  });

  it('treats Horses and humans exactly alike', () => {
    expect(code(sql).toLowerCase()).not.toContain('is_horse');
    expect(read('scripts/ci/ledger-fingerprint.mjs').toLowerCase()).not.toContain('is_horse');
  });

  it('runs every five minutes off the hour, under a 10 s statement timeout, for service callers only', () => {
    expect(sql).toContain("SELECT cron.schedule('ca-money-tripwire-5m', '1-59/5 * * * *',");
    expect(sql).toContain(
      "$cron$SET statement_timeout = '10s'; SELECT (public.fn_ca_money_tripwire())::text;$cron$"
    );
    expect(sql).toContain(
      'REVOKE ALL ON FUNCTION public.fn_ca_money_tripwire(timestamptz, boolean) FROM PUBLIC, anon, authenticated;'
    );
    expect(body).toContain("SET lock_timeout TO '1s'");
    expect(body).toContain("pg_try_advisory_xact_lock(hashtext('ca-money-tripwire'))");
  });

  it('has its native proof and its documentation', () => {
    for (const p of [
      'tests/sql/money-tripwire-2026-12-11/run.sh',
      'tests/sql/money-tripwire-2026-12-11/cases.sql',
      'tests/sql/money-tripwire-2026-12-11/seed.sql',
      'tests/sql/money-tripwire-2026-12-11/fixture.sql',
      'tests/sql/ledger-fingerprint-2026-12-11/run.sh',
      'docs/security/MONEY-TRIPWIRE.md',
      'docs/security/LEDGER-FINGERPRINT.md',
    ]) {
      expect(existsSync(resolve(ROOT, p)), p).toBe(true);
    }
    expect(read('tests/sql/money-tripwire-2026-12-11/run.sh')).toContain(
      'MONEY_TRIPWIRE_NEEDS_EMERGENCY_FREEZE'
    );
  });
});

describe("the ledger's daily fingerprint is kept off-site", () => {
  const script = read('scripts/ci/ledger-fingerprint.mjs');
  const wf = read('.github/workflows/ledger-fingerprint.yml');

  it('hashes in the runner from plain SELECTs in a read-only session, never trusting a database function', () => {
    expect(script).toContain("createHash('sha256')");
    expect(script).toContain('SET default_transaction_read_only = on');
    expect(script).not.toMatch(/SELECT[^`]*fn_ca_ledger_day_manifest/);
    expect(script).toContain(
      "extract(epoch from created_at)::text || '|' || COALESCE(row_hash,'')"
    );
    expect(script).toContain("AT TIME ZONE '${TZ}'");
    expect(script).toContain("export const TZ = 'America/Chicago';");
  });

  it('chains each day to the one before', () => {
    expect(script).toContain('return sha256(`v1|${prev}|${day}|${rows}|${net}|${daySha}`);');
    expect(script).toContain("export const GENESIS_PREV = '0'.repeat(64);");
  });

  it('rides the existing hourly audit, adds no timer and never force-pushes', () => {
    expect(wf).toMatch(/workflow_run:\s+workflows: \['Schema Integrity Audit'\]/);
    expect(wf).not.toMatch(/^\s+schedule:/m);
    expect(wf).toContain('git push origin "HEAD:refs/heads/$BRANCH"');
    expect(wf).not.toMatch(/push[^\n]*(--force|-f\b|\+HEAD)/);
    expect(wf).toContain('BRANCH=ledger-fingerprints');
    expect(wf).toContain('node --test scripts/ci/ledger-fingerprint.test.mjs');
    expect(wf).toContain('--record-alert');
  });
});
