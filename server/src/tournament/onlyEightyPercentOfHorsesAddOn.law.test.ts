/**
 * Owner, December 26, 2026, verbatim: "not every horse is supposed to take the
 * add on, only 80% of them are... CHANGE IT SO ONLY 80% OF THE HORSES AT RANDOM
 * TAKE THE ADD ON."
 *
 * The rate moved five times in ten weeks (90, 100, 74, 100, 80) because each
 * change edited one number with no law behind it. This runs the production
 * buying path (the batch door and the order that precedes it) and pins every
 * way the field could reach 100% again: the number, a short guarantee, a second
 * offer, an engine restart, a purchase that skips the draw, and a small field
 * whose separate draws all came up yes (18 of 18 on December 27).
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { GameServer } from '../GameServer.js';
import { setMaintenanceFrozen } from '../maintenance/freezeState.js';
import {
  EXPECTED_ADDONS_PER_ENTRANT,
  EXPECTED_ADDONS_PER_LIVE_PLAYER,
} from '../services/bountyFieldCountsEveryPaidEntry.js';
import {
  HORSE_ADDON_PARTICIPATION_RATE,
  horseAddOnRateFor,
  horsesTakingAddOn,
} from '../services/FreeBuy.js';
import { markGuaranteeShort, resetOverlayCalls } from '../services/horseOverlayCover.js';
import { supabase } from '../services/supabase.js';
import { TournamentManagerBase } from './TournamentManagerBase.js';

const EVENT = '1b2ca91c-2a46-4cbf-9c0a-d0b72890d329';
const mysteryBounty = {
  id: EVENT,
  tournament_type: 'MTT',
  union_id: 'fade0000-0000-0000-0000-000000000001',
  free_buy: false,
  buy_in_amount: 90,
  buy_in_fee: 10,
  is_mystery_bounty: true,
  guaranteed_prize: 40000,
};

class ProductionPath extends TournamentManagerBase {
  constructor() {
    super(EVENT, {} as GameServer);
    (this as any).lifecycleEpoch.begin();
    this.running = true;
    this.addOnPeriodTriggered = true;
    (this as any).addOnBreakActive = true;
    this.tournamentCache = {
      ...mysteryBounty,
      add_on_available: true,
      addon_from_start: false,
      addon_period_ends_at: new Date(Date.now() + 90_000).toISOString(),
    } as any;
  }
  protected override useBatchHorseAddOns(): boolean {
    return true;
  }
  protected override async broadcast(): Promise<boolean> {
    return true;
  }
  protected override startEliminationChecker(): void {}
  protected override async recalculateEliminatedPrizes(): Promise<boolean> {
    return true;
  }
  protected override requestUrgentEliminationSweepAfter(): void {}
  async offer() {
    this.eliminationSweepDeadlineAt = Date.now() + 5000;
    await this.tryTournamentAddOns();
  }
}

/** A seated field of horses, and the database's record of who bought or was ordered. */
function seatedHorses(count: number) {
  const ids = Array.from(
    { length: count },
    (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`
  );
  const bought = new Set<string>();
  const ordered = new Set<string>();
  vi.spyOn(supabase, 'from').mockImplementation((table: string) => {
    let batch = ids;
    const c: any = {};
    for (const step of ['select', 'eq', 'gt', 'order', 'limit', 'is']) c[step] = () => c;
    c.in = (_column: string, values: string[]) => {
      if (table === 'profiles') batch = values;
      return c;
    };
    c.then = (resolve: any) =>
      Promise.resolve({
        error: null,
        data:
          table === 'tournament_players'
            ? ids.map((id) => ({ id, user_id: id, add_on: bought.has(id) }))
            : table === 'tables'
              ? [{ id: 'table' }]
              : table === 'table_seats'
                ? ids.map((id) => ({ id, user_id: id }))
                : batch.map((id) => ({ id })),
      }).then(resolve);
    return c;
  });
  vi.spyOn(supabase, 'rpc').mockImplementation((async (name: string, args: any) => {
    if (name === 'fn_ca_order_tournament_horse_addons') {
      for (const id of args.p_user_ids) ordered.add(id);
      return { data: { ok: true, ordered: args.p_user_ids.length }, error: null };
    }
    if (name === 'fn_process_tournament_horse_addons_batch') {
      await new Promise((done) => setTimeout(done, 1_000));
      for (const id of args.p_horse_ids) bought.add(id);
      return {
        data: {
          ok: true,
          results: args.p_horse_ids.map((horse_id: string) => ({
            horse_id,
            ok: true,
            success: true,
            result: { success: true },
          })),
        },
        error: null,
      };
    }
    if (name === 'fn_ca_ready_tournament_addon_fees')
      return { data: { ok: true, done: true, cursor: null }, error: null };
    throw new Error(`unexpected purchase door ${name}`);
  }) as any);
  return { ids, bought, ordered };
}

async function offerOnce(manager: ProductionPath) {
  const pass = manager.offer();
  await vi.runAllTimersAsync();
  await pass;
}

beforeEach(() => {
  resetOverlayCalls();
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-12-27T04:20:08Z'));
});
afterEach(() => {
  resetOverlayCalls();
  vi.restoreAllMocks();
  vi.useRealTimers();
  setMaintenanceFrozen(false);
});

describe('only 80% of the horses, at random, take the add-on (owner 2026-12-26)', () => {
  it.each([false, true])(
    'the production path buys for the drawn 80% and nobody else (guarantee short: %s)',
    async (short) => {
      if (short) markGuaranteeShort(EVENT, 13);
      const f = seatedHorses(900); // under one 1,000-row page of the reader
      const drawn = horsesTakingAddOn(f.ids, EVENT).sort();
      expect(drawn).toHaveLength(720);

      const manager = new ProductionPath();
      await offerOnce(manager);
      expect([...f.bought].sort()).toEqual(drawn);
      expect([...f.ordered].sort()).toEqual(drawn);

      // A second offer, and a restarted engine that remembers nothing, sell no more.
      await offerOnce(manager);
      await offerOnce(new ProductionPath());
      expect([...f.bought].sort()).toEqual(drawn);
      expect([...f.ordered].sort()).toEqual(drawn);
    }
  );

  it.each([
    [2, 1],
    [9, 7],
    [14, 11],
    [18, 14],
    [26, 20],
    [137, 109],
  ])('a field of %s sends exactly %s, never all of it', async (count, takes) => {
    const f = seatedHorses(count);
    await offerOnce(new ProductionPath());
    expect(f.bought.size).toBe(takes);
    await offerOnce(new ProductionPath());
    expect(f.bought.size).toBe(takes);
  });

  it('an engine that restarts half way finishes the same 80%', async () => {
    const f = seatedHorses(100);
    const drawn = horsesTakingAddOn(f.ids, EVENT);
    // The dead engine had served the end of the draw, not a tidy prefix of it.
    for (const id of drawn.slice(50)) f.bought.add(id);
    await offerOnce(new ProductionPath());
    expect([...f.bought].sort()).toEqual([...drawn].sort());
  });

  it('is 80% in every paid event, whatever its format and whether or not it is short', () => {
    expect(HORSE_ADDON_PARTICIPATION_RATE).toBe(0.8);
    const formats = [
      mysteryBounty,
      { ...mysteryBounty, is_mystery_bounty: false },
      { ...mysteryBounty, is_mystery_bounty: false, is_pko: true },
      { ...mysteryBounty, is_mystery_bounty: false, is_bounty: true },
      { ...mysteryBounty, union_id: 'another-union' },
      { ...mysteryBounty, variant: 'satellite', satellite_target_id: 'target' },
      null,
    ];
    for (const missing of [0, 1, 500]) {
      markGuaranteeShort(EVENT, missing);
      for (const row of formats) expect(horseAddOnRateFor(row)).toBe(0.8);
    }
  });

  it('draws a different 80% in every event', () => {
    const ids = Array.from({ length: 2000 }, (_, i) => `horse-${i}`);
    const a = new Set(horsesTakingAddOn(ids, 'event-a'));
    const b = new Set(horsesTakingAddOn(ids, 'event-b'));
    const sitsOut = ids.filter((id) => !a.has(id));
    const sitsOutAgain = sitsOut.filter((id) => !b.has(id));
    // Independent draws: about one in five of those who sat out sits out again.
    expect(sitsOutAgain.length / sitsOut.length).toBeGreaterThan(0.12);
    expect(sitsOutAgain.length / sitsOut.length).toBeLessThan(0.28);
  });

  it('no engine purchase of an add-on can skip the draw', () => {
    const sources = readdirSync(__dirname)
      .filter((file) => file.endsWith('.ts') && !file.includes('.test'))
      .map((file) => readFileSync(join(__dirname, file), 'utf8'));
    const all = sources.join('\n');
    const count = (text: string) => all.split(text).length - 1;
    // One pool holds both purchase doors and the order, and it has one caller.
    expect(count("p_rebuy_type: 'addon'")).toBe(1);
    expect(count("rpc('fn_process_tournament_horse_addons_batch'")).toBe(1);
    expect(count("rpc('fn_ca_order_tournament_horse_addons'")).toBe(1);
    expect(count('this.offerAddOnsWhileTheFieldIsHeld(')).toBe(1);
    expect(count('await this.offerAddOnsWhileTheFieldIsHeld(rotated')).toBe(1);
    const manager = readFileSync(join(__dirname, 'TournamentManagerBase.ts'), 'utf8');
    const drawn = manager.indexOf('const eligibleHorseRows = horsesTakingAddOn(');
    const pending = manager.indexOf('const pendingHorseRows = eligibleHorseRows');
    const rotated = manager.indexOf('const rotated = pendingHorseRows');
    const offered = manager.indexOf('await this.offerAddOnsWhileTheFieldIsHeld(rotated');
    expect(drawn).toBeGreaterThan(0);
    expect([drawn, pending, rotated, offered]).toEqual(
      [drawn, pending, rotated, offered].sort((a, b) => a - b)
    );
  });

  it('the guarantee forecast expects fewer add-ons than the draw delivers', () => {
    // 0.625 is the lowest share of entrants seen still in at the break.
    expect(EXPECTED_ADDONS_PER_LIVE_PLAYER).toBeLessThanOrEqual(
      HORSE_ADDON_PARTICIPATION_RATE - 0.1
    );
    expect(EXPECTED_ADDONS_PER_ENTRANT).toBeLessThanOrEqual(HORSE_ADDON_PARTICIPATION_RATE * 0.625);
  });
});
