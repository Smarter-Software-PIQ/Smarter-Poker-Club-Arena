#!/usr/bin/env node
/**
 * AN OLDER MERGED MIGRATION INSTALLS FIRST, BY CONSTRUCTION
 * (incident 90972d77, 2026-11-21).
 *
 * Every merged migration file gets its own Apply Merged Migration run, and
 * that workflow's queue step runs them one at a time in RUN-ID order, which is
 * DISPATCH order. Dispatch order is not version order: merges held behind the
 * same boundary wake together, and at 04:15 UTC on 2026-11-21 the run for
 * 20261121024624 was created before the run for 20261121005533, installed
 * first, and 20261121005533's own chain guard then refused it.
 *
 * PR #11619 answered with a dispatcher-side wait (await-older-merged-applies)
 * bounded at 300 s. That made the race rarer, not impossible: an older run
 * slower than the budget, or an older dispatch that had not been sent yet,
 * still inverted the order. This replaces it with a rule that does not depend
 * on any clock:
 *
 *   When a run is asked to install version V, it first installs every OLDER
 *   ordinary migration on main that production does not hold, oldest first,
 *   each exactly once through the same applier (apply-recorded-migration.mjs),
 *   and only then V.
 *
 * A REFUSED FILE HOLDS ONLY WHAT MAY DEPEND ON IT (2026-12-26). One refused
 * file, 20261226012415, held every newer merged file for about three hours. So
 * when this run's own send of an older file is REFUSED, and production's
 * history then proves it is not installed, a newer file may still be sent if
 * migration-independence.mjs shows from both texts that they name no object in
 * common. A dependent file, and one that check cannot read, waits exactly as
 * before, and so does every file that is not independent of a waiting one. An
 * UNKNOWN outcome, or a failure not proven uninstalled, still stops the run.
 * The refused file installs later, out of version order, when it is repaired:
 * the applier asks only whether its own version is recorded.
 * tests/a-refused-migration-holds-only-its-dependents.law.test.ts.
 *
 * Because the applier runs are already serialized (the queue step), whichever
 * run reaches the database first installs the older file before the newer one.
 * The older file's own run later answers ALREADY-APPLIED and sends nothing.
 * tests/an-older-merged-migration-installs-first.law.test.ts proves this for
 * every dispatch order.
 *
 * WHAT COUNTS AS "OLDER AND PENDING" (pendingOlderFiles):
 *   - a 14-digit migration file in supabase/migrations on this checkout of
 *     main, with ORDER_FLOOR <= version < V;
 *   - not held by production the way the applier itself reads it (version, or
 *     name, or the name's 55-character truncation, where a name row whose
 *     version is ANOTHER committed file's belongs to that file:
 *     recorded-as-this-file.mjs), so this never picks a file the applier would
 *     answer ALREADY-APPLIED, and never skips one that shares only a name;
 *   - not a "-- @install-window: daily-maintenance" file: those stay QUEUED for
 *     the 04:00 window route and are never sent here, exactly as before, and
 *     they do not hold a later ordinary file back (only the files' own chain
 *     guards decide that, unchanged);
 *   - not marked "SUPERSEDED BY <version>": such a file must never run
 *     (check-migrations-are-live.mjs supersededBy, the applier's own parser).
 *
 * ORDER_FLOOR. Before November 2026 some migrations were recorded under a
 * version or name Supabase stamped, not the file's own (the reason
 * check-migrations-are-live.mjs does not trust names). Re-sending one of those
 * would apply it twice. 20261110000000 is the first version wholly inside the
 * era of migration-install-watch (20261109182123), which pages any merged
 * ordinary file that is neither installed by its exact version, retired nor
 * superseded; every file from the floor on is therefore installed, queued for
 * the window, superseded, or already paging.
 *
 * OUTCOMES (CLAUDE.md 10.86 rule 1), the applier's own codes:
 *   0  every older file APPLIED or ALREADY-APPLIED (or none was pending), or
 *      V is independent of each one that was refused or is waiting;
 *      the workflow then installs V.
 *   1  REFUSED: an older file was refused and V is not provably independent
 *      of it, or a failed older file is not proven uninstalled, or
 *      production's history could not be read, or the backlog outlasted this run's budget (the oldest files
 *      are then installed and the next run goes on). V is NOT sent: sending
 *      it would be exactly the inversion this exists to prevent. The fix for a
 *      refused older file is the file (fix it in place, or mark it SUPERSEDED BY
 *      its successor), never sending V over it.
 *   3  UNKNOWN: an older file's outcome is unknown. V is not sent.
 *
 * Not a watcher, timer, retry or repair job (CLAUDE.md 10.11, 10.12): it runs
 * only inside a dispatched applier run, sends each file at most once, and
 * retries nothing.
 *
 * usage: DATABASE_URL=... node scripts/ci/install-older-merged-first.mjs \
 *          --migration <file> --ssl-root-cert <path> [--dry-run]
 */
import { independence } from './migration-independence.mjs';
import { committedVersions, isHeld, rowsForFile } from './recorded-as-this-file.mjs';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import process from 'node:process';
import { pathToFileURL } from 'node:url';
import { supersededBy } from './check-migrations-are-live.mjs';
import { declaresMaintenanceWindow } from './maintenance-window-migrations.mjs';
import { isNonEngineMigration } from './non-engine-migration.mjs';
import {
  inReleaseSchemaFreeze,
  threeHourlyDeferralWindow,
  THREE_HOURLY_PRE_CUTOFF_DEFER_MINUTES,
} from './merged-migration-dispatch.mjs';
import { declaredCutoverCadence } from './release-freeze-admission.mjs';

export const ORDER_FLOOR = '20261110000000';
// How much of a backlog one run installs. The first MAX_OLDER files are always
// allowed; beyond them a new send starts only while BATCH_BUDGET_MS of this
// phase is left. The applier job has 35 minutes: queue 15 + one DDL admission
// wait 12 leave 8, and the older phase and the drain phase may each use 3.
//
// It used to be the count alone, and a longer backlog was REFUSED with nothing
// sent (2026-12-22). One refused file at the head held 18 merged migrations
// from every lane. The run that finally installs such a head drains the next
// few, and from then on every newer run saw more than five older files and sent
// nothing, so the queue could not empty until somebody dispatched the oldest
// file by hand, again and again.
export const MAX_OLDER = 5;
export const BATCH_BUDGET_MS = 180_000;

/** What `send` answers. NOT_PROVEN: it failed, and that it is not installed was not shown. */
export const INSTALLED = 0;
export const REFUSED = 1;
export const NOT_PROVEN = 2;
export const UNKNOWN = 3;

/**
 * Why `file` must wait behind the merged files that are not installed
 * (`waiting`, oldest first), or null when it is independent of every one.
 */
function waitsFor(file, waiting, readSql) {
  for (const w of waiting) {
    const { verdict, why } = independence({
      older: w.file,
      olderSql: readSql(w.file),
      newer: file,
      newerSql: readSql(file),
    });
    if (verdict !== 'independent') return { ...w, verdict, why };
  }
  return null;
}

/**
 * Send `files` once each, in order, until the batch is spent or one does not
 * install for a reason that is not a proven refusal. After a proven refusal,
 * only files independent of every waiting one are sent, and only while the
 * batch budget lasts. `waiting` gains each file that did not install, with the
 * refused file it waits for as `root`.
 */
async function sendInOrder({ files, send, log, tag, clock, readSql, waiting = [] }) {
  const started = clock();
  let sent = 0;
  let tried = 0;
  let refused = null;
  for (const f of files) {
    if ((tried >= MAX_OLDER || refused) && clock() - started >= BATCH_BUDGET_MS) break;
    tried += 1;
    const held = waitsFor(f, waiting, readSql);
    if (held) {
      log(
        `${tag} ${f} waits for ${held.root}, not installed (${held.verdict} on ${held.file}: ${held.why}) ---`
      );
      waiting.push({ file: f, root: held.root });
      continue;
    }
    log(`${tag} ${f} ---`);
    const code = await send(f);
    if (code === REFUSED) {
      refused ??= f;
      waiting.push({ file: f, root: f });
      continue;
    }
    if (code !== INSTALLED) return { sent, tried, code, stopped: f, refused, waiting };
    sent += 1;
  }
  // A refusal can come at the end of a long wait for the database to admit DDL.
  // Another such wait would outlast the job, so nothing more is sent this run.
  const spent = refused !== null && clock() - started >= BATCH_BUDGET_MS;
  return { sent, tried, code: INSTALLED, stopped: null, refused, waiting, spent };
}
const FILE = /^(\d{14})_([a-z0-9_]+)\.sql$/;

/**
 * The older ordinary files production does not hold, oldest first.
 * `installed` is the rows of supabase_migrations.schema_migrations ({version, name}).
 */
export function pendingOlderFiles({ target, files, readSql, installed }) {
  const t = FILE.exec(target);
  if (!t) throw new Error(`"${target}" is not a migration filename`);
  const targetSql = readSql(target);
  const targetIsNonEngine = typeof targetSql === 'string' && isNonEngineMigration(targetSql);
  const committed = committedVersions(files);
  const install = [];
  const windowQueued = [];
  const superseded = [];
  const skippedEngineHeld = [];
  for (const f of [...files].sort()) {
    const m = FILE.exec(f);
    if (!m) continue;
    const [, version] = m;
    if (version < ORDER_FLOOR || version >= t[1]) continue;
    if (isHeld(f, installed, committed)) continue;
    const sql = readSql(f);
    if (supersededBy(sql, files)) {
      superseded.push(f);
      continue;
    }
    if (declaresMaintenanceWindow(sql)) {
      windowQueued.push(f);
      continue;
    }
    // Non-engine install lane isolation (2026-12-23): a non-engine target
    // installs older pending non-engine migrations in strict version order,
    // without being stalled by an older engine migration held for a cutover.
    if (targetIsNonEngine && !isNonEngineMigration(sql)) {
      skippedEngineHeld.push(f);
      continue;
    }
    install.push(f);
  }
  return { install, windowQueued, superseded, skippedEngineHeld };
}

/**
 * Send each older pending file once, oldest first, through `send` (the
 * applier). Returns the run's code: 0 means the target may be sent next,
 * anything else means it must not be.
 */
export async function installOlderFirst({
  target,
  plan,
  send,
  log,
  readSql = () => null,
  clock = Date.now,
  installed = null,
  files = null,
  targetReceipt = null,
  dryRun = false,
  override = '',
}) {
  const candidateFiles = Array.isArray(files) ? files : [target];
  if (
    Array.isArray(installed) &&
    candidateFiles.includes(target) &&
    isAlreadyInstalledTarget(target, installed, readSql, candidateFiles)
  ) {
    log(
      `[order] ${target} is already recorded in schema_migrations; skipping older pending migrations.`
    );
    if (targetReceipt && !dryRun && !override && !existsSync(targetReceipt)) {
      writeFileSync(targetReceipt, target, { flag: 'wx', mode: 0o600 });
    }
    return 0;
  }
  if (plan.install.length === 0) {
    log(`[order] no older ordinary migration is pending; installing ${target}.`);
    return 0;
  }
  log(
    `[order] ${plan.install.length} older migration(s) pending; installing them first, oldest first: ${plan.install.join(', ')}`
  );
  const { sent, tried, code, stopped, refused, waiting, spent } = await sendInOrder({
    files: plan.install,
    send,
    log,
    clock,
    readSql,
    tag: '[order] --- older',
  });
  if (code !== INSTALLED) {
    const notProven = code === NOT_PROVEN;
    log(
      `[order] ${notProven ? 'REFUSED' : 'UNKNOWN'}: older ${stopped} did not install (${notProven ? 'it failed, and that it is not installed is not proven' : `exit ${code}`}), so ${target} was NOT sent, nor anything else. Read schema_migrations for ${stopped} before another dispatch.`
    );
    return notProven ? 1 : 3;
  }
  const left = plan.install.slice(tried);
  if (left.length > 0) {
    log(
      `[order] REFUSED: this run installed the ${sent} oldest and had no time left for ${left.length} more (${left.join(', ')}), so ${target} was NOT sent. The next run goes on from ${left[0]}; dispatching ${target} again is enough.`
    );
    return 1;
  }
  if (spent) {
    log(
      `[order] REFUSED: older ${refused} did not install (exit 1) and took this run's time, so ${target} was NOT sent. Fix ${refused}, or dispatch ${target} again.`
    );
    return 1;
  }
  const held = waitsFor(target, waiting, readSql);
  if (held) {
    log(
      `[order] REFUSED: older ${held.root} did not install (exit 1), so ${target} was NOT sent: it is not provably independent (${held.verdict} on ${held.file}: ${held.why}), and installing it over a missing older file is the inversion this order prevents. Fix ${held.root} in place or mark it SUPERSEDED BY its successor; its fix's run then installs both in order.`
    );
    return 1;
  }
  log(
    waiting.length > 0
      ? `[order] ${target} is independent of every older file not installed (${waiting.map((w) => w.file).join(', ')}): each was read completely and names no object in common with it. Installing ${target}; they stay pending.`
      : `[order] every older pending migration is installed; installing ${target}.`
  );
  return 0;
}

/** Format epoch ms as a 14-digit UTC migration version string (YYYYMMDDHHMMSS). */
export function utcVersionAt(ms) {
  const d = new Date(ms);
  const pad = (n) => String(n).padStart(2, '0');
  return (
    String(d.getUTCFullYear()) +
    pad(d.getUTCMonth() + 1) +
    pad(d.getUTCDate()) +
    pad(d.getUTCHours()) +
    pad(d.getUTCMinutes()) +
    pad(d.getUTCSeconds())
  );
}

/**
 * Newer already-merged ordinary migrations on main that were stranded behind a
 * broken head-of-queue migration (incidents 13ba4d28 / c1b92486, 2026-12-02:
 * fixing 20261202003500..20261202003520 left 20261202013927 stranded past the
 * 23:45 Chicago freeze, blocking Backup certification and causing the 4 AM
 * cutover miss).
 *
 * Safety boundaries:
 *   - Never drains inside the 23:45-04:15 Chicago nightly freeze without an
 *     explicit outage override.
 *   - Inside a three-hourly pre-cutoff deferral window without an override,
 *     only drains migrations whose version timestamp strictly predates the
 *     deferral start (already merged before the hold, stranded behind an older
 *     head-of-queue failure); never steals a newly-merged deferred migration.
 *   - Never touches window-queued or SUPERSEDED files.
 */
export function pendingNewerDrainFiles({
  target,
  files,
  readSql,
  installed,
  nowMs = Date.now(),
  override = '',
  cadence = declaredCutoverCadence(),
}) {
  const t = FILE.exec(target);
  if (!t) throw new Error(`"${target}" is not a migration filename`);
  const hasOverride = Boolean(String(override || '').trim());
  if (!hasOverride && inReleaseSchemaFreeze(nowMs)) {
    return {
      install: [],
      windowQueued: [],
      superseded: [],
      deferredByCycle: [],
      heldByCutoverWindow: [],
      heldByFreeze: true,
    };
  }
  const cycleWin = !hasOverride && cadence !== 'daily' ? threeHourlyDeferralWindow(nowMs) : null;
  const deferralStartVersion = cycleWin
    ? utcVersionAt(cycleWin.cycleStartMs - THREE_HOURLY_PRE_CUTOFF_DEFER_MINUTES * 60_000)
    : null;

  const committed = committedVersions(files);
  const install = [];
  const windowQueued = [];
  const superseded = [];
  const deferredByCycle = [];
  const heldByCutoverWindow = [];
  for (const f of [...files].sort()) {
    const m = FILE.exec(f);
    if (!m) continue;
    const [, version] = m;
    if (version < ORDER_FLOOR || version <= t[1]) continue;
    if (isHeld(f, installed, committed)) continue;
    const sql = readSql(f);
    if (supersededBy(sql, files)) {
      superseded.push(f);
      continue;
    }
    if (declaresMaintenanceWindow(sql)) {
      windowQueued.push(f);
      continue;
    }
    // Engine-DB migrations cannot install inside a 3-hourly cutover deferral
    // window without an explicit override: apply-recorded-migration.mjs refuses
    // them via releaseFreezeAdmission (exit 1), which would fail an already-
    // succeeded run during --drain-newer.
    if (cycleWin && !isNonEngineMigration(sql)) {
      heldByCutoverWindow.push(f);
      continue;
    }
    if (deferralStartVersion && version >= deferralStartVersion) {
      deferredByCycle.push(f);
      continue;
    }
    install.push(f);
  }
  return {
    install,
    windowQueued,
    superseded,
    deferredByCycle,
    heldByCutoverWindow,
    heldByFreeze: false,
  };
}

/**
 * Drain stranded newer pending migrations after `target` succeeded, oldest
 * first, within the run's batch budget so the job timeout always holds.
 * `olderPending` is what is still not installed below the target, which passed
 * it as independent: a newer file is held to the same test.
 */
export async function drainNewerBlocked({
  target,
  plan,
  send,
  log,
  olderPending = [],
  readSql = () => null,
  clock = Date.now,
}) {
  if (plan.heldByFreeze) {
    log(
      `[drain] nightly release schema freeze is active; leaving any newer pending migrations after ${target} for the post-freeze window.`
    );
    return 0;
  }
  if (plan.install.length === 0) {
    const heldCount = (plan.deferredByCycle?.length ?? 0) + (plan.heldByCutoverWindow?.length ?? 0);
    if (heldCount > 0) {
      const names = [...(plan.heldByCutoverWindow ?? []), ...(plan.deferredByCycle ?? [])];
      log(
        `[drain] no eligible stranded migration after ${target} (${heldCount} newer file(s) stay held for the active cutover cycle: ${names.join(', ')}).`
      );
    } else {
      log(`[drain] no newer stranded ordinary migration pending after ${target}.`);
    }
    return 0;
  }
  if (plan.heldByCutoverWindow?.length) {
    log(
      `[drain] holding ${plan.heldByCutoverWindow.length} newer engine-DB migration(s) for the active cutover cycle: ${plan.heldByCutoverWindow.join(', ')}`
    );
  }
  log(
    `[drain] ${plan.install.length} stranded newer ordinary migration(s) pending after ${target}; draining oldest first: ${plan.install.join(', ')}`
  );
  const { sent, tried, code, stopped, refused, waiting } = await sendInOrder({
    files: plan.install,
    send,
    log,
    clock,
    readSql,
    waiting: olderPending.map((file) => ({ file, root: file })),
    tag: '[drain] --- newer',
  });
  if (code !== INSTALLED) {
    const notProven = code === NOT_PROVEN;
    log(
      `[drain] ${notProven ? 'REFUSED' : 'UNKNOWN'}: newer ${stopped} did not install (${notProven ? 'it failed, and that it is not installed is not proven' : `exit ${code}`}); stopping drain so later migrations stay in version order.`
    );
    return notProven ? 1 : 3;
  }
  const left = plan.install.slice(tried);
  const held = waiting.slice(olderPending.length).filter((w) => w.file !== w.root);
  log(
    `[drain] drained ${sent} stranded newer migration(s) after ${target}${held.length > 0 ? `; ${held.length} wait(s) for a file not installed: ${held.map((w) => w.file).join(', ')}` : ''}${left.length > 0 ? `; ${left.length} more left for the next run, from ${left[0]}` : ''}.`
  );
  if (refused) {
    log(
      `[drain] REFUSED: newer ${refused} did not install (exit 1); only files independent of it were drained past it.`
    );
    return 1;
  }
  return 0;
}

// A prior ordered drain can commit the queued target before its own job
// starts. A name, alias or version by itself never proves an exact duplicate.
export function exactInstalledTarget(target, installed, readSql) {
  const match = FILE.exec(target);
  if (!match || match[0] !== target || match[1] < ORDER_FLOOR) return false;
  const rows = installed.filter((row) => row.version === match[1]);
  if (rows.length !== 1 || rows[0].name !== match[2] || !rows[0].target_md5) return false;
  return createHash('md5').update(readSql(target)).digest('hex') === rows[0].target_md5;
}

/**
 * True when `target` is already installed in `schema_migrations` — either via
 * `exactInstalledTarget` (exact version, slug, and statement md5) or via
 * `rowsForFile` (`isHeld`) with no conflicting recorded statement digest.
 * Never returns true on another committed file's shared name or on a mismatch
 * between recorded `target_md5` and the current SQL bytes on main.
 */
export function isAlreadyInstalledTarget(target, installed, readSql, files = [target]) {
  const match = FILE.exec(target);
  if (!match || match[0] !== target || match[1] < ORDER_FLOOR || !Array.isArray(installed)) {
    return false;
  }
  if (exactInstalledTarget(target, installed, readSql)) return true;
  const ownRows = rowsForFile(target, installed, committedVersions(files));
  if (ownRows.length === 0) return false;
  let sql = null;
  try {
    sql = readSql(target);
  } catch {
    sql = null;
  }
  if (typeof sql === 'string') {
    const digest = createHash('md5').update(sql).digest('hex');
    if (
      ownRows.some(
        (row) =>
          typeof row.target_md5 === 'string' &&
          row.target_md5.length > 0 &&
          row.target_md5 !== digest
      )
    ) {
      return false;
    }
  }
  return true;
}

async function readInstalled(targetVersion = null) {
  const conn = new URL(process.env.DATABASE_URL);
  const sslRoot = argValue('--ssl-root-cert');
  const ssl = { rejectUnauthorized: true };
  if (sslRoot && sslRoot !== 'system') ssl.ca = readFileSync(sslRoot, 'utf8');
  for (const key of ['sslmode', 'ssl', 'sslrootcert']) conn.searchParams.delete(key);
  const { default: pg } = await import('pg');
  const client = new pg.Client({
    connectionString: conn.toString(),
    ssl,
    application_name: 'install-older-merged-first',
  });
  await client.connect();
  try {
    // A plain SELECT, never list_migrations (CLAUDE.md section 2 rule 8).
    const { rows } = await client.query(
      `SELECT version, name,
        CASE WHEN version = $1 THEN md5(array_to_string(statements, chr(10))) END AS target_md5
       FROM supabase_migrations.schema_migrations`,
      [targetVersion]
    );
    return rows;
  } finally {
    await client.end().catch(() => {});
  }
}

/** Every refusal the applier states begins a line with this; a crash states none. */
const STATED_REFUSAL = /^\[apply\] REFUSED\b/m;

/**
 * What an applier exit means here. Exit 1 alone is not proof: a crash also
 * exits 1, and so does a file that COMMITTED and then failed its live proof.
 * REFUSED needs the applier's own REFUSED line and production's history, read
 * again after it, without the file. Anything else is NOT_PROVEN or UNKNOWN.
 */
export async function outcomeOf({ file, status, stderr, files, readHistory }) {
  if (status === 0) return INSTALLED;
  if (status !== 1) return UNKNOWN;
  if (!STATED_REFUSAL.test(stderr ?? '')) return NOT_PROVEN;
  try {
    return isHeld(file, await readHistory(), committedVersions(files)) ? NOT_PROVEN : REFUSED;
  } catch {
    return NOT_PROVEN;
  }
}

const args = process.argv.slice(2);
function argValue(n) {
  const i = args.indexOf(n);
  return i === -1 ? null : args[i + 1] || null;
}

async function main() {
  const target = argValue('--migration') || '';
  const dryRun = args.includes('--dry-run');
  const drainNewer = args.includes('--drain-newer');
  const override = argValue('--release-freeze-override') || '';
  const DIR = 'supabase/migrations';
  if (!FILE.exec(target)) {
    // The applier refuses a malformed name itself, with its own sentence.
    console.log(`[order] "${target}" is not a migration filename; the applier answers for it.`);
    return 0;
  }
  const receipt = argValue('--target-receipt');
  let installed;
  try {
    if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is not set');
    installed = await readInstalled(FILE.exec(target)[1]);
  } catch (e) {
    console.log(
      `[${drainNewer ? 'drain' : 'order'}] REFUSED: could not read production's migration history (${e.message}), so whether ${drainNewer ? 'a newer stranded' : 'an older'} file is still pending is unread. Nothing was sent; dispatch again.`
    );
    return 1;
  }
  const files = readdirSync(DIR);
  const readSql = (f) => readFileSync(join(DIR, f), 'utf8');
  const sendFile = async (f) => {
    const r = spawnSync(
      process.execPath,
      [
        'scripts/ci/apply-recorded-migration.mjs',
        '--ssl-root-cert',
        argValue('--ssl-root-cert') || 'system',
        '--migration',
        f,
        ...(dryRun ? ['--dry-run'] : []),
        ...(override ? ['--release-freeze-override', override] : []),
      ],
      // stderr is read for the applier's own verdict, then printed.
      { stdio: ['inherit', 'inherit', 'pipe'], encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }
    );
    process.stderr.write(r.stderr ?? '');
    return outcomeOf({
      file: f,
      status: r.status,
      stderr: r.stderr,
      files,
      readHistory: readInstalled,
    });
  };
  if (drainNewer) {
    const plan = pendingNewerDrainFiles({
      target,
      files,
      readSql,
      installed,
      override,
    });
    for (const f of plan.windowQueued)
      console.log(`[drain] newer ${f} is QUEUED for the daily maintenance window; not sent here.`);
    for (const f of plan.superseded)
      console.log(`[drain] newer ${f} is marked SUPERSEDED; it never installs.`);
    return drainNewerBlocked({
      target,
      plan,
      olderPending: pendingOlderFiles({ target, files, readSql, installed }).install,
      readSql,
      log: (m) => console.log(m),
      send: sendFile,
    });
  }
  const plan = pendingOlderFiles({
    target,
    files,
    readSql,
    installed,
  });
  for (const f of plan.windowQueued)
    console.log(`[order] older ${f} is QUEUED for the daily maintenance window; not sent here.`);
  for (const f of plan.superseded)
    console.log(`[order] older ${f} is marked SUPERSEDED; it never installs.`);
  const result = await installOlderFirst({
    target,
    plan,
    readSql,
    installed,
    files,
    targetReceipt: receipt,
    dryRun,
    override,
    log: (m) => console.log(m),
    send: sendFile,
  });
  if (
    result === 0 &&
    receipt &&
    !existsSync(receipt) &&
    !dryRun &&
    !override &&
    files.includes(target) &&
    isAlreadyInstalledTarget(target, installed, readSql, files)
  ) {
    writeFileSync(receipt, target, { flag: 'wx', mode: 0o600 });
  }
  return result;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main().then(
    (code) => process.exit(code),
    (e) => {
      // Something failed before or between sends; an older file may have been sent.
      console.log(
        `[order] UNKNOWN: ${e?.message || e}. Inspect schema_migrations before another dispatch.`
      );
      process.exit(3);
    }
  );
}
