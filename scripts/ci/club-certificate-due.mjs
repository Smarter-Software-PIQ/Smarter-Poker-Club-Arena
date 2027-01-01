#!/usr/bin/env node
/**
 * IS THE STANDALONE CLUB CERTIFICATE OWED NOW? (2027-01-01)
 *
 * It started after the Backup of a sealed engine update and nothing else. On
 * January 1, 2027 the 10:00 update was refused (receiver run 53159134100), so no
 * such Backup ran and the cycle went by uncertified. It is now owed once per
 * three-hourly cycle, whatever the cycle did:
 *
 *   sealed         when the Backup after that seal has ended
 *   refused        when the receiver run has ended
 *   kept serving   nothing was sent to the receiver. Owed too, unless this same
 *                  engine, app and set of migrations already passed
 *
 * WHY IT CANNOT LISTEN TO THE RECEIVER. The receiver is started with the job
 * token, and GitHub raises no workflow_run for such a run: nothing at all follows
 * 53159134100. Stage Exact Club Arena Engine Release ends several times an hour
 * (the post-cutover receipt leans on it for the same reason), so each of its ends
 * asks this question. Between December 30 and January 1 every one of 20 cycles
 * had a Stage end between 10 and 52 minutes after it.
 *
 * ONCE PER CYCLE. The run that takes a cycle leaves an artifact named after it,
 * and the question is asked by one job at a time, so the next one finds it.
 *
 * NEVER DURING A CUTOVER. Not while a receiver run is open, and not so late that
 * the certificate's own limit could reach into the next one.
 *
 * What it cannot read throws: the job goes red and the next Stage end asks again.
 * Nothing is ever taken as "already done" because it could not be read.
 *
 * Run: GH_TOKEN=... GITHUB_REPOSITORY=o/r [HEARD=<run id of the Backup that ended>] \
 *      node scripts/ci/club-certificate-due.mjs
 */
import { createHash } from 'node:crypto';
import { appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const MINUTE = 60_000;
const ZONE = 'America/Chicago';
/** The certify job's own limit (standalone-club-certification.yml). */
export const CERTIFICATE_LIMIT_MIN = 95;
/** The engine stops dealing this long before the hour. */
export const LAST_HAND_MIN = 2;
/** The receiver is asked up to 30 minutes ahead (the 19:00 of December 30: 6). Nobody asks after the break. */
export const NOBODY_CAME_MIN = 10;
/** Stage may reserve a cycle this early, so no receiver run of a cycle is older. */
const EARLIEST_RECEIVER_MIN = 100;
/** A sealed receiver waits for GitHub to list its Backup; give the list a little longer. */
const BACKUP_LISTED_MIN = 10;

const chicago = new Intl.DateTimeFormat('en-CA', {
  timeZone: ZONE,
  hourCycle: 'h23',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
});

const hourIn = (at) =>
  Object.fromEntries(chicago.formatToParts(at).map(({ type, value }) => [type, value]));
const isCycle = (at) => Number(hourIn(at).hour) % 3 === 1;

/**
 * The newest scheduled cycle at or before this moment (01, 04, ... 22 in Chicago),
 * and the latest start whose own limit ends before the next one stops the tables.
 * Hours are walked, so the two nights the clock changes need no rule of their own.
 */
export function cycleAt(now) {
  const HOUR = 60 * MINUTE;
  let start = Math.floor(now / HOUR) * HOUR;
  while (!isCycle(start)) start -= HOUR;
  // In the autumn 01:00 comes twice and is one cycle, the first.
  if (isCycle(start - HOUR)) start -= HOUR;
  let next = start + 2 * HOUR;
  while (!isCycle(next)) next += HOUR;
  const { year, month, day, hour } = hourIn(start);
  return {
    key: `${year}-${month}-${day}T${hour}`,
    start,
    last: next - (CERTIFICATE_LIMIT_MIN + LAST_HAND_MIN) * MINUTE,
  };
}

/**
 * Pure. receivers and backups are GitHub's runs, newest first or not; heard is the
 * Backup run whose end started this, which the list may still call unfinished.
 */
export function cycleState({ now, receivers, backups, heard = null }) {
  const cycle = cycleAt(now);
  const minutes = (now - cycle.start) / MINUTE;
  const wait = (reason) => ({ due: false, cycle: cycle.key, reason });
  const releases = receivers.filter((run) => run.display_title.startsWith('Engine Release '));
  if (releases.some((run) => run.status !== 'completed'))
    return wait('an engine update is in progress');
  if (now > cycle.last)
    return wait(`it is ${Math.floor(minutes)} minutes after the cycle, too near the next one`);
  const own = releases
    .filter((run) => Date.parse(run.created_at) >= cycle.start - EARLIEST_RECEIVER_MIN * MINUTE)
    // The one before may have ended late, but it was asked before its own hour.
    .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at))[0];
  if (!own)
    return minutes < NOBODY_CAME_MIN
      ? wait('the cycle may still be asked for')
      : { due: true, cycle: cycle.key, outcome: 'kept-serving' };
  const backup = backups.find((run) =>
    run.display_title.startsWith(`Backup after seal ${own.id}-`)
  );
  if (backup && backup.status !== 'completed' && String(backup.id) !== String(heard))
    return wait('the Backup after the seal is still running');
  if (
    !backup &&
    own.conclusion === 'success' &&
    now - Date.parse(own.updated_at) < BACKUP_LISTED_MIN * MINUTE
  )
    return wait('the Backup after the seal is not listed yet');
  return { due: true, cycle: cycle.key, outcome: backup ? 'sealed' : own.conclusion };
}

export const cycleArtifact = (cycle) => `standalone-club-cycle-${cycle}`;
/** What production is made of, as one short name: a pass is a pass of exactly this. */
export const passedArtifact = (parts) =>
  `standalone-club-passed-${createHash('sha256').update(parts.join(' ')).digest('hex').slice(0, 32)}`;

/** The newest artifact of this name that a run of this repository's main left, or null. */
export function left({ artifacts }) {
  if (!Array.isArray(artifacts)) throw new Error('the artifact list could not be read');
  return (
    artifacts.find(
      ({ expired, workflow_run: run }) =>
        !expired && run?.head_branch === 'main' && run.head_repository_id === run.repository_id
    ) ?? null
  );
}

/** Whether to start, asked of GitHub and of production. */
export async function decide({ now, heard, api, production }) {
  const runs = async (file) => {
    const { workflow_runs: list } = await api(`actions/workflows/${file}/runs?per_page=30`);
    if (!Array.isArray(list)) throw new Error(`the runs of ${file} could not be read`);
    return list;
  };
  const state = cycleState({
    now,
    heard,
    receivers: await runs('auto-deploy-hetzner.yml'),
    backups: (
      await api('actions/workflows/backup-engine.yml/runs?event=repository_dispatch&per_page=30')
    ).workflow_runs,
  });
  if (!state.due) return state;
  const named = async (name) => left(await api(`actions/artifacts?name=${name}&per_page=20`));
  const taken = await named(cycleArtifact(state.cycle));
  if (taken)
    return { ...state, due: false, reason: `run ${taken.workflow_run.id} has this cycle already` };
  // Production that cannot be named was never certified as this one.
  const passed = await production().then(passedArtifact, () => '');
  if (state.outcome === 'kept-serving' && passed && (await named(passed)))
    return { ...state, due: false, reason: 'the same engine, app and migrations passed already' };
  return { ...state, passed, last: Math.floor(cycleAt(now).last / 1000) };
}

async function main() {
  const { GH_TOKEN, GITHUB_REPOSITORY: repo, HEARD } = process.env;
  const json = async (url, headers = {}) => {
    const answer = await fetch(url, { headers, signal: AbortSignal.timeout(20_000) });
    if (!answer.ok) throw new Error(`${answer.status} for ${url}`);
    return answer.json();
  };
  const api = (path) =>
    json(`https://api.github.com/repos/${repo}/${path}`, {
      Authorization: `Bearer ${GH_TOKEN}`,
      Accept: 'application/vnd.github+json',
    });
  const production = async () => {
    const parts = [
      (await json('https://engine.smarter.poker/health')).releaseSha,
      (await json('https://ca-static.smarter.poker/build-info.json')).ca_sha,
      (await api('contents/supabase?ref=main')).find(({ name }) => name === 'migrations')?.sha,
    ];
    if (!parts.every((part) => /^[0-9a-f]{40}$/.test(part ?? '')))
      throw new Error('production could not be named');
    return parts;
  };
  const answer = await decide({ now: Date.now(), heard: HEARD, api, production });
  const said = `${answer.cycle}: ${answer.due ? `the certificate starts (${answer.outcome})` : `nothing starts, ${answer.reason}`}`;
  console.log(said);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${said}\n`);
  if (process.env.GITHUB_OUTPUT)
    appendFileSync(
      process.env.GITHUB_OUTPUT,
      `due=${answer.due}\ncycle=${cycleArtifact(answer.cycle)}\npassed=${answer.passed ?? ''}\nlast=${answer.last ?? ''}\n`
    );
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
