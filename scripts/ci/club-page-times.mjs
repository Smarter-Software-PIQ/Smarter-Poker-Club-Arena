#!/usr/bin/env node
/**
 * WHAT EVERY LOOK AT THE CLUB PAGES FOUND, AND WHICH PAGE HAS BECOME SLOW (2027-01-01)
 *
 * club-pages-after-publish.yml opens the pages in two browsers, each in its own
 * job. This is the one job behind them: it puts their findings together, compares
 * each page's time with its own past, and its result is the run's result.
 *
 * WHERE THE TIMES ARE KEPT. In one small artifact on main, as the loss card
 * certificate keeps its last verdict. Each run reads the newest, adds its own
 * times, and leaves the next.
 *
 * WHAT COUNTS AS SLOW. Twice the page's own median and five seconds more, in two
 * runs in a row. Measured on the 19 finished runs of January 1, 2027, by the
 * times in their logs: the worst page of any run took 1.97 times its median and
 * 4.7 seconds more (Diamond Crash, run 53122503091), or 7.2 seconds more at 1.7
 * times (Donkey Cross, the same run). Of 2,807 openings none was over both marks
 * once, so a busy runner has to be worse than any seen, twice, on one page.
 *
 * Times that cannot be read are "could not tell": the run is neither a pass nor a
 * failure, and the kept times are left as they are rather than started again.
 *
 * Run: GH_TOKEN=... GITHUB_REPOSITORY=o/r RUN_ID=... LOOKS=success VISITS_DIR=dir \
 *      node scripts/ci/club-page-times.mjs
 */
import { execFileSync } from 'node:child_process';
import { appendFileSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

export const TIMES_ARTIFACT = 'club-page-times';
export const TIMES_FILE = 'club-page-times.json';
/** The jobs that look, by the browser each one opens. */
export const BROWSERS = Object.freeze(['chromium', 'webkit']);
export const SLOW_TIMES = 2;
export const SLOW_MORE_MS = 5000;
/** Fewer earlier times than this are no habit yet. */
export const ENOUGH = 5;
const COMPARED = 10;
const KEPT = 20;

const median = (list) => {
  const sorted = [...list].sort((a, b) => a - b);
  const half = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[half] : (sorted[half - 1] + sorted[half]) / 2;
};

/** Pages that were slow in the last two runs, against what they took before both. */
export function slowPages(runs) {
  const [before, last] = runs.slice(-2);
  if (!last || !before) return [];
  return Object.entries(last.ms).flatMap(([page, now]) => {
    const past = runs
      .slice(0, -2)
      .map(({ ms }) => ms[page])
      .filter(Number.isFinite)
      .slice(-COMPARED);
    if (past.length < ENOUGH) return [];
    const usual = median(past);
    const slow = (ms) => ms > usual * SLOW_TIMES && ms - usual > SLOW_MORE_MS;
    return slow(now) && slow(before.ms[page])
      ? [{ page, usual, before: before.ms[page], now }]
      : [];
  });
}

/** The kept runs with this one added, or itself again when a run is repeated. */
export const withRun = (runs, run) => [...runs.filter(({ id }) => id !== run.id), run].slice(-KEPT);

export function readTimes(raw) {
  const { runs } = JSON.parse(raw);
  const sound = (run) =>
    run?.id && run.ms && Object.values(run.ms).every((ms) => Number.isFinite(ms) && ms >= 0);
  if (!Array.isArray(runs) || !runs.every(sound)) throw new Error('the kept times are malformed');
  return runs;
}

/**
 * The run's result. looks is what GitHub says of the jobs that looked together;
 * runs is every kept run with this one, or null when they could not be read.
 */
export function conclude({ visits, looks, runs }) {
  const seconds = (ms) => `${(ms / 1000).toFixed(1)}s`;
  const faults = visits.flatMap(({ conclusion, text }) => (conclusion === 'failure' ? [text] : []));
  const silent = BROWSERS.filter((browser) => !visits.some((visit) => visit.browser === browser));
  // A look that failed before it could say why is a failure. One a newer publish replaced is not.
  if (!faults.length && looks === 'failure')
    faults.push(`the look in ${silent.join(' and ') || 'one browser'} failed and left no answer`);
  const slow = runs ? slowPages(runs) : [];
  if (slow.length)
    faults.push(
      `${slow.length} club pages have become slow: ${slow
        .map(
          ({ page, usual, before, now }) =>
            `${page} took ${seconds(before)} and then ${seconds(now)}, usually ${seconds(usual)}`
        )
        .join(' | ')}`
    );
  if (faults.length) return { conclusion: 'failure', slow: slow.length > 0, text: faults };
  const open = [
    ...visits.filter(({ conclusion }) => conclusion !== 'success').map(({ text }) => text),
    ...silent.map((browser) => `the look in ${browser} did not finish`),
    ...(runs ? [] : ['the times of earlier runs could not be read']),
  ];
  return open.length
    ? { conclusion: 'unknown', slow: false, text: open }
    : { conclusion: 'success', slow: false, text: visits.map(({ text }) => text) };
}

/** The runs kept so far: none when there is no such artifact, null when it cannot be read. */
export function keptRuns({ list, unpack }) {
  try {
    const { artifacts } = list();
    if (!Array.isArray(artifacts)) return null;
    const [newest] = artifacts
      .filter(({ expired, workflow_run: run }) => !expired && run?.head_branch === 'main')
      .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
    return newest ? readTimes(unpack(newest.id)) : [];
  } catch (error) {
    console.log(`The earlier times could not be read: ${String(error.message).split('\n')[0]}`);
    return null;
  }
}

function main() {
  const { GITHUB_REPOSITORY: repo, RUN_ID, LOOKS, VISITS_DIR } = process.env;
  const visits = readdirSync(VISITS_DIR, { recursive: true })
    .filter((name) => /(^|\/)visit-\w+\.json$/.test(name))
    .map((name) => JSON.parse(readFileSync(join(VISITS_DIR, name), 'utf8')));
  const gh = (path) =>
    execFileSync('gh', ['api', `repos/${repo}/${path}`], {
      timeout: 60_000,
      maxBuffer: 16 * 1024 * 1024,
    });
  const kept = keptRuns({
    list: () => JSON.parse(gh(`actions/artifacts?name=${TIMES_ARTIFACT}&per_page=30`)),
    unpack: (id) => {
      const zip = join(mkdtempSync(join(tmpdir(), 'club-page-times-')), 'times.zip');
      writeFileSync(zip, gh(`actions/artifacts/${id}/zip`));
      return execFileSync('unzip', ['-p', zip, TIMES_FILE], { encoding: 'utf8' });
    },
  });
  const ms = Object.assign({}, ...visits.map((visit) => visit.ms));
  const measured = Object.keys(ms).length > 0;
  // A run that timed nothing is not one of two in a row.
  const runs =
    kept && (measured ? withRun(kept, { id: RUN_ID, at: new Date().toISOString(), ms }) : kept);
  const { conclusion, slow, text } = conclude({
    visits,
    looks: LOOKS,
    runs: kept && (measured ? runs : []),
  });
  if (runs && measured) writeFileSync(TIMES_FILE, JSON.stringify({ runs }));
  const habit = (kept ?? []).filter((run) => Object.keys(ms).some((page) => page in run.ms));
  const lines = [
    ...text,
    `${Object.keys(ms).length} times taken; ${kept ? `${habit.length} earlier runs to compare with` : 'could not tell whether a page became slow'}` +
      (kept && habit.length <= ENOUGH ? `, too few to judge (${ENOUGH + 1} are needed)` : ''),
  ];
  if (conclusion === 'failure')
    for (const line of text) console.log(`::error title=Club pages::${line.slice(0, 1800)}`);
  console.log(`CLUB_PAGES ${conclusion.toUpperCase()}: ${lines.join('\n')}`);
  for (const [page, took] of Object.entries(ms)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 10))
    console.log(`  ${(took / 1000).toFixed(1)}s ${page}`);
  if (process.env.GITHUB_STEP_SUMMARY)
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${lines.join('\n\n')}\n`);
  if (process.env.GITHUB_OUTPUT)
    appendFileSync(
      process.env.GITHUB_OUTPUT,
      `conclusion=${conclusion}\nslow=${slow}\nkeep=${Boolean(runs && measured)}\n`
    );
  if (conclusion === 'failure') process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
