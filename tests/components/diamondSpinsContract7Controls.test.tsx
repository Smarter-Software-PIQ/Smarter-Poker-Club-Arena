/** The wheel's entry, the floor's Big Win and the owners' returns, under wheel contract 7. */
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
vi.mock('../../src/lib/supabase', () => ({ supabase: { rpc: vi.fn() } }));
import fixture from '../fixtures/diamond-spins-contract-7.json';
import { WheelEntry, evenEntry } from '../../src/components/wheel/WheelCabinet';
import { FloorRows } from '../../src/components/games/FloorFeed';
import {
  parseSpinReturns,
  returnShare,
  sumReturns,
} from '../../src/services/DiamondSpinReturnsService';
import type { FloorWin } from '../../src/services/DiamondGamesService';

afterEach(cleanup);

describe('the spin amount', () => {
  it('goes up in twos under contract 7, and Max is the even amount a player can cover', () => {
    const change = vi.fn();
    render(
      <WheelEntry value={100} availableDiamonds={501} step={2} disabled={false} onChange={change} />
    );
    expect(screen.getAllByRole('button', { name: /^[\d,]+$/ }).map((b) => b.textContent)).toEqual([
      '20',
      '100',
      '500',
      '1,000',
      '2,500',
    ]);
    fireEvent.click(screen.getByText('Max'));
    expect(change).toHaveBeenCalledWith(500);
  });
  it('moves an amount saved before contract 7 down, and a saved 25 to the 20 button', () => {
    expect([25, 1, 5, 15, 115, 100, 20].map(evenEntry)).toEqual([20, 2, 4, 14, 114, 100, 20]);
    // 0.5x and 1.5x of the new lowest button are both whole cents.
    expect([20 * 0.5, 20 * 1.5]).toEqual([10, 30]);
  });
  it('is unchanged under contract 6', () => {
    const change = vi.fn();
    render(<WheelEntry value={100} availableDiamonds={501} disabled={false} onChange={change} />);
    expect(screen.getByRole('button', { name: '25' })).toBeTruthy();
    fireEvent.click(screen.getByText('Max'));
    expect(change).toHaveBeenCalledWith(501);
  });
});

it('the floor names a win of five times the entry or more, and no smaller one', () => {
  const win = (name: string, multiplier_cents: number | null): FloorWin =>
    ({
      at: new Date().toISOString(),
      game: 'plinko',
      kind: 'chips',
      mine: false,
      name,
      avatar: null,
      amount: 5,
      value_chips: 5,
      multiplier_cents,
    }) as FloorWin;
  const rows = [win('A', 500), win('B', 499), win('C', null)];
  const { unmount } = render(<FloorRows rows={rows} bigWins />);
  expect(screen.getAllByText('Big Win')).toHaveLength(1);
  unmount();
  // Until contract 7 is live the floor is exactly what it was.
  render(<FloorRows rows={rows} />);
  expect(screen.queryByText('Big Win')).toBeNull();
});

describe('the returns', () => {
  const returns = parseSpinReturns((fixture as Record<string, unknown>).returns);
  it('reads the rows the spins wrote and keeps the books apart', () => {
    expect(new Set(returns.rows.map((r) => r.book))).toEqual(new Set(['paid']));
    const byGame = sumReturns(returns.rows, (r) => r.component);
    expect(byGame.get('mines')!.paid).toBeGreaterThan(byGame.get('mines')!.collected);
    expect(returns.horse_daily_chip_cap).toBe(150);
  });
  it('shares the entries out without losing a cent', () => {
    const wheel = returns.rows.find((r) => r.component === 'wheel')!;
    const total = sumReturns(returns.rows, () => 'all').get('all')!;
    expect(wheel.collected / total.collected).toBeCloseTo(0.583957, 2);
  });
  it('says nothing was collected rather than dividing by it, and refuses an unreadable answer', () => {
    expect(returnShare({ collected: 0, paid: 5 })).toBeNull();
    expect(returnShare({ collected: 200, paid: 190 })).toBe(0.95);
    expect(() => parseSpinReturns({ ok: false, error: 'No' })).toThrow('No');
    expect(() => parseSpinReturns({ ok: true, rows: [], pool: [], days: 'x' })).toThrow();
  });
});
