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

const notificationsTab = { id: 'hub:proof', name: 'Notifications', stakes: '', isMyTurn: false };

it('a restored Notifications tab without a table host can be closed from the pinned strip', () => {
  const select = vi.fn();
  const act = vi.fn();
  render(
    <TableTabBar
      isOffRoute
      tabs={[notificationsTab]}
      activeTabId={notificationsTab.id}
      onTabSelect={select}
      onQuickAction={act}
      onAddTable={() => {}}
    />
  );
  fireEvent.click(screen.getByRole('button', { name: 'Notifications' }));
  expect(screen.queryByText('Sit Down')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Close Tab' }));
  expect(act).toHaveBeenCalledExactlyOnceWith(notificationsTab.id, 'leave');
  expect(select).not.toHaveBeenCalled();
  expect(screen.queryByRole('menu')).toBeNull();
});

it('an off-route Hub page still opens directly when a real table can host the page', () => {
  const select = vi.fn();
  render(
    <TableTabBar
      isOffRoute
      tabs={[notificationsTab, { id: 'table', name: 'PLO4', stakes: '1/2', isMyTurn: false }]}
      activeTabId={notificationsTab.id}
      onTabSelect={select}
      onAddTable={() => {}}
    />
  );
  fireEvent.click(screen.getByRole('button', { name: 'Notifications' }));
  expect(select).toHaveBeenCalledExactlyOnceWith(notificationsTab.id);
  expect(screen.queryByRole('menu')).toBeNull();
});
