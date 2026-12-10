/**
 * LAW: THE LIFETIME READ REACHES THE PRICED READERS (2026-12-09, PLO lead-16 worker hud-decides-v2; root cause
 * docs/horse-root-causes.d/the-lifetime-read-reached-one-reader-of-three.md). Inside omahaOpponentLifetimeHudDecides'
 * own path (HorseMind read option opponentLifetimeHud, produced only with that option and the store option on; PLO4 /
 * PLO5 cash, flop/turn/river), every reader that prices a wager against an opponent reads the SAME record of him as
 * HorseMind.opponentRead: the Omaha EV fold model (omahaEvFoldMulOf, whose HUD_EV_FOLD_CALIBRATION was fitted on a
 * lifetime input) and the facing-bet verdict's bettor read (omahaReadConditionalOf). Before the fix both read the
 * decayed 30-hand window while opponentRead read the lifetime packet: a player with 400 lifetime hands and none in this
 * process was "measured" by the exploit read and "unknown" (null, population fold share) by the two pricing readers.
 * Off (no read option), PLO6, or no profile of him: exactly the decayed counters, as before.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { HorseMind, OMAHA_EV_FOLD_MODEL, OMAHA_EV_FOLD_PRIOR_STRENGTH } from './HorseMind.js';
import { emptyHudProfile, type OpponentHudProfile } from './opponentHud/OpponentHudProfile.js';
import { buildHudPacket, clearDecisionHud, installDecisionHud } from './opponentHud/OpponentHud.js';
import { hudExploitCounters } from './opponentHud/OpponentHudExploit.js';

const VALUE = '50000000-0000-4000-8000-0000000000d1';
const TWIN = '50000000-0000-4000-8000-0000000000d2';
const T = 1_800_000_000_000;

/** a tight, passive player who folds most of the time to a bet: 400 lifetime hands, none in this process */
function lifetime(user: string, family: 'plo4' | 'plo5'): OpponentHudProfile {
  const p = emptyHudProfile(user, family);
  p.hands = 400;
  p.wm = T;
  p.recAt = T;
  const set = (k: string, o: number, h: number) => {
    p.life[k] = [o, h];
    p.rec[k] = [o, h];
  };
  set('pf.vpip', 400, 90);
  set('pf.pfr', 400, 30);
  set('pf.open', 200, 20);
  set('pf.3bet', 150, 6);
  set('pf.f3bet', 20, 12);
  set('f.betCk', 120, 30);
  set('t.betCk', 60, 15);
  set('f.fBet', 120, 96);
  set('t.fBet', 50, 40);
  set('r.cBet', 30, 8);
  return p;
}

function inDecision<T>(
  variant: string,
  on: boolean,
  fn: () => T,
  scope: 'omaha:hu' | 'omaha:full' = 'omaha:hu'
): T {
  HorseMind.setDecisionScope(scope, variant, 'cash');
  HorseMind.setDecisionReadOptions({
    omahaEvFoldModel: true,
    ...(on ? { opponentLifetimeHud: true } : {}),
  });
  try {
    return fn();
  } finally {
    HorseMind.setDecisionScope(null);
  }
}

afterEach(() => {
  HorseMind.setDecisionScope(null);
  HorseMind.reset();
  clearDecisionHud();
});

describe('inside omahaOpponentLifetimeHudDecides every pricing reader reads the record opponentRead reads', () => {
  for (const variant of ['plo4', 'plo5'] as const) {
    it(`${variant}: the EV fold model prices his lifetime fold record (the calibration's input), not the window`, () => {
      installDecisionHud(buildHudPacket(variant, [lifetime(VALUE, variant)], {}, T, 'flop'));
      const cell = OMAHA_EV_FOLD_MODEL[variant];
      const on = inDecision(variant, true, () => HorseMind.omahaEvFoldMulOf(VALUE));
      const c = inDecision(variant, true, () => hudExploitCounters(VALUE, variant, undefined));
      expect(c).toBeDefined();
      const n = c!.foldToBetOpp;
      const k = c!.foldToBet;
      const fold =
        (k + OMAHA_EV_FOLD_PRIOR_STRENGTH * cell.population) / (n + OMAHA_EV_FOLD_PRIOR_STRENGTH);
      expect(on).toBeCloseTo((cell.foldOverMdf * fold) / cell.population, 10);
      // a player who folds 80% of his lifetime is priced above the population, not at it
      expect(on!).toBeGreaterThan(cell.foldOverMdf * 1.2);
    });

    it(`${variant}: the facing-bet bettor read is measured from his lifetime at his first decision`, () => {
      installDecisionHud(buildHudPacket(variant, [lifetime(VALUE, variant)], {}, T, 'turn'));
      const rc = inDecision(variant, true, () => HorseMind.omahaReadConditionalOf(VALUE));
      expect(rc?.measured).toBe(true);
      expect(rc?.betCheckedTo.n).toBeGreaterThan(100);
    });
  }

  it('the same history reads the same for any two opponents (one formula, no identity)', () => {
    installDecisionHud(
      buildHudPacket('plo5', [lifetime(VALUE, 'plo5'), lifetime(TWIN, 'plo5')], {}, T, 'river')
    );
    expect(inDecision('plo5', true, () => HorseMind.omahaEvFoldMulOf(VALUE))).toEqual(
      inDecision('plo5', true, () => HorseMind.omahaEvFoldMulOf(TWIN))
    );
    expect(inDecision('plo5', true, () => HorseMind.omahaReadConditionalOf(VALUE))).toEqual(
      inDecision('plo5', true, () => HorseMind.omahaReadConditionalOf(TWIN))
    );
  });

  it('off (no read option), PLO6, or no profile of him: the readers are exactly what they were', () => {
    const before = {
      fold: inDecision('plo5', false, () => HorseMind.omahaEvFoldMulOf(VALUE)),
      rc: inDecision('plo5', false, () => HorseMind.omahaReadConditionalOf(VALUE)),
      fold6: inDecision('plo6', true, () => HorseMind.omahaEvFoldMulOf(VALUE), 'omaha:full'),
      rcNoProfile: inDecision('plo5', true, () => HorseMind.omahaReadConditionalOf(TWIN)),
      foldNoProfile: inDecision('plo5', true, () => HorseMind.omahaEvFoldMulOf(TWIN)),
    };
    installDecisionHud(buildHudPacket('plo5', [lifetime(VALUE, 'plo5')], {}, T, 'flop'));
    expect(inDecision('plo5', false, () => HorseMind.omahaEvFoldMulOf(VALUE))).toEqual(before.fold);
    expect(inDecision('plo5', false, () => HorseMind.omahaReadConditionalOf(VALUE))).toEqual(
      before.rc
    );
    expect(inDecision('plo6', true, () => HorseMind.omahaEvFoldMulOf(VALUE), 'omaha:full')).toEqual(
      before.fold6
    );
    expect(inDecision('plo5', true, () => HorseMind.omahaReadConditionalOf(TWIN))).toEqual(
      before.rcNoProfile
    );
    expect(inDecision('plo5', true, () => HorseMind.omahaEvFoldMulOf(TWIN))).toEqual(
      before.foldNoProfile
    );
    // with nothing observed and the option off he is unknown to the pricing readers
    expect(before.rc).toBeNull();
    expect(before.fold).toBeCloseTo(OMAHA_EV_FOLD_MODEL.plo5.foldOverMdf, 10);
  });
});
