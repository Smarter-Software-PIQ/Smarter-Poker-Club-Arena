import { act, cleanup, render, screen, waitFor, within, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

/**
 * Faults found on 2026-12-25 in the Promotions page and what hangs off it.
 * The other side of the feed contract is World Hub
 * `__tests__/promotions-tasks-stay-honest.law.test.mjs`.
 */
const mock = vi.hoisted(() => ({
  resolve: vi.fn(),
  rpc: vi.fn(),
  promotions: vi.fn(),
  navigate: vi.fn(),
}));
vi.mock('../src/hooks/useAuthUser', () => ({
  useAuthUser: () => ({ user: { id: 'me' } }),
}));
vi.mock('../src/utils/clubIdResolver', () => ({ resolveClubUUID: mock.resolve }));
vi.mock('../src/services/ClubInviteService', () => ({
  getMyInviteLink: async () => ({ shortUrl: 'https://smarter.poker/i/X' }),
}));
vi.mock('../src/hooks/useReferralCount', () => ({ useReferralCount: () => 0 }));
vi.mock('../src/hooks/useVisibilityRefresh', () => ({ useVisibilityRefresh: () => {} }));
vi.mock('../src/hooks/useMasterBusSubscription', () => ({ useMasterBusSubscriptions: () => {} }));
vi.mock('../src/utils/errorReporter', () => ({ reportError: vi.fn() }));
vi.mock('../src/components/common/Toast', () => ({
  useToast: () => ({ success: vi.fn(), error: vi.fn(), info: vi.fn() }),
}));
vi.mock('../src/components/lobby/ClubPromotions', () => ({
  default: (props: { clubId: string }) => {
    mock.promotions(props);
    return <div>Offers Of {props.clubId}</div>;
  },
}));
vi.mock('../src/components/games/DiamondsToChipsButton', () => ({ default: () => null }));
vi.mock('../src/components/social/ReferralModal', () => ({ default: () => null }));
vi.mock('../src/components/navigation/InstallGuideButtons', () => ({ default: () => null }));
vi.mock('../src/core/MasterBus', () => ({
  masterBus: {
    emit: vi.fn(),
    removeRegisteredChannel: vi.fn(),
    getOrCreateChannel: () => {
      const channel: Record<string, unknown> = {};
      channel.on = () => channel;
      channel.subscribe = () => channel;
      return channel;
    },
  },
}));
vi.mock('../src/lib/supabase', () => {
  const chain: Record<string, unknown> = {};
  for (const step of ['select', 'eq', 'order', 'limit', 'in']) chain[step] = () => chain;
  chain.maybeSingle = async () => ({ data: { player_number: 12 }, error: null });
  chain.then = (done: (v: unknown) => unknown) =>
    Promise.resolve({ data: [], error: null }).then(done);
  return {
    supabase: {
      from: () => chain,
      rpc: mock.rpc,
      auth: {
        getSession: async () => ({
          data: { session: { access_token: 't', user: { id: 'me' } } },
          error: null,
        }),
      },
    },
  };
});

import PromotionsPage from '../src/pages/PromotionsPage';
import {
  readEarnDiamondsFeed,
  readEarnFeedBundle,
  newerTasks,
  readLocalStartedMicroTasks,
  launchPartnerMicroTask,
  recordMicroTaskStart,
  rememberStartedMicroTask,
  submitMicroTaskRating,
  submitMissingDiamondsClaim,
} from '../src/lib/earnDiamondsFeed';
import { campaignLine, normaliseCampaigns } from '../src/lib/promoCampaigns';

const task = {
  id: 'ogads:44',
  provider: 'ogads',
  title: 'Puzzle King',
  payoutDiamonds: 240,
  category: 'games',
  clickUrl: 'https://x.example/me',
};
const page = (path: string) =>
  render(
    <MemoryRouter initialEntries={[path]}>
      <PromotionsPage />
    </MemoryRouter>
  );

beforeEach(() => {
  localStorage.clear();
  mock.resolve.mockReset();
  mock.promotions.mockReset();
});
afterEach(cleanup);

it('reads the referral numbers under the names the feed sends', () => {
  const { referralProgress } = readEarnFeedBundle({
    offers: [],
    referralProgress: { totalInvited: 5, verifiedCount: 3, paidCount: 2, chipsPaid: 20 },
  });
  expect(referralProgress).toEqual({
    totalReferrals: 5,
    completedCount: 3,
    pendingCount: 2,
    chipsEarned: 20,
  });
});

it('keeps the whole of a task text and what a finished task was', () => {
  const details = `${'Reach level ten. '.repeat(20)}New users only.`;
  const bundle = readEarnFeedBundle({
    offers: [{ ...task, description: details.slice(0, 140), details }],
    completed: [
      {
        id: 'ogads:9',
        provider: 'ogads',
        title: 'Done',
        diamonds: 5,
        category: 'games',
        image: '/a.webp',
      },
    ],
  });
  expect(bundle.offers[0].details).toBe(details);
  expect(bundle.completedOffers[0]).toMatchObject({ category: 'games', image: '/a.webp' });
});

it('never tells the server what a task pays, and hands its signature back', async () => {
  const [offer] = readEarnFeedBundle({ offers: [{ ...task, listingProof: '240.abc' }] }).offers;
  const fetchImpl = vi.fn(async () => new Response('{}'));
  await recordMicroTaskStart(offer, 't', fetchImpl as unknown as typeof fetch);
  const started = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
  const sent = JSON.parse(started[1].body as string);
  expect(sent.listingProof).toBe('240.abc');
  expect(Object.keys(sent).join()).not.toMatch(/diamonds|payout|minutes/i);
  const startHeaders = started[1].headers as Record<string, string>;
  expect(startHeaders['X-Sp-Device']).toBeTruthy();
  expect(localStorage.getItem('sp-mt-device')).toBe(startHeaders['X-Sp-Device']);
});

it('shows the server words when a start is refused as fraud, and never opens the partner', async () => {
  const [offer] = readEarnFeedBundle({ offers: [task] }).offers;
  const said = 'This Device Cannot Start Micro Tasks Right Now.';
  const fetchImpl = vi.fn(async (input: RequestInfo) => {
    const url = String(input);
    if (url.startsWith('/api/offerwall/feed')) {
      return new Response(JSON.stringify({ offers: [task] }));
    }
    if (url.startsWith('/api/offerwall/earn-consent')) {
      return new Response(
        JSON.stringify({
          diamondsTermsAccepted: true,
          surveyMatchOptIn: false,
          privacyAccepted: true,
          storeSafe: false,
        })
      );
    }
    if (url.startsWith('/api/offerwall/launch')) {
      return new Response(JSON.stringify({ ok: true, mode: 'frame', frameUrl: task.clickUrl }));
    }
    return new Response(
      JSON.stringify({
        ok: false,
        code: 'micro_task_fraud_blocked',
        error: said,
        reasons: ['device'],
      }),
      { status: 403 }
    );
  });
  expect(
    await launchPartnerMicroTask(offer, {
      userId: 'me',
      fetchImpl: fetchImpl as unknown as typeof fetch,
    })
  ).toEqual({ mode: 'refused', error: said });
  const launch = fetchImpl.mock.calls.find(([url]) =>
    String(url).startsWith('/api/offerwall/launch')
  );
  expect((launch?.[1] as RequestInit).headers).toEqual(
    expect.objectContaining({ 'X-Sp-Device': localStorage.getItem('sp-mt-device') })
  );
});

it('takes the server at its word on a missing-Diamonds claim, and never offers one on our survey', () => {
  const old = '2026-01-01T00:00:00Z';
  const read = (item: object) => readEarnFeedBundle({ inProgress: [item] }).inProgressOffers[0];
  expect(read({ ...task, startedAt: old, canClaimMissing: false }).canClaimMissing).toBe(false);
  expect(read({ ...task, startedAt: old, canClaimMissing: true }).canClaimMissing).toBe(true);
  expect(
    read({ ...task, provider: 'smarterpoker', id: 'player-survey', startedAt: old }).canClaimMissing
  ).toBe(false);
  // Remembered on this device: too new when stored, old enough when read again.
  const [offer] = readEarnFeedBundle({ offers: [task] }).offers;
  rememberStartedMicroTask(offer, 'me', new Date(Date.now() - 1000).toISOString());
  const key = Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i)!).find(
    (k) => localStorage.getItem(k)?.includes('ogads:44')
  )!;
  const stored = JSON.parse(localStorage.getItem(key)!);
  localStorage.setItem(key, JSON.stringify([{ ...stored[0], startedAt: old }]));
  expect(readLocalStartedMicroTasks('me')[0].canClaimMissing).toBe(true);
});

it('says a failure in words, never as a server code', async () => {
  const answer = (error: string) =>
    readEarnDiamondsFeed({
      fetchImpl: (async () =>
        new Response(JSON.stringify({ error }), { status: 503 })) as unknown as typeof fetch,
    });
  expect((await answer('SESSION_CHECK_UNAVAILABLE')).error).toBe('Micro Tasks Could Not Be Loaded');
  expect((await answer('Please Wait A Minute')).error).toBe('Please Wait A Minute');
});

it('names the date of an offer that opens more than six days away', () => {
  const at = new Date(Date.now() + 12 * 86_400_000);
  const line = (iso: string) =>
    campaignLine(
      normaliseCampaigns([
        { id: 'c', kind: 'deposit_match', title: 'X', state: 'soon', amount: 5, opens_at: iso },
      ])[0]
    );
  expect(line(at.toISOString())).toContain(
    at.toLocaleString('en-US', { month: 'short', day: 'numeric' })
  );
  expect(line(new Date(Date.now() + 86_400_000).toISOString())).not.toMatch(
    /(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) \d/
  );
});

it('says what to do on the page that has no club', async () => {
  // The tasks belong to the account, so they are here too (2026-12-25).
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response(JSON.stringify({ offers: [task] })))
  );
  mock.rpc.mockReset();
  page('/promotions');
  expect(await screen.findByText('Open A Club To See Its Offers')).toBeTruthy();
  const pills = screen.getByRole('group', { name: 'Offer View' });
  await waitFor(() => expect(pills.textContent).toContain('1Micro Tasks'));
  fireEvent.click(within(pills).getByRole('button', { name: /Micro Tasks/ }));
  expect(await screen.findByText('Puzzle King')).toBeTruthy();
  expect(screen.queryByText('Open A Club To See Its Offers')).toBeNull();
  expect(mock.promotions).not.toHaveBeenCalled();
  expect(mock.rpc).not.toHaveBeenCalled();
  vi.unstubAllGlobals();
});

it('says when the club could not be read, and reads it again', async () => {
  mock.resolve.mockRejectedValue(new Error('down'));
  page('/promotions?club=kings');
  await screen.findByText('Club Offers Could Not Be Loaded');
  mock.resolve.mockResolvedValue('club-uuid');
  const box = screen.getByRole('region', { name: 'Club Offers Unavailable' });
  await act(async () => {
    fireEvent.click(box.querySelector('button')!);
  });
  await waitFor(() => expect(screen.getByText('Offers Of club-uuid')).toBeTruthy());
  expect(screen.queryByText('Club Offers Could Not Be Loaded')).toBeNull();
});

it('shows a dash, not a zero, until the club offers are counted', async () => {
  mock.resolve.mockResolvedValue('club-uuid');
  page('/promotions?club=kings');
  await screen.findByText('Offers Of club-uuid');
  const pills = screen.getByRole('group', { name: 'Offer View' });
  expect(pills.textContent).toContain('-Active');
  const { onSummary } = mock.promotions.mock.calls.at(-1)![0];
  act(() => onSummary({ active: 9, upcoming: 2, micro: 40 }));
  await waitFor(() => expect(pills.textContent).toContain('9Active'));
  expect(pills.textContent).toContain('51All Offers');
});

// 2026-12-25 audit: what the feed says and this app did not read.
const paidTask = { ...task, id: 'ogads:9', title: 'Done', diamonds: 5, status: 'credited' };
const readFeed = (body: object) =>
  readEarnDiamondsFeed({
    fetchImpl: (async () => new Response(JSON.stringify(body))) as unknown as typeof fetch,
  });

it('reads the address of a started task that has left the list', () => {
  const { inProgressOffers } = readEarnFeedBundle({
    offers: [],
    inProgress: [{ id: 'ogads:44', provider: 'ogads', startUrl: 'https://x.example/me' }],
  });
  expect(inProgressOffers[0].clickUrl).toBe('https://x.example/me');
});

it('keeps a task the server lists again: a repeatable one, and one whose payment was taken back', () => {
  const again = { ...task, id: 'ogads:1', repeatable: true };
  const back = { ...task, id: 'ogads:2' };
  const bundle = readEarnFeedBundle({
    offers: [again, back, paidTask],
    completed: [{ ...again, status: 'credited' }, { ...back, status: 'reversed' }, paidTask],
  });
  expect(bundle.offers.map((o) => o.id).sort()).toEqual(['ogads:1', 'ogads:2']);
});

it('keeps the history and the tasks on screen when a newer answer could not read them', async () => {
  const held = await readFeed({
    offers: [task],
    completed: [paidTask],
    inProgress: [{ ...task, id: 'ogads:7' }],
  });
  const next = await readFeed({ offers: [task, paidTask], historyKnown: false });
  expect(next.historyUnread).toBe(true);
  const merged = newerTasks(held, next);
  expect(merged.completedOffers).toEqual(held.completedOffers);
  expect(merged.inProgressOffers).toEqual(held.inProgressOffers);
  expect(merged.offers.map((o) => o.id)).toEqual(['ogads:44']);
  expect(merged.historyUnread).toBeUndefined();
  const failures = [{ provider: 'ogads', error: 'timeout' }];
  const none = await readFeed({ offers: [], completed: [paidTask], failures });
  // An unread partner list is not a screened list, so yesterday's cards stay off.
  expect(newerTasks(held, none).offers).toEqual([]);
  expect(newerTasks(held, none).tasksUnread).toBe(true);
  // One partner down while others answered is a list like any other.
  expect((await readFeed({ offers: [task], failures })).tasksUnread).toBeUndefined();
  expect((await readFeed({ offers: [], failures })).status).toBe('error');
});

it('says a refused report or rating in words, and never waits forever for one', async () => {
  const item = { ...task, offerId: '44' };
  const ask = [
    (fetchImpl: typeof fetch) => submitMissingDiamondsClaim(item, { fetchImpl }),
    (fetchImpl: typeof fetch) => submitMicroTaskRating(task, 5, { fetchImpl }),
  ];
  for (const send of ask) {
    const answer = (error: string, status: number) =>
      send(
        (async () => new Response(JSON.stringify({ error }), { status })) as unknown as typeof fetch
      );
    expect((await answer('Invalid token', 401)).error).toBe('Sign In Again And Retry.');
    expect((await answer('RATE_LIMITED', 429)).error).toMatch(/Please Try Again\.$/);
    vi.useFakeTimers();
    try {
      const silent = send((() => new Promise(() => {})) as unknown as typeof fetch);
      await vi.advanceTimersByTimeAsync(21_000);
      expect((await silent).ok).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  }
});

it('draws a dash for tasks that could not be read, and still counts the rest', async () => {
  mock.resolve.mockResolvedValue('club-uuid');
  page('/promotions?club=kings');
  await screen.findByText('Offers Of club-uuid');
  const { onSummary } = mock.promotions.mock.calls.at(-1)![0];
  act(() => onSummary({ active: 9, upcoming: 2, micro: null }));
  const pills = screen.getByRole('group', { name: 'Offer View' });
  await waitFor(() => expect(pills.textContent).toBe('9Active2Upcoming-Micro Tasks-All Offers'));
});

it('does not revive a rejected, withheld or expired campaign from cache when the feed omitted it', () => {
  rememberStartedMicroTask(
    readEarnFeedBundle({
      offers: [
        {
          id: 'offerwallgg:185385',
          provider: 'offerwallgg',
          title: 'eBay $500 Gift Card',
          payoutDiamonds: 5000,
          clickUrl: 'https://offerwall.gg/click/185385',
        },
      ],
    }).offers[0],
    'me'
  );
  const bundle = readEarnFeedBundle(
    {
      offers: [task],
      completed: [
        {
          id: 'offerwallgg:185385',
          provider: 'offerwallgg',
          title: 'eBay $500 Gift Card',
          diamonds: 5000,
          status: 'credited',
        },
      ],
    },
    { userId: 'me' }
  );
  expect(bundle.offers.map((offer) => offer.id)).toEqual(['ogads:44']);
  expect(bundle.inProgressOffers).toEqual([]);
  expect(bundle.completedOffers[0].id).toBe('offerwallgg:185385');
  expect(readLocalStartedMicroTasks('me')[0].id).toBe('offerwallgg:185385');
});

it('offers Try Again on the page with no club when the tasks could not be read', async () => {
  let body: object = { offers: [], failures: [{ provider: 'ogads', error: 'timeout' }] };
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response(JSON.stringify(body)))
  );
  page('/promotions');
  const box = await screen.findByRole('region', { name: 'Earn Diamonds' });
  expect(box.textContent).toContain('Micro Tasks Could Not Be Loaded');
  body = { offers: [task] };
  fireEvent.click(within(box).getByRole('button', { name: 'Try Again' }));
  const pills = screen.getByRole('group', { name: 'Offer View' });
  await waitFor(() => expect(pills.textContent).toContain('1Micro Tasks'));
  vi.unstubAllGlobals();
});
