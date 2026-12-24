/**
 * LAW: A LOOSE PLAYER'S PREFLOP ALL-IN IN A CASH GAME IS CALLED OR FOLDED ON THE PRICE, AND NOBODY ELSE'S IS TOUCHED
 * (holdemCashPreflopAllInCallIsPriced, default OFF; cashjam24, 2026-12-22;
 * docs/horse-root-causes.d/the-cash-preflop-all-in-call-never-read-the-price.md).
 *
 * WHY. Cash Horses folded AJs, ATs, 99 and AQo to a loose player's all-in at prices of 0.22 to 0.43: the call was a fixed
 * strength bar behind a stack cap, and nothing read the price or the player.
 *
 * WHAT IT GUARDS:
 *  A  the arithmetic: looseness, price and verdict equal an independent calculation;
 *  B  the audited shapes answer a call with the option on and a fold with it off, past the bar and past the stack cap;
 *  C  one answer whatever was handed in, on every seed, with no random draw;
 *  D  a tight, thin or unknown record, Lightning, a 5-bet, a heads-up table, a third player, a tournament, an All-In-Or-Fold table, a
 *     straddle and another game pass through; the same node with any name or label gives the same answer;
 *  E  the record is the stored public profile the decision carries, the learner's own arithmetic, never the Horse's entry;
 *  F  the shown-only bias comes off the table; every read role has 5 people, nobody over a third, and the table's rule is the engine's rule;
 *  G  the cost: at most 1.5 times the option-off decision.
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { drainFires, enableBrainTelemetry } from './BrainTelemetry.js';
import { saveFastRandom, seedFastRandom } from './HorseEval.js';
import { HorseLogic, type HorseGameStateV2 } from './HorseLogic.js';
import { HorseMind, SCOPED_SHRINK_PRIOR, SCOPED_SHRINK_STRENGTH } from './HorseMind.js';
import { EXPLOIT_LONG_DECAY } from './HorseOpponentExploit.js';
import { HORSE_HYBRID_PROFILES } from './HorseHybridProfile.js';
import {
  CASH_PREFLOP_ALL_IN_MARGIN,
  CASH_PREFLOP_ALL_IN_MIN_PEOPLE,
  CASH_PREFLOP_SHOWN_ONLY_BIAS,
  cashJamEquity,
  cashJammerLooseness,
  cashPreflopAllInVerdict,
  holdemCashPreflopAllInReference,
} from './HorseHoldemCashPreflopAllInCall.js';
import {
  BB,
  JAMMER,
  cashJamSpot,
  idOf,
  setPublicVpip,
  type CashJamSpot,
} from './HorseHoldemCashPreflopAllInCall.test-support.js';
import { classVsClassEquity } from './HorseHoldemTournamentRaiseDefence.js';
import { HOLDEM_CLASSES } from './HorseHoldemTournamentAllInCall.js';
import tables from './HorseHoldemCashPreflopJamRanges.json' with { type: 'json' };
import { OPTION_SWITCH_RELEASE_DEFAULT_OFF } from './HorseOptionSwitch.js';
import { measureRelativeCost } from '../testing/relativeCost.js';
import { classifyFinalStep, possibleOffAnswers } from './testing/finalStepOptionProbe.js';

// the repository fit of the table: the law holds its record arithmetic to the engine's
const { DECAY, LOOSE_VPIP, LooseRecord, MIN_EVIDENCE, PRIOR_HANDS, STARTING_VPIP, looseOf } =
  (await import(
    new URL('../../../scripts/ops/holdem-cash-preflop-jam-fit.mjs', import.meta.url).href
  )) as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const OPT = 'holdemCashPreflopAllInCallIsPriced';
const LOOSE = [{ size: 'full' as const, hands: 60, vpip: 0.6 }];
const SHORT_LOOSE = [{ size: 'short' as const, hands: 60, vpip: 0.6 }];
const TIGHT = [{ size: 'full' as const, hands: 400, vpip: 0.25 }];
const SEEDS = [1, 7, 42, 101, 2026];
const hy = HORSE_HYBRID_PROFILES.cash;
type Rows = Parameters<typeof setPublicVpip>[0] | null;

function run(
  spot: CashJamSpot,
  rows: Rows,
  on: boolean,
  seed = 1,
  patch: (gs: HorseGameStateV2) => void = () => {}
) {
  const { gs, player } = cashJamSpot(spot);
  patch(gs);
  HorseMind.reset();
  if (rows) setPublicVpip(rows);
  drainFires();
  seedFastRandom(seed);
  const d = HorseLogic.decide(player, gs, hy.style, { ...hy.mods }, {
    mind: true,
    telemetry: true,
    ...(on ? { [OPT]: true } : {}),
  } as never);
  const fires = new Set(drainFires().map((f) => f.feature));
  return { d, fires, kind: d.action === 'fold' ? 'fold' : 'call' };
}
/** A decision without its stopwatch readings (the receipts carry how long each step took). */
const untimed = (d: unknown) =>
  JSON.parse(JSON.stringify(d, (k, v) => (k === 'elapsedMs' || k === 'latencyMs' ? undefined : v)));
/** The audited shapes of Dec 15 - Dec 21: hands with chips already in, folded at a good price. */
const AUDITED: CashJamSpot[] = [
  { role: 'over3', hero: 'AhTh', jamBB: 40, heroBB: 100, deadBB: 14 },
  { role: 'over3', hero: 'AsJs', jamBB: 60, heroBB: 130, deadBB: 25 },
  { role: 'over3', hero: 'AhQd', jamBB: 50, heroBB: 100, deadBB: 3 },
  { role: 'rejam', hero: '7c7d', jamBB: 70, heroBB: 200, deadBB: 30 },
];

beforeAll(() => enableBrainTelemetry());
afterEach(() => {
  HorseMind.reset();
  drainFires();
});

describe('LAW A: looseness, price and verdict', () => {
  it('equal an independent calculation, rake and jackpot share in the price', () => {
    for (const raked of [false, true])
      for (const role of ['open', 'rejam', 'over3'] as const)
        for (const hero of ['AhQd', 'KcTc', '7d7s', '8h3c']) {
          const { gs, player } = cashJamSpot({ role, hero, jamBB: 45, deadBB: 6, raked });
          const v = cashPreflopAllInVerdict(player, gs, 8, () => ({ hands: 40, vpip: 24 }));
          const jam = 45 * BB;
          const call = jam - player.bet;
          const pot = jam + player.bet + 6 * BB + call;
          const fee = raked ? 5 + 0.5 : 0; // the 5 cap, the quarter big blind jackpot drop
          const price = call / (pot - fee);
          expect(v?.kind).toBe('priced');
          if (v?.kind !== 'priced') return;
          expect(v.price).toBeCloseTo(price, 9);
          expect(v.looseness).toBeCloseTo((24 + 16 * 0.2238) / 56, 9);
          const cls = v.equity;
          expect(v.answer).toBe(cls >= price + CASH_PREFLOP_ALL_IN_MARGIN ? 'call' : 'fold');
        }
    expect(CASH_PREFLOP_ALL_IN_MARGIN).toBe(0.03);
  });

  it('a side pot the Horse cannot win is not in the price', () => {
    const { gs, player } = cashJamSpot({ role: 'rejam', hero: 'AhQd', jamBB: 90, heroBB: 40 });
    const v = cashPreflopAllInVerdict(player, gs, 8, () => ({ hands: 40, vpip: 24 }));
    // 40 bb of his 90 are contestable
    expect(v?.kind === 'priced' && v.price).toBeCloseTo((37 * BB) / (80 * BB), 9);
  });
});

describe('LAW B: the audited folds are calls, past the bar and past the stack cap', () => {
  it.each(AUDITED)('$role $hero', (spot) => {
    for (const seed of SEEDS) {
      expect(run(spot, LOOSE, false, seed).kind).toBe('fold');
      const on = run(spot, LOOSE, true, seed);
      expect(on.kind).toBe('call');
      expect(on.fires.has('holdem_cash_preflop_all_in_call')).toBe(true);
    }
  });
  it('a hand the price does not carry still folds, and a loose call becomes a fold', () => {
    for (const hero of ['7h2c', '9d4s']) {
      const r = run({ role: 'rejam', hero, jamBB: 60 }, LOOSE, true);
      expect(r.kind).toBe('fold');
    }
    const { gs, player } = cashJamSpot({ role: 'rejam', hero: '7h2c', jamBB: 60 });
    const v = cashPreflopAllInVerdict(player, gs, 8, () => ({ hands: 40, vpip: 24 }));
    expect(v?.kind === 'priced' && v.answer).toBe('fold');
  });
});

describe('LAW C: one answer, no draw', () => {
  it('whatever was handed in, through the whole decision (the final-step law holds the wider grid)', () => {
    for (const heroBB of [30, 120]) {
      const { gs, player } = cashJamSpot({ role: 'rejam', hero: 'AhQd', heroBB, jamBB: 50 });
      const handed = possibleOffAnswers(gs, player);
      const answers = handed.map(
        (d) =>
          holdemCashPreflopAllInReference(d, player, gs, { [OPT]: true } as never, {
            inScope: true,
            dealt: 8,
            recordOf: () => ({ hands: 40, vpip: 24 }),
            priced: (action, thinkTime) => ({ action, thinkTime }),
          }).decision
      );
      expect(classifyFinalStep(handed, answers)).toBe('one_answer');
    }
  });
  it('the same on every seed; the price draws nothing', () => {
    for (const spot of AUDITED)
      expect(new Set(SEEDS.map((s) => run(spot, LOOSE, true, s).d.action)).size).toBe(1);
    seedFastRandom(9);
    const before = saveFastRandom();
    const { gs, player } = cashJamSpot(AUDITED[0]);
    cashPreflopAllInVerdict(player, gs, 8, () => ({ hands: 40, vpip: 24 }));
    expect(saveFastRandom()).toEqual(before);
  });
});

describe('LAW D: everybody else passes through', () => {
  const same = (spot: CashJamSpot, rows: Rows, patch?: (gs: HorseGameStateV2) => void) => {
    for (const seed of SEEDS) {
      const off = run(spot, rows, false, seed, patch);
      const on = run(spot, rows, true, seed, patch);
      expect(untimed(on.d)).toEqual(untimed(off.d));
      for (const k of ['priced_seen', 'call', 'fold'])
        expect(on.fires.has(`holdem_cash_preflop_all_in_${k}`)).toBe(false);
    }
  };
  it.each(AUDITED)('a tight, a thin and an unknown record: $role $hero', (spot) => {
    same(spot, TIGHT);
    same(spot, [{ size: 'full', hands: 19, vpip: 0.9 }]);
    same(spot, null);
  });
  it('a 5-bet, a third player, a heads-up table', () => {
    same({ role: 'fiveBet', hero: 'AhQd', jamBB: 80 }, LOOSE);
    same({ role: 'rejam', hero: 'AhQd', third: 'called' }, LOOSE);
    same({ role: 'rejam', hero: 'AhQd', third: 'behind' }, LOOSE);
    same({ role: 'rejam', hero: 'AhQd', dealt: 2 }, [{ size: 'hu', hands: 200, vpip: 0.9 }]);
  });
  it('Lightning: its minimum VPIP makes a Horse read loose', () => {
    for (const spot of AUDITED)
      same(spot, LOOSE, (gs) =>
        Object.assign(gs, {
          publicMemoryDomain: { version: 1, speed: 'lightning', ante: 'big_blind' },
        })
      );
  });
  it('a tournament, an All-In-Or-Fold table, a straddle, another game', () => {
    const spot = AUDITED[0];
    same(spot, LOOSE, (gs) => Object.assign(gs, { gameMode: 'tournament' }));
    same(spot, LOOSE, (gs) => Object.assign(gs, { allInOrFold: true }));
    same(spot, LOOSE, (gs) => Object.assign(gs, { straddleActive: true }));
    same(spot, LOOSE, (gs) => Object.assign(gs, { gameVariant: 'short_deck' }));
  });
  it('nobody is read by name or label', () => {
    for (const spot of AUDITED) {
      const base = run(spot, LOOSE, true).d;
      // every label one way, then the other: the answer is the same
      for (const label of [true, false]) {
        const relabelled = run(spot, LOOSE, true, 1, (gs) => {
          for (const p of gs.players) Object.assign(p, { is_horse: label, username: 'x' });
          gs.humanUserIds = label ? [] : gs.players.map((p) => p.user_id);
        }).d;
        expect(relabelled.action).toBe(base.action);
      }
    }
  });
});

describe('LAW E: the record is the stored public profile', () => {
  it('both ring sizes count, at the learner arithmetic, and 20 straight hands open it', () => {
    const rec = new LooseRecord();
    const hand = (size: 'full' | 'short', vpip: 0 | 1) => ({
      size,
      domain: 'table',
      dealt: 8,
      acted: [{ user: 'u', horse: false, vpip }],
      jams: [],
    });
    for (let i = 0; i < 12; i++) rec.learn(hand('full', i % 2 ? 1 : 0) as never);
    expect(looseOf(rec.of('u', 'table', 'full'), 'full')).toBeNull();
    for (let i = 0; i < 12; i++) rec.learn(hand('short', 1) as never);
    const r = rec.of('u', 'table', 'full')!;
    expect(looseOf(r, 'full')).toBeCloseTo(cashJammerLooseness(r, 'full')!, 5);
    const at = (n: number) => (1 - Math.pow(DECAY, n)) / (1 - DECAY);
    expect(cashJammerLooseness({ hands: at(19), vpip: at(19) }, 'full')).toBeNull();
    expect(cashJammerLooseness({ hands: at(20), vpip: at(20) }, 'full')).not.toBeNull();
    // through the decision: his short-handed row alone opens a full-ring read
    expect(run(AUDITED[0], SHORT_LOOSE, true).kind).toBe('call');
  });
  it('the constants are the engine constants', () => {
    expect(DECAY).toBe(EXPLOIT_LONG_DECAY);
    expect(PRIOR_HANDS).toBe(SCOPED_SHRINK_STRENGTH);
    expect(STARTING_VPIP.full).toBe(SCOPED_SHRINK_PRIOR['holdem:full'].vpip);
    expect(STARTING_VPIP.short).toBe(SCOPED_SHRINK_PRIOR['holdem:short'].vpip);
    expect(tables.rule).toMatchObject({
      looseVpip: LOOSE_VPIP,
      priorHands: PRIOR_HANDS,
      startingVpip: STARTING_VPIP,
    });
    expect(tables.rule.minEvidence).toBeCloseTo(MIN_EVIDENCE, 5);
  });
  it('no stored row: no read, whatever the Horse saw himself', () => {
    HorseMind.reset();
    HorseMind.setDecisionScope('holdem:full', 'nlh', 'cash');
    expect(HorseMind.publicEntryRecordOf(idOf(JAMMER))).toBeNull();
    HorseMind.setDecisionScope(null);
  });
});

describe('LAW F: the table', () => {
  it('every read role has its people, nobody owns it, and the equities follow from the shares', () => {
    expect(Object.keys(tables.cells).sort()).toEqual(['open', 'over3', 'rejam']);
    for (const c of Object.values(tables.cells)) {
      expect(c.players).toBeGreaterThanOrEqual(CASH_PREFLOP_ALL_IN_MIN_PEOPLE);
      expect(c.topShare).toBeLessThanOrEqual(1 / 3);
      expect(c.shares.reduce((a, b) => a + b, 0)).toBeCloseTo(1, 3);
      for (const h of [0, 17, 60, 168])
        expect(c.eq[h]).toBeCloseTo(
          c.shares.reduce((a, w, i) => a + w * classVsClassEquity(h, i), 0),
          3
        );
    }
    // shown hands are called hands: the measured bias comes off the table before the price is met
    expect(CASH_PREFLOP_SHOWN_ONLY_BIAS).toBe(0.057);
    expect(cashJamEquity('rejam', 'AQo')).toBeCloseTo(
      tables.cells.rejam.eq[HOLDEM_CLASSES.indexOf('AQo')] - 0.057,
      12
    );
  });
});

describe('LAW G: registered, and cheap', () => {
  it('ships off', () => expect(OPTION_SWITCH_RELEASE_DEFAULT_OFF).toContain(OPT));
  it('costs at most 1.5 times the option-off decision', () => {
    const all = (on: boolean) => () => {
      for (const s of AUDITED) for (let i = 0; i < 6; i++) run(s, LOOSE, on, i + 1);
    };
    const cost = measureRelativeCost(all(true), all(false), { warmupRounds: 3, rounds: 15 });
    expect(cost.ratio).toBeLessThanOrEqual(1.5);
  }, 120_000);
});
