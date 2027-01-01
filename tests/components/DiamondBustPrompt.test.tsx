import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import DiamondBustPrompt from '../../src/components/games/DiamondBustPrompt';
import type { FirstDepositOffer } from '../../src/hooks/useFirstDepositOffer';
import type { PromoCampaign } from '../../src/lib/promoCampaigns';

const state = vi.hoisted(() => ({
  user: { id: 'player-a' },
  entry: null as null | {
    bust_prompt: boolean;
    out_of_chips?: boolean;
    member_chips: number | null;
    diamonds: number;
  },
  deposit: { settled: true, offer: null as FirstDepositOffer | null },
  wanted: vi.fn(),
  navigate: vi.fn(),
  request: vi.fn(),
  retainExit: false,
  feed: vi.fn(),
}));
vi.mock('../../src/lib/earnDiamondsFeed', async (original) => ({
  ...(await original<typeof import('../../src/lib/earnDiamondsFeed')>()),
  readPlayerTasks: state.feed,
  easyTaskNow: (feed: { starters?: object[] }) => feed.starters?.[0] ?? null,
}));
vi.mock('../../src/lib/supabase', () => ({ supabase: { rpc: state.request } }));
vi.mock('../../src/hooks/useAuthUser', () => ({ useAuthUser: () => ({ user: state.user }) }));
vi.mock('../../src/hooks/useDiamondGamesEntry', () => ({
  useDiamondGamesEntry: () => ({ entry: state.entry }),
}));
vi.mock('../../src/hooks/useFirstDepositOffer', () => ({
  useFirstDepositOffer: (_club: string, _user: string, wanted: boolean) => {
    state.wanted(wanted);
    return wanted ? state.deposit : { settled: false, offer: null };
  },
}));
vi.mock('../../src/lib/clubPromoReady', () => ({ recordDepositRequest: state.request }));
vi.mock('react-router-dom', () => ({ useNavigate: () => state.navigate }));
vi.mock('framer-motion', async () => {
  const actual = await vi.importActual<typeof import('framer-motion')>('framer-motion');
  const { useRef } = await vi.importActual<typeof import('react')>('react');
  return {
    ...actual,
    // Model an exit that never completes: dismissal must remove the owning
    // Modal subtree even while its presence boundary retains animated children.
    AnimatePresence: ({ children }: { children: import('react').ReactNode }) => {
      const retained = useRef(children);
      if (children) retained.current = children;
      return state.retainExit ? retained.current : children;
    },
  };
});
// The popup loads the task code on demand. Two first loads at once can hand one
// test the real module while the stand-in is still being made.
beforeAll(async () => {
  await import('../../src/lib/earnDiamondsFeed');
});
beforeEach(() => {
  sessionStorage.clear();
  state.user = { id: 'player-a' };
  state.entry = null;
  state.deposit = { settled: true, offer: null };
  state.wanted.mockClear();
  state.navigate.mockClear();
  state.request.mockReset().mockResolvedValue({ data: { can_request: true, host_name: 'Taylor' } });
  state.retainExit = false;
  state.feed.mockReset();
  state.feed.mockResolvedValue({ starters: [] });
});

describe('Diamond Spins bust invitation', () => {
  const funded = { bust_prompt: false, member_chips: 100, diamonds: 25 };
  const empty = { bust_prompt: true, member_chips: 0, diamonds: 25 };
  function bust() {
    state.entry = funded;
    const view = render(<DiamondBustPrompt clubId="club-a" />);
    state.entry = empty;
    view.rerender(<DiamondBustPrompt clubId="club-a" />);
    return view;
  }

  it('never opens just because a club page opens, even for an eligible empty wallet', () => {
    state.entry = empty;
    const view = render(<DiamondBustPrompt clubId="club-a" />);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    view.rerender(<DiamondBustPrompt clubId="club-a" />);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('opens after a confirmed funded-to-empty transition and dismisses despite a stalled exit', () => {
    state.retainExit = true;
    const view = bust();
    expect(screen.getByRole('dialog', { name: 'Diamond Spins' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Not Now' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(document.querySelector('.ca-modal-portal')).not.toBeInTheDocument();
    expect(document.body.style.overflow).toBe('');
    view.rerender(<DiamondBustPrompt clubId="club-a" />);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    view.rerender(<DiamondBustPrompt clubId="club-b" />);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('removes a dismissed offer when session storage is unavailable', () => {
    state.retainExit = true;
    state.entry = { bust_prompt: true, member_chips: 0, diamonds: 25 };
    // Happy DOM binds Storage methods on first access; Node's native Storage
    // has different ownership. Inject the same fault at the global read used
    // by the component, independent of either implementation's method binding.
    const storage = sessionStorage;
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage')!;
    const write = vi.fn(() => {
      throw new Error('Storage unavailable');
    });
    Object.defineProperty(globalThis, 'sessionStorage', {
      configurable: true,
      value: {
        getItem: (key: string) => storage.getItem(key),
        setItem: write,
        removeItem: (key: string) => storage.removeItem(key),
        clear: () => storage.clear(),
        key: (index: number) => storage.key(index),
        get length() {
          return storage.length;
        },
      } satisfies Storage,
    });
    try {
      const { rerender } = bust();
      fireEvent.click(screen.getByRole('button', { name: 'Not Now' }));
      expect(write).toHaveBeenCalledWith('diamond-spins-bust:player-a:club-a', 'dismissed');
      expect(write.mock.results[0].type).toBe('throw');
      expect(storage.getItem('diamond-spins-bust:player-a:club-a')).toBeNull();
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
      rerender(<DiamondBustPrompt clubId="club-a" />);
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    } finally {
      Object.defineProperty(globalThis, 'sessionStorage', descriptor);
    }
  });

  it('recognizes a real bust after chips were already committed to an active seat', () => {
    state.entry = { ...empty, bust_prompt: false };
    const view = render(<DiamondBustPrompt clubId="club-a" />);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    state.entry = empty;
    view.rerender(<DiamondBustPrompt clubId="club-a" />);
    expect(screen.getByRole('dialog', { name: 'Diamond Spins' })).toBeInTheDocument();
  });

  it('never inherits a shortage from another account or club', () => {
    const view = bust();
    state.user = { id: 'player-b' };
    view.rerender(<DiamondBustPrompt clubId="club-a" />);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    view.rerender(<DiamondBustPrompt clubId="club-b" />);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('requires confirmed zero chips, sufficient diamonds and current server eligibility', () => {
    state.entry = funded;
    const view = render(<DiamondBustPrompt clubId="club-a" />);
    for (const entry of [
      { bust_prompt: true, member_chips: null, diamonds: 100 },
      { bust_prompt: true, member_chips: 1, diamonds: 100 },
      { bust_prompt: true, member_chips: 0, diamonds: 24 },
      { bust_prompt: false, member_chips: 0, diamonds: 100 },
    ]) {
      state.entry = entry;
      view.rerender(<DiamondBustPrompt clubId="club-a" />);
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    }
  });

  it('allows a new real shortage after replenishment and preserves the Diamond Spins route', () => {
    const view = bust();
    fireEvent.click(screen.getByRole('button', { name: 'Not Now' }));
    state.entry = funded;
    view.rerender(<DiamondBustPrompt clubId="club-a" />);
    state.entry = empty;
    view.rerender(<DiamondBustPrompt clubId="club-a" />);
    fireEvent.click(screen.getByRole('button', { name: 'Play Diamond Spins' }));
    expect(state.navigate).toHaveBeenCalledWith('/clubs/club-a/wheel');
  });
});

describe('the first deposit bonus leads when the club offers one', () => {
  const funded = { bust_prompt: false, member_chips: 100, diamonds: 25 };
  const campaign = {
    id: 'dep',
    kind: 'deposit_match',
    state: 'deposit',
    minDeposit: 1,
    playThrough: 4,
    winningsPlayThrough: 2,
    title: 'First Deposit Bonus',
    matchPercent: 25,
    maxBonus: 250,
    contactPhone: '+17085551234',
  } as PromoCampaign;
  const offer = { campaign, textHref: 'sms:+17085551234?body=Hi' };
  function bust(entry: NonNullable<typeof state.entry>) {
    state.entry = funded;
    const view = render(<DiamondBustPrompt clubId="club-a" />);
    expect(state.wanted).toHaveBeenLastCalledWith(false);
    state.entry = entry;
    view.rerender(<DiamondBustPrompt clubId="club-a" />);
    return view;
  }

  it('leaves the SMS link active without notifying the host', async () => {
    state.deposit = { settled: true, offer };
    bust({ bust_prompt: true, member_chips: 0, diamonds: 40 });
    const link = await screen.findByRole('link', { name: /Text To Deposit/ });
    expect(fireEvent.click(link)).toBe(true);
    expect(link.isConnected).toBe(true);
    expect(state.request.mock.calls.map(([name]) => name)).toEqual(['fn_my_first_deposit_request']);
  });

  it('keeps the popup actions reachable after expanding the terms on a short phone', () => {
    // On a 320 x 568 screen the plate was at y=701 with no scroll container.
    const css = readFileSync('src/components/games/DiamondBustPrompt.css', 'utf8');
    expect(css).toMatch(
      /\.diamond-bust-prompt\.ca-modal \.ca-modal-content \{[^}]*overflow-y: auto;/
    );
  });

  it('removes deposit actions if the account can no longer request this offer', async () => {
    state.deposit = { settled: true, offer };
    state.request.mockResolvedValue({ data: { can_request: false } });
    bust({ bust_prompt: true, member_chips: 0, diamonds: 40 });
    expect(await screen.findByText(/Unavailable For Your Account/)).toBeInTheDocument();
    expect(screen.queryByText(/Deposit Now/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Message Host' })).toBeNull();
    expect(screen.queryByRole('link', { name: /Text To Deposit/ })).toBeNull();
    expect(screen.getByRole('button', { name: 'Play Diamond Spins' })).toBeInTheDocument();
  });

  it('uses the same Messenger receipt and opens the conversation from the popup', async () => {
    state.deposit = { settled: true, offer };
    bust({ bust_prompt: true, member_chips: 0, diamonds: 40 });
    const send = await screen.findByRole('button', { name: 'Message Host' });
    const data = {
      can_request: true,
      request_id: 'r',
      host_name: 'Taylor',
      conversation_id: 'thread',
      delivered_at: '2026-12-29T12:00:00Z',
      status: 'waiting',
      recorded: true,
      messaged: true,
    };
    state.request.mockResolvedValue({ data });
    fireEvent.click(send);
    expect(await screen.findByRole('link', { name: 'Open Messenger' })).toHaveAttribute(
      'href',
      '/hub/messenger?conversation=thread'
    );
    expect(state.request).toHaveBeenCalledWith('fn_club_promo_deposit_request', {
      p_campaign_id: 'dep',
      p_club_id: 'club-a',
    });
    expect(screen.getByRole('button', { name: 'Play Diamond Spins' })).toBeInTheDocument();
  });

  it('opens the written text and keeps Diamond Spins as the second choice', async () => {
    state.deposit = { settled: true, offer };
    bust({ bust_prompt: true, member_chips: 0, diamonds: 40 });
    const dialog = screen.getByRole('dialog', { name: 'You Are Out Of Chips' });
    expect(screen.getAllByRole('dialog')).toHaveLength(1);
    expect(await screen.findByRole('button', { name: 'Message Host' })).toBeInTheDocument();
    expect(dialog).toHaveTextContent('Deposit Now And Get 25% More Chips, Up To 250 Bonus Chips.');
    expect(dialog).toHaveTextContent('Ask Taylor For Your First Deposit Bonus In Messenger.');
    expect(dialog).toHaveTextContent('708-555-1234');
    expect(await screen.findByRole('link', { name: /Text To Deposit/ })).toHaveAttribute(
      'href',
      offer.textHref
    );
    expect(state.navigate).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Play Diamond Spins' }));
    expect(state.navigate).toHaveBeenCalledWith('/clubs/club-a/wheel');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('closes from the X and stays closed', () => {
    state.deposit = { settled: true, offer };
    const view = bust({ bust_prompt: true, member_chips: 0, diamonds: 40 });
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    view.rerender(<DiamondBustPrompt clubId="club-a" />);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('reaches a player without diamonds once the server says he is out of chips', () => {
    state.deposit = { settled: true, offer };
    bust({ bust_prompt: false, out_of_chips: true, member_chips: 0, diamonds: 3 });
    expect(screen.getByRole('dialog', { name: 'You Are Out Of Chips' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Play Diamond Spins' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Not Now' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('shows nothing without an offer or the diamonds to spin', () => {
    bust({ bust_prompt: false, out_of_chips: true, member_chips: 0, diamonds: 3 });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('waits for the answer instead of changing under a thumb', () => {
    state.deposit = { settled: false, offer: null };
    const view = bust({ bust_prompt: true, member_chips: 0, diamonds: 25 });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    state.deposit = { settled: true, offer };
    view.rerender(<DiamondBustPrompt clubId="club-a" />);
    expect(screen.getByRole('dialog', { name: 'You Are Out Of Chips' })).toBeInTheDocument();
  });

  it('without a bonus, Diamond Spins also offers the chip request at the cashier', () => {
    bust({ bust_prompt: true, member_chips: 0, diamonds: 25 });
    fireEvent.click(screen.getByRole('button', { name: 'Request Chips From Your Agent' }));
    expect(state.navigate).toHaveBeenCalledWith('/clubs/club-a/cashier');
  });

  it('offers a quick task to a player who cannot afford a spin, reading the tasks only once shown', async () => {
    state.feed.mockResolvedValue({
      starters: [{ id: 'ogads:1', title: 'Weather', payoutDiamonds: 38, estimatedMinutes: null }],
    });
    state.deposit = { settled: false, offer: null };
    const view = bust({ bust_prompt: false, out_of_chips: true, member_chips: 0, diamonds: 3 });
    expect(state.feed).not.toHaveBeenCalled();
    state.deposit = { settled: true, offer };
    view.rerender(<DiamondBustPrompt clubId="club-a" />);
    // Its place is kept from the start, so nothing moves under a thumb.
    expect(document.querySelector('.easy-task')).toBeTruthy();
    fireEvent.click(
      await screen.findByRole('button', { name: /Earn 38 Diamonds With An Easy Task/ })
    );
    expect(state.navigate).toHaveBeenCalledWith(
      '/clubs/club-a/promotions?view=micro&task=ogads%3A1'
    );
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('reads no tasks for a popup that closed before the task code arrived', async () => {
    state.deposit = { settled: true, offer };
    bust({ bust_prompt: false, out_of_chips: true, member_chips: 0, diamonds: 3 });
    expect(document.querySelector('.easy-task')).toBeTruthy();
    cleanup();
    await import('../../src/lib/earnDiamondsFeed');
    await act(async () => undefined);
    expect(state.feed).not.toHaveBeenCalled();
  });

  it('offers no quick task when there is none, or to a player who can spin', async () => {
    state.deposit = { settled: true, offer };
    bust({ bust_prompt: false, out_of_chips: true, member_chips: 0, diamonds: 3 });
    await waitFor(() => expect(state.feed).toHaveBeenCalledTimes(1));
    await act(async () => undefined);
    expect(screen.queryByText(/With An Easy Task/)).not.toBeInTheDocument();
    cleanup();
    sessionStorage.clear();
    bust({ bust_prompt: true, member_chips: 0, diamonds: 40 });
    await act(async () => undefined);
    expect(state.feed).toHaveBeenCalledTimes(1);
  });
});
