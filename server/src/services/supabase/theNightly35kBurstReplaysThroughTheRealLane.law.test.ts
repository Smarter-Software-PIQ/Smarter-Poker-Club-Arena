/**
 * THE NIGHTLY 35K BURST REPLAYS THROUGH THE REAL LANE (December 30 2026).
 *
 * That night an 83-table tournament was handed to a successor, which reloaded
 * every table at once through the event's lane while the tables went on
 * dealing. The database answered in about 100 ms the whole time. The engine
 * timed a call from the moment it was queued, so calls that had waited behind
 * the reload were reported as a slow database; the bulkhead cut the event's
 * bound from 16 to 6; over 200 calls parked, 100 to 290 a minute timed out,
 * knockouts could not be recorded, and the watchdog restarted the event in a
 * loop until a hard engine restart
 * (docs/changelog/2026-12-30-nightly-35k-restart-loop.md).
 *
 * This replays that shape through the engine's real bounded fetch (client.ts)
 * and the process's real EventDatabaseBulkhead, on a fake clock, against a
 * database that always answers in 100 ms: a reload of all 83 tables at once,
 * the tables' own between-hands and mid-hand calls, and a steady stream of
 * knockout and seat reads. It holds what the night needed: the bound is never
 * lowered, no read waits more than a few seconds, and nothing times out. It
 * fails on the engine that served that night (2216a34965b8).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const captured = vi.hoisted(() => ({ fetches: [] as Array<typeof fetch> }));
vi.mock('@supabase/supabase-js', () => ({
  createClient: (_url: string, _key: string, options: { global: { fetch: typeof fetch } }) => {
    captured.fetches.push(options.global.fetch);
    return {};
  },
}));
vi.mock('../errorReporter.js', () => ({ reportError: vi.fn() }));

const REST = 'https://example.test/rest/v1';
const EVENT = {
  tournamentId: '8dc7e413-de2f-40fe-be2b-8e819e709e5a',
  leaseGeneration: '22222222-2222-4222-8222-222222222222',
};
/** The field that night. */
const TABLES = 83;
/** What the gateway measured all night (p95 under 250 ms). */
const DATABASE_MS = 100;
/** Reads one table's reload sends at once (its row, seats, stacks, hand state). */
const RELOAD_READS_AT_ONCE = 4;
/** ...and then one after another (blinds, timers, pending moves). */
const RELOAD_READS_IN_TURN = 3;
/** A table finishes a hand and starts the next about this often. */
const HAND_EVERY_MS = 1_300;
/** A table saves its mid-hand snapshot about this often. */
const SNAPSHOT_EVERY_MS = 2_500;
/** Knockout and seat reads for the whole event: ten a second. */
const FIELD_READ_EVERY_MS = 100;
const PLAY_MS = 30_000;
/** "A few seconds": a third of the 15 s deadline every one of these calls has. */
const LONGEST_READ_WAIT_MS = 5_000;

const HAND_CALL = `${REST}/rpc/fn_f06_retain_hand_continuation`;
const SNAPSHOT_CALL = `${REST}/rpc/save_hand_state_snapshot`;
const TABLE_READ = `${REST}/table_seats?select=id,seat_number,chips&left_at=is.null`;
const FIELD_READ = `${REST}/tournament_players?select=player_id,status,chips`;

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

beforeEach(async () => {
  vi.resetModules();
  captured.fetches.length = 0;
  vi.useFakeTimers({
    now: new Date('2026-12-31T02:46:00Z'),
    toFake: [
      'setTimeout',
      'clearTimeout',
      'setInterval',
      'clearInterval',
      'setImmediate',
      'clearImmediate',
      'Date',
      'performance',
    ],
  });
  // The database: every request answered DATABASE_MS after it is sent.
  vi.stubGlobal(
    'fetch',
    vi.fn(
      (_url: string, init?: RequestInit) =>
        new Promise<Response>((resolve, reject) => {
          const signal = init?.signal ?? undefined;
          const timer = setTimeout(() => resolve(new Response('[]', { status: 200 })), DATABASE_MS);
          signal?.addEventListener(
            'abort',
            () => {
              clearTimeout(timer);
              reject(signal.reason);
            },
            { once: true }
          );
        })
    )
  );
  await import('./client.js');
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('the Nightly 35K burst replays through the real lane', () => {
  it('a reload of all 83 tables at once over live play, on a 100 ms database: the bound is never lowered, no read waits long and nothing times out', async () => {
    const { eventDatabaseBulkhead, EVENT_DB_MAX_IN_FLIGHT } =
      await import('./eventDatabaseBulkhead.js');
    const { runWithTournamentDataAuthority } = await import('./dataActorContext.js');
    const lines: string[] = [];
    vi.spyOn(console, 'warn').mockImplementation((line: unknown) => {
      lines.push(String(line));
    });

    type Kind = 'hand' | 'snapshot' | 'read';
    const waits: Record<Kind, number[]> = { hand: [], snapshot: [], read: [] };
    const failures: string[] = [];
    let open = 0;
    const ask = async (kind: Kind, url: string, method: 'GET' | 'POST'): Promise<void> => {
      const askedAt = performance.now();
      open++;
      try {
        const response = (await runWithTournamentDataAuthority(EVENT, () =>
          captured.fetches[0](url, method === 'POST' ? { method, body: '{}' } : { method })
        )) as Response;
        if (response.status !== 200) failures.push(`${kind}: status ${response.status}`);
      } catch (error) {
        failures.push(`${kind}: ${(error as Error)?.message ?? String(error)}`);
      } finally {
        open--;
        waits[kind].push(performance.now() - askedAt);
      }
    };

    let playing = true;
    const reload = async (): Promise<void> => {
      // The successor's reload: every table at the same moment.
      await Promise.all(
        Array.from({ length: RELOAD_READS_AT_ONCE }, () => ask('read', TABLE_READ, 'GET'))
      );
      for (let i = 0; i < RELOAD_READS_IN_TURN; i++) await ask('read', TABLE_READ, 'GET');
    };
    const hands = async (n: number): Promise<void> => {
      await sleep((n * 37) % HAND_EVERY_MS);
      while (playing) {
        await ask('hand', HAND_CALL, 'POST');
        await sleep(HAND_EVERY_MS);
      }
    };
    const snapshots = async (n: number): Promise<void> => {
      await sleep((n * 71) % SNAPSHOT_EVERY_MS);
      while (playing) {
        await ask('snapshot', SNAPSHOT_CALL, 'POST');
        await sleep(SNAPSHOT_EVERY_MS);
      }
    };
    const field = async (): Promise<void> => {
      while (playing) {
        void ask('read', FIELD_READ, 'GET');
        await sleep(FIELD_READ_EVERY_MS);
      }
    };

    let lowestBound = EVENT_DB_MAX_IN_FLIGHT;
    let mostParked = 0;
    const look = (): void => {
      const lane = eventDatabaseBulkhead
        .snapshot()
        .events.find((event) => event.key === EVENT.tournamentId);
      if (!lane) return;
      if (lane.limit < lowestBound) lowestBound = lane.limit;
      if (lane.parked > mostParked) mostParked = lane.parked;
    };

    // Live play first, so the engine has its measured round trip, as it had.
    const work: Array<Promise<void>> = [];
    for (let n = 0; n < TABLES; n++) work.push(hands(n), snapshots(n));
    work.push(field());
    for (let at = 0; at < 5_000; at += 50) {
      await vi.advanceTimersByTimeAsync(50);
      look();
    }
    // The hand-off: all 83 tables reload at once.
    for (let n = 0; n < TABLES; n++) work.push(reload());
    for (let at = 0; at < PLAY_MS; at += 50) {
      await vi.advanceTimersByTimeAsync(50);
      look();
    }
    playing = false;
    for (let at = 0; at < 20_000 && open > 0; at += 50) {
      await vi.advanceTimersByTimeAsync(50);
      look();
    }
    await vi.advanceTimersByTimeAsync(HAND_EVERY_MS + SNAPSHOT_EVERY_MS);
    await Promise.all(work);

    const longest = (kind: Kind) => Math.max(0, ...waits[kind]);
    // The replay is the incident's size, not a token load.
    expect(waits.read.length).toBeGreaterThanOrEqual(
      TABLES * (RELOAD_READS_AT_ONCE + RELOAD_READS_IN_TURN) + PLAY_MS / FIELD_READ_EVERY_MS
    );
    expect(waits.hand.length).toBeGreaterThan(1_500);
    expect(mostParked, 'the reload never queued: this is not the burst').toBeGreaterThan(50);
    expect(open).toBe(0);

    expect(failures, 'a call failed or timed out').toEqual([]);
    expect(lowestBound, "the event's bound was lowered").toBe(EVENT_DB_MAX_IN_FLIGHT);
    expect(
      lines.filter((line) => line.includes('bound lowered')),
      'the bulkhead reported congestion on a 100 ms database'
    ).toEqual([]);
    expect(longest('read'), 'a read waited too long').toBeLessThanOrEqual(LONGEST_READ_WAIT_MS);
    expect(longest('hand'), 'a between-hands call waited too long').toBeLessThanOrEqual(
      LONGEST_READ_WAIT_MS
    );
    expect(longest('snapshot')).toBeLessThanOrEqual(LONGEST_READ_WAIT_MS);
    eventDatabaseBulkhead.openForShutdown();
    console.info(
      `[replay] reads=${waits.read.length} hands=${waits.hand.length} snapshots=${waits.snapshot.length} mostParked=${mostParked} longest read=${Math.round(longest('read'))}ms hand=${Math.round(longest('hand'))}ms snapshot=${Math.round(longest('snapshot'))}ms lowestBound=${lowestBound}`
    );
  }, 120_000);
});
