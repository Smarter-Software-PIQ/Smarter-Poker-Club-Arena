/**
 * TWO PULL REQUESTS THAT REPLACE ONE FUNCTION MERGE IN TURNS (2026-12-25).
 *
 * 2026-12-24, 4:15 AM Chicago: the merge window opened #14212 and #14199 two
 * seconds apart, both replacing fn_ca_money_tripwire. They merged 33 seconds
 * apart, production refused the second and seven newer migrations waited behind
 * it (alerts 463594 to 463601).
 */
import { describe, expect, it } from 'vitest';
import {
  failedRequiredChecks,
  keep,
  MERGE_WINDOW_OVERRIDE_LABEL,
  publish,
  readRedHolds,
  ghRunner,
  sharedFunctionTurns,
  TURN_MINUTES,
} from '../scripts/ci/migration-merge-window.mjs';

const MINUTE = 60_000;
const OPEN = Date.parse('2026-12-24T10:16:00Z'); // 4:16 AM CST, a whole multiple of a turn
const fn = (name: string) =>
  `BEGIN;\nCREATE OR REPLACE FUNCTION public.${name}() RETURNS int LANGUAGE sql AS $$ SELECT 1 $$;\nCOMMIT;\n`;
const candidate = (number: number, names: string[], extra: Record<string, unknown> = {}) => ({
  pr: {
    number,
    state: 'OPEN',
    isDraft: false,
    updatedAt: '2026-12-24T09:00:00Z',
    baseRefName: 'main',
    headRefOid: `${number}`.padStart(40, 'a'),
    body: '',
    labels: { nodes: [] as { name: string }[] },
    commits: { nodes: [{ commit: { status: { contexts: [] } } }] },
    ...extra,
  },
  files: names.map((name, i) => ({
    path: `supabase/migrations/20261224${`${number}`.padStart(5, '0')}${i}_${name}.sql`,
    changeType: 'ADDED',
    sql: fn(name),
  })),
  error: null,
  bodyHold: null,
});
const all = () => true;

it('the made-up files are read as migrations at all', () => {
  const { sharing } = sharedFunctionTurns([candidate(1, ['fn_a']), candidate(14212, ['fn_a'])], {
    nowMs: OPEN,
    wouldOpen: all,
  });
  expect([...sharing].sort()).toEqual([1, 14212]);
});

const openAt = (prepared: ReturnType<typeof candidate>[], nowMs: number) => {
  const { holds } = sharedFunctionTurns(prepared, { nowMs, wouldOpen: all });
  return prepared.map((p) => p.pr.number).filter((n) => !holds.has(n));
};

describe('two pull requests that replace one function merge in turns', () => {
  const pair = [
    candidate(14199, ['fn_ca_money_tripwire']),
    candidate(14212, ['fn_ca_money_tripwire', 'fn_other']),
  ];

  it('never opens both in any minute, and gives each of them a turn', () => {
    const had = new Set<number>();
    for (let m = 0; m < 60; m += 1) {
      const open = openAt(pair, OPEN + m * MINUTE);
      expect(open.length).toBeLessThanOrEqual(1);
      open.forEach((n) => had.add(n));
    }
    expect([...had].sort()).toEqual([14199, 14212]);
  });

  it('opens nobody in the first minute of a turn, so the next one is judged on a fresh main', () => {
    let previous: number | null = null;
    for (let m = 0; m < 60; m += 1) {
      const [open] = openAt(pair, OPEN + m * MINUTE);
      if (open && previous && open !== previous) throw new Error('a turn passed with no gap');
      previous = open ?? null;
    }
  });

  it('every pull request of a chain gets a turn inside one 17 minute window', () => {
    const chain = [candidate(1, ['fn_a']), candidate(2, ['fn_a', 'fn_b']), candidate(3, ['fn_b'])];
    const had = new Set<number>();
    for (let m = 0; m < 17; m += 1) openAt(chain, OPEN + m * MINUTE).forEach((n) => had.add(n));
    expect(had.size).toBe(3);
    expect(TURN_MINUTES * 4).toBeLessThanOrEqual(17);
  });

  it('leaves everybody else alone', () => {
    expect(openAt([candidate(1, ['fn_a']), candidate(2, ['fn_b'])], OPEN)).toEqual([1, 2]);
    const alone = sharedFunctionTurns(pair, {
      nowMs: OPEN,
      wouldOpen: (p) => p.pr.number === 14212,
    });
    expect(alone.holds.size).toBe(0); // one that could not open anyway takes no turn
  });

  it('a written outage override goes before the rest', () => {
    const urgent = candidate(14212, ['fn_ca_money_tripwire'], {
      labels: { nodes: [{ name: MERGE_WINDOW_OVERRIDE_LABEL }] },
      body: 'Outage override: hands are refused and this restores the settlement',
    });
    for (let m = 0; m < 12; m += 1)
      expect(openAt([pair[0]!, urgent], OPEN + m * MINUTE)).toEqual([14212]);
  });

  it('writes it: the real publish never leaves both green', () => {
    const real = { ...ghRunner };
    const state = new Map<string, string>();
    ghRunner.exec = ((args: string[]) => {
      const target = args.find((a) => a.includes('/statuses/'));
      if (target) state.set(target.slice(-40), args.find((a) => a.startsWith('state='))!.slice(6));
      return '{}';
    }) as typeof ghRunner.exec;
    try {
      let opened = 0;
      for (let m = 0; m < 12; m += 1) {
        const prepared = Object.assign([...pair], { baseMigrations: [] as string[] });
        publish(prepared, {
          repo: 'o/r',
          now: () => OPEN + m * MINUTE,
          cadence: 'three-hourly',
          log: () => {},
        });
        const green = [...state.values()].filter((s) => s === 'success').length;
        expect(green).toBeLessThanOrEqual(1);
        opened += green;
      }
      expect(opened).toBeGreaterThan(0);
    } finally {
      Object.assign(ghRunner, real);
    }
  });

  it('a red one with an override holds no turn: the green one is opened (2026-12-25, #14495 and #14513)', () => {
    const red = candidate(14495, ['fn_a'], {
      labels: { nodes: [{ name: MERGE_WINDOW_OVERRIDE_LABEL }] },
      body: 'Outage override: a satellite is stuck past its start time',
    });
    const green = candidate(14513, ['fn_a']);
    green.files[0]!.path = green.files[0]!.path.replace('fn_a', 'satellites_can_start');
    const lone = candidate(14600, ['fn_b']);
    const real = { ...ghRunner };
    const state = new Map<string, string>();
    let conclusion = 'failure';
    const asked: string[] = [];
    ghRunner.exec = ((args: string[]) => {
      const url = args.find((a) => a.startsWith('repos/')) ?? '';
      if (url.endsWith('/rules/branches/main'))
        return JSON.stringify([
          {
            type: 'required_status_checks',
            parameters: { required_status_checks: [{ context: 'TypeScript Check' }] },
          },
        ]);
      if (url.includes('/check-runs')) {
        asked.push(url);
        const failed = url.includes(red.pr.headRefOid);
        return JSON.stringify([
          {
            check_runs: [
              { id: 2, name: 'TypeScript Check', conclusion: failed ? conclusion : 'success' },
            ],
          },
        ]);
      }
      if (url.includes('/statuses/'))
        state.set(url.slice(-40), args.find((a) => a.startsWith('state='))!.slice(6));
      return '{}';
    }) as typeof ghRunner.exec;
    const openedOver = (minutes: number) => {
      const had = new Set<number>();
      for (let m = 0; m < minutes; m += 1) {
        const prepared = Object.assign(
          [red, green, lone].map((p) => ({ ...p })),
          { baseMigrations: [] as string[] }
        );
        readRedHolds('o/r', prepared, { log: () => {} });
        publish(prepared, {
          repo: 'o/r',
          now: () => OPEN + m * MINUTE,
          cadence: 'three-hourly',
          log: () => {},
        });
        for (const p of [red, green])
          if (state.get(p.pr.headRefOid) === 'success') had.add(p.pr.number);
      }
      return [...had];
    };
    try {
      expect(openedOver(8)).toEqual([14513]);
      expect(asked.some((url) => url.includes(lone.pr.headRefOid))).toBe(false); // nobody shares its function
      conclusion = 'success';
      expect(openedOver(8)).toContain(14495); // green again: back in the turns, and first
      conclusion = 'failure';
      ghRunner.exec = (() => {
        throw new Error('HTTP 403');
      }) as typeof ghRunner.exec;
      const unread = [{ ...red }, { ...green }] as { redHold?: string }[];
      readRedHolds('o/r', unread as never, { log: () => {} });
      expect(unread.every((p) => p.redHold === undefined)).toBe(true); // not read is not red
    } finally {
      Object.assign(ghRunner, real);
    }
  });

  it('reads the newest run of a required check only, and a running one is not a failed one', () => {
    const run = (id: number, name: string, conclusion: string | null) => ({ id, name, conclusion });
    const required = ['TypeScript Check'];
    expect(
      failedRequiredChecks(required, [
        run(1, 'TypeScript Check', 'failure'),
        run(2, 'TypeScript Check', 'success'),
      ])
    ).toEqual([]);
    expect(
      failedRequiredChecks(required, [
        run(2, 'TypeScript Check', 'failure'),
        run(1, 'TypeScript Check', 'success'),
      ])
    ).toEqual(required);
    expect(
      failedRequiredChecks(required, [
        run(1, 'TypeScript Check', null),
        run(1, 'ownership', 'failure'),
      ])
    ).toEqual([]);
  });

  it('a run for one pull request outside a window stays while it takes turns, and is bounded', async () => {
    let clock = Date.parse('2026-12-24T11:30:00Z'); // no window open or near
    let passes = 0;
    await keep({
      repo: 'o/r',
      number: 1,
      cadence: 'three-hourly',
      now: () => clock,
      sleep: async (ms: number) => void (clock += Math.max(ms, 1)),
      log: () => {},
      read: () => [] as never,
      write: () => {
        passes += 1;
        return [
          {
            number: 1,
            state: 'failure',
            description: '',
            changed: false,
            takesTurns: true,
            writeFailed: false,
          },
        ] as never;
      },
    });
    expect(passes).toBeGreaterThan(5);
    expect(passes).toBeLessThan(25);
  });
});
