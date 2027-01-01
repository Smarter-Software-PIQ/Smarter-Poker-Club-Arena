import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * LAW - A HORSE PASSES ON AN OPTIONAL BUY ONCE THE GUARANTEE IS COVERED (2027-01-01)
 *
 * WHY IT WAS WRONG. The owner's December 22 ruling (a guarantee counts every paid entry; the fleet covers a
 * guarantee and does not inflate it) reached only the code that SENDS Horses. The code that decides a Horse's
 * rebuy (a 70% draw, lifted to every bust in a "thin" field whose bar rises with each rebuy), its add-on (80%
 * of the Horses left) and its late entry once covered never read the pool. The 20 Chip Bounty of 2026-12-31 was
 * covered ten rebuys in and took 113 more and 21 add-ons: 3,462 on 1,000, every chip of it from Horses. The
 * 10 Chip Mystery Bounty that started after the arrivals rule was widened the same night ran to 2,378 on 1,000.
 *
 * WHAT HOLDS NOW. The overlay guard publishes its net-coverage reading with the event's ceiling, and all three
 * decisions read it (services/horsesPassOnceTheGuaranteeIsCovered.ts). This law runs the rebuy decision through
 * the tournament manager and pins the other two call sites, so none of them can go back to deciding blind.
 */
const fixture = vi.hoisted(() => ({
  depth: { data: null as unknown, error: null as unknown },
  rpc: vi.fn(),
  from: vi.fn(),
}));
vi.mock('../services/supabase/client.js', () => ({
  supabase: { rpc: fixture.rpc, from: fixture.from },
  maintenanceSupabase: { rpc: fixture.rpc, from: fixture.from },
}));
vi.mock('../maintenance/freezeState.js', () => ({
  isMaintenanceFrozen: () => false,
  isTerminalSettlementFrozen: () => false,
}));
vi.mock('../services/errorReporter.js', () => ({ reportError: vi.fn(), reportWarning: vi.fn() }));
const { TournamentManagerEliminations } = await import('./TournamentManagerEliminations.js');
const { horseChoosesTournamentRebuy } = await import('./horseTournamentRebuyChoice.js');
const { markGuaranteeCover, guaranteeCoverNow, resetGuaranteeCoverReadings } =
  await import('../services/horsesPassOnceTheGuaranteeIsCovered.js');

const event = 'dddddddd-0000-4000-8000-000000000001';
const HAND = 1_000_777;
const NOW = 1_800_000_000_000;
const ids = Array.from(
  { length: 12 },
  (_, i) => `dddddddd-0000-4000-8000-${String(i + 2).padStart(12, '0')}`
);
const saidNo = ids.filter((id) => !horseChoosesTournamentRebuy(event, id, HAND));
const DEEP = { players_left: 500, entries: 1000, paid_places: 100 };
const THIN = { players_left: 40, entries: 190, paid_places: 28 };
const cover = (netCoverage: number) => ({
  guarantee: 1000,
  netCoverage,
  entryWorth: 18,
  ceilingPct: 137,
});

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
const ask = (manager: ReturnType<typeof setup>, users: string[]) =>
  manager.tryTournamentRebuys(
    users,
    new Map(users.map((id) => [id, HAND])),
    new Map(
      users.map((id) => [
        id,
        { handNumber: HAND, bustAtMs: NOW - 25_000, promptUntilMs: NOW + 10_000 },
      ])
    )
  );
const sent = (name: string) => fixture.rpc.mock.calls.filter((call) => call[0] === name).length;

beforeEach(() => {
  resetGuaranteeCoverReadings();
  fixture.depth = { data: DEEP, error: null };
  vi.clearAllMocks();
  vi.spyOn(Date, 'now').mockReturnValue(NOW);
});
afterEach(() => vi.restoreAllMocks());

describe('a Horse passes on a rebuy once the guarantee is covered', () => {
  it('changes nothing while no reading is published (the compiled engine)', async () => {
    expect(saidNo.length).toBeGreaterThan(1);
    expect(saidNo.length).toBeLessThan(ids.length);
    const result = await ask(setup(), ids);
    expect(result.rebought.size).toBe(ids.length - saidNo.length);
    expect(sent('fn_decline_tournament_rebuy')).toBe(saidNo.length);
  });

  it('changes nothing while the guarantee is still short', async () => {
    markGuaranteeCover(event, cover(600), NOW);
    const result = await ask(setup(), ids);
    expect(result.rebought.size).toBe(ids.length - saidNo.length);
  });

  it('covered, in a deep field: every Horse passes, in its own offer', async () => {
    markGuaranteeCover(event, cover(1000), NOW);
    const result = await ask(setup(), ids);
    expect(result.rebought.size).toBe(0);
    expect(result.answered.size).toBe(ids.length);
    expect(sent('fn_decline_tournament_rebuy')).toBe(ids.length);
  });

  it('covered, in a thin field: the December 27 rule still buys back, and each yes is counted', async () => {
    markGuaranteeCover(event, cover(1000), NOW);
    fixture.depth = { data: THIN, error: null };
    const result = await ask(setup(), ids);
    expect([...result.rebought].sort()).toEqual([...ids].sort());
    expect(sent('fn_decline_tournament_rebuy')).toBe(0);
    expect(guaranteeCoverNow(event, NOW)?.netCoverage).toBe(1000 + ids.length * 18);
  });

  it('at the ceiling: a thin field passes too, and the field is not even read', async () => {
    markGuaranteeCover(event, cover(1360), NOW);
    fixture.depth = { data: THIN, error: null };
    const result = await ask(setup(), ids);
    expect(result.rebought.size).toBe(0);
    expect(sent('fn_decline_tournament_rebuy')).toBe(ids.length);
    expect(sent('fn_ca_rebuy_field_depth')).toBe(0);
  });

  it('a thin field stops buying back when the room under the ceiling is spent', async () => {
    // 1,370 is the ceiling; from 1,300 three more entries of 18 fit.
    markGuaranteeCover(event, cover(1300), NOW);
    fixture.depth = { data: THIN, error: null };
    const manager = setup();
    let bought = 0;
    for (const id of ids) bought += (await ask(manager, [id])).rebought.size;
    expect(bought).toBe(3);
    expect(guaranteeCoverNow(event, NOW)?.netCoverage).toBe(1354);
  });

  it('an unreadable field is still never a no', async () => {
    markGuaranteeCover(event, cover(1000), NOW);
    fixture.depth = { data: null, error: { message: 'unavailable' } };
    const manager = setup();
    const result = await ask(manager, ids);
    expect(result.answered.size).toBe(0);
    expect(sent('fn_decline_tournament_rebuy')).toBe(0);
    expect(manager.requestUrgentEliminationSweepAfter).toHaveBeenCalled();
  });
});

describe('no Horse buy decides without the cover reading', () => {
  const here = dirname(fileURLToPath(import.meta.url));
  const read = (p: string) =>
    readFileSync(join(here, p), 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/\/\/[^\n]*/g, '');
  const GUARD = read('../services/HorseOverlayGuard.ts');
  const ELIMINATIONS = read('TournamentManagerEliminations.ts');
  const BASE = read('TournamentManagerBase.ts');
  const CHOICE = read('horseTournamentRebuyChoice.ts');
  const REGISTRY = read('../engine/runtimeSettings/registry.ts');
  const ALL = [
    ...['TournamentManagerBase.ts', 'TournamentManagerEliminations.ts'].map(read),
    read('../services/TournamentRecurringService.ts'),
    read('../GameServer.ts'),
  ].join('\n');

  it('the guard publishes the reading with the funding it already reads, and clears it when unreadable', () => {
    expect(GUARD).toMatch(
      /markGuaranteeShort\(t\.id, missing, nowMs\);[\s\S]{0,400}guaranteeCoverReading\(\s*coveredPoolCeilingsFrom\(engineRuntimeSettings\(\)\.current\(\)\),\s*\{ \.\.\.t \},\s*funding\s*\)[\s\S]{0,80}markGuaranteeCover\(t\.id, cover, nowMs\);[\s\S]{0,80}catch \(error\) \{\s*markGuaranteeCover\(t\.id, null, nowMs\);/
    );
    // The row it classifies carries what the classification reads.
    expect(GUARD).toMatch(/bounty_amount, rebuy_cost, guaranteed_prize/);
  });

  it('late entries are lowered only when nothing is missing, before the Horses are sent', () => {
    const lowered = GUARD.indexOf(
      'if (!overlayCover) want = horseLateEntriesThatFit(cover, want, entryAmount > 0);'
    );
    const sentAt = GUARD.indexOf('seeder.topUpWithHorses(t.id, live + want');
    expect(lowered).toBeGreaterThan(0);
    expect(sentAt).toBeGreaterThan(lowered);
    expect(GUARD.match(/horseLateEntriesThatFit\(/g)).toHaveLength(1);
  });

  it('the rebuy decision asks the stance before it reads the field', () => {
    const stance = ELIMINATIONS.indexOf(
      'const stance = horseRebuyStanceFor({ ...t, id: this.tournamentId });'
    );
    expect(stance).toBeGreaterThan(ELIMINATIONS.indexOf('horseChoosesTournamentRebuy('));
    expect(ELIMINATIONS).toMatch(
      /const stance = horseRebuyStanceFor\(\{ \.\.\.t, id: this\.tournamentId \}\);\s*if \(stance !== 'ordinary'\) \{\s*choice = false;\s*choiceShare = 0;\s*\}\s*if \(!choice && \(stance !== 'pass' \|\| thinYes\.has\(bustKey\)\)\) \{\s*const thin = thinYes\.has\(bustKey\) \|\| \(await fieldIsThin\(\)\);/
    );
    // One place draws a Horse's tournament rebuy; a second would not ask.
    expect(ALL.match(/horseChoosesTournamentRebuy\(/g)).toHaveLength(1);
    expect(CHOICE).toMatch(/if \(horseRebuyStanceFor\(row\) !== 'ordinary'\) return 0;/);
  });

  it('the add-on takes its limit from the reading, once for the add-on period', () => {
    expect(BASE).toMatch(
      /if \(this\.addOnHorsesInAll === undefined\) \{\s*const fit = horseAddOnsThatFit\(guaranteeCoverNow\(this\.tournamentId\)\);/
    );
    const calls = [...ALL.matchAll(/horsesTakingAddOn\(/g)];
    expect(calls).toHaveLength(1);
    expect(BASE).toMatch(
      /horsesTakingAddOn\(\s*horseRead\.rows\.map\(\(horse\) => horse\.id\),\s*this\.tournamentId,\s*addOnRate,\s*alreadyTook,\s*this\.addOnHorsesInAll\s*\)/
    );
    expect(BASE).toMatch(/this\.addOnBatchCursor = null;\s*this\.addOnHorsesInAll = undefined;/);
  });

  it('the three ceilings stay registered, and ship off', () => {
    for (const key of ['Bounty', 'RebuyMtt', 'FreeBuy']) {
      expect(REGISTRY).toMatch(
        new RegExp(
          `key: 'tournamentSupply\\.coveredPoolCeilingPct${key}',\\s*kind: 'integer',\\s*min: 0,\\s*max: 400,\\s*compiledDefault: 0,`
        )
      );
    }
  });
});
