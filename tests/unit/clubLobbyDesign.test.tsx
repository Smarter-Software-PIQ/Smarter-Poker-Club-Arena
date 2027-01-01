import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  parseClubLobbyDesign,
  readClubLobbyDesign,
  saveClubLobbyDesign,
} from '../../src/services/clubLobbyDesign';
import { SettingsTab } from '../../src/pages/AdminDashboardPage';

const api = vi.hoisted(() => ({
  from: vi.fn(),
  details: vi.fn(),
  getAuthUser: vi.fn(),
  emit: vi.fn(),
  subscribe: vi.fn(),
}));
vi.mock('../../src/lib/supabase', () => ({ supabase: api, getAuthUser: api.getAuthUser }));
vi.mock('../../src/services/clubPrivateDetails', () => ({ readClubPrivateDetails: api.details }));
vi.mock('../../src/core/MasterBus', () => ({ masterBus: api }));
vi.mock('../../src/utils/clubIdResolver', () => ({ resolveClubUUID: async (id: string) => id }));
vi.mock('../../src/components/wallet/WalletCashierModal', () => ({ default: () => null }));
vi.mock('../../src/components/layouts/StandardContentLayout', () => ({ default: () => null }));

const query = {
  select: vi.fn().mockReturnThis(),
  eq: vi.fn().mockReturnThis(),
  abortSignal: vi.fn().mockReturnThis(),
  update: vi.fn().mockReturnThis(),
  maybeSingle: vi.fn(),
};
/** What a write answers. */
const wrote = (data: unknown) => query.maybeSingle.mockResolvedValueOnce({ data, error: null });
/** One read of the club: who owns it, and its settings at their revision. */
const reads = ({ id, owner_id, updated_at, settings }: any) => {
  wrote({ id, owner_id });
  api.details.mockResolvedValueOnce({ club_id: id, lobby_message: null, settings, updated_at });
};
const design = {
  header: { layout: 'compact', art: 'membership-skyline' },
  cash: { art: 'vegas-strip' },
  games: { 'lightning-nlh': { layout: 'centered' }, nlh: { art: 'library-003' } },
};
const empty = { header: {}, cash: {}, games: {} };
const existing = { rules_text: 'Original', min_cashout: 50 };
const club = { id: 'club', owner_id: 'owner', updated_at: 'r1', settings: existing };
const branded = { ...club, updated_at: 'r2', settings: { ...existing, lobby_design: design } };
beforeEach(() => {
  vi.clearAllMocks();
  query.maybeSingle.mockReset();
  api.details.mockReset();
  api.from.mockReturnValue(query);
  api.getAuthUser.mockResolvedValue({ data: { user: { id: 'owner' } } });
});
afterEach(cleanup);

describe('Club lobby artwork', () => {
  it('defaults a new club, reads only catalog choices and ignores foreign keys and URLs', async () => {
    reads({ ...club, settings: null });
    expect(await readClubLobbyDesign('club')).toEqual(empty);
    expect(
      parseClubLobbyDesign({
        lobby_design: {
          header: { art: 'url(https://invalid.example)', layout: 'compact' },
          cash: { art: 'membership', layout: 'unlisted' },
          games: {
            other: { art: 'vegas-strip' },
            nlh: { art: 'vegas-lounge', css: 'red' },
            plo4: [],
          },
        },
      })
    ).toEqual({ header: { layout: 'compact' }, cash: {}, games: { nlh: { art: 'vegas-lounge' } } });
    await expect(
      saveClubLobbyDesign('club', 'owner', empty, {
        ...design,
        cash: { art: 'https://invalid.example' },
      })
    ).rejects.toThrow();
    expect(query.update).not.toHaveBeenCalled();
  });

  it('saves and resets independently for a standalone owner, preserving other settings', async () => {
    reads(club);
    wrote({ id: 'club' });
    reads(branded);
    expect(await saveClubLobbyDesign('club', 'owner', empty, design)).toEqual(design);
    expect(query.eq).toHaveBeenCalledWith('owner_id', 'owner');
    expect(query.eq).toHaveBeenCalledWith('updated_at', 'r1');
    expect(query.eq).toHaveBeenCalledWith('id', 'club');
    expect(query.update).toHaveBeenCalledWith({ settings: branded.settings });
    expect(api.emit).toHaveBeenCalledWith('CLUB_SETTINGS_UPDATED', { clubId: 'club' });
    reads(branded);
    wrote({ id: 'club' });
    reads(club);
    expect(await saveClubLobbyDesign('club', 'owner', design, empty)).toEqual(empty);
    expect(query.update).toHaveBeenLastCalledWith({ settings: existing });
  });

  it('rejects another account, an ownership transfer and stale edits before writing', async () => {
    await expect(saveClubLobbyDesign('club', 'other', empty, design)).rejects.toThrow();
    reads({ ...club, owner_id: 'new-owner' });
    await expect(saveClubLobbyDesign('club', 'owner', empty, design)).rejects.toThrow();
    reads(branded);
    await expect(
      saveClubLobbyDesign('club', 'owner', empty, { ...design, header: {} })
    ).rejects.toThrow();
    expect(query.update).not.toHaveBeenCalled();
    expect(api.emit).not.toHaveBeenCalled();
  });

  it('saves nothing over settings it was not allowed to read', async () => {
    wrote({ id: 'club', owner_id: 'owner' });
    api.details.mockResolvedValueOnce(null);
    await expect(saveClubLobbyDesign('club', 'owner', empty, design)).rejects.toThrow();
    expect(query.update).not.toHaveBeenCalled();
  });

  it('fails closed when an update affects no rows and readback disagrees', async () => {
    reads(club);
    wrote(null);
    reads(club);
    await expect(saveClubLobbyDesign('club', 'owner', empty, design)).rejects.toThrow();
    expect(api.emit).not.toHaveBeenCalled();
  });

  it('recovers a lost acknowledgement from readback and avoids a duplicate save', async () => {
    reads(club);
    query.maybeSingle.mockRejectedValueOnce(new Error('Lost response'));
    reads(branded);
    expect(await saveClubLobbyDesign('club', 'owner', empty, design)).toEqual(design);
    reads(branded);
    expect(await saveClubLobbyDesign('club', 'owner', empty, design)).toEqual(design);
    expect(query.update).toHaveBeenCalledTimes(1);
  });

  it('blocks an older admin form from replacing another tab’s new lobby design', async () => {
    api.details.mockResolvedValueOnce({ settings: existing, updated_at: 'r1' });
    wrote(null);
    render(<SettingsTab clubId="club" />);
    fireEvent.click(await screen.findByLabelText('Allow Observers'));
    fireEvent.click(screen.getByRole('button', { name: 'Save Settings' }));
    await waitFor(() => expect(query.update).toHaveBeenCalled());
    expect(query.eq).toHaveBeenCalledWith('updated_at', 'r1');
    expect(await screen.findByText(/reload/i)).toBeInTheDocument();
    expect(api.emit).not.toHaveBeenCalled();
  });
});
