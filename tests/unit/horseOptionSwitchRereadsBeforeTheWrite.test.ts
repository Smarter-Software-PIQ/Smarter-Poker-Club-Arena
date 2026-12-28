// tests/unit/horseOptionSwitchRereadsBeforeTheWrite.test.ts
// CHECK 14 OF THE SWITCH TOOL (scripts/ops/horse-option-switch-reread.mjs, 2026-12-28). The tests that read the switch
// snapshot take minutes; what the preflight had read before them was never read again, so a switch could be written on
// old answers. Here the real command line runs on a mocked database that can change while the readers run. No database,
// no network, no switch.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  SNAPSHOT_READERS_BUDGET_MS,
  SNAPSHOT_READERS_EXPECTED_MS,
} from '../../scripts/ops/horse-option-switch-readers.mjs';
import {
  WINDOW_MARGIN_MS,
  evaluateReread,
  windowAhead,
} from '../../scripts/ops/horse-option-switch-reread.mjs';
import { runCli } from '../../scripts/ops/horse-option-switch.mjs';

const OPTION = 'styleTightPlayerExploit';
const SHA = 'a'.repeat(64);
const BUILD = '1a0a6047e1acb1a037cd43b36d9907a00103c5e4';
const START = '2026-11-21T15:20:00Z';
const STATES = ['off', 'shadow', 'on_shadow', 'on'];

function world(start = START) {
  const w = {
    now: new Date(start),
    rows: [
      { option: OPTION, state: 'on', updated_at: '2026-11-20T10:00:00Z', updated_by: 'lane a' },
      { option: 'another', state: 'on', updated_at: '2026-11-19T10:00:00Z', updated_by: 'lane b' },
    ] as Record<string, unknown>[],
    build: BUILD,
    healthBuild: BUILD as string | undefined,
    breakRows: [] as Record<string, unknown>[],
    owner: { version: 1, windows: [] as Record<string, unknown>[] },
    breaks: null as null | ((sql: string) => unknown),
    log: [] as string[],
    err: [] as string[],
    whileReadersRun: () => {},
  };
  let written: Record<string, unknown> | null = null;
  const queryDb = vi.fn((sql: string) => {
    const broken = w.breaks?.(sql);
    if (broken !== undefined) return broken;
    if (sql.includes('fn_ca_horse_option_switch_set')) {
      w.log.push('WRITE');
      const [, state, note] = /set\('[^']+',\s*'([^']+)',\s*'[^']+',\s*'((?:[^']|'')*)'\)/.exec(
        sql
      )!;
      written = { option: OPTION, state, note: note.replace(/''/g, "'"), latest_audit_id: 175 };
      return [{ result: {} }];
    }
    if (sql.includes('latest_audit_id')) return [written];
    if (sql.includes('FROM public.ca_horse_style_switch ORDER BY')) {
      w.log.push('switch table');
      return w.rows;
    }
    if (sql.includes('FROM public.ca_horse_option_registry_serving')) {
      w.log.push('serving build');
      return [
        {
          release_sha: w.build,
          registry: { [OPTION]: STATES, another: STATES },
          registry_digest: 'd1',
          seen_at: w.now.toISOString(),
        },
      ];
    }
    if (sql.includes('fn_ca_horse_option_switch_states'))
      return [{ states: '{off,shadow,on_shadow,on}' }];
    if (sql.includes('fn_platform_frozen()'))
      return [{ platform_frozen: false, has_break_table: true, has_windows_table: false }];
    if (sql.includes('FROM public.engine_maintenance_break')) return w.breakRows;
    if (sql.includes('FROM public.ca_horse_option_switch_evidence')) return [{ id: 42 }];
    return [];
  });
  const deps = {
    queryDb,
    fetchHealth: vi.fn(async () => ({
      status: 'ok',
      liveness: 'ok',
      releaseSha: w.healthBuild,
      maintenance: { active: false, phase: 'idle' },
    })),
    runSnapshotReaders: vi.fn(async () => {
      w.log.push('READERS');
      w.now = new Date(w.now.getTime() + SNAPSHOT_READERS_EXPECTED_MS);
      w.whileReadersRun();
      return { ran: true, commit: 'f'.repeat(40), files: ['x'], total: 1, passed: 1, failed: [] };
    }),
    readFile: vi.fn((p?: string) =>
      /^docs\/horse-(fitted-shades|measured-tables)\.json$|\/everyPreflopOptionPassesTheRouteGates\.lists\.json$/.test(
        String(p)
      )
        ? readFileSync(resolve(String(p)), 'utf8')
        : JSON.stringify(w.owner)
    ),
    readFileBuffer: vi.fn(() =>
      Buffer.from(`# ${OPTION}: authority\n\n**State: OFF**. Evidence MET (replay row below).\n`)
    ),
    appendLogLine: vi.fn(),
    writeStateFile: vi.fn(),
    now: () => w.now,
    stdout: () => {},
    stderr: (s: string) => w.err.push(s),
  };
  const set = (state: string, ...more: string[]) =>
    runCli(
      [
        ...['set', OPTION, state, '--reason', 'r', '--evidence-sha', SHA, '--json'],
        ...['--authority', `docs/horse-option-authority.d/${OPTION}.md`],
        ...['--changed-by', 'Horse SWITCH lane', '--windows-file', 'owner-windows.json', ...more],
      ],
      deps
    );
  return { w, deps, set };
}
const codes = (r: { data: { failures?: { code: string }[] } }) =>
  (r.data.failures ?? []).map((f) => f.code);
const reasons = (r: { data: { failures?: { reason: string }[] } }) =>
  (r.data.failures ?? []).map((f) => f.reason).join('\n');

describe('the switch is written on what is true after the readers, not before them', () => {
  it.each(['on', 'on_shadow', 'shadow'])(
    'to %s with nothing changed: everything is read again after the readers, then written',
    async (state) => {
      const { w, deps, set } = world();
      if (state === 'shadow') w.rows[0].state = 'off'; // a live option is never put in shadow
      const r = await set(state);
      expect(codes(r)).toEqual([]);
      expect(r.exitCode).toBe(0);
      const once = ['switch table', 'serving build'];
      expect(w.log.filter((x, i) => x !== 'switch table' || i < w.log.indexOf('WRITE'))).toEqual([
        ...once,
        'READERS',
        ...once,
        'WRITE',
      ]);
      expect(deps.fetchHealth).toHaveBeenCalledTimes(2);
      expect(w.err.join('\n')).toContain(
        `about ${Math.ceil(SNAPSHOT_READERS_EXPECTED_MS / 60_000)} minutes (refused after ${SNAPSHOT_READERS_BUDGET_MS / 60_000})`
      );
    }
  );

  type W = ReturnType<typeof world>['w'];
  const changes: [string, (w: W) => void, string, string][] = [
    [
      'another switch goes off',
      (w) => (w.rows = [w.rows[0], { ...w.rows[1], state: 'off' }]),
      'CHANGED_WHILE_THE_READERS_RAN',
      'switch another: on, ',
    ],
    [
      'a new switch row appears',
      (w) => (w.rows = [...w.rows, { option: 'third', state: 'on' }]),
      'CHANGED_WHILE_THE_READERS_RAN',
      'switch third: no row -> on',
    ],
    [
      'the row itself is written and written back by another lane',
      (w) => (w.rows = [{ ...w.rows[0], updated_by: 'lane c' }, w.rows[1]]),
      'CHANGED_WHILE_THE_READERS_RAN',
      `switch ${OPTION}: on, `,
    ],
    [
      'a release goes live',
      (w) => (w.build = w.healthBuild = 'b'.repeat(40)),
      'CHANGED_WHILE_THE_READERS_RAN',
      `serving build (/health): ${BUILD} -> ${'b'.repeat(40)}`,
    ],
    [
      'a maintenance break starts',
      (w) => (w.breakRows = [{ phase: 'last_hand', enforce_freeze: true }]),
      'MAINTENANCE_OR_CUTOVER_HOLD',
      'after the readers ran: ',
    ],
    [
      'the readers run on until the switch window has closed',
      (w) => (w.now = new Date('2026-11-21T15:50:00Z')),
      'OUTSIDE_UTC_MINUTE_WINDOW',
      'after the readers ran: UTC minute :50',
    ],
    [
      'the engine no longer names its release',
      (w) => (w.healthBuild = undefined),
      'REREAD_NOT_COMPARABLE',
      'does not name its release',
    ],
    [
      'the switch table answers with something that is no table',
      (w) => (w.breaks = (sql) => (/ca_horse_style_switch ORDER/.test(sql) ? null : undefined)),
      'REREAD_',
      '',
    ],
    [
      'the database cannot be reached',
      (w) =>
        (w.breaks = () => {
          throw new Error('connection refused');
        }),
      'REREAD_FAILED',
      'connection refused',
    ],
  ];
  it.each(changes)('%s: refused by name, nothing written', async (_what, change, code, says) => {
    const { w, set } = world();
    w.whileReadersRun = () => change(w);
    const r = await set('on');
    expect(r.exitCode).toBe(2);
    expect(r.data.executed).toBe(false);
    expect(codes(r).join(' ')).toContain(code);
    expect(reasons(r)).toContain(says);
    expect(w.log).toContain('READERS');
    expect(w.log).not.toContain('WRITE');
  });

  it('a reading that says less than it must is never "unchanged"', () => {
    const good = {
      switchRows: [{ option: 'a', state: 'on' }],
      servingRegistries: [{ release_sha: BUILD }],
      engineHealth: { releaseSha: BUILD },
      evidenceSha: SHA,
      result: { failures: [] },
    };
    expect(evaluateReread(good, good)).toEqual([]);
    for (const bad of [
      null,
      undefined,
      {},
      { ...good, switchRows: undefined },
      { ...good, switchRows: [{ option: 'a' }] },
      { ...good, servingRegistries: [] },
      { ...good, engineHealth: null },
      { ...good, result: undefined },
    ])
      expect(evaluateReread(good, bad as never).map((f) => f.code)).toContain(
        'REREAD_NOT_COMPARABLE'
      );
    expect(evaluateReread(good, { ...good, evidenceSha: 'b' })[0].reason).toContain(
      'evidence file'
    );
  });
});

describe('the readers are not started into a window', () => {
  const ahead = (at: string, windows: unknown[] = []) =>
    windowAhead({
      nowUtc: new Date(at),
      expectedMs: SNAPSHOT_READERS_EXPECTED_MS,
      ownerWindowsConfig: { windows },
    });
  it('looks as far as their expected end plus five minutes', () => {
    expect(WINDOW_MARGIN_MS).toBe(300_000);
    expect(ahead('2026-11-21T15:20:00Z')).toBeNull();
    expect(ahead('2026-11-21T15:34:00Z')).toBeNull(); // ends 15:43:40, the last legal minute
    expect(ahead('2026-11-21T15:35:00Z')?.reason).toContain('UTC minute :44 is outside');
    const owner = (from: string) => [
      { id: 'release', notBefore: from, notAfter: '2026-11-21T16:00:00Z' },
    ];
    expect(ahead(START, owner('2026-11-21T15:29:30Z'))?.reason).toContain('window "release"');
    expect(ahead(START, owner('2026-11-21T15:30:00Z'))).toBeNull();
    // open already: the preflight's own refusal, not repeated
    expect(ahead('2026-11-21T15:50:00Z')).toBeNull();
  });
  it('set refuses and starts nothing', async () => {
    const { w, deps, set } = world('2026-11-21T15:36:00Z');
    const r = await set('on');
    expect(codes(r)).toEqual(['WINDOW_OPENS_BEFORE_THE_READERS_END']);
    expect(deps.runSnapshotReaders).not.toHaveBeenCalled();
    expect(w.log).not.toContain('WRITE');
  });
});

describe('off is the brake: as fast and as free as before', () => {
  it.each([
    ['off', []],
    ['off as a rollback', ['--rollback']],
  ])('%s: no reader, one reading, written, also minutes before a window', async (_name, more) => {
    for (const at of [START, '2026-11-21T15:42:00Z']) {
      const { w, deps, set } = world(at);
      w.owner.windows.push({
        id: 'release',
        notBefore: '2026-11-21T15:43:00Z',
        notAfter: '2026-11-21T16:00:00Z',
      });
      const r = await set('off', ...(more as string[]));
      expect(codes(r)).toEqual([]);
      expect(r.exitCode).toBe(0);
      expect(deps.runSnapshotReaders).not.toHaveBeenCalled();
      expect(deps.fetchHealth).toHaveBeenCalledTimes(1);
      const toWrite = w.log.slice(0, w.log.indexOf('WRITE') + 1);
      expect(toWrite).toEqual(['switch table', 'serving build', 'WRITE']);
      expect(w.err).toEqual([]);
    }
  });
  it('a rollback off is written inside a window that refuses every other switch', async () => {
    const { w, set } = world('2026-11-21T15:50:00Z');
    const r = await set('off', '--rollback', '--allow-window-override');
    expect(codes(r)).toEqual([]);
    expect(w.log).toContain('WRITE');
  });
});
