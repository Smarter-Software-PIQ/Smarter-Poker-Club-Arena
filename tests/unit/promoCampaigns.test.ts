import { expect, it, vi } from 'vitest';
import {
  autoWeek,
  campaignAction,
  campaignLine,
  campaignPath,
  campaignShows,
  claimWords,
  depositTextHref,
  draftFrom,
  engineError,
  normaliseCampaigns,
  normalisePayouts,
  normaliseRequests,
  normaliseResults,
  PROMO_TEMPLATES,
  promoPayload,
  promoProblem,
  requestStatusWords,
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
    'Cash Out After 4x In Fees',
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
  expect(campaignPath('jackpot', 'c1')).toBe('/clubs/c1?bbj=1');
  expect(campaignPath('rakeback', 'c1')).toBe('/rakeback?club=c1');
});

it('says both play through numbers, and only the ones the server sent', () => {
  expect(campaignLine(one({ winnings_play_through: 2 }))).toContain(
    'Cash Out After 4x In Fees, 2x On Winnings'
  );
  expect(campaignLine(one({}))).not.toContain('On Winnings');
  expect(campaignLine(one({ play_through: null, winnings_play_through: null }))).not.toContain(
    'Play Through'
  );
});

it('says a phone is needed before the deposit, and when a used-up week returns', () => {
  const ask = one({ contact_phone: '+17085550100', needs_phone: true });
  expect(campaignLine(ask)).toMatch(/^Verify Your Phone First .* Text 708-555-0100/);
  expect(campaignLine(one({ contact_phone: '+17085550100' }))).not.toContain('Verify');
  const gone = one({ state: 'gone', reason: 'budget', resets_at: '2026-12-28T06:00:00Z' });
  expect(campaignLine(gone)).toMatch(/All Claimed\. More (Sun|Mon)/);
  expect(
    claimWords({ state: 'gone', reason: 'budget', resets_at: '2026-12-28T06:00:00Z' })
  ).toEqual({
    paid: false,
    words: campaignLine(gone).split(' · ')[0],
  });
  expect(campaignLine(one({ state: 'gone', reason: 'fund' }))).toContain('Check Back Soon');
});

it('a reload bonus reads as what it is and texts the host', () => {
  const reload = one({
    kind: 'deposit_reload',
    title: 'Weekly Reload Bonus',
    match_percent: 10,
    max_bonus: 100,
    min_deposit: 20,
    cadence: 'weekly',
    contact_phone: '+17085550100',
  });
  const line = campaignLine(reload);
  for (const words of [
    'Text 708-555-0100 To Make A Deposit',
    'Up To 100 Promo Chips',
    'Your First Deposit Each Week',
    'Deposit 20 Or More',
    'Recent Cash Outs Come Off Your Deposit',
  ])
    expect(line).toContain(words);
  expect(line).not.toContain('First Deposit Only');
  // The text names the player by Poker Alias, never by player number (Dan, 2026-12-25).
  expect(decodeURIComponent(depositTextHref(reload, 'KingFish')!)).toBe(
    'sms:+17085550100?body=Hi, I Would Like To Make A Deposit And Get The 10% Weekly Reload Bonus. My Poker Alias Is KingFish On Smarter.Poker.'
  );
  expect(decodeURIComponent(depositTextHref(reload, 'KingFish')!)).not.toMatch(
    /Player \d|I Am Player/
  );
  expect(decodeURIComponent(depositTextHref(one({ contact_phone: '+17085550100' }))!)).toContain(
    'Make My First Deposit And'
  );
  expect(campaignLine({ ...reload, state: 'claimed' })).toContain('Back Next Week');
});

it('sends an audience, a held-out share and a reload the server accepts', () => {
  const draft = (key: string) => PROMO_TEMPLATES.find((x) => x.key === key)!.draft;
  expect(promoPayload(draft('reload'))).toMatchObject({
    kind: 'deposit_reload',
    cadence: 'weekly',
    min_deposit: 20,
    audience: 'all',
    holdout_percent: 0,
  });
  expect(promoPayload(draft('winback'))).toMatchObject({ kind: 'chip_drop', audience: 'quiet_14' });
  expect(promoPayload(draft('deposit'))).toMatchObject({ min_deposit: 1, cadence: 'once' });
  for (const holdout_percent of ['51', '-1', '2.5', ''])
    expect(promoProblem({ ...draft('deposit'), holdout_percent }), holdout_percent).not.toBeNull();
  const sent = promoPayload({ ...draft('reload'), id: 'r', holdout_percent: '10' });
  expect(
    promoPayload(
      draftFrom({
        ...sent,
        id: 'r',
        kind: 'deposit_reload',
        fund: 'club',
      } as unknown as EngineCampaign)
    )
  ).toEqual(sent);
  expect(autoWeek('club', []).some((d) => d.kind.startsWith('deposit'))).toBe(false);
});

it('reads requests, results and payouts, and drops what it cannot read', () => {
  expect(normaliseRequests({ allowed: false })).toBeNull();
  const asked = { id: 'q', player: 'Ann', player_number: 77, asked_at: 'a', times: 2 };
  const read = normaliseRequests({
    allowed: true,
    scope: 'agent',
    waiting: 1,
    requests: [
      { ...asked, status: 'waiting' },
      { ...asked, status: 'lost' },
    ],
  })!;
  expect(read.requests).toHaveLength(1);
  expect(read.requests[0]).toMatchObject({ playerNumber: '77', lastAskedAt: 'a', times: 2 });
  expect(requestStatusWords(read.requests[0])).toBe('Waiting For You');
  expect(normaliseResults({ allowed: false })).toBeNull();
  const [r] = normaliseResults({
    allowed: true,
    campaigns: [
      {
        id: 'a',
        kind: 'deposit_match',
        status: 'live',
        shown: 30,
        first_deposits: 6,
        held_out: { players: 10, first_deposits: 1 },
      },
    ],
  })!;
  expect([r.shown.players, r.shown.firstDeposits]).toEqual([30, 6]);
  expect([r.heldOut.players, r.heldOut.firstDeposits]).toEqual([10, 1]);
  expect(
    normalisePayouts({ payouts: [{ amount: 5, title: 'Drop', paid_at: 'x' }, { amount: 0 }] })
  ).toEqual([{ amount: 5, title: 'Drop', paidAt: 'x' }]);
  expect(normalisePayouts(null)).toEqual([]);
});

it('addresses an iPhone draft and encodes the entire alias as message text', () => {
  const c = one({ contact_phone: '+17085550100' });
  vi.stubGlobal('navigator', { userAgent: 'iPhone' });
  try {
    const href = depositTextHref(c, 'A+B & #1')!;
    expect(href.startsWith('sms:+17085550100&body=')).toBe(true);
    expect(href).toContain('A%2BB%20%26%20%231');
  } finally {
    vi.unstubAllGlobals();
  }
});
