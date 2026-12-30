/**
 * Registry: docs/laws.d/tests-client-standings-single-pass-and-table-chat-filter.md
 *
 * Permanent regression law for Club Arena client DB CPU & Realtime WAL load:
 *  1. `readTournamentStandings` never sends `{ count: 'exact' }` on row-fetching
 *     `tournament_players_public` queries; `< pageSize` entrants resolve exact
 *     `count = rows.length` and `truncated = false` in 1 single view scan (even
 *     when `includeExactCount: true`), and `maxPages` / multi-page `includeExactCount`
 *     saturation resolves total count via lightweight `{ count: 'exact', head: true }`.
 *  2. `readMyLiveStandings` and `readPublicWinners` (`myLiveStandings.ts`) omit
 *     `{ count: 'exact' }` on single-page (`< 1000` row) `tournament_players_public`
 *     reads while preserving multi-page drift rejection and 1,000-row truncation safety.
 *  3. `TableWebSocket` refuses channel join / `table_chat` `postgres_changes`
 *     subscription when `tableId` is empty or whitespace, skips `table_chat`
 *     `postgres_changes` on known-anonymous tables (`anonymity === true`), and
 *     every `table_chat` / `table_seats` / `tournament_players` `postgres_changes`
 *     binding across `src/**` carries a server-side `filter`.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

const mockState = vi.hoisted(() => ({
  standingsRows: [] as Array<Record<string, unknown>>,
  liveRows: [] as Array<Record<string, unknown>>,
  winnerRows: [] as Array<Record<string, unknown>>,
  exactCountOverride: null as number | null,
  selectCalls: [] as Array<{ table: string; projection: string; options: unknown }>,
  channels: [] as Array<{
    topic: string;
    bindings: Array<{ type: string; config: Record<string, unknown> }>;
  }>,
  getSession: vi.fn(),
  removeChannel: vi.fn(),
}));

vi.mock('../src/lib/supabase', () => ({
  supabase: {
    auth: { getSession: mockState.getSession },
    removeChannel: mockState.removeChannel,
    getChannels: () => [],
    channel: (topic: string) => {
      const bindings: Array<{ type: string; config: Record<string, unknown> }> = [];
      mockState.channels.push({ topic, bindings });
      const ch = {
        topic: `realtime:${topic}`,
        on: (type: string, config: Record<string, unknown>) => {
          bindings.push({ type, config });
          return ch;
        },
        subscribe: (cb?: (status: string) => void) => {
          if (cb) void Promise.resolve().then(() => cb('SUBSCRIBED'));
          return ch;
        },
        track: vi.fn().mockResolvedValue('ok'),
        send: vi.fn().mockResolvedValue('ok'),
        presenceState: () => ({}),
      };
      return ch;
    },
    from: (table: string) => {
      let projection = '';
      let selectOpts: unknown = undefined;
      let cursor: string | null = null;
      let limitVal = 1000;
      let rangeStart: number | null = null;
      let rangeEnd: number | null = null;
      let positionEq: number | null = null;
      let tournamentIn: string[] | null = null;

      const resolveQuery = () => {
        mockState.selectCalls.push({ table, projection, options: selectOpts });
        const optsObj = (selectOpts ?? {}) as { count?: string; head?: boolean };

        let source = mockState.standingsRows;
        if (positionEq === 1) {
          source = mockState.winnerRows;
        } else if (tournamentIn !== null) {
          source = mockState.liveRows.filter((r) =>
            tournamentIn!.includes(String(r.tournament_id))
          );
        }

        const totalRows =
          mockState.exactCountOverride !== null ? mockState.exactCountOverride : source.length;

        if (optsObj.head === true) {
          return Promise.resolve({
            data: null,
            error: null,
            count: optsObj.count === 'exact' ? totalRows : null,
          });
        }

        let startIdx = 0;
        if (cursor !== null) {
          const found = source.findIndex((row) => String(row.id) > cursor!);
          startIdx = found < 0 ? source.length : found;
        } else if (rangeStart !== null) {
          startIdx = rangeStart;
        }
        const maxLen =
          rangeStart !== null && rangeEnd !== null
            ? Math.min(1000, rangeEnd - rangeStart + 1)
            : Math.min(limitVal, 1000);
        const page = source.slice(startIdx, startIdx + maxLen);
        return Promise.resolve({
          data: page,
          error: null,
          count: optsObj.count === 'exact' ? totalRows : null,
        });
      };

      const builder: Record<string, unknown> = {
        select: (cols: string, opts?: unknown) => {
          projection = cols;
          selectOpts = opts;
          return builder;
        },
        eq: (col: string, val: unknown) => {
          if (col === 'position' && typeof val === 'number') positionEq = val;
          return builder;
        },
        in: (col: string, vals: unknown) => {
          if (col === 'tournament_id' && Array.isArray(vals)) {
            tournamentIn = vals.map(String);
          }
          return builder;
        },
        order: () => builder,
        gt: (_col: string, val: string) => {
          cursor = val;
          return builder;
        },
        limit: (n: number) => {
          limitVal = n;
          return builder;
        },
        range: (start: number, end: number) => {
          rangeStart = start;
          rangeEnd = end;
          return builder;
        },
        abortSignal: () => resolveQuery(),
        then: (onFulfilled: (v: unknown) => unknown, onRejected?: (e: unknown) => unknown) =>
          resolveQuery().then(onFulfilled, onRejected),
      };
      return builder;
    },
  },
}));

import {
  __resetTournamentStandingsCacheForTests,
  readTournamentStandings,
  STANDINGS_TTL_CACHE_MS,
} from '../src/services/readTournamentStandings';
import { readMyLiveStandings, readPublicWinners } from '../src/pages/tournament/myLiveStandings';
import { TableWebSocket } from '../src/services/TableWebSocket';

function walkSourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) out.push(...walkSourceFiles(full));
    else if (/\.(ts|tsx|js|jsx)$/.test(entry)) out.push(full);
  }
  return out;
}

describe('Law: single-pass tournament_players_public standings reads and filtered table_chat realtime', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    __resetTournamentStandingsCacheForTests();
    mockState.standingsRows = [];
    mockState.liveRows = [];
    mockState.winnerRows = [];
    mockState.exactCountOverride = null;
    mockState.selectCalls = [];
    mockState.channels = [];
    mockState.getSession.mockResolvedValue({
      data: { session: { access_token: 'test-token' } },
    });
    mockState.removeChannel.mockResolvedValue(undefined);
  });

  afterEach(() => {
    __resetTournamentStandingsCacheForTests();
  });

  it('fetches < pageSize standings in 1 single query without { count: "exact" }, even when includeExactCount is true', async () => {
    mockState.standingsRows = Array.from({ length: 180 }, (_, i) => ({
      id: String(i + 1).padStart(8, '0'),
      user_id: `u-${i + 1}`,
      chips: (180 - i) * 100,
      status: 'playing',
    }));

    const resDefault = await readTournamentStandings(
      'mtt-180',
      'id, user_id, chips, status',
      true,
      undefined,
      {
        maxAgeMs: STANDINGS_TTL_CACHE_MS,
      }
    );
    expect(resDefault.error).toBeNull();
    expect(resDefault.data).toHaveLength(180);
    expect(resDefault.count).toBe(180);
    expect(resDefault.truncated).toBe(false);
    expect(mockState.selectCalls).toHaveLength(1);
    expect(mockState.selectCalls[0]?.options).toBeUndefined();

    // Cached < pageSize read already holds exact count and satisfies includeExactCount: true with 0 extra DB calls
    const resCachedExact = await readTournamentStandings(
      'mtt-180',
      'id, user_id, chips',
      true,
      undefined,
      { includeExactCount: true, maxAgeMs: STANDINGS_TTL_CACHE_MS }
    );
    expect(resCachedExact.count).toBe(180);
    expect(resCachedExact.truncated).toBe(false);
    expect(mockState.selectCalls).toHaveLength(1);

    // Uncached includeExactCount: true on < pageSize ALSO omits { count: 'exact' } (1 view scan, not 2)
    __resetTournamentStandingsCacheForTests();
    mockState.selectCalls = [];
    const resFreshExact = await readTournamentStandings(
      'mtt-180',
      'id, user_id, chips',
      true,
      undefined,
      { includeExactCount: true }
    );
    expect(resFreshExact.error).toBeNull();
    expect(resFreshExact.data).toHaveLength(180);
    expect(resFreshExact.count).toBe(180);
    expect(resFreshExact.truncated).toBe(false);
    expect(mockState.selectCalls).toHaveLength(1);
    expect(mockState.selectCalls[0]?.options).toBeUndefined();
  });

  it('preserves exact count and truncated flag via lightweight head:true count when entrants hit maxPages * pageSize', async () => {
    mockState.standingsRows = Array.from({ length: 250 }, (_, i) => ({
      id: String(i + 1).padStart(8, '0'),
      chips: 1000 + i,
    }));

    const truncatedRes = await readTournamentStandings('mtt-250', 'id, chips', false, undefined, {
      pageSize: 100,
      maxPages: 2,
    });
    expect(truncatedRes.error).toBeNull();
    expect(truncatedRes.data).toHaveLength(200);
    expect(truncatedRes.count).toBe(250);
    expect(truncatedRes.truncated).toBe(true);
    // 2 data pages without count:'exact' + 1 head:true exact count query
    expect(mockState.selectCalls).toEqual([
      { table: 'tournament_players_public', projection: 'id, chips', options: undefined },
      { table: 'tournament_players_public', projection: 'id, chips', options: undefined },
      {
        table: 'tournament_players_public',
        projection: 'id',
        options: { count: 'exact', head: true },
      },
    ]);

    // Exact boundary (200 rows == maxPages * pageSize): truncated is false!
    __resetTournamentStandingsCacheForTests();
    mockState.selectCalls = [];
    mockState.standingsRows = Array.from({ length: 200 }, (_, i) => ({
      id: String(i + 1).padStart(8, '0'),
      chips: 1000 + i,
    }));
    const exactBoundaryRes = await readTournamentStandings(
      'mtt-200',
      'id, chips',
      false,
      undefined,
      { pageSize: 100, maxPages: 2 }
    );
    expect(exactBoundaryRes.error).toBeNull();
    expect(exactBoundaryRes.data).toHaveLength(200);
    expect(exactBoundaryRes.count).toBe(200);
    expect(exactBoundaryRes.truncated).toBe(false);
  });

  it('omits { count: "exact" } on single-page readMyLiveStandings and readPublicWinners reads', async () => {
    const signal = new AbortController().signal;
    mockState.liveRows = [
      { id: '1', tournament_id: 'ev-1', user_id: 'hero', chips: 4200 },
      { id: '2', tournament_id: 'ev-1', user_id: 'villain', chips: 8400 },
    ];
    const ranks = await readMyLiveStandings('hero', ['ev-1'], signal);
    expect(ranks.get('ev-1')).toEqual({ rank: 2, remaining: 2, chips: 4200 });
    expect(mockState.selectCalls).toEqual([
      {
        table: 'tournament_players_public',
        projection: 'tournament_id, user_id, chips',
        options: undefined,
      },
    ]);

    mockState.selectCalls = [];
    mockState.winnerRows = [{ tournament_id: 'ev-done', username: 'Champ' }];
    const winners = await readPublicWinners(
      [{ id: 'ev-done', status: 'COMPLETED', is_private: false, format_contract: 'mtt-v2' }],
      signal
    );
    expect(winners.get('ev-done')).toEqual(['Champ']);
    expect(mockState.selectCalls).toEqual([
      {
        table: 'tournament_players_public',
        projection: 'tournament_id, username, listed:ca_listed_profiles!user_id!inner()',
        options: undefined,
      },
    ]);
  });

  it('TableWebSocket refuses empty tableId subscriptions and omits table_chat postgres_changes on anonymous tables', async () => {
    const emptyWs = new TableWebSocket('   ', 'user-1', 'Alice');
    expect(await emptyWs.connect()).toBe(false);
    expect(mockState.channels).toHaveLength(0);
    expect(mockState.getSession).not.toHaveBeenCalled();
    await emptyWs.disconnect();

    const anonWs = new TableWebSocket('table-anon', 'user-1', 'Alice', true);
    expect(await anonWs.connect()).toBe(true);
    expect(mockState.channels).toHaveLength(1);
    const anonPgBindings = mockState.channels[0]!.bindings.filter(
      (b) => b.type === 'postgres_changes'
    );
    expect(anonPgBindings).toHaveLength(0);
    await anonWs.disconnect();

    mockState.channels = [];
    const regularWs = new TableWebSocket('table-reg', 'user-1', 'Alice', false);
    expect(await regularWs.connect()).toBe(true);
    expect(mockState.channels).toHaveLength(1);
    const regPgBindings = mockState.channels[0]!.bindings.filter(
      (b) => b.type === 'postgres_changes'
    );
    expect(regPgBindings).toEqual([
      {
        type: 'postgres_changes',
        config: {
          event: 'INSERT',
          schema: 'public',
          table: 'table_chat',
          filter: 'table_id=eq.table-reg',
        },
      },
    ]);
    await regularWs.disconnect();
  });

  it('enforces class-wide source invariants on tournament_players_public page-0 counts and hot-table postgres_changes filters', () => {
    const files = walkSourceFiles(join(REPO_ROOT, 'src'));
    const offenders: string[] = [];
    for (const file of files) {
      const rel = relative(REPO_ROOT, file).replace(/\\/g, '/');
      const src = readFileSync(file, 'utf8');
      const regex = /\.on\(\s*['"]postgres_changes['"]\s*,\s*\{([\s\S]*?)\}\s*,/g;
      let match: RegExpExecArray | null;
      while ((match = regex.exec(src)) !== null) {
        const cfg = match[1] ?? '';
        const tableMatch = cfg.match(
          /table\s*:\s*['"](table_chat|table_seats|tournament_players)['"]/
        );
        if (!tableMatch) continue;
        if (!/\bfilter\s*:/.test(cfg)) {
          offenders.push(`${rel}: unfiltered postgres_changes on ${tableMatch[1]}`);
        }
      }

      if (rel.startsWith('src/services/') || rel.startsWith('src/pages/tournament/')) {
        const tppSelectRegex =
          /\.from\(\s*['"]tournament_players_public['"]\s*\)\s*\.select\(([\s\S]*?)\)\s*\./g;
        let selMatch: RegExpExecArray | null;
        while ((selMatch = tppSelectRegex.exec(src)) !== null) {
          const selectArgs = selMatch[1] ?? '';
          if (
            /count\s*:\s*['"]exact['"]/.test(selectArgs) &&
            !/head\s*:\s*true/.test(selectArgs) &&
            !/page\s*>\s*0/.test(selectArgs)
          ) {
            offenders.push(
              `${rel}: unconditional non-head { count: 'exact' } on tournament_players_public`
            );
          }
        }
      }
    }
    expect(offenders).toEqual([]);
  });
});
