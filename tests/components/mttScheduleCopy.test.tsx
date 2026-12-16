import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MttScheduleCopy } from '../../src/components/tournament/MttScheduleCopy';
const rpc = vi.hoisted(() => vi.fn());
vi.mock('../../src/lib/supabase', () => ({ supabase: { rpc } }));
const row = {
  id: 'paused',
  name: 'March Game',
  copyLabel: 'March Game',
  days: [1, 3],
  times: ['11:00'],
  active: false,
  zone: 'America/Chicago',
  buyIn: 10,
  guarantee: 500,
  type: 'mtt',
  canActivate: true,
  version: 'a',
};
const scope = { clubId: 'host', unionId: 'union' };
function reply(data: unknown, error: unknown = null) {
  rpc.mockReturnValueOnce({ abortSignal: async () => ({ data, error }) });
}
async function open(rules: unknown[] = [row]) {
  reply({ rules });
  render(<MttScheduleCopy scope={scope} />);
  fireEvent.click(screen.getByText('Duplicate Weekly Schedule'));
  await screen.findByText(/Review Days And Times/);
}
afterEach(() => {
  cleanup();
  rpc.mockReset();
});
it('confirms the reviewed start and verifies the activated copy', async () => {
  await open();
  fireEvent.click(screen.getByText('Review Activation Of March Game'));
  const confirm = screen.getByLabelText(/I Confirm/);
  const activate = screen.getByText('Activate March Game');
  expect(activate).toBeDisabled();
  fireEvent.click(confirm);
  fireEvent.change(screen.getByLabelText('Start 1'), { target: { value: '18:00' } });
  expect(activate).toBeDisabled();
  fireEvent.click(confirm);
  reply({
    activated: 'paused',
    rules: [{ ...row, times: ['18:00'], active: true, version: 'b', canActivate: false }],
  });
  fireEvent.click(activate);
  expect(await screen.findByText(/Activation Verified/)).toBeVisible();
  expect(rpc).toHaveBeenLastCalledWith('copy_mtt_week', {
    p_club: 'host',
    p_union: 'union',
    p_review: { action: 'activate', confirmed: true, id: 'paused', version: 'a', times: ['18:00'] },
  });
});
it('closes an uncertain activation without retrying it', async () => {
  await open();
  fireEvent.click(screen.getByText('Review Activation Of March Game'));
  fireEvent.click(screen.getByLabelText(/I Confirm/));
  reply({ activated: 'paused', rules: [row] });
  fireEvent.click(screen.getByText('Activate March Game'));
  expect(await screen.findByText(/Activation Not Verified/)).toBeVisible();
  expect(screen.queryByText('Activate March Game')).toBeNull();
  expect(rpc).toHaveBeenCalledTimes(2);
});
it('requires renewed confirmation after an active conflict', async () => {
  await open();
  fireEvent.click(screen.getByText('Review Activation Of March Game'));
  fireEvent.click(screen.getByLabelText(/I Confirm/));
  reply(null, { message: 'schedule_start_conflict' });
  fireEvent.click(screen.getByText('Activate March Game'));
  expect(await screen.findByText(/Choose Another Time/)).toBeVisible();
  expect(screen.getByText('Activate March Game')).toBeDisabled();
});
it('sends separate reviewed names for same-name sources and refuses an ambiguous copy result', async () => {
  const sources = ['first', 'other'].map((id) => ({
    ...row,
    id,
    active: true,
    copyLabel: 'March Game ' + id,
    canActivate: false,
  }));
  await open(sources);
  fireEvent.change(screen.getByLabelText('Copy Name Prefix'), { target: { value: 'Fall' } });
  fireEvent.click(screen.getByText('Select All Active Schedules'));
  expect(screen.getByText('Fall March Game first')).toBeVisible();
  expect(screen.getByText('Fall March Game other')).toBeVisible();
  reply({ copies: ['paused', 'paused'], rules: [row] });
  fireEvent.click(screen.getByText('Create 2 Paused Copies'));
  expect(await screen.findByText(/Copy Not Verified/)).toBeVisible();
  expect(rpc).toHaveBeenCalledTimes(2);
  expect(rpc.mock.calls[1][1].p_review.sources).toEqual(
    sources.map(({ id, version, copyLabel }) => ({ id, version, copyLabel }))
  );
});
it('discards stale schedule reviews after a definitive refusal without replay', async () => {
  await open();
  fireEvent.click(screen.getByText('Review Activation Of March Game'));
  fireEvent.click(screen.getByLabelText(/I Confirm/));
  reply(null, { code: '55000', message: 'schedule_changed' });
  fireEvent.click(screen.getByText('Activate March Game'));
  expect(await screen.findByText(/Schedule Changed/)).toBeVisible();
  expect(screen.queryByText('Activate March Game')).toBeNull();
  expect(rpc).toHaveBeenCalledTimes(2);
});
