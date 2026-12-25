import type { DurableOpponentProfile } from '../HorseOpponentMemory.js';
import { SavedProfilePresenceCache, verifiedSavedPresence } from './savedProfilePresence.js';
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';

beforeEach(() => {
  vi.spyOn(Date, 'now').mockReturnValue(Date.UTC(2026, 11, 11, 18, 0, 0));
});
import { PooledPublicProfiles } from './pooledPublicProfiles.js';
import { horseDecisionReceiptRefusal } from './responseValidation.js';
import { HorseObserverReads } from './observerReads.js';
import {
  freshExploitCounters,
  decayAndAddOpportunityScoped,
  exploitHandIncrements,
} from '../HorseOpponentExploit.js';
import { HorseMind } from '../HorseMind.js';
import { horseObserverReadContextFromRequest } from '../HorseObserverReadContext.js';
import { captureHorseHandJournalContext } from '../HorseDecisionHandBinding.js';
import {
  horseObserverReadsWereIndependent,
  horseObserverReadsUsedPublicPool,
} from '../HorseObserverReadEvidence.js';
import type { FastHorseDecisionRequest, ObserveCompletedHandRequest } from './protocol.js';
const table = '10000000-0000-4000-8000-000000000001';
const actor = '20000000-0000-4000-8000-000000000001';
const other = '20000000-0000-4000-8000-000000000002';
const opponent = '30000000-0000-4000-8000-000000000001';
const committed = '40000000-0000-4000-8000-000000000001';
const lease = '50000000-0000-4000-8000-000000000001';
function request(
  id = actor,
  format = 'cash',
  variant = 'nlh',
  hand = 1000001
): FastHorseDecisionRequest {
  return {
    type: 'DECIDE_FAST',
    requestId: 1,
    generation: 7,
    fence: `${table}:${hand}:1:${lease}:7`,
    decisionKey: '',
    decisionTimeMs: 1000,
    handJournalContext: captureHorseHandJournalContext([]),
    player: { user_id: id, seat: 1 },
    gameState: {
      gameVariant: variant,
      format,
      gameMode: format === 'cash' ? 'cash' : 'tournament',
      ...(format === 'cash' ? {} : { tournament: { contextStatus: 'complete' } }),
      dealtSeatIds: [1, 2],
      players: [
        { user_id: id, seat: 1 },
        { user_id: opponent, seat: 2 },
      ],
    },
  } as never;
}
function completion(hand = 1000001): ObserveCompletedHandRequest {
  return {
    type: 'OBSERVE_COMPLETED_HAND',
    requestId: 2,
    generation: hand,
    fence: `${table}:${hand}:${lease}:observe`,
    handKey: `${table}:${hand}`,
    committedHandId: committed,
    actions: [],
    bigBlind: 2,
    results: [{ user_id: opponent, net: 20 }],
  };
}
function learn() {
  HorseMind.observe(
    [
      { userId: opponent, seat: 2, action: 'raise', amount: 8, stage: 'preflop', timestamp: 1 },
    ] as never,
    []
  );
}

function shared() {
  const done = completion();
  done.actions = [
    { userId: opponent, seat: 2, action: 'raise', amount: 8, stage: 'preflop', timestamp: 1 },
  ];
  done.observerParticipants = {
    version: 1,
    handKey: `${table}:1000001:${lease}`,
    status: 'bound',
    contexts: [horseObserverReadContextFromRequest(request())!],
  };
  done.durableOpponentProfiles = [
    {
      user_id: opponent,
      variant: 'nlh',
      mode: 'cash',
      size: 'hu',
      observed_hands: 60,
      initialized: true,
      counters: { ...freshExploitCounters(), hands: 30, vpip: 29, pfr: 29, rfiOpp: 30, rfi: 29 },
    },
  ];
  return done;
}
afterEach(() => {
  HorseMind.reset();
  vi.restoreAllMocks();
});
describe('owner-authorized public herd profiles', () => {
  it('shares only saved public counters with another horse before its cutoff', () => {
    const pool = new PooledPublicProfiles(() => 100);
    expect(pool.observe(shared())).toBe(1);
    const packet = pool.read(request(other));
    expect(packet?.rows[0]?.counters.pfr).toBe(29);
    expect(packet?.receipt).toMatchObject({ availableAtMs: 100, profiles: 1 });
    expect(pool.observe(shared())).toBe(0);
    expect(pool.read({ ...request(other), decisionTimeMs: 99 })).toBeNull();
    for (const r of [request(other, 'mtt'), request(other, 'cash', 'plo5')])
      expect(pool.read(r)).toBeNull();
    packet!.rows[0]!.counters.pfr = 0;
    expect(pool.read(request(other))?.rows[0]?.counters.pfr).toBe(29);
  });
  it('preserves a prior clean profile across a forced-only hand without admitting a new one', () => {
    const pool = new PooledPublicProfiles(() => 100);
    expect(pool.observe(shared())).toBe(1);
    const next = shared();
    next.generation = 1000002;
    next.handKey = `${table}:1000002`;
    next.fence = `${table}:1000002:${lease}:observe`;
    next.observerParticipants!.handKey = `${table}:1000002:${lease}`;
    next.actions = [{ userId: opponent, stage: 'river', action: 'fold', origin: 'forced' }];
    expect(pool.observe(next)).toBe(0);
    expect(pool.read(request(other))?.rows[0]?.counters.pfr).toBe(29);
    expect(new PooledPublicProfiles(() => 100).observe(next)).toBe(0);
  });
  it('projects away unknown fields, including cards and private plans', () => {
    const pool = new PooledPublicProfiles(() => 100);
    const hand = shared();
    Object.assign(hand.durableOpponentProfiles![0]!, {
      holeCards: ['As', 'Ah'],
      plans: ['private'],
    });
    expect(pool.observe(hand)).toBe(1);
    const profile = pool.read(request(other))!.rows[0]!;
    expect(Object.keys(profile).sort()).toEqual([
      'counters',
      'initialized',
      'mode',
      'observed_hands',
      'size',
      'user_id',
      'variant',
    ]);
  });
  it.each([
    'unknown',
    'uncommitted',
    'wrong_actor',
    'wrong_variant',
    'wrong_mode',
    'wrong_size',
    'duplicate',
    'invalid_counter',
  ])('refuses %s without partial import', (kind) => {
    const pool = new PooledPublicProfiles(() => 100);
    const hand = shared();
    const p = hand.durableOpponentProfiles![0]!;
    if (kind === 'unknown') hand.observerParticipants!.status = 'unknown';
    if (kind === 'uncommitted') delete hand.committedHandId;
    if (kind === 'wrong_actor') p.user_id = other;
    if (kind === 'wrong_variant') p.variant = 'plo5';
    if (kind === 'wrong_mode') p.mode = 'tournament';
    if (kind === 'wrong_size') p.size = 'full';
    if (kind === 'duplicate') hand.durableOpponentProfiles!.push(p);
    if (kind === 'invalid_counter') p.counters.pfr = 31;
    expect(pool.observe(hand)).toBe(0);
    expect(pool.read(request(other))).toBeNull();
  });
  it('does not regress versions, relabel future receipts, or learn through a regressed clock', () => {
    let now = 100;
    const pool = new PooledPublicProfiles(() => now);
    expect(pool.observe(shared())).toBe(1);
    const newer = shared();
    newer.generation++;
    newer.handKey = `${table}:1000002`;
    newer.fence = `${table}:1000002:${lease}:observe`;
    newer.observerParticipants!.handKey = `${table}:1000002:${lease}`;
    newer.durableOpponentProfiles![0]!.observed_hands = 61;
    now = 2000;
    expect(pool.observe(newer)).toBe(1);
    expect(pool.read(request(other))).toBeNull();
    expect(pool.read({ ...request(other), decisionTimeMs: 3000 })?.rows[0]?.observed_hands).toBe(
      61
    );
    now = 50;
    newer.generation++;
    newer.handKey = `${table}:1000003`;
    newer.fence = `${table}:1000003:${lease}:observe`;
    newer.observerParticipants!.handKey = `${table}:1000003:${lease}`;
    newer.durableOpponentProfiles![0]!.observed_hands = 62;
    expect(pool.observe(newer)).toBe(0);
  });
  it('wires another horse into the real sandbox read and labels pooling honestly', () => {
    const bank = new HorseObserverReads(20, 20, () => 100);
    // This shard has no original participant entry. The bound accepted packet
    // still delivers public notes to another horse's first local decision.
    bank.complete(shared(), () => {});
    const next = request(other);
    bank.run(next, () => {
      HorseMind.setDecisionScope('holdem:hu', 'nlh', 'cash');
      expect(HorseMind.opponentRead(opponent)?.stats.pfr).toBeDefined();
      expect(HorseMind.getStats(opponent)).toBeUndefined();
    });
    const receipt = bank.receipt(next);
    expect(receipt).toMatchObject({ version: 3, disposition: 'pooled_public' });
    expect(horseObserverReadsWereIndependent(receipt, next)).toBe(false);
    expect(horseObserverReadsUsedPublicPool(receipt, next)).toBe(true);
    expect(
      horseObserverReadsUsedPublicPool(
        {
          ...receipt,
          pooledPublicProfiles: { ...receipt!.pooledPublicProfiles, availableAtMs: 1001 },
        },
        next
      )
    ).toBe(false);
    bank.clear();
    bank.run(request(other), () => {
      HorseMind.setDecisionScope('holdem:hu', 'nlh', 'cash');
      expect(HorseMind.opponentRead(opponent)).toBeNull();
    });
  });
});

it.each(['77777777-7777-4777-8777-777777777777', null])(
  'reads one accepted exact saved row through a cold worker and HorseLogic, last event %s',
  async (lastHand) => {
    const { workerHarness, requestAt, heroId, opponentId, tableId, otherTableId, lease } =
      await import('../../testing/horseRegression/plan/fixture.js');
    const { HorseLogic } = await import('../HorseLogic.js');
    const { buildHorseDecisionKey } = await import('./protocol.js');
    const domain = { version: 1, speed: 'table', ante: 'none' } as const;
    const counters = freshExploitCounters();
    const increments = exploitHandIncrements([
      { userId: opponentId, action: 'raise', amount: 8, stage: 'preflop' },
    ]).get(opponentId)!;
    for (let i = 0; i < 60; i++) decayAndAddOpportunityScoped(counters, increments);
    const profile: DurableOpponentProfile = {
      user_id: opponentId,
      variant: 'nlh',
      mode: 'cash',
      size: 'hu',
      public_memory_domain: domain,
      observed_hands: 60,
      initialized: true,
      last_accepted_hand_id: lastHand,
      // The long window can be installed before event lineage.
      long_counters: lastHand ? null : { lHands: 48, lVpip: 48, lPfr: 48 },
      counters,
    };
    const req = requestAt();
    req.gameState.publicMemoryDomain = domain;
    req.gameState.humanUserIds = [opponentId];
    req.savedProfileHumanIds = [opponentId];
    const at = req.decisionTimeMs - 5;
    const cache = new SavedProfilePresenceCache(
      async () => [{ user_id: opponentId, presence: 'exact', exact_profile: profile }],
      () => at
    );
    cache.prime({
      tableId,
      handNumber: 1000100,
      lease,
      variant: 'nlh',
      mode: 'cash',
      domain,
      roster: [
        { id: heroId, seat: 1, human: false },
        { id: opponentId, seat: 2, human: true },
      ],
    });
    await new Promise<void>((r) => setImmediate(r));
    req.savedProfilePresence = cache.forSnapshot(req);
    expect(req.savedProfilePresence?.rows).toMatchObject([
      {
        presence: 'exact',
        priorParticipation: lastHand ? 'accepted_profile_present' : 'unresolved',
      },
    ]);
    expect(req.savedProfilePresence?.exactProfiles?.[0]?.long_counters).toEqual(
      profile.long_counters
    );
    for (const invalid of [
      { ...profile, long_counters: { lHands: 1, lPfr: -1, lVpip: 1 } },
      { ...profile, long_counters: null, counters: { ...counters, lHands: 1, lPfr: 0, lVpip: 1 } },
      { ...profile, observed_hands: 1 },
      { ...profile, counters: { ...counters, hands: 0 } },
      { ...profile, counters: { ...counters, fHands: 61 } },
      { ...profile, counters: { ...counters, threeBetOpp: 61 } },
    ]) {
      const packet = structuredClone(req.savedProfilePresence!);
      packet.exactProfiles = [invalid];
      const v = verifiedSavedPresence(req, packet);
      expect(v?.rows).toMatchObject([{ presence: 'exact', priorParticipation: 'unresolved' }]);
      expect(v?.exactProfiles).toBeUndefined();
    }
    let consumed = false;
    let decisionCounters: unknown;
    const h = workerHarness({
      snapshotDecisionReads: (...args) => {
        const view = HorseMind.snapshotDecisionReads(...args);
        decisionCounters = view.exploit?.get('nlh:cash:hu|' + opponentId);
        return view;
      },
      decide: (...args) => {
        const decision = HorseLogic.decide(...args);
        HorseMind.setDecisionScope('holdem:hu', 'nlh', 'cash');
        consumed = HorseMind.opponentRead(opponentId)?.stats.pfr !== undefined;
        return decision;
      },
    });
    try {
      req.decisionKey = buildHorseDecisionKey(req);
      expect((await h.fast(req)).type).toBe('FAST_RESULT');
      expect(consumed).toBe(true);
      expect(decisionCounters).toEqual({ ...counters, ...profile.long_counters });
      const evidence = h.captures.at(-1)!.observerReads;
      expect(evidence).toMatchObject({
        pooledPublicProfiles: {
          source: 'saved_and_accepted_public_profiles',
          rowSources: {
            version: 1,
            rows: [{ userId: opponentId, size: 'hu', observedHands: 60, source: 'saved_at_deal' }],
          },
          ...(lastHand
            ? { version: 3, lineage: [{ userId: opponentId, handId: lastHand, observedHands: 60 }] }
            : { version: 1 }),
        },
      });
      if (!lastHand) {
        expect(evidence).not.toHaveProperty('pooledPublicProfiles.lineage');
        expect(h.captures.at(-1)).toMatchObject({
          snapshot: {
            savedProfilePresence: {
              rows: [{ presence: 'exact', priorParticipation: 'unresolved' }],
            },
          },
        });
      }
      // Same worker, next original hand with no saved packet: request-local only.
      const next = requestAt(20, tableId, 1000101);
      next.gameState.publicMemoryDomain = domain;
      next.savedProfileHumanIds = [opponentId];
      next.decisionKey = buildHorseDecisionKey(next);
      await h.fast(next);
      expect(consumed).toBe(false);
      // A snapshot from the same millisecond as receipt cannot see that row.
      expect(new PooledPublicProfiles().read({ ...req, decisionTimeMs: at })).toBeNull();
      const pool = new PooledPublicProfiles(() => at - 1);
      const newer = {
        ...profile,
        counters: { ...counters },
        observed_hands: 62,
        last_accepted_hand_id: '88888888-8888-4888-8888-888888888888',
      } as const;
      for (let i = 0; i < 2; i++) decayAndAddOpportunityScoped(newer.counters, increments);
      expect(pool.bootstrap({ availableAtMs: at - 1, profiles: [newer] })).toBe(true);
      expect(pool.read(req)?.rows[0]?.observed_hands).toBe(62);
      expect(pool.read(req)?.receipt.rowSources?.rows).toEqual([
        { userId: opponentId, size: 'hu', observedHands: 62, source: 'in_process' },
      ]);
      expect(horseObserverReadsUsedPublicPool(evidence, req)).toBe(true);
      const raced = new PooledPublicProfiles(() => at + 1);
      const completed: ObserveCompletedHandRequest = {
        type: 'OBSERVE_COMPLETED_HAND',
        requestId: 42,
        generation: 1000101,
        fence: `${otherTableId}:1000101:${lease}:observe`,
        handKey: `${otherTableId}:1000101`,
        committedHandId: committed,
        bigBlind: 2,
        publicMemoryDomain: domain,
        actions: [
          {
            userId: opponentId,
            seat: 2,
            action: 'raise',
            amount: 8,
            stage: 'preflop',
            timestamp: 1,
          },
        ],
        observerParticipants: {
          version: 1,
          handKey: `${otherTableId}:1000101:${lease}`,
          status: 'bound',
          contexts: [horseObserverReadContextFromRequest(req)!],
        },
      };
      expect(raced.read(req)?.rows[0]?.last_accepted_hand_id).toBe(lastHand);
      const forced = structuredClone(completed);
      forced.actions = [{ ...completed.actions![0]!, action: 'fold', origin: 'forced' }];
      const unrelated = structuredClone(completed);
      unrelated.publicMemoryDomain = { ...domain, speed: 'lightning' };
      unrelated.observerParticipants!.contexts = [
        horseObserverReadContextFromRequest({
          ...req,
          gameState: { ...req.gameState, publicMemoryDomain: unrelated.publicMemoryDomain },
        })!,
      ];
      for (const hand of [forced, unrelated]) {
        const concurrent = new PooledPublicProfiles(() => at + 1);
        expect(
          concurrent.bootstrap({
            availableAtMs: at - 1,
            profiles: [
              { ...profile, observed_hands: 1, counters: increments, last_accepted_hand_id: null },
            ],
          })
        ).toBe(true);
        concurrent.observe(hand);
        expect(concurrent.read(req)?.rows[0]?.observed_hands).toBe(60);
      }
      raced.observe(completed);
      expect(raced.read(req)).toBeNull();
    } finally {
      await h.close();
    }
  }
);
it('journals each selected saved or in-process row of a mixed original FAST read', async () => {
  const { workerHarness, requestAt, heroId, opponentId, tableId, lease } =
    await import('../../testing/horseRegression/plan/fixture.js');
  const { buildHorseDecisionKey } = await import('./protocol.js');
  const req = requestAt();
  const third = '55555555-5555-4555-8555-555555555555';
  req.gameState.players.push({
    ...req.gameState.players[1]!,
    seat: 3,
    user_id: third,
    totalInvested: 0,
    is_folded: true,
  });
  req.gameState.dealtSeatIds = [1, 2, 3];
  req.savedProfileHumanIds = [opponentId];
  const domain = { version: 1, speed: 'table', ante: 'none' } as const;
  req.gameState.publicMemoryDomain = domain;
  const at = req.decisionTimeMs - 5;
  const profile: DurableOpponentProfile = {
    user_id: opponentId,
    mode: 'cash',
    variant: 'nlh',
    size: 'short',
    public_memory_domain: domain,
    observed_hands: 1,
    initialized: true,
    last_accepted_hand_id: null,
    counters: { ...freshExploitCounters(), hands: 1, fHands: 1 },
  };
  const cache = new SavedProfilePresenceCache(
    async () => [{ user_id: opponentId, presence: 'exact', exact_profile: profile }],
    () => at
  );
  cache.prime({
    tableId,
    handNumber: 1000100,
    lease,
    variant: 'nlh',
    mode: 'cash',
    domain,
    roster: [
      { id: heroId, seat: 1, human: false },
      { id: opponentId, seat: 2, human: true },
      { id: third, seat: 3, human: false },
    ],
  });
  await new Promise<void>((resolve) => setImmediate(resolve));
  req.savedProfilePresence = cache.forSnapshot(req);
  req.decisionKey = buildHorseDecisionKey(req);
  const h = workerHarness({
    publicProfileBootstrap: () => ({
      availableAtMs: at - 1,
      profiles: [{ ...profile, user_id: third }],
    }),
  });
  try {
    expect((await h.fast(req)).type).toBe('FAST_RESULT');
    const evidence = h.captures.at(-1)!.observerReads as NonNullable<
      ReturnType<HorseObserverReads['receipt']>
    >;
    expect(evidence.pooledPublicProfiles?.rowSources).toEqual({
      version: 1,
      rows: [
        { userId: opponentId, size: 'short', observedHands: 1, source: 'saved_at_deal' },
        { userId: third, size: 'short', observedHands: 1, source: 'in_process' },
      ],
    });
    expect(horseObserverReadsUsedPublicPool(evidence, req)).toBe(true);
    const legacy = structuredClone(evidence);
    delete legacy.pooledPublicProfiles!.rowSources;
    expect(horseObserverReadsUsedPublicPool(legacy, req)).toBe(true);
    const invalid = structuredClone(evidence);
    invalid.pooledPublicProfiles!.rowSources!.rows[1]!.userId = opponentId;
    expect(horseObserverReadsUsedPublicPool(invalid, req)).toBe(false);
  } finally {
    await h.close();
  }
});
it('carries accepted public notes through the actual worker and HorseLogic read frame', async () => {
  const { workerHarness, requestAt, heroId, opponentId, tableId, otherTableId, lease } =
    await import('../../testing/horseRegression/plan/fixture.js');
  const { HorseLogic } = await import('../HorseLogic.js');
  const { buildHorseDecisionKey } = await import('./protocol.js');
  let consumed = false;
  const h = workerHarness({
    decide: (...args) => {
      const decision = HorseLogic.decide(...args);
      HorseMind.setDecisionScope('holdem:hu', 'nlh', 'cash');
      consumed = HorseMind.opponentRead(opponentId)?.stats.pfr !== undefined;
      return decision;
    },
  });
  try {
    const original = requestAt();
    const done: ObserveCompletedHandRequest = {
      type: 'OBSERVE_COMPLETED_HAND',
      requestId: 700,
      generation: 1000100,
      fence: `${tableId}:1000100:${lease}:observe`,
      handKey: `${tableId}:1000100`,
      committedHandId: committed,
      actions: [
        { userId: opponentId, seat: 2, action: 'raise', amount: 8, stage: 'preflop', timestamp: 1 },
      ],
      bigBlind: 2,
      observerParticipants: {
        version: 1,
        handKey: `${tableId}:1000100:${lease}`,
        status: 'bound',
        contexts: [horseObserverReadContextFromRequest(original)!],
      },
      durableOpponentProfiles: [
        {
          user_id: opponentId,
          variant: 'nlh',
          mode: 'cash',
          size: 'hu',
          observed_hands: 60,
          initialized: true,
          counters: {
            ...freshExploitCounters(),
            hands: 30,
            vpip: 29,
            pfr: 29,
            rfiOpp: 30,
            rfi: 29,
          },
        },
      ],
    };
    h.runtime.receive(done);
    await h.runtime.drain();
    const next = requestAt(701, otherTableId, 1000101);
    next.decisionTimeMs = Date.now() + 10;
    next.decisionKey = buildHorseDecisionKey(next);
    const result = await h.fast(next);
    expect(result.type).toBe('FAST_RESULT');
    expect(consumed).toBe(true);
    const capture = h.captures.at(-1)!;
    expect(capture.observerReads).toMatchObject({ version: 3, disposition: 'pooled_public' });
    expect(horseObserverReadsUsedPublicPool(capture.observerReads, next)).toBe(true);
    expect(horseObserverReadsWereIndependent(capture.observerReads, next)).toBe(false);
    expect(
      horseDecisionReceiptRefusal(result.decision, next.gameState.gameVariant, {
        player: next.player,
        gameState: next.gameState,
      })
    ).toBeNull();
  } finally {
    await h.close();
  }
});

it('gives 1000 horse views the same public read while keeping private plans individual', () => {
  const bank = new HorseObserverReads(2048, 4096, () => 100);
  bank.complete(shared(), () => {});
  const first = request(actor);
  bank.run(first, () => HorseMind.notePlan('private-hand', actor, true));
  for (let i = 0; i < 1000; i++) {
    const id = `20000000-0000-4000-8000-${(i + 100).toString(16).padStart(12, '0')}`;
    const r = request(id);
    bank.run(r, () => {
      HorseMind.setDecisionScope('holdem:hu', 'nlh', 'cash');
      expect(HorseMind.opponentRead(opponent)?.stats.pfr).toBeDefined();
      expect(HorseMind.getPlan('private-hand', actor)).toBeUndefined();
    });
    expect(bank.receipt(r)?.pooledPublicProfiles?.digest).toBe(
      bank.receipt(first)?.pooledPublicProfiles?.digest
    );
  }
  bank.runIssued(first, () => expect(HorseMind.getPlan('private-hand', actor)).toBe(true));
  expect(HorseMind.getPlan('private-hand', actor)).toBeUndefined();
});
it('bounds profile capacity and refuses malformed action streams without throwing', () => {
  const pool = new PooledPublicProfiles(() => 100, 1);
  expect(pool.observe({ ...shared(), actions: {} as never })).toBe(0);
  expect(pool.observe({ ...shared(), actions: [null] as never })).toBe(0);
  expect(pool.observe(shared())).toBe(1);
  const hand = shared();
  hand.generation = 1000002;
  hand.handKey = `${table}:1000002`;
  hand.fence = `${table}:1000002:${lease}:observe`;
  hand.observerParticipants!.handKey = `${table}:1000002:${lease}`;
  hand.actions![0]!.userId = other;
  hand.durableOpponentProfiles![0]!.user_id = other;
  expect(pool.observe(hand)).toBe(1);
  expect(pool.read(request(actor))).toBeNull();
  pool.clear();
  expect(pool.read(request(actor))).toBeNull();
});

it.each(['missing', 'empty', 'unchanged', 'invalid'])(
  'drops stale pooled notes when a newer accepted hand has %s profile evidence',
  (kind) => {
    const pool = new PooledPublicProfiles(() => 100);
    expect(pool.observe(shared())).toBe(1);
    const next = shared();
    next.generation = 1000002;
    next.handKey = `${table}:1000002`;
    next.fence = `${table}:1000002:${lease}:observe`;
    next.observerParticipants!.handKey = `${table}:1000002:${lease}`;
    if (kind === 'missing') delete next.durableOpponentProfiles;
    if (kind === 'empty') next.durableOpponentProfiles = [];
    if (kind === 'invalid') next.durableOpponentProfiles![0]!.counters.pfr = 31;
    expect(pool.observe(next)).toBe(0);
    expect(pool.read(request(other))).toBeNull();
  }
);
it('bootstraps saved herd notes for another horse first decision and refuses partial or future batches', () => {
  const pool = new PooledPublicProfiles(() => 100);
  const profiles = shared().durableOpponentProfiles!;
  expect(pool.bootstrap({ availableAtMs: 100, profiles: [profiles[0]!, profiles[0]!] })).toBe(
    false
  );
  expect(pool.read(request(other))).toBeNull();
  expect(pool.bootstrap({ availableAtMs: 100, profiles })).toBe(true);
  expect(pool.read(request(other))?.receipt.source).toBe('saved_and_accepted_public_profiles');
  expect(pool.read({ ...request(other), decisionTimeMs: 99 })).toBeNull();
  expect(pool.bootstrap({ availableAtMs: 50, profiles })).toBe(false);
  pool.clear();
  expect(pool.read(request(other))).toBeNull();
});
it('loads saved public notes before the real worker READY and consumes them on its first FAST', async () => {
  const { workerHarness, requestAt, opponentId } =
    await import('../../testing/horseRegression/plan/fixture.js');
  const { HorseLogic } = await import('../HorseLogic.js');
  const original = requestAt();
  let consumed = false;
  const profiles = shared().durableOpponentProfiles!.map((p) => ({ ...p, user_id: opponentId }));
  const h = workerHarness({
    publicProfileBootstrap: () => ({ availableAtMs: 100, profiles }),
    decide: (...args) => {
      const decision = HorseLogic.decide(...args);
      HorseMind.setDecisionScope('holdem:hu', 'nlh', 'cash');
      consumed = HorseMind.opponentRead(opponentId)?.stats.pfr !== undefined;
      return decision;
    },
  });
  try {
    await h.fast(original);
    expect(consumed).toBe(true);
    expect(h.captures.at(-1)?.observerReads).toMatchObject({
      version: 3,
      disposition: 'pooled_public',
      pooledPublicProfiles: { source: 'saved_and_accepted_public_profiles', availableAtMs: 100 },
    });
  } finally {
    await h.close();
  }
});

it('keeps Pineapple herd notes distinct from NLH before the first decision', () => {
  const pool = new PooledPublicProfiles(() => 100);
  const profiles = shared().durableOpponentProfiles!.map((p) => ({
    ...p,
    variant: 'pineapple' as const,
  }));
  expect(pool.bootstrap({ availableAtMs: 100, profiles })).toBe(true);
  expect(pool.read(request(other, 'cash', 'pineapple'))?.rows[0]?.variant).toBe('pineapple');
  expect(pool.read(request(other))).toBeNull();
});

describe('exact public rule domains', () => {
  const tableDomain = { version: 1, speed: 'table', ante: 'none' } as const;
  const lightningDomain = { version: 1, speed: 'lightning', ante: 'none' } as const;
  function exactRequest(
    domain:
      | typeof tableDomain
      | typeof lightningDomain
      | { version: 1; speed: 'table'; ante: 'big_blind' }
  ) {
    const r = request();
    r.gameState.publicMemoryDomain = domain;
    return r;
  }
  function exactCompletion() {
    const h = shared();
    h.publicMemoryDomain = tableDomain;
    h.observerParticipants!.contexts = [
      horseObserverReadContextFromRequest(exactRequest(tableDomain))!,
    ];
    h.durableOpponentProfiles![0]!.public_memory_domain = tableDomain;
    return h;
  }
  it('binds the private worker read to the saved version and its actual accepted hand', () => {
    const bank = new HorseObserverReads(20, 20, () => 100);
    const observation = exactCompletion();
    // A postcommit RPC can already include another table's later accepted hand.
    const savedHandId = '40000000-0000-4000-8000-000000000099';
    Object.assign(observation.durableOpponentProfiles![0]!, {
      last_accepted_hand_id: savedHandId,
    });
    bank.complete(observation, () => {});
    const next = request(other);
    next.gameState.publicMemoryDomain = tableDomain;
    bank.run(next, () => {});
    const evidence = bank.receipt(next);
    expect(evidence?.pooledPublicProfiles).toMatchObject({
      version: 3,
      lineage: [{ userId: opponent, size: 'hu', observedHands: 60, handId: savedHandId }],
    });
    expect(horseObserverReadsUsedPublicPool(evidence, next)).toBe(true);
    expect(
      horseObserverReadsUsedPublicPool(
        {
          ...evidence,
          pooledPublicProfiles: {
            ...evidence!.pooledPublicProfiles,
            lineage: [{ userId: other, size: 'hu', observedHands: 60, handId: savedHandId }],
          },
        },
        next
      )
    ).toBe(false);
  });
  it('retains the original cutoff when the accepted hand whose row was already read arrives', () => {
    let now = 100;
    const pool = new PooledPublicProfiles(() => now);
    const earlier = exactCompletion();
    const later = structuredClone(earlier);
    later.generation++;
    later.handKey = table + ':1000002';
    later.fence = table + ':1000002:' + lease + ':observe';
    later.observerParticipants!.handKey = table + ':1000002:' + lease;
    later.committedHandId = '40000000-0000-4000-8000-000000000099';
    earlier.durableOpponentProfiles![0]!.last_accepted_hand_id = later.committedHandId;
    later.durableOpponentProfiles![0]!.last_accepted_hand_id = later.committedHandId;
    expect(pool.observe(earlier)).toBe(1);
    now = 200;
    expect(pool.observe(later)).toBe(0);
    const r = exactRequest(tableDomain);
    r.decisionTimeMs = 100;
    expect(pool.read(r)?.receipt.availableAtMs).toBe(100);
    r.decisionTimeMs = 99;
    expect(pool.read(r)).toBeNull();

    // An equal version and accepted ID cannot carry a different long window
    // under the earlier timestamp, even when the original 27 counters match.
    const long = { lHands: 8, lVpip: 2, lPfr: 1 };
    for (const previous of [null, long]) {
      now = 100;
      const changed = new PooledPublicProfiles(() => now);
      earlier.durableOpponentProfiles![0]!.long_counters = previous;
      later.durableOpponentProfiles![0]!.long_counters = { ...long, lVpip: 3 };
      expect(changed.observe(earlier)).toBe(1);
      now = 200;
      expect(changed.observe(later)).toBe(0);
      r.decisionTimeMs = now;
      expect(changed.read(r)).toBeNull();
    }
  });
  it('isolates speed and ante, preserving the original decision cutoff', () => {
    const pool = new PooledPublicProfiles(() => 100);
    expect(pool.observe(exactCompletion())).toBe(1);
    expect(pool.read(exactRequest(tableDomain))?.rows).toHaveLength(1);
    expect(pool.read(exactRequest(lightningDomain))).toBeNull();
    expect(pool.read(exactRequest({ version: 1, speed: 'table', ante: 'big_blind' }))).toBeNull();
    const old = exactRequest(tableDomain);
    old.decisionTimeMs = 99;
    expect(pool.read(old)).toBeNull();
  });
  it('never relabels legacy profiles as exact-domain rows', () => {
    const pool = new PooledPublicProfiles(() => 100);
    expect(pool.observe(shared())).toBe(1);
    expect(pool.read(request())?.rows).toHaveLength(1);
    expect(pool.read(exactRequest(tableDomain))).toBeNull();
    const unknown = exactRequest(tableDomain);
    unknown.gameState.publicMemoryDomain = null;
    expect(pool.read(unknown)).toBeNull();
  });
  it('refuses v2 observation when accepted original rules are absent or mismatched', () => {
    for (const domain of [undefined, lightningDomain]) {
      const h = exactCompletion();
      h.publicMemoryDomain = domain;
      expect(new PooledPublicProfiles(() => 100).observe(h)).toBe(0);
    }
  });
  it('requires matching profile context, not merely caller original routing', () => {
    const h = exactCompletion();
    h.durableOpponentProfiles![0]!.public_memory_domain = lightningDomain;
    expect(new PooledPublicProfiles(() => 100).observe(h)).toBe(0);
  });
});

it.each(['missing', 'conflicting'] as const)(
  'keeps a %s accepted update from restoring the rejected version after a later lookup or eviction',
  async (failure) => {
    const domain = { version: 1, speed: 'table', ante: 'none' } as const;
    const req = request();
    req.gameState.publicMemoryDomain = domain;
    req.savedProfileHumanIds = [opponent];
    const counters = { ...freshExploitCounters(), hands: 1, fHands: 1, vpip: 1, pfr: 1 };
    const original = {
      ...shared().durableOpponentProfiles![0]!,
      counters,
      observed_hands: 2,
      last_accepted_hand_id: committed,
      public_memory_domain: domain,
    };
    let at = 100;
    const pool = new PooledPublicProfiles(() => at, 1);
    expect(pool.bootstrap({ availableAtMs: at, profiles: [original] })).toBe(true);
    const alternate = { ...original, counters: { ...counters, pfr: 0 } };
    async function lookup(profile: typeof original) {
      const cache = new SavedProfilePresenceCache(
        async () => [{ user_id: opponent, presence: 'exact', exact_profile: profile }],
        () => at
      );
      cache.prime({
        tableId: table,
        handNumber: 1000001,
        lease,
        variant: 'nlh',
        mode: 'cash',
        domain,
        roster: [
          { seat: 1, id: actor, human: false },
          { seat: 2, id: opponent, human: true },
        ],
      });
      await new Promise<void>((resolve) => setImmediate(resolve));
      req.savedProfilePresence = cache.forSnapshot(req);
      expect(req.savedProfilePresence?.exactProfiles).toHaveLength(1);
      return pool.read(req);
    }
    function update(n: number, playerId: string, profile?: typeof original) {
      at++;
      const h = completion(n);
      const view = request(actor, 'cash', 'nlh', n);
      view.gameState.publicMemoryDomain = domain;
      view.gameState.players[1]!.user_id = playerId;
      h.publicMemoryDomain = domain;
      h.actions = [
        { userId: playerId, seat: 2, action: 'raise', amount: 8, stage: 'preflop', timestamp: 1 },
      ];
      h.observerParticipants = {
        version: 1,
        handKey: `${table}:${n}:${lease}`,
        status: 'bound',
        contexts: [horseObserverReadContextFromRequest(view)!],
      };
      h.durableOpponentProfiles = profile ? [{ ...profile, user_id: playerId }] : undefined;
      return pool.observe(h);
    }

    // At equal version, even a different saved counter cannot replace the eligible local one.
    expect((await lookup(alternate))?.rows[0]?.counters.pfr).toBe(1);
    expect(update(1000002, opponent, failure === 'conflicting' ? alternate : undefined)).toBe(0);
    at++;
    expect(await lookup(original)).toBeNull();
    expect(await lookup({ ...alternate, initialized: false })).toBeNull();
    expect(update(1000003, opponent, alternate)).toBe(0);

    // A second invalidated key exhausts the capacity-one invalidation history.
    expect(update(1000004, other, original)).toBe(1);
    expect(update(1000005, other, alternate)).toBe(0);
    at++;
    expect(await lookup(alternate)).toBeNull();
    expect(update(1000006, opponent, original)).toBe(0);
    const newer = { ...alternate, observed_hands: 3 };
    at++;
    expect((await lookup(newer))?.rows[0]?.observed_hands).toBe(3);
    expect(update(1000007, opponent, newer)).toBe(1);
    expect(pool.read(req)?.rows[0]?.observed_hands).toBe(3);
  }
);
