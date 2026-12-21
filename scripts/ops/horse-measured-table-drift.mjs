#!/usr/bin/env node
/**
 * THE DRIFT READ OF A MEASURED HORSE TABLE (PLO lead-24 worker stale24, 2026-12-20). READ-ONLY.
 *
 * A measured table prices a Horse decision on the play of its fit window; when that play changes the table goes stale
 * (docs/horse-root-causes.d/measured-tables-go-stale.md: the PLO6 river table, ~95% Horse bettors, straddled ~100
 * Omaha option changes). This re-reads a declared table's own cells on recent hands, each player counted once
 * (standard errors clustered by player), and lists every stored cell outside 2 SE + the adapter's tolerance of the
 * recent value. Run it weekly and at every Horse release (RUNBOOK); a table that drifts is refitted on a rolling
 * window before any option that prices on it is graded or switched on.
 *
 *   node scripts/ops/horse-measured-table-drift.mjs --table src/engine/HorseHoldemPeopleRiverFoldTables.json
 *   node scripts/ops/horse-measured-table-drift.mjs --all [--days 14] [--end <ISO>] [--json]
 *   options: --adapter <id>  --from <ISO> --to <ISO>  --days <n> (default 14)  --end <ISO> (default now)
 *            --hands-dir <dir of pulled JSON pages> (offline: no database)  --horses-file <json [{id}]>
 *            --live-options <a,b> (offline: the options that are on)  --tolerance <x>  --min-players <n>  --json
 *
 * Pulls are SELECT-only, in 2-hour pages, through the read-only session of horse-exploit-report.mjs; they read public
 * actions and the seated accounts only. The options that price on a table come from docs/horse-measured-tables.json
 * and the declarations' measuredTables; whether they are on comes from public.ca_horse_style_switch.
 *
 * EXIT (scripts/ops/ops-report-exit-codes.mjs): 0 clean; 10 a cell drifted (no option that prices on it is on);
 * 11 act: a cell drifted in a table an ON option prices on; 12 incomplete (a page or a table could not be read, or a
 * table has no drift adapter); 14 too few players to judge any cell; 64 usage; 70 failed; 76 database unreachable.
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  DRIFT_ADAPTERS,
  adapterOfTable,
  driftExit,
  driftOfHands,
} from './horse-measured-table-drift-lib.mjs';
import {
  MEASURED_TABLES_FILE,
  allMeasuredTables,
  declaredMeasuredTables,
  parseMeasuredTables,
} from './horse-measured-tables-lib.mjs';
import {
  EXIT_FAILED,
  EXIT_REPORT_INCOMPLETE,
  EXIT_USAGE,
  reportExit,
} from './ops-report-exit-codes.mjs';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const PAGE_MS = 2 * 3600e3;

export function parseArgs(argv) {
  const f = {
    days: 14,
    json: false,
    all: false,
    table: null,
    adapter: null,
    from: null,
    to: null,
    end: null,
  };
  const val = new Set([
    '--table',
    '--adapter',
    '--from',
    '--to',
    '--days',
    '--end',
    '--hands-dir',
    '--horses-file',
    '--live-options',
    '--tolerance',
    '--min-players',
  ]);
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--json') f.json = true;
    else if (a === '--all') f.all = true;
    else if (a === '-h' || a === '--help') f.help = true;
    else if (val.has(a)) {
      if (i + 1 >= argv.length) throw new Error(`${a} needs a value`);
      const k = a.slice(2).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
      f[k] = argv[++i];
    } else throw new Error(`unknown argument ${a}`);
  }
  if (f.help) return f;
  f.days = Number(f.days);
  if (!(f.days > 0)) throw new Error('--days must be a positive number');
  if (f.tolerance !== undefined && !(Number(f.tolerance) >= 0))
    throw new Error('--tolerance must be >= 0');
  if (f.minPlayers !== undefined && !(Number(f.minPlayers) >= 2))
    throw new Error('--min-players must be >= 2');
  if ((f.from && !f.to) || (!f.from && f.to)) throw new Error('--from and --to go together');
  if (!f.all && !f.table && !f.adapter)
    throw new Error('name a table (--table), an adapter (--adapter) or --all');
  return f;
}

/** The window [from, to): --from/--to, else the --days before --end (default now). */
export function windowOf(f, now = new Date()) {
  if (f.from) {
    const from = new Date(f.from);
    const to = new Date(f.to);
    if (!(from < to)) throw new Error('--from must be before --to');
    return { from, to };
  }
  const to = f.end ? new Date(f.end) : now;
  if (Number.isNaN(to.getTime())) throw new Error('--end is not a date');
  return { from: new Date(to.getTime() - f.days * 864e5), to };
}

function readTables(readFile) {
  const registry = parseMeasuredTables(readFile(MEASURED_TABLES_FILE));
  const dir = 'server/src/engine/horseOptions/declared';
  const declarations = readdirSync(join(REPO_ROOT, dir))
    .filter((x) => x.endsWith('.json'))
    .sort()
    .map((x) => ({ file: `${dir}/${x}`, json: JSON.parse(readFile(`${dir}/${x}`)) }));
  return allMeasuredTables(registry, declaredMeasuredTables(declarations));
}

function pullPages(adapter, { from, to }, query, log) {
  const hands = [];
  let failed = 0;
  for (let t = from.getTime(); t < to.getTime(); t += PAGE_MS) {
    const a = new Date(t).toISOString();
    const b = new Date(Math.min(t + PAGE_MS, to.getTime())).toISOString();
    try {
      for (const r of query(adapter.pullSql(a, b))) hands.push(r);
    } catch (e) {
      failed += 1;
      log(`page ${a} .. ${b} could not be read: ${String(e?.message ?? e).slice(0, 160)}`);
    }
  }
  return { hands, failed };
}

function handsFromDir(dir) {
  const hands = [];
  for (const f of readdirSync(dir)
    .filter((x) => x.endsWith('.json'))
    .sort())
    for (const h of JSON.parse(readFileSync(join(dir, f), 'utf8'))) hands.push(h);
  return hands;
}

const r3 = (x) => (x === null || x === undefined ? '-' : Number(x).toFixed(3));

export async function runCli(argv, deps = {}) {
  const out = deps.stdout ?? ((s) => process.stdout.write(s + '\n'));
  const err = deps.stderr ?? ((s) => process.stderr.write(s + '\n'));
  const readFile = deps.readFile ?? ((p) => readFileSync(join(REPO_ROOT, p), 'utf8'));
  let f;
  try {
    f = parseArgs(argv);
  } catch (e) {
    err(`usage: ${e.message} (see the header of scripts/ops/horse-measured-table-drift.mjs)`);
    return EXIT_USAGE;
  }
  if (f.help) {
    out(readFileSync(fileURLToPath(import.meta.url), 'utf8').split('*/')[0]);
    return 0;
  }
  try {
    const { from, to } = windowOf(f, deps.now ? deps.now() : new Date());
    const tables = readTables(readFile);
    const ids = f.all
      ? Object.keys(DRIFT_ADAPTERS)
      : f.adapter
        ? [f.adapter]
        : [adapterOfTable(f.table)?.id ?? null];
    const query = deps.query ?? (await import('./horse-exploit-report.mjs')).queryReadOnly;
    let live = null;
    if (f.liveOptions !== undefined)
      live = new Set(String(f.liveOptions).split(',').filter(Boolean));
    else if (!f.handsDir) {
      try {
        live = new Set(
          query(
            "SELECT option FROM public.ca_horse_style_switch WHERE state IN ('on','on_shadow')"
          ).map((r) => r.option)
        );
      } catch (e) {
        err(
          `the switch states could not be read (${String(e?.message ?? e).slice(0, 120)}): live options unknown`
        );
      }
    }
    let horses = null;
    const reports = [];
    let incomplete = live === null;
    for (const id of ids) {
      if (!id || !DRIFT_ADAPTERS[id]) {
        const table = f.table ?? f.adapter;
        reports.push({
          table,
          adapter: null,
          note: `no drift adapter reads ${table}: this table's drift read is not automated (re-fit it with its own generator on the window and compare cell by cell)`,
        });
        incomplete = true;
        continue;
      }
      const adapter = DRIFT_ADAPTERS[id];
      const rec = tables[adapter.table];
      const stored = JSON.parse(readFile(`server/${adapter.table}`));
      if (adapter.needsHorses && !horses) {
        horses = f.horsesFile
          ? new Set(JSON.parse(readFileSync(f.horsesFile, 'utf8')).map((r) => r.id))
          : new Set(query('select id from profiles where is_horse').map((r) => r.id));
      }
      const pulled = f.handsDir
        ? { hands: handsFromDir(f.handsDir), failed: 0 }
        : pullPages(adapter, { from, to }, query, err);
      if (pulled.failed) incomplete = true;
      const r = driftOfHands({
        adapter,
        table: stored,
        hands: pulled.hands,
        horses: horses ?? new Set(),
        tolerance: f.tolerance !== undefined ? Number(f.tolerance) : undefined,
        minPlayers: f.minPlayers !== undefined ? Number(f.minPlayers) : undefined,
      });
      const options = rec?.options ?? [];
      const liveOptions = live ? options.filter((o) => live.has(o)) : [];
      reports.push({
        table: adapter.table,
        adapter: id,
        quantity: adapter.quantity,
        fitWindow: rec?.fitWindow ?? null,
        options,
        liveOptions,
        pagesFailed: pulled.failed,
        ...r,
        exit: driftExit({ rows: r.rows, incomplete: pulled.failed > 0, liveOptions }),
      });
    }
    const exits = reports.filter((r) => r.adapter).map((r) => r.exit);
    const act = exits.includes(11);
    const flags = exits.includes(10) || act;
    const tooFew = exits.length > 0 && exits.every((x) => x === 14);
    const code = tooFew && !incomplete ? 14 : reportExit({ act, incomplete, flags });
    const payload = {
      window: { from: from.toISOString(), to: to.toISOString() },
      liveKnown: live !== null,
      reports,
      exit: code,
    };
    if (f.json) out(JSON.stringify(payload, null, 2));
    else {
      out(
        `== MEASURED TABLE DRIFT ${from.toISOString()} .. ${to.toISOString()} (each player once; DRIFTED = |stored - recent| > 2 SE + tolerance)`
      );
      for (const r of reports) {
        if (!r.adapter) {
          out(`-- ${r.table}: NOT READ: ${r.note}`);
          continue;
        }
        const n = (s) => r.rows.filter((x) => x.status === s).length;
        out(`-- ${r.table} [${r.adapter}] ${r.quantity}`);
        out(
          `   fit window ${r.fitWindow?.from ?? '?'} .. ${r.fitWindow?.to ?? '?'}${r.fitWindow?.unknown ? ` (unknown: ${r.fitWindow.unknown})` : ''}; options ${r.options.join(', ') || '-'}; ON: ${r.liveOptions.join(', ') || 'none'}`
        );
        out(
          `   hands ${r.hands}, answers ${r.answers}; cells DRIFTED ${n('DRIFTED')}, IN ${n('IN')}, THIN ${n('THIN')}, NOT SEEN ${n('NOT_SEEN')}${r.pagesFailed ? `; ${r.pagesFailed} page(s) unread` : ''}`
        );
        for (const x of r.rows.filter((y) => y.status === 'DRIFTED'))
          out(
            `   DRIFTED ${x.cell}: stored ${r3(x.stored)} (n ${x.storedN}) recent ${r3(x.recent)} se ${r3(x.se)} (answers ${x.n}, players ${x.players}); limit ${r3(x.limit)}`
          );
      }
      out(`   EXIT ${code}`);
    }
    return code;
  } catch (e) {
    err(`FAILED: ${String(e?.stack ?? e).slice(0, 600)}`);
    return /could not connect|connection refused|timeout expired|ENOTFOUND/i.test(
      String(e?.message)
    )
      ? 76
      : EXIT_FAILED;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href)
  process.exitCode = await runCli(process.argv.slice(2));
