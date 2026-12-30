/**
 * LAW: THE WALLET SAYS WHAT A PLAYER CAN CASH OUT, AND WHEN (2026-12-27).
 *
 * WHY THIS BROKE: the amount, the 14 days, the club's minimum, the 15th and the fees left were
 * each on a different screen, most of them only on the form he opens to ask. And when Dan ended
 * expiry dates on December 26 the rule changed in the database, while four screens kept the words
 * and the empty tiles for a warning that could never come again.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const read = vi.hoisted(() => ({ timeline: vi.fn() }));
vi.mock('../src/services/PromoPlayThroughService', () => ({
  readMyCashoutTimeline: read.timeline,
}));

import { PromoCashoutLimit } from '../src/components/wallet/PromoCashoutLimit';
import {
  dayOfMonth,
  parsePromoRules,
  PROMO_RULES_IN_TERMS,
} from '../src/services/PromoRulesService';
import type {
  PlayerCashoutTimeline,
  PromoPlayThroughSummary,
} from '../src/services/PromoPlayThroughService';
import { cashOutAnswer } from '../src/utils/cashOutAnswer';

const NOW = Date.parse('2026-12-28T18:00:00Z');
const summary = (over: Partial<PromoPlayThroughSummary> = {}): PromoPlayThroughSummary => ({
  locked: 0,
  open_grants: 0,
  fee_target: 0,
  fee_progress: 0,
  fee_remaining: 0,
  percent: 100,
  wallet: 200,
  cashable: 200,
  next_expiry_at: null,
  ...over,
});
const timeline = (over: Partial<PlayerCashoutTimeline> = {}): PlayerCashoutTimeline => ({
  clubId: 'c',
  minCashout: 50,
  cooldownHours: 0,
  cooldownNextEligibleAt: null,
  maxCashoutPerRequest: null,
  maxDailyCashout: null,
  used24h: 0,
  pendingCount: 0,
  hasPendingRequest: false,
  isPromoOnly: true,
  accountAgeEligibleAt: '2026-12-20T18:00:00Z',
  payoutOpensAt: '2027-01-15T06:00:00Z',
  items: [],
  ...over,
});
const answer = (s = summary(), t = timeline()) => cashOutAnswer(s, t, NOW);

afterEach(() => cleanup());

describe('what he can cash out, and when', () => {
  it('a free player: the amount, the owner and the 15th', () => {
    expect(answer()).toEqual({
      now: 200,
      lines: ['The Club Owner Approves It And Pays It From January 15.'],
    });
  });

  it('too new, or under the smallest cashout: nothing now, and why', () => {
    expect(answer(summary(), timeline({ accountAgeEligibleAt: '2027-01-03T18:00:00Z' }))).toEqual({
      now: 0,
      lines: [
        '200.00 Chips Are Ready. Your First Cashout Opens January 3.',
        'The Club Owner Approves It And Pays It From January 15.',
      ],
    });
    expect(answer(summary({ cashable: 30 }))).toEqual({
      now: 0,
      lines: ["Your Club's Smallest Cashout Is 50.00, So You Need 20.00 More."],
    });
  });

  it('a depositor: his own money any day, promo money from the 15th', () => {
    const depositor = { isPromoOnly: false, payoutOpensAt: null };
    expect(answer(summary(), timeline(depositor)).lines).toEqual([
      'Your Agent Can Approve It Any Day.',
    ]);
    const mixed = timeline({
      ...depositor,
      ownCashableNow: 120,
      promoPartOpensAt: '2027-01-15T06:00:00Z',
    });
    expect(answer(summary(), mixed)).toEqual({
      now: 200,
      lines: [
        'Up To 120.00 Goes To Your Agent Any Day. More Than That Includes Promo Money, Paid From January 15.',
      ],
    });
  });

  it('a request already waiting: how much, for whom, and from when', () => {
    const item = { id: 'r', amount: 60, status: 'pending', payoutOpensAt: '2027-01-15T06:00:00Z' };
    expect(
      answer(
        summary(),
        timeline({ hasPendingRequest: true, items: [item as PlayerCashoutTimeline['items'][0]] })
      )
    ).toEqual({
      now: 0,
      lines: [
        'Your 60.00 Chip Cashout Is Waiting For The Club Owner, Who Can Pay It From January 15.',
      ],
    });
  });

  it('what is still locked, with the fees it needs, and never more than his limit', () => {
    const s = summary({
      locked: 25,
      fee_target: 100,
      fee_progress: 60,
      fee_remaining: 40,
      profit_locked: 10,
      winnings_fee_target: 20,
      winnings_fee_progress: 0,
      winnings_fee_remaining: 20,
    });
    const said = answer(s, timeline({ promoOnlyRemainingCap: 150 }));
    expect(said.now).toBe(150);
    expect(said.lines.slice(1)).toEqual([
      '25.00 Free Chips Can Follow After 40.00 More In Fees.',
      '10.00 You Won With Free Chips Can Follow After That And 20.00 More In Fees.',
    ]);
    expect(answer(summary({ cashable: 0, wallet: 0 }))).toEqual({
      now: 0,
      lines: ['You Have No Chips To Cash Out.'],
    });
  });

  it('fees still owed on free chips: nothing now, and the two ways to change that', () => {
    const s = summary({ locked: 7.25, fee_remaining: 24.38, cashable: 135.6 });
    const t = timeline({
      promoFeesFirst: 24.38,
      promoReceived: 77.07,
      accountAgeEligibleAt: '2027-01-03T07:52:28Z',
    });
    expect(answer(s, t)).toEqual({
      now: 0,
      lines: [
        'Pay 24.38 More In Fees On Your Free Chips Before You Can Cash Out. Your Target Is 4 Times All 77.07 Promo Chips Received. Deposits Do Not Reduce It.',
        'Your First Cashout Opens January 3.',
        'The Club Owner Approves It And Pays It From January 15.',
      ],
    });
    // The form cannot send what the database will refuse.
    const form = readFileSync(
      join(__dirname, '../src/components/wallet/CashoutRequestModal.tsx'),
      'utf8'
    );
    expect(form).toMatch(/const canRequest =[^;]*!promoFeesFirst &&/);
    expect(form).toContain('data-testid="checklist-promo-fees-first"');
  });

  it('is in the wallet, and says nothing to a player who never had promo chips', async () => {
    read.timeline.mockResolvedValue(timeline());
    const view = render(<PromoCashoutLimit clubId="c" summary={summary()} />);
    expect((await screen.findByTestId('promo-cashout-answer')).textContent).toContain(
      '200.00 Chips Now'
    );
    view.unmount();
    read.timeline.mockResolvedValue(timeline({ accountAgeEligibleAt: null, isPromoOnly: false }));
    const none = render(<PromoCashoutLimit clubId="c" summary={summary()} />);
    await vi.waitFor(() => expect(read.timeline).toHaveBeenCalledTimes(2));
    expect(none.container.textContent).toBe('');
    const wallet = readFileSync(join(__dirname, '../src/pages/PlayerWalletPage.tsx'), 'utf8');
    expect(wallet).toContain('<PromoCashoutLimit clubId={currentClubId} summary={promoSummary} />');
  });
});

describe('the rules the pages print', () => {
  it('all of them are read or none, and the day is said in words', () => {
    const row = {
      fee_times: 4,
      limit_times: '100',
      limit_ends_at_deposit: 100,
      depositor_at: 25,
      account_age_days: 14,
      payout_day: 15,
      unplayed_days: 7,
      idle_winnings_days: 30,
    };
    expect(parsePromoRules(row)).toEqual(PROMO_RULES_IN_TERMS);
    expect(parsePromoRules({ ...row, payout_day: null })).toBeNull();
    expect(parsePromoRules({ ...row, fee_times: 'x' })).toBeNull();
    expect(parsePromoRules(null)).toBeNull();
    expect([1, 2, 3, 4, 11, 12, 13, 15, 21, 22, 23].map(dayOfMonth).join(' ')).toBe(
      '1st 2nd 3rd 4th 11th 12th 13th 15th 21st 22nd 23rd'
    );
  });
});

it('no promo screen says promo chips expire', () => {
  const files = execFileSync('git', ['ls-files', '-co', '--exclude-standard', 'src'], {
    cwd: join(__dirname, '..'),
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  })
    .split('\n')
    .filter((path) => /(promo|FollowUp)[^/]*\.tsx?$/i.test(path));
  expect(files.length).toBeGreaterThan(10);
  const claims = files.flatMap((path) => {
    const code = readFileSync(join(__dirname, '..', path), 'utf8').replace(
      /\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm,
      ''
    );
    return (
      code.match(
        /(?<!Do )(?:Promo|Free) Chips? (?:Expir|Start To Expire)\w*|Expiring In|Expires? Soon|Next Expiry/g
      ) ?? []
    ).map((words) => `${path}: ${words}`);
  });
  expect(claims).toEqual([]);
});

it('applies request, rolling and cooldown limits to the wallet answer', () => {
  const t = timeline({ maxCashoutPerRequest: 85, maxDailyCashout: 150, used24h: 65.01 });
  expect(answer(summary(), t).now).toBe(84.99);
  expect(answer(summary(), { ...t, used24h: 30 }).now).toBe(85);
  expect(answer(summary(), { ...t, used24h: 100.01 }).now).toBe(0);
  expect(answer(summary(), { ...t, cooldownNextEligibleAt: '2026-12-28T18:00:01Z' }).now).toBe(0);
});
