/**
 * A DROPPED AUTO-MERGE IS ARMED AGAIN (2026-12-25).
 *
 * The timelines below are GitHub's own answers for #14380 (dropped by GitHub at
 * 10:15:24Z, one second after four others merged) and #14239 (disarmed by a
 * person). GitHub names the same actor in both; only reasonCode differs.
 */
import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parse } from 'yaml';
import {
  AFTER_CLOSE_MS,
  ALERT_NAME,
  decide,
  guardHold,
  judge,
  keep,
  lastDrop,
  missed,
  pass,
} from '../scripts/ci/dropped-auto-merge.mjs';
import { declaredCutoverCadence } from '../scripts/ci/release-freeze-admission.mjs';

const armed = { __typename: 'AutoSquashEnabledEvent' };
const dropped = (
  reasonCode: string | null = 'parent_mismatch',
  createdAt = '2026-12-25T10:15:24Z'
) => ({
  __typename: 'AutoMergeDisabledEvent',
  createdAt,
  reasonCode,
});
const pr = (nodes: object[], more: object = {}) => ({
  number: 14380,
  title: 'fix(promo): a promo fee read starts with its pool',
  state: 'OPEN',
  isDraft: false,
  baseRefName: 'main',
  headRefName: 'fix/promo-fee-read',
  headRefOid: 'a'.repeat(40),
  isCrossRepository: false,
  autoMergeRequest: null,
  labels: { nodes: [] },
  commits: { nodes: [{ commit: { messageHeadline: 'fix(promo): a read' } }] },
  timelineItems: { nodes },
  ...more,
});

/** Five minutes after the drop. */
const NOW = Date.parse('2026-12-25T10:20:24Z');

describe('what GitHub dropped is told apart from what a person decided', () => {
  it('arms #14380 again: GitHub dropped it and nothing changed since', () => {
    expect(judge(pr([armed, dropped()]), undefined, NOW)).toMatchObject({
      state: 'rearm',
      reasonCode: 'parent_mismatch',
    });
  });

  it.each([
    ['a person disarmed it (#14239)', pr([armed, dropped('manually_disabled')])],
    ['it is armed again already', pr([armed, dropped()], { autoMergeRequest: { enabledAt: 'x' } })],
    ['the last word is an arming', pr([armed, dropped(), armed])],
    ['it was never armed', pr([])],
    ['a commit came after the drop', pr([armed, dropped(), { __typename: 'PullRequestCommit' }])],
    ['a force push came after', pr([armed, dropped(), { __typename: 'HeadRefForcePushedEvent' }])],
    ['it went back to draft', pr([armed, dropped(), { __typename: 'ConvertToDraftEvent' }])],
    ['it is a draft', pr([armed, dropped()], { isDraft: true })],
    ['it is merged', pr([armed, dropped()], { state: 'MERGED' })],
    [
      'it was dropped weeks ago (#12607)',
      pr([armed, dropped('parent_mismatch', '2026-12-03T10:15:27Z')]),
    ],
    ['it does not go into main', pr([armed, dropped()], { baseRefName: 'release' })],
  ])('leaves it alone when %s', (_why, value) => {
    expect(judge(value, undefined, NOW).state).toBe('none');
  });

  it.each([
    ['another reason from GitHub', pr([armed, dropped('merge_conflict')])],
    ['no reason at all', pr([armed, dropped(null)])],
    ['an arming that was not a squash', pr([{ __typename: 'AutoMergeEnabledEvent' }, dropped()])],
    ['a fork', pr([armed, dropped()], { isCrossRepository: true })],
  ])('only reports %s', (_why, value) => {
    expect(judge(value, undefined, NOW).state).toBe('report');
  });

  it('a hold is read from the one unfinished-work rule', () => {
    const held = (more: object) => judge(pr([armed, dropped()], more), guardHold, NOW).state;
    expect(held({})).toBe('rearm');
    for (const name of ['do-not-ship', 'do-not-merge', 'hold', 'wip'])
      expect(held({ labels: { nodes: [{ name }] } }), name).toBe('report');
    expect(held({ headRefName: 'wip/half-done' })).toBe('report');
    expect(held({ commits: { nodes: [{ commit: { messageHeadline: 'wip: half' } }] } })).toBe(
      'report'
    );
  });
});

describe('a pass', () => {
  it('arms each one, and one refusal does not stop the rest', () => {
    const arm = vi.fn((_repo: string, value: { number: number }) => {
      if (value.number === 1) throw new Error('GitHub said no');
    });
    const logs: string[] = [];
    const results = pass({
      repo: 'o/r',
      held: () => null,
      now: () => NOW,
      log: (line: string) => logs.push(line),
      api: {
        unarmed: () => [{ number: 1 }, { number: 2 }],
        one: (_repo: string, number: number) => pr([armed, dropped()], { number }),
        quiet: () => 'go',
        arm,
      },
    });
    expect(arm).toHaveBeenCalledTimes(2);
    expect(results.map((r: { done: boolean }) => r.done)).toEqual([false, true]);
    expect(logs.join('\n')).toContain('::warning::#1');
    expect(logs.join('\n')).toContain('#2: GitHub dropped its auto-merge at 4:15 AM CST');
  });

  it('waits for its turn, then judges again: a word given during the wait wins', () => {
    const steps: string[] = [];
    let waited = false;
    const results = pass({
      repo: 'o/r',
      held: () => null,
      now: () => NOW,
      log: () => undefined,
      api: {
        unarmed: () => [{ number: 1 }, { number: 2 }],
        one: (_repo: string, number: number) => {
          steps.push(`read ${number}`);
          const disarmed = number === 1 && waited;
          return pr([armed, dropped(disarmed ? 'manually_disabled' : 'parent_mismatch')], {
            number,
          });
        },
        quiet: (_repo: string, number: number) => {
          steps.push(`wait ${number}`);
          waited = true;
          return 'go';
        },
        arm: (_repo: string, value: { number: number }) => void steps.push(`arm ${value.number}`),
      },
    });
    expect(steps).toEqual(['read 1', 'wait 1', 'read 1', 'read 2', 'wait 2', 'read 2', 'arm 2']);
    expect(results.map((r: { number: number }) => r.number)).toEqual([2]);
  });

  it('arms the head it judged, as a squash, with the App token', () => {
    const src = readFileSync(resolve(__dirname, '../scripts/ci/dropped-auto-merge.mjs'), 'utf8');
    expect(src).toContain("'--squash', '--auto', '--match-head-commit', pr.headRefOid]");
    expect(src).toContain('process.env.REARM_TOKEN\n');
    expect(src).not.toContain('--admin');
  });
});

describe('it stands for the whole window and no longer', () => {
  const run = async (startIso: string, fail = false) => {
    let clock = Date.parse(startIso);
    const at: number[] = [];
    const clean = await keep({
      repo: 'o/r',
      cadence: declaredCutoverCadence(),
      now: () => clock,
      sleep: async (ms: number) => void (clock += ms),
      once: () => {
        at.push(clock);
        if (fail) throw new Error('HTTP 502');
      },
      log: () => undefined,
    });
    return { at, clean, ended: clock };
  };

  it('passes from before the 4:15 window to a minute after its close', async () => {
    const { at, clean, ended } = await run('2026-12-25T10:04:00Z');
    expect(clean).toBe(true);
    expect(at.length).toBeGreaterThan(50); // five fewer minutes since 2027-01-01
    const close = Date.parse('2026-12-25T10:22:00Z');
    expect(ended).toBeGreaterThanOrEqual(close + AFTER_CLOSE_MS);
    expect(ended).toBeLessThan(close + 2 * AFTER_CLOSE_MS);
  });

  it('is one pass when no window is near, and a pass GitHub never answered is a failure', async () => {
    expect((await run('2026-12-25T12:00:00Z')).at).toHaveLength(1);
    expect((await run('2026-12-25T12:00:00Z', true)).clean).toBe(false);
  });
});

describe('one that still missed its window is recorded', () => {
  const window = {
    open: Date.parse('2026-12-25T10:15:00Z'),
    close: Date.parse('2026-12-25T10:22:00Z'),
  };
  const found = [
    lastDrop(pr([armed, dropped(), armed], { autoMergeRequest: { enabledAt: 'x' } }))!,
  ];

  it('counts it whether or not it was armed again, and not one its owner has pushed to', () => {
    expect(missed(window, found)).toHaveLength(1);
    expect(found[0]).toMatchObject({ number: 14380, armed: true });
    expect(lastDrop(pr([armed, dropped(), { __typename: 'PullRequestCommit' }]))).toBeNull();
    expect(lastDrop(pr([armed, dropped('manually_disabled')]))).toBeNull();
    const before = lastDrop(pr([dropped('parent_mismatch', '2026-12-25T07:12:00Z')]))!;
    expect(missed(window, [before])).toHaveLength(0);
  });

  it('fires once for a window and resolves only when none of them is left', () => {
    const fire = decide({ window, found, previous: undefined, stillOpen: [] })!;
    expect(fire).toMatchObject({ status: 'firing', eventKey: 'dropped:2026-12-25T10:15:00.000Z' });
    expect(JSON.stringify(fire.payload)).toContain('14380');
    const previous = { status: 'firing', event_key: fire.eventKey, investigation_status: 'open' };
    expect(decide({ window, found, previous, stillOpen: found })).toBeNull();
    expect(decide({ window, found: [], previous, stillOpen: found })).toBeNull();
    expect(decide({ window, found: [], previous, stillOpen: [] })).toMatchObject({
      status: 'resolved',
      payload: { resolves: fire.eventKey },
    });
    expect(ALERT_NAME).toBe('PullRequestMissedItsMergeWindow');
  });
});

describe('the workflow', () => {
  const wf = parse(
    readFileSync(resolve(__dirname, '../.github/workflows/migration-merge-window.yml'), 'utf8')
  );
  it('arms beside the keeper, never for a pull request event, and gives the job token no write', () => {
    const job = wf.jobs.rearm;
    expect(job.if).toContain("github.event_name != 'pull_request_target'");
    expect(job.environment).toBe('github-app-main');
    expect(job.permissions).toEqual({ contents: 'read', 'pull-requests': 'read' });
    expect(job.needs).toBeUndefined();
    expect(job.steps[0].with.ref).toBe('${{ github.event.repository.default_branch }}');
    expect(job.steps.at(-1).run).toBe('node scripts/ci/dropped-auto-merge.mjs keep');
  });
  it('records what missed the window from the job that already watches windows', () => {
    const step = wf.jobs.watch.steps.at(-1);
    expect(step.run).toBe('node scripts/ci/dropped-auto-merge.mjs record');
    expect(step.env.DATABASE_URL).toBe('${{ secrets.DATABASE_URL }}');
  });
});
