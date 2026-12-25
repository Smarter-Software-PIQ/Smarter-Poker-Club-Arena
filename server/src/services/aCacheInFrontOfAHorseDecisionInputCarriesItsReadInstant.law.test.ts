/**
 * LAW (determ21, PLO lead-21, 2026-12-17): a cache placed in front of a Horse decision input carries the instant of
 * its read through to the consumer, and the own-public-history cache never serves past an own committed hand when
 * ownPublicHistoryIsAsOfItsRead is on.
 *
 * Why: Wave 7B (#13477) put a 15-minute process-wide cache in front of every Horse's own public history; a new
 * worker memory could hydrate from a window up to 15 minutes old, stamped as if read at delivery, with no switch and
 * no counter (modelled on Dec 17: 17.8% of hydrations, every one missing own hands). Root cause:
 * docs/horse-root-causes.d/a-cache-in-front-of-a-horse-decision-input-hid-its-read-time.md.
 *
 * 1. Behaviour (own public history): the read instant and the source reach the consumer; a hit reports the ORIGINAL
 *    read instant, never now; after an own committed hand the hit is counted (option off) or not served (on).
 * 2. Every decision-input reader that keeps a cache is enumerated below with how its consumer learns the read time,
 *    and checked in its source; a TTL cache in a Horse decision service that is not enumerated fails the law.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
const fixture = vi.hoisted(() => ({
  rpc: vi.fn(),
  abort: vi.fn(),
  from: vi.fn(),
  response: { data: null, error: null } as any,
}));
vi.mock('./supabase/client.js', () => ({ supabase: { rpc: fixture.rpc, from: fixture.from } }));
import {
  readHorseOwnPublicHistory,
  resetHorseOwnPublicHistoryReadCache,
  noteHorseOwnHandCommitted,
  HORSE_OWN_PUBLIC_HISTORY_DEFINITION_MD5,
} from './HorseOwnPublicHistory.js';
import { setOwnPublicHistoryAsOfReadForTest } from '../engine/horseDecision/ownPublicHistoryAsOfReadSwitch.js';
import type { HorseOwnHistoryServed } from '../engine/horseDecision/ownPublicHistoryProvenance.js';
import { HorseOwnPublicHistoryCache } from '../engine/horseDecision/ownPublicHistory.js';
import { drainFires, enableBrainTelemetry } from '../engine/BrainTelemetry.js';
import { measureRelativeCost } from '../testing/relativeCost.js';
import type { HorseObserverReadContext } from '../engine/HorseObserverReadContext.js';

const serverSrc = join(dirname(fileURLToPath(import.meta.url)), '..');
const T0 = Date.UTC(2026, 11, 17, 18, 0, 0);
let now = T0;
const context: HorseObserverReadContext = {
  version: 1,
  observerId: '11111111-1111-4111-8111-111111111111',
  variant: 'nlh',
  format: 'cash',
  dealtCount: 2,
};
beforeEach(() => {
  now = T0;
  resetHorseOwnPublicHistoryReadCache();
  vi.spyOn(Date, 'now').mockImplementation(() => now);
  fixture.rpc.mockReset().mockReturnValue({ abortSignal: fixture.abort });
  fixture.abort.mockReset().mockImplementation(async () => fixture.response);
  fixture.response = {
    data: {
      definitionMd5: HORSE_OWN_PUBLIC_HISTORY_DEFINITION_MD5,
      window: { version: 1, source: 'original_dealt_public_v1', context, capped: false, hands: [] },
    },
    error: null,
  };
  enableBrainTelemetry();
  drainFires();
});
afterEach(() => {
  setOwnPublicHistoryAsOfReadForTest(false);
  vi.restoreAllMocks();
});

async function read(): Promise<HorseOwnHistoryServed | null> {
  let served: HorseOwnHistoryServed | null = null;
  await readHorseOwnPublicHistory(context, undefined, (s) => (served = s));
  return served;
}
const fired = () => new Map(drainFires().map((f) => [f.feature, f.fires]));

it('a hit carries the ORIGINAL read instant to the consumer, never the delivery time, and is counted by age', async () => {
  expect(await read()).toEqual({ source: 'fresh', readAtMs: T0, ownHandsSinceRead: 0 });
  now = T0 + 4 * 60_000;
  expect(await read()).toEqual({ source: 'shared_cache', readAtMs: T0, ownHandsSinceRead: 0 });
  expect(fixture.rpc).toHaveBeenCalledTimes(1);
  const f = fired();
  expect(f.get('horse_own_history_served_fresh')).toBe(1);
  expect(f.get('horse_own_history_served_shared_cache')).toBe(1);
  expect(f.get('horse_own_history_cache_age_1_to_5m')).toBe(1);
  expect(f.get('horse_own_history_shared_cache_after_own_hand')).toBeUndefined();
});

it('option off: a hit after an own committed hand is served as before, and counted as behind', async () => {
  await read();
  noteHorseOwnHandCommitted(context);
  now = T0 + 60_000;
  expect(await read()).toEqual({ source: 'shared_cache', readAtMs: T0, ownHandsSinceRead: 1 });
  expect(fixture.rpc).toHaveBeenCalledTimes(1);
  expect(fired().get('horse_own_history_shared_cache_after_own_hand')).toBe(1);
});

it('option on: a window the observer has played past is never served; the hydration reads the database', async () => {
  setOwnPublicHistoryAsOfReadForTest(true);
  await read();
  now = T0 + 30_000;
  expect((await read())!.source).toBe('shared_cache'); // nothing committed: the cache still answers (one read)
  noteHorseOwnHandCommitted(context);
  now = T0 + 60_000;
  expect(await read()).toEqual({ source: 'fresh', readAtMs: T0 + 60_000, ownHandsSinceRead: 0 });
  expect(fixture.rpc).toHaveBeenCalledTimes(2);
  // a hand of ANOTHER read key (another table size) never drops this one
  noteHorseOwnHandCommitted({ ...context, dealtCount: 6 });
  now = T0 + 90_000;
  expect((await read())!.source).toBe('shared_cache');
  expect(fixture.rpc).toHaveBeenCalledTimes(2);
});

it('the per-worker cache stamps the packet with the read instant only with the option on', async () => {
  const window = {
    version: 1,
    source: 'original_dealt_public_v1',
    context,
    capped: false,
    hands: [],
  };
  for (const on of [false, true]) {
    setOwnPublicHistoryAsOfReadForTest(on);
    const cache = new HorseOwnPublicHistoryCache(
      async (_c, _r, served) => {
        served?.({ source: 'shared_cache', readAtMs: T0 - 600_000, ownHandsSinceRead: 0 });
        return structuredClone(window);
      },
      () => T0
    );
    expect(cache.forSnapshot(context, T0)).toBeUndefined();
    for (let i = 0; i < 5; i++) await Promise.resolve();
    const packet = cache.forSnapshot(context, T0 + 1);
    expect(packet?.availableAtMs).toBe(on ? T0 - 600_000 : T0);
    cache.dispose();
  }
});

/** Every decision-input reader with a cache, and how its consumer learns when the cached value was read. */
const DECISION_INPUT_CACHES: ReadonlyArray<{
  file: string;
  reader: string;
  readInstant: RegExp;
  how: string;
}> = [
  {
    file: 'services/HorseOwnPublicHistory.ts',
    reader: 'own public history (Wave 7B shared raw-read cache)',
    readInstant: /readonly readAtMs: number;[\s\S]*reportServed\(/,
    how: 'CachedRawReadEntry.readAtMs, reported as HorseOwnHistoryServed.readAtMs on every serve (this law)',
  },
  {
    file: 'engine/horseDecision/ownPublicHistory.ts',
    reader: 'own public history (per-worker main-thread cache)',
    readInstant: /entry\.served = served;[\s\S]*servedReadAtMs/,
    how: 'the packet availableAtMs (the read instant with ownPublicHistoryIsAsOfItsRead on)',
  },
  {
    file: 'services/TournamentBrainContext.ts',
    reader: 'tournament brain context (TTL cache)',
    readInstant: /contextProvenance: \{[\s\S]*?ageMs: snapshot\.ageMs/,
    how: 'contextProvenance.ageMs (and tournamentStage.ageMs on the decision)',
  },
  {
    file: 'services/HorsePooledPublicBootstrap.ts',
    reader: 'pooled public profiles bootstrap',
    readInstant: /availableAtMs: Date\.now\(\)/,
    how: 'availableAtMs; a decision before it does not read the rows',
  },
  {
    file: 'services/OpponentHudStore.ts',
    reader: 'opponent HUD / profile store (and its record-read memo)',
    readInstant: /readAt: number;[\s\S]*profileReadInstants\([\s\S]*readInstants\[u\] = e\.readAt;/,
    how: "OpponentHudStore.profileReadInstants: each opponent profile's read instant, given beside the packet and never inside it (the packet is part of the decision key, so it must not carry a wall-clock value; record only; the store is write-through, every hand updates it; the record-read memo is keyed by profile content)",
  },
];

it('every decision-input cache is enumerated with how its consumer learns the read time', () => {
  for (const c of DECISION_INPUT_CACHES) {
    const src = readFileSync(join(serverSrc, c.file), 'utf8');
    expect(src, `${c.reader}: ${c.how}`).toMatch(c.readInstant);
  }
});

it('a TTL cache in a Horse decision service that is not enumerated fails (a new cache must say how its read time travels)', () => {
  const enumerated = new Set(DECISION_INPUT_CACHES.map((c) => c.file));
  const TTL = /\b[A-Z0-9_]*TTL_MS\s*=|\bttlMs\s*[:=]/;
  const candidates = readdirSync(join(serverSrc, 'services'))
    .filter((f) => /^(Horse|Opponent|TournamentBrain).*\.ts$/.test(f) && !f.includes('.test.'))
    .map((f) => `services/${f}`);
  // services whose TTL caches are not decision inputs (fleet seating, roster, table talk): named, with why
  const NOT_DECISION_INPUTS: Record<string, string> = {
    'services/HorseFleetManager.ts':
      'which Horses sit where (fleet), not what a seated Horse decides',
    'services/HorseFleetPolicy.ts': 'fleet seating policy, not a decision input',
    'services/HorseGameWaitlistYield.ts': 'waitlist yield, not a decision input',
    'services/HorsePloRoster.ts': 'PLO roster membership, not a decision input',
    'services/HorseTableTalkGate.ts': 'table talk, not a decision input',
  };
  const unlisted = candidates.filter(
    (f) =>
      TTL.test(readFileSync(join(serverSrc, f), 'utf8')) &&
      !enumerated.has(f) &&
      !(f in NOT_DECISION_INPUTS)
  );
  expect(unlisted).toEqual([]);
});

it('decision cost: serving with ownPublicHistoryIsAsOfItsRead on costs no more than off (the commit bookkeeping is O(1))', async () => {
  await read();
  // a cache hit runs synchronously to its return, so each call's whole serve path is timed here
  const serve = (on: boolean) => () => {
    setOwnPublicHistoryAsOfReadForTest(on);
    for (let i = 0; i < 300; i++) {
      noteHorseOwnHandCommitted({ ...context, dealtCount: 6 });
      void readHorseOwnPublicHistory(context);
    }
  };
  const cost = measureRelativeCost(serve(true), serve(false), { warmupRounds: 3, rounds: 9 });
  expect(cost.ratio).toBeLessThanOrEqual(1.5);
});
