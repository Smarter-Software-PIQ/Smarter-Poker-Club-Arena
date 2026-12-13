/**
 * LAW (owner rule 8; omahaBettorRecordCoversRaisesAndEveryHand, PLO lead-20 worker plo-horsebettor 2026-12-13): the
 * bettor's own record prices a bet and a raise the same whoever the bettor is.
 *  1. With the option on, the same spot with the same record gives the same decision and fires the same receipts
 *     whether the bettor is marked a Horse or a person, listed or not in humanUserIds, or renamed and re-keyed with his
 *     record moved to the new id: for a bet and for a raise, with the record in the recent store or in the every-hand
 *     layer, and whatever the action origin of the hands the record was learned from.
 *  2. The record does move the price (the law is not vacuous): a raiser who has shown only value is folded to where a
 *     raiser with no record is called, and a raiser who has shown only air is called where no record is folded to.
 *  3. The option's own sources read no identity input.
 * The repository's identity laws (anOmahaRuleNeverKeysOnPersonVsHorse, anOmahaFacingBetPriceNeverKeysOnIdentity) are
 * untouched and bind this option like every other.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { drainFires, enableBrainTelemetry } from './BrainTelemetry.js';
import { HorseLogic } from './HorseLogic.js';
import { HorseMind } from './HorseMind.js';
import { seedFastRandom } from './HorseEval.js';
import {
  omahaBetReadEveryHandBuilder,
  omahaBetReadLearn,
  omahaBetReadReset,
} from './HorseOmahaBetRead.js';
import { AIR5, SET5, bettorSpot, shownHandOf } from './HorseBettorRecord.test-support.js';

const V1 = '10000000-0000-4000-8000-00000000cr21';
const V2 = '20000000-0000-4000-8000-00000000cr22';
const NOW = Date.UTC(2026, 11, 13, 12);
const WINDOW = { sinceMs: NOW - 72 * 3_600_000, throughMs: NOW, nowMs: NOW };
const BASE = {
  omahaFacingBetEv: true,
  omahaFacingBetPriorIsPeopleMeasured: true,
  mind: true,
  telemetry: true,
};
const ON = { ...BASE, omahaBettorRecordCoversRaisesAndEveryHand: true };
const TIMING = new Set(['latencyMs', 'elapsedMs', 'simulationMs', 'policyMs']);

type Rec = 'none' | 'value' | 'air';
type Where = 'recent' | 'layer';
/** Install `villain`'s record: eight shown wagers of the kind, all value or all air, learned from hands of `origin`. */
function install(
  villain: string,
  rec: Rec,
  raise: boolean,
  where: Where,
  origin: 'player' | 'horse_policy'
): void {
  omahaBetReadReset();
  if (rec === 'none') return;
  const hands = Array.from({ length: 8 }, (_, i) =>
    shownHandOf(`h-${i}`, 'plo5', villain, rec === 'value' ? SET5 : AIR5, {
      raise,
      origin,
      atMs: NOW - 1000 * (i + 1),
    })
  );
  if (where === 'recent') for (const h of hands) omahaBetReadLearn(h);
  else {
    const b = omahaBetReadEveryHandBuilder('plo5', WINDOW)!;
    b.add(hands);
    b.commit();
  }
}
function decide(s: ReturnType<typeof bettorSpot>, opts: Record<string, unknown>) {
  const out: string[] = [];
  for (let seed = 1; seed <= 3; seed++) {
    seedFastRandom(seed * 7919 + 21);
    HorseMind.reset();
    drainFires();
    const d = HorseLogic.decide(s.hero, s.gs as never, 'balanced', {}, opts as never);
    const fires = drainFires()
      .filter((f) => /omaha_(bettor_record|people_prior|facing_bet_ev)/.test(f.feature))
      .map((f) => `${f.feature}:${f.fires}`)
      .sort();
    out.push(JSON.stringify([d, fires], (k, v) => (TIMING.has(k) ? 0 : v)));
  }
  return out;
}
const actions = (xs: string[]): string[] =>
  xs.map((x) => (JSON.parse(x) as [{ action: string }])[0].action);
/** The same decision text with the bettor's id and name blanked (a renamed bettor differs only there). */
const blank = (xs: string[], villain: string): string[] =>
  xs.map((x) =>
    x
      .split(villain)
      .join('V')
      .split(`v-${villain.slice(-4)}`)
      .join('v')
  );

const HOLES = ['QhJd4c5s2d', 'Kc9d4c5s2d', '8h8c4c5s2d', 'KsQd4c5s2d'];

afterEach(() => {
  omahaBetReadReset();
});

describe('LAW: the bettor record prices the same whoever the bettor is', () => {
  enableBrainTelemetry();

  it('the same spot with the same record decides the same for every marking of the bettor', () => {
    let compared = 0;
    for (const raise of [false, true])
      for (const where of ['recent', 'layer'] as const)
        for (const rec of ['value', 'air'] as const)
          for (const hole of HOLES)
            for (const bet of raise ? [60, 140] : [40, 60]) {
              const markings: string[][] = [];
              for (const [villain, horse, listed, origin] of [
                [V1, true, false, 'horse_policy'],
                [V1, false, true, 'player'],
                [V1, false, false, 'horse_policy'],
                [V1, true, true, 'player'],
                [V2, true, false, 'player'],
                [V2, false, true, 'horse_policy'],
              ] as const) {
                install(villain, rec, raise, where, origin);
                const s = bettorSpot('plo5', hole, bet, {
                  raise,
                  villain,
                  villainIsHorse: horse,
                  ...(listed ? { humanUserIds: [villain] } : { humanUserIds: [] }),
                });
                markings.push(blank(decide(s, ON), villain));
              }
              for (const m of markings.slice(1))
                expect(m, `${raise ? 'raise' : 'bet'} ${where} ${rec} ${hole} ${bet}`).toEqual(
                  markings[0]
                );
              compared++;
            }
    expect(compared).toBe(64);
  }, 600_000);

  it('the record moves the raise price both ways (the law is not vacuous)', () => {
    let foldedToValue = 0;
    let calledAir = 0;
    let raiseRead = 0;
    let empty = 0;
    for (const hole of HOLES)
      for (const bet of [60, 90, 140]) {
        const spot = bettorSpot('plo5', hole, bet, { raise: true, villainIsHorse: true });
        install(V1, 'none', true, 'recent', 'player');
        const none = decide(spot, ON);
        expect(actions(none)).toEqual(actions(decide(spot, BASE)));
        if (none.some((x) => x.includes('omaha_bettor_record_cell_empty'))) empty++;
        install(V1, 'value', true, 'recent', 'horse_policy');
        const value = decide(spot, ON);
        // off: the same record changes nothing (a raise reads no record without the option)
        expect(actions(decide(spot, BASE))).toEqual(actions(none));
        install(V1, 'air', true, 'recent', 'horse_policy');
        const air = decide(spot, ON);
        if (value.some((x) => x.includes('omaha_bettor_record_raise_read'))) raiseRead++;
        if (actions(none).every((a) => a === 'call') && actions(value).every((a) => a === 'fold'))
          foldedToValue++;
        if (actions(none).every((a) => a === 'fold') && actions(air).every((a) => a === 'call'))
          calledAir++;
      }
    expect(foldedToValue).toBeGreaterThan(0);
    expect(calledAir).toBeGreaterThan(0);
    expect(raiseRead).toBeGreaterThan(0);
    expect(empty).toBeGreaterThan(0);
  }, 600_000);

  it('the option sources read no identity input', () => {
    const strip = (src: string): string =>
      src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
    const BANNED = ['omahaOpponentKindOf', 'is_horse', 'isHorse', 'humanUserIds', 'username'];
    for (const f of [
      'HorseBettorRecordEveryHand.ts',
      '../services/HorseBettorRecordEveryHandStore.ts',
    ]) {
      const src = strip(readFileSync(join(__dirname, f), 'utf8'));
      for (const b of BANNED) expect(src.includes(b), `${f} reads ${b}`).toBe(false);
    }
    // the option's blocks in the shared files: every line that names the option, and the every-hand layer's section
    const logic = strip(readFileSync(join(__dirname, 'HorseLogic.ts'), 'utf8'));
    const at = logic.indexOf(
      'opts.omahaBettorRecordCoversRaisesAndEveryHand === true &&\n      !bettorRecordFrameOpen'
    );
    expect(at).toBeGreaterThan(0);
    const frame = logic.slice(
      at,
      logic.indexOf('if (opts.omahaBlanketRowsOffInPlo45Cash === true', at)
    );
    expect(frame.length).toBeGreaterThan(500);
    const read = strip(readFileSync(join(__dirname, 'HorseOmahaBetRead.ts'), 'utf8'));
    const a = read.indexOf('export const OMAHA_BET_READ_EVERY_HAND_GAMES');
    const layer = read.slice(a, read.indexOf('const sumCell', a));
    expect(layer.length).toBeGreaterThan(1500);
    for (const b of [...BANNED, '.horse', 'HORSE_ORIGINS', 'origin'])
      for (const [name, src] of [
        ['the decide frame', frame],
        ['the every-hand layer', layer],
      ] as const)
        expect(src.includes(b), `${name} reads ${b}`).toBe(false);
  });
});
