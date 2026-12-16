import { beforeEach, describe, expect, it, vi } from 'vitest';
const wire = vi.hoisted(() => ({ fetch: vi.fn() }));
vi.mock('./client.js', async () => {
  const { createClient } = await import('@supabase/supabase-js');
  return {
    supabase: createClient('https://topup.invalid', 'test-only', {
      auth: { persistSession: false, autoRefreshToken: false },
      global: { fetch: wire.fetch },
    }),
  };
});
vi.mock('../errorReporter.js', () => ({ reportError: vi.fn() }));
import * as wallets from './wallets.js';

describe('a whole table shares bounded reads and exact seat choices', () => {
  let seats: any[];
  let requests: Array<{ url: URL; method: string; body: any }>;
  let failure: string | null;
  let incompleteWrite: boolean;
  beforeEach(() => {
    wallets.invalidateHorseTopUpClusterCache();
    failure = null;
    incompleteWrite = false;
    requests = [];
    seats = Array.from({ length: 10 }, (_, i) => ({
      id: `seat-${i}`,
      user_id: `horse-${i}`,
      table_id: 'table',
      club_id: i % 2 ? 'club-a' : 'club-b',
      auto_rebuy: i < 3,
      is_sitting_out: false,
      stack: 100,
      leave_pending: false,
    }));
    wire.fetch.mockImplementation(async (input: any, init: any = {}) => {
      const url = new URL(String(input));
      const method = init.method ?? 'GET';
      const body = init.body ? JSON.parse(init.body) : null;
      requests.push({ url, method, body });
      if (failure && url.pathname.endsWith(failure))
        return new Response(JSON.stringify({ message: 'unavailable' }), { status: 503 });
      let data: any[] = [];
      if (url.pathname.endsWith('table_seats')) {
        if (method === 'GET') {
          const table = url.searchParams.get('table_id')?.slice(3);
          const cluster = url.searchParams.get('table.cluster_id')?.slice(3);
          const cursor = url.searchParams.get('id')?.slice(3);
          data = seats.filter(
            (s) =>
              (!table || s.table_id === table) &&
              (!cluster || s.table?.cluster_id === cluster) &&
              (!cursor || s.id > cursor)
          );
          data.sort((a, b) => a.id.localeCompare(b.id));
          if (url.searchParams.has('limit'))
            data = data.slice(0, Number(url.searchParams.get('limit')));
        } else {
          const ids = String(url.searchParams.get('id')).slice(4, -1).split(',');
          const table = url.searchParams.get('table_id')?.slice(3);
          data = seats.filter((s) => ids.includes(s.id) && (!table || s.table_id === table));
          if (incompleteWrite) data = [];
          for (const s of data) s.auto_rebuy = body.auto_rebuy;
          data = data.map((s) => ({ id: s.id }));
        }
      } else if (url.pathname.endsWith('cash_player_session')) {
        data = seats.map((s) => ({ player_id: s.user_id, baseline: 100 }));
      } else if (url.pathname.endsWith('club_members')) {
        data = seats.map((s) => ({ user_id: s.user_id, club_id: s.club_id, chip_balance: 10000 }));
        // A second club wallet for the SAME horse must never be substituted.
        data.unshift({ user_id: 'horse-0', club_id: 'club-a', chip_balance: 0 });
      }
      return new Response(JSON.stringify(data), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    });
  });
  it('reads ten horses in three requests, retaining the seat funding club', async () => {
    const batch = await wallets.readHorseTopUpBatch('table', () => true, 200);
    expect(batch?.size).toBe(10);
    expect(batch?.get('horse-0')).toMatchObject({
      wallet: 10000,
      invested: 100,
      clubId: 'club-b',
      autoTopUp: true,
    });
    expect(requests).toHaveLength(3);
    expect(requests[0].url.searchParams.get('profile.is_horse')).toBe('eq.true');
    expect(requests[0].url.searchParams.get('left_at')).toBe('is.null');
  });
  it('persists only the minimum flag changes at the original hand boundary', async () => {
    seats.forEach((s) => (s.auto_rebuy = false));
    const batch = await wallets.readHorseTopUpBatch('table', () => true, 200);
    expect([...batch!.values()].filter((s) => s.autoTopUp)).toHaveLength(3);
    const writes = requests.filter((r) => r.method === 'PATCH');
    expect(writes).toHaveLength(1);
    expect(writes[0].url.searchParams.get('table_id')).toBe('eq.table');
    expect(writes[0].url.searchParams.get('left_at')).toBe('is.null');
    expect(seats.filter((s) => s.auto_rebuy)).toHaveLength(3);
  });
  it('does not invent a context when any shared read fails', async () => {
    failure = 'cash_player_session';
    expect(await wallets.readHorseTopUpBatch('table', () => true, 200)).toBeNull();
  });
  it('declines the whole boundary after a partial or unknown flag write', async () => {
    seats.forEach((s) => (s.auto_rebuy = false));
    incompleteWrite = true;
    expect(await wallets.readHorseTopUpBatch('table', () => true, 200)).toBeNull();
    expect(requests.filter((r) => r.method === 'PATCH')).toHaveLength(1);
  });
  it('never writes after lifecycle ownership is lost', async () => {
    seats.forEach((s) => (s.auto_rebuy = false));
    expect(await wallets.readHorseTopUpBatch('table', () => false, 200)).toBeNull();
    expect(requests.filter((r) => r.method === 'PATCH')).toHaveLength(0);
  });
  it('fails closed on a missing wallet or missing session rather than borrowing another club', async () => {
    const fetch = wire.fetch.getMockImplementation()!;
    wire.fetch.mockImplementation(async (input: any, init: any) => {
      if (String(input).includes('club_members') || String(input).includes('cash_player_session'))
        return new Response('[]', { headers: { 'content-type': 'application/json' } });
      return fetch(input, init);
    });
    const batch = await wallets.readHorseTopUpBatch('table', () => true, 200);
    expect(batch?.get('horse-0')).toMatchObject({ wallet: undefined, invested: undefined });
  });
  function wholeGame(size = 18) {
    seats = Array.from({ length: size }, (_, i) => ({
      ...seats[0],
      id: `seat-${10000 + i}`,
      user_id: `horse-${i}`,
      table_id: `table-${Math.floor(i / 6)}`,
      auto_rebuy: i % 6 < 2,
      table: {
        cluster_id: 'game',
        game_variant: 'PLO 5',
        tournament_id: null,
        is_deleted: false,
        arena: { asset: 'chips' },
        cluster: { lightning_enabled: false },
      },
    }));
  }
  it('balances eighteen horses across the game to five, rather than rounding each table to two', async () => {
    wholeGame();
    for (const table of ['table-0', 'table-1', 'table-2']) {
      const batch = await wallets.readHorseTopUpBatch(table, () => true, 200, 'game');
      expect(batch?.size).toBe(6);
      expect(
        [...batch!.keys()].every((id) =>
          seats.some((s) => s.user_id === id && s.table_id === table)
        )
      ).toBe(true);
    }
    expect(seats.filter((s) => s.auto_rebuy)).toHaveLength(5);
    expect(requests.filter((r) => r.method === 'PATCH')).toHaveLength(1);
    expect(requests[0].url.searchParams.get('table.cluster_id')).toBe('eq.game');
    expect(
      requests.filter((r) => r.method === 'PATCH').every((r) => r.url.searchParams.has('table_id'))
    ).toBe(true);
  });
  it('does not count another variant, Diamond, deleted, or tournament seat in the cash game quota', async () => {
    wholeGame();
    const foreign = [
      { game_variant: 'plo6' },
      { arena: { asset: 'diamonds' } },
      { is_deleted: true },
      { tournament_id: 'tournament' },
    ].map((change, i) => ({
      ...seats[0],
      id: `foreign-${i}`,
      user_id: `foreign-${i}`,
      table_id: 'foreign',
      auto_rebuy: true,
      table: { ...seats[0].table, ...change },
    }));
    seats.push(...foreign);
    for (const table of ['table-0', 'table-1', 'table-2'])
      await wallets.readHorseTopUpBatch(table, () => true, 200, 'game');
    expect(seats.filter((s) => !s.id.startsWith('foreign') && s.auto_rebuy)).toHaveLength(5);
    expect(foreign.every((s) => s.auto_rebuy)).toBe(true);
  });
  it('refuses an unread cohort instead of planning a quota from partial membership', async () => {
    wholeGame();
    seats[0].table.arena = null;
    expect(await wallets.readHorseTopUpBatch('table-0', () => true, 200, 'game')).toBeNull();
    expect(requests.filter((r) => r.method === 'PATCH')).toHaveLength(0);
  });
  it('refuses a game that has changed to Lightning before any preference write or funding read', async () => {
    wholeGame();
    seats.forEach((s) => (s.table.cluster.lightning_enabled = true));
    expect(await wallets.readHorseTopUpBatch('table-0', () => true, 200, 'game')).toBeNull();
    expect(requests).toHaveLength(1);
  });
  it('paginates the whole cohort while funding reads and results stay local to this table', async () => {
    wholeGame(501);
    seats.forEach((s, i) => (s.auto_rebuy = i < 150));
    const batch = await wallets.readHorseTopUpBatch('table-0', () => true, 200, 'game');
    expect(batch?.size).toBe(6);
    const reads = requests.filter(
      (r) => r.method === 'GET' && r.url.pathname.endsWith('table_seats')
    );
    expect(reads).toHaveLength(2);
    expect(reads[0].url.searchParams.get('limit')).toBe('500');
    expect(reads[1].url.searchParams.get('id')).toBe('gt.seat-10499');
    expect(
      requests
        .find((r) => r.url.pathname.endsWith('cash_player_session'))
        ?.url.searchParams.get('table_id')
    ).toBe('eq.table-0');
    expect(requests.filter((r) => r.method === 'PATCH')).toHaveLength(0);
  });
  it('does not read wallets or sessions when every Auto Top Up stack is already full', async () => {
    seats.forEach((s) => (s.stack = 200));
    const batch = await wallets.readHorseTopUpBatch('table', () => true, 200);
    expect(batch?.size).toBe(10);
    expect(requests).toHaveLength(1);
  });
  it('1/2 selects 75% across the cash game and retains choices on later boundaries', async () => {
    wholeGame(20);
    seats.forEach((s) => {
      s.auto_rebuy = true;
      Object.assign(s.table, { small_blind: 1, big_blind: 2, game_variant: 'plo8' });
    });
    failure = 'cash_player_session';
    for (const table of ['table-0', 'table-1', 'table-2', 'table-3']) {
      const batch = await wallets.readHorseTopUpBatch(table, () => true, 1000, 'game', true);
      expect(batch).not.toBeNull();
      for (const [id, context] of batch!) {
        expect(context.autoTopUp).toBe(seats.find((s) => s.user_id === id).auto_rebuy);
        if (context.autoTopUp) expect(context.wallet).toBe(10000);
      }
    }
    expect(seats.filter((s) => s.auto_rebuy)).toHaveLength(15);
    const selected = seats.filter((s) => s.auto_rebuy).map((s) => s.id);
    for (const table of ['table-3', 'table-2', 'table-1', 'table-0'])
      await wallets.readHorseTopUpBatch(table, () => true, 1000, 'game', true);
    expect(seats.filter((s) => s.auto_rebuy).map((s) => s.id)).toEqual(selected);
    expect(requests.some((r) => r.url.pathname.endsWith('cash_player_session'))).toBe(false);
  });
  it('refuses a wrong-stake maximum request before changing any seat preference', async () => {
    wholeGame();
    seats.forEach((s) => Object.assign(s.table, { small_blind: 2, big_blind: 5 }));
    expect(await wallets.readHorseTopUpBatch('table-0', () => true, 1000, 'game', true)).toBeNull();
    expect(requests.filter((r) => r.method === 'PATCH')).toHaveLength(0);
  });
  it('keeps a valid 1/2 table eligible when its cluster contains other stakes', async () => {
    wholeGame();
    seats.forEach((s) => {
      s.auto_rebuy = false;
      Object.assign(s.table, {
        small_blind: s.table_id === 'table-0' ? 1 : 2,
        big_blind: s.table_id === 'table-0' ? 2 : 5,
      });
    });
    const batch = await wallets.readHorseTopUpBatch('table-0', () => true, 400, 'game', true);
    expect(batch?.size).toBe(6);
    expect([...batch!.values()].filter((s) => s.autoTopUp)).toHaveLength(5);
    expect(seats.filter((s) => s.table_id !== 'table-0').every((s) => !s.auto_rebuy)).toBe(true);
  });
  it('reuses the per-cluster 60s TTL rebalance plan so subsequent hands query only table_id without 4-table cluster JOINs', async () => {
    wholeGame();
    // First call populates the cluster cache via full cluster JOIN
    const first = await wallets.readHorseTopUpBatch('table-0', () => true, 200, 'game');
    expect(first?.size).toBe(6);
    const clusterGetsBefore = requests.filter(
      (r) =>
        r.method === 'GET' &&
        r.url.pathname.endsWith('table_seats') &&
        r.url.searchParams.get('table.cluster_id') === 'eq.game'
    );
    expect(clusterGetsBefore).toHaveLength(1);

    // Subsequent calls within 60s TTL query ONLY table_id (no cluster JOIN)
    requests.length = 0;
    const second = await wallets.readHorseTopUpBatch('table-1', () => true, 200, 'game');
    expect(second?.size).toBe(6);
    const secondReads = requests.filter(
      (r) => r.method === 'GET' && r.url.pathname.endsWith('table_seats')
    );
    expect(secondReads).toHaveLength(1);
    expect(secondReads[0].url.searchParams.get('table_id')).toBe('eq.table-1');
    expect(secondReads[0].url.searchParams.get('table.cluster_id')).toBeNull();

    // Explicit invalidation forces a fresh cluster-wide rebalance on the next call
    wallets.invalidateHorseTopUpClusterCache('game');
    requests.length = 0;
    await wallets.readHorseTopUpBatch('table-1', () => true, 200, 'game');
    const afterInvalidate = requests.filter(
      (r) => r.method === 'GET' && r.url.pathname.endsWith('table_seats')
    );
    expect(afterInvalidate).toHaveLength(1);
    expect(afterInvalidate[0].url.searchParams.get('table.cluster_id')).toBe('eq.game');
  });

  it('coalesces concurrent cluster-TTL misses across tables into a single cluster scan (Wave 5B)', async () => {
    wholeGame(24);
    wallets.invalidateHorseTopUpClusterCache('game');
    requests.length = 0;

    // Defer the first cluster GET so all 4 tables miss the cache simultaneously.
    const origImpl = wire.fetch.getMockImplementation()!;
    let releaseClusterScan!: () => void;
    const gate = new Promise<void>((resolve) => {
      releaseClusterScan = resolve;
    });
    wire.fetch.mockImplementation(async (input: any, init: any = {}) => {
      const url = new URL(String(input));
      if (
        (init.method ?? 'GET') === 'GET' &&
        url.pathname.endsWith('table_seats') &&
        url.searchParams.get('table.cluster_id') === 'eq.game'
      ) {
        await gate;
      }
      return origImpl(input, init);
    });

    const p0 = wallets.readHorseTopUpBatch('table-0', () => true, 200, 'game');
    const p1 = wallets.readHorseTopUpBatch('table-1', () => true, 200, 'game');
    const p2 = wallets.readHorseTopUpBatch('table-2', () => true, 200, 'game');
    const p3 = wallets.readHorseTopUpBatch('table-3', () => true, 200, 'game');
    releaseClusterScan();
    const results = await Promise.all([p0, p1, p2, p3]);

    for (const r of results) expect(r?.size).toBe(6);
    const clusterGets = requests.filter(
      (r) =>
        r.method === 'GET' &&
        r.url.pathname.endsWith('table_seats') &&
        r.url.searchParams.get('table.cluster_id') === 'eq.game'
    );
    expect(clusterGets).toHaveLength(1);
  });

  it('re-syncs table_seats.auto_rebuy on a cached cluster hit (allKnown === true) whenever localRows shows a flag mismatch (Wave 6B)', async () => {
    wholeGame(24);
    wallets.invalidateHorseTopUpClusterCache('game');

    // First call populates cluster cache and writes table-0's initial flags (deleting table-0 from tablesWithPendingWrites).
    const first = await wallets.readHorseTopUpBatch('table-0', () => true, 200, 'game');
    expect(first?.size).toBe(6);

    // Simulate a known horse on table-0 having its seat auto_rebuy reset/drifted out of sync with the cached plan.
    const table0Seats = seats.filter((s) => s.table_id === 'table-0');
    const chosenSeat = table0Seats.find((s) => first!.get(s.user_id)?.autoTopUp === true);
    expect(chosenSeat).toBeDefined();
    chosenSeat.auto_rebuy = false;

    requests.length = 0;
    const second = await wallets.readHorseTopUpBatch('table-0', () => true, 200, 'game');
    expect(second?.get(chosenSeat.user_id)?.autoTopUp).toBe(true);

    // Fast path stayed on table_id (no cluster JOIN), yet still issued PATCH to fix the drifted auto_rebuy flag.
    const clusterGets = requests.filter(
      (r) =>
        r.method === 'GET' &&
        r.url.pathname.endsWith('table_seats') &&
        r.url.searchParams.get('table.cluster_id') === 'eq.game'
    );
    expect(clusterGets).toHaveLength(0);
    const patches = requests.filter(
      (r) => r.method === 'PATCH' && r.url.pathname.endsWith('table_seats')
    );
    expect(patches.length).toBeGreaterThanOrEqual(1);
    expect(chosenSeat.auto_rebuy).toBe(true);
  });

  it('updates cachedPlan incrementally when a new horse joins within the 60s cluster TTL without firing a cluster JOIN scan (Wave 7B)', async () => {
    wholeGame(18);
    wallets.invalidateHorseTopUpClusterCache('game');
    const first = await wallets.readHorseTopUpBatch('table-0', () => true, 200, 'game');
    expect(first?.size).toBe(6);

    // A brand-new horse sits at table-1 within the 60s TTL (18 -> 19 horses: round(19 * 0.3) = 6).
    seats.push({
      ...seats[0],
      id: 'seat-99999',
      user_id: 'horse-new-18',
      table_id: 'table-1',
      auto_rebuy: false,
      stack: 100,
    });
    requests.length = 0;

    const second = await wallets.readHorseTopUpBatch('table-1', () => true, 200, 'game');
    expect(second?.size).toBe(7);
    expect(second?.get('horse-new-18')?.autoTopUp).toBe(true);
    // ZERO cluster JOIN scans fired; only a local table_id read ran.
    const clusterGets = requests.filter(
      (r) =>
        r.method === 'GET' &&
        r.url.pathname.endsWith('table_seats') &&
        r.url.searchParams.get('table.cluster_id') === 'eq.game'
    );
    expect(clusterGets).toHaveLength(0);
    // And the new horse's table_seats.auto_rebuy flag was synced cleanly on table-1.
    expect(seats.find((s) => s.user_id === 'horse-new-18')?.auto_rebuy).toBe(true);
  });

  it('dispatches [false, true] table_seats flag PATCHes concurrently via Promise.all (Wave 7B)', async () => {
    // Populate cached cluster plan so `chosen` is fixed, then drift one chosen seat to false
    // and one unchosen seat to true on table-0 so BOTH [false, true] PATCHes are needed.
    wholeGame(18);
    wallets.invalidateHorseTopUpClusterCache('game');
    const initial = await wallets.readHorseTopUpBatch('table-0', () => true, 200, 'game');
    const table0Seats = seats.filter((s) => s.table_id === 'table-0');
    const chosenSeat = table0Seats.find((s) => initial!.get(s.user_id)?.autoTopUp === true);
    const unchosenSeat = table0Seats.find((s) => initial!.get(s.user_id)?.autoTopUp === false);
    expect(chosenSeat).toBeDefined();
    expect(unchosenSeat).toBeDefined();
    chosenSeat.auto_rebuy = false;
    unchosenSeat.auto_rebuy = true;

    const origImpl = wire.fetch.getMockImplementation()!;
    const patchResolvers: Array<() => void> = [];
    const patchValues: boolean[] = [];
    wire.fetch.mockImplementation(async (input: any, init: any = {}) => {
      const url = new URL(String(input));
      if ((init.method ?? 'GET') === 'PATCH' && url.pathname.endsWith('table_seats')) {
        const body = init.body ? JSON.parse(init.body) : {};
        patchValues.push(Boolean(body.auto_rebuy));
        await new Promise<void>((resolve) => {
          patchResolvers.push(resolve);
        });
      }
      return origImpl(input, init);
    });

    const pending = wallets.readHorseTopUpBatch('table-0', () => true, 200, 'game');
    await new Promise<void>((resolve) => setImmediate(resolve));
    // Both PATCHes must be in flight concurrently before either resolves.
    expect(patchValues).toHaveLength(2);
    expect(new Set(patchValues)).toEqual(new Set([false, true]));
    expect(patchResolvers).toHaveLength(2);
    patchResolvers.forEach((r) => r());
    const result = await pending;
    expect(result?.size).toBe(6);
    expect(chosenSeat.auto_rebuy).toBe(true);
    expect(unchosenSeat.auto_rebuy).toBe(false);
  });

  it('skips club_members and cash_player_session queries when all chosen horses are sitting out or leaving (Wave 7B)', async () => {
    seats.forEach((s) => {
      s.is_sitting_out = s.auto_rebuy;
    });
    const batch = await wallets.readHorseTopUpBatch('table', () => true, 200);
    expect(batch?.size).toBe(10);
    expect(requests.some((r) => r.url.pathname.endsWith('club_members'))).toBe(false);
    expect(requests.some((r) => r.url.pathname.endsWith('cash_player_session'))).toBe(false);
  });
});
