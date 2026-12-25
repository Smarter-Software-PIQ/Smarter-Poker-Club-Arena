/**
 * horse-memory-replay.ts --platform-rows (memread28, 2026-12-24): the replay's floor memory also holds, as of the
 * decision, the shared row of each player's GAME, FORMAT and table-size class, keyed as the live worker's pooled public
 * profile row is, so an option that reads "this game and this format" (holdemThinViewBandReadsThePlatformRecord) can
 * act in a replay. Without the flag the memory is exactly what it was.
 */
import { describe, expect, it } from 'vitest';
import { HorseMind } from '../engine/HorseMind.js';
import { EXPLOIT_DECAY, EXPLOIT_LONG_DECAY } from '../engine/HorseOpponentExploit.js';
import { opponentMemoryKey } from '../engine/HorseOpponentMemory.js';
import {
  armThinViewBandRead,
  takeThinViewBandRead,
} from '../engine/opponentKnowledge/thinViewBandReadReceipt.js';
import { AsOfOpponentMemory, type HistoryHand } from './ReplayOpponentMemory.js';

const TABLE = '5acb1bb5-7542-43ab-bee7-1974e31a3db0';
const uuid = (i: number) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`;
const NIT = '7d000001-0000-4000-8000-000000000001';
const OPENER = '7d000002-0000-4000-8000-000000000002';

/** A settled heads-up preflop hand: `opener` raises, `folder` folds. Public actions only. */
function hand(i: number, settledAtMs: number, tournament: boolean): HistoryHand {
  const t = settledAtMs - 5_000;
  const a = (
    seat: number,
    userId: string,
    action: string,
    amount: number,
    k: number,
    origin: string
  ) => ({
    seat,
    userId,
    action,
    amount,
    stage: 'preflop',
    timestamp: t + k,
    origin,
    ...(action === 'raise' ? { isFullRaise: true } : {}),
  });
  return {
    id: uuid(i),
    settledAtMs,
    variant: 'nlh',
    tableId: TABLE,
    handNumber: 1_000_000 + i,
    tournament,
    speed: 'table',
    bigBlind: 2,
    board: [],
    showdown: null,
    dealt: 2,
    players: [
      { seat: 1, userId: OPENER },
      { seat: 2, userId: NIT },
    ],
    actions: [
      a(1, OPENER, 'sb', 1, 0, 'forced'),
      a(2, NIT, 'bb', 2, 1, 'forced'),
      a(1, OPENER, 'raise', 6, 2, 'player'),
      a(2, NIT, 'fold', 0, 3, 'player'),
    ],
  } as HistoryHand;
}
const HANDS = Array.from({ length: 30 }, (_, i) => hand(i + 1, 1_000_000 + i * 60_000, false));
const KEY = opponentMemoryKey(NIT, 'nlh', 'cash', 'hu');

describe('the replay rebuilds the platform row of a game and format as of the decision', () => {
  it('without the flag no such row exists and the memory is what it was', () => {
    const m = new AsOfOpponentMemory(HANDS);
    m.learnThrough(9e12);
    expect(m.platformRows).toBe(false);
    expect(m.platformRowHands).toBe(0);
    expect([...m.sandbox.exploit.keys()].filter((k) => k.startsWith('nlh:'))).toEqual([]);
  });

  it('with the flag the row holds the hands settled before the decision, decayed as the store decays them', () => {
    const m = new AsOfOpponentMemory(HANDS, { platformRows: true });
    m.learnThrough(HANDS[20]!.settledAtMs);
    expect(m.platformRowHands).toBe(20);
    const row = m.sandbox.exploit.get(KEY) as unknown as Record<string, number>;
    const decayed = (d: number, n: number) => (1 - Math.pow(d, n)) / (1 - d);
    expect(row.hands).toBeCloseTo(decayed(EXPLOIT_DECAY, 20), 9);
    expect(row.lHands).toBeCloseTo(decayed(EXPLOIT_LONG_DECAY, 20), 9);
    expect(row.vpip).toBe(0);
    expect(row.pfr).toBe(0);
    // the opener raised every hand
    const opener = m.sandbox.exploit.get(
      opponentMemoryKey(OPENER, 'nlh', 'cash', 'hu')
    ) as unknown as Record<string, number>;
    expect(opener.lPfr).toBeCloseTo(opener.lHands!, 9);
    // never the other format, never another game
    expect(m.sandbox.exploit.has(opponentMemoryKey(NIT, 'nlh', 'tournament', 'hu'))).toBe(false);
    expect(m.sandbox.exploit.has(opponentMemoryKey(NIT, 'plo4', 'cash', 'hu'))).toBe(false);
  });

  it('a tournament hand files under the tournament row only', () => {
    const m = new AsOfOpponentMemory([hand(1, 1_000_000, true)], { platformRows: true });
    m.learnThrough(9e12);
    expect(m.sandbox.exploit.has(opponentMemoryKey(NIT, 'nlh', 'tournament', 'hu'))).toBe(true);
    expect(m.sandbox.exploit.has(KEY)).toBe(false);
  });

  it('a thin deciding view reads the rebuilt row through the option, and only with the rows laid', () => {
    const read = (platformRows: boolean) => {
      const m = new AsOfOpponentMemory(HANDS, { platformRows });
      m.learnThrough(9e12);
      // a deciding view that never met him: only the floor's rows of the seated players are laid over it
      const view = { ...HorseMind.createSandbox(), styleMaps: HorseMind.createStyleMaps() };
      for (const [k, v] of m.sandbox.exploit)
        if (k.endsWith(`|${NIT}`)) view.exploit.set(k, structuredClone(v));
      return HorseMind.runInSandbox(view, () => {
        HorseMind.setDecisionScope('holdem:hu' as never, 'nlh', 'cash');
        HorseMind.setDecisionReadOptions({ thinViewBandReadsPlatformRecord: true });
        armThinViewBandRead();
        try {
          HorseMind.bandFor(
            NIT,
            [
              {
                seat: 1,
                userId: OPENER,
                action: 'raise',
                amount: 6,
                timestamp: 1,
                stage: 'preflop',
              },
              { seat: 2, userId: NIT, action: 'call', amount: 6, timestamp: 2, stage: 'preflop' },
            ] as never,
            2
          );
          return takeThinViewBandRead();
        } finally {
          HorseMind.setDecisionScope(null);
        }
      });
    };
    expect(read(true)).toEqual({ read: true, moved: true });
    expect(read(false)).toEqual({ read: false, moved: false });
  });
});
