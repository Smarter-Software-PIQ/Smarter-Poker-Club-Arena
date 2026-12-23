/**
 * ═══════════════════════════════════════════════════════════════════════════════
 *  RABBIT HUNT — THE REVEAL, DRIVEN RATHER THAN GREPPED
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * The existing rabbit-hunt suite (tests/unit/rabbitHuntIsPaidFor.test.ts) is
 * thirty SOURCE-TEXT guards. They are good at what they do — they pin the shape
 * of a security hole so it cannot be reopened by an edit that looks innocent —
 * but every one of them passes on code that does not run. Rewrite
 * revealRabbitHunt with different wording and they all still go green while the
 * paywall is gone.
 *
 * So this file calls the real method. `revealRabbitHunt` is public and reads
 * only fields on the engine, so it can be exercised against a bare object with
 * the right shape — no table, no database, no hand. The one external call
 * (the billing RPC) is stubbed, which is the point: what is under test is the
 * ORDER of the gates and what is returned, not what Postgres does.
 *
 * Everything asserted here is a rule Dan stated:
 *   - only the player who paid sees the cards
 *   - VIP gets 100 a month free, then 5 diamonds
 *   - the offer follows the hand, not the table
 */
import { afterEach, describe, it, expect, vi, beforeEach } from 'vitest';

beforeEach(() => {
  vi.spyOn(Date, 'now').mockReturnValue(Date.UTC(2026, 11, 11, 18, 0, 0));
});

afterEach(() => {
  vi.restoreAllMocks();
});

// The RPC, the metadata insert, and - since the previous-hand widening of
// 2026-11-01 - the sealed-offer lookup are everything revealRabbitHunt
// reaches outside itself. `selectRow` answers the lookup per table name, so a
// test can put a persisted runout (or a durable receipt) behind the engine.
const rpc = vi.fn();
const revealInsert = vi.fn();
const selectRow = vi.fn();
const lastGt: Array<{ table: string; column: string; value: string }> = [];
// The entitlement answer. Unreadable unless a test says otherwise, so the profile row decides.
const readEntitlement = vi.fn();
vi.mock('../services/vipEntitlement.js', async (original) => ({
  ...(await original<typeof import('../services/vipEntitlement.js')>()),
  readVipEntitlement: (...args: unknown[]) => readEntitlement(...args),
}));
beforeEach(() => {
  readEntitlement.mockReset().mockRejectedValue(new Error('entitlement unreadable'));
});
vi.mock('../services/supabase.js', () => ({
  supabase: {
    rpc: (...args: unknown[]) => rpc(...args),
    from: (table: string) => {
      const chain = {
        eq: () => chain,
        gt: (column: string, value: string) => {
          lastGt.push({ table, column, value });
          return chain;
        },
        maybeSingle: () => Promise.resolve(selectRow(table)),
      };
      return {
        insert: (payload: unknown) => revealInsert(table, payload),
        upsert: (payload: unknown) => revealInsert(table, payload),
        select: () => chain,
      };
    },
  },
  loadTable: vi.fn(),
  updateTableStatus: vi.fn(),
  autoRebuyHorse: vi.fn(),
  markSeatAsLeft: vi.fn(),
  processLeavePending: vi.fn(),
  logBBJCollection: vi.fn(),
  logInsuranceSettlement: vi.fn(),
  logHandHistory: vi.fn(),
  processBBJPayout: vi.fn(),
  completeHandSnapshot: vi.fn(),
}));
vi.mock('../services/errorReporter.js', () => ({ reportError: vi.fn() }));

const { ServerTableEngineSettlement } = await import('./ServerTableEngineSettlement.js');
const { reportError } = await import('../services/errorReporter.js');

const HERO = 'hero-user-id';
const VILLAIN = 'villain-user-id';
const HAND = 1_000_042;

type Reveal = Awaited<
  ReturnType<InstanceType<typeof ServerTableEngineSettlement>['revealRabbitHunt']>
>;

/**
 * A minimal stand-in carrying only what revealRabbitHunt touches. Built from the
 * real prototype so the method under test is the shipped one.
 */
function makeEngine(overrides: Record<string, unknown> = {}) {
  const offer = {
    cards: [
      { rank: 'A', suit: 'hearts' },
      { rank: 'K', suit: 'spades' },
      { rank: 'Q', suit: 'clubs' },
      { rank: 'J', suit: 'diamonds' },
      { rank: 'T', suit: 'hearts' },
    ],
    boardLength: 0,
    eligible: new Set([HERO, VILLAIN]),
    revealed: new Set<string>(),
    purchaseRequestIds: new Map<string, string>(),
    offeredAt: Date.now(),
  };
  const engine = Object.create(ServerTableEngineSettlement.prototype) as Record<string, unknown>;
  Object.assign(engine, {
    tableId: 'table-1',
    handCount: HAND,
    tableInfo: { allow_rabbit_hunt: true },
    rabbitHuntOffers: new Map([[HAND, offer]]),
    rabbitHuntInFlight: new Set<string>(),
    ...overrides,
  });
  return {
    engine,
    offer,
    reveal: (userId = HERO, hand?: number): Promise<Reveal> =>
      (engine as unknown as InstanceType<typeof ServerTableEngineSettlement>).revealRabbitHunt(
        userId,
        hand
      ),
  };
}

beforeEach(() => {
  vi.mocked(reportError).mockClear();
  rpc.mockReset();
  revealInsert.mockReset();
  revealInsert.mockResolvedValue({ error: null });
  selectRow.mockReset();
  // Default: nothing persisted - the DB fallback finds no runout and no
  // receipt - and the caller is a plain member (the felt window needs no
  // VIP check at all, which 'the felt window is open to everyone' proves).
  selectRow.mockReturnValue({ data: null, error: null });
  rpc.mockResolvedValue({
    data: { success: true, source: 'vip_monthly', vip_remaining: 99, diamonds_spent: 0 },
    error: null,
  });
});

describe('who may buy a reveal', () => {
  it('a player who was dealt in gets the cards', async () => {
    const { reveal } = makeEngine();
    const r = await reveal();
    expect(r.success).toBe(true);
    expect(r.cards).toHaveLength(5);
  });

  it('a spectator is refused, and is never charged', async () => {
    const { reveal } = makeEngine();
    const r = await reveal('someone-who-was-watching');
    expect(r.success).toBe(false);
    expect(r.error).toMatch(/not dealt into/i);
    expect(r.cards).toBeUndefined();
    expect(rpc).not.toHaveBeenCalled();
  });

  it('a hand the engine no longer holds is refused, and is never charged', async () => {
    const { reveal } = makeEngine();
    const r = await reveal(HERO, HAND - 5);
    expect(r.success).toBe(false);
    expect(rpc).not.toHaveBeenCalled();
  });

  it('a table with rabbit hunt switched off refuses everyone', async () => {
    const { reveal } = makeEngine({ tableInfo: { allow_rabbit_hunt: false } });
    const r = await reveal();
    expect(r.success).toBe(false);
    expect(r.error).toMatch(/disabled/i);
    expect(rpc).not.toHaveBeenCalled();
  });
});

describe('how many cards, and which', () => {
  it('a pre-flop fold reveals the whole board', async () => {
    const { reveal } = makeEngine();
    expect((await reveal()).cards).toHaveLength(5);
  });

  it('a turn fold reveals only the river', async () => {
    const { engine, reveal } = makeEngine();
    (engine.rabbitHuntOffers as Map<number, { boardLength: number }>).get(HAND)!.boardLength = 4;
    const r = await reveal();
    expect(r.cards).toHaveLength(1);
    expect(r.board_length).toBe(4);
  });

  it('a hand that ran to the river has nothing to sell', async () => {
    const { engine, reveal } = makeEngine();
    (engine.rabbitHuntOffers as Map<number, { boardLength: number }>).get(HAND)!.boardLength = 5;
    const r = await reveal();
    expect(r.success).toBe(false);
    expect(rpc).not.toHaveBeenCalled();
  });
});

describe('the charge', () => {
  it('a VIP inside the monthly pool pays nothing and is told what is left', async () => {
    const { reveal } = makeEngine();
    const r = await reveal();
    expect(rpc).toHaveBeenCalledWith('fn_consume_rabbit_hunt_v2', {
      p_user_id: HERO,
      p_request_id: expect.any(String),
    });
    expect(r.source).toBe('vip_monthly');
    expect(r.diamonds_spent).toBe(0);
    expect(r.vip_remaining).toBe(99);
  });

  it('past the pool it costs diamonds, and the balance comes back a number', async () => {
    rpc.mockResolvedValue({
      data: { success: true, source: 'diamonds', diamonds_spent: 5, diamonds_remaining: 120 },
      error: null,
    });
    const { reveal } = makeEngine();
    const r = await reveal();
    expect(r.diamonds_spent).toBe(5);
    expect(r.diamonds_remaining).toBe(120);
    expect(typeof r.diamonds_remaining).toBe('number');
  });

  it('records one metadata-only reveal after payment and never stores the cards', async () => {
    rpc.mockResolvedValue({
      data: { success: true, source: 'diamonds', diamonds_spent: 5, diamonds_remaining: 120 },
      error: null,
    });
    const { reveal } = makeEngine();
    const result = await reveal();

    expect(result.success).toBe(true);
    expect(revealInsert).toHaveBeenCalledTimes(1);
    expect(revealInsert).toHaveBeenCalledWith('rabbit_hunt_reveals', {
      user_id: HERO,
      table_id: 'table-1',
      hand_number: HAND,
      charged: 5,
    });
    expect(JSON.stringify(revealInsert.mock.calls)).not.toMatch(/\"cards\"/);
  });

  it('returns paid cards when the metadata ledger is temporarily unavailable', async () => {
    revealInsert.mockResolvedValue({ error: new Error('ledger unavailable') });
    const result = await makeEngine().reveal();
    expect(result.success).toBe(true);
    expect(result.cards).toHaveLength(5);
  });

  it('a purchased pack reports what is left of it', async () => {
    rpc.mockResolvedValue({
      data: { success: true, source: 'purchased', diamonds_spent: 0, uses_remaining: 7 },
      error: null,
    });
    const r = await makeEngine().reveal();
    expect(r.source).toBe('purchased');
    expect(r.uses_remaining).toBe(7);
  });

  it('A REFUSED CHARGE REVEALS NOTHING', async () => {
    // The whole point of the paywall.
    rpc.mockResolvedValue({
      data: { success: false, error: 'insufficient_diamonds', cost: 5, diamonds_remaining: 2 },
      error: null,
    });
    const r = await makeEngine().reveal();
    expect(r.success).toBe(false);
    expect(r.cards).toBeUndefined();
    expect(r.error).toMatch(/not enough diamonds/i);
    expect(revealInsert).not.toHaveBeenCalled();
  });

  it('an RPC that throws reveals nothing either', async () => {
    rpc.mockRejectedValue(new Error('connection reset'));
    const r = await makeEngine().reveal();
    expect(r.success).toBe(false);
    expect(r.cards).toBeUndefined();
  });

  it('an unknown account is named, not lumped in with a shortfall', async () => {
    rpc.mockResolvedValue({ data: { success: false, error: 'unknown user' }, error: null });
    const r = await makeEngine().reveal();
    expect(r.success).toBe(false);
    expect(r.error).not.toMatch(/not enough diamonds/i);
  });
});

describe('paying twice for one reveal is impossible', () => {
  it('a second click returns the same cards and charges nothing', async () => {
    const { reveal } = makeEngine();
    const first = await reveal();
    expect(first.success).toBe(true);
    expect(rpc).toHaveBeenCalledTimes(1);

    const second = await reveal();
    expect(second.success).toBe(true);
    expect(second.cards).toEqual(first.cards);
    expect(second.source).toBe('already_revealed');
    expect(rpc).toHaveBeenCalledTimes(1);
  });

  it('two clicks racing the RPC bill once', async () => {
    // `revealed` is only written after the charge returns, so both callers pass
    // that check. Without the in-flight guard both would be billed.
    let release!: () => void;
    rpc.mockImplementation(
      () =>
        new Promise((resolve) => {
          release = () =>
            resolve({
              data: { success: true, source: 'diamonds', diamonds_spent: 5 },
              error: null,
            });
        })
    );
    const { reveal } = makeEngine();
    const a = reveal();
    const b = reveal();
    release();
    const [ra, rb] = await Promise.all([a, b]);
    expect(rpc).toHaveBeenCalledTimes(1);
    expect([ra.success, rb.success].filter(Boolean)).toHaveLength(1);
  });

  it('a failed charge does not lock the player out forever', async () => {
    // The in-flight marker is released in a finally. If it were not, a single
    // network blip would end rabbit hunt for that player until the engine
    // restarted.
    rpc.mockRejectedValueOnce(new Error('blip'));
    const { engine, reveal } = makeEngine();
    await reveal();
    expect((engine.rabbitHuntInFlight as Set<string>).has(HERO)).toBe(false);

    rpc.mockResolvedValue({
      data: { success: true, source: 'diamonds', diamonds_spent: 5 },
      error: null,
    });
    expect((await reveal()).success).toBe(true);
  });

  it('reuses the same purchase identity after a committed response is lost', async () => {
    const committedReceipts = new Map<string, Record<string, unknown>>();
    rpc.mockImplementation(
      async (_functionName: string, args: { p_user_id: string; p_request_id: string }) => {
        const existing = committedReceipts.get(args.p_request_id);
        if (existing) {
          return { data: { ...existing, idempotent: true }, error: null };
        }

        committedReceipts.set(args.p_request_id, {
          success: true,
          source: 'diamonds',
          diamonds_spent: 5,
          diamonds_remaining: 120,
        });
        // This is the ambiguous window: the database mutation committed, but
        // the engine never received its response and therefore did not mark the
        // cards revealed in memory.
        throw new Error('response lost after commit');
      }
    );

    const { offer, reveal } = makeEngine();
    const first = await reveal();
    expect(first.success).toBe(false);
    expect(first.cards).toBeUndefined();
    expect(offer.revealed.has(HERO)).toBe(false);

    const second = await reveal();
    expect(second.success).toBe(true);
    expect(second.cards).toHaveLength(5);
    expect(rpc).toHaveBeenCalledTimes(2);
    expect(rpc.mock.calls[0]?.[1]?.p_request_id).toBe(rpc.mock.calls[1]?.[1]?.p_request_id);
    expect(committedReceipts.size).toBe(1);
  });
});

describe('a previous hand is purchasable, by a VIP (Dan 2026-11-01)', () => {
  const PERSISTED_ROW = {
    data: {
      cards: [
        { rank: '9', suit: 'hearts' },
        { rank: '2', suit: 'clubs' },
      ],
      board_len: 3,
      eligible_user_ids: [HERO],
      created_at: new Date().toISOString(),
    },
    error: null,
  };
  const VIP_PROFILE = { data: { is_vip: true, vip_tier: null, vip_expires_at: null }, error: null };
  const PLAIN_PROFILE = {
    data: { is_vip: false, vip_tier: null, vip_expires_at: null },
    error: null,
  };
  /** Answer the three tables a previous-hand purchase can read. */
  const behindTheEngine = (rows: Record<string, unknown>) =>
    selectRow.mockImplementation((table: string) => rows[table] ?? { data: null, error: null });

  it('an aged in-memory offer still sells to a VIP - retention is the prune, not a clock', async () => {
    // The 90-second refusal ("That Hand Is Too Old To Rabbit Hunt") is gone
    // on purpose: the replayer buys previous hands, and the bound is the
    // rabbit_hunt_offers 1-day prune. Past the felt window it is the
    // previous-hand feature, so it asks for the VIP card first.
    behindTheEngine({ profiles: VIP_PROFILE });
    const { engine, reveal } = makeEngine();
    (engine.rabbitHuntOffers as Map<number, { offeredAt: number }>).get(HAND)!.offeredAt =
      Date.now() - 10 * 60 * 1000;
    const r = await reveal();
    expect(r.success).toBe(true);
    expect(rpc).toHaveBeenCalledTimes(1);
  });

  it('the felt window is open to everyone, with no VIP lookup at all', async () => {
    // The newest offer inside its 90-second beat is the original 2026-08-25
    // felt purchase. A plain member buys it exactly as before, and the
    // engine does not even read profiles to decide.
    const { reveal } = makeEngine();
    const r = await reveal();
    expect(r.success).toBe(true);
    expect(selectRow).not.toHaveBeenCalledWith('profiles');
  });

  it('a plain member is refused a previous hand BEFORE any charge', async () => {
    behindTheEngine({ profiles: PLAIN_PROFILE, rabbit_hunt_offers: PERSISTED_ROW });
    const { reveal } = makeEngine({ rabbitHuntOffers: new Map() });
    const r = await reveal(HERO, HAND);
    expect(r.success).toBe(false);
    expect(r.error).toMatch(/vip/i);
    expect(r.cards).toBeUndefined();
    expect(rpc).not.toHaveBeenCalled();
  });

  it('the free first week or a pass buys a previous hand, whatever the profile row says', async () => {
    readEntitlement.mockResolvedValue({
      endsAtMs: Date.now() + 1000,
      features: { rabbit_hunt: true },
    });
    behindTheEngine({ profiles: PLAIN_PROFILE, rabbit_hunt_offers: PERSISTED_ROW });
    const { reveal } = makeEngine({ rabbitHuntOffers: new Map() });
    expect((await reveal(HERO, HAND)).success).toBe(true);
    expect(readEntitlement).toHaveBeenCalledWith(HERO);
    expect(rpc).toHaveBeenCalledTimes(1);
  });

  it('an entitlement that has ended refuses it, even beside a stale VIP row', async () => {
    readEntitlement.mockResolvedValue({ endsAtMs: Date.now(), features: { rabbit_hunt: true } });
    behindTheEngine({ profiles: VIP_PROFILE, rabbit_hunt_offers: PERSISTED_ROW });
    const { reveal } = makeEngine({ rabbitHuntOffers: new Map() });
    expect((await reveal(HERO, HAND)).success).toBe(false);
    expect(rpc).not.toHaveBeenCalled();
  });

  it('an expired membership is a plain member, and a profiles fault fails closed', async () => {
    behindTheEngine({
      profiles: {
        data: {
          is_vip: true,
          vip_tier: null,
          vip_expires_at: new Date(Date.now() - 1000).toISOString(),
        },
        error: null,
      },
      rabbit_hunt_offers: PERSISTED_ROW,
    });
    const { reveal } = makeEngine({ rabbitHuntOffers: new Map() });
    expect((await reveal(HERO, HAND)).success).toBe(false);
    behindTheEngine({
      profiles: { data: null, error: new Error('db down') },
      rabbit_hunt_offers: PERSISTED_ROW,
    });
    const { reveal: reveal2 } = makeEngine({ rabbitHuntOffers: new Map() });
    const r2 = await reveal2(HERO, HAND);
    expect(r2.success).toBe(false);
    expect(rpc).not.toHaveBeenCalled();
  });

  it('a hand the map no longer holds is read back from the sealed offers table', async () => {
    const { reveal } = makeEngine({ rabbitHuntOffers: new Map() });
    behindTheEngine({ rabbit_hunt_offers: PERSISTED_ROW, profiles: VIP_PROFILE });
    const r = await reveal(HERO, HAND);
    expect(r.success).toBe(true);
    // A flop fold: the persisted turn and river, not a guess at five.
    expect(r.cards).toHaveLength(2);
    expect(r.board_length).toBe(3);
    expect(rpc).toHaveBeenCalledTimes(1);
  });

  it('the dealt-in gate holds on the DB path, and says nothing about the hand', async () => {
    // A saved run-out the caller was not dealt into answers exactly like a
    // hand with nothing saved: no "not dealt in", so the engine cannot be
    // used to learn how another player's hand ended.
    const { reveal } = makeEngine({ rabbitHuntOffers: new Map() });
    behindTheEngine({ rabbit_hunt_offers: PERSISTED_ROW, profiles: VIP_PROFILE });
    const r = await reveal(VILLAIN, HAND);
    const { reveal: revealMissing } = makeEngine({ rabbitHuntOffers: new Map() });
    behindTheEngine({ profiles: VIP_PROFILE });
    const missing = await revealMissing(VILLAIN, HAND);
    expect(r).toEqual(missing);
    expect(r.success).toBe(false);
    expect(r.error).toMatch(/no longer available/i);
    expect(r.cards).toBeUndefined();
    expect(rpc).not.toHaveBeenCalled();
    expect(selectRow).not.toHaveBeenCalledWith('rabbit_hunt_reveals');
  });

  it('the one-day limit is enforced by the purchase path, not only by the prune', async () => {
    // A saved run-out one minute past its day is refused even though the
    // prune has not deleted it yet - and the read itself asks only for rows
    // inside the day.
    lastGt.length = 0;
    behindTheEngine({
      rabbit_hunt_offers: {
        ...PERSISTED_ROW,
        data: {
          ...PERSISTED_ROW.data,
          created_at: new Date(Date.now() - 86_400_000 - 60_000).toISOString(),
        },
      },
      rabbit_hunt_reveals: { data: { hand_number: HAND }, error: null },
      profiles: VIP_PROFILE,
    });
    const { reveal } = makeEngine({ rabbitHuntOffers: new Map() });
    const r = await reveal(HERO, HAND);
    expect(r.success).toBe(false);
    expect(r.error).toMatch(/no longer available/i);
    expect(r.cards).toBeUndefined();
    expect(rpc).not.toHaveBeenCalled();
    const bound = lastGt.find((g) => g.table === 'rabbit_hunt_offers');
    expect(bound?.column).toBe('created_at');
    expect(Math.abs(Date.parse(bound!.value) - (Date.now() - 86_400_000))).toBeLessThan(5_000);

    // Inside the day, the same bought reveal re-opens free.
    behindTheEngine({
      rabbit_hunt_offers: {
        ...PERSISTED_ROW,
        data: {
          ...PERSISTED_ROW.data,
          created_at: new Date(Date.now() - 86_400_000 + 60_000).toISOString(),
        },
      },
      rabbit_hunt_reveals: { data: { hand_number: HAND }, error: null },
      profiles: PLAIN_PROFILE,
    });
    const { reveal: inside } = makeEngine({ rabbitHuntOffers: new Map() });
    const ok = await inside(HERO, HAND);
    expect(ok.success).toBe(true);
    expect(ok.source).toBe('already_revealed');
    expect(rpc).not.toHaveBeenCalled();
  });

  it('two simultaneous purchases of a saved hand bill once', async () => {
    behindTheEngine({ rabbit_hunt_offers: PERSISTED_ROW, profiles: VIP_PROFILE });
    let release!: () => void;
    rpc.mockImplementation(
      () =>
        new Promise((resolve) => {
          release = () =>
            resolve({
              data: { success: true, source: 'vip_monthly', vip_remaining: 99 },
              error: null,
            });
        })
    );
    const { reveal } = makeEngine({ rabbitHuntOffers: new Map() });
    const a = reveal(HERO, HAND);
    const b = reveal(HERO, HAND);
    await new Promise((r) => setTimeout(r, 0));
    release();
    const [ra, rb] = await Promise.all([a, b]);
    expect(rpc).toHaveBeenCalledTimes(1);
    expect([ra.success, rb.success].filter(Boolean)).toHaveLength(1);
  });

  it('a retry after a lost response reuses the same purchase on a saved hand', async () => {
    behindTheEngine({ rabbit_hunt_offers: PERSISTED_ROW, profiles: VIP_PROFILE });
    const committed = new Map<string, Record<string, unknown>>();
    rpc.mockImplementation(async (_fn: string, args: { p_request_id: string }) => {
      const prior = committed.get(args.p_request_id);
      if (prior) return { data: { ...prior, idempotent: true, consumed: false }, error: null };
      committed.set(args.p_request_id, { success: true, source: 'vip_monthly', consumed: true });
      throw new Error('response lost after commit');
    });
    const { reveal } = makeEngine({ rabbitHuntOffers: new Map() });
    expect((await reveal(HERO, HAND)).success).toBe(false);
    const { reveal: retry } = makeEngine({ rabbitHuntOffers: new Map() });
    const second = await retry(HERO, HAND);
    expect(second.success).toBe(true);
    expect(rpc).toHaveBeenCalledTimes(2);
    expect(rpc.mock.calls[0]?.[1]?.p_request_id).toBe(rpc.mock.calls[1]?.[1]?.p_request_id);
    expect(committed.size).toBe(1);
  });

  it('a retry that arrives after the day is refused without another charge', async () => {
    behindTheEngine({
      rabbit_hunt_offers: {
        ...PERSISTED_ROW,
        data: {
          ...PERSISTED_ROW.data,
          created_at: new Date(Date.now() - 86_400_000 - 1_000).toISOString(),
        },
      },
      profiles: VIP_PROFILE,
    });
    const { reveal } = makeEngine({ rabbitHuntOffers: new Map() });
    const r = await reveal(HERO, HAND);
    expect(r.success).toBe(false);
    expect(r.cards).toBeUndefined();
    expect(rpc).not.toHaveBeenCalled();
  });

  it('a saved row with no readable timestamp is refused, not treated as fresh', async () => {
    behindTheEngine({
      rabbit_hunt_offers: { ...PERSISTED_ROW, data: { ...PERSISTED_ROW.data, created_at: null } },
      profiles: VIP_PROFILE,
    });
    const { reveal } = makeEngine({ rabbitHuntOffers: new Map() });
    const r = await reveal(HERO, HAND);
    expect(r.success).toBe(false);
    expect(rpc).not.toHaveBeenCalled();
  });

  it('a durable receipt re-shows the bought reveal free, even to a lapsed member', async () => {
    // The free re-open sits BEFORE the VIP gate: a reveal the player already
    // paid for is theirs, whatever their membership is today.
    behindTheEngine({
      rabbit_hunt_offers: PERSISTED_ROW,
      rabbit_hunt_reveals: { data: { hand_number: HAND }, error: null },
      profiles: PLAIN_PROFILE,
    });
    const { reveal } = makeEngine({ rabbitHuntOffers: new Map() });
    const r = await reveal(HERO, HAND);
    expect(r.success).toBe(true);
    expect(r.source).toBe('already_revealed');
    expect(rpc).not.toHaveBeenCalled();
  });

  it('a lookup fault answers unavailable - never a throw, never a charge', async () => {
    const { reveal } = makeEngine({ rabbitHuntOffers: new Map() });
    selectRow.mockImplementation(() => {
      throw new Error('postgrest down');
    });
    const r = await reveal(HERO, HAND);
    expect(r.success).toBe(false);
    expect(r.error).toMatch(/no longer available/i);
    expect(rpc).not.toHaveBeenCalled();
  });
});

describe('metadata latency cannot hold paid cards', () => {
  it('returns the paid reveal while metadata is still pending, without a second charge', async () => {
    let finishMetadata!: (value: { error: null }) => void;
    revealInsert.mockImplementation(
      () =>
        new Promise((resolve) => {
          finishMetadata = resolve;
        })
    );
    const { reveal } = makeEngine();
    let result: Reveal | undefined;
    const pending = reveal().then((value) => {
      result = value;
    });
    try {
      // Flush promise continuations without completing the metadata request.
      for (let i = 0; i < 12; i++) await Promise.resolve();
      expect(result?.success).toBe(true);
      expect(result?.cards).toHaveLength(5);
      expect((await reveal()).source).toBe('already_revealed');
      expect(rpc).toHaveBeenCalledTimes(1);
      expect(revealInsert).toHaveBeenCalledTimes(1);
    } finally {
      finishMetadata({ error: null });
      await pending;
    }
  });

  it.each(['returned error', 'rejection', 'synchronous throw'])(
    'reports a metadata %s without failing a paid reveal',
    async (failure) => {
      const error = new Error('metadata unavailable');
      if (failure === 'returned error') revealInsert.mockResolvedValue({ error });
      else if (failure === 'rejection') revealInsert.mockRejectedValue(error);
      else
        revealInsert.mockImplementation(() => {
          throw error;
        });
      const result = await makeEngine().reveal();
      for (let i = 0; i < 12; i++) await Promise.resolve();
      expect(result.success).toBe(true);
      expect(reportError).toHaveBeenCalledWith(
        error,
        'ServerTableEngine.rabbit_hunt_reveal_log_error'
      );
    }
  );
});

describe('one durable purchase for each player and hand', () => {
  it('a committed payment with a lost response can be retried without another charge', async () => {
    const receipts = new Map<string, Record<string, unknown>>();
    let deductions = 0;
    let loseResponse = true;
    rpc.mockImplementation(async (_name: string, params: { p_request_id: string }) => {
      let receipt = receipts.get(params.p_request_id);
      if (!receipt) {
        deductions++;
        receipt = { success: true, source: 'diamonds', diamonds_spent: 5 };
        receipts.set(params.p_request_id, receipt);
      } else {
        receipt = { ...receipt, diamonds_spent: 0, idempotent: true };
      }
      if (loseResponse) {
        loseResponse = false;
        throw new Error('response lost after commit');
      }
      return { data: receipt, error: null };
    });
    const { reveal } = makeEngine();
    expect((await reveal()).success).toBe(false);
    const retry = await reveal();
    expect(retry.success).toBe(true);
    expect(retry.cards).toHaveLength(5);
    expect(retry.diamonds_spent).toBe(0);
    expect(deductions).toBe(1);
    expect(rpc.mock.calls[0][0]).toBe('fn_consume_rabbit_hunt_v2');
    expect(rpc.mock.calls[1][1]).toEqual(rpc.mock.calls[0][1]);
  });

  it('the same offer has the same request ID across engine instances', async () => {
    await makeEngine().reveal();
    await makeEngine().reveal();
    expect(rpc.mock.calls[0][1].p_request_id).toBe(rpc.mock.calls[1][1].p_request_id);
    expect(rpc.mock.calls[0][1].p_request_id).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
    );
  });

  it('another player, table or hand cannot reuse this purchase receipt', async () => {
    await makeEngine().reveal();
    await makeEngine().reveal(VILLAIN);
    await makeEngine({ tableId: 'table-2' }).reveal();
    const next = makeEngine();
    const offers = next.engine.rabbitHuntOffers as Map<number, unknown>;
    offers.set(HAND + 1, offers.get(HAND));
    await next.reveal(HERO, HAND + 1);
    expect(new Set(rpc.mock.calls.map((call) => call[1].p_request_id)).size).toBe(4);
  });
});
