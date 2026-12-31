#!/usr/bin/env node
/**
 * A FILE FIVE REPOSITORIES SHARE CHANGES IN ALL FIVE (2026-12-31).
 *
 * .github/scripts/estate-integrity.sh lists the files that must be byte-identical in Club Arena,
 * World Hub, Commander, commander-shared and workers. It runs every four hours, on main, so it can
 * only say a copy was left behind after it was: on 2026-12-30 #15246 changed one copy, merged, and
 * the alarm came later. This asks on the pull request that changes the file.
 *
 * A sibling answers "yes" with its main OR with an open pull request that carries the same bytes.
 * That is what lets five land in any order: once all five are open, each of them passes, and as
 * they merge the answer moves from the pull request to main without ever becoming "no".
 *
 * Run by check-sensitive-paths-reviewed.mjs, so it speaks twice: seconds after the pull request is
 * opened (ownership-map.yml) and in the required compile job (ci.yml). The other repositories run
 * this same file from Club Arena's main. A change that touches no shared file asks GitHub nothing.
 *
 *   node scripts/ci/shared-files-match.mjs --files <one path per line> [--repo <name>] [--estate <estate-integrity.sh>]
 *
 * Exit codes (CLAUDE.md 10.86): 0 match or not applicable, 1 a repository is behind, 2 could not tell.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
export const ESTATE = join(HERE, '../../.github/scripts/estate-integrity.sh');
const VARIANTS = '.github/estate-variants/';
const CLUB_ARENA = 'Smarter-Poker-Club-Arena';
export const slugOf = (repo) =>
  `${repo === CLUB_ARENA ? 'Smarter-Software-PIQ' : 'Smarter-Poker'}/${repo}`;

/** The audit's own lists, read from the audit: a second copy of them would drift. */
export function estateLists(text) {
  const list = (name) => {
    const body = text.match(new RegExp(`^${name}=\\(\\n([\\s\\S]*?)^\\)`, 'm'))?.[1];
    if (body === undefined) throw new Error(`${name} is not in the estate audit`);
    return body
      .split('\n')
      .map((line) => line.trim().replace(/^"|"$/g, ''))
      .filter((line) => line && !line.startsWith('#') && !line.startsWith('${'));
  };
  const lists = {
    repos: list('REPOS'),
    files: list('SHARED_FILES'),
    /** "<path>|<repo>": that repository keeps its own copy on purpose. */
    own: new Set(
      list('DELIBERATE_VARIANTS').map((entry) => entry.split('|').slice(0, 2).join('|'))
    ),
  };
  if (!lists.repos.includes(CLUB_ARENA) || !lists.files.length)
    throw new Error('the estate audit lists no repositories or no files');
  return lists;
}

/** What each changed path must equal, and where. */
export function comparisons(changed, home, { repos, files, own }) {
  const out = [];
  for (const path of changed) {
    if (home === CLUB_ARENA && path.startsWith(VARIANTS)) {
      const [repo, ...rest] = path.slice(VARIANTS.length).split('/');
      if (repos.includes(repo)) out.push({ path, repo, there: rest.join('/') });
    } else if (files.includes(path) && !own.has(`${path}|${home}`)) {
      for (const repo of repos)
        if (repo !== home && !own.has(`${path}|${repo}`)) out.push({ path, repo, there: path });
    }
  }
  return out;
}

/** `blobHere(path)` and `github` answer with a git blob id, or null when the file is not there. */
export async function sharedFilesMatch({ changed, home, lists, blobHere, github }) {
  const behind = [];
  const matched = [];
  const pulls = new Map();
  for (const want of comparisons(changed, home, lists)) {
    const mine = blobHere(want.path);
    if ((await github.blob(want.repo, want.there, null)) === mine) {
      matched.push({ ...want, by: 'main' });
      continue;
    }
    if (!pulls.has(want.repo)) pulls.set(want.repo, await github.openPulls(want.repo));
    let by = null;
    for (const pull of pulls.get(want.repo)) {
      if ((await github.blob(want.repo, want.there, pull.sha)) !== mine) continue;
      by = `#${pull.number}`;
      break;
    }
    if (by) matched.push({ ...want, by });
    else behind.push(want);
  }
  return { behind, matched };
}

export function githubReader(token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN) {
  const get = async (path) => {
    let why = '';
    for (let attempt = 0; attempt < 3; attempt += 1) {
      if (attempt) await new Promise((resolve) => setTimeout(resolve, 1500 * attempt));
      try {
        const res = await fetch(`https://api.github.com/${path}`, {
          headers: {
            Accept: 'application/vnd.github+json',
            ...(token ? { Authorization: `Bearer ${token}` } : {}),
          },
          signal: AbortSignal.timeout(15_000),
        });
        if (res.ok) return await res.json();
        if (res.status === 404) return null;
        why = `HTTP ${res.status}`;
      } catch (error) {
        why = error.message;
      }
    }
    throw new Error(`could not read ${path}: ${why}`);
  };
  return {
    async blob(repo, path, ref) {
      const file = await get(`repos/${slugOf(repo)}/contents/${path}${ref ? `?ref=${ref}` : ''}`);
      return file?.sha ?? null;
    },
    async openPulls(repo) {
      const out = [];
      for (let page = 1; page <= 5; page += 1) {
        const rows = await get(
          `repos/${slugOf(repo)}/pulls?state=open&sort=updated&direction=desc&per_page=100&page=${page}`
        );
        // An unreadable list is not an empty one.
        if (!rows) throw new Error(`could not list the open pull requests of ${repo}`);
        out.push(...rows.map((pull) => ({ number: pull.number, sha: pull.head.sha })));
        if (rows.length < 100) break;
      }
      return out;
    },
  };
}

export const blobAt = (path, ref = 'HEAD') =>
  execFileSync('git', ['ls-tree', ref, '--', path], { encoding: 'utf8' }).split(/\s+/)[2] || null;

export function report({ behind }, home) {
  const repos = [...new Set(behind.map((want) => want.repo))];
  const files = [...new Set(behind.map((want) => want.path))];
  return [
    `::error::shared-files-match: ${files.join(', ')} must be the same bytes in every repository, and ${repos.join(', ')} ${repos.length > 1 ? 'have' : 'has'} neither merged nor opened this version.`,
    ...behind.map((want) => `  ${want.repo}: ${want.there}`),
    '',
    'Next step, from this branch once it is pushed:',
    ...(home === CLUB_ARENA
      ? ['  node scripts/ops/open-shared-file-prs.mjs --open']
      : [
          '  open the same change in each repository above. From a Club Arena checkout:',
          `  node scripts/ops/open-shared-file-prs.mjs --open --from ${home}@<this branch> ${files.join(' ')}`,
        ]),
    'It opens one pull request in each repository above. Then re-run this job:',
    '  gh run rerun <run id> --failed',
    'The pull requests may then merge in any order. If a difference is deliberate, say why in',
    'DELIBERATE_VARIANTS of .github/scripts/estate-integrity.sh (Club Arena) instead.',
  ].join('\n');
}

/** Prints the answer and returns the exit code. */
export async function checkSharedFiles(changed, { home = CLUB_ARENA, estate = ESTATE } = {}) {
  try {
    const lists = estateLists(readFileSync(estate, 'utf8'));
    if (!comparisons(changed, home, lists).length) {
      console.log('shared-files-match: no file shared between repositories changes here');
      return 0;
    }
    const result = await sharedFilesMatch({
      changed,
      home,
      lists,
      blobHere: (path) => blobAt(path),
      github: githubReader(),
    });
    for (const want of result.matched)
      console.log(`shared-files-match: ${want.there} is the same in ${want.repo} (${want.by})`);
    if (!result.behind.length) return 0;
    console.error(report(result, home));
    return 1;
  } catch (error) {
    console.error(`UNKNOWN: shared-files-match: ${error.message}. Re-run this job.`);
    return 2;
  }
}

if (
  process.argv[1] &&
  existsSync(process.argv[1]) &&
  realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const args = process.argv.slice(2);
  const opt = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
  const changed = readFileSync(opt('--files'), 'utf8').split('\n').filter(Boolean);
  process.exitCode = await checkSharedFiles(changed, {
    home: opt('--repo') ?? CLUB_ARENA,
    estate: opt('--estate') ?? ESTATE,
  });
}
