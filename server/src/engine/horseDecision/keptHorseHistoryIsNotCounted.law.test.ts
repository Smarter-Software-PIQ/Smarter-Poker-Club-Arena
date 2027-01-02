/**
 * LAW: KEPT HORSE HISTORY DOES NOT START GARBAGE COLLECTIONS (2027-01-02).
 *
 * The main thread keeps hundreds of MB of Horse history. In ordinary Buffers V8
 * counts it towards starting a full collection, and each one stops every table.
 * It is kept where V8 does not count it, and a Horse is handed exactly the bytes
 * it was handed before: the decision is made from nothing else of this cache.
 */
import { describe, expect, it } from 'vitest';
import { uncountedBufferOf, uncountedBufferOfText } from '../../lib/uncountedBuffer.js';
import {
  decisionRequest,
  heroId,
  opponentId,
  tableId,
} from '../../testing/horseRegression/plan/fixture.js';
import { horseObserverReadContextFromRequest } from '../HorseObserverReadContext.js';
import { HorseOwnPublicHistoryCache, makeOwnPublicHistoryPacket } from './ownPublicHistory.js';

/** Repeatable and dependency-free. */
function dice(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1_664_525) + 1_013_904_223) >>> 0;
    return s / 2 ** 32;
  };
}
const context = horseObserverReadContextFromRequest(decisionRequest())!;
const STREETS = ['preflop', 'flop', 'turn', 'river'];

function window(seed: number) {
  const roll = dice(seed);
  const hands = Array.from({ length: 1 + Math.floor(roll() * 12) }, (_, h) => ({
    handId: `55555555-5555-4555-8555-${String(seed * 100 + h).padStart(12, '0')}`,
    tableId,
    handNumber: 1_000_001 + seed * 100 + h,
    observerId: heroId,
    observerSeat: 1,
    position: 'BTN',
    playersDealt: 2,
    variant: 'nlh',
    format: 'cash',
    playedAtMs: 100 + h,
    bigBlind: 2,
    actions: Array.from({ length: 2 + Math.floor(roll() * 10) }, (_, a) => ({
      seat: 1 + (a % 2),
      userId: a % 2 ? opponentId : heroId,
      action: ['check', 'call', 'raise', 'bet'][Math.floor(roll() * 4)],
      amount: Math.round(roll() * 1e6) / 100,
      stage: STREETS[Math.min(3, Math.floor(a / 3))],
      timestamp: 10 * (a + 1),
    })),
    results: [
      { user_id: heroId, net: Math.round((roll() - 0.5) * 1e5) / 100 },
      { user_id: opponentId, net: Math.round((roll() - 0.5) * 1e5) / 100 },
    ],
  }));
  return {
    version: 1 as const,
    source: 'original_dealt_public_v1' as const,
    context,
    capped: false,
    hands,
  };
}

describe('the history a Horse is handed', () => {
  it('is the same to the last byte for 3,000 histories through the real cache', async () => {
    let compared = 0;
    for (let seed = 1; compared < 3_000 && seed <= 12_000; seed++) {
      const source = window(seed);
      const expected = makeOwnPublicHistoryPacket(source, 1_000);
      if (!expected) continue;
      const cache = new HorseOwnPublicHistoryCache(
        async () => structuredClone(source) as never,
        () => 1_000
      );
      expect(cache.forSnapshot(context, 2_000)).toBeUndefined();
      await new Promise<void>((resolve) => setImmediate(resolve));
      const handed = cache.forSnapshot(context, 2_000);
      if (JSON.stringify(handed) !== JSON.stringify(expected))
        throw new Error(`history ${seed} changed in the cache`);
      cache.dispose();
      compared++;
    }
    expect(compared).toBe(3_000);
  }, 60_000);

  it('is the same bytes as an ordinary Buffer for any text and any bytes', () => {
    const roll = dice(7);
    const alphabet = ['a', '"', '\\', '\n', '\u0000', 'é', '→', '\u{1F0A1}', '\ud83c', '\udca1'];
    for (let i = 0; i < 3_000; i++) {
      const text = Array.from(
        { length: Math.floor(roll() * 60) },
        () => alphabet[Math.floor(roll() * alphabet.length)]
      ).join('');
      const ordinary = Buffer.from(text, 'utf8');
      const kept = uncountedBufferOfText(text);
      if (!kept.equals(ordinary) || !uncountedBufferOf(ordinary).equals(ordinary))
        throw new Error(`bytes changed for ${JSON.stringify(text)}`);
      if (kept.toString('utf8') !== ordinary.toString('utf8')) throw new Error('text changed');
    }
  });
});

describe('the memory it is kept in', () => {
  it('is not in the number V8 starts a collection from', () => {
    // `external` is V8's own count. Node's `arrayBuffers` still includes this memory.
    const MB = 1_048_576;
    const kept: Buffer[] = [];
    const text = 'x'.repeat(MB);
    const before = process.memoryUsage().external;
    for (let i = 0; i < 32; i++) kept.push(uncountedBufferOfText(text));
    const uncounted = process.memoryUsage().external - before;
    const ordinaryBefore = process.memoryUsage().external;
    for (let i = 0; i < 32; i++) kept.push(Buffer.from(text));
    const ordinary = process.memoryUsage().external - ordinaryBefore;
    expect(ordinary).toBeGreaterThan(30 * MB);
    expect(uncounted).toBeLessThan(4 * MB);
    expect(kept).toHaveLength(64);
  });

  it('takes exactly its own size, never the larger block a compressor hands back', () => {
    const slice = Buffer.alloc(16_384, 7).subarray(0, 100);
    expect(uncountedBufferOf(slice).buffer.byteLength).toBe(100);
  });
});
