/**
 * LAW (2026-12-22): A CLIENT ERROR ROW COUNTS ONE EVENT ONCE, AND SAYS WHY.
 *
 * client_error_events went from about 940 rows a day to 2,790 on 2026-12-21.
 * Most of that was more people playing (17 to 51 a day) and one broken club
 * link. What was left came from one group: people new that day on Android
 * phones filed 84 table errors per 100 hands, everybody else 4 to 12. Their
 * phones were not keeping up with the table, and three things made that
 * harder to read than it had to be:
 *
 *  1. one late tap was filed up to three times (the engine's refusal, the
 *     action toast, the pre-action notice): 124 refusals and 82 repeats;
 *  2. "Table Display Fell Behind" said how long and how many, never why.
 *  3. the engine's own status page, answering alive on a 503 at the start of
 *     a scheduled break, was filed as a refusal (220 of 248 such rows in
 *     eleven days fell in the first minutes of a break).
 *
 * This file holds all three. It does not make anything quieter that is a fault:
 * the engine's refusal is still filed, once, under its own code.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const sink = vi.hoisted(() => ({ capture: vi.fn(), report: vi.fn() }));
vi.mock('../src/utils/errorReporter', () => ({
  captureClientError: sink.capture,
  reportError: sink.report,
  isClientErrorSinkEnabled: () => true,
}));
vi.mock('../src/lib/authToken', () => ({
  getFreshAccessToken: async () =>
    JSON.parse(localStorage.getItem('smarter-poker-auth')!).access_token,
}));

const mockFetch = vi.fn();
vi.stubGlobal('fetch', mockFetch);

import * as GameServerAPI from '../src/services/GameServerAPI';
import {
  isAlreadyFiledEngineRefusal,
  isLiveEngineHealthAnswer,
} from '../src/services/GameServerAPI';
import { EngineStateClient } from '../src/services/EngineStateClient';
import {
  LONG_FRAME_KEEP_MS,
  __resetLongFrameWatchForTests,
  noteLongAnimationFrame,
  takeRecentLongFrame,
  watchLongFrames,
} from '../src/lib/longFrameWatch';
import {
  PRE_ACTION_REFUSED,
  syncPreActionToEngine,
  type PreActionChoice,
} from '../src/lib/preActionSync';

const ROOT = resolve(__dirname, '..');
const read = (file: string) => readFileSync(resolve(ROOT, file), 'utf8');
const STALE = 'The turn has changed. Review the table before acting again.';

function refusal(status: number, body: unknown) {
  const make = (): any => ({ ok: false, status, json: async () => body, clone: () => make() });
  return make();
}
const settle = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
  await new Promise((r) => setTimeout(r, 0));
  for (let i = 0; i < 20; i++) await Promise.resolve();
};

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.setItem(
    'smarter-poker-auth',
    JSON.stringify({
      access_token: `e30.${btoa(JSON.stringify({ sub: 'user-1', session_id: 'login-1', exp: 4102444800 }))}.sig`,
    })
  );
});

describe('LAW: one late tap is one row', () => {
  it('the engine door still files a STALE_ACTION refusal, once, under its own code', async () => {
    mockFetch.mockResolvedValue(
      refusal(400, { success: false, error: STALE, code: 'STALE_ACTION' })
    );
    await GameServerAPI.setSitOut('table-1', true);
    await settle();
    expect(sink.capture).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ message: STALE }),
      'GameServerAPI.engine_refusal',
      { code: 'STALE_ACTION', status: 400, path: '/sitout' }
    );
  });

  it('only a code that the engine alone can raise counts as already filed', () => {
    expect(isAlreadyFiledEngineRefusal('STALE_ACTION')).toBe(true);
    // Raised by the client itself when nothing came back: never filed by the door.
    expect(isAlreadyFiledEngineRefusal('ACTION_NOT_DELIVERED')).toBe(false);
    expect(isAlreadyFiledEngineRefusal('CLIENT_DECISION_REFRESHED')).toBe(false);
    expect(isAlreadyFiledEngineRefusal('ACTION_NOT_ACCEPTED')).toBe(false);
    expect(isAlreadyFiledEngineRefusal('ACTION_ERROR')).toBe(false);
    expect(isAlreadyFiledEngineRefusal(undefined)).toBe(false);
    expect(isAlreadyFiledEngineRefusal('')).toBe(false);
  });

  it('STALE_ACTION is written by the engine and by nothing in the client', () => {
    expect(read('server/src/engine/PreActionOnOwnTurn.ts')).toContain("code: 'STALE_ACTION'");
    for (const file of [
      'src/services/GameServerAPI.ts',
      'src/lib/tableActionDecision.ts',
      'src/lib/preActionSync.ts',
      'src/pages/TablePage.tsx',
    ]) {
      expect(read(file), file).not.toMatch(/code:\s*'STALE_ACTION'/);
    }
  });

  it('the action toast asks before it files what it shows, and still shows it', () => {
    const page = read('src/pages/TablePage.tsx');
    expect(page).toMatch(
      /if \(data && !isAlreadyFiledEngineRefusal\(data\.code\)\) \{\s*reportError\(new Error\(data\.error\), 'TablePage\.action_error_shown', \{\s*code: data\.code \|\| 'ACTION_ERROR',\s*\}\);\s*\}\s*setActionErrorData\(data\);/
    );
  });

  function armAgainstStaleTurn(withNotice: boolean) {
    const errors: string[] = [];
    const notices: string[] = [];
    const reports: string[] = [];
    let shown: PreActionChoice | null = 'callAny';
    syncPreActionToEngine({
      tableId: 'table-1',
      preAction: 'callAny',
      refs: {
        hadPreActionRef: { current: false },
        lastArmedPreActionRef: { current: null },
        preActionCanCheckRef: { current: false },
        preActionFoldOnTurnHandRef: { current: null },
        preActionCallAmountRef: { current: 800 },
        preActionHeldByEngineRef: { current: null },
        preActionSendSeqRef: { current: 0 },
        lightningRoomRef: { current: null },
      },
      handNumber: () => 7,
      lightningArmHandId: () => null,
      actionContext: () => 'ctx-seat-1',
      serverSetPreAction: async () => ({
        success: false,
        error: STALE,
        code: PRE_ACTION_REFUSED,
        hint: { engineCode: 'STALE_ACTION' },
      }),
      setPreAction: (next) => {
        shown = next;
      },
      toastError: (m) => errors.push(m),
      ...(withNotice ? { toastNotice: (m: string) => notices.push(m) } : {}),
      reportError: (_e, c) => reports.push(c),
      retry: async (fn) => fn(),
    } as Parameters<typeof syncPreActionToEngine>[0]);
    return { errors, notices, reports, shown: () => shown };
  }

  it('the pre-action notice goes to the notice toast, never the error toast that files it', async () => {
    const s = armAgainstStaleTurn(true);
    await settle();
    expect(s.shown()).toBeNull();
    expect(s.notices).toEqual(['The Action Changed. Review The Table And Act.']);
    expect(s.errors).toEqual([]);
    expect(s.reports).toEqual([]);
  });

  it('a page with no notice toast still tells the player', async () => {
    const s = armAgainstStaleTurn(false);
    await settle();
    expect(s.errors).toEqual(['The Action Changed. Review The Table And Act.']);
  });

  it('the table wires the notice to its warning toast, and nothing else uses it', () => {
    expect(read('src/pages/TablePage.tsx')).toMatch(
      /toastError: \(message\) => toast\?\.error\?\.\(message\),\s*toastNotice: \(message\) => toast\?\.warning\?\.\(message\),/
    );
    const sync = read('src/lib/preActionSync.ts');
    // Every real refusal ("Could Not Arm ...", "Could Not Cancel ...") stays an error.
    expect(sync.match(/input\.toastNotice/g)).toHaveLength(1);
    expect(sync).toMatch(
      /\(input\.toastNotice \?\? input\.toastError\)\(\s*'The Action Changed\. Review The Table And Act\.'/
    );
  });
});

type Inner = {
  inbox: unknown[];
  inboxArrivedAt: number[];
  lastPageAwayAt: number;
  drainLateMaxMs: number;
  eventDispatchMaxMs: number;
  skipToPresent(): void;
  scheduleDrain(): void;
};

function tableClient(onEvent: (payload: unknown) => void = () => undefined): Inner {
  return new EngineStateClient({
    baseUrl: 'https://engine.example',
    tableId: 't1',
    getToken: async () => null,
    onSnapshot: () => undefined,
    onEvent,
  } as never) as unknown as Inner;
}

const flush = async () => {
  for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
};

const busyFor = (ms: number) => {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    /* hold the thread, as a long task does */
  }
};

describe('LAW: a display that fell behind says why', () => {
  it('the report carries how long the page was stuck, the slowest event and the device', async () => {
    const c = tableClient();
    const now = Date.now();
    c.inbox = [
      { type: 'EVENT', seq: 1, payload: { type: 'chips_moved' } },
      { type: 'EVENT', seq: 2, payload: { type: 'player_action' } },
    ];
    c.inboxArrivedAt = [now - 5_000, now - 4_990];
    c.lastPageAwayAt = now - 60_000;
    c.drainLateMaxMs = 4_321;
    c.eventDispatchMaxMs = 87;
    c.skipToPresent();
    await flush();
    expect(sink.report).toHaveBeenCalledTimes(1);
    const [error, source, context] = sink.report.mock.calls[0];
    expect((error as Error).message).toBe(
      'Table Display Fell Behind The Engine And Was Brought To The Present'
    );
    expect(source).toBe('EngineStateClient.inbox_skipped_to_present');
    expect(context).toMatchObject({ skippedEvents: 2, stuckMs: 4_321, slowestEventMs: 87 });
    expect(context.waitedMs).toBeGreaterThanOrEqual(5_000);
    expect(typeof context.enhancedView).toBe('boolean');
    if (typeof navigator.hardwareConcurrency === 'number' && navigator.hardwareConcurrency > 0)
      expect(context.cores).toBe(navigator.hardwareConcurrency);
    // Measured since the last report: the next one starts from nothing.
    expect(c.drainLateMaxMs).toBe(0);
    expect(c.eventDispatchMaxMs).toBe(0);
  });

  it('a page that could not run its own timer has that wait measured', async () => {
    const c = tableClient();
    c.scheduleDrain();
    busyFor(60);
    await flush();
    expect(c.drainLateMaxMs).toBeGreaterThanOrEqual(50);
  });

  it('a listener that takes long over one event has that measured', async () => {
    const c = tableClient(() => busyFor(40));
    c.inbox = [{ type: 'EVENT', seq: 1, payload: { type: 'chips_moved' } }];
    c.inboxArrivedAt = [Date.now()];
    c.scheduleDrain();
    await flush();
    expect(c.inbox).toHaveLength(0);
    expect(c.eventDispatchMaxMs).toBeGreaterThanOrEqual(35);
  });

  it('what is skipped and when it is reported is unchanged', () => {
    const src = read('src/services/EngineStateClient.ts');
    expect(src).toMatch(/if \(skipped > 0 && !whileAway\) this\.noteSkippedToPresent/);
    expect(src).toMatch(/if \(now - this\.lastSkipReportedAt < 60_000\) return;/);
    expect(src).toMatch(/static readonly INBOX_STALE_MS = 3_000;/);
    expect(src).toMatch(/static readonly INBOX_OWN_TURN_STALE_MS = 1_000;/);
  });
});

describe('LAW: the engine answering "alive, not taking tables" is not a client error', () => {
  /** What /health sends in a scheduled break: the engine's own status, on a 503. */
  const breakStatus = {
    status: 'degraded',
    liveness: 'ok',
    uptime: 24_980,
    maintenance: { presentation: { active: true, phase: 'break' } },
  };
  /** A 503 the proxy wrote itself: there was no engine to ask, so no JSON. */
  function bodyless(status: number) {
    const make = (): any => ({
      ok: false,
      status,
      json: async () => {
        throw new SyntaxError('Unexpected end of JSON input');
      },
      clone: () => make(),
    });
    return make();
  }

  it.each([['ok'], ['standby']])(
    'a /health 503 whose body says liveness %s files nothing and still reads as unavailable',
    async (liveness) => {
      mockFetch.mockResolvedValue(refusal(503, { ...breakStatus, liveness }));
      expect(await GameServerAPI.getServerStatus()).toBeNull();
      await settle();
      expect(sink.capture).not.toHaveBeenCalled();
      expect(sink.report).not.toHaveBeenCalled();
    }
  );

  it('an engine that says it is dead is still filed', async () => {
    mockFetch.mockResolvedValue(refusal(503, { ...breakStatus, liveness: 'dead' }));
    expect(await GameServerAPI.getServerStatus()).toBeNull();
    await settle();
    expect(sink.capture).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ message: 'Engine refused /health (503)' }),
      'GameServerAPI.engine_refusal',
      { code: 'HTTP_503', status: 503, path: '/health' }
    );
  });

  it('a 503 with no engine behind it is still filed', async () => {
    mockFetch.mockResolvedValue(bodyless(503));
    expect(await GameServerAPI.getServerStatus()).toBeNull();
    await settle();
    expect(sink.capture).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ message: 'Engine refused /health (503)' }),
      'GameServerAPI.engine_refusal',
      { code: 'HTTP_503', status: 503, path: '/health' }
    );
  });

  it('a 503 body that is not the engine status is still filed', async () => {
    mockFetch.mockResolvedValue(refusal(503, { error: 'Service Unavailable' }));
    await GameServerAPI.getServerStatus();
    await settle();
    expect(sink.capture).toHaveBeenCalledOnce();
  });

  it('any other status from /health is still filed, whatever the body says', async () => {
    mockFetch.mockResolvedValue(refusal(500, breakStatus));
    await GameServerAPI.getServerStatus();
    await settle();
    expect(sink.capture).toHaveBeenCalledExactlyOnceWith(
      expect.anything(),
      'GameServerAPI.engine_refusal',
      { code: 'HTTP_500', status: 500, path: '/health' }
    );
  });

  it('the same 503 from any other path is still filed', async () => {
    mockFetch.mockResolvedValue(refusal(503, breakStatus));
    await GameServerAPI.setSitOut('table-1', true);
    await settle();
    expect(sink.capture).toHaveBeenCalledExactlyOnceWith(
      expect.anything(),
      'GameServerAPI.engine_refusal',
      { code: 'HTTP_503', status: 503, path: '/sitout' }
    );
  });

  it('classifies only a live engine status on /health with a 503', () => {
    expect(isLiveEngineHealthAnswer('/health', 503, { liveness: 'ok' })).toBe(true);
    expect(isLiveEngineHealthAnswer('/health', 503, { liveness: 'standby' })).toBe(true);
    expect(isLiveEngineHealthAnswer('/health', 503, { liveness: 'dead' })).toBe(false);
    expect(isLiveEngineHealthAnswer('/health', 503, {})).toBe(false);
    expect(isLiveEngineHealthAnswer('/health', 503, undefined)).toBe(false);
    expect(isLiveEngineHealthAnswer('/health', 503, [{ liveness: 'ok' }])).toBe(false);
    expect(isLiveEngineHealthAnswer('/health', 502, { liveness: 'ok' })).toBe(false);
    expect(isLiveEngineHealthAnswer('/action', 503, { liveness: 'ok' })).toBe(false);
  });

  it('the engine really does send one body for 200 and 503, with liveness in it', () => {
    const handler = read('server/src/handlers/health.ts');
    expect(handler).toMatch(/sendJSON\(res, dealerReady \? 200 : 503, status\);/);
    // `liveness` is one of the fields a stranger is still told.
    expect(handler).not.toMatch(/SEAT_MIX_HEALTH_KEYS = new Set\(\[[^\]]*'liveness'/);
  });
});

describe('LAW: a display that fell behind names what held the page', () => {
  beforeEach(() => __resetLongFrameWatchForTests());

  /** A long animation frame entry, shaped as Chrome reports it. */
  const frame = (ms: number, scripts?: unknown[]) => ({
    startTime: 1_000,
    duration: ms,
    blockingDuration: ms - 50,
    styleAndLayoutStart: 1_000 + ms - 40,
    scripts: scripts ?? [
      {
        duration: 20,
        invokerType: 'event-listener',
        invoker: 'BUTTON.onclick',
        sourceFunctionName: 'press',
        sourceURL: 'https://smarter.poker/hub/club-arena/assets/TablePage-abc-v6.js?v=2',
        sourceCharPosition: 5,
      },
      {
        duration: ms - 100,
        invokerType: 'user-callback',
        invoker: 'TimerHandler:setTimeout',
        sourceFunctionName: 'flushWork',
        sourceURL: 'https://smarter.poker/hub/club-arena/assets/vendor-react-xyz-v6.js',
        sourceCharPosition: 4242,
      },
    ],
  });

  it('keeps the worst frame of the last 30 seconds, scripts longest first, file names only', () => {
    noteLongAnimationFrame(frame(900), 1_000_000);
    noteLongAnimationFrame(frame(3_300), 1_001_000);
    noteLongAnimationFrame(frame(400), 1_002_000);
    expect(takeRecentLongFrame(1_003_000)).toEqual({
      longFrameMs: 3_300,
      longFrameBlockedMs: 3_250,
      longFrameLayoutMs: 40,
      longFrameScripts: [
        '3200ms user-callback TimerHandler:setTimeout flushWork vendor-react-xyz-v6.js:4242',
        '20ms event-listener BUTTON.onclick press TablePage-abc-v6.js:5',
      ],
    });
    // Handed over once: the next report starts from nothing.
    expect(takeRecentLongFrame(1_003_000)).toBeNull();
  });

  it('a frame older than 30 seconds explains nothing, and gives way to a newer one', () => {
    noteLongAnimationFrame(frame(3_000), 1_000_000);
    expect(takeRecentLongFrame(1_000_000 + LONG_FRAME_KEEP_MS)).toBeNull();
    noteLongAnimationFrame(frame(3_000), 2_000_000);
    noteLongAnimationFrame(frame(500), 2_000_000 + LONG_FRAME_KEEP_MS + 1);
    expect(takeRecentLongFrame(2_000_000 + LONG_FRAME_KEEP_MS + 2)?.longFrameMs).toBe(500);
  });

  it('an invoker that is a script address keeps its file name only', () => {
    noteLongAnimationFrame(
      frame(800, [
        {
          duration: 700,
          invokerType: 'classic-script',
          invoker: 'https://smarter.poker/hub/club-arena/assets/index-abc-v6.js?session=secret',
          sourceURL: 'https://smarter.poker/hub/club-arena/assets/index-abc-v6.js?session=secret',
        },
      ]),
      1_000_000
    );
    const note = takeRecentLongFrame(1_000_001);
    expect(note?.longFrameScripts).toEqual([
      '700ms classic-script index-abc-v6.js index-abc-v6.js',
    ]);
    expect(JSON.stringify(note)).not.toContain('secret');
    expect(JSON.stringify(note)).not.toContain('smarter.poker');
  });

  it('anything that is not a frame is ignored and never throws', () => {
    for (const junk of [null, undefined, 'x', 7, {}, { duration: 'x' }, { duration: -1 }]) {
      expect(() => noteLongAnimationFrame(junk, 1_000_000)).not.toThrow();
    }
    expect(takeRecentLongFrame(1_000_001)).toBeNull();
  });

  function fellBehind() {
    const c = tableClient();
    const now = Date.now();
    c.inbox = [
      { type: 'EVENT', seq: 1, payload: { type: 'chips_moved' } },
      { type: 'EVENT', seq: 2, payload: { type: 'player_action' } },
    ];
    c.inboxArrivedAt = [now - 5_000, now - 4_990];
    c.lastPageAwayAt = now - 60_000;
    return c;
  }

  it('the fell-behind report carries the frame that held the page', async () => {
    const c = fellBehind();
    noteLongAnimationFrame(frame(3_300));
    c.skipToPresent();
    await flush();
    expect(sink.report).toHaveBeenCalledTimes(1);
    expect(sink.report.mock.calls[0][2]).toMatchObject({
      skippedEvents: 2,
      longFrameMs: 3_300,
      longFrameBlockedMs: 3_250,
      longFrameLayoutMs: 40,
      longFrameScripts: [
        '3200ms user-callback TimerHandler:setTimeout flushWork vendor-react-xyz-v6.js:4242',
        '20ms event-listener BUTTON.onclick press TablePage-abc-v6.js:5',
      ],
    });
  });

  it('a browser that reports no long frames files the report exactly as before', async () => {
    const c = fellBehind();
    c.skipToPresent();
    await flush();
    expect(sink.report).toHaveBeenCalledTimes(1);
    const context = sink.report.mock.calls[0][2];
    expect(context).toMatchObject({ skippedEvents: 2 });
    expect(Object.keys(context).filter((key) => key.startsWith('longFrame'))).toEqual([]);
  });

  describe('the watch', () => {
    const real = (globalThis as { PerformanceObserver?: unknown }).PerformanceObserver;
    afterEach(() => {
      (globalThis as { PerformanceObserver?: unknown }).PerformanceObserver = real;
    });

    function installObserver(supported: string[]) {
      const observed: unknown[] = [];
      let deliver: (entries: unknown[]) => void = () => undefined;
      class FakeObserver {
        static supportedEntryTypes = supported;
        constructor(callback: (list: { getEntries(): unknown[] }) => void) {
          deliver = (entries) => callback({ getEntries: () => entries });
        }
        observe(options: unknown) {
          observed.push(options);
        }
      }
      (globalThis as { PerformanceObserver?: unknown }).PerformanceObserver = FakeObserver;
      return { observed, deliver: (entries: unknown[]) => deliver(entries) };
    }

    it('listens for long animation frames once, where the browser has them', () => {
      const browser = installObserver(['longtask', 'long-animation-frame']);
      watchLongFrames();
      watchLongFrames();
      expect(browser.observed).toEqual([{ type: 'long-animation-frame' }]);
      browser.deliver([frame(700)]);
      expect(takeRecentLongFrame()?.longFrameMs).toBe(700);
    });

    it('does nothing in a browser without them', () => {
      const browser = installObserver(['longtask']);
      watchLongFrames();
      expect(browser.observed).toEqual([]);
      delete (globalThis as { PerformanceObserver?: unknown }).PerformanceObserver;
      __resetLongFrameWatchForTests();
      expect(() => watchLongFrames()).not.toThrow();
    });

    it('a table client starts the watch', () => {
      const client = read('src/services/EngineStateClient.ts');
      expect(client).toMatch(
        /constructor\(opts: EngineStateClientOptions\) \{(?:\s*\/\/[^\n]*\n)+\s*void import\('\.\.\/lib\/longFrameWatch'\)\.then\(\(m\) => m\.watchLongFrames\(\)\)/
      );
      // Never a static import: that puts it in the entry chunk of every visitor.
      expect(client).not.toMatch(/from '\.\.\/lib\/longFrameWatch'/);
    });
  });
});
