import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import { bombFinish, ownsFinishes, DEFAULT_FINISH } from '../src/lib/bombFinish';
import { readBombFinish, saveBombFinish } from '../src/services/BombFinishService';
import Settings from '../src/pages/club/TableBombSettingsPage';
const db = vi.hoisted(() => ({
  from: vi.fn(),
  details: vi.fn(),
  rpc: vi.fn(),
  error: vi.fn(),
  success: vi.fn(),
}));
vi.mock('../src/lib/supabase', () => ({ supabase: db }));
vi.mock('../src/services/clubPrivateDetails', () => ({ readClubPrivateDetails: db.details }));
vi.mock('../src/stores/useUserStore', () => ({
  useUserStore: (select: (state: { user: { id: string } }) => string) =>
    select({ user: { id: 'owner' } }),
}));
vi.mock('../src/components/common/Toast', () => ({ useToast: () => db }));
vi.mock('../src/utils/errorReporter', () => ({ reportError: vi.fn() }));
const club = {
  id: 'c',
  owner_id: 'owner',
  updated_at: 'r1',
  union_id: null,
  is_union: false,
  is_platform: false,
  settings: { other: 1, bomb_pot_finishes: { neighbor: 'onyx' } },
};
const query = {
  select: vi.fn().mockReturnThis(),
  eq: vi.fn().mockReturnThis(),
  is: vi.fn().mockReturnThis(),
  update: vi.fn().mockReturnThis(),
  maybeSingle: vi.fn(),
};
const row = (data: unknown) => query.maybeSingle.mockResolvedValueOnce({ data });
/** The settings of one read, at their revision. */
const settingsOf = (data: typeof club | null) =>
  db.details.mockResolvedValueOnce(
    data && { club_id: data.id, settings: data.settings, updated_at: data.updated_at }
  );
const reads = (data: any) => {
  row(data && { ...data, settings: undefined, updated_at: undefined });
  settingsOf(data);
};
beforeEach(() => {
  vi.clearAllMocks();
  query.maybeSingle.mockReset();
  db.details.mockReset();
  db.from.mockReturnValue(query);
});
afterEach(cleanup);
describe('Bomb Pot finishes', () => {
  it('fails closed for staff, missing scope, platform and union clubs', async () => {
    expect(ownsFinishes(club, 'staff')).toBe(false);
    for (const restricted of [
      { ...club, is_union: true },
      { ...club, union_id: 'u' },
      { ...club, is_platform: true },
      null,
    ]) {
      expect(ownsFinishes(restricted, 'owner')).toBe(false);
      reads(restricted);
      await expect(saveBombFinish('c', 'owner', 'g', 'midnight', 'magma')).rejects.toThrow();
    }
    expect(query.update).not.toHaveBeenCalled();
  });
  it('uses Midnight for missing and invalid finishes and rejects stale edits', async () => {
    expect(DEFAULT_FINISH).toBe('midnight');
    expect(bombFinish({}, 'g')).toBe('midnight');
    expect(bombFinish({ bomb_pot_finishes: { g: 'bad' } }, 'g')).toBe('midnight');
    reads(club);
    await expect(saveBombFinish('c', 'owner', 'neighbor', 'satin', 'forged')).rejects.toThrow();
    expect(query.update).not.toHaveBeenCalled();
  });
  it('lets the standalone owner choose any of five, saves per game without changing template rules, and reads it back for a player', async () => {
    // The table read embeds who owns the club, and nothing it says to its members.
    const embedded = { ...club, settings: undefined, updated_at: undefined };
    row({
      id: 't',
      club_id: 'c',
      club: embedded,
      union_id: null,
      cluster_id: 'g',
      bomb_pot_enabled: true,
    });
    const settings = { other: 1, bomb_pot_finishes: { neighbor: 'onyx', g: 'magma' } };
    settingsOf(club);
    reads(club);
    row({ id: 'c' });
    reads({ ...club, settings });
    render(
      <MemoryRouter initialEntries={['/clubs/c/tables/t']}>
        <Routes>
          <Route path="/clubs/:clubId/tables/:tableId" element={<Settings />} />
          <Route path="/clubs/c" element={<p>Home</p>} />
        </Routes>
      </MemoryRouter>
    );
    const choices = await screen.findByRole('group', { name: 'Bomb Pot Design' });
    expect(choices.querySelectorAll('button')).toHaveLength(5);
    expect(choices.querySelector('[aria-pressed="true"]')?.textContent).toContain('Midnight');
    fireEvent.click(screen.getByText('Magma'));
    fireEvent.click(screen.getByText('Save Design'));
    await waitFor(() => expect(db.success).toHaveBeenCalled());
    expect(db.rpc).not.toHaveBeenCalled();
    expect(query.eq).toHaveBeenCalledWith('updated_at', 'r1');
    expect(query.update).toHaveBeenCalledWith({ settings });
    reads({ ...club, settings });
    expect(await readBombFinish('c', 'g')).toBe('magma');
  });
  it('checks a lost response without duplicating the update', async () => {
    reads(club);
    row(null);
    reads({ ...club, settings: { bomb_pot_finishes: {} } });
    await saveBombFinish('c', 'owner', 'neighbor', 'onyx', 'midnight');
    expect(query.update).toHaveBeenCalledTimes(1);
    expect(query.update).toHaveBeenCalledWith({ settings: { other: 1, bomb_pot_finishes: {} } });
  });
});

it('exposes the complete Bomb Pot projection to the live embed audit', () => {
  const source = readFileSync('src/pages/club/TableBombSettingsPage.tsx', 'utf8');
  const projection = source
    .split(".from('tables')")[1]
    .match(/\.select\(\s*(['"`])([\s\S]*?)\1/)?.[2];
  expect(projection).toContain('club:clubs!fk_tables_club_id(');
  expect(projection?.trim()).toMatch(/bomb_pot_announce_seconds$/);
});
