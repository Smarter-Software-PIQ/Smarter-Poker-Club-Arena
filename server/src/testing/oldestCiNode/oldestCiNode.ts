/**
 * DOES THIS SOURCE START ON THE OLDEST NODE THE HOSTED CHECKS RUN? (node20fix, 2026-12-26;
 * docs/horse-root-causes.d/a-test-helper-ran-only-on-new-node.md)
 *
 * The server's tests run on Node 22 in their own shards, and again on Node 20 in the step "A docs change runs the tests
 * that read it" (typecheck_compile in ci.yml) whenever a docs-only pull request touches a file they read. A helper that
 * names, in a static import, something Node 20 does not export (`import { registerHooks } from 'node:module'`) is a
 * SyntaxError there before one line runs: green on the pull request that adds it, red on every docs pull request after.
 *
 * builtinExports.json is what that Node exports, written BY that Node (writeBuiltinExports.mjs). This module reads a
 * source with the TypeScript parser and names every static import from a built-in module of a name, or of a whole
 * module, that the oldest Node lacks, and every call of a static method it lacks (Object.groupBy and the like).
 * What it cannot see: a name read off a namespace (`import * as m`; m.registerHooks is undefined there, which is how a
 * feature test is written), a dynamic import, a newer method on an instance, and a newer command-line flag.
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const HERE = dirname(fileURLToPath(import.meta.url));

export interface OldestNodeExports {
  node: string;
  major: number;
  staticCalls: Record<string, boolean>;
  modules: Record<string, string[]>;
}
export const OLDEST_NODE_EXPORTS = JSON.parse(
  readFileSync(join(HERE, 'builtinExports.json'), 'utf8')
) as OldestNodeExports;

/** Every `node-version:` major a workflow text sets up. */
export function nodeMajorsOf(workflow: string): number[] {
  return [...workflow.matchAll(/^\s*node-version:\s*['"]?(\d+)/gm)].map((m) => Number(m[1]));
}

/** Built-in module names of any Node this repository runs: a bare specifier counts only when it is one of these. */
const BARE_BUILTINS = new Set(Object.keys(OLDEST_NODE_EXPORTS.modules));

export interface Absent {
  line: number;
  what: string;
}

/** What `source` needs that the oldest Node does not have (see the header for what this can and cannot see). */
export function absentOnOldestNode(
  file: string,
  source: string,
  has: OldestNodeExports = OLDEST_NODE_EXPORTS
): Absent[] {
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.ES2022, true);
  const out: Absent[] = [];
  const at = (n: ts.Node): number => sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1;
  const builtin = (spec: string): string | undefined =>
    spec.startsWith('node:') ? spec.slice(5) : BARE_BUILTINS.has(spec) ? spec : undefined;
  const check = (n: ts.Node, spec: string, names: readonly string[], typeOnly: boolean): void => {
    const mod = builtin(spec);
    if (mod === undefined || typeOnly) return;
    const exported = has.modules[mod];
    if (!exported) {
      out.push({ line: at(n), what: `node:${mod} (the whole module)` });
      return;
    }
    for (const name of names)
      if (!exported.includes(name)) out.push({ line: at(n), what: `node:${mod} { ${name} }` });
  };
  const visit = (n: ts.Node): void => {
    if (ts.isImportDeclaration(n) && ts.isStringLiteral(n.moduleSpecifier)) {
      const clause = n.importClause;
      const named =
        clause?.namedBindings && ts.isNamedImports(clause.namedBindings)
          ? clause.namedBindings.elements
              .filter((e) => !e.isTypeOnly)
              .map((e) => (e.propertyName ?? e.name).text)
          : [];
      check(n, n.moduleSpecifier.text, named, clause?.isTypeOnly === true);
    } else if (
      ts.isExportDeclaration(n) &&
      n.moduleSpecifier &&
      ts.isStringLiteral(n.moduleSpecifier)
    ) {
      const named =
        n.exportClause && ts.isNamedExports(n.exportClause)
          ? n.exportClause.elements
              .filter((e) => !e.isTypeOnly)
              .map((e) => (e.propertyName ?? e.name).text)
          : [];
      check(n, n.moduleSpecifier.text, named, n.isTypeOnly);
    } else if (
      ts.isCallExpression(n) &&
      ts.isPropertyAccessExpression(n.expression) &&
      ts.isIdentifier(n.expression.expression)
    ) {
      const call = `${n.expression.expression.text}.${n.expression.name.text}`;
      if (has.staticCalls[call] === false) out.push({ line: at(n), what: `${call}()` });
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return out;
}
