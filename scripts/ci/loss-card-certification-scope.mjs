#!/usr/bin/env node
/**
 * DOES THIS RELEASE NEED THE LOSS CARD CERTIFIED AGAIN? (2026-12-30)
 *
 * The live rematch certificate (certify-heads-up-rematch.mjs) proves that a
 * losing Sit & Go player sees the result card and can play again. It ran only
 * when somebody started it, which is how the card could stay broken until a
 * player reported it. Every client publish now asks this question once.
 *
 * THE PATH IS READ FROM THE SOURCE, NEVER LISTED. A typed list of files goes
 * stale the day somebody moves one. lossCardPath() follows the imports:
 *   - the result host, everything it imports, and everything those files
 *     import (the card, the pending result, the rematch and next-game code);
 *   - every file that hands a finished game to the card (the table exits);
 *   - every migration that names a database function the host calls.
 *
 * WHEN IT RUNS. When that path changed since the release last certified. After
 * a failure it also asks again on a later publish, at most once an hour, so a
 * standing defect reaches the operational inbox (two failures in a row) and a
 * repair in the engine or database is noticed. A run that could not test
 * leaves no verdict, so the next publish asks again.
 *
 *   node loss-card-certification-scope.mjs <release-sha>
 * Reads GH_TOKEN, GITHUB_REPOSITORY; writes run, sha and reason to GITHUB_OUTPUT.
 */
import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdtempSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, posix, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const HOST = 'src/components/tournament/TournamentRankingHost.tsx';
export const NEXT_GAME = 'src/lib/nextOpenGame.ts';
export const CERTIFIER = 'scripts/ci/certify-heads-up-rematch.mjs';
export const VERDICT_ARTIFACT = 'loss-card-verdict';
export const RETRY_FAILED_MS = 60 * 60_000;
const SHA = /^[0-9a-f]{40}$/;
const EXTENSIONS = ['', '.ts', '.tsx', '.mjs', '.js', '/index.ts', '/index.tsx'];
const uncommented = (text) => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
// A type is gone before the browser runs anything.
const runtimeOnly = (text) => uncommented(text).replace(/\b(?:import|export)\s+type\b[^;]*;/g, '');

/** Relative modules a file loads, statically or on demand. */
export function relativeImports(text) {
  const found = new Set();
  const pattern = /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)(['"])(\.{1,2}\/[^'"]+)\1/g;
  for (const match of runtimeOnly(text).matchAll(pattern)) found.add(match[2]);
  return [...found];
}

export function sourceTree(root) {
  const file = (path) => existsSync(join(root, path)) && statSync(join(root, path)).isFile();
  return {
    read: (path) => readFileSync(join(root, path), 'utf8'),
    resolve: (from, spec) => {
      const base = posix.normalize(posix.join(posix.dirname(from), spec.replace(/\?.*$/, '')));
      return EXTENSIONS.map((extension) => base + extension).find(file) ?? null;
    },
    list: (dir) => {
      const out = [];
      const walk = (at) => {
        for (const entry of readdirSync(join(root, at), { withFileTypes: true })) {
          const path = `${at}/${entry.name}`;
          if (entry.isDirectory()) walk(path);
          else out.push(path);
        }
      };
      walk(dir);
      return out;
    },
  };
}

export function lossCardPath(tree) {
  const files = new Set([CERTIFIER]);
  const load = (path) => {
    files.add(path);
    if (!/\.(?:tsx?|mjs|js)$/.test(path)) return [];
    return relativeImports(tree.read(path)).map((spec) => {
      const target = tree.resolve(path, spec);
      if (!target) throw new Error(`${path} imports ${spec}, which was not found.`);
      return target;
    });
  };
  for (const root of [HOST, NEXT_GAME])
    for (const direct of load(root)) for (const inner of load(direct)) files.add(inner);
  for (const path of tree.list('src')) {
    if (!/\.tsx?$/.test(path) || /\.(?:test|spec)\.tsx?$/.test(path)) continue;
    if (/\b(?:publishSessionSummary|settlePendingSummary)\s*\(/.test(uncommented(tree.read(path)))) files.add(path);
  }
  const functions = new Set();
  for (const match of uncommented(tree.read(HOST)).matchAll(/\.rpc\(\s*['"](\w+)['"]/g)) functions.add(match[1]);
  if (!functions.size) throw new Error('The result host names no database function.');
  return { files, functions };
}

/** The changed files that belong to the path. `readMigration` answers null for a deleted file. */
export function changesOnPath(changed, { files, functions }, readMigration) {
  return changed.filter((path) => {
    if (files.has(path)) return true;
    if (!/^supabase\/migrations\/[^/]+\.sql$/.test(path)) return false;
    const sql = readMigration(path);
    return sql !== null && [...functions].some((name) => sql.includes(name));
  });
}

/** Pure decision. last: the newest verdict { client_sha, result, at } or null. */
export function decide({ last, target, touched, now }) {
  if (!SHA.test(target ?? '')) throw new Error('A full release SHA is required.');
  if (!last) return { run: true, reason: 'no earlier verdict to build on' };
  if (last.client_sha === target && last.result === 'pass')
    return { run: false, reason: 'this release is already certified' };
  if (touched === null) return { run: true, reason: 'the change since the last verdict could not be read' };
  if (touched.length) return { run: true, reason: `changed: ${touched.slice(0, 5).join(', ')}` };
  if (last.result === 'pass') return { run: false, reason: 'the loss card path has not changed since it passed' };
  return now - Date.parse(last.at) >= RETRY_FAILED_MS
    ? { run: true, reason: 'the last run failed over an hour ago' }
    : { run: false, reason: 'the last run failed less than an hour ago on this same path' };
}

export function readVerdict(raw) {
  const value = JSON.parse(raw);
  if (!SHA.test(value?.client_sha ?? '') || !['pass', 'fail'].includes(value.result) || !Number.isFinite(Date.parse(value.at)))
    throw new Error('The last loss card verdict is malformed.');
  return value;
}

function newestVerdict(repo) {
  const gh = (...args) => execFileSync('gh', args, { timeout: 60_000, maxBuffer: 16 * 1024 * 1024 });
  const listed = JSON.parse(gh('api', `repos/${repo}/actions/artifacts?name=${VERDICT_ARTIFACT}&per_page=50`));
  const own = listed.artifacts
    .filter((a) => a.name === VERDICT_ARTIFACT && !a.expired && a.workflow_run?.head_branch === 'main')
    .sort((x, y) => Date.parse(y.created_at) - Date.parse(x.created_at));
  if (!own.length) return null;
  const zip = join(mkdtempSync(join(tmpdir(), 'loss-card-')), 'verdict.zip');
  writeFileSync(zip, gh('api', `repos/${repo}/actions/artifacts/${own[0].id}/zip`));
  return readVerdict(execFileSync('unzip', ['-p', zip, 'loss-card-verdict.json'], { encoding: 'utf8' }));
}

/** Files changed between two releases, or null when `from` is not an ancestor or cannot be read. */
function changedBetween(from, to, cwd) {
  const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  try {
    git('merge-base', '--is-ancestor', from, to);
    return git('diff', '--name-only', '--no-renames', from, to).split('\n').filter(Boolean);
  } catch {
    return null;
  }
}

/** A file as the release holds it; null when that release deleted it. */
function fileAt(sha, path, cwd) {
  const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  return git('ls-tree', '--name-only', sha, '--', path).trim() ? git('show', `${sha}:${path}`) : null;
}

function main([target]) {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
  const tree = sourceTree(root);
  const last = newestVerdict(process.env.GITHUB_REPOSITORY);
  const changed = last ? changedBetween(last.client_sha, target, root) : [];
  const touched =
    changed &&
    changesOnPath(changed, lossCardPath(tree), (path) => fileAt(target, path, root));
  const verdict = decide({ last, target, touched, now: Date.now() });
  console.log(JSON.stringify({ ...verdict, target, last }));
  if (process.env.GITHUB_OUTPUT)
    appendFileSync(process.env.GITHUB_OUTPUT, `run=${verdict.run}\nsha=${target}\n`);
  if (process.env.GITHUB_STEP_SUMMARY)
    appendFileSync(
      process.env.GITHUB_STEP_SUMMARY,
      `Loss card certificate for \`${target}\`: **${verdict.run ? 'runs' : 'not needed'}** (${verdict.reason}).\n`
    );
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main(process.argv.slice(2));
