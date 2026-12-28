/**
 * LAW: A MIGRATION IS MEASURED ON A FULL LEDGER BEFORE IT MERGES (2026-12-26).
 *
 * WHY THIS BROKE: every pull request's migrations were rehearsed on production's schema with no
 * rows. There, reading a player's whole history costs nothing, so 20261226023818 passed every
 * check and made a tournament add-on read thousands of ledger rows (0.3 s became 3.8 to 5.9 s).
 *
 * The measuring itself is proven on production's schema by .github/workflows/full-ledger-self-test.yml.
 * This law holds what that run cannot: the check stays wired, SLOWER stops a merge, and its three
 * answers are never folded into one another.
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

const ROOT = resolve(__dirname, '..');
const read = (path: string) => readFileSync(join(ROOT, path), 'utf8');
const DIR = 'scripts/ci/full-ledger';
const jobs = parse(read('.github/workflows/window-migrations-install-before-merge.yml')).jobs;
const JUDGE = 'No path a player waits on got slower on a full-size ledger';

type Reads = Record<string, [pages: number, rows: number]>;
const measured = (functions: Reads) => ({
  pages: Object.values(functions).reduce((n, [pages]) => n + pages, 0),
  rows: Object.values(functions).reduce((n, [, rows]) => n + rows, 0),
  ms: 1,
  functions: Object.fromEntries(
    Object.entries(functions).map(([name, [pages, rows]]) => [
      name,
      { statements: 1, pages, rows, worst: [rows, 'Index Scan on chip_ledger'] },
    ])
  ),
});

/** The real compare, on written measurements. */
function compare(before: object, after: object, accepted = '') {
  const dir = mkdtempSync(join(tmpdir(), 'full-ledger-'));
  try {
    writeFileSync(join(dir, 'before.json'), JSON.stringify(before));
    writeFileSync(join(dir, 'after.json'), JSON.stringify(after));
    writeFileSync(join(dir, 'change.sql'), accepted);
    const run = spawnSync(
      'python3',
      [
        ...['-B', join(ROOT, DIR, 'measure.py'), 'compare'],
        ...[join(dir, 'before.json'), join(dir, 'after.json')],
        ...['--accepted', join(dir, 'change.sql')],
      ],
      { encoding: 'utf8' }
    );
    return { code: run.status, says: run.stdout };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe('the answer', () => {
  // What December 26 measured on production's schema of that night, before and after 20261226023818.
  const addon = { fn_ca_promo_pool_start: [47432, 822220], fn_ca_net_deposits: [0, 0] } as Reads;
  const before = { 'add-on': measured(addon) };
  const slow = { 'add-on': measured({ ...addon, fn_ca_net_deposits: [13345, 16012] }) };

  it('one new read of each history is slower and named, though it is 12 percent of the path', () => {
    const { code, says } = compare(before, slow);
    expect(code).toBe(1);
    expect(says).toMatch(/^SLOWER: add-on\./);
    expect(says).toContain('fn_ca_net_deposits: +13,345 pages');
  });

  it('a new question that an index answers is fine', () => {
    const { code, says } = compare(before, {
      'add-on': measured({ ...addon, fn_ca_net_deposits: [32, 16] }),
    });
    expect([code, says.split(':')[0]]).toEqual([0, 'FINE']);
  });

  it('work that only moved to another function is fine', () => {
    const { code } = compare(
      { 'add-on': measured({ old_name: [9000, 0] }) },
      { 'add-on': measured({ new_name: [9000, 0] }) }
    );
    expect(code).toBe(0);
  });

  it('a path that did not play is could not tell, and never fine', () => {
    for (const [was, now] of [
      [before, { 'add-on': { error: 'ERROR:  refused' } }],
      [{ 'add-on': { error: 'ERROR:  refused' } }, before],
      [{}, before],
      [before, {}],
    ]) {
      const { code, says } = compare(was, now);
      expect([code, says.split(':')[0]]).toEqual([3, 'COULD NOT TELL']);
    }
  });

  it('a slower path is still said when another path could not be told', () => {
    const { code, says } = compare(
      { ...before, rebuy: { error: 'ERROR:  refused' } },
      { ...slow, rebuy: { error: 'ERROR:  refused' } }
    );
    expect(code).toBe(1);
    expect(says).toContain('Also could not tell: rebuy.');
  });

  it('a cost is accepted only by path and with a reason', () => {
    expect(
      compare(before, slow, '-- @full-ledger-cost-ok: add-on: the player asked to see all of it')
        .code
    ).toBe(0);
    expect(compare(before, slow, '-- @full-ledger-cost-ok: add-on: ok').code).toBe(1);
    expect(
      compare(before, slow, '-- @full-ledger-cost-ok: rebuy: the player asked to see all of it')
        .code
    ).toBe(1);
  });
});

/**
 * A MIGRATION WHOSE GUARD READS LIVE ROWS (2026-12-28, #14858). The copy holds production's schema and no rows, so a
 * call that lifts the hold of one named row refuses there by design. The two required rehearsals read the file's own
 * `@rehearsal-schema-only-exempt` line; this check did not, and stayed "could not tell" for a file that can change no
 * path. It reads the line now, and for less: what was not installed was not measured, so a file that brings code of
 * its own is still "could not tell".
 */
describe('a migration that needs a live row', () => {
  const LINE =
    '-- @rehearsal-schema-only-exempt: lifts one live row by name and refuses without it\n';
  const CALLS =
    "BEGIN;\n-- one attempt\nSET LOCAL lock_timeout = '3s';\n" +
    "SELECT public.fn_lift('one', ARRAY['20261125234502_a'], '20261227225832_b');\n" +
    "SELECT public.fn_allow('one', 'shadow', '20261227225832_b');\nCOMMIT;\n";
  const read_ = (sql: string) => {
    const run = spawnSync(
      'python3',
      [
        '-B',
        '-c',
        'import json, sys; sys.path.insert(0, sys.argv[1]); import measure; print(json.dumps(measure.needs_live_rows(sys.stdin.read())))',
        join(ROOT, DIR),
      ],
      { input: sql, encoding: 'utf8' }
    );
    expect(run.status, run.stderr).toBe(0);
    return JSON.parse(run.stdout) as string | null;
  };
  const refused = {
    file: 'lift.sql',
    pages: 0,
    rows: 0,
    ms: 1,
    functions: {},
    error: 'ERROR:  option one is not registered',
    timeout: false,
    production: { cost: 0, worst: [0, ''], functions: {}, unknown: [] as string[] },
  };
  const judge = (install: object) => {
    const dir = mkdtempSync(join(tmpdir(), 'full-ledger-'));
    try {
      const paths = JSON.stringify({ 'add-on': measured({ a: [1, 1] }) });
      writeFileSync(join(dir, 'before.json'), paths);
      writeFileSync(join(dir, 'after.json'), paths);
      writeFileSync(join(dir, 'install.json'), JSON.stringify(install));
      const files = ['before.json', 'after.json', 'install.json'].map((x) => join(dir, x));
      const run = spawnSync('python3', ['-B', join(ROOT, DIR, 'measure.py'), 'compare', ...files], {
        encoding: 'utf8',
      });
      return { code: run.status, says: run.stdout };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };

  it('the line counts for a file of calls alone, and is read as the required rehearsals read it', async () => {
    const { rehearsalSchemaOnlyExemptReason } =
      await import('../scripts/ci/window-queue-rehearsal.mjs');
    expect(read_(LINE + CALLS)).toBe('lifts one live row by name and refuses without it');
    for (const line of [
      LINE,
      '-- @rehearsal-schema-only-exempt: too short\n',
      '--@Rehearsal-Schema-Only-Exempt:   spelled another way, with a reason  \n',
      '-- rehearsal-schema-only-exempt: no at sign, so it declares nothing\n',
      '',
      `-- @rehearsal-schema-only-exempt: short\n${LINE}`,
    ])
      expect(read_(line + CALLS), line).toBe(rehearsalSchemaOnlyExemptReason(line + CALLS));
  });

  it('a file that brings anything of its own is not excused: nobody measured it', () => {
    for (const own of [
      "CREATE FUNCTION public.f() RETURNS integer LANGUAGE sql AS 'SELECT 1';",
      'CREATE INDEX i ON public.chip_ledger (club_id);',
      'DROP INDEX public.i;',
      "UPDATE public.settings SET v = 'x';",
      "DO $$ BEGIN RAISE EXCEPTION 'no'; END $$;",
      'SELECT public.f((SELECT count(*) FROM public.chip_ledger));',
      'SELECT count(*) FROM public.chip_ledger;',
      "SELECT public.f('--'); DROP INDEX public.i; SELECT public.f('\n');",
      "SELECT public.f('a;b'); /* */ DROP INDEX public.i;",
    ])
      expect(read_(LINE + CALLS + own), own).toBeNull();
    expect(read_(`${LINE}BEGIN;\nCOMMIT;`)).toBeNull();
    expect(read_(CALLS)).toBeNull();
  });

  it('declared, it is said to be not installed and does not stop the answer; undeclared, it is could not tell', () => {
    const said = judge({ ...refused, needs_live_rows: 'lifts one live row by name' });
    expect(said.code).toBe(0);
    expect(said.says).toMatch(
      /^NOT INSTALLED {3}install of lift\.sql.*option one is not registered$/m
    );
    expect(said.says).toContain("What those calls read on production's rows is NOT measured.");
    const silent = judge(refused);
    expect([silent.code, silent.says.split(':')[0]]).toEqual([3, 'COULD NOT TELL']);
  });

  it('the line never hides a slow install or one that ran out of time', () => {
    const needs_live_rows = 'lifts one live row by name';
    expect(judge({ ...refused, needs_live_rows, timeout: true }).code).toBe(1);
    expect(
      judge({
        ...refused,
        needs_live_rows,
        production: { ...refused.production, cost: 99_000_000, worst: [99_000_000, 'Seq Scan'] },
      }).code
    ).toBe(1);
    const unknown = { ...refused.production, unknown: ['chip_ledger'] };
    expect(judge({ ...refused, needs_live_rows, production: unknown }).code).toBe(3);
  });

  it('install writes it down only for a file that did not install', () => {
    const source = read(`${DIR}/measure.py`);
    const install = source.slice(source.indexOf('def install('), source.indexOf('def sizes('));
    expect(install.indexOf('needs_live_rows(')).toBeGreaterThan(
      install.indexOf('if run.returncode:')
    );
  });
});

describe('the wiring', () => {
  const judge = jobs.ordinary.steps.find((s: any) => s.name === JUDGE);

  it('runs only for a pull request with a migration, and holds no credential', () => {
    const job = jobs['full-ledger'];
    expect(job.if).toBe("needs.scope.outputs.rehearse == 'true'");
    expect(job.environment).toBeUndefined();
    expect(JSON.stringify(job)).not.toContain('secrets.');
    const checkout = job.steps.find((s: any) => s.uses?.startsWith('actions/checkout@'));
    expect(checkout.with.ref).toBe('${{ github.event.repository.default_branch }}');
    expect(JSON.stringify(job)).toContain(`bash ${DIR}/pull-request.sh`);
  });

  it('a required check refuses slower, and only warns when it could not be told', () => {
    expect(jobs.ordinary.needs).toContain('full-ledger');
    expect(jobs.ordinary.if).toBe(
      "always() && (needs.scope.result != 'success' || needs.scope.outputs.rehearse != 'false')"
    );
    expect(judge.if).toContain('always()');
    expect(judge.env.VERDICT).toBe('${{ needs.full-ledger.outputs.verdict }}');
    const answer = (VERDICT: string) => {
      const run = spawnSync('bash', ['-e', '-c', judge.run.replace(/\$\{\{.*?\}\}/g, 'x')], {
        encoding: 'utf8',
        env: { PATH: process.env.PATH, VERDICT } as NodeJS.ProcessEnv,
      });
      return [run.status, /COULD NOT TELL|SLOWER|none got slower/.exec(run.stdout)?.[0]];
    };
    expect(answer('fine')).toEqual([0, 'none got slower']);
    expect(answer('slower')).toEqual([1, 'SLOWER']);
    expect(answer('unknown')).toEqual([0, 'COULD NOT TELL']);
    expect(answer('')).toEqual([0, 'COULD NOT TELL']);
  });

  it('plays every call a player waits for', () => {
    const { paths } = JSON.parse(read(`${DIR}/paths.json`));
    const calls = paths.map((p: any) => p.call).join('\n');
    for (const door of [
      'atomic_table_buyin',
      'fn_register_for_tournament_request',
      'fn_register_horse_for_tournament',
      'process_tournament_rebuy',
      'fn_process_tournament_horse_addons_batch',
      'fn_ca_retain_hand_submission',
      'fn_ca_commit_hand_submission',
    ])
      expect(calls).toContain(door);
    // The add-on of December 26: the one that pays off a promo.
    expect(paths.some((p: any) => p.ok.includes("close_reason = 'met'"))).toBe(true);
  });

  it('the hand save race runs on every migration, and is proven to need its lock', () => {
    expect(read(`${DIR}/pull-request.sh`)).toContain('race.py');
    expect(read(`${DIR}/selftest.sh`)).toContain('race.py" --without-lock');
    const selfTest = read('.github/workflows/full-ledger-self-test.yml');
    expect(selfTest).toContain(`bash ${DIR}/selftest.sh`);
    expect(selfTest).toContain(`bash ${DIR}/test-pull-request.sh`);
  });
});
