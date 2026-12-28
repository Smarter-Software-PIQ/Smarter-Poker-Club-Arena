/**
 * LAW: every Horse decision's record says what the platform held on each live opponent (`kh`), beside what the
 * deciding Horse's own memory held (`or`), and that figure is in the record only.
 *
 * Until 2026-12-22 "the Horse read a thin record while the platform held hundreds of hands" could only be measured
 * by joining decision records to profiles after the fact (Dec 21: NLH tournament, 77% of decision-opponent pairs under
 * 10 hands held while the platform held 100+). The table engine and the Lightning hand host now keep, beside the
 * snapshot, the lifetime hands of each live opponent's warm profile and write them with the decision.
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  HORSE_DECISION_RECORD_ENTRY_FIELDS,
  HORSE_DECISION_RECORD_FIELD_PRESENCE,
  horseDecisionRecordEntry,
} from '../engine/HorseDecisionRecord.js';
import { RECORD_FIELDS } from '../engine/opponentRecord/OpponentRecordSections.js';
import {
  opponentKnowledgeHeldBySeat,
  setOpponentHudStoreForTest,
  type OpponentHudStore,
} from './OpponentHudStore.js';

const SRC = resolve(__dirname, '..');
const node = (knowledgeHeld?: unknown) => ({
  seat: 2,
  actionOrdinal: 7,
  executed: 'call',
  decided: 'call',
  ...(knowledgeHeld === undefined ? {} : { knowledgeHeld }),
});
const store = (hands: Record<string, number>): OpponentHudStore =>
  ({
    profile: (userId: string, family: string) =>
      Object.hasOwn(hands, `${family}|${userId}`) ? { hands: hands[`${family}|${userId}`] } : null,
  }) as unknown as OpponentHudStore;
const gs = {
  gameVariant: 'nlh',
  players: [
    { user_id: 'hero', seat: 1 },
    { user_id: 'a', seat: 4 },
    { user_id: 'b', seat: 2 },
    { user_id: 'c', seat: 6, is_folded: true },
    { user_id: 'd', seat: 8 },
  ],
};

afterEach(() => setOpponentHudStoreForTest(null));

describe('the decision record says what the platform held on each live opponent', () => {
  it('the record keeps [seat, hands] pairs under `kh`, declared, and nothing else changes', () => {
    const without = horseDecisionRecordEntry({ r: 'reference' }, node());
    const withKh = horseDecisionRecordEntry(
      { r: 'reference' },
      node([
        [2, 226],
        [4, 20054],
      ])
    );
    expect(without).toEqual({ o: 7, s: 2, a: 'call', r: 'reference' });
    expect(withKh).toEqual({
      ...without,
      kh: [
        [2, 226],
        [4, 20054],
      ],
    });
    expect(HORSE_DECISION_RECORD_ENTRY_FIELDS).toContain('kh');
    expect(HORSE_DECISION_RECORD_FIELD_PRESENCE.kh).toBe('when_it_applies');
  });

  it('holds seats and counts only: an id, a duplicate seat, a bad seat or a bad count is not kept', () => {
    const e = horseDecisionRecordEntry(
      { r: 'reference' },
      node([
        ['a', 5],
        [3, 10],
        [3, 11],
        [99, 4],
        [5, -1],
        [6, Number.NaN],
        [7, 12],
      ])
    );
    expect(e?.kh).toEqual([
      [3, 10],
      [7, 12],
    ]);
  });

  it('reads every live opponent with a warm profile, in seat order, with or without a packet', () => {
    setOpponentHudStoreForTest(store({ 'nlh|a': 925, 'nlh|b': 0, 'nlh|c': 50, 'plo4|d': 7 }));
    expect(opponentKnowledgeHeldBySeat(gs, 'hero')).toEqual([
      [2, 0],
      [4, 925],
    ]);
    // the same call whoever the opponent is: only the id as a map key
    expect(opponentKnowledgeHeldBySeat({ ...gs, gameVariant: 'plo4' }, 'hero')).toEqual([[8, 7]]);
    // six-card Omaha has its own lifetime family since 2026-12-25 (theLifetimeStoreKeepsSixCardOmaha.law.test.ts):
    // a PLO6 decision reads the PLO6 profile's hands, never another family's
    setOpponentHudStoreForTest(store({ 'plo6|a': 31, 'plo5|b': 900, 'nlh|d': 12 }));
    expect(opponentKnowledgeHeldBySeat({ ...gs, gameVariant: 'plo6' }, 'hero')).toEqual([[4, 31]]);
    expect(opponentKnowledgeHeldBySeat({ ...gs, gameVariant: 'plo8' }, 'hero')).toBeUndefined();
  });

  it('answers undefined with no store, no lifetime family or no warm profile, and never throws', () => {
    expect(opponentKnowledgeHeldBySeat(gs, 'hero')).toBeUndefined();
    setOpponentHudStoreForTest(store({}));
    expect(opponentKnowledgeHeldBySeat(gs, 'hero')).toBeUndefined();
    expect(opponentKnowledgeHeldBySeat({ ...gs, gameVariant: 'plo6' }, 'hero')).toBeUndefined();
    setOpponentHudStoreForTest({
      profile: () => {
        throw new Error('x');
      },
    } as unknown as OpponentHudStore);
    expect(opponentKnowledgeHeldBySeat(gs, 'hero')).toBeUndefined();
  });

  it('beside them, how many of those hands are filed by situation (`kf`, 2026-12-28), only where the record is kept', () => {
    const life = (n: number) => RECORD_FIELDS.map((f) => (f === 'hands' ? n : 1));
    const sections = {
      v: 1,
      ctx: {
        'cash.hu.table': { life: life(30), ring: [] },
        'tournament.short.table': { life: life(12), ring: [] },
      },
    };
    setOpponentHudStoreForTest({
      profile: (u: string) =>
        u === 'a'
          ? { hands: 925, orec: sections }
          : // the record kept, and none of his hands filed in it: the plain pair
            u === 'b'
            ? { hands: 8, orec: { v: 1, ctx: {} } }
            : null,
    } as unknown as OpponentHudStore);
    const held = opponentKnowledgeHeldBySeat(gs, 'hero');
    expect(held).toEqual([
      [2, 8],
      [4, 925, 42],
    ]);
    const e = horseDecisionRecordEntry({ r: 'reference' }, node(held))!;
    expect(e.kh).toEqual([
      [2, 8],
      [4, 925],
    ]);
    expect(e.kf).toEqual([[4, 42]]);
    expect(HORSE_DECISION_RECORD_ENTRY_FIELDS).toContain('kf');
    // no record kept: no `kf`, and `kh` as before
    expect('kf' in horseDecisionRecordEntry({ r: 'reference' }, node([[2, 8]]))!).toBe(false);
  });

  it('is in the record only: no worker file, protocol, decision key or decision rule names it', () => {
    const walk = (dir: string): string[] =>
      readdirSync(dir).flatMap((n) => {
        const p = join(dir, n);
        return statSync(p).isDirectory() ? walk(p) : [p];
      });
    const worker = walk(join(SRC, 'engine', 'horseDecision')).filter(
      (p) => p.endsWith('.ts') && !p.includes('.test.')
    );
    for (const p of [
      ...worker,
      join(SRC, 'engine', 'HorseLogic.ts'),
      join(SRC, 'engine', 'HorseMind.ts'),
    ])
      expect(readFileSync(p, 'utf8'), p).not.toMatch(/knowledgeHeld|opponentKnowledgeHeldBySeat/);
    const turns = readFileSync(join(SRC, 'engine', 'ServerTableEngineTurns.ts'), 'utf8');
    const key = turns.indexOf(
      'decisionSnapshot.decisionKey = buildHorseDecisionKey(decisionSnapshot)'
    );
    const held = turns.indexOf('pendingKnowledgeHeld = opponentKnowledgeHeldBySeat(');
    expect(key).toBeGreaterThan(0);
    expect(held).toBeGreaterThan(key);
  });
});
