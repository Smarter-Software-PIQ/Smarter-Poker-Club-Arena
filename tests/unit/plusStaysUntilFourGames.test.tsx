/** Dan 2026-08-21: "there is always ONE + button ... until the user maxes out at 4 games." */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { TableTabBar, type TabInfo } from '../../src/components/table/TableTabBar';

vi.mock('../../src/core/MasterBus', () => ({
  masterBus: { emit: vi.fn(), subscribe: vi.fn(() => () => {}) },
}));
afterEach(cleanup);

const tab = (id: string): TabInfo => ({ id, name: id, stakes: '1/2', isMyTurn: false });
const plusFor = (ids: string[]) => {
  render(
    <TableTabBar
      tabs={ids.map(tab)}
      activeTabId={ids[0]}
      onTabSelect={() => {}}
      onAddTable={() => {}}
    />
  );
  return screen.queryAllByRole('button', { name: 'Open Another Table' });
};

describe('the "+" at a live table', () => {
  it('stays beside two games with a lobby and a hub page open', () => {
    expect(plusFor(['a', 'b', 'lobby:1', 'hub:1'])).toHaveLength(1);
  });
  it('leaves at four games', () => {
    expect(plusFor(['a', 'b', 'c', 'd'])).toHaveLength(0);
  });
});
