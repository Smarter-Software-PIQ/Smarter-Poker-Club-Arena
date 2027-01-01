import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/* On December 26, 2026 99% of the balance messages the database sent carried
   the figures of the message before: 117,168 in an hour, written inside hand
   saves, and answered by browsers that re-read everything each time. */
const ROOT = join(__dirname, '..');
const MIGRATIONS = join(ROOT, 'supabase', 'migrations');
const FROM = '20261227044210';

const bodies = (sql: string, name: string) =>
  [
    ...sql
      .replace(/--.*$/gm, '')
      .matchAll(
        new RegExp(
          `CREATE\\s+(?:OR\\s+REPLACE\\s+)?FUNCTION\\s+(?:public\\.)?${name}\\s*\\([\\s\\S]*?AS\\s+(\\$\\w*\\$)([\\s\\S]*?)\\1`,
          'gi'
        )
      ),
  ].map((m) => m[2]);

describe('LAW: a balance message means a balance moved', () => {
  it('no later migration makes a roster or record message send balances again', () => {
    const later = readdirSync(MIGRATIONS).filter((f) => f.endsWith('.sql') && f >= FROM);
    expect(later.length).toBeGreaterThan(0);
    for (const file of later) {
      const sql = readFileSync(join(MIGRATIONS, file), 'utf8');
      for (const name of ['fn_publish_member_record_user', 'fn_publish_club_roster'])
        for (const body of bodies(sql, name))
          expect(body, `${file}: ${name}`).not.toMatch(/owner_wallet_snapshot|club_roster_wallet/);
      for (const body of bodies(sql, 'fn_publish_member_record_row'))
        expect(body, `${file}: the row sends it, when it moved`).toMatch(
          /IF balance_moved THEN[\s\S]*fn_publish_owner_wallet_snapshot/
        );
    }
  });

  it('the database behaves that way, and a failed message never undoes the money', () => {
    const run = spawnSync(
      'python3',
      ['-B', join(ROOT, 'scripts/ci/test-a-balance-message-means-a-balance-moved.py')],
      { cwd: ROOT, encoding: 'utf8', timeout: 120_000 }
    );
    expect(run.status, `${run.stdout}\n${run.stderr}`).toBe(0);
    // Exit 0 also covers a machine that has no PostgreSQL; it then says so.
    expect(run.stdout).toMatch(/a-balance-message-means-a-balance-moved-passed|^SKIP: /);
  }, 130_000);
});
