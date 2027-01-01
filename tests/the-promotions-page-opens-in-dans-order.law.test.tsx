/**
 * Dan, 2026-12-25, on the Kings Club Promotions page: the header image "DOESN'T
 * MATCH" what the page does; "OFFER INDEX LIVE" is removed and the pill moves
 * up; "THE 1ST PROMO UNDER 'VERIFY YOUR PHONE' MUST BE THE $1 VIP IF THEY DON'T
 * ALREADY HAVE IT. AND ONCE THEY USE IT ONCE, IT SHOULD NEVER 'REAPPEAR'"; then
 * Refer A Friend, then the Smarter.Poker survey for 1,000 diamonds. And, later
 * that day: "A REAL DEPOSIT NEEDS TO BE THE TOP PROMO, 25% DEPOSIT BONUS, BUT
 * ITS ONLY ALLOWED TO BE USED ONCE, THEN DISAPPEARS. (FUTURE DEPOSIT BONUSES,
 * CAN AND WILL APPEAR IN THE FUTURE) BUT ONLY ONE TIME 25%".
 */
import { readFileSync } from 'node:fs';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import sharp from 'sharp';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import ClubPromotions from '../src/components/lobby/ClubPromotions';
import { clearClubPromoReady } from '../src/lib/clubPromoReady';
import { microTaskStartPath, readEarnFeedBundle } from '../src/lib/earnDiamondsFeed';
import { promoMastUrl } from '../src/lib/promoArt';
import { vipDollarOfferOpen, type VipMenuOffer } from '../src/lib/vipMenuOffer';

const mock = vi.hoisted(() => ({
  rpc: vi.fn(),
  vip: { state: 'intro', afterTermState: null } as Record<string, unknown>,
  localVip: false,
}));
vi.mock('../src/hooks/useVisibilityRefresh', () => ({ useVisibilityRefresh: () => {} }));
vi.mock('../src/hooks/useVipMenuOffer', () => ({
  useVipMenuOffer: () => ({ offer: mock.vip, localVip: mock.localVip }),
}));
vi.mock('../src/hooks/useClubPromoNumbers', () => ({ useClubPromoNumbers: () => ({}) }));
vi.mock('../src/core/MasterBus', () => ({ masterBus: { emit: vi.fn() } }));
vi.mock('../src/lib/supabase', () => {
  const events = {
    select: () => events,
    eq: () => events,
    in: () => events,
    or: () => events,
    order: () => events,
    limit: () => events,
    then: (ok: (v: unknown) => unknown) => Promise.resolve({ data: [], error: null }).then(ok),
  };
  return {
    supabase: {
      rpc: mock.rpc,
      auth: {
        getSession: async () => ({
          data: { session: { access_token: 'token', user: { id: 'me' } } },
          error: null,
        }),
      },
      from: (table: string) =>
        table === 'tournaments'
          ? events
          : {
              select: () => ({
                eq: () => ({ maybeSingle: async () => ({ data: { union_id: null } }) }),
              }),
            },
    },
  };
});

const survey = {
  id: 'smarter:survey',
  provider: 'smarter',
  title: 'Smarter.Poker Player Survey',
  image: 'https://smarter.poker/images/player-survey.webp',
  category: 'surveys',
  payoutDiamonds: 1000,
  clickUrl: '/hub/player-survey',
  featured: true,
};
const deposit = {
  id: 'dep',
  kind: 'deposit_match',
  title: 'First Deposit Bonus',
  cadence: 'once',
  state: 'deposit',
  match_percent: 25,
  max_bonus: 250,
  contact_phone: '+17085550100',
};
const ready = {
  verify_phone: true,
  verify_email: false,
  welcome_spin: false,
  bonus_spin: true,
  bankroll_challenge: false,
  referral: {
    offered: true,
    closed: null,
    amount: 10,
    play_through: 4,
    monthly_limit: 20,
    paid_this_month: 0,
    claim: null,
    friends: [],
  },
  campaigns: [deposit],
  failed: [],
};
let feed: {
  offers: unknown[];
  featured: unknown;
  completed?: unknown[];
  phonePreviews?: unknown[];
};
let answer: Record<string, unknown>;
beforeEach(() => {
  clearClubPromoReady();
  mock.vip = { state: 'intro', afterTermState: null };
  mock.localVip = false;
  feed = { offers: [], featured: survey };
  answer = ready;
  mock.rpc.mockReset();
  mock.rpc.mockImplementation(async (name: string) =>
    name === 'fn_club_promo_ready' ? { data: answer } : { data: { allowed: false } }
  );
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo) =>
      String(input).includes('/api/offerwall/feed')
        ? { ok: true, status: 200, json: async () => feed }
        : String(input).includes('/api/offerwall/earn-consent')
          ? {
              ok: true,
              status: 200,
              json: async () => ({
                diamondsTermsAccepted: true,
                surveyMatchOptIn: false,
                privacyAccepted: true,
                storeSafe: false,
              }),
            }
          : { ok: true, status: 200, json: async () => ({ ok: true }) }
    )
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
const page = (view: 'active' | 'all' = 'all', onView = vi.fn(), onInvite = vi.fn()) =>
  render(
    <MemoryRouter>
      <ClubPromotions
        clubId="club"
        userId="me"
        triviaHref="/trivia"
        announcedPanel={<div>Club Announcement</div>}
        view={view}
        onView={onView}
        onInvite={onInvite}
        diamondSpins={<span className="promo-card__name">Diamond Spins</span>}
        tracked
        onTournament={vi.fn()}
      />
    </MemoryRouter>
  );
const names = (region: HTMLElement) =>
  Array.from(region.querySelectorAll('.promo-card__name')).map((n) => n.textContent);
const loaded = () =>
  waitFor(() => expect(screen.queryByText('Checking Available Rewards')).toBeNull());

it('opens with phone, VIP, referral, Diamond Spins, deposit and survey in that order', async () => {
  page();
  const top = await screen.findByRole('region', { name: 'Start Here' });
  await waitFor(() =>
    expect(names(top)).toEqual([
      'Verify Your Phone',
      'Sign Up For VIP',
      'Refer A Friend',
      'Diamond Spins',
      '25% First Deposit Bonus',
      'Smarter.Poker Player Survey',
      'Micro Tasks',
    ])
  );
  expect(within(top).getByText('Earn 1,000 Diamonds')).toBeTruthy();
  // No two of the four share a painting, and the survey does not wear the Micro Tasks door's.
  const art = Array.from(top.querySelectorAll('.promo-card__banner')).map((i) =>
    i.getAttribute('src')
  );
  expect(new Set(art).size).toBe(art.length);
  expect(art.join(' ')).toContain('promo-banner-micro-tasks');
  const vip = screen.getByRole('region', { name: 'VIP Intro' });
  expect(names(vip)).toEqual(['Sign Up For VIP']);
  const lead = screen.getByRole('region', { name: 'First Deposit Bonus' });
  expect(vip.compareDocumentPosition(lead) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(lead.textContent).toContain('25% First Deposit Bonus');
  expect(
    lead.compareDocumentPosition(within(top).getByText('Smarter.Poker Player Survey')) &
      Node.DOCUMENT_POSITION_FOLLOWING
  ).toBeTruthy();
  for (const later of ['Ready For You', 'More Ways To Earn']) {
    const region = screen.getByRole('region', { name: later });
    expect(top.compareDocumentPosition(region) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  }
  const first = document.querySelector('[hidden] ~ div .club-offers-list, .club-offers-list');
  expect(first?.getAttribute('aria-label')).toBe('Start Here');
});

it('opens Monthly VIP with the current club lobby as the return destination, and closes with freerolls', async () => {
  const assign = vi.fn();
  vi.stubGlobal('location', { ...window.location, assign });
  page('active');
  fireEvent.click(await screen.findByText('Sign Up For VIP'));
  expect(assign).toHaveBeenCalledWith(
    '/hub/vip-membership/monthly?next=%2Fhub%2Fclub-arena%2Fclubs%2Fclub%2Flobby'
  );
  const free = screen.getByRole('region', { name: 'Freerolls' });
  expect(within(free).getByText('Club Trivia Freerolls')).toBeTruthy();
  expect(
    screen.getByText('Club Announcement').compareDocumentPosition(free) &
      Node.DOCUMENT_POSITION_FOLLOWING
  ).toBeTruthy();
});

it('drops the 25% deposit bonus for good once it was used, and shows a later one', async () => {
  answer = { ...ready, campaigns: [{ ...deposit, state: 'claimed' }] };
  page();
  await screen.findByRole('region', { name: 'Start Here' });
  await loaded();
  expect(screen.queryByRole('region', { name: 'First Deposit Bonus' })).toBeNull();
  expect(screen.queryByText(/First Deposit Bonus/)).toBeNull();
  expect(screen.getByText('Sign Up For VIP')).toBeTruthy();
  cleanup();
  clearClubPromoReady();
  const reload = {
    ...deposit,
    id: 'reload',
    kind: 'deposit_reload',
    title: 'Reload Bonus',
    match_percent: 10,
  };
  answer = { ...ready, campaigns: [{ ...deposit, state: 'claimed' }, reload] };
  page();
  const lead = await screen.findByRole('region', { name: 'First Deposit Bonus' });
  expect(lead.textContent).toContain('10% Reload Bonus');
  expect(lead.textContent).not.toContain('25%');
});

it('closes the rest up when the phone is verified, and keeps referral and spins first', async () => {
  answer = { ...ready, verify_phone: false };
  page();
  const top = await screen.findByRole('region', { name: 'Start Here' });
  await waitFor(() => expect(names(top)[0]).toBe('Sign Up For VIP'));
  expect(names(top)).toEqual([
    'Sign Up For VIP',
    'Refer A Friend',
    'Diamond Spins',
    '25% First Deposit Bonus',
    'Smarter.Poker Player Survey',
    'Micro Tasks',
  ]);
});

it('never shows the VIP card again once the $1 month was used, or to a member', async () => {
  for (const state of ['regular', 'member', 'update_card', 'unknown']) {
    mock.vip = { state, afterTermState: null };
    page();
    await loaded();
    await screen.findByText('Refer A Friend');
    expect(screen.queryByText('Sign Up For VIP'), state).toBeNull();
    expect(screen.getByRole('region', { name: 'First Deposit Bonus' })).toBeTruthy();
    expect(screen.queryByText('Keep Your VIP'), state).toBeNull();
    expect(screen.queryByText('Update Your Card'), state).toBeNull();
    cleanup();
    clearClubPromoReady();
  }
  const offer = (state: string, afterTermState: string | null = null) =>
    ({ state, afterTermState }) as unknown as VipMenuOffer;
  expect(vipDollarOfferOpen(offer('intro'))).toBe(true);
  expect(vipDollarOfferOpen(offer('verify'))).toBe(true);
  expect(vipDollarOfferOpen(offer('term_ending', 'intro'))).toBe(true);
  expect(vipDollarOfferOpen(offer('term_ending', 'regular'))).toBe(false);
  expect(vipDollarOfferOpen(offer('regular'))).toBe(false);
  expect(vipDollarOfferOpen(offer('member'))).toBe(false);
  expect(vipDollarOfferOpen(null)).toBe(false);
});

it('never leads the page with a deposit bonus this player cannot take', async () => {
  for (const [state, reason] of [
    ['blocked', 'returned'],
    ['blocked', 'phone_used'],
    ['gone', 'budget'],
  ]) {
    answer = { ...ready, campaigns: [{ ...deposit, state, reason }] };
    page();
    await screen.findByRole('region', { name: 'Start Here' });
    await loaded();
    expect(screen.queryByRole('region', { name: 'First Deposit Bonus' }), reason).toBeNull();
    // It still says why, further down.
    const more = screen.getByRole('region', { name: 'More Ways To Earn' });
    expect(within(more).getByText('25% First Deposit Bonus'), reason).toBeTruthy();
    cleanup();
    clearClubPromoReady();
  }
  // The host's own switch keeps its place at the top.
  answer = { ...ready, campaigns: [{ ...deposit, state: 'blocked', reason: 'setup' }] };
  page();
  expect(await screen.findByRole('region', { name: 'First Deposit Bonus' })).toBeTruthy();
});

it('never dresses a featured partner task as our survey', async () => {
  const partner = {
    id: 'offery:1',
    provider: 'offery',
    title: 'EarnOS',
    category: 'apps',
    payoutDiamonds: 18495,
    clickUrl: 'https://offery.example/1',
    featured: true,
  };
  feed = { offers: [partner], featured: null };
  page();
  await loaded();
  await screen.findByText('Refer A Friend');
  expect(screen.queryByText('Smarter.Poker Player Survey')).toBeNull();
  const [read] = readEarnFeedBundle({ offers: [partner] }).offers;
  expect(read.featured).toBe(false);
  expect(microTaskStartPath(read)).toBeNull();
});

it('opens the featured survey from its artwork and keeps the task ad distinct', async () => {
  const onView = vi.fn();
  page('active', onView);
  const surveyAd = (await screen.findByText('Start Survey')).closest('button')!;
  const taskAd = document.querySelector('.promo-task-link')!;
  expect(surveyAd).toHaveTextContent('Earn 1,000 Diamonds');
  const picture = surveyAd.querySelector('img')!;
  expect(picture.src).not.toBe(taskAd.querySelector('img')!.src);
  fireEvent.click(picture);
  expect(onView).toHaveBeenCalledWith('micro');
});

it('drops the survey card once the survey is finished', async () => {
  feed = { offers: [], featured: { ...survey, completed: true } };
  page();
  await loaded();
  await screen.findByText('Refer A Friend');
  expect(screen.queryByText('Smarter.Poker Player Survey')).toBeNull();
});

it('wears the promotions painting on the mast, with no status line above the pills', () => {
  const source = readFileSync('src/pages/PromotionsPage.tsx', 'utf8');
  expect(source).not.toContain('Offer Index Live');
  expect(source).not.toContain('<PageBar');
  expect(source).toContain('panoramaSrc={promoMastUrl()}');
  expect(source).not.toContain('area="control"');
  // The pills are the first thing under the mast.
  const afterMast = source.split('<ArenaWorkspaceHeader')[1] ?? '';
  const nextElement = afterMast.match(/\n {6}<[a-z]+[^>]*>/i)?.[0];
  expect(nextElement).toContain('className="promo-view-pills"');
});

it('keeps the crown, chips and gift clear of the "?" key on a phone', async () => {
  // On a 390px phone the mast's painting is a 235 x 88 box, 6px in from the
  // right, filled by a centred cover crop; the help key starts at 340px.
  const [phone, box, tall, inset, helpKey] = [390, 235, 88, 6, 340];
  const file = `public/assets/promotions/${promoMastUrl().split('/').pop()}`;
  const { data, info } = await sharp(file).greyscale().raw().toBuffer({ resolveWithObject: true });
  const scale = Math.max(box / info.width, tall / info.height);
  const cropped = (info.width * scale - box) / 2;
  const underKey = (helpKey - (phone - inset - box) + cropped) / scale;
  let clear = 0;
  let covered = 0;
  data.forEach((light, i) => {
    if (light <= 150) return;
    if (i % info.width >= underKey) covered += 1;
    else if (i % info.width > info.width * 0.45) clear += 1;
  });
  expect(clear).toBeGreaterThan(4000);
  expect(covered / clear).toBeLessThan(0.06);
});

it('hides completed surveys for staff while keeping invitations and the Micro Tasks ad', async () => {
  answer = { ...ready, referral: { offered: false, closed: 'players_only' } };
  feed = {
    offers: [],
    featured: null,
    completed: [
      {
        id: 'smarterpoker:player-survey',
        provider: 'smarterpoker',
        status: 'credited',
        diamonds: 1000,
      },
    ],
    phonePreviews: [
      {
        id: 'provider:phone',
        title: 'Phone Game',
        payoutDiamonds: 100,
        devices: ['ios'],
        deviceMatch: false,
      },
    ],
  };
  const onView = vi.fn();
  const onInvite = vi.fn();
  page('active', onView, onInvite);
  const invite = (await screen.findByText('Refer A Friend')).closest('button')!;
  fireEvent.click(invite);
  expect(onInvite).toHaveBeenCalledOnce();
  expect(invite?.textContent).toContain('Players Only');
  expect(invite?.textContent).not.toContain('10 Chips');
  expect(screen.queryByText('Smarter.Poker Player Survey')).toBeNull();
  expect(screen.queryByText('1,000 Diamonds Credited')).toBeNull();
  expect(document.querySelector('[data-find="survey"]')).toBeNull();
  const more = screen.getByRole('region', { name: 'Start Here' });
  const shortcut = more.querySelector('.promo-task-link');
  expect(shortcut?.textContent).toContain('Micro Tasks');
  expect(shortcut?.textContent).toContain('Browse (1)');
  expect(shortcut?.matches('.promo-card')).toBe(false);
  expect(shortcut?.tagName).toBe('BUTTON');
  fireEvent.click(shortcut!.querySelector('img')!);
  expect(onView).toHaveBeenCalledWith('micro');
});

it.each(['reversed', 'held', undefined])(
  'never presents an unconfirmed staff survey credit (%s)',
  async (status) => {
    answer = { ...ready, referral: { offered: false, closed: 'players_only' } };
    feed = {
      offers: [],
      featured: null,
      completed: [
        { id: 'smarterpoker:player-survey', provider: 'smarterpoker', diamonds: 1000, status },
      ],
    };
    page('active');
    await screen.findByText('Refer A Friend');
    expect(screen.queryByText('Smarter.Poker Player Survey')).toBeNull();
    expect(screen.queryByText('1,000 Diamonds Credited')).toBeNull();
  }
);
