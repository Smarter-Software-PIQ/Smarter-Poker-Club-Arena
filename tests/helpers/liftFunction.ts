/**
 * RUN THE REAL HANDLER, NOT A SEARCH FOR ITS WORDS (2026-12-24).
 *
 * TablePage and CashierTradePage hold money handlers inside components too large
 * to mount in a unit test, so their laws searched the source for text. Text can
 * be present while the behaviour is broken. This finds the named function in the
 * syntax tree, compiles it and runs it against the scope a test supplies.
 *
 * A name the function reads and the test did not supply throws, so a handler
 * that starts leaning on something new cannot pass unnoticed.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import ts from 'typescript';

const files = new Map<string, ts.SourceFile>();
const parse = (path: string): ts.SourceFile => {
  const full = resolve(__dirname, '../..', path);
  if (!files.has(full))
    files.set(
      full,
      ts.createSourceFile(
        full,
        readFileSync(full, 'utf8'),
        ts.ScriptTarget.Latest,
        true,
        full.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS
      )
    );
  return files.get(full)!;
};

export function liftFunction<F extends (...args: any[]) => any>(
  path: string,
  name: string,
  scope: Record<string, unknown>
): F {
  const file = parse(path);
  const found: string[] = [];
  const visit = (node: ts.Node): void => {
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.name.text === name &&
      node.initializer &&
      (ts.isArrowFunction(node.initializer) || ts.isFunctionExpression(node.initializer))
    )
      found.push(`(${node.initializer.getText(file)})`);
    else if (ts.isMethodDeclaration(node) && node.name.getText(file) === name && node.body)
      found.push(
        `(function (${node.parameters.map((p) => p.getText(file)).join(', ')}) ${node.body.getText(file)})`
      );
    ts.forEachChild(node, visit);
  };
  visit(file);
  if (found.length !== 1)
    throw new Error(`${path} must define ${name} exactly once, found ${found.length}`);

  const js = ts
    .transpileModule(found[0], {
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
    })
    .outputText.trim()
    .replace(/;$/, '');
  const names = new Proxy(scope, {
    has: (target, key) => typeof key === 'string' && (key in target || !(key in globalThis)),
    get: (target, key) => {
      if (key === Symbol.unscopables) return undefined;
      if (!(key in target)) throw new Error(`${name} reads ${String(key)}, which the test lacks`);
      return target[key as string];
    },
  });
  return new Function('names', `with (names) { return ${js}; }`)(names) as F;
}
