/**
 * LAW: EVERY KIND OF NO LIMIT HOLD'EM PREFLOP DECISION FACING AN ALL-IN READS THE PRICE, OR SAYS WHY IT DOES NOT
 * (cashjam24, 2026-12-22; docs/horse-root-causes.d/the-cash-preflop-all-in-call-never-read-the-price.md).
 *
 * WHY. Tournaments priced this call from 2026-11-19; cash never did, and nothing listed which formats and roles of an
 * all-in had a price. The gap cost about 200 bb in one week and was found by reading hands, not by a check.
 *
 * WHAT IT GUARDS:
 *  A  the list is complete: format x role of the all-in x who is still in (x the jammer's record in cash). A kind of node
 *     with no entry fails; so does an entry for a node that does not exist.
 *  B  an entry that says PRICED is proven: with its option on, moving only the price turns the answer from a call into a
 *     fold (cash), or the priced verdict carries the call and what it wins (tournament).
 *  C  an entry that says NOT PRICED gives its reason, and is proven too: the option hands back the answer it was given.
 *     When a build prices such a node this test fails until the entry moves.
 *  D  the stack caps on preflop calls in HorsePreflop.ts are a frozen list: a cap refuses a call without reading what it
 *     wins, so a new one says here why the price is not enough.
 * Omaha, Short Deck and fixed limit have their own laws and are not in this list.
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { drainFires, enableBrainTelemetry } from './BrainTelemetry.js';
import { seedFastRandom } from './HorseEval.js';
import { HorseLogic, holdemAllInCallVerdictOfLastDecision } from './HorseLogic.js';
import { HorseMind } from './HorseMind.js';
import { HORSE_HYBRID_PROFILES } from './HorseHybridProfile.js';
import {
  cashJamSpot,
  setPublicVpip,
  type CashJamSpot,
} from './HorseHoldemCashPreflopAllInCall.test-support.js';
import {
  buildRaiseDefenceSpot,
  type Act,
  type RaiseDefenceSpotSpec,
} from './HorseHoldemTournamentRaiseDefence.spots.js';

const CASH = 'holdemCashPreflopAllInCallIsPriced';
const TOURNAMENT = 'holdemTournamentAllInCallIsPriced';
const ROLES = ['open', 'rejam', 'over3', 'fiveBet'] as const;
const WHO = ['alone', 'behind', 'another_in'] as const;
const CASH_TABLES = ['ring_loose', 'ring_other', 'heads_up', 'lightning'] as const;
const DEPTHS = ['to_25bb', 'deeper'] as const;
type Entry = { pricedBy: string } | { notPriced: string };

const NOT_LOOSE =
  "a tight, thin or unknown player: his range is far stronger (AQo 0.33 against Horses' own all-ins), and a loose price there loses";
const HEADS_UP =
  "a heads-up table: Horses' own heads-up VPIP is above the loose line and 13 people's all-ins are too few";
const LIGHTNING =
  'Lightning holds the Horses to a minimum VPIP, so a public VPIP there does not mark a loose player';
const BEHIND =
  'a player still to act can re-price the call; his calling range is not measured in cash';
const ANOTHER =
  "another player already in: a caller's range over an all-in is not measured in cash";
const FIVE_BET = '6 loose people in nine weeks: too few to measure a 5-bet or later';
const DEEP =
  'the push/fold ranges end at 25 big blinds; deeper all-ins stay on the bars unless the Horse is committed';

/** The list. One line per kind of node, by rule, never by default: `entryOf` answers undefined where nothing is said. */
function entryOf(key: string): Entry | undefined {
  const [format, a, role, who] = key.split('|');
  if (format === 'cash') {
    if (a === 'heads_up') return who === 'alone' ? { notPriced: HEADS_UP } : undefined;
    if (a === 'lightning') return { notPriced: LIGHTNING };
    if (who === 'behind') return { notPriced: BEHIND };
    if (who === 'another_in') return { notPriced: ANOTHER };
    if (role === 'fiveBet') return { notPriced: FIVE_BET };
    if (a === 'ring_other') return { notPriced: NOT_LOOSE };
    if (a === 'ring_loose' && ['open', 'rejam', 'over3'].includes(role)) return { pricedBy: CASH };
  }
  if (format === 'tournament') {
    if (a === 'to_25bb') return { pricedBy: TOURNAMENT };
    if (a === 'deeper') return { notPriced: DEEP };
  }
  return undefined;
}
const KEYS = [
  ...CASH_TABLES.flatMap((t) =>
    ROLES.flatMap((r) =>
      // a heads-up table has nobody else in the hand
      (t === 'heads_up' ? (['alone'] as const) : WHO).map((w) => `cash|${t}|${r}|${w}`)
    )
  ),
  ...DEPTHS.flatMap((d) => ROLES.flatMap((r) => WHO.map((w) => `tournament|${d}|${r}|${w}`))),
];

beforeAll(() => enableBrainTelemetry());
afterEach(() => {
  HorseMind.reset();
  drainFires();
});

function cashAnswer(key: string, on: boolean, deadBB: number, hero = 'AhTh') {
  const [, table, role, who] = key.split('|');
  const spot: CashJamSpot = {
    role: role as CashJamSpot['role'],
    hero,
    jamBB: 60,
    heroBB: 140,
    deadBB,
    dealt: table === 'heads_up' ? 2 : 8,
    ...(who === 'behind' ? { third: 'behind' as const } : {}),
    ...(who === 'another_in' ? { third: 'called' as const } : {}),
  };
  const { gs, player } = cashJamSpot(spot);
  if (table === 'lightning')
    Object.assign(gs, {
      publicMemoryDomain: { version: 1, speed: 'lightning', ante: 'big_blind' },
    });
  HorseMind.reset();
  if (table !== 'ring_other')
    setPublicVpip([{ size: table === 'heads_up' ? 'hu' : 'full', hands: 200, vpip: 0.6 }]);
  drainFires();
  seedFastRandom(7);
  const hy = HORSE_HYBRID_PROFILES.cash;
  const d = HorseLogic.decide(player, gs, hy.style, { ...hy.mods }, {
    mind: true,
    telemetry: true,
    ...(on ? { [CASH]: true } : {}),
  } as never);
  return {
    action: d.action,
    amount: d.amount,
    priced: drainFires().some((f) => f.feature === 'holdem_cash_preflop_all_in_priced_seen'),
  };
}

const NINE = [1, 2, 3, 4, 5, 6, 7, 8, 9];
/** Seat 9 is the Horse (the big blind); seat 5 is all in; seat 8 is the third player. */
function tournamentVerdict(key: string) {
  const [, depth, role, who] = key.split('|');
  const bb = 100;
  const stack = depth === 'to_25bb' ? 18 : 60;
  const third = who !== 'alone';
  const hero = 9;
  const first: Act[] = NINE.filter((s) => s !== hero && s !== 5 && !(third && s === 8)).map(
    (s) => [s, 'fold', 0] as Act
  );
  const raise = (seat: number, to: number): Act => [seat, 'raise', to * bb];
  const lines: Record<string, Act[]> = {
    open: [],
    rejam: [raise(hero, 2.2)],
    over3: [raise(5, 2), raise(hero, 5)],
    fiveBet: [raise(hero, 2), raise(5, 4.5), raise(hero, 8)],
  };
  const spec: RaiseDefenceSpotSpec = {
    bb,
    seats: NINE,
    dealer: 7,
    hero,
    heroCards: 'AhTh',
    stacks: Object.fromEntries(NINE.map((s) => [s, stack * bb])),
    preflop: [
      ...first,
      ...lines[role],
      [5, 'all_in', 0],
      ...(who === 'another_in' ? [[8, 'all_in', 0] as Act] : []),
    ],
    ante: 'none',
    playersLeft: 60,
    spotsPaid: 6,
  };
  const { gs, player } = buildRaiseDefenceSpot(spec);
  HorseMind.reset();
  seedFastRandom(7);
  const hy = HORSE_HYBRID_PROFILES.tournament;
  HorseLogic.decide(player, gs, hy.style, { ...hy.mods }, {
    mind: true,
    [TOURNAMENT]: true,
  } as never);
  return holdemAllInCallVerdictOfLastDecision();
}

describe('LAW: a preflop decision facing an all-in reads the price or says why not', () => {
  it('A: every kind of node has an entry, and only those', () => {
    expect(KEYS.length).toBe(3 * 4 * 3 + 4 + 2 * 4 * 3);
    expect(KEYS.filter((k) => entryOf(k) === undefined)).toEqual([]);
    for (const k of KEYS) {
      const e = entryOf(k)!;
      if ('notPriced' in e) expect(e.notPriced.length, k).toBeGreaterThan(40);
    }
    expect(entryOf('cash|heads_up|open|behind')).toBeUndefined();
    expect(entryOf('spin|to_25bb|open|alone')).toBeUndefined();
  });

  it.each(KEYS.filter((k) => k.startsWith('cash')))('B/C: %s', (key) => {
    const e = entryOf(key)!;
    const cheap = cashAnswer(key, true, 90);
    const dear = cashAnswer(key, true, 0, 'Jh8h');
    const dearRich = cashAnswer(key, true, 90, 'Jh8h');
    if ('pricedBy' in e) {
      expect(cheap.priced && dear.priced).toBe(true);
      expect(cheap.action).not.toBe('fold');
      // the same hand, the same player, only the price moved
      expect(dear.action).toBe('fold');
      expect(dearRich.action).not.toBe('fold');
    } else
      for (const dead of [0, 90]) {
        const on = cashAnswer(key, true, dead);
        const off = cashAnswer(key, false, dead);
        expect(on.priced).toBe(false);
        expect([on.action, on.amount]).toEqual([off.action, off.amount]);
      }
  });

  it.each(KEYS.filter((k) => k.startsWith('tournament')))('B/C: %s', (key) => {
    const e = entryOf(key)!;
    const v = tournamentVerdict(key);
    if ('pricedBy' in e) {
      expect(v?.price.call).toBeGreaterThan(0);
      expect(v?.price.winnable).toBeGreaterThan(v!.price.call);
    } else expect(v).toBeNull();
  });

  it('D: the stack caps on preflop calls are the ones known on 2026-12-22 (the count may only fall)', () => {
    const src = readFileSync(
      join(dirname(fileURLToPath(import.meta.url)), 'HorsePreflop.ts'),
      'utf8'
    );
    const caps = src
      .split('\n')
      .filter((l) => !/^\s*(\*|\/\/)/.test(l))
      .flatMap((l) => l.match(/toCall <= stack \* 0\.\d+/g) ?? []);
    expect(
      caps.length,
      'a new stack cap on a preflop call: a cap refuses a call without reading the price. Price the node instead, or say here why not'
    ).toBeLessThanOrEqual(CAPS_ON_2026_12_22);
  });
});
/** Occurrences of `toCall <= stack * 0.x` in HorsePreflop.ts on 2026-12-22. SHRINK ONLY. */
const CAPS_ON_2026_12_22 = 9;
