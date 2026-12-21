/**
 * LAW (dead24, 2026-12-21): two Horse options that can change the same decision at the same node act in an order the
 * repository declares, and that declaration is read from the source, so it cannot go stale.
 *
 * Root cause: docs/horse-root-causes.d/an-option-can-be-on-and-do-nothing.md. omahaRiverBluffIsPricedOnRangeAdvantage
 * stayed ON for 18 days without changing a decision, because omahaRiverBluffIsPricedOnPeopleFolds (ON Dec 3) turns
 * the same river check into the same bet earlier in the decision chain. No file said which of the two acts first,
 * so neither the switch tool nor the guard replay could know that switching one off wakes the other.
 *
 * docs/horse-option-preemption.json: `chains` is generated (server/scripts/gen-horse-option-preemption.ts) and must
 * equal what the source says now; a step holding two or more options must have its order declared (`sameStepOrder`,
 * with the reason); a declared pre-emption (`preemptions`) must agree with the source's order.
 */
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  PREEMPTION_RECORD,
  type PreemptionRecord,
  decisionChains,
  orderOf,
  receiptCallsOf,
  recordProblems,
  sourceChains,
  stepId,
} from '../testing/horseOptionDecisionChains.js';

const ROOT = resolve(__dirname, '..', '..', '..');
const record = (): PreemptionRecord =>
  JSON.parse(readFileSync(join(ROOT, PREEMPTION_RECORD), 'utf8')) as PreemptionRecord;
const live = sourceChains(ROOT);
const readSource = (f: string): string | null => {
  try {
    return readFileSync(join(ROOT, f), 'utf8');
  } catch {
    return null;
  }
};

const OWNER: Record<string, string> = {
  first_rule_bet: 'optFirst',
  second_rule_bet: 'optSecond',
  kind_value: 'optValue',
  kind_math: 'optMath',
  leg_recency: 'optRecency',
  late_rule_bet: 'optLate',
  self_a: 'optSelfA',
  self_b: 'optSelfB',
  legs_x: 'optLegX',
  legs_y: 'optLegY',
};
const own = (k: string): string | null => OWNER[k] ?? null;

const FIXTURE = `
function decideFixture(d0, opts) {
  const a = firstRule(d0, opts);
  if (a.changed) noteDecisionRuleReceipt('first_rule_bet', d0, a.decision);
  const open = openingRule(a.decision, opts);
  if (open.kind === 'value') noteDecisionRuleReceipt('kind_value', a.decision, open.decision);
  else noteDecisionRuleReceipt('kind_math', a.decision, open.decision);
  if (open.recencyChanged) noteDecisionRuleReceipt('leg_recency', open.offDecision, open.decision);
  const prevDecision = open.decision;
  const late = lateRule(prevDecision, opts);
  noteDecisionRuleReceipt('late_rule_bet', prevDecision, late.decision);
  return late.decision;
}
function reassigned(decision) {
  decision = ruleA(decision);
  noteDecisionRuleReceipt('self_a', decision, decision);
  decision = ruleB(decision);
  noteDecisionRuleReceipt('self_b', decision, decision);
  noteDecisionRuleReceipt('legs_x', null, decision);
  noteDecisionRuleReceipt('legs_y', { action: 'fold' }, decision);
  noteDecisionRuleReceipt(someKey, null, decision);
}
`;

describe('the chain reader (fixture source)', () => {
  const { calls, dynamic } = receiptCallsOf('fixture.ts', FIXTURE);
  const chains = decisionChains(calls, own);
  it('reads every literal receipt call and counts a forwarded key apart', () => {
    expect(calls.map((c) => c.key)).toEqual([
      'first_rule_bet',
      'kind_value',
      'kind_math',
      'leg_recency',
      'late_rule_bet',
      'self_a',
      'self_b',
      'legs_x',
      'legs_y',
    ]);
    expect(dynamic).toBe(1);
  });
  it('threads rules through their decisions, resolving a plain alias, and keeps kinds and legs of one rule in one step', () => {
    const c = chains.find((x) => x.steps.some((s) => s.options.includes('optFirst')))!;
    expect(c.steps.map((s) => s.options)).toEqual([
      ['optFirst'],
      ['optValue', 'optMath', 'optRecency'],
      ['optLate'],
    ]);
    expect(orderOf(chains, {}, 'optFirst', 'optLate')).toBe(-1);
    expect(orderOf(chains, {}, 'optLate', 'optMath')).toBe(1);
    expect(orderOf(chains, {}, 'optValue', 'optMath')).toBe(0);
    expect(
      orderOf(
        chains,
        { [stepId(c, c.steps[1]!)]: { order: ['optMath', 'optValue', 'optRecency'] } },
        'optMath',
        'optValue'
      )
    ).toBe(-1);
  });
  it('orders a reassigned decision variable by source, and gathers the legs that pass no off-decision into one step of their own', () => {
    const c = chains.find((x) => x.steps.some((s) => s.options.includes('optSelfA')))!;
    expect(c.steps.map((s) => s.options)).toEqual([['optSelfA'], ['optSelfB']]);
    const legs = chains.find((x) => x.steps.some((s) => s.options.includes('optLegX')))!;
    expect(legs.steps.map((s) => s.options)).toEqual([['optLegX', 'optLegY']]);
  });
  it('fails a record whose multi-option step has no declared order, and one whose pre-emption runs against the source', () => {
    const base: PreemptionRecord = {
      schema: 'horse-option-preemption/v1',
      generatedBy: '',
      chains,
      sameStepOrder: {},
      preemptions: [],
    };
    expect(recordProblems(base, chains).some((p) => /no order is declared/.test(p))).toBe(true);
    const declared = Object.fromEntries(
      chains.flatMap((c) =>
        c.steps
          .filter((s) => s.options.length > 1)
          .map((s) => [
            stepId(c, s),
            { order: s.options, why: 'fixture: the order of the fixture rule' },
          ])
      )
    );
    expect(recordProblems({ ...base, sameStepOrder: declared }, chains)).toEqual([]);
    const backwards = {
      ...base,
      sameStepOrder: declared,
      preemptions: [
        {
          first: 'optLate',
          then: 'optFirst',
          spot: 'x',
          full: true,
          evidence: 'e',
          measuredAt: 'd',
        },
      ],
    };
    expect(recordProblems(backwards, chains).some((p) => /other way round/.test(p))).toBe(true);
    // a declared deferral holds only while the later rule still stands aside in its own function
    const SRC =
      'function laterRule(d, opts) {\n  if (firstAnswers(opts) !== null) return d;\n  return d;\n}\n';
    const site = {
      file: 'f.ts',
      function: 'laterRule',
      text: 'if (firstAnswers(opts) !== null) return d;',
    };
    const defers = {
      ...base,
      sameStepOrder: declared,
      preemptions: [
        {
          first: 'optFirst',
          then: 'optLate',
          spot: 'x',
          full: true,
          evidence: 'e',
          measuredAt: 'd',
          how: 'defers' as const,
          site,
        },
      ],
    };
    expect(recordProblems(defers, chains, () => SRC)).toEqual([]);
    expect(
      recordProblems(defers, chains, () => SRC.replace('!== null', '=== undefined')).some((p) =>
        /no longer stands aside/.test(p)
      )
    ).toBe(true);
    expect(
      recordProblems(defers, chains, () => 'const x = 1;').some((p) =>
        /no function laterRule/.test(p)
      )
    ).toBe(true);
    // a new option inserted into the chain: the committed chains no longer equal the source's
    const moved = decisionChains(
      receiptCallsOf('fixture.ts', FIXTURE.replace("'late_rule_bet'", "'second_rule_bet'")).calls,
      own
    );
    expect(
      recordProblems({ ...base, sameStepOrder: declared }, moved).some((p) =>
        /differ from the source/.test(p)
      )
    ).toBe(true);
  });
});

describe('docs/horse-option-preemption.json against the engine source', () => {
  it('reads the engine receipt calls (a reader that finds nothing would pass every check)', () => {
    expect(live.calls).toBeGreaterThan(100);
    expect(live.chains.length).toBeGreaterThan(3);
  });
  it('is exactly what the source says, every multi-option step declares its order, every pre-emption agrees with the source', () => {
    expect(recordProblems(record(), live.chains, readSource)).toEqual([]);
  });
  it('knows the case that started it: people-folds acts before the range option on the heads-up river check', () => {
    expect(
      orderOf(
        live.chains,
        record().sameStepOrder,
        'omahaRiverBluffIsPricedOnPeopleFolds',
        'omahaRiverBluffIsPricedOnRangeAdvantage'
      )
    ).toBe(-1);
    expect(
      record().preemptions.some(
        (e) =>
          e.first === 'omahaRiverBluffIsPricedOnPeopleFolds' &&
          e.then === 'omahaRiverBluffIsPricedOnRangeAdvantage' &&
          e.full
      )
    ).toBe(true);
  });
});
