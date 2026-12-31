#!/usr/bin/env node
/**
 * IS THE CLIENT UNDO STILL PRACTISED? (2026-12-31)
 *
 * The undo of a bad client is used once in months and matters only that day. #15273
 * gave it a drill on a throwaway origin (docs/ops/undo-a-client-release.md). The hourly
 * production integrity audit now runs that drill once in each Chicago month.
 *
 * WHEN: the first hour of a month without a pass, and again a day after a failure. It
 * asks "has this month passed?", never "is it the 1st?", so a missed run loses nothing.
 *
 * WHAT IT CANNOT DO: the drill job holds no secret, no environment and a token that
 * only reads code, and it runs with no network but its own loopback. There is no path
 * from it to the live origin or to a release.
 *
 *   node scripts/ci/undo-practice.mjs prove <vitest.json>   exit 0 only when the drill itself ran and passed
 *   node scripts/ci/undo-practice.mjs record                DRILL=<job result>, RUN_URL: writes the issue
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { issueRequest, readIssue, stateOf, writeIssue } from './lib/one-issue.mjs';
import { dayOf } from './speed-line.mjs';

export const LABEL = 'undo-practice';
export const TITLE = 'The undo of a bad client has not passed its practice';
export const TOO_LONG_MS = 35 * 24 * 3_600_000;
const TRY_AGAIN_MS = 20 * 3_600_000;
const monthOf = (ms) => dayOf(ms).slice(0, 7);
const at = (instant) => Date.parse(instant ?? '');

/** `state`: { passed_at, tried_at } of the last pass and the last try, or null before the first. */
export function isDue(state, now) {
  if (state?.passed_at && monthOf(at(state.passed_at)) === monthOf(now)) return false;
  return !(now - at(state?.tried_at) < TRY_AGAIN_MS);
}
/** Too long since a pass. Before the first pass the clock starts at the first try. */
export const isOverdue = (state, now) =>
  Boolean(state) && now - at(state.passed_at ?? state.first_try_at) > TOO_LONG_MS;

/** A drill that was skipped, renamed away or never started did not pass. */
export function drillPassed(report) {
  const drills = (report?.testResults ?? [])
    .flatMap((file) => file.assertionResults ?? [])
    .filter((test) => test.ancestorTitles?.includes('the drill'));
  return drills.length > 0 && drills.every((test) => test.status === 'passed');
}

const when = (instant) =>
  instant
    ? new Date(instant).toLocaleString('en-US', {
        timeZone: 'America/Chicago',
        dateStyle: 'long',
        timeStyle: 'short',
      }) + ' Chicago'
    : 'never';

export function practiceBody(state, failing) {
  return [
    failing
      ? 'The practice of the client undo is not passing. If players got a bad client now, putting them back might not work.'
      : 'The practice of the client undo passed. This issue is the record; it opens when a practice fails or 35 days pass without one.',
    '',
    `- Last pass: ${when(state.passed_at)}${state.passed_url ? ` ([run](${state.passed_url}))` : ''}`,
    `- Last try: ${when(state.tried_at)}${state.tried_url ? ` ([run](${state.tried_url}))` : ''}`,
    '',
    'The drill is `tests/a-bad-client-is-undone-while-others-publish.law.test.ts`, on a throwaway origin with no network. Repair what it names; the next hourly audit a day later tries again and closes this. The procedure: `docs/ops/undo-a-client-release.md`.',
  ].join('\n');
}

export async function record(request, { passed, url, now }) {
  const issue = await readIssue(request, LABEL);
  const before = stateOf(issue) ?? {};
  const instant = new Date(now).toISOString();
  const state = {
    ...before,
    first_try_at: before.first_try_at ?? instant,
    tried_at: instant,
    tried_url: url,
    ...(passed ? { passed_at: instant, passed_url: url } : {}),
  };
  const body = practiceBody(state, !passed);
  return writeIssue(request, { label: LABEL, issue, title: TITLE, body, state, open: !passed });
}

async function main([command, file]) {
  if (command === 'prove') {
    const passed = drillPassed(JSON.parse(readFileSync(file, 'utf8')));
    console.log(passed ? 'the drill ran and passed' : 'THE DRILL DID NOT PASS (or did not run)');
    return passed;
  }
  if (command !== 'record') throw new Error('usage: undo-practice.mjs prove <file> | record');
  const { GITHUB_REPOSITORY: repo, DRILL: result, RUN_URL: url } = process.env;
  if (!repo || !result || !url) throw new Error('GITHUB_REPOSITORY, DRILL or RUN_URL is missing');
  const passed = result === 'success';
  console.log(await record(issueRequest(repo), { passed, url, now: Date.now() }));
  return true;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main(process.argv.slice(2)).then(
    (fine) => {
      if (!fine) process.exitCode = 1;
    },
    (error) => {
      console.log(`COULD NOT TELL: ${String(error?.stderr || error?.message || error).trim()}`);
      process.exitCode = 3;
    }
  );
}
