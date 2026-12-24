/**
 * What one JSX element would be given, and whether it would render (2026-12-24).
 * The element is found in the syntax tree of the real file; its `x && (...)`
 * guards and its props are run against the scope a test supplies.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import ts from 'typescript';

export function liftJsx(path: string, tag: string, scope: Record<string, unknown>) {
  const source = readFileSync(resolve(__dirname, '../..', path), 'utf8');
  const file = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const run = (node: ts.Node): any => {
    const js = ts.transpile(`(${node.getText(file)})`, { target: ts.ScriptTarget.ES2022 });
    return new Function(...Object.keys(scope), `return ${js}`)(...Object.values(scope));
  };
  const found: { rendered: boolean; props: Record<string, any> }[] = [];
  const visit = (node: ts.Node, guards: ts.Expression[]): void => {
    if (
      (ts.isJsxSelfClosingElement(node) || ts.isJsxOpeningElement(node)) &&
      node.tagName.getText(file) === tag
    ) {
      const props: Record<string, any> = {};
      for (const attribute of node.attributes.properties) {
        if (!ts.isJsxAttribute(attribute)) continue;
        const value = attribute.initializer;
        props[attribute.name.getText(file)] = !value
          ? true
          : ts.isJsxExpression(value)
            ? run(value.expression!)
            : (value as ts.StringLiteral).text;
      }
      found.push({ rendered: guards.every((guard) => Boolean(run(guard))), props });
    }
    ts.forEachChild(node, (child) =>
      visit(
        child,
        ts.isBinaryExpression(node) &&
          node.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken &&
          child === node.right
          ? [...guards, node.left]
          : guards
      )
    );
  };
  visit(file, []);
  if (found.length !== 1) throw new Error(`${path} must hold one <${tag}>, found ${found.length}`);
  return found[0];
}
