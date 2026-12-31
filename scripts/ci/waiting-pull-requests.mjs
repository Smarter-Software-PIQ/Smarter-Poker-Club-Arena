/**
 * THE PULL REQUESTS NOBODY IS MOVING (2026-12-31).
 *
 * The hourly watch named the red ones. On December 31, 145 pull requests were open;
 * one whose checks all pass and that nobody merges, or that conflicts with main, was
 * named nowhere, and the work in it reached nobody. This decides which wait and writes
 * the one issue that lists them. It reports. It merges, closes and pushes nothing.
 */
import { clean } from './lib/testsInALog.mjs';

export const LABEL = 'waiting-pull-requests';
export const TITLE = 'Pull requests nobody is moving';
const HOUR = 3_600_000;
const at = (instant) => Date.parse(instant ?? '');

/**
 * Held on purpose: a draft, or the marks .github/scripts/unfinished-work-guard.sh and
 * the lanes use ([HOLD], [HOLD: MIGRATION], HELD:, do not merge, wip).
 */
export function isHeld({ draft, title = '', labels = [], head }) {
  if (draft) return true;
  if (labels.some(({ name }) => /^(do-not-ship|do-not-merge|hold|wip)$/i.test(name))) return true;
  if (
    String(head?.ref)
      .split('/')
      .some((part) => /^(bookmark|wip|handoff)([-_.]|$)/i.test(part))
  )
    return true;
  return (
    /\[(hold|do-not-ship)\b/i.test(title) ||
    /\bdo[ -]not[ -](merge|ship)\b/i.test(title) ||
    /^\s*(held\b|hold:|\[?wip([^a-z0-9]|$)|(bookmark|handoff)[:(])/i.test(title)
  );
}

const PASSED = ['success', 'neutral', 'skipped'];
/** When the last required check passed, or null while one is missing, running or red. */
export function greenSince({ required, checks, statuses }) {
  if (required.length === 0) return null;
  let last = 0;
  for (const context of required) {
    const runs = checks.filter((check) => check.name === context);
    const newest = runs.sort((a, b) => b.id - a.id)[0];
    // GitHub answers the newest status of a context first.
    const status = statuses.find((one) => one.context === context);
    if (!newest && !status) return null;
    if (newest && !PASSED.includes(newest.conclusion)) return null;
    if (status && status.state !== 'success') return null;
    last = Math.max(last, at(newest?.completed_at) || 0, at(status?.updated_at) || 0);
  }
  return last ? new Date(last).toISOString() : null;
}

/** Everything passes, nothing will merge it, and nobody has said a word since. */
export function isWaitingToMerge(pr, now, after) {
  if (pr.held || pr.armed || pr.running || pr.conflict !== false || pr.failing.length) return false;
  if (at(pr.claimedUntil) > now) return false;
  const last = Math.max(at(pr.greenSince), at(pr.spokeAt) || 0, at(pr.pushedAt) || 0);
  return now - last >= after; // no green time is NaN: never "waiting"
}

const age = (hours) => (hours < 48 ? `${hours} h` : `${Math.floor(hours / 24)} days`);
/** Through this host GitHub shows no "mentioned" line on the pull request, which would make it look touched. */
const link = (repo, pr) => `[#${pr}](https://redirect.github.com/${repo}/pull/${pr})`;

function nextStep({ kind, branch, failing }) {
  if (kind === 'conflict') return `merge main into \`${branch}\`, settle the conflict, push`;
  if (kind === 'ready') return 'merge it, or make it a draft and say why it waits';
  const names = failing.map(clean).slice(0, 3).join(', ');
  return `repair ${names}${failing.length > 3 ? ` and ${failing.length - 3} more` : ''}`;
}

/**
 * `rows`: { pr, title, branch, kind: ready|conflict|red, hours, failing }.
 * `old`: { pr, title, days }, not held and untouched for three days.
 */
export function waitingBody({ rows, old, repo }) {
  const heads = [
    ['ready', 'Every Required Check Passes And Nobody Merges It'],
    ['conflict', 'Conflicts With Main'],
    ['red', 'Red'],
  ];
  const out = [
    'Written every hour by `scripts/ci/pipeline-watch.mjs`. It lists a pull request when nobody has pushed or written on it for two hours and no branch claim is live. Drafts and held ones are left out. Nothing here merges by itself.',
    '',
    'Before you take one: `node scripts/agents/claim-branch.mjs claim --branch <branch> --feature "PR <number>" --pr <number>`.',
  ];
  for (const [kind, heading] of heads) {
    const these = rows.filter((row) => row.kind === kind).sort((a, b) => b.hours - a.hours);
    out.push('', `## ${heading}: ${these.length}`);
    if (these.length)
      out.push(
        '',
        ...these.map(
          (row) =>
            `- ${link(repo, row.pr)} \`${clean(row.title).slice(0, 110)}\`. **${age(row.hours)}.** Next: ${nextStep(row)}.`
        )
      );
  }
  out.push('', `## Untouched For More Than Three Days: ${old.length}`);
  if (old.length)
    out.push(
      '',
      'Next for each: bring it up to date and merge it, or close it and say what replaced it.',
      '',
      '<details><summary>Show them</summary>',
      '',
      ...old
        .sort((a, b) => b.days - a.days)
        .slice(0, 250)
        .map(
          ({ pr, title, days }) =>
            `- ${link(repo, pr)} \`${clean(title).slice(0, 90)}\`. ${age(days * 24)}.`
        ),
      '',
      '</details>'
    );
  return out.join('\n');
}
export const hoursSince = (instant, now) => Math.max(0, Math.round((now - at(instant)) / HOUR));
