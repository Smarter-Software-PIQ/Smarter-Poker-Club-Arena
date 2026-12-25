import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
const io = vi.hoisted(() => ({ rpc: vi.fn(), gate: 'available', viewer: 'one' }));
vi.mock('../../src/lib/supabase', () => ({ supabase: { rpc: io.rpc } }));
vi.mock('../../src/hooks/usePlatformCapability', () => ({ usePlatformCapability: () => io.gate }));
vi.mock('../../src/stores/useUserStore', () => ({
  useUserStore: (select: (value: unknown) => unknown) => select({ user: { id: io.viewer } }),
}));
import { readTournamentStageView } from '../../src/services/TournamentStageService';
import {
  useTournamentStageView,
  useTournamentStageViews,
} from '../../src/hooks/useTournamentStageView';
function deferred() {
  let resolve!: (value: unknown) => void;
  const promise = new Promise((r) => {
    resolve = r;
  });
  return {
    resolve,
    query: Object.assign(promise, { abortSignal: vi.fn((_signal: AbortSignal) => promise) }),
  };
}
const answer = (id: string) => ({
  data: {
    ok: true,
    tournament_id: id,
    status: 'BAGGED',
    plan: { rule_version: 'multi-day-v1', time_zone: 'UTC', stage_count: 2 },
    current_stage: { stage_no: 1, day_no: 1, state: 'bagged' },
    stages: [],
  },
  error: null,
});
beforeEach(() => {
  io.rpc.mockReset();
  io.gate = 'available';
  io.viewer = 'one';
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});
describe('stage reads keep a finite scoped answer', () => {
  it('bounds a never-answering read and ignores its late answer', async () => {
    vi.useFakeTimers();
    const d = deferred();
    io.rpc.mockReturnValue(d.query);
    let result: unknown;
    const run = readTournamentStageView('A').then((value) => {
      result = value;
    });
    await vi.advanceTimersByTimeAsync(12000);
    expect(result).toMatchObject({ status: 'unknown' });
    expect(d.query.abortSignal).toHaveBeenCalledOnce();
    expect(d.query.abortSignal.mock.calls[0][0].aborted).toBe(true);
    d.resolve(answer('A'));
    await run;
    expect(result).toMatchObject({ status: 'unknown' });
  });
  it('classifies a rejected transport as unknown', async () => {
    io.rpc.mockImplementation(() =>
      Object.assign(Promise.reject(new Error('offline')), {
        abortSignal: function () {
          return this;
        },
      })
    );
    await expect(readTournamentStageView('A')).resolves.toMatchObject({ status: 'unknown' });
  });
  it('ends mounted loading on timeout and does not let a superseded read replace the next event', async () => {
    vi.useFakeTimers();
    const a = deferred(),
      b = deferred();
    io.rpc.mockReturnValueOnce(a.query).mockReturnValueOnce(b.query);
    const h = renderHook(({ id }) => useTournamentStageView(id), { initialProps: { id: 'A' } });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    h.rerender({ id: 'B' });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(a.query.abortSignal.mock.calls[0][0].aborted).toBe(true);
    await act(async () => {
      a.resolve(answer('A'));
    });
    expect(h.result.current.view).toBeNull();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(12000);
    });
    expect(h.result.current.loading).toBe(false);
    expect(h.result.current.view).toBeNull();
    expect(io.rpc).toHaveBeenCalledTimes(2);
    await act(async () => {
      b.resolve(answer('B'));
    });
    expect(h.result.current.view).toBeNull();
  });
  it('hides the previous event and status while the next scope is unresolved', async () => {
    const a = deferred(),
      b = deferred(),
      refresh = deferred();
    io.rpc
      .mockReturnValueOnce(a.query)
      .mockReturnValueOnce(b.query)
      .mockReturnValueOnce(refresh.query);
    const h = renderHook(({ id, status }) => useTournamentStageView(id, status), {
      initialProps: { id: 'A', status: 'BAGGED' },
    });
    await act(async () => {
      a.resolve(answer('A'));
    });
    expect(h.result.current.view?.tournamentId).toBe('A');
    h.rerender({ id: 'B', status: 'BAGGED' });
    expect(h.result.current.view).toBeNull();
    expect(h.result.current.loading).toBe(true);
    await act(async () => {
      b.resolve(answer('B'));
    });
    h.rerender({ id: 'B', status: 'RUNNING' });
    expect(h.result.current.view).toBeNull();
    expect(h.result.current.loading).toBe(true);
  });
  it('hides an old lobby collection immediately when its requested IDs change', async () => {
    const a = deferred(),
      b = deferred();
    io.rpc.mockReturnValueOnce(a.query).mockReturnValueOnce(b.query);
    const h = renderHook(({ ids }) => useTournamentStageViews(ids), {
      initialProps: { ids: ['A'] },
    });
    await act(async () => {
      a.resolve(answer('A'));
    });
    expect(h.result.current.A).toBeDefined();
    h.rerender({ ids: ['B'] });
    expect(h.result.current).toEqual({});
    await act(async () => {
      b.resolve(answer('B'));
    });
    expect(Object.keys(h.result.current)).toEqual(['B']);
  });
  it('keeps a verified view when new seals are disabled but never across accounts', async () => {
    const a = deferred(),
      b = deferred();
    io.rpc.mockReturnValueOnce(a.query).mockReturnValueOnce(b.query);
    const h = renderHook(() => useTournamentStageView('A'));
    await act(async () => {
      a.resolve(answer('A'));
    });
    io.gate = 'unavailable';
    h.rerender();
    expect(h.result.current.view?.tournamentId).toEqual('A');
    io.viewer = 'two';
    h.rerender();
    expect(h.result.current.view).toBeNull();
    await act(async () => {
      b.resolve({ data: { ok: false, reason: 'not_authenticated' }, error: null });
    });
    expect(h.result.current.unknown).toBe(true);
  });
  it('reads bagged lobby views after withdrawal', async () => {
    io.gate = 'unavailable';
    const a = deferred();
    io.rpc.mockReturnValue(a.query);
    const h = renderHook(() => useTournamentStageViews(['A']));
    await act(async () => {
      a.resolve(answer('A'));
    });
    expect(h.result.current.A?.plan?.stageCount).toBe(2);
  });
  it.each([
    { tournament_id: 'B' },
    { plan: undefined },
    { current_stage: null },
    { current_stage: { stage_no: 0, day_no: 0, state: 'running' } },
  ])('treats incomplete or mismatched evidence as unknown (%o)', async (patch) => {
    const a = deferred();
    io.rpc.mockReturnValue(a.query);
    a.resolve({ data: { ...answer('A').data, ...patch }, error: null });
    await expect(readTournamentStageView('A')).resolves.toMatchObject({ status: 'unknown' });
  });
});
