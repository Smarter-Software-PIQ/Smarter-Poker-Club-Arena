/**
 * LAW: A FIXTURE READS ONE CLOCK FOR A CALENDAR BUCKET (2027-01-01).
 *
 * tests/fixtures/rabbit-hunt-enhancements/assertions.sql counted a monthly
 * allowance in the UTC month of now() and recorded the charge at
 * `now() - interval '1 hour'`. The correction under test releases the month the
 * charge was made in. In the first hour of every UTC month the charge was in
 * last month, the release answered "no_monthly_usage_to_release", and
 * "Accounting transactions shard 2/10" was red on every pull request until
 * 01:00 UTC. It was first met at 00:00 UTC on 2027-01-01 (6:00 PM Chicago on
 * December 31), two months after the fixture was written: a month boundary is
 * met once a month, so every run that judged the fixture was green.
 *
 * #15557 clamped the charge to the month start the same evening. That left two
 * readings of the clock (the counted month, and the charge time 50 lines
 * later), and the sibling fixture rabbit-hunt-authority with the same two
 * readings plus a month cut in the session's time zone. Both now run in one
 * transaction, where now() is one instant for every statement and for the
 * functions under test.
 *
 * The law, over every fixture and database test (scripts/ci/fixture-calendar-pairs.mjs):
 * a week, month, quarter or year bucket of the clock beside a relative time
 * that is not clamped to the bucket is either fixed or read by a person and
 * written down with the reason (scripts/ci/fixture-calendar-pairs.json). A new
 * file with the pair, or a new relative time in a listed file, fails here.
 *
 * Not judged: a day bucket (CURRENT_DATE, now()::date). A day boundary is met
 * every evening; `node scripts/ci/fixture-calendar-pairs.mjs --days` lists them.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  OWN_FILES,
  RARE,
  calendarPairs,
  fixtureText,
  judge,
  scanTree,
} from '../scripts/ci/fixture-calendar-pairs.mjs';

const root = resolve(__dirname, '..');
const text = (path: string) => readFileSync(resolve(root, path), 'utf8');
const register = JSON.parse(text('scripts/ci/fixture-calendar-pairs.json'));
const ENHANCEMENTS = 'tests/fixtures/rabbit-hunt-enhancements/assertions.sql';
const AUTHORITY = 'tests/fixtures/rabbit-hunt-authority/assertions.sql';
/** The tree as it is, read once. */
const TREE = scanTree(root);
const CLAMPED =
  "greatest(now()-interval '1 hour', date_trunc('month', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC')";

describe('a fixture reads one clock for a calendar bucket', () => {
  it('every pair in the tree is fixed or has been read and written down', () => {
    expect(judge(TREE, register)).toEqual([]);
  });

  it('fails on the fixture of 2026-12-31 before its repair: the charge an hour behind the counted month', () => {
    const now = text(ENHANCEMENTS);
    expect(now).toContain(CLAMPED);
    const before = now.replace(CLAMPED, "now()-interval '1 hour'");
    const found = scanTree(root, {
      read: (path: string) => (path === ENHANCEMENTS ? before : text(path)),
    });
    expect(judge(found, register)).toEqual([
      expect.stringContaining(
        `${ENHANCEMENTS}: a new relative time (-1 hour) beside its month bucket of the clock`
      ),
    ]);
  });

  it('fails for a new fixture with the pair, and names both ways out', () => {
    const fresh = 'tests/fixtures/a-new-fixture/assertions.sql';
    const found = {
      ...TREE,
      [fresh]: calendarPairs(
        "INSERT INTO usage(month) VALUES (to_char(now() AT TIME ZONE 'UTC','YYYY-MM'));\n" +
          "INSERT INTO charge(at) VALUES (now() - interval '1 hour');"
      ),
    };
    const problems = judge(found, register);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain(
      `${fresh}: a month bucket of the clock beside a relative time (-1 hour)`
    );
    expect(problems[0]).toContain('greatest(..., date_trunc(...))');
    expect(problems[0]).toContain('scripts/ci/fixture-calendar-pairs.json');
  });

  it('an entry is a reason a person can check, and never outlives its file', () => {
    const found = TREE;
    const bare = {
      reviewed: {
        ...register.reviewed,
        [ENHANCEMENTS]: { ...register.reviewed[ENHANCEMENTS], why: 'ok' },
      },
    };
    expect(judge(found, bare)).toEqual([
      `${ENHANCEMENTS}: its entry gives no reason a person can check.`,
    ]);
    const ghost = {
      reviewed: {
        ...register.reviewed,
        'tests/fixtures/gone/assertions.sql': {
          buckets: ['month'],
          relative: ['-1 hour'],
          why: 'x'.repeat(60),
        },
      },
    };
    expect(judge(found, ghost)).toEqual([
      expect.stringContaining('tests/fixtures/gone/assertions.sql: listed in'),
    ]);
    const wide = {
      reviewed: {
        ...register.reviewed,
        [ENHANCEMENTS]: {
          ...register.reviewed[ENHANCEMENTS],
          relative: [...register.reviewed[ENHANCEMENTS].relative, '-9 hours'],
        },
      },
    };
    expect(judge(found, wide)).toEqual([
      expect.stringContaining(
        `${ENHANCEMENTS}: its entry in scripts/ci/fixture-calendar-pairs.json lists more than the file holds`
      ),
    ]);
  });

  it('only a bucket with a rare boundary is judged, and the register holds nothing else', () => {
    expect([...RARE].sort()).toEqual(['month', 'quarter', 'week', 'year']);
    for (const [path, entry] of Object.entries<{ buckets: string[] }>(register.reviewed)) {
      expect(entry.buckets.length, path).toBeGreaterThan(0);
      for (const unit of entry.buckets) expect(RARE.has(unit), `${path} ${unit}`).toBe(true);
    }
  });
});

describe('the two Rabbit Hunt fixtures read the clock once', () => {
  it.each([ENHANCEMENTS, AUTHORITY])(
    '%s runs its clock readings inside one transaction',
    (path) => {
      const sql = text(path);
      const begin = sql.indexOf('\nBEGIN;\n');
      const commit = sql.lastIndexOf('\nCOMMIT;\n');
      expect(begin).toBeGreaterThan(0);
      expect(commit).toBeGreaterThan(begin);
      expect(sql.match(/^BEGIN;$/gm)).toHaveLength(1);
      expect(sql.match(/^(?:COMMIT|ROLLBACK|END);$/gm)).toEqual(['COMMIT;']);
      const reads = [...sql.matchAll(/\bnow\(\)|\bcurrent_date\b|clock_timestamp\(\)/gi)]
        .map((m) => m.index as number)
        .filter((at) => !/^--/.test(sql.slice(sql.lastIndexOf('\n', at) + 1).trimStart()));
      expect(reads.length).toBeGreaterThan(3);
      for (const at of reads) {
        expect(at, `clock read at offset ${at}`).toBeGreaterThan(begin);
        expect(at, `clock read at offset ${at}`).toBeLessThan(commit);
      }
    }
  );

  it.each([ENHANCEMENTS, AUTHORITY])(
    '%s cuts every month in UTC, the zone the functions count in',
    (path) => {
      const sql = text(path);
      const months = [...sql.matchAll(/date_trunc\('month'/g)].map((m) =>
        sql.slice(m.index as number, (m.index as number) + 90)
      );
      expect(months.length).toBeGreaterThan(0);
      for (const cut of months)
        expect(
          cut.startsWith("date_trunc('month', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'"),
          cut
        ).toBe(true);
    }
  );

  it('the authority fixture places its two allowance charges from the UTC month start, never a session-zone month', () => {
    const sql = text(AUTHORITY);
    expect(sql).toContain(
      "date_trunc('month', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC' + interval '1 hour'"
    );
    expect(sql).toContain(
      "date_trunc('month', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC' - interval '1 day'"
    );
    expect(sql).not.toMatch(/date_trunc\('month',\s*now\(\)\s*\)/);
  });
});

describe('what the reader sees', () => {
  const pairs = (sql: string) => calendarPairs(sql);

  it('reads each spelling of a bucket of the clock', () => {
    expect(
      pairs("SELECT to_char(now() AT TIME ZONE 'UTC','YYYY-MM'), now() - interval '1 hour'").buckets
    ).toEqual(['month']);
    expect(
      pairs("SELECT to_char((now() AT TIME ZONE 'UTC'), 'IYYY-IW'), now() - interval '1 hour'")
        .buckets
    ).toEqual(['week']);
    expect(pairs("SELECT date_trunc('quarter', now()), now() + interval '2 days'").buckets).toEqual(
      ['quarter']
    );
    expect(
      pairs("SELECT extract(year from now()), current_timestamp - interval '2 days'").buckets
    ).toEqual(['year']);
    expect(pairs("SELECT extract(isodow from now()), now() - '3 days'::interval").buckets).toEqual([
      'week',
    ]);
    expect(
      pairs("SELECT current_date, (now() AT TIME ZONE 'UTC')::date, now() - interval '5 minutes'")
        .buckets
    ).toEqual(['day']);
    expect(
      pairs(
        "SELECT to_char(now(), 'HH24:MI'), date_trunc('hour', now()), now() - interval '1 hour'"
      ).buckets
    ).toEqual([]);
  });

  it('reads a relative time, and not one clamped to a bucket', () => {
    expect(
      pairs(
        "SELECT now()-interval '1 hour', now() + INTERVAL '3  days', clock_timestamp() - make_interval(hours => 2)"
      ).relative
    ).toEqual(['+3 days', '-1 hour', '-make_interval']);
    expect(pairs(`SELECT ${CLAMPED}`).relative).toEqual([]);
    expect(
      pairs(
        "SELECT least(now() + interval '1 day', date_trunc('month', now()) + interval '1 month')"
      ).relative
    ).toEqual([]);
    // greatest() without a bucket clamps to nothing.
    expect(pairs("SELECT greatest(now() - interval '1 hour', created_at)").relative).toEqual([
      '-1 hour',
    ]);
  });

  it('leaves out copies of product code: function bodies and column defaults', () => {
    const sql = [
      "CREATE OR REPLACE FUNCTION public.f() RETURNS text LANGUAGE sql AS $fn$ SELECT to_char(now(),'YYYY-MM') || (now() - interval '1 hour')::text $fn$;",
      'CREATE TABLE t (d date DEFAULT current_date, at timestamptz DEFAULT now());',
      "DO $$ BEGIN PERFORM now() - interval '2 hours'; END $$;",
    ].join('\n');
    expect(fixtureText(sql).split('\n')).toHaveLength(3);
    expect(pairs(sql)).toEqual({ buckets: [], relative: ['-2 hours'] });
  });

  it("does not read the guard's own files, which spell the shape out", () => {
    const found = TREE;
    for (const own of OWN_FILES) expect(found[own]).toBeUndefined();
    expect(OWN_FILES.has('tests/a-fixture-reads-one-clock-for-a-calendar-bucket.law.test.ts')).toBe(
      true
    );
  });
});
