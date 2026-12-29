/**
 * LAW (2026-12-27, shared memory swarm, worker shm-store; stage two, ruled in scope by lead-28): A SIX-CARD OMAHA
 * DECISION CARRIES THE SHARED RECORD WHILE A SIX-CARD RECORD CONSUMER IS ON, READ FROM PEOPLE'S SIX-CARD RATES, AND
 * NOTHING ELSE MOVES: no packet without a six-card consumer (whatever else is on), no packet without fitted six-card
 * rates, and a PLO4 / PLO5 / Hold'em decision's packet never reads the six-card record. The packet also carries the
 * preflop entry counters (`pf`).
 *
 * THE SIX-CARD CONSUMER LIST IS EMPTY UNTIL THE OLDER LAW IS AMENDED (2026-12-28, shm-store3). The law
 * theLifetimeStoreKeepsSixCardOmaha (item 4) says no decision is handed a six-card record. Its amendment is the
 * lead's to countersign. Until that law's own text carries the amendment, OPPONENT_RECORD_SIX_CARD_CONSUMERS must be
 * empty (last test here), so in production no PLO6 decision is handed anything and the older law stays true as
 * written. The path itself is proven here through the store's own setter.
 *
 * Root cause: docs/horse-root-causes.d/the-shared-record-was-kept-only-while-a-dead-option-was-on.md (gap: six-card
 * Omaha had a stored profile and no read family).
 *
 * Every input comes from the real producer: the store armed through armOpponentHudFromSwitch, hands through
 * opponentHudOnAcceptedHand, the packet through opponentRecordSnapshotField, the receipt through
 * opponentRecordReceivedBySeat, the constants as checked in.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  OPPONENT_RECORD_CONSUMERS,
  OPPONENT_RECORD_SIX_CARD_CONSUMERS,
  OpponentHudStore,
  armOpponentHudFromSwitch,
  opponentHudOnAcceptedHand,
  opponentHudReadInstantsBySeat,
  opponentHudSnapshotField,
  opponentRecordSnapshotField,
  recordConstantsCover,
  setOpponentHudStoreForTest,
  warmOpponentHudSeats,
  type HudStoredRow,
  type OpponentHudStoreDeps,
} from './OpponentHudStore.js';
import {
  HUD_FAMILIES,
  setOpponentRecordSections,
} from '../engine/opponentHud/OpponentHudProfile.js';
import { OPPONENT_RECORD_CONSTANTS } from '../engine/opponentRecord/OpponentRecordConstants.js';
import {
  RECORD_STAT_NAMES,
  recordPopulationRate,
  type RecordReadConstants,
} from '../engine/opponentRecord/OpponentRecordRead.js';
import { opponentRecordReceivedBySeat } from '../engine/horseDecision/opponentRecordReceived.js';
import {
  decisionRecordContext,
  decisionRecordOf,
  decisionRecordPfOf,
  installDecisionRecord,
  clearDecisionRecord,
} from '../engine/opponentRecord/OpponentRecordDecision.js';

const U = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const H = (n: number) => `50000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const T0 = 1_800_000_000_000;
/** a public heads-up cash hand of `variant` between players 1 and 2: 1 opens, 2 folds or calls */
function row(id: number, variant: string) {
  return {
    id: H(id),
    created_at: new Date(T0 + id * 1000).toISOString(),
    game_variant: variant,
    tournament_id: null,
    big_blind: 2,
    button_seat: 1,
    public_memory_domain: { version: 1, speed: 'table', ante: 'none' },
    players: [1, 2].map((u, i) => ({ seat: i + 1, userId: U(u), stack: 400 })),
    actions: [
      { seat: 1, userId: U(1), stage: 'preflop', action: 'sb', amount: 1 },
      { seat: 2, userId: U(2), stage: 'preflop', action: 'bb', amount: 2 },
      { seat: 1, userId: U(1), stage: 'preflop', action: 'raise', amount: 6 },
      { seat: 2, userId: U(2), stage: 'preflop', action: id % 2 ? 'fold' : 'call', amount: 0 },
    ],
    community_cards: [],
    showdown: [],
    winners: [{ userId: U(1), amount: 8 }],
  };
}
function deps(): OpponentHudStoreDeps {
  const stored = new Map<string, HudStoredRow>();
  for (const fam of ['plo4', 'plo5', 'nlh', 'plo6'])
    stored.set(`${fam}|*`, {
      user_id: '*',
      family: fam,
      version: 1,
      hands: 0,
      wm_ms: T0,
      profile: { family: {}, stakes: {} },
    } as HudStoredRow);
  return {
    async read(ids, family) {
      return ids.flatMap((u) => {
        const r = stored.get(`${family}|${u}`);
        return r ? [r] : [];
      });
    },
    async recent() {
      return [];
    },
    async upsert() {
      return [];
    },
    // the database says it accepts the six-card family (migration 20261225070342)
    storeFamilies: async () => ['plo6'],
    now: () => T0 + 100_000,
  };
}
const flush = async () => {
  for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 0));
};
const config = (options: Record<string, string>) => ({
  status: 'ok',
  config: { version: 2, style: { version: 1, options: {} }, options },
});
const gs = (variant: string) => ({
  gameVariant: variant,
  gameMode: 'cash',
  stage: 'preflop',
  bigBlind: 2,
  players: [
    { user_id: U(1), seat: 1 },
    { user_id: U(2), seat: 2 },
  ],
  dealtSeatIds: [1, 2],
  publicMemoryDomain: { version: 1, speed: 'table', ante: 'none' },
});
async function store(options: Record<string, string>, sixCard = false) {
  const s = new OpponentHudStore(deps());
  setOpponentHudStoreForTest(s);
  armOpponentHudFromSwitch(config(options));
  // the six-card consumer list is empty until the older law is amended: its path is driven by the store's setter
  if (sixCard) s.setSixCardRecordConsumer(true);
  await flush();
  for (const v of ['plo6', 'plo4']) warmOpponentHudSeats([U(1), U(2)], v, false, 'sit');
  await flush();
  return s;
}
afterEach(() => {
  setOpponentHudStoreForTest(null);
  setOpponentRecordSections(false);
  clearDecisionRecord();
});

const CONSUMER = OPPONENT_RECORD_CONSUMERS[0]!;

describe('a six-card Omaha decision carries the shared record', () => {
  it('with a six-card record consumer on: the packet is his six-card record read from people`s six-card rates, his other games, the preflop counters and the receipt', async () => {
    const s = await store({ omahaOpponentLifetimeHud: 'on', [CONSUMER]: 'shadow' }, true);
    expect(s.keeps('plo6')).toBe(true);
    for (let i = 1; i <= 30; i++) opponentHudOnAcceptedHand(row(i, 'plo6'));
    for (let i = 31; i <= 50; i++) opponentHudOnAcceptedHand(row(i, 'plo4'));
    await flush();
    const field = opponentRecordSnapshotField(gs('plo6'), U(2));
    const packet = field.opponentRecord!;
    expect(packet).toBeDefined();
    expect(packet.ctx).toEqual({ family: 'plo6', mode: 'cash', size: 'hu', speed: 'table' });
    expect(packet.constants).toContain('plo6-fit');
    const read = packet.opponents[U(1)]!;
    // 30 six-card hands in this exact situation, 20 PLO4 hands as his other games
    expect(read.vpip.n).toEqual([30, 0, 20]);
    expect(read.vpip.mean).toBeGreaterThan(
      recordPopulationRate(OPPONENT_RECORD_CONSTANTS, 'vpip', 'plo6', 'cash.hu.table')
    );
    // the preflop entry counters of his six-card play: he opened all 30
    expect(packet.pf?.[U(1)]?.x?.open).toBe(30);
    expect(packet.pf?.[U(1)]?.x?.openRaises).toBe(30);
    expect(packet.pf?.[U(1)]?.g?.limps).toBe(0);
    // the receipt (record field rk) and the worker's accessors read the same packet
    const request = { player: { user_id: U(2) }, gameState: gs('plo6'), ...field };
    expect(opponentRecordReceivedBySeat(request)).toEqual([[1, 30, 0, 20]]);
    installDecisionRecord(packet);
    expect(decisionRecordContext()?.family).toBe('plo6');
    expect(decisionRecordOf(U(1))?.vpip.n).toEqual([30, 0, 20]);
    expect(decisionRecordPfOf(U(1))?.x?.open).toBe(30);
    expect(decisionRecordOf(U(77))).toBeUndefined();
    clearDecisionRecord();
    expect(decisionRecordOf(U(1))).toBeUndefined();
    expect(decisionRecordPfOf(U(1))).toBeUndefined();
  });
  it('a PLO4 decision`s packet never reads the six-card record: it is the same bytes however much six-card Omaha he plays', async () => {
    await store({ omahaOpponentLifetimeHud: 'on', [CONSUMER]: 'shadow' });
    for (let i = 1; i <= 20; i++) opponentHudOnAcceptedHand(row(i, 'plo4'));
    await flush();
    const before = JSON.stringify(opponentRecordSnapshotField(gs('plo4'), U(2)));
    expect(before).toContain(U(1));
    for (let i = 21; i <= 60; i++) opponentHudOnAcceptedHand(row(i, 'plo6'));
    await flush();
    expect(JSON.stringify(opponentRecordSnapshotField(gs('plo4'), U(2)))).toBe(before);
    expect(before).not.toContain('plo6');
  });
  it('no six-card consumer on: nothing is attached to a six-card decision (the snapshot is byte-identical), even with every other record consumer on, and a six-card seat warms no other game', async () => {
    await store({ omahaOpponentLifetimeHud: 'on' });
    for (let i = 1; i <= 10; i++) opponentHudOnAcceptedHand(row(i, 'plo6'));
    await flush();
    expect(opponentRecordSnapshotField(gs('plo6'), U(2))).toEqual({});
    setOpponentHudStoreForTest(null);
    const every = Object.fromEntries(OPPONENT_RECORD_CONSUMERS.map((n) => [n, 'on']));
    const s = new OpponentHudStore(deps());
    setOpponentHudStoreForTest(s);
    armOpponentHudFromSwitch(config({ omahaOpponentLifetimeHud: 'on', ...every }));
    await flush();
    expect(s.recordOn()).toBe(true);
    expect(s.sixCardRecordOn()).toBe(false);
    warmOpponentHudSeats([U(7)], 'plo6', false, 'sit');
    await flush();
    for (const f of HUD_FAMILIES) expect(s.ready(U(7), f)).toBe(false);
    for (let i = 11; i <= 20; i++) opponentHudOnAcceptedHand(row(i, 'plo6'));
    await flush();
    expect(opponentRecordSnapshotField(gs('plo6'), U(2))).toEqual({});
    expect(opponentRecordSnapshotField({ ...gs('plo6'), gameMode: 'tournament' }, U(2))).toEqual(
      {}
    );
  });
  it('the six-card consumer list is empty until the older law carries its amendment', () => {
    const older = readFileSync(
      join(__dirname, 'theLifetimeStoreKeepsSixCardOmaha.law.test.ts'),
      'utf8'
    );
    const amended = /AMENDED 20\d\d-\d\d-\d\d \(shared memory swarm/.test(older);
    if (!amended) expect(OPPONENT_RECORD_SIX_CARD_CONSUMERS).toEqual([]);
    // and never a name the other record consumers use: a PLO6 reader is its own option
    for (const n of OPPONENT_RECORD_SIX_CARD_CONSUMERS)
      expect(OPPONENT_RECORD_CONSUMERS).not.toContain(n);
  });
  it('arming the named six-card consumer via the switch delivers {opponentRecord} for PLO6 cash and tournament from Hand #1 while keeping the HUD packet and read instants 100% closed', async () => {
    expect(OPPONENT_RECORD_SIX_CARD_CONSUMERS).toContain(
      'plo6OpponentRecordStartsFromHisSharedRecord'
    );
    const s = await store({ plo6OpponentRecordStartsFromHisSharedRecord: 'on' });
    expect(s.sixCardRecordOn()).toBe(true);
    for (let i = 1; i <= 10; i++) opponentHudOnAcceptedHand(row(i, 'plo6'));
    await flush();
    for (const mode of ['cash', 'tournament'] as const) {
      const g = { ...gs('plo6'), gameMode: mode };
      expect(opponentRecordSnapshotField(g, U(2)).opponentRecord).toBeDefined();
      expect(opponentHudSnapshotField(g, U(2), T0 + 100_000)).toEqual({});
      expect(opponentHudReadInstantsBySeat(g, U(2), true)).toBeUndefined();
    }
    // off is byte-identical {}
    armOpponentHudFromSwitch(config({ plo6OpponentRecordStartsFromHisSharedRecord: 'off' }));
    await flush();
    expect(s.sixCardRecordOn()).toBe(false);
    expect(opponentRecordSnapshotField(gs('plo6'), U(2))).toEqual({});
  });
  it('without fitted six-card rates nothing is attached: a statistic never starts from 50%', async () => {
    const s = await store({ omahaOpponentLifetimeHud: 'on', [CONSUMER]: 'shadow' }, true);
    for (let i = 1; i <= 10; i++) opponentHudOnAcceptedHand(row(i, 'plo6'));
    await flush();
    const unfitted: RecordReadConstants = JSON.parse(JSON.stringify(OPPONENT_RECORD_CONSTANTS));
    for (const stat of RECORD_STAT_NAMES) delete unfitted.pop[stat].plo6;
    expect(recordConstantsCover(unfitted, 'plo6')).toBe(false);
    const input = {
      family: 'plo6' as const,
      mode: 'cash' as const,
      size: 'hu' as const,
      speed: 'table' as const,
      heroId: U(2),
      opponentIds: [U(1)],
    };
    expect(s.recordPacketFor({ ...input, constants: unfitted })).toEqual({});
    expect(s.recordPacketFor(input).opponentRecord).toBeDefined();
  });
  it('the fit added six-card cells only: every statistic has a six-card rate strictly inside (0, 1), and the three games` constants are as they were', () => {
    expect(recordConstantsCover(OPPONENT_RECORD_CONSTANTS, 'plo6')).toBe(true);
    expect(OPPONENT_RECORD_CONSTANTS.version).toBe(
      'fit:2026-11-04T00:00:00Z..2026-11-20T00:00:00Z:hands=19846'
    );
    for (const stat of RECORD_STAT_NAMES) {
      const cells = OPPONENT_RECORD_CONSTANTS.pop[stat].plo6!;
      expect(cells.any).toBeGreaterThan(0);
      for (const v of Object.values(cells)) {
        expect(v).toBeGreaterThan(0);
        expect(v).toBeLessThan(1);
      }
      for (const fam of HUD_FAMILIES)
        expect(OPPONENT_RECORD_CONSTANTS.pop[stat][fam]).toBeDefined();
    }
  });
});
