#!/usr/bin/env node
/**
 * Who else is changing these files right now?
 *
 *   node scripts/agents/who-else.mjs                 the files this branch changes
 *   node scripts/agents/who-else.mjs <path> [...]    before you start: these files
 *        [--hours 24] [--branch <mine>] [--no-fetch]
 *
 * WHY (2026-12-26). Two chats built the same tournament fix on December 25. A
 * claim (docs/BRANCH-CLAIMS.md) catches that only when both type the same
 * feature name, and nobody has to claim. The files cannot be worded two ways.
 *
 * A branch is named when it was pushed in the last day and still differs from
 * main in one of the files. Work that has landed does not: main then holds the
 * same bytes, squashed or not. Your own lane (agent/<lane>/) is left out.
 * Exit 0 whatever it finds, 4 when the branches cannot be read.
 *
 * --first-push (2026-12-28, the hook passes it when a branch is new on origin):
 * exit 5 when another lane's branch changes THE SAME LINES. That morning two
 * chats built one jackpot fix; the advice above was printed and nobody read it.
 * The second one stops, reads the first one's pull request, and either drops
 * the work or says it is different with a commit line naming that branch:
 *   Coordinated-with: agent/<lane>/fix/<their branch>
 * Measured on 34 open pull requests: same-line overlap was three pairs.
 *
 * EVERY BRANCH IS READ (2026-12-31). Only agent/, claude/ and codex/ were fetched,
 * so perf/first-load-headroom-1230 (#15357) was invisible to the push of #15362 ten
 * minutes later, which rewrote the same function. A quarter of the last 300 pull
 * requests came from fix/, feat/, lane/ and the like. Now all are, but the ones that
 * only hold a copy (NOT_WORK in same-lines.mjs). The same edit made twice merges
 * without a conflict, so it is looked for as well (same-lines.mjs). A later push is
 * answered on the pull request, by scripts/ci/tell-same-lines.mjs.
 */
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { NOT_WORK, laneOf, overlap } from './same-lines.mjs';

export { laneOf };

/** Files everybody adds a line to. Meeting there says nothing about the work. */
export const SHARED_FILES = [
  /^docs\/(changelog|laws\.d|history)\//,
  /^(package(-lock)?\.json|server\/package(-lock)?\.json|CLAUDE\.md|\.github\/)/,
  /(^|\/)(manifest|registry|ownership|allowlist)[^/]*\.(json|md)$/,
];
export const isShared = (path) => SHARED_FILES.some((p) => p.test(path));

/** Where the other branches are kept: out of sight of every branch list, and only this script writes it. */
export const OTHERS = 'refs/who-else';
const FETCH = [
  'fetch',
  '-q',
  '--no-tags',
  '--prune',
  'origin',
  '+refs/heads/main:refs/remotes/origin/main',
  `+refs/heads/*:${OTHERS}/*`,
  // Copies of work. Never `main` here: a name left out is left out of the line above it
  // too, and --prune then deletes origin/main. NOT_WORK skips it after the fetch.
  ...['backup', 'rescue', 'horse-evidence', 'ci-marker', 'dependabot'].map(
    (p) => `^refs/heads/${p}/*`
  ),
];

const git = (cwd, args) =>
  execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'ignore'],
  }).trim();
const lines = (text) => (text ? text.split('\n') : []);

/** path -> blob for what `ref` holds at `paths`; a missing path is absent. */
function blobs(cwd, ref, paths) {
  const found = new Map();
  for (const row of lines(git(cwd, ['ls-tree', ref, '--', ...paths]))) {
    const [meta, path] = row.split('\t');
    found.set(path, meta.split(' ')[2]);
  }
  return found;
}

export function changedFiles(cwd, ref, main = 'origin/main') {
  const base = git(cwd, ['merge-base', main, ref]);
  return lines(git(cwd, ['diff', '--name-only', '--no-renames', base, ref])).filter(
    (f) => !isShared(f)
  );
}

/** Branches of other lanes that hold unlanded changes to `files`. */
export function whoElse({
  cwd,
  files,
  branch,
  hours = 24,
  now = Date.now(),
  main = 'origin/main',
}) {
  const wanted = files.filter((f) => !isShared(f));
  if (wanted.length === 0) return [];
  const onMain = blobs(cwd, main, wanted);
  const found = [];
  const refs = lines(
    git(cwd, ['for-each-ref', '--format=%(committerdate:unix) %(refname)', OTHERS])
  );
  for (const row of refs) {
    const [at, ref] = row.split(' ');
    const name = ref.replace(`${OTHERS}/`, '');
    if (Number(at) * 1000 < now - hours * 3_600_000) continue;
    if (NOT_WORK.test(name) || laneOf(name) === laneOf(branch)) continue;
    try {
      const theirs = blobs(cwd, ref, wanted);
      const differs = wanted.filter((f) => theirs.get(f) !== onMain.get(f));
      if (differs.length === 0) continue;
      const base = blobs(cwd, git(cwd, ['merge-base', main, ref]), differs);
      // Behind main is not a change: the branch must have moved the file itself.
      const own = differs.filter((f) => theirs.get(f) !== base.get(f));
      if (own.length > 0) found.push({ branch: name, at: Number(at) * 1000, files: own });
    } catch {
      /* a branch that cannot be read is not evidence of anything */
    }
  }
  return found.sort((a, b) => b.files.length - a.files.length || b.at - a.at);
}

/** Files a merge of `a` and `b` cannot settle: both changed the same lines. */
function clashes(cwd, a, b) {
  try {
    git(cwd, ['merge-tree', '--write-tree', '--name-only', a, b]);
    return [];
  } catch (error) {
    if (error.status !== 1) throw error;
    const out = String(error.stdout).split('\n').slice(1);
    return out.slice(0, out.indexOf(''));
  }
}

/** What `ref` changes in these files since it left main, as patches. */
function patches(cwd, ref, files, main) {
  const base = git(cwd, ['merge-base', main, ref]);
  return files.map((path) => {
    const patch = git(cwd, ['diff', '--no-color', '--no-renames', base, ref, '--', path]);
    return { path, patch, isNew: /^new file mode/m.test(patch) };
  });
}
const heldBy = (cwd, main) => (path) => {
  try {
    return git(cwd, ['show', `${main}:${path}`]);
  } catch {
    return null;
  }
};

/** The first branch that changes the same lines as HEAD and is not named in its commits. */
export async function sameLines(cwd, others, main = 'origin/main') {
  const said = git(cwd, ['log', '--format=%B', `${main}..HEAD`]);
  const named = new Set([...said.matchAll(/^Coordinated-with:\s*(\S+)\s*$/gim)].map((m) => m[1]));
  for (const o of others) {
    if (named.has(o.branch)) continue;
    const ref = `${OTHERS}/${o.branch}`;
    const files = clashes(cwd, 'HEAD', ref).filter((f) => o.files.includes(f));
    // A branch main has already moved past clashes with everybody; that is its own rebase.
    const stale = new Set(files.length > 0 ? clashes(cwd, main, ref) : []);
    const real = files.filter((f) => !stale.has(f));
    // The same edit made twice merges without a word.
    const twice = await overlap(
      patches(cwd, 'HEAD', o.files, main),
      patches(cwd, ref, o.files, main),
      heldBy(cwd, main)
    );
    const all = [...new Set([...real, ...twice.map(({ path }) => path)])];
    if (all.length > 0) return { branch: o.branch, files: all };
  }
  return null;
}

async function main(argv) {
  const cwd = process.cwd();
  const say = (s) => console.log(`[who-else] ${s}`);
  const paths = [];
  const opts = { hours: 24, fetch: true };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--no-fetch') opts.fetch = false;
    else if (argv[i] === '--first-push') opts.firstPush = true;
    else if (argv[i] === '--hours') opts.hours = Number(argv[++i]);
    else if (argv[i] === '--branch') opts.branch = argv[++i];
    else paths.push(argv[i]);
  }
  try {
    if (opts.fetch) {
      try {
        execFileSync('git', FETCH, { cwd, stdio: 'ignore', timeout: 60_000 });
      } catch {
        say('could not fetch; answering from the branches this clone already knows.');
      }
    }
    const branch = opts.branch ?? git(cwd, ['rev-parse', '--abbrev-ref', 'HEAD']);
    const files = paths.length > 0 ? paths : changedFiles(cwd, 'HEAD');
    const others = whoElse({ cwd, files, branch, hours: opts.hours });
    if (others.length === 0) {
      say(
        `nobody else has unlanded changes to ${files.length === 1 ? files[0] : `these ${files.length} files`}.`
      );
      return 0;
    }
    for (const o of others.slice(0, 5)) {
      const ago = Math.max(1, Math.round((Date.now() - o.at) / 60_000));
      say(
        `${o.branch} (pushed ${ago < 120 ? `${ago} min` : `${Math.round(ago / 60)} h`} ago) is changing:`
      );
      for (const f of o.files.slice(0, 6)) say(`    ${f}`);
      if (o.files.length > 6) say(`    and ${o.files.length - 6} more`);
    }
    if (others.length > 5) say(`and ${others.length - 5} more branches.`);
    say(
      'Read its pull request before you go on. If it is the same work, stop and coordinate there.'
    );
    const same = opts.firstPush ? await sameLines(cwd, others) : null;
    if (same) {
      say(`BLOCKED: ${same.branch} was pushed first and changes the same lines as you in:`);
      for (const f of same.files.slice(0, 6)) say(`    ${f}`);
      say('Same work: drop yours and help there. Different work: say so in a commit message line,');
      say(`    Coordinated-with: ${same.branch}`);
      return 5;
    }
    return 0;
  } catch (error) {
    say(`could not tell: ${error.message.split('\n')[0]}`);
    return 4;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await main(process.argv.slice(2));
}
