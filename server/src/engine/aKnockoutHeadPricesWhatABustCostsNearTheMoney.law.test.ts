/**
 * LAW: NEAR THE MONEY, IN IT AND AT THE FINAL TABLE, AN ALL IN ADDED FOR A KNOCKOUT HEAD PRICES WHAT A BUST COSTS
 * (HorseLogic.knockoutHeadPayJump, read by holdemTournamentKnockoutHeadIsExactAndTheJamIsReadByRole, which is ON in production).
 *
 * Why (PLO lead-28 worker nashfin3, 2026-12-28; docs/horse-root-causes.d/a-missing-pay-jump-factor-was-read-as-no-pay-jump.md):
 * the option turns a chart fold into a call or a first-in all in where the head pays for it. It asked payJumpBubbleFactor
 * for the price of a bust; that reader answers null in every progressive and mystery knockout, and `?? 1` read the null as
 * "far from the money". On 34 seen events (Dec 6-21) about one in six of the calls and one in two of the first-in all ins it
 * added near and in the money stood only on that 1.
 *
 * The nodes are real (every seat a Horse; the deciding Horse's own cards; the field's stacks and prizes).
 */
// The production switch snapshot is read through productionDecideOpts, where no scanner sees it: a change to it runs this test.
// @reads-docs: docs/horse-option-switch-state.json
import { readFileSync } from 'node:fs';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
  HorseLogic,
  holdemExactHeadOfLastDecision,
  knockoutHeadPayJump,
  payJumpBubbleFactor,
  type HorseGameStateV2,
} from './HorseLogic.js';
import { HorseMind } from './HorseMind.js';
import { seedFastRandom } from './HorseEval.js';
import { horsePhase6AttributionMismatch } from './HorsePhase6Attribution.js';
import {
  horseDecisionReceiptRefusalForGates,
  horsePhase7EvidenceMismatch,
} from './horseDecision/responseValidation.js';
import {
  replayAt,
  replayProfiles,
  stateAt,
  type ComplaintFixture,
} from './HorseComplaintReplay.js';
import { withIcmBustPaysPlace } from './IcmModel.js';
import { productionDecideOpts } from './HorseHoldemTournamentRaiseDefence.spots.js';
import { KNOCKOUT_HEAD_OWNERS_OFF } from './testing/knockoutHeadSwitchStates.js';
import { measureRelativeCost } from '../testing/relativeCost.js';
import NODES from './fixtures/horse-knockout-head-pay-jump-nodes.json';

const OPT = 'holdemTournamentKnockoutHeadIsExactAndTheJamIsReadByRole';
const SEEDS = [1, 7, 42, 99, 2026];
type Tournament = Record<string, unknown> & {
  playersLeft: number;
  spotsPaid: number;
  stacks?: number[];
  payoutPct?: number[];
  stackByUser?: Record<string, number>;
};
type Node = (typeof NODES.nodes)[number];

let PROD: Record<string, unknown> = {};
beforeAll(async () => {
  PROD = await productionDecideOpts();
});
afterEach(() => HorseMind.reset());

function spot(n: Node, change?: (t: Tournament) => void) {
  const f = structuredClone(n.fixture) as unknown as ComplaintFixture;
  const st = stateAt(f, f.actions.find((a) => a.ord === f.forbidden[0].ord)!);
  const t = st.gs.tournament as unknown as Tournament;
  Object.assign(t, structuredClone(n.tournament));
  change?.(t);
  return st;
}
/** Every draw's action kind, the receipts and the option's last note, with the option on or off. */
function decide(st: ReturnType<typeof stateAt>, on: boolean, extra: Record<string, unknown> = {}) {
  HorseMind.reset();
  const r = replayAt(st, replayProfiles('tournament').find((p) => p.live)!, SEEDS, {
    ...PROD,
    holdemTournamentAllInCallIsPriced: true,
    ...KNOCKOUT_HEAD_OWNERS_OFF,
    [OPT]: on,
    ...extra,
  });
  return {
    kinds: Object.keys(r.kinds),
    receipts: r.receipts,
    head: holdemExactHeadOfLastDecision(),
  };
}
const folds = (kinds: string[]) => kinds.every((k) => k === 'fold' || k === 'check');
const putsIn = (kinds: string[]) => !kinds.some((k) => k === 'fold' || k === 'check');
const STAGE: Record<string, string> = {
  near: 'near_money',
  paid: 'in_money',
  final: 'final_table',
};
const of = (what: string) =>
  NODES.nodes.filter((n) => n.key.endsWith(what)).map((n) => [n.fixture.title, n] as const);
/** The same table far from the money. */
const farAway = (t: Tournament) => {
  t.inMoney = false;
  t.finalTable = false;
  t.nearBubble = false;
  t.handForHand = false;
  t.handForHandExpected = false;
  // fewer places paid, not more players left: the chips in play, and so the head in chips, stay what they were
  t.spotsPaid = Math.max(1, Math.floor(t.playersLeft / 3));
};

describe('real nodes: the all in the option added stands only at the true price of a bust', () => {
  it('the set holds every stage, a call and a first-in all in, folded and standing', () => {
    for (const k of ['call', 'jam'])
      for (const s of ['near', 'paid', 'final'])
        expect(NODES.nodes.some((n) => n.key === `${k}|${s}|removed`)).toBe(true);
    expect(of('kept').length).toBeGreaterThanOrEqual(5);
  });
  it.each(of('removed'))('%s: the chart fold stands, on every draw, with its receipt', (_t, n) => {
    expect(folds(decide(spot(n), false).kinds)).toBe(true);
    const on = decide(spot(n), true);
    expect(folds(on.kinds)).toBe(true);
    const key = `holdem_tournament_exact_head_${STAGE[n.key.split('|')[1]]}`;
    expect(on.receipts[`${key}_priced_seen`]).toBe(SEEDS.length);
    expect(on.receipts[`${key}_removed_seen`]).toBe(SEEDS.length);
  });
  it.each(of('removed'))('%s: the same hand far from the money is still added', (_t, n) => {
    const on = decide(spot(n, farAway), true);
    expect(putsIn(on.kinds)).toBe(true);
    expect(
      Object.keys(on.receipts).filter((k) => /_(near|in)_money_|_final_table_/.test(k))
    ).toEqual([]);
  });
  it.each(of('kept'))('%s: the all in the true price carries is still added', (_t, n) => {
    expect(folds(decide(spot(n), false).kinds)).toBe(true);
    const on = decide(spot(n), true);
    expect(putsIn(on.kinds)).toBe(true);
    expect(
      on.receipts[`holdem_tournament_exact_head_${STAGE[n.key.split('|')[1]]}_added_seen`]
    ).toBe(SEEDS.length);
    expect(Math.min(on.head!.chipEv, 0) + on.head!.headEv).toBeGreaterThan(0);
  });
  it.each(NODES.nodes.map((n) => [n.fixture.title, n] as const))(
    '%s: a live pay jump that cannot be read adds no all in, and says so',
    (_t, n) => {
      const on = decide(
        spot(n, (t) => void delete t.payoutPct),
        true
      );
      expect(folds(on.kinds)).toBe(true);
      expect(
        on.receipts[`holdem_tournament_exact_head_${STAGE[n.key.split('|')[1]]}_unread_seen`]
      ).toBe(SEEDS.length);
    }
  );
});

describe('beside the first-call price with the players behind (holdemTournamentColdCallHasOneOwnerWithTheKnockoutHead)', () => {
  const COLD = 'holdemTournamentColdCallHasOneOwnerWithTheKnockoutHead';
  it('it is asked after the pay jump: it never brings back an all in the true factor removed, and only folds one that stood', () => {
    for (const n of NODES.nodes) {
      const alone = decide(spot(n), true, { [COLD]: false });
      const beside = decide(spot(n), true, { [COLD]: true });
      if (folds(alone.kinds)) {
        expect(folds(beside.kinds), n.fixture.title).toBe(true);
        expect(
          beside.receipts.holdem_tournament_cold_call_one_owner_head_call_fold
        ).toBeUndefined();
      } else if (!putsIn(beside.kinds)) {
        expect(folds(beside.kinds), n.fixture.title).toBe(true);
        expect(beside.receipts.holdem_tournament_cold_call_one_owner_head_call_fold).toBe(
          SEEDS.length
        );
        // folded by the other owner: never counted as removed by the factor
        expect(
          Object.keys(beside.receipts).filter((k) => /exact_head_.*_removed_seen$/.test(k))
        ).toEqual([]);
      }
    }
  });
});

describe('the live table takes the answer', () => {
  // The table refuses a decision whose receipt or route does not fit it, and the seat then folds on the fallback.
  it('every answer, added or left to the chart, with the opponent memory off and on, passes the receipt checks', () => {
    for (const n of NODES.nodes)
      for (const mind of [false, true]) {
        const st = spot(n);
        const opts = {
          ...PROD,
          holdemTournamentAllInCallIsPriced: true,
          ...KNOCKOUT_HEAD_OWNERS_OFF,
          [OPT]: true,
          mind,
          telemetry: true,
        };
        const profile = replayProfiles('tournament').find((p) => p.live)!;
        HorseMind.reset();
        seedFastRandom(7);
        const snapshot = { player: st.hero, gameState: st.gs, opts };
        const d = HorseLogic.decide(
          structuredClone(st.hero),
          structuredClone(st.gs),
          profile.style,
          profile.mods,
          opts as never
        );
        const at = `${n.fixture.title}, memory ${mind}`;
        expect(d.action === 'fold' || d.action === 'check', at).toBe(n.key.endsWith('removed'));
        expect(horsePhase6AttributionMismatch(d, snapshot as never), at).toBeNull();
        expect(horsePhase7EvidenceMismatch(d, snapshot as never), at).toBeNull();
        expect(
          horseDecisionReceiptRefusalForGates(
            structuredClone(d),
            'nlh',
            {
              ...snapshot,
              omahaMathCore: false,
              oopReraiseRangeHolds: false,
              omahaNonNutRaiseInLightning: false,
            } as never,
            [false],
            [false]
          ),
          at
        ).toBeNull();
      }
  });
});

describe('the factor', () => {
  const read = (n: Node, change?: (t: Tournament) => void) => {
    const st = spot(n, change);
    const cap = st.hero.stack;
    return withIcmBustPaysPlace(true, () => ({
      jump: knockoutHeadPayJump(st.gs as HorseGameStateV2, st.hero.stack, st.hero.user_id, cap),
      reader: payJumpBubbleFactor(
        st.gs as HorseGameStateV2,
        st.hero.stack,
        st.hero.user_id,
        cap,
        true
      ),
      blind: payJumpBubbleFactor(st.gs as HorseGameStateV2, st.hero.stack, st.hero.user_id, cap),
    }));
  };
  it('is the bubble factor every pay-jump reader uses, its premium at the place share of the prizes; the old reader had none', () => {
    for (const n of NODES.nodes) {
      const { jump, reader, blind } = read(n);
      expect(jump.stage).toBe(n.key.split('|')[1]);
      expect(blind).toBeNull();
      expect(jump.factor).toBe(reader ?? 1);
    }
    expect(NODES.nodes.filter((n) => read(n).jump.factor! > 1).length).toBeGreaterThan(8);
  });
  it('its line never drifts from the reader: on every field size a pay jump is live for both or for neither', () => {
    const n = NODES.nodes[0];
    for (const paid of [1, 3, 7, 20, 84])
      for (let left = 3; left <= paid * 2 + 4; left++) {
        const { jump, reader } = read(n, (t) => {
          farAway(t);
          t.spotsPaid = paid;
          t.playersLeft = left;
          const own = t.stackByUser![`p${n.fixture.forbidden[0].seat}`];
          t.stacks = Array.from({ length: left }, (_, i) => (i === 0 ? own : 40_000));
          t.payoutPct = Array.from(
            { length: paid },
            (_, i) => ((paid - i) * 200) / (paid * (paid + 1))
          );
        });
        const live = left <= Math.max(paid + 1, Math.ceil(paid * 1.15));
        expect(jump.stage !== null, `${left}/${paid}`).toBe(live);
        if (!live) expect(reader, `${left}/${paid}`).toBeNull();
        expect(jump.factor, `${left}/${paid}`).toBe(reader ?? 1);
      }
  });
  it('two left play chips; an unknown field is far from the money unless the record says it is near', () => {
    const n = NODES.nodes[0];
    expect(read(n, (t) => void (t.playersLeft = 2)).jump).toEqual({ stage: null, factor: 1 });
    const unknown = (t: Tournament) => {
      farAway(t);
      t.spotsPaid = 0;
      t.playersLeft = 80;
    };
    expect(read(n, unknown).jump).toEqual({ stage: null, factor: 1 });
    expect(
      read(n, (t) => {
        unknown(t);
        t.nearBubble = true;
      }).jump
    ).toEqual({ stage: 'near', factor: null });
  });
});

describe('the class of the fault: a missing pay-jump factor read as 1', () => {
  // Every `payJumpBubbleFactor(...) ?? 1` a head price stands beside, by function. A price that ADDS an all in for a head must
  // ask knockoutHeadPayJump: there "no pay jump" and "could not be read" are different answers.
  const KNOWN: Record<string, string> = {
    priceHoldemTournamentPreflopAllInCall:
      'the option-off price of the call; the head price beside it reads payJump',
    holdemExactHeadOpenJam: 'the receipt of the price before this repair; it decides nothing',
    holdemDueHeadOpenJam: 'a predecessor option: OFF, superseded',
    holdemPoolHeadOpenJam: 'a predecessor option: OFF, superseded',
    holdemBountyHeadOpenJam: 'a predecessor option: OFF, superseded',
  };
  it('stands only where it is known, and never where the live head price decides', () => {
    const src = readFileSync(new URL('./HorseLogic.ts', import.meta.url), 'utf8');
    const bodies = src.split(/^(?=(?:export )?function )/m).slice(1);
    const nameOf = (b: string) => /function (\w+)/.exec(b)![1];
    const found = bodies
      .filter((b) => /Head|priceHoldemTournamentPreflopAllInCall/.test(nameOf(b)))
      .filter((b) => /payJumpBubbleFactor\((?:[^()]|\([^()]*\))*\)\s*\?\?\s*1\b/.test(b))
      .map(nameOf);
    expect(found.filter((f) => !(f in KNOWN))).toEqual([]);
    expect(found).toContain('holdemExactHeadOpenJam');
    const jam = bodies.find((b) => nameOf(b) === 'holdemExactHeadOpenJam')!;
    expect(jam).toMatch(/return payJump\.factor === null \? null : jamAt\(payJump\.factor\);/);
  });
});

describe('cost', () => {
  it('near the money the option costs at most 2x the option-off decision', () => {
    const spots = NODES.nodes.map((n) => spot(n));
    const all = (on: boolean) => () => {
      for (const st of spots) decide(st, on);
    };
    expect(
      measureRelativeCost(all(true), all(false), { warmupRounds: 3, rounds: 15 }).ratio
    ).toBeLessThanOrEqual(2);
  }, 300_000);
});
