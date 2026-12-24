/**
 * LAW: A SETTLED KNOCKOUT IS ON THE WINNER'S HEAD AT THE NEXT DECISION (2026-12-22, PLO lead-24 worker evfix25).
 *
 * In a progressive-bounty event the bounty ledger settles a median 9.5 s after the hand that made the knockout, and
 * the winner is dealt his next hand after 7.2 s (7,442 knockouts, Dec 20-22: 63% not in the ledger at that deal). The
 * head every decision read was the ledger's, so it was the old one in 380 of 460 audited cases. The table that
 * settled the hand names the knockout; horseKnockoutHeadIsCurrentNextHand reads the heads with it applied.
 *
 * Pinned: the split is the ledger's own; the snapshot carries the raised head from the moment the hand settles and
 * drops it only when a ledger read that STARTED after the collection is published; off, a decision's state is the
 * same object; on, only the heads differ; and the settlement, the collection and the turn are wired to it.
 *
 * 2026-12-24 (worker fix28): the store is its own module, TournamentSettledKnockoutHeads.ts. It was first written
 * inside TournamentBrainContext.ts, graded source of an option that is on, and took the event's unit from that
 * file's tournament read, so the fix could not merge without making that option's evidence stale. Pinned since: the
 * context file holds no line of it, and the unit a head is split at is the one the tournament manager read from the
 * event's club row (the ledger's own rule), said at every write of that row, with "not read" a named value.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';

const h = vi.hoisted(() => ({ heads: {} as Record<string, number>, tournament: {} as object }));
vi.mock('./supabase.js', () => ({
  supabase: {
    from: (table: string) => {
      const rows = () =>
        table === 'tournament_players'
          ? Object.entries(h.heads)
              .sort()
              .map(([user_id, head]) => ({
                id: user_id,
                user_id,
                club_id: 'club',
                chips: 1000,
                status: 'playing',
                current_bounty: head,
                rebuys: 0,
                add_on: false,
                rebuy_prompt_until: null,
              }))
          : [];
      const chain: Record<string, unknown> = {};
      for (const m of ['select', 'eq', 'order', 'limit', 'in', 'gt', 'range'])
        chain[m] = () => chain;
      let after = '';
      chain.gt = (_key: string, value: string) => ((after = value), chain);
      const page = () => rows().filter((r) => r.id > after);
      const result = async () =>
        table === 'tournaments'
          ? { data: h.tournament, error: null }
          : { data: page(), error: null, count: page().length };
      chain.maybeSingle = result;
      chain.then = (ok: (v: unknown) => unknown, no: (e: unknown) => unknown) =>
        result().then(ok, no);
      return chain;
    },
    rpc: async (_n: string, args: { p_tournament_ids: string[] }) => ({
      error: null,
      data: {
        ok: true,
        admission_abi: 'legacy-capacity-v1',
        entries: args.p_tournament_ids.map((id) => ({
          tournament_id: id,
          format_contract: 'mtt-v1',
          effective_max_players: 100,
        })),
      },
    }),
  },
}));
vi.mock('./errorReporter.js', () => ({ reportError: vi.fn(), describeError: String }));

const brain = await import('./TournamentBrainContext.js');
const store = await import('./TournamentSettledKnockoutHeads.js');
const ctx = { ...brain, ...store };
const { DIAMOND_UNIT_CENTS, UNIT_CENTS_ASSET_NOT_READ, tournamentUnitCents } =
  await import('../tournament/tournamentUnit.js');
const {
  progressiveHeadShares,
  pendingKnockoutFrom,
  withPendingKnockout,
  headsWithPendingKnockouts,
} = await import('./TournamentPendingKnockouts.js');
const { knockoutHeadsDecisionContext } = await import('../engine/HorseLogic.js');

const T = 'event';
const settle = async () => {
  for (let i = 0; i < 30; i++) await vi.advanceTimersByTimeAsync(1);
};

describe('the split is the ledger\u2019s own (fn_collect_bounty)', () => {
  it('half the head to the one winner, the odd cent onto his head', () => {
    expect(progressiveHeadShares(1000, [{ userId: 'a', weight: 1 }], 1)).toEqual([
      { userId: 'a', toHeadCents: 500 },
    ]);
    expect(progressiveHeadShares(1001, [{ userId: 'a', weight: 1 }], 1)).toEqual([
      { userId: 'a', toHeadCents: 501 },
    ]);
  });
  it('a tied pot: by weight, floored but for the last, each share halved', () => {
    const shares = progressiveHeadShares(
      1001,
      [
        { userId: 'b', weight: 1 },
        { userId: 'a', weight: 1 },
      ],
      1
    );
    // a (first by id) gets 500: cash 250, head 250. b takes the rest, 501: cash 250, head 251.
    expect(shares).toEqual([
      { userId: 'a', toHeadCents: 250 },
      { userId: 'b', toHeadCents: 251 },
    ]);
  });
  it('an event paid in whole diamonds floors the cash to the unit', () => {
    expect(progressiveHeadShares(300, [{ userId: 'a', weight: 1 }], 100)).toEqual([
      { userId: 'a', toHeadCents: 200 },
    ]);
  });
  it('nothing without a head, a winner or a progressive event', () => {
    expect(progressiveHeadShares(0, [{ userId: 'a', weight: 1 }], 1)).toEqual([]);
    expect(progressiveHeadShares(1000, [], 1)).toEqual([]);
    const base = { handId: 'h', eliminatedUserId: 'x', claims: [{ userId: 'a', weight: 1 }] };
    const rest = { headsNow: { x: 1000, a: 1000 }, unitCents: 1, nowMs: 0 };
    expect(pendingKnockoutFrom({ ...base, ...rest, progressive: false })).toBeNull();
    expect(
      pendingKnockoutFrom({ ...base, ...rest, headsNow: { a: 5 }, progressive: true })
    ).toBeNull();
  });
  it('a winner who busts next keeps no head he won, and his own victor gets the raised one', () => {
    const rest = { unitCents: 1, nowMs: 0, progressive: true };
    const ledger = { x: 1000, a: 1000, b: 1000 };
    const first = pendingKnockoutFrom({
      handId: 'h1',
      eliminatedUserId: 'x',
      claims: [{ userId: 'a', weight: 1 }],
      headsNow: ledger,
      ...rest,
    })!;
    const now = headsWithPendingKnockouts(ledger, [first]);
    expect(now).toEqual({ x: 1000, a: 1500, b: 1000 });
    const second = pendingKnockoutFrom({
      handId: 'h2',
      eliminatedUserId: 'a',
      claims: [{ userId: 'b', weight: 1 }],
      headsNow: now,
      ...rest,
    })!;
    expect(headsWithPendingKnockouts(ledger, withPendingKnockout([first], second))).toEqual({
      x: 1000,
      a: 1000,
      b: 1750,
    });
  });
});

describe('the heads a decision can read from the moment the hand settles', () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: 1_000_000 });
    ctx.__clearTournamentBrainCache();
    ctx.__clearSettledKnockoutHeads();
    h.heads = { x: 10, a: 10, b: 10 };
    h.tournament = {
      format_contract: 'mtt-v1',
      tournament_type: 'MTT',
      status: 'RUNNING',
      game_type: 'NLH',
      variant: 'freezeout',
      max_players: 100,
      table_size: 6,
      payout_structure: [{ place: 1, percentage: 100 }],
      prize_pool: 100,
      bounty_pool: 100,
      is_pko: true,
      is_bounty: true,
      is_mystery_bounty: false,
      blind_structure: [
        { level: 1, smallBlind: 50, bigBlind: 100, ante: 100, durationMinutes: 10 },
      ],
      current_level: 0,
    };
  });
  afterEach(() => vi.useRealTimers());

  it('raised at settlement, held over an old ledger read, dropped for the ledger\u2019s own value', async () => {
    ctx.refreshTournamentBrainContext(T);
    await settle();
    expect(ctx.peekTournamentBrainContext(T)?.bountyByUser).toEqual({ x: 1000, a: 1000, b: 1000 });
    expect(ctx.headsAfterSettledKnockouts(T)).toBeNull();

    ctx.noteSettledTournamentKnockout(T, {
      handId: 'h1',
      eliminatedUserId: 'x',
      claims: [{ userId: 'a', weight: 1 }],
    });
    // Before any ledger write or read: the next deal already has it, and the ledger's own map is untouched.
    expect(ctx.headsAfterSettledKnockouts(T)).toEqual({ x: 1000, a: 1500, b: 1000 });
    expect(ctx.peekTournamentBrainContext(T)?.bountyByUser.a).toBe(1000);

    // A ledger read that ran before the collection still holds the old head: the knockout stays owed.
    await vi.advanceTimersByTimeAsync(21_000);
    ctx.refreshTournamentBrainContext(T);
    await settle();
    expect(ctx.headsAfterSettledKnockouts(T)?.a).toBe(1500);

    ctx.noteTournamentKnockoutCollected(T, 'h1', 'x');
    h.heads = { x: 0, a: 15, b: 10 };
    expect(ctx.headsAfterSettledKnockouts(T)?.a).toBe(1500);
    await vi.advanceTimersByTimeAsync(21_000);
    ctx.refreshTournamentBrainContext(T);
    await settle();
    expect(ctx.peekTournamentBrainContext(T)?.bountyByUser).toEqual({ a: 1500, b: 1000 });
    expect(ctx.headsAfterSettledKnockouts(T)).toBeNull();
  });

  it('moves nothing in an event without progressive heads', async () => {
    h.tournament = { ...h.tournament, is_pko: false };
    ctx.refreshTournamentBrainContext(T);
    await settle();
    expect(ctx.peekTournamentBrainContext(T)?.bountyByUser).toEqual({ x: 1000, a: 1000, b: 1000 });
    ctx.noteSettledTournamentKnockout(T, {
      handId: 'h1',
      eliminatedUserId: 'x',
      claims: [{ userId: 'a', weight: 1 }],
    });
    expect(ctx.headsAfterSettledKnockouts(T)).toBeNull();
  });
});

describe('the unit a head is split at is the one the tournament manager read', () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: 1_000_000 });
    ctx.__clearTournamentBrainCache();
    ctx.__clearSettledKnockoutHeads();
    // A head of 3.00: half is 1.50, which a whole-unit event cannot pay.
    h.heads = { x: 3, a: 10 };
    h.tournament = {
      format_contract: 'mtt-v1',
      tournament_type: 'MTT',
      status: 'RUNNING',
      game_type: 'NLH',
      variant: 'freezeout',
      max_players: 100,
      table_size: 6,
      payout_structure: [{ place: 1, percentage: 100 }],
      prize_pool: 100,
      bounty_pool: 100,
      is_pko: true,
      is_bounty: true,
      is_mystery_bounty: false,
      blind_structure: [
        { level: 1, smallBlind: 50, bigBlind: 100, ante: 100, durationMinutes: 10 },
      ],
      current_level: 0,
      // The context's own joined club row says Diamonds. The store must not read it: one reader of the unit.
      payout_club: { asset: 'diamonds', is_platform: true, union_id: null },
    };
  });
  afterEach(() => vi.useRealTimers());
  const knockOut = async () => {
    ctx.refreshTournamentBrainContext(T);
    await settle();
    ctx.noteSettledTournamentKnockout(T, {
      handId: 'h1',
      eliminatedUserId: 'x',
      claims: [{ userId: 'a', weight: 1 }],
    });
    return ctx.headsAfterSettledKnockouts(T)?.a;
  };

  it('the manager\u2019s unit floors the cash half, as the ledger does', async () => {
    const unit = tournamentUnitCents({ asset: 'diamonds', is_platform: true, union_id: null });
    expect(unit).toBe(DIAMOND_UNIT_CENTS);
    ctx.noteTournamentEventUnit(T, unit);
    expect(ctx.settledKnockoutUnitCents(T)).toBe(100);
    // 300 collected: cash floor(150) to the unit = 100, 200 onto the head.
    expect(await knockOut()).toBe(1200);
  });
  it('a chip event: the cent', async () => {
    ctx.noteTournamentEventUnit(T, tournamentUnitCents(null));
    expect(await knockOut()).toBe(1150);
  });
  it('not read is the named admission, and a failed read forgets the older one', async () => {
    expect(ctx.settledKnockoutUnitCents(T)).toBe(UNIT_CENTS_ASSET_NOT_READ);
    ctx.noteTournamentEventUnit(T, 100);
    ctx.noteTournamentEventUnit(T, null);
    expect(ctx.settledKnockoutUnitCents(T)).toBe(UNIT_CENTS_ASSET_NOT_READ);
    expect(await knockOut()).toBe(1000 + 300 - Math.floor(150 / UNIT_CENTS_ASSET_NOT_READ));
  });
  it('one event\u2019s unit is not another\u2019s', () => {
    ctx.noteTournamentEventUnit('other', 100);
    expect(ctx.settledKnockoutUnitCents(T)).toBe(UNIT_CENTS_ASSET_NOT_READ);
  });
});

describe('where the store lives and who says the unit', () => {
  const read = (p: string) => readFileSync(new URL(p, import.meta.url), 'utf8');
  it('the context file holds no line of the store (it is graded source of an option that is on)', () => {
    const context = read('./TournamentBrainContext.ts');
    for (const word of [
      'PendingKnockout',
      'SettledKnockout',
      'noteSettledTournamentKnockout',
      'noteTournamentKnockoutCollected',
      'headsAfterSettledKnockouts',
      'tournamentUnitCents',
    ])
      expect(context.includes(word), word).toBe(false);
  });
  it('the store reads the context only through its public functions and never a club row', () => {
    const src = read('./TournamentSettledKnockoutHeads.ts');
    const imports = [...src.matchAll(/^import[\s\S]*?from '([^']+)';/gm)].map((m) => m[1]).sort();
    expect(imports).toEqual([
      '../tournament/tournamentUnit.js',
      './TournamentBrainContext.js',
      './TournamentPendingKnockouts.js',
    ]);
    const code = src.replace(/\/\*[\s\S]*?\*\//g, '');
    expect(code).not.toMatch(/payout_club|tournamentUnitCents\(|supabase/);
  });
  it('the manager says the unit at every write of its club row', () => {
    const manager = read('../tournament/TournamentManagerBase.ts');
    const writes = [...manager.matchAll(/^\s*this\.tournamentClub = [^\n]*\n([^\n]*)\n/gm)];
    expect(writes.length).toBeGreaterThanOrEqual(3);
    for (const w of writes) expect(w[1].trim(), w[0]).toBe('this.publishTournamentUnit();');
    expect(manager).toMatch(
      /private publishTournamentUnit\(\): void \{\s*noteTournamentEventUnit\(this\.tournamentId, this\.tournamentUnit\(\)\);\s*\}/
    );
  });
});

describe('the decision', () => {
  const gs = {
    tournament: {
      bountyByUser: { a: 1000 },
      bountyByUserAfterKnockouts: { a: 1500 },
      playersLeft: 9,
    },
  } as never;
  it('off: the very same state', () => {
    expect(knockoutHeadsDecisionContext(gs, {})).toBe(gs);
    expect(knockoutHeadsDecisionContext(gs, { horseKnockoutHeadIsCurrentNextHand: false })).toBe(
      gs
    );
  });
  it('on: only the heads differ, and the second copy is gone so it is applied once', () => {
    const on = { horseKnockoutHeadIsCurrentNextHand: true };
    const next = knockoutHeadsDecisionContext(gs, on);
    expect(next.tournament).toEqual({ bountyByUser: { a: 1500 }, playersLeft: 9 });
    expect(knockoutHeadsDecisionContext(next, on)).toBe(next);
  });
});

it('settlement, collection and the turn are wired to it', () => {
  const read = (p: string) => readFileSync(new URL(p, import.meta.url), 'utf8');
  const settlement = read('../engine/ServerTableEngineSettlement.ts');
  // Named before EVERY call that wakes the manager: the callback starts the sweep that collects the bounty. Since
  // 2026-12-23 a hand with a bust calls it at the commit, long before the older call after the obligations.
  const noted = settlement.indexOf('noteSettledTournamentKnockout(String(');
  const wakes = [...settlement.matchAll(/this\.handCompleteCallback\(this\.tableId/g)];
  expect(noted).toBeGreaterThan(0);
  expect(settlement.lastIndexOf('noteSettledTournamentKnockout(String(')).toBe(noted);
  expect(wakes.length).toBeGreaterThanOrEqual(2);
  for (const wake of wakes) expect(noted).toBeLessThan(wake.index);
  expect(read('../tournament/TournamentManagerEliminations.ts')).toMatch(
    /noteTournamentKnockoutCollected\(this\.tournamentId, String\(handId\), eliminatedUserId\)/
  );
  expect(read('../engine/ServerTableEngineTurns.ts')).toMatch(
    /bountyByUserAfterKnockouts: headsAfterKnockouts/
  );
});
