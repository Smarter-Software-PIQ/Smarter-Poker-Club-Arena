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
