import ts from 'typescript';
import postcss from 'postcss';
import {
  gitEnvironmentForCwd,
  nonRuntimeCandidatePaths,
  testedBase,
} from './classify-ci-changes.mjs';
import { execFileSync, spawnSync } from 'node:child_process';
import {
  readFileSync,
  readdirSync,
  existsSync,
  appendFileSync,
  lstatSync,
  statSync,
} from 'node:fs';
import { resolve, dirname, relative, basename, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { declaredContractSelection } from './source-contract-inventory.mjs';
import { runBalancedShard } from './css-beat-shards.mjs';
import { secondsOf } from './client-test-seconds.mjs';
import { folderRules } from './first-try-checks.mjs';
import { changeOf, chosenTests } from './affected-tests.mjs';

// A positive proof, never a filename-only exemption for executable UI logic.
// Only scoped styles without global escapes, or JSX text with identical code,
// qualify. Requests, amounts, handlers, imports, attributes and predicates stay
// on the full route. Unknown Git inputs or companions also stay on that route.
export function presentationOnly(path, before, after) {
  if (
    /(?:cashier|financial|wallet|diamond|insurance|rabbit|rebuy|buyin|payout|bank|credit|bonus|commission|rake)/i.test(
      path
    )
  )
    return false;
  if (/^src\/.+\.module\.css$/.test(path)) {
    try {
      let scoped = true;
      for (const text of [before, after]) {
        if (/:global|@import|@font-face|@keyframes|url\s*\(/i.test(text)) return false;
        const sheet = postcss.parse(text);
        sheet.walkAtRules((rule) => {
          if (!/^(?:media|supports|container)$/.test(rule.name)) scoped = false;
        });
        sheet.walkDecls((decl) => {
          if (decl.prop === 'composes') scoped = false;
        });
        sheet.walkRules((rule) => {
          if (rule.selectors.some((selector) => !/^\s*\.[a-zA-Z_][\w-]*/.test(selector)))
            scoped = false;
        });
      }
      return scoped;
    } catch {
      return false;
    }
  }
  if (!/^src\/(?:components|pages)\/.+\.tsx$/.test(path)) return false;
  const signature = (text) => {
    const file = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    if (file.parseDiagnostics.length) throw Error('Invalid TSX');
    // Token positions/comments are not semantic. Preserve the full AST text
    // except JSX text nodes, which cannot change handlers or transaction code.
    const ranges = [];
    const texts = [];
    const visit = (n) => {
      if (ts.isJsxText(n)) {
        const parent = n.parent;
        const tag = ts.isJsxElement(parent) ? parent.openingElement.tagName.getText(file) : '';
        texts.push({
          text: n.text,
          safe: /^(?:button|span|div|p|label|strong|em|small|h[1-6]|a|li|td|th)$/.test(tag),
        });
        ranges.push([n.pos, n.end]);
      } else ts.forEachChild(n, visit);
    };
    visit(file);
    for (const [start, end] of ranges.reverse())
      text = text.slice(0, start) + ' UI_TEXT ' + text.slice(end);
    return { code: text, texts };
  };
  try {
    const a = signature(before),
      b = signature(after);
    return (
      before !== after &&
      a.code === b.code &&
      a.texts.length === b.texts.length &&
      a.texts.every(
        (t, i) =>
          t.text === b.texts[i].text ||
          (t.safe && b.texts[i].safe && !/[0-9$€£]/.test(t.text + b.texts[i].text))
      )
    );
  } catch {
    return false;
  }
}

// Configuration is executable code. Recognize only these positive proofs;
// never exempt a directory, filename suffix, or an arbitrary literal edit.
export function configOnly(path, before, after) {
  if (!/^src\/config\/[^/]+\.ts$/.test(path) || before === after) return false;
  if (
    /(?:cashier|financial|wallet|diamond|insurance|rabbit|rebuy|buyin|payout|bank|credit|bonus|commission|rake|bbj)/i.test(
      path
    )
  )
    return false;
  const parse = (text) => {
    const file = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
    if (file.parseDiagnostics.length) throw Error('Invalid configuration');
    return file;
  };
  const mask = (text, ranges) => {
    for (const [start, end] of ranges.reverse())
      text = text.slice(0, start) + ' CONFIG_VALUE ' + text.slice(end);
    return text;
  };
  try {
    const a = parse(before),
      b = parse(after);
    // Only existing top-level interfaces/type aliases may change. Runtime
    // declarations, imports, comments and compiler directives remain exact.
    // In particular, const enums are NOT erased types: consumers inline them.
    const types = (file) =>
      file.statements.filter((n) => ts.isInterfaceDeclaration(n) || ts.isTypeAliasDeclaration(n));
    const at = types(a),
      bt = types(b);
    if (
      at.length &&
      at.length === bt.length &&
      at.every((n, i) => n.kind === bt[i].kind && n.name.text === bt[i].name.text)
    ) {
      const signature = (text, nodes, file) =>
        mask(
          text,
          nodes.map((n) => [n.getStart(file), n.end])
        );
      const emit = (text) =>
        ts.transpileModule(text, {
          compilerOptions: {
            target: ts.ScriptTarget.ES2022,
            module: ts.ModuleKind.ESNext,
            isolatedModules: true,
          },
        }).outputText;
      if (signature(before, at, a) === signature(after, bt, b) && emit(before) === emit(after))
        return true;
    }
    // Navigation labels/descriptions may change; routes, role predicates,
    // actions, identifiers and every other byte must remain identical.
    if (
      !/^src\/config\/(?:arenaSectionNavigation|clubArenaNavigation|clubIntegrityNavigation|clubOperationsNavigation)\.ts$/.test(
        path
      )
    )
      return false;
    const labels = (file) => {
      const ranges = [],
        values = [];
      const visit = (n) => {
        if (
          ts.isPropertyAssignment(n) &&
          ts.isIdentifier(n.name) &&
          /^(?:label|description)$/.test(n.name.text) &&
          ts.isStringLiteral(n.initializer)
        ) {
          ranges.push([n.initializer.getStart(file), n.initializer.end]);
          values.push(n.initializer.text);
        }
        ts.forEachChild(n, visit);
      };
      visit(file);
      return { code: mask(file.text, ranges), values };
    };
    const al = labels(a),
      bl = labels(b);
    return (
      al.code === bl.code &&
      al.values.length === bl.values.length &&
      al.values.every((v, i) => v === bl.values[i] || !/[0-9$€£]/.test(v + bl.values[i]))
    );
  } catch {
    return false;
  }
}

export function selectionInputs(
  root,
  eventBase,
  head,
  isolatedStyles = false,
  toolingOnly = false,
  prHead = process.env.CI_PR_HEAD_SHA
) {
  const git = (...args) =>
    execFileSync('git', args, {
      cwd: root,
      env: gitEnvironmentForCwd(),
      encoding: 'utf8',
      maxBuffer: 16 * 1024 * 1024,
    });
  try {
    if (![eventBase, head].every((s) => /^[0-9a-f]{40}$/.test(s || '')))
      throw Error('Missing immutable inputs');
    const current = git('rev-parse', 'HEAD').trim();
    const base = testedBase(git, eventBase, current === head ? prHead : head);
    if (current !== head) {
      const parents = git('show', '-s', '--format=%P', current).trim().split(' ');
      if (parents.length !== 2 || !parents.includes(base) || !parents.includes(head))
        throw Error('Wrong checkout');
    }
    // Tests consume the whole checkout, including tracked files absent from
    // this PR's diff. An unrelated dirty file invalidates the positive proof.
    git('diff', '--quiet', 'HEAD', '--');
    if (git('ls-files', '--others', '--exclude-standard', '--', 'src', 'server', 'supabase').trim())
      throw Error('Untracked runtime input');
    if (toolingOnly && git('ls-files', '--others', '--exclude-standard', '-z').length)
      throw Error('Untracked delivery/test input');
    // The presentation proof may omit the unchanged bitmap scan. Ignored
    // local assets/baselines are still detector inputs, never an exemption.
    if (git('ls-files', '--others', '--', 'public/assets', 'docs/art').trim())
      throw Error('Untracked asset or art baseline input');
    const ancestor = git('merge-base', '--all', base, head).trim();
    if (!/^[0-9a-f]{40}$/.test(ancestor)) throw Error('Ambiguous ancestry');
    const names = git('diff', '--name-status', '--no-renames', '-z', ancestor, head).split('\0');
    if (names.pop() !== '') throw Error('Incomplete diff');
    const changed = [];
    let provedSource = false;
    for (let i = 0; i < names.length; i += 2) {
      const [status, path] = names.slice(i, i + 2);
      const changelog = /^docs\/changelog\/\d{4}-\d{2}-\d{2}-[a-z0-9-]+\.md$/.test(path || '');
      if (
        (status !== 'M' && !(status === 'A' && changelog)) ||
        !path ||
        path.includes('..') ||
        path.startsWith('/')
      )
        throw Error('Non-modification');
      const bytesAt = (revision) =>
        execFileSync('git', ['show', `${revision}:${path}`], {
          cwd: root,
          env: gitEnvironmentForCwd(),
          maxBuffer: 64 * 1024 * 1024,
        });
      if (isolatedStyles || toolingOnly) {
        if (!lstatSync(resolve(root, path)).isFile()) throw Error('Non-regular input');
        for (const revision of status === 'A' ? [head] : [ancestor, head])
          if (!/^100(?:644|755) blob /.test(git('ls-tree', revision, '--', path)))
            throw Error('Non-regular Git input');
      }
      const afterBytes = readFileSync(resolve(root, path));
      if (!afterBytes.equals(bytesAt(head))) throw Error('Changed candidate input');
      const beforeBytes = status === 'A' ? Buffer.alloc(0) : bytesAt(ancestor);
      const before = beforeBytes.toString('utf8');
      const after = afterBytes.toString('utf8');
      if (!changelog) {
        if (toolingOnly) {
          // Only these isolated agent tools may omit unchanged simulations.
          // Schema, financial, runtime, fixtures and CI controls are excluded.
          if (!nonRuntimeCandidatePaths([path])) throw Error('Not an isolated delivery-tool input');
        } else if (isolatedStyles) {
          if (/^src\/.+\.css$/.test(path)) {
            if (!Buffer.from(before).equals(beforeBytes) || !Buffer.from(after).equals(afterBytes))
              throw Error('Invalid CSS encoding');
            postcss.parse(before);
            postcss.parse(after);
          } else if (!/^public\/assets\/.+\.(?:png|webp|jpe?g)$/.test(path)) {
            throw Error('Not isolated styles or raster artwork');
          }
        } else if (!presentationOnly(path, before, after)) {
          if (!configOnly(path, before, after))
            throw Error('Not proved presentation or configuration-only');
        }
        provedSource = true;
      }
      if (toolingOnly && changelog) provedSource = true;
      changed.push(path);
    }
    if (!provedSource) throw Error('No proved source edit');
    return {
      focused: true,
      changed,
      reason: toolingOnly
        ? 'Isolated delivery tools; source contracts, dynamic readers and import consumers retained'
        : 'Scoped presentation or proved configuration edit; affected consumers retained',
    };
  } catch (error) {
    return { focused: false, changed: [], reason: error.message };
  }
}

// Positive proofs omit only isolated simulations whose producer, SQL/server
// sources, fixtures, lockfiles and workflow inputs are unchanged. Isolated agent
// tools are disjoint from both simulation runners. Browser/asset admissions
// retain their original proof; unknown and mixed executable inputs stay broad.
// A complete diff confined to paths neither simulation reads is the same proof.
export function isolatedSimulationsUnchanged(root, base, head) {
  return (
    selectionInputs(root, base, head).focused ||
    selectionInputs(root, base, head, true).focused ||
    selectionInputs(root, base, head, false, true).focused ||
    simulationInputsUntouched(root, base, head)
  );
}

// Owner order 2026-11-19: an ordinary client pull request paid about eleven
// minutes of SQL replay and alert-rule simulation that it cannot affect. The
// chip journal replay reads scripts/**, supabase/** and tests/fixtures/**; the
// fleet throughput evaluation reads tests/monitoring/** and infra/monitoring/**.
// Neither opens client source, static assets, documentation or any other test.
// This list is positive: a path it does not name keeps both simulations.
export function outsideSimulationInputs(path) {
  if (typeof path !== 'string' || !path || /[\0\\]/.test(path)) return false;
  if (path.split('/').some((part) => !part || part === '.' || part === '..')) return false;
  if (/^(?:src|public|docs)\/./.test(path)) return true;
  return /^tests\/./.test(path) && !/^tests\/(?:fixtures|monitoring|sql)(?:\/|$)/.test(path);
}

// THE ALERT RULES READ TWO FOLDERS (2026-12-26). They shared the list above with
// the chip journal replay, so every migration and every script change waited 11
// to 18 minutes for rules it cannot reach: 298 of 420 runs in two days. promtool
// opens tests/monitoring/** and infra/monitoring/** and nothing else, by the
// commands of scripts/ci/test-fleet-throughput.sh. Positive, like the list above:
// a path it does not name keeps the rules.
export function outsideAlertRuleInputs(path) {
  if (typeof path !== 'string' || !path || /[\0\\]/.test(path)) return false;
  if (path.split('/').some((part) => !part || part === '.' || part === '..')) return false;
  if (path === '.github/workflows/ci.yml' || path.startsWith('tests/monitoring/')) return false;
  if (
    /^scripts\/ci\/(?:test-fleet-throughput\.sh|ui-test-selection\.mjs|classify-ci-changes\.mjs)$/.test(
      path
    )
  )
    return false;
  return /^(?:src|public|docs|supabase|server|scripts|tests|\.github\/workflows)\/./.test(path);
}

// A complete immutable diff whose every path is a regular file outside the
// simulation inputs. Added, modified and deleted files are judged alike, and
// a move is judged as both of its paths. A wrong checkout, dirty or untracked
// input, ambiguous ancestry, empty, oversized, incomplete or unreadable diff,
// link, submodule or type change keeps both simulations.
export function simulationInputsUntouched(
  root,
  eventBase,
  head,
  prHead = process.env.CI_PR_HEAD_SHA,
  outside = outsideSimulationInputs
) {
  const git = (...args) =>
    execFileSync('git', args, {
      cwd: root,
      env: gitEnvironmentForCwd(),
      encoding: 'utf8',
      maxBuffer: 16 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  try {
    if (![eventBase, head].every((s) => /^[0-9a-f]{40}$/.test(s || ''))) return false;
    const current = git('rev-parse', 'HEAD').trim();
    const base = testedBase(git, eventBase, current === head ? prHead : head);
    if (current !== head) {
      const parents = git('show', '-s', '--format=%P', current).trim().split(' ');
      if (parents.length !== 2 || !parents.includes(base) || !parents.includes(head)) return false;
    }
    git('diff', '--quiet', 'HEAD', '--');
    if (git('ls-files', '--others', '--exclude-standard', '-z').length) return false;
    const ancestor = git('merge-base', '--all', base, head).trim();
    if (!/^[0-9a-f]{40}$/.test(ancestor)) return false;
    const names = git('diff', '--name-status', '--no-renames', '-z', ancestor, head).split('\0');
    if (names.pop() !== '' || !names.length || names.length % 2 || names.length > 800) return false;
    for (let i = 0; i < names.length; i += 2) {
      const [status, path] = names.slice(i, i + 2);
      if (!/^[AMD]$/.test(status) || !outside(path)) return false;
      const revisions = status === 'A' ? [head] : status === 'D' ? [ancestor] : [ancestor, head];
      for (const revision of revisions)
        if (!/^100(?:644|755) blob /.test(git('ls-tree', revision, '--', path))) return false;
    }
    return true;
  } catch {
    return false;
  }
}

function files(root, dir) {
  return readdirSync(resolve(root, dir), { withFileTypes: true }).flatMap((e) => {
    const p = dir + '/' + e.name;
    return e.isDirectory() ? files(root, p) : [p];
  });
}

const EXCLUDED_UNIT_DIRS = new Set(['node_modules', '_archive', 'dist', 'e2e']);

/** Discover all Vitest unit test files matching vitest.config.ts include/exclude. */
export function vitestUnitFiles(root) {
  const testsRoot = resolve(root, 'tests');
  if (!existsSync(testsRoot)) return [];
  const walk = (dir) =>
    readdirSync(resolve(root, dir), { withFileTypes: true }).flatMap((entry) => {
      if (entry.isDirectory()) {
        if (EXCLUDED_UNIT_DIRS.has(entry.name)) return [];
        return walk(`${dir}/${entry.name}`);
      }
      return /\.test\.tsx?$/.test(entry.name) ? [`${dir}/${entry.name}`] : [];
    });
  return walk('tests').sort();
}

/** Parse `--shard=K/N` or `--shard K/N` out of a Vitest argv list. */
export function parseShardArg(argv) {
  const rest = [];
  let shard = null;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    let spec = null;
    if (arg.startsWith('--shard=')) {
      spec = arg.slice('--shard='.length);
    } else if (arg === '--shard' && i + 1 < argv.length) {
      spec = argv[++i];
    } else {
      rest.push(arg);
      continue;
    }
    const match = /^([1-9]\d*)\/([1-9]\d*)$/.exec(spec || '');
    if (!match) {
      return { shard: null, rest: [...argv] };
    }
    const index = Number(match[1]);
    const total = Number(match[2]);
    if (index > total) return { shard: null, rest: [...argv] };
    shard = { index, total };
  }
  return { shard, rest };
}

/**
 * The weight of a client Vitest file: its measured seconds.
 *
 * Until 2026-12-26 it was guessed from the file's type and size, and the eight
 * machines finished between 5.0 and 8.7 minutes. A file nobody has measured gets
 * the usual quick one (scripts/ci/client-test-seconds.mjs).
 */
export function estimateTestWeight(_root, relPath) {
  return secondsOf(relPath);
}

/**
 * Deterministic Longest-Processing-Time-first (LPT) shard partitioner.
 * Guarantees an exact partition: every unique input file is assigned to
 * exactly one shard in `1..shardTotal` with identical results on every runner.
 */
export function balanceTestShard(root, testFiles, shardIndex, shardTotal) {
  if (
    !Number.isInteger(shardIndex) ||
    !Number.isInteger(shardTotal) ||
    shardTotal < 1 ||
    shardIndex < 1 ||
    shardIndex > shardTotal
  ) {
    throw RangeError(`Invalid shard ${shardIndex}/${shardTotal}`);
  }
  const unique = [...new Set(testFiles)].sort();
  if (shardTotal === 1) return unique;
  const weighted = unique.map((path) => ({ path, weight: estimateTestWeight(root, path) }));
  weighted.sort((a, b) => b.weight - a.weight || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  const buckets = Array.from({ length: shardTotal }, () => ({ files: [], weight: 0 }));
  for (const item of weighted) {
    let target = 0;
    for (let i = 1; i < shardTotal; i++) {
      if (buckets[i].weight < buckets[target].weight) target = i;
    }
    buckets[target].files.push(item.path);
    buckets[target].weight += item.weight;
  }
  return buckets[shardIndex - 1].files.sort();
}

// Resolve source reads without executing tests. A computed path, directory
// scan or unresolved local import retains the test. Package imports are fixed
// by the lockfile, which is excluded from the focused route.
export function consumedInputs(root, entry, seen = new Set(), cache = new Map()) {
  if (seen.has(entry)) return { paths: [], unknown: false };
  seen.add(entry);
  const path = resolve(root, entry);
  // Cache each file's own analysis, not a closure computed inside another
  // traversal: caching a partial cyclic closure could omit a later reader.
  const expand = (own) => {
    const result = { paths: [...own.paths], unknown: own.unknown };
    for (const childPath of own.imports) {
      const child = consumedInputs(root, childPath, seen, cache);
      result.paths.push(...child.paths);
      result.unknown ||= child.unknown;
    }
    return result;
  };
  if (cache.has(path)) return expand(cache.get(path));
  const imports = [];
  const source = readFileSync(path, 'utf8');
  const ast = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true);
  const vars = new Map();
  const localNames = new Set();
  const pathFunctions = new Set();
  const fsBindings = new Set();
  const urlFunctions = new Set();
  const readers = new Map();
  for (const statement of ast.statements) {
    if (
      ts.isImportDeclaration(statement) &&
      /^(?:node:)?url$/.test(statement.moduleSpecifier.text || '')
    ) {
      const bindings = statement.importClause?.namedBindings;
      if (bindings && ts.isNamedImports(bindings))
        for (const entry of bindings.elements)
          if ((entry.propertyName || entry.name).text === 'fileURLToPath')
            urlFunctions.add(entry.name.text);
    }
    if (
      ts.isImportDeclaration(statement) &&
      /^(?:node:)?fs(?:\/promises)?$/.test(statement.moduleSpecifier.text || '')
    ) {
      const clause = statement.importClause;
      if (clause?.name) fsBindings.add(clause.name.text);
      const bindings = clause?.namedBindings;
      if (bindings && ts.isNamespaceImport(bindings)) fsBindings.add(bindings.name.text);
      if (bindings && ts.isNamedImports(bindings))
        for (const entry of bindings.elements) fsBindings.add(entry.name.text);
    }
    if (
      ts.isImportDeclaration(statement) &&
      /^(?:node:)?path$/.test(statement.moduleSpecifier.text || '')
    ) {
      const clause = statement.importClause;
      if (clause?.name)
        for (const method of ['join', 'resolve', 'dirname'])
          pathFunctions.add(clause.name.text + '.' + method);
      const bindings = clause?.namedBindings;
      if (bindings && ts.isNamespaceImport(bindings))
        for (const method of ['join', 'resolve', 'dirname'])
          pathFunctions.add(bindings.name.text + '.' + method);
      if (bindings && ts.isNamedImports(bindings))
        for (const entry of bindings.elements)
          if (!entry.propertyName && ['join', 'resolve', 'dirname'].includes(entry.name.text))
            pathFunctions.add(entry.name.text);
    }
    // A private, one-expression read wrapper can be resolved at each direct
    // call. Any escaped reference or computed argument below still retains it.
    if (
      ts.isVariableStatement(statement) &&
      statement.declarationList.flags & ts.NodeFlags.Const &&
      !statement.modifiers?.length
    ) {
      for (const declaration of statement.declarationList.declarations) {
        const fn = declaration.initializer;
        if (
          ts.isIdentifier(declaration.name) &&
          fn &&
          ts.isArrowFunction(fn) &&
          !fn.modifiers?.length &&
          fn.parameters.length === 1 &&
          ts.isIdentifier(fn.parameters[0].name) &&
          !fn.parameters[0].initializer &&
          !fn.parameters[0].dotDotDotToken &&
          ts.isCallExpression(fn.body) &&
          (fn.body.arguments.length === 1 ||
            (fn.body.arguments.length === 2 && ts.isStringLiteralLike(fn.body.arguments[1]))) &&
          /(?:^|\.)readFileSync$/.test(fn.body.expression.getText(ast))
        )
          readers.set(declaration.name.text, {
            declaration,
            fn,
            parameter: fn.parameters[0].name.text,
            read: fn.body,
          });
      }
    } else if (
      ts.isFunctionDeclaration(statement) &&
      statement.name &&
      !statement.modifiers?.some((m) => m.kind === ts.SyntaxKind.AsyncKeyword) &&
      statement.parameters.length === 1 &&
      ts.isIdentifier(statement.parameters[0].name) &&
      !statement.parameters[0].initializer &&
      !statement.parameters[0].dotDotDotToken &&
      statement.body &&
      statement.body.statements.length === 1 &&
      ts.isReturnStatement(statement.body.statements[0]) &&
      statement.body.statements[0].expression &&
      ts.isCallExpression(statement.body.statements[0].expression) &&
      (statement.body.statements[0].expression.arguments.length === 1 ||
        (statement.body.statements[0].expression.arguments.length === 2 &&
          ts.isStringLiteralLike(statement.body.statements[0].expression.arguments[1]))) &&
      /(?:^|\.)readFileSync$/.test(statement.body.statements[0].expression.expression.getText(ast))
    ) {
      readers.set(statement.name.text, {
        declaration: statement,
        fn: statement,
        parameter: statement.parameters[0].name.text,
        read: statement.body.statements[0].expression,
      });
    }
  }
  const bindingNames = (name) => {
    if (ts.isIdentifier(name)) localNames.add(name.text);
    else
      for (const element of name.elements)
        if (ts.isBindingElement(element)) bindingNames(element.name);
  };
  const collect = (n) => {
    if (ts.isParameter(n)) bindingNames(n.name);
    if (ts.isVariableDeclaration(n) && !ts.isIdentifier(n.name)) bindingNames(n.name);
    if (
      ts.isVariableDeclaration(n) &&
      ts.isIdentifier(n.name) &&
      !(
        n.parent.flags & ts.NodeFlags.Const &&
        ts.isVariableStatement(n.parent.parent) &&
        ts.isSourceFile(n.parent.parent.parent)
      )
    )
      localNames.add(n.name.text);
    ts.forEachChild(n, collect);
  };
  collect(ast);
  const paths = [entry];
  let ioCalls = 0;
  let unknown =
    ast.parseDiagnostics.length > 0 ||
    /(?:goto\s*\(|fetch\s*\(|request\.|location|addScriptTag|<script|require\s*\(|readFileSync\s+as|readFile\s+as)/.test(
      source
    );
  const resolveModuleSpec = (spec) => {
    if (spec.startsWith('.') || spec.startsWith('@/')) {
      const candidate = spec.startsWith('@/')
        ? resolve(root, 'src', spec.slice(2))
        : resolve(dirname(path), spec);
      const file = ['', '.ts', '.tsx', '.mjs', '.js', '/index.ts', '/index.tsx']
        .map((e) => candidate + e)
        .find((p) => existsSync(p) && /\.(?:tsx?|mjs|js)$/.test(p));
      if (file) {
        imports.push(relative(root, file));
      } else if (!/\.(?:css|json)$/.test(spec)) unknown = true;
      else paths.push(relative(root, candidate));
      return true;
    }
    return false;
  };
  const value = (n, parameters = new Map()) => {
    if (!n) return undefined;
    if (ts.isStringLiteralLike(n)) return n.text;
    if (ts.isTemplateExpression(n)) {
      let out = n.head.text;
      for (const span of n.templateSpans) {
        const part = value(span.expression, parameters);
        if (typeof part !== 'string') return undefined;
        out += part + span.literal.text;
      }
      return out;
    }
    if (ts.isPropertyAccessExpression(n) && n.getText(ast) === 'import.meta.dirname')
      return dirname(path);
    if (ts.isIdentifier(n))
      return parameters.has(n.text)
        ? parameters.get(n.text)
        : localNames.has(n.text)
          ? undefined
          : n.text === '__dirname'
            ? dirname(path)
            : vars.get(n.text);
    if (ts.isCallExpression(n)) {
      const name = n.expression.getText(ast);
      if (
        urlFunctions.has(name) &&
        !localNames.has(name) &&
        n.arguments.length === 1 &&
        n.arguments[0].getText(ast) === 'import.meta.url'
      )
        return path;
      if (name === 'process.cwd' && !vars.has('process') && !localNames.has('process')) return root;
      if (pathFunctions.has(name) && !localNames.has(name.split('.')[0])) {
        const args = n.arguments.map((arg) => value(arg, parameters));
        return args.every((a) => typeof a === 'string')
          ? name.endsWith('dirname')
            ? args.length === 1
              ? dirname(args[0])
              : undefined
            : name.endsWith('join')
              ? join(...args)
              : resolve(root, ...args)
          : undefined;
      }
    }
    return undefined;
  };
  const visit = (n) => {
    if (
      (ts.isArrowFunction(n) || ts.isFunctionDeclaration(n)) &&
      [...readers.values()].some((reader) => reader.fn === n)
    )
      return;
    if (ts.isIdentifier(n) && readers.has(n.text)) {
      const reader = readers.get(n.text);
      if (
        n !== reader.declaration.name &&
        !(ts.isCallExpression(n.parent) && n.parent.expression === n)
      )
        unknown = true;
    }
    if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && !localNames.has(n.name.text))
      vars.set(n.name.text, value(n.initializer));
    if (ts.isCallExpression(n)) {
      const name = n.expression.getText(ast);
      if (readers.has(name)) {
        ioCalls++;
        const reader = readers.get(name);
        const input =
          n.arguments.length === 1 && !localNames.has(name)
            ? value(reader.read.arguments[0], new Map([[reader.parameter, value(n.arguments[0])]]))
            : undefined;
        if (typeof input !== 'string') unknown = true;
        else paths.push(relative(root, resolve(root, input)));
      }
      if (
        /(?:^|\.)(?:readFileSync|readFile|readdirSync|readdir|globSync|glob|existsSync|statSync)$/.test(
          name
        )
      ) {
        ioCalls++;
        if (/(?:^|\.)glob/.test(name)) unknown = true;
        const input = value(n.arguments[0]);
        if (typeof input !== 'string') unknown = true;
        else paths.push(relative(root, resolve(root, input)));
      }
      if (n.expression.kind === ts.SyntaxKind.ImportKeyword) {
        if (n.arguments.length === 1 && ts.isStringLiteralLike(n.arguments[0])) {
          if (!resolveModuleSpec(n.arguments[0].text)) unknown = true;
        } else {
          unknown = true;
        }
      }
    }
    // A re-export can hide a filesystem reader behind another module. Until
    // its complete closure is proved, retain that test.
    if (ts.isExportDeclaration(n) && n.moduleSpecifier) unknown = true;
    if (ts.isImportDeclaration(n) && ts.isStringLiteralLike(n.moduleSpecifier)) {
      const spec = n.moduleSpecifier.text;
      if (resolveModuleSpec(spec)) {
        // resolved relative or @/ alias import
      } else if (
        !/^(?:(?:node:)?(?:fs(?:\/promises)?|path|os|url|assert(?:\/strict)?|util)|vitest|@playwright\/test|react(?:-dom)?(?:\/.*)?|@testing-library\/[^/]+)$/.test(
          spec
        )
      ) {
        unknown = true;
      }
    }
    if (
      ts.isImportDeclaration(n) &&
      /^(?:node:)?fs(?:\/promises)?$/.test(n.moduleSpecifier.text || '')
    ) {
      const bindings = n.importClause?.namedBindings;
      if (
        bindings &&
        ts.isNamedImports(bindings) &&
        bindings.elements.some(
          (e) =>
            e.propertyName ||
            !/^(?:readFileSync|readFile|readdirSync|readdir|existsSync|statSync)$/.test(e.name.text)
        )
      )
        unknown = true;
    }
    // Array indexing and data destructuring are not filesystem reads. Retain
    // uncertainty where an actual fs binding escapes, is aliased/destructured,
    // or is called indirectly. Computed read paths are handled above.
    if (ts.isIdentifier(n) && fsBindings.has(n.text)) {
      const parent = n.parent;
      const imported =
        ts.isImportSpecifier(parent) || ts.isImportClause(parent) || ts.isNamespaceImport(parent);
      const callee = ts.isPropertyAccessExpression(parent) && parent.expression === n ? parent : n;
      const called = ts.isCallExpression(callee.parent) && callee.parent.expression === callee;
      if (!imported && !called) unknown = true;
    }
    if (
      ts.isPropertyAccessExpression(n) &&
      /^(?:readFileSync|readFile|readdirSync|globSync|existsSync|statSync)$/.test(n.name.text) &&
      !(ts.isCallExpression(n.parent) && n.parent.expression === n)
    )
      unknown = true;
    ts.forEachChild(n, visit);
  };
  visit(ast);
  if (/(?:node:fs|['"]fs(?:\/promises)?['"])/.test(source) && ioCalls === 0) unknown = true;
  const own = { paths, unknown, imports };
  cache.set(path, own);
  return expand(own);
}
const overlaps = (inputs, changed) =>
  changed.some((c) => inputs.some((p) => c === p || c.startsWith(p.replace(/\/$/, '') + '/')));
export function contractTests(root, changed) {
  const cache = new Map();
  const registry = resolve(root, 'scripts/ci/source-contract-inputs.json');
  const declared = existsSync(registry)
    ? declaredContractSelection(root, changed, JSON.parse(readFileSync(registry, 'utf8')))
    : new Map();
  return files(root, 'tests')
    .filter((p) => /\.test\.tsx?$/.test(p) && !p.startsWith('tests/_archive/'))
    .filter((p) => {
      if (declared.has(p)) return declared.get(p).selected;
      const source = readFileSync(resolve(root, p), 'utf8');
      // Preserve the established source-contract basename selection, including
      // deleted sources, alongside imports and conservative dynamic readers.
      if (changed.some((c) => source.includes(basename(c)))) return true;
      const footprint = consumedInputs(root, p, new Set(), cache);
      return (
        footprint.unknown ||
        overlaps(footprint.paths, changed) ||
        /execFile|execSync|spawnSync/.test(source)
      );
    });
}
export function browserSpecs(root, changed, specs) {
  const cache = new Map();
  return specs.filter((p) => {
    const source = readFileSync(resolve(root, p), 'utf8');
    // A built-page fixture can consume the application indirectly. Keep it.
    if (/(?:goto\s*\(|fetch\s*\(|request\.)/i.test(source)) return true;
    if (changed.some((c) => source.includes(basename(c)))) return true;
    const footprint = consumedInputs(root, p, new Set(), cache);
    return footprint.unknown || overlaps(footprint.paths, changed);
  });
}

/**
 * Expand `vitest run <targets> --shard=K/N` into an explicit weight-balanced
 * file list so all shards finish with near-identical wall time.
 * Returns `null` when a non-empty target set assigns zero files to this shard.
 */
export function expandBalancedUnitShard(root, argv) {
  if (!Array.isArray(argv) || argv[0] !== 'run') return argv;
  const { shard, rest } = parseShardArg(argv.slice(1));
  if (!shard) return argv;
  const flags = [];
  const targets = [];
  for (const arg of rest) {
    if (arg.startsWith('-')) flags.push(arg);
    else targets.push(arg);
  }
  let pool;
  if (targets.length === 1 && targets[0] === 'tests/') {
    pool = vitestUnitFiles(root);
    if (!pool.length) return argv;
  } else if (targets.length > 0 && targets.every((t) => /\.test\.tsx?$/.test(t))) {
    pool = targets;
  } else {
    return argv;
  }
  const assigned = balanceTestShard(root, pool, shard.index, shard.total);
  console.log(
    `UI unit shard ${shard.index}/${shard.total}: ${assigned.length}/${pool.length} test files (balanced by measured time)`
  );
  if (!assigned.length) return null;
  return ['run', ...assigned, ...flags];
}

/**
 * A SIMPLE CHANGE RUNS THE TESTS THAT READ IT (2026-12-27; change-tier.mjs says which are simple).
 * contractTests() keeps every test whose inputs it cannot close: 4,551 of 5,725 for one table
 * component, so eight machines ran nearly everything for a colour. Here a test is kept when it
 * names or imports a changed file, or lists a folder that holds one.
 */
export const SIMPLE_FOLDER_SECONDS = 600;
const namesOne = (source, changed) =>
  changed.some((path) => source.includes(/^index\./.test(basename(path)) ? path : basename(path)));
export function simpleUnitTests(root, changed) {
  const named = vitestUnitFiles(root).filter(
    (path) => changed.includes(path) || namesOne(readFileSync(resolve(root, path), 'utf8'), changed)
  );
  const { run } = folderRules(root, changed, { limit: SIMPLE_FOLDER_SECONDS });
  return [...new Set([...named, ...run, ...importingTests(root, changed)])].sort();
}
/**
 * The tests that import a changed file, then those that import a file that imports it, nearest
 * first and up to a time. `vitest related` follows imports without end: a logo helper pulled in
 * every page, and a change of three files tested for nine minutes (#14778). The whole suite reads
 * every merge before it is published.
 */
export const SIMPLE_IMPORT_SECONDS = 200;
export function importingTests(root, changed, limit = SIMPLE_IMPORT_SECONDS) {
  const code = (path) => /^src\/.+\.[jt]sx?$/.test(path);
  const read = (path) => [path, readFileSync(resolve(root, path), 'utf8')];
  const tests = vitestUnitFiles(root).map(read);
  const importing = (files, targets) => {
    const stems = targets.map((path) =>
      basename(path).startsWith('index.')
        ? basename(dirname(path))
        : basename(path).replace(/\.[jt]sx?$/, '')
    );
    if (!stems.length) return [];
    const one = new RegExp(
      `['"][^'"\n]*/(?:${stems.map((stem) => stem.replace(/\W/g, '\\$&')).join('|')})(?:\\.[jt]sx?)?['"]`
    );
    return files.filter(([, source]) => one.test(source)).map(([path]) => path);
  };
  const sources = changed.filter(code);
  if (!sources.length) return [];
  const client = execFileSync('git', ['ls-files', '-z', '--', 'src'], {
    cwd: root,
    env: gitEnvironmentForCwd(),
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024,
  })
    .split('\0')
    .filter((path) => code(path) && existsSync(resolve(root, path)))
    .map(read);
  const near = importing(tests, sources);
  const next = importing(tests, importing(client, sources)).filter((path) => !near.includes(path));
  let left = limit;
  const within = next
    .map((path) => [path, secondsOf(path)])
    .sort((a, b) => a[1] - b[1] || a[0].localeCompare(b[0]))
    .filter(([, cost]) => (left -= cost) >= 0);
  return [...near, ...within.map(([path]) => path)];
}
/** Seat, card and table geometry. Seconds each, and they run whatever part of the table changed. */
const TABLE_GEOMETRY =
  /(?:hero-card-row|table-proportions|the-chairs-never-change-order|top-rail-seat|pot-above-chips)\.spec\.ts$/;
/** The table itself, or a style every page shares: what change-tier.mjs calls "can look different", less the tests. */
const DRAWS_THE_TABLE =
  /^src\/(?:components\/(?:table|cards?|common)\/|styles?\/|pages\/[^/]*Table)|^src\/[^/]+\.css$|^public\/styles\//;
export function simpleBrowserSpecs(root, changed, specs) {
  const read = (path) => readFileSync(resolve(root, path), 'utf8');
  // A case file is run by the spec that imports it, by a name without its ending.
  const wanted = changed.map((path) =>
    /^tests\/e2e\/.+\.ts$/.test(path) ? path.replace(/\.ts$/, '') : path
  );
  const table = changed.some((path) => DRAWS_THE_TABLE.test(path));
  const reads = specs.filter((path) => changed.includes(path) || namesOne(read(path), wanted));
  // None names it: the table's geometry, never every case there is on one machine.
  const geometry = table || !reads.length ? specs.filter((path) => TABLE_GEOMETRY.test(path)) : [];
  return [...new Set([...geometry, ...reads])];
}
/** What the pull request changes, on either checkout these jobs use: its head, or its merge into main. */
export function changedPaths(root, base, head) {
  const git = (...args) =>
    execFileSync('git', args, {
      cwd: root,
      env: gitEnvironmentForCwd(),
      encoding: 'utf8',
      maxBuffer: 16 * 1024 * 1024,
    });
  const from = git('merge-base', testedBase(git, base, head), head).trim();
  const paths = git('diff', '--name-only', '--no-renames', '-z', from, head)
    .split('\0')
    .filter(Boolean);
  if (!paths.length) throw Error('This change is called simple and its files cannot be read');
  return paths;
}

export function runSelection(root, args, env = process.env) {
  const mode = args.shift();
  const proof = selectionInputs(root, env.CI_BASE_SHA, env.CI_HEAD_SHA);
  console.log(`UI test selection: ${JSON.stringify(proof)}`);
  if (env.GITHUB_STEP_SUMMARY)
    appendFileSync(env.GITHUB_STEP_SUMMARY, `\nUI selection: ${JSON.stringify(proof)}\n`);
  const invoke = (bin, argv) => {
    const finalArgv = bin === 'vitest' ? expandBalancedUnitShard(root, argv) : argv;
    if (finalArgv === null) return;
    const result = spawnSync(resolve(root, 'node_modules/.bin', bin), finalArgv, {
      cwd: root,
      env,
      stdio: 'inherit',
    });
    if (result.error) throw result.error;
    if (result.status !== 0) throw Error(`${bin} failed (${result.status})`);
  };
  // The answer of the job "What changed". Only the exact word is one.
  const simple =
    env.CHANGE_TIER === 'simple' && (mode === 'unit' || mode === 'browser')
      ? changedPaths(root, env.CI_BASE_SHA, env.CI_HEAD_SHA)
      : null;
  if (simple && mode === 'unit') {
    const tests = simpleUnitTests(root, simple);
    console.log(`Simple change: ${tests.length} test files name it, import it or list its folder`);
    if (tests.length) invoke('vitest', ['run', ...tests, ...args]);
    return;
  }
  if (mode === 'scope') {
    if (!env.GITHUB_OUTPUT) throw Error('Compiler scope output is missing');
    // Only positive presentation/configuration proofs may omit the unchanged
    // SQL replay. Isolated agent tools may prove those inputs unchanged;
    // financial, runtime, fixture, mixed and unknown inputs keep it. The alert
    // rules read less, so they also stay out of a diff outside their two folders.
    const [base, head] = [env.CI_BASE_SHA, env.CI_HEAD_SHA];
    const isolated = isolatedSimulationsUnchanged(root, base, head);
    const rules =
      isolated ||
      simulationInputsUntouched(root, base, head, env.CI_PR_HEAD_SHA, outsideAlertRuleInputs);
    appendFileSync(
      env.GITHUB_OUTPUT,
      `presentation_only=${proof.focused}\nisolated_simulations_unchanged=${isolated}\nalert_rules_unchanged=${rules}\n`
    );
  } else if (mode === 'unit') {
    const unitProof = proof.focused
      ? proof
      : selectionInputs(root, env.CI_BASE_SHA, env.CI_HEAD_SHA, false, true);
    // Name the proof this route actually used: the line above prints only the
    // presentation proof, which reads "No proved source edit" for a
    // changelog-only diff even when the tooling proof below admits it.
    if (unitProof !== proof) console.log(`UI unit selection: ${JSON.stringify(unitProof)}`);
    if (!unitProof.focused) {
      // A pull request whose plan named its tests (affected-tests.mjs). The publisher never sets this.
      if (env.CHOSEN_TESTS !== 'true') return invoke('vitest', ['run', 'tests/', ...args]);
      const { tests, why } = chosenTests(root, 'client', changeOf(root, env));
      console.log(`Client tests: ${why}`);
      // The planner started machines for some of the tests; all of them would not fit.
      if (!tests) throw new Error('the tests this change can break could not be named');
      return invoke('vitest', ['run', ...tests, ...args]);
    }
    // Run the conservative source-contract set, then the actual import graph.
    // Exact exclusions prevent a contract from executing twice on this shard.
    const contracts = contractTests(root, unitProof.changed);
    console.log(`UI unit selection: ${contracts.length} source-contract test files retained`);
    if (!contracts.length) return invoke('vitest', ['run', 'tests/', ...args]);
    invoke('vitest', ['run', ...contracts, ...args]);
    invoke('vitest', [
      'related',
      '--run',
      ...unitProof.changed,
      ...args,
      ...contracts.flatMap((p) => ['--exclude', p]),
      '--passWithNoTests',
    ]);
  } else if (mode === 'browser') {
    const split = args.findIndex((a) => a.startsWith('--'));
    if (split < 0) throw Error('Browser options missing');
    const specs = args.slice(0, split);
    const selected = simple
      ? simpleBrowserSpecs(root, simple, specs)
      : proof.focused
        ? browserSpecs(root, proof.changed, specs)
        : specs;
    // An empty selection is uncertainty, never a successful zero-test gate.
    const chosen = selected.length ? selected : specs;
    const { shard, rest } = parseShardArg(args.slice(split));
    if (!shard) return invoke('playwright', ['test', ...chosen, ...args.slice(split)]);
    // Playwright's own --shard deals cases by count; this one by measured time.
    const status = runBalancedShard(
      root,
      chosen,
      specs,
      rest,
      shard.index,
      shard.total,
      env,
      simple
    );
    if (status !== 0) throw Error(`playwright failed (${status})`);
  } else throw Error('Unknown selection mode');
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    runSelection(process.cwd(), process.argv.slice(2));
  } catch (error) {
    console.error(error);
    process.exitCode = 1;
  }
}
