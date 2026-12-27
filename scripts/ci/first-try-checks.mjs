#!/usr/bin/env node
/**
 * WHAT CI WOULD REFUSE IS REFUSED BEFORE THE PUSH (2026-12-26).
 *
 * In two days 149 test machines failed first tries that needed no test machine:
 * a rule that reads a whole folder, one of CI's quick guards, or a missing
 * security note. The pre-push hook picks tests that NAME a changed file, and a
 * rule that lists a folder names no file. It kept three hand-written lists of
 * such rules, each written after somebody had lost twenty minutes to one.
 *
 * Nothing here is a list to remember:
 *   guards    the commands of ci.yml's own "Invariant guards" step, all of them;
 *   review    the required check's own function, on this branch's commits;
 *   --folder-rules  prints the client tests that list a folder holding a changed
 *             file, read from the tests themselves, those that refused somebody
 *             lately first, inside a time limit. The hook runs them with its other tests; what does not fit
 *             is counted aloud and left to the required hosted job.
 *
 * node scripts/ci/first-try-checks.mjs <changed path>...
 * exit 0 passed; 1 CI would refuse this; 3 could not tell (CLAUDE.md 10.86).
 */
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { evaluate } from './check-sensitive-paths-reviewed.mjs';
import { readRefusals, secondsOf } from './client-test-seconds.mjs';

/**
 * Worker-seconds of folder rules one push may run: about 15 seconds on six
 * workers. The rules that refused somebody lately go first. Learned from
 * December 25 and tried on December 26, 60 caught as many as 90.
 */
export const FOLDER_RULE_SECONDS = 60;

/** The commands of the "Invariant guards (parallel)" step, exactly as CI runs them. */
export function ciGuards(workflow) {
  const list = /<<'GUARDS'\n([\s\S]*?)\n\s*GUARDS\n/.exec(workflow);
  const commands = (list?.[1] ?? '')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
  if (
    !commands.length ||
    !commands.every((c) => /^node scripts\/ci\/[\w-]+\.mjs(?: --[\w-]+)*$/.test(c))
  )
    throw Error('the guard list of ci.yml could not be read');
  return commands;
}

const LISTS_A_FOLDER = /readdirSync\(|\breaddir\(|globSync\(|ls-files/;

/** The folders of this repository that a test names: 'a/b', or join(ROOT, 'a', 'b'). */
export function foldersNamed(root, source) {
  const folders = new Set();
  const strings = /(?:['"`][\w./@-]+['"`]\s*,?\s*)+/g;
  for (const [run] of source.replace(/^import .*$/gm, '').matchAll(strings)) {
    const parts = [...run.matchAll(/['"`]([\w./@-]+)['"`]/g)].map((m) => m[1]);
    for (let i = 0; i < parts.length; i++)
      for (let j = i + 1; j <= Math.min(parts.length, i + 4); j++) {
        const path = parts
          .slice(i, j)
          .join('/')
          .split('/')
          .filter((part) => part && part !== '.' && part !== '..')
          .join('/');
        if (!path || path.startsWith('node_modules')) continue;
        try {
          if (statSync(join(root, path)).isDirectory()) folders.add(path);
        } catch {
          // Not a folder of this repository.
        }
      }
  }
  return folders;
}

/** `{ run, left }`: client tests that list a folder holding a changed file. */
export function folderRules(
  root,
  changed,
  { limit = FOLDER_RULE_SECONDS, refusals = readRefusals() } = {}
) {
  const walk = (dir) =>
    readdirSync(join(root, dir), { withFileTypes: true }).flatMap((entry) =>
      entry.isDirectory()
        ? entry.name === '_archive' || entry.name === 'fixtures'
          ? []
          : walk(`${dir}/${entry.name}`)
        : [`${dir}/${entry.name}`]
    );
  const due = walk('tests')
    .filter((path) => /\.test\.tsx?$/.test(path) && !/\.pg\.test\./.test(path))
    .filter((path) => {
      const source = readFileSync(join(root, path), 'utf8');
      if (!LISTS_A_FOLDER.test(source)) return false;
      const folders = foldersNamed(root, source);
      // `git ls-files` with no folder named reads the whole repository.
      if (!folders.size) return source.includes('ls-files');
      return changed.some((file) => [...folders].some((dir) => file.startsWith(`${dir}/`)));
    })
    .sort(
      (a, b) =>
        (refusals[b] ?? 0) - (refusals[a] ?? 0) || secondsOf(a) - secondsOf(b) || (a < b ? -1 : 1)
    );
  const run = [];
  let spent = 0;
  for (const path of due) {
    if (spent + secondsOf(path) > limit) continue;
    spent += secondsOf(path);
    run.push(path);
  }
  return { run, left: due.length - run.length };
}

async function runGuards(root, env) {
  const queue = ciGuards(readFileSync(join(root, '.github/workflows/ci.yml'), 'utf8'));
  const failed = [];
  const worker = async () => {
    for (let command = queue.shift(); command; command = queue.shift()) {
      const [bin, ...args] = command.split(' ');
      const { code, output } = await new Promise((done) => {
        const child = spawn(bin, args, { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] });
        let output = '';
        for (const stream of [child.stdout, child.stderr])
          stream.on('data', (chunk) => (output += chunk));
        child.on('error', (error) => done({ code: 127, output: error.message }));
        child.on('close', (code) => done({ code, output }));
      });
      if (code !== 0) failed.push({ command, output });
    }
  };
  await Promise.all(Array.from({ length: Math.min(6, availableParallelism()) }, worker));
  return failed;
}

const git = (root, ...args) =>
  execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });

/** The body an open pull request of this branch already has, or null when there is none to read. */
function openPullRequestBody(root) {
  try {
    const env = { ...process.env };
    return JSON.parse(
      execFileSync('gh', ['pr', 'view', '--json', 'body'], {
        cwd: root,
        env,
        encoding: 'utf8',
        timeout: 15_000,
        stdio: ['ignore', 'pipe', 'ignore'],
      })
    ).body;
  } catch {
    return null;
  }
}

export async function main(root, argv, env = process.env) {
  const changed = argv.filter((arg) => !arg.startsWith('--'));
  if (argv.includes('--folder-rules')) {
    const { run, left } = folderRules(root, changed);
    for (const path of run) console.log(path);
    if (left)
      console.error(
        `[first try] ${left} more rules read a folder this push changes; they do not fit the time limit and are left to the required Client Unit Tests job.`
      );
    return 0;
  }
  let refused = false;
  const failed = await runGuards(root, env);
  for (const { command, output } of failed) {
    refused = true;
    console.error(`[first try] CI's guard refuses this: ${command}\n${output.trimEnd()}\n`);
  }
  const register = join(root, '.github/CODEOWNERS');
  if (!existsSync(register)) {
    console.error('[first try] COULD NOT TELL: .github/CODEOWNERS is missing.');
    return refused ? 1 : 3;
  }
  const codeowners = readFileSync(register, 'utf8');
  let review = evaluate({
    files: changed,
    body: '',
    commits: git(root, 'log', '--format=%B%x00', 'origin/main..HEAD').split('\0'),
    codeowners,
  });
  if (review.verdict === 'fail') {
    const body = openPullRequestBody(root);
    if (body !== null) review = evaluate({ files: changed, body, commits: [], codeowners });
  }
  if (review.verdict === 'fail') {
    refused = true;
    console.error(
      `[first try] This push touches ${review.hits
        .map((hit) => hit.file)
        .slice(0, 4)
        .join(', ')}, and no commit says what was checked.\n` +
        '  Add it to the commit message (git commit --amend), in one paragraph:\n' +
        '    Security review: who can call the changed code, what it can move or expose, and which test proves the refusal.'
    );
  }
  return refused ? 1 : 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  main(process.cwd(), process.argv.slice(2)).then(
    (code) => (process.exitCode = code),
    (error) => {
      console.error(`[first try] COULD NOT TELL: ${error.message}`);
      process.exitCode = 3;
    }
  );
