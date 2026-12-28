import { afterEach, describe, expect, it, vi } from 'vitest';
import { TournamentManagerBase } from './TournamentManagerBase.js';
import type { GameServer } from '../GameServer.js';
import { supabase } from '../services/supabase.js';
import { setMaintenanceFrozen } from '../maintenance/freezeState.js';

class Harness extends TournamentManagerBase {
  readonly notices: Array<{ event: string; payload: any }> = [];
  constructor(minutes: number, early = false, terms: Record<string, unknown> = {}) {
    super('00000000-0000-4000-8000-000000000077', {} as GameServer);
    (this as any).lifecycleEpoch.begin();
    this.running = true;
    this.tournamentEntryWindowClosed = true;
    this.tournamentCache = {
      addon_break_minutes: minutes,
      addon_from_start: early,
      late_reg_mins: 60,
      start_time: new Date().toISOString(),
      addon_cost: 1,
      addon_chips: 10000,
      late_reg_levels: 5,
      ...terms,
    } as any;
    (this as any).prizePoolFinalized = false;
    (this as any).requestEliminationSweep = vi.fn();
    (this as any).scheduleAddOnRetry = vi.fn();
    (this as any).scheduleAddOnBreak = vi.fn();
  }
  open() {
    return this.triggerAddOnPeriod();
  }
  protected override scheduleAddOnPeriodEnd(): void {}
  protected override async broadcast(event: string, payload?: any): Promise<boolean> {
    this.notices.push({ event, payload });
    return true;
  }
  protected override startEliminationChecker(): void {}
  protected override async recalculateEliminatedPrizes(): Promise<boolean> {
    return true;
  }
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  setMaintenanceFrozen(false);
});

describe('the real manager enforces one add-on break per event', () => {
  it.each([1, 5, 10])('uses 60 seconds despite a legacy %s-minute setting', async (minutes) => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-10-25T12:00:00Z'));
    setMaintenanceFrozen(false);
    let saved: any;
    const chain: any = {
      update: vi.fn((row: any) => {
        saved = { ...row, add_on_available: true, prize_pool_finalized: false, status: 'RUNNING' };
        return chain;
      }),
      eq: vi.fn(() => chain),
      in: vi.fn(() => chain),
      select: vi.fn(() => chain),
      maybeSingle: vi.fn(async () => ({ data: saved, error: null })),
    };
    vi.spyOn(supabase, 'from').mockReturnValue(chain);
    const m = new Harness(minutes);
    await m.open();
    expect(Date.parse(saved.addon_period_ends_at) - Date.parse(saved.addon_period_started_at)).toBe(
      60000
    );
    expect(m.notices.find((n) => n.event === 'ADDON_PERIOD_START')?.payload.durationSeconds).toBe(
      60
    );
    const end = saved.addon_period_ends_at;
    await m.open();
    expect(chain.update).toHaveBeenCalledTimes(1);
    expect(saved.addon_period_ends_at).toBe(end);
  });

  // Owner, December 27, 2026: reduced 35+ chip events (Nightly 35K and 100
  // Mystery Bounty) back to 60 seconds so every add-on break is one minute.
  it.each([
    ['Nightly 35K, 31.50 + 3.50', { buy_in_amount: 31.5, buy_in_fee: 3.5 }, {}, 60],
    ['a 100 chip Mystery Bounty', { buy_in_amount: 90, buy_in_fee: 10 }, {}, 60],
    ['34.99', { buy_in_amount: 31.5, buy_in_fee: 3.49 }, {}, 60],
    ['a 30 chip satellite', { buy_in_amount: 27, buy_in_fee: 3 }, {}, 60],
    ['35 Diamonds is not 35 chips', { buy_in_amount: 35, buy_in_fee: 0 }, { diamond: true }, 60],
    ['3,500 Diamonds', { buy_in_amount: 3150, buy_in_fee: 350 }, { diamond: true }, 60],
    ['an early offer', { buy_in_amount: 50, addon_from_start: true }, {}, 60],
  ])('%s breaks for its own length', async (_name, terms, arena: any, seconds) => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-23T02:53:00Z'));
    setMaintenanceFrozen(false);
    let saved: any;
    const chain: any = {
      update: vi.fn((row: any) => {
        saved = { ...row, add_on_available: true, prize_pool_finalized: false, status: 'RUNNING' };
        return chain;
      }),
      eq: vi.fn(() => chain),
      in: vi.fn(() => chain),
      select: vi.fn(() => chain),
      maybeSingle: vi.fn(async () => ({ data: saved, error: null })),
    };
    vi.spyOn(supabase, 'from').mockReturnValue(chain);
    const m = new Harness(1, false, terms);
    (m as any).tournamentClub = arena.diamond
      ? { asset: 'diamonds', is_platform: true, union_id: null }
      : { asset: 'chips', is_platform: false, union_id: null };
    await m.open();
    const start = Date.parse(saved.addon_period_started_at);
    const end = Date.parse(saved.addon_period_ends_at);
    expect(end - start).toBe(seconds * 1000);
    expect(m.notices.find((n) => n.event === 'ADDON_PERIOD_START')?.payload.durationSeconds).toBe(
      seconds
    );
    // The hold begins with the window, not part-way through it.
    expect((m as any).addOnBreakStartMs(saved.addon_period_ends_at)).toBe(start);
  });

  it('cannot open before the committed entry boundary, even with a legacy early flag', async () => {
    const from = vi.spyOn(supabase, 'from');
    const m = new Harness(1, true);
    (m as any).tournamentEntryWindowClosed = false;
    await m.open();
    expect(from).not.toHaveBeenCalled();
    expect(m.notices).toHaveLength(0);
  });

  it('gives legacy Free Buy settings only the same closing minute', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-10-25T12:00:00Z'));
    setMaintenanceFrozen(false);
    let saved: any;
    const chain: any = {
      update: vi.fn((row: any) => {
        saved = { ...row, add_on_available: true, prize_pool_finalized: false, status: 'RUNNING' };
        return chain;
      }),
      eq: vi.fn(() => chain),
      in: vi.fn(() => chain),
      select: vi.fn(() => chain),
      maybeSingle: vi.fn(async () => ({ data: saved, error: null })),
    };
    vi.spyOn(supabase, 'from').mockReturnValue(chain);
    await new Harness(5, true).open();
    expect(Date.parse(saved.addon_period_ends_at) - Date.parse(saved.addon_period_started_at)).toBe(
      60000
    );
  });
});
