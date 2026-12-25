#!/usr/bin/env node
/**
 * HOURLY HORSE DECISION LATENCY SINCE BOOT (read-only; PLO lead-24 worker slow24, 2026-12-20).
 *
 * On Dec 20 the share of full-table tournament decisions over 50 ms rose from 3.5% to 48.6% in 3.5 hours after the
 * 7 PM boot and was read as "the engine slows as the process ages". It was not: across the 10 PM restart the same
 * tournaments went from 32.6% to 42.4% on the FRESH process, small events stayed near 0% at every uptime, and the
 * rise followed the stage of the one 818-entrant event (Phase 7's field ICM costs more as the field shrinks toward
 * the money). Root cause: docs/horse-root-causes.d/horse-decisions-looked-slower-with-uptime-it-was-big-field-stage.md.
 * This read keeps that question answerable every hour, per worker, with the two populations that tell uptime from
 * stage apart: cash decisions (no tournament stage) and tournament decisions.
 *
 * What it reads (one bounded SELECT, counts only): ca_horse_decision_records since a boot instant, per hour since boot,
 * per worker (record field w), per format: decisions, sk (the deciding worker took over 50 ms; the post-action
 * shadow stage was skipped), cs (a tournament utility evaluation stopped on its budget). Per-decision milliseconds are
 * not stored per hour anywhere; the report adds the daily means of horse_decision_latency for the UTC days covered.
 *
 * Flag (declared, never tuned after a read): for any worker and format, the LAST FULL HOUR's sk rate is more than
 * SLOWDOWN_FACTOR (2.0) times the FIRST hour's, and at least SLOWDOWN_FLOOR_PTS (1.0) percentage points above it,
 * with at least MIN_PER_HOUR (300) decisions in both hours. A cash flag is the uptime/load signal; a tournament flag
 * alone is usually stage (big-field events late in their life): before calling it uptime, compare the same events
 * after the next restart (the report prints the restart rule).
 *
 * Usage: node scripts/ops/horse-decision-latency-by-hour.mjs --since <boot ISO> [--until ISO] [--json] [--sql]
 *          [--from-json file] [--supabase-workdir dir]
 * Exit (scripts/ops/ops-report-exit-codes.mjs): 0 clean; 10 a slowdown flag; 14 no full hour after the first yet or too
 * few decisions to judge; 64 bad arguments; 70 a failed read.
 * Security: read-only session (read-only transaction, statement timeout), aggregate counts only: no record, hand id,
 * player or card leaves the database.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  EXIT_CLEAN,
  EXIT_FAILED,
  EXIT_REPORT_FLAGS,
  EXIT_REPORT_TOO_FEW,
  EXIT_USAGE,
} from './ops-report-exit-codes.mjs';

const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/;
const MAX_HOURS = 24;
export const SLOWDOWN_FACTOR = 2.0;
export const SLOWDOWN_FLOOR_PTS = 1.0;
export const MIN_PER_HOUR = 300;
export const LATENCY_SCOPES = Object.freeze([
  'nlh',
  'plo4',
  'plo5',
  'plo6',
  'phase15_node_tournament_utility',
  'phase13_utility',
]);

export function buildSql(sinceMs, untilMs) {
  const s = new Date(sinceMs).toISOString();
  const u = new Date(untilMs).toISOString();
  const d0 = s.slice(0, 10);
  const d1 = u.slice(0, 10);
  const scopes = LATENCY_SCOPES.map((x) => `'${x}'`).join(',');
  return (
    `WITH r AS (SELECT played_at, tournament, decisions FROM public.ca_horse_decision_records WHERE played_at >= '${s}'::timestamptz AND played_at < '${u}'::timestamptz), ` +
    `e AS (SELECT floor(extract(epoch FROM r.played_at - '${s}'::timestamptz) / 3600)::int AS h, coalesce(x->>'w', '?') AS w, CASE WHEN r.tournament THEN 'tournament' ELSE 'cash' END AS f, (x ? 'sk') AS sk, (x ? 'cs') AS cs FROM r, jsonb_array_elements(r.decisions) x WHERE x ? 'o'), ` +
    `g AS (SELECT h, w, f, count(*) AS n, count(*) FILTER (WHERE sk) AS sk, count(*) FILTER (WHERE cs) AS cs FROM e GROUP BY h, w, f) ` +
    `SELECT json_build_object('cells', (SELECT coalesce(json_agg(json_build_object('h', h, 'w', w, 'f', f, 'n', n, 'sk', sk, 'cs', cs) ORDER BY h, w, f), '[]'::json) FROM g), ` +
    `'latency', (SELECT coalesce(json_agg(json_build_object('day', day, 'scope', scope, 'samples', samples, 'meanMs', round((total_ms / nullif(samples, 0))::numeric, 2)) ORDER BY day, scope), '[]'::json) FROM public.horse_decision_latency WHERE day BETWEEN '${d0}'::date AND '${d1}'::date AND scope IN (${scopes}))) AS latency_by_hour`
  );
}

const rate = (c) => (c && c.n ? (100 * c.sk) / c.n : 0);

/** The verdict: { verdict, exit, fullHours, last, flags: [{w, f, first, last, firstN, lastN}], cells }. */
export function judge(read, { sinceMs, untilMs }) {
  const cells = Array.isArray(read?.cells) ? read.cells : [];
  const fullHours = Math.floor((untilMs - sinceMs) / 3_600_000);
  const last = fullHours - 1;
  const at = (h, w, f) => cells.find((c) => c.h === h && c.w === w && c.f === f);
  const flags = [];
  let judged = 0;
  if (last >= 1) {
    const pairs = new Set(cells.map((c) => `${c.w}|${c.f}`));
    for (const p of [...pairs].sort()) {
      const [w, f] = p.split('|');
      const a = at(0, w, f);
      const b = at(last, w, f);
      if (!a || !b || a.n < MIN_PER_HOUR || b.n < MIN_PER_HOUR) continue;
      judged++;
      const ra = rate(a);
      const rb = rate(b);
      if (rb > SLOWDOWN_FACTOR * ra && rb - ra >= SLOWDOWN_FLOOR_PTS)
        flags.push({ w, f, first: ra, last: rb, firstN: a.n, lastN: b.n });
    }
  }
  let verdict = 'CLEAN';
  let exit = EXIT_CLEAN;
  if (last < 1 || judged === 0) [verdict, exit] = ['TOO FEW', EXIT_REPORT_TOO_FEW];
  else if (flags.length) [verdict, exit] = ['SLOWER', EXIT_REPORT_FLAGS];
  return { verdict, exit, fullHours, last, judged, flags, cells, latency: read?.latency ?? [] };
}

export function formatText(j, { sinceMs, untilMs }) {
  const chi = (t) => new Date(t).toLocaleString('en-US', { timeZone: 'America/Chicago' });
  const hours = [...new Set(j.cells.map((c) => c.h))].sort((a, b) => a - b);
  const keys = [...new Set(j.cells.map((c) => `${c.w}|${c.f}`))].sort();
  const pct = (c) => (c ? `${rate(c).toFixed(1)}% (${c.n})` : '-');
  const csPct = (c) => (c && c.n ? `${((100 * c.cs) / c.n).toFixed(1)}%` : '-');
  const lines = [
    `# Horse decision latency by hour since boot: ${chi(sinceMs)} to ${chi(untilMs)} Chicago`,
    '',
    'sk = share of decisions whose deciding worker took over 50 ms (n in brackets); cs = share with a tournament utility budget stop.',
    '',
    `| hour since boot | ${keys.map((k) => `w${k.replace('|', ' ')} sk`).join(' | ')} | ${keys
      .filter((k) => k.endsWith('tournament'))
      .map((k) => `w${k.split('|')[0]} cs`)
      .join(' | ')} |`,
    `|---|${keys.map(() => '---').join('|')}|${keys
      .filter((k) => k.endsWith('tournament'))
      .map(() => '---')
      .join('|')}|`,
    ...hours.map((h) => {
      const row = keys.map((k) => pct(j.cells.find((c) => c.h === h && `${c.w}|${c.f}` === k)));
      const cs = keys
        .filter((k) => k.endsWith('tournament'))
        .map((k) => csPct(j.cells.find((c) => c.h === h && `${c.w}|${c.f}` === k)));
      return `| ${h}${h > j.last ? ' (partial)' : ''} | ${row.join(' | ')} | ${cs.join(' | ')} |`;
    }),
    '',
    `Daily decision ms (horse_decision_latency, UTC days): ${j.latency.map((l) => `${l.day} ${l.scope} ${l.meanMs} ms (${l.samples})`).join('; ') || 'none'}`,
    '',
    `Rule: flag when the last full hour's sk is more than ${SLOWDOWN_FACTOR}x the first hour's and ${SLOWDOWN_FLOOR_PTS} point(s) above it, ${MIN_PER_HOUR}+ decisions in both, per worker and format.`,
    'A tournament flag alone is usually big-field stage, not uptime: compare the same events across the next restart before calling it uptime.',
    '',
    `VERDICT=${j.verdict}${
      j.flags.length
        ? ` (${j.flags.map((x) => `w${x.w} ${x.f} ${x.first.toFixed(1)}% -> ${x.last.toFixed(1)}%`).join('; ')})`
        : ''
    }`,
  ];
  return lines.join('\n');
}

export function parseArgs(argv) {
  const o = {
    since: null,
    until: null,
    json: false,
    sql: false,
    fromJson: null,
    supabaseWorkdir: null,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const v = () => {
      if (argv[i + 1] === undefined) throw new Error(`${a} needs a value`);
      return argv[++i];
    };
    if (a === '--since' || a === '--until') {
      const t = v();
      if (!ISO.test(t)) throw new Error(`${a} needs an ISO instant with a zone`);
      o[a.slice(2)] = Date.parse(t);
    } else if (a === '--json') o.json = true;
    else if (a === '--sql') o.sql = true;
    else if (a === '--from-json') o.fromJson = v();
    else if (a === '--supabase-workdir') o.supabaseWorkdir = v();
    else if (a === '-h' || a === '--help') o.help = true;
    else throw new Error(`Unknown argument: ${a}`);
  }
  if (!o.help && o.since === null) throw new Error('--since <boot ISO> is required');
  return o;
}

export async function runCli(argv, deps = {}) {
  const stdout = deps.stdout ?? ((s) => process.stdout.write(`${s}\n`));
  const stderr = deps.stderr ?? ((s) => process.stderr.write(`${s}\n`));
  let o;
  try {
    o = parseArgs(argv);
  } catch (e) {
    stderr(`Error: ${e.message}`);
    return EXIT_USAGE;
  }
  if (o.help) {
    stdout(readFileSync(fileURLToPath(import.meta.url), 'utf8').split('*/')[0]);
    return EXIT_CLEAN;
  }
  try {
    const now = deps.now ? deps.now() : Date.now();
    const untilMs = Math.min(o.until ?? now, o.since + MAX_HOURS * 3_600_000);
    if (untilMs <= o.since) throw new Error('--until must be after --since');
    const sql = buildSql(o.since, untilMs);
    if (o.sql) {
      stdout(sql);
      return EXIT_CLEAN;
    }
    let read;
    if (o.fromJson) read = JSON.parse(readFileSync(o.fromJson, 'utf8'));
    else {
      const query = deps.query ?? (await import('./horse-exploit-report.mjs')).queryReadOnly;
      const raw = query(sql, { supabaseWorkdir: o.supabaseWorkdir });
      const row = Array.isArray(raw) ? raw[0] : raw;
      read =
        typeof row?.latency_by_hour === 'string'
          ? JSON.parse(row.latency_by_hour)
          : row?.latency_by_hour;
      if (!read) throw new Error('unexpected query output');
    }
    const j = judge(read, { sinceMs: o.since, untilMs });
    stdout(
      o.json
        ? JSON.stringify({ sinceMs: o.since, untilMs, ...j }, null, 2)
        : formatText(j, { sinceMs: o.since, untilMs })
    );
    return j.exit;
  } catch (e) {
    stderr(`Failed: ${e instanceof Error ? e.message : String(e)}`);
    return EXIT_FAILED;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  runCli(process.argv.slice(2)).then((code) => {
    process.exitCode = code;
  });
}
