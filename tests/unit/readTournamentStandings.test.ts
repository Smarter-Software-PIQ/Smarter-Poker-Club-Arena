import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
const fx = vi.hoisted(() => ({
  rows: [] as any[],
  requests: [] as number[],
  selectOptions: [] as Array<unknown>,
  fail: -1,
  hang: -1,
  signals: [] as AbortSignal[],
  removeAfterFirst: false,
}));
vi.mock('../../src/lib/supabase', () => ({
  supabase: {
    from: () => {
      let offset = 0;
      let cursor: string | null = null;
      let limit = 1000;
      let head = false;
      const q: any = {
        select: (_projection: string, opts?: { count?: string; head?: boolean }) => {
          fx.selectOptions.push(opts);
          head = opts?.head === true;
          return q;
        },
        abortSignal: (signal: AbortSignal) => {
          fx.signals.push(signal);
          return q;
        },
        eq: () => q,
        order: () => q,
        in: () => q,
        gt: (_key: string, value: string) => {
          cursor = value;
          return q;
        },
        limit: (value: number) => {
          limit = value;
          return q;
        },
        range: (start: number) => {
          offset = start;
          return q;
        },
        then: (resolve: any) => {
          if (head) {
            return Promise.resolve({ data: null, error: null, count: fx.rows.length }).then(
              resolve
            );
          }
          if (cursor !== null) offset = fx.rows.findIndex((row) => row.id > cursor);
          if (offset < 0) offset = fx.rows.length;
          fx.requests.push(offset);
          if (offset === fx.hang) return new Promise(() => {});
          const page = fx.rows.slice(offset, offset + Math.min(limit, 1000));
          const count = cursor === null ? fx.rows.length : fx.rows.length - offset;
          if (fx.removeAfterFirst && fx.requests.length === 1) fx.rows = fx.rows.slice(1);
          return Promise.resolve(
            offset === fx.fail
              ? { data: null, error: { message: 'refused' }, count: null }
              : { data: page, error: null, count }
          ).then(resolve);
        },
      };
      return q;
    },
  },
}));
import { readTournamentStandings } from '../../src/services/readTournamentStandings';
beforeEach(() => {
  fx.requests = [];
  fx.selectOptions = [];
  fx.fail = -1;
  fx.hang = -1;
  fx.signals = [];
  fx.rows = [];
  fx.removeAfterFirst = false;
});
describe('standings snapshots include every table', () => {
  it.each([0, 1000, 9001])('finishes a stable field of %i rows', async (count) => {
    fx.rows = Array.from({ length: count }, (_, i) => ({ id: String(i).padStart(8, '0') }));
    const result = await readTournamentStandings('mtt', 'id');
    expect(result.data).toEqual(fx.rows);
    expect(result.count).toBe(count);
    expect(fx.requests).toHaveLength(Math.floor(count / 1000) + 1);
  });
  it('refuses a full page without its cursor instead of publishing a partial field', async () => {
    fx.rows = Array.from({ length: 1000 }, () => ({ chips: 10 }));
    const result = await readTournamentStandings('mtt', 'chips');
    expect(result.data).toBeNull();
    expect(result.error).toBeInstanceOf(Error);
    expect(fx.requests).toHaveLength(1);
  });
  it('reads past the API cap before returning a rankable field', async () => {
    fx.rows = Array.from({ length: 1501 }, (_, i) => ({
      id: String(i).padStart(8, '0'),
      chips: i,
    }));
    const result = await readTournamentStandings('mtt', 'id, chips');
    expect(result.data).toHaveLength(1501);
    expect(fx.requests).toEqual([0, 1000]);
    expect(result.count).toBe(1501);
  });
  it('does not skip the still-active last entrant when an earlier entrant busts between pages', async () => {
    fx.rows = Array.from({ length: 1001 }, (_, i) => ({
      id: String(i).padStart(8, '0'),
      chips: i,
    }));
    fx.removeAfterFirst = true;
    const result = await readTournamentStandings('mtt', 'id, chips', true);
    expect(result.error).toBeNull();
    expect(result.data?.some((row) => row.id === '00001000')).toBe(true);
  });
  it('never publishes a partial field when a later page fails', async () => {
    fx.rows = Array.from({ length: 1501 }, (_, i) => ({ id: String(i).padStart(8, '0') }));
    fx.fail = 1000;
    const result = await readTournamentStandings('mtt', 'id');
    expect(result.data).toBeNull();
    expect(result.error).toMatchObject({ message: 'refused' });
  });
});

afterEach(() => vi.useRealTimers());
describe('standings read liveness', () => {
  it.each([0, 1000])('returns unknown when page at %i never answers', async (offset) => {
    vi.useFakeTimers();
    fx.rows = Array.from({ length: 1001 }, (_, i) => ({ id: String(i).padStart(8, '0') }));
    fx.hang = offset;
    let observed: Awaited<ReturnType<typeof readTournamentStandings>> | undefined;
    void readTournamentStandings('mtt', 'id').then((result) => {
      observed = result;
    });
    await vi.advanceTimersByTimeAsync(12_000);
    expect(observed).toMatchObject({ data: null, count: null, error: expect.any(Error) });
    expect(fx.signals.at(-1)?.aborted).toBe(true);
    expect(fx.requests).toEqual(offset === 0 ? [0] : [0, 1000]);
  });
});

it('aborts a retired archive page without returning its partial standings', async () => {
  vi.useFakeTimers();
  fx.rows = Array.from({ length: 1001 }, (_, i) => ({ id: String(i).padStart(8, '0') }));
  fx.hang = 1000;
  const owner = new AbortController();
  const pending = readTournamentStandings('mtt', 'id', false, owner.signal);
  await vi.advanceTimersByTimeAsync(0);
  expect(fx.requests).toEqual([0, 1000]);
  owner.abort();
  const result = await pending;
  expect(result.data).toBeNull();
  expect(result.error).toMatchObject({ name: 'AbortError' });
  expect(fx.signals.at(-1)?.aborted).toBe(true);
  expect(fx.requests).toEqual([0, 1000]);
});

describe('standings query cost (2026-12-14)', () => {
  it('omits extra exact-count PostgREST work on < pageSize fields and uses head:true only when saturated', async () => {
    fx.rows = [{ id: '00000001', chips: 500 }];
    const defaultResult = await readTournamentStandings('mtt', 'id, chips', true);
    expect(defaultResult.count).toBe(1);
    expect(defaultResult.truncated).toBe(false);
    expect(fx.selectOptions[0]).toBeUndefined();

    const exactResult = await readTournamentStandings('mtt', 'id, chips', true, undefined, {
      includeExactCount: true,
    });
    expect(exactResult.count).toBe(1);
    expect(exactResult.truncated).toBe(false);
    expect(fx.selectOptions[1]).toBeUndefined();

    fx.selectOptions = [];
    fx.rows = Array.from({ length: 1001 }, (_, i) => ({
      id: String(i).padStart(8, '0'),
      chips: i,
    }));
    const multiExact = await readTournamentStandings('mtt-big', 'id, chips', true, undefined, {
      includeExactCount: true,
    });
    expect(multiExact.count).toBe(1001);
    expect(multiExact.truncated).toBe(false);
    expect(fx.selectOptions).toEqual([undefined, { count: 'exact', head: true }, undefined]);
  });

  it('deduplicates concurrent identical in-flight reads while isolating per-caller AbortSignals', async () => {
    fx.rows = [
      { id: '00000001', chips: 1000 },
      { id: '00000002', chips: 500 },
    ];
    const ac1 = new AbortController();
    const ac2 = new AbortController();

    // Two simultaneous callers share one underlying query, and aborting caller 1
    // does not abort the surviving caller 2.
    const p1 = readTournamentStandings('mtt', 'id, chips', false, ac1.signal);
    const p2 = readTournamentStandings('mtt', 'id, chips', false, ac2.signal);
    ac1.abort();

    const [r1, r2] = await Promise.all([p1, p2]);
    expect(fx.requests).toEqual([0]);
    expect(r1.data).toBeNull();
    expect(r1.error).toMatchObject({ name: 'AbortError' });
    expect(r2.error).toBeNull();
    expect(r2.data).toHaveLength(2);

    // Concurrent non-aborted callers each receive an independent shallow-cloned array.
    fx.requests = [];
    const [a, b] = await Promise.all([
      readTournamentStandings('mtt', 'id, chips', false),
      readTournamentStandings('mtt', 'id, chips', false),
    ]);
    expect(fx.requests).toEqual([0]);
    expect(a.data).toEqual(b.data);
    expect(a.data).not.toBe(b.data);
  });
});
