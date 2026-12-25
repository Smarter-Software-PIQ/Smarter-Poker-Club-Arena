#!/usr/bin/env node
/**
 * THE DRIFT READ OF A MEASURED HORSE TABLE (PLO lead-24 worker stale24, 2026-12-20; every table of an ON or shadow
 * option: refit24, 2026-12-21). READ-ONLY.
 *
 * A measured table prices a Horse decision on the play of its fit window; when that play changes the table goes stale
 * (docs/horse-root-causes.d/measured-tables-go-stale.md: the PLO6 river table, ~95% Horse bettors, straddled ~100
 * Omaha option changes). This re-reads a declared table's own cells on recent hands and lists every stored cell outside
 * 2 SE + the tolerance of the recent value. A people table's error is clustered by PLAYER (each player one unit; a
 * cell where one player gave over a third of the answers is ONE_PLAYER, reported and never judged); a table of the
 * Horses' own play, or a pooled table, is clustered by HAND. Two ways a table is re-read:
 *   - a drift adapter (horse-measured-table-drift-lib.mjs DRIFT_ADAPTERS) takes the answers hand by hand;
 *   - every other table an ON or shadow option prices on is REFITTED on the window by its own repository fit script
 *     (horse-measured-table-fits.mjs MEASURED_TABLE_FITS) and compared cell by cell, with the fit's per-person error.
 * Run it weekly, and after every engine release that changes Horse betting for the tables of the Horses' own play
 * (RUNBOOK); a table that drifts is refitted as a NEW default-OFF option (horse-measured-table-refit.mjs), never edited.
 *
 *   node scripts/ops/horse-measured-table-drift.mjs --table src/engine/HorseHoldemPeopleRiverFoldTables.json
 *   node scripts/ops/horse-measured-table-drift.mjs --all [--days 14] [--end <ISO>] [--json] [--cells]
 *   options: --adapter <id>  --from <ISO> --to <ISO>  --days <n> (default 14)  --end <ISO> (default now)
 *            --pulls <dir> (pages of the window, by pull kind; reused and resumed; default a folder under the system
 *            temp dir named by the window)  --hands-dir <dir of pulled JSON pages> (offline, one adapter: no database)
 *            --horses-file <json [{id}]>  --live-options <a,b> (offline: the options that are on)  --tolerance <x>
 *            --min-players <n>  --cells (print every judged cell, not only the drifted)  --json
 *
 * Pulls are SELECT-only, through the read-only session of horse-exploit-report.mjs (horse-measured-table-pull.mjs);
 * no unshown card is read. The options that price on a table come from docs/horse-measured-tables.json and the
 * declarations' measuredTables; whether they are on comes from public.ca_horse_style_switch (on, on_shadow, shadow).
 *
 * EXIT (scripts/ops/ops-report-exit-codes.mjs): 0 clean; 10 a cell drifted (no option that prices on it is on, or
 * no more cells than DRIFT_ACT_MULTIPLE x the chance count: a watch); 11 act: a table an ON option prices on drifted in
 * more than DRIFT_ACT_MULTIPLE (2) x the cells chance alone drifts (DRIFT_CHANCE_SHARE 0.05 of its judged cells;
 * holdemfb24 2026-12-21: the live Hold'em facing-bet prior drifted in 55 of 111, chance about 6); 12 incomplete (a page or a table could not be read, or a
 * table has neither a drift adapter nor a fit); 14 too few players to judge any cell; 64 usage; 70 failed;
 * 76 database unreachable.
 */
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  DEFAULT_MIN_PLAYERS,
  DEFAULT_MIN_STORED_N,
  DRIFT_ADAPTERS,
  adapterOfTable,
  compareCells,
  driftChanceOf,
  driftExit,
  driftOfHands,
} from './horse-measured-table-drift-lib.mjs';
import {
  MEASURED_TABLE_FITS,
  fitOfTable,
  loadTableFile,
  refitTable,
  storedCells,
} from './horse-measured-table-fits.mjs';
import { pullWindow } from './horse-measured-table-pull.mjs';
import {
  MEASURED_TABLES_FILE,
  allMeasuredTables,
  declaredMeasuredTables,
  parseMeasuredTables,
} from './horse-measured-tables-lib.mjs';
import { EXIT_FAILED, EXIT_USAGE, reportExit } from './ops-report-exit-codes.mjs';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

export function parseArgs(argv) {
  const f = {
    days: 14,
    json: false,
    all: false,
    cells: false,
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
    '--pulls',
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
    else if (a === '--cells') f.cells = true;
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

function handsFromDir(dir) {
  const hands = [];
  for (const f of readdirSync(dir)
    .filter((x) => x.endsWith('.json'))
    .sort())
    for (const h of JSON.parse(readFileSync(join(dir, f), 'utf8'))) hands.push(h);
  return hands;
}

/**
 * What one table is re-read by: { table, adapter: id | null, fit: id | null }. A table with a drift adapter is read
 * hand by hand; otherwise by its fit. --all: every adapter and every fit (one entry per table).
 */
export function targetsOf(f) {
  const byTable = new Map();
  const add = (table) => {
    if (!byTable.has(table))
      byTable.set(table, {
        table,
        adapter: adapterOfTable(table)?.id ?? null,
        fit: fitOfTable(table)?.id ?? null,
      });
  };
  if (f.all) {
    for (const a of Object.values(DRIFT_ADAPTERS)) add(a.table);
    for (const x of Object.values(MEASURED_TABLE_FITS)) add(x.table);
  } else if (f.adapter) {
    const a = DRIFT_ADAPTERS[f.adapter] ?? MEASURED_TABLE_FITS[f.adapter];
    if (a) add(a.table);
    else byTable.set(f.adapter, { table: f.adapter, adapter: null, fit: null });
  } else add(f.table);
  return [...byTable.values()].sort((a, b) => (a.table < b.table ? -1 : 1));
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
    const targets = targetsOf(f);
    const query = deps.query ?? (await import('./horse-exploit-report.mjs')).queryReadOnly;
    let live = null;
    if (f.liveOptions !== undefined)
      live = new Set(String(f.liveOptions).split(',').filter(Boolean));
    else if (!f.handsDir) {
      try {
        live = new Set(
          query(
            "SELECT option FROM public.ca_horse_style_switch WHERE state IN ('on','on_shadow','shadow')"
          ).map((r) => r.option)
        );
      } catch (e) {
        err(
          `the switch states could not be read (${String(e?.message ?? e).slice(0, 120)}): live options unknown`
        );
      }
    }
    const pullsRoot = resolve(
      f.pulls ??
        join(
          tmpdir(),
          'horse-measured-table-drift',
          `${from.toISOString()}_${to.toISOString()}`.replace(/[:.]/g, '')
        )
    );
    const pulled = new Map();
    const pagesOf = (kind) => {
      if (f.handsDir) return { dir: resolve(f.handsDir), failed: 0 };
      if (!pulled.has(kind)) {
        const dir = join(pullsRoot, kind);
        const r = pullWindow({
          kind,
          from: from.toISOString(),
          to: to.toISOString(),
          dir,
          query,
          log: (s) => err(s),
        });
        pulled.set(kind, { dir, failed: r.failed });
      }
      return pulled.get(kind);
    };
    let horsesFile = f.horsesFile ? resolve(f.horsesFile) : null;
    const horsesOf = () => {
      if (!horsesFile) {
        horsesFile = join(pullsRoot, 'horses.json');
        mkdirSync(pullsRoot, { recursive: true });
        const rows = query('select id from public.profiles where is_horse');
        writeFileSync(horsesFile, JSON.stringify(rows.map((r) => ({ id: r.id }))));
      }
      return horsesFile;
    };
    const reports = [];
    let incomplete = live === null;
    const tolOf = (t) => (f.tolerance !== undefined ? Number(f.tolerance) : t);
    const minPlayers = f.minPlayers !== undefined ? Number(f.minPlayers) : DEFAULT_MIN_PLAYERS;
    for (const tg of targets) {
      const rec = tables[tg.table];
      const options = rec?.options ?? [];
      const liveOptions = live ? options.filter((o) => live.has(o)) : [];
      const base = {
        table: tg.table,
        fitWindow: rec?.fitWindow ?? null,
        whose: rec?.whose ?? null,
        options,
        liveOptions,
      };
      if (!tg.adapter && !tg.fit) {
        reports.push({
          ...base,
          adapter: null,
          note: `neither a drift adapter nor a fit reads ${tg.table}: declare its fit in scripts/ops/horse-measured-table-fits.mjs`,
        });
        incomplete = true;
        continue;
      }
      try {
        let r;
        let pagesFailed = 0;
        let quantity;
        let unit;
        if (tg.adapter) {
          const adapter = DRIFT_ADAPTERS[tg.adapter];
          quantity = adapter.quantity;
          unit = 'person';
          const stored = await loadTableFile(
            join(REPO_ROOT, 'server', adapter.table),
            join(pullsRoot, 'load')
          );
          const horses = adapter.needsHorses
            ? new Set(JSON.parse(readFileSync(horsesOf(), 'utf8')).map((x) => x.id))
            : new Set();
          const pg = pagesOf(adapter.kind);
          pagesFailed = pg.failed;
          r = driftOfHands({
            adapter,
            table: stored,
            hands: handsFromDir(pg.dir),
            horses,
            tolerance: tolOf(undefined),
            minPlayers,
          });
        } else {
          const fit = MEASURED_TABLE_FITS[tg.fit];
          quantity = `the table's own cells (${tg.fit}), refitted by ${fit.generator}`;
          unit = fit.unit;
          const pg = pagesOf(fit.kind);
          pagesFailed = pg.failed;
          const work = join(pullsRoot, 'work', fit.shared ?? tg.fit);
          const refit = await refitTable(
            tg.fit,
            {
              pages: pg.dir,
              work,
              horses: horsesOf(),
              from: from.toISOString(),
              to: to.toISOString(),
              reuse: true,
            },
            { log: (s) => err(s) }
          );
          const stored = await storedCells(tg.fit, join(pullsRoot, 'load'));
          const rows = compareCells(stored, refit.recent, {
            tolerance: tolOf(0.03),
            minPlayers,
            minStoredN: DEFAULT_MIN_STORED_N,
          });
          r = { hands: null, answers: null, rows };
        }
        reports.push({
          ...base,
          adapter: tg.adapter ?? `fit:${tg.fit}`,
          quantity,
          unit,
          pagesFailed,
          ...r,
          exit: driftExit({ rows: r.rows, incomplete: pagesFailed > 0, liveOptions }),
        });
        if (pagesFailed) incomplete = true;
      } catch (e) {
        reports.push({
          ...base,
          adapter: tg.adapter ?? `fit:${tg.fit}`,
          note: `could not be read: ${String(e?.message ?? e).slice(0, 300)}`,
        });
        incomplete = true;
      }
    }
    const exits = reports.filter((r) => r.rows).map((r) => r.exit);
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
        `== MEASURED TABLE DRIFT ${from.toISOString()} .. ${to.toISOString()} (DRIFTED = |stored - recent| > 2 SE + tolerance; people: each player one unit, ONE_PLAYER = one player over a third of a cell)`
      );
      for (const r of reports) {
        if (!r.rows) {
          out(`-- ${r.table}: NOT READ: ${r.note}`);
          continue;
        }
        const n = (s) => r.rows.filter((x) => x.status === s).length;
        out(`-- ${r.table} [${r.adapter}] ${r.quantity}`);
        out(
          `   fit window ${r.fitWindow?.from ?? '?'} .. ${r.fitWindow?.to ?? '?'}${r.fitWindow?.unknown ? ` (unknown: ${r.fitWindow.unknown})` : ''}; error unit ${r.unit}; ON: ${r.liveOptions.join(', ') || 'none'}`
        );
        const ch = driftChanceOf(n('DRIFTED') + n('IN'));
        out(
          `   ${r.hands === null ? '' : `hands ${r.hands}, answers ${r.answers}; `}cells DRIFTED ${n('DRIFTED')}, IN ${n('IN')}, THIN ${n('THIN')}, ONE_PLAYER ${n('ONE_PLAYER')}, NOT SEEN ${n('NOT_SEEN')}${r.pagesFailed ? `; ${r.pagesFailed} page(s) unread` : ''}; chance ${ch.chance.toFixed(1)}, act above ${ch.actAbove.toFixed(1)}; exit ${r.exit}`
        );
        for (const x of r.rows.filter((y) =>
          f.cells ? y.status === 'DRIFTED' || y.status === 'IN' : y.status === 'DRIFTED'
        ))
          out(
            `   ${x.status.padEnd(7)} ${x.cell}: stored ${r3(x.stored)} (n ${x.storedN}) recent ${r3(x.recent)} se ${r3(x.se)} (n ${x.n}, ${r.unit === 'hand' ? 'hands' : 'players'} ${x.players}); limit ${r3(x.limit)}`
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
