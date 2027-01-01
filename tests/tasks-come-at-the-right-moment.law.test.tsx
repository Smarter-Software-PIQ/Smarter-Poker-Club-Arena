/**
 * Owner order, Dec 25 2026: build and wire in every remaining Micro Tasks item. An easy
 * task is offered where a player needs Diamonds, a phone's task can reach the phone, a
 * help request can carry a picture, and a task its partner ended says so. Every new feed
 * field is optional: what the server did not say is never shown.
 */
import { readFileSync } from 'node:fs';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const mock = vi.hoisted(() => ({ native: false, picture: null as string | null }));
vi.mock('../src/lib/appBase', async (real) => ({
  ...(await real<typeof import('../src/lib/appBase')>()),
  get IS_NATIVE_BUILD() {
    return mock.native;
  },
}));
vi.mock('../src/lib/supabase', () => ({
  supabase: {
    from: () => ({
      select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: null }) }) }),
    }),
    auth: {
      getSession: async () => ({
        data: { session: { access_token: 't', user: { id: 'me' } } },
        error: null,
      }),
    },
  },
}));
vi.mock('../src/lib/authUtils', async (real) => ({
  ...(await real<typeof import('../src/lib/authUtils')>()),
  readLocalSession: () => ({ userId: 'me' }),
}));
vi.mock('../src/core/MasterBus', () => ({ masterBus: { emit: vi.fn() } }));
vi.mock('../src/utils/errorReporter', () => ({ reportError: vi.fn() }));
vi.mock('../src/hooks/useVisibilityRefresh', () => ({ useVisibilityRefresh: () => {} }));
vi.mock('../src/utils/screenshotProof', () => ({ screenshotProof: async () => mock.picture }));

import AccountMicroTasks from '../src/components/lobby/AccountMicroTasks';
import EasyTaskOffer from '../src/components/lobby/EasyTaskOffer';
import MicroTasksMenu from '../src/components/lobby/MicroTasksMenu';
import BonusSetup from '../src/components/games/BonusSetup';
import TournamentRankingCard from '../src/components/tournament/TournamentRankingCard';
import type { TournamentResult } from '../src/services/pendingSessionSummary';
import { signInUrl } from '../src/lib/signIn';
import {
  easyTaskNow,
  launchPartnerMicroTask,
  recordMicroTaskStart,
  keepPlaces,
  microTaskPath,
  readEarnFeedBundle,
  type EarnFeedState,
} from '../src/lib/earnDiamondsFeed';

const offer = (id: string, title: string, payoutDiamonds: number, more: object = {}) => ({
  id: `ogads:${id}`,
  provider: 'ogads',
  title,
  payoutDiamonds,
  category: 'games',
  image: 'https://smarter.poker/images/micro-tasks/a.webp',
  clickUrl: `https://x.example/${id}`,
  effort: 'easy',
  deviceMatch: true,
  ...more,
});
const weather = offer('weather', 'Weather Now', 38);
const quiz = offer('quiz', 'Quick Quiz', 30);
const merge = offer('merge', 'Harbor Merge', 480, { effort: 'medium' });
const phone = offer('phone', 'Desert Rally', 90, { deviceMatch: false, devices: ['android'] });
const base = { offers: [weather, quiz, merge, phone], starters: ['ogads:weather'] };
const state = (more: object = {}): EarnFeedState => ({
  status: 'ready',
  ...readEarnFeedBundle({ ...base, ...more }),
  error: '',
});
let feed: () => Response | Promise<Response>;
let answer: (path: string) => { status: number; body: unknown };
let posts: { path: string; body: Record<string, unknown> }[];
const reads = () =>
  vi.mocked(fetch).mock.calls.filter(([path]) => path === '/api/offerwall/feed').length;

beforeEach(() => {
  localStorage.clear();
  mock.native = false;
  mock.picture = 'data:image/jpeg;base64,AAAA';
  posts = [];
  feed = () => new Response(JSON.stringify(base));
  answer = () => ({ status: 200, body: { ok: true } });
  vi.stubGlobal(
    'fetch',
    vi.fn(async (path: string, init?: RequestInit) => {
      if (path === '/api/offerwall/feed') return feed();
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
      if (init?.body) {
        const posted = JSON.parse(String(init.body)) as Record<string, unknown>;
        if (posted.event !== 'view') posts.push({ path, body: posted });
      }
      const { status, body } = answer(path);
      return new Response(JSON.stringify(body), { status });
    })
  );
});
afterEach(() => {
  cleanup();
  document.body.removeAttribute('data-ca-live-tables');
  vi.unstubAllGlobals();
});
const settle = () => act(async () => void (await new Promise((r) => setTimeout(r, 20))));
const menu = (read: EarnFeedState, more: object = {}) =>
  render(
    <MemoryRouter>
      <MicroTasksMenu userId="me" feed={read} onRefresh={vi.fn()} {...more} />
    </MemoryRouter>
  );
const titles = () =>
  Array.from(document.querySelectorAll('.micro-task-card__title')).map((el) => el.textContent);
const cardOf = (title: string) =>
  screen
    .getByText(title, { selector: '.micro-task-card__title' })
    .closest('.micro-task-card') as HTMLElement;
const key = (name: string) => fireEvent.click(screen.getByRole('button', { name, exact: true }));

// 1. One easy task, where Diamonds are needed.
it('offers one easy task with its real reward, and opens that task', async () => {
  const open = vi.fn();
  render(<EasyTaskOffer clubId="kings" onOpen={open} />);
  const line = await screen.findByRole('button');
  expect(line.textContent).toBe('Earn 38 Diamonds With An Easy TaskWeather Now');
  fireEvent.click(line);
  expect(open).toHaveBeenCalledWith('/clubs/kings/promotions?view=micro&task=ogads%3Aweather');
  cleanup();
  // A time is said only when the partner gave one.
  feed = () =>
    new Response(JSON.stringify({ ...base, offers: [{ ...weather, estimatedMinutes: 3 }] }));
  render(<EasyTaskOffer onOpen={open} />);
  expect((await screen.findByRole('button')).textContent).toContain(
    'Earn 38 Diamonds In About 3 Minutes'
  );
});

it('says nothing with no easy task, no answer, another table running, or a store-safe app with no allowed task', async () => {
  const quiet = async (expected: number) => {
    vi.mocked(fetch).mockClear();
    render(<EasyTaskOffer onOpen={vi.fn()} />);
    await settle();
    expect(screen.queryByRole('button')).toBeNull();
    expect(document.body.textContent).toBe('');
    expect(reads()).toBeLessThanOrEqual(expected);
    cleanup();
  };
  // Only a medium task, another device's and one that asks for money are left.
  feed = () =>
    new Response(
      JSON.stringify({ offers: [merge, phone, { ...weather, moneyTask: true }], starters: [] })
    );
  await quiet(1);
  feed = () => new Response('{}', { status: 503 });
  await quiet(1);
  feed = () => Promise.reject(new TypeError('Failed to fetch'));
  await quiet(1);
  feed = () => new Response(JSON.stringify(base));
  document.body.setAttribute('data-ca-live-tables', '1');
  await quiet(1);
  document.body.removeAttribute('data-ca-live-tables');
  mock.native = true;
  await quiet(1);
});

const bust: TournamentResult = {
  name: 'Kings Sunday Major',
  finishPlace: 14,
  entrants: 128,
  prize: 0,
  bountyWinnings: 0,
  knockouts: 0,
  rebuys: 0,
  addOns: 0,
  isSpin: false,
};
const card = (result: TournamentResult) =>
  render(
    <MemoryRouter>
      <TournamentRankingCard result={result} onDismiss={vi.fn()} unitCents={1} />
    </MemoryRouter>
  );
const EARN = /^Earn 38 Diamonds/;

it('puts it on the results of a knocked-out player, and not on a winner or an unknown place', async () => {
  card(bust);
  const dialog = screen.getByRole('dialog', { name: 'Tournament Ranking' });
  expect(await within(dialog).findByRole('button', { name: EARN })).toBeTruthy();
  expect(screen.getAllByRole('dialog')).toHaveLength(1);
  for (const finishPlace of [1, null]) {
    cleanup();
    vi.mocked(fetch).mockClear();
    card({ ...bust, finishPlace } as TournamentResult);
    await settle();
    expect(reads()).toBe(0);
    expect(screen.queryByRole('button', { name: EARN })).toBeNull();
  }
});

it('puts it where a Diamond game says how many more Diamonds are needed, never in a round', async () => {
  const setup = (diamonds: number, more: object = {}) =>
    render(
      <BonusSetup
        budget={{ base: 100, doubled: false, denomination: null }}
        onChange={vi.fn()}
        diamonds={diamonds}
        disabled={false}
        game="crash"
        clubId="kings"
        leave={leave}
        {...more}
      />
    );
  const leave = vi.fn();
  setup(10);
  expect(screen.getByText(/^You Need [\d,]+ More Diamonds/)).toBeTruthy();
  fireEvent.click(await screen.findByRole('button', { name: EARN }));
  expect(leave).toHaveBeenCalledWith(microTaskPath('ogads:weather', 'kings'));
  for (const [have, more] of [
    [5000, {}],
    [10, { disabled: true }],
    [10, { held: true }],
  ] as const) {
    cleanup();
    setup(have, more);
    await settle();
    expect(screen.queryByRole('button', { name: EARN })).toBeNull();
  }
  // Diamond Spins has its own cabinet: the same line, under the same words.
  expect(readFileSync('src/pages/DiamondWheelPage.tsx', 'utf8')).toMatch(
    /shortOfDiamonds && !holding && !spinning && \(\s*<EasyTaskOffer/
  );
});

// 2. Because You Finished.
it('puts up to three like the last paid task over the Easy list only, never twice', () => {
  const because = {
    title: 'Because You Finished Sky Forecast',
    offerIds: ['ogads:merge', 'ogads:gone', 'ogads:phone', 'ogads:quiz'],
  };
  menu(state({ because }));
  const group = screen.getByRole('region', { name: 'Because You Finished Sky Forecast' });
  expect(within(group).getByRole('heading', { level: 3, name: /^Because/ })).toBeTruthy();
  // The server sends the whole heading, so it is shown as it came and said once.
  expect(within(group).getByRole('heading', { name: /^Because/ }).textContent).toBe(because.title);
  // Ended tasks and another device's tasks are not picks.
  expect(titles()).toEqual(['Harbor Merge', 'Quick Quiz', 'Weather Now']);
  key('Highest Pay');
  expect(screen.queryByText(/Because You Finished/)).toBeNull();
  expect(titles()).toEqual(['Harbor Merge', 'Weather Now', 'Quick Quiz']);
  cleanup();
  for (const none of [null, undefined, { title: '', offerIds: ['ogads:quiz'] }]) {
    menu(state({ because: none }));
    expect(screen.queryByText(/Because You Finished|More Easy Tasks/)).toBeNull();
    cleanup();
  }
});

// 3. What it buys, and the app's own picture.
it("omits spin equivalents and shows the app's own picture with ours behind it", async () => {
  const app = '/api/offerwall/art?id=ogads%3Aweather';
  menu(
    state({
      offers: [
        { ...weather, buys: 'Enough For 2 Diamond Spins', appImage: app },
        { ...quiz, appImage: 'https://partner.example/pixel.png' },
      ],
    })
  );
  const shown = () => cardOf('Weather Now').querySelector('img')!;
  expect(cardOf('Weather Now').textContent).not.toContain('Enough For 2 Diamond Spins');
  expect(shown().getAttribute('src')).toBe(app);
  expect(shown().className).toContain('micro-app-picture');
  // Never a partner's own address, and nothing said that the server did not say.
  expect(cardOf('Quick Quiz').querySelector('img')!.getAttribute('src')).toContain('micro-tasks/');
  expect(cardOf('Quick Quiz').textContent).not.toContain('Enough For');
  fireEvent.click(cardOf('Weather Now'));
  const dialog = await screen.findByRole('dialog', { name: 'Weather Now' });
  expect(dialog.querySelector('img')!.getAttribute('src')).toBe(app);
  expect(within(dialog).queryByText('Enough For 2 Diamond Spins')).toBeNull();
  fireEvent.error(shown());
  expect(shown().getAttribute('src')).toBe(weather.image);
});

it('explains phone requirements without sending the player elsewhere', async () => {
  menu(state());
  key('Easy');
  fireEvent.click(screen.getByRole('button', { name: 'Show 1 Task For Your Phone' }));
  const task = cardOf('Desert Rally');
  expect(task.textContent).toContain('Runs On An Android Phone');
  expect(within(task).getByText('View Requirements')).toBeTruthy();
  fireEvent.click(task);
  const dialog = within(await screen.findByRole('dialog', { name: 'Desert Rally' }));
  expect(dialog.queryByRole('link')).toBeNull();
  expect(dialog.queryByRole('button', { name: 'Launch Task' })).toBeNull();
  expect(posts).toEqual([]);
});

it('opens the task its address names, once, and says so when that task is gone', async () => {
  expect(microTaskPath('ogads:quiz')).toBe('/promotions?view=micro&task=ogads%3Aquiz');
  const link = `/hub/club-arena${microTaskPath('ogads:quiz')}`;
  // Signed out on the phone: sign in comes back to the same task.
  expect(new URL(signInUrl(link), 'https://smarter.poker').searchParams.get('redirect')).toBe(link);
  expect(readFileSync('src/components/auth/AuthGuard.tsx', 'utf8')).toContain(
    'const back = location.pathname + location.search + location.hash;'
  );
  // With a club or without one, the page hands the address's task to its list.
  const reader = readFileSync('src/pages/PromotionsPage.tsx', 'utf8');
  expect(reader).toContain("const task = asked.get('task');");
  expect(reader.match(/openTask=\{openTask\}/g)).toHaveLength(2);
  const opened = vi.fn();
  const page = (task: string) =>
    render(
      <MemoryRouter>
        <AccountMicroTasks
          userId="me"
          view="micro"
          onView={vi.fn()}
          onCount={vi.fn()}
          openTask={task}
          onOpenedTask={opened}
        />
      </MemoryRouter>
    );
  page('ogads:quiz');
  const dialog = await screen.findByRole('dialog', { name: 'Quick Quiz' });
  expect(within(dialog).getByRole('button', { name: 'Launch Task' })).toBeTruthy();
  expect(opened).toHaveBeenCalledTimes(1);
  expect(posts).toEqual([]);
  cleanup();
  page('ogads:gone');
  expect(await screen.findByText('This Task Has Ended. Please Pick Another One.')).toBeTruthy();
  expect(screen.queryByRole('dialog')).toBeNull();
});

// 5. A picture with a help request.
it('sends a screenshot with a help request, and a refused one keeps the words', async () => {
  const going = {
    offerId: 'big',
    provider: 'mylead',
    title: 'City Tycoon',
    payoutDiamonds: 900,
    clickUrl: 'https://x.example/big',
    startedAt: new Date().toISOString(),
    stage: 'started',
  };
  menu(state({ inProgress: [going] }));
  fireEvent.click(screen.getByRole('tab', { name: /In Progress/ }));
  key('Need Help?');
  const words = screen.getByLabelText('What Went Wrong? (Optional)') as HTMLInputElement;
  fireEvent.change(words, { target: { value: 'Level 20 is done' } });
  const choose = () =>
    fireEvent.change(document.querySelector('input[type=file]')!, {
      target: { files: [new File(['x'], 'a.png', { type: 'image/png' })] },
    });
  mock.picture = null;
  choose();
  expect((await screen.findByRole('alert')).textContent).toContain('Could Not Be Read');
  expect(words.value).toBe('Level 20 is done');
  mock.picture = 'data:image/jpeg;base64,AAAA';
  choose();
  expect(await screen.findByAltText('Your Screenshot')).toBeTruthy();
  key('Remove Screenshot');
  expect(screen.queryByAltText('Your Screenshot')).toBeNull();
  expect(screen.getByRole('button', { name: 'Add A Screenshot (Optional)' })).toBeTruthy();
  choose();
  await screen.findByAltText('Your Screenshot');
  answer = () => ({ status: 400, body: { ok: false, error: 'This Picture Is Too Large' } });
  key('Send Help Request');
  expect((await screen.findByRole('alert')).textContent).toBe('This Picture Is Too Large');
  expect(words.value).toBe('Level 20 is done');
  answer = () => ({
    status: 200,
    body: {
      ok: true,
      ticket: 'HT-9',
      proof: { stored: false, error: 'Your Picture Could Not Be Saved Right Now.' },
    },
  });
  key('Send Help Request');
  expect(
    await screen.findByText(/HT-9\. Your Picture Could Not Be Saved Right Now\.$/)
  ).toBeTruthy();
  expect(posts.at(-1)!.body).toEqual({
    provider: 'mylead',
    offerId: 'big',
    note: 'Level 20 is done',
    proof: { dataUrl: 'data:image/jpeg;base64,AAAA' },
  });
});

// 6. A task the partner ended.
it.each([
  ['ended', 410, 'task_ended', 'This Task Has Ended. Please Pick Another One.'],
  [
    'closed here',
    403,
    'not_in_your_country',
    'This Task Is Not Open In Your Country. Please Pick Another One.',
  ],
])('drops a task that is %s when it is started, in words', async (_why, status, code, error) => {
  answer = () => ({ status, body: { ok: false, code, error } });
  const out = vi.fn();
  menu(state(), { onAssignOut: out });
  fireEvent.click(cardOf('Weather Now'));
  const dialog = within(await screen.findByRole('dialog', { name: 'Weather Now' }));
  fireEvent.click(dialog.getByRole('button', { name: 'Launch Task' }));
  expect((await dialog.findByRole('alert')).textContent).toContain(error);
  expect(dialog.queryByRole('button', { name: 'Try Again' })).toBeNull();
  expect(titles()).toEqual(['Quick Quiz']);
  expect(out).not.toHaveBeenCalled();
  // Not listed as started either.
  expect(readEarnFeedBundle({}, { userId: 'me' }).inProgressOffers).toEqual([]);
  fireEvent.click(dialog.getByRole('button', { name: 'See Other Tasks' }));
  expect(screen.queryByRole('dialog')).toBeNull();
});

// 8. A partner's page that will not show inside ours, and one that is not answering.
const launchWith = async (answered: object, status = 200, start = 200) => {
  answer = (path) =>
    path.startsWith('/api/offerwall/launch')
      ? { status, body: answered }
      : { status: start, body: { ok: start === 200 } };
  const out = vi.fn();
  menu(state(), { onAssignOut: out });
  fireEvent.click(cardOf('Weather Now'));
  const dialog = within(await screen.findByRole('dialog', { name: 'Weather Now' }));
  fireEvent.click(dialog.getByRole('button', { name: 'Launch Task' }));
  await waitFor(() =>
    expect(dialog.queryAllByText(/Cannot Open Inside|Try Again|Open Task/).length).toBeGreaterThan(
      0
    )
  );
  return { dialog, out };
};
const tab = {
  ok: true,
  mode: 'frame',
  frameBlocked: true,
  openIn: 'tab',
  tabUrl: 'https://x.example/weather',
};

// From 2026-12-26 to 12-31 the tab answer was refused, and 13 launches by four players opened nothing.
it('offers a link to a task that opens in its own tab, once its start is on record', async () => {
  const opened = vi.spyOn(window, 'open').mockReturnValue(null);
  const { dialog, out } = await launchWith(tab);
  const link = dialog.getByRole('link', { name: 'Open Task' });
  expect(link.getAttribute('href')).toBe('https://x.example/weather');
  expect([link.getAttribute('target'), link.getAttribute('rel')]).toEqual([
    '_blank',
    'noopener noreferrer',
  ]);
  expect(dialog.queryByRole('alert')).toBeNull();
  expect(posts.map((post) => post.body.event)).toEqual(['start']);
  // A phone blocks a tab opened after a wait, and nothing leaves by itself.
  expect(opened).not.toHaveBeenCalled();
  expect(out).not.toHaveBeenCalled();
});

it('gives no link without a recorded start or a safe address, and leaves older answers alone', async () => {
  for (const [body, start] of [
    [tab, 500],
    [{ ...tab, tabUrl: 'http://x.example/weather' }, 200],
    [{ ...tab, tabUrl: 'javascript:alert(1)' }, 200],
    [{ ...tab, tabUrl: 'https://elsewhere.example/' }, 200],
    [{ ...tab, tabUrl: undefined }, 200],
  ] as const) {
    const { dialog } = await launchWith(body, 200, start);
    expect(dialog.queryByRole('link')).toBeNull();
    expect(dialog.getByRole('alert').textContent).toContain(
      start === 500 ? 'So Nothing Was Started' : 'Cannot Open Inside'
    );
    expect(readEarnFeedBundle({}, { userId: 'me' }).inProgressOffers).toEqual([]);
    cleanup();
  }
  for (const more of [{}, { openIn: 'frame' }]) {
    const { dialog, out } = await launchWith({
      ok: true,
      mode: 'frame',
      frameBlocked: true,
      ...more,
    });
    expect(dialog.queryByRole('link')).toBeNull();
    expect(out).not.toHaveBeenCalled();
    cleanup();
  }
});

it('keeps a task whose partner is not answering, with its words and Try Again', async () => {
  const error = 'This Partner Is Not Answering Right Now. Please Try Again In A Few Minutes.';
  const { dialog } = await launchWith({ ok: false, code: 'partner_not_answering', error }, 503);
  expect(dialog.getByRole('alert').textContent).toContain(error);
  expect(dialog.getByRole('button', { name: 'Try Again' })).toBeTruthy();
  expect(titles()).toContain('Weather Now');
  expect(posts).toEqual([]);
});

// 9. Surveys that were still on their way.
const survey = offer('survey', 'Travel Plans', 60, { category: 'surveys' });
it('reads once more for surveys still on their way, and moves no card', async () => {
  vi.useFakeTimers();
  try {
    const late = { ...base, offers: [survey, ...base.offers], surveysPending: true };
    feed = () =>
      new Response(JSON.stringify(reads() > 1 ? late : { ...base, surveysPending: true }));
    render(
      <MemoryRouter>
        <AccountMicroTasks userId="me" view="micro" onView={vi.fn()} onCount={vi.fn()} />
      </MemoryRouter>
    );
    await act(() => vi.advanceTimersByTimeAsync(100));
    await act(() => vi.advanceTimersByTimeAsync(3000));
    expect(reads()).toBe(1);
    expect(titles()).toEqual(['Weather Now', 'Quick Quiz']);
    await act(() => vi.advanceTimersByTimeAsync(2000));
    expect(reads()).toBe(2);
    expect(titles()).toEqual(['Weather Now', 'Quick Quiz', 'Travel Plans']);
    // Still pending, and still not a loop.
    await act(() => vi.advanceTimersByTimeAsync(50_000));
    expect(reads()).toBe(2);
    // A key puts them in the server's order.
    key('Easy');
    expect(titles()).toEqual(['Travel Plans', 'Weather Now', 'Quick Quiz']);
  } finally {
    vi.useRealTimers();
  }
});

it('waits for a survey its address names, and says it ended only after the last read', async () => {
  vi.useFakeTimers();
  try {
    let arrives = true;
    feed = () =>
      new Response(
        JSON.stringify(
          reads() > 1
            ? { ...base, offers: arrives ? [survey, ...base.offers] : base.offers }
            : { ...base, surveysPending: true }
        )
      );
    const opened = vi.fn();
    const show = () =>
      render(
        <MemoryRouter>
          <AccountMicroTasks
            userId="me"
            view="micro"
            onView={vi.fn()}
            onCount={vi.fn()}
            openTask="ogads:survey"
            onOpenedTask={opened}
          />
        </MemoryRouter>
      );
    show();
    await act(() => vi.advanceTimersByTimeAsync(100));
    await act(() => vi.advanceTimersByTimeAsync(3000));
    expect(titles()).toHaveLength(2);
    expect(screen.queryByText(/This Task Has Ended/)).toBeNull();
    expect(opened).not.toHaveBeenCalled();
    await act(() => vi.advanceTimersByTimeAsync(2000));
    expect(screen.getByRole('dialog', { name: 'Travel Plans' })).toBeTruthy();
    expect(opened).toHaveBeenCalledTimes(1);
    cleanup();
    vi.mocked(fetch).mockClear();
    arrives = false;
    show();
    await act(() => vi.advanceTimersByTimeAsync(100));
    await act(() => vi.advanceTimersByTimeAsync(5000));
    expect(screen.getByText('This Task Has Ended. Please Pick Another One.')).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
  } finally {
    vi.useRealTimers();
  }
});

it('reads once when no survey is on its way, and puts new cards after the last one reached', async () => {
  vi.useFakeTimers();
  try {
    render(
      <MemoryRouter>
        <AccountMicroTasks userId="me" view="micro" onView={vi.fn()} onCount={vi.fn()} />
      </MemoryRouter>
    );
    await act(() => vi.advanceTimersByTimeAsync(30_000));
    expect(reads()).toBe(1);
  } finally {
    vi.useRealTimers();
  }
  const [a, b, c, d] = state({ offers: [weather, quiz, merge, survey] }).offers;
  const ids = (list: { id: string }[]) => list.map((o) => o.id);
  expect(ids(keepPlaces([d, a, b, c], [a.id, b.id, c.id], 1))).toEqual(ids([a, d, b, c]));
  expect(ids(keepPlaces([d, b], [a.id, b.id], 2))).toEqual(ids([b, d]));
});

// 10. A player who has been paid still has an easy task to be offered.
it('offers a paid player one like the last paid task, else the first easy one with no money asked', () => {
  const paid = { id: 'ogads:old', provider: 'ogads', title: 'Old', diamonds: 5, stage: 'paid' };
  const now = (more: object) => easyTaskNow(state({ completed: [paid], ...more }))?.id ?? null;
  expect(easyTaskNow(state())?.id).toBe('ogads:weather');
  expect(now({ because: { title: 'Because You Finished Old', offerIds: ['ogads:quiz'] } })).toBe(
    'ogads:quiz'
  );
  expect(now({})).toBe('ogads:weather');
  const started = {
    offerId: 'ogads:weather',
    provider: 'ogads',
    title: 'Weather Now',
    startedAt: new Date().toISOString(),
  };
  expect(now({ inProgress: [started] })).toBe('ogads:quiz');
  expect(now({ offers: [{ ...weather, moneyTask: true }, phone, merge, quiz] })).toBe('ogads:quiz');
  expect(now({ offers: [{ ...weather, moneyTask: true }, phone, merge] })).toBeNull();
});

// 7. It can be read and reached.
it('keeps the open task over the page, and every key reachable by its own name', async () => {
  menu(state());
  // A key inside a key is silent to a screen reader.
  expect(document.querySelector('.micro-task-card button')).toBeNull();
  expect(screen.getByRole('button', { name: 'Save Weather Now' })).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Weather Now 38 Diamonds Start' })).toBeTruthy();
  fireEvent.click(cardOf('Weather Now'));
  // Under the page's own layers, the footer covered the key that starts the task.
  expect((await screen.findByRole('dialog')).parentElement).toBe(document.body);
});

it('keeps the words at a size that can be read, on a second row before a broken word', () => {
  const css = readFileSync('src/components/lobby/MicroTasksGuide.css', 'utf8');
  const promo = readFileSync('src/components/lobby/ClubPromotions.css', 'utf8');
  const micro = promo.match(/[^{}]*\.micro-task[^{}]*\{[^}]*\}/g)!.join('\n');
  for (const [, size] of `${css}${micro}`.matchAll(/(?:font-size:|\d{3}) (\d+)px/g))
    expect(Number(size)).toBeGreaterThanOrEqual(12);
  // As heavy as the shared key rule, which had been winning with 12px.
  expect(css).toMatch(/\.arena-switch\.micro-tasks-keys > button \{[^}]*font-size: 13px/);
  expect(css).toMatch(/\.micro-tasks-menu \.arena-switch \{\s*flex-wrap: wrap/);
  expect(css).not.toMatch(/\.micro-head \{[^}]*[^-]height: 34px/);
});

it('ends a request nobody answers with Try Again, not with waiting', async () => {
  vi.useFakeTimers();
  try {
    feed = () => new Promise(() => {});
    render(
      <MemoryRouter>
        <AccountMicroTasks userId="me" view="micro" onView={vi.fn()} onCount={vi.fn()} />
      </MemoryRouter>
    );
    await act(() => vi.advanceTimersByTimeAsync(1000));
    expect(screen.getByText('Reading Micro Tasks')).toBeTruthy();
    await act(() => vi.advanceTimersByTimeAsync(20_000));
    expect(screen.getByRole('button', { name: 'Try Again' })).toBeTruthy();
    // What could not be read is not zero.
    expect(screen.getByRole('heading', { name: 'Micro Tasks' })).toBeTruthy();
  } finally {
    vi.useRealTimers();
  }
});

it('the games carry the task line without the task list: it loads when a player is short', () => {
  const line = readFileSync('src/components/lobby/EasyTaskOffer.tsx', 'utf8');
  expect(line).toContain("import('../../lib/earnDiamondsFeed')");
  expect(line).not.toMatch(/^import (?!type )[^;]*earnDiamondsFeed/m);
});

it('does not open a stale saved or cached rejected campaign the screened feed dropped', async () => {
  localStorage.setItem('sp_micro_tasks_saved_me', JSON.stringify(['offerwallgg:185385']));
  localStorage.setItem(
    'smarter_kings_started_micro_tasks:me',
    JSON.stringify([
      {
        id: 'offerwallgg:185385',
        offerId: 'offerwallgg:185385',
        provider: 'offerwallgg',
        title: 'eBay $500 Gift Card',
        payoutDiamonds: 5000,
        startedAt: new Date().toISOString(),
        clickUrl: 'https://offerwall.gg/click/185385',
        startUrl: 'https://offerwall.gg/click/185385',
        category: 'games',
        categoryLabel: 'Games',
        image: '',
        milestones: [],
        estimatedMinutes: null,
        canClaimMissing: false,
        claimSubmitted: false,
      },
    ])
  );
  const dropped = readEarnFeedBundle({ offers: [weather, quiz, merge, phone] }, { userId: 'me' });
  expect(dropped.offers.map((offer) => offer.id)).not.toContain('offerwallgg:185385');
  expect(dropped.inProgressOffers.map((item) => item.id)).not.toContain('offerwallgg:185385');
  menu({ status: 'ready', ...dropped, error: '' }, { openOfferId: 'offerwallgg:185385' });
  expect(await screen.findByText('This Task Has Ended. Please Pick Another One.')).toBeTruthy();
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(titles()).not.toContain('eBay $500 Gift Card');
});

it('revalidates a newly expired campaign and a catalog-sync return before start', async () => {
  const expired = offer('expired', 'Skincare Time', 120);
  feed = () => new Response(JSON.stringify({ offers: [weather, quiz] }));
  menu(state({ offers: [expired, weather, quiz] }));
  fireEvent.click(cardOf('Skincare Time'));
  const dialog = within(await screen.findByRole('dialog', { name: 'Skincare Time' }));
  fireEvent.click(dialog.getByRole('button', { name: 'Launch Task' }));
  expect((await dialog.findByRole('alert')).textContent).toContain('This Task Has Ended');
  expect(posts).toEqual([]);
});

it('keeps a legit historical claim after removal and ignores a duplicate advertiser callback as a new listing', () => {
  const paid = {
    id: 'ogads:weather',
    provider: 'ogads',
    title: 'Weather Now',
    diamonds: 38,
    status: 'credited',
    completedAt: '2026-12-21T00:00:00Z',
  };
  const bundle = readEarnFeedBundle({
    offers: [quiz],
    completed: [paid, { ...paid }],
    inProgress: [
      {
        id: 'ogads:weather',
        provider: 'ogads',
        title: 'Weather Now',
        startedAt: '2026-12-20T00:00:00Z',
        canClaimMissing: true,
      },
    ],
  });
  expect(bundle.offers.map((offer) => offer.id)).toEqual(['ogads:quiz']);
  expect(bundle.completedOffers).toHaveLength(1);
  expect(bundle.inProgressOffers).toEqual([]);
});

it('shows desktop phone previews immediately but never starts one or puts it in the native app', async () => {
  const payload = { offers: [], phonePreviews: [phone] };
  expect(readEarnFeedBundle(payload, { storeSafe: true }).offers).toEqual([]);
  const desktop = state(payload);
  expect(desktop.offers).toHaveLength(1);
  expect(desktop.offers[0].clickUrl).toBe('');
  expect(desktop.offers[0].startUrl).toBe('');
  const request = vi.fn();
  expect(await launchPartnerMicroTask(desktop.offers[0], { fetchImpl: request })).toMatchObject({
    mode: 'refused',
  });
  expect(await recordMicroTaskStart(desktop.offers[0], 'fixture', request)).toMatchObject({
    ok: false,
  });
  expect(request).not.toHaveBeenCalled();
  menu(desktop);
  const row = cardOf('Desert Rally');
  expect(row.textContent).toContain('Runs On An Android Phone');
  fireEvent.click(row);
  const dialog = within(await screen.findByRole('dialog', { name: 'Desert Rally' }));
  expect(dialog.queryByRole('button', { name: 'Launch Task' })).toBeNull();
  expect(posts).toEqual([]);
});

it('stops an old open card if the server now returns it only as a phone preview', async () => {
  feed = () => new Response(JSON.stringify({ offers: [], phonePreviews: [phone] }));
  const stale = state({ offers: [{ ...phone, deviceMatch: true, devices: [] }] }).offers[0];
  expect(await launchPartnerMicroTask(stale)).toMatchObject({
    mode: 'refused',
    error: 'Runs On An Android Phone',
  });
  expect(posts).toEqual([]);
  expect(
    vi.mocked(fetch).mock.calls.some(([path]) => String(path).startsWith('/api/offerwall/launch'))
  ).toBe(false);
});
