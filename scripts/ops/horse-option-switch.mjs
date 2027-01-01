#!/usr/bin/env node
// scripts/ops/horse-option-switch.mjs
// Production-hardened Horse option switch CLI.
//
// Security invariant:
// - Uses `supabase db query --linked -o json --agent=no` ONLY.
// - NEVER reads, sources, prints, or touches `.env` or service-role keys.
//
// Subcommands:
//   status
//   preflight <option> <targetState> [flags]
//   set <option> <targetState> --reason ... --authority ... [--evidence-sha ...] --changed-by ... [--log-file ...] [--dry-run]
//   verify-pickup <option> <expectedState> [--baseline <n>] [--min-workers <n>]
//   snapshot [--state-file <path>] [--dry-run]
//   records [--dry-run]
//
// Records (2026-11-24): after every verified `set`, and on demand with `records`, the tool opens ONE PR
// that brings docs/horse-option-switch-state.json and every disagreeing authority-doc State line in step
// with the live rows (scripts/ops/horse-option-switch-records.mjs). A lane that writes the switch through
// its own wrapper runs `records` after its read-back. The PR never changes the switch; a failure to open
// it never undoes or retries the write, and prints the command that finishes it.

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  RECORDS_FINISH_COMMAND,
  buildRecordsChange,
  defaultOpenRecordsPr,
} from './horse-option-switch-records.mjs';
import {
  resolvePickupMinWorkers,
  EVIDENCE_REQUIRED_STATES,
  LEGAL_STATES,
  SHADOW_STATES,
  SWITCH_STATE_FILE,
  applySwitchStateChange,
  summarizeConfigHold,
  assertSafeOptionName,
  assertSafeState,
  buildEvidenceLookupSql,
  buildPerOptionStageCountersSql,
  buildPickupTelemetrySql,
  buildReadbackSql,
  buildRegistryRefusalSql,
  buildWhitelistStatesSql,
  buildStatusQueries,
  buildSwitchNote,
  buildRecordAuthoritySql,
  buildSwitchSetSql,
  buildSwitchStateSnapshotSql,
  checkMaintenanceAndCutoverHold,
  evaluatePickup,
  evaluatePreflight,
  extractAlarmBaseline,
  formatSwitchChangeLogLine,
  formatSwitchStateSnapshot,
  parseAuthorityDocEvidence,
  parseAuthorityDocEvidenceGames,
  liveGamesOf,
  ACTIVE_RUNTIME_SETTINGS_SQL,
  parseCliArgs,
  parseReleaseDefaultOnOptions,
  parseSupabaseQueryJson,
  perOptionStageCountersServing,
  snapshotFromRows,
  buildStyleConfigReceiptsSql,
  summarizeStyleConfigReceipts,
} from './horse-option-switch-lib.mjs';
import { declaredReleaseDefault } from './horse-option-declarations.mjs';
import {
  SNAPSHOT_READERS_BUDGET_MS,
  SNAPSHOT_READERS_EXPECTED_MS,
  defaultRunSnapshotReaders,
  evaluateSnapshotReaders,
  readersRequired,
} from './horse-option-switch-readers.mjs';
import { evaluateReread, windowAhead } from './horse-option-switch-reread.mjs';
import { boundedReadTimeoutMs } from './read-only-query-lib.mjs';
import {
  buildEvidenceRowsSql,
  buildReadyReport,
  formatReadyReport,
} from './horse-option-ready-lib.mjs';
import {
  SOURCE_FIXES_FILE,
  gradePredatesFixReason,
  parseSourceFixes,
} from './horse-source-fix-lib.mjs';
import {
  MEASURED_TABLES_FILE,
  allMeasuredTables,
  declaredMeasuredTables,
  measuredTablesOfOption,
  parseMeasuredTables,
  staleTablesOfOption,
} from './horse-measured-tables-lib.mjs';
import {
  PREEMPTION_FILE,
  parsePreemptionRecord,
  switchNeighbours,
} from './horse-option-preemption-lib.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const REPO_ROOT = resolve(__dirname, '..', '..');
const HORSE_OPTION_SWITCH_SOURCE_PATH = 'server/src/engine/HorseOptionSwitch.ts';

export const USAGE = `Usage:
  node scripts/ops/horse-option-switch.mjs status [--json] [--health-url <url>] [--windows-file <path>] [--inbox-file <path>]
  node scripts/ops/horse-option-switch.mjs preflight <option> <off|shadow|on_shadow|on> [flags]
  node scripts/ops/horse-option-switch.mjs set <option> <off|shadow|on_shadow|on> --reason <text> --authority <ref> [--evidence-sha <64-hex>] --changed-by <actor> [--log-file <path>] [--dry-run] [--rollback] [--allow-window-override]
  node scripts/ops/horse-option-switch.mjs snapshot [--state-file <path>] [--dry-run] [--json]
      rewrite docs/horse-option-switch-state.json from the live switch rows (read-only query)
  set also rewrites that file after a verified write (--state-file <path>, or --no-state-file to skip)
  node scripts/ops/horse-option-switch.mjs records [--dry-run] [--json]
      open ONE PR that brings that file and every disagreeing authority-doc State line in step with
      the live rows (read-only query; worktree of origin/main under $CA_RECORDS_ROOT; on the Mac it defaults to the
      folder that holds this checkout when that is on an external volume, and refuses otherwise)
  set opens that records PR itself after every verified write (records always run on an executed write)
  set on / on_shadow first has the database read the authority file (fn_ca_horse_option_switch_record_authority,
  20261201101524): the database refuses an on write whose cited file it has not found "Evidence MET" in
  preflight / set to shadow, on_shadow or on (check 11c): a measured table the option prices on that was fitted before
  the newest recorded change to the play it measures (or whose fit window is unknown) is a warning and refuses the
  switch until --ack-stale-table <table>[,<table>] names it (read its drift first: scripts/ops/horse-measured-table-drift.mjs)
  preflight / set (check 11d, docs/horse-option-preemption.json): switching an option off or rolling it back names every
  ON option it pre-empts (it wakes at once) and refuses when a woken option prices on a table 11c flags, until
  --ack-wake <option>[,<option>] names it; switching one on names the ON options it will fully pre-empt
  node scripts/ops/horse-option-switch.mjs verify-pickup <option> <off|shadow|on_shadow|on> [--baseline <n>] [--min-workers <n>] [--alarm-baseline <json>]
  preflight / set to shadow, on_shadow or on (check 14, scripts/ops/horse-option-switch-reread.mjs): after the tests of
  check 13 every read and rule runs once more; a switch row, serving build or rule that changed meanwhile refuses. The
  tests are not started when a window opens before their expected end plus 5 minutes. off and --rollback skip both
  preflight / set to shadow, on_shadow or on (check 13, scripts/ops/horse-option-switch-readers.mjs): every server test
  that reads docs/horse-option-switch-state.json runs against the snapshot as the write will leave it (the tree of
  origin/main in a scratch folder; no database, no network, about a minute) and a failing test refuses the switch by
  name; tests that could not be run refuse too. off and --rollback never wait for a test

  node scripts/ops/horse-option-switch.mjs ready <option> [on|on_shadow] [--json]
      read-only: the five things a switch to on needs (the authority file states "Evidence MET", carries a Replay RUN
      row and a Graded-Code line; its sha256 is recorded with an independent ACCEPT; the serving engine registers the
      option), each MET, MISSING or UNKNOWN, with the file to edit or the exact command for what is missing. Exit 0
      when all five are met, 2 otherwise. The same list is printed under every refused preflight or set to on / on_shadow

Legal states: ${LEGAL_STATES.join(', ')}
`;

export function resolveSupabaseWorkdir(explicitWorkdir = '', repoRoot = REPO_ROOT) {
  if (explicitWorkdir) return resolve(explicitWorkdir);
  if (process.env.SUPABASE_WORKDIR) return resolve(process.env.SUPABASE_WORKDIR);
  if (existsSync(resolve(repoRoot, 'supabase', '.temp', 'project-ref'))) {
    return repoRoot;
  }
  try {
    const commonDir = execFileSync('git', ['-C', repoRoot, 'rev-parse', '--git-common-dir'], {
      encoding: 'utf8',
      stdio: ['pipe', 'pipe', 'pipe'],
      timeout: 5_000,
    }).trim();
    if (commonDir) {
      const mainRepoRoot = dirname(resolve(repoRoot, commonDir));
      if (existsSync(resolve(mainRepoRoot, 'supabase', '.temp', 'project-ref'))) {
        return mainRepoRoot;
      }
    }
  } catch {
    // Fall back to repoRoot; supabase CLI will report a clear missing-link error.
  }
  return repoRoot;
}

export function defaultQueryDb(
  sql,
  { supabaseBin = 'supabase', cwd = REPO_ROOT, workdir = '', timeoutMs = 60_000 } = {}
) {
  const effectiveWorkdir = resolveSupabaseWorkdir(workdir, cwd);
  const args = ['db', 'query', '--linked', '-o', 'json', '--agent=no'];
  if (effectiveWorkdir) {
    args.push('--workdir', effectiveWorkdir);
  }
  args.push(sql);
  const stdout = execFileSync(supabaseBin, args, {
    cwd: effectiveWorkdir,
    encoding: 'utf8',
    stdio: ['pipe', 'pipe', 'pipe'],
    maxBuffer: 16 * 1024 * 1024,
    // 60 s for the switch's own reads and writes; a read-only caller may ask for longer, never past the bound.
    timeout: boundedReadTimeoutMs(timeoutMs),
  });
  return parseSupabaseQueryJson(stdout);
}

export async function defaultFetchHealth(healthUrl) {
  if (!healthUrl) return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15_000);
  try {
    const res = await fetch(healthUrl, {
      headers: { 'User-Agent': 'horse-option-switch-cli/2' },
      signal: controller.signal,
    });
    if (!res.ok) {
      return { error: `HTTP ${res.status} from ${healthUrl}` };
    }
    return await res.json();
  } catch (err) {
    return { error: err?.message || String(err) };
  } finally {
    clearTimeout(timer);
  }
}

export function defaultReadFile(filePath) {
  const resolved = resolve(REPO_ROOT, filePath);
  return readFileSync(resolved, 'utf8');
}

export function defaultReadFileBuffer(filePath) {
  const resolved = resolve(REPO_ROOT, filePath);
  return readFileSync(resolved);
}

export function defaultAppendLogLine(logFile, line) {
  appendFileSync(logFile, `${line}\n`, 'utf8');
}

/** Writes the live switch state snapshot (docs/horse-option-switch-state.json) in this checkout. */
export function defaultWriteStateFile(stateFile, text) {
  writeFileSync(resolve(REPO_ROOT, stateFile), text, 'utf8');
}

function loadOwnerWindows(windowsFile, readFile) {
  if (!windowsFile) return null;
  try {
    const resolved = resolve(REPO_ROOT, windowsFile);
    if (!existsSync(resolved) && readFile === defaultReadFile) return null;
    const raw = readFile(windowsFile);
    return JSON.parse(raw);
  } catch (err) {
    return {
      windows: [
        {
          id: 'unreadable-owner-maintenance-windows',
          notBefore: '1970-01-01T00:00:00Z',
          notAfter: '2999-12-31T23:59:59Z',
          error: err?.message || String(err),
        },
      ],
    };
  }
}

function loadInboxText(inboxFile, readFile) {
  if (!inboxFile) return undefined;
  try {
    return readFile(inboxFile);
  } catch {
    return null;
  }
}

/**
 * The options whose release default is ON among the DECLARED options (server/src/engine/horseOptions/declared/,
 * 2026-12-10): a declared option is not in the literal this script parses, so it is read from its own file.
 */
export function defaultReadDeclaredReleaseDefaultOn() {
  return declaredReleaseDefault('on', REPO_ROOT);
}

function declaredOnOf(readDeclaredOn) {
  try {
    return readDeclaredOn();
  } catch {
    return new Set();
  }
}

function resolveReleaseDefaultOn(
  option,
  readFile,
  readDeclaredOn = defaultReadDeclaredReleaseDefaultOn
) {
  if (declaredOnOf(readDeclaredOn).has(option)) return true;
  try {
    const resolved = resolve(REPO_ROOT, HORSE_OPTION_SWITCH_SOURCE_PATH);
    if (readFile === defaultReadFile && !existsSync(resolved)) return false;
    const source = readFile(HORSE_OPTION_SWITCH_SOURCE_PATH);
    return parseReleaseDefaultOnOptions(source).has(option);
  } catch {
    return false;
  }
}

function loadDbMaintenance(queryDb) {
  const queries = buildStatusQueries();
  const metaRows = queryDb(queries.maintenanceState);
  const meta = metaRows[0] ?? {};
  const platformFrozen = meta.platform_frozen === true || meta.platform_frozen === 't';
  const hasBreak = meta.has_break_table === true || meta.has_break_table === 't';
  const hasWindows = meta.has_windows_table === true || meta.has_windows_table === 't';

  const breakRows = hasBreak ? queryDb(queries.maintenanceBreakRows) : [];
  const windowRows = hasWindows ? queryDb(queries.maintenanceWindowsRows) : [];
  return { platformFrozen, breakRows, windowRows };
}

function resolveAuthorityEvidence(flags, readFileBuffer) {
  if (!flags.authority) return 'unreadable';
  try {
    const resolved = resolve(REPO_ROOT, flags.authority);
    if (readFileBuffer === defaultReadFileBuffer && !existsSync(resolved)) return 'unreadable';
    return parseAuthorityDocEvidence(readFileBuffer(flags.authority).toString('utf8'));
  } catch {
    return 'unreadable';
  }
}

/** check 11b: { reason } (null = the option's grade is not older than any recorded fix to its code) or { unreadable }. */
export function resolveSourceFix(option, readFile) {
  let fixes;
  try {
    fixes = parseSourceFixes(readFile(SOURCE_FIXES_FILE));
  } catch (e) {
    return {
      reason: null,
      unreadable: `${SOURCE_FIXES_FILE} could not be read (${String(e?.message ?? e).slice(0, 160)}): grades were not checked against recorded source fixes`,
    };
  }
  let doc = '';
  try {
    doc = readFile(`docs/horse-option-authority.d/${option}.md`);
  } catch {
    doc = '';
  }
  return { reason: gradePredatesFixReason(option, doc, fixes) };
}

/** The newest switch change of every option (check 11c reads it against each table's playChangedBy). */
export const NEWEST_SWITCH_CHANGE_SQL =
  'SELECT option, max(changed_at) AS changed_at FROM public.ca_horse_style_switch_audit GROUP BY option;';

/**
 * check 11c: { rows: [{ table, reason }], ack } for the tables the option prices on that were fitted before the newest
 * recorded change to the play they measure (or whose window is unknown), or { unreadable } when the records or the
 * switch audit could not be read. `listDeclared` returns [{ file, json }] of the option declarations.
 */
export function resolveStaleTables(option, { readFile, queryDb, listDeclared, ack = [] }) {
  let tables;
  let fixes = [];
  try {
    tables = allMeasuredTables(
      parseMeasuredTables(readFile(MEASURED_TABLES_FILE)),
      declaredMeasuredTables(listDeclared())
    );
  } catch (e) {
    return {
      rows: [],
      ack,
      unreadable: `the measured-table records could not be read (${String(e?.message ?? e).slice(0, 160)}): no table was checked against the play it measures`,
    };
  }
  try {
    fixes = parseSourceFixes(readFile(SOURCE_FIXES_FILE));
  } catch {
    fixes = [];
  }
  let auditNewest;
  try {
    auditNewest = queryDb(NEWEST_SWITCH_CHANGE_SQL);
    if (!Array.isArray(auditNewest)) throw new Error('no rows');
  } catch (e) {
    const rows = staleTablesOfOption(option, { tables, auditNewest: [], sourceFixes: fixes });
    return {
      rows,
      ack,
      unreadable: `the switch audit could not be read (${String(e?.message ?? e).slice(0, 120)}): only recorded source fixes and unknown windows were checked`,
    };
  }
  return { rows: staleTablesOfOption(option, { tables, auditNewest, sourceFixes: fixes }), ack };
}

/** check 11e: the tables this option prices on whose pooling is refuted and not replaced (docs/horse-fitted-shades.json). */
export function resolveRefutedPooling(option, { readFile }) {
  try {
    const open = JSON.parse(readFile('docs/horse-fitted-shades.json')).openRefutations;
    if (!open || typeof open !== 'object') throw new Error('no openRefutations');
    return {
      rows: Object.entries(open).flatMap(([table, r]) =>
        r.options.includes(option)
          ? r.pools.map((x) => ({ table, what: x.what, found: r.found, closes: r.closes }))
          : []
      ),
    };
  } catch (e) {
    return {
      rows: [],
      unreadable: `the refuted poolings could not be read (${String(e?.message ?? e).slice(0, 120)})`,
    };
  }
}

/**
 * check 11g (2026-12-28, huopen3): an option whose decisions the live client is known to refuse
 * (knownRefused and refusedElsewhere of everyPreflopOptionPassesTheRouteGates.lists.json; the law of that name keeps the
 * lists), and one whose decision loses its record (recordLost). A refused
 * decision folds or checks the seat, so such an option gets no row that is on or in shadow until it is repaired and off
 * the list. A list that cannot be read refuses too: it is never taken for an empty one.
 */
export function resolveKnownRefused(option, { readFile }) {
  try {
    const lists = JSON.parse(
      readFile('server/src/engine/everyPreflopOptionPassesTheRouteGates.lists.json')
    );
    for (const name of ['knownRefused', 'refusedElsewhere', 'recordLost'])
      if (!lists[name] || typeof lists[name] !== 'object') throw new Error(`no ${name}`);
    for (const name of ['knownRefused', 'refusedElsewhere', 'recordLost'])
      if (Object.hasOwn(lists[name], option)) return { why: String(lists[name][option]) };
    return { why: null };
  } catch (e) {
    return {
      why: `the list of options the live client refuses could not be read (${String(e?.message ?? e).slice(0, 120)})`,
    };
  }
}

/**
 * check 11f: the tables this option prices on that are fitted on Horse and people rows together and that the data
 * refute against people (docs/horse-fitted-shades.json populationPoolings.refuted; law F of
 * aFittedShadeDeclaresWhatItPools). An option reads a table when the refutation names it OR when a measured-table
 * record (the frozen registry or any option declaration) lists it: a reader the refutation forgot is still held.
 * A curve built into engine code that pools the two and was never tested for it (builtInCurves) is a row too, marked
 * `untested`.
 * An option a refutation names under readButNotHeld gets NO row (pooled42, 2026-12-25): it was on, or prices another
 * game, when the number was refuted, and its reason and replay stand in the record. Nothing here touches it, warns
 * about it or keeps it from being switched off or back on.
 * { rows: [{ table, what, found, closes, accepted, untested? }] } with `accepted` the recorded reason an option is on over the
 * refutation (null: none), or { unreadable } when a record could not be read.
 */
export function resolveRefutedPopulations(option, { readFile, listDeclared }) {
  try {
    const refuted = JSON.parse(readFile('docs/horse-fitted-shades.json')).populationPoolings
      ?.refuted;
    if (!refuted || typeof refuted !== 'object') throw new Error('no populationPoolings.refuted');
    const read = new Set(
      measuredTablesOfOption(
        option,
        allMeasuredTables(
          parseMeasuredTables(readFile(MEASURED_TABLES_FILE)),
          declaredMeasuredTables(listDeclared())
        )
      ).map((x) => x.table)
    );
    // a curve written into engine code that pools people and Horses and was never shown to hold for people (sweepB,
    // 2026-12-25): no table file carries it, so no table record could name its readers; the entry names them
    const curves = JSON.parse(readFile('docs/horse-fitted-shades.json')).populationPoolings
      .builtInCurves;
    if (!curves || typeof curves !== 'object')
      throw new Error('no populationPoolings.builtInCurves');
    const untested = Object.entries(curves).flatMap(([curve, r]) => {
      if (!Array.isArray(r.options) || r.options.length === 0 || !r.untested || !r.closes)
        throw new Error(
          `${curve}: a built-in curve names its options, why it is untested and what closes it`
        );
      return r.options.includes(option)
        ? [
            {
              table: curve,
              what: r.what,
              found: r.untested,
              closes: r.closes,
              accepted: null,
              untested: true,
            },
          ]
        : [];
    });
    return {
      rows: Object.entries(refuted)
        .flatMap(([table, r]) => {
          if (!Array.isArray(r.options) || !Array.isArray(r.pools) || r.pools.length === 0)
            throw new Error(`${table}: the refutation names no options or no pools`);
          if (!r.options.includes(option) && !read.has(table)) return [];
          const reason = r.acceptedOn?.[option];
          return [
            {
              table,
              what: r.pools.map((x) => x.what).join('; '),
              found: r.found,
              closes: r.closes,
              accepted: typeof reason === 'string' && reason.trim().length > 80 ? reason : null,
              // a number nobody measured, which people's play refutes (pooled42, 2026-12-25)
              stated: r.pools.every((x) => typeof x.stated === 'number'),
            },
          ];
        })
        .concat(untested),
    };
  } catch (e) {
    return {
      rows: [],
      unreadable: `the refuted poolings of people and Horses could not be read (${String(e?.message ?? e).slice(0, 120)})`,
    };
  }
}

function defaultListDeclared() {
  const dir = 'server/src/engine/horseOptions/declared';
  return readdirSync(resolve(REPO_ROOT, dir))
    .filter((x) => x.endsWith('.json'))
    .sort()
    .map((x) => ({
      file: `${dir}/${x}`,
      json: JSON.parse(readFileSync(resolve(REPO_ROOT, dir, x), 'utf8')),
    }));
}

function resolveEvidenceSha(flags, readFileBuffer) {
  if (flags.evidenceSha) return flags.evidenceSha.trim().toLowerCase();
  if (!flags.authority) return '';
  try {
    const resolved = resolve(REPO_ROOT, flags.authority);
    if (readFileBuffer === defaultReadFileBuffer && !existsSync(resolved)) return '';
    const buf = readFileBuffer(flags.authority);
    return createHash('sha256').update(buf).digest('hex');
  } catch {
    return '';
  }
}

async function handleStatus(flags, deps) {
  const nowUtc = flags.now ? new Date(flags.now) : deps.now();
  const queries = buildStatusQueries();

  const switchRows = deps.queryDb(queries.switchRows);
  const recentAudit = deps.queryDb(queries.recentAudit);
  const servingRegistries = deps.queryDb(queries.servingRegistries);
  const dbMaintenance = loadDbMaintenance(deps.queryDb);
  const recentConfigAlarms = deps.queryDb(queries.recentConfigAlarms);
  // the style holder counts its own receipts (style_switch_config_*), including its hold receipts
  const styleConfig = summarizeStyleConfigReceipts(
    deps.queryDb(buildStyleConfigReceiptsSql()),
    nowUtc
  );
  const engineHealth = await deps.fetchHealth(flags.healthUrl);
  const ownerWindowsConfig = loadOwnerWindows(flags.windowsFile, deps.readFile);
  const inboxText = loadInboxText(flags.inboxFile, deps.readFile);

  const maintenanceHold = checkMaintenanceAndCutoverHold({
    nowUtc,
    dbMaintenance,
    ownerWindowsConfig,
    engineHealth,
    inboxText,
    requireInbox: flags.requireInbox,
  });

  const activeShadow = switchRows.filter((r) => SHADOW_STATES.includes(r.state));
  // 2026-12-13: a worker that cannot read the table holds its last good configuration; say so in words.
  const configHold = summarizeConfigHold(recentConfigAlarms, nowUtc);
  const summary = {
    timestampUtc: nowUtc.toISOString(),
    servingReleases: servingRegistries.map((r) => ({
      releaseSha: r.release_sha,
      seenAt: r.seen_at,
      optionCount: r.registry ? Object.keys(r.registry).length : 0,
    })),
    engineHealth: engineHealth
      ? {
          status: engineHealth.status ?? null,
          liveness: engineHealth.liveness ?? null,
          releaseSha: engineHealth.releaseSha ?? null,
          maintenanceActive: engineHealth.maintenance?.active ?? null,
          maintenancePhase: engineHealth.maintenance?.phase ?? null,
          decisionPhase: engineHealth.liveHorseDecision?.phase ?? null,
          error: engineHealth.error ?? null,
        }
      : null,
    maintenanceHold: {
      held: !maintenanceHold.ok,
      holds: maintenanceHold.holds ?? [],
    },
    styleConfig,
    switchRowCount: switchRows.length,
    activeShadow,
    recentConfigAlarms,
    configHold,
    recentAudit: recentAudit.slice(0, 10),
    switchRows,
  };

  if (flags.json) {
    deps.stdout(JSON.stringify(summary, null, 2));
    return { exitCode: 0, data: summary };
  }

  const lines = [
    `== HORSE OPTION SWITCH STATUS (${summary.timestampUtc})`,
    `   serving registries (fresh <=5m): ${
      summary.servingReleases.length > 0
        ? summary.servingReleases
            .map((r) => `${r.releaseSha.slice(0, 12)} (${r.optionCount} options, seen ${r.seenAt})`)
            .join(', ')
        : 'NONE (fail-closed)'
    }`,
    `   engine /health: ${
      summary.engineHealth?.error
        ? `ERROR ${summary.engineHealth.error}`
        : `sha=${String(summary.engineHealth?.releaseSha || '?').slice(0, 12)} status=${summary.engineHealth?.status} maintenance=${summary.engineHealth?.maintenancePhase} decision=${summary.engineHealth?.decisionPhase}`
    }`,
    `   maintenance/cutover hold: ${
      summary.maintenanceHold.held ? `HELD (${summary.maintenanceHold.holds.join('; ')})` : 'clear'
    }`,
    `   style holder configuration: ${styleConfig.line}`,
    `   switch rows: ${summary.switchRowCount} total; active shadow/on_shadow: ${
      activeShadow.length > 0
        ? activeShadow.map((r) => `${r.option}=${r.state}`).join(', ')
        : 'none (0)'
    }`,
    `   recent config alarms: ${
      recentConfigAlarms.length > 0
        ? recentConfigAlarms.map((a) => `${a.feature}=${a.fires}`).join(', ')
        : 'none (0)'
    }`,
    `   configuration hold: ${configHold.line}`,
    '   last 5 audit rows:',
    ...recentAudit
      .slice(0, 5)
      .map(
        (a) =>
          `     #${a.id} ${a.changed_at} ${a.option}: ${a.old_state ?? 'default'} -> ${a.new_state} (${a.changed_by})`
      ),
  ];
  deps.stdout(lines.join('\n'));
  return { exitCode: 0, data: summary };
}

/**
 * The option's states in the database whitelist: an array, null when the option is not registered, or
 * undefined when the database has no whitelist function (before 20261125234502) or the read failed.
 */
export function readWhitelistStates(queryDb, option) {
  let rows;
  try {
    rows = queryDb(buildWhitelistStatesSql(option));
  } catch {
    return undefined;
  }
  if (!Array.isArray(rows) || rows.length === 0 || !('states' in (rows[0] ?? {}))) return undefined;
  const s = rows[0].states;
  if (s === null) return null;
  if (Array.isArray(s)) return s.map(String);
  if (typeof s === 'string') {
    const m = /^\{(.*)\}$/.exec(s.trim());
    if (m) return m[1] === '' ? [] : m[1].split(',').map((x) => x.replace(/^"|"$/g, ''));
  }
  return undefined;
}

/** Every read and every rule of the preflight but the snapshot readers (check 13), on the clock it is given. */
async function readAndJudge(safeOpt, safeState, flags, deps, nowUtc) {
  const queries = buildStatusQueries();

  const switchRows = deps.queryDb(queries.switchRows);
  const recentAudit = deps.queryDb(queries.recentAudit);
  const servingRegistries = deps.queryDb(queries.servingRegistries);
  const refusalRows = deps.queryDb(buildRegistryRefusalSql(safeOpt, safeState));
  const registryRefusal = refusalRows[0]?.refusal ?? null;
  const whitelistStates = readWhitelistStates(deps.queryDb, safeOpt);
  const dbMaintenance = loadDbMaintenance(deps.queryDb);
  const recentConfigAlarms = deps.queryDb(queries.recentConfigAlarms);
  // ROWS IN SHADOW AT ONCE (2026-11-27): a second or third row only once every serving release counts per option
  const perOptionStageCounters = SHADOW_STATES.includes(safeState)
    ? perOptionStageCountersServing(
        servingRegistries,
        deps.queryDb(buildPerOptionStageCountersSql())
      )
    : false;
  const engineHealth = await deps.fetchHealth(flags.healthUrl);
  const ownerWindowsConfig = loadOwnerWindows(flags.windowsFile, deps.readFile);
  const inboxText = loadInboxText(flags.inboxFile, deps.readFile);

  const resolvedEvidenceSha = resolveEvidenceSha(flags, deps.readFileBuffer);
  let evidenceRecorded = null;
  if (EVIDENCE_REQUIRED_STATES.includes(safeState) && resolvedEvidenceSha) {
    const evRows = deps.queryDb(buildEvidenceLookupSql(safeOpt, resolvedEvidenceSha));
    evidenceRecorded = evRows.length > 0;
  }
  const releaseDefaultOn = resolveReleaseDefaultOn(
    safeOpt,
    deps.readFile,
    deps.readDeclaredReleaseDefaultOn
  );
  let authorityEvidence = EVIDENCE_REQUIRED_STATES.includes(safeState)
    ? resolveAuthorityEvidence(flags, deps.readFileBuffer)
    : null;
  // PER-GAME evidence (2026-12-01): "Evidence MET for PLO5; Evidence NOT MET for PLO4" admits the write only when the
  // published game scope keeps the option inside the MET games (the database applies the same rule).
  if (authorityEvidence !== null && authorityEvidence !== 'unreadable') {
    let perGame = null;
    try {
      perGame = parseAuthorityDocEvidenceGames(
        deps.readFileBuffer(flags.authority).toString('utf8')
      );
    } catch {
      perGame = null;
    }
    if (perGame && perGame.evidence === 'met' && perGame.games) {
      const settings = deps.queryDb(ACTIVE_RUNTIME_SETTINGS_SQL)[0]?.settings ?? {};
      const live = liveGamesOf(
        safeOpt,
        typeof settings === 'string' ? JSON.parse(settings) : settings
      );
      authorityEvidence = live.games.every((g) => perGame.games.includes(g))
        ? 'met'
        : `scope_wider:${live.key}:PLO${perGame.games.join(' and PLO')}:PLO${live.games.join(' and PLO')}`;
    }
  }

  const result = evaluatePreflight({
    option: safeOpt,
    targetState: safeState,
    nowUtc,
    changedBy: flags.changedBy,
    lane: flags.lane,
    reason: flags.reason,
    authority: flags.authority,
    evidenceSha: resolvedEvidenceSha,
    isRollback: flags.rollback,
    allowWindowOverride: flags.allowWindowOverride,
    currentRows: switchRows,
    auditRows: recentAudit,
    servingRegistries,
    registryRefusal,
    evidenceRecorded,
    releaseDefaultOn,
    dbMaintenance,
    ownerWindowsConfig,
    engineHealth,
    inboxText,
    requireInbox: flags.requireInbox,
    recentConfigAlarms,
    authorityEvidence,
    whitelistStates,
    perOptionStageCounters,
    sourceFix: safeState === 'off' ? null : resolveSourceFix(safeOpt, deps.readFile),
    staleTables:
      safeState === 'off' || flags.rollback
        ? null
        : resolveStaleTables(safeOpt, {
            readFile: deps.readFile,
            queryDb: deps.queryDb,
            listDeclared: deps.listDeclared ?? defaultListDeclared,
            ack: flags.ackStaleTable ?? [],
          }),
    refutedPooling:
      safeState === 'off' ? null : resolveRefutedPooling(safeOpt, { readFile: deps.readFile }),
    knownRefused:
      safeState === 'off' ? null : resolveKnownRefused(safeOpt, { readFile: deps.readFile }),
    refutedPopulations:
      safeState === 'off'
        ? null
        : resolveRefutedPopulations(safeOpt, {
            readFile: deps.readFile,
            listDeclared: deps.listDeclared ?? defaultListDeclared,
          }),
    preemption: resolvePreemption(safeOpt, safeState, {
      isRollback: flags.rollback,
      currentRows: switchRows,
      readFile: deps.readFile,
      queryDb: deps.queryDb,
      listDeclared: deps.listDeclared ?? defaultListDeclared,
      ack: flags.ackWake ?? [],
    }),
  });

  return {
    result,
    switchRows,
    servingRegistries,
    engineHealth,
    ownerWindowsConfig,
    evidenceSha: resolvedEvidenceSha,
  };
}

async function runPreflightCore(option, targetState, flags, deps) {
  const safeOpt = assertSafeOptionName(option);
  const safeState = assertSafeState(targetState);
  const startedAt = deps.now().getTime();
  // --now states the time of the start; the time the readers take is added to it
  const clock = () =>
    flags.now
      ? new Date(new Date(flags.now).getTime() + deps.now().getTime() - startedAt)
      : deps.now();
  let nowUtc = flags.now ? new Date(flags.now) : new Date(startedAt);
  const first = await readAndJudge(safeOpt, safeState, flags, deps, nowUtc);
  const { result } = first;

  // check 13 (2026-12-24): the tests that read the committed snapshot run against the TARGET state before any write.
  // A knockout option went live at audit #297 and its records PR then failed 18 law tests; nothing had run them first.
  if (
    readersRequired(safeState, flags.rollback) &&
    result.failures.every((f) => f.code !== 'INVALID_OPTION_NAME')
  ) {
    // the readers take minutes: they are not started into a window in which nothing may be written (check 14)
    const window = windowAhead({
      nowUtc,
      expectedMs: SNAPSHOT_READERS_EXPECTED_MS,
      ownerWindowsConfig: first.ownerWindowsConfig,
    });
    if (window) {
      result.failures.push(window);
      result.ok = false;
      return {
        option: safeOpt,
        targetState: safeState,
        nowUtc,
        resolvedEvidenceSha: first.evidenceSha,
        result,
      };
    }
    if (deps.runSnapshotReaders)
      deps.stderr(
        `   snapshot readers: about ${Math.ceil(SNAPSHOT_READERS_EXPECTED_MS / 60_000)} minutes (refused after ${SNAPSHOT_READERS_BUDGET_MS / 60_000}); then everything is read again before any write`
      );
    const outcome = deps.runSnapshotReaders
      ? await deps.runSnapshotReaders({
          option: safeOpt,
          targetState: safeState,
          nowIso: nowUtc.toISOString(),
        })
      : { ran: false, reason: 'this caller gave the tool no way to run them' };
    result.snapshotReaders = {
      ran: outcome?.ran === true,
      commit: outcome?.commit ?? null,
      files: outcome?.files?.length ?? 0,
      tests: outcome?.total ?? 0,
      failed: outcome?.failed ?? [],
      remeasuredAlone: outcome?.remeasuredAlone ?? [],
      durationMs: outcome?.durationMs ?? null,
    };
    const refusal = evaluateSnapshotReaders(outcome, { option: safeOpt, targetState: safeState });
    if (refusal) {
      result.failures.push(refusal);
      result.ok = false;
    }
    // check 14 (2026-12-28): what was read before the readers is read again, with the same rules and a fresh clock
    if (result.ok) {
      nowUtc = clock();
      let second = null;
      try {
        second = await readAndJudge(safeOpt, safeState, flags, deps, nowUtc);
      } catch (e) {
        result.failures.push({
          code: 'REREAD_FAILED',
          reason: `the second reading after the readers failed (${String(e?.message ?? e).slice(0, 200)}): nothing is written on the first one`,
        });
      }
      if (second) result.failures.push(...evaluateReread(first, second));
      result.ok = result.failures.length === 0;
    }
  }

  return {
    option: safeOpt,
    targetState: safeState,
    nowUtc,
    resolvedEvidenceSha: first.evidenceSha,
    result,
  };
}

/**
 * check 11d: what switching `option` does to the options it acts before (docs/horse-option-preemption.json), with each
 * woken option's stale tables (the 11c reading of that option), or { unreadable } when the record cannot be read.
 */
export function resolvePreemption(
  option,
  targetState,
  { isRollback = false, currentRows = [], readFile, queryDb, listDeclared, ack = [] }
) {
  let record;
  try {
    record = parsePreemptionRecord(readFile(PREEMPTION_FILE));
  } catch (e) {
    return {
      unreadable: `${PREEMPTION_FILE} could not be read (${String(e?.message ?? e).slice(0, 160)}): which ON options this switch wakes or pre-empts was not checked`,
      ack,
    };
  }
  const state = (o) => currentRows.find((r) => r.option === o)?.state ?? 'off';
  const onNow = currentRows
    .filter((r) => r.state === 'on' || r.state === 'on_shadow')
    .map((r) => r.option);
  const n = switchNeighbours(record, {
    option,
    targetState,
    isRollback,
    currentState: state(option),
    onNow,
  });
  const wakes = n.wakes.map((w) => {
    const st = resolveStaleTables(w.option, { readFile, queryDb, listDeclared });
    return {
      ...w,
      staleRows: st.rows ?? [],
      ...(st.unreadable ? { staleUnreadable: st.unreadable } : {}),
    };
  });
  return { ...n, wakes, ack };
}

/**
 * One preflight warning as a line. Warnings are strings (window, maintenance) or { code, reason } objects (checks 11b,
 * 11c, 11d, 12); the objects printed as "[object Object]" until dead24 (2026-12-21), so 11b/11c warnings were never
 * readable on the console.
 */
export function formatPreflightWarning(w) {
  if (w && typeof w === 'object')
    return `WARN [${w.code ?? 'WARNING'}]: ${w.reason ?? JSON.stringify(w)}`;
  return `WARN: ${w}`;
}

/**
 * The ready report of one option, from this checkout's files and two read-only queries. A query that cannot be read
 * makes its item UNKNOWN (never met); nothing here writes.
 */
export function readyReportOf(option, targetState, deps) {
  const safeOpt = assertSafeOptionName(option);
  const file = `docs/horse-option-authority.d/${safeOpt}.md`;
  let docBytes = null;
  try {
    docBytes = deps.readFileBuffer(file);
  } catch {
    docBytes = null;
  }
  const tryRows = (fn) => {
    try {
      return fn();
    } catch (e) {
      return { unreadable: String(e?.message ?? e).slice(0, 200) };
    }
  };
  const evidenceRows = tryRows(() => deps.queryDb(buildEvidenceRowsSql(safeOpt)));
  const servingRegistries = tryRows(() => deps.queryDb(buildStatusQueries().servingRegistries));
  const refusal = tryRows(() => deps.queryDb(buildRegistryRefusalSql(safeOpt, targetState)));
  const switchRows = tryRows(() => deps.queryDb(buildStatusQueries().switchRows));
  return buildReadyReport({
    option: safeOpt,
    docBytes,
    read: deps.readFile,
    evidenceRows,
    servingRegistries,
    registryRefusal: Array.isArray(refusal) ? (refusal[0]?.refusal ?? null) : null,
    targetState,
    currentState: Array.isArray(switchRows)
      ? (switchRows.find((r) => r.option === safeOpt)?.state ?? 'no row')
      : null,
  });
}

/** The ready list under a refused preflight or set to on / on_shadow; never changes the verdict, never throws. */
function readyLinesAfterRefusal(option, targetState, result, deps) {
  if (result.ok || !EVIDENCE_REQUIRED_STATES.includes(targetState) || result.isStyleOption)
    return [];
  try {
    const report = readyReportOf(option, targetState, deps);
    return [
      `   WHAT ${option} NEEDS FOR ${targetState} (ready ${option}): ${report.items.filter((i) => i.met === true).length} of 5 met`,
      ...formatReadyReport(report, { heading: false }),
    ];
  } catch (e) {
    return [`   (the ready list could not be built: ${String(e?.message ?? e).slice(0, 160)})`];
  }
}

async function handleReady(positionals, flags, deps) {
  if (positionals.length < 1) throw new Error('ready requires <option>');
  const [option, state = 'on'] = positionals;
  if (!EVIDENCE_REQUIRED_STATES.includes(state))
    throw new Error(`ready reads what on or on_shadow needs; "${state}" needs no evidence`);
  const report = readyReportOf(option, state, deps);
  if (flags.json) deps.stdout(JSON.stringify({ command: 'ready', ...report }, null, 2));
  else deps.stdout(formatReadyReport(report).join('\n'));
  return { exitCode: report.ready ? 0 : 2, data: { command: 'ready', ...report } };
}

async function handlePreflight(positionals, flags, deps) {
  if (positionals.length < 2) {
    throw new Error('preflight requires <option> <targetState>');
  }
  const [option, targetState] = positionals;
  const { nowUtc, resolvedEvidenceSha, result } = await runPreflightCore(
    option,
    targetState,
    flags,
    deps
  );

  const payload = {
    command: 'preflight',
    option,
    targetState,
    timestampUtc: nowUtc.toISOString(),
    evidenceSha: resolvedEvidenceSha || null,
    ...result,
  };

  if (flags.json) {
    deps.stdout(JSON.stringify(payload, null, 2));
  } else {
    const lines = [
      `== PREFLIGHT ${option} -> ${targetState} (${nowUtc.toISOString()})`,
      `   current state: ${result.currentState ?? 'default (no row)'}`,
      ...result.warnings.map((w) => `   ${formatPreflightWarning(w)}`),
      ...(result.snapshotReaders?.ran
        ? [
            `   snapshot readers: ${result.snapshotReaders.tests} tests in ${result.snapshotReaders.files} files against ${option} = ${targetState}, ${result.snapshotReaders.failed.length} file(s) failing (tree ${String(result.snapshotReaders.commit).slice(0, 11)}, ${Math.round((result.snapshotReaders.durationMs ?? 0) / 1000)} s)`,
          ]
        : []),
      ...(result.snapshotReaders?.remeasuredAlone?.length
        ? [
            `   snapshot readers: ${result.snapshotReaders.remeasuredAlone.length} timing law file(s) failed beside the others and passed measured alone (a loaded machine): ${result.snapshotReaders.remeasuredAlone.join(', ')}`,
          ]
        : []),
      ...result.failures.map((f) => `   REFUSE [${f.code}]: ${f.reason}`),
      `   VERDICT: ${result.ok ? 'PASS' : 'REFUSED'}`,
      ...readyLinesAfterRefusal(option, targetState, result, deps),
    ];
    deps.stdout(lines.join('\n'));
  }

  return { exitCode: result.ok ? 0 : 2, data: payload };
}

async function handleSet(positionals, flags, deps) {
  if (positionals.length < 2) {
    throw new Error('set requires <option> <targetState>');
  }
  const [option, targetState] = positionals;
  if (!flags.changedBy) {
    throw new Error('set requires --changed-by "<actor>"');
  }
  if (!flags.reason) {
    throw new Error('set requires --reason "<why>"');
  }
  // 2026-12-01 (PLO-OWNER lead-12): 34 switch writes went unrecorded in docs/horse-option-switch-state.json because
  // wrappers skipped the records step. An executed write always runs it.
  if (flags.noRecordsPr && !flags.dryRun) {
    throw new Error(
      'set no longer takes --no-records-pr: an executed write always runs the records step (2026-12-01)'
    );
  }

  const { nowUtc, resolvedEvidenceSha, result } = await runPreflightCore(
    option,
    targetState,
    flags,
    deps
  );

  if (!result.ok) {
    const payload = {
      command: 'set',
      executed: false,
      option,
      targetState,
      timestampUtc: nowUtc.toISOString(),
      ...result,
    };
    if (flags.json) {
      deps.stdout(JSON.stringify(payload, null, 2));
    } else {
      deps.stderr(
        [
          `== SET REFUSED (${option} -> ${targetState})`,
          ...result.failures.map((f) => `   REFUSE [${f.code}]: ${f.reason}`),
          ...readyLinesAfterRefusal(option, targetState, result, deps),
        ].join('\n')
      );
    }
    return { exitCode: 2, data: payload };
  }

  const note = buildSwitchNote({
    option,
    targetState,
    reason: flags.reason,
    authority: flags.authority,
    evidenceSha: resolvedEvidenceSha,
    isStyleOption: result.isStyleOption,
    isRollback: flags.rollback,
  });

  const sql = buildSwitchSetSql({
    option,
    targetState,
    changedBy: flags.changedBy,
    note,
  });

  // 20261201101524: an on / on_shadow write of a non-style option needs the database to have read the cited
  // authority file and found "Evidence MET" in it. A rollback restores an authority an earlier on row cited,
  // which the database admits without a new check.
  let authoritySql = null;
  if (
    ['on', 'on_shadow'].includes(targetState) &&
    !result.isStyleOption &&
    !flags.rollback &&
    flags.authority
  ) {
    const bytes = deps.readFileBuffer(flags.authority);
    authoritySql = buildRecordAuthoritySql({
      option,
      path: flags.authority,
      bytes,
      changedBy: flags.changedBy,
    });
  }

  if (flags.dryRun) {
    const payload = {
      command: 'set',
      dryRun: true,
      executed: false,
      option,
      fromState: result.currentState ?? 'default',
      targetState,
      changedBy: flags.changedBy,
      note,
      authoritySql,
      sql,
    };
    if (flags.json) {
      deps.stdout(JSON.stringify(payload, null, 2));
    } else {
      deps.stdout(
        [
          `== SET DRY-RUN (${option}: ${payload.fromState} -> ${targetState})`,
          `   note: ${note}`,
          ...(authoritySql
            ? [
                `   authority check first: fn_ca_horse_option_switch_record_authority (${flags.authority})`,
              ]
            : []),
          `   sql:  ${sql}`,
          '   No write was executed (--dry-run).',
        ].join('\n')
      );
    }
    return { exitCode: 0, data: payload };
  }

  // Capture telemetry baseline before the write so verify-pickup has an exact baseline
  // (including pre-existing config alarms from earlier in the 24-48h window).
  const preTelemetry = deps.queryDb(buildPickupTelemetrySql(option, targetState));
  const seenFeature = `option_switch_${option}_${targetState}_seen`;
  const preBaseline = Number(preTelemetry.find((r) => r.feature === seenFeature)?.fires ?? 0);
  const preAlarmBaseline = extractAlarmBaseline(preTelemetry);

  // The database reads the authority file first (refuses a file that does not state "Evidence MET").
  if (authoritySql) deps.queryDb(authoritySql);
  // Execute the switch write via supabase db query --linked (service-role SECURITY DEFINER RPC).
  deps.queryDb(sql);

  // Mandatory readback verification (RULE 8: read back every write).
  const readbackRows = deps.queryDb(buildReadbackSql(option));
  const row = readbackRows[0];
  if (!row || row.state !== targetState || row.note !== note) {
    throw new Error(
      `READBACK FAILED for ${option}: expected state=${targetState}, got ${JSON.stringify(row)}`
    );
  }

  const verifiedText = row.latest_audit_id
    ? `readback ok (audit#${row.latest_audit_id}; pickup pending)`
    : 'readback ok (pickup pending)';
  const logLine = formatSwitchChangeLogLine({
    timestampUtc: row.updated_at || nowUtc,
    option,
    fromState: result.currentState ?? 'default',
    toState: targetState,
    changedBy: flags.changedBy,
    reason: flags.rollback ? `rollback: ${flags.reason}` : flags.reason,
    verified: verifiedText,
  });

  if (flags.logFile) {
    deps.appendLogLine(flags.logFile, logLine);
  }

  // Authority-doc drift guard: record the verified state in the committed snapshot of this checkout.
  let stateFileWritten = null;
  if (deps.writeStateFile && !flags.noStateFile) {
    const stateFile = flags.stateFile || SWITCH_STATE_FILE;
    let current = null;
    try {
      current = JSON.parse(deps.readFile(stateFile));
    } catch {
      current = null;
    }
    const next = applySwitchStateChange(current, {
      option,
      state: targetState,
      auditId: row.latest_audit_id ?? null,
      changedAt: row.updated_at || nowUtc,
    });
    deps.writeStateFile(stateFile, formatSwitchStateSnapshot(next));
    stateFileWritten = stateFile;
  }

  // Records PR (2026-11-24): the live rows, not anyone's memory, decide the records change. Runs only
  // here, after the write was read back; dry runs and refused writes returned above.
  let records = null;
  if (deps.openRecordsPr) {
    try {
      records = await runRecords(
        deps,
        `set ${option} -> ${targetState} (audit #${row.latest_audit_id ?? '?'})`
      );
    } catch (err) {
      records = { ok: false, error: err?.message || String(err) };
    }
  }

  const payload = {
    command: 'set',
    executed: true,
    option,
    fromState: result.currentState ?? 'default',
    targetState,
    updatedAt: row.updated_at,
    auditId: row.latest_audit_id ?? null,
    note,
    prePickupBaseline: preBaseline,
    preAlarmBaseline,
    logFile: flags.logFile || null,
    logLine,
    stateFile: stateFileWritten,
    records,
  };

  const alarmBaselineArg =
    Object.keys(preAlarmBaseline).length > 0
      ? ` --alarm-baseline '${JSON.stringify(preAlarmBaseline)}'`
      : '';

  if (flags.json) {
    deps.stdout(JSON.stringify(payload, null, 2));
  } else {
    deps.stdout(
      [
        `== SET COMPLETE (${option}: ${payload.fromState} -> ${targetState})`,
        `   updated_at: ${row.updated_at} (audit#${row.latest_audit_id ?? '?'})`,
        `   log line:   ${logLine}`,
        flags.logFile ? `   appended:   ${flags.logFile}` : '   log file:   (not provided)',
        stateFileWritten
          ? `   state file: ${stateFileWritten} updated in this checkout`
          : '   state file: (not written)',
        records === null
          ? `   records PR: not opened here; run ${RECORDS_FINISH_COMMAND}`
          : records.ok === false
            ? `   records PR: NOT OPENED (${records.error}); the switch write stands; finish with: ${RECORDS_FINISH_COMMAND}`
            : records.noChange
              ? '   records PR: none needed (records on main already match the live rows)'
              : `   records PR: ${records.prUrl}`,
        `   next step:  node scripts/ops/horse-option-switch.mjs verify-pickup ${option} ${targetState} --baseline ${preBaseline}${alarmBaselineArg}`,
      ].join('\n')
    );
  }

  return { exitCode: 0, data: payload };
}

async function handleVerifyPickup(positionals, flags, deps) {
  if (positionals.length < 2) {
    throw new Error('verify-pickup requires <option> <expectedState>');
  }
  const [option, expectedState] = positionals;
  const sql = buildPickupTelemetrySql(option, expectedState);
  const telemetryRows = deps.queryDb(sql);
  // the bar is the engine's own decision-worker count unless --min-workers is given (never a fixed 8)
  const bar = resolvePickupMinWorkers({
    flag: flags.minWorkers ?? null,
    health:
      flags.minWorkers === null || flags.minWorkers === undefined
        ? await deps.fetchHealth(flags.healthUrl)
        : null,
  });

  const verdict = evaluatePickup({
    option,
    expectedState,
    telemetryRows,
    baseline: flags.baseline,
    minWorkers: bar.minWorkers,
    alarmBaseline: flags.alarmBaseline ?? {},
  });

  const payload = {
    command: 'verify-pickup',
    option,
    expectedState,
    minWorkersSource: bar.source,
    ...verdict,
  };

  if (flags.json) {
    deps.stdout(JSON.stringify(payload, null, 2));
  } else {
    deps.stdout(
      [
        `== VERIFY PICKUP ${option} == ${expectedState}`,
        `   feature: ${verdict.targetFeature} fires=${verdict.currentFires} baseline=${verdict.baseline} delta=${verdict.delta} (need >= ${verdict.minWorkers}: ${bar.source})`,
        `   config alarms: ${
          verdict.alarms.length > 0
            ? verdict.alarms.map((a) => `${a.feature}(+${a.delta})`).join(', ')
            : '0 (clean)'
        }`,
        `   configuration hold since the baseline: ${
          verdict.configHold === 'expired'
            ? 'EXPIRED (workers ran at release defaults)'
            : verdict.configHold === 'held_last_good'
              ? 'HELD LAST GOOD (workers kept the configuration from before this write)'
              : 'none'
        }`,
        ...verdict.failures.map((f) => `   FAIL [${f.code}]: ${f.reason}`),
        `   VERDICT: ${verdict.ok ? 'PASS' : 'FAIL'}`,
      ].join('\n')
    );
  }

  return { exitCode: verdict.ok ? 0 : 2, data: payload };
}

async function handleSnapshot(flags, deps) {
  const rows = deps.queryDb(buildSwitchStateSnapshotSql());
  const snapshot = snapshotFromRows(rows, deps.now().toISOString());
  const stateFile = flags.stateFile || SWITCH_STATE_FILE;
  const text = formatSwitchStateSnapshot(snapshot);
  if (!flags.dryRun) {
    if (!deps.writeStateFile) throw new Error('snapshot: no state-file writer in this run');
    deps.writeStateFile(stateFile, text);
  }
  const payload = {
    command: 'snapshot',
    stateFile,
    written: !flags.dryRun,
    rows: Object.keys(snapshot.rows).length,
    auditMax: snapshot.auditMax,
  };
  if (flags.json) deps.stdout(JSON.stringify(payload, null, 2));
  else
    deps.stdout(
      `== SNAPSHOT ${payload.rows} switch rows (audit max ${payload.auditMax ?? '?'}) ${payload.written ? `written to ${stateFile}` : '(dry run, not written)'}`
    );
  return { exitCode: 0, data: payload };
}

function readReleaseDefaultOn(deps) {
  const declared = declaredOnOf(deps.readDeclaredReleaseDefaultOn);
  try {
    return new Set([
      ...parseReleaseDefaultOnOptions(deps.readFile(HORSE_OPTION_SWITCH_SOURCE_PATH)),
      ...declared,
    ]);
  } catch {
    return new Set(declared);
  }
}

/** Reads the live rows and asks deps.openRecordsPr to bring main's records in step with them. */
async function runRecords(deps, trigger) {
  const rows = deps.queryDb(buildSwitchStateSnapshotSql());
  const snapshot = snapshotFromRows(rows, deps.now().toISOString());
  const result = await deps.openRecordsPr({
    repoRoot: REPO_ROOT,
    snapshot,
    releaseDefaultOn: readReleaseDefaultOn(deps),
    trigger,
    log: deps.stderr,
  });
  return {
    ok: true,
    auditMax: snapshot.auditMax,
    rows: Object.keys(snapshot.rows).length,
    ...result,
  };
}

async function handleRecords(flags, deps) {
  if (flags.dryRun) {
    const rows = deps.queryDb(buildSwitchStateSnapshotSql());
    const snapshot = snapshotFromRows(rows, deps.now().toISOString());
    const change = buildRecordsChange({
      snapshot,
      docs: deps.readAuthorityDocs ? deps.readAuthorityDocs() : {},
      currentStateText: (() => {
        try {
          return deps.readFile(SWITCH_STATE_FILE);
        } catch {
          return '';
        }
      })(),
      releaseDefaultOn: readReleaseDefaultOn(deps),
    });
    const payload = {
      command: 'records',
      dryRun: true,
      auditMax: snapshot.auditMax,
      stateFileChanged: change.stateFileChanged,
      docChanges: change.docChanges.map(({ option, path, from, to }) => ({
        option,
        path,
        from,
        to,
      })),
      unresolved: change.unresolved,
    };
    if (flags.json) deps.stdout(JSON.stringify(payload, null, 2));
    else
      deps.stdout(
        [
          `== RECORDS DRY-RUN (live audit max ${snapshot.auditMax ?? '?'}; judged against this checkout)`,
          `   ${SWITCH_STATE_FILE}: ${change.stateFileChanged ? 'would be rewritten' : 'matches'}`,
          ...payload.docChanges.map((c) => `   ${c.path}: "${c.from}" -> "${c.to}"`),
          ...change.unresolved.map((u) => `   NEEDS A PERSON: ${u.option} (${u.reason})`),
        ].join('\n')
      );
    return { exitCode: 0, data: payload };
  }
  if (!deps.openRecordsPr) throw new Error('records: no PR opener in this run');
  const result = await runRecords(deps, 'horse-option-switch.mjs records');
  const payload = { command: 'records', ...result, change: undefined };
  if (flags.json) deps.stdout(JSON.stringify(payload, null, 2));
  else
    deps.stdout(
      result.noChange
        ? `== RECORDS: main already matches the live rows (audit max ${result.auditMax ?? '?'})`
        : `== RECORDS PR: ${result.prUrl}`
    );
  return { exitCode: 0, data: payload };
}

export function defaultReadAuthorityDocs() {
  const dir = resolve(REPO_ROOT, 'docs/horse-option-authority.d');
  const docs = {};
  for (const f of readdirSync(dir)) {
    if (!f.endsWith('.md') || f.slice(0, -3).includes('.')) continue;
    docs[f.slice(0, -3)] = readFileSync(resolve(dir, f), 'utf8');
  }
  return docs;
}

export async function runCli(argv, injectedDeps = {}) {
  const { command, positionals, flags } = parseCliArgs(argv);
  const deps = {
    queryDb: (sql) => defaultQueryDb(sql, { workdir: flags.workdir }),
    fetchHealth: defaultFetchHealth,
    readFile: defaultReadFile,
    readFileBuffer: defaultReadFileBuffer,
    // the declared options' release-default-ON names (their own files; 2026-12-10)
    readDeclaredReleaseDefaultOn: defaultReadDeclaredReleaseDefaultOn,
    appendLogLine: defaultAppendLogLine,
    // Only a direct CLI run writes the committed snapshot; tests and library callers inject their own.
    writeStateFile: null,
    // Likewise only a direct CLI run opens the records PR (git worktree, push, gh pr create).
    openRecordsPr: null,
    readAuthorityDocs: defaultReadAuthorityDocs,
    // Only a direct CLI run lays out a tree and runs the snapshot readers (check 13); a caller that injects none is
    // refused on shadow, on_shadow and on, never passed.
    runSnapshotReaders: null,
    now: () => new Date(),
    stdout: (msg) => console.log(msg),
    stderr: (msg) => console.error(msg),
    ...injectedDeps,
  };

  if (command === 'help') {
    deps.stdout(USAGE);
    return { exitCode: 0, data: null };
  }
  if (command === 'status') return handleStatus(flags, deps);
  if (command === 'preflight') return handlePreflight(positionals, flags, deps);
  if (command === 'ready') return handleReady(positionals, flags, deps);
  if (command === 'set') return handleSet(positionals, flags, deps);
  if (command === 'verify-pickup') return handleVerifyPickup(positionals, flags, deps);
  if (command === 'snapshot') return handleSnapshot(flags, deps);
  if (command === 'records') return handleRecords(flags, deps);

  throw new Error(
    `Unknown subcommand "${command}". Expected: status, preflight, ready, set, verify-pickup, snapshot, records`
  );
}

const isDirectRun =
  process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url;

if (isDirectRun) {
  runCli(process.argv.slice(2), {
    writeStateFile: defaultWriteStateFile,
    openRecordsPr: defaultOpenRecordsPr,
    runSnapshotReaders: defaultRunSnapshotReaders,
  })
    .then(({ exitCode }) => {
      process.exit(exitCode);
    })
    .catch((err) => {
      console.error(`ERROR: ${err?.message || String(err)}`);
      process.exit(1);
    });
}
