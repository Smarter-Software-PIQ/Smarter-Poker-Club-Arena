/**
 * Dan, 2026-12-25: "THINK OF EVERYTHING THAT WOULD MAKE THIS EASIER FOR A PLAYER
 * TO USE AND DO AND FIND THINGS." The Micro Tasks opened on a 12,000 Diamond
 * trading account under five rows of controls, and a player whose Diamonds were
 * on hold saw nothing at all.
 *
 * And, of the first version of this: "CLEAN UP THE FILTER BAR FOR THE MICRO TASKS AND
 * MAKE IT AS EASY AND SIMPLE TO USE AS POSSIBLE. YOU NEED TO ADD MORE DESCRIPTIONS TO
 * ALL THE IMAGES SO USERS ACTUALLY UNDERSTAND WHAT THEY NEED TO DO FOR EACH MICRO TASK
 * WITHOUT CLICKING AND OPENING IT UP."
 */
import { readFileSync } from 'node:fs';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const mock = vi.hoisted(() => ({ rpc: vi.fn(), native: false }));
vi.mock('../src/lib/appBase', async (real) => ({
  ...(await real<typeof import('../src/lib/appBase')>()),
  get IS_NATIVE_BUILD() {
    return mock.native;
  },
}));
vi.mock('../src/lib/supabase', () => {
  const chain: Record<string, unknown> = {};
  for (const step of ['select', 'eq', 'order', 'limit', 'in', 'or']) chain[step] = () => chain;
  chain.maybeSingle = async () => ({ data: { union_id: null }, error: null });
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
vi.mock('../src/hooks/useVisibilityRefresh', () => ({ useVisibilityRefresh: () => {} }));
vi.mock('../src/hooks/useVipMenuOffer', () => ({
  useVipMenuOffer: () => ({ offer: null, localVip: false }),
}));
vi.mock('../src/hooks/useClubPromoNumbers', () => ({ useClubPromoNumbers: () => ({}) }));
vi.mock('../src/core/MasterBus', () => ({ masterBus: { emit: vi.fn() } }));
vi.mock('../src/utils/errorReporter', () => ({ reportError: vi.fn() }));

import { useState } from 'react';
import ClubPromotions, { type PromoView } from '../src/components/lobby/ClubPromotions';
import AccountMicroTasks from '../src/components/lobby/AccountMicroTasks';
import MicroTasksMenu from '../src/components/lobby/MicroTasksMenu';
import { masterBus } from '../src/core/MasterBus';
import { clearClubPromoReady } from '../src/lib/clubPromoReady';
import {
  firstPayoutLine,
  goalLine,
  launchPartnerMicroTask,
  readEarnFeedBundle,
  readSavedMicroTaskIds,
  recentPayoutLine,
  visibleStarters,
  type EarnFeedState,
} from '../src/lib/earnDiamondsFeed';

const offer = (id: string, title: string, payoutDiamonds: number, more: object = {}) => ({
  id: `ogads:${id}`,
  provider: 'ogads',
  title,
  payoutDiamonds,
  category: 'games',
  clickUrl: `https://x.example/${id}`,
  effort: 'easy',
  firstPayout: null,
  warnings: [],
  moneyTask: false,
  holdDays: null,
  deviceMatch: true,
  ...more,
});
const weatherSteps = [
  'Install Weather Now And Open It On Your iPhone',
  'Allow Notifications',
  'Use It For 30 Seconds',
];
const easy = offer('easy', 'Weather Now', 40, { category: 'app-installs', toDo: weatherSteps });
const quiz = offer('quiz', 'Quick Quiz', 30, { category: 'quizzes' });
const game = offer('game', 'Harbor Merge', 480, {
  effort: 'medium',
  firstPayout: { title: 'Reach Level 5', diamonds: 40 },
  warnings: ['New Users Only'],
});
const trade = offer('trade', 'Open A Trading Account', 12000, {
  effort: 'long',
  moneyTask: true,
  holdDays: 7,
  category: 'signups',
  warnings: ['Deposit Needed', 'Trading Or Investing'],
});
const other = offer('other', 'Desert Rally', 90, { deviceMatch: false });
const payload = {
  offers: [easy, quiz, game, trade, other],
  starters: ['ogads:easy', 'ogads:quiz'],
  goal: { label: 'A Diamond Spin', target: 25, have: 10, need: 15, offerIds: ['ogads:game'] },
  recentPayouts: [{ name: 'Ri***t', diamonds: 10, at: new Date().toISOString() }],
};
const state = (more: object = {}): EarnFeedState => ({
  status: 'ready',
  ...readEarnFeedBundle({ ...payload, ...more }),
  error: '',
});
const menu = (feed: EarnFeedState) =>
  render(
    <MemoryRouter>
      <MicroTasksMenu userId="me" feed={feed} onRefresh={vi.fn()} />
    </MemoryRouter>
  );
const titles = () =>
  Array.from(document.querySelectorAll('.micro-task-card__title')).map((el) => el.textContent);
const cardOf = (title: string) =>
  screen
    .getByText(title, { selector: '.micro-task-card__title' })
    .closest('.micro-task-card') as HTMLElement;
const keys = () =>
  within(screen.getByRole('group', { name: 'Choose Tasks' })).getAllByRole('button');
const lit = () => keys().filter((key) => key.getAttribute('aria-pressed') === 'true');
const press = (name: string) =>
  fireEvent.click(keys().find((key) => key.textContent === name) as HTMLElement);

const ready = {
  verify_phone: false,
  verify_email: false,
  welcome_spin: false,
  bonus_spin: false,
  bankroll_challenge: true,
  referral: null,
  campaigns: [] as object[],
  failed: [],
};
let promo: Record<string, unknown>;
let posts: { path: string; body: Record<string, unknown> }[];
let answer: (path: string) => { status: number; body: unknown };

beforeEach(() => {
  const settings = (
    window as Window & { happyDOM?: { settings: { disableIframePageLoading: boolean } } }
  ).happyDOM?.settings;
  if (settings) settings.disableIframePageLoading = true;
  localStorage.clear();
  clearClubPromoReady();
  mock.native = false;
  promo = ready;
  posts = [];
  answer = () => ({ status: 200, body: { ok: true } });
  mock.rpc.mockReset();
  mock.rpc.mockImplementation(async (name: string) => ({
    data: name === 'fn_club_promo_ready' ? promo : null,
    error: null,
  }));
  vi.stubGlobal(
    'fetch',
    vi.fn(async (path: string, init?: RequestInit) => {
      if (String(path).startsWith('/api/offerwall/earn-consent')) {
        if (init?.body) posts.push({ path: String(path), body: JSON.parse(String(init.body)) });
        return new Response(
          JSON.stringify({
            diamondsTermsAccepted: true,
            surveyMatchOptIn: false,
            privacyAccepted: true,
            storeSafe: false,
          })
        );
      }
      if (init?.method !== 'POST') return new Response(JSON.stringify(payload));
      const posted = JSON.parse(String(init.body)) as Record<string, unknown>;
      // Card views are counted separately; these cases watch starts, saves and help.
      if (posted.event !== 'view') posts.push({ path, body: posted });
      const { status, body } = answer(path);
      return new Response(JSON.stringify(body), { status });
    })
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const seen = vi.fn();
const summary = vi.fn();
function Page({ start = 'all' }: { start?: PromoView }) {
  const [view, setView] = useState<PromoView>(start);
  return (
    <MemoryRouter>
      <ClubPromotions
        clubId="club"
        userId="me"
        triviaHref="/trivia"
        onInvite={vi.fn()}
        tracked={false}
        onTournament={vi.fn()}
        onSummary={summary}
        view={view}
        onView={(next) => {
          seen(next);
          setView(next);
        }}
      />
    </MemoryRouter>
  );
}

it('chooses tasks with one row of keys, Easy first, and nothing else', () => {
  menu(state());
  expect(keys().map((key) => key.textContent)).toEqual(['Easy', 'Highest Pay', 'Games', 'Surveys']);
  expect(lit().map((key) => key.textContent)).toEqual(['Easy']);
  expect(titles()).toEqual(['Weather Now', 'Quick Quiz']);
  press('Highest Pay');
  expect(titles()).toEqual(['Open A Trading Account', 'Harbor Merge', 'Weather Now', 'Quick Quiz']);
  press('Games');
  expect(titles()).toEqual(['Harbor Merge']);
  const sort = screen.getByRole('combobox', { name: 'Sort By' });
  fireEvent.change(sort, { target: { value: 'time' } });
  press('Highest Pay');
  fireEvent.change(sort, { target: { value: 'name' } });
  expect(titles()).toEqual(['Harbor Merge', 'Open A Trading Account', 'Quick Quiz', 'Weather Now']);
  press('Games');
  expect((sort as HTMLSelectElement).value).toBe('time');
  expect(screen.getAllByRole('searchbox')).toHaveLength(1);
  for (const role of ['radio', 'tablist']) expect(screen.queryAllByRole(role)).toHaveLength(0);
  expect(screen.queryByRole('button', { name: /Filter|My Device|Layout|Sort/ })).toBeNull();
  expect(screen.queryByRole('region', { name: 'Start Here' })).toBeNull();
  expect(screen.queryByText(/All Tasks|\d Micro Tasks/)).toBeNull();
});

it('offers no Easy key when the server has not said how much work a task is', () => {
  menu(state({ offers: payload.offers.map(({ effort: _effort, ...rest }) => rest), starters: [] }));
  expect(keys().map((key) => key.textContent)).toEqual(['Highest Pay', 'Games', 'Surveys']);
  expect(lit().map((key) => key.textContent)).toEqual(['Highest Pay']);
  expect(titles()[0]).toBe('Open A Trading Account');
});

// 2026-12-27: no reviewed partner task was easy, so a phone opened on our survey alone
// while seventeen other tasks stood under the next key.
it('never opens on Easy when it holds nothing but our own survey', () => {
  const survey = offer('survey', 'Player Survey', 1000, {
    id: 'smarterpoker:player-survey',
    provider: 'smarterpoker',
    category: 'surveys',
    featured: true,
  });
  const awayEasy = offer('away', 'Easy On Another Phone', 20, { deviceMatch: false });
  menu(state({ offers: [survey, game, trade, awayEasy], starters: [] }));
  expect(lit().map((key) => key.textContent)).toEqual(['Highest Pay']);
  // The survey still leads the page that opens.
  expect(titles()).toEqual(['Player Survey', 'Open A Trading Account', 'Harbor Merge']);
  press('Easy');
  expect(titles()).toEqual(['Player Survey']);
  // Pressed, Highest Pay is by pay alone.
  press('Highest Pay');
  expect(titles()).toEqual(['Open A Trading Account', 'Player Survey', 'Harbor Merge']);
  cleanup();
  menu(state({ offers: [survey, game, easy], starters: [] }));
  expect(lit().map((key) => key.textContent)).toEqual(['Easy']);
  expect(titles()).toEqual(['Player Survey', 'Weather Now']);
});

it('says when a key has nothing in it, with the way on', () => {
  menu(state());
  press('Surveys');
  expect(titles()).toEqual([]);
  expect(screen.getByText('No Surveys Right Now')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'See Highest Pay' }));
  expect(titles()).toHaveLength(4);
});

it('searches every task whichever key is lit, and a key ends the search', () => {
  menu(state());
  const box = screen.getByRole('searchbox') as HTMLInputElement;
  fireEvent.change(box, { target: { value: 'harbor' } });
  expect(titles()).toEqual(['Harbor Merge']);
  expect(lit()).toEqual([]);
  press('Easy');
  expect(box.value).toBe('');
  expect(titles()).toEqual(['Weather Now', 'Quick Quiz']);
});

it('stops suggesting a first task once a task has paid', () => {
  const done = { id: 'ogads:9', provider: 'ogads', title: 'Done', diamonds: 5 };
  expect(visibleStarters(state())).toHaveLength(2);
  expect(visibleStarters(state({ completed: [{ ...done, stage: 'paid' }] }))).toEqual([]);
  expect(visibleStarters(state({ completed: [{ ...done, stage: 'not_paid' }] }))).toHaveLength(2);
});

it('says on the card, in full, what to do, what it pays and what to know', async () => {
  const words = 'Reach Level 5 In Harbor Merge. '.repeat(12).trim();
  menu(state({ offers: [easy, quiz, { ...game, description: words }, trade, other] }));
  const steps = within(cardOf('Weather Now')).getByRole('list');
  expect(
    within(steps)
      .getAllByRole('listitem')
      .map((li) => li.textContent)
  ).toEqual(weatherSteps);
  expect(cardOf('Weather Now').textContent).toContain('What You Do');
  expect(cardOf('Weather Now').textContent).toContain(
    'Get Paid: 40 Diamonds When The Partner Confirms'
  );
  expect(within(cardOf('Weather Now')).getByText('Start')).toBeTruthy();
  // The same steps head the open task.
  fireEvent.click(cardOf('Weather Now'));
  const dialog = await screen.findByRole('dialog', { name: 'Weather Now' });
  expect(within(dialog).getByText(weatherSteps[0])).toBeTruthy();
  fireEvent.keyDown(document, { key: 'Escape' });

  press('Highest Pay');
  const harbor = cardOf('Harbor Merge').textContent;
  // No steps from the server: the partner's own words, none of them cut.
  for (const said of [words, 'Medium', 'First Payout: 40 Diamonds At Level 5', 'New Users Only'])
    expect(harbor).toContain(said);
  expect(harbor).not.toContain('What You Do');
  const big = cardOf('Open A Trading Account').textContent;
  for (const words of [
    'Long Haul',
    'Deposit Needed',
    'Trading Or Investing',
    'Large Reward: Arrives After A 7 Day Check',
  ])
    expect(big).toContain(words);
  // Unknown is silence.
  expect(cardOf('Weather Now').textContent).not.toMatch(/First Payout|Large Reward/);
  expect(
    firstPayoutLine({ firstPayout: { title: 'Open Once', diamonds: 40 }, payoutDiamonds: 40 })
  ).toBeNull();
});

it('never cuts a title or a step on the card', () => {
  const css = ['ClubPromotions', 'MicroTasksGuide']
    .map((name) => readFileSync(`src/components/lobby/${name}.css`, 'utf8'))
    .join('\n');
  const rules = [...css.matchAll(/[^{}]*\.micro-(?:task-card__title|steps)[^{}]*\{([^}]*)\}/g)];
  expect(rules.length).toBeGreaterThan(2);
  for (const [rule] of rules)
    expect(rule).not.toMatch(/nowrap|ellipsis|line-clamp|overflow:\s*hidden/);
});

it('leaves out what this device cannot do, and says so with a way to see it', () => {
  menu(state());
  press('Games');
  expect(titles()).not.toContain('Desert Rally');
  fireEvent.click(screen.getByRole('button', { name: 'Show 1 Task For Other Devices' }));
  expect(titles()).toContain('Desert Rally');
  expect(screen.queryByRole('button', { name: /For Other Devices/ })).toBeNull();
});

const held = {
  offerId: 'big',
  provider: 'mylead',
  title: 'City Tycoon',
  payoutDiamonds: 9000,
  clickUrl: 'https://x.example/big',
  startedAt: new Date().toISOString(),
  canClaimMissing: false,
  stage: 'held',
  stageNote: 'Your 9,000 Diamonds Arrive January 1',
  releaseAt: '2027-01-01T18:00:00Z',
};
const steps = ['A', 'B', 'C', 'D', 'E', 'F'].map((title, i) => ({
  id: `s${i}`,
  title,
  diamonds: 5,
}));

it('answers Where Are My Diamonds for every started and finished task', () => {
  menu(
    state({
      inProgress: [
        held,
        {
          ...held,
          offerId: 'steps',
          title: 'Kingdom',
          stage: 'started',
          stageNote: 'Next Step Pays 5 Diamonds',
          releaseAt: null,
          milestones: steps,
          paidMilestonesCount: 2,
        },
      ],
      completed: [
        {
          id: 'a:1',
          provider: 'a',
          title: 'Taken Back',
          diamonds: 70,
          stage: 'reversed',
          stageNote: 'The Partner Took This Back',
        },
        { id: 'a:2', provider: 'a', title: 'Came In', diamonds: 30, stage: 'paid' },
      ],
    })
  );
  // These tabs are only there for a player who has started something.
  expect(screen.getByRole('tablist', { name: 'Where Are My Diamonds?' })).toBeTruthy();
  fireEvent.click(screen.getByRole('tab', { name: 'In Progress (2)' }));
  const waiting = within(screen.getByRole('article', { name: 'City Tycoon' }));
  expect(waiting.getByText('Held Until January 1')).toBeTruthy();
  expect(waiting.getByText('Your 9,000 Diamonds Arrive January 1')).toBeTruthy();
  // Nothing is left to do on a held task but wait or ask.
  expect(waiting.queryByRole('button', { name: 'Continue' })).toBeNull();
  const going = within(screen.getByRole('article', { name: 'Kingdom' }));
  expect(going.getByText('2 Of 6 Steps Paid')).toBeTruthy();
  fireEvent.click(going.getByRole('button', { name: 'Continue' }));
  expect(screen.getByRole('dialog', { name: 'Kingdom' })).toBeTruthy();
  fireEvent.keyDown(document, { key: 'Escape' });
  fireEvent.click(screen.getByRole('tab', { name: 'Completed (2)' }));
  expect(screen.getByRole('article', { name: 'Taken Back' }).textContent).not.toContain('+70');
  expect(screen.getByRole('article', { name: 'Came In' }).textContent).toContain('+30 Diamonds');
});

it('sends a help request about one task and says what happened in words', async () => {
  menu(state({ inProgress: [held] }));
  fireEvent.click(screen.getByRole('tab', { name: /In Progress/ }));
  fireEvent.click(screen.getByRole('button', { name: 'Need Help?' }));
  expect(posts).toEqual([]);
  fireEvent.change(screen.getByLabelText('What Went Wrong? (Optional)'), {
    target: { value: 'Level 20 is done' },
  });
  answer = () => ({ status: 503, body: { error: 'TICKET_STORE_DOWN' } });
  fireEvent.click(screen.getByRole('button', { name: 'Send Help Request' }));
  expect((await screen.findByRole('alert')).textContent).toContain('Was Not Sent');
  expect(document.body.textContent).not.toContain('TICKET_STORE_DOWN');
  answer = () => ({ status: 200, body: { ok: true, ticket: 'HT-1042' } });
  fireEvent.click(screen.getByRole('button', { name: 'Send Help Request' }));
  expect(await screen.findByText(/Your Ticket Is HT-1042/)).toBeTruthy();
  expect(posts.at(-1)).toEqual({
    path: '/api/offerwall/help',
    body: { provider: 'mylead', offerId: 'big', note: 'Level 20 is done' },
  });
});

it('keeps saves on the account, hands this device over once, and survives a lost server', async () => {
  localStorage.setItem('sp_micro_tasks_saved_me', JSON.stringify(['ogads:game']));
  const first = menu(state({ saved: ['ogads:easy'] }));
  press('Highest Pay');
  await waitFor(() => expect(posts).toHaveLength(1));
  expect(posts[0]).toEqual({
    path: '/api/offerwall/saved',
    body: { offerId: 'ogads:game', saved: true },
  });
  expect(screen.getByRole('button', { name: 'Remove Weather Now From Saved' })).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Remove Harbor Merge From Saved' })).toBeTruthy();
  press('Saved');
  expect(titles().sort()).toEqual(['Harbor Merge', 'Weather Now']);
  first.unmount();

  // Unsaved on another device since: this device's old copy must not bring it back.
  const again = menu(state({ saved: ['ogads:easy'] }));
  press('Highest Pay');
  await act(async () => undefined);
  expect(posts).toHaveLength(1);
  expect(screen.getByRole('button', { name: 'Save Harbor Merge' })).toBeTruthy();

  answer = () => ({ status: 503, body: {} });
  fireEvent.click(screen.getByRole('button', { name: 'Save Quick Quiz' }));
  await waitFor(() => expect(posts).toHaveLength(2));
  expect(readSavedMicroTaskIds('me')).toContain('ogads:quiz');
  again.unmount();
  answer = () => ({ status: 200, body: { ok: true } });
  menu(state({ saved: ['ogads:easy'] }));
  expect(screen.getByRole('button', { name: 'Remove Quick Quiz From Saved' })).toBeTruthy();
  await waitFor(() => expect(posts).toHaveLength(3));
  expect(posts[2].body).toEqual({ offerId: 'ogads:quiz', saved: true });
});

it('explains itself only when asked', async () => {
  withSurvey();
  render(<Page start="micro" />);
  const how = await screen.findByRole('button', { name: 'How It Works And Survey Settings' });
  expect(how.textContent).toBe('?');
  const survey = /Match Partner Surveys To My Profile/;
  expect(screen.queryByText(survey)).toBeNull();
  expect(screen.queryByRole('region', { name: 'How It Works' })).toBeNull();
  fireEvent.click(how);
  expect(await screen.findByText(survey)).toBeTruthy();
  const guide = screen.getByLabelText('Geeves Explains Micro Tasks');
  expect(guide.getAttribute('src')).toContain('micro-tasks-geeves.mp4');
  expect(guide.querySelector('track[kind="captions"]')).toBeTruthy();
  expect(screen.getByRole('region', { name: 'How It Works' }).textContent).toMatch(
    /Pick A Task.*Finish It.*Get Paid/
  );
  fireEvent.click(how);
  expect(screen.queryByText(survey)).toBeNull();
  expect(screen.queryByRole('region', { name: 'How It Works' })).toBeNull();
});

it('hides spin goals and other players’ payouts even with populated data', () => {
  const view = menu(state());
  expect(screen.queryByText(/Diamond Spin/)).toBeNull();
  expect(screen.queryByText(/Just Earned/)).toBeNull();
  view.unmount();
  menu(state({ goal: null, recentPayouts: [] }));
  expect(document.body.textContent).not.toContain('You Are');
  expect(document.body.textContent).not.toMatch(/Earned \d/);
  // "Just" is only true for a day.
  expect(
    recentPayoutLine(
      [{ name: 'Ann', diamonds: 1, at: '2026-12-01T18:00:00Z' }],
      Date.parse('2026-12-20T18:00:00Z')
    )
  ).toBe('Ann Earned 1 Diamond On December 1');
  expect(goalLine({ label: 'Diamond Spin', target: 25, have: 24, need: 1, offerIds: [] })).toBe(
    'You Are 1 Diamond From A Diamond Spin'
  );
});

const claim = { id: 'c1', kind: 'chip_drop', title: 'Midnight Drop', state: 'open', reward: 5 };
const survey = offer('survey', 'Smarter.Poker Player Survey', 1000, {
  id: 'smarterpoker:player-survey',
  provider: 'smarterpoker',
  category: 'surveys',
  clickUrl: '/hub/player-survey',
  featured: true,
});
const withSurvey = () =>
  vi.stubGlobal(
    'fetch',
    vi.fn(async (path: string, init?: RequestInit) => {
      if (init?.method === 'POST') {
        const body = JSON.parse(String(init.body)) as Record<string, unknown>;
        if (body.event !== 'view') posts.push({ path, body });
      }
      return new Response(JSON.stringify({ ...payload, featured: survey }));
    })
  );

it("leaves a club page in Dan's order, with no card of its own on top", async () => {
  promo = { ...ready, welcome_spin: true, campaigns: [claim] };
  render(<Page />);
  const mine = within(await screen.findByRole('region', { name: 'Ready For You' }));
  expect(await mine.findByText('Midnight Drop')).toBeTruthy();
  expect(mine.getByText('Free Diamond Spin')).toBeTruthy();
  expect(screen.queryByRole('region', { name: 'Best For You Now' })).toBeNull();
  expect(screen.queryByText('Weather Now')).toBeNull();
});

it("has no Start Here but the club page's own", async () => {
  withSurvey();
  promo = { ...ready, verify_phone: true };
  render(<Page />);
  // The club's own first promos (Dan, 2026-12-25).
  const club = await screen.findAllByRole('region', { name: 'Start Here' });
  expect(club).toHaveLength(1);
  expect(within(club[0]).getByText('Verify Your Phone')).toBeTruthy();
  fireEvent.click(screen.getByText('Micro Tasks', { selector: '.promo-card__name' }));
  await screen.findByRole('region', { name: 'Micro Tasks' });
  expect(screen.queryByRole('region', { name: 'Start Here' })).toBeNull();
});

it('opens our own survey from its card with its start sent', async () => {
  withSurvey();
  document.body.setAttribute('data-ca-live-tables', '1');
  try {
    render(<Page />);
    fireEvent.click(
      await screen.findByText('Smarter.Poker Player Survey', { selector: '.promo-card__name' })
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Launch Task' }));
    expect(masterBus.emit).not.toHaveBeenCalledWith('OPEN_HUB_TAB', expect.anything());
    await waitFor(() =>
      expect(document.querySelector('iframe')?.getAttribute('src')).toBe('/hub/player-survey')
    );
    await waitFor(() =>
      expect(posts).toContainEqual({
        path: '/api/offerwall/activity',
        body: expect.objectContaining({ offerId: 'smarterpoker:player-survey', event: 'start' }),
      })
    );
  } finally {
    document.body.removeAttribute('data-ca-live-tables');
  }
});

it('finds every card on the page by its name, from one box', async () => {
  withSurvey();
  promo = {
    ...ready,
    bonus_spin: true,
    verify_phone: true,
    verify_email: true,
    campaigns: [claim],
  };
  const view = render(<Page />);
  const box = (await screen.findByLabelText(
    'Search Promos, Free Events And Tasks'
  )) as HTMLInputElement;
  const names = Array.from(document.querySelectorAll('.promo-card__name')).map(
    (el) => el.textContent!
  );
  for (const name of ['Verify Your Phone', 'Smarter.Poker Player Survey', 'Midnight Drop'])
    expect(names).toContain(name);
  for (const name of names.filter((n) => n !== 'Micro Tasks')) {
    fireEvent.change(box, { target: { value: name } });
    const hit = within(screen.getByRole('list', { name: 'Search Results' })).getAllByRole(
      'button'
    )[0];
    expect(hit.textContent).toContain(name);
    fireEvent.click(hit);
    expect(box.value).toBe('');
    expect(document.activeElement?.textContent).toContain(name);
  }
  fireEvent.change(box, { target: { value: 'harbor' } });
  fireEvent.click(screen.getByRole('button', { name: /Harbor Merge/ }));
  await waitFor(() => expect(titles()).toEqual(['Harbor Merge']));
  // Still one search box, and from here it still reaches a promo in another view.
  expect(
    [...document.querySelectorAll('input')].filter((input) => input.type !== 'checkbox')
  ).toHaveLength(1);
  fireEvent.change(box, { target: { value: 'weekly rake' } });
  fireEvent.click(screen.getByRole('button', { name: /Weekly Rakeback/ }));
  await waitFor(() => expect(seen).toHaveBeenLastCalledWith('all'));
  await waitFor(() => expect(document.activeElement?.textContent).toContain('Weekly Rakeback'));
  view.unmount();
});

it('reads the store-safe feed in an app store build and hides install offers', async () => {
  mock.native = true;
  render(<Page />);
  await screen.findByText('Weekly Rakeback');
  await waitFor(() => expect(fetch).toHaveBeenCalled());
  const feedCall = vi
    .mocked(fetch)
    .mock.calls.find(([path]) => String(path).startsWith('/api/offerwall/feed'));
  expect(feedCall?.[0]).toBe('/api/offerwall/feed');
  expect((feedCall?.[1] as RequestInit | undefined)?.headers).toMatchObject({
    'X-Smarter-Native-App': '1',
  });
  fireEvent.click(screen.getByText('Micro Tasks', { selector: '.promo-card__name' }));
  expect(await screen.findByText('Quick Quiz')).toBeTruthy();
  expect(screen.queryByText('Weather Now')).toBeNull();
  expect(screen.queryByText('Harbor Merge')).toBeNull();
});

it('opens the tasks to a player with no club, and asks no club for anything', async () => {
  const count = vi.fn();
  function NoClub() {
    const [view, setView] = useState<PromoView>('all');
    return (
      <MemoryRouter>
        <AccountMicroTasks userId="me" view={view} onView={setView} onCount={count} />
      </MemoryRouter>
    );
  }
  render(<NoClub />);
  const best = within(await screen.findByRole('region', { name: 'Best For You Now' }));
  expect(best.getByText('Weather Now')).toBeTruthy();
  // The first task says what to do here too.
  for (const step of weatherSteps) expect(best.getByText(step)).toBeTruthy();
  // Told in an effect after the list is drawn, so it is waited for.
  await waitFor(() => expect(count).toHaveBeenLastCalledWith(5));
  fireEvent.click(best.getByText('Micro Tasks'));
  const tasks = within(await screen.findByRole('region', { name: 'Micro Tasks' }));
  press('Games');
  expect(tasks.getByText('Harbor Merge')).toBeTruthy();
  expect(mock.rpc).not.toHaveBeenCalled();
});

it('never says a player with no club has zero tasks when they could not be read', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response('{}', { status: 503 }))
  );
  const count = vi.fn();
  render(
    <MemoryRouter>
      <AccountMicroTasks userId="me" view="micro" onView={vi.fn()} onCount={count} />
    </MemoryRouter>
  );
  expect(await screen.findByRole('button', { name: 'Try Again' })).toBeTruthy();
  expect(count).not.toHaveBeenCalled();
});

it('tells the club page the tasks were not read, not that there are none', async () => {
  summary.mockClear();
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response('{}', { status: 503 }))
  );
  render(<Page />);
  await waitFor(() => expect(summary).toHaveBeenCalled());
  expect(summary.mock.calls.map(([told]) => told.micro)).not.toContain(0);
  expect(summary.mock.lastCall![0].micro).toBeNull();
});

it('opens a partner task only once its start is on record', async () => {
  const task = state().offers.find((o) => o.id === 'ogads:game')!;
  const calls: string[] = [];
  const launch = (launchAnswer: () => Response, start = 200) =>
    launchPartnerMicroTask(task, {
      userId: 'me',
      fetchImpl: (async (path: string) => {
        calls.push(path.split('?')[0]);
        if (path.startsWith('/api/offerwall/feed')) {
          return new Response(JSON.stringify({ offers: [task] }));
        }
        if (path.startsWith('/api/offerwall/earn-consent')) {
          return new Response(
            JSON.stringify({
              diamondsTermsAccepted: true,
              surveyMatchOptIn: false,
              privacyAccepted: true,
              storeSafe: false,
            })
          );
        }
        return path.startsWith('/api/offerwall/launch')
          ? launchAnswer()
          : new Response('{}', { status: start });
      }) as unknown as typeof fetch,
    });
  const json = (body: object, status = 200) => new Response(JSON.stringify(body), { status });
  const frame = () => json({ ok: true, mode: 'frame', frameUrl: 'https://x.example/game' });
  const said = 'We Could Not Check Your Offer History. Please Try Again In A Moment.';

  expect(await launch(() => json({ error: said, code: 'ledger_unreadable' }, 503))).toEqual({
    mode: 'refused',
    error: said,
    retry: true,
  });
  // Nothing was started, so nothing is listed as started.
  expect(calls).toEqual([
    '/api/offerwall/earn-consent',
    '/api/offerwall/feed',
    '/api/offerwall/launch',
  ]);
  expect(readEarnFeedBundle({}, { userId: 'me' }).inProgressOffers).toEqual([]);
  expect(
    await launch(() => {
      throw new TypeError('Failed to fetch');
    })
  ).toMatchObject({ mode: 'refused', retry: true });
  expect(await launch(frame, 500)).toMatchObject({ mode: 'refused', retry: true });
  // An account the server has stopped is not told to press again.
  expect(await launch(() => json({ error: 'Restricted.' }, 403))).toEqual({
    mode: 'refused',
    error: 'Restricted.',
  });
  expect(await launch(frame)).toMatchObject({ mode: 'frame' });
  expect(readEarnFeedBundle({ offers: [task] }, { userId: 'me' }).inProgressOffers).toHaveLength(1);
});

it('offers Try Again in the open task, and opens nothing until it works', async () => {
  const out = vi.fn();
  render(
    <MemoryRouter>
      <MicroTasksMenu userId="me" feed={state()} onRefresh={vi.fn()} onAssignOut={out} />
    </MemoryRouter>
  );
  press('Games');
  fireEvent.click(cardOf('Harbor Merge'));
  const dialog = within(await screen.findByRole('dialog', { name: 'Harbor Merge' }));
  // The page's stubbed launch answers with a feed, which is no launch at all.
  fireEvent.click(dialog.getByRole('button', { name: 'Launch Task' }));
  const again = await dialog.findByRole('button', { name: 'Try Again' });
  expect(out).not.toHaveBeenCalled();
  vi.stubGlobal(
    'fetch',
    vi.fn(async (path: string) =>
      String(path).startsWith('/api/offerwall/feed')
        ? new Response(JSON.stringify(payload))
        : String(path).startsWith('/api/offerwall/earn-consent')
          ? new Response(
              JSON.stringify({
                diamondsTermsAccepted: true,
                surveyMatchOptIn: false,
                privacyAccepted: true,
                storeSafe: false,
              })
            )
          : new Response(
              JSON.stringify({ ok: true, mode: 'frame', frameUrl: 'https://x.example/game' })
            )
    )
  );
  fireEvent.click(again);
  await waitFor(() => expect(document.querySelector('iframe')).toBeTruthy());
  expect(out).not.toHaveBeenCalled();
});

it("keeps this device's saves when the account could not be read, and sends them later", async () => {
  localStorage.setItem('sp_micro_tasks_saved_me', '[]');
  const known = menu(state({ saved: [], savedKnown: true }));
  known.unmount();
  localStorage.setItem('sp_micro_tasks_saved_me', JSON.stringify(['ogads:game']));
  const unknown = menu(state({ saved: [], savedKnown: false }));
  press('Highest Pay');
  expect(screen.getByRole('button', { name: 'Remove Harbor Merge From Saved' })).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Save Quick Quiz' }));
  expect(posts).toEqual([]);
  unknown.unmount();
  menu(state({ saved: ['ogads:game'], savedKnown: true }));
  expect(screen.getByRole('button', { name: 'Remove Quick Quiz From Saved' })).toBeTruthy();
  await waitFor(() => expect(posts.map((p) => p.body.offerId)).toEqual(['ogads:quiz']));
});

it('says when a help request is already open, and when players have been paid', async () => {
  const paidGame = { ...game, paidBefore: true };
  menu(state({ inProgress: [held], offers: [easy, paidGame] }));
  press('Highest Pay');
  expect(cardOf('Harbor Merge').textContent).toContain('Players Have Been Paid For This');
  expect(cardOf('Weather Now').textContent).not.toContain('Been Paid');
  fireEvent.click(screen.getByRole('tab', { name: /In Progress/ }));
  fireEvent.click(screen.getByRole('button', { name: 'Need Help?' }));
  answer = () => ({ status: 200, body: { ok: true, ticket: 'HT-7', duplicate: true } });
  fireEvent.click(screen.getByRole('button', { name: 'Send Help Request' }));
  expect(
    await screen.findByText('You Already Have A Request Open For This Task. Your Ticket Is HT-7.')
  ).toBeTruthy();
});

it('keeps the names the daily phone check presses', async () => {
  const survey = {
    ...easy,
    id: 'smarterpoker:s',
    provider: 'smarterpoker',
    title: 'Survey',
    featured: true,
  };
  menu(state({ offers: [survey, game] }));
  const row = () => cardOf('Survey');
  expect(row().getAttribute('role')).toBe('button');
  expect(row().dataset.featured).toBe('true');
  press('Games');
  expect(cardOf('Harbor Merge').dataset.featured).toBeUndefined();
  fireEvent.click(cardOf('Harbor Merge'));
  const dialog = within(await screen.findByRole('dialog', { name: 'Harbor Merge' }));
  expect(dialog.getByRole('button', { name: 'Launch Task' })).toBeTruthy();
  expect(dialog.getByRole('button', { name: /close/i })).toBeTruthy();
});

it('shows the possible purchase and the separate reward before launching a gift card task', () => {
  menu(
    state({
      offers: [
        offer('deal', 'eBay $500 gift card', 1126, {
          category: 'signups',
          effort: 'medium',
          moneyTask: true,
          warnings: ['Deals May Require A Purchase'],
          milestones: [
            { title: 'Register', payoutDiamonds: 11 },
            { title: 'Landing on Level 1', payoutDiamonds: 111 },
          ],
          toDo: ['Register For 11 Diamonds'],
          buys: 'Enough For 45 Diamond Spins',
        }),
      ],
    })
  );
  press('Highest Pay');
  const card = cardOf('EBay USD 500 Gift Card');
  expect(card.textContent).toContain('Deals May Require A Purchase');
  expect(card.textContent).toContain('Register For 11 Diamonds');
  expect(card.textContent).not.toMatch(/Install The Game|Enough For/);
  fireEvent.click(card);
  expect(screen.getByRole('dialog').textContent).toContain('Landing On Level 1');
});
