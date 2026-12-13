import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import TableOperationsPanel from '../../src/components/club/TableOperationsPanel';
const api = vi.hoisted(() => ({
  getClubTables: vi.fn(),
  getSeatedPlayers: vi.fn(),
  getTableStats: vi.fn(),
  pauseTable: vi.fn(),
  resumeTable: vi.fn(),
  kickPlayer: vi.fn(),
  closeTable: vi.fn(),
}));
const toastMock = vi.hoisted(() => ({
  error: vi.fn(),
  success: vi.fn(),
  info: vi.fn(),
}));
const reportErrorMock = vi.hoisted(() => vi.fn());
vi.mock('../../src/services/TableService', () => ({ tableService: api }));
vi.mock('../../src/lib/supabase', () => ({ supabase: {} }));
vi.mock('../../src/components/common/Toast', () => ({ useToast: () => toastMock }));
vi.mock('../../src/utils/errorReporter', () => ({ reportError: reportErrorMock }));
const table = (name = 'First Table') => ({
  id: 'table-a',
  name,
  game_variant: 'nlh',
  small_blind: 1,
  big_blind: 2,
  max_players: 6,
  current_players: 1,
  status: 'running',
});
beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
  Object.defineProperty(navigator, 'onLine', { configurable: true, value: true });
  api.getClubTables.mockResolvedValue([table()]);
  api.getSeatedPlayers.mockResolvedValue([]);
  api.getTableStats.mockResolvedValue({ totalHands: 0, totalRake: 0 });
  api.pauseTable.mockResolvedValue(true);
  api.resumeTable.mockResolvedValue(true);
  api.kickPlayer.mockResolvedValue({ deferred: false });
  api.closeTable.mockResolvedValue(true);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});
it('reads changes while visible and refreshes on return without WAL delivery', async () => {
  await act(async () => {
    render(<TableOperationsPanel clubId="club-a" />);
  });
  expect(screen.getByText('First Table')).toBeInTheDocument();
  fireEvent.click(screen.getByText('First Table'));
  await act(async () => {});
  expect(api.getSeatedPlayers).toHaveBeenCalledWith('table-a');
  api.getClubTables.mockResolvedValue([table('Changed Table')]);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(20_000);
  });
  expect(screen.getByText('Changed Table')).toBeInTheDocument();
  Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
  fireEvent(document, new Event('visibilitychange'));
  const count = api.getClubTables.mock.calls.length;
  await act(async () => {
    await vi.advanceTimersByTimeAsync(60_000);
  });
  expect(api.getClubTables).toHaveBeenCalledTimes(count);
  Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
  await act(async () => {
    fireEvent(document, new Event('visibilitychange'));
  });
  expect(api.getClubTables).toHaveBeenCalledTimes(count + 1);
});
it('reports failed initial reads and retries rather than claiming an empty club', async () => {
  api.getClubTables.mockRejectedValueOnce(new Error('offline'));
  await act(async () => {
    render(<TableOperationsPanel clubId="club-a" />);
  });
  expect(screen.getByRole('alert')).toHaveTextContent('Could Not Load Tables');
  expect(screen.queryByText('No Active Tables In This Club')).not.toBeInTheDocument();
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
  });
  expect(screen.getByText('First Table')).toBeInTheDocument();
});
it('discards a reply from the previous club', async () => {
  let finish: (data: unknown) => void = () => {};
  api.getClubTables.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      })
  );
  const view = render(<TableOperationsPanel clubId="old-club" />);
  await act(async () => {
    view.rerender(<TableOperationsPanel clubId="new-club" />);
  });
  await act(async () => {
    finish([table('Old Club Table')]);
  });
  expect(screen.getByText('First Table')).toBeInTheDocument();
  expect(screen.queryByText('Old Club Table')).not.toBeInTheDocument();
});

it('renders Kick/Close confirm modal as an accessible dialog with Escape/busy lock and prevents double submit', async () => {
  api.getSeatedPlayers.mockResolvedValue([
    {
      user_id: 'player-1',
      seat_number: 1,
      stack: 500,
      joined_at: '2026-12-01T00:00:00Z',
      profiles: { display_name: 'Alice', username: 'alice', avatar_url: null, is_horse: false },
    },
  ]);

  await act(async () => {
    render(<TableOperationsPanel clubId="club-a" />);
  });
  await act(async () => {
    fireEvent.click(screen.getByText('First Table'));
    await vi.advanceTimersByTimeAsync(100);
  });

  // Open Kick dialog and verify ARIA attributes + Escape dismissal when idle
  fireEvent.click(screen.getByRole('button', { name: 'Kick' }));
  const kickDialog = screen.getByRole('dialog');
  expect(kickDialog).toHaveAttribute('aria-modal', 'true');
  expect(kickDialog).toHaveAttribute('aria-labelledby');
  expect(document.getElementById(kickDialog.getAttribute('aria-labelledby')!)).toHaveTextContent(
    'Kick Player'
  );

  fireEvent.keyDown(window, { key: 'Escape' });
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

  // Open Close Table dialog and test synchronous busy lock + disabled Escape/Cancel/backdrop in flight
  let resolveClose!: (v: boolean) => void;
  api.closeTable.mockImplementationOnce(
    () =>
      new Promise<boolean>((resolve) => {
        resolveClose = resolve;
      })
  );

  fireEvent.click(screen.getByRole('button', { name: /Close Table/i }));
  const closeDialog = screen.getByRole('dialog');
  expect(closeDialog).toHaveAttribute('aria-modal', 'true');
  const confirmCloseBtn = within(closeDialog).getByRole('button', { name: 'Close Table' });

  // Double-click synchronously before React re-renders
  fireEvent.click(confirmCloseBtn);
  fireEvent.click(confirmCloseBtn);
  expect(api.closeTable).toHaveBeenCalledTimes(1);

  // While in flight: Escape and backdrop click do not dismiss, and Cancel/Confirm are disabled
  fireEvent.keyDown(window, { key: 'Escape' });
  fireEvent.click(closeDialog.parentElement!);
  expect(screen.getByRole('dialog')).toBeInTheDocument();
  expect(within(closeDialog).getByRole('button', { name: 'Cancel' })).toBeDisabled();
  expect(within(closeDialog).getByRole('button', { name: 'Closing...' })).toBeDisabled();

  await act(async () => {
    resolveClose(true);
  });
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
});

it('catches and reports pauseTable and getTableStats rejections and discards stale club stats', async () => {
  api.pauseTable.mockRejectedValueOnce(new Error('engine unreachable'));
  api.getTableStats.mockRejectedValueOnce(new Error('stats timeout'));

  await act(async () => {
    render(<TableOperationsPanel clubId="club-a" />);
  });
  await act(async () => {
    fireEvent.click(screen.getByText('First Table'));
  });
  expect(reportErrorMock).toHaveBeenCalledWith(
    expect.any(Error),
    'TableOperationsPanel.loadTableStats',
    { clubId: 'club-a', tableId: 'table-a' }
  );
  expect(toastMock.error).toHaveBeenCalledWith('stats timeout');

  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Pause' }));
  });
  expect(reportErrorMock).toHaveBeenCalledWith(
    expect.any(Error),
    'TableOperationsPanel.Failed_to_toggle_table_pause',
    { tableId: 'table-a', currentStatus: 'running' }
  );
  expect(toastMock.error).toHaveBeenCalledWith('engine unreachable');

  // Verify stale getTableStats reply from club-a is discarded after switching to club-b
  let finishStaleStats!: (stats: { totalHands: number; totalRake: number }) => void;
  api.getTableStats.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finishStaleStats = resolve;
      })
  );
  const view = render(<TableOperationsPanel clubId="club-old" />);
  await act(async () => {});
  const oldTables = screen.getAllByText('First Table');
  fireEvent.click(oldTables[oldTables.length - 1]);
  await act(async () => {
    view.rerender(<TableOperationsPanel clubId="club-new" />);
  });
  await act(async () => {
    finishStaleStats({ totalHands: 99999, totalRake: 88888 });
  });
  expect(screen.queryByText('99999')).not.toBeInTheDocument();
});
