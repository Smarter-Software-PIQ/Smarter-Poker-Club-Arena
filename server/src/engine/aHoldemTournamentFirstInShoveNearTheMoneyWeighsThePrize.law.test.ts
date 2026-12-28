/**
 * LAW (PLO lead-28 worker nashfin28, 2026-12-27; bars: lane nashfin28/shove/BARS-NASHSHOVE.md, hashed before this code):
 * holdemTournamentFirstInShoveNearTheMoneyWeighsThePrize.
 *
 * The Nov 15 payout-aware push/fold option (nashPushFoldIcm) was replayed on 13,674 real hands: in the money its
 * first-in shoves met their lines, before the money they were too tight (33% of today's shoves kept in plain events,
 * bar 60%). The cause is the size of the factor before the money (median 1.91 against 1.34 in the money), not the
 * table. This option is the shove half alone, repaired: the Horse's own bubble factor in the money, a third of its
 * premium before the money.
 *
 *  1. Off is off: unset equals explicit false, seed for seed; no receipt; no factor.
 *  2. On, the first-in shove is tighter in the money and on the bubble, and the ONLY change on any seed is a shove
 *     that became a fold.
 *  3. In the money it is the old option's shove, exactly, seed for seed.
 *  4. Before the money it reads a third of the premium: every change is also the old option's, and it changes fewer.
 *  5. The call of an all in never reads it.
 *  6. It stands aside: no pay jump live, satellite, progressive and mystery knockout, bounty-only event, two left,
 *     no stacks, no payouts, untrusted record, All-In-Or-Fold, sit-and-go, Spin, cash.
 *  7. One owner: with another option that prices this shove on as well, the decision is that option's alone.
 *  8. A fold receipt is never a false claim: it fires only on a shove that became a fold (a hand the chip table
 *     shoves outright); a changed hand the chip table itself mixes is counted by the mixed receipt (no second draw).
 *  9. Cost; default OFF; its cost law.
 *
 * INPUTS: the spots are AShortStackJamPricesThePayJump.test-support's (a recorded final-table state with the stage
 * fields set per case), decided through HorseLogic.decide. The stage fields are not produced by
 * TournamentBrainContext.deriveContext here.
 */
import { describe, expect, it } from 'vitest';
import { drainFires, enableBrainTelemetry } from './BrainTelemetry.js';
import {
  FIRST_IN_SHOVE_PREMIUM_SHARE_BEFORE_THE_MONEY,
  firstInShoveNearTheMoneyFactor,
  firstInShoveNearTheMoneyOfLastDecision,
} from './HorseLogic.js';
import {
  HAND_STACKS,
  NO_BOUNTY,
  buildSpot,
  callSpot,
  decideSeeds,
  share,
  type SpotSpec,
} from './AShortStackJamPricesThePayJump.test-support.js';
import { OPTION_SWITCH_RELEASE_DEFAULT_OFF } from './HorseOptionSwitch.js';
import { OPTION_COST_LAWS } from './HorseOptionCostProof.js';
import { HAND_OPTION_RULE_RECEIPTS } from './HorseHandOptionReceipts.js';
import { measureRelativeCost } from '../testing/relativeCost.js';

const S = 'holdemTournamentFirstInShoveNearTheMoneyWeighsThePrize';
const ON = { [S]: true } as const;
const OLD = { nashPushFoldIcm: true } as const;
const SEEDS = 12;
/** The cutoff (seat 6) folded to with 10 bb: the node where the factor decides (at 2 bb every hand shoves). */
const TEN_BB: Record<number, number> = { ...HAND_STACKS, 6: 60_000 };
const SHOVES = [
  'A7o',
  'A2o',
  'K9o',
  'K5s',
  'K7o',
  'QTo',
  'Q9s',
  'Q8s',
  'J9s',
  'J8s',
  'T8s',
  '98s',
  '87s',
  '55',
  '33',
  '22',
  'KTo',
  'A4s',
];
const TABLE = Object.values(TEN_BB);
/** 86 entered, 13 paid (the support's event). 14 left: the tested band (the larger of 14 and 15), before the money. */
const bubble = {
  playersLeft: 14,
  inMoney: false,
  finalTable: false,
  nearBubble: true,
  handForHandExpected: true,
  stacks: [...TABLE, 150_000, 120_000, 90_000, 60_000, 25_000].sort((a, b) => b - a),
};
const shoveSpot = (hand: string, extra: Partial<SpotSpec> = {}): SpotSpec => ({
  stacks: TEN_BB,
  hand,
  ...extra,
});
const shoves = (extra: Partial<SpotSpec>, opts: Record<string, unknown> = {}) =>
  SHOVES.reduce(
    (sum, hand) => sum + share(decideSeeds(shoveSpot(hand, extra), SEEDS, opts), 'all_in'),
    0
  );
/** Seed for seed: every difference between the two arms is a shove that became a fold. Returns the seeds that turned. */
function onlyShoveToFold(
  spec: SpotSpec,
  on: Record<string, unknown>,
  off: Record<string, unknown> = {}
): number[] {
  const a = decideSeeds(spec, SEEDS, off);
  const b = decideSeeds(spec, SEEDS, on);
  const turned: number[] = [];
  for (let i = 0; i < a.length; i++) {
    if (a[i] === b[i]) continue;
    expect(a[i].startsWith('all_in:'), `${spec.hand} seed ${i + 1}: ${a[i]} -> ${b[i]}`).toBe(true);
    expect(b[i].startsWith('fold:'), `${spec.hand} seed ${i + 1}: ${a[i]} -> ${b[i]}`).toBe(true);
    turned.push(i);
  }
  return turned;
}

describe('1. default OFF: unset is the decision of today', () => {
  it('unset equals explicit false, seed for seed, at the first-in shove and at the call', () => {
    for (const hand of ['K9o', 'Q9s', '55', 'A2o'])
      for (const extra of [{}, { tournament: bubble }, { tournament: NO_BOUNTY }])
        expect(decideSeeds(shoveSpot(hand, extra), SEEDS), hand).toEqual(
          decideSeeds(shoveSpot(hand, extra), SEEDS, { [S]: false })
        );
    for (const hand of ['A8o', 'KTo'])
      expect(decideSeeds(callSpot(hand), SEEDS), hand).toEqual(
        decideSeeds(callSpot(hand), SEEDS, { [S]: false })
      );
  });

  it('unset, no receipt of the option fires and no factor is read', () => {
    enableBrainTelemetry();
    drainFires();
    for (const hand of SHOVES)
      decideSeeds(shoveSpot(hand, { tournament: bubble }), 3, { telemetry: true });
    const fired = drainFires().map((row) => row.feature);
    expect(fired.filter((f) => f.includes('first_in_shove_near_the_money'))).toEqual([]);
    const { gs, hero } = buildSpot(shoveSpot('K9o'));
    expect(firstInShoveNearTheMoneyFactor(gs, {} as never, hero.stack, hero.user_id)).toBeNull();
    expect(
      firstInShoveNearTheMoneyFactor(gs, { [S]: false } as never, hero.stack, hero.user_id)
    ).toBeNull();
  });
});

describe('2. on: a first-in shove weighs the prize, and only ever becomes a fold', () => {
  it('in the money and on the bubble the cutoff shoves less than on chips', () => {
    expect(shoves({}, ON)).toBeLessThan(shoves({}));
    expect(shoves({ tournament: bubble }, ON)).toBeLessThan(shoves({ tournament: bubble }));
  });

  it('seed for seed, the only change is a shove that became a fold', () => {
    let turned = 0;
    for (const hand of SHOVES)
      for (const extra of [{}, { tournament: bubble }, { tournament: NO_BOUNTY }])
        turned += onlyShoveToFold(shoveSpot(hand, extra), ON).length;
    expect(turned).toBeGreaterThan(10);
  });
});

describe('3. in the money it is the old option at the first-in shove, exactly', () => {
  it('with the paid-bust valuation on (as in production) it answers as nashPushFoldIcm does, seed for seed', () => {
    let changed = 0;
    for (const hand of SHOVES)
      for (const extra of [{}, { tournament: NO_BOUNTY }]) {
        const old = decideSeeds(shoveSpot(hand, extra), SEEDS, OLD);
        expect(
          decideSeeds(shoveSpot(hand, extra), SEEDS, { ...ON, icmBustPaysPlace: true }),
          hand
        ).toEqual(old);
        const off = decideSeeds(shoveSpot(hand, extra), SEEDS);
        changed += old.filter((x, i) => x !== off[i]).length;
      }
    expect(changed).toBeGreaterThan(0);
    // the same at the 2 bb stack of hand 59441335
    for (const hand of ['85o', '72o', '32o', 'A5o'])
      expect(decideSeeds({ hand }, SEEDS, { ...ON, icmBustPaysPlace: true }), hand).toEqual(
        decideSeeds({ hand }, SEEDS, OLD)
      );
  });

  it('the factor read in the money is the own factor, unchanged', () => {
    const { gs, hero } = buildSpot(shoveSpot('K9o', { tournament: NO_BOUNTY }));
    const f = firstInShoveNearTheMoneyFactor(gs, ON as never, hero.stack, hero.user_id);
    const note = firstInShoveNearTheMoneyOfLastDecision();
    expect(f).toBeGreaterThan(1);
    expect(note).toEqual({ factor: f, ownFactor: f, beforeTheMoney: false });
  });
});

describe('4. before the money it reads a third of the premium', () => {
  it('the factor is 1 + (own factor - 1) / 3', () => {
    expect(FIRST_IN_SHOVE_PREMIUM_SHARE_BEFORE_THE_MONEY).toBe(1 / 3);
    const { gs, hero } = buildSpot(shoveSpot('K9o', { tournament: bubble }));
    const f = firstInShoveNearTheMoneyFactor(gs, ON as never, hero.stack, hero.user_id);
    const note = firstInShoveNearTheMoneyOfLastDecision();
    expect(note?.beforeTheMoney).toBe(true);
    expect(note!.ownFactor).toBeGreaterThan(1.2);
    expect(f).toBeCloseTo(1 + (note!.ownFactor - 1) / 3, 12);
    expect(f).toBeLessThan(note!.ownFactor);
  });

  it('every change is also a change of the old option, and it changes fewer', () => {
    let mine = 0;
    let olds = 0;
    for (const hand of SHOVES) {
      const spec = shoveSpot(hand, { tournament: bubble });
      const off = decideSeeds(spec, SEEDS);
      const old = decideSeeds(spec, SEEDS, OLD);
      const on = decideSeeds(spec, SEEDS, { ...ON, icmBustPaysPlace: true });
      for (let i = 0; i < off.length; i++) {
        if (on[i] !== off[i]) {
          expect(old[i], `${hand} seed ${i + 1}: changed here, not by the old option`).toBe(on[i]);
          mine++;
        }
        if (old[i] !== off[i]) olds++;
      }
    }
    expect(olds).toBeGreaterThan(0);
    expect(mine).toBeLessThan(olds);
  });
});

describe('5. the call of an all in never reads it', () => {
  it('facing a lone first-in all in, every seed equals the option-off decision', () => {
    let oldChanges = 0;
    for (const hand of ['99', '66', 'AJo', 'A8o', 'A4o', 'KQo', 'KTo', 'QJs', 'JTs'])
      for (const extra of [{}, { tournament: bubble }]) {
        const off = decideSeeds(callSpot(hand, extra), SEEDS);
        expect(decideSeeds(callSpot(hand, extra), SEEDS, ON), hand).toEqual(off);
        const old = decideSeeds(callSpot(hand, extra), SEEDS, OLD);
        oldChanges += old.filter((x, i) => x !== off[i]).length;
      }
    // the other half: the old option does change calls on these spots
    expect(oldChanges).toBeGreaterThan(0);
  });
});

describe('6. where it stands aside the decision is the option-off one', () => {
  const early = {
    playersLeft: 70,
    inMoney: false,
    finalTable: false,
    nearBubble: false,
    handForHand: false,
    handForHandExpected: false,
  };
  const contexts: Record<string, Partial<SpotSpec>> = {
    'no pay jump live': { tournament: early },
    'bounty-only event': {
      tournament: { prizePoolCents: 0, bountyPoolCents: 21_500, bountyFactor: 1 },
    },
    'no stack vector': { tournament: { stacks: [], stackByUser: {} } },
    'no payouts': { tournament: { payoutPct: [] } },
    'untrusted record': { tournament: { contextStatus: 'incomplete' } },
    satellite: { tournament: { satellite: true, satelliteSeats: 3 } },
    'progressive knockout': {
      tournament: { isPko: true, bountyPoolCents: 21_500, bountyFactor: 0.25 },
    },
    'mystery knockout': {
      tournament: { isMysteryBounty: true, bountyPoolCents: 21_500, bountyFactor: 0.25 },
    },
    'two left': { tournament: { playersLeft: 2 } },
    'All-In-Or-Fold table': { gs: { allInOrFold: true } },
    'sit-and-go': { gs: { format: 'sng' } },
    'heads-up sit-and-go': { gs: { format: 'hu_sng' } },
    Spin: { gs: { format: 'spin' } },
    'ante cash table': { tournament: null, gs: { gameMode: 'cash', format: undefined } },
  };
  for (const [name, extra] of Object.entries(contexts)) {
    it(`${name}: every seed equals the option-off decision`, () => {
      for (const hand of ['K9o', 'Q9s', '55', 'A2o', 'J8s'])
        expect(decideSeeds(shoveSpot(hand, extra), SEEDS, ON), hand).toEqual(
          decideSeeds(shoveSpot(hand, extra), SEEDS)
        );
    });
  }
  it('a player already all in from a posted blind: the option-off decision, in the money and before it', () => {
    const posted = (hand: string, tournament: Record<string, unknown>) => {
      const spot = buildSpot(shoveSpot(hand, { tournament }));
      const blind = spot.gs.players.find((p) => p.user_id !== spot.hero.user_id && p.bet > 0)!;
      blind.stack = 0;
      blind.is_all_in = true;
      return spot;
    };
    for (const tournament of [NO_BOUNTY, bubble])
      for (const hand of ['K9o', 'Q9s', '55', 'A2o', 'J8s']) {
        const { gs, hero } = posted(hand, tournament);
        expect(
          firstInShoveNearTheMoneyFactor(gs, ON as never, hero.stack, hero.user_id),
          hand
        ).toBeNull();
        // the control: the same spot with the blind still holding chips is priced
        const free = buildSpot(shoveSpot(hand, { tournament }));
        expect(
          firstInShoveNearTheMoneyFactor(free.gs, ON as never, free.hero.stack, free.hero.user_id),
          hand
        ).toBeGreaterThan(1);
      }
  });
  it('a sit-and-go, a Spin and All-In-Or-Fold read no factor even where a pay jump is live', () => {
    for (const g of [
      { format: 'sng' },
      { format: 'hu_sng' },
      { format: 'spin' },
      { allInOrFold: true },
    ]) {
      const { gs, hero } = buildSpot(shoveSpot('K9o', { gs: g }));
      expect(firstInShoveNearTheMoneyFactor(gs, ON as never, hero.stack, hero.user_id)).toBeNull();
    }
  });
});

describe('7. one owner per decision', () => {
  const owners = [
    'nashPushFoldIcm',
    'holdemTournamentAllInIsPricedOnOpponentPrizeEquity',
    'holdemTournamentShortStackOpenJamIsPricedOnPrizeAndWaitingCost',
    'holdemTournamentShortOpenShoveIsPricedAgainstTheSmallOpen',
    'holdemTournamentShortFirstInFoldIsPricedAgainstTheSmallOpen',
  ];
  for (const owner of owners)
    it(`with ${owner} on as well, the decision is that option's alone and no factor is read`, () => {
      for (const hand of SHOVES)
        for (const extra of [{}, { tournament: bubble }])
          expect(
            decideSeeds(shoveSpot(hand, extra), SEEDS, { ...ON, [owner]: true }),
            hand
          ).toEqual(decideSeeds(shoveSpot(hand, extra), SEEDS, { [owner]: true }));
      const { gs, hero } = buildSpot(shoveSpot('K9o'));
      expect(
        firstInShoveNearTheMoneyFactor(
          gs,
          { ...ON, [owner]: true } as never,
          hero.stack,
          hero.user_id
        )
      ).toBeNull();
    });
});

describe('8. a fold receipt is never a false claim', () => {
  const fires = (spec: SpotSpec, opts: Record<string, unknown>) => {
    enableBrainTelemetry();
    drainFires();
    const actions = decideSeeds(spec, SEEDS, { ...opts, telemetry: true });
    // one row per receipt name, carrying how many times it fired
    const fired = new Map<string, number>();
    for (const row of drainFires())
      fired.set(row.feature as string, (fired.get(row.feature as string) ?? 0) + Number(row.fires));
    return { actions, fired };
  };
  const KEY = 'holdem_tournament_first_in_shove_near_the_money';
  for (const [name, tournament] of [
    ['in the money', NO_BOUNTY],
    ['before the money', bubble],
  ] as const)
    it(`${name}: sure folds are changes, changes are sure or mixed folds, and the priced receipt fires on every seed`, () => {
      let turned = 0;
      let sure = 0;
      for (const hand of SHOVES) {
        const spec = shoveSpot(hand, { tournament });
        const off = decideSeeds(spec, SEEDS, { telemetry: true });
        const on = fires(spec, ON);
        const changed = on.actions.filter((x, i) => x !== off[i]).length;
        const s = on.fired.get(`${KEY}_fold`) ?? 0;
        const mixed = on.fired.get(`${KEY}_mixed_fold_seen`) ?? 0;
        expect(s, `${hand}: a fold receipt without a change`).toBeLessThanOrEqual(changed);
        expect(changed, `${hand}: a change with no receipt`).toBeLessThanOrEqual(s + mixed);
        // a hand the chip table shoves on every seed: every change carries the rule receipt
        if (off.every((x) => x.startsWith('all_in:')) && mixed === 0) expect(s, hand).toBe(changed);
        expect(on.fired.get(`${KEY}_priced_seen`) ?? 0, hand).toBe(SEEDS);
        turned += changed;
        sure += s;
      }
      expect(turned).toBeGreaterThan(0);
      expect(sure).toBeGreaterThan(0);
    });

  it('the fold receipt is a per-hand rule receipt of the option', () => {
    const rules = HAND_OPTION_RULE_RECEIPTS as Record<string, string>;
    expect(rules.holdem_tournament_first_in_shove_near_the_money_fold).toBe(S);
  });
});

describe('9. registered default OFF, with a cost law, and fast', () => {
  it('it is release-default off and names this file as its cost law', () => {
    expect(OPTION_SWITCH_RELEASE_DEFAULT_OFF as readonly string[]).toContain(S);
    expect((OPTION_COST_LAWS as Record<string, string>)[S]).toBe(
      'engine/aHoldemTournamentFirstInShoveNearTheMoneyWeighsThePrize.law.test.ts'
    );
  });

  it('it costs at most 1.5 times the option-off decision on the node it prices', () => {
    const specs = SHOVES.flatMap((hand) => [
      shoveSpot(hand),
      shoveSpot(hand, { tournament: bubble }),
      shoveSpot(hand, { tournament: NO_BOUNTY }),
    ]);
    const all = (opts: Record<string, unknown>) => () => {
      for (const spec of specs) decideSeeds(spec, 1, opts);
    };
    const cost = measureRelativeCost(all(ON), all({}), { warmupRounds: 3, rounds: 15 });
    expect(cost.ratio).toBeLessThanOrEqual(1.5);
  }, 300_000);
});
