/**
 * LAW: A FACING-WAGER CALL IS PRICED ON THE BETTOR'S WAGER FREQUENCY, BOTH WAYS, FROM HIS FIRST OPPORTUNITY
 * (opponentWagerFrequencyPricesTheCall; default OFF, read `=== true`; PLO-OWNER lead-14 2026-12-04 lane AGGREAD;
 * docs/horse-option-authority.d/opponentWagerFrequencyPricesTheCall.md).
 *
 *  1. THE BRIDGE: his rate shrunk to people's measured rate by people's measured prior strength; non-value
 *     q = 1 - (1 - q0) f0 / rate; no record = people's share; a rate above people's raises q, below lowers it.
 *  2. NO COUNT STEP: no read of this option compares an opportunity / hand / wager count with a constant; the price
 *     moves on his FIRST opportunity and monotonically in his rate (and so do the NLH gate replacements).
 *  3. THE VERDICT: call when the EV at both band edges is above zero, fold when both are below, else the decision
 *     stands; never a raise.
 *  4. REAL RECORDED NODES (PLO4, PLO5, NLH; tables and Lightning; the deciding Horse's own cards only): a
 *     high-frequency record of the bettor turns a recorded fold into a call, a low-frequency record turns a recorded
 *     call into a fold, a raise or bet decision is never touched; off (absent, false, a truthy non-boolean) nothing
 *     changes. A fold-only or a call-only version of the verdict fails this law.
 *  5. COST: an applicable decision with the option on costs below 3x the same decision off (repository rounds).
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  OWF_PEOPLE_PREFLOP,
  OWF_PEOPLE_RATE,
  OWF_PRIOR_OPPS_FIRST,
  OWF_PRIOR_OPPS_RAISE,
  opponentWagerFrequencyPriorMeans,
  owfBridge,
  owfEvidenceWeight,
  owfHoldemShares,
  owfShrunkRate,
  owfVerdict,
} from './HorseOpponentWagerFrequency.js';
import { maniacRaiseWidth, withManiacShrinkage } from './HorseOpponentExploit.js';
import {
  replayAt,
  replayProfiles,
  stateAt,
  type ComplaintAction,
  type ExtractedHand,
} from './HorseComplaintReplay.js';
import {
  HUD_PACKET_VERSION,
  clearDecisionHud,
  installDecisionHud,
} from './opponentHud/OpponentHud.js';
import { HUD_PROFILE_VERSION } from './opponentHud/OpponentHudProfile.js';
import { measureRelativeCost } from '../testing/relativeCost.js';

const OPTION = 'opponentWagerFrequencyPricesTheCall';
const COST_LIMIT = 3;
interface FixNode {
  hand: ExtractedHand;
  ord: number;
  street: 'turn' | 'river';
  kind: 'bet' | 'raise';
  expect: 'high_record_call' | 'low_record_fold' | 'untouched';
  offAction: string;
  lightning: boolean;
  tag: string;
  game: 'plo4' | 'plo5' | 'nlh';
  bettorSeat: number;
}
const FIX = JSON.parse(
  readFileSync(new URL('./HorseOpponentWagerFrequency.fixture.json', import.meta.url), 'utf8')
) as { nodes: FixNode[]; productionOpts: Record<string, unknown> };
const PROD = FIX.productionOpts;
const prof = replayProfiles('cash')[0];
const SEEDS = [1, 7, 42];
const kinds = (r: { kinds: Record<string, unknown> }) => Object.keys(r.kinds);
const stateOf = (n: FixNode) =>
  stateAt(n.hand, n.hand.actions.find((a) => a.ord === n.ord) as ComplaintAction);

/** The bettor's HUD record (every turn/river line statistic) as the decision's packet. */
function withRecord<T>(n: FixNode, opps: number, wagers: number, fn: () => T): T {
  const st = stateOf(n);
  const uid = (
    st.gs as unknown as { players: Array<{ seat: number; user_id: string }> }
  ).players.find((p) => p.seat === n.bettorSeat)!.user_id;
  const lc: Record<string, [number, number]> = {};
  for (const s of ['t', 'r']) {
    for (const l of ['stab', 'lead'])
      for (const p of ['hu', 'mw']) lc[`${s}.${l}.${p}`] = [opps, wagers];
    lc[`${s}.rBet`] = [opps, wagers];
  }
  installDecisionHud({
    v: HUD_PACKET_VERSION,
    family: n.game,
    pv: HUD_PROFILE_VERSION,
    pri: {},
    opp: { [uid]: { hands: opps, eff: {}, rc: {}, lc } },
  });
  try {
    return fn();
  } finally {
    clearDecisionHud();
  }
}

describe('the bridge: people-measured, two-sided, his own count is the uncertainty', () => {
  it('the people rates and prior strengths are measured cells (people only, fit Nov 4-19)', () => {
    expect(Object.keys(OWF_PEOPLE_RATE).length).toBe(30);
    for (const [k, [f0, n]] of Object.entries(OWF_PEOPLE_RATE)) {
      expect(k).toMatch(/^(nlh|plo4|plo5)\.[tr]\.(stab\.(hu|mw)|lead\.(hu|mw)|rBet)$/);
      expect(f0).toBeGreaterThan(0);
      expect(f0).toBeLessThan(1);
      expect(n).toBeGreaterThanOrEqual(35);
    }
    expect(OWF_PRIOR_OPPS_FIRST).toBe(14.6);
    expect(OWF_PRIOR_OPPS_RAISE).toBe(41.6);
  });
  it('no record is the people share; above people raises the non-value share, below lowers it', () => {
    const none = owfBridge('plo4', { stat: 'r.stab.hu', opps: 0, wagers: 0 }, 0.4)!;
    expect(none.q).toBeCloseTo(0.4, 9);
    expect(none.qLo).toBeLessThan(0.4);
    expect(none.qHi).toBeGreaterThan(0.4);
    const often = owfBridge('plo4', { stat: 'r.stab.hu', opps: 20, wagers: 20 }, 0.4)!;
    const rare = owfBridge('plo4', { stat: 'r.stab.hu', opps: 20, wagers: 0 }, 0.4)!;
    expect(often.q).toBeGreaterThan(0.4);
    expect(rare.q).toBeLessThan(0.4);
    expect(owfBridge('plo4', { stat: 'r.nope', opps: 1, wagers: 1 }, 0.4)).toBeNull();
    expect(owfBridge('plo4', { stat: 'r.stab.hu', opps: 1, wagers: 1 }, null)).toBeNull();
  });
  it('his shown record dominates the frequency as it grows (prior means converge on the shown rate)', () => {
    const br = owfBridge('nlh', { stat: 'r.lead.hu', opps: 40, wagers: 40 }, 0.35)!;
    const thin = opponentWagerFrequencyPriorMeans(br, 0, 0, 9.5);
    expect(thin.mean).toBeCloseTo(br.q, 9);
    expect(thin.lo).toBeLessThanOrEqual(thin.mean);
    expect(thin.hi).toBeGreaterThanOrEqual(thin.mean);
    const shares = owfHoldemShares(
      [0.2, 0.2, 0.2, 0.2, 0.1, 0.1],
      [0.2, 0.2, 0.2, 0.2, 0.1, 0.1],
      2,
      9.5,
      0,
      0.8
    );
    expect(shares.reduce((a, b) => a + b, 0)).toBeCloseTo(1, 9);
    expect(1 - (shares[0]! + shares[1]!)).toBeCloseTo(0.8, 9);
  });
});

describe('no fixed count step: the price moves from his first opportunity', () => {
  it('one wager in one opportunity moves q up, one check moves it down; q is strictly monotone in his rate', () => {
    for (const stat of ['t.stab.hu', 'r.lead.hu', 'r.rBet'] as const) {
      const q0 = owfBridge('plo5', { stat, opps: 0, wagers: 0 }, 0.3)!.q;
      expect(owfBridge('plo5', { stat, opps: 1, wagers: 1 }, 0.3)!.q).toBeGreaterThan(q0);
      expect(owfBridge('plo5', { stat, opps: 1, wagers: 0 }, 0.3)!.q).toBeLessThan(q0);
      let prev = -1;
      for (let w = 0; w <= 30; w++) {
        const q = owfBridge('plo5', { stat, opps: 30, wagers: w }, 0.3)!.q;
        if (q > 0) expect(q).toBeGreaterThan(prev);
        prev = q;
      }
      // the band is his posterior's own sd: it holds n + K + 1 observations at every n, never a step
      for (let n = 0; n <= 60; n++) {
        const b = owfBridge('plo5', { stat, opps: n, wagers: n }, 0.3)!;
        expect(b.sd * b.sd * (n + b.k + 1)).toBeCloseTo(b.rate * (1 - b.rate), 9);
      }
    }
  });
  it('the NLH gate replacements read continuously: width and weight move from the first hand, no floor', () => {
    expect(owfEvidenceWeight(0)).toBe(0);
    let prev = 0;
    for (let n = 1; n <= 40; n++) {
      const w = owfEvidenceWeight(n);
      expect(w).toBeGreaterThan(prev);
      prev = w;
    }
    const p0 = OWF_PEOPLE_PREFLOP['pfr.full']![0];
    let width = owfShrunkRate(0, 0, p0, 24.2);
    expect(width).toBeCloseTo(p0, 9);
    for (let n = 1; n <= 30; n++) {
      const next = owfShrunkRate(n, n, p0, 24.2);
      expect(next).toBeGreaterThan(width);
      width = next;
    }
    // a raise-every-hand player at 10 decayed hands has a maniac width (the gate's floor was 15)
    const read = {
      version: 1,
      envelope: 'x',
      scope: 'holdem:full:cash',
      stats: {},
    } as unknown as Parameters<typeof withManiacShrinkage>[0];
    const shrunk = withManiacShrinkage(
      read,
      { hands: 10, pfr: 10, threeBet: 0, threeBetOpp: 0 } as never,
      'holdem:full:cash' as never
    );
    expect(shrunk?.maniacShrunk?.open).toBeGreaterThan(0.35);
    expect(
      maniacRaiseWidth({
        ...shrunk!,
        maniacGate: { hands: 10, threeBetOpp: 0, pfrLine: 0.3, pfrBeyond: 0, pfrBeyondLine: false },
      } as never)
    ).toBeGreaterThan(0.35);
  });
  it('the option source holds no count-versus-constant comparison', () => {
    const files = [
      readFileSync(new URL('./HorseOpponentWagerFrequency.ts', import.meta.url), 'utf8'),
      ...['owfOmahaReads', 'holdemWagerFrequencyPriced', 'withManiacShrinkage'].map((fn) => {
        const src = readFileSync(
          new URL(
            fn === 'withManiacShrinkage' ? './HorseOpponentExploit.ts' : './HorseLogic.ts',
            import.meta.url
          ),
          'utf8'
        );
        const at = src.indexOf(
          fn === 'holdemWagerFrequencyPriced'
            ? 'private static holdemWagerFrequencyPriced('
            : `function ${fn}(`
        );
        expect(at, fn).toBeGreaterThan(0);
        const end =
          fn === 'holdemWagerFrequencyPriced'
            ? src.indexOf('\n  }\n', at)
            : src.indexOf('\n}\n', at);
        expect(end, fn).toBeGreaterThan(at);
        return src.slice(at, end);
      }),
    ];
    const STEP =
      /\b(opps|hands|wagers|shown|n|count|bets|threeBetOpp)\s*(<|<=|>|>=)\s*([1-9]\d*(\.\d+)?)\b/;
    for (const s of files) {
      const code = s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
      const m = STEP.exec(code);
      expect(m?.[0] ?? null).toBeNull();
    }
  });
});

describe('the verdict is two-sided with a band, and never names a raise', () => {
  it('call above, fold below, else stands', () => {
    expect(owfVerdict(1, 2)).toBe('call');
    expect(owfVerdict(-2, -1)).toBe('fold');
    expect(owfVerdict(-1, 1)).toBeNull();
    expect(owfVerdict(null, 1)).toBeNull();
  });
});

describe('real recorded nodes: both directions, every game, never a raise', () => {
  it('the fixture covers both directions in PLO4, PLO5 and NLH, the turn, the river, a raise, Lightning and an untouched bet/raise', () => {
    for (const g of ['plo4', 'plo5', 'nlh']) {
      const ns = FIX.nodes.filter((n) => n.game === g);
      expect(
        ns.some((n) => n.expect === 'high_record_call'),
        g
      ).toBe(true);
      expect(
        ns.some((n) => n.expect === 'low_record_fold'),
        g
      ).toBe(true);
      expect(
        ns.some((n) => n.expect === 'untouched'),
        g
      ).toBe(true);
      expect(
        ns.some((n) => n.lightning),
        g
      ).toBe(true);
    }
    expect(FIX.nodes.some((n) => n.kind === 'raise' && n.expect !== 'untouched')).toBe(true);
    for (const n of FIX.nodes) expect(Object.keys(n.hand.horseHoleCards ?? {})).toHaveLength(1);
  });
  for (const n of FIX.nodes)
    it(`${n.tag} ${n.street} ${n.kind}: ${n.expect}`, () => {
      const st = stateOf(n);
      const high = (o: Record<string, unknown>) =>
        withRecord(n, 60, 60, () => kinds(replayAt(st, prof, SEEDS, o)));
      const low = (o: Record<string, unknown>) =>
        withRecord(n, 60, 0, () => kinds(replayAt(st, prof, SEEDS, o)));
      const offHigh = high(PROD);
      expect(offHigh).toEqual([n.offAction]);
      const offLow = low(PROD);
      for (const v of [false, 'true', 1]) {
        expect(high({ ...PROD, [OPTION]: v })).toEqual(offHigh);
        expect(low({ ...PROD, [OPTION]: v })).toEqual(offLow);
      }
      const onHigh = high({ ...PROD, [OPTION]: true });
      const onLow = low({ ...PROD, [OPTION]: true });
      if (n.expect === 'high_record_call') expect(onHigh).toEqual(['call']);
      if (n.expect === 'low_record_fold') expect(onLow).toEqual(['fold']);
      if (n.expect === 'untouched') {
        expect(onHigh).toEqual(offHigh);
        expect(onLow).toEqual(offLow);
      }
      for (const k of [...onHigh, ...onLow])
        if (n.offAction === 'fold' || n.offAction === 'call')
          expect(['fold', 'call', 'all_in']).toContain(k);
    });
});

describe('cost: an applicable decision on costs below 3x the same decision off', () => {
  it(`ratio < ${COST_LIMIT} on the fixture's applicable nodes (PLO turn/river bets, raises, NLH)`, () => {
    const nodes = FIX.nodes.filter((n) => n.expect !== 'untouched');
    const sts = nodes.map(stateOf);
    const run = (o: Record<string, unknown>) => () => {
      for (let i = 0; i < nodes.length; i++)
        withRecord(nodes[i]!, 30, 15, () => replayAt(sts[i]!, prof, [1], o));
    };
    const c = measureRelativeCost(run({ ...PROD, [OPTION]: true }), run(PROD));
    expect(c.ratio).toBeLessThan(COST_LIMIT);
  });
});
