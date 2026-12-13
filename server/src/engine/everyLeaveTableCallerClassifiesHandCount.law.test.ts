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

function isLeaveTableCallee(expr: ts.Expression): boolean {
  if (ts.isPropertyAccessExpression(expr) && expr.name.text === 'leaveTable') return true;
  if (
    ts.isElementAccessExpression(expr) &&
    (ts.isStringLiteral(expr.argumentExpression) ||
      ts.isNoSubstitutionTemplateLiteral(expr.argumentExpression)) &&
    expr.argumentExpression.text === 'leaveTable'
  ) {
    return true;
  }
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
  return expected
    ? prop.initializer.kind === ts.SyntaxKind.TrueKeyword
    : prop.initializer.kind === ts.SyntaxKind.FalseKeyword;
}

function spreadsConfirmIfOwed(arg: ts.Expression, sf: ts.SourceFile): boolean {
  if (!ts.isSpreadElement(arg)) return false;
  const inner = arg.expression;
  if (!ts.isCallExpression(inner) || !ts.isPropertyAccessExpression(inner.expression)) return false;
  return (
    inner.expression.name.text === 'confirmIfOwed' &&
    inner.expression.expression.getText(sf) === 'this'
  );
}

function hasConditionalConfirmHandCount(
  obj: ts.ObjectLiteralExpression,
  sf: ts.SourceFile
): boolean {
  if (getObjectProp(obj, 'confirmHandCount', sf)) return true;
  for (const prop of obj.properties) {
    if (!ts.isSpreadAssignment(prop)) continue;
    let found = false;
    const scan = (n: ts.Node): void => {
      if (
        (ts.isPropertyAssignment(n) || ts.isShorthandPropertyAssignment(n)) &&
        n.name.getText(sf).replace(/^['"]|['"]$/g, '') === 'confirmHandCount'
      ) {
        found = true;
      }
      if (!found) ts.forEachChild(n, scan);
    };
    scan(prop.expression);
    if (found) return true;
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

function discoverAllLeaveTableCallers(): DiscoveredCaller[] {
  const files = walkTsFiles(
    SERVER_SRC,
    (rel) => !rel.endsWith('.test.ts') && !rel.endsWith('.spec.ts')
  ).sort();
  const discovered: DiscoveredCaller[] = [];
  for (const rel of files) {
    const src = readFileSync(join(SERVER_SRC, rel), 'utf8');
    if (!src.includes('leaveTable')) continue;
    const sf = ts.createSourceFile(rel, src, ts.ScriptTarget.Latest, true);
    const countsByEnclosing = new Map<string, number>();
    const visit = (node: ts.Node): void => {
      if (ts.isCallExpression(node) && isLeaveTableCallee(node.expression)) {
        const enc = enclosingName(node, sf);
        const idx = countsByEnclosing.get(enc) ?? 0;
        countsByEnclosing.set(enc, idx + 1);
        const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
        discovered.push({
          key: `${rel}::${enc}#${idx}`,
          file: rel,
          line,
          call: node,
          sf,
        });
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
  }
  return discovered;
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

function findLeaveTableMocksInTestFile(rel: string): string[] {
  const src = readFileSync(join(SERVER_SRC, rel), 'utf8');
  if (!src.includes('leaveTable')) return [];
  const sf = ts.createSourceFile(rel, src, ts.ScriptTarget.Latest, true);
  const violations: string[] = [];

  const lineOf = (n: ts.Node) => sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1;

  const visit = (node: ts.Node): void => {
    // 1. Direct property assignment: `e.leaveTable = ...` or `e['leaveTable'] = ...`
    if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      isLeaveTableCallee(node.left)
    ) {
      violations.push(`${rel}:${lineOf(node)} assigns directly to leaveTable`);
    }

    // 2. Object.defineProperty(target, 'leaveTable', ...)
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      node.expression.name.text === 'defineProperty' &&
      node.arguments.length >= 2 &&
      (ts.isStringLiteral(node.arguments[1]) ||
        ts.isNoSubstitutionTemplateLiteral(node.arguments[1])) &&
      node.arguments[1].text === 'leaveTable'
    ) {
      violations.push(`${rel}:${lineOf(node)} redefines leaveTable via Object.defineProperty`);
    }

    // 3. `vi.spyOn(target, 'leaveTable').mockResolvedValue(...)` / `.mockImplementation(...)` etc.
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      STUB_METHODS.has(node.expression.name.text)
    ) {
      let base: ts.Expression = node.expression.expression;
      while (ts.isCallExpression(base) && ts.isPropertyAccessExpression(base.expression)) {
        if (
          base.expression.name.text === 'spyOn' &&
          base.arguments.length >= 2 &&
          (ts.isStringLiteral(base.arguments[1]) ||
            ts.isNoSubstitutionTemplateLiteral(base.arguments[1])) &&
          base.arguments[1].text === 'leaveTable'
        ) {
          violations.push(
            `${rel}:${lineOf(node)} stubs leaveTable via spyOn(...).${node.expression.name.text}(...)`
          );
          break;
        }
        base = base.expression.expression;
      }
    }

    // 4. Inline stub property on an engine double: `{ leaveTable: vi.fn(...) }`
    if (
      ts.isPropertyAssignment(node) &&
      node.name.getText(sf).replace(/^['"]|['"]$/g, '') === 'leaveTable'
    ) {
      const initText = node.initializer.getText(sf);
      if (/\bvi\.fn\b/.test(initText)) {
        violations.push(`${rel}:${lineOf(node)} mocks leaveTable with vi.fn(...)`);
      }
    }

    ts.forEachChild(node, visit);
  };

  visit(sf);
  return violations;
}

describe('AST contract law: every .leaveTable( caller classifies its hand-count behavior', () => {
  const discovered = discoverAllLeaveTableCallers();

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
      const optArg = args[1];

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
        if (ts.isObjectLiteralExpression(optArg)) {
          expect(
            hasBooleanLiteralProp(optArg, 'confirmHandCount', true, d.sf),
            `${d.key}:${d.line} (non-interactive-confirm) must pass confirmHandCount: true`
          ).toBe(true);
          expect(
            hasBooleanLiteralProp(optArg, 'forced', true, d.sf),
            `${d.key}:${d.line} (non-interactive-confirm) must NEVER pass forced: true`
          ).toBe(false);
        } else {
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
          `${d.key}:${d.line} (interactive) must wire confirmHandCount from client confirmation`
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

  it('HorseSessionRotator.confirmIfOwed returns { confirmHandCount: true } when hands are owed', () => {
    const rel = 'services/HorseSessionRotator.ts';
    const src = readFileSync(join(SERVER_SRC, rel), 'utf8');
    const sf = ts.createSourceFile(rel, src, ts.ScriptTarget.Latest, true);
    let foundMethod = false;
    let returnsConfirmTrue = false;
    let returnsForcedTrue = false;

    const visit = (node: ts.Node): void => {
      if (ts.isMethodDeclaration(node) && node.name.getText(sf) === 'confirmIfOwed') {
        foundMethod = true;
        const scan = (inner: ts.Node): void => {
          if (ts.isObjectLiteralExpression(inner)) {
            if (hasBooleanLiteralProp(inner, 'confirmHandCount', true, sf))
              returnsConfirmTrue = true;
            if (hasBooleanLiteralProp(inner, 'forced', true, sf)) returnsForcedTrue = true;
          }
          ts.forEachChild(inner, scan);
        };
        if (node.body) scan(node.body);
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);

    expect(foundMethod).toBe(true);
    expect(returnsConfirmTrue).toBe(true);
    expect(returnsForcedTrue).toBe(false);
  });
});

describe('AST contract law: stand-up / eviction / blind-off law tests never mock leaveTable', () => {
  const STANDUP_OR_EVICTION_TEST_RE =
    /^engine\/.*(?:poolsessionended|standup|sitout|blindoff|evict|owedleave|leaveowinghands|restoreblindoff).*\.test\.ts$/i;

  const targetTests = walkTsFiles(SERVER_SRC, (rel) =>
    STANDUP_OR_EVICTION_TEST_RE.test(rel)
  ).sort();

  it('scans the critical Lightning stand-up, sit-out, and blind-off law test files', () => {
    expect(targetTests).toContain(
      'engine/aPlayerWhosePoolSessionEndedLeavesItsAnchorSeat.law.test.ts'
    );
    expect(targetTests).toContain(
      'engine/aSatOutLightningSeatOwingHandsEntersBlindOff.law.test.ts'
    );
    expect(targetTests).toContain('engine/aSatOutLightningPlayerIsOnTheCashSitOutClock.test.ts');
    expect(targetTests).toContain('engine/aQueuedLightningLeaveOwingHandsReturnsToThePool.test.ts');
    expect(targetTests).toContain('engine/restoreBlindOffZeroOwed.test.ts');
  });

  it('none of the stand-up / eviction / blind-off engine tests mock or stub leaveTable', () => {
    const violations: string[] = [];
    for (const rel of targetTests) {
      violations.push(...findLeaveTableMocksInTestFile(rel));
    }
    expect(violations).toEqual([]);
  });
});
