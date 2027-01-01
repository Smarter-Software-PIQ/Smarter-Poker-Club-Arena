#!/usr/bin/env node
/**
 * READ-ONLY TOP-WINNER LINE ATTRIBUTION WATCHBOARD (2026-12-29).
 *
 * Identifies any player beating Horses by more than `--z` standard errors (default 2.5 SE) above
 * break-even over `>= --min-matches` (default 30) HU/Spin matches or `>= --min-hands` (default 500)
 * hands, broken down by game/format and public action line (preflop open/limp/3-bet, flop/turn/river bet).
 *
 * Security & privacy invariants (matching horse-first-decision-knowledge.mjs & horse-exploit-report.mjs):
 *   - Read-only WITH ... SELECT only via `supabase db query --linked -o json --agent=no` behind
 *     `SET TRANSACTION READ ONLY; SET LOCAL statement_timeout = '60s';` (`assertReadOnlySql` refuses
 *     any non-read-only statement);
 *   - Salted hash `left(md5(salt || user_id::text), 10)` computed inside SQL — never emits real
 *     player IDs, names, emails, hand IDs, or unshown hole cards;
 *   - Never reads `.env` or database credentials.
 *
 * Usage:
 *   node scripts/ops/horse-top-winner-watchboard.mjs [options]
 *
 * Options:
 *   --days <N>                Lookback window in days (default 14, max 92)
 *   --until <ISO>             Window end instant with timezone (default now)
 *   --min-hands <N>           Minimum hands to qualify (default 500)
 *   --min-matches <N>         Minimum HU/Spin matches to qualify (default 30)
 *   --z <number>              Standard-error threshold above break-even (default 2.5)
 *   --json                    Emit JSON report
 *   --sql                     Print the read-only SQL and exit 0
 *   --from-json <file>        Judge saved query rows / JSON without querying the database
 *   --supabase-workdir <dir>  Override auto-resolved linked Supabase workdir
 *   -h, --help                Show usage
 *
 * Exit codes (scripts/ops/ops-report-exit-codes.mjs):
 *   0  clean (no player flagged)
 *   11 ACT (one or more players flagged above threshold)
 *   64 bad arguments
 *   70 query or runtime failure
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  assertReadOnlySql,
  parseSupabaseJsonOutput,
  resolveLinkedSupabaseWorkdir,
} from './holdem-blanket-scoreboard-lib.mjs';
import {
  EXIT_CLEAN,
  EXIT_FAILED,
  EXIT_REPORT_ACT,
  EXIT_USAGE,
} from './ops-report-exit-codes.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, '..', '..');

export const DEFAULT_DAYS = 14;
export const MAX_DAYS = 92;
export const DEFAULT_MIN_HANDS = 500;
export const DEFAULT_MIN_MATCHES = 30;
export const DEFAULT_Z_THRESHOLD = 2.5;
export const STATEMENT_TIMEOUT_SECONDS = 60;

export const ACTION_LINES = Object.freeze([
  'preflop_open',
  'preflop_limp',
  'preflop_3bet',
  'flop_bet',
  'turn_bet',
  'river_bet',
]);

export const READ_ONLY_SESSION_PREFIX = `SET TRANSACTION READ ONLY; SET LOCAL statement_timeout = '${STATEMENT_TIMEOUT_SECONDS}s'; `;

const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,6})?)?(Z|[+-]\d{2}:?\d{2})$/;
const HEX_SALT_RE = /^[0-9a-f]{8,64}$/;
const DAY_MS = 86_400_000;

export const USAGE = `Usage: node scripts/ops/horse-top-winner-watchboard.mjs [options]

Flag any player beating Horses by > --z SE above break-even over >= --min-matches HU/Spin matches
or >= --min-hands hands, broken down by game/format and public action line.

Options:
  --days <N>                Lookback window in days (default ${DEFAULT_DAYS}, 1..${MAX_DAYS})
  --until <ISO>             Window end instant with timezone (default now)
  --min-hands <N>           Minimum hands to qualify (default ${DEFAULT_MIN_HANDS})
  --min-matches <N>         Minimum HU/Spin matches to qualify (default ${DEFAULT_MIN_MATCHES})
  --z <number>              SE threshold above break-even (default ${DEFAULT_Z_THRESHOLD})
  --json                    Emit JSON report
  --sql                     Print read-only SQL and exit
  --from-json <file>        Judge saved query rows JSON without querying
  --supabase-workdir <dir>  Override linked Supabase workdir
  -h, --help                Show this help text
`;

function parseWholeNumber(name, raw, lo, hi) {
  if (!/^\d+$/.test(String(raw ?? ''))) throw new Error(`${name} takes a whole number`);
  const n = Number(raw);
  if (!Number.isInteger(n) || n < lo || n > hi) {
    throw new Error(`${name} must be between ${lo} and ${hi}`);
  }
  return n;
}

export function parseArgs(argv) {
  const o = {
    days: DEFAULT_DAYS,
    untilMs: null,
    minHands: DEFAULT_MIN_HANDS,
    minMatches: DEFAULT_MIN_MATCHES,
    zThreshold: DEFAULT_Z_THRESHOLD,
    json: false,
    sql: false,
    fromJson: null,
    supabaseWorkdir: null,
    help: false,
  };
  const args = Array.isArray(argv) ? argv : [];
  const need = (i, flag) => {
    if (args[i] === undefined) throw new Error(`${flag} requires a value`);
    return args[i];
  };
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--days') o.days = parseWholeNumber(a, need(++i, a), 1, MAX_DAYS);
    else if (a === '--min-hands') o.minHands = parseWholeNumber(a, need(++i, a), 1, 100_000);
    else if (a === '--min-matches') o.minMatches = parseWholeNumber(a, need(++i, a), 1, 10_000);
    else if (a === '--z') {
      const v = Number(need(++i, a));
      if (!Number.isFinite(v) || v < 0.5 || v > 10) {
        throw new Error('--z must be a finite number between 0.5 and 10');
      }
      o.zThreshold = v;
    } else if (a === '--until') {
      const raw = String(need(++i, a)).trim();
      if (!ISO_RE.test(raw) || Number.isNaN(Date.parse(raw))) {
        throw new Error('--until needs an ISO instant with a timezone');
      }
      o.untilMs = Date.parse(raw);
    } else if (a === '--json') o.json = true;
    else if (a === '--sql') o.sql = true;
    else if (a === '--from-json') o.fromJson = need(++i, a);
    else if (a === '--supabase-workdir') o.supabaseWorkdir = need(++i, a);
    else if (a === '-h' || a === '--help') o.help = true;
    else throw new Error(`Unknown argument: ${a}`);
  }
  return o;
}

/**
 * Build the single bounded read-only WITH ... SELECT query.
 * - Salted hash `left(md5(salt || user_id::text), 10)` ensures no raw player ID, name, or card leaves SQL.
 * - Uses `ca_hand_facts` (never pruned) via lateral PK probe + `hand_history.actions` public voluntary actions only.
 */
export function buildWatchboardSql({ sinceMs, untilMs, salt }) {
  if (!Number.isFinite(sinceMs) || !Number.isFinite(untilMs) || !(sinceMs < untilMs)) {
    throw new Error('buildWatchboardSql requires finite sinceMs < untilMs');
  }
  if (untilMs - sinceMs > MAX_DAYS * DAY_MS) {
    throw new Error(`window may not exceed ${MAX_DAYS} days`);
  }
  if (!HEX_SALT_RE.test(String(salt ?? ''))) {
    throw new Error('salt must be 8-64 lowercase hex characters');
  }
  const sinceIso = new Date(sinceMs).toISOString();
  const untilIso = new Date(untilMs).toISOString();

  return `WITH people AS MATERIALIZED (
  SELECT id
  FROM public.profiles
  WHERE is_horse IS NOT TRUE
    AND status IS DISTINCT FROM 'deleted'
), hh AS MATERIALIZED (
  SELECT h.id AS hand_id,
         h.tournament_id,
         lower(coalesce(h.game_variant, 'nlh')) AS game_variant,
         coalesce(h.big_blind, 0)::float8 AS big_blind,
         jsonb_array_length(coalesce(h.players, '[]'::jsonb)) AS n_players,
         h.players,
         h.actions
  FROM public.hand_history h
  WHERE h.has_human
    AND h.created_at >= TIMESTAMPTZ '${sinceIso}'
    AND h.created_at < TIMESTAMPTZ '${untilIso}'
    AND h.bomb_pot IS NULL
    AND coalesce(h.big_blind, 0) > 0
    AND jsonb_typeof(h.players) = 'array'
    AND jsonb_typeof(h.actions) = 'array'
), seated AS MATERIALIZED (
  SELECT DISTINCT h.hand_id, h.tournament_id, h.game_variant, h.big_blind, h.n_players, p.id AS user_id
  FROM hh h
  CROSS JOIN LATERAL jsonb_array_elements(h.players) e
  JOIN people p ON p.id::text = e->>'userId'
), vs_horse AS MATERIALIZED (
  SELECT s.*,
         count(*) OVER (PARTITION BY s.hand_id) AS people_in_hand,
         (f.net::float8 / s.big_blind) AS net_bb,
         CASE
           WHEN s.tournament_id IS NULL THEN
             s.game_variant || ' cash ' || CASE WHEN s.n_players <= 2 THEN 'hu' ELSE 'ring' END
           WHEN s.n_players <= 2 THEN s.game_variant || ' tournament hu'
           WHEN s.n_players = 3 THEN s.game_variant || ' tournament spin'
           ELSE s.game_variant || ' tournament mtt'
         END AS game_format
  FROM seated s
  LEFT JOIN LATERAL (
    SELECT x.net
    FROM public.ca_hand_facts x
    WHERE x.hand_id = s.hand_id AND x.user_id = s.user_id
    LIMIT 1
  ) f ON true
  WHERE f.net IS NOT NULL
), eligible AS MATERIALIZED (
  SELECT *
  FROM vs_horse
  WHERE people_in_hand < n_players
), acts AS MATERIALIZED (
  SELECT h.hand_id,
         t.o,
         lower(coalesce(t.a->>'stage', '')) AS street,
         lower(coalesce(t.a->>'action', '')) AS act,
         t.a->>'userId' AS uid,
         coalesce((t.a->>'amount')::float8, 0) AS amt,
         coalesce((t.a->'publicNode'->>'currentBet')::float8, 0) AS cb,
         (coalesce(t.a->>'origin', '') <> 'forced'
          AND lower(coalesce(t.a->>'action', '')) IN ('call', 'bet', 'raise', 'all_in', 'allin')) AS vol
  FROM hh h
  JOIN (SELECT DISTINCT hand_id FROM eligible) eh ON eh.hand_id = h.hand_id
  CROSS JOIN LATERAL jsonb_array_elements(h.actions) WITH ORDINALITY t(a, o)
  WHERE t.a->>'userId' IS NOT NULL
), act_seq AS MATERIALIZED (
  SELECT a.*,
         (a.vol AND (a.act IN ('bet', 'raise') OR (a.act IN ('all_in', 'allin') AND a.amt > a.cb + 0.000001))) AS is_agg,
         count(*) FILTER (
           WHERE a.vol AND a.street = 'preflop'
             AND (a.act IN ('bet', 'raise') OR (a.act IN ('all_in', 'allin') AND a.amt > a.cb + 0.000001))
         ) OVER (PARTITION BY a.hand_id ORDER BY a.o ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING) AS prior_pf_raises
  FROM acts a
), hand_lines AS MATERIALIZED (
  SELECT hand_id,
         uid,
         bool_or(street = 'preflop' AND is_agg AND prior_pf_raises = 0) AS did_pf_open,
         bool_or(street = 'preflop' AND vol AND act = 'call' AND prior_pf_raises = 0) AS did_pf_limp,
         bool_or(street = 'preflop' AND is_agg AND prior_pf_raises >= 1) AS did_pf_3bet,
         bool_or(street = 'flop' AND is_agg) AS did_flop_bet,
         bool_or(street = 'turn' AND is_agg) AS did_turn_bet,
         bool_or(street = 'river' AND is_agg) AS did_river_bet
  FROM act_seq
  GROUP BY hand_id, uid
), joined AS (
  SELECT left(md5('${salt}' || e.user_id::text), 10) AS player_key,
         e.game_format,
         e.tournament_id,
         e.net_bb,
         coalesce(l.did_pf_open, false) AS did_pf_open,
         coalesce(l.did_pf_limp, false) AS did_pf_limp,
         coalesce(l.did_pf_3bet, false) AS did_pf_3bet,
         coalesce(l.did_flop_bet, false) AS did_flop_bet,
         coalesce(l.did_turn_bet, false) AS did_turn_bet,
         coalesce(l.did_river_bet, false) AS did_river_bet
  FROM eligible e
  LEFT JOIN hand_lines l ON l.hand_id = e.hand_id AND l.uid = e.user_id::text
), agg AS (
  SELECT player_key,
         game_format,
         count(*)::int AS hands,
         count(DISTINCT tournament_id) FILTER (
           WHERE game_format LIKE '% tournament hu' OR game_format LIKE '% tournament spin'
         )::int AS matches,
         round(sum(net_bb)::numeric, 4)::float8 AS net_bb,
         round(sum(net_bb * net_bb)::numeric, 4)::float8 AS net_bb_sq,
         count(*) FILTER (WHERE did_pf_open)::int AS preflop_open_n,
         round(coalesce(sum(net_bb) FILTER (WHERE did_pf_open), 0)::numeric, 4)::float8 AS preflop_open_net_bb,
         count(*) FILTER (WHERE did_pf_limp)::int AS preflop_limp_n,
         round(coalesce(sum(net_bb) FILTER (WHERE did_pf_limp), 0)::numeric, 4)::float8 AS preflop_limp_net_bb,
         count(*) FILTER (WHERE did_pf_3bet)::int AS preflop_3bet_n,
         round(coalesce(sum(net_bb) FILTER (WHERE did_pf_3bet), 0)::numeric, 4)::float8 AS preflop_3bet_net_bb,
         count(*) FILTER (WHERE did_flop_bet)::int AS flop_bet_n,
         round(coalesce(sum(net_bb) FILTER (WHERE did_flop_bet), 0)::numeric, 4)::float8 AS flop_bet_net_bb,
         count(*) FILTER (WHERE did_turn_bet)::int AS turn_bet_n,
         round(coalesce(sum(net_bb) FILTER (WHERE did_turn_bet), 0)::numeric, 4)::float8 AS turn_bet_net_bb,
         count(*) FILTER (WHERE did_river_bet)::int AS river_bet_n,
         round(coalesce(sum(net_bb) FILTER (WHERE did_river_bet), 0)::numeric, 4)::float8 AS river_bet_net_bb
  FROM joined
  GROUP BY player_key, game_format
)
SELECT coalesce(jsonb_agg(to_jsonb(agg) ORDER BY net_bb DESC), '[]'::jsonb) AS watchboard_rows
FROM agg`;
}

const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);

function emptyLineMap() {
  const out = {};
  for (const line of ACTION_LINES) out[line] = { n: 0, netBb: 0 };
  return out;
}

function readLineFromRow(row, line) {
  if (row?.lines && typeof row.lines === 'object' && row.lines[line]) {
    return {
      n: Math.max(0, num(row.lines[line].n)),
      netBb: num(row.lines[line].netBb ?? row.lines[line].net_bb),
    };
  }
  return {
    n: Math.max(0, num(row?.[`${line}_n`])),
    netBb: num(row?.[`${line}_net_bb`]),
  };
}

function isHuOrSpinFormat(gameFormat) {
  const f = String(gameFormat ?? '').toLowerCase();
  return /\b(hu|heads-up|spin)\b/.test(f);
}

/**
 * Pure aggregation and judging of top winners against Horses.
 * Merges rows by (playerKey, gameFormat), computes bb/100, standard error, z-score above break-even,
 * and attributes performance across the 6 public action lines.
 */
export function judgeTopWinners(
  rows,
  {
    minHands = DEFAULT_MIN_HANDS,
    minMatches = DEFAULT_MIN_MATCHES,
    zThreshold = DEFAULT_Z_THRESHOLD,
  } = {}
) {
  if (!Number.isFinite(minHands) || minHands < 1) throw new Error('minHands must be >= 1');
  if (!Number.isFinite(minMatches) || minMatches < 1) throw new Error('minMatches must be >= 1');
  if (!Number.isFinite(zThreshold) || zThreshold <= 0) throw new Error('zThreshold must be > 0');

  const merged = new Map();
  for (const raw of Array.isArray(rows) ? rows : []) {
    if (!raw || typeof raw !== 'object') continue;
    const playerKey = String(raw.playerKey ?? raw.player_key ?? '').trim();
    const gameFormat = String(raw.gameFormat ?? raw.game_format ?? 'unknown').trim();
    if (!playerKey) continue;
    const k = `${playerKey}\0${gameFormat}`;
    let acc = merged.get(k);
    if (!acc) {
      acc = {
        playerKey,
        gameFormat,
        hands: 0,
        matches: 0,
        netBb: 0,
        netBbSq: 0,
        lines: emptyLineMap(),
      };
      merged.set(k, acc);
    }
    acc.hands += Math.max(0, num(raw.hands));
    acc.matches += Math.max(0, num(raw.matches));
    acc.netBb += num(raw.netBb ?? raw.net_bb);
    acc.netBbSq += Math.max(0, num(raw.netBbSq ?? raw.net_bb_sq));
    for (const line of ACTION_LINES) {
      const l = readLineFromRow(raw, line);
      acc.lines[line].n += l.n;
      acc.lines[line].netBb += l.netBb;
    }
  }

  const entries = [];
  for (const acc of merged.values()) {
    const hands = acc.hands;
    const meanPerHand = hands > 0 ? acc.netBb / hands : 0;
    const bb100 = meanPerHand * 100;
    const sumSqCentered = hands > 0 ? Math.max(0, acc.netBbSq - (acc.netBb * acc.netBb) / hands) : 0;
    const variance = hands > 1 ? sumSqCentered / (hands - 1) : 0;
    const sePerHand = hands > 0 ? Math.sqrt(variance / hands) : 0;
    const seBb100 = sePerHand * 100;
    const zScore =
      hands > 0 && sePerHand > 0
        ? meanPerHand / sePerHand
        : hands > 0 && acc.netBb > 0 && acc.netBbSq === 0
          ? 0
          : 0;
    const huOrSpin = isHuOrSpinFormat(acc.gameFormat) || acc.matches > 0;
    const qualifiedByHands = hands >= minHands;
    const qualifiedByMatches = huOrSpin && acc.matches >= minMatches;
    const qualified = qualifiedByHands || qualifiedByMatches;
    const flagged = qualified && acc.netBb > 0 && zScore > zThreshold;

    const lineAttribution = {};
    for (const line of ACTION_LINES) {
      const { n, netBb } = acc.lines[line];
      lineAttribution[line] = {
        n,
        rate: hands > 0 ? n / hands : 0,
        netBb,
        bb100: n > 0 ? (netBb / n) * 100 : 0,
        shareOfNetBb: acc.netBb > 0 ? netBb / acc.netBb : 0,
      };
    }
    const topLines = ACTION_LINES.map((line) => ({ line, ...lineAttribution[line] }))
      .filter((l) => l.n > 0)
      .sort((a, b) => b.netBb - a.netBb)
      .slice(0, 3);

    entries.push({
      playerKey: acc.playerKey,
      gameFormat: acc.gameFormat,
      hands,
      matches: acc.matches,
      netBb: acc.netBb,
      bb100,
      seBb100,
      zScore,
      qualified,
      qualifiedBy: qualifiedByHands && qualifiedByMatches
        ? 'hands+matches'
        : qualifiedByHands
          ? 'hands'
          : qualifiedByMatches
            ? 'matches'
            : 'none',
      flagged,
      lines: lineAttribution,
      topLines,
    });
  }

  entries.sort((a, b) => b.zScore - a.zScore || b.netBb - a.netBb || a.playerKey.localeCompare(b.playerKey));
  const qualified = entries.filter((e) => e.qualified);
  const flagged = entries.filter((e) => e.flagged);

  return {
    thresholds: { minHands, minMatches, zThreshold },
    totalRows: entries.length,
    qualifiedCount: qualified.length,
    flaggedCount: flagged.length,
    verdict: flagged.length > 0 ? 'FLAGGED' : 'CLEAN',
    exit: flagged.length > 0 ? EXIT_REPORT_ACT : EXIT_CLEAN,
    flagged,
    entries,
  };
}

export function formatWatchboardText(report, { sinceMs = 0, untilMs = 0 } = {}) {
  const windowLabel =
    sinceMs > 0 && untilMs > 0
      ? `${new Date(sinceMs).toISOString()} to ${new Date(untilMs).toISOString()}`
      : 'saved-input';
  const lines = [
    `HORSE TOP-WINNER LINE ATTRIBUTION WATCHBOARD  (${windowLabel})`,
    `Thresholds: z > ${report.thresholds.zThreshold} SE above break-even | >= ${report.thresholds.minHands} hands OR >= ${report.thresholds.minMatches} HU/Spin matches`,
    `VERDICT: ${report.verdict} (${report.flaggedCount} flagged of ${report.qualifiedCount} qualified / ${report.totalRows} total player-format rows)`,
    '',
  ];
  if (report.flagged.length === 0) {
    lines.push('No players flagged above threshold.');
    return lines.join('\n');
  }
  lines.push('player_key  game_format                    hands  matches     net_bb    bb/100     SE     z  top public lines');
  for (const r of report.flagged) {
    const top = r.topLines
      .map((l) => `${l.line}:${l.netBb >= 0 ? '+' : ''}${l.netBb.toFixed(1)}bb(${l.n})`)
      .join(', ');
    lines.push(
      `${r.playerKey.padEnd(10).slice(0, 10)}  ${r.gameFormat.padEnd(28).slice(0, 28)} ${String(r.hands).padStart(7)} ${String(r.matches).padStart(8)} ${r.netBb.toFixed(1).padStart(10)} ${r.bb100.toFixed(1).padStart(9)} ${r.seBb100.toFixed(1).padStart(6)} ${r.zScore.toFixed(2).padStart(5)}  ${top}`
    );
  }
  return lines.join('\n');
}

export function queryReadOnly(
  sql,
  { cwd = REPO_ROOT, supabaseWorkdir = null, spawn = spawnSync } = {}
) {
  const safeSql = assertReadOnlySql(sql);
  const linkedWorkdir =
    supabaseWorkdir ??
    resolveLinkedSupabaseWorkdir({
      cwd,
      gitCommonDirRunner: (dir) =>
        execFileSync('git', ['rev-parse', '--git-common-dir'], {
          cwd: dir,
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'pipe'],
          timeout: 5_000,
        }),
    });
  const args = ['db', 'query', '--linked', '-o', 'json', '--agent=no'];
  if (linkedWorkdir) args.push('--workdir', linkedWorkdir);
  args.push(`${READ_ONLY_SESSION_PREFIX}${safeSql}`);
  const res = spawn('supabase', args, {
    cwd: linkedWorkdir,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: (STATEMENT_TIMEOUT_SECONDS + 30) * 1000,
    maxBuffer: 64 * 1024 * 1024,
  });
  if (res.error) throw res.error;
  if (res.status !== 0) {
    const detail = (res.stderr || res.stdout || `exit code ${String(res.status)}`).trim();
    throw new Error(`Supabase query failed: ${detail}`);
  }
  return parseSupabaseJsonOutput(res.stdout);
}

function extractRowsFromQueryResult(raw) {
  if (Array.isArray(raw) && raw.length > 0 && raw[0] && 'watchboard_rows' in raw[0]) {
    const v = raw[0].watchboard_rows;
    return typeof v === 'string' ? JSON.parse(v) : Array.isArray(v) ? v : [];
  }
  if (raw && typeof raw === 'object' && 'watchboard_rows' in raw) {
    const v = raw.watchboard_rows;
    return typeof v === 'string' ? JSON.parse(v) : Array.isArray(v) ? v : [];
  }
  if (raw && typeof raw === 'object' && Array.isArray(raw.rows)) return raw.rows;
  if (Array.isArray(raw)) return raw;
  throw new Error('unexpected query output format');
}

export function runCli(argv, deps = {}) {
  const stdout = deps.stdout ?? ((s) => process.stdout.write(`${s}\n`));
  const stderr = deps.stderr ?? ((s) => process.stderr.write(`${s}\n`));
  let o;
  try {
    o = parseArgs(argv);
  } catch (err) {
    stderr(`Error: ${err instanceof Error ? err.message : String(err)}\n\n${USAGE}`);
    return EXIT_USAGE;
  }
  if (o.help) {
    stdout(USAGE);
    return EXIT_CLEAN;
  }
  try {
    const nowMs = deps.now ? deps.now() : Date.now();
    const untilMs = o.untilMs ?? nowMs;
    const sinceMs = untilMs - o.days * DAY_MS;
    const salt = deps.salt ?? randomBytes(8).toString('hex');
    const sql = buildWatchboardSql({ sinceMs, untilMs, salt });
    if (o.sql) {
      stdout(sql);
      return EXIT_CLEAN;
    }
    const raw = o.fromJson
      ? JSON.parse(readFileSync(o.fromJson, 'utf8'))
      : (deps.query ?? queryReadOnly)(sql, { supabaseWorkdir: o.supabaseWorkdir });
    const rows = extractRowsFromQueryResult(raw);
    const report = judgeTopWinners(rows, {
      minHands: o.minHands,
      minMatches: o.minMatches,
      zThreshold: o.zThreshold,
    });
    if (o.json) {
      stdout(JSON.stringify({ sinceMs, untilMs, ...report }, null, 2));
    } else {
      stdout(formatWatchboardText(report, { sinceMs, untilMs }));
    }
    return report.exit;
  } catch (err) {
    stderr(`Failed: ${err instanceof Error ? err.message : String(err)}`);
    return EXIT_FAILED;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  process.exitCode = runCli(process.argv.slice(2));
}
