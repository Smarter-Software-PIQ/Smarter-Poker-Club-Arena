/**
 * EVERY `.leaveTable(` CALLER IN `server/src/` CLASSIFIES ITS HAND-COUNT CONTRACT (2026-12-13).
 *
 * Forensic incident (solrac719, 2026-12-12):
 *   `standUpPlayersWhosePoolSessionEnded` called `this.leaveTable(userId, { occupancyId, seatNumber })`
 *   without `confirmHandCount: true`. When a disconnected player's pool session ended while owing
 *   Hit-and-Run hands, `leaveTable` returned `LEAVE_LOCKED / needs_confirmation` forever because no
 *   interactive browser prompt existed to confirm blind-off. The regression survived because the
 *   stand-up law test mocked `e.leaveTable = vi.fn(...)` instead of running real `leaveTable`.
 *
 * Laws enforced mechanically via the TypeScript compiler AST (`ts.createSourceFile`):
 *   1. Exhaustive manifest: EVERY `.leaveTable(` (and `['leaveTable'](`) call expression in EVERY
 *      non-test `.ts` file under `server/src/` must appear in `REVIEWED_LEAVE_TABLE_CALLERS` with
 *      an explicit hand-count classification:
 *        - `'interactive'`            — user-initiated HTTP door passing `confirmHandCount`
 *                                       conditionally from client confirmation; never `forced: true`.
 *        - `'forced'`                 — operator/admin removal explicitly setting `forced: true`
 *                                       and `admin` authority.
 *        - `'non-interactive-confirm'`— automated server stand-up with no interactive prompt;
 *                                       must explicitly pass `confirmHandCount: true` (or spread
 *                                       `...this.confirmIfOwed(...)` whose AST returns
 *                                       `[{ confirmHandCount: true }]`) and never `forced: true`.
 *        - `'voluntary-defer'`        — voluntary horse rotation/yield that intentionally defers
 *                                       when `LEAVE_LOCKED` (no `forced: true`, single userId arg).
 *      Any newly added caller, removed caller, or dropped flag fails CI immediately.
 *   2. Real `leaveTable` in stand-up / eviction / blind-off law tests: tests under
 *      `server/src/engine/` covering stand-up, pool-session-ended, sit-out, blind-off, or
 *      eviction flows MUST NOT mock or stub `leaveTable` (`engine.leaveTable = vi.fn(...)`,
 *      `vi.spyOn(engine, 'leaveTable').mockResolvedValue(...)`, etc.). Read-only spies that
 *      execute real `leaveTable` are allowed.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const SERVER_SRC = join(process.cwd(), 'src');

type LeaveCallerClass = 'interactive' | 'forced' | 'non-interactive-confirm' | 'voluntary-defer';

interface CallerManifestEntry {
  kind: LeaveCallerClass;
  rationale: string;
}

/**
 * Exhaustive reviewed manifest of EVERY `.leaveTable(` call site in `server/src/`.
 * Key format: `<relativePathFromServerSrc>::<enclosingFunctionOrMethod>#<zeroBasedIndexInEnclosing>`.
 */
const REVIEWED_LEAVE_TABLE_CALLERS: Record<string, CallerManifestEntry> = {
  'engine/ServerTableEngineDealing.ts::standUpPlayersWhosePoolSessionEnded#0': {
    kind: 'non-interactive-confirm',
    rationale:
      'Ended Lightning pool session has no live prompt; confirmHandCount: true transitions owed seats directly into blind-off.',
  },
  'engine/ServerTableEngineSeating.ts::closeOperatorCashAtBoundary#0': {
    kind: 'forced',
    rationale:
      'Operator cash-table close is an audited forced departure with forced: true and admin authority.',
  },
  'handlers/admin.ts::handleAdminKick#0': {
    kind: 'forced',
    rationale:
      'POST /admin/kick-occupancy is an audited moderation kick with forced: true and admin authority.',
  },
  'handlers/leaveOccupancy.ts::handleLeaveOccupancy#0': {
    kind: 'interactive',
    rationale:
      'Player HTTP leave door forwards confirmHandCount conditionally from interactive client confirmation.',
  },
  'services/HorseSessionRotator.ts::rotate#0': {
    kind: 'voluntary-defer',
    rationale:
      'Retiring excess table respects Hit-and-Run / stay clock and defers on LEAVE_LOCKED via noteLeaveResult.',
  },
  'services/HorseSessionRotator.ts::rotate#1': {
    kind: 'voluntary-defer',
    rationale:
      'Roster / off-duty rotation respects owed hands and defers on LEAVE_LOCKED via noteLeaveResult.',
  },
  'services/HorseSessionRotator.ts::rotate#2': {
    kind: 'voluntary-defer',
    rationale:
      'Variety-drain rotation pre-checks owesHands/owesBigPotOrbit and defers on LEAVE_LOCKED via noteLeaveResult.',
  },
  'services/HorseSessionRotator.ts::rotate#3': {
    kind: 'non-interactive-confirm',
    rationale:
      'Last horse alone at a released table confirms its hand count via ...this.confirmIfOwed(...).',
  },
  'services/HorseSessionRotator.ts::rotate#4': {
    kind: 'voluntary-defer',
    rationale:
      'Natural session rotation pre-checks owesHands/owesBigPotOrbit and defers on LEAVE_LOCKED via noteLeaveResult.',
  },
  'services/HorseSessionRotator.ts::standLoneHorses#0': {
    kind: 'non-interactive-confirm',
    rationale:
      'Lone horse at a one-player table confirms its hand count via ...this.confirmIfOwed(...).',
  },
  'services/HorseSessionRotator.ts::leaveCashForTournaments#0': {
    kind: 'non-interactive-confirm',
    rationale:
      'Horse leaving cash for a booked tournament confirms blind-off via ...this.confirmIfOwed(...).',
  },
  'services/LightningBankTheWinDoor.ts::startLightningBankTheWin#0': {
    kind: 'voluntary-defer',
    rationale:
      'Bank-the-Win pre-checks Charles Rule / owed hands in SQL and settles attempt_failed on refusal.',
  },
  'services/StableHandExecutor.ts::stand#0': {
    kind: 'voluntary-defer',
    rationale:
      'StableHand horse yield explicitly defers on LEAVE_LOCKED until stay_remaining_ms expires.',
  },
};

function walkTsFiles(dir: string, filter: (rel: string) => boolean, out: string[] = []): string[] {
  for (const ent of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, ent.name);
    if (ent.isDirectory()) {
      walkTsFiles(full, filter, out);
    } else if (ent.name.endsWith('.ts')) {
      const rel = relative(SERVER_SRC, full).split(sep).join('/');
      if (filter(rel)) out.push(rel);
    }
  }
  return out;
}

function enclosingName(node: ts.Node, sf: ts.SourceFile): string {
  let cur: ts.Node | undefined = node.parent;
  while (cur) {
    if ((ts.isMethodDeclaration(cur) || ts.isFunctionDeclaration(cur)) && cur.name) {
      return cur.name.getText(sf);
    }
    if (
      ts.isVariableDeclaration(cur) &&
      ts.isIdentifier(cur.name) &&
      cur.initializer &&
      (ts.isArrowFunction(cur.initializer) || ts.isFunctionExpression(cur.initializer))
    ) {
      return cur.name.text;
    }
    cur = cur.parent;
  }
  return '<top-level>';
}

function unwrapExpr(expr: ts.Expression): ts.Expression {
  let cur: ts.Expression = expr;
  while (
    ts.isParenthesizedExpression(cur) ||
    ts.isAsExpression(cur) ||
    ts.isTypeAssertionExpression(cur) ||
    ts.isNonNullExpression(cur) ||
    (typeof ts.isSatisfiesExpression === 'function' && ts.isSatisfiesExpression(cur))
  ) {
    cur = cur.expression;
  }
  return cur;
}

function getPropOrElemName(expr: ts.Expression): string | null {
  const u = unwrapExpr(expr);
  if (ts.isPropertyAccessExpression(u)) return u.name.text;
  if (
    ts.isElementAccessExpression(u) &&
    (ts.isStringLiteral(u.argumentExpression) ||
      ts.isNoSubstitutionTemplateLiteral(u.argumentExpression))
  ) {
    return u.argumentExpression.text;
  }
  return null;
}

function isLeaveTableMemberAccess(expr: ts.Expression): boolean {
  return getPropOrElemName(expr) === 'leaveTable';
}

function isLeaveTableCallee(expr: ts.Expression): boolean {
  const u = unwrapExpr(expr);
  if (isLeaveTableMemberAccess(u)) return true;
  // Catch indirect invocations: `engine.leaveTable.call(...)`, `.apply(...)`, `.bind(...)`
  if (ts.isPropertyAccessExpression(u) || ts.isElementAccessExpression(u)) {
    const fnMethod = getPropOrElemName(u);
    if (
      (fnMethod === 'call' || fnMethod === 'apply' || fnMethod === 'bind') &&
      isLeaveTableMemberAccess(u.expression)
    ) {
      return true;
    }
  }
  return false;
}

function isDisallowedFalsyOrNullLiteral(expr: ts.Expression): boolean {
  const u = unwrapExpr(expr);
  if (
    u.kind === ts.SyntaxKind.FalseKeyword ||
    u.kind === ts.SyntaxKind.NullKeyword ||
    ts.isVoidExpression(u)
  ) {
    return true;
  }
  if (ts.isIdentifier(u) && u.text === 'undefined') return true;
  return false;
}

function getObjectProp(
  obj: ts.ObjectLiteralExpression,
  propName: string,
  sf: ts.SourceFile
): ts.ObjectLiteralElementLike | undefined {
  for (const prop of obj.properties) {
    if (
      (ts.isPropertyAssignment(prop) || ts.isShorthandPropertyAssignment(prop)) &&
      prop.name.getText(sf).replace(/^['"]|['"]$/g, '') === propName
    ) {
      return prop;
    }
  }
  return undefined;
}

function hasBooleanLiteralProp(
  obj: ts.ObjectLiteralExpression,
  propName: string,
  expected: boolean,
  sf: ts.SourceFile
): boolean {
  const prop = getObjectProp(obj, propName, sf);
  if (!prop || !ts.isPropertyAssignment(prop)) return false;
  const init = unwrapExpr(prop.initializer);
  return expected
    ? init.kind === ts.SyntaxKind.TrueKeyword
    : init.kind === ts.SyntaxKind.FalseKeyword;
}

function spreadsConfirmIfOwed(arg: ts.Expression, sf: ts.SourceFile): boolean {
  if (!ts.isSpreadElement(arg)) return false;
  const inner = unwrapExpr(arg.expression);
  if (!ts.isCallExpression(inner)) return false;
  const callee = unwrapExpr(inner.expression);
  if (!ts.isPropertyAccessExpression(callee)) return false;
  return (
    callee.name.text === 'confirmIfOwed' && unwrapExpr(callee.expression).getText(sf) === 'this'
  );
}

function hasConditionalConfirmHandCount(
  obj: ts.ObjectLiteralExpression,
  sf: ts.SourceFile
): boolean {
  const direct = getObjectProp(obj, 'confirmHandCount', sf);
  if (direct) {
    if (ts.isPropertyAssignment(direct) && isDisallowedFalsyOrNullLiteral(direct.initializer)) {
      return false;
    }
    return true;
  }
  for (const prop of obj.properties) {
    if (!ts.isSpreadAssignment(prop)) continue;
    let foundValid = false;
    let foundDisallowed = false;
    const scan = (n: ts.Node): void => {
      if (
        (ts.isPropertyAssignment(n) || ts.isShorthandPropertyAssignment(n)) &&
        n.name.getText(sf).replace(/^['"]|['"]$/g, '') === 'confirmHandCount'
      ) {
        if (ts.isPropertyAssignment(n) && isDisallowedFalsyOrNullLiteral(n.initializer)) {
          foundDisallowed = true;
        } else {
          foundValid = true;
        }
      }
      ts.forEachChild(n, scan);
    };
    scan(prop.expression);
    if (foundDisallowed) return false;
    if (foundValid) return true;
  }
  return false;
}

interface DiscoveredCaller {
  key: string;
  file: string;
  line: number;
  call: ts.CallExpression;
  sf: ts.SourceFile;
}

function analyzeNonTestSource(
  rel: string,
  src: string
): {
  callers: DiscoveredCaller[];
  escapedRefs: string[];
} {
  if (!src.includes('leaveTable')) return { callers: [], escapedRefs: [] };
  const sf = ts.createSourceFile(rel, src, ts.ScriptTarget.Latest, true);
  const callers: DiscoveredCaller[] = [];
  const escapedRefs: string[] = [];
  const countsByEnclosing = new Map<string, number>();
  const lineOf = (n: ts.Node) => sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1;

  // Track which MemberAccess nodes are legitimately consumed as part of a CallExpression callee.
  const callConsumedNodes = new Set<ts.Node>();

  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && isLeaveTableCallee(node.expression)) {
      const u = unwrapExpr(node.expression);
      callConsumedNodes.add(u);
      if (ts.isPropertyAccessExpression(u) || ts.isElementAccessExpression(u)) {
        const inner = unwrapExpr(u.expression);
        if (isLeaveTableMemberAccess(inner)) callConsumedNodes.add(inner);
      }
      const enc = enclosingName(node, sf);
      const idx = countsByEnclosing.get(enc) ?? 0;
      countsByEnclosing.set(enc, idx + 1);
      callers.push({
        key: `${rel}::${enc}#${idx}`,
        file: rel,
        line: lineOf(node),
        call: node,
        sf,
      });
    }

    // Ban destructuring extraction: `const { leaveTable } = engine` / `const { leaveTable: fn } = engine`
    if (ts.isBindingElement(node)) {
      const boundProp = node.propertyName
        ? node.propertyName.getText(sf).replace(/^['"]|['"]$/g, '')
        : ts.isIdentifier(node.name)
          ? node.name.text
          : null;
      if (boundProp === 'leaveTable') {
        escapedRefs.push(`${rel}:${lineOf(node)} destructures leaveTable outside a direct call`);
      }
    }

    ts.forEachChild(node, visit);
  };
  visit(sf);

  // Second pass: catch any non-call `.leaveTable` / `['leaveTable']` property extraction
  // (e.g. `const fn = engine.leaveTable; fn(uid)` or `passToHelper(engine.leaveTable)`).
  const checkEscaped = (node: ts.Node): void => {
    if (
      (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) &&
      isLeaveTableMemberAccess(node) &&
      !callConsumedNodes.has(node)
    ) {
      escapedRefs.push(
        `${rel}:${lineOf(node)} extracts leaveTable reference without invoking it directly`
      );
    }
    ts.forEachChild(node, checkEscaped);
  };
  checkEscaped(sf);

  return { callers, escapedRefs };
}

function discoverAllLeaveTableCallers(): {
  callers: DiscoveredCaller[];
  escapedRefs: string[];
} {
  const files = walkTsFiles(
    SERVER_SRC,
    (rel) =>
      !rel.endsWith('.test.ts') &&
      !rel.endsWith('.spec.ts') &&
      !rel.endsWith('/_testHelpers.ts') &&
      rel !== '_testHelpers.ts'
  ).sort();
  const callers: DiscoveredCaller[] = [];
  const escapedRefs: string[] = [];
  for (const rel of files) {
    const src = readFileSync(join(SERVER_SRC, rel), 'utf8');
    const res = analyzeNonTestSource(rel, src);
    callers.push(...res.callers);
    escapedRefs.push(...res.escapedRefs);
  }
  return { callers, escapedRefs };
}

function checkConfirmIfOwedSource(
  rel: string,
  src: string
): {
  foundMethod: boolean;
  returnsConfirmTrue: boolean;
  returnsForcedTrue: boolean;
} {
  const sf = ts.createSourceFile(rel, src, ts.ScriptTarget.Latest, true);
  let foundMethod = false;
  let returnsConfirmTrue = false;
  let returnsForcedTrue = false;

  const visit = (node: ts.Node): void => {
    if (ts.isMethodDeclaration(node) && node.name.getText(sf) === 'confirmIfOwed') {
      foundMethod = true;
      const scanReturnExpr = (inner: ts.Node): void => {
        if (ts.isObjectLiteralExpression(inner)) {
          if (hasBooleanLiteralProp(inner, 'confirmHandCount', true, sf)) {
            returnsConfirmTrue = true;
          }
          if (hasBooleanLiteralProp(inner, 'forced', true, sf)) {
            returnsForcedTrue = true;
          }
        }
        ts.forEachChild(inner, scanReturnExpr);
      };
      const scanBody = (inner: ts.Node): void => {
        if (ts.isReturnStatement(inner) && inner.expression) {
          scanReturnExpr(inner.expression);
        }
        // Also ensure no `forced: true` anywhere in confirmIfOwed
        if (
          ts.isObjectLiteralExpression(inner) &&
          hasBooleanLiteralProp(inner, 'forced', true, sf)
        ) {
          returnsForcedTrue = true;
        }
        ts.forEachChild(inner, scanBody);
      };
      if (node.body) scanBody(node.body);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return { foundMethod, returnsConfirmTrue, returnsForcedTrue };
}

const STUB_METHODS = new Set([
  'mockResolvedValue',
  'mockResolvedValueOnce',
  'mockRejectedValue',
  'mockRejectedValueOnce',
  'mockReturnValue',
  'mockReturnValueOnce',
  'mockImplementation',
  'mockImplementationOnce',
]);

function isLeaveTableStringLiteral(expr: ts.Expression): boolean {
  const u = unwrapExpr(expr);
  return (
    (ts.isStringLiteral(u) || ts.isNoSubstitutionTemplateLiteral(u)) && u.text === 'leaveTable'
  );
}

function isSpyOnLeaveTableCall(expr: ts.Expression): boolean {
  const u = unwrapExpr(expr);
  if (!ts.isCallExpression(u)) return false;
  const callee = unwrapExpr(u.expression);
  if (getPropOrElemName(callee) !== 'spyOn') return false;
  return u.arguments.length >= 2 && isLeaveTableStringLiteral(u.arguments[1]);
}

function objectLiteralHasLeaveTableProp(
  obj: ts.ObjectLiteralExpression,
  sf: ts.SourceFile
): boolean {
  return obj.properties.some((prop) => {
    if (
      ts.isPropertyAssignment(prop) ||
      ts.isShorthandPropertyAssignment(prop) ||
      ts.isMethodDeclaration(prop) ||
      ts.isGetAccessorDeclaration(prop) ||
      ts.isSetAccessorDeclaration(prop)
    ) {
      return prop.name.getText(sf).replace(/^['"]|['"]$/g, '') === 'leaveTable';
    }
    return false;
  });
}

function findLeaveTableMocksInSource(rel: string, src: string): string[] {
  if (!src.includes('leaveTable')) return [];
  const sf = ts.createSourceFile(rel, src, ts.ScriptTarget.Latest, true);
  const violations: string[] = [];
  const spyVars = new Set<string>();

  const lineOf = (n: ts.Node) => sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1;

  // Pass 1: record any variable bound to `vi.spyOn(..., 'leaveTable')` / `jest.spyOn(..., 'leaveTable')`.
  const collectSpyVars = (node: ts.Node): void => {
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.initializer &&
      isSpyOnLeaveTableCall(node.initializer)
    ) {
      spyVars.add(node.name.text);
    }
    if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      ts.isIdentifier(node.left) &&
      isSpyOnLeaveTableCall(node.right)
    ) {
      spyVars.add(node.left.text);
    }
    ts.forEachChild(node, collectSpyVars);
  };
  collectSpyVars(sf);

  // Pass 2: flag every stub/mock/override vector on leaveTable.
  const visit = (node: ts.Node): void => {
    // 1. Direct property assignment: `e.leaveTable = ...`, `(e as any).leaveTable = ...`, `e['leaveTable'] = ...`
    if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      isLeaveTableMemberAccess(node.left)
    ) {
      violations.push(`${rel}:${lineOf(node)} assigns directly to leaveTable`);
    }

    // 2. Object.defineProperty(target, 'leaveTable', ...)
    if (
      ts.isCallExpression(node) &&
      getPropOrElemName(node.expression) === 'defineProperty' &&
      node.arguments.length >= 2 &&
      isLeaveTableStringLiteral(node.arguments[1])
    ) {
      violations.push(`${rel}:${lineOf(node)} redefines leaveTable via Object.defineProperty`);
    }

    // 2b. Object.defineProperties(target, { leaveTable: ... })
    if (
      ts.isCallExpression(node) &&
      getPropOrElemName(node.expression) === 'defineProperties' &&
      node.arguments.length >= 2
    ) {
      const descArg = unwrapExpr(node.arguments[1]);
      if (ts.isObjectLiteralExpression(descArg) && objectLiteralHasLeaveTableProp(descArg, sf)) {
        violations.push(`${rel}:${lineOf(node)} redefines leaveTable via Object.defineProperties`);
      }
    }

    // 2c. Object.assign(target, { leaveTable: ... })
    if (
      ts.isCallExpression(node) &&
      getPropOrElemName(node.expression) === 'assign' &&
      node.arguments.length >= 2
    ) {
      for (const arg of node.arguments.slice(1)) {
        const u = unwrapExpr(arg);
        if (ts.isObjectLiteralExpression(u) && objectLiteralHasLeaveTableProp(u, sf)) {
          violations.push(`${rel}:${lineOf(node)} overwrites leaveTable via Object.assign`);
          break;
        }
      }
    }

    // 2d. Reflect.set(target, 'leaveTable', ...)
    if (
      ts.isCallExpression(node) &&
      getPropOrElemName(node.expression) === 'set' &&
      ts.isPropertyAccessExpression(unwrapExpr(node.expression)) &&
      unwrapExpr((unwrapExpr(node.expression) as ts.PropertyAccessExpression).expression).getText(
        sf
      ) === 'Reflect' &&
      node.arguments.length >= 2 &&
      isLeaveTableStringLiteral(node.arguments[1])
    ) {
      violations.push(`${rel}:${lineOf(node)} overwrites leaveTable via Reflect.set`);
    }

    // 3. Chained OR non-chained `vi.spyOn(target, 'leaveTable').mock*(...)`
    if (ts.isCallExpression(node)) {
      const methodName = getPropOrElemName(node.expression);
      if (methodName && STUB_METHODS.has(methodName)) {
        const callee = unwrapExpr(node.expression);
        if (ts.isPropertyAccessExpression(callee) || ts.isElementAccessExpression(callee)) {
          let base: ts.Expression = unwrapExpr(callee.expression);
          if (ts.isIdentifier(base) && spyVars.has(base.text)) {
            violations.push(
              `${rel}:${lineOf(node)} stubs leaveTable via non-chained spy variable ${base.text}.${methodName}(...)`
            );
          } else {
            while (ts.isCallExpression(base)) {
              if (isSpyOnLeaveTableCall(base)) {
                violations.push(
                  `${rel}:${lineOf(node)} stubs leaveTable via spyOn(...).${methodName}(...)`
                );
                break;
              }
              const baseCallee = unwrapExpr(base.expression);
              if (
                ts.isPropertyAccessExpression(baseCallee) ||
                ts.isElementAccessExpression(baseCallee)
              ) {
                base = unwrapExpr(baseCallee.expression);
                if (ts.isIdentifier(base) && spyVars.has(base.text)) {
                  violations.push(
                    `${rel}:${lineOf(node)} stubs leaveTable via non-chained spy variable ${base.text}...${methodName}(...)`
                  );
                  break;
                }
              } else {
                break;
              }
            }
          }
        }
      }
    }

    // 4. Inline stub property or method shorthand on an engine double:
    //    `{ leaveTable: vi.fn(...) }`, `{ leaveTable: () => ... }`,
    //    `{ leaveTable: async function () {} }`, `{ leaveTable() { ... } }`, `{ leaveTable }`
    if (ts.isObjectLiteralExpression(node)) {
      for (const prop of node.properties) {
        if (
          ts.isPropertyAssignment(prop) &&
          prop.name.getText(sf).replace(/^['"]|['"]$/g, '') === 'leaveTable'
        ) {
          violations.push(
            `${rel}:${lineOf(prop)} stubs leaveTable in object literal (${prop.initializer.getText(sf).slice(0, 40)})`
          );
        } else if (ts.isShorthandPropertyAssignment(prop) && prop.name.text === 'leaveTable') {
          violations.push(`${rel}:${lineOf(prop)} stubs leaveTable via shorthand object property`);
        } else if (
          (ts.isMethodDeclaration(prop) ||
            ts.isGetAccessorDeclaration(prop) ||
            ts.isSetAccessorDeclaration(prop)) &&
          prop.name.getText(sf).replace(/^['"]|['"]$/g, '') === 'leaveTable'
        ) {
          violations.push(`${rel}:${lineOf(prop)} stubs leaveTable via object method shorthand`);
        }
      }
    }

    ts.forEachChild(node, visit);
  };

  visit(sf);
  return violations;
}

function findLeaveTableMocksInTestFile(rel: string): string[] {
  const src = readFileSync(join(SERVER_SRC, rel), 'utf8');
  return findLeaveTableMocksInSource(rel, src);
}

describe('AST contract law: every .leaveTable( caller classifies its hand-count behavior', () => {
  const { callers: discovered, escapedRefs } = discoverAllLeaveTableCallers();

  it('no non-test file extracts or destructures leaveTable outside a direct call expression', () => {
    expect(escapedRefs).toEqual([]);
  });

  it('the discovered call-site set matches the reviewed manifest with zero unclassified or stale entries', () => {
    const discoveredKeys = discovered.map((d) => d.key).sort();
    const manifestKeys = Object.keys(REVIEWED_LEAVE_TABLE_CALLERS).sort();
    expect(discoveredKeys).toEqual(manifestKeys);
  });

  it('every caller mechanically satisfies the AST options contract of its declared classification', () => {
    for (const d of discovered) {
      const entry = REVIEWED_LEAVE_TABLE_CALLERS[d.key];
      expect(entry, `Missing manifest entry for ${d.key}`).toBeDefined();
      const args = d.call.arguments;
      const optArg = args[1] ? unwrapExpr(args[1]) : undefined;

      if (entry.kind === 'forced') {
        expect(
          optArg && ts.isObjectLiteralExpression(optArg),
          `${d.key}:${d.line} must pass an options object`
        ).toBe(true);
        const obj = optArg as ts.ObjectLiteralExpression;
        expect(
          hasBooleanLiteralProp(obj, 'forced', true, d.sf),
          `${d.key}:${d.line} (forced) must explicitly pass forced: true`
        ).toBe(true);
        expect(
          getObjectProp(obj, 'admin', d.sf),
          `${d.key}:${d.line} (forced) must pass audited admin authority`
        ).toBeDefined();
      } else if (entry.kind === 'non-interactive-confirm') {
        expect(
          optArg,
          `${d.key}:${d.line} (non-interactive-confirm) must pass confirmation options`
        ).toBeDefined();
        if (optArg && ts.isObjectLiteralExpression(optArg)) {
          expect(
            hasBooleanLiteralProp(optArg, 'confirmHandCount', true, d.sf),
            `${d.key}:${d.line} (non-interactive-confirm) must pass confirmHandCount: true`
          ).toBe(true);
          expect(
            hasBooleanLiteralProp(optArg, 'forced', true, d.sf),
            `${d.key}:${d.line} (non-interactive-confirm) must NEVER pass forced: true`
          ).toBe(false);
        } else if (optArg) {
          expect(
            spreadsConfirmIfOwed(optArg, d.sf),
            `${d.key}:${d.line} (non-interactive-confirm) must pass { confirmHandCount: true } or ...this.confirmIfOwed(...)`
          ).toBe(true);
        }
      } else if (entry.kind === 'interactive') {
        expect(
          optArg && ts.isObjectLiteralExpression(optArg),
          `${d.key}:${d.line} (interactive) must pass an options object`
        ).toBe(true);
        const obj = optArg as ts.ObjectLiteralExpression;
        expect(
          hasConditionalConfirmHandCount(obj, d.sf),
          `${d.key}:${d.line} (interactive) must wire non-falsy confirmHandCount from client confirmation`
        ).toBe(true);
        expect(
          hasBooleanLiteralProp(obj, 'forced', true, d.sf),
          `${d.key}:${d.line} (interactive) must NEVER pass forced: true`
        ).toBe(false);
      } else if (entry.kind === 'voluntary-defer') {
        expect(
          args.length,
          `${d.key}:${d.line} (voluntary-defer) must call leaveTable(userId) without forced/confirm bypasses`
        ).toBe(1);
      }
    }
  });

  it('HorseSessionRotator.confirmIfOwed returns { confirmHandCount: true } inside a ReturnStatement and never forced: true', () => {
    const rel = 'services/HorseSessionRotator.ts';
    const src = readFileSync(join(SERVER_SRC, rel), 'utf8');
    const result = checkConfirmIfOwedSource(rel, src);
    expect(result.foundMethod).toBe(true);
    expect(result.returnsConfirmTrue).toBe(true);
    expect(result.returnsForcedTrue).toBe(false);
  });
});

describe('AST contract law: stand-up / eviction / blind-off & engine tests never mock leaveTable', () => {
  const STANDUP_OR_EVICTION_TEST_RE =
    /^engine\/.*(?:poolsessionended|standup|sitout|blindoff|evict|owedleave|leaveowinghands|restoreblindoff).*\.test\.ts$/i;

  // Narrow, explicit allowlist ONLY for legacy handler/service/rotator unit tests that pass
  // minimal fake engine doubles to HTTP handlers or horse-rotation services (NEVER engine
  // stand-up, eviction, sit-out, or blind-off tests!). Stale allowlist entries fail CI too,
  // so this set can only shrink over time.
  const LEGACY_FAKE_ENGINE_DOUBLE_ALLOWLIST = new Set<string>([
    'engine/HorsePloEliteOverhaul.test.ts',
    'handlers/aForgedRequestActsOnlyForItsToken.test.ts',
    'handlers/adminActiveStaff.test.ts',
    'handlers/adminDiamondStaff.test.ts',
    'handlers/adminKickOccupancy.test.ts',
    'handlers/handlers.test.ts',
    'handlers/leaveOccupancy.test.ts',
    'http/aForgedArenaRequestIsRefused.test.ts',
    'services/HorseGameWaitlistYield.test.ts',
    'services/HorseRegulars.test.ts',
    'services/HorseSitOutChoice.test.ts',
    'services/HorseTournamentCommitment.seated.test.ts',
    'services/LightningBankTheWinDoor.test.ts',
    'services/TheHighStakeHoldemTopUpIsForThreeArchetypes.test.ts',
    'services/aPlayersOwnSitOutIsNotUndoneByAHorseController.test.ts',
    'services/anExtraTableYieldsToAnOwedMain.law.test.ts',
  ]);

  const targetTests = walkTsFiles(SERVER_SRC, (rel) =>
    STANDUP_OR_EVICTION_TEST_RE.test(rel)
  ).sort();

  const allServerTests = walkTsFiles(
    SERVER_SRC,
    (rel) =>
      rel.endsWith('.test.ts') &&
      rel !== 'engine/everyLeaveTableCallerClassifiesHandCount.law.test.ts'
  ).sort();

  it('scans the critical Lightning stand-up, sit-out, and blind-off law test files (none allowlisted)', () => {
    expect(targetTests).toContain(
      'engine/aPlayerWhosePoolSessionEndedLeavesItsAnchorSeat.law.test.ts'
    );
    expect(targetTests).toContain(
      'engine/aSatOutLightningSeatOwingHandsEntersBlindOff.law.test.ts'
    );
    expect(targetTests).toContain('engine/aSatOutLightningPlayerIsOnTheCashSitOutClock.test.ts');
    expect(targetTests).toContain('engine/aQueuedLightningLeaveOwingHandsReturnsToThePool.test.ts');
    expect(targetTests).toContain('engine/restoreBlindOffZeroOwed.test.ts');
    for (const critical of targetTests) {
      expect(LEGACY_FAKE_ENGINE_DOUBLE_ALLOWLIST.has(critical), critical).toBe(false);
    }
  });

  it('zero non-allowlisted test files anywhere in server/src mock or stub leaveTable, and allowlist has zero stale entries', () => {
    const violations: string[] = [];
    const staleAllowlist: string[] = [];
    for (const rel of allServerTests) {
      const hits = findLeaveTableMocksInTestFile(rel);
      if (LEGACY_FAKE_ENGINE_DOUBLE_ALLOWLIST.has(rel)) {
        if (hits.length === 0) staleAllowlist.push(rel);
      } else {
        violations.push(...hits);
      }
    }
    expect(violations).toEqual([]);
    expect(staleAllowlist).toEqual([]);
  });

  it('self-tests: AST guards reject every caller-extraction, falsy-interactive, ReturnStatement, and test-mock bypass', () => {
    // 1. Parenthesized callee, .call, .apply, .bind are discovered as callers.
    const indirect = analyzeNonTestSource(
      'synthetic/indirect.ts',
      `
      function f(e: any, uid: string) {
        (e.leaveTable)(uid);
        e.leaveTable.call(e, uid);
        e.leaveTable.apply(e, [uid]);
        e.leaveTable.bind(e)(uid);
      }
      `
    );
    expect(indirect.callers.length).toBeGreaterThanOrEqual(4);

    // 2. Non-call property extraction & destructuring are rejected.
    const extracted = analyzeNonTestSource(
      'synthetic/extract.ts',
      `
      function g(e: any) {
        const fn = e.leaveTable;
        const { leaveTable } = e;
        return [fn, leaveTable];
      }
      `
    );
    expect(extracted.escapedRefs.length).toBeGreaterThanOrEqual(2);

    // 3. Interactive callers with literal false / undefined / null confirmHandCount fail.
    for (const bad of [
      '{ confirmHandCount: false }',
      '{ confirmHandCount: undefined }',
      '{ confirmHandCount: null }',
      '{ ...(cond ? { confirmHandCount: false } : {}) }',
    ]) {
      const sf = ts.createSourceFile('bad.ts', `const o = ${bad};`, ts.ScriptTarget.Latest, true);
      const decl = (sf.statements[0] as ts.VariableStatement).declarationList.declarations[0];
      expect(
        hasConditionalConfirmHandCount(decl.initializer as ts.ObjectLiteralExpression, sf),
        bad
      ).toBe(false);
    }

    // 4. confirmIfOwed with dead non-returned `{ confirmHandCount: true }` fails.
    const fakeRotator = checkConfirmIfOwedSource(
      'synthetic/rotator.ts',
      `class R { confirmIfOwed() { const unused = { confirmHandCount: true }; return []; } }`
    );
    expect(fakeRotator.foundMethod).toBe(true);
    expect(fakeRotator.returnsConfirmTrue).toBe(false);

    // 5. All test-mock bypass vectors fail.
    const mockBypassSnippets: ReadonlyArray<[string, string]> = [
      ['non-chained spyOn', `const s = vi.spyOn(e, 'leaveTable'); s.mockResolvedValue({});`],
      ['Object.assign', `Object.assign(e, { leaveTable: async () => ({ success: true }) });`],
      [
        'Object.defineProperties',
        `Object.defineProperties(e, { leaveTable: { value: () => ({ success: true }) } });`,
      ],
      ['Reflect.set', `Reflect.set(e, 'leaveTable', () => ({ success: true }));`],
      ['plain arrow double', `const fake = { leaveTable: () => ({ success: true }) };`],
      [
        'method shorthand double',
        `const fake = { async leaveTable() { return { success: true }; } };`,
      ],
    ];
    for (const [label, code] of mockBypassSnippets) {
      expect(findLeaveTableMocksInSource('synthetic.test.ts', code).length, label).toBeGreaterThan(
        0
      );
    }

    // 6. Read-only spy (no mock* call) stays allowed.
    expect(
      findLeaveTableMocksInSource(
        'synthetic.test.ts',
        `const spy = vi.spyOn(e, 'leaveTable'); expect(spy).toHaveBeenCalledTimes(1);`
      )
    ).toEqual([]);
  });
});
