/**
 * LAW: A WHOLE MYSTERY BOUNTY NIGHT, UNDER EVERY LIVE RULE (2026-12-28)
 *
 * Dan 2026-12-22: the guarantee "is for the whole prize pool". 2026-12-23: "just
 * keep it under 55k in the future". 2026-12-26: "ONLY 80% OF THE HORSES".
 *
 * Each rule had its own test and passed it on December 27, when a change to
 * direct buy-ins (#14806) would have carried the pool past 55,000 while every
 * test stayed green. This plays the night through the real code in order:
 * satellite winners arriving, the opening ramp every 45 seconds, the late
 * registration guard every two minutes, rebuys, and the 80% draw at the break.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  topUp: vi.fn(async (_id: string, _target: number, _opts?: unknown) => 0),
  rpc: vi.fn(),
  tables: new Map<string, unknown>(),
}));

vi.mock('./supabase/client.js', () => {
  const from = (table: string) => {
    const filters: string[] = [];
    const builder: Record<string, unknown> = {};
    for (const m of ['select', 'eq', 'in', 'gt', 'or', 'order', 'limit'])
      builder[m] = (...args: unknown[]) => {
        filters.push(`${m}:${String(args[0])}`);
        return builder;
      };
    builder.then = (resolve: (v: unknown) => unknown) => {
      if (table !== 'tournament_players')
        return Promise.resolve({ data: h.tables.get(table) ?? [], error: null }).then(resolve);
      const c = h.tables.get(table) as { late: number; live: number; all: number };
      const count = filters.includes('gt:registered_at')
        ? c.late
        : filters.includes('in:status')
          ? c.live
          : filters.includes('eq:add_on')
            ? 0
            : c.all;
      return Promise.resolve({ count, error: null }).then(resolve);
    };
    return builder;
  };
  return { supabase: { from, rpc: h.rpc } };
});
vi.mock('./errorReporter.js', () => ({ reportError: vi.fn() }));
vi.mock('./financialAlerts.js', () => ({ raiseFinancialAlert: vi.fn(async () => undefined) }));
vi.mock('../maintenance/freezeState.js', () => ({ isMaintenanceFrozen: () => false }));
vi.mock('./TournamentRecurringService.js', async (original) => ({
  ...(await original<typeof import('./TournamentRecurringService.js')>()),
  TournamentRecurringService: class {
    topUpWithHorses = h.topUp;
  },
}));

import { lateRegisterHorsesOnce, MIDWAY_UNION_ID } from './HorseOverlayGuard.js';
import { isGuaranteedBountyMtt } from './bountyFieldCountsEveryPaidEntry.js';
import { horseAddOnRateFor, horsesTakingAddOn } from './FreeBuy.js';
import { resetOverlayCalls } from './horseOverlayCover.js';
import { MTT_PRESTART_TICK_MS, mttPrestartHorseTarget } from './TournamentRecurringService.js';

const START = Date.parse('2026-12-29T03:00:00Z'); // 9 PM in Chicago
const MIN = 60_000;
const NET = 90; // what each 100 entry, rebuy or add-on puts toward the guarantee
const LAST_ENTRY = 81; // minutes: nine 8-minute levels and the breaks between

const event = (id: string) => ({
  id,
  name: '100 Chip Mystery Bounty (NLH)',
  status: 'RUNNING',
  format_contract: 'mtt-v2',
  tournament_type: 'MTT',
  variant: 'mystery_bounty',
  is_bounty: true,
  is_pko: false,
  is_mystery_bounty: true,
  is_rebuy: true,
  add_on_available: true,
  started_at: new Date(START).toISOString(),
  current_level: 0,
  late_reg_levels: 9,
  rebuy_levels: 12,
  late_reg_mins: LAST_ENTRY,
  buy_in_amount: 90,
  buy_in_fee: 10,
  bounty_amount: 50,
  guaranteed_prize: 40000,
  prize_pool_finalized: false,
});

interface Night {
  id?: string;
  /** Seats won in the day's satellites. */
  winners: number;
  /** Rebuys for each entrant by the close, and the share still in at the break. */
  rebuyRate: number;
  liveShare: number;
  /** People who buy in directly; every one takes the add-on. */
  people?: number;
}

/** The field at 9 PM. It does not depend on what is bought later, so each is built once. */
const openings = new Map<string, number>();
function openField(id: string, winners: number, people: number): number {
  const key = `${id}/${winners}/${people}`;
  const built = openings.get(key);
  if (built !== undefined) return built;
  const row = event(id);
  // Of the winners measured December 21 to 27: all but about ten are in an hour
  // before the start, and four to six more arrive after it.
  const [lastHour, afterStart] = lateWinners(winners);
  let seated = winners - lastHour - afterStart;
  let entrants = seated + people;
  for (let ms = 8 * 60 * MIN - 1; ms > 0; ms -= MTT_PRESTART_TICK_MS) {
    const due = winners - afterStart - Math.ceil((lastHour * Math.min(ms, 60 * MIN)) / (60 * MIN));
    entrants += Math.max(0, due - seated);
    seated = Math.max(seated, due);
    const target = mttPrestartHorseTarget({
      tournamentId: id,
      msUntilStart: ms,
      maxPlayers: null,
      format_contract: row.format_contract,
      variant: row.variant,
      currentPlayers: entrants,
      satelliteQualifiers: seated,
      startTimeMs: START,
      recentSatelliteFinishes: ms < 60 * MIN ? 2 : 0,
      guaranteedPrize: row.guaranteed_prize,
      buyInPrizeShare: NET,
      guaranteedBounty: isGuaranteedBountyMtt(row),
    });
    entrants = Math.max(entrants, target);
  }
  openings.set(key, entrants);
  return entrants;
}
const lateWinners = (winners: number): [number, number] => [
  Math.min(10, winners),
  Math.min(6, Math.max(0, winners - 10)),
];

async function play({ id = 'night', winners, rebuyRate, liveShare, people = 4 }: Night) {
  resetOverlayCalls();
  const row = event(id);
  const [, afterStart] = lateWinners(winners);
  const opened = openField(id, winners, people);
  let entrants = opened;

  h.tables.set('clubs', [{ id: MIDWAY_UNION_ID }]);
  h.tables.set('tournaments', [row]);
  const rebuys = (p: number) => Math.floor(entrants * rebuyRate * p * p);
  for (let minute = 0; minute < LAST_ENTRY; minute += 2) {
    if (minute > 0 && minute <= afterStart * 2) entrants += 1;
    const p = minute / LAST_ENTRY;
    const live = Math.floor(entrants * (1 - (1 - liveShare) * p));
    h.tables.set('tournament_players', { late: entrants - opened, live, all: entrants });
    h.rpc.mockImplementation(async (name: string) => ({
      data:
        name === 'fn_ca_guarantee_funding'
          ? { guarantee: 40000, net_coverage: (entrants + rebuys(p)) * NET, house_posted: 0 }
          : true,
      error: null,
    }));
    h.topUp.mockImplementation(async (_id: string, target: number) => {
      entrants += target - live;
      return target - live;
    });
    await lateRegisterHorsesOnce(MIDWAY_UNION_ID, () => true, START + minute * MIN);
  }
  h.topUp.mockImplementation(async () => 0);

  const horsesIn = Array.from(
    { length: Math.max(0, Math.floor(entrants * liveShare) - people) },
    (_, i) => `horse-${i}`
  );
  const adding = horsesTakingAddOn(horsesIn, id, horseAddOnRateFor(row));
  const paid = entrants + rebuys(1) + adding.length + people;
  return { opened, entrants, horsesIn: horsesIn.length, adding: adding.length, pool: paid * NET };
}

/** Rebuys an entrant and the share still in at the break, December 22 to 27. */
const MEASURED: [number, number][] = [
  [0.763, 0.673],
  [0.777, 0.625],
  [0.797, 0.721],
  [0.836, 0.667],
  [0.909, 0.672],
  [0.95, 0.65],
  [1.037, 0.726],
  [1.117, 0.761],
];

describe('a whole Mystery Bounty night', () => {
  beforeEach(() => {
    h.topUp.mockClear();
    h.rpc.mockReset();
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
  });

  afterEach(() => vi.restoreAllMocks());

  it('ends between 40,000 and 55,000 from every field its satellites have sent, at every rate measured', async () => {
    // 131 to 183 winners in the seven nights to December 27; 0 and 200 are past both ends.
    for (const winners of [0, 54, 131, 144, 169, 183, 200])
      for (const [rebuyRate, liveShare] of MEASURED)
        for (const id of ['a', 'b']) {
          const r = await play({ id, winners, rebuyRate, liveShare });
          const label = `${winners} winners, ${rebuyRate} rebuys, ${liveShare} in: ${JSON.stringify(r)}`;
          expect(r.pool, label).toBeGreaterThanOrEqual(40000);
          expect(r.pool, label).toBeLessThan(55000);
        }
  }, 60_000);

  it('sends exactly 80% of the horses still in to the add-on, never one more', async () => {
    for (const winners of [54, 144, 200]) {
      const r = await play({ winners, rebuyRate: 0.95, liveShare: 0.65 });
      expect(r.horsesIn).toBeGreaterThan(80);
      expect(r.adding).toBe(Math.floor(r.horsesIn * 0.8 + 1e-9));
    }
  });

  it('never turns a satellite winner away, and opens with buy-ins beside them', async () => {
    const ordinary = await play({ winners: 144, rebuyRate: 0.95, liveShare: 0.65 });
    expect(ordinary.opened).toBeGreaterThan(144 + 30);
    const packed = await play({ winners: 260, rebuyRate: 0.95, liveShare: 0.65 });
    expect(packed.entrants).toBeGreaterThanOrEqual(260);
  });

  it('still covers the guarantee on a quiet night', async () => {
    for (const winners of [0, 54, 183])
      expect((await play({ winners, rebuyRate: 0.3, liveShare: 0.4 })).pool).toBeGreaterThanOrEqual(
        40000
      );
  });
});
