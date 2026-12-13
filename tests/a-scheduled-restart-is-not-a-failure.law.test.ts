/**
 * LAW: A SCHEDULED RESTART IS NOT A FAILURE (Realtime Phase 4, 2026-09-05)
 *
 * The engine restarts inside an announced break at :55 of every hour and is
 * away for two to three minutes (CLAUDE.md 13). Until this phase nothing on
 * the TRANSPORT knew that. The maintenance frame went straight past
 * `EngineStateClient` to `TablePage`, which drew a countdown while the ladder
 * underneath treated the silence as a box that had died:
 *
 *   1s, 2s, 4s, 8s, 16s, 30s, 30s ... maxRetries at about three minutes
 *   -> status 'failed'
 *   -> TablePage's twenty-second failsafe reloads the page
 *
 * That is a scheduled, hourly page reload under a seated player who had just
 * been told their seat would survive - discarding the felt, the overlays and
 * any armed pre-action, to arrive at a box that is still booting. On the way
 * it also asks GoTrue whether the session is alive, because three failed
 * handshakes in a row is the shape of the 2026-09-03 outage; here it is not,
 * and every connected browser asking auth at once for an answer the server
 * already gave is the storm this phase exists to stop.
 *
 * PINS
 *   1. The client reads `resume_expected_at` off the maintenance frame and
 *      remembers the window, with a grace so ONE announcement cannot disable
 *      the failsafe forever.
 *   2. Inside the window the ladder never reaches 'failed'.
 *   3. Inside the window it polls at a flat cadence instead of doubling, so a
 *      table that could return at :58:02 does not wait until :58:30.
 *   4. Inside the window it does not ask GoTrue.
 *   5. TablePage's failsafe independently refuses to reload during a break,
 *      because a browser that LOADED during the outage never received the
 *      frame - there was no socket to receive it on.
 *   6. An engine that does not send the field leaves the ladder exactly as it
 *      was. The frame is additive.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  CLOSE_RATE_LIMITED,
  EngineStateClient,
  RESTART_POLL_MS,
  RESTART_WINDOW_GRACE_MS,
} from '../src/services/EngineStateClient';
import { sliceMethod, sliceEnclosingBlock, blankNonCode } from './helpers/sourceWindow';

const ROOT = join(__dirname, '..');
const CLIENT = readFileSync(join(ROOT, 'src', 'services', 'EngineStateClient.ts'), 'utf8');
const TABLE_PAGE = readFileSync(join(ROOT, 'src', 'pages', 'TablePage.tsx'), 'utf8');
const BREAK = readFileSync(
  join(ROOT, 'server', 'src', 'maintenance', 'MaintenanceBreak.ts'),
  'utf8'
);

describe('LAW 1 - the transport reads the announcement', () => {
  it('the engine puts the two numbers on the maintenance frame', () => {
    const payload = sliceMethod(BREAK, 'private eventPayload(');
    expect(payload).toContain('restart_in_ms');
    expect(payload).toContain('resume_expected_at');
  });

  it('resume_expected_at is derived from the pinned constants, never guessed', () => {
    const fn = sliceMethod(BREAK, 'private resumeExpectedAt(): number {');
    expect(fn).toContain('MaintenanceBreak.LAST_HAND_LEAD_MS');
    expect(fn).toContain('MaintenanceBreak.BREAK_DURATION_MS');
    // At counting_down the end is already fixed and must be used as-is.
    expect(fn).toContain('if (this.breakEndsAt > 0) return this.breakEndsAt');
  });

  it('the client latches the window off that frame, plus a grace', () => {
    // The frame goes through the SAME door as the database reading below, so
    // the two cannot disagree about which wins (audit, 2026-09-05).
    const block = sliceEnclosingBlock(CLIENT, 'this.noteScheduledRestart(p.resume_expected_at)');
    expect(block).toContain('resume_expected_at');
    const setter = sliceMethod(CLIENT, 'noteScheduledRestart(resumeExpectedAt: number');
    expect(setter).toContain('RESTART_WINDOW_GRACE_MS');
  });

  it('the grace expires, so one announcement cannot disable the failsafe forever', () => {
    expect(RESTART_WINDOW_GRACE_MS).toBeGreaterThan(0);
    // Comfortably longer than a slow boot, comfortably shorter than the hour
    // until the next break - otherwise the windows would join up.
    expect(RESTART_WINDOW_GRACE_MS).toBeLessThan(10 * 60 * 1000);
    const fn = sliceMethod(CLIENT, 'private inAnnouncedRestart(): boolean {');
    /* serverNow(), not Date.now(), since the Phase 5 audit (2026-09-06).
       `restartWindowUntil` is `resume_expected_at` - the ENGINE's stamp - plus
       the grace, so measuring it against the device clock let a skewed phone
       leave the window early and escalate its ladder into the very restart
       this window exists to wait out. */
    expect(fn).toContain('serverNow() < this.restartWindowUntil');
  });
});

describe('LAW 2/3 - inside the window it waits, it does not fail', () => {
  const ladder = sliceMethod(CLIENT, 'private scheduleReconnect(): void {');

  it("never reaches 'failed' while waiting out a restart", () => {
    const code = blankNonCode(ladder);
    const guard = code.indexOf('waitingOutARestart');
    const failed = code.indexOf('this.opts.maxRetries');
    expect(guard).toBeGreaterThan(0);
    // The restart branch is decided BEFORE the maxRetries branch, so it wins.
    expect(guard).toBeLessThan(failed);
    expect(ladder).toMatch(
      /} else if \(waitingOutARestart\) \{\s*this\.setStatus\('reconnecting'\)/
    );
  });

  it('polls at a flat cadence instead of doubling', () => {
    expect(ladder).toContain('waitingOutARestart\n      ? RESTART_POLL_MS');
    // Fast enough that nobody watches a dead table after the engine returns,
    // slow enough that a few hundred sockets are not a storm.
    expect(RESTART_POLL_MS).toBeGreaterThanOrEqual(2_000);
    expect(RESTART_POLL_MS).toBeLessThanOrEqual(10_000);
  });

  it('a missing table still wins over the restart window', () => {
    /* 4404 means the table is gone, which a restart does not change: it must
       keep announcing 'idle' rather than "reconnecting through the break".
       Guaranteed twice - the flag itself excludes a missing table, and the
       missing-table branch is still evaluated first. */
    expect(ladder).toContain(
      'const waitingOutARestart = !this.tableMissing && this.inAnnouncedRestart()'
    );
    const code = blankNonCode(ladder);
    expect(code.indexOf('if (this.tableMissing)')).toBeLessThan(
      code.indexOf('} else if (waitingOutARestart)')
    );
  });
});

describe('LAW 4 - it does not ask GoTrue about a restart it was told about', () => {
  it('the session check is skipped inside the window', () => {
    const block = sliceEnclosingBlock(CLIENT, 'HANDSHAKE_FAILURES_BEFORE_SESSION_CHECK &&');
    expect(block).toContain('!this.inAnnouncedRestart()');
  });

  it('and still runs when there is no announced restart', () => {
    // The guard narrows the check; it must not delete it. 2026-09-03 is why
    // the check exists at all.
    expect(CLIENT).toContain('this.checkSessionThenReconnect(');
    expect(CLIENT).toContain('HANDSHAKE_FAILURES_BEFORE_SESSION_CHECK');
  });
});

describe('LAW 5 - no outage or break can trigger a generic page reload', () => {
  it('TablePage does not own a generic reload failsafe', () => {
    const code = blankNonCode(TABLE_PAGE);
    expect(code).not.toContain('window.location.reload()');
    expect(code).not.toContain('ca_ws_autoreload_at');
  });

  it('that guard reads the DATABASE-backed break, not the socket frame', () => {
    // useMaintenanceBreak refreshes from fn_maintenance_break_state, which is
    // the only source a browser that loaded mid-outage can reach.
    const hook = readFileSync(join(ROOT, 'src', 'hooks', 'useMaintenanceBreak.ts'), 'utf8');
    expect(hook).toContain('fn_maintenance_break_state');
  });
});

describe('LAW 6 - additive: an engine without the field changes nothing', () => {
  it('a frame with no resume_expected_at leaves the window closed', () => {
    const setter = sliceMethod(CLIENT, 'noteScheduledRestart(resumeExpectedAt: number');
    expect(setter).toContain("typeof resumeExpectedAt !== 'number'");
    expect(setter).toContain('!Number.isFinite(resumeExpectedAt)');
    expect(setter).toContain('resumeExpectedAt <= 0');
  });

  it('and the field starts at zero, which means no window', () => {
    expect(CLIENT).toMatch(/private restartWindowUntil = 0;/);
  });
});

/**
 * LAW 7 - THE FRAME REACHES ONLY THE SOCKETS THAT WERE THERE.
 *
 * The break broadcasts once at :53 and once at :55, and `TableStateHub`
 * delivers to CURRENT subscribers; it retains an event for a late joiner only
 * if the event asks, and never for more than HUB_MAX_EVENT_REPLAY_MS (sixty
 * seconds), which does not span a seven-minute break.
 *
 * So a player who sat down at :54 - every hour, the population most likely to
 * need this - learned nothing, their window stayed shut, and Phase 4 did
 * nothing for them. The database is the authority on the break (CLAUDE.md 13
 * rule 3) and `useMaintenanceBreak` already reads it; this is the wire from
 * that reading into the ladder.
 */
describe('LAW 7 - a player who joins after the announcement is covered too', () => {
  const HOOK = readFileSync(join(ROOT, 'src', 'hooks', 'useEngineTableState.ts'), 'utf8');

  it('the transport accepts a restart it was told about from outside', () => {
    expect(CLIENT).toMatch(/noteScheduledRestart\(resumeExpectedAt: number \| null \| undefined\)/);
  });

  it('it is monotonic, so a stale read cannot shorten a live window', () => {
    const setter = sliceMethod(CLIENT, 'noteScheduledRestart(resumeExpectedAt: number');
    expect(setter).toContain(
      'if (until > this.restartWindowUntil) this.restartWindowUntil = until'
    );
  });

  it('the hook wires the break into the client, and seeds it before connecting', () => {
    expect(HOOK).toContain('scheduledRestartUntil');
    const code = blankNonCode(HOOK);
    const seed = code.indexOf('client.noteScheduledRestart(scheduledRestartUntilRef.current)');
    const connect = code.indexOf('void client.connect()');
    expect(seed, 'the window is not seeded at mount').toBeGreaterThan(-1);
    expect(seed, 'seeded AFTER connecting, so the first retries still escalate').toBeLessThan(
      connect
    );
  });

  it('a later break is pushed in without tearing the socket down', () => {
    // The value is read through a ref inside the connect effect and pushed by
    // its own effect: joining the connect effect's deps would rebuild the
    // socket the moment a break started.
    expect(HOOK).toContain('scheduledRestartUntilRef');
    expect(HOOK).toMatch(
      /useEffect\(\(\) => \{\s*clientRef\.current\?\.noteScheduledRestart\(scheduledRestartUntil\);\s*\}, \[scheduledRestartUntil\]\)/
    );
    expect(HOOK).toMatch(/\}, \[tableId, enabled\]\);/);
  });

  it('TablePage passes the DATABASE-backed break, and reads it before the socket', () => {
    expect(TABLE_PAGE).toContain(
      'scheduledRestartUntil: maintenanceBreak.active ? maintenanceBreak.breakEndsAtMs : null'
    );
    const code = blankNonCode(TABLE_PAGE);
    expect(
      code.indexOf('useMaintenanceBreak(tableId)'),
      'the break must be read before the socket that consumes it'
    ).toBeLessThan(code.indexOf('useEngineTableState('));
  });
});

describe('LAW 8 - 4429 CLOSE_RATE_LIMITED always backs off past RESTART_POLL_MS even during an announced restart', () => {
  const originalWebSocket = globalThis.WebSocket;

  afterEach(() => {
    localStorage.removeItem('ca_ws_mux');
    vi.useRealTimers();
    vi.restoreAllMocks();
    (globalThis as unknown as { WebSocket: unknown }).WebSocket = originalWebSocket;
  });

  it('backs off exponentially past RESTART_POLL_MS on 4429 during announced restart and resets once a socket opens cleanly', async () => {
    localStorage.setItem('ca_ws_mux', '0');
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-12T10:00:00.000Z'));
    vi.spyOn(Math, 'random').mockReturnValue(0);

    const sockets: FakeSocket[] = [];
    class FakeSocket {
      static readonly CONNECTING = 0;
      static readonly OPEN = 1;
      static readonly CLOSING = 2;
      static readonly CLOSED = 3;
      readyState = FakeSocket.CONNECTING;
      onopen: (() => void) | null = null;
      onclose: ((ev: { code: number; reason: string }) => void) | null = null;
      onmessage: ((ev: { data: string }) => void) | null = null;
      onerror: (() => void) | null = null;
      constructor(
        public url: string,
        public protocols?: string | string[]
      ) {
        sockets.push(this);
      }
      send() {}
      close() {
        this.readyState = FakeSocket.CLOSED;
      }
    }
    (globalThis as unknown as { WebSocket: unknown }).WebSocket = FakeSocket;

    const scheduledDelays: number[] = [];
    const realSetTimeout = window.setTimeout.bind(window);
    vi.spyOn(window, 'setTimeout').mockImplementation(((
      fn: TimerHandler,
      delay?: number,
      ...args: unknown[]
    ) => {
      if (typeof delay === 'number') scheduledDelays.push(delay);
      return realSetTimeout(fn, delay, ...args);
    }) as typeof window.setTimeout);

    const statuses: string[] = [];
    const client = new EngineStateClient({
      baseUrl: 'https://engine.smarter.poker',
      tableId: 'tbl-rate-limit-restart',
      getToken: async () => 'jwt-test-token',
      onSnapshot: () => {},
      onStatus: (s) => statuses.push(s),
    });

    // Latch an active announced restart window (2 minutes ahead).
    client.noteScheduledRestart(Date.now() + 120_000);
    await client.connect();
    expect(sockets).toHaveLength(1);

    // 1. Server refuses with 4429 CLOSE_RATE_LIMITED during the announced restart.
    scheduledDelays.length = 0;
    sockets[0].readyState = FakeSocket.CLOSED;
    sockets[0].onclose?.({ code: CLOSE_RATE_LIMITED, reason: 'rate_limited' });

    // Must NOT clamp to RESTART_POLL_MS (5_000): retryCount jumped to 4 -> 5 -> 16_000ms.
    expect(scheduledDelays).toHaveLength(1);
    expect(scheduledDelays[0]).toBeGreaterThan(RESTART_POLL_MS);
    expect(scheduledDelays[0]).toBe(16_000);
    // Still inside the announced restart window, so status stays 'reconnecting' (never 'failed').
    expect(statuses[statuses.length - 1]).toBe('reconnecting');

    // 2. Advance 16s to open socket #2, receive a second 4429 -> escalates to 30_000ms maxDelay.
    await vi.advanceTimersByTimeAsync(16_000);
    expect(sockets).toHaveLength(2);
    scheduledDelays.length = 0;
    sockets[1].readyState = FakeSocket.CLOSED;
    sockets[1].onclose?.({ code: CLOSE_RATE_LIMITED, reason: 'rate_limited' });
    expect(scheduledDelays).toHaveLength(1);
    expect(scheduledDelays[0]).toBe(30_000);

    // 3. Advance 30s to open socket #3, which opens cleanly -> resets rateLimitedBackoff.
    await vi.advanceTimersByTimeAsync(30_000);
    expect(sockets).toHaveLength(3);
    sockets[2].readyState = FakeSocket.OPEN;
    sockets[2].onopen?.();
    expect(statuses[statuses.length - 1]).toBe('connected');

    // 4. A subsequent normal 1006 drop inside the same announced restart returns to RESTART_POLL_MS.
    scheduledDelays.length = 0;
    sockets[2].readyState = FakeSocket.CLOSED;
    sockets[2].onclose?.({ code: 1006, reason: '' });
    expect(scheduledDelays).toHaveLength(1);
    expect(scheduledDelays[0]).toBe(RESTART_POLL_MS);

    client.disconnect();
  });
});
