import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import ClubPromotions from '../../src/components/lobby/ClubPromotions';
import ClubPromotionsPill from '../../src/components/lobby/ClubPromotionsPill';
import {
  claimNotice,
  clearClubPromoReady,
  draftProblem,
  friendLine,
  recordOfferTap,
  referLine,
  normaliseReferral,
} from '../../src/lib/clubPromoReady';
import { freerollLine, openFreeroll } from '../../src/utils/freerollOffer';

type Answer = { data?: unknown; error?: unknown };
const mock = vi.hoisted(() => ({
  rpc: vi.fn(),
  events: { data: [] as unknown[], error: null as unknown },
  refresh: null as null | (() => Promise<void>),
}));
vi.mock('../../src/hooks/useVisibilityRefresh', () => ({
  useVisibilityRefresh: (fn: () => Promise<void>) => {
    mock.refresh = fn;
  },
}));
vi.mock('../../src/lib/supabase', () => {
  const events = {
    select: () => events,
    eq: () => events,
    in: () => events,
    or: () => events,
    order: () => events,
    limit: () => events,
    then: (ok: (v: unknown) => unknown) => Promise.resolve(mock.events).then(ok),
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
vi.mock('../../src/hooks/useVipMenuOffer', () => ({
  useVipMenuOffer: () => ({ offer: { state: 'intro' }, localVip: false }),
}));
vi.mock('../../src/hooks/useClubPromoNumbers', () => ({ useClubPromoNumbers: () => ({}) }));
vi.mock('../../src/core/MasterBus', () => ({
  masterBus: { emit: vi.fn(), subscribe: () => () => undefined },
}));

const referral = {
  offered: true,
  closed: null,
  amount: 10,
  play_through: 4,
  monthly_limit: 20,
  paid_this_month: 0,
  claim: null as string | null,
  friends: [] as unknown[],
};
const ready = {
  verify_phone: false,
  verify_email: false,
  welcome_spin: false,
  bonus_spin: false,
  bankroll_challenge: true,
  referral,
  failed: [] as string[],
};
let answers: Record<string, () => Answer>;
beforeEach(() => {
  clearClubPromoReady();
  mock.events = { data: [], error: null };
  answers = {
    fn_club_promo_ready: () => ({ data: ready }),
    fn_ca_promo_referral_owner: () => ({ data: { allowed: false } }),
  };
  mock.rpc.mockReset();
  mock.rpc.mockImplementation(async (name: string) => answers[name]?.() ?? { data: null });
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo) => {
      const url = String(input);
      if (url.includes('/api/offerwall/feed')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ offers: [], featured: null }),
        };
      }
      if (url.includes('/api/offerwall/earn-consent')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            diamondsTermsAccepted: true,
            surveyMatchOptIn: false,
            privacyAccepted: true,
            storeSafe: false,
          }),
        };
      }
      return { ok: true, status: 200, json: async () => ({ ok: true }) };
    })
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
const page = (invite = vi.fn()) =>
  render(
    <MemoryRouter>
      <ClubPromotions
        clubId="club"
        userId="me"
        triviaHref="/trivia"
        onInvite={invite}
        tracked
        onTournament={vi.fn()}
      />
    </MemoryRouter>
  );

it('keeps the page on screen while it refreshes, and when the refresh fails', async () => {
  answers.fn_club_promo_ready = () => ({ data: { ...ready, welcome_spin: true } });
  page();
  expect(await screen.findByText('Free Diamond Spin')).toBeTruthy();
  let finish: (v: Answer) => void = () => undefined;
  mock.rpc.mockImplementation((name: string) =>
    name === 'fn_club_promo_ready'
      ? new Promise((ok) => (finish = ok))
      : Promise.resolve({ data: null })
  );
  let done: Promise<void> | undefined;
  await act(async () => {
    done = mock.refresh?.();
  });
  expect(screen.getByText('Free Diamond Spin')).toBeTruthy();
  expect(screen.queryByText('Checking Available Rewards')).toBeNull();
  await act(async () => {
    finish({ error: new Error('down') });
    await done;
  });
  expect(screen.getByText('Free Diamond Spin')).toBeTruthy();
  expect(screen.getByText('Some Offers Could Not Be Checked')).toBeTruthy();
});

it('keeps each reward whose part the server could not read', async () => {
  answers.fn_club_promo_ready = () => ({
    data: { ...ready, welcome_spin: true, referral: { ...referral, claim: 'r1' } },
  });
  page();
  expect(await screen.findByText('Free Diamond Spin')).toBeTruthy();
  answers.fn_club_promo_ready = () => ({
    data: { bankroll_challenge: true, failed: ['referral', 'wheel', 'profile'] },
  });
  await act(async () => mock.refresh?.());
  expect(screen.getByText('Some Offers Could Not Be Checked')).toBeTruthy();
  expect(screen.getByText('Free Diamond Spin')).toBeTruthy();
  expect(screen.getByText('Claim 10 Chips')).toBeTruthy();
});

it('says when a reward is waiting on a limit or on the bankroll challenge', () => {
  const line = (closed: string | null) =>
    referLine(normaliseReferral({ ...referral, closed, paid_this_month: 20 })!);
  expect(line(null)).toContain('Paid Automatically');
  expect(line('daily_limit')).toContain('Daily Limit Reached');
  expect(line('bankroll_challenge')).toContain('Paid After Your Bankroll Challenge Ends');
  for (const closed of ['daily_limit', 'bankroll_challenge'])
    expect(line(closed)).not.toContain('Paid Automatically');
});

it('puts what can be taken now first and the retry last', async () => {
  answers.fn_club_promo_ready = () => ({
    data: { ...ready, verify_phone: true, bonus_spin: true, failed: ['wheel'] },
  });
  page();
  const first = within(await screen.findByRole('region', { name: 'Ready For You' }));
  expect(await first.findByText('Free Bonus Spin')).toBeTruthy();
  expect(first.queryByText('Try Again')).toBeNull();
  // Verify Your Phone leads the page, above Ready For You (Dan, 2026-12-25).
  const top = screen.getByRole('region', { name: 'Start Here' });
  expect(within(top).getByText('Get 500 Diamonds')).toBeTruthy();
  expect(
    top.compareDocumentPosition(screen.getByRole('region', { name: 'Ready For You' })) &
      Node.DOCUMENT_POSITION_FOLLOWING
  ).toBeTruthy();
  const more = screen.getByRole('region', { name: 'More Ways To Earn' });
  expect(more.lastElementChild?.textContent).toContain('Try Again');
});

it('hides offers the player has used or cannot get', async () => {
  answers.fn_club_promo_ready = () => ({
    data: { ...ready, bankroll_challenge: false, referral: { ...referral, offered: false } },
  });
  page();
  await waitFor(() => expect(screen.queryByText('Checking Available Rewards')).toBeNull());
  expect(screen.queryByText('Free Diamond Spin')).toBeNull();
  expect(screen.queryByText('Verify Your Phone')).toBeNull();
  expect(screen.queryByText(/Bankroll Challenge/)).toBeNull();
  expect(screen.queryByText('Refer A Friend')).toBeNull();
  expect(screen.queryByRole('region', { name: 'Ready For You' })).toBeNull();
});

it('shows both referral rewards without the cashout line or a monthly quota even with older data', async () => {
  const invite = vi.fn();
  page(invite);
  /* The title sits on the card's banner; the card itself is the button. */
  const row = (await screen.findByText('Refer A Friend')).closest('button') as HTMLButtonElement;
  for (const words of [
    'You Get 10 Chips When Each Friend Joins And Verifies Their Phone And Email, Plus 20% Rakeback From Their Play.',
    'Paid Automatically',
    'They Get 25 Chips When They Sign Up And Verify Their Phone Number!',
  ])
    expect(row.textContent).toContain(words);
  expect(row.textContent).not.toMatch(/fees|cash them out|this month|monthly limit/i);
  fireEvent.click(row);
  expect(invite).toHaveBeenCalledOnce();
  expect(mock.rpc).toHaveBeenCalledWith('fn_club_promo_offer_tap', {
    p_club_id: 'club',
    p_offer: 'refer',
  });
});

it('claims only the referral the server named, once per tap', async () => {
  answers.fn_club_promo_ready = () => ({
    data: { ...ready, referral: { ...referral, claim: 'r1' } },
  });
  answers.fn_ca_promo_referral = () => {
    answers.fn_club_promo_ready = () => ({ data: ready });
    return { data: { paid: true, amount: 12 } };
  };
  page();
  const button = await screen.findByText('Claim 10 Chips');
  fireEvent.click(button);
  fireEvent.click(button);
  expect(await screen.findByText('12 Chips Added To Your Club Wallet')).toBeTruthy();
  const claims = mock.rpc.mock.calls.filter(([name]) => name === 'fn_ca_promo_referral');
  expect(claims).toEqual([['fn_ca_promo_referral', { p_club_id: 'club', p_attribution_id: 'r1' }]]);
  expect(screen.queryByText('Claim 10 Chips')).toBeNull();
});

it('asks for the email link and reports a refusal in its own words', async () => {
  answers.fn_club_promo_ready = () => ({ data: { ...ready, verify_email: true } });
  const emailAnswers = [
    { ok: false, json: async () => ({ ok: false, error: 'Too Many Codes' }) },
    { ok: true, json: async () => ({ ok: true, emailMasked: 'd***@x.com' }) },
  ];
  const fetcher = vi.fn(async (input: RequestInfo) => {
    if (String(input).includes('/api/offerwall/feed')) {
      return { ok: true, status: 200, json: async () => ({ offers: [], featured: null }) };
    }
    if (String(input).includes('/api/offerwall/earn-consent')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          diamondsTermsAccepted: true,
          surveyMatchOptIn: false,
          privacyAccepted: true,
          storeSafe: false,
        }),
      };
    }
    return emailAnswers.shift() ?? { ok: true, json: async () => ({ ok: true }) };
  });
  vi.stubGlobal('fetch', fetcher);
  page();
  fireEvent.click(await screen.findByText('Verify Your Email'));
  expect(mock.rpc).toHaveBeenCalledWith('fn_club_promo_offer_tap', {
    p_club_id: 'club',
    p_offer: 'verify_email',
  });
  expect(await screen.findByText('Too Many Codes')).toBeTruthy();
  fireEvent.click(screen.getByText('Verify Your Email'));
  expect(await screen.findByText('Check d***@x.com And Tap The Link Inside')).toBeTruthy();
  vi.unstubAllGlobals();
});

it('tells the inviter where each friend stands and why one did not count', () => {
  const f = (state: string, reason: string | null = null) =>
    ({ id: 'x', name: 'Ann', state, reason }) as Parameters<typeof friendLine>[0];
  expect(friendLine(f('waiting_email'), null)).toBe('Waiting On Email');
  expect(friendLine(f('waiting_phone'), null)).toBe('Waiting On Phone');
  expect(friendLine(f('waiting_join'), null)).toBe('Waiting For Them To Join The Club');
  expect(friendLine(f('not_counted', 'shared_device'), null)).toContain('Same Device');
  expect(friendLine(f('earned'), 'weekly_budget')).toContain("This Week's Rewards Are Used Up");
  expect(friendLine(f('earned'), null)).toContain('Ready To Claim');
  expect(friendLine(f('earned'), 'bankroll_challenge')).toContain('After Your Bankroll Challenge');
  for (const reason of ['blocked', 'not_eligible'])
    expect(friendLine(f('not_counted', reason), null)).not.toBe('Not Counted');
});

it('shows a freeroll with its start, prize and entries, and only open public ones', () => {
  const t = {
    name: 'Free',
    id: 'x',
    status: 'REGISTERING',
    buy_in_amount: 0,
    buy_in_fee: 0,
    current_players: 405,
    max_players: null,
    start_time: '2026-12-22T02:30:00Z',
    guaranteed_prize: 500,
    prize_pool: 0,
  };
  const line = freerollLine(t, Date.parse('2026-12-22T01:00:00Z'));
  for (const words of ['Starts ', '500 Chip Prize Pool', '405 Players Entered'])
    expect(line).toContain(words);
  expect(freerollLine({ ...t, guaranteed_prize: 0 })).not.toContain('Prize');
  const late = Date.parse('2026-12-22T02:35:00Z');
  expect(freerollLine(t, late)).toContain('Starting Soon');
  expect(freerollLine({ ...t, status: 'RUNNING' }, late)).toContain('Running Now, Entry Open');
  expect(freerollLine(t, Date.parse('2026-12-01T01:00:00Z'))).toContain('Dec 2');
  expect(freerollLine({ ...t, start_time: null })).toContain('Start Time To Be Announced');
  expect(openFreeroll(t)).toBe(true);
  for (const change of [
    { buy_in_fee: 1 },
    { buy_in_amount: 1 },
    { status: 'FINISHED' },
    { is_private: true },
    { max_players: 405 },
  ])
    expect(openFreeroll({ ...t, ...change })).toBe(false);
});

it('counts on the lobby button exactly the rewards the page lists, and never a failure', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  answers.fn_club_promo_ready = () => ({
    data: { ...ready, verify_phone: true, verify_email: true, welcome_spin: true },
  });
  const pill = () =>
    render(
      <MemoryRouter>
        <ClubPromotionsPill clubId="club" userId="me" />
      </MemoryRouter>
    );
  pill();
  expect(
    screen
      .getByTestId('club-lobby-promotions-pill')
      .querySelector('.lobby-icon--gift')
      ?.getAttribute('aria-hidden')
  ).toBe('true');
  expect(screen.getByText('View Offers And Bonuses')).toBeTruthy();
  await act(() => vi.advanceTimersByTimeAsync(1600));
  expect(screen.getByText('2 Rewards Ready')).toBeTruthy();
  cleanup();
  page();
  const list = await screen.findByRole('region', { name: 'Ready For You' });
  // The spin is listed here and the phone at the top of the page: two rewards.
  await waitFor(() =>
    expect(within(list).getByRole('heading').textContent).toBe('Ready For You 1')
  );
  expect(
    within(screen.getByRole('region', { name: 'Start Here' })).getByText('Verify Your Phone')
  ).toBeTruthy();
  cleanup();
  // A reward used from the page is gone from the lobby's next count.
  answers.fn_club_promo_ready = () => ({ data: ready });
  recordOfferTap('club', 'welcome_spin');
  pill();
  await act(() => vi.advanceTimersByTimeAsync(1600));
  expect(screen.getByText('View Offers And Bonuses')).toBeTruthy();
  cleanup();
  clearClubPromoReady();
  answers.fn_club_promo_ready = () => ({ error: new Error('down') });
  pill();
  await act(() => vi.advanceTimersByTimeAsync(1600));
  expect(screen.getByText('View Offers And Bonuses')).toBeTruthy();
  vi.useRealTimers();
});

it('shows the controls to the owner only, and refuses a bad amount before sending it', async () => {
  const view = {
    allowed: true,
    enabled: true,
    amount: 10,
    weekly_budget: 1000,
    inviter_monthly_limit: 20,
    wallet: 98339.2,
    paid_this_week: 30,
    referrals_paid: 3,
    chips_paid: 30,
    offers: [{ offer: 'vip', players: 2, taps: 5 }],
  };
  page();
  await screen.findByText('Refer A Friend');
  expect(screen.queryByText(/Referral Controls/)).toBeNull();
  cleanup();
  answers.fn_ca_promo_referral_owner = () => ({ data: view });
  page();
  const amount = await screen.findByLabelText('Chips Per Friend');
  expect(screen.queryByLabelText('Friends Per Player Each Month')).toBeNull();
  expect(screen.getByText('2 Players, 5 Taps')).toBeTruthy();
  fireEvent.change(amount, { target: { value: '5000' } });
  fireEvent.click(screen.getByText('Save Settings'));
  expect(await screen.findByText('Chips Per Friend Must Be From 1 To 100')).toBeTruthy();
  const writes = () =>
    mock.rpc.mock.calls.filter(([n, a]) => n === 'fn_ca_promo_referral_owner' && a.p_changes);
  expect(writes()).toHaveLength(0);
  fireEvent.click(screen.getByText('Paused'));
  await waitFor(() => expect(writes()).toHaveLength(1));
  expect(writes()[0][1]).toEqual({ p_changes: { enabled: false } });
  // The switch does not throw away what the owner was typing.
  await screen.findByText('Referral Reward Is Paused');
  expect((amount as HTMLInputElement).value).toBe('5000');
  expect(draftProblem({ amount: '10', weekly_budget: '' })).toBeTruthy();
  expect(draftProblem({ amount: '10', weekly_budget: '0' })).toBeNull();
});

it('says a refused claim was not paid, and calls only an unreadable answer unconfirmed', () => {
  expect(claimNotice({ paid: false, reason: 'frozen' }).words).toContain('Not Paid Yet');
  expect(claimNotice({ paid: false, reason: 'weekly_budget' }).words).toContain('Used Up');
  expect(claimNotice({ paid: true, replayed: true })).toEqual({
    paid: true,
    words: 'Reward Already Paid',
  });
  expect(claimNotice(null).words).toContain('Unconfirmed');
});

it('lists Earn Diamonds offers as Micro Tasks and counts them on the page summary', async () => {
  const onSummary = vi.fn();
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo) => {
      const url = String(input);
      if (url.includes('/api/offerwall/feed')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            featured: {
              id: 'smarter:survey',
              provider: 'smarter',
              title: 'Smarter.Poker Player Survey',
              image: 'https://smarter.poker/survey.webp',
              category: 'surveys',
              payoutDiamonds: 1000,
              estimatedMinutes: 8,
              clickUrl: '/hub/player-survey',
              featured: true,
            },
            offers: [
              {
                id: 'offery:vid-1',
                provider: 'offery',
                title: 'Watch A Clip',
                image: 'https://cdn.example/clip.webp',
                category: 'videos',
                payoutDiamonds: 40,
                estimatedMinutes: 2,
                clickUrl: 'https://offery.io/click/key/vid-1/user',
              },
              {
                id: 'offery:done',
                title: 'Already Finished',
                payoutDiamonds: 10,
                completed: true,
                clickUrl: '/hub/player-survey',
              },
              {
                id: 'offery:blocked',
                title: 'Blocked Deposit',
                payoutDiamonds: 10,
                blocked: true,
                clickUrl: '/hub/player-survey',
              },
            ],
          }),
        };
      }
      if (url.includes('/api/offerwall/earn-consent')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            diamondsTermsAccepted: true,
            surveyMatchOptIn: false,
            privacyAccepted: true,
            storeSafe: false,
          }),
        };
      }
      return { ok: true, status: 200, json: async () => ({ ok: true }) };
    })
  );
  render(
    <MemoryRouter>
      <ClubPromotions
        clubId="club"
        userId="me"
        triviaHref="/trivia"
        onInvite={vi.fn()}
        tracked
        onTournament={vi.fn()}
        onSummary={onSummary}
        view="micro"
      />
    </MemoryRouter>
  );
  const section = await screen.findByRole('region', { name: 'Micro Tasks' });
  // The section is drawn before its offers arrive, so wait for the cards.
  await waitFor(() =>
    expect(section.querySelectorAll('.micro-task-card').length).toBeGreaterThanOrEqual(2)
  );
  const cards = Array.from(section.querySelectorAll('.micro-task-card'));
  expect(cards[0].textContent).toContain('Smarter.Poker Player Survey');
  expect(cards[0].textContent).toContain('1,000 Diamonds');
  expect(cards[0].textContent).toContain('Surveys');
  expect(cards[0].textContent).toContain('8 Min');
  expect(within(section).getByText('Watch A Clip')).toBeTruthy();
  expect(within(section).queryByText('Already Finished')).toBeNull();
  expect(within(section).queryByText('Blocked Deposit')).toBeNull();
  await waitFor(() =>
    expect(onSummary).toHaveBeenCalledWith(expect.objectContaining({ micro: 2 }))
  );
});

it('tells the owner when their controls could not be read, and reads them again', async () => {
  answers.fn_ca_promo_referral_owner = () => ({ error: new Error('down') });
  page();
  expect(await screen.findByText('Some Offers Could Not Be Checked')).toBeTruthy();
  answers.fn_ca_promo_referral_owner = () => ({ data: { allowed: false } });
  fireEvent.click(
    within(screen.getByRole('region', { name: 'More Ways To Earn' })).getByText('Try Again')
  );
  await waitFor(() => expect(screen.queryByText('Some Offers Could Not Be Checked')).toBeNull());
});

it('opens a native SMS draft without creating a platform request', async () => {
  answers.fn_my_first_deposit_request = () => ({ data: { can_request: true } });
  answers.fn_club_promo_ready = () => ({
    data: {
      ...ready,
      campaigns: [
        {
          id: 'dep',
          kind: 'deposit_match',
          title: 'First Deposit Bonus',
          state: 'deposit',
          match_percent: 25,
          max_bonus: 250,
          contact_phone: '+17085550100',
        },
      ],
    },
  });
  page();
  const link = await screen.findByRole('link', { name: /Text To Deposit/ });
  expect(link.getAttribute('href')).toMatch(/^sms:\+17085550100/);
  // True means nothing on the press stopped the link from opening.
  expect(fireEvent.click(link)).toBe(true);
  expect(mock.rpc.mock.calls.map(([name]) => name)).not.toContain('fn_club_promo_deposit_request');
  // A computer with no messages app does nothing with the link, so the page says it.
  expect(await screen.findByText(/Text 708-555-0100 From Your Phone/)).toBeTruthy();
});

it('keeps the tasks on screen when a refresh of them fails', async () => {
  let up = true;
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => ({
      ok: up,
      status: up ? 200 : 503,
      json: async () =>
        up
          ? {
              offers: [
                {
                  id: 'offery:1',
                  provider: 'offery',
                  title: 'Watch A Clip',
                  category: 'videos',
                  payoutDiamonds: 40,
                  clickUrl: 'https://offery.io/click/1',
                },
              ],
            }
          : { error: 'SESSION_CHECK_UNAVAILABLE' },
    }))
  );
  render(
    <MemoryRouter>
      <ClubPromotions
        clubId="club"
        userId="me"
        triviaHref={null}
        onInvite={vi.fn()}
        tracked
        onTournament={vi.fn()}
        view="micro"
      />
    </MemoryRouter>
  );
  await screen.findByText('Watch A Clip');
  up = false;
  await act(async () => {
    await mock.refresh!();
  });
  expect(screen.getByText('Watch A Clip')).toBeTruthy();
  expect(document.body.textContent).not.toContain('SESSION_CHECK_UNAVAILABLE');
});

it('reads only the unread count in the lobby and on the player side, then opens requests in Owner Tools', async () => {
  answers.fn_ca_promo_referral_owner = () => ({
    data: { allowed: true, enabled: true, amount: 10, weekly_budget: 1000, offers: [] },
  });
  answers.fn_manage_deposit_requests = () => ({
    data: { allowed: true, unread: 2, actor_id: 'me', scope: 'club', waiting: 2, requests: [] },
  });
  const actions = () =>
    mock.rpc.mock.calls
      .filter(([name]) => name === 'fn_manage_deposit_requests')
      .map(([, a]) => a.p_action);
  render(
    <MemoryRouter>
      <ClubPromotionsPill clubId="club" userId="me" />
    </MemoryRouter>
  );
  await screen.findByLabelText('2 Unread Deposit Requests');
  expect(actions()).toEqual(['count']);
  cleanup();
  page();
  const badge = await screen.findByLabelText('2 Unread Deposit Requests');
  expect(actions()).toEqual(['count', 'count']);
  expect(screen.queryByText('Deposit Requests')).toBeNull();
  fireEvent.click(badge.closest('button')!);
  await screen.findByRole('region', { name: 'Deposit Requests' });
  expect(actions()).toEqual(['count', 'count', 'read']);
  fireEvent.click(screen.getByRole('button', { name: 'Player Page' }));
  await screen.findByLabelText('2 Unread Deposit Requests');
  expect(screen.queryByText('Deposit Requests')).toBeNull();
  expect(actions()).toEqual(['count', 'count', 'read', 'count']);
});
