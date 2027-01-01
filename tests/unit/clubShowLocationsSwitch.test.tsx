/**
 * Club Settings, "Show Where Members Are" (2026-12-31): the owner's switch
 * reads fn_ca_club_show_locations, saves with fn_ca_set_club_show_locations,
 * and a refused or failed save puts the switch back and says so. A save the
 * owner is told about was saved.
 */
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  rpc: vi.fn(),
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() },
  recheck: vi.fn(),
}));
vi.mock('../../src/lib/supabase', () => ({ supabase: { rpc: mocks.rpc } }));
vi.mock('../../src/components/common/Toast', () => ({ useToast: () => mocks.toast }));
vi.mock('../../src/utils/errorReporter', () => ({ reportError: vi.fn() }));
vi.mock('../../src/lib/clubLiveSeats', () => ({ recheckClubLiveSeats: mocks.recheck }));

import ClubShowLocationsSwitch from '../../src/components/club/ClubShowLocationsSwitch';
import { readClubShowLocations, saveClubShowLocations } from '../../src/lib/clubShowLocations';

const answers = (read: unknown, save: unknown) =>
  mocks.rpc.mockImplementation((name: string) =>
    Promise.resolve(name === 'fn_ca_club_show_locations' ? read : save)
  );
const theSwitch = () => screen.getByRole('switch', { name: 'Show Where Members Are' });

beforeEach(() => {
  mocks.rpc.mockReset();
  mocks.recheck.mockReset();
  for (const mock of Object.values(mocks.toast)) mock.mockReset();
});
afterEach(cleanup);

describe('the reads and the save', () => {
  it('reads a boolean, and could-not-tell is its own answer', async () => {
    mocks.rpc.mockResolvedValueOnce({ data: false, error: null });
    expect(await readClubShowLocations('club')).toBe(false);
    mocks.rpc.mockResolvedValueOnce({ data: null, error: { message: 'down' } });
    expect(await readClubShowLocations('club')).toBeNull();
    mocks.rpc.mockResolvedValueOnce({ data: { unexpected: true }, error: null });
    expect(await readClubShowLocations('club')).toBeNull();
  });
  it('never reports a refused, failed or unreadable save as saved', async () => {
    mocks.rpc.mockResolvedValueOnce({ data: { ok: true, show_locations: false }, error: null });
    expect(await saveClubShowLocations('club', false)).toEqual({ ok: true, showLocations: false });
    expect(mocks.rpc).toHaveBeenLastCalledWith('fn_ca_set_club_show_locations', {
      p_club_id: 'club',
      p_on: false,
    });
    mocks.rpc.mockResolvedValueOnce({ data: { ok: false, reason: 'not_owner' }, error: null });
    expect(await saveClubShowLocations('club', false)).toEqual({
      ok: false,
      message: 'Only The Club Owner Can Change This Setting',
    });
    for (const answer of [
      { data: null, error: { message: 'down' } },
      { data: null, error: null },
      { data: { ok: true }, error: null },
      { data: { ok: false, reason: 'bad_request' }, error: null },
    ]) {
      mocks.rpc.mockResolvedValueOnce(answer);
      expect(await saveClubShowLocations('club', true)).toEqual({
        ok: false,
        message: 'Could Not Save The Member Location Setting',
      });
    }
  });
});

describe('the switch', () => {
  it('shows the stored setting and saves a tap', async () => {
    answers(
      { data: true, error: null },
      { data: { ok: true, show_locations: false }, error: null }
    );
    render(<ClubShowLocationsSwitch clubId="club-1" />);
    expect(theSwitch()).toBeDisabled();
    expect(screen.getByText('Checking Current Setting')).toBeInTheDocument();
    await waitFor(() => expect(theSwitch()).toHaveAttribute('aria-checked', 'true'));
    expect(theSwitch()).toHaveTextContent('ON');
    expect(mocks.rpc).toHaveBeenCalledWith('fn_ca_club_show_locations', { p_club_id: 'club-1' });

    fireEvent.click(theSwitch());
    await waitFor(() =>
      expect(mocks.toast.success).toHaveBeenCalledWith('Member Locations Are Now Hidden')
    );
    expect(theSwitch()).toHaveAttribute('aria-checked', 'false');
    expect(theSwitch()).toHaveTextContent('OFF');
    expect(mocks.rpc).toHaveBeenCalledWith('fn_ca_set_club_show_locations', {
      p_club_id: 'club-1',
      p_on: false,
    });
    // An open Player Management re-reads its live answer.
    expect(mocks.recheck).toHaveBeenCalledWith('club-1');
  });

  it('puts the switch back and says why when the database refuses', async () => {
    answers({ data: true, error: null }, { data: { ok: false, reason: 'not_owner' }, error: null });
    render(<ClubShowLocationsSwitch clubId="club-1" />);
    await waitFor(() => expect(theSwitch()).toHaveAttribute('aria-checked', 'true'));
    fireEvent.click(theSwitch());
    await waitFor(() =>
      expect(mocks.toast.error).toHaveBeenCalledWith('Only The Club Owner Can Change This Setting')
    );
    expect(theSwitch()).toHaveAttribute('aria-checked', 'true');
    expect(mocks.toast.success).not.toHaveBeenCalled();
    expect(mocks.recheck).not.toHaveBeenCalled();
  });

  it('puts the switch back when the save errors', async () => {
    answers({ data: false, error: null }, { data: null, error: { message: 'timeout' } });
    render(<ClubShowLocationsSwitch clubId="club-1" />);
    await waitFor(() => expect(theSwitch()).toBeEnabled());
    fireEvent.click(theSwitch());
    await waitFor(() =>
      expect(mocks.toast.error).toHaveBeenCalledWith('Could Not Save The Member Location Setting')
    );
    expect(theSwitch()).toHaveAttribute('aria-checked', 'false');
  });

  it('stays locked when the setting could not be read', async () => {
    answers({ data: null, error: { message: 'down' } }, null);
    render(<ClubShowLocationsSwitch clubId="club-1" />);
    await screen.findByText('The Current Setting Could Not Be Read. Reload To Try Again.');
    expect(theSwitch()).toBeDisabled();
    fireEvent.click(theSwitch());
    expect(mocks.rpc).toHaveBeenCalledTimes(1);
  });

  it('is mounted on Club Settings for the owner only', () => {
    const page = readFileSync(resolve(__dirname, '../../src/pages/ClubSettingsPage.tsx'), 'utf8');
    expect(page).toContain(
      '{isOwner && clubUUID && <ClubShowLocationsSwitch clubId={clubUUID} />}'
    );
  });
});
