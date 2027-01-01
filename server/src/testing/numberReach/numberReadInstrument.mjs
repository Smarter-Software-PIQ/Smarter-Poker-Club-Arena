/**
 * The instrumenting half of numberReadHook.mjs (see there): pure source-to-source, no Node hook API, so the same
 * code runs in the main thread (module.registerHooks, Node 22.15+) and in the loader thread (module.register, Node 20.6+).
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, relative, resolve } from 'node:path';
import ts from 'typescript';

const ENGINE = `${process.env.ENGINE_DIR}/`;

const constsOf = new Map();
function topLevelConsts(file) {
  if (constsOf.has(file)) return constsOf.get(file);
  const out = new Set();
  constsOf.set(file, out);
  let text;
  try {
    text = readFileSync(file, 'utf8');
  } catch {
    return out;
  }
  for (const s of ts.createSourceFile(file, text, ts.ScriptTarget.ES2022, false).statements)
    if (ts.isVariableStatement(s) && s.declarationList.flags & ts.NodeFlags.Const)
      for (const d of s.declarationList.declarations)
        if (ts.isIdentifier(d.name) && d.initializer && !ts.isFunctionLike(d.initializer))
          out.add(d.name.text);
  return out;
}

/** An identifier that is read here (not a name being declared, assigned, or a property). */
function isRead(x) {
  const p = x.parent;
  if (!p) return false;
  if (ts.isPropertyAccessExpression(p) && p.name === x) return false;
  if ((p.name === x || p.propertyName === x) && !ts.isShorthandPropertyAssignment(p)) return false;
  if (ts.isTypeQueryNode(p) || ts.isExportSpecifier(p) || ts.isExportAssignment(p)) return false;
  if (ts.isLabeledStatement(p) || ts.isBreakOrContinueStatement(p)) return false;
  return !ts.isExpressionWithTypeArguments(p);
}

export function instrument(file) {
  const text = readFileSync(file, 'utf8');
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.ES2022, true);
  const ids = new Map();
  const own = relative(ENGINE, file);
  for (const c of topLevelConsts(file)) ids.set(c, `${own}#${c}`);
  for (const s of sf.statements) {
    if (!ts.isImportDeclaration(s) || !s.importClause || s.importClause.isTypeOnly) continue;
    const spec = s.moduleSpecifier.text;
    if (!spec.startsWith('.')) continue;
    const p = resolve(dirname(file), spec);
    if (p.endsWith('.json')) {
      if (s.importClause.name) ids.set(s.importClause.name.text, `${relative(ENGINE, p)}#default`);
      continue;
    }
    const target = p.replace(/\.js$/, '.ts');
    const named = s.importClause.namedBindings;
    if (!named || !ts.isNamedImports(named)) continue;
    for (const e of named.elements) {
      const name = (e.propertyName ?? e.name).text;
      if (!e.isTypeOnly && topLevelConsts(target).has(name))
        ids.set(e.name.text, `${relative(ENGINE, target)}#${name}`);
    }
  }
  const f = ts.factory;
  const read = (name) =>
    f.createParenthesizedExpression(
      f.createComma(
        f.createCallExpression(
          f.createPropertyAccessExpression(f.createIdentifier('globalThis'), '__numberRead'),
          undefined,
          [f.createStringLiteral(ids.get(name))]
        ),
        f.createIdentifier(name)
      )
    );
  const transformer = (ctx) => (root) => {
    const visit = (x) => {
      if (ts.isTypeNode(x) || ts.isInterfaceDeclaration(x) || ts.isTypeAliasDeclaration(x))
        return x;
      if (ts.isImportDeclaration(x) || ts.isExportDeclaration(x)) return x;
      if (ts.isShorthandPropertyAssignment(x) && ids.has(x.name.text))
        return f.createPropertyAssignment(x.name.text, read(x.name.text));
      if (ts.isIdentifier(x) && ids.has(x.text) && isRead(x)) return read(x.text);
      return ts.visitEachChild(x, visit, ctx);
    };
    return ts.visitNode(root, visit);
  };
  return ts.transpileModule(text, {
    fileName: file,
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ESNext,
      isolatedModules: true,
    },
    transformers: { before: [transformer] },
  }).outputText;
}

/** The instrumented source of an engine module, or undefined when the URL is not one this hook rewrites. */
export function instrumentedEngineSource(url) {
  if (!url.startsWith('file:')) return undefined;
  const path = fileURLToPath(url.split('?')[0]);
  if (!path.startsWith(ENGINE) || !path.endsWith('.ts') || path.endsWith('.test.ts'))
    return undefined;
  return instrument(path);
}
