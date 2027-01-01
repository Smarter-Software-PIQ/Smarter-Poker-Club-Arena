/**
 * LAW: A PRICE THAT READS THE PLAYER IS NOT OVERTURNED BY ONE THAT DOES NOT (2026-12-27, PLO/NLH lane worker gate28;
 * option holdemTournamentAllInPriceKeepsTheOpponentReadCall, read === true, default OFF; HorseStepOrder.ts).
 *
 * Owner's match of Dec 27: where the maniac call-down priced the call of his re-jam on HIS measured raising width,
 * the all-in call price, which runs later and reads nothing about the player, folded it again.
 *  1. STRUCTURE (source law over HorseLogic.ts): every rule that runs after a read-priced rule in the reference
 *     pipeline is listed in HorseStepOrder.MAY_FOLLOW_A_READ_PRICE with a reason, or is itself read-priced; a rule
 *     listed KEPT is wrapped by its keeper at its call site. A new rule placed there fails until it is listed.
 *  2. BEHAVIOUR (through HorseLogic.decide): RED with the option off (the read's call is folded again), GREEN on.
 *  1b. STORED TRAILS: no rule whose verdict says it cannot fold (CANNOT, STANDS) ended a call, a raise or an all-in in a
 *     fold in the recorded decisions counted in docs/horse-later-rule-stored-trails.json (written by
 *     scripts/ops/horse-later-rule-trails.mjs from records on disk). On 2026-12-28 one such verdict was wrong.
 *  3. THE COUNTER: namedStep counts a rule outside the set changing a read-priced decision.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { HORSE_DECISION_STEPS } from './HorseDecisionBranch.js';
import {
  LATER_RULES_UNEXAMINED_CEILING,
  LATER_RULE_VERDICT,
  LATER_UNWRAPPED_RULES,
  LATER_WAGER_STAGES,
  MAY_FOLLOW_A_READ_PRICE,
  OPPONENT_READ_PRICED_STEPS,
  READ_PRICE_CHANGED_RECEIPT,
  READ_PRICE_KEEPERS,
  overturnsAReadPrice,
} from './HorseStepOrder.js';
import { HorseLogic, receiptWagerRuleStage } from './HorseLogic.js';
import { HorseMind } from './HorseMind.js';
import { seedFastRandom } from './HorseEval.js';
import {
  drainFires,
  enableBrainTelemetry,
  namedStep,
  withDecisionFireScope,
} from './BrainTelemetry.js';
import { raiser } from './maniacReadGrid.test-support.js';
import {
  BASE_DECISION_TIME_MS,
  BASE_MODS,
  BASE_STYLE,
  buildSpot,
  type Act,
} from './AHoldemTournamentAllInCallIsPriced.fixtures.js';

const SOURCE = readFileSync(fileURLToPath(new URL('./HorseLogic.ts', import.meta.url)), 'utf8');
/** every namedStep call site of HorseLogic.ts in source order: [step, the text of the call] */
function sites(): Array<[string, string]> {
  const out: Array<[string, string]> = [];
  const re = /namedStep\(/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(SOURCE))) {
    let depth = 0;
    let i = m.index + m[0].length - 1;
    for (; i < SOURCE.length; i++) {
      if (SOURCE[i] === '(') depth++;
      else if (SOURCE[i] === ')' && --depth === 0) break;
    }
    const text = SOURCE.slice(m.index, i + 1);
    const name = /namedStep\(\s*'([a-z0-9_]+)'/.exec(text);
    if (name) out.push([name[1], text]);
  }
  return out;
}

describe('1. structure: the order of prices is on record', () => {
  const all = sites();
  const firstRead = all.findIndex(([s]) => OPPONENT_READ_PRICED_STEPS.has(s as never));
  it('the pipeline is found and the read-priced rules are real steps', () => {
    expect(all.length).toBeGreaterThan(40);
    expect(firstRead).toBeGreaterThan(0);
    for (const s of OPPONENT_READ_PRICED_STEPS) {
      expect(HORSE_DECISION_STEPS).toContain(s);
      expect(
        all.some(([name]) => name === s),
        s
      ).toBe(true);
    }
  });
  it('every rule after a read-priced rule is listed with a reason, or is read-priced itself', () => {
    const later = new Set(
      all
        .slice(firstRead + 1)
        .map(([s]) => s)
        .filter((s) => !OPPONENT_READ_PRICED_STEPS.has(s as never))
    );
    const listed = new Set(Object.keys(MAY_FOLLOW_A_READ_PRICE));
    expect(
      [...later].filter((s) => !listed.has(s)).sort(),
      'unlisted rules after a read price'
    ).toEqual([]);
    expect(
      [...listed].filter((s) => !later.has(s)).sort(),
      'listed rules that are not there'
    ).toEqual([]);
    for (const [s, reason] of Object.entries(MAY_FOLLOW_A_READ_PRICE)) {
      expect(HORSE_DECISION_STEPS, s).toContain(s);
      expect(String(reason).length, s).toBeGreaterThan(40);
    }
  });
  it('every wager stage (HorseLogic wagerStage) is listed too, and every listed rule says its verdict and what was read for it', () => {
    const stages = new Set(
      [...SOURCE.matchAll(/\bwagerStage\(\s*'([a-z0-9_]+)'/g)].map((m) => m[1])
    );
    expect(stages.size).toBeGreaterThan(10);
    expect(Object.keys(LATER_WAGER_STAGES).sort()).toEqual([...stages].sort());
    const listed = [
      ...Object.entries(MAY_FOLLOW_A_READ_PRICE),
      ...Object.entries(LATER_WAGER_STAGES),
      ...Object.entries(LATER_UNWRAPPED_RULES),
    ];
    for (const [s, reason] of listed) expect(reason, s).toMatch(LATER_RULE_VERDICT);
    // UNEXAMINED is an honest word, and its number may only fall: lower the ceiling with it
    expect(listed.filter(([, r]) => /^UNEXAMINED/.test(String(r))).length).toBe(
      LATER_RULES_UNEXAMINED_CEILING
    );
    expect(LATER_RULES_UNEXAMINED_CEILING).toBeLessThanOrEqual(17);
    // THE ALARM COMES BACK AT 0: while a rule is OPEN or UNEXAMINED the overturn counter may rightly fire, so the
    // post-cutover audit does not ask it to read 0. When none is left, it must (MUST_READ_ZERO_ONCE_ON).
    const open = listed.filter(([, r]) => /^(UNEXAMINED|OPEN)/.test(String(r))).length;
    const audit = readFileSync(
      fileURLToPath(new URL('../../../scripts/ops/post-cutover-audit-lib.mjs', import.meta.url)),
      'utf8'
    );
    expect(audit.includes(`feature: '${READ_PRICE_CHANGED_RECEIPT}'`), `${open} open`).toBe(
      open === 0
    );
  });
  it('a step name is a literal, or every value its expression can take is a listed step (lead-28, 2026-12-28)', () => {
    const computed = [...SOURCE.matchAll(/\bnamedStep\(([^,]+),/g)]
      .map((m) => m[1].trim())
      .filter((name) => !/^'[a-z0-9_]+'$/.test(name));
    for (const expression of computed) {
      // only a choice between literals: `flag ? 'a' : 'b'`; a variable or a template could be anything
      const m = /^\w+ \? '([a-z0-9_]+)' : '([a-z0-9_]+)'$/.exec(expression);
      expect(
        m,
        `a step name that is neither a literal nor a choice of literals: ${expression}`
      ).not.toBeNull();
      for (const value of [m![1], m![2]]) {
        expect(HORSE_DECISION_STEPS, value).toContain(value);
        expect(Object.values(LATER_UNWRAPPED_RULES).join(' '), value).toContain(value);
      }
    }
    expect(computed.length).toBe(1);
    for (const rule of Object.keys(LATER_UNWRAPPED_RULES))
      expect(SOURCE, rule).toMatch(new RegExp(`= ${rule}\\(`));
  });
  it('a rule listed KEPT is wrapped by its keeper at its call site, and only such a rule says KEPT', () => {
    for (const [s, keeper] of Object.entries(READ_PRICE_KEEPERS)) {
      const at = all.filter(([name]) => name === s);
      expect(at.length, s).toBe(1);
      expect(at[0][1], s).toContain(`${keeper}(`);
      expect(MAY_FOLLOW_A_READ_PRICE[s as never], s).toMatch(/^KEPT: /);
    }
    for (const [s, reason] of Object.entries(MAY_FOLLOW_A_READ_PRICE))
      if (/^KEPT/.test(String(reason))) expect(READ_PRICE_KEEPERS[s as never], s).toBeDefined();
  });
  it('the counter rule', () => {
    expect(overturnsAReadPrice('maniac_call_down', 'holdem_all_in_call')).toBe(true);
    expect(overturnsAReadPrice('maniac_call_down', 'holdem_tournament_opponent_jam_rate')).toBe(
      false
    );
    expect(overturnsAReadPrice('holdem_all_in_call', 'holdem_raise_defence')).toBe(false);
    expect(overturnsAReadPrice(undefined, 'holdem_all_in_call')).toBe(false);
  });
});

describe('the live counter sees the wager stages (gate3, 2026-12-28)', () => {
  const count = (step: string, stage: string, stageOut: string): number => {
    enableBrainTelemetry();
    drainFires();
    withDecisionFireScope(() => {
      const call = namedStep(step as never, { action: 'fold' }, () => ({ action: 'call' }));
      receiptWagerRuleStage(true, stage, call as never, () => ({ action: stageOut }) as never);
    });
    return drainFires().find((r) => r.feature === READ_PRICE_CHANGED_RECEIPT)?.fires ?? 0;
  };
  it('a stage that reads nothing and folds the call is counted; an unexamined and an open one too; one that reads him, a raise and a kept call are not', () => {
    const blind = 'omaha_reraised_pot_fold';
    expect(count('maniac_call_down', blind, 'fold')).toBe(1);
    expect(count('maniac_call_down', blind, 'raise')).toBe(0);
    expect(count('maniac_call_down', blind, 'call')).toBe(0);
    expect(count('holdem_all_in_call', blind, 'fold')).toBe(0);
    expect(count('maniac_call_down', 'omaha_facing_bet_ev', 'fold')).toBe(1);
    expect(count('maniac_call_down', 'paired_board_fold', 'fold')).toBe(1);
    expect(count('maniac_call_down', 'holdem_premium_aggression', 'fold')).toBe(0);
  });
});

/** Receipts that carry their own name: the listed rule they speak for, or why no read-priced rule can stand before them. */
const RECEIPT_SPEAKS_FOR: Readonly<Record<string, string>> = {
  holdemTournamentAllInCallIsPriced: 'holdem_all_in_call',
  holdem_tournament_hu_open_not_raised_small_fold: 'holdem_tournament_hu_open_not_raised_small',
  omaha_mw_river_people_prior_changed: 'omaha_facing_bet_ev',
  omaha_people_prior_changed: 'omaha_facing_bet_ev',
  omaha_river_non_nut_raise_fold_restored: 'omahaRiverNutRaiseOnly',
  omaha_turn_line_prior_changed: 'omaha_facing_bet_ev',
  v58_plo6_river_nuts: 'plo6RiverNutDiscipline',
  v59_plo6_river_unpaired_nuts: 'plo6RiverNutDiscipline',
  v81_river_set_big_bet_fold: 'omaha_big_bet_call_fold',
  vpip_floor_limp_raised_fold: 'vpipFloorLimpFoldsToARaiseStep',
};
const BEFORE_THE_READ_PRICED_RULES: ReadonlySet<string> = new Set([
  // both inside the preflop exit (decidePreflopV7Glue), which answers before the first read-priced rule runs
  'cashDefenceTrimColdCalls',
  'vpip_floor_by_limp',
]);
/** The rules that folded in the stored trails though their verdict says they cannot, and the names nobody placed. */
function contradictedByTheTrails(
  folds: Readonly<Record<string, unknown>>,
  verdicts: Readonly<Record<string, string | undefined>>
): string[] {
  return Object.keys(folds).filter((name) => {
    if (BEFORE_THE_READ_PRICED_RULES.has(name)) return false;
    const verdict = verdicts[RECEIPT_SPEAKS_FOR[name] ?? name];
    return verdict === undefined || /^(CANNOT|STANDS)/.test(verdict);
  });
}
describe('LAW: a verdict that says a rule cannot fold is checked against the stored trails', () => {
  const stored = JSON.parse(
    readFileSync(
      fileURLToPath(new URL('../../../docs/horse-later-rule-stored-trails.json', import.meta.url)),
      'utf8'
    )
  ) as { decisions: number; folds: Record<string, Record<string, number>> };
  const verdicts = {
    ...MAY_FOLLOW_A_READ_PRICE,
    ...LATER_WAGER_STAGES,
    ...LATER_UNWRAPPED_RULES,
  } as Readonly<Record<string, string | undefined>>;
  it('no rule marked CANNOT or STANDS folded in play, and every rule that folded is placed', () => {
    expect(stored.decisions).toBeGreaterThan(100000);
    expect(Object.keys(stored.folds).length).toBeGreaterThan(5);
    expect(contradictedByTheTrails(stored.folds, verdicts)).toEqual([]);
  });
  it('it would have caught the wrong verdict of 2026-12-28, and it catches a rule nobody listed', () => {
    const wrong = { ...verdicts, omaha_own_bet_rules: 'CANNOT: a call is returned as given.' };
    expect(contradictedByTheTrails(stored.folds, wrong)).toEqual(['omaha_own_bet_rules']);
    expect(contradictedByTheTrails({ a_rule_nobody_listed: { call: 1 } }, verdicts)).toEqual([
      'a_rule_nobody_listed',
    ]);
  });
});

const H = '00000000-0000-4000-8066-000000000001';
const V = '00000000-0000-4000-8066-000000000002';
function spot(heroCards: string, stackBB: number) {
  const preflop: readonly Act[] = [
    [1, 'raise', 220],
    [2, 'all_in', 0],
  ];
  const built = buildSpot({
    bb: 100,
    seats: [1, 2],
    dealer: 1,
    hero: 1,
    heroCards,
    stacks: { 1: stackBB * 100, 2: stackBB * 100 },
    streets: { preflop },
    playersLeft: 2,
    spotsPaid: 1,
  });
  for (const a of (built.gs.actionHistory ?? []) as unknown as Array<Record<string, unknown>>)
    a.isFullRaise = a.action === 'raise' || a.action === 'all_in';
  return built;
}
/** his read: he raised every one of `hands` hands heads-up (the shared short memory's row, tournament) */
function know(hands: number): void {
  HorseMind.reset();
  if (!(hands > 0)) return;
  let n = 0;
  for (let i = 0; i < hands; i++) n = n * Math.pow(0.5, 1 / 30) + 1;
  const counters = raiser({
    hands: n,
    pfr: 1,
    rfi: 1,
    rfiShare: 0.5,
    threeBetOpp: n / 2,
    threeBet: n / 2,
  });
  counters.fThreeBetOpp = Math.min(n / 2, 6);
  counters.fThreeBet = counters.fThreeBetOpp;
  HorseMind.importDurableOpponentProfiles([
    {
      user_id: V,
      variant: 'nlh',
      mode: 'tournament',
      size: 'hu',
      observed_hands: Math.round(n),
      initialized: true,
      public_memory_domain: { version: 1, speed: 'table', ante: 'none' },
      counters,
    } as never,
  ]);
}
const LIVE = {
  holdemTournamentAllInCallIsPriced: true,
  holdemManiacSampleGate: true,
  opponentReadIsNotWithheldOnAHandCount: true,
};
function ask(s: ReturnType<typeof spot>, hands: number, opts: Record<string, unknown>) {
  know(hands);
  seedFastRandom(1);
  enableBrainTelemetry();
  drainFires();
  const d = HorseLogic.decide(
    structuredClone(s.player),
    structuredClone(s.gs),
    BASE_STYLE as never,
    BASE_MODS as never,
    { decisionTimeMs: BASE_DECISION_TIME_MS, telemetry: true, ...opts } as never
  );
  const fires = Object.fromEntries(drainFires().map((r) => [r.feature, r.fires]));
  HorseMind.setDecisionScope(null);
  return { action: d.action, fires };
}
const HANDS = ['Ad3c', 'Kd9c', 'QdTc', 'Ad8c', 'Kd3d', '9d8c', 'Qd4d', 'Jd9d', 'Kd5c', 'Ac2d'];
const calls = (a: string) => a === 'call' || a === 'all_in';

describe('2. behaviour: the call priced on his own read stands at the all-in call price', () => {
  afterEach(() => {
    HorseMind.reset();
    HorseMind.setDecisionScope(null);
  });
  it('RED off / GREEN on: read engaged, his re-jam: the read calls, the all-in price folds it again; on, the call stands', () => {
    let kept = 0;
    for (const cardsText of HANDS)
      for (const depth of [13, 16]) {
        const s = spot(cardsText, depth);
        const off = ask(s, 12, LIVE);
        const on = ask(s, 12, {
          ...LIVE,
          holdemTournamentAllInPriceKeepsTheOpponentReadCall: true,
        });
        const id = `${cardsText} ${depth}bb`;
        if (process.env.G28_DEBUG)
          console.info(
            id,
            off.action,
            on.action,
            JSON.stringify(
              Object.fromEntries(
                Object.entries(off.fires).filter(([k]) =>
                  /maniac|all_in|read_price|nash|chart|v38|v58|price/.test(k)
                )
              )
            )
          );
        if (on.action !== off.action) {
          // the ONLY change the option makes: a fold becomes the read's call
          expect(off.action, id).toBe('fold');
          expect(calls(on.action), id).toBe(true);
          expect(off.fires[READ_PRICE_CHANGED_RECEIPT] ?? 0, id).toBeGreaterThan(0);
          expect(on.fires.opponent_read_call_kept_over_all_in_price ?? 0, id).toBe(1);
          expect(on.fires[READ_PRICE_CHANGED_RECEIPT] ?? 0, id).toBe(0);
          kept++;
        } else {
          expect(on.fires.opponent_read_call_kept_over_all_in_price ?? 0, id).toBe(0);
        }
      }
    // the fault exists on the old order: at least one priced call was folded again and now stands
    expect(kept).toBeGreaterThan(0);
  }, 300_000);
  it('a fold the read itself priced stays a fold (the option only keeps a call the read made)', () => {
    for (const cardsText of ['7d2c', '8d3c']) {
      const s = spot(cardsText, 16);
      const off = ask(s, 12, LIVE);
      const on = ask(s, 12, { ...LIVE, holdemTournamentAllInPriceKeepsTheOpponentReadCall: true });
      expect(off.action, cardsText).toBe('fold');
      expect(on.action, cardsText).toBe('fold');
      expect(on.fires.opponent_read_call_kept_over_all_in_price ?? 0).toBe(0);
    }
  }, 300_000);
  it('no read of his own, no change: an unknown player, and a player under the credibility test', () => {
    for (const hands of [0, 3])
      for (const cardsText of HANDS) {
        const s = spot(cardsText, 12);
        const off = ask(s, hands, LIVE);
        const on = ask(s, hands, {
          ...LIVE,
          holdemTournamentAllInPriceKeepsTheOpponentReadCall: true,
        });
        expect(on.action, `${cardsText} ${hands}`).toBe(off.action);
        expect(on.fires.opponent_read_call_kept_over_all_in_price ?? 0).toBe(0);
      }
  }, 300_000);
  it('off equals absent and a truthy non-boolean', () => {
    for (const cardsText of HANDS.slice(0, 4)) {
      const s = spot(cardsText, 12);
      const base = ask(s, 12, LIVE).action;
      expect(
        ask(s, 12, { ...LIVE, holdemTournamentAllInPriceKeepsTheOpponentReadCall: false }).action
      ).toBe(base);
      expect(
        ask(s, 12, { ...LIVE, holdemTournamentAllInPriceKeepsTheOpponentReadCall: 'yes' }).action
      ).toBe(base);
    }
  }, 300_000);
});
