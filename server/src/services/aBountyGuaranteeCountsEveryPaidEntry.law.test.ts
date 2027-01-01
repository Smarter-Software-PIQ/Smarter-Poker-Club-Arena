/**
 * LAW: A BOUNTY EVENT'S GUARANTEE COUNTS EVERY PAID ENTRY (Dan 2026-12-22)
 * ═══════════════════════════════════════════════════════════════════════════
 * "for the mystery bounty we only need 400 entries to cover the guarantee.
 *  the 40k guarantee is for the 'whole prize pool' ... we only need 400
 *  entries total (with rebuys) we had close to 1k today. make sure that is
 *  adjusted in the horse registration logic, and for all other bounty and
 *  mystery bounty events."
 *
 * Measured on the 100 Chip Mystery Bounty of 2026-12-22 (40,000 guaranteed,
 * 90 an entry after rake): 557 entrants, 433 rebuys and 348 add-ons paid
 * 123,900 toward a guarantee 445 entries cover. The late-registration plan
 * sized the field in entrants and never counted what they bought afterwards.
 *
 * This pins the rule (bountyFieldCountsEveryPaidEntry.ts):
 *   - a guaranteed bounty, progressive knockout or mystery bounty MTT asks
 *     for entrants only until paid entries cover the guarantee;
 *   - the entrants still missing are spread over the rest of the window;
 *   - a covered event keeps the arrivals an unguaranteed event gets
 *     (lateRegistrationOutlivesTheGuarantee.law.test.ts);
 *   - the rule only ever lowers the ordinary count, "could not tell" leaves
 *     it alone, and the overlay cover and closing rescue still apply;
 *   - every other event is untouched.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const h = vi.hoisted(() => ({
  topUp: vi.fn(async (_id: string, _target: number, _opts?: unknown) => 0),
  rpc: vi.fn(),
  tables: new Map<string, unknown>(),
}));

vi.mock('./supabase/client.js', () => {
  const from = (table: string) => {
    const filters: string[] = [];
    const builder: Record<string, unknown> = {};
    for (const m of ['select', 'eq', 'in', 'gt', 'or', 'order', 'limit']) {
      builder[m] = (...args: unknown[]) => {
        filters.push(`${m}:${String(args[0])}`);
        return builder;
      };
    }
    builder.then = (resolve: (v: unknown) => unknown) => {
      if (table === 'tournament_players') {
        const counts = h.tables.get('tournament_players') as {
          late: number;
          live: number;
          all: number;
          addOn?: number;
        };
        const count = filters.includes('gt:registered_at')
          ? counts.late
          : filters.includes('in:status')
            ? counts.live
            : filters.includes('eq:add_on')
              ? (counts.addOn ?? 0)
              : counts.all;
        return Promise.resolve({ count, error: null }).then(resolve);
      }
      return Promise.resolve({ data: h.tables.get(table) ?? [], error: null }).then(resolve);
    };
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
  lateRegArrivalsFor,
  lateRegisterHorsesOnce,
  lateRegProgress,
  MIDWAY_UNION_ID,
  type LateRegEvent,
} from './HorseOverlayGuard.js';
import {
  bountyGuaranteeArrivals,
  isGuaranteedBountyMtt,
  openingDirectGoal,
  paidGuaranteeEntries,
  projectedMissingEntrants,
} from './bountyFieldCountsEveryPaidEntry.js';
import { guaranteeShortNow, resetOverlayCalls } from './horseOverlayCover.js';
import { mttPlannedField } from './mttHorseArrivalPlan.js';

const START = Date.parse('2026-12-23T03:00:00Z');
const MIN = 60_000;
const CYCLE = 2 * MIN;
const ID = 'cf3131a9-ff5e-4f35-b384-0eedc4f7b5bc';
const COVER = 445; // ceil(40,000 / 90)

const mystery = {
  id: ID,
  name: '100 Chip Mystery Bounty (NLH)',
  status: 'RUNNING',
  format_contract: 'mtt-v2',
  tournament_type: 'MTT',
  variant: 'mystery_bounty',
  is_bounty: true,
  is_pko: false,
  is_mystery_bounty: true,
  started_at: new Date(START).toISOString(),
  current_level: 2,
  late_reg_levels: 9,
  rebuy_levels: 12,
  late_reg_mins: 81,
  buy_in_amount: 90,
  buy_in_fee: 10,
  bounty_amount: 50,
  guaranteed_prize: 40000,
  prize_pool_finalized: false,
};

const arrival = (over: Partial<LateRegEvent> = {}): LateRegEvent => ({
  registrationOpen: true,
  tournament_id: ID,
  startedAtMs: START,
  nowMs: START + 30 * MIN,
  lateRegMins: 81,
  lateRegLevels: 9,
  currentLevel: 2,
  entriesAtStart: 203,
  plannedField: mttPlannedField(40000, 90, ID),
  lateEntries: 0,
  ...over,
});

describe('which events the rule covers', () => {
  it('a paid, guaranteed bounty, progressive knockout or mystery bounty MTT', () => {
    expect(isGuaranteedBountyMtt(mystery)).toBe(true);
    expect(isGuaranteedBountyMtt({ ...mystery, is_mystery_bounty: false })).toBe(true);
    expect(
      isGuaranteedBountyMtt({
        ...mystery,
        is_bounty: false,
        is_mystery_bounty: false,
        is_pko: true,
      })
    ).toBe(true);
  });

  it('never an ordinary MTT, an unguaranteed bounty, a satellite or a free entry', () => {
    const plain = { ...mystery, is_bounty: false, is_mystery_bounty: false };
    expect(isGuaranteedBountyMtt(plain)).toBe(false);
    expect(isGuaranteedBountyMtt({ ...mystery, guaranteed_prize: 0 })).toBe(false);
    expect(isGuaranteedBountyMtt({ ...mystery, satellite_target_id: 'x' })).toBe(false);
    expect(isGuaranteedBountyMtt({ ...mystery, buy_in_amount: 0, buy_in_fee: 0 })).toBe(false);
  });
});

describe('paid entries are net coverage over the entry amount', () => {
  it('counts first entries, rebuys and add-ons as the funding answer does', () => {
    expect(paidGuaranteeEntries({ net_coverage: 123900 }, 90)).toBe(1376);
    expect(paidGuaranteeEntries({ net_coverage: 40049.99 }, 90)).toBe(444);
    expect(paidGuaranteeEntries({ net_coverage: 40050 }, 90)).toBe(445);
    expect(paidGuaranteeEntries({ net_coverage: 0 }, 90)).toBe(0);
  });

  it('could not tell is null, never zero', () => {
    expect(paidGuaranteeEntries(null, 90)).toBeNull();
    expect(paidGuaranteeEntries({}, 90)).toBeNull();
    expect(paidGuaranteeEntries({ net_coverage: null }, 90)).toBeNull();
    expect(paidGuaranteeEntries({ net_coverage: 'x' }, 90)).toBeNull();
    expect(paidGuaranteeEntries({ net_coverage: -1 }, 90)).toBeNull();
    expect(paidGuaranteeEntries({ net_coverage: 500 }, 0)).toBeNull();
  });
});

describe('the guarantee asks for entrants only until paid entries cover it', () => {
  const base = {
    ordinary: 12,
    unguaranteed: 1,
    coveringEntries: COVER,
    progress: 0.5,
    windowMs: 81 * MIN,
    cycleMs: CYCLE,
  };

  it('a covered guarantee leaves only the arrivals an unguaranteed event gets', () => {
    expect(bountyGuaranteeArrivals({ ...base, paidEntries: COVER + 1 })).toBe(1);
    expect(bountyGuaranteeArrivals({ ...base, paidEntries: 1376 })).toBe(1);
    expect(bountyGuaranteeArrivals({ ...base, paidEntries: 1376, unguaranteed: 0 })).toBe(0);
  });

  it('spreads the entrants still missing over the cycles the window has left', () => {
    // 46 missing, half of an 81-minute window left: 21 cycles, 3 a cycle.
    expect(bountyGuaranteeArrivals({ ...base, paidEntries: 400 })).toBe(3);
    // The last cycle asks for everything still missing, up to the ordinary count.
    expect(bountyGuaranteeArrivals({ ...base, paidEntries: 440, progress: 1 })).toBe(6);
    expect(bountyGuaranteeArrivals({ ...base, paidEntries: 400, progress: 1 })).toBe(12);
  });

  it('only ever lowers the ordinary count', () => {
    for (const paidEntries of [0, 200, 400, 445, 446, 2000])
      for (const ordinary of [0, 1, 4, 12, 40])
        for (const unguaranteed of [0, 2, 60])
          expect(
            bountyGuaranteeArrivals({ ...base, ordinary, unguaranteed, paidEntries })
          ).toBeLessThanOrEqual(ordinary);
  });

  it('could not tell what is paid, or no cover to reach, is the ordinary plan', () => {
    expect(bountyGuaranteeArrivals({ ...base, paidEntries: null })).toBe(12);
    expect(bountyGuaranteeArrivals({ ...base, paidEntries: 500, coveringEntries: 0 })).toBe(12);
  });

  it('with no readable window the missing entrants are still bounded by the ordinary count', () => {
    expect(
      bountyGuaranteeArrivals({ ...base, paidEntries: 400, progress: null, windowMs: undefined })
    ).toBe(12);
  });
});

describe('the 2026-12-22 Mystery Bounty, replayed', () => {
  /** Walk the window as the guard does; every entrant rebuys at the measured rate. */
  function replay(bountyRule: boolean) {
    let late = 0;
    let lastArrivalMinute = 0;
    const paid = (minute: number) => {
      const roster = 203 + late;
      // A cautious 0.6 rebuys an entrant by the close (measured: 0.78).
      return roster + Math.floor(roster * 0.6 * Math.min(1, minute / 81));
    };
    for (let minute = 0; minute < 81; minute += 2) {
      const ev = arrival({ nowMs: START + minute * MIN, currentLevel: 0, lateEntries: late });
      const ordinary = lateRegArrivalsFor(ev);
      const want = bountyRule
        ? bountyGuaranteeArrivals({
            ordinary,
            unguaranteed: lateRegArrivalsFor({ ...ev, plannedField: mttPlannedField(0, 90, ID) }),
            coveringEntries: COVER,
            paidEntries: paid(minute),
            progress: lateRegProgress(ev),
            windowMs: 81 * MIN,
            cycleMs: CYCLE,
          })
        : ordinary;
      if (want > 0) lastArrivalMinute = minute;
      late += want;
    }
    return { entrants: 203 + late, paidAtClose: paid(81), lastArrivalMinute };
  }

  it('the entrant-sized plan alone overshoots the cover before any rebuy is counted', () => {
    const before = replay(false);
    expect(before.entrants).toBeGreaterThan(COVER);
    expect(before.paidAtClose).toBeGreaterThan(COVER * 1.5);
  });

  it('counting paid entries closes registration covered, and close to the cover', () => {
    const after = replay(true);
    const before = replay(false);
    expect(after.paidAtClose).toBeGreaterThanOrEqual(COVER + 1);
    // Above the cover only by what entrants already in went on to rebuy.
    expect(after.paidAtClose).toBeLessThanOrEqual(Math.ceil(COVER * 1.2));
    expect(after.paidAtClose).toBeLessThan(before.paidAtClose * 0.65);
    expect(after.entrants).toBeLessThan(COVER);
    expect(after.entrants).toBeLessThan(before.entrants * 0.7);
  });

  it('entrants keep arriving past the middle of the window instead of stopping at once', () => {
    expect(replay(true).lastArrivalMinute).toBeGreaterThan(40);
  });
});

describe('the guard applies the rule at the registration decision', () => {
  const funding = (net: number) => async (name: string) => ({
    data:
      name === 'fn_ca_guarantee_funding'
        ? { guarantee: 40000, net_coverage: net, house_posted: 0 }
        : true,
    error: null,
  });
  const ordinary = lateRegArrivalsFor(arrival());

  beforeEach(() => {
    h.topUp.mockClear();
    h.rpc.mockReset();
    h.tables.set('clubs', [{ id: MIDWAY_UNION_ID }]);
    h.tables.set('tournaments', [mystery]);
    h.tables.set('tournament_players', { late: 0, live: 200, all: 203 });
  });

  it('the fixture is a real reduction: the ordinary plan asks for more than a trickle', () => {
    expect(ordinary).toBeGreaterThan(4);
  });

  it('a covered mystery bounty takes no more than an unguaranteed event would', async () => {
    h.rpc.mockImplementation(funding(123900));
    await lateRegisterHorsesOnce(MIDWAY_UNION_ID, () => true, START + 30 * MIN);
    const floor = lateRegArrivalsFor(arrival({ plannedField: mttPlannedField(0, 90, ID) }));
    expect(floor).toBeLessThanOrEqual(2);
    if (floor === 0) expect(h.topUp).not.toHaveBeenCalled();
    else expect(h.topUp).toHaveBeenCalledWith(ID, 200 + floor, { allLanes: false });
  });

  it('a partly covered one is paced toward its cover, with the overlay cover still on', async () => {
    h.rpc.mockImplementation(funding(36000)); // 400 paid, 46 to go, 26 cycles left
    await lateRegisterHorsesOnce(MIDWAY_UNION_ID, () => true, START + 30 * MIN);
    expect(h.topUp).toHaveBeenCalledWith(ID, 202, { allLanes: false, overlayCover: true });
  });

  it('the closing rescue still asks for everything the guarantee is missing', async () => {
    h.rpc.mockImplementation(funding(36000)); // 45 entries short
    await lateRegisterHorsesOnce(MIDWAY_UNION_ID, () => true, START + 72 * MIN);
    expect(h.topUp).toHaveBeenCalledWith(ID, 245, { allLanes: false, overlayCover: true });
  });

  it('an unreadable funding answer leaves the ordinary plan', async () => {
    h.rpc.mockImplementation(async (name: string) =>
      name === 'fn_ca_guarantee_funding'
        ? { data: null, error: { message: 'timeout' } }
        : { data: true, error: null }
    );
    await lateRegisterHorsesOnce(MIDWAY_UNION_ID, () => true, START + 30 * MIN);
    expect(h.topUp).toHaveBeenCalledWith(ID, 200 + ordinary, { allLanes: false });
  });

  it('an event that is not a bounty keeps the ordinary plan', async () => {
    h.tables.set('tournaments', [
      { ...mystery, variant: 'freezeout', is_bounty: false, is_mystery_bounty: false },
    ]);
    h.rpc.mockImplementation(funding(123900));
    await lateRegisterHorsesOnce(MIDWAY_UNION_ID, () => true, START + 30 * MIN);
    expect(h.topUp).toHaveBeenCalledWith(ID, 200 + ordinary, { allLanes: false });
  });

  it('reads the bounty flags it decides on, before the cover, and nowhere near a payout', () => {
    const guard = readFileSync(join(__dirname, 'HorseOverlayGuard.ts'), 'utf8');
    const late = guard.slice(guard.indexOf('export async function lateRegisterHorsesOnce'));
    expect(late).toMatch(
      /satellite_target, variant, tournament_type, is_bounty, is_pko, is_mystery_bounty, is_rebuy'/
    );
    const rule = late.indexOf('want = bountyGuaranteeArrivals({');
    expect(rule).toBeGreaterThan(0);
    expect(rule).toBeLessThan(late.indexOf('const overlayCover = missing > 0;'));
    const pure = readFileSync(join(__dirname, 'bountyFieldCountsEveryPaidEntry.ts'), 'utf8')
      .split('\n')
      .filter((line) => !/^\s*(\*|\/\/|\/\*)/.test(line))
      .join('\n');
    expect(pure).not.toMatch(/supabase|\.rpc\(|payout|prize_pool|chip_ledger/i);
  });
});

describe('expected rebuys and add-ons count before they are bought (owner 2026-12-23)', () => {
  const at = {
    missingEntries: 242,
    entrants: 203,
    live: 203,
    progress: 0,
    rebuys: true,
    addOnAhead: true,
    addOnsTaken: 0,
  };

  it('a field whose rebuys and add-ons will cover the guarantee needs nobody else', () => {
    expect(projectedMissingEntrants({ ...at, missingEntries: 239 })).toBe(0);
    expect(projectedMissingEntrants(at)).toBe(2);
  });

  it('a freezeout with no add-on is still short by every missing entry', () => {
    expect(projectedMissingEntrants({ ...at, rebuys: false, addOnAhead: false })).toBe(242);
  });

  it('expects no more rebuys at the close, and no add-on twice', () => {
    const close = { ...at, progress: 1, live: 130, missingEntries: 150 };
    expect(projectedMissingEntrants({ ...close, addOnAhead: false })).toBe(150);
    expect(projectedMissingEntrants(close)).toBe(Math.ceil((150 - 91) / 1.48));
    expect(projectedMissingEntrants({ ...close, addOnsTaken: 91 })).toBe(Math.ceil(150 / 1.48));
  });

  it('could not tell is null, and it never exceeds the plain shortfall', () => {
    for (const bad of [
      { entrants: null },
      { live: null },
      { addOnsTaken: null },
      { progress: null },
    ])
      expect(projectedMissingEntrants({ ...at, ...bad })).toBeNull();
    for (const entrants of [0, 1, 50, 500])
      expect(projectedMissingEntrants({ ...at, entrants, live: entrants })).toBeLessThanOrEqual(
        242
      );
  });

  /** The real guard, every two minutes, with every horse it asks for admitted.
   *  `liveShare` is the share of entrants still in at the break; `taking` is the
   *  share of those who draw an add-on (owner 2026-12-26: 80% at random). */
  async function night(startField: number, rebuyRate: number, liveShare: number, taking = 0.8) {
    resetOverlayCalls();
    let entrants = startField;
    let shortAtBreak = false;
    const event = { ...mystery, is_rebuy: true, add_on_available: true, current_level: 0 };
    h.tables.set('clubs', [{ id: MIDWAY_UNION_ID }]);
    h.tables.set('tournaments', [event]);
    const rebuys = (p: number) => Math.floor(entrants * rebuyRate * p * p);
    for (let minute = 0; minute < 81; minute += 2) {
      const p = minute / 81;
      const live = Math.floor(entrants * (1 - (1 - liveShare) * p));
      h.tables.set('tournament_players', { late: entrants - startField, live, all: entrants });
      h.rpc.mockImplementation(async (name: string) => ({
        data:
          name === 'fn_ca_guarantee_funding'
            ? { guarantee: 40000, net_coverage: (entrants + rebuys(p)) * 90, house_posted: 0 }
            : true,
        error: null,
      }));
      h.topUp.mockImplementation(async (_id: string, target: number) => {
        entrants += target - live;
        return target - live;
      });
      await lateRegisterHorsesOnce(MIDWAY_UNION_ID, () => true, START + minute * MIN);
      shortAtBreak = guaranteeShortNow(ID, START + minute * MIN);
    }
    h.topUp.mockImplementation(async () => 0);
    const addOns = Math.floor(entrants * liveShare * taking);
    return { entrants, shortAtBreak, net: (entrants + rebuys(1) + addOns) * 90 };
  }

  it('the 2026-12-22 field ends covered and under 55,000, and is not short when the add-on opens', async () => {
    const r = await night(203, 0.777, 0.625);
    expect(r.net).toBeGreaterThanOrEqual(40000);
    expect(r.net).toBeLessThan(55000);
    expect(r.shortAtBreak).toBe(false);
  });

  it('holds at the higher rebuy rates of December 23 to 26, 2026, from every opening field those nights and the three before had', async () => {
    // Most of an opening field holds seats won in satellites, which no plan may turn away.
    for (const startField of [131, 137, 173, 181, 182, 195, 203])
      for (const [rebuyRate, liveShare] of [
        [0.932, 0.689],
        [0.909, 0.672],
        [1.117, 0.761],
        [1.037, 0.726],
      ]) {
        const r = await night(startField, rebuyRate, liveShare);
        const label = `${startField}/${rebuyRate}/${liveShare}`;
        expect(r.net, label).toBeGreaterThanOrEqual(40000);
        expect(r.net, label).toBeLessThan(55000);
      }
  });

  it('holds from a small or a large opening field, at every rate measured on this event', async () => {
    for (const startField of [54, 120, 179, 203, 225])
      for (const [rebuyRate, liveShare] of [
        [0.763, 0.673],
        [0.777, 0.625],
        [0.797, 0.721],
        [0.836, 0.667],
      ])
        // The 80% draw, and a field whose draw landed low or high.
        for (const taking of [0.72, 0.8, 0.88]) {
          const r = await night(startField, rebuyRate, liveShare, taking);
          const label = `${startField}/${rebuyRate}/${liveShare}/${taking}`;
          expect(r.net, label).toBeGreaterThanOrEqual(40000);
          expect(r.net, label).toBeLessThan(55000);
        }
  });

  it('horses buying in beside the satellite winners never carry it past 55,000 (2026-12-27)', async () => {
    const goal = (satelliteQualifiers: number, normalGoal: number) =>
      openingDirectGoal({
        normalGoal,
        guarantee: 40000,
        entryAmount: 90,
        satelliteQualifiers,
        addOnRate: 0.8,
      });
    // Up to 181 winners have opened it; 200 is more than its satellites have ever sent.
    for (const winners of [0, 54, 130, 140, 169, 181, 200])
      for (const normalGoal of [32, 48])
        for (const [rebuyRate, liveShare] of [
          [0.763, 0.673],
          [0.909, 0.672],
          [1.117, 0.761],
        ]) {
          const direct = goal(winners, normalGoal);
          const r = await night(winners + direct, rebuyRate, liveShare);
          const label = `${winners}+${direct}/${rebuyRate}/${liveShare}`;
          expect(r.net, label).toBeGreaterThanOrEqual(40000);
          expect(r.net, label).toBeLessThan(55000);
        }
    // An ordinary night keeps every direct buy-in; only a packed one gives way.
    expect(goal(140, 48)).toBe(48);
    expect(goal(181, 48)).toBeLessThan(48);
    expect(goal(400, 48)).toBe(1); // 0 would read as "no adjustment" to the ramp
  });

  it('still covers the guarantee when far fewer rebuys and add-ons come than expected', async () => {
    for (const startField of [54, 203]) {
      expect((await night(startField, 0.4, 0.5)).net).toBeGreaterThanOrEqual(40000);
      expect((await night(startField, 0.2, 0.35)).net).toBeGreaterThanOrEqual(40000);
    }
  });
});
