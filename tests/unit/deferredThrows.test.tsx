import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { ThrowEvent } from '../../src/services/ThrowableService';
import { ThrowAnimationContainer } from '../../src/components/table/DeferredThrows';

const { load, report } = vi.hoisted(() => ({ load: vi.fn(), report: vi.fn() }));
vi.mock('../../src/utils/lazyWithRetry', async (original) => ({
  ...(await original<typeof import('../../src/utils/lazyWithRetry')>()),
  importWithRetry: load,
  reportExhaustedChunkLoad: report,
}));
const player = {
  ThrowAnimationContainer: ({ events }: { events: ThrowEvent[] }) => <span>{events[0]?.id}</span>,
};
const done = vi.fn();
const view = (...ids: string[]) => (
  <ThrowAnimationContainer
    events={ids.map((id) => ({ id }) as ThrowEvent)}
    seatPositions={new Map()}
    onEventComplete={done}
  />
);

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.resetAllMocks();
});

it('keeps a queued throw offline and imports once on reconnect with the current events', async () => {
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
  load.mockResolvedValue(player);
  const table = render(view('one'));
  table.rerender(view('two'));
  expect(load).not.toHaveBeenCalled();
  await act(async () => {
    window.dispatchEvent(new Event('online'));
    window.dispatchEvent(new Event('online'));
  });
  expect(load).toHaveBeenCalledOnce();
  expect(screen.getByText('two')).toBeTruthy();
  expect(done).not.toHaveBeenCalled();
});

it('never starts an abandoned throw on reconnect', () => {
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
  const table = render(view('old'));
  table.unmount();
  window.dispatchEvent(new Event('online'));
  expect(load).not.toHaveBeenCalled();
});

it('reports exhausted WebKit imports, drains the queue, and plays the next fresh batch', async () => {
  const failure = new Error('Importing a module script failed.');
  load.mockRejectedValueOnce(failure).mockResolvedValue(player);
  const table = render(view('a', 'b'));
  await act(async () => {});
  expect(report).toHaveBeenCalledWith(failure, 'table-throws');
  table.rerender(view('pending'));
  expect(done.mock.calls).toEqual([['a'], ['b'], ['pending']]);
  expect(load).toHaveBeenCalledOnce();
  table.rerender(view());
  table.rerender(view('new'));
  expect(await screen.findByText('new')).toBeTruthy();
  expect(load).toHaveBeenCalledTimes(2);
});

it('ignores a late load failure after the original queue was drained', async () => {
  let reject!: (error: Error) => void;
  load
    .mockReturnValueOnce(
      new Promise((_, fail) => {
        reject = fail;
      })
    )
    .mockResolvedValue(player);
  const table = render(view('first'));
  table.rerender(view());
  table.rerender(view('next'));
  await act(async () => reject(new Error('Unable to preload CSS')));
  expect(screen.getByText('next')).toBeTruthy();
  expect(done).not.toHaveBeenCalled();
  expect(report).not.toHaveBeenCalled();
});
