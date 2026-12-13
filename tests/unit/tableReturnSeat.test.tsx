import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import TableTabBar from '../../src/components/table/TableTabBar';
vi.mock('../../src/hooks/useButtonImage', () => ({ useButtonImage: () => '/test-icon.webp' }));
afterEach(cleanup);
it('the selected table quick menu offers a direct Sit Down navigation', () => {
  const select = vi.fn();
  render(
    <TableTabBar
      tabs={[{ id: 'table', name: 'PLO4', stakes: '1/2', isMyTurn: false }]}
      activeTabId="table"
      onTabSelect={select}
      onAddTable={() => {}}
    />
  );
  fireEvent.click(screen.getByRole('button', { name: 'PLO4' }));
  fireEvent.click(screen.getByRole('button', { name: 'Sit Down' }));
  expect(select).toHaveBeenCalledExactlyOnceWith('table');
  expect(screen.queryByRole('menu')).toBeNull();
});

it('the pinned pill returns directly when the selected game is off screen', () => {
  const select = vi.fn();
  render(
    <TableTabBar
      isOffRoute
      tabs={[{ id: 'table', name: 'PLO4', stakes: '1/2', isMyTurn: false }]}
      activeTabId="table"
      onTabSelect={select}
      onAddTable={() => {}}
    />
  );
  fireEvent.click(screen.getByRole('button', { name: 'PLO4' }));
  expect(select).toHaveBeenCalledExactlyOnceWith('table');
  expect(screen.queryByText('Sit Down')).toBeNull();
});

it('clears the previous quick actions when a swipe changes the visible game', () => {
  const tabs = ['PLO4', 'NLH'].map((id) => ({ id, name: id, stakes: '1/2', isMyTurn: false }));
  const props = { tabs, onTabSelect: vi.fn(), onAddTable: vi.fn() };
  const view = render(<TableTabBar {...props} activeTabId="PLO4" />);
  fireEvent.click(screen.getByRole('button', { name: 'PLO4' }));
  expect(screen.getByText('Sit Down')).toBeTruthy();
  view.rerender(<TableTabBar {...props} activeTabId="NLH" />);
  expect(screen.queryByText('Sit Down')).toBeNull();
  expect(props.onTabSelect).not.toHaveBeenCalled();
});
