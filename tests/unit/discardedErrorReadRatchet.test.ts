/**
 * ═══════════════════════════════════════════════════════════════════════════
 *  THE DISCARDED-ERROR-READ RATCHET (2026-08-29, round 10; AST upgrade Wave Q)
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * `const { data } = await supabase...` without the error bound is the single
 * most repeated bug shape in this codebase's history: PostgREST RESOLVES with
 * `{ error }` rather than throwing, so a failed query is indistinguishable
 * from an empty result and the code answers a question it could not answer.
 *
 * Wave Q (2026-12-12) upgraded this ratchet from a single regex to a
 * TypeScript Compiler API (`ts.createSourceFile`) AST guard that catches all
 * 11 discarded-error shapes across all of `src/`:
 *   1. Multiline destructure (`const {\n data \n} = await supabase...`)
 *   2. Space-free destructure (`const {data} = await supabase...`)
 *   3. Default initializer destructure (`const { data = [] } = await supabase...`)
 *   4. Multi-property destructure without error (`const { data, count } = await supabase...`)
 *   5. `let` / `var` bindings (`let { data } = await supabase...`)
 *   6. `Promise.all([{ data }])` array destructuring
 *   7. `.then(({ data }) => ...)` promise callback destructuring
 *   8. Direct property access (`(await supabase...).data` / `.count`)
 *   9. Unused error binding (`{ data, error: _err }` or unread `error`)
 *  10. `await retryFetch(() => supabase...)` wrappers
 *  11. Identifier binding (`const res = await supabase...`) without reading `res.error`
 *
 * Baseline across all of `src/` is pinned at ZERO.
 */

import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript';

const SRC_ROOT = join(__dirname, '..', '..', 'src');

export interface DiscardedErrorFinding {
  line: number;
  kind:
    | 'object-destructure-no-error'
    | 'unused-error-binding'
    | 'direct-await-prop'
    | 'identifier-without-error';
  text: string;
}

const NON_RESULT_SUPABASE_ROOTS = new Set([
  'channel',
  'removeChannel',
  'removeAllChannels',
  'getChannels',
  'realtime',
]);
const NON_RESULT_AUTH_METHODS = new Set([
  'onAuthStateChange',
  'startAutoRefresh',
  'stopAutoRefresh',
  'initialize',
]);
const NON_RESULT_STORAGE_METHODS = new Set(['getPublicUrl']);

function unwrap(node: ts.Expression): ts.Expression;
function unwrap(node: ts.Expression | undefined): ts.Expression | undefined;
function unwrap(node: ts.Expression | undefined): ts.Expression | undefined {
  let cur = node;
  while (cur) {
    if (
      ts.isParenthesizedExpression(cur) ||
      ts.isAsExpression(cur) ||
      ts.isNonNullExpression(cur) ||
      ts.isSatisfiesExpression(cur) ||
      ts.isTypeAssertionExpression(cur)
    ) {
      cur = cur.expression;
    } else {
      break;
    }
  }
  return cur;
}

function isIdentityArrow(fn: ts.Expression | undefined): boolean {
  if (!fn || (!ts.isArrowFunction(fn) && !ts.isFunctionExpression(fn))) return false;
  if (fn.parameters.length !== 1 || !ts.isIdentifier(fn.parameters[0].name)) return false;
  const paramName = fn.parameters[0].name.text;
  if (ts.isArrowFunction(fn) && !ts.isBlock(fn.body)) {
    const body = unwrap(fn.body);
    return ts.isIdentifier(body) && body.text === paramName;
  }
  if (
    ts.isBlock(fn.body) &&
    fn.body.statements.length === 1 &&
    ts.isReturnStatement(fn.body.statements[0]) &&
    fn.body.statements[0].expression
  ) {
    const ret = unwrap(fn.body.statements[0].expression);
    return ts.isIdentifier(ret) && ret.text === paramName;
  }
  return false;
}

type ChainPart =
  | { kind: 'call'; node: ts.CallExpression }
  | { kind: 'prop'; name: string; node: ts.PropertyAccessExpression }
  | { kind: 'id'; name: string; node: ts.Identifier };

function getCallChain(expr: ts.Expression): ChainPart[] | null {
  const parts: ChainPart[] = [];
  let cur: ts.Expression = unwrap(expr);
  while (cur) {
    if (ts.isCallExpression(cur)) {
      parts.unshift({ kind: 'call', node: cur });
      cur = unwrap(cur.expression);
    } else if (ts.isPropertyAccessExpression(cur)) {
      parts.unshift({ kind: 'prop', name: cur.name.text, node: cur });
      cur = unwrap(cur.expression);
    } else if (ts.isIdentifier(cur)) {
      parts.unshift({ kind: 'id', name: cur.text, node: cur });
      break;
    } else {
      return null;
    }
  }
  return parts;
}

function isSupabaseQueryExpr(expr: ts.Expression | undefined, queryVars: Set<string>): boolean {
  const e = unwrap(expr);
  if (!e) return false;
  if (ts.isIdentifier(e) && queryVars.has(e.text)) return true;
  if (ts.isConditionalExpression(e)) {
    return (
      isSupabaseQueryExpr(e.whenTrue, queryVars) || isSupabaseQueryExpr(e.whenFalse, queryVars)
    );
  }
  if (
    ts.isCallExpression(e) &&
    ts.isIdentifier(unwrap(e.expression)) &&
    (unwrap(e.expression) as ts.Identifier).text === 'retryFetch'
  ) {
    const arg0 = e.arguments[0] ? unwrap(e.arguments[0]) : undefined;
    if (arg0 && (ts.isArrowFunction(arg0) || ts.isFunctionExpression(arg0))) {
      if (!ts.isBlock(arg0.body)) return isSupabaseQueryExpr(arg0.body, queryVars);
      let found = false;
      const visit = (n: ts.Node): void => {
        if (found) return;
        if (
          ts.isReturnStatement(n) &&
          n.expression &&
          isSupabaseQueryExpr(n.expression, queryVars)
        ) {
          found = true;
          return;
        }
        ts.forEachChild(n, visit);
      };
      visit(arg0.body);
      return found;
    }
  }

  const chain = getCallChain(e);
  if (!chain || chain.length < 2) return false;
  for (let i = 0; i < chain.length; i++) {
    const part = chain[i];
    if (
      part.kind === 'prop' &&
      (part.name === 'then' || part.name === 'catch' || part.name === 'finally')
    ) {
      const next = chain[i + 1];
      if (
        part.name === 'then' &&
        next?.kind === 'call' &&
        isIdentityArrow(next.node.arguments[0])
      ) {
        continue;
      }
      return false;
    }
  }

  const first = chain[0];
  if (first.kind === 'id' && (first.name === 'ownProfile' || queryVars.has(first.name))) {
    return true;
  }
  if (first.kind === 'id' && first.name === 'supabase') {
    const second = chain[1];
    if (!second || second.kind !== 'prop') return false;
    if (NON_RESULT_SUPABASE_ROOTS.has(second.name)) return false;
    if (second.name === 'auth') {
      const third = chain[2];
      if (!third || third.kind !== 'prop' || NON_RESULT_AUTH_METHODS.has(third.name)) return false;
      return chain.some((p) => p.kind === 'call');
    }
    if (second.name === 'storage') {
      if (chain.some((p) => p.kind === 'prop' && NON_RESULT_STORAGE_METHODS.has(p.name))) {
        return false;
      }
      return chain.some((p) => p.kind === 'call');
    }
    if (
      second.name === 'from' ||
      second.name === 'rpc' ||
      second.name === 'schema' ||
      second.name === 'functions'
    ) {
      return chain.some((p) => p.kind === 'call');
    }
  }
  return false;
}

function collectQueryVars(sf: ts.SourceFile): Set<string> {
  const vars = new Set<string>();
  for (let pass = 0; pass < 2; pass++) {
    const visit = (node: ts.Node): void => {
      if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) {
        const init = unwrap(node.initializer);
        if (!ts.isAwaitExpression(init) && isSupabaseQueryExpr(init, vars)) {
          vars.add(node.name.text);
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
  }
  return vars;
}

function enclosingScope(node: ts.Node): ts.Node {
  let cur = node.parent;
  while (cur) {
    if (
      ts.isBlock(cur) ||
      ts.isFunctionLike(cur) ||
      ts.isSourceFile(cur) ||
      ts.isCaseClause(cur) ||
      ts.isDefaultClause(cur)
    ) {
      return cur;
    }
    cur = cur.parent;
  }
  return node.getSourceFile();
}

function isIdentifierUsedInScope(idNode: ts.Identifier, scope: ts.Node): boolean {
  const name = idNode.text;
  let used = false;
  const visit = (n: ts.Node): void => {
    if (used || n === idNode) return;
    if (ts.isIdentifier(n) && n.text === name) {
      const p = n.parent;
      if (ts.isPropertyAccessExpression(p) && p.name === n) return;
      if (ts.isPropertyAssignment(p) && p.name === n) return;
      if (ts.isBindingElement(p) && p.propertyName === n) return;
      if (ts.isPropertySignature(p) && p.name === n) return;
      used = true;
      return;
    }
    ts.forEachChild(n, visit);
  };
  visit(scope);
  return used;
}

/**
 * Recognizes batch error-check idioms on arrays of result objects, e.g.:
 *   `[reports, leaks].find((r) => r.error)`
 *   `const named = [['Revenue', rakeDataResult]] as const; for (const [, r] of named) { if (r.error) ... }`
 */
function isCheckedViaBatchCollection(idNode: ts.Identifier, scope: ts.Node): boolean {
  const name = idNode.text;
  const collectionNames = new Set<string>();
  let checkedDirectly = false;

  const callbackReadsError = (cb: ts.Expression | undefined): boolean => {
    if (!cb || (!ts.isArrowFunction(cb) && !ts.isFunctionExpression(cb))) return false;
    const param = cb.parameters[0]?.name;
    if (!param) return false;
    const paramNames = new Set<string>();
    if (ts.isIdentifier(param)) paramNames.add(param.text);
    else if (ts.isArrayBindingPattern(param)) {
      for (const el of param.elements) {
        if (ts.isBindingElement(el) && ts.isIdentifier(el.name)) paramNames.add(el.name.text);
      }
    }
    let found = false;
    const scan = (node: ts.Node): void => {
      if (found) return;
      if (
        ts.isPropertyAccessExpression(node) &&
        node.name.text === 'error' &&
        ts.isIdentifier(unwrap(node.expression)) &&
        paramNames.has((unwrap(node.expression) as ts.Identifier).text)
      ) {
        found = true;
        return;
      }
      ts.forEachChild(node, scan);
    };
    scan(cb.body);
    return found;
  };

  const inspectUse = (node: ts.Node): void => {
    if (checkedDirectly || node === idNode) return;
    if (ts.isIdentifier(node) && node.text === name) {
      // Walk up through nested array literals / `as const` assertions
      let container: ts.Node = node.parent;
      let insideArray = false;
      while (
        container &&
        (ts.isArrayLiteralExpression(container) ||
          ts.isAsExpression(container) ||
          ts.isParenthesizedExpression(container))
      ) {
        if (ts.isArrayLiteralExpression(container)) insideArray = true;
        container = container.parent;
      }
      if (insideArray && container) {
        // Inline `[a, b].find((r) => r.error)`
        if (
          ts.isPropertyAccessExpression(container) &&
          ['find', 'some', 'filter', 'forEach', 'every'].includes(container.name.text) &&
          ts.isCallExpression(container.parent) &&
          callbackReadsError(container.parent.arguments[0])
        ) {
          checkedDirectly = true;
          return;
        }
        // Assigned to a named array: `const named = [['Revenue', rakeDataResult]] as const;`
        if (ts.isVariableDeclaration(container) && ts.isIdentifier(container.name)) {
          collectionNames.add(container.name.text);
        }
      }
    }
    ts.forEachChild(node, inspectUse);
  };
  inspectUse(scope);
  if (checkedDirectly) return true;
  if (collectionNames.size === 0) return false;

  // Check if any of the named arrays is iterated with a `.error` check
  let checkedByLoop = false;
  const inspectCollections = (node: ts.Node): void => {
    if (checkedByLoop) return;
    if (
      ts.isForOfStatement(node) &&
      ts.isIdentifier(unwrap(node.expression)) &&
      collectionNames.has((unwrap(node.expression) as ts.Identifier).text)
    ) {
      const loopVars = new Set<string>();
      const collectIds = (n: ts.Node): void => {
        if (ts.isIdentifier(n)) loopVars.add(n.text);
        ts.forEachChild(n, collectIds);
      };
      collectIds(node.initializer);
      const scanBody = (n: ts.Node): void => {
        if (checkedByLoop) return;
        if (
          ts.isPropertyAccessExpression(n) &&
          n.name.text === 'error' &&
          ts.isIdentifier(unwrap(n.expression)) &&
          loopVars.has((unwrap(n.expression) as ts.Identifier).text)
        ) {
          checkedByLoop = true;
          return;
        }
        ts.forEachChild(n, scanBody);
      };
      scanBody(node.statement);
    } else if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(unwrap(node.expression)) &&
      ['find', 'some', 'filter', 'forEach', 'every'].includes(
        (unwrap(node.expression) as ts.PropertyAccessExpression).name.text
      ) &&
      ts.isIdentifier(
        unwrap((unwrap(node.expression) as ts.PropertyAccessExpression).expression)
      ) &&
      collectionNames.has(
        (
          unwrap(
            (unwrap(node.expression) as ts.PropertyAccessExpression).expression
          ) as ts.Identifier
        ).text
      ) &&
      callbackReadsError(node.arguments[0])
    ) {
      checkedByLoop = true;
    }
    ts.forEachChild(node, inspectCollections);
  };
  inspectCollections(scope);
  return checkedByLoop;
}

function checkIdentifierVar(
  idNode: ts.Identifier,
  scope: ts.Node,
  sf: ts.SourceFile,
  findings: DiscardedErrorFinding[]
): void {
  const name = idNode.text;
  let readsError = false;
  let readsDataOrCount = false;
  let forwardedWhole = false;

  const visit = (n: ts.Node): void => {
    if (n === idNode) return;
    if (ts.isIdentifier(n) && n.text === name) {
      const p = n.parent;
      if (ts.isPropertyAccessExpression(p) && p.expression === n) {
        if (p.name.text === 'error') readsError = true;
        else if (p.name.text === 'data' || p.name.text === 'count') readsDataOrCount = true;
        return;
      }
      if (ts.isElementAccessExpression(p) && p.expression === n) {
        const arg = p.argumentExpression;
        if (ts.isStringLiteral(arg) && arg.text === 'error') readsError = true;
        else readsDataOrCount = true;
        return;
      }
      if (
        ts.isVariableDeclaration(p) &&
        p.initializer &&
        unwrap(p.initializer) === n &&
        ts.isObjectBindingPattern(p.name)
      ) {
        for (const el of p.name.elements) {
          const propName = el.propertyName
            ? ts.isIdentifier(el.propertyName)
              ? el.propertyName.text
              : null
            : ts.isIdentifier(el.name)
              ? el.name.text
              : null;
          if (el.dotDotDotToken) readsError = true;
          else if (
            propName === 'error' &&
            ts.isIdentifier(el.name) &&
            isIdentifierUsedInScope(el.name, enclosingScope(p))
          ) {
            readsError = true;
          } else if (propName === 'data' || propName === 'count') {
            readsDataOrCount = true;
          }
        }
        return;
      }
      if (ts.isPropertyAccessExpression(p) && p.name === n) return;
      if (ts.isPropertyAssignment(p) && p.name === n) return;
      if (ts.isBindingElement(p) && p.propertyName === n) return;
      if (
        ts.isReturnStatement(p) ||
        ts.isSpreadAssignment(p) ||
        ts.isCallExpression(p) ||
        ts.isShorthandPropertyAssignment(p) ||
        (ts.isPropertyAssignment(p) && p.initializer === n) ||
        (ts.isArrowFunction(p) && p.body === n)
      ) {
        forwardedWhole = true;
      }
    }
    ts.forEachChild(n, visit);
  };
  visit(scope);

  if (!readsError && isCheckedViaBatchCollection(idNode, scope)) {
    readsError = true;
  }

  if (!readsError && (readsDataOrCount || !forwardedWhole)) {
    const lc = sf.getLineAndCharacterOfPosition(idNode.getStart(sf));
    findings.push({
      line: lc.line + 1,
      kind: 'identifier-without-error',
      text: name,
    });
  }
}

function checkBinding(
  binding: ts.BindingName,
  scope: ts.Node,
  sf: ts.SourceFile,
  findings: DiscardedErrorFinding[]
): void {
  if (ts.isObjectBindingPattern(binding)) {
    let errorEl: ts.BindingElement | null = null;
    let hasRest = false;
    for (const el of binding.elements) {
      if (el.dotDotDotToken) {
        hasRest = true;
        continue;
      }
      const propName = el.propertyName
        ? ts.isIdentifier(el.propertyName) || ts.isStringLiteral(el.propertyName)
          ? el.propertyName.text
          : null
        : ts.isIdentifier(el.name)
          ? el.name.text
          : null;
      if (propName === 'error') errorEl = el;
    }
    if (!errorEl && !hasRest) {
      const lc = sf.getLineAndCharacterOfPosition(binding.getStart(sf));
      findings.push({
        line: lc.line + 1,
        kind: 'object-destructure-no-error',
        text: binding.getText(sf).replace(/\s+/g, ' '),
      });
    } else if (errorEl && ts.isIdentifier(errorEl.name)) {
      if (!isIdentifierUsedInScope(errorEl.name, scope)) {
        const lc = sf.getLineAndCharacterOfPosition(errorEl.getStart(sf));
        findings.push({
          line: lc.line + 1,
          kind: 'unused-error-binding',
          text: errorEl.getText(sf),
        });
      }
    }
  } else if (ts.isIdentifier(binding)) {
    checkIdentifierVar(binding, scope, sf, findings);
  }
}

function isPromiseAllCall(expr: ts.Expression): ts.ArrayLiteralExpression | null {
  if (!ts.isCallExpression(expr)) return null;
  const callee = unwrap(expr.expression);
  if (
    ts.isPropertyAccessExpression(callee) &&
    callee.name.text === 'all' &&
    ts.isIdentifier(unwrap(callee.expression)) &&
    (unwrap(callee.expression) as ts.Identifier).text === 'Promise'
  ) {
    const arg0 = expr.arguments[0] ? unwrap(expr.arguments[0]) : undefined;
    if (arg0 && ts.isArrayLiteralExpression(arg0)) return arg0;
  }
  return null;
}

export function findDiscardedErrorReads(
  sourceText: string,
  fileName = 'fixture.tsx'
): DiscardedErrorFinding[] {
  const sf = ts.createSourceFile(fileName, sourceText, ts.ScriptTarget.Latest, true);
  const queryVars = collectQueryVars(sf);
  const findings: DiscardedErrorFinding[] = [];

  const visit = (node: ts.Node): void => {
    // 1. VariableDeclaration (`const` / `let` / `var`): direct await or Promise.all
    if (ts.isVariableDeclaration(node) && node.initializer) {
      const init = unwrap(node.initializer);
      if (ts.isAwaitExpression(init)) {
        const awaited = unwrap(init.expression);
        if (isSupabaseQueryExpr(awaited, queryVars)) {
          checkBinding(node.name, enclosingScope(node), sf, findings);
        } else {
          const allArr = isPromiseAllCall(awaited);
          if (allArr && ts.isArrayBindingPattern(node.name)) {
            allArr.elements.forEach((el, idx) => {
              const bindEl = node.name.elements[idx];
              if (bindEl && ts.isBindingElement(bindEl) && isSupabaseQueryExpr(el, queryVars)) {
                checkBinding(bindEl.name, enclosingScope(node), sf, findings);
              }
            });
          }
        }
      }
    }

    // 2. Direct property access: `(await supabase...).data` or `.count`
    if (
      ts.isPropertyAccessExpression(node) &&
      (node.name.text === 'data' || node.name.text === 'count')
    ) {
      const target = unwrap(node.expression);
      if (ts.isAwaitExpression(target) && isSupabaseQueryExpr(target.expression, queryVars)) {
        const lc = sf.getLineAndCharacterOfPosition(node.getStart(sf));
        findings.push({
          line: lc.line + 1,
          kind: 'direct-await-prop',
          text: node.name.text,
        });
      }
    }

    // 3. `.then(cb)` on a Supabase query or `Promise.all([...])`
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(unwrap(node.expression)) &&
      (unwrap(node.expression) as ts.PropertyAccessExpression).name.text === 'then'
    ) {
      const receiver = unwrap((unwrap(node.expression) as ts.PropertyAccessExpression).expression);
      const cb = node.arguments[0] ? unwrap(node.arguments[0]) : undefined;
      if (
        cb &&
        (ts.isArrowFunction(cb) || ts.isFunctionExpression(cb)) &&
        !isIdentityArrow(cb) &&
        cb.parameters.length >= 1
      ) {
        const param = cb.parameters[0].name;
        if (isSupabaseQueryExpr(receiver, queryVars)) {
          checkBinding(param, cb, sf, findings);
        } else {
          const allArr = isPromiseAllCall(receiver);
          if (allArr && ts.isArrayBindingPattern(param)) {
            allArr.elements.forEach((el, idx) => {
              const bindEl = param.elements[idx];
              if (bindEl && ts.isBindingElement(bindEl) && isSupabaseQueryExpr(el, queryVars)) {
                checkBinding(bindEl.name, cb, sf, findings);
              }
            });
          }
        }
      }
    }

    ts.forEachChild(node, visit);
  };

  visit(sf);
  return findings;
}

const walk = (dir: string, out: string[] = []): string[] => {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.(ts|tsx)$/.test(name)) out.push(p);
  }
  return out;
};

const findingsByFile = (): Map<string, DiscardedErrorFinding[]> => {
  const map = new Map<string, DiscardedErrorFinding[]>();
  for (const file of walk(SRC_ROOT)) {
    const hits = findDiscardedErrorReads(readFileSync(file, 'utf8'), file);
    if (hits.length > 0) {
      const rel = 'src' + file.slice(SRC_ROOT.length).replace(/\\/g, '/');
      map.set(rel, hits);
    }
  }
  return map;
};

/**
 * Wave Q (2026-12-12): ALL 11 AST shapes are cleared to ZERO across all of src/.
 * Every Supabase read in src/ must bind and handle its error from day one.
 */
const BASELINE = new Map<string, number>([]);

/** The 2026-08 sweep left these at zero. They stay there. */
const AUDITED_ZERO = [
  'src/components/admin/ClubMemberManagement.tsx',
  'src/pages/ClubFinancialsPage.tsx',
  'src/pages/SettlementPage.tsx',
  'src/services/TournamentService.ts',
  'src/services/TableService.ts',
  'src/pages/TablePage.tsx',
  'src/pages/ClubHomePage.tsx',
  'src/components/club/CreateTournamentModal.tsx',
];

describe('discarded-error-read AST guard fixtures (all 11 shapes)', () => {
  it('1. catches multiline object destructure without error', () => {
    const hits = findDiscardedErrorReads(`
      async function f() {
        const {
          data,
        } = await supabase.from('clubs').select('id');
        return data;
      }
    `);
    expect(hits).toHaveLength(1);
    expect(hits[0].kind).toBe('object-destructure-no-error');
  });

  it('2. catches space-free {data} destructure', () => {
    const hits = findDiscardedErrorReads(`
      async function f() {
        const {data} = await supabase.from('clubs').select('id');
        return data;
      }
    `);
    expect(hits).toHaveLength(1);
    expect(hits[0].kind).toBe('object-destructure-no-error');
  });

  it('3. catches default-initializer { data = [] } destructure', () => {
    const hits = findDiscardedErrorReads(`
      async function f() {
        const { data = [] } = await supabase.from('clubs').select('id');
        return data;
      }
    `);
    expect(hits).toHaveLength(1);
    expect(hits[0].kind).toBe('object-destructure-no-error');
  });

  it('4. catches multi-property { data, count } destructure without error', () => {
    const hits = findDiscardedErrorReads(`
      async function f() {
        const { data, count } = await supabase.from('clubs').select('id', { count: 'exact' });
        return { data, count };
      }
    `);
    expect(hits).toHaveLength(1);
    expect(hits[0].kind).toBe('object-destructure-no-error');
  });

  it('5. catches let and var bindings without error', () => {
    const hits = findDiscardedErrorReads(`
      async function f() {
        let { data: a } = await supabase.from('clubs').select('id');
        var { data: b } = await supabase.from('unions').select('id');
        return [a, b];
      }
    `);
    expect(hits).toHaveLength(2);
    expect(hits.every((h) => h.kind === 'object-destructure-no-error')).toBe(true);
  });

  it('6. catches Promise.all([{ data }]) array destructuring', () => {
    const hits = findDiscardedErrorReads(`
      async function f() {
        const [{ data: a }, { data: b }] = await Promise.all([
          supabase.from('clubs').select('id'),
          supabase.from('unions').select('id'),
        ]);
        return [a, b];
      }
    `);
    expect(hits).toHaveLength(2);
    expect(hits.every((h) => h.kind === 'object-destructure-no-error')).toBe(true);
  });

  it('7. catches .then(({ data }) => ...) callback destructuring', () => {
    const hits = findDiscardedErrorReads(`
      function f() {
        supabase.from('profiles').select('id').maybeSingle().then(({ data }) => {
          console.log(data);
        });
      }
    `);
    expect(hits).toHaveLength(1);
    expect(hits[0].kind).toBe('object-destructure-no-error');
  });

  it('8. catches direct (await supabase...).data and .count access', () => {
    const hits = findDiscardedErrorReads(`
      async function f() {
        const rows = (await supabase.from('clubs').select('id')).data;
        const total = (await supabase.from('clubs').select('id', { count: 'exact', head: true })).count;
        return { rows, total };
      }
    `);
    expect(hits).toHaveLength(2);
    expect(hits.every((h) => h.kind === 'direct-await-prop')).toBe(true);
  });

  it('9. catches unused error binding (error: _err or unread error)', () => {
    const hits = findDiscardedErrorReads(`
      async function f() {
        const { data: a, error: _err } = await supabase.from('clubs').select('id');
        const { data: b, error } = await supabase.from('unions').select('id');
        return [a, b];
      }
    `);
    expect(hits).toHaveLength(2);
    expect(hits.every((h) => h.kind === 'unused-error-binding')).toBe(true);
  });

  it('10. catches await retryFetch(() => supabase...) discarding error', () => {
    const hits = findDiscardedErrorReads(`
      async function f() {
        const { data } = await retryFetch(() =>
          supabase.from('club_members').select('club_id').then((r) => r)
        );
        return data;
      }
    `);
    expect(hits).toHaveLength(1);
    expect(hits[0].kind).toBe('object-destructure-no-error');
  });

  it('11. catches const res = await supabase... without reading res.error', () => {
    const hits = findDiscardedErrorReads(`
      async function f() {
        const res = await supabase.from('clubs').select('id');
        return res.data ?? [];
      }
    `);
    expect(hits).toHaveLength(1);
    expect(hits[0].kind).toBe('identifier-without-error');
  });

  it('accepts properly bound and checked errors across all styles', () => {
    const hits = findDiscardedErrorReads(`
      async function f() {
        const { data: a, error: errA } = await supabase.from('clubs').select('id');
        if (errA) throw errA;

        const res = await supabase.from('unions').select('id');
        if (res.error) throw res.error;

        const { data: b, error: errB } = await retryFetch(() =>
          supabase.from('club_members').select('club_id').then((r) => r)
        );
        if (errB) throw errB;

        supabase.from('profiles').select('id').maybeSingle().then(({ data, error }) => {
          if (error) return;
          console.log(data);
        });

        const { data: pub } = supabase.storage.from('avatars').getPublicUrl('a.png');
        return [a, res.data, b, pub];
      }
    `);
    expect(hits).toEqual([]);
  });
});

describe('discarded-error-read ratchet', () => {
  const current = findingsByFile();

  it('the Club Data promise reader keeps its resolved Supabase error bound', () => {
    const clubData = readFileSync(join(SRC_ROOT, 'pages', 'club', 'ClubDataPage.tsx'), 'utf8');
    expect(findDiscardedErrorReads(clubData, 'src/pages/club/ClubDataPage.tsx')).toEqual([]);
  });

  it('the audited surfaces stay at zero', () => {
    for (const file of AUDITED_ZERO) {
      expect(current.get(file) ?? [], `${file} regained a discarded-error read`).toEqual([]);
    }
  });

  it('no file exceeds its frozen baseline, and new files start clean', () => {
    const violations: string[] = [];
    for (const [file, hits] of current) {
      const allowed = BASELINE.get(file) ?? 0;
      if (hits.length > allowed) {
        const detail = hits.map((h) => `L${h.line}(${h.kind}: ${h.text})`).join(', ');
        violations.push(
          `${file}: ${hits.length} discarded-error read(s) [${detail}], baseline ${allowed}. ` +
            `Bind the error (const { data, error } = ...) and act on it - ` +
            `report at minimum, fail closed on money paths.`
        );
      }
    }
    expect(violations, violations.join('\n')).toEqual([]);
  });

  it('a shrunk file tightens its baseline in the same commit', () => {
    const stale: string[] = [];
    for (const [file, allowed] of BASELINE) {
      const n = current.get(file)?.length ?? 0;
      if (n < allowed) {
        stale.push(`${file}: now ${n}, baseline says ${allowed} - lower the baseline entry.`);
      }
    }
    expect(stale, stale.join('\n')).toEqual([]);
  });
});
