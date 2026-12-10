/**
 * The original View request owns its finite preparation across its warm recovery.
 * These tests connect the real src/services/tableWarmup.ts and
 * src/services/EngineSocketMux.ts; only the auth, roster and physical wire are fixtures.
 * The responsive-wire/no-target-snapshot sequence reproduces Post-Deploy
 * 48344424736 attempt 2, where the third View action abandoned its recovering facade.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ token: vi.fn(), roster: vi.fn() }));
vi.mock('../src/lib/authToken', () => ({ getFreshAccessToken: h.token }));
vi.mock('../src/services/TableService', () => ({
  tableService: { getSeatedPlayers: h.roster },
}));
vi.mock('../src/utils/ChunkPreloader', () => ({ preloadRoute: vi.fn() }));

class PhysicalSocket {
  static instances: PhysicalSocket[] = [];
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSED = 3;
  readyState = 0;
  sent: string[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  onclose: ((event: { code?: number; reason?: string }) => void) | null = null;

  constructor(
    readonly url: string,
    readonly protocols?: unknown
  ) {
    PhysicalSocket.instances.push(this);
  }
  send(raw: string) {
    this.sent.push(raw);
  }
  close(code = 1000, reason = 'closed') {
    this.readyState = 3;
    this.onclose?.({ code, reason });
  }
  open() {
    this.readyState = 1;
    this.onopen?.();
  }
  frame(frame: unknown) {
    this.onmessage?.({ data: JSON.stringify(frame) });
  }
}

const TABLE = 'aaaaaaaa-1111-4111-8111-111111111111';
const OTHER = 'bbbbbbbb-2222-4222-8222-222222222222';
const TOKEN = 'fixture-account-a';
const ROWS = [{ user_id: 'viewer', seat_number: 1, stack: 100 }];
let warm: typeof import('../src/services/tableWarmup');
let mux: typeof import('../src/services/EngineSocketMux').engineSocketMux;
let acquire: ReturnType<typeof vi.spyOn>;

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

function observe(request: Promise<void>) {
  const entered = vi.fn();
  const failed = vi.fn();
  const done = request.then(entered, failed);
  return { entered, failed, done };
}

const flush = () => vi.advanceTimersByTimeAsync(0);
const latestSocket = () => PhysicalSocket.instances.at(-1)!;
const frames = (socket: PhysicalSocket, type: string) =>
  socket.sent.map((raw) => JSON.parse(raw)).filter((frame) => frame.type === type);
const snapshot = (socket: PhysicalSocket, tableId = TABLE, seq = 1) =>
  socket.frame({ type: 'SNAPSHOT', tableId, seq, state: { handNumber: 42 } });

function occupyThreeLiveSlots() {
  const baseUrl =
    import.meta.env.VITE_GAME_SERVER_URL ||
    (import.meta.env.PROD ? 'https://engine.smarter.poker' : 'http://localhost:8080');
  const ids = [
    'cccccccc-3333-4333-8333-333333333333',
    'dddddddd-4444-4444-8444-444444444444',
    'eeeeeeee-5555-4555-8555-555555555555',
  ];
  const live = ids.map((id) => mux.acquire(baseUrl, id, TOKEN));
  const acknowledge = (socket: PhysicalSocket) => {
    for (const tableId of ids) {
      socket.frame({ type: 'SUBSCRIBED', tableId });
      snapshot(socket, tableId);
    }
  };
  return { baseUrl, live, acknowledge };
}

async function start(signal?: AbortSignal) {
  const request = observe(warm.prepareTableForEntry(TABLE, signal));
  await flush();
  const socket = latestSocket();
  socket.open();
  socket.frame({ type: 'SUBSCRIBED', tableId: TABLE });
  await flush();
  const facade = acquire.mock.results[0]
    .value as import('../src/services/EngineSocketMux').MuxTableSocket;
  return { ...request, socket, facade };
}

beforeEach(async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-12-09T19:15:20.000Z'));
  vi.resetModules();
  localStorage.clear();
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
  PhysicalSocket.instances = [];
  vi.stubGlobal('WebSocket', PhysicalSocket as unknown as typeof WebSocket);
  h.token.mockReset().mockResolvedValue(TOKEN);
  h.roster.mockReset().mockResolvedValue(ROWS);
  ({ engineSocketMux: mux } = await import('../src/services/EngineSocketMux'));
  acquire = vi.spyOn(mux, 'acquireWarm');
  warm = await import('../src/services/tableWarmup');
});

afterEach(() => {
  warm.__resetTableWarmupForTests();
  mux.closeOfflineTransport();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('a clicked table keeps only its own bounded preparation', () => {
  it('follows its table-only recovery and waits for the replacement acknowledgement and state', async () => {
    const request = await start();
    await vi.advanceTimersByTimeAsync(4_000);
    request.socket.frame({ type: 'PING', ts: 1 });
    snapshot(request.socket, OTHER);
    await vi.advanceTimersByTimeAsync(1_000);

    expect(request.failed).not.toHaveBeenCalled();
    expect(request.entered).not.toHaveBeenCalled();
    expect(PhysicalSocket.instances).toHaveLength(1);
    expect(request.facade.readyState).toBe(3);
    expect(frames(request.socket, 'UNSUBSCRIBE')).toEqual([
      { type: 'UNSUBSCRIBE', tableId: TABLE },
    ]);
    expect(frames(request.socket, 'SUBSCRIBE')).toHaveLength(2);
    expect(h.roster).toHaveBeenCalledExactlyOnceWith(TABLE);

    snapshot(request.socket);
    await flush();
    expect(request.entered).not.toHaveBeenCalled();
    request.socket.frame({ type: 'SUBSCRIBED', tableId: TABLE });
    await request.done;
    expect(request.entered).toHaveBeenCalledOnce();
    expect(request.failed).not.toHaveBeenCalled();
  });

  it('follows its silent physical transport recovery without accepting the retired wire', async () => {
    const request = await start();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(request.failed).not.toHaveBeenCalled();
    expect(PhysicalSocket.instances).toHaveLength(2);
    expect(request.socket.readyState).toBe(3);
    snapshot(request.socket);
    await flush();
    expect(request.entered).not.toHaveBeenCalled();

    const replacement = latestSocket();
    replacement.open();
    replacement.frame({ type: 'SUBSCRIBED', tableId: TABLE });
    replacement.frame({ type: 'SNAPSHOT', tableId: TABLE, seq: 1, state: null });
    replacement.frame({ type: 'PING', ts: 2 });
    snapshot(replacement, OTHER);
    await flush();
    expect(request.entered).not.toHaveBeenCalled();
    snapshot(replacement);
    await request.done;
    expect(request.entered).toHaveBeenCalledOnce();
  });

  it('keeps the original deadline through repeated owned recovery and never opens late', async () => {
    const request = await start();
    for (let recovery = 0; recovery < 2; recovery++) {
      await vi.advanceTimersByTimeAsync(4_000);
      request.socket.frame({ type: 'PING', ts: recovery });
      await vi.advanceTimersByTimeAsync(1_000);
      expect(request.failed).not.toHaveBeenCalled();
      request.socket.frame({ type: 'SUBSCRIBED', tableId: TABLE });
      await flush();
    }
    await vi.advanceTimersByTimeAsync(4_999);
    expect(request.failed).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await request.done;
    expect(request.failed).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ message: 'Table Preparation Timed Out' })
    );
    latestSocket().open();
    latestSocket().frame({ type: 'SUBSCRIBED', tableId: TABLE });
    snapshot(latestSocket());
    await flush();
    expect(request.entered).not.toHaveBeenCalled();
  });

  it('counts a pending auth read against the same absolute deadline', async () => {
    const token = deferred<string>();
    h.token.mockReturnValue(token.promise);
    const request = observe(warm.prepareTableForEntry(TABLE));
    await vi.advanceTimersByTimeAsync(8_000);
    token.resolve(TOKEN);
    await flush();
    const socket = latestSocket();
    socket.open();
    socket.frame({ type: 'SUBSCRIBED', tableId: TABLE });
    await vi.advanceTimersByTimeAsync(4_000);
    socket.frame({ type: 'PING', ts: 1 });
    await vi.advanceTimersByTimeAsync(1_000);
    socket.frame({ type: 'SUBSCRIBED', tableId: TABLE });
    await vi.advanceTimersByTimeAsync(1_999);
    expect(request.failed).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await request.done;
    expect(request.failed).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ message: 'Table Preparation Timed Out' })
    );
    expect(request.entered).not.toHaveBeenCalled();
  });

  it('refuses a late snapshot even if a suspended timer has not fired', async () => {
    const request = await start();
    vi.setSystemTime(Date.now() + 15_001);
    snapshot(request.socket);
    await flush();
    await request.done;
    expect(request.failed).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ message: 'Table Preparation Timed Out' })
    );
    expect(request.entered).not.toHaveBeenCalled();
  });

  it('cannot carry a recovery across a changed authentication token', async () => {
    const request = await start();
    h.token.mockResolvedValue('fixture-account-b');
    await vi.advanceTimersByTimeAsync(4_000);
    request.socket.frame({ type: 'PING', ts: 1 });
    await vi.advanceTimersByTimeAsync(1_000);
    await request.done;
    expect(request.failed).toHaveBeenCalledOnce();
    const replacement = latestSocket();
    expect(replacement.protocols).toEqual(['bearer', 'fixture-account-b']);
    replacement.open();
    replacement.frame({ type: 'SUBSCRIBED', tableId: TABLE });
    snapshot(replacement);
    await flush();
    expect(request.entered).not.toHaveBeenCalled();
  });

  it.each([
    'OBSERVERS_RESTRICTED',
    'CLUB_MEMBERSHIP_REQUIRED',
    'BANNED',
    'TABLE_NOT_FOUND',
    'TABLE_CAP',
    'SUB_FAILED',
  ])('preserves the terminal engine refusal %s without recovery', async (code) => {
    const request = await start();
    request.socket.frame({ type: 'ERROR', tableId: TABLE, code });
    await flush();
    await request.done;
    expect(request.failed).toHaveBeenCalledOnce();
    expect(request.entered).not.toHaveBeenCalled();
    expect(acquire).toHaveBeenCalledOnce();
    expect(h.token).toHaveBeenCalledOnce();
  });

  it.each([
    [1000, 'released'],
    [4901, 'superseded by newer acquire'],
    [4001, 'browser offline'],
  ])('does not follow an unrelated close %s / %s', async (code, reason) => {
    const request = await start();
    request.facade.close(code as number, reason as string);
    await flush();
    await request.done;
    expect(request.failed).toHaveBeenCalledOnce();
    expect(request.entered).not.toHaveBeenCalled();
    expect(acquire).toHaveBeenCalledOnce();
  });

  it('does no preparation for an already cancelled click', async () => {
    const owner = new AbortController();
    owner.abort();
    const request = observe(warm.prepareTableForEntry(TABLE, owner.signal));
    await request.done;
    expect(request.failed).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ name: 'AbortError' })
    );
    expect(h.roster).not.toHaveBeenCalled();
    expect(h.token).not.toHaveBeenCalled();
    expect(acquire).not.toHaveBeenCalled();
  });

  it('cancels its waiter during recovery and cannot open when replacement auth finishes', async () => {
    const owner = new AbortController();
    const request = await start(owner.signal);
    const token = deferred<string>();
    h.token.mockReturnValue(token.promise);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(request.failed).not.toHaveBeenCalled();
    owner.abort();
    await flush();
    await request.done;
    expect(request.failed).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ name: 'AbortError' })
    );
    token.resolve(TOKEN);
    await flush();
    latestSocket().open();
    latestSocket().frame({ type: 'SUBSCRIBED', tableId: TABLE });
    snapshot(latestSocket());
    await flush();
    expect(request.entered).not.toHaveBeenCalled();
  });

  it('detaches the pending state waiter when its caller cancels', async () => {
    const owner = new AbortController();
    const request = await start(owner.signal);
    expect(request.facade.isPreparingEntry()).toBe(true);
    owner.abort();
    await request.done;
    expect(request.facade.isPreparingEntry()).toBe(false);
    snapshot(request.socket);
    await flush();
    expect(request.entered).not.toHaveBeenCalled();
  });

  it.each(['caller cancellation', 'roster failure'])(
    'releases a prepared fourth slot after %s while its roster is pending',
    async (failure) => {
      const roster = deferred<typeof ROWS>();
      h.roster.mockReturnValue(roster.promise);
      const occupied = occupyThreeLiveSlots();
      const owner = new AbortController();
      const request = await start(owner.signal);
      occupied.acknowledge(request.socket);
      snapshot(request.socket);
      await flush();
      expect(request.entered).not.toHaveBeenCalled();
      expect(request.facade.isPreparingEntry()).toBe(true);
      expect(mux.acquireWarm(occupied.baseUrl, OTHER, TOKEN)).toBeNull();

      if (failure === 'caller cancellation') owner.abort();
      else roster.reject(new Error('roster refused after state'));
      await flush();
      expect(request.failed).toHaveBeenCalledOnce();
      await request.done;
      expect(request.facade.isPreparingEntry()).toBe(false);
      expect(mux.acquireWarm(occupied.baseUrl, OTHER, TOKEN)).not.toBeNull();
      expect(request.facade.readyState).toBe(3);
      expect(occupied.live.every((facade) => facade.readyState === 1)).toBe(true);
      roster.resolve(ROWS);
      await flush();
      expect(request.entered).not.toHaveBeenCalled();
    }
  );

  it('keeps a successful fourth slot selected until its real table adopts the state', async () => {
    const occupied = occupyThreeLiveSlots();
    const request = await start();
    occupied.acknowledge(request.socket);
    snapshot(request.socket);
    await request.done;
    expect(request.entered).toHaveBeenCalledOnce();
    expect(mux.acquireWarm(occupied.baseUrl, OTHER, TOKEN)).toBeNull();

    const adopted = mux.acquire(occupied.baseUrl, TABLE, TOKEN);
    const received = vi.fn();
    adopted.onmessage = received;
    await flush();
    expect(adopted.readyState).toBe(1);
    expect(received).toHaveBeenCalledWith({ data: expect.stringContaining('42') });
    expect(request.facade.isPreparingEntry()).toBe(false);
    expect(occupied.live.every((facade) => facade.readyState === 1)).toBe(true);
  });

  it('cancels only its own prepared pin while another request still owns the same state', async () => {
    const roster = deferred<typeof ROWS>();
    h.roster.mockReturnValue(roster.promise);
    const firstOwner = new AbortController();
    const first = await start(firstOwner.signal);
    const second = observe(warm.prepareTableForEntry(TABLE));
    await flush();
    snapshot(first.socket);
    await flush();
    firstOwner.abort();
    await first.done;
    expect(first.failed).toHaveBeenCalledOnce();
    expect(first.facade.isPreparingEntry()).toBe(true);
    expect(second.failed).not.toHaveBeenCalled();
    expect(second.entered).not.toHaveBeenCalled();

    roster.resolve(ROWS);
    await second.done;
    expect(second.entered).toHaveBeenCalledOnce();
    expect(first.entered).not.toHaveBeenCalled();
    expect(first.facade.isPreparingEntry()).toBe(true);
  });

  it('retains a roster error and does not turn socket recovery into a roster retry', async () => {
    const roster = deferred<typeof ROWS>();
    h.roster.mockReturnValue(roster.promise);
    const request = await start();
    const error = new Error('roster refused');
    roster.reject(error);
    await request.done;
    expect(request.failed).toHaveBeenCalledExactlyOnceWith(error);
    expect(request.facade.isPreparingEntry()).toBe(false);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(h.roster).toHaveBeenCalledOnce();
    expect(request.entered).not.toHaveBeenCalled();
  });

  it('revalidates recovered state when the original snapshot preceded the roster', async () => {
    const roster = deferred<typeof ROWS>();
    h.roster.mockReturnValue(roster.promise);
    const request = await start();
    snapshot(request.socket);
    await flush();
    const startedAt = Date.now();
    await vi.advanceTimersByTimeAsync(1);
    request.socket.frame({ type: 'PING', ts: 1 });
    request.facade.recoverAfterUnansweredProbe(startedAt);
    await flush();
    roster.resolve(ROWS);
    await flush();
    expect(request.entered).not.toHaveBeenCalled();
    expect(request.failed).not.toHaveBeenCalled();
    request.socket.frame({ type: 'SUBSCRIBED', tableId: TABLE });
    snapshot(request.socket);
    await request.done;
    expect(request.entered).toHaveBeenCalledOnce();
  });

  it('does not borrow a different owner after state arrived but before the roster', async () => {
    const roster = deferred<typeof ROWS>();
    h.roster.mockReturnValue(roster.promise);
    const request = await start();
    snapshot(request.socket);
    await flush();
    const baseUrl = request.socket.url.replace(/^ws/, 'http').split('/ws/multi')[0];
    mux.acquire(baseUrl, TABLE, TOKEN);
    await flush();
    roster.resolve(ROWS);
    await request.done;
    expect(request.failed).toHaveBeenCalledOnce();
    expect(request.entered).not.toHaveBeenCalled();
  });
});
