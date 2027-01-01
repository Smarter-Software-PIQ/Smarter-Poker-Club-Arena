import { afterEach, describe, expect, it, vi } from 'vitest';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { EngineTelemetry } from '../engine/EngineTelemetry.js';
import { GameServer } from '../GameServer.js';
import { createRouter } from '../router.js';
import { STALL_WATCH_FAMILIES, stallWatchExposition } from './stallWatchExposition.js';

afterEach(() => vi.restoreAllMocks());

/**
 * The database stall watch reads /metrics/stall-watch every ten seconds
 * (2026-12-31). It used to be sent the whole of /metrics for these lines.
 */
const table = (n: number, ms: number, over: Record<string, unknown> = {}) => ({
  tableId: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`,
  dealable: 6,
  liveDecisionClock: false,
  paused: false,
  msSinceProgress: ms,
  ...over,
});

const engineWith = (liveness: unknown[], activeTables = 3) => {
  const telemetry = new EngineTelemetry();
  for (let i = 0; i < activeTables; i++)
    (telemetry as unknown as { tableTimings: Map<string, unknown[]> }).tableTimings.set(`t${i}`, [
      { dealMs: 1, evalMs: 1, totalMs: 1, timestamp: i },
    ]);
  (telemetry as unknown as { tableTimings: Map<string, unknown[]> }).tableTimings.set('idle', []);
  return {
    telemetry,
    server: Object.assign(Object.create(GameServer.prototype), {
      tableEngines: new Map([['e', { telemetry }]]),
      maintenanceBreak: { isActive: () => false },
      tableLivenessSnapshot: () => liveness,
    }) as GameServer,
  };
};
const samples = (text: string, family: string) =>
  text.split('\n').filter((l) => l.split(/[{ ]/, 1)[0] === family);

describe('GET /metrics/stall-watch', () => {
  it('carries every family the watch reads, each on a line of its own after a comment', () => {
    const { server } = engineWith([table(1, 65_000), table(2, 1_000)]);
    const page = server.getStallWatchMetrics();
    for (const family of STALL_WATCH_FAMILIES)
      expect(samples(page, family).length, family).toBeGreaterThanOrEqual(1);
    // The readers anchor on the newline before a sample.
    expect(page.startsWith('#')).toBe(true);
    // Nothing else is on it.
    for (const line of page.split('\n').slice(1).filter(Boolean))
      expect(STALL_WATCH_FAMILIES.has(line.split(/[{ ]/, 1)[0])).toBe(true);
    expect(page.length).toBeLessThan(8_000);
  });

  it('names a table whose dealing step never gets through, though its loop is alive', () => {
    const { server } = engineWith([table(1, 4_000, { msInABlockedStep: 124_000 })]);
    const page = server.getStallWatchMetrics();
    expect(page).toContain('poker_fleet_tables_stalled 1');
    expect(samples(page, 'poker_table_ms_since_progress')[0]).toMatch(/ 124000$/);
  });

  it('names a table whose last hand is still being saved', () => {
    const { server } = engineWith([
      table(1, 2_000, { settlementAgeMs: 65_000 }),
      table(2, 2_000, { settlementAgeMs: 900 }),
      table(3, 2_000, { settlementAgeMs: null }),
    ]);
    const page = server.getStallWatchMetrics();
    expect(page).toContain('poker_fleet_tables_stalled 1');
    expect(samples(page, 'poker_table_ms_since_progress')[0]).toMatch(/ 65000$/);
  });

  it('names a tournament table with no dealer, and never one of an event that is over', () => {
    const now = Date.UTC(2027, 0, 1, 18, 0, 0);
    vi.spyOn(Date, 'now').mockReturnValue(now);
    const { server } = engineWith([table(1, 31_000)]);
    const manager = (tableId: string, over: boolean) => ({
      getTableIds: () => [tableId],
      hasCommittedFinish: () => over,
    });
    Object.assign(server, {
      tournamentEngines: new Map([
        ['running', manager('dead', false)],
        ['over', manager('done', true)],
      ]),
      stuckTournamentTableSince: new Map([
        ['dead', now - 95_000],
        ['done', now - 95_000],
        ['just-now', now - 5_000],
      ]),
    });
    const page = server.getStallWatchMetrics();
    expect(page).toContain('poker_fleet_tables_stalled 2');
    const named = samples(page, 'poker_table_ms_since_progress');
    expect(named).toHaveLength(2);
    expect(named[0]).toMatch(/table_id="dead",paused="0"\} 95000$/);
  });

  it('names stalled tables worst first, capped, with the uncapped count beside them', () => {
    const { server } = engineWith([
      ...Array.from({ length: 60 }, (_, i) => table(i, 30_000 + i)),
      table(900, 999_999, { paused: true }),
      table(901, 999_999, { liveDecisionClock: true }),
      table(902, 999_999, { dealable: 1 }),
    ]);
    const page = server.getStallWatchMetrics();
    const lines = samples(page, 'poker_table_ms_since_progress');
    expect(lines).toHaveLength(40);
    expect(lines[0]).toBe(
      'poker_table_ms_since_progress{table_id="00000000-0000-4000-8000-000000000900",paused="1"} 999999'
    );
    expect(samples(page, 'poker_fleet_tables_stalled')).toEqual(['poker_fleet_tables_stalled 61']);
  });

  it('counts active tables as the full scrape does', () => {
    const { server, telemetry } = engineWith([], 5);
    expect(telemetry.activeTableCount()).toBe(telemetry.getSnapshot().global.activeTables);
    const full = EngineTelemetry.renderFleetMetrics([telemetry]);
    const page = server.getStallWatchMetrics();
    expect(samples(page, 'poker_active_tables')).toEqual(['poker_active_tables 5']);
    expect(samples(full, 'poker_active_tables')).toEqual(samples(page, 'poker_active_tables'));
    expect(samples(full, 'poker_uptime_seconds')).toHaveLength(1);
  });

  it('keeps no comment, histogram or look-alike family', () => {
    const page = stallWatchExposition([
      '# HELP poker_active_tables x',
      'poker_active_tables 1',
      'poker_active_tables_by_format{format="cash"} 9',
      'poker_event_db_bulkhead_lane_starved_seconds{tournament_id="x"} 70',
    ]);
    expect(page.split('\n').slice(1)).toEqual(['poker_active_tables 1', '']);
  });

  const ask = async (gameServer: object, headers: Record<string, string>, method = 'GET') => {
    const route = createRouter({
      gameServer: gameServer as never,
      tableStateHub: { totalSubscribers: () => 0 },
      engineWs: { connectionCount: () => 0 },
      channelHub: {} as never,
    });
    const once = async () => {
      let status = 0;
      let body = '';
      const res = {
        writeHead: (code: number) => {
          status = code;
          return res;
        },
        setHeader: () => res,
        end: (chunk?: string) => {
          body += chunk ?? '';
        },
      } as unknown as ServerResponse;
      await route(
        { method, url: '/metrics/stall-watch', headers } as unknown as IncomingMessage,
        res
      );
      return { status, body };
    };
    return [await once(), await once()];
  };

  it('is one answer a second for the internet and never builds the full scrape', async () => {
    let built = 0;
    const gameServer = {
      getStallWatchMetrics: () => `# page\npoker_active_tables ${++built}\n`,
      getPrometheusMetrics: () => {
        throw new Error('the full scrape was built');
      },
    };
    const [a, b] = await ask(gameServer, { 'x-forwarded-for': '203.0.113.9' });
    expect(a).toEqual({ status: 200, body: '# page\npoker_active_tables 1\n' });
    expect(b).toEqual(a);
    expect(built).toBe(1);
  });

  it('answers 404 where the page does not exist, which the watch reads as "ask for /metrics"', async () => {
    const [a] = await ask({}, {});
    expect(a.status).toBe(404);
  });
});
