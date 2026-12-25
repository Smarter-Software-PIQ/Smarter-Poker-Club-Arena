/**
 * HORSE OPTIONS THAT CHANGE THE SAME DECISION: THE ORDER THEY ACT IN, READ FROM SOURCE (dead24, 2026-12-21).
 *
 * WHY. omahaRiverBluffIsPricedOnRangeAdvantage was ON from Nov 27 and changed no decision after Dec 3 4:22 PM, when
 * omahaRiverBluffIsPricedOnPeopleFolds went ON: both turn the same heads-up river check into a bet, people-folds sits
 * earlier in the same decision chain, so the range option never saw a check again. Nothing said so for 18 days: the
 * switch count read "78 on", the guard replay turned people-folds off and saw the range option make the same bet
 * (so "changed by people-folds" was undercounted), and the switch tool would have woken the range option on a table
 * fitted Nov 19-26 if people-folds were ever switched off.
 * Record: docs/horse-root-causes.d/an-option-can-be-on-and-do-nothing.md
 *
 * WHAT. In the engine a decision is threaded through the option rules one after another: each rule takes the decision
 * the rule before it left and records its change with noteDecisionRuleReceipt('<receipt>', before, after). This
 * module reads those calls from the source text (TypeScript syntax tree, never a regular expression over code) and
 * links them into DECISION CHAINS: a step whose `before` is another step's `after` comes after it. Calls that share
 * one `after` are the legs of one rule (one STEP: e.g. omahaRiverOpeningBetRule's value / people-folds / blockers
 * kinds). Each receipt maps to its option through the per-hand receipt map (HAND_OPTION_RULE_RECEIPTS) or, failing
 * that, the acted-receipt table (scripts/ops/horse-option-acted-receipts.json, keys owned by exactly one option).
 *
 * The generated part of docs/horse-option-preemption.json is `chains`; the law
 * (server/src/engine/aHorseOptionsOnOneDecisionDeclareTheirOrder.law.test.ts) regenerates it and fails when the
 * committed file differs, when a step holds two or more options without a declared order inside the step
 * (`sameStepOrder`), and when a declared pre-emption (`preemptions`) names an order the source does not have.
 *
 * Measurement and tooling only: no decision reads this module or the record.
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

import ts from 'typescript';

import { HAND_OPTION_RULE_RECEIPTS } from '../engine/HorseHandOptionReceipts.js';

export interface ReceiptCall {
  file: string;
  fn: string;
  key: string;
  before: string;
  after: string;
  line: number;
}

export interface ChainStep {
  receipts: string[];
  options: string[];
}

export interface DecisionChain {
  id: string;
  file: string;
  steps: ChainStep[];
}

const RECEIPT_FN = 'noteDecisionRuleReceipt';

/** The expression's text with whitespace, a trailing non-null `!` and wrapping parentheses removed. */
export function normaliseExpr(text: string): string {
  let t = text.replace(/\s+/g, '');
  for (;;) {
    const before = t;
    if (t.endsWith('!')) t = t.slice(0, -1);
    if (t.startsWith('(') && t.endsWith(')')) t = t.slice(1, -1);
    if (t === before) return t;
  }
}

function isAliasExpr(e: ts.Expression): boolean {
  let x: ts.Expression = e;
  while (ts.isParenthesizedExpression(x) || ts.isNonNullExpression(x)) x = x.expression;
  if (ts.isIdentifier(x)) return true;
  if (ts.isPropertyAccessExpression(x)) return isAliasExpr(x.expression);
  return false;
}

/**
 * Every noteDecisionRuleReceipt('<literal>', before, after) call in one source file, with `before` and `after`
 * resolved through the plain `const a = b` / `const a = b.c` aliases of the function they are in. A call whose key
 * is not a string literal (a helper that forwards a key) is skipped: it is counted in `dynamic`.
 */
export function receiptCallsOf(
  file: string,
  text: string
): { calls: ReceiptCall[]; dynamic: number } {
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const calls: ReceiptCall[] = [];
  let dynamic = 0;
  const visit = (n: ts.Node, fn: { name: string; aliases: Map<string, string> } | null): void => {
    let here = fn;
    if (ts.isFunctionLike(n) && (n as ts.FunctionLikeDeclaration).body) {
      const decl = n as ts.FunctionLikeDeclaration;
      const line = sf.getLineAndCharacterOfPosition(decl.getStart()).line + 1;
      const name = decl.name
        ? decl.name.getText(sf)
        : fn
          ? `${fn.name}>arrow`
          : `<anonymous@${line}>`;
      here = { name, aliases: new Map() };
    }
    if (
      here &&
      ts.isVariableDeclaration(n) &&
      ts.isIdentifier(n.name) &&
      n.initializer &&
      isAliasExpr(n.initializer)
    )
      here.aliases.set(n.name.text, normaliseExpr(n.initializer.getText(sf)));
    if (
      ts.isCallExpression(n) &&
      n.expression.getText(sf) === RECEIPT_FN &&
      n.arguments.length >= 3
    ) {
      const k = n.arguments[0]!;
      if (ts.isStringLiteral(k) || ts.isNoSubstitutionTemplateLiteral(k)) {
        const resolve = (t: string): string => {
          let cur = normaliseExpr(t);
          for (let i = 0; i < 8; i++) {
            const head = /^[A-Za-z_$][\w$]*/.exec(cur)?.[0];
            const a = head ? here?.aliases.get(head) : undefined;
            if (!head || a === undefined || a === cur) break;
            cur = a + cur.slice(head.length);
          }
          return cur;
        };
        calls.push({
          file,
          fn: here?.name ?? '<module>',
          key: k.text,
          before: resolve(n.arguments[1]!.getText(sf)),
          after: resolve(n.arguments[2]!.getText(sf)),
          line: sf.getLineAndCharacterOfPosition(n.getStart()).line + 1,
        });
      } else dynamic++;
    }
    ts.forEachChild(n, (c) => visit(c, here));
  };
  visit(sf, null);
  return { calls, dynamic };
}

const PATH = /^[A-Za-z_$][\w$]*(\.[A-Za-z_$][\w$]*)*$/;
const baseOf = (e: string): string => e.split('.')[0]!;
const LITERAL_WORDS = new Set(['null', 'undefined', 'true', 'false', 'this']);

/**
 * The decision chains of a set of receipt calls, function by function.
 *
 * STEPS. Calls with the same `before` and `after` are the kinds of one rule (one step). A call whose `before` is a
 * property of the same object as its `after` (opening.offDecision -> opening.decision) is a leg of the step that
 * produced that `after`. A call whose `before` is no variable path (null, a literal, a conditional: the rule computed
 * its option-off answer itself) is a leg of the step that all such calls with the same `after` form together. A call
 * on a reassigned variable (before and after the same text: `decision -> decision`) is a step of its own.
 * LINKS. A step whose `before` is a variable path follows the latest earlier step (source order) that left that
 * variable as its `after` (the first later one when none is earlier). Every connected group of steps is one chain,
 * ordered along its links with source order breaking ties. Only chains on which two or more distinct options act are
 * returned. `optionOf` maps a receipt key to its option, or null (the step stays as a link and lists no option).
 */
export function decisionChains(
  calls: readonly ReceiptCall[],
  optionOf: (key: string) => string | null
): DecisionChain[] {
  const byFn = new Map<string, ReceiptCall[]>();
  for (const c of calls) {
    const k = `${c.file}\u0000${c.fn}`;
    const list = byFn.get(k) ?? [];
    list.push(c);
    byFn.set(k, list);
  }
  const out: DecisionChain[] = [];
  const usedIds = new Set<string>();
  for (const list of byFn.values()) {
    type Step = {
      key: string;
      after: string;
      before: string | null;
      calls: ReceiptCall[];
      line: number;
    };
    const steps: Step[] = [];
    const byKey = new Map<string, Step>();
    const sorted = [...list].sort((x, y) => x.line - y.line || (x.key < y.key ? -1 : 1));
    const legs: ReceiptCall[] = [];
    for (const c of sorted) {
      const path = PATH.test(c.before) && !LITERAL_WORDS.has(c.before);
      if (
        path &&
        c.before !== c.after &&
        baseOf(c.before) === baseOf(c.after) &&
        c.before.includes('.')
      ) {
        legs.push(c);
        continue;
      }
      const key = !path
        ? `legs|${c.after}`
        : c.before === c.after
          ? `self|${c.after}|${c.line}`
          : `${c.before}|${c.after}`;
      let st = byKey.get(key);
      if (!st) {
        st = { key, after: c.after, before: path ? c.before : null, calls: [], line: c.line };
        byKey.set(key, st);
        steps.push(st);
      }
      st.calls.push(c);
    }
    for (const c of legs) {
      // the step that produced this after, made before the leg (else the first one)
      const owner =
        [...steps].reverse().find((st) => st.after === c.after && st.line <= c.line) ??
        steps.find((st) => st.after === c.after);
      if (owner) owner.calls.push(c);
      else {
        const st: Step = {
          key: `leg|${c.after}|${c.line}`,
          after: c.after,
          before: c.before,
          calls: [c],
          line: c.line,
        };
        steps.push(st);
      }
    }
    steps.sort((x, y) => x.line - y.line);
    const prevOf = new Map<Step, Step>();
    for (const st of steps) {
      if (st.before === null) continue;
      const earlier = [...steps]
        .reverse()
        .find((o) => o !== st && o.after === st.before && o.line < st.line);
      const any = earlier ?? steps.find((o) => o !== st && o.after === st.before);
      if (any) prevOf.set(st, any);
    }
    // connected groups
    const parent = new Map<Step, Step>(steps.map((x) => [x, x]));
    const find = (x: Step): Step => {
      let r = x;
      while (parent.get(r) !== r) r = parent.get(r)!;
      return r;
    };
    for (const [b, a] of prevOf) parent.set(find(b), find(a));
    const groups = new Map<Step, Step[]>();
    for (const st of steps) groups.set(find(st), [...(groups.get(find(st)) ?? []), st]);
    for (const members of groups.values()) {
      const kids = new Map<Step, Step[]>();
      for (const m of members) {
        const p = prevOf.get(m);
        if (p) kids.set(p, [...(kids.get(p) ?? []), m]);
      }
      const ordered: Step[] = [];
      const ready = members.filter((m) => !prevOf.has(m));
      while (ready.length) {
        ready.sort((x, y) => x.line - y.line);
        const m = ready.shift()!;
        ordered.push(m);
        for (const k of kids.get(m) ?? []) ready.push(k);
      }
      for (const m of members) if (!ordered.includes(m)) ordered.push(m);
      const chainSteps: ChainStep[] = ordered.map((st) => {
        const receipts = [
          ...new Set([...st.calls].sort((x, y) => x.line - y.line).map((c) => c.key)),
        ];
        const options: string[] = [];
        for (const r of receipts) {
          const o = optionOf(r);
          if (o && !options.includes(o)) options.push(o);
        }
        return { receipts, options };
      });
      const distinct = new Set(chainSteps.flatMap((x) => x.options));
      if (distinct.size < 2) continue;
      const first = ordered[0]!.calls[0]!;
      let id = `${first.file}#${chainSteps[0]!.receipts[0]}`;
      for (let n = 2; usedIds.has(id); n++) id = `${first.file}#${chainSteps[0]!.receipts[0]}#${n}`;
      usedIds.add(id);
      out.push({ id, file: first.file, steps: chainSteps });
    }
  }
  return out.sort((x, y) => (x.id < y.id ? -1 : x.id > y.id ? 1 : 0));
}

/** A step's id inside the record: the chain id and the step's first receipt. */
export function stepId(chain: DecisionChain, step: ChainStep): string {
  const base = `${chain.id}@${step.receipts[0]}`;
  const same = chain.steps.filter((s) => s.receipts[0] === step.receipts[0]);
  return same.length > 1 ? `${base}#${same.indexOf(step) + 1}` : base;
}

/**
 * Where two options stand on the chains: -1 when `a` acts before `b` (an earlier step, or earlier in the declared
 * order of one step), 1 when after, 0 when no chain orders them. `sameStepOrder` maps a step id to its declared order.
 */
export function orderOf(
  chains: readonly DecisionChain[],
  sameStepOrder: Readonly<Record<string, { order: readonly string[] }>>,
  a: string,
  b: string
): -1 | 0 | 1 {
  for (const c of chains) {
    const ia = c.steps.findIndex((s) => s.options.includes(a));
    const ib = c.steps.findIndex((s) => s.options.includes(b));
    if (ia < 0 || ib < 0) continue;
    if (ia !== ib) return ia < ib ? -1 : 1;
    const decl = sameStepOrder[stepId(c, c.steps[ia]!)]?.order ?? [];
    const pa = decl.indexOf(a);
    const pb = decl.indexOf(b);
    if (pa >= 0 && pb >= 0 && pa !== pb) return pa < pb ? -1 : 1;
  }
  return 0;
}

export const PREEMPTION_RECORD = 'docs/horse-option-preemption.json';
export const PREEMPTION_SCHEMA = 'horse-option-preemption/v1';

export interface PreemptionRecord {
  schema: string;
  generatedBy: string;
  chains: DecisionChain[];
  sameStepOrder: Record<string, { order: string[]; why: string }>;
  preemptions: Array<{
    first: string;
    then: string;
    spot: string;
    full: boolean;
    evidence: string;
    measuredAt: string;
    /** 'chain' (default): `first` is an earlier step of a decision chain. 'defers': `then`'s own rule stands aside
     *  whenever `first` answers the spot; `site` names that rule (a function) and the text in it that stands aside. */
    how?: 'chain' | 'defers';
    site?: { file: string; function: string; text: string };
  }>;
}

/** The source text of a named function (declaration or const arrow) in a file, or null. */
export function functionText(file: string, text: string, name: string): string | null {
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  let found: string | null = null;
  const visit = (n: ts.Node): void => {
    if (found !== null) return;
    if (ts.isFunctionDeclaration(n) && n.name?.text === name) found = n.getText(sf);
    else if (
      ts.isVariableDeclaration(n) &&
      ts.isIdentifier(n.name) &&
      n.name.text === name &&
      n.initializer
    )
      found = n.initializer.getText(sf);
    else ts.forEachChild(n, visit);
  };
  visit(sf);
  return found;
}

/** Every engine source file (server/src/engine, recursive), tests and test support left out. */
export function engineSourceFiles(repoRoot: string): string[] {
  const base = join(repoRoot, 'server', 'src', 'engine');
  const out: string[] = [];
  const walk = (d: string): void => {
    for (const n of readdirSync(d).sort()) {
      const p = join(d, n);
      if (statSync(p).isDirectory()) walk(p);
      else if (
        n.endsWith('.ts') &&
        !n.endsWith('.d.ts') &&
        !/\.test\.ts$|test-support|\.bench\./.test(n)
      )
        out.push(p);
    }
  };
  walk(base);
  return out;
}

/**
 * The receipt -> option map: the per-hand receipt map first (one owner each), then the acted-receipt table's keys
 * that exactly one option owns (a key two options share names no single option and is left as a link).
 */
export function receiptOwner(repoRoot: string): (key: string) => string | null {
  const rule = HAND_OPTION_RULE_RECEIPTS as Readonly<Record<string, string>>;
  const owners = new Map<string, Set<string>>();
  const add = (table: Record<string, { keys?: string[] }>): void => {
    for (const [opt, x] of Object.entries(table ?? {}))
      for (const k of x?.keys ?? []) owners.set(k, new Set([...(owners.get(k) ?? []), opt]));
  };
  const ops = join(repoRoot, 'scripts', 'ops');
  add(JSON.parse(readFileSync(join(ops, 'horse-option-acted-receipts.json'), 'utf8')).options);
  const frag = join(ops, 'horse-option-acted-receipts.d');
  for (const n of readdirSync(frag).sort())
    if (n.endsWith('.json')) {
      const j = JSON.parse(readFileSync(join(frag, n), 'utf8')) as {
        option?: string;
        entry?: { keys?: string[] };
      };
      if (typeof j.option === 'string' && j.entry) add({ [j.option]: j.entry });
    }
  return (key) => {
    if (Object.hasOwn(rule, key)) return rule[key]!;
    const o = owners.get(key);
    return o && o.size === 1 ? [...o][0]! : null;
  };
}

/** The chains as the source has them now. */
export function sourceChains(repoRoot: string): {
  chains: DecisionChain[];
  calls: number;
  dynamic: number;
} {
  const all: ReceiptCall[] = [];
  let dynamic = 0;
  for (const f of engineSourceFiles(repoRoot)) {
    const text = readFileSync(f, 'utf8');
    if (!text.includes(RECEIPT_FN)) continue;
    const r = receiptCallsOf(relative(repoRoot, f).split('\\').join('/'), text);
    all.push(...r.calls);
    dynamic += r.dynamic;
  }
  return { chains: decisionChains(all, receiptOwner(repoRoot)), calls: all.length, dynamic };
}

/** Every step that holds two or more options (their order inside the step is not in the source: it is declared). */
export function multiOptionSteps(
  chains: readonly DecisionChain[]
): Array<{ id: string; options: string[] }> {
  return chains.flatMap((c) =>
    c.steps
      .filter((s) => s.options.length > 1)
      .map((s) => ({ id: stepId(c, s), options: s.options }))
  );
}

/**
 * What the record must satisfy (empty = clean): the committed chains are the source's; every multi-option step has a
 * declared order naming exactly its options; no declared order is left for a step that no longer exists; every
 * declared pre-emption names two options the chains order the same way (first acts before then).
 */
export function recordProblems(
  record: PreemptionRecord,
  chains: readonly DecisionChain[],
  readSource: (file: string) => string | null = () => null
): string[] {
  const p: string[] = [];
  if (record.schema !== PREEMPTION_SCHEMA)
    p.push(`schema is ${record.schema}, want ${PREEMPTION_SCHEMA}`);
  if (JSON.stringify(record.chains) !== JSON.stringify(chains))
    p.push(
      `${PREEMPTION_RECORD} chains differ from the source: run \`npx tsx scripts/gen-horse-option-preemption.ts\` from server/ and commit it`
    );
  const steps = multiOptionSteps(chains);
  const ids = new Set(steps.map((s) => s.id));
  for (const s of steps) {
    const d = record.sameStepOrder?.[s.id];
    if (!d)
      p.push(
        `step ${s.id} holds ${s.options.join(', ')} but no order is declared for them in sameStepOrder`
      );
    else if ([...d.order].sort().join() !== [...s.options].sort().join())
      p.push(
        `step ${s.id}: declared order ${d.order.join(' > ')} does not name exactly its options ${s.options.join(', ')}`
      );
    else if (!d.why || d.why.trim().length < 20)
      p.push(`step ${s.id}: the declared order needs a why (where in the rule it is decided)`);
  }
  for (const id of Object.keys(record.sameStepOrder ?? {}))
    if (!ids.has(id)) p.push(`sameStepOrder names ${id}, which is no longer a multi-option step`);
  for (const e of record.preemptions ?? []) {
    if (e.how === 'defers') {
      const src = e.site ? readSource(e.site.file) : null;
      const body = src !== null && e.site ? functionText(e.site.file, src, e.site.function) : null;
      const flat = (x: string): string => x.replace(/\s+/g, ' ');
      if (!e.site) p.push(`declared pre-emption ${e.first} -> ${e.then} (defers) names no site`);
      else if (body === null)
        p.push(
          `declared pre-emption ${e.first} -> ${e.then}: no function ${e.site.function} in ${e.site.file}`
        );
      else if (!flat(body).includes(flat(e.site.text)))
        p.push(
          `declared pre-emption ${e.first} -> ${e.then}: ${e.site.function} no longer stands aside with "${e.site.text}"`
        );
    } else {
      const o = orderOf(chains, record.sameStepOrder ?? {}, e.first, e.then);
      if (o !== -1)
        p.push(
          `declared pre-emption ${e.first} -> ${e.then}: the source ${o === 0 ? 'puts them on no common chain' : 'has them the other way round'}`
        );
    }
    if (!e.evidence || !e.measuredAt)
      p.push(`declared pre-emption ${e.first} -> ${e.then} needs its evidence and measuredAt`);
  }
  return p;
}
