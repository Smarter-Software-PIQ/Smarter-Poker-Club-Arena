/**
 * 2026-12-24: the live client asked for terms the database refused, thirteen
 * suites met that refusal, and nothing said that nobody new could get in. A real
 * sign-in, registration or cashier failure now pages and holds the next publish,
 * and a fix always has a way through.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import {
  CORE,
  LANES,
  classifyEntry,
  planRecheck,
} from '../scripts/ci/classify-live-entry-checks.mjs';
import {
  ALERTS,
  FIXES_FILE,
  decide,
  fixesFor,
  openEpisodes,
} from '../scripts/ci/hold-publish-while-entry-is-failing.mjs';
import { recorderEnv } from '../scripts/ci/record-live-entry-verdicts.mjs';
import {
  decide as recorderDecide,
  readVerdict,
} from '../scripts/ci/record-post-deploy-verdict.mjs';

const REFUSED = 'Error: Terms Of Service acceptance failed in production (409).';
let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'entry-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

type Outcome = { status: string; message?: string };
const put = (name: string, value: unknown) =>
  writeFileSync(join(dir, name), typeof value === 'string' ? value : JSON.stringify(value));
const report = (file: string, tests: Record<string, Outcome>, errors: string[] = []) => ({
  errors: errors.map((message) => ({ message })),
  suites: [
    {
      file,
      specs: Object.entries(tests).map(([title, { status, message }]) => ({
        title,
        file,
        tests: [{ status, results: [{ errors: message ? [{ message }] : [] }] }],
      })),
    },
  ],
});
const passing = { status: 'expected' };
/** A complete green run, with one core test replaced when asked. */
function run(lane?: string, at = 0, outcome: Outcome = passing) {
  for (const [name, specs] of Object.entries(CORE) as [string, any[]][])
    for (const [i, spec] of specs.entries())
      put(
        spec.report,
        report(
          spec.file,
          Object.fromEntries(
            spec.titles.map((title: string, n: number) => [
              title,
              name === lane && i === 0 && n === at ? outcome : passing,
            ])
          )
        )
      );
}
const results = () =>
  Object.fromEntries(
    Object.entries(classifyEntry(dir)).map(([lane, v]: [string, any]) => [lane, v.result])
  );
const failed = (message: string) => ({ status: 'unexpected', message });

describe('a player shut out is told apart from a test at fault', () => {
  it('passes three lanes when every core check passed', () => {
    run();
    expect(results()).toEqual({
      'sign-in': 'success',
      registration: 'success',
      cashier: 'success',
    });
    expect(planRecheck(dir)).toBeNull();
  });

  it.each(LANES)('a product failure in %s fails that lane and no other', (lane) => {
    run(lane, 0, failed('Error: expect(locator).toBeVisible() failed'));
    const got = results();
    expect(got[lane]).toBe('failure');
    expect(Object.values(got).filter((r) => r === 'failure')).toHaveLength(1);
  });

  it('reads the December 24 lockout, where no test exists to report it', () => {
    run();
    put('stats.json', { errors: [{ message: `${REFUSED}\n    at x` }], suites: [] });
    expect(results()['sign-in'], 'one refusal alone could be a blip').toBe('non-verdict');
    put('lobby.json', { errors: [{ message: REFUSED }], suites: [] });
    expect(results()['sign-in']).toBe('failure');
    expect(classifyEntry(dir)['sign-in'].detail[0]).toContain('2 suites were refused at the door');
  });

  it.each([
    'Error: direct Supabase login failed [HTTP 400] (Invalid login credentials)',
    'Error: PRODUCTION_LACKS_FIXTURE tournament: none open',
    'Error: page.goto: net::ERR_NAME_NOT_RESOLVED at https://smarter.poker',
    'Error: Terms Of Service acceptance failed in production (401).',
  ])('the test account, fixture or runner is never the product: %s', (message) => {
    run('cashier', 0, failed(message));
    put('stats.json', { errors: [{ message }], suites: [] });
    put('lobby.json', { errors: [{ message }], suites: [] });
    const got = results();
    expect(got.cashier).toBe('non-verdict');
    expect(got['sign-in']).toBe('non-verdict');
  });

  it('a check that did not run, or whose release changed under it, says nothing either way', () => {
    expect(results()).toEqual({
      'sign-in': 'non-verdict',
      registration: 'non-verdict',
      cashier: 'non-verdict',
    });
    run('cashier', 0, failed('Error: x'));
    put('superseded-non-verdicts.txt', 'cashier.json\n');
    expect(results().cashier).toBe('non-verdict');
    run('registration', 0, { status: 'skipped' });
    run('registration', 1, { status: 'skipped' });
    expect(results().registration).toBe('success');
  });

  it('looks once more before it holds, and only a proven pass clears it', () => {
    run('cashier', 2, failed('Error: slow'));
    const [spec] = CORE.cashier as any[];
    const title = spec.titles[2];
    expect(planRecheck(dir)).toEqual({
      files: [`tests/e2e/${spec.file}`],
      grep: expect.stringContaining('reads Transaction History'),
    });
    put('entry-recheck.json', report(spec.file, { [title]: failed('Error: slow') }));
    expect(results().cashier).toBe('failure');
    put('entry-recheck.json', { errors: [{ message: 'no browser' }], suites: [] });
    expect(results().cashier, 'a second look that never ran').toBe('failure');
    put('entry-recheck.json', report(spec.file, { [title]: passing }));
    expect(results().cashier).toBe('non-verdict');
  });

  it('names only tests that exist', () => {
    for (const spec of Object.values(CORE).flat() as any[]) {
      const source = readFileSync(`tests/e2e/${spec.file}`, 'utf8');
      for (const title of spec.titles) expect(source, spec.file).toContain(title);
    }
  });
});

describe('the answer reaches Production Alerts', () => {
  const env = {
    ENTRY_WINDOW_CERTIFIED: 'true',
    WORKFLOW_LABEL: 'Post-Deploy E2E',
    ALERT_SOURCE: 'club-arena.post-deploy-e2e',
    ALERT_SEVERITY: 'critical',
    RUN_ID: '51561183494',
    HEAD_SHA: 'a'.repeat(40),
    ENTRY_DETAIL: JSON.stringify({ 'sign-in': [REFUSED] }),
  };
  const outcome = (lane: string, result: string, previous?: object, history?: object): any =>
    recorderDecide(readVerdict({ ...env, ...recorderEnv(lane, result, env) }), previous, history);

  it('a failure fires critical on its own alert and says what broke and how to publish a fix', () => {
    const fired = outcome('sign-in', 'failure');
    expect([fired.action, fired.severity]).toEqual(['fire', 'critical']);
    expect(fired.payload.description).toContain(REFUSED);
    expect(fired.payload.description).toContain(FIXES_FILE);
    expect(recorderEnv('sign-in', 'failure', env).ALERT_NAME).toBe(ALERTS['sign-in']);
    expect(new Set(Object.values(ALERTS)).size).toBe(3);
  });

  it.each(['false', '', undefined])(
    'keeps failures and refuses recovery on an unverified window %s',
    (certified) => {
      const changed = { ...env, ENTRY_WINDOW_CERTIFIED: certified };
      for (const lane of ['sign-in', 'registration', 'cashier']) {
        expect(recorderEnv(lane, 'success', changed).NON_VERDICT_LANES).not.toBe('');
        expect(recorderEnv(lane, 'failure', changed).LANES).toMatch(/^failure[|]/);
        expect(recorderEnv(lane, 'failure', changed).NON_VERDICT_LANES).toBe('');
      }
    }
  );

  it('only a pass resolves it: a non-verdict neither fires nor closes', () => {
    const open = {
      event_key: 'k',
      status: 'firing',
      investigation_status: 'new',
      delivery_count: 1,
      head_sha: env.HEAD_SHA,
    };
    const history = {
      failedReleases: [{ head_sha: env.HEAD_SHA, delivery_count: 1 }],
      relate: () => 'same',
    };
    expect(outcome('cashier', 'non-verdict', open, history).action).toBe('none');
    expect(outcome('cashier', 'success', open, history).action).toBe('resolve');
    expect(() => recorderEnv('cashier', '', env)).toThrow('no answer');
  });

  it('an ordinary verdict keeps its warning severity', () => {
    const ordinary = readVerdict({
      ...env,
      ALERT_SEVERITY: '',
      ALERT_NAME: 'X',
      LANES: 'failure|a',
    });
    expect((recorderDecide(ordinary, undefined) as any).severity).toBe('warning');
  });
});

describe('the hold never blocks its own cure', () => {
  const [bad, stillBad] = ['b'.repeat(40), 'c'.repeat(40)];
  const list = (...fixes: [string, string][]) =>
    JSON.stringify({ fixes: fixes.map(([lane, id]) => ({ lane, id, fixes: 'what it changes' })) });
  const at = (lists: Record<string, string | null>) => (sha: string) => {
    if (!(sha in lists)) throw new Error('unreadable');
    return lists[sha];
  };
  const episode = (lane = 'cashier', ...failedReleases: (string | null)[]) => [
    { lane, failedReleases: failedReleases.length ? failedReleases : [bad] },
  ];

  it('publishes freely when nothing is failing', () => {
    expect(decide([], list(), at({}))).toEqual({ held: [], passing: [] });
  });

  it('holds unrelated work', () => {
    expect(decide(episode(), list(), at({ [bad]: list() })).held).toHaveLength(1);
    // A fix for something else, or one the failing release already had, is no fix for this.
    expect(
      decide(episode(), list(['sign-in', 'other-one']), at({ [bad]: list() })).held
    ).toHaveLength(1);
    const old = list(['cashier', 'old-fix']);
    expect(decide(episode(), old, at({ [bad]: old })).held).toHaveLength(1);
  });

  it('lets the fix through, and everything merged after it', () => {
    const mine = list(['cashier', 'old-fix'], ['cashier', 'reads-again']);
    const verdict = decide(episode(), mine, at({ [bad]: list(['cashier', 'old-fix']) }));
    expect(verdict.held).toEqual([]);
    expect(verdict.passing[0].fixes).toEqual(['reads-again']);
    expect(
      decide(episode(), mine, at({ [bad]: null })).held,
      'a release from before the file'
    ).toEqual([]);
  });

  it('holds again when the fix went live and the check still fails, until a new fix names itself', () => {
    const first = list(['cashier', 'try-one']);
    const lists = at({ [bad]: list(), [stillBad]: first });
    expect(decide(episode('cashier', bad, stillBad), first, lists).held).toHaveLength(1);
    const second = list(['cashier', 'try-one'], ['cashier', 'try-two']);
    expect(decide(episode('cashier', bad, stillBad), second, lists).held).toEqual([]);
  });

  it('two broken lanes need two fixes', () => {
    const both = [...episode('cashier'), ...episode('sign-in')];
    const lists = at({ [bad]: list() });
    expect(decide(both, list(['cashier', 'fix-one']), lists).held.map((h: any) => h.lane)).toEqual([
      'sign-in',
    ]);
    expect(decide(both, list(['cashier', 'fix-one'], ['sign-in', 'fix-two']), lists).held).toEqual(
      []
    );
  });

  it('refuses when it cannot tell which release failed, or what it had', () => {
    expect(() => decide(episode('cashier', null), list(['cashier', 'fix-one']), at({}))).toThrow();
    expect(() => decide(episode(), list(['cashier', 'fix-one']), at({}))).toThrow('unreadable');
  });

  it('reads only open alerts of these three names, with every release each failed on', async () => {
    const asked: any[] = [];
    const episodes = await openEpisodes({
      query: async (sql: string, values: unknown[]) => {
        asked.push({ sql, values });
        return {
          rows: [{ alertname: ALERTS.cashier, head_sha: bad, failed_releases: [bad, stillBad] }],
        };
      },
    });
    expect(episodes).toEqual([{ lane: 'cashier', failedReleases: [bad, stillBad] }]);
    expect(asked[0].values[1]).toEqual(Object.values(ALERTS));
    expect(asked[0].sql).toMatch(/status = 'firing'/);
    expect(asked[0].sql).not.toMatch(/\b(?:INSERT|UPDATE|DELETE)\b/);
  });

  it('the committed list is readable and every entry is usable', () => {
    const source = readFileSync(FIXES_FILE, 'utf8');
    for (const lane of LANES) expect(() => fixesFor(source, lane)).not.toThrow();
    expect(() => fixesFor(list(['lobby', 'fix-one']), 'cashier')).toThrow('known lane');
    expect(() => fixesFor(list(['cashier', 'x-1'], ['sign-in', 'x-1']), 'cashier')).toThrow(
      'twice'
    );
  });
});

describe('the wiring', () => {
  const workflow = (name: string) => parse(readFileSync(`.github/workflows/${name}`, 'utf8'));

  it('the hold is asked before the origin key exists, and nothing lets it pass on failure', () => {
    const { steps } = workflow('publish-club-arena-transaction.yml').jobs['publish-to-origin'];
    const at = (name: string) => steps.findIndex((step: any) => step.name === name);
    const hold = at('Hold unrelated work while a live entry check is failing');
    expect(hold).toBeGreaterThan(at('Install locked payout publication driver'));
    expect(hold).toBeLessThan(at('Install the origin key and pin the host key'));
    expect(steps[hold].if).toBeUndefined();
    expect(steps[hold]['continue-on-error']).toBeUndefined();
    expect(steps[hold].run).toBe(
      'timeout 90s node scripts/ci/hold-publish-while-entry-is-failing.mjs'
    );
  });

  it('the verdict is read after the second look, and recorded without waiting for other lanes', () => {
    const { jobs } = workflow('post-deploy-e2e.yml');
    const { steps, outputs } = jobs['production-e2e'];
    const names = steps.map((step: any) => step.name);
    expect(names.indexOf('Look once more at a failed registration or cashier check')).toBeLessThan(
      steps.findIndex((step: any) => step.id === 'entry_checks')
    );
    expect(steps.findIndex((step: any) => step.id === 'entry_checks')).toBeLessThan(
      steps.findIndex((step: any) => step.id === 'account_cleanup')
    );
    for (const lane of LANES)
      expect(outputs[`entry_${lane.replace('-', '_')}`]).toBe(
        `\${{ steps.entry_checks.outputs.${lane.replace('-', '_')} }}`
      );
    expect(jobs['live-entry-verdict'].needs).toEqual(['publication-gate', 'production-e2e']);
    expect(jobs['live-entry-verdict'].steps.at(-1).env.ALERT_SEVERITY).toBe('critical');
  });

  it('agents can read how to get a fix out', () => {
    expect(readFileSync('PUBLISHING.md', 'utf8')).toContain('## When a live entry check fails');
  });
});
