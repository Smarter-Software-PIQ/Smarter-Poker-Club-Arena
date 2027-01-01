/**
 * LAW: EDIT LOBBY DESIGN IS IN THE MENU, NOT ON THE LOBBY (Dan, 2027-01-01):
 * "move the "edit lobby design" to the hamburger menu."
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const auth = vi.hoisted(() => ({ user: { id: 'viewer-1' } as { id: string } | null }));
vi.mock('../../src/hooks/useAuthUser', () => ({
  useAuthUser: () => ({ user: auth.user, loading: false }),
}));
vi.mock('../../src/lib/supabase', () => {
  const builder: Record<string, unknown> = {};
  const settle = Promise.resolve({ data: null, error: null });
  for (const method of ['select', 'eq', 'in', 'is', 'order', 'limit', 'neq', 'not', 'or']) {
    builder[method] = () => builder;
  }
  builder.maybeSingle = () => settle;
  builder.single = () => settle;
  builder.then = (resolve: (value: unknown) => unknown) =>
    Promise.resolve({ data: [], error: null }).then(resolve);
  return {
    supabase: {
      from: () => builder,
      rpc: () => settle,
      auth: {
        getSession: () => Promise.resolve({ data: { session: null }, error: null }),
        getUser: () => Promise.resolve({ data: { user: null }, error: null }),
        onAuthStateChange: () => ({ data: { subscription: { unsubscribe: () => {} } } }),
      },
      channel: () => ({ on: () => ({ subscribe: () => ({}) }), subscribe: () => ({}) }),
      removeChannel: () => {},
    },
    isDemoMode: false,
  };
});
vi.mock('../../src/utils/errorReporter', () => ({ reportError: vi.fn() }));
vi.mock('../../src/lib/analytics', () => ({ capture: vi.fn() }));
vi.mock('../../src/lib/pushMenuState', () => ({ pushMenuState: () => Promise.resolve(null) }));
vi.mock('../../src/services/ClubWelcomeMessageService', () => ({
  readClubWelcomeSettings: () => Promise.resolve([]),
  clubWelcomeSetupMissing: () => false,
  welcomeNudgeAlreadyShown: () => true,
  markWelcomeNudgeShown: () => {},
}));
vi.mock('../../src/services/LeaderboardService', () => ({
  LeaderboardService: { getManageableRewardContexts: () => Promise.resolve([]) },
}));
vi.mock('../../src/services/GameAccessService', () => ({
  fetchGameCreationAccess: () => Promise.resolve({ canCreate: false, unionId: null }),
}));
vi.mock('../../src/utils/clubQuickLink', () => ({
  fetchQuickLinkClubs: () => Promise.resolve([]),
}));
vi.mock('../../src/hooks/useCanCreateUnion', () => ({
  useCanCreateUnion: () => ({ canCreateUnion: false }),
  useCanOperateUnionNetwork: () => ({ canOperateUnionNetwork: false }),
}));
vi.mock('../../src/hooks/useUserTableSettings', () => ({
  useUserTableSettings: () => ({
    settings: { show_stack_in_bb: false, auto_time_bank: false },
    loading: false,
    toggleSetting: vi.fn(),
  }),
}));
vi.mock('../../src/components/table/TableSettingsPanel', () => ({
  TableSettingsPanel: () => null,
}));
vi.mock('../../src/components/table/ThemeSettingsModal', () => ({
  ThemeSettingsModal: () => null,
}));
vi.mock('../../src/components/device/DeviceCheck', () => ({ DeviceCheck: () => null }));
vi.mock('../../src/components/customization/AvatarGallery', () => ({
  AvatarGallery: () => null,
}));
vi.mock('../../src/components/avatars/AvatarCosmetics', () => ({ default: () => null }));
vi.mock('../../src/components/haptics/TapHaptic', () => ({ TapHaptic: () => null }));

const workspace = vi.hoisted(() => ({ value: {} as Record<string, unknown> }));
vi.mock('../../src/contexts/ClubWorkspaceContext', async (original) => ({
  ...(await original<object>()),
  useClubWorkspace: () => workspace.value,
}));
vi.mock('../../src/hooks/usePromoPlayThrough', () => ({
  usePromoPlayThrough: () => ({ loading: false, error: null, summary: null }),
}));

import HamburgerMenu from '../../src/components/navigation/HamburgerMenu';
import { ToastProvider } from '../../src/components/common/Toast';

const read = (path: string) => readFileSync(join(__dirname, '../..', path), 'utf8');
const CLUB = 'a0000000-0000-4000-8000-000000000001';
const Where = () => {
  const { pathname, hash } = useLocation();
  return <output data-testid="where">{pathname + hash}</output>;
};
function openMenu(clubRole: string | null, routeClubId: string | null = CLUB) {
  workspace.value = {
    routeClubId,
    clubUUID: routeClubId && CLUB,
    clubRole,
    isMember: true,
    isOffline: false,
    isPlatformStaff: false,
    status: 'ready',
  };
  const onClose = vi.fn();
  render(
    <MemoryRouter initialEntries={[`/clubs/${CLUB}`]}>
      <ToastProvider>
        <HamburgerMenu isOpen onClose={onClose} />
        <Where />
      </ToastProvider>
    </MemoryRouter>
  );
  return onClose;
}
const door = () => screen.queryByRole('button', { name: 'Edit Lobby Design' });

beforeEach(() => {
  auth.user = { id: 'viewer-1' };
});
afterEach(cleanup);

describe('Edit Lobby Design', () => {
  it("opens the design of the owner's club and closes the menu", () => {
    const onClose = openMenu('owner');
    fireEvent.click(door()!);
    expect(screen.getByTestId('where').textContent).toBe(`/clubs/${CLUB}/settings#settings-lobby`);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it.each(['co_owner', 'admin', 'member', null])('is not offered to %s', (role) => {
    openMenu(role);
    expect(door()).toBeNull();
  });

  it('is not offered outside a club, or in the Diamond Arena', () => {
    openMenu(null, null);
    expect(door()).toBeNull();
    cleanup();
    openMenu('owner', 'diamond-arena');
    expect(door()).toBeNull();
  });

  it('stands nowhere on the lobby itself', () => {
    expect(read('src/pages/ClubHomePage.tsx')).not.toMatch(/Edit Lobby Design|settings-lobby/);
  });
});
