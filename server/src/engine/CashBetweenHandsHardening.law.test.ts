import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { createBotAccum, scoreBotAccum, scoreBotAccumAsync } from '../integrity/BotDetector.js';
import {
  scoreCollusionPairs,
  scoreCollusionPairsAsync,
  type PairAccum,
} from '../integrity/CollusionDetector.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const read = (rel: string) => readFileSync(resolve(HERE, rel), 'utf8');

describe('LAW: Cash between-hands delay hardening (incident d040fa35)', () => {
  it('cash showdown hold-tail prewarm always pre-allocates a hand number for !isTournament tables', () => {
    const src = read('./ServerTableEngineDealing.ts');
    const prewarmStart = src.indexOf('protected scheduleShowdownLoadSeatsPrewarm(');
    expect(prewarmStart).toBeGreaterThan(-1);
    const body = src.slice(prewarmStart, prewarmStart + 3500);
    expect(body).toContain('!isTournament ||');
    expect(body).toContain('this.ensurePreparedHandNumber()');
  });

  it('cash and Lightning hand-number allocation both consult the process-wide pooled batch allocator before single-hand fn_next_hand_number', () => {
    const baseSrc = read('./ServerTableEngineBase.ts');
    const allocStart = baseSrc.indexOf('private async allocateMeasuredHandNumber(');
    expect(allocStart).toBeGreaterThan(-1);
    const allocBody = baseSrc.slice(allocStart, allocStart + 2000);
    const poolIdx = allocBody.indexOf('allocatePooledCashHandNumber()');
    const legacyIdx = allocBody.indexOf("supabase.rpc('fn_next_hand_number')");
    expect(poolIdx).toBeGreaterThan(-1);
    expect(legacyIdx).toBeGreaterThan(poolIdx);

    const lightningSrc = read('../lightning/LightningHandBackend.ts');
    const lnStart = lightningSrc.indexOf('async nextHandNumber()');
    expect(lnStart).toBeGreaterThan(-1);
    const lnBody = lightningSrc.slice(lnStart, lnStart + 800);
    const lnPoolIdx = lnBody.indexOf('allocatePooledCashHandNumber()');
    const lnLegacyIdx = lnBody.indexOf("supabase.rpc('fn_next_hand_number')");
    expect(lnPoolIdx).toBeGreaterThan(-1);
    expect(lnLegacyIdx).toBeGreaterThan(lnPoolIdx);
  });

  it('IntegrityFeed.analyzeAsync uses chunked async scoring and produces identical flags while yielding to the event loop', async () => {
    const feedSrc = read('../integrity/IntegrityFeed.ts');
    const asyncStart = feedSrc.indexOf('async analyzeAsync(');
    expect(asyncStart).toBeGreaterThan(-1);
    const asyncBody = feedSrc.slice(asyncStart, asyncStart + 2000);
    expect(asyncBody).toContain('scoreBotAccumAsync(');
    expect(asyncBody).toContain('scoreCollusionPairsAsync(');
    expect(asyncBody).not.toContain('...scoreBotAccum(');
    expect(asyncBody).not.toContain('...scoreCollusionPairs(');

    const pairs = new Map<string, PairAccum>();
    for (let i = 0; i < 450; i++) {
      const a = `u-${String(i).padStart(4, '0')}`;
      const b = `v-${String(i).padStart(4, '0')}`;
      pairs.set(`${a} ${b}`, {
        a,
        b,
        handsTogether: 30,
        flowAtoB: 400,
        flowBtoA: 0,
        foldToAB: 10,
        facedAB: 12,
        foldToBA: 2,
        facedBA: 12,
        headsUpPostflop: 20,
        softPlayHands: 16,
      });
    }

    let collusionYields = 0;
    const syncCollusion = scoreCollusionPairs(pairs);
    const asyncCollusion = await scoreCollusionPairsAsync(
      pairs,
      {},
      {
        chunkSize: 100,
        yieldFn: async () => {
          collusionYields += 1;
        },
      }
    );
    expect(collusionYields).toBeGreaterThanOrEqual(4);
    expect(asyncCollusion).toEqual(syncCollusion);

    const botAccum = createBotAccum();
    for (let i = 0; i < 320; i++) {
      const uid = `bot-${i}`;
      botAccum.latenciesByUser.set(
        uid,
        Array.from({ length: 25 }, () => 1200)
      );
      botAccum.handsPerUser.set(uid, new Set(Array.from({ length: 25 }, (_, h) => `h-${h}`)));
    }
    let botYields = 0;
    const syncBots = scoreBotAccum(botAccum);
    const asyncBots = await scoreBotAccumAsync(
      botAccum,
      {},
      {
        chunkSize: 100,
        yieldFn: async () => {
          botYields += 1;
        },
      }
    );
    expect(botYields).toBeGreaterThanOrEqual(3);
    expect(asyncBots).toEqual(syncBots);
  });
});
