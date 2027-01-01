import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

const rpc = vi.hoisted(() => vi.fn());
vi.mock('../../src/lib/supabase', () => ({ supabase: { rpc } }));
vi.mock('../../src/utils/errorReporter', () => ({ reportError: vi.fn() }));
import NewClubProgress from '../../src/components/ops/NewClubProgress';
import { secondWeekFigure } from '../../src/services/newClubProgressService';

const club = (name: string, step: number, waiting: boolean, kind = 'standalone', open = true) => ({
  id: name,
  name,
  kind,
  created_at: '2026-12-31T06:01:59Z',
  open,
  step,
  waiting,
});
const answer = {
  ok: true,
  weeks_shown: 12,
  weeks: [
    {
      week: '2026-12-28',
      kind: 'standalone',
      created: 1200,
      joined: 1,
      played: 1,
      second_week: 0,
      second_week_waiting: 3,
    },
    {
      week: '2026-10-19',
      kind: 'union',
      created: 1,
      joined: 1,
      played: 0,
      second_week: 0,
      second_week_waiting: 0,
    },
  ],
  clubs: [
    club('Poker Club 41aabfec', 1, true),
    club('River Rats', 3, true),
    club('Went Quiet', 3, false),
    club('Still Going', 4, false),
    club('Savage', 2, false, 'union', false),
  ],
};
const show = () =>
  render(
    <MemoryRouter>
      <NewClubProgress />
    </MemoryRouter>
  );

describe('the new club count', () => {
  beforeEach(() => rpc.mockReset());
  afterEach(cleanup);

  it('keeps standalone and union clubs apart, in whole numbers, and names who is stuck where', async () => {
    rpc.mockResolvedValue({ data: answer, error: null });
    show();
    const alone = await screen.findByRole('region', { name: /New Standalone Clubs/ });
    const cells = (table: string) =>
      within(screen.getByRole('table', { name: table }))
        .getAllByRole('cell')
        .map((cell) => cell.textContent);
    expect(cells('Standalone Clubs')).toEqual(['1,200', '1', '1', 'Not Due']);
    expect(cells('Union Clubs')).toEqual(['1', '1', '0', '0']);
    const under = (heading: RegExp, scope = alone) =>
      within(scope).getByRole('heading', { name: heading }).parentElement!.textContent;
    expect(under(/^Nobody Has Joined \(1\)$/)).toContain('Poker Club 41aabfecCreated Dec 31Open');
    expect(under(/^Playing, Week Two Not Over \(1\)$/)).toContain('River Rats');
    expect(under(/^Played, Then Quiet In Week Two \(1\)$/)).toContain('Went Quiet');
    expect(screen.queryByText('Still Going')).toBeNull();
    const union = screen.getByRole('region', { name: /New Union Clubs/ });
    expect(under(/^Somebody Joined, No Game Played \(1\)$/, union)).toContain('Closed');
  });

  it('never shows a zero for a second week that is not over', () => {
    expect(secondWeekFigure(0, 1)).toBe('Not Due');
    expect(secondWeekFigure(0, 0)).toBe('0');
    expect(secondWeekFigure(2, 1)).toBe('2');
  });

  it('prints nothing for anybody the database refuses', async () => {
    rpc.mockResolvedValue({ data: { ok: false, reason: 'not_owner' }, error: null });
    const { container } = show();
    await waitFor(() => expect(container.textContent).toBe(''));
  });

  it('says it could not read, and reads again when asked', async () => {
    rpc.mockResolvedValueOnce({ data: null, error: { message: 'down' } });
    rpc.mockResolvedValueOnce({
      data: { ...answer, weeks: [{ ...answer.weeks[0], joined: null, created: 'x' }] },
      error: null,
    });
    rpc.mockResolvedValue({ data: answer, error: null });
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Try Again' }));
    // A count that is not a number is not a zero either.
    await waitFor(() => expect(rpc).toHaveBeenCalledTimes(2));
    fireEvent.click(await screen.findByRole('button', { name: 'Try Again' }));
    expect(await screen.findByText('1,200')).toBeTruthy();
  });
});
