/**
 * LAW: EVERY KIND OF GUARANTEED EVENT PUBLISHES ITS COVER READING (2027-01-01)
 *
 * WHY IT WAS WRONG. The ceilings of horsesPassOnceTheGuaranteeIsCovered.ts were switched on at 4:10 AM Chicago on
 * January 1: 137% bounty, 125% rebuy, 150% Free Buy. The Sunrise Bounty at 8:00 stopped at 138% of its 500. The
 * Morning Free Buy at 8:30 took 1,003 on 250. The overlay guard first asked how many more entries cover the
 * guarantee, and a free entry has no price to divide by, so horseOverlayRescueEntries threw on every cycle. The
 * catch around it then cleared the cover reading, which is the "not known" a Horse decides by as it always had.
 * The unit tests fed the reading to the decisions by hand, so the guard never ran on a Free Buy.
 *
 * WHAT HOLDS NOW. This law runs the guard itself over one event of each kind and then asks the decision a Horse
 * makes. A kind whose reading does not arrive fails here, whatever the reason.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  topUp: vi.fn(async (_id: string, _target: number, _opts?: unknown) => 0),
  rpc: vi.fn(),
  tables: new Map<string, unknown>(),
}));

vi.mock('./supabase/client.js', () => {
  const from = (table: string) => {
    const builder: Record<string, unknown> = {};
    for (const m of ['select', 'eq', 'in', 'gt', 'or', 'order', 'limit'])
      builder[m] = () => builder;
    builder.then = (resolve: (v: unknown) => unknown) =>
      Promise.resolve(
        table === 'tournament_players'
          ? { count: 200, error: null }
          : { data: h.tables.get(table) ?? [], error: null }
      ).then(resolve);
    return builder;
  };
  return { supabase: { from, rpc: h.rpc } };
});
vi.mock('./errorReporter.js', () => ({ reportError: vi.fn() }));
vi.mock('./financialAlerts.js', () => ({ raiseFinancialAlert: vi.fn(async () => undefined) }));
vi.mock('../maintenance/freezeState.js', () => ({ isMaintenanceFrozen: () => false }));
vi.mock('./TournamentRecurringService.js', () => ({
  TournamentRecurringService: class {
    topUpWithHorses = h.topUp;
  },
}));

import {
  COMPILED_RUNTIME_SETTINGS,
  engineRuntimeSettings,
} from '../engine/runtimeSettings/index.js';
import { horseTournamentRebuyShareFor } from '../tournament/horseTournamentRebuyChoice.js';
import { MIDWAY_FREE_BUY_FORMATS } from '../tournament/midwayFreeBuyPolicy.js';
import { reportError } from './errorReporter.js';
import { lateRegisterHorsesOnce, MIDWAY_UNION_ID } from './HorseOverlayGuard.js';
import { guaranteeShortNow, resetOverlayCalls } from './horseOverlayCover.js';
import {
  COVERED_POOL_CEILING_BOUNTY_SETTING,
  COVERED_POOL_CEILING_FREE_BUY_SETTING,
  COVERED_POOL_CEILING_REBUY_MTT_SETTING,
  guaranteeCoverNow,
  horseAddOnsThatFit,
  horseRebuyStanceNow,
  resetGuaranteeCoverReadings,
} from './horsesPassOnceTheGuaranteeIsCovered.js';

const START = Date.parse('2027-01-01T14:30:00Z');
const NOW = START + 20 * 60_000;

const event = {
  status: 'RUNNING',
  format_contract: 'mtt-v2',
  tournament_type: 'MTT',
  variant: 'freezeout',
  is_bounty: false,
  is_pko: false,
  is_mystery_bounty: false,
  is_rebuy: true,
  free_buy: false,
  start_time: new Date(START).toISOString(),
  started_at: new Date(START).toISOString(),
  current_level: 3,
  late_reg_levels: 11,
  rebuy_levels: 11,
  late_reg_mins: 60,
  prize_pool_finalized: false,
  min_players: 2,
  max_players: null,
};
/** One row per kind, as production stored them on January 1. */
const KINDS = [
  {
    kind: 'bounty',
    ceiling: 137,
    row: {
      ...event,
      id: '01ec1993-747a-45d9-9ef8-97e99d718f0d',
      name: 'Sunrise Bounty (NLH)',
      variant: 'bounty',
      is_bounty: true,
      bounty_amount: 2,
      buy_in_amount: 5,
      buy_in_fee: 0.5,
      rebuy_cost: 5.5,
      guaranteed_prize: 500,
    },
  },
  {
    kind: 'rebuy MTT',
    ceiling: 125,
    row: {
      ...event,
      id: '7333d746-1c2c-47ef-8756-7d38492b4ed7',
      name: '3 Chip Turbo (NLH)',
      buy_in_amount: 2.7,
      buy_in_fee: 0.3,
      rebuy_cost: 3,
      guaranteed_prize: 300,
    },
  },
  {
    kind: 'Free Buy',
    ceiling: 150,
    row: {
      ...event,
      id: '052ca0e1-c412-43d3-8cb3-01bd6db004f6',
      name: 'Morning Free Buy (NLH)',
      free_buy: true,
      buy_in_amount: 0,
      buy_in_fee: 0,
      rebuy_cost: 1,
      guaranteed_prize: 250,
    },
  },
] as const;

const run = async (row: (typeof KINDS)[number]['row'], netCoverage: number) => {
  h.tables.set('clubs', [{ id: MIDWAY_UNION_ID }]);
  h.tables.set('tournaments', [row]);
  h.rpc.mockImplementation(async (name: string) => ({
    data:
      name === 'fn_ca_guarantee_funding'
        ? { guarantee: row.guaranteed_prize, net_coverage: netCoverage }
        : true,
    error: null,
  }));
  await lateRegisterHorsesOnce(MIDWAY_UNION_ID, () => true, NOW);
};

beforeEach(() => {
  vi.mocked(reportError).mockClear();
  h.topUp.mockClear();
  resetGuaranteeCoverReadings();
  resetOverlayCalls();
  vi.spyOn(Date, 'now').mockReturnValue(NOW);
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(engineRuntimeSettings(), 'current').mockReturnValue({
    ...COMPILED_RUNTIME_SETTINGS,
    values: {
      ...COMPILED_RUNTIME_SETTINGS.values,
      [COVERED_POOL_CEILING_BOUNTY_SETTING]: 137,
      [COVERED_POOL_CEILING_REBUY_MTT_SETTING]: 125,
      [COVERED_POOL_CEILING_FREE_BUY_SETTING]: 150,
    },
  } as never);
});
afterEach(() => vi.restoreAllMocks());

describe.each(KINDS)('a guaranteed $kind event, through the guard', ({ row, ceiling }) => {
  it('publishes its reading, and the cycle reports no fault', async () => {
    await run(row, row.guaranteed_prize);
    expect(guaranteeCoverNow(row.id, NOW)).toMatchObject({
      guarantee: row.guaranteed_prize,
      netCoverage: row.guaranteed_prize,
      ceilingPct: ceiling,
    });
    expect(reportError).not.toHaveBeenCalled();
  });

  it('covered: the ordinary draw says no and only a thin field buys back', async () => {
    await run(row, row.guaranteed_prize);
    expect(horseRebuyStanceNow(row.id, NOW)).toBe('thinFieldOnly');
    expect(horseTournamentRebuyShareFor(row)).toBe(0);
  });

  it('at the ceiling: every rebuy and add-on is passed', async () => {
    await run(row, (row.guaranteed_prize * ceiling) / 100);
    expect(horseRebuyStanceNow(row.id, NOW)).toBe('pass');
    expect(horseAddOnsThatFit(guaranteeCoverNow(row.id, NOW))).toBe(0);
  });

  it('short of its guarantee: a Horse still buys back', async () => {
    await run(row, row.guaranteed_prize / 2);
    expect(horseRebuyStanceNow(row.id, NOW)).toBe('ordinary');
    expect(horseTournamentRebuyShareFor(row)).toBeGreaterThan(0);
    expect(horseAddOnsThatFit(guaranteeCoverNow(row.id, NOW))).toBeGreaterThan(0);
  });
});

describe('a free entry covers nothing, so the guard never asks for more of them', () => {
  const freeBuy = KINDS[2].row;

  it('a short Free Buy is not marked short and calls no overlay cover', async () => {
    await run(freeBuy, 100);
    expect(guaranteeShortNow(freeBuy.id, NOW)).toBe(false);
    for (const [, , opts] of h.topUp.mock.calls) expect(opts).not.toHaveProperty('overlayCover');
  });

  it('an unreadable funding answer is still "not known", and is still reported', async () => {
    await run(freeBuy, Number.NaN);
    expect(guaranteeCoverNow(freeBuy.id, NOW)).toBeNull();
    h.rpc.mockImplementation(async (name: string) =>
      name === 'fn_ca_guarantee_funding'
        ? { data: null, error: { message: 'timeout' } }
        : { data: true, error: null }
    );
    await lateRegisterHorsesOnce(MIDWAY_UNION_ID, () => true, NOW);
    expect(guaranteeCoverNow(freeBuy.id, NOW)).toBeNull();
    expect(reportError).toHaveBeenCalledWith(
      expect.anything(),
      'HorseOverlayGuard.net_overlay_funding_unreadable'
    );
  });
});

it('every guaranteed Free Buy on the daily board is covered by the Free Buy row above', () => {
  const guaranteed = Object.values(MIDWAY_FREE_BUY_FORMATS)
    .map((format) => format as Record<string, unknown>)
    .filter((format) => Number(format.guaranteedPrize) > 0);
  expect(guaranteed.length).toBeGreaterThan(0);
  for (const format of guaranteed) {
    expect(format.buyIn).toBe(0);
    expect(Number(format.rebuyCost)).toBeGreaterThan(0);
  }
});
