#!/usr/bin/env node
/**
 * TWO PULL REQUESTS CHANGE THE SAME LINES, AND NOBODY SAID SO (2026-12-31).
 *
 * #15357 and #15362 rewrote the same function of IdentityDNA.ts within ten minutes and
 * the second author found out at the merge. When a pull request opens or gets a push,
 * this reads the other open ones touched in the last two days and writes one comment on
 * it, renewed in place, naming those that change the same lines. The number in it also
 * puts a line on the other pull request. scripts/agents/same-lines.mjs decides what "the
 * same lines" is, and why the same file is not.
 *
 * MEASURED on the 600 pull requests of December 27 to 31: 182 share a file with another
 * open one, 15 are told. Those are 14 pairs. Git itself cannot merge 11 of them, one is
 * the same work in two pull requests, and two were false alarms.
 *
 * Left out: the same lane, a branch that holds a copy, a branch stacked on the other,
 * and a pair whose commits say `Coordinated-with: <branch>`.
 *
 * It runs main's own script on what GitHub says about a pull request. It never checks
 * out or runs the pull request's code. A title or a path is shown as code, never obeyed.
 *
 * Run:  PR=<number> node scripts/ci/tell-same-lines.mjs [--dry]
 */
import { execFile } from 'node:child_process';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { NOT_WORK, isShared, laneOf, overlap } from '../agents/same-lines.mjs';
import { each, patiently } from './lib/patiently.mjs';
import { clean } from './lib/testsInALog.mjs';

export const MARKER = '<!-- the-same-lines-as-another-pull-request -->';
export const WITHIN_MS = 48 * 3_600_000;
/** Kept for the releases: every workflow of the repository shares one allowance. */
export const REQUESTS_LEFT_FOR_OTHERS = 500;
const MOST_NAMED = 6;

const asFile = ({ filename, patch, status }) => ({
  path: filename,
  patch,
  isNew: status === 'added',
});

async function filesOf(api, number) {
  const out = [];
  for (let page = 1; page <= 3; page += 1) {
    const more = await api.json(`pulls/${number}/files?per_page=100&page=${page}`);
    out.push(...more.map(asFile));
    if (more.length < 100) break;
  }
  return out.filter(({ path }) => !isShared(path));
}

const says = (commits, branch) =>
  commits.some(({ commit }) =>
    [...commit.message.matchAll(/^Coordinated-with:\s*(\S+)\s*$/gim)].some((m) => m[1] === branch)
  );

/** The other open pull requests that change the same lines as this one, newest first. */
export async function sameLinesAs(api, number, now) {
  const own = await api.json(`pulls/${number}`);
  if (own.state !== 'open' || own.base.ref !== 'main' || NOT_WORK.test(own.head.ref)) return [];
  const mine = await filesOf(api, number);
  if (mine.length === 0) return [];
  const others = [];
  for (let page = 1; page <= 5; page += 1) {
    const more = await api.json(
      `pulls?state=open&base=main&sort=updated&direction=desc&per_page=100&page=${page}`
    );
    const recent = more.filter((pr) => now - Date.parse(pr.updated_at) <= WITHIN_MS);
    others.push(...recent);
    if (recent.length < 100) break;
  }
  const held = new Map();
  const onMain = (path) => {
    if (!held.has(path)) held.set(path, api.file(path));
    return held.get(path);
  };
  let commits = null;
  const asked = others.filter(
    ({ head }) => !NOT_WORK.test(head.ref) && laneOf(head.ref) !== laneOf(own.head.ref)
  );
  const read = await each(asked, async (pr) => ({
    pr,
    places: await overlap(mine, await filesOf(api, pr.number), onMain),
  }));
  const found = [];
  for (const { pr, places } of read) {
    if (places.length === 0) continue;
    commits ??= await api.json(`pulls/${number}/commits?per_page=100`);
    const theirs = await api.json(`pulls/${pr.number}/commits?per_page=100`);
    if (theirs.some(({ sha }) => commits.some((one) => one.sha === sha))) continue;
    if (says(commits, pr.head.ref) || says(theirs, own.head.ref)) continue;
    found.push({ pr: pr.number, title: pr.title, branch: pr.head.ref, places });
  }
  return found;
}

function where({ path, lines, bothNew }) {
  const file = `\`${clean(path)}\``;
  if (bothNew) return `${file} (both add it)`;
  if (lines.length === 0) return `${file} (the same new lines)`;
  return `${file} (${lines.length === 1 ? 'line' : 'lines'} ${lines.slice(0, 4).join(', ')}${lines.length > 4 ? ' and more' : ''})`;
}

export function commentFor(found) {
  if (found.length === 0)
    return `${MARKER}\nNo other open pull request changes the same lines any more.`;
  return [
    MARKER,
    `**${found.length === 1 ? 'Another open pull request changes' : 'Other open pull requests change'} the same lines as this one.**`,
    '',
    ...found
      .slice(0, MOST_NAMED)
      .map(
        ({ pr, title, branch, places }) =>
          `- #${pr} \`${clean(title)}\`, branch \`${clean(branch)}\`: ${places.slice(0, 4).map(where).join(', ')}${places.length > 4 ? ` and ${places.length - 4} more files` : ''}`
      ),
    ...(found.length > MOST_NAMED ? [`- and ${found.length - MOST_NAMED} more`] : []),
    '',
    'Read it before you go on. **Same work:** keep one, and help there. **Different work:** the one that merges second merges main and settles the lines.',
    '',
    `If both of you know, one line in a commit message ends this note: \`Coordinated-with: ${clean(found[0].branch)}\``,
  ].join('\n');
}

/** Writes, renews or leaves the one comment. Answers what it did. */
export async function tell(api, number, now) {
  if ((await api.requestsLeft()) < REQUESTS_LEFT_FOR_OTHERS)
    return 'too few GitHub requests are left this hour; they are kept for the releases';
  const found = await sameLinesAs(api, number, now);
  let mine;
  for (let page = 1; page <= 5 && !mine; page += 1) {
    const comments = await api.json(`issues/${number}/comments?per_page=100&page=${page}`);
    mine = comments.find(
      ({ body, user }) => user?.type === 'Bot' && String(body).startsWith(MARKER)
    );
    if (comments.length < 100) break;
  }
  const named = found.map(({ pr }) => `#${pr}`).join(', ') || 'nobody';
  if (!mine && found.length === 0) return 'nobody changes the same lines';
  const body = commentFor(found);
  if (mine?.body === body) return `already said: ${named}`;
  await (mine ? api.renew(mine.id, body) : api.say(number, body));
  return `told: ${named}`;
}

const run = promisify(execFile);
export function github(repo) {
  const gh = async (args) =>
    (await run('gh', ['api', ...args], { maxBuffer: 1 << 28, timeout: 60_000 })).stdout;
  const json = async (path) => JSON.parse(await patiently(() => gh([path])));
  return {
    json: (path) => json(`repos/${repo}/${path}`),
    requestsLeft: async () => (await json('rate_limit')).resources.core.remaining,
    file: async (path) => {
      const at = path.split('/').map(encodeURIComponent).join('/');
      try {
        return await patiently(() =>
          gh(['-H', 'Accept: application/vnd.github.raw', `repos/${repo}/contents/${at}?ref=main`])
        );
      } catch (error) {
        if (/HTTP 404/.test(String(error?.stderr))) return null;
        throw error;
      }
    },
    say: (pr, body) =>
      gh(['-X', 'POST', `repos/${repo}/issues/${pr}/comments`, '-f', `body=${body}`]),
    renew: (id, body) =>
      gh(['-X', 'PATCH', `repos/${repo}/issues/comments/${id}`, '-f', `body=${body}`]),
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const { PR = '', GITHUB_REPOSITORY = 'Smarter-Software-PIQ/Smarter-Poker-Club-Arena' } =
    process.env;
  try {
    if (!/^\d+$/.test(PR)) throw new Error('PR is not a number');
    const api = github(GITHUB_REPOSITORY);
    if (process.argv.includes('--dry'))
      api.say = api.renew = async (_, body) => console.log(`WOULD SAY\n${body}`);
    console.log(await tell(api, Number(PR), Date.now()));
  } catch (error) {
    const why = String(error?.stderr || error?.message || error)
      .trim()
      .split('\n')[0];
    // GitHub away for a moment is not the author's red check; the next push asks again.
    const away = /HTTP (5\d\d|429|403)|timeout|reset|SIGTERM/i.test(why);
    console.log(
      `::${away ? 'warning' : 'error'}::COULD NOT TELL who changes the same lines: ${why}`
    );
    if (!away) process.exitCode = 3;
  }
}
