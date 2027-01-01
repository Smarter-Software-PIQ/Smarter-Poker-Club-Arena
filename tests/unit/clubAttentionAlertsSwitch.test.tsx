/**
 * Club Settings, "Member Attention Alerts" (2027-01-01): the owner's switch
 * and threshold read fn_ca_club_attention_alerts, save on the tap with
 * fn_ca_set_club_attention_alerts, and a refused or failed save puts the
 * control back and says so. Off until the owner turns it on.
 */
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  rpc: vi.fn(),
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() },
}));
vi.mock('../../src/lib/supabase', () => ({ supabase: { rpc: mocks.rpc } }));
vi.mock('../../src/components/common/Toast', () => ({ useToast: () => mocks.toast }));
vi.mock('../../src/utils/errorReporter', () => ({ reportError: vi.fn() }));

import ClubAttentionAlertsSwitch from '../../src/components/club/ClubAttentionAlertsSwitch';

const stored = (enabled: boolean, threshold = 100) => ({
  data: { ok: true, enabled, stuck_threshold: threshold },
  error: null,
});
const answers = (read: unknown, save: unknown) =>
  mocks.rpc.mockImplementation((name: string) =>
    Promise.resolve(name === 'fn_ca_club_attention_alerts' ? read : save)
  );
const theSwitch = () => screen.getByRole('switch', { name: 'Member Attention Alerts' });
const key = (blinds: number) => screen.getByRole('button', { name: `${blinds} Big Blinds` });

beforeEach(() => {
  mocks.rpc.mockReset();
  for (const mock of Object.values(mocks.toast)) mock.mockReset();
});
afterEach(cleanup);

describe('the Member Attention Alerts control', () => {
  it('starts off, and a tap turns it on at the stored threshold', async () => {
    answers(stored(false), stored(true));
    render(<ClubAttentionAlertsSwitch clubId="club-1" />);
    expect(theSwitch()).toBeDisabled();
    expect(screen.getByText('Checking Current Setting')).toBeInTheDocument();
    await waitFor(() => expect(theSwitch()).toBeEnabled());
    expect(theSwitch()).toHaveAttribute('aria-checked', 'false');
    expect(theSwitch()).toHaveTextContent('OFF');
    expect(screen.getByText('No Alert Is Sent About Any Member Of This Club')).toBeInTheDocument();
    expect(key(100)).toHaveAttribute('aria-pressed', 'true');

    fireEvent.click(theSwitch());
    await waitFor(() =>
      expect(mocks.toast.success).toHaveBeenCalledWith('Member Attention Alerts Are Now On')
    );
    expect(theSwitch()).toHaveAttribute('aria-checked', 'true');
    expect(theSwitch()).toHaveTextContent('ON');
    expect(mocks.rpc).toHaveBeenCalledWith('fn_ca_set_club_attention_alerts', {
      p_club_id: 'club-1',
      p_enabled: true,
      p_threshold: 100,
    });
    expect(
      screen.getByText('You Are Told When A Member Is Stuck Or At The Cashier With An Empty Wallet')
    ).toBeInTheDocument();
  });

  it('saves a threshold on the tap and keeps the switch where it was', async () => {
    answers(stored(true, 100), stored(true, 200));
    render(<ClubAttentionAlertsSwitch clubId="club-1" />);
    await waitFor(() => expect(theSwitch()).toHaveAttribute('aria-checked', 'true'));
    fireEvent.click(key(200));
    await waitFor(() =>
      expect(mocks.toast.success).toHaveBeenCalledWith(
        'Stuck Alert Threshold Is Now 200 Big Blinds'
      )
    );
    expect(mocks.rpc).toHaveBeenCalledWith('fn_ca_set_club_attention_alerts', {
      p_club_id: 'club-1',
      p_enabled: true,
      p_threshold: 200,
    });
    expect(key(200)).toHaveAttribute('aria-pressed', 'true');
    expect(key(100)).toHaveAttribute('aria-pressed', 'false');
    // The threshold already chosen saves nothing.
    fireEvent.click(key(200));
    expect(mocks.rpc).toHaveBeenCalledTimes(2);
  });

  it('puts the control back and says why when the database refuses', async () => {
    answers(stored(false), { data: { ok: false, reason: 'not_owner' }, error: null });
    render(<ClubAttentionAlertsSwitch clubId="club-1" />);
    await waitFor(() => expect(theSwitch()).toBeEnabled());
    fireEvent.click(theSwitch());
    await waitFor(() =>
      expect(mocks.toast.error).toHaveBeenCalledWith('Only The Club Owner Can Change This Setting')
    );
    expect(theSwitch()).toHaveAttribute('aria-checked', 'false');
    expect(mocks.toast.success).not.toHaveBeenCalled();
  });

  it('puts the control back when the save errors', async () => {
    answers(stored(true, 100), { data: null, error: { message: 'timeout' } });
    render(<ClubAttentionAlertsSwitch clubId="club-1" />);
    await waitFor(() => expect(theSwitch()).toBeEnabled());
    fireEvent.click(key(300));
    await waitFor(() =>
      expect(mocks.toast.error).toHaveBeenCalledWith(
        'Could Not Save The Member Attention Alert Setting'
      )
    );
    expect(key(100)).toHaveAttribute('aria-pressed', 'true');
    expect(theSwitch()).toHaveAttribute('aria-checked', 'true');
  });

  it('stays locked, with no threshold keys, when the setting could not be read', async () => {
    answers({ data: null, error: { message: 'down' } }, null);
    render(<ClubAttentionAlertsSwitch clubId="club-1" />);
    await screen.findByText('The Current Setting Could Not Be Read. Reload To Try Again.');
    expect(theSwitch()).toBeDisabled();
    expect(screen.queryByRole('button', { name: '100 Big Blinds' })).toBeNull();
    fireEvent.click(theSwitch());
    expect(mocks.rpc).toHaveBeenCalledTimes(1);
  });

  it('is mounted on Club Settings for the owner only, beside Member Locations', () => {
    const page = readFileSync(resolve(__dirname, '../../src/pages/ClubSettingsPage.tsx'), 'utf8');
    expect(page).toContain(
      '{isOwner && clubUUID && <ClubShowLocationsSwitch clubId={clubUUID} />}\n' +
        '        {isOwner && clubUUID && <ClubAttentionAlertsSwitch clubId={clubUUID} />}'
    );
  });
});
