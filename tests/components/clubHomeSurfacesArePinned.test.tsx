/**
 * CLUB HOME PAGE BOUNDARY, OPENING, AND ERROR SURFACES ARE PINNED (L1)
 *
 * The loaded Club Lobby machine (ClubIdentityCard, BBJ, ClubLobbyCommandTop,
 * LobbyTable, ArenaGameCard) stays untouched. What moves onto #SmarterDesign
 * in Batch L1 are the six painted SpadeConsole sections inside ClubHomePage's
 * 1-hop delegates (ArenaAccessBoundary x4, ClubWelcomePackage x1,
 * ClubLaunchProgress x1) and ClubHomePage's own standalone error states.
 *
 * This suite pins every printed figure, word, named region and control state
 * across those surfaces on unchanged origin/main before any frame moves.
 */
import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { surfacePin } from '../helpers/surfacePin';
import type { ClubWelcomePackageState } from '../../src/services/ClubWelcomePackageService';

const mocks = vi.hoisted(() => ({
  access: vi.fn(),
  auth: vi.fn(),
  welcomeGet: vi.fn(),
  welcomeResetImpact: vi.fn(),
  welcomeRemove: vi.fn(),
}));

vi.mock('../../src/stores/useUserStore', () => ({
  useUserStore: { getState: () => ({ user: { id: 'owner-001' } }) },
}));
vi.mock('../../src/services/ArenaContextService', () => ({
  getArenaContext: mocks.access,
}));
vi.mock('../../src/lib/supabase', () => ({
  supabase: {
    auth: { onAuthStateChange: mocks.auth },
    from: () => ({
      select: () => ({
        eq: () => ({
          maybeSingle: () => Promise.resolve({ data: null, error: null }),
        }),
      }),
    }),
    rpc: () => Promise.resolve({ data: null, error: null }),
  },
}));
vi.mock('../../src/components/arena/DiamondCustodyBalance', () => ({
  default: () => <div data-testid="diamond-custody-stub">Diamond Custody Balance</div>,
}));
vi.mock('../../src/components/arena/DiamondArenaWallet', () => ({
  default: () => <div data-testid="diamond-wallet-stub">Diamond Arena Wallet</div>,
}));
vi.mock('../../src/services/ClubWelcomePackageService', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('../../src/services/ClubWelcomePackageService')>();
  return {
    ...actual,
    clubWelcomePackageService: {
      get: mocks.welcomeGet,
      getResetImpact: mocks.welcomeResetImpact,
      remove: mocks.welcomeRemove,
    },
  };
});
vi.mock('../../src/components/games/DiamondSpinsOwnerTerms', () => ({
  default: () => <div>Diamond Agreement Control</div>,
}));

import ArenaAccessBoundary from '../../src/components/arena/ArenaAccessBoundary';
import ClubWelcomePackage from '../../src/components/club/ClubWelcomePackage';
import ClubLaunchProgress, {
  type ClubLaunchTask,
} from '../../src/components/club/ClubLaunchProgress';

const CLUB_ID = '11111111-1111-4111-8111-111111111111';

const welcomeFixture: ClubWelcomePackageState = {
  clubId: CLUB_ID,
  eligible: true,
  status: 'provisioned',
  ownerAcceptanceRequired: true,
  displayTimeZone: 'UTC',
  displayTimeLabel: '7:00 PM UTC',
  items: [
    {
      slotKey: 'classic_nlh_050_100',
      entityKind: 'cash_game',
      entityId: '22222222-2222-4222-8222-222222222222',
      initialTableId: '33333333-3333-4333-8333-333333333333',
      retiredAt: null,
    },
    {
      slotKey: 'daily_25_freezeout_1900',
      entityKind: 'tournament_schedule',
      entityId: '44444444-4444-4444-8444-444444444444',
      initialTableId: null,
      retiredAt: null,
    },
  ],
  economics: {
    bbjEnabled: true,
    bbjSeed: 0,
    spinsEnabled: true,
    spinMaxStake: 0,
    spinSeed: 0,
    leaderboardMode: 'display_only',
    leaderboardSeed: 0,
    promoEnabled: false,
    diamondSpinsStatus: 'owner_acceptance_required',
  },
};

const launchTasks: ClubLaunchTask[] = [
  {
    id: 'identity',
    label: 'Set Club Picture',
    detail: 'Upload A Club Logo',
    complete: true,
    optional: false,
    actionLabel: 'Edit Settings',
    onAction: vi.fn(),
  },
  {
    id: 'tagline',
    label: 'Add Club Tagline',
    detail: 'One Line Under Your Club Name',
    complete: false,
    optional: true,
    actionLabel: 'Add Tagline',
    onAction: vi.fn(),
  },
];

describe('ClubHomePage boundary, welcome, and launch surfaces are pinned (L1)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    mocks.auth.mockReturnValue({ data: { subscription: { unsubscribe: vi.fn() } } });
  });

  afterEach(() => {
    cleanup();
  });

  it('ArenaAccessBoundary: Access Not Verified state', async () => {
    mocks.access.mockRejectedValue(new Error('Unexpected database failure'));
    const { container } = render(
      <MemoryRouter initialEntries={['/clubs/kings-club']}>
        <Routes>
          <Route
            path="/clubs/:clubId"
            element={
              <ArenaAccessBoundary clubKey="kings-club">
                <div>Lobby</div>
              </ArenaAccessBoundary>
            }
          />
        </Routes>
      </MemoryRouter>
    );
    await screen.findByText('Access Not Verified');
    expect(surfacePin(container)).toMatchSnapshot();
  });

  it('ArenaAccessBoundary: Arena Not Found state', async () => {
    mocks.access.mockResolvedValue(null);
    const { container } = render(
      <MemoryRouter initialEntries={['/clubs/missing-club']}>
        <ArenaAccessBoundary clubKey="missing-club">
          <div>Lobby</div>
        </ArenaAccessBoundary>
      </MemoryRouter>
    );
    await screen.findByText('Arena Not Found');
    expect(surfacePin(container)).toMatchSnapshot();
  });

  it('ArenaAccessBoundary: Diamond Arena operator shell state', async () => {
    mocks.access.mockResolvedValue({
      arena: { id: 'diamond', kind: 'diamond_arena', asset: 'diamonds' },
      member: true,
      automaticMembership: true,
      cashGamesEnabled: false,
      role: 'player',
      capabilities: { join: false, hierarchy: false, chipWallet: false, diamondTransfers: true },
    });
    const { container } = render(
      <MemoryRouter initialEntries={['/clubs/diamond/finance']}>
        <ArenaAccessBoundary clubKey="diamond">
          <div>Lobby</div>
        </ArenaAccessBoundary>
      </MemoryRouter>
    );
    await screen.findByText('You Are Already A Member.');
    expect(surfacePin(container)).toMatchSnapshot();
  });

  it('ArenaAccessBoundary: Join This Club To Enter state', async () => {
    mocks.access.mockResolvedValue({
      arena: { id: 'chip', kind: 'chip_club', asset: 'chips' },
      member: false,
      automaticMembership: false,
      role: 'player',
      capabilities: { join: true, hierarchy: true, chipWallet: true, diamondTransfers: false },
    });
    const { container } = render(
      <MemoryRouter initialEntries={['/clubs/kings-club']}>
        <ArenaAccessBoundary clubKey="kings-club">
          <div>Lobby</div>
        </ArenaAccessBoundary>
      </MemoryRouter>
    );
    await screen.findByRole('button', { name: 'Join This Club' });
    expect(surfacePin(container)).toMatchSnapshot();
  });

  it('ClubWelcomePackage: provisioned package receipt state', async () => {
    mocks.welcomeGet.mockResolvedValue(welcomeFixture);
    const { container } = render(<ClubWelcomePackage clubId={CLUB_ID} clubName="Kings Club" />);
    await screen.findByText('Opening Welcome Package');
    expect(surfacePin(container)).toMatchSnapshot();
  });

  it('ClubWelcomePackage: read-failed state', async () => {
    mocks.welcomeGet.mockRejectedValue(new Error('network error'));
    const { container } = render(<ClubWelcomePackage clubId={CLUB_ID} clubName="Kings Club" />);
    await screen.findByText('Welcome Package Status Is Unavailable. Removal Is Locked');
    expect(surfacePin(container)).toMatchSnapshot();
  });

  it('ClubLaunchProgress: active checklist state with 100K bank and progressbar', () => {
    const { container } = render(
      <ClubLaunchProgress
        clubId={CLUB_ID}
        viewerId="owner-001"
        clubName="Kings Club"
        openingBank={100_000}
        tasks={launchTasks}
      />
    );
    expect(screen.getByText('New Club Opening Checklist')).toBeInTheDocument();
    expect(surfacePin(container)).toMatchSnapshot();
  });
});
