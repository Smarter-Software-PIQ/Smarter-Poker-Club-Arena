#!/usr/bin/env node
/**
 * SHIFT-LEFT ANTI-FLAKE DETERMINISM GUARD (server test suite — TypeScript AST).
 *
 * Parses every test file under `server/{src,qualification,scripts,standby,tests}`
 * with the TypeScript compiler AST (`ts.createSourceFile`) and enforces
 * per-scope (`describe` / `it` / `test` / `beforeEach` / `beforeAll`)
 * determinism invariants:
 *
 *   1. Clock reads (`dateNow`): `Date.now`, `new Date()` (0 args), `Date()` (0 args),
 *      `Date['now']`, `globalThis.Date` / `globalThis['Date']`, destructuring
 *      (`const { now } = Date`), aliases (`const f = Date.now`, `.bind`, `Reflect.apply`),
 *      `getTimezoneOffset()`, and timezone-unpinned `toLocale*String()` calls.
 *   2. Math RNG (`mathRandom`): `Math.random`, `Math['random']`, `globalThis.Math`,
 *      destructuring (`const { random } = Math`), aliases, `.bind`, `Reflect.apply`.
 *   3. Crypto RNG (`cryptoRandom`): `crypto.randomUUID()`, `crypto.randomInt()`,
 *      `crypto.randomBytes()` (global, `globalThis.crypto`, or imported from `node:crypto`/`crypto`).
 *   4. High-res clock (`hrtime`): `process.hrtime` / `process.hrtime.bigint()`.
 *   5. Real sleeps (`realSleep`): `setTimeout(..., >0)` when timers are not faked.
 *   6. Fake clocks (`fakeClock`): every `vi.useFakeTimers(...)` call is checked
 *      individually in its scope. Accepts ES6 shorthand `{ now }` as well as
 *      `{ now: ... }`, rejects wall-clock pins (`{ now: Date.now() }`,
 *      `vi.setSystemTime(new Date())`), and rejects bare `useFakeTimers()` with
 *      no valid pinned instant in scope.
 *   7. Wall-clock-advancing fake timers (`shouldAdvanceTime`): flags
 *      `vi.useFakeTimers({ shouldAdvanceTime: true })` (still tied to real wall clock).
 *   8. Timer / spy cleanup (`uncleanedTimers`): requires `useRealTimers()` in
 *      `afterEach`/`afterAll`/`finally` whenever `useFakeTimers()` is called, and
 *      `mockRestore()`/`restoreAllMocks()` in `afterEach`/`afterAll`/`finally`
 *      whenever clock/RNG `vi.spyOn(...)` is called.
 *   9. Exemptions: `// @determinism-exempt: <reason>` must live in a real comment
 *      and carry a documented reason of at least 15 non-whitespace characters.
 *
 * Pre-existing files are frozen in `scripts/ci/server-test-determinism-baseline.json`
 * as a strict count ratchet:
 *   - New test files have ZERO allowance.
 *   - Grandfathered files cannot increase any counter.
 *   - Fixing a grandfathered file requires shrinking/removing its baseline entry.
 */
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, extname, join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import ts from 'typescript';

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = resolve(SCRIPT_DIR, '../..');
export const DEFAULT_BASELINE_PATH = join(SCRIPT_DIR, 'server-test-determinism-baseline.json');

export const SERVER_TEST_ROOTS = [
  join('server', 'src'),
  join('server', 'qualification'),
  join('server', 'scripts'),
  join('server', 'standby'),
  join('server', 'tests'),
];

const TEST_FILE_RE = /\.(?:test|spec)\.(?:ts|tsx|mts|cts|js|jsx|mjs|cjs)$/;
const MIN_EXEMPT_REASON_LEN = 15;

// Sound, lossless token pre-filter: if NONE of these tokens (or JS \u/\x escapes
// that could spell one) appear anywhere in the source text, the AST walker
// mathematically cannot match any clock, RNG, timer, spy, or exemption pattern.
const DETERMINISM_PREFILTER_RE =
  /Date|random|crypto|hrtime|setTimeout|setInterval|useFakeTimers|setSystemTime|spyOn|stubGlobal|determinism-exempt|Locale|Timezone|performance|\\u|\\x/;
const GLOBAL_OBJECT_TOKEN_RE = /\b(?:globalThis|window|self|global)\b/;

export function mightContainDeterminismSignal(source) {
  if (DETERMINISM_PREFILTER_RE.test(source)) return true;
  if (GLOBAL_OBJECT_TOKEN_RE.test(source) && /\bMath\b/.test(source)) return true;
  return false;
}

const GLOBAL_OBJECTS = new Set(['globalThis', 'window', 'self', 'global']);
const CRYPTO_RANDOM_METHODS = new Set(['randomUUID', 'randomInt', 'randomBytes']);
const LOCALE_DATE_METHODS = new Set([
  'toLocaleString',
  'toLocaleDateString',
  'toLocaleTimeString',
]);

function scriptKindFor(relPath) {
  switch (extname(relPath).toLowerCase()) {
    case '.tsx':
      return ts.ScriptKind.TSX;
    case '.jsx':
      return ts.ScriptKind.JSX;
    case '.js':
    case '.mjs':
    case '.cjs':
      return ts.ScriptKind.JS;
    default:
      return ts.ScriptKind.TS;
  }
}

function lineOf(sf, node) {
  return sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
}

function unwrapExpr(node) {
  let cur = node;
  while (cur) {
    if (
      ts.isParenthesizedExpression(cur) ||
      ts.isAsExpression(cur) ||
      ts.isTypeAssertionExpression(cur) ||
      ts.isNonNullExpression(cur) ||
      (ts.isSatisfiesExpression && ts.isSatisfiesExpression(cur))
    ) {
      cur = cur.expression;
    } else {
      break;
    }
  }
  return cur;
}

function getStringLiteralValue(node) {
  const n = unwrapExpr(node);
  if (!n) return null;
  if (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)) {
    return n.text;
  }
  return null;
}

function getPropName(node) {
  if (ts.isPropertyAccessExpression(node)) return node.name.text;
  if (ts.isElementAccessExpression(node)) return getStringLiteralValue(node.argumentExpression);
  return null;
}

function isGlobalRoot(node, name) {
  const n = unwrapExpr(node);
  if (!n) return false;
  if (ts.isIdentifier(n) && n.text === name) return true;
  if (ts.isPropertyAccessExpression(n) || ts.isElementAccessExpression(n)) {
    const obj = unwrapExpr(n.expression);
    if (ts.isIdentifier(obj) && GLOBAL_OBJECTS.has(obj.text) && getPropName(n) === name) {
      return true;
    }
  }
  return false;
}

function isViOrJest(node) {
  const n = unwrapExpr(node);
  return ts.isIdentifier(n) && (n.text === 'vi' || n.text === 'jest');
}

function isAssignmentTarget(node) {
  let cur = node;
  while (cur && cur.parent && ts.isParenthesizedExpression(cur.parent)) {
    cur = cur.parent;
  }
  const p = cur?.parent;
  if (!p) return false;
  if (
    ts.isBinaryExpression(p) &&
    p.left === cur &&
    p.operatorToken.kind === ts.SyntaxKind.EqualsToken
  ) {
    return true;
  }
  return false;
}

function isInsideTypeof(node) {
  let cur = node;
  while (cur && cur.parent) {
    if (ts.isTypeOfExpression(cur.parent)) return true;
    if (ts.isPropertyAccessExpression(cur.parent) || ts.isElementAccessExpression(cur.parent)) {
      cur = cur.parent;
      continue;
    }
    break;
  }
  return false;
}

function isPositiveNumericLiteral(node) {
  const n = unwrapExpr(node);
  if (!n) return false;
  if (ts.isNumericLiteral(n)) return Number(n.text) > 0;
  if (
    ts.isPrefixUnaryExpression(n) &&
    n.operator === ts.SyntaxKind.PlusToken &&
    ts.isNumericLiteral(n.operand)
  ) {
    return Number(n.operand.text) > 0;
  }
  return false;
}

function isDateNowAccess(node) {
  if (!ts.isPropertyAccessExpression(node) && !ts.isElementAccessExpression(node)) return false;
  return isGlobalRoot(node.expression, 'Date') && getPropName(node) === 'now';
}

function isMathRandomAccess(node) {
  if (!ts.isPropertyAccessExpression(node) && !ts.isElementAccessExpression(node)) return false;
  return isGlobalRoot(node.expression, 'Math') && getPropName(node) === 'random';
}

function isHrtimeAccess(node) {
  if (!ts.isPropertyAccessExpression(node) && !ts.isElementAccessExpression(node)) return false;
  return isGlobalRoot(node.expression, 'process') && getPropName(node) === 'hrtime';
}

function isCryptoRandomAccess(node, cryptoObjImports) {
  if (!ts.isPropertyAccessExpression(node) && !ts.isElementAccessExpression(node)) return false;
  const prop = getPropName(node);
  if (!prop || !CRYPTO_RANDOM_METHODS.has(prop)) return false;
  const obj = unwrapExpr(node.expression);
  if (isGlobalRoot(obj, 'crypto')) return true;
  if (ts.isIdentifier(obj) && cryptoObjImports.has(obj.text)) return true;
  return false;
}

function isWallClockExpr(node) {
  const n = unwrapExpr(node);
  if (!n) return false;
  // new Date() (0 args) or new Date(<wallClock>)
  if (ts.isNewExpression(n) && isGlobalRoot(n.expression, 'Date')) {
    const args = n.arguments ?? [];
    if (args.length === 0) return true;
    return args.some((a) => isWallClockExpr(a));
  }
  // Date() (0 args) or Date.now()
  if (ts.isCallExpression(n)) {
    const callee = unwrapExpr(n.expression);
    if (isGlobalRoot(callee, 'Date') && n.arguments.length === 0) return true;
    if (isDateNowAccess(callee)) return true;
    // e.g. Number(new Date()), Math.floor(Date.now() / 1000)
    if (n.arguments.some((a) => isWallClockExpr(a))) return true;
    return false;
  }
  if (isDateNowAccess(n)) return true;
  if (ts.isBinaryExpression(n)) {
    return isWallClockExpr(n.left) || isWallClockExpr(n.right);
  }
  if (ts.isPrefixUnaryExpression(n)) {
    return isWallClockExpr(n.operand);
  }
  return false;
}

function getPropertyNameText(nameNode) {
  if (!nameNode) return null;
  if (ts.isIdentifier(nameNode) || ts.isStringLiteral(nameNode) || ts.isNumericLiteral(nameNode)) {
    return nameNode.text;
  }
  if (ts.isComputedPropertyName(nameNode)) {
    return getStringLiteralValue(nameNode.expression);
  }
  return null;
}

function parseExemptComments(source, sf) {
  const scanner = ts.createScanner(ts.ScriptTarget.Latest, /* skipTrivia */ false, sf.languageVariant, source);
  let exempt = false;
  const invalidExemptLines = [];
  let token = scanner.scan();
  while (token !== ts.SyntaxKind.EndOfFileToken) {
    if (
      token === ts.SyntaxKind.SingleLineCommentTrivia ||
      token === ts.SyntaxKind.MultiLineCommentTrivia
    ) {
      const text = scanner.getTokenText();
      const idx = text.indexOf('@determinism-exempt:');
      if (idx !== -1) {
        const after = text
          .slice(idx + '@determinism-exempt:'.length)
          .replace(/\*\/$/, '')
          .replace(/^\s*\*?/gm, '')
          .trim();
        if (after.length >= MIN_EXEMPT_REASON_LEN) {
          exempt = true;
        } else {
          const pos = scanner.getTokenPos();
          invalidExemptLines.push(sf.getLineAndCharacterOfPosition(pos).line + 1);
        }
      }
    }
    token = scanner.scan();
  }
  return { exempt, invalidExemptLines };
}

function extractRootCalleeIdent(expr) {
  let cur = unwrapExpr(expr);
  while (cur) {
    if (ts.isIdentifier(cur)) return cur.text;
    if (ts.isPropertyAccessExpression(cur) || ts.isElementAccessExpression(cur)) {
      cur = unwrapExpr(cur.expression);
    } else if (ts.isCallExpression(cur)) {
      cur = unwrapExpr(cur.expression);
    } else {
      return null;
    }
  }
  return null;
}

function getTestCallInfo(callExpr) {
  const callee = unwrapExpr(callExpr.expression);
  // Skip bare `.each(...)` outer builder call; wait for the invoked `describe.each(...)(title, fn)`.
  if (
    ts.isPropertyAccessExpression(callee) &&
    callee.name.text === 'each' &&
    callExpr.parent &&
    ts.isCallExpression(callExpr.parent) &&
    callExpr.parent.expression === callExpr
  ) {
    return null;
  }
  const root = extractRootCalleeIdent(callee);
  if (!root) return null;
  let kind = null;
  if (root === 'describe' || root === 'suite') kind = 'describe';
  else if (root === 'it' || root === 'test') kind = 'test';
  else if (root === 'beforeEach' || root === 'beforeAll') kind = 'before';
  else if (root === 'afterEach' || root === 'afterAll' || root === 'onTestFinished') kind = 'after';
  else return null;

  // Find the callback function argument (ArrowFunction or FunctionExpression).
  let callback = null;
  for (let i = callExpr.arguments.length - 1; i >= 0; i--) {
    const arg = unwrapExpr(callExpr.arguments[i]);
    if (ts.isArrowFunction(arg) || ts.isFunctionExpression(arg)) {
      callback = arg;
      break;
    }
  }
  if (!callback) return null;
  return { kind, callback };
}

function analyzeFakeTimersCall(callExpr, sf) {
  const line = lineOf(sf, callExpr);
  let hasValidNow = false;
  let hasWallClockNow = false;
  let hasShouldAdvanceTime = false;
  let fakesDate = true;
  let fakesSetTimeout = true;

  const firstArg = callExpr.arguments.length > 0 ? unwrapExpr(callExpr.arguments[0]) : null;
  if (firstArg && ts.isObjectLiteralExpression(firstArg)) {
    for (const prop of firstArg.properties) {
      if (ts.isShorthandPropertyAssignment(prop)) {
        if (prop.name.text === 'now') {
          hasValidNow = true;
        }
      } else if (ts.isPropertyAssignment(prop)) {
        const key = getPropertyNameText(prop.name);
        if (key === 'now') {
          if (isWallClockExpr(prop.initializer)) {
            hasWallClockNow = true;
          } else {
            hasValidNow = true;
          }
        } else if (key === 'shouldAdvanceTime') {
          const val = unwrapExpr(prop.initializer);
          if (val && val.kind === ts.SyntaxKind.TrueKeyword) {
            hasShouldAdvanceTime = true;
          }
        } else if (key === 'toFake') {
          const val = unwrapExpr(prop.initializer);
          if (val && ts.isArrayLiteralExpression(val)) {
            const items = new Set(
              val.elements.map((e) => getStringLiteralValue(e)).filter((v) => v !== null)
            );
            fakesDate = items.has('Date');
            fakesSetTimeout = items.has('setTimeout');
          }
        }
      }
    }
  }

  return {
    line,
    hasValidNow,
    hasWallClockNow,
    hasShouldAdvanceTime,
    fakesDate,
    fakesSetTimeout,
  };
}

function collectCryptoImports(sf) {
  const cryptoFnImports = new Set();
  const cryptoObjImports = new Set();
  for (const stmt of sf.statements) {
    if (ts.isImportDeclaration(stmt)) {
      const mod = getStringLiteralValue(stmt.moduleSpecifier);
      if (mod !== 'node:crypto' && mod !== 'crypto') continue;
      const clause = stmt.importClause;
      if (!clause) continue;
      if (clause.name) cryptoObjImports.add(clause.name.text);
      const bindings = clause.namedBindings;
      if (!bindings) continue;
      if (ts.isNamespaceImport(bindings)) {
        cryptoObjImports.add(bindings.name.text);
      } else if (ts.isNamedImports(bindings)) {
        for (const el of bindings.elements) {
          const orig = el.propertyName ? el.propertyName.text : el.name.text;
          if (CRYPTO_RANDOM_METHODS.has(orig)) {
            cryptoFnImports.add(el.name.text);
          }
        }
      }
    }
  }
  return { cryptoFnImports, cryptoObjImports };
}

function hasTimeZoneOption(callExpr) {
  if (callExpr.arguments.length < 2) return false;
  const opts = unwrapExpr(callExpr.arguments[1]);
  if (!opts || !ts.isObjectLiteralExpression(opts)) return false;
  return opts.properties.some((prop) => {
    if (ts.isShorthandPropertyAssignment(prop)) return prop.name.text === 'timeZone';
    if (ts.isPropertyAssignment(prop)) return getPropertyNameText(prop.name) === 'timeZone';
    return false;
  });
}

function isCleanupCall(callExpr, kind) {
  const callee = unwrapExpr(callExpr.expression);
  if (!ts.isPropertyAccessExpression(callee) && !ts.isElementAccessExpression(callee)) return false;
  const prop = getPropName(callee);
  if (kind === 'timers') {
    return isViOrJest(callee.expression) && prop === 'useRealTimers';
  }
  if (kind === 'spy') {
    if (prop === 'mockRestore') return true;
    return isViOrJest(callee.expression) && prop === 'restoreAllMocks';
  }
  return false;
}

function collectCleanupInfo(sf) {
  // First collect helper function names in the file that invoke useRealTimers or restoreAllMocks/mockRestore.
  const timerCleanupHelpers = new Set();
  const spyCleanupHelpers = new Set();

  function bodyCallsCleanup(node, kind) {
    let found = false;
    function visit(n) {
      if (found) return;
      if (ts.isCallExpression(n) && isCleanupCall(n, kind)) {
        found = true;
        return;
      }
      ts.forEachChild(n, visit);
    }
    visit(node);
    return found;
  }

  function collectHelpers(node) {
    if (ts.isFunctionDeclaration(node) && node.name && node.body) {
      if (bodyCallsCleanup(node.body, 'timers')) timerCleanupHelpers.add(node.name.text);
      if (bodyCallsCleanup(node.body, 'spy')) spyCleanupHelpers.add(node.name.text);
    } else if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.initializer
    ) {
      const init = unwrapExpr(node.initializer);
      if (ts.isArrowFunction(init) || ts.isFunctionExpression(init)) {
        if (bodyCallsCleanup(init.body, 'timers')) timerCleanupHelpers.add(node.name.text);
        if (bodyCallsCleanup(init.body, 'spy')) spyCleanupHelpers.add(node.name.text);
      }
    }
    ts.forEachChild(node, collectHelpers);
  }
  collectHelpers(sf);

  let hasTimerCleanupInHookOrFinally = false;
  let hasSpyCleanupInHookOrFinally = false;

  function scanCleanupBlock(node) {
    function visit(n) {
      if (ts.isCallExpression(n)) {
        if (isCleanupCall(n, 'timers')) hasTimerCleanupInHookOrFinally = true;
        if (isCleanupCall(n, 'spy')) hasSpyCleanupInHookOrFinally = true;
        const callee = unwrapExpr(n.expression);
        if (ts.isIdentifier(callee)) {
          if (timerCleanupHelpers.has(callee.text)) hasTimerCleanupInHookOrFinally = true;
          if (spyCleanupHelpers.has(callee.text)) hasSpyCleanupInHookOrFinally = true;
        }
      }
      ts.forEachChild(n, visit);
    }
    visit(node);
  }

  function walkForCleanupBlocks(node) {
    if (ts.isTryStatement(node) && node.finallyBlock) {
      scanCleanupBlock(node.finallyBlock);
    }
    if (ts.isCallExpression(node)) {
      const info = getTestCallInfo(node);
      if (info && info.kind === 'after') {
        scanCleanupBlock(info.callback.body);
      }
    }
    ts.forEachChild(node, walkForCleanupBlocks);
  }
  walkForCleanupBlocks(sf);

  return { hasTimerCleanupInHookOrFinally, hasSpyCleanupInHookOrFinally };
}

export function analyzeTestSource(source, relPath = '<memory>', options = {}) {
  const forceParse = Boolean(options?.forceParse);
  if (!forceParse && !mightContainDeterminismSignal(source)) {
    return {
      relPath,
      exempt: false,
      invalidExemptLines: [],
      clockPinned: false,
      randomPinned: false,
      clockTimeSet: false,
      dateNowLines: [],
      mathRandomLines: [],
      fakeClockLines: [],
      shouldAdvanceTimeLines: [],
      cryptoRandomLines: [],
      hrtimeLines: [],
      realSleepLines: [],
      uncleanedTimerLines: [],
    };
  }

  const sf = ts.createSourceFile(relPath, source, ts.ScriptTarget.Latest, true, scriptKindFor(relPath));
  const { exempt, invalidExemptLines } = source.includes('@determinism-exempt:')
    ? parseExemptComments(source, sf)
    : { exempt: false, invalidExemptLines: [] };
  const { cryptoFnImports, cryptoObjImports } = collectCryptoImports(sf);

  const dateNowLines = [];
  const mathRandomLines = [];
  const fakeClockLines = [];
  const shouldAdvanceTimeLines = [];
  const cryptoRandomLines = [];
  const hrtimeLines = [];
  const realSleepLines = [];
  const allUseFakeTimersLines = [];
  const allClockOrRngSpyLines = [];

  let anyClockPinned = false;
  let anyRandomPinned = false;
  let anyClockTimeSet = false;

  function makeScope(parent) {
    return {
      clockPinned: parent ? parent.clockPinned : false,
      clockTimeSet: parent ? parent.clockTimeSet : false,
      timersFaked: parent ? parent.timersFaked : false,
      randomPinned: parent ? parent.randomPinned : false,
      cryptoRandomPinned: parent ? parent.cryptoRandomPinned : false,
      hrtimePinned: parent ? parent.hrtimePinned : false,
    };
  }

  function analyzeContainer(rootNode, parentScope, containerKind) {
    const scope = makeScope(parentScope);
    const localFakeTimerCalls = [];
    const childScopes = [];

    // Pass 1: collect pins active in this container (for file/describe: direct statements
    // + beforeEach/beforeAll callbacks, never peering into nested describe/it/test;
    // for test: everything inside the test body).
    function collectPins(node) {
      if (node !== rootNode && ts.isCallExpression(node)) {
        const testInfo = getTestCallInfo(node);
        if (testInfo) {
          if (testInfo.kind === 'describe' || testInfo.kind === 'test') {
            childScopes.push({ kind: testInfo.kind, body: testInfo.callback.body });
            return;
          }
          if (testInfo.kind === 'before') {
            collectPins(testInfo.callback.body);
            return;
          }
          if (testInfo.kind === 'after') {
            return;
          }
        }
      }

      if (ts.isCallExpression(node)) {
        const callee = unwrapExpr(node.expression);
        if (ts.isPropertyAccessExpression(callee) || ts.isElementAccessExpression(callee)) {
          const prop = getPropName(callee);
          if (isViOrJest(callee.expression)) {
            if (prop === 'useFakeTimers') {
              const info = analyzeFakeTimersCall(node, sf);
              localFakeTimerCalls.push(info);
              allUseFakeTimersLines.push(info.line);
              if (info.hasShouldAdvanceTime) {
                shouldAdvanceTimeLines.push(info.line);
              }
              if (info.hasValidNow) {
                scope.clockTimeSet = true;
                scope.clockPinned = true;
              } else if (!info.hasWallClockNow && info.fakesDate) {
                scope.clockPinned = true;
              }
              if (info.fakesSetTimeout && !info.hasShouldAdvanceTime) {
                scope.timersFaked = true;
              }
            } else if (prop === 'setSystemTime') {
              const arg = node.arguments.length > 0 ? node.arguments[0] : null;
              if (!arg || (isWallClockExpr(arg) && !scope.clockTimeSet)) {
                fakeClockLines.push(lineOf(sf, node));
              } else {
                scope.clockTimeSet = true;
                scope.clockPinned = true;
              }
            } else if (prop === 'spyOn' && node.arguments.length >= 2) {
              const target = unwrapExpr(node.arguments[0]);
              const method = getStringLiteralValue(node.arguments[1]);
              if (isGlobalRoot(target, 'Date') && method === 'now') {
                scope.clockPinned = true;
                scope.clockTimeSet = true;
                allClockOrRngSpyLines.push(lineOf(sf, node));
              } else if (isGlobalRoot(target, 'Math') && method === 'random') {
                scope.randomPinned = true;
                allClockOrRngSpyLines.push(lineOf(sf, node));
              } else if (
                (isGlobalRoot(target, 'crypto') ||
                  (ts.isIdentifier(target) && cryptoObjImports.has(target.text))) &&
                method &&
                CRYPTO_RANDOM_METHODS.has(method)
              ) {
                scope.cryptoRandomPinned = true;
                allClockOrRngSpyLines.push(lineOf(sf, node));
              } else if (
                (isGlobalRoot(target, 'process') && method === 'hrtime') ||
                (isHrtimeAccess(target) && method === 'bigint')
              ) {
                scope.hrtimePinned = true;
                allClockOrRngSpyLines.push(lineOf(sf, node));
              }
            } else if (prop === 'stubGlobal' && node.arguments.length >= 1) {
              const g = getStringLiteralValue(node.arguments[0]);
              if (g === 'Date') {
                scope.clockPinned = true;
                scope.clockTimeSet = true;
              } else if (g === 'Math') {
                scope.randomPinned = true;
              } else if (g === 'crypto') {
                scope.cryptoRandomPinned = true;
              }
            } else if (prop === 'mock' && node.arguments.length >= 1) {
              const mod = getStringLiteralValue(node.arguments[0]);
              if (mod === 'node:crypto' || mod === 'crypto') {
                scope.cryptoRandomPinned = true;
              }
            }
          }
        }
      }

      if (
        ts.isBinaryExpression(node) &&
        node.operatorToken.kind === ts.SyntaxKind.EqualsToken
      ) {
        const lhs = unwrapExpr(node.left);
        if (isDateNowAccess(lhs)) {
          scope.clockPinned = true;
          scope.clockTimeSet = true;
        } else if (isMathRandomAccess(lhs)) {
          scope.randomPinned = true;
        }
      }

      // For file/describe scope, do not let pins inside standalone helper functions leak unless
      // they are inside beforeEach/beforeAll (already handled above).
      if (
        (containerKind === 'file' || containerKind === 'describe') &&
        node !== rootNode &&
        (ts.isFunctionDeclaration(node) || ts.isFunctionExpression(node) || ts.isArrowFunction(node))
      ) {
        return;
      }

      ts.forEachChild(node, collectPins);
    }

    collectPins(rootNode);

    if (scope.clockPinned) anyClockPinned = true;
    if (scope.randomPinned) anyRandomPinned = true;
    if (scope.clockTimeSet) anyClockTimeSet = true;

    for (const info of localFakeTimerCalls) {
      if (info.hasWallClockNow) {
        fakeClockLines.push(info.line);
      } else if (!info.hasValidNow && !scope.clockTimeSet) {
        fakeClockLines.push(info.line);
      }
    }

    // Pass 2: inspect usages in this container (skipping nested describe/it/test bodies,
    // which are visited below with their own child scopes).
    function scanUsages(node) {
      if (node !== rootNode && ts.isCallExpression(node)) {
        const testInfo = getTestCallInfo(node);
        if (testInfo && (testInfo.kind === 'describe' || testInfo.kind === 'test')) {
          return;
        }
      }

      // 1. new Date() (0 args)
      if (ts.isNewExpression(node) && isGlobalRoot(node.expression, 'Date')) {
        if ((node.arguments?.length ?? 0) === 0 && !scope.clockPinned) {
          dateNowLines.push(lineOf(sf, node));
        }
        // Visit arguments (if any) without re-flagging node.expression (`globalThis.Date`)
        for (const arg of node.arguments ?? []) scanUsages(arg);
        return;
      }

      // 2. Call expressions: Date(), setTimeout(..., >0), imported crypto fns, locale/tz calls
      if (ts.isCallExpression(node)) {
        const callee = unwrapExpr(node.expression);
        // Date() with 0 args
        if (isGlobalRoot(callee, 'Date') && node.arguments.length === 0) {
          if (!scope.clockPinned) dateNowLines.push(lineOf(sf, node));
          return;
        }
        // Real setTimeout(..., >0) sleep without fake timers
        if (
          isGlobalRoot(callee, 'setTimeout') &&
          node.arguments.length >= 2 &&
          isPositiveNumericLiteral(node.arguments[1]) &&
          !scope.timersFaked
        ) {
          realSleepLines.push(lineOf(sf, node));
        }
        // Imported crypto randomUUID/randomInt/randomBytes(...)
        if (
          ts.isIdentifier(callee) &&
          cryptoFnImports.has(callee.text) &&
          !scope.cryptoRandomPinned
        ) {
          cryptoRandomLines.push(lineOf(sf, node));
        }
        // .getTimezoneOffset() and unpinned .toLocale*String()
        if (ts.isPropertyAccessExpression(callee) || ts.isElementAccessExpression(callee)) {
          const prop = getPropName(callee);
          if (prop === 'getTimezoneOffset' && !scope.clockPinned) {
            dateNowLines.push(lineOf(sf, node));
          } else if (
            prop &&
            LOCALE_DATE_METHODS.has(prop) &&
            !scope.clockPinned &&
            !hasTimeZoneOption(node)
          ) {
            // Flag on Date receivers or 0-arg toLocaleDateString/toLocaleTimeString;
            // for toLocaleString, avoid flagging pure numeric formatting like `(1000).toLocaleString()`
            // unless called with 0 args on a Date-like expression.
            const recv = unwrapExpr(callee.expression);
            const isNumericLiteralRecv =
              ts.isNumericLiteral(recv) ||
              (ts.isPrefixUnaryExpression(recv) && ts.isNumericLiteral(recv.operand));
            if (!isNumericLiteralRecv) {
              dateNowLines.push(lineOf(sf, node));
            }
          }
        }
      }

      // 3. Property/element accesses: Date.now, Math.random, crypto.random*, process.hrtime,
      //    and standalone globalThis.Date / globalThis['Date'] / globalThis.Math aliases
      if (
        (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) &&
        !isAssignmentTarget(node) &&
        !isInsideTypeof(node)
      ) {
        if (isDateNowAccess(node)) {
          if (!scope.clockPinned) dateNowLines.push(lineOf(sf, node));
          return;
        }
        if (isMathRandomAccess(node)) {
          if (!scope.randomPinned) mathRandomLines.push(lineOf(sf, node));
          return;
        }
        if (isCryptoRandomAccess(node, cryptoObjImports)) {
          if (!scope.cryptoRandomPinned) cryptoRandomLines.push(lineOf(sf, node));
          return;
        }
        if (isHrtimeAccess(node)) {
          if (!scope.hrtimePinned) hrtimeLines.push(lineOf(sf, node));
          return;
        }
        // Standalone globalThis.Date / globalThis['Date'] (not `.now` / `new` / `spyOn` / `.UTC` / `.parse`)
        const obj = unwrapExpr(node.expression);
        const prop = getPropName(node);
        if (ts.isIdentifier(obj) && GLOBAL_OBJECTS.has(obj.text)) {
          const parent = node.parent;
          const isMemberBase =
            parent &&
            (ts.isPropertyAccessExpression(parent) || ts.isElementAccessExpression(parent)) &&
            parent.expression === node;
          const isSpyTarget =
            parent &&
            ts.isCallExpression(parent) &&
            parent.arguments[0] === node &&
            (ts.isPropertyAccessExpression(parent.expression) ||
              ts.isElementAccessExpression(parent.expression)) &&
            isViOrJest(parent.expression.expression) &&
            getPropName(parent.expression) === 'spyOn';
          if (prop === 'Date' && !isMemberBase && !isSpyTarget && !scope.clockPinned) {
            dateNowLines.push(lineOf(sf, node));
            return;
          }
          if (prop === 'Math' && !isMemberBase && !isSpyTarget && !scope.randomPinned) {
            mathRandomLines.push(lineOf(sf, node));
            return;
          }
        }
      }

      // 4. Destructuring bindings: const { now } = Date, const { random } = Math,
      //    const { Date: D } = globalThis, const { randomUUID } = crypto, const { hrtime } = process
      if (
        ts.isVariableDeclaration(node) &&
        ts.isObjectBindingPattern(node.name) &&
        node.initializer
      ) {
        const init = unwrapExpr(node.initializer);
        const boundPropNames = new Set(
          node.name.elements.map((el) => {
            if (el.propertyName) return getPropertyNameText(el.propertyName);
            return ts.isIdentifier(el.name) ? el.name.text : null;
          })
        );
        if (isGlobalRoot(init, 'Date') && boundPropNames.has('now') && !scope.clockPinned) {
          dateNowLines.push(lineOf(sf, node));
        }
        if (isGlobalRoot(init, 'Math') && boundPropNames.has('random') && !scope.randomPinned) {
          mathRandomLines.push(lineOf(sf, node));
        }
        if (
          (isGlobalRoot(init, 'crypto') ||
            (ts.isIdentifier(init) && cryptoObjImports.has(init.text))) &&
          [...boundPropNames].some((p) => p && CRYPTO_RANDOM_METHODS.has(p)) &&
          !scope.cryptoRandomPinned
        ) {
          cryptoRandomLines.push(lineOf(sf, node));
        }
        if (isGlobalRoot(init, 'process') && boundPropNames.has('hrtime') && !scope.hrtimePinned) {
          hrtimeLines.push(lineOf(sf, node));
        }
        if (ts.isIdentifier(init) && GLOBAL_OBJECTS.has(init.text)) {
          if (boundPropNames.has('Date') && !scope.clockPinned) {
            dateNowLines.push(lineOf(sf, node));
          }
          if (boundPropNames.has('Math') && !scope.randomPinned) {
            mathRandomLines.push(lineOf(sf, node));
          }
        }
      }

      ts.forEachChild(node, scanUsages);
    }

    scanUsages(rootNode);

    for (const child of childScopes) {
      analyzeContainer(child.body, scope, child.kind);
    }
  }

  analyzeContainer(sf, null, 'file');

  const uncleanedTimerLines = [];
  if (!exempt && (allUseFakeTimersLines.length > 0 || allClockOrRngSpyLines.length > 0)) {
    const { hasTimerCleanupInHookOrFinally, hasSpyCleanupInHookOrFinally } = collectCleanupInfo(sf);
    if (allUseFakeTimersLines.length > 0 && !hasTimerCleanupInHookOrFinally) {
      uncleanedTimerLines.push(...allUseFakeTimersLines);
    }
    if (allClockOrRngSpyLines.length > 0 && !hasSpyCleanupInHookOrFinally) {
      uncleanedTimerLines.push(...allClockOrRngSpyLines);
    }
  }

  const dedupeSort = (arr) => [...new Set(arr)].sort((a, b) => a - b);

  return {
    relPath,
    exempt,
    invalidExemptLines: dedupeSort(invalidExemptLines),
    clockPinned: anyClockPinned,
    randomPinned: anyRandomPinned,
    clockTimeSet: anyClockTimeSet,
    dateNowLines: exempt ? [] : dateNowLines.sort((a, b) => a - b),
    mathRandomLines: exempt ? [] : mathRandomLines.sort((a, b) => a - b),
    fakeClockLines: exempt ? [] : dedupeSort(fakeClockLines),
    shouldAdvanceTimeLines: exempt ? [] : dedupeSort(shouldAdvanceTimeLines),
    cryptoRandomLines: exempt ? [] : cryptoRandomLines.sort((a, b) => a - b),
    hrtimeLines: exempt ? [] : hrtimeLines.sort((a, b) => a - b),
    realSleepLines: exempt ? [] : realSleepLines.sort((a, b) => a - b),
    uncleanedTimerLines: exempt ? [] : dedupeSort(uncleanedTimerLines),
  };
}

export function collectServerTestFiles(rootDir = REPO_ROOT) {
  const files = [];
  function walk(dir) {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name === '.git') continue;
        walk(full);
      } else if (entry.isFile() && TEST_FILE_RE.test(entry.name)) {
        files.push(relative(rootDir, full).replace(/\\/g, '/'));
      }
    }
  }
  for (const sub of SERVER_TEST_ROOTS) {
    const dir = join(rootDir, sub);
    if (existsSync(dir)) walk(dir);
  }
  return files.sort();
}

const EXTRA_METRICS = [
  { key: 'shouldAdvanceTime', field: 'shouldAdvanceTimeLines', label: 'shouldAdvanceTime: true' },
  { key: 'cryptoRandom', field: 'cryptoRandomLines', label: 'crypto random*' },
  { key: 'hrtime', field: 'hrtimeLines', label: 'process.hrtime' },
  { key: 'realSleep', field: 'realSleepLines', label: 'real setTimeout sleep' },
  { key: 'uncleanedTimers', field: 'uncleanedTimerLines', label: 'uncleaned fake timers/spies' },
];

export function evaluateDeterminism(analyses, baseline) {
  const violations = [];
  const seen = new Set();
  const baseFiles = baseline?.files ?? {};

  for (const item of analyses) {
    seen.add(item.relPath);
    const dn = item.dateNowLines.length;
    const mr = item.mathRandomLines.length;
    const fc = (item.fakeClockLines ?? []).length;
    const invEx = (item.invalidExemptLines ?? []).length;
    const allowed = baseFiles[item.relPath];

    if (invEx > 0 && !item.exempt) {
      violations.push({
        kind: 'invalid_exempt',
        relPath: item.relPath,
        invalidExemptLines: item.invalidExemptLines,
        message:
          `${item.relPath}: @determinism-exempt at L${item.invalidExemptLines.join(',L')} ` +
          `must explain why (>= ${MIN_EXEMPT_REASON_LEN} characters).`,
      });
    }

    if (!allowed) {
      if (fc > 0) {
        violations.push({
          kind: 'new_unset_fake_clock',
          relPath: item.relPath,
          fakeClockLines: item.fakeClockLines,
          message:
            `${item.relPath}: vi.useFakeTimers() / vi.setSystemTime() @L${item.fakeClockLines.join(',L')} never sets a deterministic time, ` +
            `so the fake clock starts at the real wall clock and the test can pass by day and fail by night. ` +
            `Set it: vi.setSystemTime(new Date('2026-01-05T18:00:00Z')) or vi.useFakeTimers({ now: ... }).`,
        });
      }
      if (dn > 0 || mr > 0) {
        violations.push({
          kind: 'new_unpinned',
          relPath: item.relPath,
          dateNowLines: item.dateNowLines,
          mathRandomLines: item.mathRandomLines,
          message:
            `${item.relPath}: unpinned non-determinism detected ` +
            `(Date.now/clock=${dn}${dn ? ` @L${item.dateNowLines.join(',L')}` : ''}, ` +
            `Math.random=${mr}${mr ? ` @L${item.mathRandomLines.join(',L')}` : ''}). ` +
            `Pin the clock (vi.useFakeTimers / vi.spyOn(Date, 'now') / fixed Date.UTC) ` +
            `and RNG (seedFastRandom / vi.spyOn(Math, 'random')) before merging.`,
        });
      }
      for (const m of EXTRA_METRICS) {
        const lines = item[m.field] ?? [];
        if (lines.length > 0) {
          violations.push({
            kind: `new_${m.key}`,
            relPath: item.relPath,
            [m.field]: lines,
            message: `${item.relPath}: ${m.label} detected @L${lines.join(',L')}.`,
          });
        }
      }
      continue;
    }

    const allowDn = Number(allowed.dateNow ?? 0);
    const allowMr = Number(allowed.mathRandom ?? 0);
    const allowFc = Number(allowed.fakeClock ?? 0);
    if (fc > allowFc) {
      violations.push({
        kind: 'unset_fake_clock_exceeded',
        relPath: item.relPath,
        fakeClockLines: item.fakeClockLines,
        expected: { fakeClock: allowFc },
        actual: { fakeClock: fc },
        message:
          `${item.relPath}: vi.useFakeTimers() calls that never set a time rose above the grandfathered baseline ` +
          `(${fc} > ${allowFc}, @L${item.fakeClockLines.join(',L')}). Set the time (vi.setSystemTime / { now }) ` +
          `instead of growing the baseline.`,
      });
    } else if (fc < allowFc) {
      violations.push({
        kind: 'stale_baseline',
        relPath: item.relPath,
        expected: { fakeClock: allowFc },
        actual: { fakeClock: fc },
        message:
          `${item.relPath}: baseline is stale (fakeClock ${fc} < ${allowFc}). ` +
          `Shrink or remove this entry from scripts/ci/server-test-determinism-baseline.json.`,
      });
    }
    if (dn > allowDn || mr > allowMr) {
      violations.push({
        kind: 'baseline_exceeded',
        relPath: item.relPath,
        dateNowLines: item.dateNowLines,
        mathRandomLines: item.mathRandomLines,
        expected: { dateNow: allowDn, mathRandom: allowMr },
        actual: { dateNow: dn, mathRandom: mr },
        message:
          `${item.relPath}: unpinned non-determinism increased above grandfathered baseline ` +
          `(Date.now/clock ${dn} > ${allowDn}, Math.random ${mr} > ${allowMr}). ` +
          `Pin new usages instead of growing the baseline.`,
      });
    } else if (dn < allowDn || mr < allowMr) {
      violations.push({
        kind: 'stale_baseline',
        relPath: item.relPath,
        expected: { dateNow: allowDn, mathRandom: allowMr },
        actual: { dateNow: dn, mathRandom: mr },
        message:
          `${item.relPath}: baseline is stale (Date.now/clock ${dn} < ${allowDn} or Math.random ${mr} < ${allowMr}). ` +
          `Shrink or remove this entry from scripts/ci/server-test-determinism-baseline.json.`,
      });
    }
    for (const m of EXTRA_METRICS) {
      const actual = (item[m.field] ?? []).length;
      const allow = Number(allowed[m.key] ?? 0);
      if (actual > allow) {
        violations.push({
          kind: `${m.key}_exceeded`,
          relPath: item.relPath,
          [m.field]: item[m.field],
          expected: { [m.key]: allow },
          actual: { [m.key]: actual },
          message:
            `${item.relPath}: ${m.label} increased above grandfathered baseline ` +
            `(${actual} > ${allow}, @L${(item[m.field] ?? []).join(',L')}).`,
        });
      } else if (actual < allow) {
        violations.push({
          kind: 'stale_baseline',
          relPath: item.relPath,
          expected: { [m.key]: allow },
          actual: { [m.key]: actual },
          message:
            `${item.relPath}: baseline is stale (${m.key} ${actual} < ${allow}). ` +
            `Shrink or remove this entry from scripts/ci/server-test-determinism-baseline.json.`,
        });
      }
    }
  }

  for (const relPath of Object.keys(baseFiles).sort()) {
    if (!seen.has(relPath)) {
      violations.push({
        kind: 'missing_baseline_file',
        relPath,
        message: `${relPath}: listed in determinism baseline but file no longer exists; remove it from scripts/ci/server-test-determinism-baseline.json.`,
      });
    }
  }

  return violations;
}

export function buildBaseline(analyses) {
  const files = {};
  for (const item of [...analyses].sort((a, b) => a.relPath.localeCompare(b.relPath))) {
    const dn = item.dateNowLines.length;
    const mr = item.mathRandomLines.length;
    const fc = (item.fakeClockLines ?? []).length;
    const entry = { dateNow: dn, mathRandom: mr };
    if (fc > 0) entry.fakeClock = fc;
    let hasAny = dn > 0 || mr > 0 || fc > 0;
    for (const m of EXTRA_METRICS) {
      const count = (item[m.field] ?? []).length;
      if (count > 0) {
        entry[m.key] = count;
        hasAny = true;
      }
    }
    if (hasAny) {
      files[item.relPath] = entry;
    }
  }
  return {
    schemaVersion: 2,
    description:
      'Closed ratchet baseline of pre-existing server test files with unpinned clock/RNG/crypto/hrtime/real-sleep/shouldAdvanceTime/uncleaned-timer patterns (TypeScript AST guard across server/{src,qualification,scripts,standby,tests}). New files must be zero; entries may only shrink or be removed.',
    files,
  };
}

export function runCheck({ rootDir = REPO_ROOT, baselinePath = DEFAULT_BASELINE_PATH } = {}) {
  const baseline = JSON.parse(readFileSync(baselinePath, 'utf8'));
  const baseFiles = baseline?.files ?? {};
  const relPaths = collectServerTestFiles(rootDir);
  const analyses = relPaths.map((relPath) =>
    analyzeTestSource(readFileSync(join(rootDir, relPath), 'utf8'), relPath, {
      forceParse: Object.prototype.hasOwnProperty.call(baseFiles, relPath),
    })
  );
  const violations = evaluateDeterminism(analyses, baseline);
  return { scanned: relPaths.length, grandfathered: Object.keys(baseFiles).length, violations, analyses };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const write = process.argv.includes('--write-baseline');
  if (write) {
    const relPaths = collectServerTestFiles(REPO_ROOT);
    const analyses = relPaths.map((relPath) =>
      analyzeTestSource(readFileSync(join(REPO_ROOT, relPath), 'utf8'), relPath)
    );
    const baseline = buildBaseline(analyses);
    writeFileSync(DEFAULT_BASELINE_PATH, JSON.stringify(baseline, null, 2) + '\n', 'utf8');
    console.log(
      `[check-server-test-determinism] wrote baseline: ${Object.keys(baseline.files).length} grandfathered files out of ${relPaths.length} scanned.`
    );
    process.exit(0);
  }

  const { scanned, grandfathered, violations } = runCheck();
  if (violations.length > 0) {
    console.error(
      `[check-server-test-determinism] FAIL: ${violations.length} violation(s) across ${scanned} server test files:`
    );
    for (const v of violations) console.error(`  - ${v.message}`);
    process.exit(1);
  }
  console.log(
    `[check-server-test-determinism] PASS: ${scanned} server test files checked (${grandfathered} grandfathered in closed ratchet baseline, 0 new violations).`
  );
}
