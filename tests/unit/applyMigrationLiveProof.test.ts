import { describe, expect, it, vi } from 'vitest';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
// @ts-expect-error plain ESM helper shared with scripts/ci/apply-recorded-migration.mjs
import {
  parseLiveProofs,
  inlineDeclaredAlertFixes,
  buildLiveProofQuery,
  runPostCommitLiveProofs,
} from '../../scripts/ci/migration-live-proof-runner.mjs';
// @ts-expect-error plain ESM module
import { inlineDeclaredProofs } from '../../scripts/ci/check-migrations-are-live.mjs';

const ROOT = resolve(__dirname, '../..');
const APPLIER = resolve(ROOT, 'scripts/ci/apply-recorded-migration.mjs');

function runApplierWithMockPg({
  migrationName,
  sql,
  extraArgs = [],
  alreadyApplied = false,
  proofAnswers = {},
  proofErrors = {},
}: {
  migrationName: string;
  sql: string;
  extraArgs?: string[];
  alreadyApplied?: boolean;
  proofAnswers?: Record<string, string | null>;
  proofErrors?: Record<string, { code?: string; message: string }>;
}) {
  const tmpParent = process.env.TMPDIR || process.env.RUNNER_TEMP || resolve(ROOT, '.tmp');
  mkdirSync(tmpParent, { recursive: true });
  const dir = mkdtempSync(resolve(tmpParent, 'apply-live-proof-'));
  try {
    mkdirSync(resolve(dir, 'supabase/migrations'), { recursive: true });
    writeFileSync(resolve(dir, 'supabase/migrations', migrationName), sql, 'utf8');

    const slug = migrationName.slice(15, -4);
    const version = migrationName.slice(0, 14);
    const queryLogPath = resolve(dir, 'queries.json');

    const mockPgSource = `
import { writeFileSync } from 'node:fs';
const SQL_TEXT = ${JSON.stringify(sql)};
const VERSION = ${JSON.stringify(version)};
const SLUG = ${JSON.stringify(slug)};
const ALREADY = ${JSON.stringify(alreadyApplied)};
const PROOF_ANSWERS = ${JSON.stringify(proofAnswers)};
const PROOF_ERRORS = ${JSON.stringify(proofErrors)};
const LOG_PATH = ${JSON.stringify(queryLogPath)};
const queries = [];

class MockClient {
  on() {}
  async connect() {}
  async end() {
    writeFileSync(LOG_PATH, JSON.stringify(queries), 'utf8');
  }
  async query(text, params) {
    const q = String(text);
    queries.push(q);
    if (q.includes("current_setting('application_name')")) {
      return { rows: [{ name: 'apply-recorded-migration' }] };
    }
    if (q.includes('FROM supabase_migrations.schema_migrations') && q.includes('WHERE version = $1 OR name = $2')) {
      return { rows: ALREADY ? [{ version: VERSION, name: SLUG }] : [] };
    }
    if (q.includes('fn_ca_break_window_refuses_migrations')) {
      return { rows: [{ refusal: null }] };
    }
    if (q.includes('server_version_num')) {
      return { rows: [{ has_transaction_timeout: true }] };
    }
    if (q.includes('SELECT version,name,statements FROM supabase_migrations.schema_migrations WHERE version=$1')) {
      return { rows: [{ version: VERSION, name: SLUG, statements: [SQL_TEXT] }] };
    }
    if (q.startsWith('SELECT coalesce((SELECT (')) {
      for (const [needle, errSpec] of Object.entries(PROOF_ERRORS)) {
        if (q.includes(needle)) {
          const e = new Error(errSpec.message);
          if (errSpec.code) e.code = errSpec.code;
          throw e;
        }
      }
      for (const [needle, ans] of Object.entries(PROOF_ANSWERS)) {
        if (q.includes(needle)) {
          return { rows: [{ answer: ans }] };
        }
      }
      return { rows: [{ answer: 'true' }] };
    }
    return { rows: [] };
  }
}

export default { Client: MockClient };
`;
    const mockPgPath = resolve(dir, 'mock-pg.mjs');
    writeFileSync(mockPgPath, mockPgSource, 'utf8');
    const mockPgUrl = pathToFileURL(mockPgPath).href;

    const loaderSource = `
export async function resolve(specifier, context, nextResolve) {
  if (specifier === 'pg') {
    return { shortCircuit: true, url: ${JSON.stringify(mockPgUrl)} };
  }
  return nextResolve(specifier, context);
}
`;
    const loaderPath = resolve(dir, 'pg-loader.mjs');
    writeFileSync(loaderPath, loaderSource, 'utf8');

    const registerSource = `
import { register } from 'node:module';
register(${JSON.stringify(pathToFileURL(loaderPath).href)});
const OriginalDate = Date;
globalThis.Date = class extends OriginalDate {
  constructor(...args) {
    if (args.length) super(...args);
    else super('2026-12-12T15:20:00Z');
  }
};
`;
    const registerPath = resolve(dir, 'register.mjs');
    writeFileSync(registerPath, registerSource, 'utf8');

    const env = {
      ...process.env,
      DATABASE_URL: 'postgresql://tester:secret@127.0.0.1:5432/postgres',
      RELEASE_FREEZE_ENFORCED: 'false',
    };
    const proc = spawnSync(
      process.execPath,
      [
        '--import',
        pathToFileURL(registerPath).href,
        APPLIER,
        '--migration',
        migrationName,
        ...extraArgs,
      ],
      {
        cwd: dir,
        env,
        encoding: 'utf8',
        timeout: 15_000,
      }
    );

    let recordedQueries: string[] = [];
    try {
      recordedQueries = JSON.parse(readFileSync(queryLogPath, 'utf8')) as string[];
    } catch {
      recordedQueries = [];
    }

    return { proc, recordedQueries };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe('post-commit @live-proof: verification', () => {
  it('parses multiple -- @live-proof: lines identically to check-migrations-are-live.mjs while ignoring prose mentions', () => {
    const sql = [
      '-- Header comment explaining "-- @live-proof: prose must be ignored"',
      '  -- @live-proof: indented_is_ignored',
      "-- @live-proof: to_regprocedure('public.fn_alpha()') IS NOT NULL",
      'BEGIN;',
      'SELECT 1;',
      '-- @live-proof: (SELECT count(*) >= 0 FROM pg_class)',
      'COMMIT;',
    ].join('\n');

    const parsed = parseLiveProofs(sql);
    expect(parsed).toEqual([
      "to_regprocedure('public.fn_alpha()') IS NOT NULL",
      '(SELECT count(*) >= 0 FROM pg_class)',
    ]);
    expect(parsed).toEqual(inlineDeclaredProofs(sql));
  });

  it('executes each passing @live-proof: inside BEGIN READ ONLY ... ROLLBACK and logs [live-proof] PASS', async () => {
    const executed: string[] = [];
    const logs: string[] = [];
    const errors: string[] = [];
    const client = {
      query: vi.fn(async (q: string) => {
        executed.push(q);
        if (q.startsWith('SELECT coalesce(')) {
          return { rows: [{ answer: 'true' }] };
        }
        return { rows: [] };
      }),
    };

    const sql = [
      '-- @live-proof: (SELECT 1 = 1)',
      '-- @live-proof: EXISTS (SELECT 1)',
      'BEGIN;',
      'SELECT 1;',
      'COMMIT;',
    ].join('\n');

    const result = await runPostCommitLiveProofs(client, sql, {
      log: (m: string) => logs.push(m),
      errorLog: (m: string) => errors.push(m),
    });

    expect(result).toEqual({ ok: true, count: 2, passed: 2, failures: [] });
    expect(errors).toEqual([]);
    expect(logs).toEqual([
      '[live-proof] PASS (1/2): (SELECT 1 = 1)',
      '[live-proof] PASS (2/2): EXISTS (SELECT 1)',
    ]);
    expect(executed).toEqual([
      'BEGIN READ ONLY',
      buildLiveProofQuery('(SELECT 1 = 1)'),
      'ROLLBACK',
      'BEGIN READ ONLY',
      buildLiveProofQuery('EXISTS (SELECT 1)'),
      'ROLLBACK',
    ]);
  });

  it('fails loudly when a proof returns false, null, throws a SQL error, or is unrunnable, and always rolls back read-only tx', async () => {
    const executed: string[] = [];
    const errors: string[] = [];
    const client = {
      query: vi.fn(async (q: string) => {
        executed.push(q);
        if (q.includes('is_false')) return { rows: [{ answer: 'false' }] };
        if (q.includes('is_null')) return { rows: [{ answer: 'null' }] };
        if (q.includes('missing_fn')) {
          const e = Object.assign(new Error('function public.missing_fn() does not exist'), {
            code: '42883',
          });
          throw e;
        }
        return { rows: [] };
      }),
    };

    const sql = [
      '-- @live-proof: (SELECT false /* is_false */)',
      '-- @live-proof: (SELECT NULL::boolean /* is_null */)',
      '-- @live-proof: public.missing_fn()',
      '-- @live-proof: (SELECT count(*) FROM pg_class',
      'BEGIN;',
      'SELECT 1;',
      'COMMIT;',
    ].join('\n');

    const result = await runPostCommitLiveProofs(client, sql, {
      log: () => {},
      errorLog: (m: string) => errors.push(m),
    });

    expect(result.ok).toBe(false);
    expect(result.count).toBe(4);
    expect(result.passed).toBe(0);
    expect(result.failures).toHaveLength(4);
    expect(result.failures[0].reason).toBe('returned false');
    expect(result.failures[1].reason).toBe('returned null');
    expect(result.failures[2].reason).toContain('42883');
    expect(result.failures[3].reason).toContain('unrunnable expression');
    expect(errors).toHaveLength(4);
    // The 3 runnable proofs each opened BEGIN READ ONLY and rolled back cleanly; the 4th unrunnable one sent 0 queries.
    expect(executed.filter((q) => q === 'BEGIN READ ONLY')).toHaveLength(3);
    expect(executed.filter((q) => q === 'ROLLBACK')).toHaveLength(3);
  });

  it('succeeds untouched with zero database queries when a migration declares zero @live-proof: lines', async () => {
    const query = vi.fn();
    const result = await runPostCommitLiveProofs({ query }, 'BEGIN;\nSELECT 1;\nCOMMIT;\n');
    expect(result).toEqual({ ok: true, count: 0, passed: 0, failures: [] });
    expect(query).not.toHaveBeenCalled();
  });

  it('end-to-end: apply-recorded-migration.mjs runs passing @live-proof: read-only post-COMMIT and exits 0', () => {
    const sql = [
      '-- @live-proof: (SELECT 1 = 1)',
      '-- @live-proof: EXISTS (SELECT 1)',
      'BEGIN;',
      "SET LOCAL lock_timeout = '1s';",
      "SET LOCAL statement_timeout = '5s';",
      'SELECT 1;',
      'COMMIT;',
      '',
    ].join('\n');

    const { proc, recordedQueries } = runApplierWithMockPg({
      migrationName: '20261212150000_test_passing_live_proof.sql',
      sql,
    });

    expect(proc.error).toBeUndefined();
    expect(proc.status).toBe(0);
    expect(proc.stdout).toContain('[apply] APPLIED');
    expect(proc.stdout).toContain('[live-proof] PASS (1/2): (SELECT 1 = 1)');
    expect(proc.stdout).toContain('[live-proof] PASS (2/2): EXISTS (SELECT 1)');
    const beginRoIndices = recordedQueries
      .map((q, idx) => (q === 'BEGIN READ ONLY' ? idx : -1))
      .filter((idx) => idx >= 0);
    expect(beginRoIndices).toHaveLength(2);
    const historyReadIdx = recordedQueries.findIndex((q) =>
      q.includes('SELECT version,name,statements FROM supabase_migrations.schema_migrations')
    );
    expect(historyReadIdx).toBeGreaterThan(-1);
    expect(beginRoIndices[0]).toBeGreaterThan(historyReadIdx);
  });

  it('end-to-end: apply-recorded-migration.mjs exits 1 loudly when a post-COMMIT @live-proof: fails', () => {
    const sql = [
      '-- @live-proof: (SELECT false /* broken_proof */)',
      'BEGIN;',
      "SET LOCAL lock_timeout = '1s';",
      "SET LOCAL statement_timeout = '5s';",
      'SELECT 1;',
      'COMMIT;',
      '',
    ].join('\n');

    const { proc } = runApplierWithMockPg({
      migrationName: '20261212150001_test_failing_live_proof.sql',
      sql,
      proofAnswers: { broken_proof: 'false' },
    });

    expect(proc.error).toBeUndefined();
    expect(proc.status).toBe(1);
    expect(proc.stdout).toContain('[apply] APPLIED');
    expect(proc.stderr).toContain('[live-proof] FAIL (1/1): returned false');
    expect(proc.stderr).toContain('[apply] POST-COMMIT LIVE-PROOF FAILED (1/1 proof(s) failed)');
  });

  it('end-to-end: apply-recorded-migration.mjs preserves zero-proof, --dry-run, and ALREADY-APPLIED paths untouched', () => {
    const sqlWithProof = [
      '-- @live-proof: (SELECT false /* never_run */)',
      'BEGIN;',
      "SET LOCAL lock_timeout = '1s';",
      "SET LOCAL statement_timeout = '5s';",
      'SELECT 1;',
      'COMMIT;',
      '',
    ].join('\n');

    const dryRun = runApplierWithMockPg({
      migrationName: '20261212150002_test_dry_run_live_proof.sql',
      sql: sqlWithProof,
      extraArgs: ['--dry-run'],
      proofAnswers: { never_run: 'false' },
    });
    expect(dryRun.proc.status).toBe(0);
    expect(dryRun.proc.stdout).toContain('[apply] DRY RUN: nothing sent.');
    expect(dryRun.recordedQueries).not.toContain('BEGIN READ ONLY');

    const already = runApplierWithMockPg({
      migrationName: '20261212150003_test_already_applied_live_proof.sql',
      sql: sqlWithProof,
      alreadyApplied: true,
      proofAnswers: { never_run: 'false' },
    });
    expect(already.proc.status).toBe(0);
    expect(already.proc.stdout).toContain('[apply] ALREADY-APPLIED:');
    expect(already.recordedQueries).not.toContain('BEGIN READ ONLY');

    const zeroProof = runApplierWithMockPg({
      migrationName: '20261212150004_test_zero_live_proof.sql',
      sql: "BEGIN;\nSET LOCAL lock_timeout = '1s';\nSET LOCAL statement_timeout = '5s';\nSELECT 1;\nCOMMIT;\n",
    });
    expect(zeroProof.proc.status).toBe(0);
    expect(zeroProof.proc.stdout).toContain('[apply] APPLIED');
    expect(zeroProof.recordedQueries).not.toContain('BEGIN READ ONLY');
  });

  it('parses -- @fixes-alert: headers with optional pr= and ignores indented or prose mentions', () => {
    const sql = [
      '-- Prose explaining -- @fixes-alert: 999999 pr=#1',
      '  -- @fixes-alert: 888888 pr=#2',
      '-- @fixes-alert: 464032 pr=#15070',
      '-- @fixes-alert: #464033, 464034',
      '-- @fixes-alert: 464033 pr=#15071',
      'BEGIN;',
      'SELECT 1;',
      'COMMIT;',
    ].join('\n');

    expect(inlineDeclaredAlertFixes(sql)).toEqual([
      { eventId: '464032', fixingPr: '#15070' },
      { eventId: '464033', fixingPr: '#15071' },
      { eventId: '464034', fixingPr: null },
    ]);
  });

  it('calls fn_mark_operational_alert_verified_fixed ONLY after all declared @live-proof: assertions execute and pass, and treats missing alert rows non-fatally', async () => {
    const calls: Array<{ q: string; params?: unknown[] }> = [];
    const logs: string[] = [];

    // 1. Absent @live-proof: -> @fixes-alert: NEVER fires
    const clientNoProof = {
      query: vi.fn(async (q: string, params?: unknown[]) => {
        calls.push({ q, params });
        return { rows: [] };
      }),
    };
    const resNoProof = await runPostCommitLiveProofs(
      clientNoProof,
      '-- @fixes-alert: 464032 pr=#15070\nBEGIN;\nSELECT 1;\nCOMMIT;\n'
    );
    expect(resNoProof).toEqual({ ok: true, count: 0, passed: 0, failures: [] });
    expect(calls).toEqual([]);

    // 2. Failing @live-proof: -> @fixes-alert: NEVER fires
    const failCalls: string[] = [];
    const clientFailProof = {
      query: vi.fn(async (q: string) => {
        failCalls.push(q);
        if (q.startsWith('SELECT coalesce(')) return { rows: [{ answer: 'false' }] };
        return { rows: [{ installed: true }] };
      }),
    };
    const resFail = await runPostCommitLiveProofs(
      clientFailProof,
      '-- @fixes-alert: 464032 pr=#15070\n-- @live-proof: (SELECT false)\nBEGIN;\nSELECT 1;\nCOMMIT;\n',
      { log: () => {}, errorLog: () => {} }
    );
    expect(resFail.ok).toBe(false);
    expect(failCalls.some((q) => q.includes('fn_mark_operational_alert_verified_fixed'))).toBe(
      false
    );

    // 3. All @live-proof: pass -> checks to_regprocedure and attributes each alert; missing alert warning is non-fatal
    const passCalls: Array<{ q: string; params?: unknown[] }> = [];
    const clientPass = {
      query: vi.fn(async (q: string, params?: unknown[]) => {
        passCalls.push({ q, params });
        if (q.startsWith('SELECT coalesce(')) return { rows: [{ answer: 'true' }] };
        if (q.includes('to_regprocedure')) return { rows: [{ installed: true }] };
        if (q.includes('fn_mark_operational_alert_verified_fixed')) {
          if (params?.[0] === '999999') {
            throw new Error('alert 999999 not found in rehearsal DB');
          }
          return { rows: [{ ok: true }] };
        }
        return { rows: [] };
      }),
    };
    const resPass = await runPostCommitLiveProofs(
      clientPass,
      [
        '-- @fixes-alert: 464032 pr=#15070',
        '-- @fixes-alert: 999999',
        '-- @live-proof: (SELECT 1 = 1)',
        '-- @live-proof: EXISTS (SELECT 1)',
        'BEGIN;',
        'SELECT 1;',
        'COMMIT;',
      ].join('\n'),
      { log: (m: string) => logs.push(m), errorLog: () => {}, fixingPr: '#15099' }
    );
    expect(resPass).toEqual({ ok: true, count: 2, passed: 2, failures: [] });
    const rpcCalls = passCalls.filter(
      (c) =>
        c.q ===
        'SELECT public.fn_mark_operational_alert_verified_fixed($1::bigint, $2::text, $3::jsonb)'
    );
    expect(rpcCalls).toEqual([
      {
        q: 'SELECT public.fn_mark_operational_alert_verified_fixed($1::bigint, $2::text, $3::jsonb)',
        params: [
          '464032',
          '#15070',
          JSON.stringify({ kind: 'post_commit_live_proof', live_proof_count: 2 }),
        ],
      },
      {
        q: 'SELECT public.fn_mark_operational_alert_verified_fixed($1::bigint, $2::text, $3::jsonb)',
        params: [
          '999999',
          '#15099',
          JSON.stringify({ kind: 'post_commit_live_proof', live_proof_count: 2 }),
        ],
      },
    ]);
    expect(logs.some((m) => m.includes('ATTRIBUTED alert 464032 (pr=#15070)'))).toBe(true);
    expect(logs.some((m) => m.includes('WARN: could not attribute alert 999999'))).toBe(true);
  });
});
