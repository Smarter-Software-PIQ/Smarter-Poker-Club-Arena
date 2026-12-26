/**
 * WHICH CLIENT TEST FILES RUN WITHOUT A BROWSER PAGE (2026-12-25).
 *
 * Every client test file used to build a happy-dom page and load the React
 * testing tools, 5,593 times a run. About two in five only read files or run
 * scripts and never touch either.
 *
 * This list only SPEEDS files up. It is never what keeps a test honest: the
 * no-page project refuses, out loud, everything a page could have changed
 * (tests/environment/noPage.ts and refuseAppSource below). So this reader may
 * be simple, and whatever it does not recognise gets the page.
 */
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { builtinModules } from 'node:module';
import { dirname, resolve, sep } from 'node:path';

/** Packages a no-page test may load. Neither asks whether it is in a browser. */
export const PAGELESS_PACKAGES = new Set(['vitest', 'yaml', 'typescript']);
const BUILTINS = new Set(builtinModules);
export const isPagelessPackage = (spec) =>
  spec.startsWith('node:') || BUILTINS.has(spec) || PAGELESS_PACKAGES.has(spec);

const SPECIFIER =
  /\b(?:import|export)\b[^;'"`()]*?\bfrom\s*(['"])([^'"\n]+)\1|\bimport\s*(['"])([^'"\n]+)\3|\b(?:import|require|mock|doMock|importActual|importMock)\s*(?:<[^>\n]*>\s*)?\(\s*(?:\/\*[^*]*\*\/\s*)?(['"])([^'"\n]+)\5/g;
/** A module named at run time, or loaded around the module runner. */
const COMPUTED =
  /\b(?:import|require|mock|doMock|importActual|importMock)\s*(?:<[^>\n]*>\s*)?\(\s*(?!\s|['")]|\/\*)|\bcreateRequire\b|\bimport\.meta\.glob\b/;
/**
 * Words that mean a page, its APIs, or a page-side matcher. In a string counts too.
 * `new URL('./x', import.meta.url)` is one: Vite rewrites it to the page's own address.
 */
const PAGE_WORDS =
  /\b(?:window|document|navigator|localStorage|sessionStorage|matchMedia|requestAnimationFrame|getComputedStyle|DOMParser|XMLSerializer|XMLHttpRequest|customElements|(?:Mutation|Resize|Intersection)Observer|HTML\w*Element|toBeInTheDocument|toBeVisible|toHave(?:TextContent|Attribute|Class|Style)|stubGlobal|jest-dom|happy-?dom|jsdom)\b|\bfetch\s*\(|\bnew\s+(?:\w*Event|EventTarget|AbortController|Blob|File|FormData|Headers|Request|Response|WebSocket)\b|@(?:vitest|jest)-environment|\bnew\s+URL\([^;]*?\bimport\.meta\.url/;

const RESOLVE = ['', '.ts', '.tsx', '.mjs', '.js', '/index.ts'];

export function testsWithoutAPage(root) {
  const seen = new Map();
  const src = resolve(root, 'src') + sep;
  const locate = (from, spec) => {
    const base = resolve(dirname(from), spec.replace(/[?#].*$/, ''));
    for (const suffix of RESOLVE) {
      const path = base + suffix;
      if (existsSync(path) && statSync(path).isFile()) return path;
    }
    // `./x.js` written for `./x.ts`.
    const ts = base.replace(/\.js$/, '.ts');
    return ts !== base && existsSync(ts) ? ts : null;
  };
  /** What one file says by itself: the files it loads, or null when it needs (or may need) a page. */
  const own = (path) => {
    if (!path.startsWith(resolve(root) + sep) || path.startsWith(src)) return null;
    if (path.endsWith('.json')) return [];
    if (!/\.(?:ts|mjs|js)$/.test(path)) return null;
    const text = readFileSync(path, 'utf8');
    if (PAGE_WORDS.test(text) || COMPUTED.test(text)) return null;
    const children = [];
    for (const m of text.matchAll(SPECIFIER)) {
      const spec = m[2] ?? m[4] ?? m[6];
      if (isPagelessPackage(spec)) continue;
      const child = spec.startsWith('.') ? locate(path, spec) : null;
      if (!child) return null;
      children.push(child);
    }
    return children;
  };
  const pageless = (entry) => {
    const reached = new Set([entry]);
    for (const path of reached) {
      if (!seen.has(path)) seen.set(path, own(path));
      const children = seen.get(path);
      if (!children) return false;
      for (const child of children) reached.add(child);
    }
    return true;
  };
  const files = [];
  const walk = (dir) => {
    for (const entry of readdirSync(resolve(root, dir), { withFileTypes: true })) {
      const path = `${dir}/${entry.name}`;
      if (entry.isDirectory()) {
        if (!['node_modules', 'dist', 'e2e', '_archive'].includes(entry.name)) walk(path);
      } else if (entry.name.endsWith('.test.ts') && pageless(resolve(root, path))) files.push(path);
    }
  };
  walk('tests');
  return files.sort();
}

/**
 * `--exclude` as the command line gave it. Vitest 4 hands it to the root config
 * only, never to projects; the focused client selection relies on it.
 */
export function commandLineExcludes(argv = process.argv) {
  return argv.flatMap((arg, i) =>
    arg === '--exclude'
      ? argv.slice(i + 1, i + 2)
      : arg.startsWith('--exclude=')
        ? [arg.slice(10)]
        : []
  );
}

/**
 * The part that cannot be fooled by how an import is written: in the no-page
 * project, a repository file may load no app source and no other package. The
 * refused module notes itself and then throws, so a caught import still fails
 * the file (tests/setupNoPage.ts).
 */
export function refuseAppSource(root) {
  const src = resolve(root, 'src') + sep;
  const PREFIX = '\0no-page-refuses:';
  const refused = (what) => {
    const message = JSON.stringify(
      `This test runs without a browser page and loaded ${what}. ` +
        'Put "// @vitest-environment happy-dom" at the top of the test file to give it one.'
    );
    return `globalThis[Symbol.for('club-arena.no-page-touched')].push(${message}); throw new Error(${message});`;
  };
  return {
    name: 'no-page-tests-load-no-app-source',
    enforce: 'pre',
    resolveId(id, importer) {
      const known =
        !importer ||
        importer.includes('/node_modules/') ||
        /^[./\0]|^file:|^virtual:|^vitest\//.test(id) ||
        isPagelessPackage(id);
      return known ? null : PREFIX + id;
    },
    load(id) {
      if (id.startsWith(PREFIX)) return refused(`the package ${id.slice(PREFIX.length)}`);
      return resolve(id.replace(/[?#].*$/, '')).startsWith(src) ? refused(id) : null;
    },
  };
}
