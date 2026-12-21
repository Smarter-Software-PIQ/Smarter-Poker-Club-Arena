import { StrictMode } from 'react';
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import PokerTutorial from '../../src/components/navigation/PokerTutorial';
import PendingInviteForward from '../../src/components/home/PendingInviteForward';
import {
  resetPromptLaneForTests,
  useHoldPromptLane,
  usePromptTurn,
} from '../../src/lib/promptLane';

const state = vi.hoisted(() => ({
  account: 'player',
  workspace: { isMember: true, isStale: false, membershipStatus: 'active' },
  session: vi.fn(),
  invite: vi.fn(),
  events: new Map<string, () => void>(),
}));
vi.mock('../../src/stores/useUserStore', () => {
  const getState = () => ({ user: { id: state.account } });
  return {
    useUserStore: Object.assign(
      (select: (value: ReturnType<typeof getState>) => unknown) => select(getState()),
      { getState }
    ),
  };
});
vi.mock('../../src/lib/supabase', () => ({ supabase: { auth: { getSession: state.session } } }));
vi.mock('../../src/contexts/ClubWorkspaceContext', () => ({
  useClubWorkspace: () => state.workspace,
}));
vi.mock('../../src/services/ClubInviteService', () => ({ getPendingClubInvite: state.invite }));
vi.mock('../../src/utils/errorReporter', () => ({ reportError: vi.fn() }));
vi.mock('../../src/hooks/useMasterBusSubscription', () => ({
  useMasterBusSubscription: (name: string, stop: () => void) => state.events.set(name, stop),
}));

type Options = Parameters<NonNullable<Window['SmarterFirstTable']>['open']>[0];
const opened = vi.fn();
const open = vi.fn(async (options: Options) => {
  if (options.claim && !(await options.claim())) return false;
  if (options.signal.aborted) return false;
  opened(options.club);
  return true;
});
const submit = vi.fn();
const answer = (admitted: unknown, status = 200) => ({ status, json: async () => ({ admitted }) });
const marker = () => `sp:tour:v1:poker:${state.account}`;
let player = 0;

// happy-dom disables external scripts. Capture the real element, then
// deliver load or error explicitly without contacting the live Hub.
function captureHostScript() {
  const append = vi.spyOn(document.head, 'appendChild').mockImplementation((node) => node);
  return () =>
    append.mock.calls.find(
      ([node]) =>
        node instanceof HTMLScriptElement && node.getAttribute('src') === '/first-table/host.js'
    )?.[0] as HTMLScriptElement | undefined;
}

function Gate({ held, push }: { held: boolean; push: boolean }) {
  useHoldPromptLane('terms', held);
  const turn = usePromptTurn('push', push);
  return turn.onScreen ? <span>Next Prompt</span> : null;
}

function Scene({
  path = '/clubs/kings/lobby',
  held = false,
  push = false,
  replay = undefined,
}: {
  path?: string;
  held?: boolean;
  push?: boolean;
  replay?: (failed: boolean) => void;
}) {
  return (
    <StrictMode>
      <MemoryRouter initialEntries={[path]}>
        <Gate held={held} push={push} />
        <PokerTutorial club={path.startsWith('/clubs/')} onReplayEnd={replay} />
      </MemoryRouter>
    </StrictMode>
  );
}

beforeEach(() => {
  state.account = `player-${++player}`;
  state.workspace = { isMember: true, isStale: false, membershipStatus: 'active' };
  state.session.mockResolvedValue({
    data: { session: { access_token: 'fixture', user: { id: state.account } } },
  });
  state.invite.mockResolvedValue(null);
  window.SmarterFirstTable = { open };
  vi.stubGlobal('fetch', submit.mockResolvedValue(answer(true)));
});

afterEach(() => {
  cleanup();
  resetPromptLaneForTests();
  localStorage.clear();
  sessionStorage.clear();
  delete document.body.dataset.caLiveTables;
  delete window.SmarterFirstTable;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe('Poker Arena tutorial admission and replay', () => {
  it('waits for terms and a loaded host before admission, retains its turn through lobby rerenders and yields on close', async () => {
    delete window.SmarterFirstTable;
    const script = captureHostScript();
    const view = render(<Scene held />);
    expect(script()).toBeUndefined();
    view.rerender(<Scene />);
    await waitFor(() => expect(script()).toBeDefined());
    expect(submit).not.toHaveBeenCalled();
    window.SmarterFirstTable = { open };
    fireEvent.load(script()!);
    await waitFor(() => expect(opened).toHaveBeenCalledWith(true));
    expect(submit).toHaveBeenCalledTimes(1);
    expect(submit).toHaveBeenCalledWith(
      '/api/hub/claim-tutorial',
      expect.objectContaining({
        method: 'POST',
        headers: { Authorization: 'Bearer fixture', 'Content-Type': 'application/json' },
        redirect: 'error',
        body: '{"world":"poker"}',
      })
    );
    expect(localStorage.getItem(marker())).toBe('1');
    const options = open.mock.calls[0][0];
    view.rerender(<Scene push />);
    expect(view.queryByText('Next Prompt')).toBeNull();
    expect(options.signal.aborted).toBe(false);
    act(() => options.onClose());
    expect(view.getByText('Next Prompt')).toBeTruthy();
    view.unmount();
    render(<Scene />);
    expect(open).toHaveBeenCalledTimes(1);
  });

  it('shares an in-flight request across remounts and never launches the old host', async () => {
    let resolve!: (value: unknown) => void;
    submit.mockReturnValueOnce(
      new Promise((done) => {
        resolve = done;
      })
    );
    const first = render(<Scene />);
    await waitFor(() => expect(submit).toHaveBeenCalledOnce());
    first.unmount();
    render(<Scene />);
    await waitFor(() => expect(open).toHaveBeenCalledTimes(2));
    await act(async () => resolve(answer(true)));
    expect(submit).toHaveBeenCalledOnce();
    expect(opened).toHaveBeenCalledOnce();
    expect(open.mock.calls[0][0].signal.aborted).toBe(true);
  });

  it('grants one visible opening across simultaneous mounts even without persistent storage', async () => {
    const deniedWrite = vi.fn(() => {
      throw new Error('Storage disabled');
    });
    vi.stubGlobal('localStorage', { setItem: deniedWrite, getItem: () => null, clear: vi.fn() });
    render(
      <>
        <Scene />
        <Scene />
      </>
    );
    await waitFor(() => expect(opened).toHaveBeenCalledOnce());
    expect(submit).toHaveBeenCalledOnce();
    expect(deniedWrite).toHaveBeenCalledOnce();
    expect(localStorage.getItem(marker())).toBeNull();
  });

  it('fails closed on network interruption without spending a local claim', async () => {
    submit.mockRejectedValueOnce(new Error('Offline'));
    render(<Scene />);
    await waitFor(() => expect(open.mock.calls[0][0].signal.aborted).toBe(true));
    expect(opened).not.toHaveBeenCalled();
    expect(localStorage.getItem(marker())).toBeNull();
  });

  it.each([
    [false, 200, '1'],
    ['true', 200, null],
    [true, 401, null],
    [true, 201, null],
    [null, 200, null],
  ])(
    'fails closed on admitted=%s HTTP %s, retaining only a valid decision',
    async (value, status, expected) => {
      submit.mockResolvedValueOnce(answer(value, Number(status)));
      render(<Scene />);
      await waitFor(() => expect(open.mock.calls[0][0].signal.aborted).toBe(true));
      expect(localStorage.getItem(marker())).toBe(expected);
      expect(opened).not.toHaveBeenCalled();
    }
  );

  it('never sends credentials when the signed-in account changed', async () => {
    state.session.mockResolvedValueOnce({
      data: { session: { access_token: 'fixture', user: { id: 'other' } } },
    });
    render(<Scene />);
    await waitFor(() => expect(open.mock.calls[0][0].signal.aborted).toBe(true));
    expect(submit).not.toHaveBeenCalled();
    expect(opened).not.toHaveBeenCalled();
  });

  it('cancels pending playback on navigation and yields active playback to a seat offer', async () => {
    let resolve!: (value: unknown) => void;
    submit.mockReturnValueOnce(
      new Promise((done) => {
        resolve = done;
      })
    );
    const view = render(<Scene />);
    await waitFor(() => expect(submit).toHaveBeenCalledOnce());
    fireEvent.pointerDown(document.body);
    await act(async () => resolve(answer(true)));
    expect(opened).not.toHaveBeenCalled();
    view.unmount();
    const replay = vi.fn();
    render(<Scene replay={replay} />);
    await waitFor(() => expect(opened).toHaveBeenCalledOnce());
    expect(open.mock.lastCall?.[0].claim).toBeUndefined();
    expect(submit).toHaveBeenCalledOnce();
    act(() => state.events.get('WAITLIST_SEAT_OFFERED')!());
    expect(open.mock.lastCall?.[0].signal.aborted).toBe(true);
    expect(replay).toHaveBeenCalledWith(false);
  });

  it('manual playback works after an earlier decision and reports a missing host without consuming admission', async () => {
    localStorage.setItem(marker(), '1');
    delete window.SmarterFirstTable;
    const replay = vi.fn();
    const script = captureHostScript();
    render(<Scene path="/settings" replay={replay} />);
    fireEvent.error(script()!);
    await waitFor(() => expect(replay).toHaveBeenCalledWith(true));
    expect(state.session).not.toHaveBeenCalled();
    expect(submit).not.toHaveBeenCalled();
  });

  it('does not interrupt game links, embedded tables, pinned tables or inactive memberships', async () => {
    for (const path of [
      '/table/active',
      '/clubs/kings?game=abc',
      '/clubs/kings/promotions',
      '/?create=club',
    ]) {
      render(<Scene path={path} />).unmount();
    }
    document.body.dataset.caLiveTables = '2';
    render(<Scene />).unmount();
    delete document.body.dataset.caLiveTables;
    state.workspace.isStale = true;
    render(<Scene />).unmount();
    state.workspace.isStale = false;
    state.workspace.membershipStatus = 'pending';
    render(<Scene />);
    await act(async () => {});
    expect(open).not.toHaveBeenCalled();
    expect(submit).not.toHaveBeenCalled();
  });

  it('defers the arena landing to invitation routing, and uses the full opening only when clear', async () => {
    state.invite.mockResolvedValueOnce({ clubId: 'kings', inAppPath: '/invite/kings' });
    const view = render(
      <MemoryRouter>
        <Routes>
          <Route path="/" element={<PendingInviteForward />} />
          <Route path="/invite/kings" element={<span>Join Club</span>} />
        </Routes>
      </MemoryRouter>
    );
    await view.findByText('Join Club');
    expect(open).not.toHaveBeenCalled();
    view.unmount();
    sessionStorage.clear();
    render(
      <MemoryRouter>
        <PendingInviteForward />
      </MemoryRouter>
    );
    await waitFor(() => expect(opened).toHaveBeenCalledWith(false));
  });
});
