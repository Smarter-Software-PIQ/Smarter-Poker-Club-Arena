import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const hoisted = vi.hoisted(() => ({
  confirm: vi.fn(),
  leave: vi.fn(),
  navigate: vi.fn(),
  toast: { success: vi.fn(), info: vi.fn(), error: vi.fn() },
  reportError: vi.fn(),
  getNote: vi.fn(),
  subscribeNotes: vi.fn(() => () => {}),
  fetchOverview: vi.fn(),
  fetchReports: vi.fn(),
  findPlayers: vi.fn(),
  setBeta: vi.fn(),
  setRevoked: vi.fn(),
}));

vi.mock('../../src/components/common/confirmDialog', () => ({
  confirmDialog: hoisted.confirm,
}));
vi.mock('../../src/lib/openExternal', () => ({ leaveForHub: hoisted.leave }));
vi.mock('../../src/components/common/Toast', () => ({
  useToast: () => hoisted.toast,
  useOptionalToast: () => hoisted.toast,
}));
vi.mock('../../src/utils/errorReporter', () => ({ reportError: hoisted.reportError }));
vi.mock('../../src/lib/supabase', () => ({
  supabase: {
    auth: {
      getSession: vi.fn(async () => ({
        data: { session: { access_token: 'operator-jwt' } },
        error: null,
      })),
    },
  },
}));
vi.mock('react-router-dom', async (orig) => ({
  ...(await orig<typeof import('react-router-dom')>()),
  useNavigate: () => hoisted.navigate,
}));
vi.mock('../../src/services/PlayerNotesService', async (orig) => {
  const actual = await orig<typeof import('../../src/services/PlayerNotesService')>();
  return {
    ...actual,
    playerNotesService: {
      ...actual.playerNotesService,
      getNote: hoisted.getNote,
      subscribe: hoisted.subscribeNotes,
    },
  };
});
vi.mock('../../src/services/playerHud/PlayerHudService', async (orig) => {
  const actual = await orig<typeof import('../../src/services/playerHud/PlayerHudService')>();
  return {
    ...actual,
    loadPlayerHudPlayer: vi.fn(async () => ({
      status: 'ok',
      packet: {
        v: 1,
        userId: 'villain-1',
        family: 'nlh',
        format: 'cash',
        access: 'vip',
        hands: 250,
        confidence: 3,
        groups: [{ id: 'preflop', label: 'Preflop', stats: [] }],
      },
    })),
  };
});
vi.mock('../../src/services/playerHud/hudRolloutService', async (orig) => {
  const actual = await orig<typeof import('../../src/services/playerHud/hudRolloutService')>();
  return {
    ...actual,
    fetchHudStaffOverview: hoisted.fetchOverview,
    fetchHudStaffReports: hoisted.fetchReports,
    findHudStaffPlayers: hoisted.findPlayers,
    setHudStaffBeta: hoisted.setBeta,
    setHudStaffRevoked: hoisted.setRevoked,
  };
});
vi.mock('../../src/components/replay/HandReplay', () => ({
  default: ({ onClose }: { onClose: () => void }) => (
    <button type="button" onClick={onClose}>
      Replay Control
    </button>
  ),
}));

import { HudMyNotes, type HudMyNotesReader } from '../../src/components/hud/HudMyNotes';
import { HudPlayerSheet } from '../../src/components/hud/HudPlayerSheet';
import { HudHandReplayLayer } from '../../src/components/hud/HudHandsVsYou';
import {
  PlayerHudContext,
  type PlayerHudContextValue,
} from '../../src/components/hud/playerHudContextValue';
import HudStaffDeskPage from '../../src/pages/admin/HudStaffDeskPage';
import JoinNoticeActions from '../../src/components/notifications/JoinNoticeActions';
import { readJoinNotice } from '../../src/components/notifications/joinNotice';
import type { LibraryNote } from '../../src/services/notes/playerNotesLibrary';

const makeNote = (id: string, targetName: string): LibraryNote => ({
  id,
  targetUserId: `target-${id}`,
  targetName,
  note: `Note for ${targetName}`,
  tags: [],
  color: '#6b7280',
  colorLabel: 'none',
  lastUpdated: '2026-12-10T00:00:00Z',
  lastSeen: null,
});

const CLUB = 'a41434bb-8d0c-400a-8f0d-e8b3d65afed4';
const PLAYER = '3c13fd58-f130-4ebe-9c70-880da3541835';

describe('Wave N HUD v3 & Join Notice async/focus hardening', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    hoisted.getNote.mockResolvedValue({
      note: 'Calls light',
      tags: ['Calls Too Much'],
      color: '#6b7280',
    });
    hoisted.fetchOverview.mockResolvedValue({
      ok: true,
      value: {
        beta: [{ userId: 'u-beta', username: 'BetaOne', addedAt: '2026-12-06T00:00:00Z' }],
        revoked: [],
      },
    });
    hoisted.fetchReports.mockResolvedValue({ ok: true, value: [] });
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('HudMyNotes discards stale loadMore results after search changes and shows inline error on loadMore failure', async () => {
    let resolveMore!: (v: { notes: LibraryNote[]; matched: number }) => void;
    const readPage = vi.fn(async (_viewer: string, req: { search: string; offset: number }) => {
      if (req.search === 'Gus') {
        return { notes: [makeNote('g1', 'Gus')], matched: 1 };
      }
      if (req.offset === 0) {
        return { notes: [makeNote('a1', 'Ann')], matched: 2 };
      }
      return new Promise<{ notes: LibraryNote[]; matched: number }>((resolve) => {
        resolveMore = resolve;
      });
    });
    const reader: HudMyNotesReader = {
      readNames: vi.fn(async () => new Map()),
      readPage: readPage as never,
    };

    render(<HudMyNotes viewerId="viewer-1" reader={reader} />);
    expect(await screen.findByText('Ann')).toBeInTheDocument();

    // Start loadMore (in-flight) and double-click to ensure loadingMoreRef blocks a duplicate request
    const showMore = screen.getByRole('button', { name: 'Show More' });
    fireEvent.click(showMore);
    fireEvent.click(showMore);
    await waitFor(() => expect(readPage).toHaveBeenCalledTimes(2));

    // Change search while loadMore is in-flight
    fireEvent.change(screen.getByLabelText('Search By Name Or Tag'), { target: { value: 'Gus' } });
    expect(await screen.findByText('Gus', {}, { timeout: 2000 })).toBeInTheDocument();

    // Stale loadMore resolves now — must NOT append Ann's page 2 into Gus search results
    await act(async () => {
      resolveMore({ notes: [makeNote('a2', 'StalePageTwo')], matched: 2 });
    });
    expect(screen.queryByText('StalePageTwo')).not.toBeInTheDocument();
    expect(screen.getByText('Gus')).toBeInTheDocument();

    // Verify loadMore failure shows an inline role="alert"
    const failingReader: HudMyNotesReader = {
      readNames: vi.fn(async () => new Map()),
      readPage: vi
        .fn()
        .mockResolvedValueOnce({ notes: [makeNote('x1', 'Xavier')], matched: 2 })
        .mockRejectedValueOnce(new Error('network blip')) as never,
    };
    cleanup();
    render(<HudMyNotes viewerId="viewer-1" reader={failingReader} />);
    expect(await screen.findByText('Xavier')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Show More' }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('More Notes Could Not Be Loaded. Try Again.');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Show More' })).toBeEnabled());
  });

  it('HudStaffDeskPage discards stale search responses and keeps busy until loadOverview settles even on throw', async () => {
    let resolveSlowSearch!: (v: unknown) => void;
    let resolveFastSearch!: (v: unknown) => void;
    hoisted.findPlayers
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveSlowSearch = resolve;
          })
      )
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveFastSearch = resolve;
          })
      );

    render(<HudStaffDeskPage />);
    await screen.findByRole('list', { name: 'Beta List' });

    const input = screen.getByLabelText('Player');
    const form = input.closest('form')!;
    fireEvent.change(input, { target: { value: 'al' } });
    fireEvent.submit(form);

    fireEvent.change(input, { target: { value: 'bo' } });
    fireEvent.submit(form);

    await act(async () => {
      resolveFastSearch({ ok: true, value: [{ userId: 'u-bob', username: 'Bobby' }] });
    });
    expect(await screen.findByText('Bobby')).toBeInTheDocument();

    // Slow first search returns late — must not overwrite Bobby
    await act(async () => {
      resolveSlowSearch({ ok: true, value: [{ userId: 'u-alice', username: 'AliceStale' }] });
    });
    expect(screen.queryByText('AliceStale')).not.toBeInTheDocument();
    expect(screen.getByText('Bobby')).toBeInTheDocument();

    // Now test busy remains locked through loadOverview() and releases on throw
    let resolveOverview!: (v: unknown) => void;
    hoisted.setBeta.mockResolvedValueOnce({ ok: true });
    hoisted.fetchOverview.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveOverview = resolve;
        })
    );

    const foundList = screen.getByRole('list', { name: 'Players Found' });
    const addBtn = within(foundList).getByRole('button', { name: 'Add To Beta' });
    fireEvent.click(addBtn);

    // After setBeta resolves, loadOverview is still pending -> button stays disabled
    await waitFor(() => expect(hoisted.fetchOverview).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(addBtn).toBeDisabled());

    await act(async () => {
      resolveOverview({
        ok: true,
        value: {
          beta: [
            { userId: 'u-beta', username: 'BetaOne', addedAt: '2026-12-06T00:00:00Z' },
            { userId: 'u-bob', username: 'Bobby', addedAt: '2026-12-11T00:00:00Z' },
          ],
          revoked: [],
        },
      });
    });

    await waitFor(() =>
      expect(within(foundList).getByRole('button', { name: 'Remove From Beta' })).toBeEnabled()
    );

    // If setBeta throws unexpectedly, busy still unlocks in finally
    hoisted.setBeta.mockRejectedValueOnce(new Error('transport exploded'));
    fireEvent.click(within(foundList).getByRole('button', { name: 'Remove From Beta' }));
    expect(await screen.findByText('Not Changed. Try Again.')).toBeInTheDocument();
    await waitFor(() =>
      expect(within(foundList).getByRole('button', { name: 'Remove From Beta' })).toBeEnabled()
    );
  });

  it('JoinNoticeActions skips fetch/onState/toast when unmounted during confirmDialog or fetch', async () => {
    const notice = readJoinNotice({
      clubId: CLUB,
      playerId: PLAYER,
      requested: true,
      clubName: 'KINGS CLUB',
      state: 'pending',
      canReview: true,
      welcomeLink: `/hub/messenger?recipientId=${PLAYER}`,
    })!;

    // Case 1: unmount while confirmDialog is pending
    let resolveConfirm!: (ok: boolean) => void;
    hoisted.confirm.mockImplementationOnce(
      () =>
        new Promise<boolean>((resolve) => {
          resolveConfirm = resolve;
        })
    );
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const onState = vi.fn();

    const view1 = render(
      <MemoryRouter>
        <JoinNoticeActions notice={notice} playerName="elzevach" onState={onState} />
      </MemoryRouter>
    );
    fireEvent.click(screen.getByRole('button', { name: 'Approve' }));
    view1.unmount();

    await act(async () => {
      resolveConfirm(true);
    });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(onState).not.toHaveBeenCalled();

    // Case 2: unmount while fetch is pending
    hoisted.confirm.mockResolvedValueOnce(true);
    let resolveFetch!: (res: unknown) => void;
    fetchMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveFetch = resolve;
        })
    );
    const view2 = render(
      <MemoryRouter>
        <JoinNoticeActions notice={notice} playerName="elzevach" onState={onState} />
      </MemoryRouter>
    );
    fireEvent.click(screen.getByRole('button', { name: 'Approve' }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    view2.unmount();

    await act(async () => {
      resolveFetch({
        ok: true,
        json: async () => ({ success: true, outcome: 'approved', state: 'active' }),
      });
    });
    expect(onState).not.toHaveBeenCalled();
    expect(hoisted.toast.success).not.toHaveBeenCalled();
  });

  it('HudPlayerSheet does not refetch player notes on every new hand when noteTagsFor is stable', async () => {
    const stableNoteTagsFor = () => [] as readonly string[];
    const makeCtx = (handNumber: number): PlayerHudContextValue => ({
      tableId: 'table-1',
      viewerId: 'viewer-1',
      handNumber,
      active: true,
      hud: {
        packet: {
          v: 1,
          tableId: 'table-1',
          family: 'nlh',
          format: 'cash',
          access: 'vip',
          seats: {},
        },
        access: 'vip',
        entitled: true,
        showPlates: true,
        stale: false,
        trialHandsLeft: null,
        seatFor: () => null,
        togglePlates: vi.fn(),
        setPlatesEnabled: vi.fn(),
      } as unknown as PlayerHudContextValue['hud'],
      registerSeat: () => () => {},
      sheet: { userId: 'villain-1', name: 'RiverFox' },
      openSheet: vi.fn(),
      closeSheet: vi.fn(),
      noteTagsFor: stableNoteTagsFor,
    });

    const { rerender } = render(
      <PlayerHudContext.Provider value={makeCtx(1)}>
        <HudPlayerSheet />
      </PlayerHudContext.Provider>
    );
    await waitFor(() => expect(hoisted.getNote).toHaveBeenCalledTimes(1));

    rerender(
      <PlayerHudContext.Provider value={makeCtx(2)}>
        <HudPlayerSheet />
      </PlayerHudContext.Provider>
    );
    rerender(
      <PlayerHudContext.Provider value={makeCtx(3)}>
        <HudPlayerSheet />
      </PlayerHudContext.Provider>
    );

    await act(async () => undefined);
    expect(hoisted.getNote).toHaveBeenCalledTimes(1);
  });

  it('HudHandReplayLayer traps Tab and Shift+Tab inside the replay dialog', async () => {
    render(<HudHandReplayLayer handId="hand-1" onBack={vi.fn()} />);

    const backBtn = await screen.findByRole('button', { name: 'Back To Hands' });
    const replayControl = await screen.findByRole('button', { name: 'Replay Control' });

    replayControl.focus();
    fireEvent.keyDown(document, { key: 'Tab' });
    expect(document.activeElement).toBe(backBtn);

    backBtn.focus();
    fireEvent.keyDown(document, { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(replayControl);
  });
});
