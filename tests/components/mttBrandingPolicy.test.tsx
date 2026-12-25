import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MttBrandingPolicy } from '../../src/components/tournament/MttBrandingPolicy';
const rpc = vi.hoisted(() => vi.fn());
vi.mock('../../src/lib/supabase', () => ({ supabase: { rpc } }));
const manager = '00000000-0000-0000-0000-000000000010';
const initial = {
  locked: false,
  editors: null,
  owner: true,
  staff: [{ id: manager, name: 'Test Manager' }],
  history: [],
  canEdit: true,
  hasDefault: true,
  defaultVersion: '4',
  version: '2',
};
const scope = { clubId: 'host', unionId: 'union' };
const answer = (data: unknown) =>
  rpc.mockReturnValueOnce({ abortSignal: async () => ({ data, error: null }) });
function mount() {
  const onChange = vi.fn();
  render(
    <MttBrandingPolicy scope={scope} defaultVersion="4" disabled={false} onChange={onChange} />
  );
  return onChange;
}
afterEach(() => {
  cleanup();
  rpc.mockReset();
});
it('submits exact scoped owner choices against both versions and displays the confirmed change', async () => {
  answer(initial);
  const onChange = mount();
  fireEvent.click(await screen.findByText('Owner Controls'));
  fireEvent.click(screen.getByLabelText('Lock Default Artwork'));
  fireEvent.click(screen.getByLabelText('Limit Artwork Editors'));
  fireEvent.click(screen.getByLabelText(/Test Manager/));
  const updated = { ...initial, locked: true, editors: [manager], version: '3' };
  answer(updated);
  fireEvent.click(screen.getByRole('button', { name: 'Save Branding Access' }));
  expect(await screen.findByText('Branding Access Saved.')).toBeVisible();
  expect(rpc).toHaveBeenLastCalledWith('mtt_branding_policy', {
    p_club: 'host',
    p_union: 'union',
    p_change: { version: '2', defaultVersion: '4', locked: true, editors: [manager] },
  });
  expect(onChange).toHaveBeenLastCalledWith(updated);
  expect(screen.getByText(/^Default Locked/)).toBeVisible();
});
it('hides owner controls from a view-only manager', async () => {
  answer({ ...initial, owner: false, canEdit: false, staff: [] });
  mount();
  expect(await screen.findByText(/^View Only/)).toBeVisible();
  expect(screen.queryByText('Owner Controls')).toBeNull();
});
it('closes the controls without a retry on an unconfirmed save', async () => {
  answer(initial);
  const onChange = mount();
  fireEvent.click(await screen.findByText('Owner Controls'));
  fireEvent.click(screen.getByLabelText('Lock Default Artwork'));
  answer(initial);
  fireEvent.click(screen.getByRole('button', { name: 'Save Branding Access' }));
  await waitFor(() => expect(onChange).toHaveBeenLastCalledWith(null));
  expect(screen.queryByText('Owner Controls')).toBeNull();
  expect(rpc).toHaveBeenCalledTimes(2);
});
it('does not lock a different default from the one loaded in the studio', async () => {
  answer({ ...initial, defaultVersion: '5' });
  const onChange = mount();
  expect(await screen.findByText(/Branding Access Unavailable/)).toBeVisible();
  expect(onChange).not.toHaveBeenCalled();
});
