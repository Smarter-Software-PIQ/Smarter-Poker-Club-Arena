/**
 * LAW: THE OMAHA PRESUMPTION READS HIS RECORD (omahaPresumptionReadsHisRecord; PLO lead-16 stackoff 2026-12-08;
 * default OFF, read === true). Owner ruling 2026-12-08 6:33 PM CST: "WHY ARE THEY USING BLANKET RULES, INSTEAD OF
 * USING REAL TIME DATA ON THE PLAYER?!" (supersedes the 2026-10-27 "tag them all aggressive" directive for this lane).
 *
 * Off: every unknown PLO opponent is presumed a maniac (presumedAggressorRead), whatever his lifetime record says.
 * On (PLO4/PLO5 cash postflop only): the presumed raise read stands only where his own preflop raise evidence makes the
 * maniac width more likely than not under people's per-player prior. Guards: a measured maniac keeps the presumption
 * (and the pressure play), a measured ordinary raiser and a player with no record lose it, and the decide option
 * reaches the read options only postflop in PLO4/PLO5 cash.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { HorseMind } from './HorseMind.js';
import { drainFires, enableBrainTelemetry } from './BrainTelemetry.js';
import {
  aggressiveBettorPressure,
  decayAndAdd,
  exploitHandIncrements,
  freshExploitCounters,
  maniacRaiseWidth,
  type ExploitCounters,
} from './HorseOpponentExploit.js';
import {
  clearDecisionHud,
  HUD_PACKET_VERSION,
  installDecisionHud,
} from './opponentHud/OpponentHud.js';
import { HUD_PROFILE_VERSION } from './opponentHud/OpponentHudProfile.js';
import {
  omahaPresumptionEvidenceOf,
  omahaPresumptionVerdict,
} from './HorseOmahaPresumptionMeasured.js';

const OPP = '50000000-0000-4000-8000-0000000005a1';

function packet(family: 'plo4' | 'plo5', opps: number, raises: number) {
  return {
    v: HUD_PACKET_VERSION,
    pv: HUD_PROFILE_VERSION,
    family,
    pri: {},
    opp: {
      [OPP]: {
        hands: opps,
        eff: { 'pf.pfr': [opps, raises], 'pf.vpip': [opps, Math.round(opps * 0.7)] },
        rc: {},
      },
    },
  };
}

/** a worker row of `hands` hands, raising preflop on `raiseEvery`-th hand (decayed exactly as live) */
function workerRow(hands: number, raiseShare: number): ExploitCounters {
  const c = freshExploitCounters();
  const raise = exploitHandIncrements([{ userId: OPP, action: 'raise', stage: 'preflop' }]).get(
    OPP
  )!;
  const call = exploitHandIncrements([{ userId: OPP, action: 'call', stage: 'preflop' }]).get(OPP)!;
  let acc = 0;
  for (let n = 0; n < hands; n++) {
    acc += raiseShare;
    if (acc >= 1) {
      acc -= 1;
      decayAndAdd(c, raise);
    } else decayAndAdd(c, call);
  }
  return c;
}

function readWith(on: boolean, variant = 'plo4', scope: 'omaha:hu' | 'omaha:short' = 'omaha:hu') {
  HorseMind.setDecisionScope(scope, variant, 'cash');
  HorseMind.setDecisionReadOptions(on ? { omahaPresumptionReadsHisRecord: true } : {});
  return HorseMind.opponentRead(OPP);
}

afterEach(() => {
  clearDecisionHud();
  HorseMind.setDecisionScope(null);
  HorseMind.reset();
});

describe('the verdict (pure)', () => {
  it('a measured maniac keeps the presumption; an ordinary raiser and a player with no record do not', () => {
    const maniac = omahaPresumptionVerdict('plo4', omahaPresumptionEvidenceOf([50, 30], null))!;
    expect(maniac.keep).toBe(true);
    const ordinary = omahaPresumptionVerdict('plo4', omahaPresumptionEvidenceOf([189, 37], null))!;
    expect(ordinary.keep).toBe(false);
    expect(ordinary.maniacProbability).toBeLessThan(0.01);
    const none = omahaPresumptionVerdict('plo4', omahaPresumptionEvidenceOf(null, null))!;
    expect(none.keep).toBe(false);
    expect(none.evidence.source).toBe('none');
    expect(none.maniacProbability).toBeGreaterThan(0.2);
    // WooWoo-like PLO5 record (0.62 over 334 hands)
    expect(
      omahaPresumptionVerdict('plo5', omahaPresumptionEvidenceOf([334, 207], null))!.keep
    ).toBe(true);
    // other games: no verdict (the caller keeps the presumption)
    expect(omahaPresumptionVerdict('plo6', omahaPresumptionEvidenceOf([189, 37], null))).toBeNull();
  });

  it('the two sources are never added: the larger one answers', () => {
    expect(omahaPresumptionEvidenceOf([200, 40], { hits: 30, opps: 40 })).toEqual({
      hits: 40,
      opps: 200,
      source: 'lifetime',
    });
    expect(omahaPresumptionEvidenceOf([10, 1], { hits: 30, opps: 40 })).toEqual({
      hits: 30,
      opps: 40,
      source: 'worker',
    });
  });
});

describe('through HorseMind.opponentRead', () => {
  it('off: an ordinary raiser with a long lifetime record is still presumed a maniac (the defect)', () => {
    installDecisionHud(packet('plo4', 189, 37));
    const read = readWith(false);
    expect(read?.presumed).toBe(true);
    expect(aggressiveBettorPressure(read)).not.toBeNull();
  });

  it('on: his lifetime record withholds the presumption, receipted', () => {
    enableBrainTelemetry();
    drainFires();
    installDecisionHud(packet('plo4', 189, 37));
    const read = readWith(true);
    expect(read?.presumed === true).toBe(false);
    expect(maniacRaiseWidth(read)).toBeNull();
    expect(aggressiveBettorPressure(read)).toBeNull();
    const fires = drainFires();
    expect(fires.some((f) => f.feature === 'omaha_presumption_measured_withheld')).toBe(true);
    expect(fires.some((f) => f.feature === 'plo_opponent_presumed_aggressive')).toBe(false);
  });

  it('on: a player with no record anywhere is read at the people prior: no presumption', () => {
    const read = readWith(true);
    expect(read?.presumed === true).toBe(false);
    expect(aggressiveBettorPressure(read)).toBeNull();
  });

  it('on: a simulated maniac (lifetime 50 hands at 0.60) keeps the presumed read and the pressure play', () => {
    installDecisionHud(packet('plo4', 50, 30));
    const off = readWith(false);
    HorseMind.setDecisionScope(null);
    installDecisionHud(packet('plo4', 50, 30));
    const on = readWith(true);
    expect(on).toEqual(off);
    expect(aggressiveBettorPressure(on)).not.toBeNull();
  });

  it("on, no packet: the worker's counters over every table size answer (short-handed maniac read at a heads-up table)", () => {
    HorseMind.importDurableOpponentProfiles([
      {
        user_id: OPP,
        variant: 'plo4',
        mode: 'cash',
        size: 'short',
        observed_hands: 60,
        initialized: true,
        counters: workerRow(60, 0.65),
      },
    ]);
    const on = readWith(true);
    expect(aggressiveBettorPressure(on)).not.toBeNull();
    HorseMind.reset();
    HorseMind.importDurableOpponentProfiles([
      {
        user_id: OPP,
        variant: 'plo4',
        mode: 'cash',
        size: 'short',
        observed_hands: 60,
        initialized: true,
        counters: workerRow(60, 0.15),
      },
    ]);
    const tight = readWith(true);
    expect(aggressiveBettorPressure(tight)).toBeNull();
  });

  it('PLO6 and hold’em reads are untouched with the option on', () => {
    installDecisionHud(packet('plo4', 189, 37));
    const off = readWith(false, 'plo6');
    HorseMind.setDecisionScope(null);
    const on = readWith(true, 'plo6');
    expect(on).toEqual(off);
  });

  it('the decide option reaches the read options only postflop, PLO4/PLO5 cash, as === true', () => {
    const src = readFileSync(resolve(__dirname, 'HorseLogic.ts'), 'utf8');
    const i = src.indexOf('...(opts.omahaPresumptionReadsHisRecord === true &&');
    expect(i).toBeGreaterThan(0);
    // the spread ends at its own empty-object fallback
    const block = src.slice(i, src.indexOf(': {}),', i));
    expect(block).toContain("!== 'preflop'");
    expect(block).toContain("=== 'plo4'");
    expect(block).toContain("=== 'plo5'");
    expect(block).toContain('tournament');
  });
});
