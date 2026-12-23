import { expect, it } from 'vitest';
import {
  autoWeek,
  campaignAction,
  campaignLine,
  campaignPath,
  campaignShows,
  claimWords,
  draftFrom,
  engineError,
  normaliseCampaigns,
  PROMO_TEMPLATES,
  promoPayload,
  promoProblem,
  type EngineCampaign,
} from '../../src/lib/promoCampaigns';
import { PROMO_BANNERS } from '../../src/lib/promoArt';

const raw = {
  id: 'a',
  kind: 'deposit_match',
  title: 'First Deposit Bonus',
  banner: 'first-deposit',
  icon: 'first-deposit',
  match_percent: 25,
  max_bonus: 250,
  play_through: 4,
  cadence: 'once',
  state: 'deposit',
};
const one = (over: object) => normaliseCampaigns([{ ...raw, ...over }])[0];

it('says what the bonus pays and its terms from the campaign own numbers', () => {
  const line = campaignLine(one({}));
  for (const words of [
    'Up To 250 Promo Chips',
    'First Deposit Only',
    'Claim Before You Cash Out',
    '4x Play Through',
  ])
    expect(line).toContain(words);
  expect(campaignLine(one({ max_bonus: 100 }))).toContain('Up To 100 ');
  expect(campaignAction(one({}))).toBe('Deposit Now');
  expect(campaignAction(one({ state: 'open', amount: 50 }))).toBe('Claim 50');
});

it('leaves out a row it cannot draw honestly, and never links anywhere but https', () => {
  expect(
    normaliseCampaigns([{ ...raw, state: 'new_state' }, { ...raw, kind: 'raffle' }, null])
  ).toEqual([]);
  const task = { ...raw, kind: 'micro_task', state: 'open', reward: 2 };
  expect(normaliseCampaigns([{ ...task, task_url: 'javascript:alert(1)' }])).toEqual([]);
  expect(normaliseCampaigns([{ ...task, task_url: 'https://example.com/a' }])).toHaveLength(1);
  expect(one({ banner: 'gone' }).banner).toBe('fallback');
});

it('hides a one-time offer once taken and keeps a daily one', () => {
  expect(campaignShows(one({ state: 'claimed' }))).toBe(false);
  expect(campaignShows(one({ kind: 'chip_drop', state: 'claimed', cadence: 'daily' }))).toBe(true);
});

it('calls a claim paid only when the server said paid', () => {
  expect(claimWords({ state: 'claimed', paid: true, amount: 50 })).toEqual({
    paid: true,
    words: '50 Promo Chips Are In Your Wallet',
  });
  for (const answer of [
    null,
    { state: 'claimed' },
    { state: 'open', reason: 'busy' },
    { state: 'gone', reason: 'budget' },
  ])
    expect(claimWords(answer).paid).toBe(false);
});

it('every template but the blank task is ready to save as it stands', () => {
  for (const { key, draft } of PROMO_TEMPLATES) {
    if (key === 'task') {
      expect(promoProblem(draft)).not.toBeNull();
      continue;
    }
    expect(promoProblem(draft), key).toBeNull();
    expect(PROMO_BANNERS).toContain(draft.banner);
    const payload = promoPayload(draft);
    for (const value of Object.values(payload)) expect(Number.isNaN(value), key).toBe(false);
  }
  const night = promoPayload(PROMO_TEMPLATES.find((x) => x.key === 'midnight')!.draft);
  expect([night.from_minute, night.to_minute]).toEqual([1380, 1440]);
});

it('auto builds a week once', () => {
  const week = autoWeek('union', []);
  expect(week.length).toBeGreaterThanOrEqual(5);
  expect(week.length).toBeLessThanOrEqual(12);
  expect(week.every((d) => d.fund === 'union')).toBe(true);
  expect(
    autoWeek(
      'union',
      week.map((d) => d.title.toUpperCase())
    )
  ).toEqual([]);
});

it('refuses a promo that cannot pay itself or cannot open', () => {
  const drop = PROMO_TEMPLATES[0].draft;
  for (const bad of [
    { title: 'a' },
    { reward: '' },
    { reward: '1.005' },
    { reward: '600' },
    { max_claims: '1.5' },
    { from: '10:00', to: '09:00' },
    { from: '10:00', to: '' },
    { starts_at: '2027-01-02T00:00', ends_at: '2027-01-01T00:00' },
  ])
    expect(promoProblem({ ...drop, ...bad }), JSON.stringify(bad)).not.toBeNull();
});

it('a saved promo goes back into the form and out again unchanged', () => {
  const sent = promoPayload({ ...PROMO_TEMPLATES[0].draft, id: 'x' });
  const back = draftFrom({
    ...sent,
    id: 'x',
    kind: 'chip_drop',
    fund: 'club',
  } as unknown as EngineCampaign);
  expect(promoPayload(back)).toEqual(sent);
});

it('shows the operator the server own words and nothing raw', () => {
  expect(engineError({ code: '22023', message: 'Fund The Promo Wallet First' })).toBe(
    'Fund The Promo Wallet First'
  );
  expect(engineError({ code: '42P01', message: 'relation does not exist' })).not.toContain(
    'relation'
  );
});

it('opens a page of the club the player is in', () => {
  expect(campaignPath('jackpot', 'c1')).toBe('/clubs/c1/jackpot');
  expect(campaignPath('rakeback', 'c1')).toBe('/rakeback?club=c1');
});
