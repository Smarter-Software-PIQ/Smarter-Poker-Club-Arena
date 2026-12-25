/**
 * The next client publication waits while players cannot get in (2026-12-24).
 *
 * Post-Deploy E2E records one alert per lane when sign-in, registration or the
 * cashier fails for players on the live client (classify-live-entry-checks.mjs).
 * While that alert is open, publishing more unrelated work on top hides the
 * cause and widens what has to be undone, so the origin is not touched.
 *
 * A HOLD MUST NEVER BLOCK ITS OWN CURE. It ends in any of three ways:
 *
 *   1. The fix publishes through it. The fixing pull request adds an entry for
 *      the lane to ops/live-check-fixes.json. A target is admitted when its
 *      list holds an entry for the lane that EVERY release the alert failed on
 *      did not have. If the check still fails on the fixed release, that
 *      release has the entry too, so the hold returns until a new fix names
 *      itself: the entry opens the door for one attempt, not for ever.
 *   2. The check passes again on the failing release or a later one (for
 *      example after a database repair): the verdict recorder resolves it.
 *   3. The alert is closed in Production Alerts as fixed or historical.
 *
 * Three answers, never two (CLAUDE.md 10.86): an alert store or a release that
 * cannot be read refuses the publication, as the terms gate beside it does.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { connectionOptions } from './check-terms-revision-publication.mjs';

export const SOURCE = 'club-arena.post-deploy-e2e';
export const ALERTS = Object.freeze({
  'sign-in': 'LiveSignInCheckFailing',
  registration: 'LiveRegistrationCheckFailing',
  cashier: 'LiveCashierCheckFailing',
});
export const FIXES_FILE = 'ops/live-check-fixes.json';
const SHA = /^[0-9a-f]{40}$/;
const CLOSED = ['verified_fixed', 'historical'];

/** The ids of every fix a release's list names for one lane. */
export function fixesFor(source, lane) {
  const list = JSON.parse(source)?.fixes;
  if (!Array.isArray(list)) throw new Error(`${FIXES_FILE} has no fixes list`);
  const ids = new Set();
  for (const fix of list) {
    if (
      !ALERTS[fix?.lane] ||
      !/^[a-z0-9-]{3,80}$/.test(fix.id || '') ||
      !String(fix.fixes || '').trim()
    )
      throw new Error(`${FIXES_FILE} has an entry without a known lane, an id and what it fixes`);
    if (ids.has(fix.id)) throw new Error(`${FIXES_FILE} names ${fix.id} twice`);
    ids.add(fix.id);
  }
  return new Set(list.filter((fix) => fix.lane === lane).map((fix) => fix.id));
}

/** Open episodes, each with every release it failed on. */
export async function openEpisodes(client) {
  const { rows } = await client.query(
    `SELECT e.alertname, e.event_key, e.payload->>'head_sha' AS head_sha,
            (SELECT coalesce(array_agg(DISTINCT r.payload->>'head_sha'), '{}')
               FROM public.operational_alert_events r
              WHERE r.source = e.source AND r.alertname = e.alertname AND r.status = 'info'
                AND r.payload->>'kind' = 'failed-release'
                AND r.payload->>'episode' = e.event_key) AS failed_releases
       FROM public.operational_alert_events e
      WHERE e.source = $1 AND e.alertname = ANY($2::text[]) AND e.status = 'firing'
        AND coalesce(e.investigation_status, '') <> ALL($3::text[])
        AND NOT EXISTS (SELECT 1 FROM public.operational_alert_events done
                         WHERE done.source = e.source AND done.event_key = e.event_key || ':resolved')
      ORDER BY e.id`,
    [SOURCE, Object.values(ALERTS), CLOSED]
  );
  return rows.map((row) => ({
    lane: Object.keys(ALERTS).find((lane) => ALERTS[lane] === row.alertname),
    failedReleases: [...new Set([row.head_sha, ...(row.failed_releases || [])])],
  }));
}

/**
 * mine: this target's list. listAt(sha): that release's list, or null when the
 * release predates the file; it throws when it cannot tell.
 */
export function decide(episodes, mine, listAt) {
  const held = [];
  const passing = [];
  for (const { lane, failedReleases } of episodes) {
    const known = failedReleases.filter((sha) => SHA.test(sha || ''));
    if (known.length === 0 || known.length !== failedReleases.length)
      throw new Error(`the ${lane} alert does not name every release it failed on`);
    const fresh = [...fixesFor(mine, lane)].filter((id) =>
      known.every((sha) => {
        const theirs = listAt(sha);
        return theirs === null || !fixesFor(theirs, lane).has(id);
      })
    );
    (fresh.length ? passing : held).push({ lane, failedReleases: known, fixes: fresh });
  }
  return { held, passing };
}

function readListAt(sha) {
  const repo = process.env.GITHUB_REPOSITORY;
  try {
    return execFileSync(
      'gh',
      [
        'api',
        '-H',
        'Accept: application/vnd.github.raw',
        `repos/${repo}/contents/${FIXES_FILE}?ref=${sha}`,
      ],
      { encoding: 'utf8', timeout: 15_000, stdio: ['ignore', 'pipe', 'pipe'] }
    );
  } catch (error) {
    // Only a proven absence is an answer.
    if (/HTTP 404/.test(String(error.stderr))) {
      execFileSync('gh', ['api', `repos/${repo}/commits/${sha}`, '--jq', '.sha'], {
        timeout: 15_000,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      return null;
    }
    throw new Error(`release ${sha} could not be read`);
  }
}

async function main() {
  let client;
  let verdict;
  try {
    const mine = readFileSync(new URL(`../../${FIXES_FILE}`, import.meta.url), 'utf8');
    const { Client } = createRequire(new URL('../../server/package.json', import.meta.url))('pg');
    const ca = readFileSync(
      new URL('./certificates/supabase-prod-ca-2021.crt', import.meta.url),
      'utf8'
    );
    client = new Client(connectionOptions(process.env.DATABASE_URL, ca));
    client.on('error', () => {});
    await client.connect();
    verdict = decide(await openEpisodes(client), mine, readListAt);
  } catch {
    // Credential-free on purpose: pg errors can include connection details.
    verdict = null;
  }
  await client?.end().catch(() => {});

  if (!verdict) {
    process.exitCode = 1;
    console.error(
      '::error::Could not tell whether a live entry check is failing. The published client is unchanged; publish again.'
    );
    return;
  }
  for (const { lane, fixes } of verdict.passing)
    console.log(
      `The live ${lane} check is failing and this client carries its fix (${fixes.join(', ')}); admitted.`
    );
  for (const { lane, failedReleases } of verdict.held)
    console.error(
      `::error::Held: the live ${lane} check is failing for players on ${failedReleases.map((s) => s.slice(0, 10)).join(', ')}, and this client names no fix for it. The published client is unchanged. A fix publishes by adding an entry to ${FIXES_FILE}; see PUBLISHING.md, "When a live entry check fails".`
    );
  if (verdict.held.length) process.exitCode = 1;
  else if (!verdict.passing.length)
    console.log('No live entry check is failing; client publication admitted.');
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) await main();
