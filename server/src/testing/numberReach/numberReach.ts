/**
 * WHICH NUMBERS CAN A DECISION PATH REACH? (sweepF, 2026-12-25; law aPlo6DecisionReadsNoPlo45Number.law.test.ts;
 * docs/horse-root-causes.d/plo6-v2-borrowed-plo45-numbers.md.)
 *
 * A law that searches a file for the words "plo4" or "plo5" does not see `import { OMAHA_FLOP_EV_REALIZATION_FIT }`:
 * the number carries no game in its name. This follows the symbols instead: from every top-level declaration of the root
 * modules, through functions, constants, re-exports and JSON imports, to everything they can read. Names are resolved
 * per module, so a renamed import (`import { A as B }`) is followed to the constant it is.
 *
 * It answers "can reach", never "does read": a shared function that chooses by game is reached by every game. So its
 * roots are modules that serve ONE game. The shared engine is read at run time (numberReadHook.mjs).
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, relative, resolve } from 'node:path';
import ts from 'typescript';

export interface ReachedNumber {
  /** `<file under engine>#<const>`, or `<file>.json#default` */
  id: string;
  /** from the number back to the root symbol */
  path: string[];
}
interface Mod {
  text: string;
  decl: Map<string, ts.Node>;
  imp: Map<string, readonly [string, string]>;
}

export class NumberReach {
  private readonly mods = new Map<string, Mod>();
  /** `sources` replaces or adds files (absolute path -> text): the law plants a borrowed import with it. */
  constructor(
    private readonly engineDir: string,
    private readonly sources: ReadonlyMap<string, string> = new Map()
  ) {}

  private text(file: string): string | null {
    const s = this.sources.get(file);
    if (s !== undefined) return s;
    return existsSync(file) ? readFileSync(file, 'utf8') : null;
  }

  private mod(file: string): Mod {
    const hit = this.mods.get(file);
    if (hit) return hit;
    const text = this.text(file) ?? '';
    const m: Mod = { text, decl: new Map(), imp: new Map() };
    this.mods.set(file, m);
    if (file.endsWith('.json')) return m;
    const sf = ts.createSourceFile(file, text, ts.ScriptTarget.ES2022, true);
    const at = (spec: string): string => {
      const p = resolve(dirname(file), spec);
      return p.endsWith('.json') ? p : p.replace(/\.js$/, '.ts');
    };
    for (const s of sf.statements) {
      if (
        ts.isImportDeclaration(s) &&
        s.importClause &&
        !s.importClause.isTypeOnly &&
        ts.isStringLiteral(s.moduleSpecifier) &&
        s.moduleSpecifier.text.startsWith('.')
      ) {
        const p = at(s.moduleSpecifier.text);
        if (s.importClause.name) m.imp.set(s.importClause.name.text, [p, 'default']);
        const named = s.importClause.namedBindings;
        if (named && ts.isNamespaceImport(named)) m.imp.set(named.name.text, [p, '*']);
        if (named && ts.isNamedImports(named))
          for (const e of named.elements)
            if (!e.isTypeOnly) m.imp.set(e.name.text, [p, (e.propertyName ?? e.name).text]);
      } else if (
        ts.isExportDeclaration(s) &&
        !s.isTypeOnly &&
        s.moduleSpecifier &&
        ts.isStringLiteral(s.moduleSpecifier)
      ) {
        const p = at(s.moduleSpecifier.text);
        if (s.exportClause && ts.isNamedExports(s.exportClause)) {
          for (const e of s.exportClause.elements)
            m.imp.set(e.name.text, [p, (e.propertyName ?? e.name).text]);
        } else m.imp.set(`* from ${p}`, [p, '*']);
      } else if ((ts.isFunctionDeclaration(s) || ts.isClassDeclaration(s)) && s.name)
        m.decl.set(s.name.text, s);
      else if (ts.isVariableStatement(s))
        for (const d of s.declarationList.declarations) {
          const bind = (n: ts.BindingName): void => {
            if (ts.isIdentifier(n)) m.decl.set(n.text, d);
            else for (const e of n.elements) if (!ts.isOmittedExpression(e)) bind(e.name);
          };
          bind(d.name);
        }
    }
    return m;
  }

  private refs(m: Mod, name: string): Set<string> {
    const out = new Set<string>();
    const visit = (x: ts.Node): void => {
      if (ts.isTypeNode(x)) return;
      if (ts.isIdentifier(x) && (m.decl.has(x.text) || m.imp.has(x.text))) {
        const p = x.parent;
        const nameOnly =
          (ts.isPropertyAccessExpression(p) && p.name === x) ||
          (ts.isPropertyAssignment(p) && p.name === x);
        if (!nameOnly) out.add(x.text);
      }
      ts.forEachChild(x, visit);
    };
    const d = m.decl.get(name);
    if (d) visit(d);
    out.delete(name);
    return out;
  }

  /** Every constant that holds a number, and every JSON table, that any declaration of `rootFile` can reach. */
  from(rootFile: string): ReachedNumber[] {
    const prev = new Map<string, string | null>();
    const queue: (readonly [string, string])[] = [];
    const push = (file: string, name: string, by: string | null): void => {
      const k = `${file}#${name}`;
      if (prev.has(k)) return;
      prev.set(k, by);
      queue.push([file, name]);
    };
    const root = resolve(this.engineDir, rootFile);
    for (const n of this.mod(root).decl.keys()) push(root, n, null);
    const out: ReachedNumber[] = [];
    const short = (k: string): string => {
      const i = k.lastIndexOf('#');
      return `${relative(this.engineDir, k.slice(0, i))}${k.slice(i)}`;
    };
    const emit = (k: string): void => {
      const path: string[] = [];
      for (let c: string | null | undefined = k; c; c = prev.get(c)) path.push(short(c));
      out.push({ id: path[0]!, path });
    };
    for (let i = 0; i < queue.length; i++) {
      const [file, name] = queue[i]!;
      const k = `${file}#${name}`;
      if (file.endsWith('.json')) {
        emit(k);
        continue;
      }
      const m = this.mod(file);
      if (name === '*') {
        for (const n of [...m.decl.keys(), ...m.imp.keys()]) push(file, n, k);
        continue;
      }
      const d = m.decl.get(name);
      if (!d) {
        const target = m.imp.get(name);
        if (target) push(target[0], target[1], k);
        else for (const [n, t] of m.imp) if (n.startsWith('* from ')) push(t[0], name, k);
        continue;
      }
      if (
        ts.isVariableDeclaration(d) &&
        d.initializer &&
        !ts.isFunctionLike(d.initializer) &&
        /\d/.test(d.initializer.getText())
      )
        emit(k);
      for (const r of this.refs(m, name)) push(file, r, k);
    }
    return out;
  }

  /** The comment attached to a constant together with its own text (null: no such constant). */
  documentOf(id: string): string | null {
    const i = id.lastIndexOf('#');
    const m = this.mod(resolve(this.engineDir, id.slice(0, i)));
    const d = m.decl.get(id.slice(i + 1));
    if (!d || !ts.isVariableDeclaration(d)) return null;
    const s = d.parent.parent;
    return m.text.slice(s.pos, s.end);
  }
}

const OTHER_GAME = /PLO ?-?4|PLO ?-?5|plo45|realfit|013U37/i;
const MEASURING =
  /measur|fitted|\bfit\b|sample|\bn ?[= ] ?\d|hands|percent|calibrat|averaged|\bpooled\b/i;
/** Its own comment says it was measured, and names PLO4 / PLO5: it must be classified by the law. */
export const saysPlo45Measured = (doc: string): boolean =>
  OTHER_GAME.test(doc) && MEASURING.test(doc);
