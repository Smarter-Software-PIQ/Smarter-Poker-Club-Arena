/**
 * Alert 371597 (Post-Deploy E2E, 2026-12-24). A player who opens a club link by
 * its id accepts the terms, and SlugEnforcer then rewrites the address to the
 * club's name. TOSGuard re-reads the terms on every address change, and that
 * read was answered by the two-second ownProfile cache with the row from BEFORE
 * the acceptance: the Terms screen came back over the page just opened.
 *
 * ProfileService and the ownProfile cache are the real ones here on purpose;
 * a mocked status read cannot go stale.
 */
import { useEffect } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { Link, MemoryRouter, useLocation, useNavigate } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { TERMS_REVISION } from '../../src/components/legal/legalDates';

const PLAYER = '35d69599-7a3d-4122-b27b-7147f3fb1719';
const server = vi.hoisted(() => ({
  row: {} as Record<string, unknown>,
  hold: null as Promise<void> | null,
}));

// tests/setup.ts mocks the bus, and without a live bus ownProfile does not cache.
vi.unmock('../../src/core/MasterBus');
vi.mock('../../src/hooks/useAuthUser', () => ({
  useAuthUser: () => ({ user: { id: PLAYER }, isHydrating: false }),
}));
vi.mock('../../src/lib/promptLane', () => ({ useHoldPromptLane: vi.fn() }));
vi.mock('../../src/utils/errorReporter', () => ({ reportError: vi.fn() }));
vi.mock('../../src/lib/supabase', () => {
  const door = () => {
    const query = {
      eq: () => query,
      select: () => query,
      abortSignal: () => query,
      maybeSingle: async () => {
        // The answer is what the row held when the read was sent.
        const data = { ...server.row };
        if (server.hold) await server.hold;
        return { data, error: null };
      },
    };
    return query;
  };
  return {
    supabase: {
      rpc: door,
      from: door,
      auth: {
        getSession: async () => ({ data: { session: { access_token: 'synthetic-unit-token' } } }),
      },
    },
  };
});
vi.mock('../../src/components/legal/TOSAcceptanceModal', () => ({
  default: ({ onAccept }: { onAccept: () => Promise<void> }) => (
    <button onClick={() => void onAccept()}>Accept Current Terms</button>
  ),
}));

import TOSGuard from '../../src/components/legal/TOSGuard';
import {
  invalidateOwnProfileCache,
  ownProfile,
  registerOwnProfileStoreUserIdReader,
} from '../../src/lib/ownProfile';

/** What SlugEnforcer does: the page mounts, asks the server for the club's
 * name, then changes the address. Leaving the page first cancels it. */
function ClubPage() {
  const navigate = useNavigate();
  const { pathname } = useLocation();
  useEffect(() => {
    if (pathname !== '/clubs/by-id') return;
    const answer = setTimeout(() => navigate('/clubs/kings', { replace: true }), 100);
    return () => clearTimeout(answer);
  }, [navigate, pathname]);
  return <p>Club At {pathname}</p>;
}

const mount = () =>
  render(
    <MemoryRouter initialEntries={['/clubs/by-id']}>
      <TOSGuard>
        <ClubPage />
      </TOSGuard>
    </MemoryRouter>
  );

const settle = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 50)));

const readTerms = async () =>
  (
    await ownProfile(PLAYER)
      .select('club_arena_tos_accepted_at, club_arena_tos_revision')
      .maybeSingle()
  ).data as Record<string, unknown> | null;

beforeEach(async () => {
  registerOwnProfileStoreUserIdReader(() => PLAYER);
  invalidateOwnProfileCache();
  server.hold = null;
  server.row = { id: PLAYER, club_arena_tos_accepted_at: null, club_arena_tos_revision: null };
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => {
      const acceptedAt = '2026-12-24T18:08:52.419Z';
      server.row = {
        id: PLAYER,
        club_arena_tos_accepted_at: acceptedAt,
        club_arena_tos_revision: TERMS_REVISION,
      };
      return {
        ok: true,
        json: async () => ({ success: true, acceptedAt, termsRevision: TERMS_REVISION }),
      };
    })
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it('does not ask again when the page changes its address right after acceptance', async () => {
  // Another boot reader has just filled the shared cache with the old row.
  await readTerms();
  mount();
  fireEvent.click(await screen.findByText('Accept Current Terms'));
  await screen.findByText('Club At /clubs/kings');
  await settle();
  expect(screen.queryByText('Accept Current Terms')).toBeNull();
  expect(screen.getByText('Club At /clubs/kings')).toBeTruthy();
});

it('leaves no pre-acceptance row for the next reader of the profile', async () => {
  await readTerms();
  mount();
  fireEvent.click(await screen.findByText('Accept Current Terms'));
  await screen.findByText('Club At /clubs/kings');
  expect((await readTerms())?.club_arena_tos_revision).toBe(TERMS_REVISION);
});

it('ignores a status read that was sent before the acceptance and answers after it', async () => {
  let release = () => {};
  render(
    <MemoryRouter initialEntries={['/wallet']}>
      <Link to="/stats">Go To Stats</Link>
      <TOSGuard>
        <ClubPage />
      </TOSGuard>
    </MemoryRouter>
  );
  await screen.findByText('Accept Current Terms');
  invalidateOwnProfileCache();
  server.hold = new Promise<void>((resolve) => (release = resolve));
  fireEvent.click(screen.getByText('Go To Stats'));
  await settle(); // the gate's own read is now on its way with the old row
  fireEvent.click(screen.getByText('Accept Current Terms'));
  await screen.findByText('Club At /stats');
  release();
  await settle();
  expect(screen.queryByText('Accept Current Terms')).toBeNull();
});

it.each([
  ['the same Terms with older promo rules', '2027-01-01-f0c8d82ff7328c13', false],
  ['older Terms', '2026-11-16-87a8e57589a09136', true],
])('a player who accepted %s (%s): asked again is %s', async (_what, revision, asked) => {
  server.row = {
    id: PLAYER,
    club_arena_tos_accepted_at: '2026-12-28T18:00:00Z',
    club_arena_tos_revision: revision,
  };
  mount();
  // 'checking' already shows the page, so wait for the gate to decide.
  await vi.waitFor(() =>
    expect(document.querySelector('[data-tos-gate-status]')).toHaveProperty(
      'dataset.tosGateStatus',
      asked ? 'not_accepted' : 'accepted'
    )
  );
  await settle();
  expect(Boolean(screen.queryByText('Accept Current Terms'))).toBe(asked);
});
