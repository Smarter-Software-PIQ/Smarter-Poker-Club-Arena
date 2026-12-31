// December 30, 2026: the reward calendar could only change with a release, nothing could be
// stopped without stopping check-ins, and a day when 28 of 98 members were paid raised no line.
import { readFileSync, readdirSync } from 'node:fs';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const me = 'a1234567-1234-1234-1234-123456789123';
const api = vi.hoisted(() => ({ rpc: vi.fn(), push: vi.fn(), linked: vi.fn() }));
vi.mock('../src/lib/supabase', () => ({
  supabase: {
    auth: {
      getSession: async () => ({
        data: {
          session: { access_token: 't', user: { id: 'a1234567-1234-1234-1234-123456789123' } },
        },
        error: null,
      }),
    },
    rpc: (fn: string, args: unknown) => ({ setHeader: () => api.rpc(fn, args) }),
  },
}));
vi.mock('../src/lib/pushClient', () => ({
  enablePush: () => api.push(),
  hasLocalSubscription: () => api.linked(),
}));
vi.mock('../src/components/member-rewards/memberRewards', async (original) => ({
  ...(await original<typeof import('../src/components/member-rewards/memberRewards')>()),
  readCatalog: async () => JSON.parse(readFileSync('public/rewards/daily-v2/catalog.json', 'utf8')),
}));
import { ReturnRewards } from '../src/components/member-rewards/ReturnRewards';
import { RewardReminders } from '../src/components/member-rewards/RewardReminders';
import { RewardDesk } from '../src/components/member-rewards/RewardDesk';
import { chestDays } from '../src/components/member-rewards/chestDays';

const folder = 'supabase/migrations/';
const files = readdirSync(folder).sort();
const sql = (end: string) => readFileSync(folder + files.find((f) => f.endsWith(end)), 'utf8');
const plans = sql('_staff_edit_upcoming_rewards_and_can_switch_each_piece_off.sql');
const players = sql('_players_earn_streak_marks_club_crests_and_reminders.sql');
const report = sql('_staff_see_reward_drop_off_and_the_digest_hears_it.sql');
const on = { extras: true, chests: true, missions: true, club_goals: true, reminders: true };
const week = {
  club: 'c1',
  name: 'River Club',
  week: '2026-12-28',
  ends: '2027-01-03',
  goal: 5,
  count: 5,
  mine: true,
  reached: true,
  claimed: false,
};
const state = {
  today: '2026-12-31',
  switches: on,
  best: 12,
  marks: [
    { item: 'streak-record-90', days: 90, reached: false, owned: false },
    { item: 'streak-record-180', days: 180, reached: false, owned: false },
  ],
  clubs: [week],
  crests: [],
  reminders: { ready: null, streak: null, tz: null },
};
const calls = (action: string) =>
  api.rpc.mock.calls.filter(([, args]) => (args as { p_action: string }).p_action === action);

beforeEach(() => {
  api.push.mockResolvedValue({ ok: true });
  api.linked.mockResolvedValue(true);
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('what staff can change', () => {
  it('names items and dates, never Diamonds or limits', () => {
    for (const text of [plans, players, report])
      expect(text).not.toMatch(
        /UPDATE smarter_private\.(reward_calendar|daily_v1_reward_terms|daily_v1_days)|award_diamonds|deduct_diamonds|add_diamonds/
      );
    expect(plans).toContain('count(*) FROM jsonb_object_keys(content))<>1');
    expect(plans).toContain('That reward date has already begun.');
    expect(plans).toContain('too_many_table_features');
  });
  it('can stop each piece, and no switch is a check-in', () => {
    const list = plans.match(/CHECK\(piece IN \(([^)]*)\)\)/)?.[1];
    expect(list).toBe("'extras','chests','missions','club_goals','reminders'");
    for (const piece of Object.keys(on))
      expect(new RegExp(`reward_on\\('+${piece}'+\\)`).test(plans + players)).toBe(true);
  });
  it('opens a chest on the same days the page draws one', () => {
    expect(plans).toContain(`%30 IN (${chestDays.join(',')})`);
    expect(chestDays[0]).toBe(3);
    const calendar = readFileSync('src/components/member-rewards/RewardCalendar.tsx', 'utf8');
    for (const day of chestDays) expect(calendar).toMatch(new RegExp(`\\n  ${day}: '`));
  });
  it('hears a fall in check-ins as a line in the daily email', () => {
    expect(report).toContain("'reward_claims_dropped','severity','warning','dispatch',false");
    expect(report).not.toContain('INSERT INTO public.notifications');
  });
  it('lists shared devices without acting on anybody', () => {
    expect(report).toContain('NOT public.fn_anti_cheat_never_flag(p.user_id)');
    expect(report).not.toMatch(/UPDATE public\.|DELETE FROM public\.|INSERT INTO public\./);
  });
});

describe('the player side', () => {
  const show = (lane: 'arena' | 'missions' = 'arena') => {
    const changed = vi.fn();
    render(<ReturnRewards member={me} lane={lane} revision="1" onChange={changed} />);
    return changed;
  };
  it('collects a club crest once per tap and refreshes the collection', async () => {
    api.rpc.mockResolvedValueOnce({ data: state, error: null });
    const changed = show();
    const button = await screen.findByRole('button', { name: 'Collect Your Club Crest' });
    expect(screen.getByText(/5 Of 5 Members Checked In This Week/)).toBeTruthy();
    api.rpc.mockResolvedValue({
      data: {
        ...state,
        clubs: [{ ...week, claimed: true }],
        crests: [{ name: 'River Club', week: week.week }],
      },
      error: null,
    });
    fireEvent.click(button);
    fireEvent.click(button);
    expect(await screen.findByText('Added To Your Collection.')).toBeTruthy();
    expect(calls('crest')).toHaveLength(1);
    expect(changed).toHaveBeenCalledTimes(1);
    expect(screen.getByText(/You Have This Crest/)).toBeTruthy();
  });
  it('says plainly when missions are paused, and nothing else there', async () => {
    api.rpc.mockResolvedValue({
      data: { ...state, switches: { ...on, missions: false } },
      error: null,
    });
    show('missions');
    expect(await screen.findByText(/Daily Missions Are Paused Right Now/)).toBeTruthy();
    expect(screen.queryByText('River Club')).toBeNull();
  });
  it('offers another try when it could not be read', async () => {
    api.rpc.mockResolvedValueOnce({ data: null, error: { message: 'x' } });
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Refresh' }));
    api.rpc.mockResolvedValue({ data: state, error: null });
    fireEvent.click(await screen.findByRole('button', { name: 'Refresh' }));
    expect(await screen.findByText('River Club')).toBeTruthy();
  });
  it('sends no reminder until an hour is chosen, and says so when this device gets no push', async () => {
    api.rpc.mockResolvedValue({ data: state, error: null });
    render(<RewardReminders member={me} />);
    const ready = (await screen.findByLabelText(
      'Remind Me My Reward Is Ready'
    )) as HTMLSelectElement;
    await waitFor(() => expect(ready.closest('fieldset')?.disabled).toBe(false));
    expect(ready.value).toBe('-1');
    expect(calls('remind')).toHaveLength(0);
    expect(api.push).not.toHaveBeenCalled();
    api.push.mockResolvedValue({ ok: false });
    api.linked.mockResolvedValue(false);
    api.rpc.mockResolvedValue({
      data: { ...state, reminders: { ready: 9, streak: null, tz: 'America/Chicago' } },
      error: null,
    });
    fireEvent.change(ready, { target: { value: '9' } });
    expect(await screen.findByText(/This Device Is Not Receiving Push Notices/)).toBeTruthy();
    const [[, args]] = calls('remind');
    expect((args as { p_input: object }).p_input).toMatchObject({ ready: 9, streak: null });
    expect(ready.value).toBe('9');
  });
});

it('shows a date we made good as what it was', () => {
  const card = readFileSync('src/components/member-rewards/MemberRewardCard.tsx', 'utf8');
  expect(card).toContain('shield?.covered');
  expect(card).toContain('Could Not Claim In World Hub');
});

describe('the staff desk', () => {
  const catalog = JSON.parse(readFileSync('public/rewards/daily-v2/catalog.json', 'utf8'));
  const ids: string[] = catalog.index
    .filter((i: { id: string }) => i.id.startsWith('stamp-') || i.id === 'arena-steel')
    .map((i: { id: string }) => i.id);
  const calendar = Array.from({ length: 30 }, (_, i) => ({
    item: i === 29 ? 'arena-record-30' : ids[i],
    free: 5,
    vip: 10,
  }));
  const desk = {
    today: '2026-12-31',
    switches: on,
    calendar,
    chests: [
      'cosmetic-crownframe',
      'cosmetic-profilepin',
      'cosmetic-positionpin',
      'cosmetic-rivercrest',
    ],
    missions: { hand: true, stats: true, club: true, focus: true },
    items: catalog.index.map((i: { id: string; label: string; kind: string }) => i),
    plans: [],
  };
  const figures = {
    funnel: [
      { day: '2026-12-30', visited: 105, members: 98, opened: 40, claimed: 28, missions: 5 },
    ],
    groups: [{ group: 'g1', dates: 4, last: '2026-12-30', names: ['A', 'B'], review: null }],
  };
  it('switches, drafts, publishes and reviews through the server', async () => {
    let current: Record<string, unknown> = desk;
    api.rpc.mockImplementation(
      async (fn: string, args: { p_action: string; p_input: Record<string, unknown> }) => {
        if (fn === 'sp_reward_report_v1') return { data: figures, error: null };
        if (args.p_action === 'propose')
          current = {
            ...desk,
            plans: [
              {
                id: 'p1',
                kind: 'calendar',
                starts: '2027-01-10',
                content: args.p_input.content,
                note: 'New look',
                published: false,
                begun: false,
                mine: true,
              },
            ],
          };
        return { data: current, error: null };
      }
    );
    render(<RewardDesk />);
    const box = (await screen.findByLabelText(/Chests/)) as HTMLInputElement;
    fireEvent.click(box);
    await waitFor(() => expect(calls('switch')).toHaveLength(1));
    expect(calls('switch')[0][1]).toMatchObject({ p_input: { piece: 'chests', on: false } });
    expect(screen.getByText(/28 · 29%/)).toBeTruthy();

    fireEvent.change(screen.getByLabelText('Day 3'), { target: { value: 'arena-steel' } });
    fireEvent.change(screen.getByLabelText('First Reward Date'), {
      target: { value: '2027-01-10' },
    });
    fireEvent.change(screen.getByLabelText('Why'), { target: { value: 'New look' } });
    await waitFor(() => expect(box.disabled).toBe(false));
    fireEvent.submit(screen.getByRole('button', { name: 'Save Draft' }).closest('form')!);
    const draft = (await screen.findByText(/30-Day Calendar · From January 10/)).closest(
      'article'
    )!;
    const sent = calls('propose')[0][1] as { p_input: { content: object } };
    expect(Object.keys(sent.p_input.content)).toEqual(['items']);
    expect(draft.querySelectorAll('[data-changed]')).toHaveLength(1);
    expect(within(draft).getAllByText('5 / 10 Diamonds')).toHaveLength(30);
    await waitFor(() =>
      expect(
        (within(draft).getByRole('button', { name: 'Publish' }) as HTMLButtonElement).disabled
      ).toBe(false)
    );
    fireEvent.click(within(draft).getByRole('button', { name: 'Publish' }));
    await waitFor(() => expect(calls('publish')).toHaveLength(1));
    expect(screen.getByText('Claims From One Device · 1 To Review')).toBeTruthy();
    expect(screen.getByText(/This List Changes Nothing For Any\s+Player/)).toBeTruthy();
  });
});
