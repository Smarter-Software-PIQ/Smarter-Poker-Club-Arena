/**
 * HOW FAST WAS IT YESTERDAY? (2026-12-31)
 *
 * On December 30 and 31 the time from an opened pull request to a merge was worked out
 * by hand, twice, and there was nothing to hold it against. The hourly watch
 * (pipeline-watch.mjs) writes one line for each finished Chicago day into one issue,
 * from GitHub's own records, and says so when a week is clearly slower than the week
 * before it. A day it missed is measured later, so a missed run loses nothing.
 *
 *   opened to merged   every pull request merged that day (both repositories)
 *   passing run        ci.yml runs of pull requests that passed at the first attempt
 *   merge to live      the push-to-live record (docs/ops/push-to-live.md), one per publication
 *   cancelled          ci.yml runs of pull requests that were cancelled, of all of them
 *   waiting at most    the most workflow runs waiting for a machine when the watch looked
 *
 * A figure nobody could read is "n/m", never zero.
 */
export const LABEL = 'pipeline-speed';
export const TITLE = 'How fast the pipeline is, day by day';
export const DAYS_KEPT = 45;
/** A run started before midnight may still be going: a day is measured from 3:00 AM on. */
const SETTLED_MS = 3 * 3_600_000;
/** Days measured in one hour, the newest first. */
export const DAYS_AT_ONCE = 3;
const DAYS_BACK = 21;
const DAY = 86_400_000;

const chicago = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/Chicago',
  dateStyle: 'short',
});
export const dayOf = (ms) => chicago.format(ms);
export const dayBefore = (day, n = 1) =>
  new Date(Date.parse(`${day}T12:00:00Z`) - n * DAY).toISOString().slice(0, 10);
/** The instant a Chicago day starts. */
export function startOf(day) {
  for (const hour of [5, 6]) {
    const ms = Date.parse(`${day}T0${hour}:00:00Z`);
    if (dayOf(ms) === day && dayOf(ms - 1) !== day) return ms;
  }
  throw new Error(`no such day: ${day}`);
}
const iso = (ms) => `${new Date(ms).toISOString().slice(0, 19)}Z`;

/** { n, mid, high }: how many, the median and the 90th percentile, in minutes. */
export function spread(minutes) {
  const v = minutes.filter(Number.isFinite).sort((a, b) => a - b);
  if (v.length === 0) return null;
  const mid = v.length >> 1;
  return {
    n: v.length,
    mid: Math.round(v.length % 2 ? v[mid] : (v[mid - 1] + v[mid]) / 2),
    high: Math.round(v[Math.ceil(v.length * 0.9) - 1]),
  };
}
const between = (from, to) => (Date.parse(to) - Date.parse(from)) / 60_000;

async function pages(ask, key, total) {
  const out = [];
  for (let page = 1; page <= 10; page += 1) {
    const answer = await ask(page);
    if (answer.incomplete_results) throw new Error('GitHub answered only a part of the search');
    out.push(...answer[key]);
    if (out.length >= answer[total] || answer[key].length === 0) return out;
  }
  throw new Error('more pages than one day can hold');
}

/** One day's line. `api.json` reads this repository, `api.any` any path. */
export async function measureDay(api, day, { repo, hub }) {
  const from = startOf(day);
  // The last second of the day: GitHub's range includes both ends.
  const range = `${iso(from)}..${iso(startOf(dayBefore(day, -1)) - 1000)}`;
  const merged = async (name) =>
    spread(
      (
        await pages(
          (page) =>
            api.any(
              `search/issues?q=repo:${name}+is:pr+is:merged+merged:${range}&per_page=100&page=${page}`
            ),
          'items',
          'total_count'
        )
      ).map((pr) => between(pr.created_at, pr.pull_request.merged_at))
    );
  const runs = (more) =>
    `actions/workflows/ci.yml/runs?event=pull_request&created=${range}&${more}`;
  const count = async (more) => (await api.json(runs(`${more}per_page=1`))).total_count;
  const passed = await pages(
    (page) => api.json(runs(`status=success&per_page=100&page=${page}`)),
    'workflow_runs',
    'total_count'
  );
  const live = new Map();
  for (const month of new Set([dayBefore(day, -1).slice(0, 7), day.slice(0, 7)])) {
    let text = '';
    try {
      text = await api.raw(`contents/records/${month}.jsonl?ref=push-to-live-records`);
    } catch (error) {
      // The next month's file is not there until something is published in it.
      if (month === day.slice(0, 7) || !/HTTP 404/.test(String(error?.stderr))) throw error;
    }
    for (const row of text.split('\n').filter(Boolean)) {
      const record = JSON.parse(row);
      if (dayOf(Date.parse(record.live_at)) !== day) continue;
      const waited = record.minutes?.publish;
      // One publication can carry several merges: the longest wait is the publication's.
      if (Number.isFinite(waited))
        live.set(record.publish_run_id, Math.max(waited, live.get(record.publish_run_id) ?? 0));
    }
  }
  return {
    day,
    opened: await merged(repo),
    run: spread(
      passed
        .filter((one) => one.run_attempt === 1)
        .map((one) => between(one.run_started_at, one.updated_at))
    ),
    live: spread([...live.values()]),
    cancelled: [await count('status=cancelled&'), await count('')],
    hub: await merged(hub),
  };
}

/** Finished days without a line, newest first. */
export function daysMissing(rows, now) {
  const have = new Set(rows.map((row) => row.day));
  const newest = dayBefore(dayOf(now - SETTLED_MS));
  return Array.from({ length: DAYS_BACK }, (_, i) => dayBefore(newest, i)).filter(
    (day) => !have.has(day)
  );
}

// -- Is it slower? -----------------------------------------------------------

/** What is compared, and how many minutes more is worth a word. */
export const COMPARED = Object.freeze({
  opened: { name: 'Club Arena, opened to merged', atLeast: 10 },
  run: { name: 'Club Arena, a passing run', atLeast: 5 },
  live: { name: 'Club Arena, merge to live', atLeast: 3 },
  hub: { name: 'World Hub, opened to merged', atLeast: 10 },
});
const DAY_COUNTS_FROM = 5;
const DAYS_NEEDED = 5;
const CHANGES_NEEDED = 30;
const WORSE = 1.25;
const OVER = 1.1;

/** The middle change of a week, from each day's median and how many it stands for. */
function week(rows, key) {
  const days = rows.map((row) => row[key]).filter((one) => one && one.n >= DAY_COUNTS_FROM);
  const total = days.reduce((sum, one) => sum + one.n, 0);
  if (days.length < DAYS_NEEDED || total < CHANGES_NEEDED) return null;
  let left = total / 2;
  for (const one of days.sort((a, b) => a.mid - b.mid)) {
    left -= one.n;
    if (left <= 0) return one.mid;
  }
  return null;
}

/** Each figure this week and the week before; `state` worse, better or between, null when too few. */
export function compareWeeks(rows, today) {
  const inWeek = (first) => {
    const days = new Set(Array.from({ length: 7 }, (_, i) => dayBefore(today, first + i)));
    return rows.filter((row) => days.has(row.day));
  };
  return Object.entries(COMPARED).map(([key, { name, atLeast }]) => {
    const now = week(inWeek(1), key);
    const before = week(inWeek(8), key);
    let state = null;
    if (now !== null && before !== null) {
      if (now >= before * WORSE && now - before >= atLeast) state = 'worse';
      else if (now >= before * OVER) state = 'between';
      else state = 'better';
    }
    return { key, name, now, before, state };
  });
}

/** The alert is over when nothing is slower any more, or when its two weeks have passed. */
export function decideSlower({ compared, open, today }) {
  const worse = compared.filter((one) => one.state === 'worse');
  const still = compared.some((one) => one.state === 'worse' || one.state === 'between');
  const known = compared.some((one) => one.state !== null);
  const old = ({ payload }) => payload.week_ending < dayBefore(today, 14);
  const resolve = open.filter((alert) => (known && !still) || old(alert));
  if (worse.length === 0 || open.length > resolve.length) return { resolve, fire: null };
  return {
    resolve,
    fire: {
      key: `slower:${dayBefore(today)}`,
      payload: {
        week_ending: dayBefore(today),
        slower: worse.map(({ name, now, before }) => ({
          what: name,
          median_minutes: now,
          week_before: before,
        })),
        effect: 'every change waits longer than it did a week ago',
        check_first: `the issue labelled ${LABEL} has each day; node scripts/push-to-live.mjs --by-day has the stages`,
      },
    },
  };
}

// -- What the issue says -----------------------------------------------------

const cell = (one) => (one ? `${one.mid} / ${one.high} (${one.n})` : 'n/m');
export function speedBody({ rows, compared, queue }) {
  const line = (row) => {
    const [cancelled, all] = row.cancelled;
    const share = all ? `${Math.round((100 * cancelled) / all)}% (${cancelled} of ${all})` : 'n/m';
    return `| ${row.day} | ${cell(row.opened)} | ${cell(row.run)} | ${cell(row.live)} | ${share} | ${queue[row.day] ?? 'n/m'} | ${cell(row.hub)} |`;
  };
  return [
    'One line for each finished Chicago day, written by the hourly watch (`scripts/ci/speed-line.mjs`). Minutes: median / 90th percentile (how many). `n/m` is not measured.',
    '',
    '| Day | Opened To Merged | Passing Run | Merge To Live | Runs Cancelled | Runs Waiting At Most | World Hub Opened To Merged |',
    '| --- | --- | --- | --- | --- | --- | --- |',
    ...rows.map(line),
    '',
    '**This week against the week before (median minutes):**',
    '',
    ...compared.map(({ name, now, before, state }) =>
      state
        ? `- ${name}: ${now}, was ${before}${state === 'worse' ? '. **Slower.**' : ''}`
        : `- ${name}: not enough days yet`
    ),
    '',
    'A slower week pages the production alerts once (`PipelineIsSlower`) and closes itself. This issue stays open.',
  ].join('\n');
}

/** The next text and memory of the issue. */
export function addLines(state, { measured, waiting, now }) {
  const rows = [...(state?.rows ?? []), ...measured]
    .sort((a, b) => (a.day < b.day ? 1 : -1))
    .slice(0, DAYS_KEPT);
  const today = dayOf(now);
  const oldest = rows.at(-1)?.day ?? today;
  const queue = Object.fromEntries(
    Object.entries({
      ...state?.queue,
      [today]: Math.max(waiting, state?.queue?.[today] ?? 0),
    }).filter(([day]) => day >= oldest || day >= dayBefore(today, 2))
  );
  return { rows, queue };
}
