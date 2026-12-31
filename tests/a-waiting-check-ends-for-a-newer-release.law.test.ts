/**
 * A WAITING PRODUCTION CHECK ENDS FOR A NEWER RELEASE'S CHECK (2026-12-30).
 *
 * Post-Deploy E2E runs one at a time. 24 publication checks were waiting at 5:17 PM Chicago, 22 of them for
 * releases already replaced or for pushes that never had a job, and each still took two to three minutes to
 * find that out. A run now ends them as the last thing it does. What it may never do is leave a release without a check:
 * the newest proven one always stays, and so does anything it cannot place.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import {
  checkOf,
  publisherOutcome,
  replacedChecks,
} from '../scripts/ci/retire-replaced-production-checks.mjs';

const REPO = 'Smarter-Software-PIQ/Smarter-Poker-Club-Arena';
const sha = (digit: number) => String(digit).repeat(40);
const run = (id: number, title: string, event = 'workflow_run', more = {}) => ({
  id,
  display_title: `Post-Deploy E2E ${sha(1)}${title}`,
  event,
  status: 'pending',
  head_branch: 'main',
  // The id says the order the runs were made in.
  created_at: new Date(Date.UTC(2026, 11, 30) + id * 60_000).toISOString(),
  ...more,
});
const HERO = 'run-hero-celebration-proof';
const TABLE = 'run-desktop-table-layout-proof';

describe('the browser queue', () => {
  const outcomes: Record<string, string> = {};
  const ended = async (waiting: ReturnType<typeof run>[], self = 1) =>
    (
      await replacedChecks({
        waiting,
        self,
        queue: 'browser',
        outcome: async (id: string) => {
          if (!outcomes[id]) throw new Error('unreadable');
          return outcomes[id];
        },
        served: async () => null,
        forward: async () => false,
      })
    ).map((check: { id: number }) => check.id);
  Object.assign(outcomes, {
    91: 'proven',
    92: 'proven',
    93: 'released',
    94: 'nothing',
    95: 'keep',
  });

  it('keeps the newest proven check and ends the older ones it speaks for', async () => {
    const waiting = [run(10, ' publisher 91'), run(11, ' publisher 93'), run(12, ' publisher 92')];
    expect(await ended(waiting)).toEqual([11, 10]);
  });

  it('a newer check that proves nothing never ends an older one', async () => {
    for (const newer of ['93', '94', '95', '99'])
      expect(await ended([run(10, ' publisher 91'), run(12, ` publisher ${newer}`)])).not.toContain(
        10
      );
  });

  it('ends a check whose publisher never had a job, whatever waits', async () => {
    expect(await ended([run(10, ' publisher 94')])).toEqual([10]);
  });

  it('keeps a failed publisher, an unreadable one, itself, and every run that is not a waiting publication', async () => {
    const newest = run(50, ' publisher 92');
    const kept = [
      run(10, ' publisher 95'),
      run(11, ' publisher 99'),
      run(12, ' publisher 91', 'workflow_run', { status: 'in_progress' }),
      run(13, ` ${'a'.repeat(32)}`, 'repository_dispatch'),
      run(14, '', 'repository_dispatch'),
      run(15, ' publisher 91', 'repository_dispatch'),
      run(16, ` ${HERO} ${sha(2)}`, 'repository_dispatch'),
      run(17, ' publisher 91', 'workflow_run', { head_branch: 'x' }),
      run(18, ' publisher 91', 'workflow_run', { created_at: 'never' }),
      run(19, ' publisher 91'),
    ];
    expect(await ended([...kept, newest], 19)).toEqual([]);
  });
});

describe('the queue of the two scoped proofs', () => {
  // Main is 2 -> 3 -> 4 -> 5, and players are on 4.
  const forward = async (from: string, to: string) => from < to;
  const ended = async (waiting: ReturnType<typeof run>[], served = sha(4), ahead = forward) =>
    (
      await replacedChecks({
        waiting,
        self: 1,
        queue: 'scoped',
        outcome: async () => 'proven',
        served: async () => served,
        forward: ahead,
      })
    ).map((check: { id: number }) => check.id);
  const proof = (id: number, kind: string, client: string) =>
    run(id, ` ${kind} ${client}`, 'repository_dispatch');

  it('ends an overtaken proof only for a newer proof of the same kind', async () => {
    const waiting = [proof(10, HERO, sha(2)), proof(11, TABLE, sha(2)), proof(12, HERO, sha(4))];
    expect(await ended(waiting)).toEqual([10]);
  });

  it('keeps the proof of the client players are on, and all of them when that cannot be read', async () => {
    const waiting = [proof(10, HERO, sha(2)), proof(11, HERO, sha(4)), proof(12, HERO, sha(5))];
    expect(await ended(waiting)).toEqual([10]);
    expect(await ended(waiting, '')).toEqual([]);
    const unreadable = async () => {
      throw new Error('unreadable');
    };
    expect(await ended(waiting, sha(4), unreadable)).toEqual([]);
  });

  it('never ends a publication check: that queue is not held', async () => {
    expect(await ended([run(10, ' publisher 91'), run(12, ' publisher 92')])).toEqual([]);
  });
});

describe('what a publisher run proves', () => {
  const publisher = (more = {}) => ({
    path: '.github/workflows/publish-club-arena.yml',
    head_branch: 'main',
    event: 'push',
    status: 'completed',
    conclusion: 'success',
    run_attempt: 1,
    repository: { full_name: REPO },
    head_repository: { full_name: REPO },
    ...more,
  });
  const jobs = (...list: object[]) => ({ total_count: list.length, jobs: list });
  const job = (key: string, name: string, conclusion = 'success') => ({
    name: `client-publication / production / ${key}`,
    conclusion: 'success',
    steps: [{ name, status: 'completed', conclusion }],
  });
  const VERIFIED = 'Verify the origin serves this bundle';
  const answer = (source: object, payload: object) => publisherOutcome(source, payload, REPO);

  it('a verified origin or a recorded retention is proven; a stand-down is only released', () => {
    expect(answer(publisher(), jobs(job('publish-to-origin', VERIFIED)))).toBe('proven');
    expect(
      answer(publisher(), jobs(job('retain-runtime', 'Record qualified retained runtime')))
    ).toBe('proven');
    expect(answer(publisher(), jobs(job('publish-to-origin', VERIFIED, 'skipped')))).toBe(
      'released'
    );
  });

  it('cancelled before one job is nothing; cancelled later, failed, undone or partly read is kept', () => {
    expect(answer(publisher({ conclusion: 'cancelled' }), jobs())).toBe('nothing');
    const good = jobs(job('publish-to-origin', VERIFIED));
    for (const more of [
      { conclusion: 'cancelled' },
      { conclusion: 'failure' },
      { event: 'repository_dispatch' }, // an undo
      { status: 'in_progress' },
      { head_repository: { full_name: 'someone/else' } },
    ])
      expect(answer(publisher(more), good), JSON.stringify(more)).toBe('keep');
    expect(answer(publisher(), { ...good, total_count: 2 })).toBe('keep');
    expect(answer(publisher({ conclusion: 'cancelled', run_attempt: 2 }), jobs())).toBe('keep');
  });
});

describe('post-deploy-e2e.yml', () => {
  const workflow = parse(readFileSync('.github/workflows/post-deploy-e2e.yml', 'utf8'));
  const { jobs } = workflow;
  /** Evaluates the two real expressions for one event. */
  const evaluate = (text: string, github: object) =>
    text.replace(/\$\{\{([\s\S]*?)\}\}/g, (_, expression) =>
      String(
        Function(
          'github',
          'format',
          `return (${expression.replace(/github(?:\.\w+)+/g, (path: string) => path.replaceAll('.', '?.'))})`
        )(github, (form: string, ...values: unknown[]) =>
          form.replace(/\{(\d)\}/g, (_match, index) => String(values[Number(index)]))
        )
      )
    );
  const event = (name: string, action = '', payload = {}) => ({
    event_name: name,
    sha: sha(1),
    event: { action, client_payload: payload, workflow_run: { id: 52859461052 } },
  });

  it('names every run so that the reader knows it, and leaves the engine certificate its exact title', () => {
    const title = (github: object) => evaluate(workflow['run-name'], github);
    const named = (github: { event_name: string }) =>
      checkOf({ display_title: title(github), event: github.event_name });
    expect(named(event('workflow_run', 'completed'))).toEqual({
      queue: 'browser',
      publisher: '52859461052',
    });
    for (const kind of [HERO, TABLE])
      expect(named(event('repository_dispatch', kind, { client_sha: sha(3) }))).toEqual({
        queue: 'scoped',
        kind,
        client: sha(3),
      });
    const nonce = 'b'.repeat(32);
    const engine = { engine_sha: sha(7), intent_nonce: nonce };
    expect(title(event('repository_dispatch', 'run-post-deploy-e2e', engine))).toBe(
      `Post-Deploy E2E ${sha(7)} ${nonce}`
    );
    expect(named(event('repository_dispatch', 'run-post-deploy-e2e', engine))).toBeNull();
  });

  it('asks only about the queue this run holds', () => {
    const env = jobs['retire-replaced-checks'].steps.at(-1).env;
    for (const [github, queue, group] of [
      [event('workflow_run'), 'browser', 'club-arena-browser-checks'],
      [event('repository_dispatch', 'run-post-deploy-e2e'), 'browser', 'club-arena-browser-checks'],
      [event('repository_dispatch', HERO), 'scoped', 'club-arena-scoped-checks'],
      [event('repository_dispatch', TABLE), 'scoped', 'club-arena-scoped-checks'],
    ] as const) {
      expect(evaluate(env.QUEUE, github)).toBe(queue);
      expect(evaluate(workflow.concurrency.group, github)).toBe(group);
    }
  });

  it('two runs can never open one production account at once, whatever queue each waits in', () => {
    // The queue orders runs; the account locks are the jobs' own. A renamed queue drains beside
    // the old one, and the hero and desktop table proofs have always had a queue of their own.
    const opensAnAccount = [
      'production-e2e',
      'live-table-e2e',
      'club-channel-lifecycle-e2e',
      'hero-celebration-proof',
      'desktop-table-layout-proof',
      'private-record-client-proof',
      'stats-pagination-proof',
      'plo-lightning-lifecycle-proof',
    ];
    for (const name of opensAnAccount) {
      expect(jobs[name].concurrency?.group, name).toBeTruthy();
      expect(jobs[name].concurrency['cancel-in-progress'], name).toBe(false);
    }
    // The four shards hold no lock: they start only for a run whose client job is running.
    expect(jobs['production-e2e-sweep-shard'].needs).toContain('sweep-consumer');
  });

  it('no check waits for it, it cannot fail a run, and it runs the code of main', () => {
    const job = jobs['retire-replaced-checks'];
    // The last thing a run does while it holds the queue, whatever its checks said.
    expect(job.needs).toBe('record-production-check-outcomes');
    expect(job.if).toBe('!cancelled()');
    expect(job['continue-on-error']).toBe(true);
    expect(job.permissions).toEqual({ contents: 'read', actions: 'write' });
    expect(job.steps[0].with.ref).toBeUndefined();
    for (const [name, other] of Object.entries<{ needs?: string | string[] }>(jobs))
      if (name !== 'stood-down-is-not-green')
        expect([other.needs ?? []].flat(), name).not.toContain('retire-replaced-checks');
  });
});
