/**
 * A TEST FAILS FOR WHAT CHANGED (2026-12-26).
 *
 * 87 CI runs of December 23 to 26 were run again by hand, and in 80 jobs the same
 * commit passed the second time. Nothing was retried automatically as the answer: a
 * retry hides the one that is real, and most of these had a cause that could be taken
 * away. The list, and how to make it again, is docs/ops/random-test-failures.md.
 * This holds the causes that lived in files a later edit could put back.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const read = (path: string) => readFileSync(join(process.cwd(), path), 'utf8');

describe('what made a test fail by chance stays gone', () => {
  it('the native image asks no server for a file the repository can hold', () => {
    const dockerfile = read('operations/release/fixture/Dockerfile');
    // It answered 200 with another body five times in two days.
    expect(dockerfile).not.toMatch(/^ADD .*raw\.githubusercontent\.com/m);
    const [, pinned] = /echo '([0-9a-f]{64}) {2}\/tmp\/pg-cron-heap\.patch' \| sha256sum -c -/.exec(
      dockerfile
    )!;
    const patch = read('operations/release/fixture/pg_cron-heap-tables.patch');
    expect(createHash('sha256').update(patch).digest('hex')).toBe(pinned);
    expect(patch).toBe(
      read('scripts/qualification/fixtures/cash-native-pgcron/pg_cron-heap-tables.patch')
    );
    expect(read('operations/release/fixture/build-image.sh')).toContain(
      ' pg_cron-heap-tables.patch '
    );
  });

  it('no clean-up runs while a money migration locks its tables without waiting', () => {
    expect(read('scripts/dev/test-accounting-delivery.sh')).toMatch(
      /"\$pgbin\/pg_ctl"[^\n]*\\\n[^\n]*-c autovacuum=off" start/
    );
  });

  it('a test that moves the clock two minutes does not cross midnight or drift across UTC midnight', () => {
    const test = read('tests/components/club-data-rake-refresh.test.tsx');
    expect(test).toMatch(
      /vi\.setSystemTime\(new Date\(TEST_END_DATE \+ 'T20:00:00Z'\)\);\n {2}render\(/
    );
  });
});

describe('the list of chance failures', () => {
  it('holds a job only when the same commit passed the next time', async () => {
    const { byChance, whatFailed } = await import('../scripts/ops/random-test-failures.mjs');
    const job = (name: string, conclusion: string) => ({ name, conclusion });
    const first = [job('A', 'failure'), job('B', 'failure'), job('C', 'cancelled')];
    const second = [job('A', 'success'), job('B', 'failure'), job('C', 'success')];
    expect(byChance(first, second).map((one: { name: string }) => one.name)).toEqual(['A']);
    const log =
      '2026-12-26T08:02:33.1933224Z \u001b[31m FAIL \u001b[39m tests/x.test.ts > y\n' +
      '2026-12-26T08:02:33.1933224Z ##[error]Process completed with exit code 1.\n';
    expect(whatFailed(log)).toEqual(['FAIL  tests/x.test.ts > y']);
  });
});
