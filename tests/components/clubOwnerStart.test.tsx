import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
  available: vi.fn(),
  update: vi.fn(),
  rpc: vi.fn(),
  emit: vi.fn(),
}));
vi.mock('../../src/components/common/Toast', () => ({ useToast: () => h.toast }));
vi.mock('../../src/utils/errorReporter', () => ({ reportError: vi.fn() }));
vi.mock('../../src/core/MasterBus', () => ({ masterBus: { emit: h.emit } }));
vi.mock('../../src/lib/supabase', () => ({ supabase: { rpc: h.rpc } }));
vi.mock('../../src/services/ClubsService', () => ({
  ClubsService: { checkNameAvailability: h.available, update: h.update },
}));

import ClubFirstSteps from '../../src/components/club/ClubFirstSteps';
import ClubNamePrompt from '../../src/components/club/ClubNamePrompt';
import { useClubFirstSteps } from '../../src/hooks/useClubFirstSteps';

beforeEach(() => {
  vi.clearAllMocks();
  h.available.mockResolvedValue(true);
});
afterEach(cleanup);

describe('the prompt to name a club', () => {
  it('saves the name the owner typed through the existing door, once', async () => {
    const user = userEvent.setup();
    const onNamed = vi.fn();
    h.update.mockResolvedValue({ name: 'Friday Night Aces' });
    render(<ClubNamePrompt clubId="club-a" onNamed={onNamed} />);
    const save = screen.getByRole('button', { name: 'Save Name' });
    expect(save).toBeDisabled();
    await user.type(screen.getByLabelText('Club Name'), 'Poker Club 344050e9');
    expect(screen.getByText('Choose Your Own Club Name')).toBeVisible();
    expect(save).toBeDisabled();
    await user.clear(screen.getByLabelText('Club Name'));
    await user.type(screen.getByLabelText('Club Name'), ' Friday Night Aces ');
    await user.click(save);
    await waitFor(() => expect(onNamed).toHaveBeenCalledWith('Friday Night Aces'));
    expect(h.update.mock.calls).toEqual([['club-a', { name: 'Friday Night Aces' }]]);
    expect(h.emit).toHaveBeenCalledWith('CLUB_UPDATED', { clubId: 'club-a' });
  });

  it('keeps the prompt, and says why, when the name is taken or the save fails', async () => {
    const user = userEvent.setup();
    const onNamed = vi.fn();
    h.available.mockResolvedValueOnce(false);
    render(<ClubNamePrompt clubId="club-a" onNamed={onNamed} />);
    await user.type(screen.getByLabelText('Club Name'), 'Kings Club');
    await user.click(screen.getByRole('button', { name: 'Save Name' }));
    await waitFor(() =>
      expect(h.toast.error).toHaveBeenCalledWith('That Club Name Is Already Taken')
    );
    expect(h.update).not.toHaveBeenCalled();
    h.update.mockRejectedValueOnce(new Error('Failed To Update Club'));
    await user.click(screen.getByRole('button', { name: 'Save Name' }));
    await waitFor(() => expect(h.toast.error).toHaveBeenCalledTimes(2));
    expect(onNamed).not.toHaveBeenCalled();
    expect(screen.getByLabelText('Club Name')).toHaveValue('Kings Club');
  });
});

function Steps({ clubId, revision = 'a' }: { clubId: string | null; revision?: string }) {
  const steps = useClubFirstSteps(clubId, revision);
  return <ClubFirstSteps steps={steps} {...go} />;
}
const go = { onInvite: vi.fn(), onSendChips: vi.fn(), onStartGame: vi.fn() };
const answer = (invited: unknown, chipsSent: unknown, gamePlayed: unknown, clubId = 'club-a') =>
  Promise.resolve({ data: { clubId, invited, chipsSent, gamePlayed }, error: null });
const title = () => screen.queryByText('Get Your Club Playing');

describe('the first steps of a new club', () => {
  it('opens the real place for each step, and a tap never ticks one', async () => {
    const user = userEvent.setup();
    h.rpc.mockImplementation(() => answer(false, false, false));
    render(<Steps clubId="club-a" />);
    await screen.findByText('0 Of 3 Done');
    for (const [name, opened] of [
      ['Invite Players', go.onInvite],
      ['Send Chips', go.onSendChips],
      ['Start The First Game', go.onStartGame],
    ] as const) {
      await user.click(screen.getByRole('button', { name }));
      expect(opened).toHaveBeenCalledTimes(1);
    }
    expect(screen.getByText('0 Of 3 Done')).toBeVisible();
  });

  it('ticks what the server says happened, and goes when all three have', async () => {
    h.rpc.mockImplementationOnce(() => answer(true, false, false));
    const view = render(<Steps clubId="club-a" />);
    await screen.findByText('1 Of 3 Done');
    expect(screen.queryByRole('button', { name: /Invite Players/ })).toBeNull();
    expect(screen.getByRole('button', { name: 'Send Chips' })).toBeVisible();
    h.rpc.mockImplementationOnce(() => answer(true, true, true));
    view.rerender(<Steps clubId="club-a" revision="b" />);
    await waitFor(() => expect(title()).toBeNull());
  });

  it('shows nothing for a failed read, no answer, or an answer it cannot read', async () => {
    for (const reply of [
      () => Promise.resolve({ data: null, error: { message: 'statement timeout' } }),
      () => Promise.reject(new Error('offline')),
      () => Promise.resolve({ data: null, error: null }),
      () => answer(true, 'yes', false),
      () => answer(false, false, false, 'club-b'),
    ]) {
      h.rpc.mockImplementationOnce(() => answer(false, false, false));
      const view = render(<Steps clubId="club-a" />);
      await screen.findByText('0 Of 3 Done');
      h.rpc.mockImplementationOnce(reply);
      view.rerender(<Steps clubId="club-a" revision="b" />);
      await waitFor(() => expect(title()).toBeNull());
      cleanup();
    }
  });

  it('asks nothing for a viewer or club that has no first steps', () => {
    render(<Steps clubId={null} />);
    expect(h.rpc).not.toHaveBeenCalled();
    expect(title()).toBeNull();
  });
});

/* January 1, 2027: the strips once hid Edit Lobby Design on a phone to save a row. The
   owner of every new club lost the button, and the certificate could not press it. */
it('dresses only the strips, and hides nothing else on the lobby', () => {
  const css = readFileSync(
    resolve(__dirname, '../../src/components/club/ClubOwnerStart.css'),
    'utf8'
  ).replace(/\/\*[\s\S]*?\*\//g, '');
  const selectors = [...css.matchAll(/([^{}]+)\{/g)].map((rule) => rule[1].trim());
  expect(selectors.length).toBeGreaterThan(10);
  for (const selector of selectors)
    expect(selector).toMatch(/^\.arena-workspace.*club-owner-start/);
  expect(css).not.toMatch(/display:\s*none|:has\(/);
});
