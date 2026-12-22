/**
 * LAW: every exit of the Horse reference evaluators names its branch, and the record says so (2026-12-22, PLO lead-24
 * worker branchrec24).
 *
 * The audit of the week to December 21 could not trace most Hold'em mistakes: the stored decision record said only
 * "reference" (or, preflop, only that the range play decided), and the reference has hundreds of exits. Now each exit
 * returns through decidedAt(code, decision) (HorseDecisionBranch.ts). This law pins:
 *  A. every return of a reference evaluator is a decidedAt call with a literal declared code; the only returns without
 *     one hand on a decision that already has its code (HANDS_ON); every declared code is used exactly once;
 *  B. decidedAt returns the object it was given, unchanged, draws nothing and records only in an open live scope;
 *  C. the record carries the last exit, its own action only when the final one differs, and closed, rounded inputs;
 *     an undeclared code and any other text are refused;
 *  D. nothing in the brain reads the note back;
 *  E. a rule after the exit that can replace the action names itself: every rule the wager_rules node runs is inside
 *     namedStep or wagerStage, or its changed answer goes to a named receipt; every later assignment of the decision in
 *     the reference node does too; every Phase 10-13 candidate that is selected is a named step (three audits of
 *     December 22 found such changes recorded as a bare `node:wager_rules`: PLO6 V58/V59 river folds, a PLO4 paired
 *     river fold, and a VPIP-floor call of a raise the range play folded).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import ts from 'typescript';
import {
  decidedAt,
  decisionBranchSoFar,
  disarmBrainTelemetryForTest,
  enableBrainTelemetry,
  namedStep,
  noteDecisionEquity,
  noteDecisionPrice,
  withBrainTelemetrySuspended,
  withDecisionFireScope,
  withSecondLookFireCapture,
} from './BrainTelemetry.js';
import { HORSE_DECISION_BRANCHES, HORSE_DECISION_STEPS } from './HorseDecisionBranch.js';
import {
  buildHorseDecisionRecordCore,
  horseDecisionRecordEntry,
  horseDecisionRecordLabel,
} from './HorseDecisionRecord.js';
import { restoreFastRandom, saveFastRandom } from './HorseEval.js';

/** The reference evaluators, per file, and the returned names that only hand on an already named decision. */
const EVALUATORS: Record<string, { functions: string[]; handsOn: Record<string, string[]> }> = {
  'HorseLogic.ts': {
    functions: ['decidePostflop', 'decidePreflopV7Glue', 'decidePreflop'],
    // the preflop intent, named by HorsePreflop, turned into a table action
    handsOn: { decidePreflopV7Glue: ['finalPreflop'] },
  },
  'HorsePreflop.ts': {
    functions: ['decidePreflopV7', 'decidePreflopV7Core'],
    // decidePreflopV7Core's intent, kept
    handsOn: { decidePreflopV7: ['out'] },
  },
};

/** What the wager_rules node may call outside a named step, and that only reads (it answers no decision). */
const NODE_READERS =
  /^(isTournamentMode|shortOpenJamPricedOnPrize|this\.legalize|riverNutsAlreadyFull|omahaPricedOwnsTurnRiverRaise|String|Number|receiptWagerRuleStage|isPostflopManiac|checkedToNonBottomBoat|checkedToOnePairAboveFlush|omahaSmallBetYieldsToSize|publicSized|omahaFacingEquityFacedFrac|omahaFacingEquityPopulationShare|omahaBetReadForDecision|omahaFacingEquityBettorShift|omahaBetReadBluffShare|omahaPeopleRiverCurve|omahaPeopleFoldLineOf|omahaRiverBetFoldRecordCurve|omahaRiverBetCheckRead|omahaPricedDeps|omahaDecisionAtMs|omahaBetReadRecencyBlendedMark|omahaBetReadWithRecency|omahaOwnRecordOf|omahaOwnRecordKeyOf|potFraction|realizationFactor|actsLastPostflop|withBrainTelemetrySuspended|hudStat|rakeDrag|dealtHorseTableSize)$/;
/** Rules that name themselves inside (their own change sites), and the one a local step wraps (onePair). */
const NAMED_INSIDE = new Set(['plo6RiverNutDiscipline', 'omahaOnePairDiscipline']);
/** Later assignments of the reference node's decision that change no action, or whose change a receipt names. */
const PLAIN_ASSIGNMENTS =
  /^(\{ \.\.\.decision, preflopReadReceipt|raisedFloorLimp\.decision$|limpOnly\.decision$|vpipFloorCallDown\(|lrLimp\.decision$|lrRaise\.decision$|this\.decidePostflop\(|\(opts\.v7Preflop \?\? v7\))/;

interface Exit {
  at: string;
  code: string | null;
}
function exits(): { exits: Exit[]; seen: string[] } {
  const out: Exit[] = [];
  const seen: string[] = [];
  for (const [file, spec] of Object.entries(EVALUATORS)) {
    const src = ts.createSourceFile(
      file,
      readFileSync(resolve(__dirname, file), 'utf8'),
      ts.ScriptTarget.Latest,
      true
    );
    const visit = (node: ts.Node): void => {
      const name =
        (ts.isFunctionDeclaration(node) || ts.isMethodDeclaration(node)) && node.body && node.name
          ? node.name.getText(src)
          : null;
      if (name === null || !spec.functions.includes(name)) {
        ts.forEachChild(node, visit);
        return;
      }
      seen.push(name);
      const walk = (n: ts.Node): void => {
        if (ts.isFunctionLike(n)) return; // a helper inside: its answer is returned by an exit of its own
        if (ts.isReturnStatement(n)) {
          const line = src.getLineAndCharacterOfPosition(n.getStart(src)).line + 1;
          const e = n.expression;
          const at = `${file}:${line} ${name}: return ${(e?.getText(src) ?? '').slice(0, 60)}`;
          const handed = e && ts.isIdentifier(e) && (spec.handsOn[name] ?? []).includes(e.text);
          if (!handed) {
            const arg =
              e && ts.isCallExpression(e) && e.expression.getText(src) === 'decidedAt'
                ? e.arguments[0]
                : undefined;
            out.push({ at, code: arg && ts.isStringLiteral(arg) ? arg.text : null });
          }
        }
        ts.forEachChild(n, walk);
      };
      ts.forEachChild((node as ts.FunctionDeclaration).body as ts.Node, walk);
    };
    visit(src);
  }
  return { exits: out, seen };
}

const fold = () => ({ action: 'fold' as const, thinkTime: 0 });
beforeEach(() => enableBrainTelemetry());
afterEach(() => disarmBrainTelemetryForTest());

describe('every reference exit names its branch', () => {
  it('A: every exit has a declared code, and every declared code is one exit', () => {
    const { exits: all, seen } = exits();
    expect(seen.sort()).toEqual(
      Object.values(EVALUATORS)
        .flatMap((s) => s.functions)
        .sort()
    );
    expect(all.length).toBeGreaterThan(300);
    // wrap the return in decidedAt('<new code>', ...) and declare the code in HorseDecisionBranch.ts
    expect(all.filter((e) => e.code === null).map((e) => e.at)).toEqual([]);
    const used = all.map((e) => e.code as string);
    expect(used.filter((c, i) => used.indexOf(c) !== i)).toEqual([]);
    expect([...used].sort()).toEqual([...HORSE_DECISION_BRANCHES].sort());
    for (const c of HORSE_DECISION_BRANCHES) {
      expect(c).toMatch(/^[plxof]\.[a-z][a-z0-9_]{2,38}$/);
      expect(horseDecisionRecordLabel(c)).toBe(c);
    }
  });

  it('B: it hands back the same object, draws nothing, and records only in an open live scope', () => {
    const before = saveFastRandom();
    const d = Object.freeze(fold());
    expect(decidedAt('f.price_fold', d)).toBe(d);
    expect(decisionBranchSoFar()).toBeUndefined();
    withDecisionFireScope(() => {
      decidedAt('p.open_raise', { a: 'raiseTo', to: 3 });
      withBrainTelemetrySuspended(() => decidedAt('f.ev_call', d));
      expect(decisionBranchSoFar()?.code).toBe('p.open_raise');
      const second = withSecondLookFireCapture(() => decidedAt('f.ev_fold', d));
      expect(second.branch.code).toBe('f.ev_fold');
      expect(decisionBranchSoFar()?.code).toBe('p.open_raise');
    });
    expect(saveFastRandom()).toEqual(before);
    restoreFastRandom(before);
  });

  it('C: the record carries the last exit and what it compared, from closed fields only', () => {
    const note = withDecisionFireScope(() => {
      noteDecisionEquity(0.412345, 'mc_reads');
      noteDecisionPrice(0.25, 0.38712, 0.28);
      decidedAt('f.value_call', { action: 'call' });
      decidedAt('f.ev_fold', fold());
      return decisionBranchSoFar();
    }).value;
    const same = buildHorseDecisionRecordCore(fold(), { branch: note });
    expect(same).toMatchObject({
      r: 'reference',
      b: 'f.ev_fold',
      in: { s: 'mc_reads', e: 0.4123, q: 0.3871, p: 0.25, n: 0.28 },
    });
    expect(same).not.toHaveProperty('ba');
    const later = buildHorseDecisionRecordCore({ action: 'call', thinkTime: 0 }, { branch: note });
    expect(later).toMatchObject({ b: 'f.ev_fold', ba: 'fold' });
    const node = { seat: 2, actionOrdinal: 7, executed: 'fold' };
    for (const bad of ['f.not_a_branch', 'AsKd', 7, null])
      expect(horseDecisionRecordEntry({ r: 'reference', b: bad, ba: 'call' }, node)).toEqual({
        o: 7,
        s: 2,
        a: 'fold',
        r: 'reference',
      });
    for (const inputs of [
      { s: 'his_cards', e: 0.5 },
      { s: 'mc_reads', e: 'AsKd' },
      { s: 'mc_reads', e: 1.2 },
      [0.5],
    ])
      expect(
        horseDecisionRecordEntry({ r: 'reference', b: 'f.ev_fold', in: inputs }, node)
      ).not.toHaveProperty('in');
    expect(
      horseDecisionRecordEntry(
        { r: 'reference', b: 'f.ev_fold', in: { s: 'mc_range', e: 0.5, n: Infinity, player: 'x' } },
        node
      )?.in
    ).toEqual({ s: 'mc_range', e: 0.5 });
  });

  it('E: a rule after the exit that replaces the action names itself', () => {
    const src = ts.createSourceFile(
      'HorseLogic.ts',
      readFileSync(resolve(__dirname, 'HorseLogic.ts'), 'utf8'),
      ts.ScriptTarget.Latest,
      true
    );
    const text = (n: ts.Node): string => n.getText(src).replace(/\s+/g, ' ');
    const where = (n: ts.Node): number =>
      src.getLineAndCharacterOfPosition(n.getStart(src)).line + 1;
    const named = new Set<string>();
    const unnamed: string[] = [];
    const seen = { nodes: 0, reference: 0 };
    const checkNode = (root: ts.Node): void => {
      seen.nodes++;
      const body = text(root);
      const walk = (n: ts.Node): void => {
        if (ts.isCallExpression(n)) {
          const f = text(n.expression);
          if (f === 'withBrainTelemetrySuspended') return; // a counterfactual: it decides nothing
          if (f === 'namedStep' || f === 'wagerStage') {
            for (const a of n.arguments) if (!ts.isArrowFunction(a)) walk(a);
            return;
          }
          if (/^(this\.)?[A-Za-z]\w*$/.test(f) && !/^note[A-Z]/.test(f) && !NODE_READERS.test(f)) {
            // a rule run bare: its answer X must reach a named receipt or a named step
            let decl: ts.Node = n;
            while (decl !== root && !ts.isVariableDeclaration(decl)) decl = decl.parent;
            const x = decl !== root && ts.isVariableDeclaration(decl) ? text(decl.name) : null;
            const reported =
              x !== null &&
              new RegExp(
                `(noteDecisionRuleReceipt|namedStep)\\([^;]*\\b${x}(\\.decision)?\\b`
              ).test(body);
            if (!reported && !NAMED_INSIDE.has(f)) unnamed.push(`${where(n)}: ${f}`);
          }
        }
        ts.forEachChild(n, walk);
      };
      walk(root);
    };
    const visit = (n: ts.Node, inDecide: boolean): void => {
      let inside = inDecide;
      if (ts.isMethodDeclaration(n)) inside = text(n.name) === 'decideInternal';
      if (ts.isCallExpression(n) && text(n.expression) === 'namedStep')
        for (const m of text(n.arguments[0]).matchAll(/'([a-z0-9_]+)'/g)) named.add(m[1]);
      if (
        inside &&
        ts.isVariableDeclaration(n) &&
        ['wagerRulesNode', 'publicSized', 'riverNoBlocker'].includes(text(n.name))
      )
        checkNode(n);
      if (
        inside &&
        ts.isCallExpression(n) &&
        text(n.expression) === 'graph.run' &&
        text(n.arguments[0]) === "'reference'"
      ) {
        const walk = (m: ts.Node): void => {
          if (
            ts.isBinaryExpression(m) &&
            m.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
            text(m.left) === 'decision'
          ) {
            seen.reference++;
            const right = text(m.right);
            if (!right.startsWith('namedStep(') && !PLAIN_ASSIGNMENTS.test(right))
              unnamed.push(`${where(m)}: decision = ${right.slice(0, 60)}`);
          }
          ts.forEachChild(m, walk);
        };
        walk(n);
      }
      ts.forEachChild(n, (m) => visit(m, inside));
    };
    visit(src, false);
    expect(seen.nodes).toBe(3);
    expect(seen.reference).toBeGreaterThan(20);
    // run the rule through namedStep('<name>', before, (d) => rule(d, ...)) and declare the name
    expect(unnamed).toEqual([]);
    expect([...named].sort()).toEqual([...HORSE_DECISION_STEPS].sort());
    for (const p of ['phase10', 'phase11', 'phase12', 'phase13'])
      expect(named).toContain(`${p}_candidate`);
    for (const c of HORSE_DECISION_STEPS)
      expect(horseDecisionRecordLabel(`step:${c}:all_in>all_in`)).not.toBeNull();
  });

  it('E: a named step returns what the rule returned and is recorded only when the action or size moved', () => {
    const call = { action: 'call' as const, amount: 5, thinkTime: 0 };
    const out = fold();
    const note = withDecisionFireScope(() => {
      decidedAt('f.ev_call', call);
      expect(namedStep('v58_plo6_river_nuts', call, () => call)).toBe(call);
      expect(namedStep('v58_plo6_river_nuts', call, () => out)).toBe(out);
      withBrainTelemetrySuspended(() => namedStep('one_pair', out, () => call));
      return decisionBranchSoFar();
    }).value;
    expect(note?.steps).toEqual([{ step: 'v58_plo6_river_nuts', before: 'call', after: 'fold' }]);
    expect(buildHorseDecisionRecordCore(out, { branch: note })).toMatchObject({
      r: 'step:v58_plo6_river_nuts',
      rt: ['step:v58_plo6_river_nuts:call>fold'],
      b: 'f.ev_call',
      ba: 'call',
    });
    expect(namedStep('one_pair', call, () => out)).toBe(out);
  });

  it('D: only the worker reads the note, after the decision is final', () => {
    const readers = (readdirSync(resolve(__dirname), { recursive: true }) as string[])
      .map((f) => f.split('\\').join('/'))
      .filter((f) => f.endsWith('.ts') && !/\.test\.ts$/.test(f))
      .filter((f) => readFileSync(resolve(__dirname, f), 'utf8').includes('decisionBranchSoFar('));
    expect(readers.sort()).toEqual(['BrainTelemetry.ts', 'horseDecision/workerRuntime.ts']);
  });
});
