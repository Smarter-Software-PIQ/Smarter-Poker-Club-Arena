// THE LAWS PASS ON THE MERGE WITH CURRENT MAIN (2026-12-22).
//
// WHY. On 2026-12-21 #13899 put a law on main at noon (every priced measured
// table has a repository fit). #13875's required checks had all run before
// that, on a tree without the law; it merged green at 1:13 PM with a table the
// law refuses, and main went red for every pull request (fixed by #13917). The
// ruleset does not require a branch to be up to date
// (strict_required_status_checks_policy: false) and the merge queue ci.yml was
// prepared for on 2026-11-11 was never switched on, so no required check is
// evaluated against the main a pull request actually merges into.
//
// WHAT. One commit status, CONTEXT below, on each open pull request's head:
//   verify      (pull_request / workflow_dispatch) merges the head into the
//               CURRENT main tip, runs every law file either side changed
//               since their merge base (a law that landed on main after the
//               pull request's checks, and the pull request's own laws), and
//               posts success naming the main it verified. Before posting
//               success it reads main again: if main gained or changed a law
//               meanwhile, it posts pending instead.
//   invalidate  (push to main) when the push adds or changes a law file,
//               every open, ready pull request into main gets the status back
//               to pending: its verdict no longer covers the main it would
//               merge into. Re-run with
//               `gh workflow run laws-on-current-main.yml -f pr=<n>` or push.
// A push that changes no law leaves every verdict standing.
//
// The status only blocks a merge once the ruleset requires it (see
// docs/changelog/2026-12-22-a-gateway-release-names-its-blocker.md). It never
// merges, retries or edits a pull request.
//
// Exit: 0 pass / nothing to do, 1 a law fails or the merge conflicts,
// 3 COULD NOT TELL (git, the API or the runner could not be read).
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export const CONTEXT = 'Laws pass on the merge with current main';
export const OUTCOME = Object.freeze({ PASS: 0, FAIL: 1, UNKNOWN: 3 });

/** A law test either vitest runs: tests/** (root) or server/src/** (server). */
export function isLawTest(path) {
  return (
    /\.law\.test\.tsx?$/.test(path) &&
    (path.startsWith('tests/') || path.startsWith('server/src/')) &&
    !path.includes('/node_modules/') &&
    !path.startsWith('tests/_archive/')
  );
}

/** Paths an `--name-status` diff adds, modifies, renames to or copies to (deletions run nothing). */
export function changedPaths(nameStatus) {
  const out = [];
  for (const line of String(nameStatus).split('\n')) {
    if (!line.trim()) continue;
    const parts = line.split('\t');
    const status = parts[0][0];
    if (status === 'D') continue;
    out.push(parts[parts.length - 1]);
  }
  return out;
}

/** The laws to run on the merge, split by the vitest that owns them. */
export function lawsToRun({ mainSide, prSide, present = () => true }) {
  const all = [...new Set([...mainSide, ...prSide].filter(isLawTest))].filter(present).sort();
  return {
    root: all.filter((p) => p.startsWith('tests/')),
    server: all.filter((p) => p.startsWith('server/src/')).map((p) => p.slice('server/'.length)),
  };
}

/** Laws a push to main added or changed. */
export function lawsChangedByPush(nameStatus) {
  return changedPaths(nameStatus).filter(isLawTest);
}

/** The pull requests whose verdict a law-changing push makes stale. */
export function invalidationTargets(pulls, { repository, base = 'main' }) {
  return pulls
    .filter(
      (p) =>
        p?.state === 'open' &&
        !p.draft &&
        p.base?.ref === base &&
        p.head?.repo?.full_name === repository &&
        /^[0-9a-f]{40}$/.test(p.head?.sha ?? '')
    )
    .map((p) => ({ number: p.number, sha: p.head.sha }));
}

/** The status to post after a verification, given what main is now. */
export function finalStatus({ passed, conflicted, verifiedMain, currentMain, lawsSince }) {
  const short = (s) => String(s).slice(0, 12);
  if (conflicted)
    return { state: 'failure', description: `Conflicts with main ${short(verifiedMain)}` };
  if (!passed)
    return {
      state: 'failure',
      description: `Laws fail on the merge with main ${short(verifiedMain)}`,
    };
  if (!currentMain) return { state: 'error', description: 'Could not re-read main after the run' };
  if (currentMain !== verifiedMain && lawsSince.length)
    return {
      state: 'pending',
      description: `Main gained laws at ${short(currentMain)} during the run; re-run this check`,
    };
  return {
    state: 'success',
    description: `Laws pass on the merge with main ${short(verifiedMain)}`,
  };
}

const git = (args, opts = {}) =>
  execFileSync('git', args, { encoding: 'utf8', maxBuffer: 256 << 20, ...opts }).trim();

async function github(path, { method = 'GET', body } = {}) {
  const token = process.env.GH_TOKEN || process.env.GITHUB_TOKEN;
  const response = await fetch(`https://api.github.com/${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!response.ok)
    throw new Error(`GitHub ${method} ${path.split('?')[0]} answered ${response.status}`);
  return response.status === 204 ? null : response.json();
}

function postStatus(repository, sha, { state, description }) {
  return github(`repos/${repository}/statuses/${sha}`, {
    method: 'POST',
    body: {
      state,
      context: CONTEXT,
      description: description.slice(0, 140),
      target_url: `${process.env.GITHUB_SERVER_URL ?? 'https://github.com'}/${repository}/actions/runs/${process.env.GITHUB_RUN_ID ?? ''}`,
    },
  });
}

function remoteMain() {
  try {
    return git(['ls-remote', 'origin', 'refs/heads/main']).split(/\s+/)[0] || null;
  } catch {
    return null;
  }
}

/** Fetch current main and the head; name both sides' changed paths since their merge base. */
export function plan(head) {
  if (!/^[0-9a-f]{40}$/.test(head ?? '')) throw new Error('needs the full head sha');
  git(['fetch', '--quiet', 'origin', '+refs/heads/main:refs/remotes/origin/main', head]);
  const main = git(['rev-parse', 'origin/main^{commit}']);
  const mergeBase = git(['merge-base', main, head]);
  const mainSide = changedPaths(git(['diff', '--name-status', '-M', mergeBase, main]));
  const prSide = changedPaths(git(['diff', '--name-status', '-M', mergeBase, head]));
  return { main, mainSide, prSide, laws: lawsToRun({ mainSide, prSide }) };
}

export async function verify({ repository, pr, head }) {
  if (!/^[0-9a-f]{40}$/.test(head ?? '')) throw new Error('verify needs the full head sha');
  await postStatus(repository, head, {
    state: 'pending',
    description: 'Running the laws on the merge with current main',
  });
  try {
    return await verifyPosted({ repository, pr, head });
  } catch (error) {
    // Never leave a run that could not tell looking like one still running.
    await postStatus(repository, head, {
      state: 'error',
      description: `Could not tell: ${error.message}`,
    }).catch(() => {});
    throw error;
  }
}

async function verifyPosted({ repository, pr, head }) {
  const { main, mainSide, prSide } = plan(head);
  git(['checkout', '--quiet', '--detach', main]);
  const merge = spawnSync(
    'git',
    [
      '-c',
      'user.name=laws-on-current-main',
      '-c',
      'user.email=ci@invalid',
      'merge',
      '--no-ff',
      '--no-edit',
      '--quiet',
      head,
    ],
    { encoding: 'utf8' }
  );
  if (merge.status !== 0) {
    spawnSync('git', ['merge', '--abort']);
    const status = finalStatus({ conflicted: true, verifiedMain: main });
    console.log(`PR #${pr}: ${status.description}`);
    await postStatus(repository, head, status);
    return OUTCOME.FAIL;
  }
  const laws = lawsToRun({ mainSide, prSide, present: (p) => existsSync(p) });
  console.log(
    `PR #${pr} merged with main ${main.slice(0, 12)}; laws: root ${laws.root.length}, server ${laws.server.length}`
  );
  for (const file of [...laws.root, ...laws.server.map((f) => `server/${f}`)])
    console.log(`  ${file}`);
  let passed = true;
  for (const [files, cwd] of [
    [laws.root, '.'],
    [laws.server, 'server'],
  ]) {
    if (!files.length) continue;
    const bin = join(cwd, 'node_modules', '.bin', 'vitest');
    if (!existsSync(bin)) throw new Error(`${bin} is missing; install that package first`);
    const run = spawnSync(resolve(bin), ['run', ...files], {
      cwd,
      stdio: 'inherit',
      env: process.env,
    });
    if (run.status !== 0) passed = false;
  }
  const current = remoteMain();
  let lawsSince = [];
  if (current && current !== main) {
    try {
      git(['fetch', '--quiet', 'origin', current]);
      lawsSince = lawsChangedByPush(git(['diff', '--name-status', '-M', main, current]));
    } catch {
      lawsSince = ['(main moved and could not be compared)'];
    }
  }
  const status = finalStatus({ passed, verifiedMain: main, currentMain: current, lawsSince });
  console.log(`PR #${pr}: ${status.state}: ${status.description}`);
  await postStatus(repository, head, status);
  if (status.state === 'success') return OUTCOME.PASS;
  return status.state === 'failure' ? OUTCOME.FAIL : OUTCOME.UNKNOWN;
}

export async function invalidate({ repository, before, after }) {
  if (!/^[0-9a-f]{40}$/.test(after ?? '')) throw new Error('invalidate needs the pushed sha');
  let nameStatus;
  if (!/^[0-9a-f]{40}$/.test(before ?? '') || /^0+$/.test(before)) {
    nameStatus = git([
      'diff-tree',
      '--no-commit-id',
      '--name-status',
      '-r',
      '-M',
      `${after}^`,
      after,
    ]);
  } else nameStatus = git(['diff', '--name-status', '-M', before, after]);
  const laws = lawsChangedByPush(nameStatus);
  if (!laws.length) {
    console.log(`main ${after.slice(0, 12)} changed no law: every verdict stands`);
    return OUTCOME.PASS;
  }
  console.log(
    `main ${after.slice(0, 12)} added or changed ${laws.length} law(s):\n  ${laws.join('\n  ')}`
  );
  const pulls = [];
  for (let page = 1; page <= 10; page++) {
    const batch = await github(
      `repos/${repository}/pulls?state=open&base=main&per_page=100&page=${page}`
    );
    if (!Array.isArray(batch)) throw new Error('open pull requests unreadable');
    pulls.push(...batch);
    if (batch.length < 100) break;
  }
  const targets = invalidationTargets(pulls, { repository });
  let failed = 0;
  for (const target of targets) {
    try {
      await postStatus(repository, target.sha, {
        state: 'pending',
        description: `Main ${after.slice(0, 12)} changed laws; re-run: gh workflow run laws-on-current-main.yml -f pr=${target.number}`,
      });
    } catch (error) {
      failed++;
      console.log(`PR #${target.number}: could not post (${error.message})`);
    }
  }
  console.log(
    `${targets.length - failed} of ${targets.length} open pull request verdicts set back to pending`
  );
  return failed ? OUTCOME.UNKNOWN : OUTCOME.PASS;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [mode, ...rest] = process.argv.slice(2);
  const arg = (name) => {
    const i = rest.indexOf(`--${name}`);
    return i >= 0 ? rest[i + 1] : undefined;
  };
  const repository = process.env.GITHUB_REPOSITORY;
  const job =
    mode === 'plan'
      ? Promise.resolve().then(() => {
          const { laws } = plan(arg('head'));
          console.log(`root=${laws.root.length}\nserver=${laws.server.length}`);
          return OUTCOME.PASS;
        })
      : mode === 'verify'
        ? verify({ repository, pr: arg('pr'), head: arg('head') })
        : mode === 'invalidate'
          ? invalidate({ repository, before: arg('before'), after: arg('after') })
          : Promise.reject(
              new Error(
                'usage: laws-on-current-main.mjs plan --head <sha> | verify --pr <n> --head <sha> | invalidate --before <sha> --after <sha>'
              )
            );
  job.then(
    (code) => (process.exitCode = code),
    (error) => {
      console.log(`COULD NOT TELL: ${error?.message ?? error}`);
      process.exitCode = OUTCOME.UNKNOWN;
    }
  );
}
