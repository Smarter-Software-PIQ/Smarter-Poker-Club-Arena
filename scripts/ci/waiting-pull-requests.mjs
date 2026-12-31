/**
 * THE PULL REQUESTS NOBODY IS MOVING (2026-12-31).
 *
 * The hourly watch named the red ones. On December 31, 145 pull requests were open;
 * one whose checks all pass and that nobody merges, or that conflicts with main, was
 * named nowhere, and the work in it reached nobody. This decides which wait and writes
 * the one issue that lists them. It reports. It merges, closes and pushes nothing.
 *
 * A held one was left out without a word, and fourteen finished fixes sat there the
 * same day. Now it says who reviews it and by when (reviewOf), or it is listed too.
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

/** How long a held one may say nothing. A draft without a mark can still be work in progress. */
export const SAY_WHO_WITHIN_MS = 2 * HOUR;
export const DRAFT_SAYS_WHO_WITHIN_MS = 24 * HOUR;
/** Nobody looks at a time further ahead than this, so it does not keep one off the list. */
export const LONGEST_REVIEW_MS = 7 * 24 * HOUR;

/**
 * The two lines a held pull request carries in its description (PUBLISHING.md, "Push
 * and protected merge"):
 *   Reviewer: <who looks at it>
 *   Review-By: 2026-12-31T22:00Z
 * A time without a zone is no time, and a line inside a comment is not said.
 */
export function reviewOf(body) {
  const text = String(body ?? '').replace(/<!--[\s\S]*?(-->|$)/g, '');
  const said = (name) =>
    new RegExp(`^[ \\t>*-]*${name}\\**:\\**[ \\t]*(\\S.*)$`, 'im').exec(text)?.[1].trim() ?? '';
  const who = said('Reviewer');
  const [, day, time, zone] =
    /^(\d{4}-\d\d-\d\d)[T ](\d\d:\d\d(?::\d\d)?) ?(Z|UTC|[+-]\d\d:\d\d)(?![\w:])/i.exec(
      said('Review-By')
    ) ?? [];
  const by = at(`${day}T${time}${/^(z|utc)$/i.test(zone) ? 'Z' : zone}`);
  return {
    reviewer: /^(<.*>|[?.-]+|tbd|none|nobody|n\/?a|unknown)$/i.test(who)
      ? null
      : clean(who) || null,
    by: Number.isNaN(by) ? null : by,
  };
}

const inChicago = (ms) =>
  `${new Date(ms).toLocaleString('en-US', {
    timeZone: 'America/Chicago',
    dateStyle: 'long',
    timeStyle: 'short',
  })} Chicago`;

/** Why a held pull request is listed, or null while it is not held or its review is still to come. */
export function whyHeldIsListed(pr, now) {
  if (!isHeld(pr)) return null;
  const { reviewer, by } = reviewOf(pr.body);
  if (reviewer && by !== null) {
    if (by <= now) return `${reviewer} was to review it by ${inChicago(by)}`;
    if (by - now <= LONGEST_REVIEW_MS) return null;
    return `its review time, ${inChicago(by)}, is more than 7 days away`;
  }
  const grace = isHeld({ ...pr, draft: false }) ? SAY_WHO_WITHIN_MS : DRAFT_SAYS_WHO_WITHIN_MS;
  if (now - at(pr.created_at) < grace) return null; // an age that cannot be read is listed
  if (reviewer) return `${reviewer} reviews it, but no time to do it by can be read`;
  return by === null ? 'it names no reviewer and no time to review it by' : 'it names no reviewer';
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
 * `held`: { pr, title, hours, why }, held and past its review, or nobody's.
 * `old`: { pr, title, days }, not held and untouched for three days.
 */
export function waitingBody({ rows, held, old, repo }) {
  const heads = [
    ['ready', 'Every Required Check Passes And Nobody Merges It'],
    ['conflict', 'Conflicts With Main'],
    ['red', 'Red'],
  ];
  const out = [
    'Written every hour by `scripts/ci/pipeline-watch.mjs`. It lists a pull request when nobody has pushed or written on it for two hours and no branch claim is live. A draft or a held one is listed when the review it names is late, or when it names none. Nothing here merges by itself, and nothing here ends a hold.',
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
  out.push('', `## Held And Nobody Is Looking: ${held.length}`);
  if (held.length)
    out.push(
      '',
      'Next for each: review it and release it, or close it, or write `Reviewer:` and a new `Review-By:` in its description (PUBLISHING.md, "Push and protected merge").',
      '',
      ...held
        .sort((a, b) => b.hours - a.hours)
        .slice(0, 150)
        .map(
          ({ pr, title, hours, why }) =>
            `- ${link(repo, pr)} \`${clean(title).slice(0, 110)}\`. **Opened ${age(hours)} ago.** ${why[0].toUpperCase()}${why.slice(1)}.`
        )
    );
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
