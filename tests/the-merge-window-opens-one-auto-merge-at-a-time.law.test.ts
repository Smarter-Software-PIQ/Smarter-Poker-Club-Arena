/**
 * LAW: THE MERGE WINDOW OPENS ONE AUTO-MERGE AT A TIME (2026-12-25).
 *
 * At 4:15 AM CST on 2026-12-25 the window's keeper turned nine armed pull
 * requests green in eight seconds. GitHub merged them as the greens arrived,
 * the merges overlapped, and three (#14380, #14397, #14401) found main moved
 * under them: GitHub switched their auto-merge off ("Base branch was modified",
 * parent_mismatch) and told nobody. #14397 missed two windows. 19 pull requests
 * in two weeks, every one within 33 s of a window opening.
 *
 * GitHub below is a small model with that one behaviour: a green on an armed
 * pull request starts a merge that takes MERGE_MS, and a merge that finds main
 * changed since it started is dropped.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import {
  ghRunner,
  passClean,
  passLimit,
  publish,
  RELEASES_BUDGET_MS,
} from '../scripts/ci/migration-merge-window.mjs';
import {
  RELEASE_POLLS,
  RELEASE_SETTLE_MS,
  releaseOutcome,
  releasesAutoMerge,
  RELEASE_POLL_MS,
  TURN_READ_GAP_MS,
  TURN_READS,
  turnVerdict,
  waitForTurn,
} from '../scripts/ci/one-merge-at-a-time.mjs';

const CONTEXT = 'Migration merge window';
const OPEN = Date.parse('2026-12-25T10:15:00Z'); // 4:15 AM CST
const CLOSE = Date.parse('2026-12-25T10:22:00Z');
const MERGE_MS = 3_000;
const WRITE_MS = 800;
const READ_MS = 400;

type Pull = {
  number: number;
  armed: boolean;
  state: 'OPEN' | 'MERGED' | 'CLOSED';
  window: 'FAILURE' | 'SUCCESS';
  greenAt: number;
  otherChecksGreen: boolean;
  merge: { base: number; done: number } | null;
  dropped: boolean;
};

const real = { exec: ghRunner.exec, pause: ghRunner.pause };
let clock = OPEN;
let base = 0;
let pulls: Pull[] = [];
let writes: { number: number; state: string; at: number }[] = [];
let logs: string[] = [];
let onTick: () => void = () => {};
let readFails = false;

const pull = (number: number, over: Partial<Pull> = {}): Pull => ({
  number,
  armed: true,
  state: 'OPEN',
  window: 'FAILURE',
  greenAt: 0,
  otherChecksGreen: true,
  merge: null,
  dropped: false,
  ...over,
});
const sha = (number: number) => `${number}`.padStart(40, '0');

function advance(ms: number) {
  const end = clock + ms;
  for (;;) {
    const next = pulls
      .filter((p) => p.merge && p.merge.done <= end)
      .sort((a, b) => a.merge!.done - b.merge!.done)[0];
    if (!next) break;
    if (next.merge!.base === base) {
      next.state = 'MERGED';
      base += 1;
    } else {
      next.armed = false; // parent_mismatch
      next.dropped = true;
    }
    next.merge = null;
  }
  clock = end;
  onTick();
}

function green(p: Pull) {
  p.window = 'SUCCESS';
  p.greenAt = clock;
  if (p.armed && p.otherChecksGreen) p.merge = { base, done: clock + MERGE_MS };
}

beforeEach(() => {
  clock = OPEN;
  base = 0;
  pulls = [];
  writes = [];
  logs = [];
  onTick = () => {};
  readFails = false;
  ghRunner.pause = (ms: number) => advance(ms);
  ghRunner.exec = ((args: string[]) => {
    if (args.includes('POST')) {
      advance(WRITE_MS);
      const p = pulls.find((x) => args.some((a) => a.endsWith(`/statuses/${sha(x.number)}`)))!;
      const state = args.find((a) => a.startsWith('state='))!.slice(6);
      writes.push({ number: p.number, state, at: clock });
      if (state === 'success') green(p);
      else p.window = 'FAILURE';
      return '{}';
    }
    advance(READ_MS);
    if (readFails) throw new Error('gh: HTTP 502');
    const number = Number(args.find((a) => a.startsWith('number='))?.slice(7));
    const auto = (p: Pull) => (p.armed && p.state === 'OPEN' ? { enabledAt: 'x' } : null);
    const repository = number
      ? {
          pullRequest: pulls
            .filter((p) => p.number === number)
            .map((p) => ({ state: p.state, autoMergeRequest: auto(p) }))[0],
        }
      : {
          pullRequests: {
            nodes: pulls
              .filter((p) => p.state === 'OPEN')
              .map((p) => ({
                number: p.number,
                autoMergeRequest: auto(p),
                commits: {
                  nodes: [
                    {
                      commit: {
                        status: {
                          context: {
                            state: p.window,
                            createdAt: new Date(p.greenAt).toISOString(),
                          },
                        },
                      },
                    },
                  ],
                },
              })),
          },
        };
    return JSON.stringify({ data: { repository } });
  }) as typeof ghRunner.exec;
});
afterEach(() => {
  ghRunner.exec = real.exec;
  ghRunner.pause = real.pause;
});

/** One keeper pass over what it read before the minute. */
function pass(
  numbers = pulls.map((p) => p.number),
  { single = false, deadline = Infinity, clashing = 0 } = {}
) {
  const prepared = numbers.map((number) => {
    const p = pulls.find((x) => x.number === number)!;
    return {
      pr: {
        number,
        isDraft: false,
        updatedAt: '2026-12-25T06:00:00Z',
        headRefOid: sha(number),
        baseRefName: 'main',
        body: '',
        autoMergeRequest: p.armed ? { enabledAt: 'x' } : null,
        labels: { nodes: [] },
        commits: {
          nodes: [
            {
              commit: {
                status: { contexts: [{ context: CONTEXT, state: p.window, description: 'held' }] },
              },
            },
          ],
        },
      },
      files: [
        {
          path: `supabase/migrations/202612250000${String(number).slice(-2)}_m${number}.sql`,
          changeType: 'ADDED',
          // A table the poker engine reads: only such a migration waits for the window.
          sql: 'BEGIN;\nALTER TABLE public.table_seats ADD COLUMN IF NOT EXISTS a int;\nCOMMIT;\n',
        },
      ],
      error: null,
    };
  }) as unknown[] & { single?: boolean; baseMigrations?: string[] };
  prepared.single = single;
  prepared.baseMigrations = clashing
    ? [`supabase/migrations/202612250000${String(clashing).slice(-2)}_on_main.sql`]
    : [];
  return publish(prepared, {
    repo: 'o/r',
    now: () => clock,
    cadence: 'three-hourly',
    log: (line: string) => void logs.push(line),
    deadline,
  }) as { number: number; state: string; changed: boolean; writeFailed: boolean }[];
}

const NINE = [14170, 14377, 14380, 14381, 14392, 14394, 14397, 14400, 14401];

describe('the merge window opens one auto-merge at a time', () => {
  it('the model drops merges that overlap, as GitHub did on 2026-12-25', () => {
    pulls = NINE.map((n) => pull(n));
    for (const p of pulls) {
      advance(WRITE_MS);
      green(p);
    }
    advance(60_000);
    expect(pulls.filter((p) => p.dropped).length).toBeGreaterThan(0);
  });

  it('merges all nine pull requests of that window and drops none', () => {
    pulls = NINE.map((n) => pull(n));
    pass();
    expect(pulls.filter((p) => p.dropped)).toEqual([]);
    expect(pulls.every((p) => p.state === 'MERGED')).toBe(true);
    expect(clock - OPEN).toBeLessThan(60_000); // inside the first minute of a 12-minute window
  });

  it('an unarmed pull request opens after the armed ones, so a hand merge cannot cut in', () => {
    pulls = [pull(14399, { armed: false }), pull(14397), pull(14394)];
    pass();
    expect(writes.map((w) => w.number)).toEqual([14397, 14394, 14399]);
  });

  it('one whose other checks are not green costs a bounded wait and stops nobody', () => {
    pulls = [pull(14402, { otherChecksGreen: false }), pull(14397)];
    pass();
    expect(pulls[0]).toMatchObject({ state: 'OPEN', armed: true, window: 'SUCCESS' });
    expect(pulls[1].state).toBe('MERGED');
    expect(clock - OPEN).toBeLessThan(RELEASE_POLLS * 2_000 + 10_000);
  });

  it('a wait that reaches the close leaves the rest held', () => {
    clock = CLOSE - 5_000;
    pulls = [pull(14402, { otherChecksGreen: false }), pull(14397)];
    pass();
    expect(pulls[1].window).toBe('FAILURE');
    expect(writes.filter((w) => w.state === 'success').every((w) => w.at < CLOSE)).toBe(true);
  });

  it('a wait never outlives the pass deadline', () => {
    pulls = [pull(14402, { otherChecksGreen: false }), pull(14397)];
    const out = pass(undefined, { deadline: OPEN + 4_000 });
    expect(clock).toBeLessThan(OPEN + 7_000);
    expect(passClean(out)).toBe(false); // #14397 is left for the next pass
  });

  it('closes what must close before it opens anything', () => {
    clock = CLOSE - 30_000;
    // Its migration clashes with main's now, so its green must go.
    pulls = [pull(14402), pull(14300, { armed: false, window: 'SUCCESS' })];
    pass(undefined, { clashing: 14300 });
    expect(writes.map((w) => [w.number, w.state])).toEqual([
      [14300, 'failure'],
      [14402, 'success'],
    ]);
  });

  it('opens nothing more once its share of the minute is spent; the next pass does', () => {
    pulls = Array.from({ length: 14 }, (_, i) => pull(14300 + i));
    passLimit.releasesUntil = OPEN + RELEASES_BUDGET_MS;
    try {
      const out = pass();
      expect(clock - OPEN).toBeLessThan(60_000);
      expect(passClean(out)).toBe(false);
      expect(pulls.some((p) => p.window === 'FAILURE')).toBe(true);
      passLimit.releasesUntil = Infinity;
      pass(pulls.filter((p) => p.state === 'OPEN').map((p) => p.number));
    } finally {
      passLimit.releasesUntil = Infinity;
    }
    expect(pulls.every((p) => p.state === 'MERGED')).toBe(true);
  });

  it('no wait outlives the settling minute between two pull requests that share a function', () => {
    const read = 2_000; // measured against GitHub on 2026-12-25
    expect(RELEASES_BUDGET_MS + RELEASE_POLLS * (RELEASE_POLL_MS + read / 4)).toBeLessThan(60_000);
    expect(TURN_READS * (TURN_READ_GAP_MS + read)).toBeLessThan(60_000);
  });

  it('closing waits for nothing', () => {
    clock = CLOSE;
    pulls = NINE.map((n) => pull(n, { window: 'SUCCESS' }));
    pass();
    expect(writes.length).toBe(9);
    expect(clock - CLOSE).toBe(9 * WRITE_MS);
  });

  it('says so when auto-merge goes off anyway, and arms nothing', () => {
    pulls = [pull(14397)];
    onTick = () => {
      if (pulls[0].merge) base += 1; // somebody merges by hand at that second
      onTick = () => {};
    };
    pulls[0].merge = null;
    const exec = ghRunner.exec;
    ghRunner.exec = ((args: string[]) => {
      const out = exec(args);
      if (args.includes('POST')) base += 1;
      return out;
    }) as typeof ghRunner.exec;
    pass();
    expect(pulls[0].dropped).toBe(true);
    expect(pulls[0].armed).toBe(false);
    expect(logs.join('\n')).toContain('Auto-merge went off on #14397');
  });
});

describe('the keeper of one pull request takes its turn', () => {
  it('waits while the shared keeper is merging another, then opens its own', () => {
    pulls = [pull(14394), pull(14397)];
    green(pulls[0]);
    pass([14397], { single: true });
    expect(pulls.map((p) => p.state)).toEqual(['MERGED', 'MERGED']);
  });

  it('writes nothing when the shared keeper opened it during the wait', () => {
    pulls = [pull(14397)];
    onTick = () => {
      if (pulls[0].window === 'FAILURE') green(pulls[0]);
    };
    const out = pass([14397], { single: true });
    expect(writes).toEqual([]);
    expect(passClean(out)).toBe(true);
  });

  it('never opens on reads that fail; the next pass tries again', () => {
    pulls = [pull(14397)];
    readFails = true;
    const out = pass([14397], { single: true });
    expect(writes).toEqual([]);
    expect(passClean(out)).toBe(false);
  });

  it('a wait that reaches the close writes no green', () => {
    clock = CLOSE - 2_000;
    pulls = [pull(14397)];
    pass([14397], { single: true });
    expect(writes.filter((w) => w.state === 'success')).toEqual([]);
  });
});

describe('the decisions', () => {
  const pr = { autoMergeRequest: { enabledAt: 'x' }, baseRefName: 'main', isDraft: false };
  const held = { state: 'FAILURE' };
  it('only a held, armed, ready pull request into main turning green is a release', () => {
    expect(releasesAutoMerge({ pr, current: held, state: 'success' })).toBe(true);
    for (const [name, input] of Object.entries({
      'not armed (nobody armed it, or somebody disabled it)': {
        pr: { ...pr, autoMergeRequest: null },
        current: held,
        state: 'success',
      },
      draft: { pr: { ...pr, isDraft: true }, current: held, state: 'success' },
      'another base': { pr: { ...pr, baseRefName: 'feature' }, current: held, state: 'success' },
      'stays held': { pr, current: held, state: 'failure' },
      'already green': { pr, current: { state: 'SUCCESS' }, state: 'success' },
      'first status of a new head': { pr, current: null, state: 'success' },
    }))
      expect(releasesAutoMerge(input), name).toBe(false);
  });

  it('a drop is only an answered read: open, with auto-merge off', () => {
    expect(releaseOutcome({ state: 'OPEN', autoMergeRequest: null })).toBe('dropped');
    expect(releaseOutcome({ state: 'OPEN', autoMergeRequest: { enabledAt: 'x' } })).toBe('waiting');
    expect(releaseOutcome({ state: 'MERGED', autoMergeRequest: null })).toBe('merged');
    expect(releaseOutcome({ state: 'CLOSED', autoMergeRequest: null })).toBe('closed');
    for (const unread of [undefined, null, {}, { state: 'OPEN' }])
      expect(releaseOutcome(unread)).toBe('waiting');
  });

  it('a turn is quiet only when no other armed pull request was opened moments ago', () => {
    const row = (number: number, armed: boolean, state: string, ago: number) => ({
      number,
      armed,
      status: { state, createdAt: new Date(OPEN - ago).toISOString() },
    });
    const own = row(1, true, 'FAILURE', 60_000);
    const say = (...rows: unknown[]) => turnVerdict(rows as never, { number: 1, nowMs: OPEN });
    expect(say(own)).toBe('quiet');
    expect(say(own, row(2, true, 'SUCCESS', 1_000))).toBe('busy');
    expect(say(own, row(2, true, 'SUCCESS', RELEASE_SETTLE_MS))).toBe('quiet');
    expect(say(own, row(2, false, 'SUCCESS', 1_000))).toBe('quiet');
    expect(say(own, row(2, true, 'FAILURE', 1_000))).toBe('quiet');
    expect(say(own, { number: 2, armed: true, status: null })).toBe('quiet');
    expect(say(row(1, true, 'SUCCESS', 1_000))).toBe('opened');
    expect(say()).toBe('opened');
    // Arming a dropped one: its own green is no answer, another merge still is.
    const arming = (...rows: unknown[]) =>
      turnVerdict(rows as never, { number: 1, nowMs: OPEN, arming: true });
    const dropped = row(1, false, 'SUCCESS', 30_000);
    expect(arming(dropped)).toBe('quiet');
    expect(arming(dropped, row(2, true, 'SUCCESS', 1_000))).toBe('busy');
  });

  it('a dropped pull request is armed only after the merge under way has landed', () => {
    pulls = [pull(14394), pull(14397, { armed: false, window: 'SUCCESS', greenAt: OPEN - 60_000 })];
    green(pulls[0]);
    const turn = waitForTurn(ghRunner, {
      repo: 'o/r',
      number: 14397,
      now: () => clock,
      deadline: Infinity,
      arming: true,
    });
    expect(turn).toBe('go');
    expect(pulls[0].state).toBe('MERGED');
  });
});

describe('the keeper cannot arm, disarm or merge anything', () => {
  it('has no permission to and no call that does', () => {
    const workflow = parse(
      readFileSync(resolve(__dirname, '../.github/workflows/migration-merge-window.yml'), 'utf8')
    ) as Record<string, any>;
    // checks: read is how a pull request with a failed required check gives up its turn.
    // actions: read finds the last push it answered (lastAnsweredPush).
    const readOnly = {
      actions: 'read',
      checks: 'read',
      contents: 'read',
      'pull-requests': 'read',
      statuses: 'write',
    };
    expect(workflow.permissions).toEqual(readOnly);
    const keeper = workflow.jobs['merge-window'];
    expect(keeper.permissions ?? readOnly).toEqual(readOnly);
    // The one token that can arm (dropped-auto-merge.mjs) is minted in another job.
    expect(keeper.environment).toBeUndefined();
    expect(JSON.stringify(keeper)).not.toMatch(/secrets\.|app-token|dropped-auto-merge/);
    // A pull request event starts the keeper and nothing that holds a stronger token.
    for (const [name, job] of Object.entries<Record<string, any>>(workflow.jobs))
      if (name !== 'merge-window')
        expect(job.if, name).toContain("github.event_name != 'pull_request_target'");
    for (const file of ['migration-merge-window.mjs', 'one-merge-at-a-time.mjs']) {
      const src = readFileSync(resolve(__dirname, '../scripts/ci', file), 'utf8');
      expect(src).not.toMatch(/mutation|['"]pr['"], *['"]merge['"]|\/merge['"`]/);
    }
  });
});
