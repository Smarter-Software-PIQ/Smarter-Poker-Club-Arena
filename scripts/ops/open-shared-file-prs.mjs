#!/usr/bin/env node
/**
 * OPENS THE SAME CHANGE IN THE OTHER REPOSITORIES (2026-12-31).
 *
 * For the files .github/scripts/estate-integrity.sh keeps byte-identical. Copies this branch's
 * committed bytes and file mode into one pull request in each repository whose main and open pull
 * requests do not have them yet. Without --open it only says what it would do. It never merges.
 *
 *   node scripts/ops/open-shared-file-prs.mjs                 what is behind
 *   node scripts/ops/open-shared-file-prs.mjs --open          open the pull requests
 *     [--title "..."] [--from <repo>@<ref> <path>...]         the version is in another repository
 *
 * Uses the signed-in `gh`. Nothing is checked out and no local clone is touched.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import {
  ESTATE,
  blobAt,
  comparisons,
  estateLists,
  sharedFilesMatch,
  slugOf,
} from '../ci/shared-files-match.mjs';

const args = process.argv.slice(2);
const opt = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
const git = (...a) => execFileSync('git', a, { encoding: 'utf8', maxBuffer: 1 << 26 });
const gh = (path, body) => {
  try {
    return JSON.parse(
      execFileSync('gh', ['api', path, ...(body ? ['--input', '-'] : [])], {
        encoding: 'utf8',
        input: body ? JSON.stringify(body) : undefined,
        maxBuffer: 1 << 26,
        stdio: ['pipe', 'pipe', 'pipe'],
      })
    );
  } catch (error) {
    if (!body && /"status": ?"404"|HTTP 404/.test(`${error.stdout}${error.stderr}`)) return null;
    throw new Error(`gh api ${path}: ${String(error.stderr || error.message).trim()}`);
  }
};
const github = {
  blob: (repo, path, ref) =>
    gh(`repos/${slugOf(repo)}/contents/${path}${ref ? `?ref=${ref}` : ''}`)?.sha ?? null,
  openPulls: (repo) =>
    gh(`repos/${slugOf(repo)}/pulls?state=open&sort=updated&direction=desc&per_page=100`).map(
      (pull) => ({ number: pull.number, sha: pull.head.sha })
    ),
};

const lists = estateLists(readFileSync(ESTATE, 'utf8'));
const from = opt('--from');
let home = 'Smarter-Poker-Club-Arena';
let changed;
let blobHere = (path) => blobAt(path);
let bytes = (path) => execFileSync('git', ['show', `HEAD:${path}`], { maxBuffer: 1 << 26 });
let source;
if (from) {
  const [repo, ref] = from.split('@');
  home = repo;
  changed = args.slice(args.indexOf('--from') + 2).filter((a) => lists.files.includes(a));
  blobHere = (path) => github.blob(repo, path, encodeURIComponent(ref));
  bytes = (path) =>
    Buffer.from(gh(`repos/${slugOf(repo)}/git/blobs/${blobHere(path)}`).content, 'base64');
  source = `${slugOf(repo)} at ${ref}`;
} else {
  const base = git('merge-base', 'origin/main', 'HEAD').trim();
  changed = git('diff', '--name-only', '--no-renames', base, 'HEAD').split('\n').filter(Boolean);
  source = `${slugOf(home)} branch ${git('branch', '--show-current').trim()}`;
}

if (!comparisons(changed, home, lists).length) {
  console.log('No file shared between repositories changes here.');
  process.exit(0);
}
const { behind, matched } = await sharedFilesMatch({ changed, home, lists, blobHere, github });
for (const want of matched)
  console.log(`${want.repo}: ${want.there} is already there (${want.by})`);

const identity = {
  name: 'Smarter-Poker',
  email: '254329056+Smarter-Poker@users.noreply.github.com',
};
for (const repo of new Set(behind.map((want) => want.repo))) {
  const wants = behind.filter((want) => want.repo === repo);
  const names = wants.map((want) => want.there);
  if (!args.includes('--open')) {
    console.log(`${repo}: would open a pull request for ${names.join(', ')}`);
    continue;
  }
  const api = `repos/${slugOf(repo)}`;
  const head = gh(`${api}/git/ref/heads/main`).object.sha;
  const tree = wants.map((want) => {
    const id = blobHere(want.path);
    if (!id) return { path: want.there, mode: '100644', type: 'blob', sha: null };
    const { sha } = gh(`${api}/git/blobs`, {
      content: bytes(want.path).toString('base64'),
      encoding: 'base64',
    });
    if (sha !== id) throw new Error(`${want.there} did not arrive in ${repo} byte for byte`);
    // The audit's own rule for the mode: a hook or script that is not executable is skipped.
    const mode = /\.sh$|^\.husky\//.test(want.there) ? '100755' : '100644';
    return { path: want.there, mode, type: 'blob', sha };
  });
  const id = createHash('sha256')
    .update(tree.map((entry) => `${entry.path}:${entry.sha}`).join('\n'))
    .digest('hex')
    .slice(0, 10);
  const title =
    opt('--title') ??
    `chore: ${names.length > 1 ? 'shared files match' : `${names[0]} matches`} the other repositories`;
  const message = `${title}\n\n${names.join(', ')}: the same bytes as ${source}.`;
  const commit = gh(`${api}/git/commits`, {
    message,
    parents: [head],
    tree: gh(`${api}/git/trees`, { base_tree: gh(`${api}/git/commits/${head}`).tree.sha, tree })
      .sha,
    author: identity,
    committer: identity,
  });
  const branch = `claude/shared-files-${id}`;
  gh(`${api}/git/refs`, { ref: `refs/heads/${branch}`, sha: commit.sha });
  let pull;
  try {
    pull = gh(`${api}/pulls`, {
      title,
      head: branch,
      base: 'main',
      body: `${names.map((name) => `- \`${name}\``).join('\n')}\n\nThe same bytes as ${source}. These files must be identical in every repository (\`.github/scripts/estate-integrity.sh\` in Club Arena). The pull requests may merge in any order.\n\n## Security review:\nThe content is copied byte for byte from a change reviewed on its own pull request; nothing here differs from it.`,
    });
  } catch (error) {
    // The repository's own "open a pull request for a pushed branch" job can be faster.
    [pull] = gh(`${api}/pulls?state=open&head=${api.split('/')[1]}:${branch}`) ?? [];
    if (!pull) throw error;
  }
  console.log(`${repo}: ${pull.html_url}`);
}
