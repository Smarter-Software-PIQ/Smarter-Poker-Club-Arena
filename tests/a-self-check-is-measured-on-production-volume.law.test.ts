/**
 * LAW: A MIGRATION'S SELF-CHECK IS CHARGED WHAT IT WOULD READ ON PRODUCTION'S ROWS, BEFORE IT MERGES (2026-12-26).
 *
 * WHY THIS BROKE. A migration's own self-check (a DO probe that samples production and compares a new body with the
 * old one) runs inside its install, under the applier's 8 s statement limit. Before merge it ran on a copy of
 * production's schema with no rows, and since #14599 also on a copy with about 4,000 invented rows per large table.
 * Neither copy is production: 1.1 million tournament tables, 33 million ledger rows. Four self-checks that were instant
 * there were refused at production's limit, and the drain, which installs in version order and stops at a refusal,
 * held every later migration and the engine release behind each one:
 *
 *   20261218170931  EXISTS over every tournament table, one function call each      (runs 50368504814, 50368609785)
 *   20261218141053  every invoice joined to chip_ledger: 200k buffers, 10.7 s        (run 50423467069)
 *   20261218212220  the whole-floor read once per open table, about 5 s of 8         (caught by hand, #13715)
 *   20261226012415  a deposit question asked of every promo ever sent                (runs 51933429774, 51933857503)
 *
 * HOW IT BROKE, three ways at once, each one a check that answered when it could not tell (CLAUDE.md 10.86):
 *   1. the full copy left 74 large tables EMPTY because their CHECK rules refused invented rows, settlement_invoices
 *      and ca_hand_transfers among them, and a read of an empty table costs nothing;
 *   2. every nullable column there was NULL and every state its first allowed value, so a self-check over
 *      "tournament tables" or "open rows" selected a different share of the copy than of production;
 *   3. what an install read on the copy was judged as if the copy were production, though a whole read of 4,000 rows
 *      stands for a whole read of a million.
 *
 * THE FIX. fill.sql fills those tables (their CHECK rules step aside and come back NOT VALID), invents rows in
 * production's shape (scripts/ci/sql/column-shape.sql: shares of NULLs, and of states the schema itself spells), and
 * production_volume.py charges each install what it would read on production's rows: a whole read is a whole read
 * there, and everything done once per row of it is done once per production row. measure.py refuses an install over
 * PRODUCTION_INSTALL, says COULD NOT TELL when it reads all of a large table the copy could not fill, and lets a file
 * say why its reads are the point (`-- @install-volume-ok:`). The applier's timeouts are unchanged.
 *
 * The measuring on production's schema is replayed by full-ledger-self-test.yml (selftest.sh case 4b). This law holds
 * the arithmetic and the wiring with the plans of the real shapes written out.
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

const ROOT = resolve(__dirname, '..');
const DIR = join(ROOT, 'scripts/ci/full-ledger');
const read = (path: string) => readFileSync(join(ROOT, path), 'utf8');

// Production's sizes the day this law was written (table-stats.json of 2026-12-27 02:38 UTC) and the copy's.
const SIZES = {
  production_rows: {
    tables: 1_153_476,
    settlement_invoices: 40_000,
    chip_ledger: 33_141_597,
    lightning_pool_slot: 900,
  },
  production_pages: { tables: 88_833, settlement_invoices: 2_600, chip_ledger: 2_049_028 },
  copy_rows: { tables: 6_041, settlement_invoices: 4_000, chip_ledger: 363_802 },
};

type Node = Record<string, unknown>;
const scan = (
  type: string,
  rel: string,
  rows: number,
  removed: number,
  loops: number,
  hits: number,
  extra: Node = {}
): Node => ({
  'Node Type': type,
  'Relation Name': rel,
  'Actual Rows': rows,
  'Rows Removed by Filter': removed,
  'Actual Loops': loops,
  'Shared Hit Blocks': hits,
  'Shared Read Blocks': 0,
  ...extra,
});
/** One statement as auto_explain logs it, with its PL/pgSQL frames innermost first. */
const statement = (plan: Node, frames: string[], text = 'SELECT 1') =>
  `NOTICE:  duration: 0.010 ms  plan:\n${JSON.stringify({ 'Query Text': text, Plan: plan }, null, 1)}\nCONTEXT:  ${frames.join('\n')}\n`;

const probe = 'PL/pgSQL function inline_code_block line 3 at IF';
const unpaced = 'PL/pgSQL function fn_cash_horse_start_unpaced(uuid,uuid) line 5 at RETURN';

/** 20261218170931: EXISTS over every tournament table, a function asked of each one, none answering true. */
function everyTournamentTable(tablesRead: number) {
  const calls = Array.from({ length: tablesRead }, () =>
    statement(scan('Index Scan', 'tables', 1, 0, 1, 3, { 'Index Name': 'tables_pkey' }), [
      unpaced,
      'SQL statement "SELECT ..."',
      probe,
    ])
  ).join('');
  const seq = scan('Seq Scan', 'tables', 0, tablesRead, 1, tablesRead === 6041 ? 550 : 2);
  return (
    calls +
    statement(
      {
        'Node Type': 'Result',
        'Actual Rows': 1,
        'Actual Loops': 1,
        Plans: [{ ...seq, 'Parent Relationship': 'InitPlan' }],
      },
      [probe]
    )
  );
}

/** 20261218141053: invoices in key order, each looked up in chip_ledger, none a correction, so LIMIT never stops it. */
function invoicesJoinedToLedger(invoicesRead: number) {
  const join = {
    'Node Type': 'Nested Loop',
    'Actual Rows': 0,
    'Actual Loops': 1,
    Plans: [
      {
        ...scan(
          'Index Scan',
          'settlement_invoices',
          invoicesRead,
          0,
          1,
          Math.ceil(invoicesRead / 100),
          { 'Index Name': 'settlement_invoices_pkey' }
        ),
        'Parent Relationship': 'Outer',
      },
      {
        ...scan('Index Scan', 'chip_ledger', 0, 0, invoicesRead, invoicesRead * 4, {
          'Index Name': 'chip_ledger_pkey',
        }),
        'Parent Relationship': 'Inner',
      },
    ],
  };
  return statement(
    {
      'Node Type': 'Limit',
      'Actual Rows': 0,
      'Actual Loops': 1,
      Plans: [{ ...join, 'Parent Relationship': 'Outer' }],
    },
    [probe]
  );
}

function python(args: string[], input = '') {
  const run = spawnSync('python3', ['-B', ...args], { encoding: 'utf8', input, cwd: DIR });
  return { code: run.status, out: run.stdout, err: run.stderr };
}

/** The real production_volume.py on a written log. */
function production(log: string) {
  const code = `import json,sys\nfrom production_volume import production_reads\ns=json.loads(sys.argv[1])\nprint(json.dumps(production_reads(sys.stdin.read(), s['production_rows'], s['production_pages'], s['copy_rows'])))`;
  const run = python(['-c', code, JSON.stringify(SIZES)], log);
  expect(run.err).toBe('');
  return JSON.parse(run.out) as { cost: number; unknown: string[]; worst: [number, string] };
}

const LIMIT = Number(
  /^PRODUCTION_INSTALL = ([\d_]+)$/m
    .exec(read('scripts/ci/full-ledger/measure.py'))![1]
    .replace(/_/g, '')
);

/** The real measure.py compare on written install measurements. */
function compare(...installs: object[]) {
  const dir = mkdtempSync(join(tmpdir(), 'production-volume-'));
  try {
    writeFileSync(
      join(dir, 'paths.json'),
      JSON.stringify({ 'add-on': { pages: 10, rows: 10, ms: 1, functions: {} } })
    );
    const files = installs.map((got, i) => {
      writeFileSync(join(dir, `install-${i}.json`), JSON.stringify(got));
      return join(dir, `install-${i}.json`);
    });
    const run = python([
      join(DIR, 'measure.py'),
      'compare',
      join(dir, 'paths.json'),
      join(dir, 'paths.json'),
      ...files,
    ]);
    return { code: run.code, says: run.out };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
const installed = (file: string, production: object | undefined, extra: object = {}) => ({
  file,
  pages: 100,
  rows: 100,
  ms: 5,
  functions: {},
  ...(production ? { production } : {}),
  ...extra,
});

describe('what an install reads on production rows', () => {
  it('20261218170931: a function asked of every tournament table is refused, twenty tables are not', () => {
    const every = production(everyTournamentTable(6041));
    const twenty = production(everyTournamentTable(20));
    expect(every.cost).toBeGreaterThan(LIMIT);
    expect(every.worst[1]).toContain('tables');
    expect(twenty.cost).toBeLessThan(LIMIT / 100);
  });

  it('20261218141053: every invoice joined to the ledger is refused, the last 400 by key are not', () => {
    const every = production(invoicesJoinedToLedger(4000));
    const last400 = production(invoicesJoinedToLedger(400));
    expect(every.cost).toBeGreaterThan(LIMIT);
    expect(every.worst[1]).toContain('chip_ledger');
    expect(last400.cost).toBeLessThan(LIMIT / 10);
  });

  it('the same shapes read almost nothing on the copy, which is why they merged', () => {
    // 6,040 index lookups and one pass over the copy's tables relation: under the copy's own install limit of 50,000.
    const log = everyTournamentTable(6041);
    const pages = [...log.matchAll(/"Shared Hit Blocks": (\d+)/g)].reduce(
      (n, m) => n + Number(m[1]),
      0
    );
    expect(pages).toBeLessThan(50_000);
  });

  it('a whole read of a large table the copy could not fill is could not tell, never free', () => {
    const got = production(statement(scan('Seq Scan', 'ca_hand_transfers', 0, 0, 1, 0), [probe]));
    expect(got.unknown).toEqual([]); // not large in this law's SIZES: production's size is unknown here
    const sizes = {
      ...SIZES,
      production_rows: { ...SIZES.production_rows, ca_hand_transfers: 86_943_445 },
    };
    const code = `import json,sys\nfrom production_volume import production_reads\ns=json.loads(sys.argv[1])\nprint(json.dumps(production_reads(sys.stdin.read(), s['production_rows'], s['production_pages'], s['copy_rows'])))`;
    const run = python(
      ['-c', code, JSON.stringify(sizes)],
      statement(scan('Seq Scan', 'ca_hand_transfers', 0, 0, 1, 0), [probe])
    );
    expect(JSON.parse(run.out).unknown).toEqual(['ca_hand_transfers']);
  });
});

describe('the answer', () => {
  it('over the limit is SLOWER and names how to bound it', () => {
    const { code, says } = compare(
      installed('heavy.sql', {
        cost: LIMIT + 1,
        worst: [LIMIT, 'Seq Scan on tables'],
        functions: { inline_code_block: LIMIT },
        unknown: [],
      })
    );
    expect(code).toBe(1);
    expect(says).toMatch(/^SLOWER: heavy\.sql\./);
    expect(says).toContain('@install-volume-ok');
  });

  it('under the limit is fine', () => {
    const { code } = compare(
      installed('light.sql', {
        cost: 5_000,
        worst: [10, 'Index Scan on tables'],
        functions: {},
        unknown: [],
      })
    );
    expect(code).toBe(0);
  });

  it('a file that says why its reads are the point is let through, and only if it still fits the copy', () => {
    const heavy = {
      cost: LIMIT * 3,
      worst: [LIMIT, 'Seq Scan on tables'],
      functions: {},
      unknown: [],
    };
    expect(
      compare(installed('why.sql', heavy, { volume_ok: 'the census must read every table once' }))
        .code
    ).toBe(0);
    expect(
      compare(
        installed('why.sql', heavy, {
          volume_ok: 'the census must read every table once',
          pages: 60_000,
        })
      ).code
    ).toBe(1);
    expect(
      compare(
        installed('why.sql', heavy, {
          volume_ok: 'the census must read every table once',
          timeout: true,
          error: 'x',
        })
      ).code
    ).toBe(1);
  });

  it('a table it reads whole that the copy could not fill is COULD NOT TELL, and so is a missing measurement', () => {
    for (const got of [
      installed('empty.sql', {
        cost: 10,
        worst: [0, ''],
        functions: {},
        unknown: ['ca_hand_transfers'],
      }),
      installed('old.sql', undefined),
    ]) {
      const { code, says } = compare(got);
      expect([code, says.split(':')[0]]).toEqual([3, 'COULD NOT TELL']);
    }
  });

  it('the annotation needs a reason', () => {
    expect(read('scripts/ci/full-ledger/measure.py')).toContain(
      'VOLUME_OK = re.compile(r"^-- @install-volume-ok:\\s*(\\S.{19,})$", re.M)'
    );
  });
});

describe('the wiring', () => {
  const workflow = read('.github/workflows/window-migrations-install-before-merge.yml');
  const jobs = parse(workflow).jobs;

  it('the trusted capture reads production read-only, from constant SQL, and ships the shape beside the sizes', () => {
    const steps = JSON.stringify(jobs.capture.steps);
    expect(steps).toContain('default_transaction_read_only=on -c statement_timeout=15s');
    expect(steps).toContain(
      '-f scripts/ci/sql/column-shape.sql > \\"$RUNNER_TEMP/out/column-shape.json\\"'
    );
    expect(steps).toContain('${{ runner.temp }}/out/column-shape.json');
  });

  it('the shape copies numbers, and values only where the schema itself spells them', () => {
    const sql = read('scripts/ci/sql/column-shape.sql');
    expect(sql).toContain("y.typname = 'bool' OR y.typtype = 'e'");
    expect(sql).toContain(
      'position(quote_literal(v) IN pg_catalog.pg_get_constraintdef(k.oid)) > 0'
    );
    expect(sql).toMatch(/CASE WHEN shape\.named THEN s\.most_common_vals/);
    expect(sql).not.toMatch(/histogram_bounds|most_common_elems/);
  });

  it('the full copy fills tables its CHECK rules refused, and invents rows in production shape', () => {
    const fill = read('scripts/ci/full-ledger/fill.sql');
    expect(fill).toContain("format('ADD CONSTRAINT %I %s NOT VALID', k.conname, k.def)");
    expect(fill).toContain('FROM fullsize.shape x WHERE x.rel = t.rel AND x.att = c.attname');
    expect(read('scripts/ci/full-ledger/measure.py')).toContain('with_name("column-shape.json")');
  });

  it('every install the full-ledger job measures is charged on production rows, and the required check reads it', () => {
    const measure = read('scripts/ci/full-ledger/measure.py');
    expect(measure).toContain('from production_volume import production_reads');
    expect(measure).toMatch(/got\["production"\] = production_reads\(run\.stderr/);
    expect(measure).toMatch(/heavy = there\["cost"\] > PRODUCTION_INSTALL/);
    expect(read('scripts/ci/full-ledger/pull-request.sh')).toContain('measure.py" install');
    expect(JSON.stringify(jobs.ordinary.steps)).toContain('needs.full-ledger.outputs.verdict');
  });

  it('the applier keeps its own limits', () => {
    // The fix is before merge. The 8 s statement limit and the 12 s ordinary transaction are not widened.
    expect(read('scripts/ci/maintenance-window-migrations.mjs')).toMatch(
      /TRANSACTION_BUDGET_SECONDS = 8\b/
    );
  });

  it('a catalog read is full size on the copy, so only the production limit judges it (2026-12-31)', () => {
    // #15407: the lane proof one law orders reads pg_proc; another refused it, so nothing could pass both.
    const judge = (log: string, production: number) => {
      const run = python(
        [
          '-c',
          `import json, sys, measure
by = {'pages': 0, 'rows': 0}; cat = {'pages': 0, 'rows': 0}
for _, pages, rows, _, own in measure.reads(sys.stdin.read(), {}):
    by = {'pages': by['pages'] + pages, 'rows': by['rows'] + rows}
    cat = {k: cat[k] + own[k] for k in cat}
got = {'file': 'x.sql', **by, 'functions': {}, 'catalog': cat, 'ms': 1,
       'production': {'cost': int(sys.argv[1]), 'worst': [0, 'x'], 'unknown': [], 'functions': {}}}
print(json.dumps(measure.compare({}, {'a path': {'pages': 0, 'rows': 0, 'functions': {}}}, [got])[1][0]))`,
          String(production),
        ],
        log
      );
      expect(run.err).toBe('');
      return JSON.parse(run.out) as string;
    };
    const read = (rel: string) => statement(scan('Seq Scan', rel, 9000, 0, 1, 81_736), [probe]);
    expect(judge(read('pg_proc'), 156_236)).not.toContain('SLOWER');
    expect(judge(read('pg_proc'), 300_001)).toContain('SLOWER'); // production's limit still holds
    expect(judge(read('chip_ledger'), 156_236)).toContain('SLOWER'); // a table's read is judged as before
    // A function asked from a catalog scan's filter cannot hide what it reads of a table.
    const hidden =
      statement(scan('Seq Scan', 'chip_ledger', 9000, 0, 1, 81_736), [unpaced, probe]) +
      statement(scan('Seq Scan', 'pg_proc', 9000, 0, 1, 81_746), [probe]);
    expect(judge(hidden, 156_236)).toContain('SLOWER');
  });
});
