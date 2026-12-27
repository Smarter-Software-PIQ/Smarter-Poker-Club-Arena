import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * RE-ENTRY NEVER CLOSES ON A FIELD ALREADY IN THE MONEY (owner, 2026-12-27).
 *
 * "THAT SHOULD NEVER ... HAPPEN EVER WHERE RE ENTRY IS OVER AND PLAYERS ARE IN
 * THE MONEY OR CLOSE TO IT". The December 24 PLO sold 132 rebuys and closed
 * with 22 of 61 players left: 176 of 179 horses out at the close of the PLO
 * events had lost a flat 70 percent draw that never looked at the field.
 */
const fixture = vi.hoisted(() => ({
  frozen: false,
  depth: { data: null as unknown, error: null as unknown },
  rpc: vi.fn(),
  from: vi.fn(),
}));
vi.mock('../services/supabase/client.js', () => ({
  supabase: { rpc: fixture.rpc, from: fixture.from },
  maintenanceSupabase: { rpc: fixture.rpc, from: fixture.from },
}));
vi.mock('../maintenance/freezeState.js', () => ({
  isMaintenanceFrozen: () => fixture.frozen,
  isTerminalSettlementFrozen: () => false,
}));
vi.mock('../services/errorReporter.js', () => ({ reportError: vi.fn(), reportWarning: vi.fn() }));
const { TournamentManagerEliminations } = await import('./TournamentManagerEliminations.js');
const { horseChoosesTournamentRebuy, rebuyFieldIsThin, THIN_FIELD_PLACES_MULTIPLE } =
  await import('./horseTournamentRebuyChoice.js');
const { horseRebuyAllowance, HORSE_MAX_REBUYS } = await import('../services/FreeBuy.js');
const { horseRebuyAnswerDueAtMs, REBUY_OFFER_MS } = await import('./horseTournamentRebuyTiming.js');

const event = 'cccccccc-0000-4000-8000-000000000001';
const HAND = 1_000_777;
const NOW = 1_800_000_000_000;
const ids = Array.from(
  { length: 12 },
  (_, i) => `cccccccc-0000-4000-8000-${String(i + 2).padStart(12, '0')}`
);
const saidNo = ids.filter((id) => !horseChoosesTournamentRebuy(event, id, HAND));
const DEEP = { players_left: 500, entries: 1000, paid_places: 100 };
const THIN = { players_left: 40, entries: 190, paid_places: 28 };

function setup() {
  fixture.from.mockImplementation(() => {
    let asked: string[] = [];
    const q: Record<string, unknown> = {};
    q.select = vi.fn(() => q);
    q.in = vi.fn((_c: string, list: string[]) => {
      asked = list;
      return q;
    });
    q.eq = vi.fn(async () => ({ data: asked.map((id) => ({ id })), error: null }));
    return q;
  });
  fixture.rpc.mockImplementation(async (name: string) => {
    if (name === 'fn_ca_tournament_rebuy_window') return { data: { open: true }, error: null };
    if (name === 'fn_ca_rebuy_field_depth') return fixture.depth;
    if (name === 'fn_decline_tournament_rebuy') return { data: { ok: true }, error: null };
    return { data: { success: true }, error: null };
  });
  return Object.assign(Object.create(TournamentManagerEliminations.prototype), {
    tournamentId: event,
    lifecycleJobs: new Set(),
    tournamentCache: { is_rebuy: true, free_buy: false },
    currentLevel: 3,
    running: true,
    eliminationMutationAllowed: () => true,
    requestEliminationSweep: vi.fn(),
    requestUrgentEliminationSweepAfter: vi.fn(),
  });
}
const ask = (manager: ReturnType<typeof setup>, users: string[], promptInMs = 10_000) =>
  manager.tryTournamentRebuys(
    users,
    new Map(users.map((id) => [id, HAND])),
    new Map(
      users.map((id) => [
        id,
        { handNumber: HAND, bustAtMs: NOW - 25_000, promptUntilMs: NOW + promptInMs },
      ])
    )
  );
const sent = (name: string) => fixture.rpc.mock.calls.filter((call) => call[0] === name).length;

beforeEach(() => {
  fixture.frozen = false;
  fixture.depth = { data: DEEP, error: null };
  vi.clearAllMocks();
  vi.spyOn(Date, 'now').mockReturnValue(NOW);
});
afterEach(() => vi.restoreAllMocks());

describe('a field near its paid places always buys back in', () => {
  it('is thin below three times the places it will pay, deep at it, and unknown when unread', () => {
    expect(THIN_FIELD_PLACES_MULTIPLE).toBe(3);
    expect(rebuyFieldIsThin({ players_left: 83, paid_places: 28 })).toBe(true);
    expect(rebuyFieldIsThin({ players_left: 84, paid_places: 28 })).toBe(false);
    for (const bad of [null, undefined, {}, [], 'x', { players_left: 5 }, { paid_places: 5 }])
      expect(rebuyFieldIsThin(bad)).toBeNull();
    expect(rebuyFieldIsThin({ players_left: 5, paid_places: 0 })).toBeNull();
  });

  it('turns every no into a rebuy in a thin field, with one read for the batch', async () => {
    expect(saidNo.length).toBeGreaterThan(1);
    fixture.depth = { data: THIN, error: null };
    const result = await ask(setup(), ids);
    expect([...result.rebought].sort()).toEqual([...ids].sort());
    expect(sent('fn_ca_rebuy_field_depth')).toBe(1);
    expect(sent('fn_decline_tournament_rebuy')).toBe(0);
  });

  it('keeps the owner share in a deep field', async () => {
    const result = await ask(setup(), ids);
    expect(result.rebought.size).toBe(ids.length - saidNo.length);
    expect(sent('fn_decline_tournament_rebuy')).toBe(saidNo.length);
  });

  it('never turns a rebuy down on a field it could not read', async () => {
    for (const depth of [
      { data: null, error: { message: 'unavailable' } },
      { data: {}, error: null },
    ]) {
      fixture.depth = depth;
      const manager = setup();
      const result = await ask(manager, saidNo);
      expect(result.answered.size).toBe(0);
      expect(manager.requestUrgentEliminationSweepAfter).toHaveBeenCalled();
    }
    expect(sent('fn_decline_tournament_rebuy')).toBe(0);
  });

  it('keeps a yes for the bust it was given to when the field deepens again', async () => {
    const manager = setup();
    fixture.depth = { data: THIN, error: null };
    const user = saidNo[0];
    const early = await manager.tryTournamentRebuys(
      [user],
      new Map([[user, HAND]]),
      new Map([[user, { handNumber: HAND, bustAtMs: NOW, promptUntilMs: NOW + 30_000 }]])
    );
    expect(early.deferredUntil.has(user)).toBe(true);
    fixture.depth = { data: DEEP, error: null };
    expect((await ask(manager, [user])).rebought.has(user)).toBe(true);
  });

  it('lifts a free-buy allowance in a thin field, never above the owner bound of five', () => {
    for (const id of ids) expect(horseRebuyAllowance(id, event, null, true)).toBe(HORSE_MAX_REBUYS);
    expect(HORSE_MAX_REBUYS).toBe(5);
  });

  /* The December 24 shape: 61 players, 171 busts before re-entry closed. */
  it.each([
    [61, 171],
    [67, 162],
    [71, 153],
  ])('closes %i players and %i busts with at least twice the places paid', (players, busts) => {
    const close = (rule: 'flat' | 'field') => {
      let left = players;
      let entries = players;
      for (let bust = 1; bust <= busts && left > 1; bust++) {
        const horse = `horse-${(bust * 7) % players}`;
        const thin = rebuyFieldIsThin({
          players_left: left - 1,
          paid_places: Math.max(1, Math.floor(entries * 0.15)),
        });
        if (horseChoosesTournamentRebuy(event, horse, bust) || (rule === 'field' && thin))
          entries++;
        else left--;
      }
      // Places as the entry close books them: never more than half of those left.
      const places = Math.floor(entries * 0.15);
      return { left, uncapped: places, places: Math.min(places, Math.floor(left / 2)) };
    };
    const before = close('flat');
    const after = close('field');
    expect(before.left).toBeLessThan(before.uncapped * 1.2);
    expect(after.left).toBeGreaterThan(after.uncapped * 1.25);
    expect(after.left).toBeGreaterThanOrEqual(after.places * 2);
    expect(after.left).toBeGreaterThan(before.left * 1.6);
  });
});

describe('a willing horse is never out because the server was busy or on a break', () => {
  const yes = ids.filter((id) => !saidNo.includes(id));

  it('sends a yes the server reached after the 30 seconds', async () => {
    const result = await ask(setup(), yes.slice(0, 3), -5_000);
    expect(result.rebought.size).toBe(3);
  });

  it('names a yes that is waiting for a purchase slot, so the sweep leaves it in', async () => {
    const manager = setup();
    manager.horseRebuyPending = new Map(
      Array.from({ length: 4 }, (_, i) => [`other-${i}`, new Promise(() => {})])
    );
    const result = await ask(manager, [yes[0]]);
    expect([...result.queued]).toEqual([yes[0]]);
    const src = readFileSync(
      join(dirname(fileURLToPath(import.meta.url)), 'TournamentManagerEliminations.ts'),
      'utf8'
    );
    expect(src).toMatch(/busted = busted\.filter\(\(b\) => !queued\.has\(b\.user_id\)\);/);
  });

  it('thinks again from the moment a held offer is asked again', () => {
    const bust = 1_000_000;
    const normal = horseRebuyAnswerDueAtMs(event, yes[0], HAND, bust, bust + REBUY_OFFER_MS)!;
    const resumed = bust + 420_000;
    expect(horseRebuyAnswerDueAtMs(event, yes[0], HAND, bust, resumed + REBUY_OFFER_MS)).toBe(
      resumed + (normal - bust)
    );
  });
});
