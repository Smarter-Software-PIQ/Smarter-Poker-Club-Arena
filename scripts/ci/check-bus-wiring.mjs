#!/usr/bin/env node
/**
 * ═══════════════════════════════════════════════════════════════════════════
 *  BUS WIRING GATE — a listener with no emitter is a feature that cannot fire
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * Sibling to check-phantom-tables.mjs. That gate catches a `.from()` pointing
 * at nothing; this one catches a `masterBus.subscribe()` pointing at nothing.
 *
 * DETECTION (TypeScript AST — comments, JSDoc, test files, and unrelated
 * EventEmitters can never mask a dead production MasterBus listener):
 *
 *   - Walks production `.ts`/`.tsx` under `src/` (skipping `*.test.*`,
 *     `*.spec.*`, `*.d.ts`, `__tests__`, `__mocks__`, `node_modules`, `dist`).
 *   - Parses every file with TypeScript's own compiler API (`ts.createSourceFile`),
 *     so commented-out `// masterBus.emit(...)` calls are ignored automatically.
 *   - Tracks `masterBus` (plus imports/aliases/`MasterBus` instances),
 *     `useMasterBusSubscription`, `useMasterBusSubscriptions`, optional TS
 *     generic type arguments (`subscribe<'X'>('X', ...)`), and local wrapper
 *     functions forwarding an event parameter to subscribe/emit.
 *   - Resolves string literals, no-substitution template literals, local and
 *     imported `const` string/array identifiers, `[...ARR]` spreads, and
 *     conditional expressions.
 *   - Narrows emitters strictly to `masterBus.emit(...)` (and its aliases /
 *     local emit wrappers), never allowing an unrelated `localEmitter.emit(...)`
 *     to mask a dead `MasterBus` listener.
 *
 * USAGE
 *   node scripts/ci/check-bus-wiring.mjs          # strict (exit 1)
 *   node scripts/ci/check-bus-wiring.mjs --warn   # advisory (always exit 0)
 */

import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import ts from 'typescript';

const DEFAULT_ROOTS = ['src'];
const ALLOWLIST_PATH = 'scripts/ci/bus-wiring.allowlist.json';
const SKIP_DIRS = new Set(['node_modules', 'dist', '.git', '__tests__', '__mocks__']);
const TEST_FILE_RE = /\.(test|spec)\.(ts|tsx)$/;
const EVENT_NAME_RE = /^[A-Z][A-Z0-9_]+$/;

/** True when a path is a test/spec or declaration file that must not count as prod wiring. */
export function isTestOrDeclarationFile(name) {
  return TEST_FILE_RE.test(name) || /\.d\.ts$/.test(name);
}

/** Every production .ts/.tsx under `dir`, skipping build output and tests. */
export function walkProductionFiles(dir, out = []) {
  if (!existsSync(dir)) return out;
  for (const name of readdirSync(dir)) {
    if (SKIP_DIRS.has(name) || name.startsWith('.')) continue;
    const p = join(dir, name);
    const st = statSync(p);
    if (st.isDirectory()) {
      walkProductionFiles(p, out);
    } else if (/\.(ts|tsx)$/.test(name) && !isTestOrDeclarationFile(name)) {
      out.push(p);
    }
  }
  return out;
}

function unwrapExpr(node) {
  let cur = node;
  while (cur) {
    if (
      ts.isParenthesizedExpression(cur) ||
      ts.isAsExpression(cur) ||
      ts.isNonNullExpression(cur) ||
      ts.isTypeAssertionExpression(cur) ||
      (typeof ts.isSatisfiesExpression === 'function' && ts.isSatisfiesExpression(cur))
    ) {
      cur = cur.expression;
      continue;
    }
    break;
  }
  return cur;
}

function resolveImportPath(fromFile, specifier, rootDir) {
  let base;
  if (specifier.startsWith('./') || specifier.startsWith('../')) {
    base = resolve(dirname(fromFile), specifier);
  } else if (specifier.startsWith('@/')) {
    base = resolve(rootDir, 'src', specifier.slice(2));
  } else {
    return null;
  }
  const stripped = base.replace(/\.(?:mjs|cjs|js|jsx|ts|tsx)$/, '');
  const candidates = [
    base,
    `${stripped}.ts`,
    `${stripped}.tsx`,
    join(stripped, 'index.ts'),
    join(stripped, 'index.tsx'),
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate) && statSync(candidate).isFile()) {
      return candidate;
    }
  }
  return null;
}

function hasExportModifier(node) {
  return Boolean(
    node.modifiers && node.modifiers.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)
  );
}

function extractFunctionInfo(node) {
  if (ts.isFunctionDeclaration(node) && node.name && node.body) {
    return { name: node.name.text, params: node.parameters, body: node.body };
  }
  if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) {
    const init = unwrapExpr(node.initializer);
    if ((ts.isArrowFunction(init) || ts.isFunctionExpression(init)) && init.body) {
      return { name: node.name.text, params: init.parameters, body: init.body };
    }
  }
  return null;
}

function parseFileInfo(absPath, cache) {
  const cached = cache.get(absPath);
  if (cached) return cached;

  const text = readFileSync(absPath, 'utf8');
  const scriptKind = absPath.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const sf = ts.createSourceFile(absPath, text, ts.ScriptTarget.Latest, true, scriptKind);

  const localConsts = new Map();
  const exportedConsts = new Map();
  const imports = new Map(); // localName -> { specifier, importedName }
  const reExports = new Map(); // exportedName -> { specifier, importedName }
  const busAliases = new Set(['masterBus']);
  const singleSubHooks = new Set(['useMasterBusSubscription']);
  const multiSubHooks = new Set(['useMasterBusSubscriptions']);
  const isMasterBusSource = basename(absPath) === 'MasterBus.ts';
  const varDecls = [];
  const functions = [];

  for (const stmt of sf.statements) {
    if (ts.isImportDeclaration(stmt) && ts.isStringLiteral(stmt.moduleSpecifier)) {
      const specifier = stmt.moduleSpecifier.text;
      const clause = stmt.importClause;
      if (clause?.namedBindings && ts.isNamedImports(clause.namedBindings)) {
        for (const el of clause.namedBindings.elements) {
          const importedName = el.propertyName ? el.propertyName.text : el.name.text;
          const localName = el.name.text;
          imports.set(localName, { specifier, importedName });
          if (importedName === 'masterBus') busAliases.add(localName);
          if (importedName === 'useMasterBusSubscription') singleSubHooks.add(localName);
          if (importedName === 'useMasterBusSubscriptions') multiSubHooks.add(localName);
        }
      }
      continue;
    }

    if (
      ts.isExportDeclaration(stmt) &&
      stmt.moduleSpecifier &&
      ts.isStringLiteral(stmt.moduleSpecifier) &&
      stmt.exportClause &&
      ts.isNamedExports(stmt.exportClause)
    ) {
      const specifier = stmt.moduleSpecifier.text;
      for (const el of stmt.exportClause.elements) {
        const importedName = el.propertyName ? el.propertyName.text : el.name.text;
        const exportedName = el.name.text;
        reExports.set(exportedName, { specifier, importedName });
      }
      continue;
    }

    if (ts.isVariableStatement(stmt)) {
      const isExported = hasExportModifier(stmt);
      for (const decl of stmt.declarationList.declarations) {
        if (ts.isIdentifier(decl.name) && decl.initializer) {
          if (isExported) exportedConsts.set(decl.name.text, decl.initializer);
        }
      }
    }
  }

  function collectDeclarations(node) {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name)) {
      varDecls.push(node);
      if (node.initializer && !localConsts.has(node.name.text)) {
        localConsts.set(node.name.text, node.initializer);
      }
      const fn = extractFunctionInfo(node);
      if (fn) functions.push(fn);
    } else if (ts.isFunctionDeclaration(node)) {
      const fn = extractFunctionInfo(node);
      if (fn) functions.push(fn);
    }
    ts.forEachChild(node, collectDeclarations);
  }
  collectDeclarations(sf);

  // Resolve transitive aliases & MasterBus instances (e.g. `const bus = masterBus; const b2 = bus;`).
  let changed = true;
  while (changed) {
    changed = false;
    for (const decl of varDecls) {
      const name = decl.name.text;
      if (busAliases.has(name)) continue;

      if (
        decl.type &&
        ts.isTypeReferenceNode(decl.type) &&
        ts.isIdentifier(decl.type.typeName) &&
        decl.type.typeName.text === 'MasterBus'
      ) {
        busAliases.add(name);
        changed = true;
        continue;
      }

      if (!decl.initializer) continue;
      const init = unwrapExpr(decl.initializer);
      if (ts.isIdentifier(init) && busAliases.has(init.text)) {
        busAliases.add(name);
        changed = true;
      } else if (
        ts.isNewExpression(init) &&
        ts.isIdentifier(init.expression) &&
        init.expression.text === 'MasterBus'
      ) {
        busAliases.add(name);
        changed = true;
      } else if (
        ts.isCallExpression(init) &&
        ts.isPropertyAccessExpression(init.expression) &&
        ts.isIdentifier(init.expression.expression) &&
        init.expression.expression.text === 'MasterBus' &&
        init.expression.name.text === 'getInstance'
      ) {
        busAliases.add(name);
        changed = true;
      }
    }
  }

  // Detect same-file helper wrappers (e.g. `function onBus(ev, cb) { return masterBus.subscribe(ev, cb); }`).
  const listenWrappers = new Map(); // fnName -> { paramIndex }
  const emitWrappers = new Map(); // fnName -> { paramIndex }

  const isBusReceiver = (expr) => {
    const recv = unwrapExpr(expr);
    if (ts.isIdentifier(recv) && busAliases.has(recv.text)) return true;
    if (recv.kind === ts.SyntaxKind.ThisKeyword && isMasterBusSource) return true;
    return false;
  };

  for (const fn of functions) {
    const paramNames = fn.params.map((p) => (ts.isIdentifier(p.name) ? p.name.text : null));
    const inspectWrapperBody = (node) => {
      if (ts.isCallExpression(node) && node.arguments.length >= 1) {
        const callee = unwrapExpr(node.expression);
        const firstArg = unwrapExpr(node.arguments[0]);
        if (ts.isIdentifier(firstArg)) {
          const idx = paramNames.indexOf(firstArg.text);
          if (idx !== -1) {
            if (ts.isPropertyAccessExpression(callee) && isBusReceiver(callee.expression)) {
              const method = callee.name.text;
              if (method === 'subscribe' || method === 'subscribeDebounced') {
                listenWrappers.set(fn.name, { paramIndex: idx });
              } else if (method === 'emit') {
                emitWrappers.set(fn.name, { paramIndex: idx });
              }
            } else if (
              ts.isIdentifier(callee) &&
              (singleSubHooks.has(callee.text) || multiSubHooks.has(callee.text))
            ) {
              listenWrappers.set(fn.name, { paramIndex: idx });
            }
          }
        }
      }
      ts.forEachChild(node, inspectWrapperBody);
    };
    inspectWrapperBody(fn.body);
  }

  const info = {
    absPath,
    sf,
    localConsts,
    exportedConsts,
    imports,
    reExports,
    busAliases,
    singleSubHooks,
    multiSubHooks,
    isMasterBusSource,
    listenWrappers,
    emitWrappers,
  };
  cache.set(absPath, info);
  return info;
}

function resolveExportedConst(fileInfo, exportName, rootDir, cache, visited) {
  const key = `exp:${fileInfo.absPath}:${exportName}`;
  if (visited.has(key)) return null;
  visited.add(key);

  if (fileInfo.exportedConsts.has(exportName)) {
    return { expr: fileInfo.exportedConsts.get(exportName), fileInfo };
  }
  const reExp = fileInfo.reExports.get(exportName);
  if (reExp) {
    const targetPath = resolveImportPath(fileInfo.absPath, reExp.specifier, rootDir);
    if (targetPath) {
      const targetInfo = parseFileInfo(targetPath, cache);
      return resolveExportedConst(targetInfo, reExp.importedName, rootDir, cache, visited);
    }
  }
  return null;
}

function resolveEventNames(expr, fileInfo, rootDir, cache, visited = new Set()) {
  if (!expr) return [];
  const node = unwrapExpr(expr);

  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
    return EVENT_NAME_RE.test(node.text) ? [node.text] : [];
  }

  if (ts.isArrayLiteralExpression(node)) {
    const out = [];
    for (const el of node.elements) {
      if (ts.isSpreadElement(el)) {
        out.push(...resolveEventNames(el.expression, fileInfo, rootDir, cache, visited));
      } else {
        out.push(...resolveEventNames(el, fileInfo, rootDir, cache, visited));
      }
    }
    return out;
  }

  if (ts.isConditionalExpression(node)) {
    return [
      ...resolveEventNames(node.whenTrue, fileInfo, rootDir, cache, visited),
      ...resolveEventNames(node.whenFalse, fileInfo, rootDir, cache, visited),
    ];
  }

  if (ts.isIdentifier(node)) {
    const key = `id:${fileInfo.absPath}:${node.text}`;
    if (visited.has(key)) return [];
    visited.add(key);

    if (fileInfo.localConsts.has(node.text)) {
      return resolveEventNames(
        fileInfo.localConsts.get(node.text),
        fileInfo,
        rootDir,
        cache,
        visited
      );
    }
    const imp = fileInfo.imports.get(node.text);
    if (imp) {
      const targetPath = resolveImportPath(fileInfo.absPath, imp.specifier, rootDir);
      if (targetPath) {
        const targetInfo = parseFileInfo(targetPath, cache);
        const resolved = resolveExportedConst(
          targetInfo,
          imp.importedName,
          rootDir,
          cache,
          visited
        );
        if (resolved) {
          return resolveEventNames(resolved.expr, resolved.fileInfo, rootDir, cache, visited);
        }
      }
    }
    return [];
  }

  if (ts.isPropertyAccessExpression(node) && ts.isIdentifier(node.expression)) {
    const propName = node.name.text;
    const objExpr = fileInfo.localConsts.get(node.expression.text);
    if (objExpr) {
      const unwrapped = unwrapExpr(objExpr);
      if (ts.isObjectLiteralExpression(unwrapped)) {
        for (const prop of unwrapped.properties) {
          if (
            ts.isPropertyAssignment(prop) &&
            ((ts.isIdentifier(prop.name) && prop.name.text === propName) ||
              (ts.isStringLiteral(prop.name) && prop.name.text === propName))
          ) {
            return resolveEventNames(prop.initializer, fileInfo, rootDir, cache, visited);
          }
        }
      }
    }
  }

  return [];
}

/**
 * Scans production TypeScript files under `roots` relative to `rootDir` and
 * returns all MasterBus listeners (`Map<string, Array<{file, line}>>`) and
 * MasterBus emitters (`Set<string>`).
 */
export function scanBusWiring({ rootDir = process.cwd(), roots = DEFAULT_ROOTS } = {}) {
  const files = roots.flatMap((r) => walkProductionFiles(resolve(rootDir, r)));
  const cache = new Map();
  const listeners = new Map(); // NAME -> [{file, line}]
  const emitted = new Set();

  const recordListener = (name, fileInfo, node) => {
    const line = fileInfo.sf.getLineAndCharacterOfPosition(node.getStart(fileInfo.sf)).line + 1;
    if (!listeners.has(name)) listeners.set(name, []);
    listeners.get(name).push({ file: relative(rootDir, fileInfo.absPath), line });
  };

  for (const absPath of files) {
    const fileInfo = parseFileInfo(absPath, cache);

    const isBusReceiver = (expr) => {
      const recv = unwrapExpr(expr);
      if (ts.isIdentifier(recv) && fileInfo.busAliases.has(recv.text)) return true;
      if (recv.kind === ts.SyntaxKind.ThisKeyword && fileInfo.isMasterBusSource) return true;
      return false;
    };

    const visit = (node) => {
      if (ts.isCallExpression(node) && node.arguments.length >= 1) {
        const callee = unwrapExpr(node.expression);

        if (ts.isPropertyAccessExpression(callee) && isBusReceiver(callee.expression)) {
          const method = callee.name.text;
          if (method === 'subscribe' || method === 'subscribeDebounced') {
            for (const name of resolveEventNames(node.arguments[0], fileInfo, rootDir, cache)) {
              recordListener(name, fileInfo, node);
            }
          } else if (method === 'emit') {
            for (const name of resolveEventNames(node.arguments[0], fileInfo, rootDir, cache)) {
              emitted.add(name);
            }
          }
        } else if (ts.isIdentifier(callee)) {
          const fnName = callee.text;
          if (fileInfo.singleSubHooks.has(fnName) || fileInfo.multiSubHooks.has(fnName)) {
            for (const name of resolveEventNames(node.arguments[0], fileInfo, rootDir, cache)) {
              recordListener(name, fileInfo, node);
            }
          } else if (fileInfo.listenWrappers.has(fnName)) {
            const { paramIndex } = fileInfo.listenWrappers.get(fnName);
            for (const name of resolveEventNames(
              node.arguments[paramIndex],
              fileInfo,
              rootDir,
              cache
            )) {
              recordListener(name, fileInfo, node);
            }
          } else if (fileInfo.emitWrappers.has(fnName)) {
            const { paramIndex } = fileInfo.emitWrappers.get(fnName);
            for (const name of resolveEventNames(
              node.arguments[paramIndex],
              fileInfo,
              rootDir,
              cache
            )) {
              emitted.add(name);
            }
          }
        }
      }
      ts.forEachChild(node, visit);
    };

    visit(fileInfo.sf);
  }

  return { listeners, emitted };
}

function runCli() {
  const rootDir = process.cwd();
  const WARN_ONLY = process.argv.includes('--warn');
  const { listeners, emitted } = scanBusWiring({ rootDir, roots: DEFAULT_ROOTS });

  let allow = {};
  try {
    allow = JSON.parse(readFileSync(resolve(rootDir, ALLOWLIST_PATH), 'utf8'));
  } catch {
    /* no allowlist yet — every dead listener is reported */
  }
  const allowed = new Set(Object.keys(allow).filter((k) => !k.startsWith('_')));

  const dead = [...listeners.keys()].filter((n) => !emitted.has(n) && !allowed.has(n)).sort();
  const revived = [...allowed].filter((n) => emitted.has(n)).sort();
  const unsubscribed = [...allowed].filter((n) => !listeners.has(n) && !emitted.has(n)).sort();

  console.log(
    `[check-bus-wiring] ${listeners.size} listened events, ${emitted.size} emitted · allowlisted: ${allowed.size}`
  );

  if (dead.length === 0 && revived.length === 0 && unsubscribed.length === 0) {
    console.log(
      '[check-bus-wiring] OK — every listener has at least one emitter and allowlist is tight.'
    );
    process.exit(0);
  }

  if (dead.length > 0) {
    console.log(`\nDEAD LISTENERS DETECTED (${dead.length}) — subscribed, never emitted:\n`);
    for (const name of dead) {
      console.log(`  ${name}`);
      for (const { file, line } of listeners.get(name)) console.log(`    ${file}:${line}`);
    }
    console.log(`
Fix a dead listener:
  1. The feature SHOULD fire -> emit the event where it happens.
  2. The name is wrong -> correct it to the event that is actually emitted.
  3. It is an engine not yet ported (see MIGRATION-LAW.md) or a deliberate
     unbuilt feature -> add it, WITH A REASON, to ${ALLOWLIST_PATH}.
`);
  }

  if (revived.length > 0 || unsubscribed.length > 0) {
    console.log(
      `\nSTALE ALLOWLIST ENTRIES DETECTED (${revived.length + unsubscribed.length}) in ${ALLOWLIST_PATH}:\n`
    );
    for (const name of revived) console.log(`  ${name}  (now emitted — remove from allowlist)`);
    for (const name of unsubscribed) {
      console.log(`  ${name}  (no longer subscribed anywhere — remove from allowlist)`);
    }
    console.log('');
  }

  process.exit(WARN_ONLY ? 0 : 1);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  runCli();
}
