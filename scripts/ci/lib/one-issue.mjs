/**
 * ONE ISSUE, REWRITTEN IN PLACE (2026-12-31).
 *
 * A list that changes every hour belongs in one issue whose text is replaced, not in
 * a commit, a comment or an issue a day. The issue is known by its label, was opened
 * by this repository's own automation, and is closed and opened again, never made
 * twice. What the next hour needs to know is kept in it, out of sight.
 *
 * The only requests it can make are named in ALLOWED: it cannot merge, close, label
 * or start anything.
 */
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { patiently } from './patiently.mjs';

const run = promisify(execFile);
const ALLOWED = [
  ['GET', /^issues\?/],
  ['POST', /^issues$/],
  ['PATCH', /^issues\/\d+$/],
];
/** GitHub refuses a longer body. */
export const LONGEST_BODY = 65_000;

export function issueRequest(repo, exec = run) {
  return async (method, path, fields = {}) => {
    if (!ALLOWED.some(([m, p]) => m === method && p.test(path)))
      throw new Error(`one-issue does not ask ${method} ${path}`);
    const args = ['api', '-X', method, `repos/${repo}/${path}`];
    for (const [key, value] of Object.entries(fields)) args.push('-f', `${key}=${value}`);
    const ask = async () =>
      JSON.parse((await exec('gh', args, { maxBuffer: 1 << 26, timeout: 60_000 })).stdout);
    return method === 'POST' ? ask() : patiently(ask);
  };
}

const STATE = /<!-- state (\{.*\}) -->/;
/** What an issue remembers; null when there is none. Unreadable is an error, never "nothing". */
export function stateOf(issue) {
  if (!issue) return null;
  const kept = STATE.exec(issue.body ?? '');
  if (!kept) throw new Error(`issue ${issue.number} no longer holds what it remembers`);
  return JSON.parse(kept[1]);
}

/** The issue with this label, open or closed, or null. */
export async function readIssue(request, label) {
  const found = await request(
    'GET',
    `issues?labels=${encodeURIComponent(label)}&state=all&sort=created&direction=desc&per_page=20`
  );
  if (!Array.isArray(found)) throw new Error(`the issues labelled ${label} could not be read`);
  // Anybody can open an issue here; only the automation's own is believed.
  return found.find((one) => !one.pull_request && one.user?.type === 'Bot') ?? null;
}

/** Makes `issue` (or a new one) say this. `open` false closes it, and makes none unless `state` is kept. */
export async function writeIssue(request, { label, issue, title, body, state, open }) {
  // `<` in a kept word could end the comment early.
  const kept = state
    ? `\n\n<!-- state ${JSON.stringify(state).replaceAll('<', '\\u003c')} -->`
    : '';
  const text = `${body}${kept}`;
  if (text.length > LONGEST_BODY) throw new Error(`the ${label} issue would be too long`);
  if (!issue && !open && !state) return 'nothing to say';
  let number = issue?.number;
  if (!issue) {
    ({ number } = await request('POST', 'issues', { title, body: text, 'labels[]': label }));
    if (open) return `opened issue ${number}`;
  }
  const wanted = open ? 'open' : 'closed';
  if (issue && issue.body === text && issue.title === title && issue.state === wanted)
    return `issue ${number} already says so`;
  await request('PATCH', `issues/${number}`, { title, body: text, state: wanted });
  return `${issue?.state === wanted ? 'updated' : open ? 'opened' : 'closed'} issue ${number}`;
}
