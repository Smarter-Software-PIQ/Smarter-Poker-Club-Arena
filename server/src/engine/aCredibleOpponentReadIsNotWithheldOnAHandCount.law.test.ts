/**
 * LAW: A CREDIBLE OPPONENT READ IS NOT WITHHELD ON A HAND COUNT (2026-12-27, PLO/NLH lane worker gate28; option
 * opponentReadIsNotWithheldOnAHandCount, read === true, default OFF; root cause
 * docs/horse-root-causes.d/a-hand-count-stood-in-front-of-a-credibility-test-that-was-already-met.md).
 *
 * The owner moved all in on every hand of a 20-hand heads-up Sit & Go on Dec 27 and the Horse never adjusted. The
 * Hold'em maniac sample gate asks 15 decayed hands AND that his raising is credibly (0.90) above the size's regular
 * line; the second test was met before hand 9, the first held the read to hand 16. With the option on the same test,
 * on the same line, start and weight, decides alone; the re-raise route's "8 opportunities" is the same kind of
 * test on the maniac re-raise line; the Omaha presumption's 0.90 disproof is asked from the first hand; and heads-up
 * PLO4/PLO5/PLO6 raises per hand engage over the lower of the cell's edge and one half of all hands.
 * RED ARMS: every "old" assertion below is the code as it is with the option off.
 */
import { afterEach, describe, expect, it } from 'vitest';
import {
  EXPLOIT_ENVELOPE_MARGIN,
  HEADS_UP_RAISE_LINE,
  MANIAC_MIN_RERAISE_WIDTH,
  MANIAC_SAMPLE_GATE,
  OPPONENT_EXPLOIT_ENVELOPE,
  PRESUMPTION_PROOF_MIN_OPPS,
  headsUpOmahaRaiseEnvelope,
  maniacCredibilityOf,
  maniacRaiseWidth,
  maniacWidthCredibleButWithheld,
  opponentExploitRead,
  presumedAggressorRead,
  presumptionDisproofCredibleButWithheld,
  withManiacCredibilityGate,
  withManiacSampleGate,
  freshExploitCounters,
  type ExploitCounters,
} from './HorseOpponentExploit.js';
import { HorseMind } from './HorseMind.js';
import { drainFires, enableBrainTelemetry } from './BrainTelemetry.js';
import { raiser } from './maniacReadGrid.test-support.js';
import { install, VILLAIN } from './HorseOpponentStyle.contexts.test-support.js';

const HU = 'holdem:hu' as never;
/** decayed hands after k consecutive counted hands (30-hand half-life) */
const decayed = (k: number): number => {
  let s = 0;
  for (let i = 0; i < k; i++) s = s * Math.pow(0.5, 1 / 30) + 1;
  return s;
};
const oldWidth = (c: ExploitCounters): number | null =>
  maniacRaiseWidth(withManiacSampleGate(opponentExploitRead(c, HU, 'nlh'), c, HU, 'nlh'));
const newWidth = (c: ExploitCounters): number | null =>
  maniacRaiseWidth(withManiacCredibilityGate(opponentExploitRead(c, HU, 'nlh'), c, HU, 'nlh'));
const everyHand = (k: number) => raiser({ hands: decayed(k), pfr: 1, rfi: 1 });
/** a re-raiser with recent re-raise evidence of his own (the base read switches a stale one off) */
const reRaiser = (hands: number, opp: number, tb: number) => {
  const c = raiser({ hands, pfr: 0.3, rfi: 0.4, threeBetOpp: opp, threeBet: tb });
  c.fThreeBetOpp = opp;
  c.fThreeBet = tb;
  return c;
};

describe("Hold'em heads-up: the gate's own 0.90 test decides, not the 15-hand floor", () => {
  it('RED on the old code: a player who raised every one of 8 to 18 hands has no width under the floor', () => {
    for (const k of [8, 10, 14, 18]) expect(oldWidth(everyHand(k)), `${k}`).toBeNull();
    expect(oldWidth(everyHand(19))).not.toBeNull();
  });
  it('GREEN: the same player is read once the 0.90 test is met (8 straight raises), and not before', () => {
    for (const k of [8, 10, 14, 18, 19]) expect(newWidth(everyHand(k)), `${k}`).not.toBeNull();
    const firstMet = [1, 2, 3, 4, 5, 6, 7, 8, 9].find((k) => newWidth(everyHand(k)) !== null);
    expect(firstMet).toBe(8);
  });
  it("the test, line, start and weight are the sample gate's own", () => {
    const c = everyHand(12);
    const read = opponentExploitRead(c, HU, 'nlh');
    const gate = withManiacSampleGate(read, c, HU, 'nlh')!.maniacGate!;
    const cred = withManiacCredibilityGate(read, c, HU, 'nlh')!.maniacCredibility!;
    expect(cred.pfrLine).toBe(gate.pfrLine);
    expect(cred.pfrBeyond).toBe(gate.pfrBeyond);
    expect(cred.pfrBeyondLine).toBe(gate.pfrBeyondLine);
    expect(cred.pfrLine).toBeCloseTo(0.5326, 4);
    expect(cred.reLine).toBe(MANIAC_MIN_RERAISE_WIDTH);
  });
  it('a regular is still not a maniac at any sample (the M1 regulars of aRegularIsNotAManiac)', () => {
    for (const [pfr, rfi] of [
      [0.55, 0.85],
      [0.5, 0.9],
      [0.45, 0.8],
    ] as const)
      for (const hands of [4, 8, 15.56, 30, 43.78])
        expect(newWidth(raiser({ hands, pfr, rfi })), `${pfr} ${hands}`).toBeNull();
  });
  it('wherever the old gate gave a width the new one gives the same width (it only stops waiting)', () => {
    for (const pfr of [0.6, 0.7, 0.8, 0.9, 1])
      for (const hands of [15.56, 20, 30, 43.78]) {
        const c = raiser({ hands, pfr, rfi: Math.min(1, pfr + 0.1) });
        const was = oldWidth(c);
        if (was !== null) expect(newWidth(c), `${pfr} ${hands}`).toBe(was);
      }
  });
});

describe('the re-raise route: the same 0.90 test on the maniac re-raise line in place of "8 opportunities"', () => {
  it('RED on the old code: six re-raises in six chances wait for 8 chances', () => {
    expect(oldWidth(reRaiser(16, 6, 6))).toBeNull();
    expect(newWidth(reRaiser(16, 6, 6))).not.toBeNull();
  });
  it('two or three re-raises do not flip it', () => {
    expect(newWidth(reRaiser(6, 2, 2))).toBeNull();
    expect(newWidth(reRaiser(8, 3, 3))).toBeNull();
    const c = maniacCredibilityOf(reRaiser(8, 3, 3), HU, 'nlh')!;
    expect(c.reBeyond).toBeLessThan(MANIAC_SAMPLE_GATE.credibility);
    // by the engine's own start (heads-up pooled re-raise rate 0.05 at a weight of 6): four of four is 0.88, five of
    // five is over 0.90
    expect(maniacCredibilityOf(reRaiser(10, 4, 4), HU, 'nlh')!.reBeyondLine).toBe(false);
    expect(maniacCredibilityOf(reRaiser(12, 5, 5), HU, 'nlh')!.reBeyondLine).toBe(true);
  });
  it('a 40 percent re-raiser on 10 chances is not yet proven over the line (stricter than a bare count)', () => {
    expect(maniacCredibilityOf(reRaiser(20, 10, 4), HU, 'nlh')!.reBeyondLine).toBe(false);
  });
});

describe('the withheld-though-credible question (the counter that must read 0)', () => {
  it('is true exactly where the tests are met and the floor withholds', () => {
    const q = (c: ExploitCounters) => {
      const ungated = opponentExploitRead(c, HU, 'nlh');
      return maniacWidthCredibleButWithheld(
        ungated,
        withManiacSampleGate(ungated, c, HU, 'nlh'),
        c,
        HU,
        'nlh'
      );
    };
    expect(q(everyHand(10))).toBe(true);
    expect(q(everyHand(5))).toBe(false); // withheld, but not credible either
    expect(q(everyHand(25))).toBe(false); // not withheld
    expect(q(raiser({ hands: 12, pfr: 0.5, rfi: 0.9 }))).toBe(false); // a regular
  });
});

describe('Omaha: the presumption is disproved by the 0.90 test from the first hand', () => {
  const quiet = (hands: number): ExploitCounters => {
    const c = freshExploitCounters();
    c.hands = hands;
    c.vpip = hands * 0.4;
    return c;
  };
  const scope = 'omaha:hu' as never;
  it('RED on the old code: ten hands without a raise keep the presumption until hand 15', () => {
    expect(PRESUMPTION_PROOF_MIN_OPPS).toBe(15);
    expect(presumedAggressorRead(null, quiet(10), scope, 'plo4').outcome).toBe('presumed');
    expect(
      presumedAggressorRead(null, quiet(10), scope, 'plo4', { noHandFloor: true }).outcome
    ).toBe('disproved');
    expect(presumptionDisproofCredibleButWithheld(quiet(10), scope, 'plo4')).toBe(true);
  });
  it('two or three quiet hands do not disprove it, and a raiser keeps it', () => {
    for (const n of [1, 2, 3])
      expect(
        presumedAggressorRead(null, quiet(n), scope, 'plo4', { noHandFloor: true }).outcome,
        `${n}`
      ).toBe('presumed');
    const loud = quiet(10);
    loud.pfr = 5;
    expect(presumedAggressorRead(null, loud, scope, 'plo4', { noHandFloor: true }).outcome).toBe(
      'presumed'
    );
    expect(presumptionDisproofCredibleButWithheld(quiet(2), scope, 'plo4')).toBe(false);
    expect(presumptionDisproofCredibleButWithheld(quiet(20), scope, 'plo4')).toBe(false);
  });
  it('from 15 hands on the option changes nothing', () => {
    for (const n of [15, 20, 40])
      for (const share of [0, 0.2, 0.5]) {
        const c = quiet(n);
        c.pfr = n * share;
        expect(presumedAggressorRead(null, c, scope, 'plo4', { noHandFloor: true }).outcome).toBe(
          presumedAggressorRead(null, c, scope, 'plo4').outcome
        );
      }
  });
});

describe('heads-up PLO: raises per hand engage over the lower of the cell edge and one half', () => {
  const scope = 'omaha:hu' as never;
  const width = (c: ExploitCounters, variant: string, line: boolean) =>
    maniacRaiseWidth(
      opponentExploitRead(c, scope, variant, [], line ? { headsUpRaiseLine: true } : undefined)
    );
  it('the line is one half, and only PLO5 and PLO6 cells sit above it', () => {
    expect(HEADS_UP_RAISE_LINE).toBe(0.5);
    for (const v of ['plo4', 'plo5', 'plo6']) {
      const cell = OPPONENT_EXPLOIT_ENVELOPE[`${v}:hu`];
      const out = headsUpOmahaRaiseEnvelope(cell, scope, v);
      expect(out.pfr.hi + EXPLOIT_ENVELOPE_MARGIN).toBeLessThanOrEqual(0.5 + 1e-12);
      expect(out.rfi).toBe(cell.rfi);
      expect(out.threeBet).toBe(cell.threeBet);
      if (v === 'plo4') expect(out).toBe(cell);
    }
  });
  it('RED on the old code: an 80 percent raiser on 14 decayed hands is not read in PLO5 or PLO6', () => {
    for (const v of ['plo5', 'plo6']) {
      const c = raiser({ hands: 14, pfr: 0.8, rfi: 0.95, rfiShare: 0.5 });
      expect(width(c, v, false), v).toBeNull();
      expect(width(c, v, true), v).not.toBeNull();
    }
  });
  it('a heads-up regular (45 percent of hands, nearly every button) is not read at any sample', () => {
    for (const v of ['plo4', 'plo5', 'plo6'])
      for (const hands of [8, 20, 43.78])
        expect(
          width(raiser({ hands, pfr: 0.45, rfi: 0.9, rfiShare: 0.5 }), v, true),
          `${v} ${hands}`
        ).toBeNull();
  });
  it('every other game, size and statistic is the same object', () => {
    for (const key of ['nlh:hu', 'plo4:short', 'plo5:full', 'plo8:hu']) {
      const cell = OPPONENT_EXPLOIT_ENVELOPE[key];
      const [v, size] = key.split(':');
      const fam = v === 'nlh' ? 'holdem' : 'omaha';
      expect(headsUpOmahaRaiseEnvelope(cell, `${fam}:${size}` as never, v)).toBe(cell);
    }
  });
});

describe('through HorseMind.opponentRead: only an explicit true reads the option', () => {
  afterEach(() => {
    HorseMind.reset();
    HorseMind.setDecisionScope(null);
  });
  const fresh = () =>
    install(
      { stats: { hands: 10, aggr: 10, passive: 0 }, counters: everyHand(10) },
      'tournament',
      'hu'
    );
  it('off, absent and a truthy non-boolean: the floor withholds and the counter counts it; on: read, counter 0', () => {
    enableBrainTelemetry();
    for (const [opts, read] of [
      [{ holdemManiacSampleGate: true }, false],
      [{ holdemManiacSampleGate: true, opponentReadIsNotWithheldOnAHandCount: false }, false],
      [{ holdemManiacSampleGate: true, opponentReadIsNotWithheldOnAHandCount: 'yes' }, false],
      [{ holdemManiacSampleGate: true, opponentReadIsNotWithheldOnAHandCount: true }, true],
    ] as const) {
      fresh();
      HorseMind.setDecisionScope(HU, 'nlh', 'tournament');
      HorseMind.setDecisionReadOptions(opts as never);
      drainFires();
      const r = HorseMind.opponentRead(VILLAIN);
      const fires = Object.fromEntries(drainFires().map((f) => [f.feature, f.fires]));
      expect(maniacRaiseWidth(r) !== null, JSON.stringify(opts)).toBe(read);
      expect(r?.maniacCredibility !== undefined).toBe(read);
      expect((fires.opponent_read_credible_but_withheld_seen ?? 0) > 0, JSON.stringify(opts)).toBe(
        !read
      );
    }
  });
  it("without the sample gate the option reads nothing in Hold'em (it removes a floor; it adds no gate)", () => {
    fresh();
    HorseMind.setDecisionScope(HU, 'nlh', 'tournament');
    HorseMind.setDecisionReadOptions({} as never);
    const off = HorseMind.opponentRead(VILLAIN);
    HorseMind.setDecisionReadOptions({ opponentReadIsNotWithheldOnAHandCount: true } as never);
    const on = HorseMind.opponentRead(VILLAIN);
    expect(on?.maniacCredibility).toBeUndefined();
    expect(maniacRaiseWidth(on)).toBe(maniacRaiseWidth(off));
  });
});
