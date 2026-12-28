/**
 * LAW (2026-12-27, shared memory swarm, worker shm-store): THE SHARED RECORD IS KEPT WHENEVER THE STORE RUNS, AND THE
 * DECISION RECORD SAYS WHAT THE WORKER RECEIVED OF IT.
 *
 * Root cause: docs/horse-root-causes.d/the-shared-record-was-kept-only-while-a-dead-option-was-on.md. The one opponent
 * record's per-context sections were written only while opponentRecordIsOnePerPlayer was not off; that option failed
 * its grade and has no switch row, so in production 0 of 3,957 stored profiles held a section.
 *
 * Every input below comes from the real producer: the store armed through armOpponentHudFromSwitch with production's
 * own kind of switch reading, hands through opponentHudOnAcceptedHand, packets through opponentHudSnapshotField and
 * opponentRecordSnapshotField, the record through buildHorseDecisionRecordCore and horseDecisionRecordEntry.
 */
import { afterEach, describe, expect, it } from 'vitest';
import {
  OPPONENT_RECORD_CONSUMERS,
  OpponentHudStore,
  armOpponentHudFromSwitch,
  opponentHudOnAcceptedHand,
  opponentHudSnapshotField,
  opponentRecordSnapshotField,
  setOpponentHudStoreForTest,
  warmOpponentHudSeats,
  type HudStoredRow,
  type OpponentHudStoreDeps,
} from './OpponentHudStore.js';
import {
  applyHudHandToProfiles,
  emptyHudProfile,
  hudProfileBytesBound,
  opponentRecordSectionsOn,
  setOpponentRecordSections,
  storeHandRecordFromRow,
  validHudProfile,
  type OpponentHudProfile,
} from '../engine/opponentHud/OpponentHudProfile.js';
import { opponentRecordReceivedBySeat } from '../engine/horseDecision/opponentRecordReceived.js';
import {
  RECORD_FIELDS,
  RECORD_MODES,
  RECORD_RING_HANDS,
  RECORD_SECTIONS_MAX_BYTES,
  RECORD_SIZES,
  RECORD_SPEEDS,
  applyRecordHand,
  applyRecordStyle,
  emptyRecordSections,
  recordSectionsBytesBound,
  validRecordSections,
} from '../engine/opponentRecord/OpponentRecordSections.js';
import {
  buildHorseDecisionRecordCore,
  horseDecisionRecordEntry,
} from '../engine/HorseDecisionRecord.js';

const U = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const H = (n: number) => `30000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const T0 = 1_800_000_000_000;
/** a public heads-up PLO4 cash hand between players 1 and 2: 1 raises or calls, 2 folds or calls */
function row(id: number) {
  return {
    id: H(id),
    created_at: new Date(T0 + id * 1000).toISOString(),
    game_variant: 'plo4',
    tournament_id: null,
    big_blind: 2,
    button_seat: 1,
    public_memory_domain: { version: 1, speed: 'table', ante: 'none' },
    players: [1, 2].map((u, i) => ({ seat: i + 1, userId: U(u), stack: 400 })),
    actions: [
      { seat: 1, userId: U(1), stage: 'preflop', action: 'sb', amount: 1 },
      { seat: 2, userId: U(2), stage: 'preflop', action: 'bb', amount: 2 },
      { seat: 1, userId: U(1), stage: 'preflop', action: id % 3 ? 'raise' : 'call', amount: 6 },
      { seat: 2, userId: U(2), stage: 'preflop', action: id % 2 ? 'fold' : 'call', amount: 0 },
    ],
    community_cards: [],
    showdown: [],
    winners: [{ userId: U(1), amount: 8 }],
  };
}
function deps(): OpponentHudStoreDeps {
  const stored = new Map<string, HudStoredRow>();
  for (const fam of ['plo4', 'plo5', 'nlh'])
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
const GS = {
  gameVariant: 'plo4',
  gameMode: 'cash',
  stage: 'preflop',
  bigBlind: 2,
  players: [
    { user_id: U(1), seat: 1 },
    { user_id: U(2), seat: 2 },
  ],
  dealtSeatIds: [1, 2],
  publicMemoryDomain: { version: 1, speed: 'table', ante: 'none' },
};
/** production's own arming on 2026-12-27: the Omaha lifetime HUD on, no row for the one-record option */
async function storeWithHands(options: Record<string, string>, legacySectionsOff = false) {
  const store = new OpponentHudStore(deps());
  setOpponentHudStoreForTest(store);
  armOpponentHudFromSwitch(config(options));
  await flush();
  // the behaviour before this law: the sections stayed off unless the dead option's reason was on
  if (legacySectionsOff) setOpponentRecordSections(false);
  warmOpponentHudSeats([U(1), U(2)], 'plo4', false, 'sit');
  await flush();
  for (let i = 1; i <= 40; i++) opponentHudOnAcceptedHand(row(i));
  await flush();
  return store;
}
afterEach(() => {
  setOpponentHudStoreForTest(null);
  setOpponentRecordSections(false);
});

describe('the shared record is kept whenever the store runs', () => {
  it('with only the lifetime HUD armed (no one-record row), every accepted hand is filed into its context section', async () => {
    const store = await storeWithHands({ omahaOpponentLifetimeHud: 'on' });
    expect(store.recordOn()).toBe(false);
    expect(opponentRecordSectionsOn()).toBe(true);
    const profile = store.profile(U(1), 'plo4');
    expect(profile?.hands).toBe(40);
    const section = profile?.orec?.ctx['cash.hu.table'];
    expect(section).toBeDefined();
    expect(section!.ring.length).toBe(40);
  });
  it('no decision is handed the record while no consumer is on, and the HUD packet is byte-identical with or without the sections', async () => {
    const kept = await storeWithHands({ omahaOpponentLifetimeHud: 'on' });
    expect(opponentRecordSnapshotField(GS, U(2))).toEqual({});
    const withSections = JSON.stringify(opponentHudSnapshotField(GS, U(2), T0 + 100_000));
    expect(withSections).toContain(U(1));
    setOpponentHudStoreForTest(null);
    const legacy = await storeWithHands({ omahaOpponentLifetimeHud: 'on' }, true);
    expect(legacy.profile(U(1), 'plo4')?.orec).toBeUndefined();
    expect(JSON.stringify(opponentHudSnapshotField(GS, U(2), T0 + 100_000))).toBe(withSections);
    expect(kept.profile(U(1), 'plo4')?.hands).toBe(legacy.profile(U(1), 'plo4')?.hands);
  });
  it('a six-card Omaha profile (a family the store keeps without a decision read) takes its sections and stays a valid stored row inside its size bound', () => {
    setOpponentRecordSections(true);
    const profiles = new Map<string, OpponentHudProfile>();
    for (let i = 1; i <= 80; i++) {
      // the store's own parser and writer, on a public six-card hand with a flop bet that is called
      const rec = storeHandRecordFromRow({
        ...row(i),
        game_variant: 'plo6',
        tournament_id: i % 2 ? null : U(77),
        community_cards: ['As', 'Kd', '7c'],
        actions: [
          { seat: 1, userId: U(1), stage: 'preflop', action: 'sb', amount: 1 },
          { seat: 2, userId: U(2), stage: 'preflop', action: 'bb', amount: 2 },
          { seat: 1, userId: U(1), stage: 'preflop', action: 'raise', amount: 6 },
          { seat: 2, userId: U(2), stage: 'preflop', action: 'call', amount: 4 },
          { seat: 2, userId: U(2), stage: 'flop', action: 'check', amount: 0 },
          { seat: 1, userId: U(1), stage: 'flop', action: 'bet', amount: 8 },
          {
            seat: 2,
            userId: U(2),
            stage: 'flop',
            action: i % 3 ? 'fold' : 'call',
            amount: i % 3 ? 0 : 8,
          },
        ],
      });
      expect(typeof rec).not.toBe('string');
      if (typeof rec === 'string') continue;
      expect(rec.family).toBe('plo6');
      applyHudHandToProfiles(rec, (user) => {
        let p = profiles.get(user);
        if (!p) profiles.set(user, (p = emptyHudProfile(user, 'plo6')));
        return p;
      });
    }
    for (const u of [U(1), U(2)]) {
      const p = profiles.get(u)!;
      expect(p.hands).toBe(80);
      expect(Object.keys(p.orec?.ctx ?? {}).sort()).toEqual([
        'cash.hu.table',
        'tournament.hu.table',
      ]);
      expect(p.orec!.ctx['cash.hu.table']!.ring.length).toBe(40);
      const stored = JSON.parse(JSON.stringify(p)) as unknown;
      expect(validHudProfile(stored)).toBe(true);
      expect(Buffer.byteLength(JSON.stringify(p))).toBeLessThanOrEqual(hudProfileBytesBound(p));
    }
  });
  it('the sections of one row cannot grow without limit: every situation, a full ring of the widest hands and ten million hands of counts stay under the ceiling', () => {
    const s = emptyRecordSections();
    // the widest hand the writer can file: every field counted, two-digit counts
    const inc = RECORD_FIELDS.map(() => 12);
    let contexts = 0;
    for (const mode of RECORD_MODES)
      for (const size of RECORD_SIZES)
        for (const speed of RECORD_SPEEDS) {
          contexts += 1;
          for (let i = 0; i < 3 * RECORD_RING_HANDS; i++)
            expect(
              applyRecordHand(
                s,
                { mode, size, speed },
                T0 + i * 1000,
                `abcdef${String(100000 + i)}`,
                inc
              )
            ).toBe(true);
          const sec = s.ctx[`${mode}.${size}.${speed}`]!;
          expect(sec.ring.length).toBe(RECORD_RING_HANDS);
          // years of play: the lifetime counts are large numbers, never longer lists
          sec.life = sec.life.map(() => 10_000_000);
          for (let i = 0; i < 50; i++)
            applyRecordStyle(
              s,
              { mode, size, speed },
              {
                flop: { aggr: 200_000, passive: 200_000, raiseOpps: 200_000, raises: 200_000 },
                turn: { aggr: 200_000, passive: 200_000, raiseOpps: 200_000, raises: 200_000 },
                river: { aggr: 200_000, passive: 200_000, raiseOpps: 200_000, raises: 200_000 },
              },
              {
                bucket: (['small', 'medium', 'large', 'overbet'] as const)[i % 4]!,
                shown: true,
                strong: true,
              }
            );
        }
    expect(contexts).toBe(12);
    expect(Object.keys(s.ctx).length).toBe(12);
    expect(validRecordSections(JSON.parse(JSON.stringify(s)))).toBe(true);
    const bytes = Buffer.byteLength(JSON.stringify(s));
    expect(bytes).toBeLessThanOrEqual(recordSectionsBytesBound(s));
    expect(recordSectionsBytesBound(s)).toBeLessThanOrEqual(RECORD_SECTIONS_MAX_BYTES);
    expect(RECORD_SECTIONS_MAX_BYTES).toBeLessThan(150_000);
    // a thirteenth situation does not exist: the key set is closed
    expect(
      validRecordSections({ ...s, ctx: { ...s.ctx, 'cash.huge.table': s.ctx['cash.hu.table'] } })
    ).toBe(false);
  });
  it('a disarmed store keeps nothing', async () => {
    await storeWithHands({ omahaOpponentLifetimeHud: 'on' });
    armOpponentHudFromSwitch(config({}));
    await flush();
    expect(opponentRecordSectionsOn()).toBe(false);
  });
});

describe('the carry has its own consumer list and the decision record says what the worker received', () => {
  it('every listed consumer attaches the packet; an unlisted option does not', async () => {
    for (const name of OPPONENT_RECORD_CONSUMERS) {
      const store = await storeWithHands({ omahaOpponentLifetimeHud: 'on', [name]: 'shadow' });
      expect(store.recordOn()).toBe(true);
      expect(opponentRecordSnapshotField(GS, U(2)).opponentRecord).toBeDefined();
      setOpponentHudStoreForTest(null);
      setOpponentRecordSections(false);
    }
    const store = await storeWithHands({ omahaOpponentLifetimeHud: 'on', someOtherOption: 'on' });
    expect(store.recordOn()).toBe(false);
  });
  it('rk carries the hands the packet stood on, by seat, through the core and the stored entry; cold is -1; no packet, no rk', async () => {
    await storeWithHands({
      omahaOpponentLifetimeHud: 'on',
      opponentRecordIsOnePerPlayer: 'shadow',
    });
    const request = {
      player: { user_id: U(2) },
      gameState: GS,
      ...opponentRecordSnapshotField(GS, U(2)),
    };
    const received = opponentRecordReceivedBySeat(request);
    expect(received).toEqual([[1, 40, 0, 0]]);
    const decision = { action: 'fold', amount: 0 } as Parameters<
      typeof buildHorseDecisionRecordCore
    >[0];
    const core = buildHorseDecisionRecordCore(decision, { recordReceived: received });
    expect(core.rk).toEqual([[1, 40, 0, 0]]);
    const entry = horseDecisionRecordEntry(core, { actionOrdinal: 3, seat: 2, executed: 'fold' });
    expect(entry?.rk).toEqual([[1, 40, 0, 0]]);
    // a player the engine has not loaded is listed cold
    const coldGs = {
      ...GS,
      players: [...GS.players, { user_id: U(9), seat: 3 }],
      dealtSeatIds: [1, 2, 3],
    };
    const cold = opponentRecordReceivedBySeat({
      player: { user_id: U(2) },
      gameState: coldGs,
      ...opponentRecordSnapshotField(coldGs, U(2)),
    });
    // three dealt seats is another situation than the heads-up one his 40 hands were played in: the same hands are
    // now counted as his OTHER situations of this game, not lost
    expect(cold).toEqual([
      [1, 0, 40, 0],
      [3, -1, 0, 0],
    ]);
    // a read that was delivered without a hand count is a seat with zero hands, never a missing seat
    expect(
      opponentRecordReceivedBySeat({
        player: { user_id: U(2) },
        gameState: GS,
        opponentRecord: { opponents: { [U(1)]: {} } },
      })
    ).toEqual([[1, 0, 0, 0]]);
    // no packet on the request: nothing is recorded
    expect(
      opponentRecordReceivedBySeat({ player: { user_id: U(2) }, gameState: GS })
    ).toBeUndefined();
    expect(buildHorseDecisionRecordCore(decision, {}).rk).toBeUndefined();
  });
});
