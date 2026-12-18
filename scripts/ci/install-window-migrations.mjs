#!/usr/bin/env node
/**
 * ===========================================================================
 *  INSTALL THE QUEUED DAILY-MAINTENANCE MIGRATIONS INSIDE THE 04:00 BREAK
 * ===========================================================================
 *
 * Read maintenance-window-migrations.mjs first: it says why a migration may
 * declare "-- @install-window: daily-maintenance" and what the transaction it
 * is sent in carries.
 *
 * WHO RUNS THIS. Only the window-migrations job of stage-engine-release.yml,
 * on its admitted daily schedule (03:30 America/Chicago, the owner-requested
 * daily engine preparation, CLAUDE.md section 13). It adds no schedule, sends
 * no dispatch, and publishes nothing.
 *
 * WHAT ONE RUN DOES, at most once per daily window:
 *   1. Lists the declared files on this checkout of protected main and reads
 *      schema_migrations. Declared and not recorded = queued. Nothing queued:
 *      it says so and exits 0 without waiting.
 *   2. Checks each queued file against the static window rules before waiting,
 *      so a file that can never install is named at 03:30, not at 04:00.
 *   3. Sleeps ONCE until just before today's 04:00 window, then reads the
 *      database's own window predicate every 2 s until it is open or the
 *      window can no longer admit an install (START_RESERVE before its end).
 *      That is one bounded wait for one event, not a watcher: the run ends at
 *      the window either way.
 *   4. Before each file, waits (bounded, read-only) for a moment in which no
 *      transaction older than QUIET_HOLDER_AGE_MS holds a lock the file's
 *      own lock would wait on (lockTargets, "A WINDOW INSTALL ASKS FOR ITS
 *      LOCK IN A QUIET MOMENT" in maintenance-window-migrations.mjs). It
 *      requests no lock while it waits, and sends anyway when the bound
 *      passes, so it is never worse than sending at once.
 *   5. Immediately before a file that declares "-- @locks:", and only inside
 *      the confirmed daily window (re-checked by the same statement),
 *      terminates the sessions left IDLE IN TRANSACTION that hold or queue
 *      for a conflicting lock on a declared relation (never an active query,
 *      a superuser, a Supabase or replication role, pg_cron, PostgREST or this
 *      installer), recording each in public.ca_window_install_terminations
 *      ("AN IDLE SESSION DOES NOT COST A WINDOW FILE A DAY" in
 *      maintenance-window-migrations.mjs). Never in an owner window, never for
 *      an undeclared file, never a retry.
 *   6. Sends each queued file, oldest version first, through
 *      apply-recorded-migration.mjs --maintenance-window: one transaction per
 *      file, one attempt per file. A REFUSED file (its transaction rolled
 *      back, nothing committed) is SKIPPED alone and stays queued for the
 *      next day's window; the next queued file is still sent, because every
 *      file carries its own window, lock and budget assertions. An UNKNOWN
 *      outcome stops the run at once (2026-11-07; before that the first
 *      refusal of any kind held every later file for a day).
 *
 * OUTCOMES (CLAUDE.md 10.86): 0 nothing queued or every queued file installed;
 * 1 at least one file refused (named, still queued, nothing half applied), or
 * missed, or the break never opened; 3 UNKNOWN - read schema_migrations before
 * anything else. The job summary names each file and its outcome; a red run
 * on main is read by the red-main detector in production-integrity-audit.yml
 * (CLAUDE.md 10.83).
 *
 * ORDER. Files declaring no "-- @locks:" line are sent first, oldest version
 * first; files declaring the hot relations they lock follow, grouped so that
 * files sharing a relation are adjacent and oldest first inside the group
 * (orderWindowQueue, "A WINDOW MIGRATION NAMES THE LOCK IT NEEDS" in
 * maintenance-window-migrations.mjs). A skipped file still installs a day
 * later than the files behind it. A window file that depends on an earlier
 * window file must therefore assert its prerequisite itself (and fail loudly,
 * which is a refusal) rather than assume the order held.
 */
import { readOwnerMigrationWindow, ownerWindowState } from './owner-window-migration.mjs';
import { readdirSync, readFileSync, appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  declaresMaintenanceWindow,
  validateWindowMigration,
  windowToServe,
  WINDOW_STATE_QUERY,
  START_RESERVE_SECONDS,
  lockTargets,
  QUIET_HOLDERS_QUERY,
  QUIET_HOLDER_AGE_MS,
  QUIET_POLL_MS,
  quietWaitBudgetMs,
  describeHolders,
  windowLocks,
  orderWindowQueue,
  lostRelationsFromRefusal,
  isLockTimeoutRefusal,
  lostDeclaredRelations,
  idleBlockerTargets,
  quietHoldersAreIdleOnDeclared,
  IDLE_BLOCKERS_TERMINATE_QUERY,
  IDLE_HOLDER_MIN_IDLE_MS,
  TERMINATE_WAIT_MS,
  describeTerminations,
} from './maintenance-window-migrations.mjs';
import { splitConcurrentPreamble } from './migration-concurrent-preamble.mjs';
import { supersededBy } from './check-migrations-are-live.mjs';
import { committedVersions, isHeld } from './recorded-as-this-file.mjs';
import { readMigrationCorpus } from './read-migration-corpus.mjs';

const DIR = 'supabase/migrations';
const APPLIER = fileURLToPath(new URL('./apply-recorded-migration.mjs', import.meta.url));
const args = process.argv.slice(2);
const argValue = (n) => {
  const i = args.indexOf(n);
  return i === -1 ? null : args[i + 1] || null;
};
const POLL_MS = 2000;
const LEAD_MS = 15_000;
const lines = [];
const say = (line) => {
  console.log(`[window] ${line}`);
  lines.push(line);
};
function finish(code, verdict) {
  say(`result: ${verdict}`);
  if (process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(
      process.env.GITHUB_STEP_SUMMARY,
      ['### Daily Maintenance Window Migrations', '', ...lines.map((l) => `- ${l}`), ''].join('\n')
    );
  }
  process.exit(code);
}

let ownerWindow = null;
if (args.includes('--owner-window')) {
  try {
    ownerWindow = readOwnerMigrationWindow(argValue('--owner-window'));
  } catch (e) {
    finish(1, `REFUSED - ${e.message}`);
  }
}
// A file marked "-- SUPERSEDED BY <version>" (naming a file in this tree) is
// never queued: the applier refuses it anyway, and queuing it would only wait
// for the break, fail red and hold every later file. Same parser as the applier.
const dirFiles = readdirSync(DIR);
// Census the identical sorted working-tree files with bounded independent
// reads. Final queued-file validation and install-time source reads stay fresh.
const census = await readMigrationCorpus(DIR, dirFiles
  .filter((f) => /^\d{14}_[a-z0-9_]+\.sql$/.test(f))
  .sort());
const declared = census
  .filter(({ name: f, sql }) => {
    if (!declaresMaintenanceWindow(sql)) return false;
    const by = supersededBy(sql, dirFiles);
    if (by) say(`skipped \`${f}\`: SUPERSEDED BY ${by}, never installed`);
    return !by;
  })
  .map(({ name }) => name)
  .filter((f) => !ownerWindow || ownerWindow.migrations.includes(f));
if (declared.length === 0) finish(0, 'NOTHING QUEUED (no migration declares the window)');

const CONN = process.env.DATABASE_URL;
if (!CONN) finish(3, 'UNKNOWN - DATABASE_URL is not set');
let connectionURL;
try {
  connectionURL = new URL(CONN);
} catch {
  finish(3, 'UNKNOWN - configured database connection syntax is invalid');
}
const sslRoot = argValue('--ssl-root-cert') || process.env.PGSSLROOTCERT || 'system';
const ssl = { rejectUnauthorized: true };
if (sslRoot !== 'system') {
  try {
    ssl.ca = readFileSync(sslRoot, 'utf8');
  } catch {
    finish(3, 'UNKNOWN - configured provider CA certificate is unavailable');
  }
}
for (const key of ['sslmode', 'ssl', 'sslrootcert']) connectionURL.searchParams.delete(key);
const { default: pg } = await import('pg');

async function read(sql, params = []) {
  const client = new pg.Client({
    connectionString: connectionURL.toString(),
    ssl,
    application_name: 'install-window-migrations',
    statement_timeout: 5000,
  });
  client.on('error', () => {});
  await client.connect();
  try {
    return (await client.query(sql, params)).rows;
  } finally {
    await client.end().catch(() => {});
  }
}

let queued;
try {
  const recorded = await read(
    `SELECT version, name FROM supabase_migrations.schema_migrations
      WHERE version = ANY($1::text[]) OR name = ANY($2::text[]) OR name = ANY($3::text[])`,
    [
      declared.map((f) => f.slice(0, 14)),
      declared.map((f) => f.slice(15, -4)),
      declared.map((f) => f.slice(15, -4).slice(0, 55)),
    ]
  );
  // A name row whose version is ANOTHER committed file's records that file,
  // not this one (recorded-as-this-file.mjs).
  const committed = committedVersions(readdirSync(DIR));
  queued = declared.filter((f) => !isHeld(f, recorded, committed));
} catch (e) {
  finish(3, `UNKNOWN - could not read schema_migrations: ${e.message}`);
}
if (queued.length === 0)
  finish(0, `NOTHING QUEUED (${declared.length} declared migration(s), all recorded)`);
say(`queued: ${queued.map((f) => `\`${f}\``).join(', ')}`);

const declaredLocks = new Map();
for (const f of queued) {
  const sql = readFileSync(join(DIR, f), 'utf8');
  const shape = splitConcurrentPreamble(sql);
  try {
    if (!shape.ok) throw new Error(`${f}: ${shape.reason}`);
    validateWindowMigration(f, sql, { preamble: shape.indexes });
    declaredLocks.set(f, windowLocks(sql));
  } catch (e) {
    finish(1, `REFUSED before waiting - ${e.message}. Nothing was sent; fix it in a pull request.`);
  }
}
// Send order: files declaring no "-- @locks:" first, oldest first, then the
// declared files grouped by shared relation, oldest first inside each group.
// Advisory for ordering only; nothing about any file's transaction changes.
queued = orderWindowQueue(queued.map((f) => ({ file: f, locks: declaredLocks.get(f) }))).map(
  (e) => e.file
);
if (queued.some((f) => declaredLocks.get(f).length > 0))
  say(
    `send order: ${queued
      .map((f) => {
        const locks = declaredLocks.get(f);
        return `\`${f}\`${locks.length ? ` (locks ${locks.join(', ')})` : ''}`;
      })
      .join(', ')}`
  );

// Explicit controller admission checks exact history and static SQL BEFORE
// reserving any announcement. This branch never waits or sends a migration.
if (args.includes('--preflight-only'))
  finish(0, 'PREFLIGHT QUEUED (history and static SQL checked; nothing sent)');

const window = ownerWindow
  ? {
      startsAt: Date.now(),
      endsAt: Math.min(Date.parse(ownerWindow.notAfter), Date.now() + 70 * 60_000),
    }
  : windowToServe(Date.now());
if (!window)
  finish(
    1,
    `MISSED - no 04:00 America/Chicago window can still admit an install within 3 hours of ${new Date().toISOString()}. ` +
      `${queued.length} migration(s) stay queued for the next daily run.`
  );
const startIso = new Date(window.startsAt).toISOString();
say(`window: ${startIso} to ${new Date(window.endsAt).toISOString()}`);
const sleepMs = window.startsAt - LEAD_MS - Date.now();
if (sleepMs > 0) {
  say(`waiting once, ${Math.round(sleepMs / 1000)} s, for the window`);
  await new Promise((r) => setTimeout(r, sleepMs));
}

// One bounded wait for this window's confirmed freeze. Unreadable is not
// "closed": three consecutive unreadable answers end the run as UNKNOWN.
const lastAdmit = window.endsAt - START_RESERVE_SECONDS * 1000;
let open = null;
let unreadable = 0;
let lastState = null;
while (Date.now() < lastAdmit) {
  try {
    const [state] = await read(
      ownerWindow ? ownerWindowState(ownerWindow, START_RESERVE_SECONDS) : WINDOW_STATE_QUERY
    );
    unreadable = 0;
    lastState = state;
    if (state?.open === true) {
      open = state;
      break;
    }
  } catch (e) {
    if (++unreadable >= 3) finish(3, `UNKNOWN - the window state was unreadable: ${e.message}`);
  }
  await new Promise((r) => setTimeout(r, POLL_MS));
}
if (!open)
  finish(
    1,
    `BREAK NEVER OPENED - the 04:00 break did not reach a confirmed freeze with ${START_RESERVE_SECONDS}s to spare ` +
      `(last state: frozen=${lastState?.frozen}, break=${lastState?.break_row ?? 'none'}). ` +
      `${queued.length} migration(s) stay queued; nothing was sent.`
  );
say(`freeze confirmed at ${new Date(open.observed_at).toISOString()}: ${open.break_row}`);

// The quiet moment. One read-only client reads pg_locks; no lock is requested
// and nothing queues behind it. Unreadable is not "quiet" and not "busy": the
// file is sent exactly as it would have been without this gate, and says so.
async function quietClient() {
  const client = new pg.Client({
    connectionString: connectionURL.toString(),
    ssl,
    application_name: 'install-window-migrations-quiet',
    statement_timeout: 2000,
  });
  client.on('error', () => {});
  await client.connect();
  return client;
}
async function holders(client, targets, minAgeMs) {
  const { rows } = await client.query(QUIET_HOLDERS_QUERY, [
    targets.map((t) => t.relation),
    targets.map((t) => t.mode),
    minAgeMs,
  ]);
  return rows[0];
}
async function awaitQuietMoment(f, targets, declared) {
  if (targets.length === 0) return;
  const named = targets.map((t) => `${t.relation} (${t.mode})`).join(', ');
  const began = Date.now();
  let client = null;
  let budgetMs = null;
  try {
    client = await quietClient();
    for (;;) {
      const row = await holders(client, targets, QUIET_HOLDER_AGE_MS);
      if (budgetMs === null) budgetMs = quietWaitBudgetMs(row.into_break_s, row.remaining_s);
      const held = row.holders || [];
      if (!ownerWindow && quietHoldersAreIdleOnDeclared(held, declared)) {
        say(
          `only sessions idle in transaction hold ${named}; not waiting for them before \`${f}\`. ` +
            `Held by: ${describeHolders(held)}`
        );
        return;
      }
      if (held.length === 0) {
        const waited = Date.now() - began;
        if (waited >= QUIET_POLL_MS)
          say(`quiet moment on ${named} after ${waited} ms; sending \`${f}\` once`);
        return;
      }
      if (Date.now() - began >= budgetMs) {
        say(
          `no quiet moment on ${named} within ${budgetMs} ms; sending \`${f}\` once as before. ` +
            `Held by: ${describeHolders(held)}`
        );
        return;
      }
      await new Promise((r) => setTimeout(r, QUIET_POLL_MS));
    }
  } catch (e) {
    say(`lock holders of ${named} unreadable before \`${f}\` (${e.message}); sending it now, once`);
  } finally {
    if (client) await client.end().catch(() => {});
  }
}
// The idle holders. One statement gates on the confirmed daily window, finds
// the declared relations' idle-in-transaction holders, terminates them and
// records each; it never exits the run, and an error terminates nothing.
async function terminateIdleBlockers(f, targets, declared) {
  if (ownerWindow || declared.length === 0) return;
  const idle = idleBlockerTargets(declared, targets);
  let client = null;
  try {
    client = new pg.Client({
      connectionString: connectionURL.toString(),
      ssl,
      application_name: 'install-window-migrations-terminate',
      statement_timeout: 5000,
    });
    client.on('error', () => {});
    await client.connect();
    const { rows } = await client.query(IDLE_BLOCKERS_TERMINATE_QUERY, [
      idle.map((t) => t.relation),
      idle.map((t) => t.mode),
      IDLE_HOLDER_MIN_IDLE_MS,
      TERMINATE_WAIT_MS,
      f,
    ]);
    const row = rows[0] || {};
    if (row.open !== true) {
      say(`idle holders of ${declared.join(', ')} not examined before \`${f}\`: the confirmed freeze no longer has the reserve; nothing terminated`);
      return;
    }
    const ended = row.terminations || [];
    if (ended.length > 0)
      say(
        `terminated ${ended.filter((r) => r.terminated).length} of ${ended.length} session(s) idle in transaction on ` +
          `${declared.join(', ')} before \`${f}\` (recorded in ca_window_install_terminations): ${describeTerminations(ended)}`
      );
  } catch (e) {
    say(`idle holders of ${declared.join(', ')} unreadable before \`${f}\` (${e.message}); nothing terminated, sending it once`);
  } finally {
    if (client) await client.end().catch(() => {});
  }
}
async function holdersAfterRefusal(targets) {
  const client = await quietClient();
  try {
    return await holders(client, targets, 0);
  } finally {
    await client.end().catch(() => {});
  }
}

const passthrough = argValue('--ssl-root-cert')
  ? ['--ssl-root-cert', argValue('--ssl-root-cert')]
  : [];
// A REFUSED file (exit 1) was rolled back by its own transaction and nothing
// of it committed, so it is skipped alone and the rest of the queue keeps
// installing: on 2026-11-07 one lock_timeout refusal held five unrelated files
// for a day. Every file is still sent once and never retried. An UNKNOWN (exit
// 3, a signal, a timeout) still stops the run at once: its outcome must be read
// from schema_migrations before anything else is sent.
const installed = [];
const skipped = [];
const lost = new Map(); // skipped file -> relations its refusal lost, when known
const lostNote = (f) => (lost.get(f)?.length ? ` (lost ${lost.get(f).join(', ')})` : '');
for (const f of queued) {
  const started = Date.now();
  const targets = lockTargets(readFileSync(join(DIR, f), 'utf8'));
  const declared = declaredLocks.get(f) || [];
  await awaitQuietMoment(f, targets, declared);
  await terminateIdleBlockers(f, targets, declared);
  const sent = Date.now();
  // The applier's stdout streams through; its stderr is captured so the
  // refusal it prints ([apply] ... 55P03: ...) can be read, and re-emitted
  // unchanged so the log still carries every line.
  const run = spawnSync(
    process.execPath,
    [
      APPLIER,
      '--migration',
      f,
      '--maintenance-window',
      ...(ownerWindow ? ['--owner-window', ownerWindow.id] : []),
      ...passthrough,
    ],
    { stdio: ['ignore', 'inherit', 'pipe'], encoding: 'utf8', env: process.env, timeout: 60_000 }
  );
  const refusalText = run.stderr || '';
  if (refusalText) process.stderr.write(refusalText);
  // The send itself; the quiet wait before it is reported on its own line.
  const ms = Date.now() - sent;
  const waitedMs = sent - started;
  if (run.status === 0) {
    installed.push(f);
    say(
      `INSTALLED \`${f}\` (${ms} ms${waitedMs >= QUIET_POLL_MS ? ` after ${waitedMs} ms waiting for a quiet moment` : ''}, override recorded in ca_break_window_migration_overrides)`
    );
    continue;
  }
  let heldAfter = null;
  if (run.status === 1 && targets.length > 0) {
    // Name who held the tables at the refusal, so the owning lane can act on
    // a pid and a query instead of a guess (2026-11-07: the Free Buy refusal
    // could not be attributed because nothing recorded the holder).
    try {
      const row = await holdersAfterRefusal(targets);
      heldAfter = row.holders || [];
      say(`holders of ${targets.map((t) => t.relation).join(', ')} after the refusal: ${describeHolders(row.holders) || 'none'}`);
    } catch (e) {
      say(`holders after the refusal were unreadable: ${e.message}`);
    }
  }
  if (run.status === 1) {
    skipped.push(f);
    // The relation the refusal lost: named outright by a NOWAIT refusal, or
    // for a lock_timeout (55P03) the declared relation a transaction still
    // held at the refusal. Naming only; the file is treated exactly the same.
    let relations = lostRelationsFromRefusal(refusalText);
    if (relations.length === 0 && declared.length > 0 && isLockTimeoutRefusal(refusalText)) {
      if (heldAfter === null) {
        try {
          const row = await holdersAfterRefusal(
            declared.map((relation) => ({ relation, mode: 'AccessExclusiveLock' }))
          );
          heldAfter = row.holders || [];
        } catch {
          heldAfter = [];
        }
      }
      relations = lostDeclaredRelations(declared, heldAfter);
    }
    if (relations.length) lost.set(f, relations);
    say(
      `SKIPPED \`${f}\`: REFUSED after ${ms} ms - rolled back, nothing committed, see the log above. ` +
        'It stays queued for the next daily window. Not retried; the next queued file is sent.' +
        (relations.length ? ` Lost its lock on ${relations.join(', ')}.` : '')
    );
    continue;
  }
  const rest = queued.slice(queued.indexOf(f) + 1);
  finish(
    3,
    `UNKNOWN \`${f}\` (exit ${run.status ?? run.signal}) - read schema_migrations for it before anything else. ` +
      `Not retried; ${rest.length} later migration(s) were not sent` +
      `${skipped.length ? `; skipped (refused, still queued): ${skipped.map((s) => `\`${s}\`${lostNote(s)}`).join(', ')}` : ''}.`
  );
}
if (skipped.length)
  finish(
    1,
    `REFUSED ${skipped.length} of ${queued.length} migration(s) - skipped (rolled back, still queued for the next daily window): ` +
      `${skipped.map((s) => `\`${s}\`${lostNote(s)}`).join(', ')}; installed ${installed.length}: ` +
      `${installed.map((s) => `\`${s}\``).join(', ') || 'none'}. Not retried.`
  );
finish(0, `INSTALLED ${queued.length} migration(s) inside the daily maintenance freeze`);
