/**
 * LAW (omahaObservedManiacBetIsPricedOnHisOwnRecord, PLO lead-21 worker maniac21 2026-12-17; owner rule 8): the first
 * wager of a heads-up PLO4/PLO5 cash turn or river by a bettor who is an observed maniac raiser on his OWN record is
 * priced on his own measured numbers, both ways, and on nothing else.
 *  1. It moves the price both ways (not vacuous): against a record that bets nearly every river and shows weak hands
 *     a fold becomes a call; against a record that bets rarely and shows strong hands a call becomes a fold; never a
 *     raise.
 *  2. Scope: no memory of him (unknown, or the shared presumption) = the option-off decision; fewer than 40 lifetime
 *     hands = the option-off decision and the thin-record receipt; a raise = no read at all.
 *  3. Preflop width alone buys nothing: an observed maniac whose record holds no bet of his own is priced exactly as
 *     people (the option-off decision).
 *  4. Identity: the same spot with the same record decides the same whether the bettor is marked a Horse or a
 *     person, listed or not in humanUserIds, or re-keyed to another id; the option's sources read no identity input.
 *  5. The arithmetic: a chain above 1 raises the share, below 1 lowers it; shown wagers are read only where his
 *     72-hour cell is empty and can raise the share no further than his frequency evidence does.
 * The repository's identity laws (anOmahaRuleNeverKeysOnPersonVsHorse, anOmahaFacingBetPriceNeverKeysOnIdentity) are
 * untouched and bind this option like every other.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { enableBrainTelemetry } from './BrainTelemetry.js';
import {
  OBSERVED_MANIAC_BET_MIN_HANDS,
  observedManiacStatOf,
  observedManiacWagersOf,
  omahaObservedManiacBetScale,
} from './HorseOmahaObservedManiacBet.js';
import {
  BASE,
  BLUFFER,
  ON,
  VALUE_BETTOR,
  decideSpot,
  useHud,
} from './anObservedManiacBetIsPricedOnHisOwnRecord.test-support.js';
import {
  clearDecisionHud,
  HUD_PACKET_VERSION,
  installDecisionHud,
} from './opponentHud/OpponentHud.js';
import { HUD_PROFILE_VERSION } from './opponentHud/OpponentHudProfile.js';

useHud({
  install: installDecisionHud,
  clear: clearDecisionHud,
  packetVersion: HUD_PACKET_VERSION,
  profileVersion: HUD_PROFILE_VERSION,
});

const HOLES = ['QhJd4c5s2d', 'Kc9d4c5s2d', '8h8c4c5s2d', 'KsQd4c5s2d', 'AhKd4c5s2d', 'JhJc4c5s2d'];
const BETS = [30, 40, 60];
const V2 = '20000000-0000-4000-8000-0000000000b2';

describe('LAW: an observed maniac bet is priced on his own record', () => {
  enableBrainTelemetry();

  it('moves the price both ways and never raises', () => {
    let foldToCall = 0;
    let callToFold = 0;
    for (const hole of HOLES)
      for (const bet of BETS) {
        const off = decideSpot(hole, bet, BASE, { maniac: true, hud: BLUFFER });
        expect(off.fires.some((f) => f.includes('observed_maniac'))).toBe(false);
        const bluffer = decideSpot(hole, bet, ON, { maniac: true, hud: BLUFFER });
        const value = decideSpot(hole, bet, ON, { maniac: true, hud: VALUE_BETTOR });
        for (const d of [bluffer, value]) {
          expect(d.fires).toContain('omaha_observed_maniac_bet_priced');
          for (const a of d.actions) expect(['fold', 'call']).toContain(a);
        }
        expect(bluffer.fires).toContain('omaha_observed_maniac_bet_share_raised');
        expect(value.fires).toContain('omaha_observed_maniac_bet_share_lowered');
        // a share that rises never removes a call; a share that falls never adds one
        if (off.actions.every((a) => a === 'call'))
          expect(bluffer.actions.every((a) => a === 'call')).toBe(true);
        if (off.actions.every((a) => a === 'fold'))
          expect(value.actions.every((a) => a === 'fold')).toBe(true);
        // the per-hand receipt names the change exactly where the option changed the decision
        for (const d of [bluffer, value]) {
          const changed = d.actions.some((a, i) => a !== off.actions[i]);
          expect(d.fires.includes('omaha_observed_maniac_bet_changed'), `${hole} ${bet}`).toBe(
            changed
          );
        }
        if (off.actions.every((a) => a === 'fold') && bluffer.actions.every((a) => a === 'call'))
          foldToCall++;
        if (off.actions.every((a) => a === 'call') && value.actions.every((a) => a === 'fold'))
          callToFold++;
      }
    expect(foldToCall).toBeGreaterThan(0);
    expect(callToFold).toBeGreaterThan(0);
  }, 600_000);

  it('acts only against a bettor whose own record meets the detector, with a record that is not thin, on a first wager', () => {
    for (const hole of HOLES)
      for (const bet of BETS) {
        const off = decideSpot(hole, bet, BASE, { maniac: false, hud: BLUFFER });
        // unknown bettor (no memory of his own: the shared presumption at most)
        const unknown = decideSpot(hole, bet, ON, { maniac: false, hud: BLUFFER });
        expect(unknown.text).toEqual(off.text);
        // thin record
        const offM = decideSpot(hole, bet, BASE, { maniac: true, hud: BLUFFER });
        const thin = decideSpot(hole, bet, ON, {
          maniac: true,
          hud: { ...BLUFFER, hands: OBSERVED_MANIAC_BET_MIN_HANDS - 1 },
        });
        expect(thin.actions).toEqual(offM.actions);
        expect(thin.fires).toContain('omaha_observed_maniac_bet_thin_record');
        expect(thin.fires).not.toContain('omaha_observed_maniac_bet_priced');
        // no HUD packet entry at all is a thin record too
        const none = decideSpot(hole, bet, ON, { maniac: true, hud: null });
        expect(none.actions).toEqual(offM.actions);
        expect(none.fires).not.toContain('omaha_observed_maniac_bet_priced');
      }
    // a raise is never read
    for (const hole of HOLES)
      for (const bet of [60, 90, 140]) {
        const off = decideSpot(hole, bet, BASE, { maniac: true, hud: BLUFFER, raise: true });
        const on = decideSpot(hole, bet, ON, { maniac: true, hud: BLUFFER, raise: true });
        expect(on.text).toEqual(off.text);
      }
  }, 600_000);

  it('preflop width alone buys nothing: no bet record of his own, the option-off decision', () => {
    const blank = { hands: 300, riverBet: [0, 0], riverShown: [0, 0], flopCbet: [0, 0] } as never;
    for (const hole of HOLES)
      for (const bet of BETS) {
        const off = decideSpot(hole, bet, BASE, { maniac: true, hud: blank });
        const on = decideSpot(hole, bet, ON, { maniac: true, hud: blank });
        expect(on.actions).toEqual(off.actions);
        expect(on.fires).not.toContain('omaha_observed_maniac_bet_share_raised');
        expect(on.fires).not.toContain('omaha_observed_maniac_bet_share_lowered');
      }
  }, 600_000);

  it('decides the same for every marking of the bettor', () => {
    let compared = 0;
    for (const hud of [BLUFFER, VALUE_BETTOR])
      for (const hole of HOLES)
        for (const bet of BETS) {
          const markings = (
            [
              [undefined, true, false],
              [undefined, false, true],
              [undefined, false, false],
              [undefined, true, true],
              [V2, true, false],
              [V2, false, true],
            ] as const
          ).map(
            ([villain, horse, listed]) =>
              decideSpot(hole, bet, ON, {
                maniac: true,
                hud,
                ...(villain ? { villain } : {}),
                villainIsHorse: horse,
                humanUserIds: listed ? [villain ?? '10000000-0000-4000-8000-0000000000a1'] : [],
              }).text
          );
          for (const m of markings.slice(1)) expect(m).toEqual(markings[0]);
          compared++;
        }
    expect(compared).toBe(36);
  }, 600_000);

  it('the option sources read no identity input', () => {
    const strip = (src: string): string =>
      src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
    const BANNED = [
      'omahaOpponentKindOf',
      'is_horse',
      'isHorse',
      'humanUserIds',
      'username',
      'origin',
    ];
    const mod = strip(readFileSync(join(__dirname, 'HorseOmahaObservedManiacBet.ts'), 'utf8'));
    const logic = strip(readFileSync(join(__dirname, 'HorseLogic.ts'), 'utf8'));
    const at = logic.indexOf('function omahaObservedManiacBetScaleOf(');
    expect(at).toBeGreaterThan(0);
    const helper = logic.slice(at, logic.indexOf('function omahaFacingBetEvCount(', at));
    expect(helper.length).toBeGreaterThan(800);
    for (const b of BANNED)
      for (const [name, src] of [
        ['the module', mod],
        ['the helper', helper],
      ] as const)
        expect(src.includes(b), `${name} reads ${b}`).toBe(false);
  });

  it('the arithmetic', () => {
    const base = { hands: 300, share0: 0.4, cellShown: 0, shown: null };
    const up = omahaObservedManiacBetScale({ ...base, streets: [{ own: 0.9, people: 0.6 }] })!;
    expect(up.chain).toBeCloseTo(1.5, 9);
    expect(up.share).toBeCloseTo(1 - 0.6 / 1.5, 9);
    expect(up.scale).toBeGreaterThan(1);
    const down = omahaObservedManiacBetScale({ ...base, streets: [{ own: 0.3, people: 0.6 }] })!;
    expect(down.share).toBe(0);
    const same = omahaObservedManiacBetScale({ ...base, streets: [{ own: 0.6, people: 0.6 }] })!;
    expect(same.scale).toBeCloseTo(1, 9);
    // thin, unreadable, no street
    expect(
      omahaObservedManiacBetScale({ ...base, hands: 39, streets: [{ own: 0.9, people: 0.6 }] })
    ).toBeNull();
    expect(omahaObservedManiacBetScale({ ...base, streets: [] })).toBeNull();
    expect(
      omahaObservedManiacBetScale({ ...base, streets: [{ own: null, people: 0.6 }] })
    ).toBeNull();
    // shown wagers: weak hands raise the share no further than the chain does; strong hands lower it freely
    const weak = { n: 40, strong: 0, people: 0.5 };
    const capped = omahaObservedManiacBetScale({
      ...base,
      streets: [{ own: 0.6, people: 0.6 }],
      shown: weak,
    })!;
    expect(capped.shownRatio).toBe(1);
    const strong = omahaObservedManiacBetScale({
      ...base,
      streets: [{ own: 0.6, people: 0.6 }],
      shown: { n: 40, strong: 40, people: 0.5 },
    })!;
    expect(strong.shownRatio).toBeLessThan(0.5);
    // his 72-hour cell already holds shown bets: the lifetime shown wagers are not read a second time
    const cell = omahaObservedManiacBetScale({
      ...base,
      cellShown: 3,
      streets: [{ own: 0.9, people: 0.6 }],
      shown: { n: 40, strong: 40, people: 0.5 },
    })!;
    expect(cell.shownRatio).toBe(1);
    // the streets of the hand he bet first, and the statistic of each
    const w = observedManiacWagersOf(
      [
        { stage: 'preflop', seat: 1, action: 'raise' },
        { stage: 'flop', seat: 1, action: 'bet' },
        { stage: 'turn', seat: 2, action: 'bet' },
        { stage: 'river', seat: 1, action: 'bet' },
      ],
      1,
      'river'
    );
    expect(w).toEqual([
      { street: 'flop', continued: true },
      { street: 'river', continued: false },
    ]);
    expect(observedManiacStatOf('plo4', w[0]!).stat).toBe('f.cbet');
    expect(observedManiacStatOf('plo4', w[1]!).stat).toBe('r.betCk');
  });
});
