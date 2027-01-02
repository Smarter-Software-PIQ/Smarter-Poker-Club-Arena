import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

/** scripts/dev/busy-club: a slower read is said, an unread one is never fine, and only a local copy is ever opened. */
const RUN = resolve(__dirname, '../../scripts/dev/busy-club/run.py');
const python = (args: string[], env: Record<string, string> = {}) =>
  spawnSync('python3', [RUN, ...args], { encoding: 'utf8', env: { ...process.env, ...env } });
const judged = (before: object, after: object) => {
  const dir = mkdtempSync(join(tmpdir(), 'busy-club-'));
  writeFileSync(join(dir, 'a.json'), JSON.stringify(before));
  writeFileSync(join(dir, 'b.json'), JSON.stringify(after));
  return python(['compare', join(dir, 'a.json'), join(dir, 'b.json')]);
};

describe('the busy club', () => {
  it('calls a read worse only when it touches much more', () => {
    expect(judged({ x: { blocks: 5_000 } }, { x: { blocks: 5_900 } }).status).toBe(0);
    const worse = judged({ x: { blocks: 5_000 } }, { x: { blocks: 9_000 } });
    expect(worse.status).toBe(1);
    expect(worse.stdout).toContain('5,000 blocks to 9,000');
  });

  it('a read that did not answer is could not tell, and a worse one beside it is still worse', () => {
    expect(judged({ x: { blocks: 10 } }, { x: { why: 'ERROR' } }).status).toBe(3);
    expect(judged({ x: { blocks: 10 } }, {}).status).toBe(3);
    expect(
      judged({ x: { blocks: 10 }, y: { blocks: 10 } }, { x: {}, y: { blocks: 9_000 } }).status
    ).toBe(1);
  });

  it.each(['psql -h db.example.com -U postgres', 'psql -U postgres', ''])(
    'never opens a server that is not on this machine: "%s"',
    (REHEARSAL_ADMIN_PSQL) => {
      const run = python(['time', '/dev/null'], { REHEARSAL_ADMIN_PSQL });
      expect(run.status).toBe(1);
      expect(run.stderr).toContain('must name a throwaway copy on this machine');
    }
  );

  it('times only reads the app still makes', () => {
    const lines = readFileSync(resolve(RUN, '../reads.txt'), 'utf8').trim().split('\n');
    expect(lines.length).toBeGreaterThan(50);
    const calls = lines.map((line) => /^[^|]+\|[^|]+\|(\w+)\(/.exec(line)![1]);
    // The World Hub asks this one for the same owner (pages/api/club-arena/union-application.js).
    const elsewhere = ['fn_club_union_join_blockers'];
    const missing = [...new Set(calls)].filter(
      (name) =>
        !elsewhere.includes(name) &&
        spawnSync('grep', ['-rqF', name, resolve(__dirname, '../../src')]).status !== 0
    );
    expect(missing).toEqual([]);
  });
});
