#!/usr/bin/env node
/**
 * WHAT THE LIVE HOLD'EM FOLD TABLES PRICE AGAINST WHAT PEOPLE DID, BY POSITION (PLO lead-24 worker rivbluff24,
 * 2026-12-22). READ-ONLY; WEEKLY.
 *
 * WHY. The river fold table went stale for the crowd of Dec 15-21 (priced 50% folds out of position, people folded 30%)
 * and nothing said so: the drift read (horse-measured-table-drift.mjs) compares a table's own cells, and position is
 * not one of them; pooled over positions the same week read 49% against 40%. This read asks the question the bluff is
 * decided on: per position, then position and line, what fold did the table give the bets people really answered, and
 * what did they do? Every person counts once.
 *
 *   node scripts/ops/holdem-fold-price-vs-actual.mjs --days 14 [--end <ISO>] [--pulls <dir>] [--hands-dir <dir>]
 *        [--live-options a,b] [--json]
 *
 * --pulls: the scratch root horse-measured-table-drift.mjs uses (its nlh-actions pages are shared for the same window).
 * STALE: 10 or more people, nobody above 0.30 of the answers, and |actual - priced| beyond 2 standard errors both with
 * everybody and without the most frequent person. No card is read (public actions and the seated accounts only).
 *
 * EXIT (ops-report-exit-codes.mjs): 0 clean; 10 stale where no option that is on bets; 11 act: a stale cell that an ON
 * (on, on_shadow, shadow) option bets on; 12 incomplete (a page or the switch states unread); 14 no cell with 10 people;
 * 64 usage; 70 failed.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { riverAnswerOf } from './holdem-people-river-fold-fit.mjs';
import { turnAnswerOf } from './holdem-people-turn-fold-fit.mjs';
import {
  RECENT_LINES,
  RECENT_MAX_SHARE,
  RECENT_MIN_PEOPLE,
  bettorPositionOf,
  crowdOf,
  liveMultiplierOf,
} from './holdem-people-river-fold-recent-fit.mjs';
import { pullWindow } from './horse-measured-table-pull.mjs';
import {
  EXIT_FAILED,
  EXIT_REPORT_TOO_FEW,
  EXIT_USAGE,
  reportExit,
} from './ops-report-exit-codes.mjs';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const engine = (p) => JSON.parse(readFileSync(join(REPO_ROOT, 'server/src/engine', p), 'utf8'));
export const STALE_SE = 2;

/** The fold prices the read checks: the live tables, and the recent river table on top of the live one. */
export function pricesOf() {
  const river = engine('HorseHoldemPeopleRiverFoldTables.json');
  const turn = engine('HorseHoldemPeopleTurnFoldTables.json');
  const recent = engine('HorseHoldemPeopleRiverFoldRecentTables.json');
  // k: the live modules' HOLDEM_PEOPLE_RIVER_FOLD_PRIOR_OPPS and HOLDEM_PEOPLE_TURN_FOLD_PRIOR_OPPS
  const riverM = (a) => liveMultiplierOf(river, 'river', a.line, a.ratio, 19.9);
  return [
    {
      id: 'river live',
      street: 'river',
      option: 'holdemRiverBluffIsPricedOnPeople',
      multiplier: riverM,
    },
    {
      id: 'river by position (recent crowd)',
      street: 'river',
      option: 'holdemRiverBluffFoldIsPricedByPosition',
      multiplier: (a) => riverM(a) * (recent.cells[`river|${a.position}|${a.line}`]?.rho ?? 1),
    },
    {
      id: 'turn live',
      street: 'turn',
      option: 'holdemTurnBluffIsPricedOnPeople',
      multiplier: (a) => liveMultiplierOf(turn, 'turn', a.line, a.ratio, 44.4),
      // the turn option bets only after a checked-through flop: a stale cell of another line prices no bet of its own
      lines: ['chk'],
    },
  ];
}

/** One price against the answers of its street: a row per position and per position and line. */
export function priceVersusActual(price, answers) {
  const rows = [];
  for (const position of ['ip', 'oop'])
    for (const line of [null, ...RECENT_LINES]) {
      const own = answers.filter((a) => a.position === position && (!line || a.line === line));
      if (!own.length) continue;
      const c = crowdOf(
        own.map((a) => ({
          user: a.user,
          fold: a.fold,
          expected: Math.max(0.01, Math.min(0.95, price.multiplier(a) * a.eq)),
        }))
      );
      const judged =
        c.people >= RECENT_MIN_PEOPLE && c.topShare <= RECENT_MAX_SHARE && c.seNoTop !== null;
      const stale =
        judged &&
        Math.abs(c.diff) > STALE_SE * c.se &&
        Math.abs(c.diffNoTop) > STALE_SE * c.seNoTop &&
        c.diff * c.diffNoTop > 0;
      rows.push({
        cell: `${position}${line ? ` ${line}` : ''}`,
        ...c,
        priced: !price.lines || price.lines.includes(line),
        status: stale ? 'STALE' : judged ? 'IN' : 'THIN',
      });
    }
  return rows;
}

export function answersOfHands(hands) {
  const out = { river: [], turn: [] };
  for (const h of hands) {
    if (!h || h.t) continue;
    for (const [street, of] of [
      ['river', riverAnswerOf],
      ['turn', turnAnswerOf],
    ]) {
      const a = of(h);
      if (a && !a.horse) out[street].push({ ...a, position: bettorPositionOf(h, street) });
    }
  }
  return out;
}

/** The exit of a read: live = the set of options that are on, or null when unknown. */
export function exitOf(reports, { live = null, incomplete = false } = {}) {
  const rows = reports.flatMap((r) => r.rows.map((x) => ({ ...x, option: r.option })));
  const stale = rows.filter((x) => x.status === 'STALE');
  if (!incomplete && !rows.some((x) => x.status !== 'THIN')) return EXIT_REPORT_TOO_FEW;
  return reportExit({
    act: stale.some((x) => x.priced && live?.has(x.option)),
    incomplete: incomplete || live === null,
    flags: stale.length > 0,
  });
}

function parse(argv) {
  const f = { days: 14, json: false };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--json') f.json = true;
    else if (['--days', '--end', '--pulls', '--hands-dir', '--live-options'].includes(a)) {
      if (i + 1 >= argv.length) throw new Error(`${a} needs a value`);
      f[a.slice(2)] = argv[++i];
    } else throw new Error(`unknown argument ${a}`);
  }
  if (!(Number(f.days) > 0)) throw new Error('--days must be a positive number');
  if (f.end !== undefined && Number.isNaN(Date.parse(f.end)))
    throw new Error('--end is not a date');
  return f;
}

export async function runCli(argv, deps = {}) {
  const out = deps.stdout ?? ((s) => process.stdout.write(s + '\n'));
  const err = deps.stderr ?? ((s) => process.stderr.write(s + '\n'));
  let f;
  try {
    f = parse(argv);
  } catch (e) {
    err(`usage: ${e.message} (see the header of scripts/ops/holdem-fold-price-vs-actual.mjs)`);
    return EXIT_USAGE;
  }
  try {
    const to = f.end ? new Date(f.end) : new Date();
    const from = new Date(to.getTime() - Number(f.days) * 864e5);
    const needsDb = !f['hands-dir'] || f['live-options'] === undefined;
    const query = needsDb
      ? (deps.query ?? (await import('./horse-exploit-report.mjs')).queryReadOnly)
      : null;
    let live = null;
    if (f['live-options'] !== undefined)
      live = new Set(f['live-options'].split(',').filter(Boolean));
    else
      try {
        live = new Set(
          query(
            "SELECT option FROM public.ca_horse_style_switch WHERE state IN ('on','on_shadow','shadow')"
          ).map((r) => r.option)
        );
      } catch (e) {
        err(`the switch states could not be read (${String(e?.message ?? e).slice(0, 120)})`);
      }
    let dir = f['hands-dir'] ? resolve(f['hands-dir']) : null;
    let failed = 0;
    if (!dir) {
      const stamp = `${from.toISOString()}_${to.toISOString()}`.replace(/[:.]/g, '');
      dir = join(
        resolve(f.pulls ?? join(tmpdir(), 'horse-measured-table-drift', stamp)),
        'nlh-actions'
      );
      failed = pullWindow({
        kind: 'nlh-actions',
        from: from.toISOString(),
        to: to.toISOString(),
        dir,
        query,
        log: err,
      }).failed;
    }
    const hands = readdirSync(dir)
      .filter((x) => x.endsWith('.json'))
      .sort()
      .flatMap((x) => JSON.parse(readFileSync(join(dir, x), 'utf8')));
    const answers = answersOfHands(hands);
    const reports = pricesOf().map((p) => ({
      id: p.id,
      option: p.option,
      on: live ? live.has(p.option) : null,
      rows: priceVersusActual(p, answers[p.street]),
    }));
    const code = exitOf(reports, { live, incomplete: failed > 0 });
    if (f.json)
      out(JSON.stringify({ from, to, hands: hands.length, reports, exit: code }, null, 1));
    else {
      out(
        `HOLD'EM FOLD PRICES AGAINST PEOPLE, by the bettor's position (each person once): ${f['hands-dir'] ? `hands of ${dir}` : `${from.toISOString()} .. ${to.toISOString()}`}, ${hands.length} hands`
      );
      const p = (x) => (x === null ? '-' : `${Math.round(100 * x)}%`);
      for (const r of reports) {
        out(`${r.id} (${r.option}: ${r.on === null ? 'state unknown' : r.on ? 'ON' : 'not on'})`);
        for (const x of r.rows)
          out(
            `   ${x.status.padEnd(5)} ${x.cell.padEnd(9)} priced ${p(x.expected)} folded ${p(x.actual)} (${x.diff >= 0 ? '+' : ''}${(100 * x.diff).toFixed(0)} +/- ${x.se === null ? '-' : (100 * x.se).toFixed(0)} points; ${x.people} people, ${x.answers} answers, most frequent ${p(x.topShare)})${x.priced ? '' : ' [the option does not bet here]'}`
          );
      }
      out(`EXIT ${code}`);
    }
    return code;
  } catch (e) {
    err(`FAILED: ${String(e?.stack ?? e).slice(0, 600)}`);
    return EXIT_FAILED;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href)
  process.exitCode = await runCli(process.argv.slice(2));
