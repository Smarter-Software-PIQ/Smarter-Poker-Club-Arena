#!/usr/bin/env node
/**
 * A REFIT PROPOSAL OF A MEASURED HORSE TABLE (PLO lead-24 worker refit24, 2026-12-21). READ-ONLY; SCRATCH ONLY.
 *
 * Regenerates one measured table on a declared window with its own repository fit script
 * (scripts/ops/horse-measured-table-fits.mjs), writes the refitted table to a scratch folder, and a diff summary
 * against the stored table: the cells that moved beyond 2 SE (+ tolerance) of the refit, the cells too thin to judge,
 * the cells refused by the one-player-share rule (one player gave over a third of a people cell's answers), the stored
 * cells the window never reached, and the cells only the refit has. It NEVER writes under server/: a refit is a
 * proposal. How a proposal becomes a change (docs/ops/horse-measured-table-refits.md, RUNBOOK): a refit that moves a
 * priced decision ships as a NEW default-OFF option reading the refitted table beside the old one, with bars written
 * and hashed first, graded once; a live table is never edited in place.
 *
 *   node scripts/ops/horse-measured-table-refit.mjs --table <server-relative table | fit id> --window <ISO>..<ISO>
 *   node scripts/ops/horse-measured-table-refit.mjs --table <...> --rolling-days <n> [--end <ISO>]   (the n days
 *        before --end, default now: a rolling table's next refit; holdemfb24 2026-12-21)
 *   node scripts/ops/horse-measured-table-refit.mjs --table <...> --reproduce     (the table's original fit window:
 *        prints, cell by cell, whether the refit equals the stored table)
 *   options: --out <scratch dir> (default: the system temp dir)  --pages <dir of pulled pages of the fit's kind>
 *            --horses-file <json [{id}]>  --tolerance <x> (default 0.03)  --min-players <n> (default 5)  --json
 *
 * EXIT: 0 no cell moved beyond its error; 10 a cell moved (a proposal); 12 incomplete (a page could not be read);
 * 64 usage (also: --out under server/); 70 failed.
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  DEFAULT_MIN_PLAYERS,
  DEFAULT_MIN_STORED_N,
  DRIFT_ADAPTERS,
  clusteredCells,
  compareCells,
} from './horse-measured-table-drift-lib.mjs';
import {
  MEASURED_TABLE_FITS,
  REPO_ROOT,
  fitOfTable,
  refitTable,
  reproductionOf,
  storedCells,
} from './horse-measured-table-fits.mjs';
import { pullWindow } from './horse-measured-table-pull.mjs';

export function parseArgs(argv) {
  const f = { json: false, reproduce: false };
  const val = new Set([
    '--table',
    '--window',
    '--from',
    '--to',
    '--out',
    '--pages',
    '--horses-file',
    '--tolerance',
    '--min-players',
    '--rolling-days',
    '--end',
  ]);
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--json') f.json = true;
    else if (a === '--reproduce') f.reproduce = true;
    else if (val.has(a)) {
      if (i + 1 >= argv.length) throw new Error(`${a} needs a value`);
      f[a.slice(2).replace(/-([a-z])/g, (_, c) => c.toUpperCase())] = argv[++i];
    } else throw new Error(`unknown argument ${a}`);
  }
  if (!f.table) throw new Error('--table names the table (server-relative path or fit id)');
  if (f.window) {
    const m = /^(.+?)\.\.(.+)$/.exec(f.window);
    if (!m) throw new Error('--window is <from ISO>..<to ISO>');
    [f.from, f.to] = [m[1], m[2]];
  }
  // --rolling-days N [--end ISO] (holdemfb24, 2026-12-21): the window is the N days before --end (default: now, to
  // the hour), the rolling window a table such as holdem-facing-bet-people-prior-recent is refitted on.
  if (f.rollingDays !== undefined) {
    if (f.window || f.from || f.to) throw new Error('--rolling-days replaces --window');
    const days = Number(f.rollingDays);
    if (!(Number.isInteger(days) && days >= 1 && days <= 90))
      throw new Error('--rolling-days is 1..90');
    const end = f.end === undefined ? Math.floor(Date.now() / 3600e3) * 3600e3 : Date.parse(f.end);
    if (Number.isNaN(end)) throw new Error('--end is not a date');
    f.to = new Date(end).toISOString();
    f.from = new Date(end - days * 86400e3).toISOString();
  } else if (f.end !== undefined) throw new Error('--end goes with --rolling-days');
  if (!f.reproduce && !(f.from && f.to))
    throw new Error('give --window <from>..<to> or --rolling-days <n> (or --reproduce)');
  if (f.from && Number.isNaN(Date.parse(f.from))) throw new Error('--window from is not a date');
  if (f.to && Number.isNaN(Date.parse(f.to))) throw new Error('--window to is not a date');
  if (f.from && f.to && !(Date.parse(f.from) < Date.parse(f.to)))
    throw new Error('the window is empty');
  if (f.out && resolve(f.out).startsWith(join(REPO_ROOT, 'server')))
    throw new Error('--out is scratch: a refit is never written under server/');
  return f;
}

/** The fit id of --table: a fit id, or a server-relative table path. */
export function fitIdOf(table) {
  if (MEASURED_TABLE_FITS[table]) return table;
  return fitOfTable(String(table).replace(/^server\//, ''))?.id ?? null;
}

/** The diff summary rows of compareCells, grouped: moved (DRIFTED), in, thin, onePlayer, notSeen, onlyRefit. */
export function diffSummary(rows, refitCells) {
  const by = (s) => rows.filter((r) => r.status === s);
  const stored = new Set(rows.map((r) => r.cell));
  return {
    moved: by('DRIFTED'),
    in: by('IN').length,
    thin: by('THIN').length,
    onePlayer: by('ONE_PLAYER'),
    notSeen: by('NOT_SEEN').length,
    onlyRefit: Object.keys(refitCells).filter((k) => !stored.has(k)),
  };
}

const r3 = (x) => (x === null || x === undefined ? '-' : Number(x).toFixed(3));

export async function runCli(argv, deps = {}) {
  const out = deps.stdout ?? ((s) => process.stdout.write(s + '\n'));
  const err = deps.stderr ?? ((s) => process.stderr.write(s + '\n'));
  let f;
  let id;
  try {
    f = parseArgs(argv);
    id = fitIdOf(f.table);
    if (!id)
      throw new Error(
        `no repository fit regenerates ${f.table} (scripts/ops/horse-measured-table-fits.mjs)`
      );
  } catch (e) {
    err(`usage: ${e.message} (see the header of scripts/ops/horse-measured-table-refit.mjs)`);
    return 64;
  }
  try {
    const fit = MEASURED_TABLE_FITS[id];
    const win = f.reproduce && !f.from ? fit.originalWindow : { from: f.from, to: f.to };
    if (!win?.from)
      throw new Error(
        `${fit.table}: no original window to reproduce (${win?.unknown ?? 'unknown'})`
      );
    const from = new Date(win.from).toISOString();
    const to = new Date(win.to).toISOString();
    const outDir = resolve(
      f.out ??
        join(tmpdir(), 'horse-measured-table-refit', `${id}_${from}_${to}`.replace(/[:.]/g, ''))
    );
    mkdirSync(outDir, { recursive: true });
    const query = deps.query ?? (await import('./horse-exploit-report.mjs')).queryReadOnly;
    let pages = f.pages ? resolve(f.pages) : join(outDir, 'pages', fit.kind);
    let failed = 0;
    if (!f.pages)
      failed = pullWindow({ kind: fit.kind, from, to, dir: pages, query, log: err }).failed;
    let horses = f.horsesFile ? resolve(f.horsesFile) : join(outDir, 'horses.json');
    if (!f.horsesFile)
      writeFileSync(
        horses,
        JSON.stringify(
          query('select id from public.profiles where is_horse').map((r) => ({ id: r.id }))
        )
      );
    let rowRecent = null;
    if (fit.rowAdapter) {
      const a = DRIFT_ADAPTERS[fit.rowAdapter];
      const hs = new Set(JSON.parse(readFileSync(horses, 'utf8')).map((x) => x.id));
      const answers = [];
      const seen = new Set();
      for (const file of readdirSync(pages)
        .filter((x) => x.endsWith('.json'))
        .sort())
        for (const h of JSON.parse(readFileSync(join(pages, file), 'utf8'))) {
          if (h?.id != null) {
            if (seen.has(h.id)) continue;
            seen.add(h.id);
          }
          for (const x of a.answersOf(h, { horses: hs })) answers.push(x);
        }
      rowRecent = clusteredCells(answers);
    }
    const refit = await refitTable(
      id,
      { pages, work: join(outDir, 'work'), horses, from, to },
      { log: err, rowRecent }
    );
    // a table's FIRST fit (holdemfb24, 2026-12-21): nothing is stored yet, every refit cell is new
    const stored = existsSync(join(REPO_ROOT, 'server', fit.table))
      ? await storedCells(id, join(outDir, 'load'))
      : {};
    // the error of each refit cell; the value compared is the refit's own
    const recent = Object.fromEntries(
      Object.entries(refit.recent ?? {}).map(([k, r]) => [
        k,
        { ...r, value: refit.cells[k]?.value ?? r.value },
      ])
    );
    const rows = compareCells(stored, recent, {
      tolerance: f.tolerance !== undefined ? Number(f.tolerance) : 0.03,
      minPlayers: f.minPlayers !== undefined ? Number(f.minPlayers) : DEFAULT_MIN_PLAYERS,
      minStoredN: DEFAULT_MIN_STORED_N,
    });
    const summary = diffSummary(rows, refit.cells);
    const repro = f.reproduce ? reproductionOf(stored, refit.cells) : null;
    const tableOut = join(
      outDir,
      `${basename(fit.table).replace(/(\.data\.ts|\.json)$/, '')}.refit${basename(refit.file).match(/(\.data\.ts|\.json)$/)?.[1] ?? '.json'}`
    );
    writeFileSync(tableOut, readFileSync(refit.file));
    const payload = {
      table: fit.table,
      fit: id,
      generator: fit.generator,
      window: { from, to },
      original: f.reproduce,
      refitFile: tableOut,
      pagesFailed: failed,
      summary: {
        ...summary,
        moved: summary.moved.length,
        onePlayer: summary.onePlayer.length,
        onlyRefit: summary.onlyRefit.length,
      },
      moved: summary.moved,
      onePlayer: summary.onePlayer,
      reproduction: repro,
      rows,
    };
    writeFileSync(join(outDir, 'DIFF.json'), JSON.stringify(payload, null, 1) + '\n');
    const lines = [
      `== REFIT ${fit.table} (${id}) on ${from} .. ${to}${f.reproduce ? ' (its ORIGINAL window)' : ''}`,
      `   refitted table: ${tableOut} (scratch; never copied into server/src by this tool)`,
      `   cells: moved beyond 2 SE ${summary.moved.length}, in ${summary.in}, thin ${summary.thin}, one-player refusals ${summary.onePlayer.length}, stored not reached ${summary.notSeen}, only in the refit ${summary.onlyRefit.length}${failed ? `; ${failed} page(s) unread` : ''}`,
      ...summary.moved.map(
        (x) =>
          `   MOVED ${x.cell}: stored ${r3(x.stored)} (n ${x.storedN}) refit ${r3(x.recent)} se ${r3(x.se)} (n ${x.n}, units ${x.players})`
      ),
      ...summary.onePlayer.map(
        (x) =>
          `   ONE_PLAYER ${x.cell}: largest player ${r3(x.topShare)} of the cell (n ${x.n}, players ${x.players})`
      ),
    ];
    if (repro)
      lines.push(
        `   REPRODUCTION: ${repro.equal} of ${repro.cells} stored cells equal; ${repro.differ.length} differ; ${repro.onlyStored.length} not produced; ${repro.onlyRefit.length} only in the refit`,
        ...repro.differ
          .slice(0, 40)
          .map(
            (d) =>
              `   DIFFERS ${d.cell}: stored ${r3(d.stored.value)} (n ${d.stored.n}) refit ${r3(d.refit.value)} (n ${d.refit.n})`
          )
      );
    writeFileSync(join(outDir, 'DIFF.txt'), lines.join('\n') + '\n');
    if (f.json) out(JSON.stringify({ ...payload, rows: undefined }, null, 1));
    else for (const l of lines) out(l);
    return failed ? 12 : summary.moved.length ? 10 : 0;
  } catch (e) {
    err(`FAILED: ${String(e?.stack ?? e).slice(0, 800)}`);
    return 70;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href)
  process.exitCode = await runCli(process.argv.slice(2));
