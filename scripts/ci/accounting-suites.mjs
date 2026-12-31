#!/usr/bin/env node
/**
 * AN ACCOUNTING PROOF RUNS WHEN THE CHANGE CAN BREAK IT (2026-12-30).
 *
 * WHY. At 6:05 PM Chicago all 178 machines were busy and 591 jobs waited. The PostgreSQL proofs of
 * accounting_postgres held 48 machines and 76 more were queued. One pull request's ten shards took 136
 * machine minutes, and one touched input ran all 266 proofs.
 *
 * WHAT. This finds the proofs that can notice a change, by reading the proofs. A proof reads what its step
 * starts, what those scripts import, start or open, the folders of fixtures they name, the migrations they ask
 * for by name, version or search, and what a binding or manifest they open lists. Nothing here is a list of
 * proofs. A migration also starts every proof whose scripts, fixtures or SQL say a function, table, view, type
 * or trigger it defines; a proof that looks through all migrations runs for every one.
 *
 * WHEN IT CANNOT TELL, EVERYTHING RUNS: a change that cannot be read, ci.yml, an action, a package or tsconfig,
 * this file, a deleted input, a file the older rule calls an input that no proof here owns, a migration that
 * names nothing, and any error. A proof whose own files are not found always runs.
 *
 * NOTHING IS LEFT UNRUN. Every scheduled run of ci.yml runs all of them on main, and MainIsRed is raised when
 * one fails (red-main-is-paged.mjs).
 *
 * The step decides again on its own machine: accounting-step.sh asks `step` with the script GitHub is about to
 * run. It is left out only when the plan named exactly this step, word for word. A step the plan never saw runs.
 *
 *   node scripts/ci/accounting-suites.mjs step <file>    exit 0 and one line: leave it out; exit 1: run it
 *
 * Law: tests/an-accounting-proof-runs-when-the-change-can-break-it.law.test.ts
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, posix, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

/** The steps of accounting_postgres, read from the text: "What changed" installs no YAML reader. */
export function accountingSteps(workflow) {
  const from = workflow.search(/^ {2}accounting_postgres:\s*$/m);
  if (from < 0) return null;
  const rest = workflow.slice(from + 3);
  const end = rest.search(/^ {2}[\w-]+:\s*$/m);
  const block = end < 0 ? rest : rest.slice(0, end);
  const at = block.search(/^ {4}steps:\s*$/m);
  if (at < 0) return null;
  return block
    .slice(at)
    .split(/^ {6}- (?=\S)/m)
    .slice(1)
    .map((text) => {
      const lines = `        ${text}`.split('\n');
      const step = {};
      for (let i = 0; i < lines.length; i += 1) {
        const key = /^ {8}([\w-]+):(?: (.*))?$/.exec(lines[i]);
        if (!key) continue;
        const body = [];
        while (i + 1 < lines.length && (/^ {9,}/.test(lines[i + 1]) || !lines[i + 1].trim()))
          body.push(lines[(i += 1)]);
        const value = (key[2] ?? '').trim();
        if (/^[|>]-?$/.test(value)) {
          const deep = Math.min(
            ...body.filter((l) => l.trim()).map((l) => /^ */.exec(l)[0].length)
          );
          const kept = body.map((l) => l.slice(deep));
          while (kept.length && !kept.at(-1).trim()) kept.pop();
          step[key[1]] = value[0] === '|' ? kept.join('\n') : kept.join(' ');
        } else if (value) step[key[1]] = value.replace(/^(['"])([\s\S]*)\1$/, '$2');
        else step[key[1]] = body.join('\n');
      }
      const shards = [...(step.if ?? '').matchAll(/matrix\.shard == (\d+)/g)].map((m) => +m[1]);
      return { ...step, shards };
    });
}
const suitesOf = (steps) => steps.filter((step) => step.run && step.shards.length);
export { suitesOf };

const TEXT =
  /\.(?:py|sh|mjs|cjs|js|ts|mts|tsx|sql|json|ya?ml|toml|conf|spec|txt|patch|env|c|control|in)$/;
/** Code that runs. Everything else is read: it is an input, and what it names is one, but it starts nothing. */
const CODE = /\.(?:py|sh|mjs|cjs|js|ts|mts|tsx)$/;
/** The client and the engine reach a file by importing it. */
const SHIPPED = /^(?:server\/)?src\//;
/** Names files as data: what a check covers, what was measured, what is grandfathered. */
const REGISTER =
  /^\.github\/workflows\/|\.md$|\.law\.test\.[cm]?[jt]s$|(?:^|\/)package(?:-lock)?\.json$|^scripts\/ci\/[^/]+\.(?:json|txt)$|^server\/src\/testing\/|^supabase\/bootstrap\//;
const RECORDING = /^(?:docs\/evidence|server\/release-evidence|artifacts|public)\//;
const comments = (path, body) =>
  /\.(?:py|sh)$/.test(path)
    ? body.replace(/(^|\s)#(?!!)[^\n]*/g, '$1')
    : /\.sql$/.test(path)
      ? (body.match(/^\s*\\i(?:r|nclude|nclude_relative)?\s+.*$/gm) ?? []).join('\n')
      : CODE.test(path)
        ? body.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/(^|[^:'"`\\])\/\/[^\n]*/g, '$1')
        : body;
const LISTS =
  /\.(?:r?glob|iterdir|walk)\(|\bglob\(|listdir\(|scandir\(|readdir(?:Sync)?\(|opendir|\bfind\s+["$\w./]|\*\.(?:sql|py|json|sh|mjs|spec)\b|ls-files|ls-tree|unittest discover/;

const MIGRATIONS = 'supabase/migrations';
const WIDE =
  /^(?:\.[\w./-]+|docs[\w./-]*|src[\w./-]*|server(?:\/(?:src|scripts|tests)[\w./-]*)?|supabase|tests(?:\/(?:fixtures|unit|operations|e2e|helpers))?|scripts(?:\/(?:ci|dev|ops|dr|qualification|verification-harness)(?:\/(?:fixtures|probes))?)?|operations|infra|monitoring|ops)$/;
const wild = (glob) =>
  new RegExp(
    `^${glob
      .replace(/[.+^${}()|[\]\\]/g, '\\$&')
      .replace(/\*+/g, '.*')
      .replace(/\?/g, '.')}$`
  );
/** A search that says which file it wants: at least six characters of its name, or a version. */
const says = (glob) => glob.replace(/\.sql$|[*?_.]/g, '').length >= 6;
const LISTING =
  /([\w$.\])}'"/ ()-]*?)\.(?:r?glob|iterdir)\(\s*([^)\n]*)|\b(?:readdir(?:Sync)?|listdir|scandir|walk|opendir\w*)\(\s*([^)\n]*)|\b(?:ls|find|grep|ls-files|ls-tree)\b[^\n]*migrations[^\n]*/g;
/**
 * Does this code look through all migrations? `glob('*_one_name.sql')` and `glob(version + '_*')` ask for a file the
 * code names, and a new migration is not that file. A listing of a folder that is clearly another one does not count.
 */
export function readsEveryMigration(body) {
  const about = (expression) => {
    if (/migrations/i.test(expression)) return true;
    const name = /([A-Za-z_$][\w$]*)[^\w$]*$/.exec(expression)?.[1];
    if (!name) return true;
    // Where a proof writes, whatever chose the place.
    if (/^(?:output|out|evidence|scratch|work|tmp|temp|artifacts)/i.test(name)) return false;
    const set = [
      ...body.matchAll(
        new RegExp(`(?:^|[^\\w$.])${name.replace(/\$/g, '\\$')}\\s*=(?!=)\\s*([^\\n]*)`, 'g')
      ),
    ];
    if (!set.length) return true;
    return set.some(([, value]) => /migrations|argv|args\./i.test(value));
  };
  for (const [all, receiver, asked, folder] of body.matchAll(LISTING)) {
    if (receiver !== undefined) {
      const literal = /['"]([^'"]*)['"]/.exec(asked)?.[1];
      if (
        literal !== undefined &&
        (says(literal) || (/^\s*\w/.test(asked) && !/^\s*[rfb]?['"]/.test(asked)))
      )
        continue;
      if (literal === undefined && /^\s*(?:glob|pattern|name|version)\b/.test(asked)) continue;
      if (literal !== undefined && !/\*(?:\.sql)?$/.test(literal)) continue;
      if (about(receiver)) return true;
    } else if (folder !== undefined ? about(folder) : /migrations/.test(all)) return true;
  }
  return false;
}

export function sources(root, tracked, read = (path) => readFileSync(join(root, path), 'utf8')) {
  const known = new Set(tracked);
  const folders = new Set();
  const named = new Map();
  for (const path of tracked) {
    for (let dir = dirname(path); dir !== '.' && !folders.has(dir); dir = dirname(dir))
      folders.add(dir);
    const name = basename(path);
    // A recording is an input when its path is said, never because it shares a name like manifest.json.
    if (!RECORDING.test(path)) (named.get(name) ?? named.set(name, []).get(name)).push(path);
  }
  const versions = new Map();
  for (const path of tracked)
    if (path.startsWith(`${MIGRATIONS}/`)) {
      const version = basename(path).slice(0, 14);
      versions.set(version, [...(versions.get(version) ?? []), path]);
    }
  const matched = new Map();
  const matching = (glob) => {
    if (!matched.has(glob)) {
      const pattern = wild(glob);
      matched.set(
        glob,
        [...named.keys()].filter((name) => pattern.test(name))
      );
    }
    return matched.get(glob);
  };
  const cache = new Map();
  const text = (path) => {
    if (!cache.has(path)) {
      // Not to be read is not to be known: this throws, and every suite runs.
      const body = TEXT.test(path) && !RECORDING.test(path) ? read(path) : '';
      cache.set(path, body);
    }
    return cache.get(path);
  };
  const ENDS = [
    '',
    '.ts',
    '.mts',
    '.tsx',
    '.mjs',
    '.js',
    '.py',
    '.json',
    '/index.ts',
    '/__init__.py',
  ];
  const file = (path) => {
    for (const end of ENDS) if (known.has(path + end)) return path + end;
    const typed = path.replace(/\.[cm]?js$/, '.ts');
    return typed !== path && known.has(typed) ? typed : null;
  };
  const linkCache = new Map();
  const links = (from) => {
    if (linkCache.has(from.path)) return linkCache.get(from.path);
    const files = new Set(),
      dirs = new Set(),
      loose = new Set();
    const raw = from.text ?? comments(from.path, text(from.path));
    const body = SHIPPED.test(from.path)
      ? (
          raw.match(
            /(?:from|import|require\(|URL\(|Worker\()\s*\(?\s*['"][^'"\n]+['"]|['"][^'"\n]+\.json['"]/g
          ) ?? []
        ).join('\n')
      : raw;
    const here = from.path ? dirname(from.path) : '.';
    const tokens = new Set(
      body.match(/[\w@+.-]*(?:\/[\w@+.-]+)+|[\w@+-][\w@+.-]*\.[A-Za-z][\w]{0,7}\b/g) ?? []
    );
    const bare = [];
    for (const said of tokens) {
      const token = said.replace(/[.]+$/, '').replace(/^\/+/, '');
      if (!token.includes('/')) {
        bare.push(token);
        continue;
      }
      const down = token.replace(/^(?:\.\.?\/)+/, '');
      let hit = false;
      for (const place of new Set([
        posix.normalize(`${here}/${token}`),
        posix.normalize(down),
        `server/${down}`,
      ])) {
        const found = file(place);
        if (found) {
          files.add(found);
          hit = true;
        } else if (folders.has(place)) {
          dirs.add(place);
          hit = true;
        }
      }
      if (!hit) bare.push(basename(token));
    }
    for (const name of bare) {
      const all = named.get(name) ?? [];
      const near = all.filter(
        (p) => dirname(p) === here || [...dirs].some((d) => p.startsWith(`${d}/`))
      );
      if (near.length) for (const p of near) files.add(p);
      else for (const p of all) loose.add(p);
    }
    if (/\.py$/.test(from.path ?? ''))
      for (const [, a, b] of body.matchAll(
        /^\s*(?:from\s+([\w.]+)\s+import|import\s+([\w., ]+))/gm
      ))
        for (const name of (a ?? b).split(',')) {
          const mod = name.trim().split(/\s/)[0].split('.').pop();
          const near = file(`${here}/${mod}.py`);
          for (const p of near ? [near] : (named.get(`${mod}.py`) ?? [])) files.add(p);
        }
    // A search inside a folder this code names, by part of a file's name.
    for (const [, glob] of body.matchAll(/['"]([\w.-]*\*[\w.*?-]*)['"]/g))
      if (says(glob))
        for (const name of matching(glob)) for (const p of named.get(name)) loose.add(p);
    if (dirs.has(MIGRATIONS))
      for (const [version] of body.matchAll(/\b20\d{12}(?!\d)/g))
        for (const p of versions.get(version) ?? []) loose.add(p);
    files.delete(from.path);
    const value = {
      files,
      dirs,
      loose,
      lists: LISTS.test(body),
      every:
        dirs.has(MIGRATIONS) &&
        ((LISTS.test(body) && readsEveryMigration(body)) ||
          // It names the folder and no file in it: which one it opens is worked out as it runs.
          ![...files, ...loose].some((p) => p.startsWith(`${MIGRATIONS}/`))),
    };
    linkCache.set(from.path, value);
    return value;
  };
  return { text, links, known, file, named };
}

export function closure(src, step, npm = {}) {
  let start = `${step.run}\n${step.env ?? ''}`;
  for (const [, name] of step.run.matchAll(/\bnpm\s+(?:run\s+)?([\w:-]+)/g))
    start += `\n${npm[name] ?? ''}`;
  const files = new Set(),
    dirs = new Set(),
    why = new Map();
  const take = (from) => {
    const l = src.links(from);
    for (const d of l.dirs) {
      // A folder of fixtures is an input whole. A shared folder is one only for code that lists it.
      if (MIGRATIONS.startsWith(d) ? !l.every : !l.lists && WIDE.test(d)) continue;
      if (!dirs.has(d)) why.set(d + '/', from.path);
      dirs.add(d);
    }
    const add = (p, follow) => {
      if (!files.has(p)) {
        files.add(p);
        why.set(p, from.path);
      }
      if (follow && !followed.has(p)) {
        followed.add(p);
        queue.push(p);
      }
    };
    // What a data file names is an input; only code, and the data code reads, is read further.
    const code = from.text !== undefined || CODE.test(from.path);
    for (const p of l.files) add(p, code && !REGISTER.test(p));
    for (const p of l.loose) add(p, code && CODE.test(p) && !REGISTER.test(p) && l.loose.size < 40);
  };
  const followed = new Set();
  const queue = [];
  take({ path: `:${step.name}`, text: start });
  while (queue.length) take({ path: queue.pop() });
  return { files, dirs, why };
}

const NAME = String.raw`(?:"?[\w$]+"?\.)?"?([\w$]+)"?`;
const OBJECT = new RegExp(
  String.raw`\b(?:CREATE(?:\s+OR\s+REPLACE)?|ALTER|DROP)\s+(?:(?:CONSTRAINT|UNLOGGED|TEMP(?:ORARY)?|MATERIALIZED|FOREIGN|EVENT)\s+)*(?:FUNCTION|PROCEDURE|TABLE|VIEW|TRIGGER|TYPE|SEQUENCE|DOMAIN)\s+(?:IF\s+(?:NOT\s+)?EXISTS\s+)?(?:ONLY\s+)?${NAME}`,
  'gi'
);
/** What a migration defines or changes. One that builds its SQL as it runs, or defines nothing, names what it calls. */
export function changedObjects(sql) {
  const plain = sql.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/--[^\n]*/g, ' ');
  const names = new Set([...plain.matchAll(OBJECT)].map((found) => found[1].toLowerCase()));
  const dynamic = /\bEXECUTE\b(?!\s+(?:FUNCTION|PROCEDURE)|\s+ON\b)|pg_get_functiondef/i.test(
    plain
  );
  if (dynamic || !names.size)
    for (const [, name] of plain.matchAll(/\b((?:fn|trg|v|sp|f06)_\w+)\b/gi))
      names.add(name.toLowerCase());
  return names;
}

/** What every suite stands on, or what decides which of them run. */
const EVERY_SUITE =
  /^\.github\/(?:workflows\/ci\.yml$|actions\/)|^(?:server\/)?(?:package(?:-lock)?|tsconfig[^/]*)\.json$|^\.npmrc$|^scripts\/ci\/(?:accounting-(?:suites|step)|affected-tests|classify-ci-changes|build_pg17_isolationtester)/;

/** Suites that hand each other a file, or read each other's outcome, run together or not at all. */
export function together(steps, src, npm = {}) {
  const suites = suitesOf(steps);
  const ids = new Map(suites.map((step, i) => [step.id, i]).filter(([id]) => id));
  const group = suites.map((_, i) => i);
  const top = (i) => (group[i] === i ? i : (group[i] = top(group[i])));
  const join2 = (a, b) => (group[top(a)] = top(b));
  const places = (text) =>
    new Set(
      [
        ...text.matchAll(
          /(?:\bartifacts|\$\{?RUNNER_TEMP\}?|\$\{\{ runner\.temp \}\})['"]?\s*\/\s*['"]?([\w-]{4,})/g
        ),
      ].map((m) => m[1])
    );
  const said = suites.map((step) => {
    const own = `${step.run}\n${step.env ?? ''}`;
    const starts = [
      ...src.links({
        path: `:${step.name}`,
        text: own + (npm[/npm (?:run )?([\w:-]+)/.exec(own)?.[1]] ?? ''),
      }).files,
    ];
    const text = starts.map(src.text).join('\n');
    const tools = starts
      .filter((path) => /^build.*\.(?:py|sh|mjs)$/.test(basename(path)))
      .map((path) => basename(path).replace(/\.\w+$/, ''));
    return { own: new Set([...places(own), ...places(text)]), tools, text };
  });
  // The tool that two shards build is known to all of them, and follows its machine instead.
  const shared = new Set(
    suites.flatMap((step, i) => (step.shards.length > 1 ? [...said[i].own] : []))
  );
  suites.forEach((step, i) => {
    for (const [, id] of (step.if ?? '').matchAll(/steps\.([\w-]+)\./g))
      if (ids.has(id)) join2(i, ids.get(id));
    suites.forEach((other, j) => {
      if (i === j || step.shards.length > 1 || other.shards.length > 1) return;
      if (!step.shards.some((n) => other.shards.includes(n))) return;
      // It loads or names the very script the other step starts: it uses what that one built.
      if (said[i].tools.some((tool) => said[j].text.includes(tool))) join2(i, j);
      for (const place of said[i].own)
        if (!shared.has(place) && (said[j].own.has(place) || said[j].text.includes(place)))
          join2(i, j);
    });
  });
  return suites.map((_, i) => top(i));
}

/**
 * The suites a change can break. `files`: { path, status, sql } or null when the change could not be read.
 * `known(path)` is the older yes or no: a file it calls an input that no suite here owns runs everything.
 */
export function dueSuites(files, { steps, src, npm = {}, known = () => true }) {
  const suites = suitesOf(steps);
  const all = (why) => ({ all: why, due: new Map(suites.map((_, i) => [i, why])) });
  if (!files?.length) return all('the change could not be read');
  const reads = suites.map((step) => closure(src, step, npm));
  const readers = new Map();
  reads.forEach(({ files: owned }, i) => {
    for (const path of owned) (readers.get(path) ?? readers.set(path, new Set()).get(path)).add(i);
  });
  const due = new Map();
  for (const { path, status, sql } of files) {
    if (EVERY_SUITE.test(path)) return all(`${path} is under every suite`);
    const hit = new Set(readers.get(path) ?? []);
    reads.forEach(({ dirs }, i) => {
      for (const dir of dirs) if (path.startsWith(`${dir}/`)) hit.add(i);
    });
    if (path.startsWith('supabase/') && path.endsWith('.sql') && status !== 'D') {
      const objects = changedObjects(sql ?? '');
      if (!objects.size) return all(`${path} names nothing it changes`);
      const names = [...objects].map((name) => name.replace(/\$/g, '\\$')).join('|');
      const said = new RegExp(`(?<![\\w$])(?:${names})(?![\\w$])`, 'i');
      for (const [read, owners] of readers)
        if (
          !SHIPPED.test(read) &&
          [...owners].some((i) => !hit.has(i)) &&
          said.test(src.text(read))
        )
          for (const i of owners) hit.add(i);
    } else if (!hit.size && known(path)) return all(`${path} belongs to no suite`);
    else if (status === 'D' && known(path)) return all(`${path} is gone`);
    for (const i of hit) if (!due.has(i)) due.set(i, path);
  }
  // A suite whose own files were not found cannot say what it reads.
  reads.forEach(({ files: owned }, i) => {
    if (!owned.size) due.set(i, 'what it reads could not be found');
  });
  // The tool two shards build is for whoever runs there.
  suites.forEach((step, i) => {
    if (
      step.shards.length > 1 &&
      [...due.keys()].some((j) => suites[j].shards.some((n) => step.shards.includes(n)))
    )
      due.set(i, 'the suites of its machine use it');
  });
  const groups = together(steps, src, npm);
  const started = new Map([...due].map(([i, why]) => [groups[i], why]));
  groups.forEach((group, i) => {
    if (started.has(group) && !due.has(i))
      due.set(i, `runs with another suite: ${started.get(group)}`);
  });
  return { due };
}

/** One step, word for word: a step that differs from the one the plan judged is a step nobody judged. */
export const keyOf = (step) =>
  createHash('sha256')
    .update([step.name, step.if, step.env, step.run].join('\0'))
    .digest('hex')
    .slice(0, 8);

/** What the job "What changed" gives ci.yml: the shards to start, and the steps they leave out. */
export function accountingPlan(files, context) {
  const suites = suitesOf(context.steps);
  const { all, due } = dueSuites(files, context);
  if (all) return { why: `all ${suites.length} accounting proofs: ${all}` };
  const shards = [...new Set([...due.keys()].flatMap((i) => suites[i].shards))].sort(
    (a, b) => a - b
  );
  const reasons = [...due].map(([i, why]) => `${suites[i].name}: ${why}`);
  if (!shards.length) return { why: 'no accounting proof reads this change', accounting: false };
  return {
    why: `${due.size} of ${suites.length} accounting proofs can notice this change`,
    reasons,
    accounting_shards: shards,
    accounting_not_due: suites
      .filter((_, i) => !due.has(i))
      .map(keyOf)
      .join(' '),
  };
}

/** The evidence uploads that belong to a step: they refuse to find nothing. */
export function uploadsOf(steps, step) {
  const at = steps.indexOf(step);
  const own = `${step.run}\n${step.env ?? ''}`;
  return steps.filter((upload, i) => {
    if (!upload.uses?.startsWith('actions/upload-artifact')) return false;
    if (!upload.shards.some((n) => step.shards.includes(n))) return false;
    const ids = [...(upload.if ?? '').matchAll(/steps\.([\w-]+)\./g)].map((m) => m[1]);
    if (ids.length) return ids.includes(step.id);
    const names = pathsOf(upload).map((path) => path.split('/').filter(Boolean)[1]);
    if (names.some((name) => name && own.includes(name.replace(/\$\{\{.*/, '')))) return true;
    const before = steps
      .slice(0, i)
      .filter((s) => s.run && s.shards.some((n) => upload.shards.includes(n)));
    const named = before.some((s) =>
      names.some((name) => name && s.run.includes(name.replace(/\$\{\{.*/, '')))
    );
    return !named && before.at(-1) === steps[at];
  });
}
/** Paths as repository or temp paths: `${{ runner.temp }}/x` is `<temp>/x`. */
export const pathsOf = (upload) =>
  (/^ {10}path:(?: *[|>]-?)?((?:.*\n?)(?: {12}.*\n?)*)/m.exec(`${upload.with}\n`)?.[1] ?? '')
    .split('\n')
    .map((line) => line.trim().replace('${{ runner.temp }}', '<temp>'))
    .filter(Boolean);

/** Whether the script GitHub is about to run is one the plan left out. Its text has the ${{ }} filled in. */
export function leftOut(steps, script, notDue) {
  const plain = script.trimEnd();
  const same = suitesOf(steps).filter((step) => {
    const parts = step.run.trimEnd().split(/\$\{\{[^}]*\}\}/);
    return new RegExp(
      `^${parts.map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('[^\\n]*')}$`
    ).test(plain);
  });
  return same.length && same.every((step) => notDue.has(keyOf(step))) ? same : null;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const root = process.env.GITHUB_WORKSPACE ?? process.cwd();
  const steps = accountingSteps(readFileSync(join(root, '.github/workflows/ci.yml'), 'utf8'));
  const notDue = new Set((process.env.ACCOUNTING_NOT_DUE ?? '').split(' ').filter(Boolean));
  const same =
    process.argv[2] === 'step'
      ? leftOut(steps, readFileSync(process.argv[3], 'utf8'), notDue)
      : null;
  if (!same) process.exit(1);
  for (const step of same)
    for (const path of uploadsOf(steps, step).flatMap(pathsOf)) {
      const place = path
        .replace('<temp>', process.env.RUNNER_TEMP ?? '/tmp')
        .replace('${{ github.run_id }}', process.env.GITHUB_RUN_ID ?? '')
        .replace('${{ github.run_attempt }}', process.env.GITHUB_RUN_ATTEMPT ?? '')
        .replace(/\*/g, 'not-due');
      const full = resolve(root, place);
      const file = !place.endsWith('/') && /\.\w+$/.test(place) ? full : join(full, 'NOT-DUE.txt');
      if (existsSync(file)) continue;
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, `NOT RUN. This change cannot reach: ${step.name}\n`);
    }
  console.log(
    `NOT DUE: this change cannot reach "${same[0].name}". The scheduled run on main runs it.`
  );
}
