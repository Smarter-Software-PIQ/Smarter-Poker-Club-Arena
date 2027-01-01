/**
 * Which client to put back, whether the live database accepts it, and the record
 * of who did it and why (2026-12-25; docs/runbooks/players-locked-out.md).
 *
 * On 2026-12-24 a bad client locked players out for 3 h 48 min. Going back was
 * not possible: the publisher accepts only current main, and refuses a release
 * older than the one served. The undo-client job of the one publisher now serves
 * again a release the origin still holds, after this file has asked the live
 * database about that exact release:
 *
 *   terms     its own terms revision, through the publisher's terms gate;
 *   contract  no function or table its files call may have been taken away since
 *             it was built, nor a signed-in player's right to run one.
 *
 *   node client-undo.mjs choose <inspect.json> <decision.json>
 *   node client-undo.mjs record <decision.json> opened|done|cancelled|rehearsed
 */
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import {
  FLEET_TASK_ID,
  askLiveDatabase,
  connectionOptions,
} from './check-terms-revision-publication.mjs';

export const UNDO_SOURCE = 'club-arena.client-undo';
export const UNDO_ALERT = 'ClubArenaClientUndone';
const SHA = /^[0-9a-f]{40}$/;

/** The request, exactly as the operator sent it. Refuses anything unclear. */
export function readRequest(payload) {
  const {
    undo_to: to,
    undo_from: from = null,
    undo_by: by,
    undo_reason: reason,
    undo_mode: mode,
  } = payload || {};
  if (mode !== 'apply' && mode !== 'rehearse') throw new Error('undo_mode is apply or rehearse');
  if (to !== 'last-good' && !SHA.test(to || ''))
    throw new Error('undo_to is last-good or one full SHA');
  if (from !== null && !SHA.test(from))
    throw new Error('undo_from is the full SHA of the client players had when this was asked');
  for (const [name, value, least] of [
    ['undo_by', by, 3],
    ['undo_reason', reason, 10],
  ])
    if (
      typeof value !== 'string' ||
      value.trim().length < least ||
      value.length > 300 ||
      /[\r\n]/.test(value)
    )
      throw new Error(`${name} is one line that says ${name === 'undo_by' ? 'who' : 'why'}`);
  return { to, from, by: by.trim(), reason: reason.trim(), mode };
}

/**
 * Retained releases older than the client the undo is about, newest first; or the one named.
 *
 * An undo waits its turn behind a publication that is already going out. Until 2026-12-30 it then took the
 * newest release older than the one that had just gone out, and that was the very client players were locked out
 * of. `bad` is the client they had when the operator asked, so everything from it on is passed over.
 */
export function candidates(inspected, to, bad = null) {
  const held = (sha) => inspected.releases.find((r) => r.sha === sha);
  const served = held(inspected.current);
  if (!served) throw new Error('the origin does not describe the release it serves');
  const about = bad ? held(bad) : served;
  if (!about) throw new Error(`the origin no longer holds ${bad}, the client this undo is about`);
  if (served.built_at < about.built_at)
    throw new Error(`players already have an older client than ${bad}, which this undo is about`);
  const before = to === 'last-good' ? about : served;
  const older = inspected.releases
    .filter((r) => r.sha !== served.sha && r.built_at < before.built_at)
    .sort((a, b) => (a.built_at < b.built_at ? 1 : -1));
  const chosen = to === 'last-good' ? older : older.filter((r) => r.sha === to);
  if (chosen.length === 0)
    throw new Error(
      to === 'last-good'
        ? `the origin holds no release older than ${bad ? about.sha : 'the one it serves'}`
        : `the origin holds no older release ${to}`
    );
  return { served, older: chosen };
}

/**
 * Names this release calls that the live database no longer answers. A name it
 * already lacked while the release was live (an old name kept as a fallback) is
 * not counted: no migration since the release drops, renames or closes it.
 */
export async function missingFromDatabase(client, release) {
  const { rows } = await client.query(
    `WITH gone AS (
       SELECT 'function' AS kind, n FROM unnest($1::text[]) n
        WHERE NOT EXISTS (SELECT 1 FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname = n
                           AND (has_function_privilege('authenticated', p.oid, 'EXECUTE') OR has_function_privilege('anon', p.oid, 'EXECUTE')))
       UNION ALL
       SELECT 'table', n FROM unnest($2::text[]) n WHERE to_regclass(format('public.%I', n)) IS NULL),
     lately AS MATERIALIZED (SELECT array_to_string(statements, ' ') AS sql FROM supabase_migrations.schema_migrations WHERE version >= $3)
     SELECT kind || ' ' || n AS missing FROM gone
      WHERE EXISTS (SELECT 1 FROM lately WHERE lately.sql ~* ('\\m(drop|alter|revoke)\\s+\\w+[^;]*\\m' || n || '\\M'))`,
    [release.rpcs, release.tables, since(release.built_at)]
  );
  return rows.map((row) => row.missing);
}

/** An hour of slack: a migration can install just before the release that needs it. */
const since = (builtAt) =>
  new Date(Date.parse(builtAt) - 3_600_000).toISOString().replace(/\D/g, '').slice(0, 14);

/** The first candidate the live database accepts, with why the newer ones were not. */
export async function choose(client, inspected, to, bad = null) {
  const { served, older } = candidates(inspected, to, bad);
  const refused = [];
  for (const release of older) {
    const problems = [];
    if (release.terms.length !== 1) problems.push(`names ${release.terms.length} terms revisions`);
    else {
      const answer = await askLiveDatabase(client, release.terms[0]);
      if (answer !== 'accepted') problems.push(`terms ${release.terms[0]} ${answer}`);
    }
    if (release.rpcs.length < 20)
      problems.push(`its database calls could not be read (${release.rpcs.length} found)`);
    problems.push(...(await missingFromDatabase(client, release)));
    if (problems.length === 0)
      return { from: served.sha, to: release.sha, terms: release.terms[0], refused };
    refused.push({ sha: release.sha, problems: problems.slice(0, 20) });
  }
  const error = new Error('no retained release is accepted by the live database');
  error.refused = refused;
  throw error;
}

/** Opened before the swap, so a publication cannot slip in between. */
export function recordFor(decision, state, run) {
  const { from, to, by, reason } = decision;
  const base = {
    target_task_id: FLEET_TASK_ID,
    head_sha: from,
    restored_sha: to,
    undone_by: by,
    reason,
    ...run,
  };
  const short = (sha) => sha.slice(0, 10);
  if (state === 'rehearsed')
    return [
      `rehearsal:${run.run_id}`,
      'info',
      'info',
      {
        ...base,
        summary: `Client undo rehearsed: ${short(from)} to ${short(to)}. Players were not changed.`,
      },
    ];
  const key = `undo:${from}`;
  if (state === 'cancelled')
    return [
      `${key}:resolved`,
      'resolved',
      'critical',
      {
        ...base,
        resolves: key,
        summary: `Client undo did not happen; players still have ${short(from)}`,
      },
    ];
  return [
    key,
    'firing',
    'critical',
    {
      ...base,
      summary: `Players were put back on client ${short(to)} from ${short(from)} by ${by}: ${reason}. Publishing is held until a client that names its fix in ops/live-check-fixes.json (lane client-undo).`,
    },
  ];
}

async function connect() {
  const { Client } = createRequire(new URL('../../server/package.json', import.meta.url))('pg');
  const ca = readFileSync(
    new URL('./certificates/supabase-prod-ca-2021.crt', import.meta.url),
    'utf8'
  );
  const client = new Client(connectionOptions(process.env.DATABASE_URL, ca));
  client.on('error', () => {});
  await client.connect();
  return client;
}

async function main([command, first, second]) {
  let client;
  try {
    client = await connect();
  } catch {
    // Credential-free on purpose: pg errors can include connection details.
    console.error(
      '::error::The live database could not be asked. Nothing was changed; run the undo again.'
    );
    process.exitCode = 1;
    return;
  }
  try {
    if (command === 'choose') {
      const request = readRequest(JSON.parse(process.env.UNDO_PAYLOAD || '{}'));
      const decision = {
        ...request,
        ...(await choose(
          client,
          JSON.parse(readFileSync(first, 'utf8')),
          request.to,
          request.from
        )),
      };
      if (request.from && request.from !== decision.from)
        console.log(
          `players had ${request.from.slice(0, 10)} when this was asked and have ${decision.from.slice(0, 10)} now; going back past both`
        );
      writeFileSync(second, JSON.stringify(decision));
      for (const r of decision.refused)
        console.log(`passed over ${r.sha.slice(0, 10)}: ${r.problems.join('; ')}`);
      console.log(`the live database accepts ${decision.to} (terms ${decision.terms})`);
      if (process.env.GITHUB_OUTPUT)
        appendFileSync(
          process.env.GITHUB_OUTPUT,
          `from=${decision.from}\nto=${decision.to}\nmode=${decision.mode}\n`
        );
      return;
    }
    if (command === 'record') {
      const decision = JSON.parse(readFileSync(first, 'utf8'));
      const run = { run_id: process.env.GITHUB_RUN_ID, run_url: process.env.RUN_URL };
      const [key, status, severity, payload] = recordFor(decision, second, run);
      await client.query('SELECT public.fn_record_operational_alert($1,$2,$3,$4,$5,$6::jsonb)', [
        UNDO_SOURCE,
        key,
        UNDO_ALERT,
        status,
        severity,
        JSON.stringify(payload),
      ]);
      console.log(`recorded: ${payload.summary}`);
      return;
    }
    throw new Error(`unknown command ${command}`);
  } catch (error) {
    for (const r of error.refused || [])
      console.error(`refused ${r.sha.slice(0, 10)}: ${r.problems.join('; ')}`);
    console.error(
      `::error::${error.message}. ${command === 'choose' ? 'Players were not changed.' : ''}`
    );
    process.exitCode = 1;
  } finally {
    await client.end().catch(() => {});
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1])
  await main(process.argv.slice(2));
