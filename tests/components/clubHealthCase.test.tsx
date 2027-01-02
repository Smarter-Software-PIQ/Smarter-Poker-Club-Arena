import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ rpc: vi.fn(), answers: {} as Record<string, unknown> }));
vi.mock('../../src/lib/supabase', () => ({ supabase: { rpc: h.rpc } }));
vi.mock('../../src/utils/errorReporter', () => ({ reportError: vi.fn() }));

import ClubHealthCase from '../../src/components/club/ClubHealthCase';
import { financialWeeks } from '../../src/services/clubHealthView';

/** Club Health, 2027-01-02: one place, each figure from the page that owns it, and "could not tell" is its own answer. */
let n = 0;
let CLUB = '';
const fail = (code = '57014') => ({ data: null, error: { code, message: 'statement timeout' } });
const ok = (data: unknown) => ({ data, error: null });

const HEALTH = () => ({
  success: true,
  club_id: CLUB,
  bank: 1234567.5,
  in_wallets: 120.25,
  at_tables: 40,
  with_horses: 0,
  events_due: 39,
  events_short: 29,
});
const BALANCE = (bank = {}, players = {}) => ({
  schema_version: 1,
  club_id: CLUB,
  as_of: '2027-01-02T07:00:00Z',
  scope: 'bank_and_player_baselines',
  bank: {
    status: 'verified',
    actual: '900',
    expected: '900',
    drift: '0',
    baseline_at: '2026-09-01T00:00:00Z',
    ...bank,
  },
  players: {
    status: 'verified',
    positions: 4,
    checked: 4,
    missing: 0,
    mismatches: 0,
    actual: '50',
    expected: '50',
    net_drift: '0',
    absolute_drift: '0',
    ...players,
  },
  inventory: { agent_wallets: '0', promo_wallets: '0', held_chips: '0', cash_stacks: '0' },
});
const WEEK = { visits: 5, lent: 1000, returned: 980, result: -20, rake: 15.2 };
const RECORD = () => ({
  success: true,
  club_id: CLUB,
  totals: { visits: 12, lent: 2400, returned: 2310.5, result: -89.5, rake: 41.2 },
  still_out: { visits: 1, lent: 200 },
  days: [],
  weeks: [
    { week_start: '2026-12-28', week_end: '2027-01-03', ...WEEK },
    { week_start: '2026-12-21', week_end: '2026-12-27', ...WEEK, visits: 0, rake: 0 },
  ],
});
/** Club Financials' own contract: the last seven days earn 10 a day, the seven before 4. */
const financials = ({ p_start, p_end }: { p_start: string; p_end: string }) => {
  const rake = p_end === financialWeeks()[0].end ? 10 : 4;
  const from = Date.parse(`${p_start}T00:00:00Z`);
  const zero = { bbj_drop: 0, pot_volume: 0, rakeback_paid: 0, agent_commissions: 0, union_fee: 0 };
  return {
    contract: 'ca_club_financials.v2',
    contract_version: 2,
    club_id: CLUB,
    requested_start: p_start,
    requested_end: p_end,
    range: { start: p_start, end: p_end, days: 7, first_day: '2026-01-01', series_from: p_start },
    union_id: null,
    totals: {
      ...zero,
      raked_hands: 7,
      gross_rake: rake * 7,
      net_rake: rake * 7,
      tournament_fees: 7,
      rakeback_rows: 0,
      union_statements: 0,
      union_squareup: 0,
      net_revenue: rake * 7 + 7,
    },
    daily: Array.from({ length: 7 }, (_, i) => ({
      ...zero,
      d: new Date(from + i * 86_400_000).toISOString().slice(0, 10),
      raked_hands: 1,
      gross_rake: rake,
      tournament_fees: 1,
    })),
    by_table: [],
    recent: [],
    data_updated_at: null,
    club_table_daily_updated_at: null,
    generated_at: new Date().toISOString(),
  };
};

beforeEach(() => {
  CLUB = `10000000-0000-4000-8000-${String(++n).padStart(12, '0')}`;
  h.answers = {
    fn_club_health: ok(HEALTH()),
    fn_cashier_conservation_report: ok(BALANCE()),
    fn_club_horse_record: ok(RECORD()),
    ca_club_members: ok([
      { last_active: new Date().toISOString(), total_count: 3 },
      { last_active: '2026-01-01T00:00:00Z', total_count: 3 },
      { last_active: null, is_online: true, total_count: 3 },
    ]),
  };
  h.rpc.mockReset();
  h.rpc.mockImplementation((name: string, args: never) =>
    Promise.resolve(
      h.answers[name] ?? (name === 'ca_club_financials' ? ok(financials(args)) : fail())
    )
  );
});
afterEach(cleanup);

const open = async () => {
  const view = render(<ClubHealthCase clubId={CLUB} />);
  await act(async () => void (await new Promise((done) => setTimeout(done, 20))));
  return view;
};
const tile = (label: string) =>
  [...(screen.getByText(label).closest('div')?.querySelectorAll('dd') ?? [])].map(
    (dd) => dd.textContent
  );

describe('who sees Club Health', () => {
  it.each([
    ['somebody the database refuses', () => ok({ success: false, error: 'Only The Owner' })],
    ['a database that does not have it yet', () => fail('PGRST202')],
    ['no answer', () => ok(null)],
  ])('%s is shown nothing, and nothing else is asked', async (_who, reply) => {
    h.answers.fn_club_health = reply();
    const { container } = await open();
    expect(container.innerHTML).toBe('');
    expect(h.rpc).toHaveBeenCalledTimes(1);
  });

  it('an owner whose read failed is told so, and can ask again', async () => {
    h.answers.fn_club_health = fail();
    await open();
    expect(screen.getByText('Club Health Could Not Be Read')).toBeTruthy();
    h.answers.fn_club_health = ok(HEALTH());
    fireEvent.click(screen.getByText('Try Again'));
    await screen.findByText('In The Club Bank');
    expect(screen.queryByText('Club Health Could Not Be Read')).toBeNull();
  });
});

describe('the figures', () => {
  it('are whole, and the rake is Club Financials own read over its own week', async () => {
    await open();
    expect(tile('In The Club Bank')).toEqual(['1,234,567.50']);
    expect(tile('In Player Wallets')).toEqual(['120.25']);
    expect(tile('At Cash Tables')).toEqual(['40']);
    expect(screen.queryByText('With Your Horses')).toBeNull();
    expect(tile('Gross Rake')).toEqual(['70', '28 In The 7 Days Before']);
    expect(tile('Tournament Fees')).toEqual(['7', '7 In The 7 Days Before']);
    expect(tile('Events That Did Not Fill')).toEqual(['29', 'Of 39']);
    expect(tile('Members Seen')).toEqual(['2', 'Of 3']);
  });

  it('the two weeks touch, and the first is the one Club Financials opens on', () => {
    expect(financialWeeks(new Date('2027-01-02T03:00:00Z'))).toEqual([
      { start: '2026-12-27', end: '2027-01-02' },
      { start: '2026-12-20', end: '2026-12-26' },
    ]);
  });

  it('one that could not be read says so, and is never nought', async () => {
    h.answers.ca_club_financials = fail();
    h.answers.ca_club_members = fail();
    await open();
    for (const label of ['Gross Rake', 'Tournament Fees', 'Members Seen'])
      expect(tile(label)).toEqual(['-', 'Could Not Be Read']);
    expect(tile('In The Club Bank')).toEqual(['1,234,567.50']);
  });
});

describe('whether the chips balance', () => {
  const says = async (reply: unknown) => {
    h.answers.fn_cashier_conservation_report = reply;
    await open();
    return screen.getByRole('status').textContent;
  };
  it('yes, only when the bank and every wallet were checked and match', async () => {
    expect(await says(ok(BALANCE()))).toBe(
      'The Chips BalanceThe Bank And 4 Wallets Match The Chip Record.Yes'
    );
  });
  it('no, and by how much', async () => {
    const answer = await says(
      ok(
        BALANCE(
          { status: 'attention', actual: '900', expected: '905.5', drift: '-5.5' },
          {
            status: 'attention',
            mismatches: 1,
            expected: '49',
            net_drift: '1',
            absolute_drift: '1',
          }
        )
      )
    );
    expect(answer).toContain('The Chips Do Not Balance');
    expect(answer).toContain('1 Wallet Does Not Match The Chip Record.');
    expect(answer).toMatch(/The Bank Is Off By .*5\.5/);
  });
  it.each([
    [
      'a wallet had nothing to be checked against',
      () => ok(BALANCE({}, { status: 'incomplete', positions: 5, missing: 1 })),
    ],
    [
      'the bank had nothing to be checked against',
      () => ok(BALANCE({ status: 'incomplete', expected: null, drift: null, baseline_at: null })),
    ],
    ['the check failed', () => fail()],
    ['the check contradicts itself', () => ok(BALANCE({ drift: '3' }))],
  ])('could not tell, when %s', async (_why, reply) => {
    const answer = await says(reply());
    expect(answer).toContain('Could Not Tell If The Chips Balance');
    expect(answer).not.toContain('Yes');
  });
});

describe('the Horse record', () => {
  it('shows lent, returned, result and rake, and the weeks that had any', async () => {
    await open();
    expect(tile('Chips Lent')).toEqual(['2,400']);
    expect(tile('Chips Returned')).toEqual(['2,310.50']);
    expect(tile('Bank Result')).toEqual(['-89.50']);
    expect(tile('Rake')).toEqual(['41.20']);
    expect(screen.getByText('Dec 28 To Jan 3')).toBeTruthy();
    expect(screen.queryByText('Dec 21 To Dec 27')).toBeNull();
    expect(screen.getByText('200 Chips Are Out With Horses Playing Now.')).toBeTruthy();
  });
  it('is not there for a club that never borrowed one, or a database without it', async () => {
    const none = { visits: 0, lent: 0, returned: 0, result: 0, rake: 0 };
    for (const reply of [
      ok({ ...RECORD(), totals: none, still_out: { visits: 0, lent: 0 }, weeks: [] }),
      fail('PGRST202'),
    ]) {
      h.answers.fn_club_horse_record = reply;
      await open();
      expect(screen.getByText('Club Health')).toBeTruthy();
      expect(screen.queryByText('Horse Record')).toBeNull();
      cleanup();
    }
  });
  it('says when it could not be read', async () => {
    h.answers.fn_club_horse_record = ok({ ...RECORD(), totals: null });
    await open();
    await waitFor(() =>
      expect(screen.getByText('The Horse Record Could Not Be Read')).toBeTruthy()
    );
  });
});
