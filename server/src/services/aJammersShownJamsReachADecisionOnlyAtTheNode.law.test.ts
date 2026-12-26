/**
 * LAW (rejam38, 2026-12-25): THE JAMMER'S SHOWN RE-JAM RECORD REACHES A DECISION ONLY AT THE OPTION'S NODE.
 *
 * holdemTournamentFoldToAJamIsPricedOnTheJammersOwnShownJams (default OFF) reads the lifetime profile's record of ONE
 * opponent. The record travels in the decision request (`shownJams`), so that the decision is replayable from its
 * request and nothing ambient is read. What holds (bar G9: no decision outside the node carries the record):
 *   1. the store attaches it only while the option is not off, only for a No Limit Hold'em TOURNAMENT preflop
 *      decision with exactly one opponent left who is all in, and only when his warm profile holds a valid record;
 *      every other decision gets `{}` (the snapshot and its key are byte-identical);
 *   2. what is attached is a copy of 18 integers keyed by that opponent, nothing else of the profile;
 *   3. the field is bound in the request key and never in the sampling key: attaching it cannot move a strategy draw;
 *   4. the worker's decision-scoped copy answers for that opponent only, keeps valid records only, and is gone
 *      after the decision.
 */
import { afterEach, describe, expect, it } from 'vitest';
import {
  buildHorseDecisionKey,
  validatedHorsePolicySamplingKey,
} from '../engine/horseDecision/protocol.js';
import { emptyHudProfile } from '../engine/opponentHud/OpponentHudProfile.js';
import {
  clearDecisionShownJams,
  decisionShownJamsOf,
  installDecisionShownJams,
} from '../engine/opponentHud/ShownJamDecision.js';
import { SHOWN_JAM_FIELDS } from '../engine/opponentHud/ShownJamRecord.js';
import {
  HUD_SHOWN_JAM_CONSUMERS,
  OpponentHudStore,
  setOpponentHudStoreForTest,
  shownJamsSnapshotField,
  type HudStoredRow,
  type OpponentHudStoreDeps,
} from './OpponentHudStore.js';

const U = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const T0 = 1_800_000_000_000;
const RECORD = Array.from({ length: SHOWN_JAM_FIELDS }, (_, i) => (i % 5 === 0 ? 3 : 0));
const flush = () => new Promise((r) => setTimeout(r, 0));

async function armedStore(sj: unknown, consumer = true): Promise<OpponentHudStore> {
  const stored = new Map<string, HudStoredRow>();
  for (const fam of ['plo4', 'plo5', 'nlh'] as const)
    stored.set(`${fam}|*`, {
      user_id: '*',
      family: fam,
      version: 1,
      hands: 0,
      wm_ms: T0,
      profile: { family: {}, stakes: {} },
    });
  const p = emptyHudProfile(U(2), 'nlh');
  p.hands = 40;
  if (sj !== undefined) p.sj = sj;
  stored.set(`nlh|${U(2)}`, {
    user_id: U(2),
    family: 'nlh',
    version: 1,
    hands: 40,
    wm_ms: T0,
    rev: 1,
    profile: p,
  });
  const deps: OpponentHudStoreDeps = {
    async read(ids, family) {
      return ids.flatMap((u) => {
        const r = stored.get(`${family}|${u}`);
        return r ? [r] : [];
      });
    },
    async recent() {
      return [...stored.values()];
    },
    async upsert() {
      return [];
    },
    now: () => T0,
  };
  const store = new OpponentHudStore(deps);
  store.setShownJamConsumer(consumer);
  store.setArmed(true);
  store.warm([U(2), U(3)], 'nlh', 'sit');
  await flush();
  setOpponentHudStoreForTest(store);
  return store;
}
const seat = (n: number, o: object = {}) => ({
  user_id: U(n),
  is_folded: false,
  is_all_in: false,
  ...o,
});
/** The node: a Hold'em tournament preflop decision of U(1); U(2) is all in; U(3) has folded. */
const node = (o: object = {}) => ({
  gameVariant: 'nlh',
  gameMode: 'tournament',
  tournament: { playersLeft: 60 },
  stage: 'preflop',
  players: [seat(1), seat(2, { is_all_in: true }), seat(3, { is_folded: true })],
  ...o,
});

afterEach(() => {
  setOpponentHudStoreForTest(null);
  clearDecisionShownJams();
});

describe('the store attaches the record only at the node', () => {
  it('the option names itself as the one consumer', () => {
    expect(HUD_SHOWN_JAM_CONSUMERS).toEqual([
      'holdemTournamentFoldToAJamIsPricedOnTheJammersOwnShownJams',
    ]);
  });
  it('at the node: the one all-in opponent`s 18 counts, a copy, and nothing else', async () => {
    const store = await armedStore(RECORD);
    const got = shownJamsSnapshotField(node(), U(1));
    expect(got).toEqual({ shownJams: { [U(2)]: RECORD } });
    (got.shownJams![U(2)] as number[])[0] = 999;
    expect((store.profile(U(2), 'nlh')!.sj as number[])[0]).toBe(RECORD[0]);
  });
  it('everywhere else: nothing (the snapshot is byte-identical)', async () => {
    await armedStore(RECORD);
    const none = (gs: object) => expect(shownJamsSnapshotField(gs as never, U(1))).toEqual({});
    none(node({ gameMode: 'cash', tournament: undefined }));
    none(node({ gameVariant: 'plo4' }));
    none(node({ stage: 'flop' }));
    // two opponents left
    none(node({ players: [seat(1), seat(2, { is_all_in: true }), seat(3)] }));
    // the one opponent is not all in
    none(node({ players: [seat(1), seat(2), seat(3, { is_folded: true })] }));
    // nobody else is in
    none(node({ players: [seat(1), seat(2, { is_folded: true })] }));
    // the all-in opponent has no warm profile, or no record
    none(node({ players: [seat(1), seat(9, { is_all_in: true })] }));
    none(node({ players: [seat(1), seat(3, { is_all_in: true })] }));
    expect(shownJamsSnapshotField(null as never, U(1))).toEqual({});
  });
  it('the option off: nothing, whatever the profile holds; a record of another shape is never attached', async () => {
    await armedStore(RECORD, false);
    expect(shownJamsSnapshotField(node(), U(1))).toEqual({});
    for (const bad of [[1, 2, 3], { v: 2 }, new Array(SHOWN_JAM_FIELDS).fill(0.5), 'x']) {
      await armedStore(bad);
      expect(shownJamsSnapshotField(node(), U(1))).toEqual({});
    }
    setOpponentHudStoreForTest(null);
    expect(shownJamsSnapshotField(node(), U(1))).toEqual({});
  });
});

describe('the field in the request', () => {
  const base = {
    fence: 't:1:1:x:1',
    decisionTimeMs: T0,
    player: { user_id: U(1), seat: 1 },
    gameState: { gameVariant: 'nlh', players: [] },
  } as never as Parameters<typeof buildHorseDecisionKey>[0];
  it('is bound in the request key and never in the sampling key; absent, the key is what it was', () => {
    const k0 = buildHorseDecisionKey(base);
    expect(buildHorseDecisionKey({ ...(base as object), shownJams: undefined } as never)).toBe(k0);
    const withField = {
      ...(base as object),
      shownJams: { [U(2)]: RECORD },
    } as never as typeof base;
    const k1 = buildHorseDecisionKey(withField);
    expect(k1).not.toBe(k0);
    const other = {
      ...(base as object),
      shownJams: { [U(2)]: RECORD.map((x) => x + 1) },
    } as never as typeof base;
    expect(buildHorseDecisionKey(other)).not.toBe(k1);
    expect(
      validatedHorsePolicySamplingKey({ ...(withField as object), decisionKey: k1 } as never)
    ).toBe(validatedHorsePolicySamplingKey({ ...(base as object), decisionKey: k0 } as never));
  });
  it('the decision`s copy answers for that opponent only, keeps valid records only, and is cleared', () => {
    installDecisionShownJams({ [U(2)]: RECORD, [U(3)]: [1, 2, 3], [U(4)]: 'x' });
    expect(decisionShownJamsOf(U(2))).toEqual(RECORD);
    expect(decisionShownJamsOf(U(3))).toBeNull();
    expect(decisionShownJamsOf(U(4))).toBeNull();
    expect(decisionShownJamsOf(U(1))).toBeNull();
    expect(decisionShownJamsOf(undefined)).toBeNull();
    // the next decision's install replaces it whole; an absent field installs nothing
    installDecisionShownJams(undefined);
    expect(decisionShownJamsOf(U(2))).toBeNull();
    installDecisionShownJams({ [U(2)]: RECORD });
    clearDecisionShownJams();
    expect(decisionShownJamsOf(U(2))).toBeNull();
    for (const bad of [null, 7, 'x', [RECORD]]) {
      installDecisionShownJams(bad);
      expect(decisionShownJamsOf(U(2))).toBeNull();
    }
  });
});
