/**
 * Native PostgreSQL proof for 20261222161221_an_ordinary_pot_is_not_chip_dumping.
 *
 * Installs the exact function statement from the migration on a throwaway
 * cluster and runs tests/sql/an-ordinary-pot-is-not-chip-dumping/proof.sql:
 *   1. An unreleased promo integrity case between two people disqualifies
 *      neither of them, with or without a custody amount (the regression).
 *   2. A collusion_tracking CHIP_DUMP row between two people disqualifies both.
 *   3. An anti_cheat_flags row and an owner ruling disqualify.
 *   4. A pair finding with a horse, and cleared or dismissed rows, do not.
 *   5. A browser role cannot call the check.
 *
 * The same proof was run against the OLD body from 20261218143127 and fails at
 * step 1 ("an ordinary pot disqualified"), so it tests the defect and not the
 * fixture. The static law is tests/an-ordinary-pot-is-not-chip-dumping.law.test.ts.
 */
import { describe, expect, it, beforeAll, afterAll } from 'vitest';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const ROOT = resolve(__dirname, '../..');
const FIX = readFileSync(
  resolve(ROOT, 'supabase/migrations/20261222161221_an_ordinary_pot_is_not_chip_dumping.sql'),
  'utf8'
);
const OLD = readFileSync(
  resolve(
    ROOT,
    'supabase/migrations/20261218143127_beating_a_horse_never_costs_a_paid_vip_reward.sql'
  ),
  'utf8'
);
const SQL_DIR = resolve(ROOT, 'tests/sql/an-ordinary-pot-is-not-chip-dumping');
const SCHEMA = readFileSync(join(SQL_DIR, 'schema.sql'), 'utf8');
const PROOF = readFileSync(join(SQL_DIR, 'proof.sql'), 'utf8');

function checkStatement(sql: string): string {
  const head = 'CREATE OR REPLACE FUNCTION smarter_private.bankroll_challenge_has_chip_dumping(';
  const at = sql.indexOf(head);
  if (at < 0) throw new Error('the migration does not define the chip-dumping check');
  const end = sql.indexOf('$dumping$;', at);
  if (end < 0) throw new Error('the chip-dumping check has no closing $dumping$;');
  return (
    sql.slice(at, end + '$dumping$;'.length) +
    '\nREVOKE ALL ON FUNCTION smarter_private.bankroll_challenge_has_chip_dumping(uuid) FROM PUBLIC, anon, authenticated;\n'
  );
}

function findPgBin(): string | null {
  for (const dir of [
    '/opt/homebrew/bin',
    '/usr/local/bin',
    '/usr/lib/postgresql/17/bin',
    '/usr/lib/postgresql/16/bin',
    '/usr/bin',
  ]) {
    try {
      execFileSync(join(dir, 'initdb'), ['--version'], { stdio: 'ignore' });
      return dir;
    } catch {
      // try next
    }
  }
  return null;
}

const PG_BIN = findPgBin();
const maybeDescribe = PG_BIN ? describe : describe.skip;

maybeDescribe(
  '20261222161221 an ordinary pot is not chip dumping (native PostgreSQL proof)',
  () => {
    let tmpDir = '';
    let sockDir = '';
    let dataDir = '';
    let seq = 0;

    const psql = (db: string, sqlText: string, expectFail = false): string => {
      const sqlFile = join(tmpDir, `q-${++seq}.sql`);
      writeFileSync(sqlFile, sqlText, 'utf8');
      try {
        return execFileSync(
          join(PG_BIN!, 'psql'),
          [
            '-q',
            '-h',
            sockDir,
            '-p',
            '5432',
            '-d',
            db,
            '-v',
            'ON_ERROR_STOP=1',
            '-At',
            '-f',
            sqlFile,
          ],
          { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }
        );
      } catch (err: any) {
        if (expectFail) return String(err?.stderr ?? err?.message ?? err);
        throw new Error(`psql failed:\n${err?.stderr ?? err?.message ?? err}`);
      }
    };

    beforeAll(() => {
      const baseTmp = process.env.PG_SCRATCH_PARENT || process.env.RUNNER_TEMP || tmpdir();
      tmpDir = mkdtempSync(join(baseTmp, 'pg-ordinary-pot-'));
      sockDir = join(tmpDir, 's');
      dataDir = join(tmpDir, 'd');
      execFileSync('mkdir', ['-p', sockDir]);
      execFileSync(
        join(PG_BIN!, 'initdb'),
        ['-D', dataDir, '-A', 'trust', '--no-locale', '--encoding=UTF8'],
        { stdio: 'ignore' }
      );
      execFileSync(
        join(PG_BIN!, 'pg_ctl'),
        [
          '-D',
          dataDir,
          '-o',
          `-k '${sockDir}' -c listen_addresses='' -F`,
          '-l',
          join(tmpDir, 'pg.log'),
          '-w',
          'start',
        ],
        { stdio: 'ignore' }
      );
      // Roles are cluster-wide, so the second database skips CREATE ROLE.
      psql('postgres', 'CREATE DATABASE fixed; CREATE DATABASE before;');
      psql('fixed', SCHEMA);
      psql('before', SCHEMA.replace(/^CREATE ROLE .*$/gm, ''));
    });

    afterAll(() => {
      if (PG_BIN && dataDir && existsSync(dataDir)) {
        try {
          execFileSync(join(PG_BIN, 'pg_ctl'), ['-D', dataDir, '-m', 'immediate', 'stop'], {
            stdio: 'ignore',
          });
        } catch {
          // best effort
        }
      }
      if (tmpDir) rmSync(tmpDir, { recursive: true, force: true });
    });

    it('the fixed check passes every expectation', () => {
      psql('fixed', checkStatement(FIX));
      expect(psql('fixed', PROOF).trim().split('\n').pop()).toBe('PROOF-OK');
    });

    it('the body it replaces fails on the ordinary pot, so the proof tests the defect', () => {
      psql('before', checkStatement(OLD));
      const out = psql('before', PROOF, true);
      expect(out).toContain('an ordinary pot disqualified');
      expect(out).not.toContain('PROOF-OK');
    });
  }
);
