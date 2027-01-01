/**
 * LAW: A GAME THAT FILLS GETS ITS LINE HOWEVER MANY TABLES IT HAS EVER HAD.
 *
 * askLineOnArrival read every table of the game, closed ones too, and then
 * asked for the seats at all of them in one address. A game holds hundreds of
 * closed tables (one held 3,765 on 2026-12-25), so the gateway answered 400,
 * the read was dropped without a word, and no horse joined the line: 178 times
 * in the 24 hours to 20:12 Chicago that day, and every time from noon to 3 PM.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HorseFleetManager } from './HorseFleetManager.js';
import { supabase } from './supabase.js';

const GAME = 'game-1';
/** A Friday afternoon in Chicago, with some of these horses on duty. */
const NOW = Date.parse('2026-12-25T20:00:00Z');
const HORSES = Array.from({ length: 8 }, (_, i) => `horse-${i}`);
/** About 6 KB of ids, well under what the gateway takes. */
const MOST_IDS_IN_ONE_ADDRESS = 150;

type Row = Record<string, unknown>;
type Answer = { data?: unknown; error?: { message: string } | null; count?: number };

/** The tables this path reads, with the gateway's limit and the 1,000-row answer. */
function database(rows: Record<string, Row[]>, refuse?: string) {
  const inserted: Row[] = [];
  let mostIds = 0;
  vi.spyOn(supabase, 'from').mockImplementation(((table: string) => {
    const tests: Array<(r: Row) => boolean> = [];
    let single = false;
    let counting = false;
    let failed = refuse === table;
    const chain: Record<string, unknown> = {
      select: (_c: string, o?: { count?: string }) => ((counting = !!o?.count), chain),
      eq: (c: string, v: unknown) => (tests.push((r) => r[c] === v), chain),
      is: (c: string, v: unknown) => (tests.push((r) => (r[c] ?? null) === v), chain),
      in: (c: string, v: unknown[]) => {
        mostIds = Math.max(mostIds, v.length);
        if (v.length > MOST_IDS_IN_ONE_ADDRESS) failed = true;
        tests.push((r) => v.includes(r[c]));
        return chain;
      },
      or: (text: string) => {
        expect(text).toBe('status.is.null,status.neq.closed');
        tests.push((r) => r.status == null || r.status !== 'closed');
        return chain;
      },
      maybeSingle: () => ((single = true), chain),
      insert: async (row: Row) => (inserted.push(row), { error: null }),
      then: (ok: (a: Answer) => unknown, no?: (e: unknown) => unknown) => {
        const found = (rows[table] ?? []).filter((r) => tests.every((t) => t(r)));
        const answer: Answer = failed
          ? { data: null, error: { message: 'Bad Request' } }
          : counting
            ? { count: found.length, error: null }
            : { data: single ? (found[0] ?? null) : found.slice(0, 1000), error: null };
        return Promise.resolve(answer).then(ok, no);
      },
    };
    return chain;
  }) as never);
  return { inserted, mostIds: () => mostIds };
}

const table = (id: string, lifecycle: string, status: string) => ({
  id,
  cluster_id: GAME,
  lifecycle,
  status,
  is_deleted: false,
  max_players: 6,
});
/** One full live table after `closed` closed ones, some still marked live. */
const game = (closed: number) => ({
  tables: [
    ...Array.from({ length: closed }, (_, i) =>
      table(`old-${i}`, i % 30 === 0 ? 'live' : 'closed', 'closed')
    ),
    table('main', 'live', 'running'),
  ],
  table_seats: Array.from({ length: 6 }, (_, i) => ({
    table_id: 'main',
    user_id: `seated-${i}`,
    left_at: null,
  })),
  cash_game_waitlist: [],
});

function fleet() {
  return Object.assign(Object.create(HorseFleetManager.prototype), {
    isRunning: true,
    lifecycleGeneration: 1,
    lifecycleIsCurrent: () => true,
    lightningClusterIds: async () => new Set<string>(),
    lineDutyBook: null,
    lineContext: {
      builtAt: NOW,
      poolByGame: new Map([[GAME, HORSES]]),
      seatedAnywhere: new Set<string>(),
      gameInfo: new Map([[GAME, { variant: 'nlh', bigBlind: 2 }]]),
      disabledGameIds: new Set<string>(),
    },
  }) as { askLineOnArrival(tableId: string, generation: number): Promise<void> };
}

describe('the line on arrival', () => {
  beforeEach(() => void vi.spyOn(Date, 'now').mockReturnValue(NOW));
  afterEach(() => vi.restoreAllMocks());

  it('asks only about the open tables of a game with thousands of closed ones', async () => {
    for (const closed of [0, 300, 3765]) {
      const db = database(game(closed));
      await fleet().askLineOnArrival('main', 1);
      expect(db.mostIds(), `${closed} closed tables`).toBeLessThanOrEqual(HORSES.length);
      expect(db.inserted, `${closed} closed tables`).toHaveLength(1);
      expect(db.inserted[0]).toMatchObject({ game_id: GAME, status: 'waiting' });
      vi.mocked(supabase.from).mockRestore();
    }
  });

  it('adds nobody when a read fails, and says so', async () => {
    for (const refuse of ['table_seats', 'cash_game_waitlist']) {
      const db = database(game(3), refuse);
      await expect(fleet().askLineOnArrival('main', 1), refuse).rejects.toThrow(/reads failed/);
      expect(db.inserted).toEqual([]);
      vi.mocked(supabase.from).mockRestore();
    }
  });
});
