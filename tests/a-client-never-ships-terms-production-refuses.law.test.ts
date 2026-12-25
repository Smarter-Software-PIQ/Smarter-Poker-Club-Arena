/**
 * 2026-12-24: the client went live with a terms revision whose migration was
 * merged but not installed. Every player asked to accept was refused, two days
 * running. The publisher now asks the live function before it touches the origin.
 */
import { spawnSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { parse } from 'yaml';
import { describe, expect, it } from 'vitest';
import { TERMS_REVISION } from '../src/components/legal/legalDates';
import {
  ALERT_SOURCE,
  FLEET_TASK_ID,
  askLiveDatabase,
  clientRevision,
  connectionOptions,
  recordAnswer,
} from '../scripts/ci/check-terms-revision-publication.mjs';

const GATE = "Verify the live database accepts this client's terms before origin publication";
const failure = (code: string, message: string) => Object.assign(new Error(message), { code });
const REFUSED = failure('22023', 'current_terms_revision_required');
const LOCK_REFUSED = failure(
  '25006',
  'cannot execute SELECT FOR NO KEY UPDATE in a read-only transaction'
);

function database(answer?: Error, firing: string[] = []) {
  const calls: Array<{ sql: string; values?: unknown[] }> = [];
  return {
    calls,
    query: async (sql: string, values?: unknown[]) => {
      calls.push({ sql, values });
      if (sql.includes('fn_ca_accept_terms_revision') && answer) throw answer;
      return {
        rows: sql.includes('SELECT event_key') ? firing.map((event_key) => ({ event_key })) : [],
      };
    },
  };
}

describe('the live database is asked about the terms this client sends', () => {
  it('reads the exact revision the client is built with', () => {
    expect(clientRevision(readFileSync('src/components/legal/legalDates.ts', 'utf8'))).toBe(
      TERMS_REVISION
    );
    expect(() => clientRevision('')).toThrow();
    expect(() => clientRevision("export const TERMS_REVISION = 'latest';")).toThrow();
  });

  it.each([
    ['refused', REFUSED],
    ['accepted', LOCK_REFUSED],
    ['accepted', failure('P0002', 'terms_acceptance_profile_missing')],
    ['unknown', failure('42501', 'terms_acceptance_service_role_required')],
    ['unknown', failure('42883', 'function does not exist')],
    ['unknown', failure('57014', 'canceling statement due to statement timeout')],
    ['unknown', failure('22023', 'some other refusal')],
    ['unknown', failure('25006', 'cannot execute UPDATE in a read-only transaction')],
    ['unknown', undefined],
  ])(
    'answers %s, and only ever inside a rolled-back read-only transaction',
    async (want, error) => {
      const db = database(error);
      expect(await askLiveDatabase(db, TERMS_REVISION)).toBe(want);
      expect(db.calls[0].sql).toBe('BEGIN READ ONLY');
      expect(db.calls.at(-1)!.sql).toBe('ROLLBACK');
      expect(db.calls.map((call) => call.sql).join('\n')).not.toMatch(
        /COMMIT|INSERT|DELETE|READ WRITE/
      );
    }
  );

  it('the newest function still checks the revision before it locks the profile', () => {
    const dir = 'supabase/migrations';
    const newest = readdirSync(dir)
      .filter((name) => name.endsWith('.sql') && name >= '20261116')
      .sort()
      .map((name) => readFileSync(`${dir}/${name}`, 'utf8'))
      .filter((sql) =>
        /CREATE (?:OR REPLACE )?FUNCTION public\.fn_ca_accept_terms_revision\(/i.test(sql)
      )
      .at(-1)!;
    expect(newest).toMatch(
      /RAISE EXCEPTION 'current_terms_revision_required' USING ERRCODE = '22023';[\s\S]*FOR NO KEY UPDATE/
    );
  });
});

describe('a stopped publication reaches Production Alerts', () => {
  it.each(['refused', 'unknown'])('%s opens one addressed row for the revision', async (answer) => {
    const db = database();
    await recordAnswer(db, answer, TERMS_REVISION, { head_sha: 'abc' });
    expect(db.calls).toHaveLength(1);
    const [source, key, , status, severity, payload] = db.calls[0].values as string[];
    expect([source, key, status, severity]).toEqual([
      ALERT_SOURCE,
      `terms:${TERMS_REVISION}`,
      'firing',
      'critical',
    ]);
    expect(JSON.parse(payload)).toMatchObject({ target_task_id: FLEET_TASK_ID, answer });
  });

  it('an admitted client resolves every open row, and writes nothing when none is open', async () => {
    const db = database(undefined, ['terms:older', 'terms:newer']);
    await recordAnswer(db, 'accepted', TERMS_REVISION, {});
    const written = db.calls.slice(1).map((call) => call.values as string[]);
    expect(written.map((values) => [values[1], values[3]])).toEqual([
      ['terms:older', 'resolved'],
      ['terms:newer', 'resolved'],
    ]);
    for (const values of written) expect(JSON.parse(values[5]).target_task_id).toBe(FLEET_TASK_ID);
    const quiet = database();
    await recordAnswer(quiet, 'accepted', TERMS_REVISION, {});
    expect(quiet.calls).toHaveLength(1);
  });
});

describe('the publisher cannot go around it', () => {
  it('runs before the origin is touched, and nothing lets it pass on failure', () => {
    const { steps } = parse(
      readFileSync('.github/workflows/publish-club-arena-transaction.yml', 'utf8')
    ).jobs['publish-to-origin'];
    const at = (name: string) => steps.findIndex((step: any) => step.name === name);
    const gate = at(GATE);
    expect(gate).toBeGreaterThan(at('Install locked payout publication driver'));
    expect(gate).toBeLessThan(at('Install the origin key and pin the host key'));
    expect(gate).toBeLessThan(at('Publish through the host-owned immutable transaction'));
    expect(steps[gate].if).toBeUndefined();
    expect(steps[gate]['continue-on-error']).toBeUndefined();
    expect(steps[gate].run).toBe(
      'timeout 45s node scripts/ci/check-terms-revision-publication.mjs'
    );
    expect(steps[gate].env.DATABASE_URL).toBe('${{ secrets.DATABASE_URL }}');
  });

  it('refuses when it cannot ask, and prints nothing about the connection', () => {
    const run = spawnSync(process.execPath, ['scripts/ci/check-terms-revision-publication.mjs'], {
      encoding: 'utf8',
      env: {
        PATH: process.env.PATH,
        DATABASE_URL: 'postgres://u:hunter2@example.invalid/postgres',
      },
    });
    expect(run.status).toBe(1);
    expect(run.stderr).toContain('Could not tell');
    expect(run.stdout + run.stderr).not.toMatch(/hunter2|example\.invalid/);
    expect(() => connectionOptions('postgres://u:p@example.invalid/postgres', '')).toThrow();
  });
});
