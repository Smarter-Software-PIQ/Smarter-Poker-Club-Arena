/**
 * The client never goes live with terms the live database refuses (2026-12-24).
 *
 * On December 23 (40 minutes) and December 24 (from 10:24Z) the published client
 * sent a terms revision whose migration was merged but not installed, so nobody
 * could accept the terms and nobody new could enter Club Arena. The law
 * tests/a-terms-change-never-locks-players-out.law.test.ts compares the client
 * with the migration FILES, so a merged file that never installed passes it.
 *
 * This asks the live function itself, before the origin is touched:
 * fn_ca_accept_terms_revision checks the revision first, then locks the profile.
 * Inside BEGIN READ ONLY that lock is refused (25006), so an accepted revision
 * can never write. Three answers, never two (CLAUDE.md 10.86):
 *
 *   accepted  the function got past its revision check
 *   refused   22023 current_terms_revision_required
 *   unknown   anything else; the publication is refused, as for a refusal
 *
 * A refused or unknown answer opens one Production Alerts row per revision, and
 * the next admitted publication resolves it.
 */
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

export const FLEET_TASK_ID = '01a09b86-5ba8-7290-8657-1041f13dd3ca';
export const ALERT_SOURCE = 'club-arena.client-publication';
export const ALERT_NAME = 'ClientPublicationTermsRefused';
const NOBODY = '00000000-0000-0000-0000-000000000000';

/** The one revision this client sends, from the source it was built from. */
export function clientRevision(source) {
  const found = [...source.matchAll(/^export const TERMS_REVISION = '([^']*)';$/gm)];
  if (found.length !== 1 || !/^\d{4}-\d{2}-\d{2}-[0-9a-f]{16}$/.test(found[0][1])) {
    throw new Error('the client source does not name exactly one terms revision');
  }
  return found[0][1];
}

export async function askLiveDatabase(client, revision) {
  await client.query('BEGIN READ ONLY');
  try {
    await client.query("SET LOCAL statement_timeout='5s'; SET LOCAL lock_timeout='500ms'");
    await client.query(`SELECT set_config('request.jwt.claims', '{"role":"service_role"}', true)`);
    try {
      await client.query('SELECT public.fn_ca_accept_terms_revision($1::uuid, $2::text)', [
        NOBODY,
        revision,
      ]);
    } catch (error) {
      if (error.code === '22023' && error.message === 'current_terms_revision_required') {
        return 'refused';
      }
      // Past the revision check: the read-only transaction stopped the profile lock.
      if (error.code === '25006' && /FOR NO KEY UPDATE/.test(error.message)) return 'accepted';
      if (error.code === 'P0002' && error.message === 'terms_acceptance_profile_missing') {
        return 'accepted';
      }
    }
    return 'unknown';
  } finally {
    await client.query('ROLLBACK');
  }
}

/** Opens this revision's alert, or resolves every open one once a client is admitted. */
export async function recordAnswer(client, answer, revision, run) {
  const record = (key, status, severity, payload) =>
    client.query('SELECT public.fn_record_operational_alert($1,$2,$3,$4,$5,$6::jsonb)', [
      ALERT_SOURCE,
      key,
      ALERT_NAME,
      status,
      severity,
      JSON.stringify({
        target_task_id: FLEET_TASK_ID,
        terms_revision: revision,
        ...run,
        ...payload,
      }),
    ]);
  if (answer !== 'accepted') {
    const summary =
      answer === 'refused'
        ? `Client publication stopped: the live database refuses terms revision ${revision}`
        : `Client publication stopped: could not tell whether the live database accepts terms revision ${revision}`;
    await record(`terms:${revision}`, 'firing', 'critical', { answer, summary });
    return;
  }
  const { rows } = await client.query(
    `SELECT event_key FROM public.operational_alert_events
      WHERE source = $1 AND alertname = $2 AND status = 'firing'`,
    [ALERT_SOURCE, ALERT_NAME]
  );
  for (const row of rows) {
    await record(row.event_key, 'resolved', 'info', {
      resolved_at: new Date().toISOString(),
      summary: `A client whose terms the live database accepts (${revision}) was admitted`,
    });
  }
}

export function connectionOptions(databaseUrl, ca) {
  const connection = new URL(databaseUrl);
  const project = 'kuklfnapbkmacvwxktbh';
  if (
    !['postgres:', 'postgresql:'].includes(connection.protocol) ||
    !(
      connection.hostname === `db.${project}.supabase.co` ||
      (connection.hostname.endsWith('.pooler.supabase.com') &&
        decodeURIComponent(connection.username) === `postgres.${project}`)
    ) ||
    connection.pathname !== '/postgres' ||
    ['sslcert', 'sslkey'].some((key) => connection.searchParams.has(key))
  ) {
    throw new Error('unproved production database');
  }
  for (const key of ['sslmode', 'ssl', 'sslrootcert']) connection.searchParams.delete(key);
  return {
    connectionString: connection.toString(),
    ssl: { rejectUnauthorized: true, ca },
    connectionTimeoutMillis: 5000,
    query_timeout: 6000,
    statement_timeout: 5000,
    application_name: 'terms-revision-publication',
  };
}

async function main() {
  let client;
  let revision;
  let answer = 'unknown';
  // Keep failures credential-free: pg errors can include connection details.
  try {
    revision = clientRevision(
      readFileSync(new URL('../../src/components/legal/legalDates.ts', import.meta.url), 'utf8')
    );
    const require = createRequire(new URL('../../server/package.json', import.meta.url));
    const { Client } = require('pg');
    const ca = readFileSync(
      new URL('./certificates/supabase-prod-ca-2021.crt', import.meta.url),
      'utf8'
    );
    client = new Client(connectionOptions(process.env.DATABASE_URL, ca));
    client.on('error', () => {});
    await client.connect();
    answer = await askLiveDatabase(client, revision);
  } catch {
    answer = 'unknown';
  }

  if (answer === 'accepted') {
    console.log(
      `The live database accepts terms revision ${revision}; client publication admitted.`
    );
  } else {
    process.exitCode = 1;
    console.error(
      answer === 'refused'
        ? `::error::The live database refuses terms revision ${revision}, so nobody could accept the terms on this client. The published client is unchanged. Install the migration that accepts the revision, then publish again.`
        : `::error::Could not tell whether the live database accepts terms revision ${revision ?? '(unreadable)'}. The published client is unchanged.`
    );
  }

  // The alert never changes the verdict above.
  try {
    await recordAnswer(client, answer, revision ?? 'unreadable', {
      head_sha: process.env.HEAD_SHA || null,
      run_url: process.env.RUN_URL || null,
    });
  } catch {
    console.error('::warning::The terms verdict could not be written to Production Alerts.');
  }
  await client?.end().catch(() => {});
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) await main();
