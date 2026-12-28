/**
 * LAW: IN OMAHA HIGH CASH THE FACING-BET VALUE RULE DOES NOT FOLD A CALL THE HORSE'S OWN BAR MADE AT A TINY PRICE (the
 * cash half of the guard of 2026-12-27; plain repair, no new option; PLO lane workers hetiny28 and hetiny3 for lead-28,
 * 2026-12-28; docs/horse-root-causes.d/the-value-rule-has-no-size-bucket-for-a-tiny-bet.md).
 *
 * Hand 63190585 (Dec 22, PLO4 cash): a 164 big-blind river pot, a bet priced 3.6%, the Horse's estimate 7.2%, its bar
 * cleared at 5.0%: folded by the value rule.
 *
 * ONE OPPONENT ONLY: with two or more still in the value rule decides as before. Hand 63630269 (PLO5 cash, live
 * 2026-12-28, the last chips at 14.0% against two players) and two more recorded three-way folds stay with it.
 *
 * Recorded public nodes, the deciding Horse's own cards, no names or ids; decided with opponent memory ON (empty), as
 * live Horses play, and OFF, with the value rule on as in production.
 */
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import {
  replayAt,
  replayProfiles,
  stateAt,
  type ComplaintFixture,
} from './HorseComplaintReplay.js';
import { HorseMind } from './HorseMind.js';
import { tokenCallBarCallStandsInOmahaCash } from './HorseTokenCallPrice.js';

/** The rules of these hands that are ON in production (switch rows of 2026-12-27). */
const LIVE = {
  omahaFacingBetEv: true,
  omahaCheapCallEquityIsNodeKeyed: true,
  omahaPairedBoardFoldRespectsPrice: true,
};
type Recorded = ComplaintFixture & { node: number };
const FIXTURES = JSON.parse(
  readFileSync(
    new URL('./anOmahaCashTinyBetCallIsNotFoldedByTheValueRule.fixture.json', import.meta.url),
    'utf8'
  )
) as Record<string, Recorded>;
/** Not a tiny price for a tiny part of the stack: the value rule decides it, as before. */
const DEAR = '63136631';
/** Three players in the pot: the value rule prices the field and decides. */
const MULTIWAY = ['63630269', '62972221', '63142810'];
const HANDS = Object.keys(FIXTURES).filter((h) => h !== DEAR && !MULTIWAY.includes(h));
const SEEDS = Array.from({ length: 20 }, (_, i) => i + 1);

function kinds(hand: string, opts: Record<string, unknown>, mutate?: (fx: Recorded) => void) {
  const fx = structuredClone(FIXTURES[hand]);
  mutate?.(fx);
  const st = stateAt(fx, fx.actions.find((a) => a.ord === fx.node)!);
  const live = replayProfiles(st.pn.mode).find((p) => p.live)!;
  return replayAt(st, live, SEEDS, { ...LIVE, ...opts }).actions;
}
const continues = (k: Partial<Record<string, number>>) => (k.call ?? 0) + (k.all_in ?? 0);
/** The Horse's stack made five times the bet, so the call costs a fifth of it and is not all in. */
const fifthOfTheStack = (fx: Recorded) => {
  const node = fx.actions.find((a) => a.ord === fx.node)!;
  const pn = node.publicNode as unknown as {
    seats: number[][];
    toCall: number;
    maxRaiseTo?: number;
  };
  const seat = pn.seats.find((s) => s[0] === node.seat)!;
  seat[1] = pn.toCall * 5;
  if (pn.maxRaiseTo !== undefined) pn.maxRaiseTo = seat[1] + seat[2];
};

describe.each([
  ['on', true],
  ['off', false],
] as const)('Omaha cash, opponent memory %s', (_name, mind) => {
  afterEach(() => HorseMind.reset());

  it('law 1: every recorded fold is the call on every seed', () => {
    expect(HANDS).toEqual(['63117909', '63190585']);
    for (const hand of HANDS) {
      const k = kinds(hand, { mind });
      expect([hand, k, continues(k)]).toEqual([hand, k, SEEDS.length]);
    }
  }, 600_000);

  it('law 2: control: with the tiny-price rule off every one is the recorded fold', () => {
    for (const hand of HANDS)
      expect([hand, kinds(hand, { mind, tokenCallPrice: false })]).toEqual([
        hand,
        { fold: SEEDS.length },
      ]);
  }, 600_000);

  it('law 2b: with two or more opponents still in the value rule decides, with the tiny-price rule on or off', () => {
    for (const hand of MULTIWAY)
      expect([hand, kinds(hand, { mind }), kinds(hand, { mind, tokenCallPrice: false })]).toEqual([
        hand,
        { fold: SEEDS.length },
        { fold: SEEDS.length },
      ]);
  }, 600_000);

  it('law 3: a call for a fifth of the stack, or at a real price, is decided by the value rule as before', () => {
    for (const hand of HANDS)
      expect([hand, kinds(hand, { mind }, fifthOfTheStack)]).toEqual([
        hand,
        kinds(hand, { mind, tokenCallPrice: false }, fifthOfTheStack),
      ]);
    expect(kinds(DEAR, { mind })).toEqual({ fold: SEEDS.length });
    expect(continues(kinds(DEAR, { mind, omahaFacingBetEv: false }))).toBe(SEEDS.length);
  }, 600_000);
});

describe('where the guard applies', () => {
  it('law 4: Omaha high cash, one ordinary board, under 0.15 of the pot and of the stack, or all in under 0.15', () => {
    const base = {
      enabled: true,
      isOmaha: true,
      isHiLo: false,
      tournament: false,
      multiBoard: false,
      bombPot: false,
      potOdds: 0.0359,
      toCall: 5.9,
      stack: 93.1,
      opponentsIn: 1,
    };
    const stands = (x: Partial<typeof base>) =>
      tokenCallBarCallStandsInOmahaCash({ ...base, ...x });
    expect(stands({})).toBe(true); // 63190585
    expect(stands({ potOdds: 0.1398, toCall: 216.5, stack: 149 })).toBe(true); // all in
    expect(stands({ opponentsIn: 2 })).toBe(false);
    expect(stands({ opponentsIn: 0 })).toBe(false);
    expect(stands({ enabled: false })).toBe(false);
    expect(stands({ isOmaha: false })).toBe(false);
    expect(stands({ isHiLo: true })).toBe(false);
    expect(stands({ tournament: true })).toBe(false);
    expect(stands({ multiBoard: true })).toBe(false);
    expect(stands({ bombPot: true })).toBe(false);
    expect(stands({ potOdds: 0.15 })).toBe(false);
    expect(stands({ stack: 39 })).toBe(false); // 15.1% of the stack
  });
});

describe('the guard in the source', () => {
  const source = (file: string) => readFileSync(new URL(file, import.meta.url), 'utf8');
  const LOGIC = source('./HorseLogic.ts');
  const at = LOGIC.indexOf('function omahaFacingBetEvRule(');
  const rule = LOGIC.slice(at, LOGIC.indexOf('\n}\n', at));

  it('law 5: it reads the one token line, is asked at one place, and is handed the price, the call and the stack', () => {
    const token = source('./HorseTokenCallPrice.ts');
    const fn = token.indexOf('export function tokenCallBarCallStandsInOmahaCash(');
    expect(fn).toBeGreaterThan(0);
    expect(token.slice(fn, token.indexOf('\n}\n', fn))).toContain(
      'return tokenCallIsATokenOfPotAndStack('
    );
    expect(LOGIC.split('tokenCallBarCallStandsInOmahaCash(').length - 1).toBe(1);
    expect(rule).toContain('tokenCallBarCallStandsInOmahaCash(barCallScope)');
    const scope = rule.slice(rule.indexOf('const barCallScope = {'));
    for (const field of ['potOdds: verdict.price', 'toCall,', 'stack,', 'opponentsIn: '])
      expect(scope.slice(0, scope.indexOf('};'))).toContain(field);
  });

  it('law 6: it is asked before any option behind the verdict writes a receipt: a kept call is never recorded as a change', () => {
    const verdictRead = rule.indexOf('const { spot, verdict } = ev;');
    const asked = rule.indexOf('tokenCallBarCallStandsInOmahaCash(barCallScope)');
    expect(verdictRead).toBeGreaterThan(0);
    expect(asked).toBeGreaterThan(verdictRead);
    expect(rule.slice(verdictRead, asked)).not.toMatch(/noteFire\(|noteDecisionRuleReceipt\(/);
    expect(rule.slice(asked)).toMatch(/noteFire\(/);
  });
});
