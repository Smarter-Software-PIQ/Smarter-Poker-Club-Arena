/**
 * THE READ-ONLY CERTIFICATE KNOWS WHAT THE LOBBY ASKS (2027-01-01, alert 371597).
 *
 * The Financial Admin certificate opens the published site and refuses every
 * database call that is not on its reviewed list. The lobby and the app shell
 * open during it, so a new call there fails the certificate, and it did so only
 * AFTER the release: fn_ca_club_data_scope and fn_club_private_details.
 *
 * This asks before the merge. It starts at the lobby page and the app shell,
 * follows the functions they really use, and names every database call it meets
 * that nobody has classified, with the path that reaches it.
 *
 * NOT SEEN HERE: anything loaded on demand (`import('./UnseenFinish')`, the
 * presence heartbeat). Following those reaches every dialog in the app. Two such
 * calls failed a release too, and ca_my_unseen_finish has its own test. The
 * route table and JSX on... handlers are not followed: none runs by itself.
 */
import { existsSync, readFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import {
  FINANCIAL_ADMIN_CONSOLE_READ_ONLY_RPC_PATHS,
  FINANCIAL_ADMIN_QUARANTINED_SHELL_POST_PATHS,
} from './e2e/helpers/financial-readonly-guard';

const ROOT = resolve(__dirname, '..');
const STARTS = ['src/pages/HomePage.tsx', 'src/App.tsx'];

/** Reached by the code, never sent while the certificate's own player looks at the page. */
const NOT_SENT_BY_OPENING: Record<string, string> = {
  fn_preview_club_join: 'a join this browser saved and did not finish',
  fn_track_club_entry_event: 'a join this browser saved and did not finish',
  fn_club_invite_claim: 'a join this browser saved and did not finish',
  fn_join_club_atomic: 'a join this browser saved and did not finish',
  fn_member_leave_to_treasury: 'the player leaves a club',
  fn_cashout_operation_receipt_v2: 'the player leaves a club',
  fn_batch_union_realtime_member_counts: 'the player has a union card',
  get_user_level_stats: 'nothing calls loadStats of the arena store',
  fn_lightning_session_stats: 'a session summary is open',
  fn_my_game_session_hand_stats: 'a session summary is open',
  ca_heads_up_rematch_state: 'a heads-up result is open',
  ca_heads_up_rematch_respond: 'the player answers a rematch',
};

type Module = {
  declared: Map<string, ts.Node>;
  from: Map<string, [file: string, name: string]>;
  everythingFrom: string[];
};

function reachableCalls(
  start: string,
  read: (file: string) => string | null = (file) =>
    existsSync(file) ? readFileSync(file, 'utf8') : null
): Map<string, string> {
  const modules = new Map<string, Module>();
  const seen = new Set<string>();
  const calls = new Map<string, string>();

  const fileOf = (from: string, specifier: string) =>
    specifier.startsWith('.')
      ? ['.ts', '.tsx', '/index.ts', '/index.tsx']
          .map((end) => resolve(dirname(from), specifier) + end)
          .find((file) => read(file) !== null)
      : undefined;

  const load = (file: string): Module => {
    const known = modules.get(file);
    if (known) return known;
    const module: Module = { declared: new Map(), from: new Map(), everythingFrom: [] };
    modules.set(file, module);
    const source = ts.createSourceFile(file, read(file) ?? '', ts.ScriptTarget.Latest, true);
    for (const statement of source.statements) {
      if (ts.isImportDeclaration(statement)) {
        const target = fileOf(file, (statement.moduleSpecifier as ts.StringLiteral).text);
        const clause = statement.importClause;
        if (!target || !clause || clause.isTypeOnly) continue;
        if (clause.name) module.from.set(clause.name.text, [target, 'default']);
        if (clause.namedBindings && ts.isNamedImports(clause.namedBindings))
          for (const one of clause.namedBindings.elements)
            if (!one.isTypeOnly)
              module.from.set(one.name.text, [target, (one.propertyName ?? one.name).text]);
      } else if (ts.isExportDeclaration(statement)) {
        const target = statement.moduleSpecifier
          ? fileOf(file, (statement.moduleSpecifier as ts.StringLiteral).text)
          : file;
        if (!target) continue;
        if (statement.exportClause && ts.isNamedExports(statement.exportClause)) {
          for (const one of statement.exportClause.elements) {
            const original = (one.propertyName ?? one.name).text;
            if (target !== file || original !== one.name.text)
              module.from.set(one.name.text, [target, original]);
          }
        } else if (target !== file) module.everythingFrom.push(target);
      } else if (ts.isExportAssignment(statement)) {
        module.declared.set('default', statement.expression);
      } else if (ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement)) {
        if (statement.name) module.declared.set(statement.name.text, statement);
        if (statement.modifiers?.some((m) => m.kind === ts.SyntaxKind.DefaultKeyword))
          module.declared.set('default', statement);
      } else if (ts.isVariableStatement(statement)) {
        for (const one of statement.declarationList.declarations)
          if (ts.isIdentifier(one.name) && one.initializer)
            module.declared.set(one.name.text, one.initializer);
      }
    }
    return module;
  };

  const follow = (file: string, name: string, member: string | null, via: string[]): void => {
    const key = `${file}#${name}.${member ?? ''}`;
    if (seen.has(key)) return;
    seen.add(key);
    const module = load(file);
    let node = module.declared.get(name);
    if (!node) {
      const next = module.from.get(name);
      if (next) follow(next[0], next[1], member, via);
      else for (const other of module.everythingFrom) follow(other, name, member, via);
      return;
    }
    while (ts.isAsExpression(node) || ts.isSatisfiesExpression(node)) node = node.expression;
    if (ts.isIdentifier(node)) return follow(file, node.text, member, via);
    if (ts.isNewExpression(node) && ts.isIdentifier(node.expression))
      return follow(file, node.expression.text, member, via);
    if (member && (ts.isClassDeclaration(node) || ts.isObjectLiteralExpression(node))) {
      const members: readonly ts.Node[] = ts.isClassDeclaration(node)
        ? node.members
        : node.properties;
      const one = members.find((m) => (m as ts.NamedDeclaration).name?.getText() === member);
      if (one) node = one;
    }
    visitAll(file, node, [...via, `${basename(file)} ${name}${member ? `.${member}` : ''}`]);
  };

  const visitAll = (file: string, top: ts.Node, via: string[]): void => {
    const module = load(file);
    const ours = (name: string) => module.from.has(name) || module.declared.has(name);
    const visit = (node: ts.Node): void => {
      if (ts.isTypeNode(node) && !ts.isExpressionWithTypeArguments(node)) return;
      if (ts.isJsxAttribute(node) && /^on[A-Z]/.test(node.name.getText())) return;
      if (ts.isJsxElement(node) && node.openingElement.tagName.getText() === 'Routes') return;
      if (
        ts.isCallExpression(node) &&
        ts.isPropertyAccessExpression(node.expression) &&
        node.expression.name.text === 'rpc' &&
        node.arguments[0] &&
        ts.isStringLiteralLike(node.arguments[0]) &&
        // PostgREST runs a GET in a read-only transaction; the guard admits it.
        !/\bget:\s*true\b/.test(node.arguments[2]?.getText() ?? '') &&
        !calls.has(node.arguments[0].text)
      )
        calls.set(node.arguments[0].text, via.join(' > '));
      if (ts.isPropertyAccessExpression(node)) {
        if (ts.isIdentifier(node.expression) && ours(node.expression.text))
          return follow(file, node.expression.text, node.name.text, via);
        if (node.expression.kind === ts.SyntaxKind.ThisKeyword) {
          let owner: ts.Node | undefined = node;
          while (owner && !ts.isClassDeclaration(owner)) owner = owner.parent;
          if (owner?.name) follow(file, owner.name.text, node.name.text, via);
          return;
        }
        return visit(node.expression);
      }
      if (ts.isIdentifier(node)) {
        if (ours(node.text)) follow(file, node.text, null, via);
        return;
      }
      ts.forEachChild(node, visit);
    };
    visit(top);
  };

  follow(start, 'default', null, []);
  return calls;
}

const reached = new Map<string, string>();
for (const start of STARTS)
  for (const [name, via] of reachableCalls(join(ROOT, start)))
    if (!reached.has(name)) reached.set(name, via);

const reviewed = new Set(
  [
    ...FINANCIAL_ADMIN_CONSOLE_READ_ONLY_RPC_PATHS,
    ...FINANCIAL_ADMIN_QUARANTINED_SHELL_POST_PATHS,
  ].map((path) => path.split('/').pop()!)
);

describe('LAW: the read-only certificate knows what the lobby asks', () => {
  it('has classified every database call the lobby and the app shell reach', () => {
    const unknown = [...reached]
      .filter(([name]) => !reviewed.has(name) && !(name in NOT_SENT_BY_OPENING))
      .map(([name, via]) => `${name}  (${via})`);
    expect(
      unknown,
      'Read the function in pg_proc. STABLE and select-only: add it to the reviewed reads in ' +
        'tests/e2e/helpers/financial-readonly-guard.ts. A write the shell makes by itself: the ' +
        'quarantine list there. Sent only after a tap or a state the certificate never has: ' +
        'NOT_SENT_BY_OPENING here, with that state.'
    ).toEqual([]);
  });

  it('really follows the code: it meets the two calls of this kind that failed a release', () => {
    expect([...reached.keys()]).toEqual(
      expect.arrayContaining([
        'fn_club_private_details',
        'fn_ca_club_data_scope',
        'fn_batch_club_realtime_member_counts',
      ])
    );
  });

  it('keeps no exception for a call that is gone, or that is reviewed anyway', () => {
    for (const name of Object.keys(NOT_SENT_BY_OPENING)) {
      expect(reached.has(name), `${name} is no longer reached: delete its line`).toBe(true);
      expect(reviewed.has(name), `${name} is on two lists`).toBe(false);
    }
  });

  it('follows an import, a service method and a re-export, and leaves a tap and a GET alone', () => {
    const files: Record<string, string> = {
      '/a/Page.tsx': `import { Service } from './service'; import { read } from './barrel';
        export default function Page() { read(); Service.load();
          return <b onClick={() => supabase.rpc('fn_tap')}>{supabase.rpc('fn_get', {}, { get: true })}</b>; }`,
      '/a/service.ts': `class S { load() { return this.inner(); } inner() { return supabase.rpc('fn_method'); }
        other() { return supabase.rpc('fn_other'); } } const s = new S(); export const Service = s;`,
      '/a/barrel.ts': `export { readIt as read } from './reader';`,
      '/a/reader.ts': `export const readIt = () => supabase.rpc('fn_read');`,
    };
    const found = reachableCalls('/a/Page.tsx', (file) => files[file] ?? null);
    expect([...found.keys()].sort()).toEqual(['fn_method', 'fn_read']);
  });
});
