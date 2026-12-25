#!/usr/bin/env node
/**
 * A HORSE'S OPPONENT MEMORY, GAME BY GAME (read-only; PLO lead-25 worker memory27, 2026-12-23).
 *
 * Owner order, Dec 23 2026: "insure that the horses memory is working" in No Limit Hold'em cash, tournaments, PLO4,
 * PLO5 and PLO6. The continuity read (scripts/ops/horse-opponent-memory-continuity.mjs) judges the whole floor in one
 * figure: a game with a few hundred decisions an hour (PLO5, PLO6) can lose its memory entirely and move that figure
 * by a fraction of a point (docs/horse-root-causes.d/the-memory-read-called-two-overlapping-hands-a-lost-memory.md).
 * This is the same stored record (`or`, `om`, `kh` of ca_horse_decision_records.decisions) read per game and format,
 * since one boot:
 *   G1 EMPTY READ    decisions with a live opponent on which the Horse's own view held 0 hands of EVERY live
 *                    opponent. Measured Dec 23 over three boots (589,000 decisions): cash games 0.4% to 2.1%,
 *                    tournaments 1.4% to 5.8% (a tournament table changes its dealt count as players bust, and every
 *                    dealt count is another view). Cash over 2% -> WATCH, over 5% -> ACT; tournament over 8% ->
 *                    WATCH, over 15% -> ACT.
 *   G2 NO VIEW       decisions that ran with no resident view (`om.d` cu, uh, uc, cr: a completion learned after
 *                    the snapshot, an unknown hand or context, a view emptied over capacity). Measured: at most 2.5%
 *                    (PLO6 tournaments, 8 of 322), elsewhere under 1%. Over 2% -> WATCH, over 10% -> ACT.
 *   G3 NO COUNT      decisions that store no `or` at all. A Horse that decides always has an opponent who holds
 *                    cards, so ANY such decision -> ACT, in every game, a TOO FEW game included (zero tolerance
 *                    since 2026-12-25; it was "over 1%" before, which let 18 a boot through for five days and
 *                    caught PLO5 cash only when one heads-up table made 14 of 885:
 *                    docs/horse-root-causes.d/a-dealt-opponent-who-sat-out-was-left-out-of-the-count.md).
 *   G7 SEAT GAP      decisions whose platform record (`kh`) names a live seat that `or` does not: an opponent in
 *                    the hand was left out of the count. ANY -> ACT, a TOO FEW game included. Measured on the
 *                    boot of Dec 24 10 PM (before the fix): 736 of 137,081 (Hold'em tournaments 710, Hold'em cash
 *                    11, PLO5 cash 14, PLO4 tournaments 1); 0 expected from the release that carries the fix. A
 *                    family that is a KNOWN GAP under G5 and stores no `kh` reads KNOWN GAP (G3 still judges it).
 *   G4 NOTHING HELD  the median hands held over every opponent read is 0: the game has no memory. -> ACT. Measured
 *                    medians: 4 to 32.
 *   G5 NO PLATFORM   decisions with a live opponent and no `kh` (what the platform's lifetime profile held). Over 5%
 *                    -> WATCH, over 50% -> ACT. Measured since the release that stores `kh`: 0% in Hold'em, PLO4
 *                    and PLO5; 100% in PLO6, which had no lifetime family until 2026-12-25 (plo6mem31). A family
 *                    of LIFETIME_PROFILE_ONCE_STORED (plo6) reads KNOWN GAP only while the database holds NO
 *                    profile row of it (the engine that keeps the family has not run, or its migration is not
 *                    installed); from its first stored row it is judged like every other game, so PLO6 decisions
 *                    with no `kh` after that are a defect, never a known gap.
 *   G6 THIN          opponent reads where the view held under 10 hands while the platform held 100 or more.
 *                    Measured: Hold'em cash 38% to 43%, Hold'em tournaments 60% to 76%, PLO4 cash 39% to 41%. It is
 *                    the measured gap that horseHoldsOneMemoryOfAnOpponent and the shared-read consumers close:
 *                    REPORTED, and judged only with --max-thin <share> (over it -> ACT; proposed 0.10 once the
 *                    one-memory option is on). A game family with no lifetime profile stores no platform count:
 *                    it reads "not measurable KNOWN GAP" and never changes the verdict (it printed 0.00% before
 *                    2026-12-24, which read as "nothing thin").
 *   The pending share (`om.h` = -2: the decision ran before the view's own history window had loaded) is printed
 *   for each game and not judged: an empty read is what it costs, and G1 judges that.
 * A game with fewer than --min decisions since the boot reads TOO FEW and does not change the verdict.
 *
 * Usage: node scripts/ops/horse-opponent-memory-by-game.mjs --since <boot ISO> [--until ISO] [--min 500]
 *          [--max-thin share] [--json] [--sql] [--from-json file] [--supabase-workdir dir]
 *   --since: the engine's boot instant (engine_lifecycle_logs event 'boot'). At most 6 hours from it are read.
 * Exit (scripts/ops/ops-report-exit-codes.mjs): 0 PASS; 10 WATCH; 11 ACT; 14 no game has --min decisions yet;
 * 64 bad arguments; 70 a failed read.
 * Security: one bounded read-only SELECT (the exploit report's read-only session: read-only transaction, statement
 * timeout) of ca_horse_decision_records alone; it returns counts per game, never a record, a hand id, a seat or a
 * player, and it reads no card.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  EXIT_FAILED,
  EXIT_REPORT_ACT,
  EXIT_REPORT_FLAGS,
  EXIT_REPORT_TOO_FEW,
  EXIT_CLEAN,
  EXIT_USAGE,
} from './ops-report-exit-codes.mjs';

const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/;
export const MAX_HOURS = 6;
/** The games the owner named. Another variant with decisions is read and judged the same way. */
export const NAMED_GAMES = ['nlh', 'plo4', 'plo5', 'plo6'];
/**
 * Game families whose lifetime profile exists only once the store has written a row of them (server/src/engine/
 * opponentHud/OpponentHudProfile.ts HUD_STORE_ONLY_FAMILIES): a known gap while opponent_hud_profiles holds none,
 * judged from the first row on (the row count is read with the decisions: `platform_profiles`).
 */
export const LIFETIME_PROFILE_ONCE_STORED = ['plo6'];
export const EMPTY_READ_LIMITS = {
  cash: { watch: 0.02, act: 0.05 },
  tournament: { watch: 0.08, act: 0.15 },
};
export const NO_VIEW_LIMITS = { watch: 0.02, act: 0.1 };
/** G3 and G7 are zero tolerance: one decision is a defect (2026-12-25). */
export const NO_COUNT_ACT = 0;
export const SEAT_GAP_ACT = 0;
export const NO_PLATFORM_LIMITS = { watch: 0.05, act: 0.5 };
/** A view is thin against the platform under this many hands held while the platform holds PLATFORM_KNOWN_HANDS. */
export const THIN_HELD_HANDS = 10;
export const PLATFORM_KNOWN_HANDS = 100;

export function buildSql(sinceMs, untilMs) {
  const s = new Date(sinceMs).toISOString();
  const u = new Date(untilMs).toISOString();
  return `WITH e AS MATERIALIZED (SELECT d.game_variant gv, d.tournament trn, x->'om' om, (x ? 'or') has_or, CASE WHEN jsonb_typeof(x->'or') = 'array' THEN x->'or' ELSE '[]'::jsonb END orr, CASE WHEN jsonb_typeof(x->'kh') = 'array' THEN x->'kh' ELSE '[]'::jsonb END kh FROM public.ca_horse_decision_records d, jsonb_array_elements(d.decisions) x WHERE d.played_at >= '${s}'::timestamptz AND d.played_at < '${u}'::timestamptz AND x ? 'o' AND x ? 's'),
t AS MATERIALIZED (SELECT e.gv, e.trn, e.has_or, e.om->>'d' disp, e.om->>'h' h, jsonb_array_length(e.orr) live, jsonb_array_length(e.kh) nkh, a.mx, a.thin, (SELECT count(*) FROM jsonb_array_elements(e.kh) k WHERE NOT EXISTS (SELECT 1 FROM jsonb_array_elements(e.orr) q WHERE q->>0 = k->>0)) gap FROM e CROSS JOIN LATERAL (SELECT coalesce(max((q->>1)::bigint), 0) mx, count(*) FILTER (WHERE (q->>1)::bigint < ${THIN_HELD_HANDS} AND EXISTS (SELECT 1 FROM jsonb_array_elements(e.kh) k WHERE k->>0 = q->>0 AND (k->>1)::bigint >= ${PLATFORM_KNOWN_HANDS})) thin FROM jsonb_array_elements(e.orr) q) a),
m AS (SELECT e.gv, e.trn, percentile_disc(0.25) WITHIN GROUP (ORDER BY (q->>1)::bigint) p25, percentile_disc(0.5) WITHIN GROUP (ORDER BY (q->>1)::bigint) p50, percentile_disc(0.75) WITHIN GROUP (ORDER BY (q->>1)::bigint) p75 FROM e, jsonb_array_elements(e.orr) q GROUP BY 1, 2),
g AS (SELECT t.gv, t.trn, count(*) decisions, count(*) FILTER (WHERE live > 0) with_opponent, count(*) FILTER (WHERE live > 0 AND mx = 0) empty_read, count(*) FILTER (WHERE disp IN ('cu', 'uh', 'uc', 'cr')) no_view, count(*) FILTER (WHERE h = '-2') pending, count(*) FILTER (WHERE NOT has_or) no_count, count(*) FILTER (WHERE live > 0 AND nkh = 0) no_platform, count(*) FILTER (WHERE gap > 0) seat_gap, count(*) FILTER (WHERE nkh > 0) with_platform, coalesce(sum(live), 0) reads, coalesce(sum(thin), 0) thin_reads FROM t GROUP BY 1, 2)
SELECT coalesce(jsonb_agg(jsonb_build_object('game', g.gv, 'tournament', g.trn, 'decisions', g.decisions, 'with_opponent', g.with_opponent, 'empty_read', g.empty_read, 'no_view', g.no_view, 'pending', g.pending, 'no_count', g.no_count, 'no_platform', g.no_platform, 'seat_gap', g.seat_gap, 'with_platform', g.with_platform, 'reads', g.reads, 'thin_reads', g.thin_reads, 'held_p25', m.p25, 'held_p50', m.p50, 'held_p75', m.p75, 'platform_profiles', (SELECT count(*) FROM public.opponent_hud_profiles p WHERE p.family = g.gv AND p.hands > 0)) ORDER BY g.gv, g.trn), '[]'::jsonb) AS by_game FROM g LEFT JOIN m ON m.gv = g.gv AND m.trn = g.trn`;
}

const num = (x) => (Number.isFinite(Number(x)) ? Number(x) : 0);
const share = (n, of) => (of > 0 ? n / of : 0);
const worst = (states) =>
  states.includes('ACT') ? 'ACT' : states.includes('WATCH') ? 'WATCH' : 'PASS';
const by = (limits, rate) => (rate > limits.act ? 'ACT' : rate > limits.watch ? 'WATCH' : 'PASS');

/** The verdict of one game and format from its counts. */
export function judgeGame(row, { min = 500, maxThin = null } = {}) {
  const c = {
    game: String(row?.game ?? ''),
    tournament: row?.tournament === true,
    decisions: num(row?.decisions),
    withOpponent: num(row?.with_opponent),
    emptyRead: num(row?.empty_read),
    noView: num(row?.no_view),
    pending: num(row?.pending),
    noCount: num(row?.no_count),
    noPlatform: num(row?.no_platform),
    seatGap: num(row?.seat_gap),
    withPlatform: num(row?.with_platform),
    reads: num(row?.reads),
    thinReads: num(row?.thin_reads),
    heldP25: num(row?.held_p25),
    heldP50: num(row?.held_p50),
    heldP75: num(row?.held_p75),
    platformProfiles: num(row?.platform_profiles),
  };
  const name = `${c.game} ${c.tournament ? 'tournament' : 'cash'}`;
  const knownGap = LIFETIME_PROFILE_ONCE_STORED.includes(c.game) && c.platformProfiles <= 0;
  // ZERO TOLERANCE, EVERY GAME (2026-12-25): a decision with no count, or with a live seat left out of it, is a
  // defect at any sample size. These two are judged before the --min gate, so a game with a few hundred decisions
  // (PLO5, PLO6, an Omaha tournament) cannot hide one.
  const g3 = {
    id: 'G3',
    name: 'no count stored',
    n: c.noCount,
    of: c.decisions,
    state: c.noCount > NO_COUNT_ACT ? 'ACT' : 'PASS',
  };
  const g7 = {
    id: 'G7',
    name: 'a live seat with a platform record is missing from the count',
    n: c.seatGap,
    of: c.withPlatform,
    state:
      knownGap && c.withPlatform === 0 ? 'KNOWN GAP' : c.seatGap > SEAT_GAP_ACT ? 'ACT' : 'PASS',
  };
  if (c.decisions < min) {
    const defect = g3.state === 'ACT' || g7.state === 'ACT';
    return {
      ...c,
      name,
      state: defect ? 'ACT' : 'TOO FEW',
      tooFew: true,
      checks: defect ? [g3, g7] : [],
    };
  }
  const emptyLimits = c.tournament ? EMPTY_READ_LIMITS.tournament : EMPTY_READ_LIMITS.cash;
  const thinRate = share(c.thinReads, c.reads);
  const checks = [
    {
      id: 'G1',
      name: 'every live opponent held at 0 hands',
      n: c.emptyRead,
      of: c.withOpponent,
      state: by(emptyLimits, share(c.emptyRead, c.withOpponent)),
    },
    {
      id: 'G2',
      name: 'no resident view',
      n: c.noView,
      of: c.decisions,
      state: by(NO_VIEW_LIMITS, share(c.noView, c.decisions)),
    },
    g3,
    {
      id: 'G4',
      name: 'median hands held is 0',
      n: c.heldP50,
      of: c.reads,
      state: c.reads > 0 && c.heldP50 <= 0 ? 'ACT' : 'PASS',
    },
    {
      id: 'G5',
      name: 'no platform record stored',
      n: c.noPlatform,
      of: c.withOpponent,
      state: knownGap ? 'KNOWN GAP' : by(NO_PLATFORM_LIMITS, share(c.noPlatform, c.withOpponent)),
    },
    {
      id: 'G6',
      name: `view under ${THIN_HELD_HANDS} hands, platform ${PLATFORM_KNOWN_HANDS} or more`,
      n: c.thinReads,
      of: c.reads,
      // A game with no lifetime profile stores no platform count, so "thin against the platform" cannot be
      // measured there: it reads KNOWN GAP, never 0% (memread28, 2026-12-24: PLO6 printed 0.00% REPORTED).
      state: knownGap
        ? 'KNOWN GAP'
        : maxThin === null
          ? 'REPORTED'
          : thinRate > maxThin
            ? 'ACT'
            : 'PASS',
    },
    g7,
  ];
  return { ...c, name, state: worst(checks.map((k) => k.state)), checks };
}

/** The verdict of the floor: the worst judged game; a named game with no decision at all is listed as TOO FEW. */
export function judge(rows, opts = {}) {
  const list = Array.isArray(rows) ? rows : [];
  const games = list.map((row) => judgeGame(row, opts));
  for (const game of NAMED_GAMES)
    if (!games.some((g) => g.game === game))
      games.push({ ...judgeGame({ game, tournament: false, decisions: 0 }, opts), absent: true });
  const judged = games.filter((g) => g.state !== 'TOO FEW');
  let verdict = 'PASS';
  let exit = EXIT_CLEAN;
  if (judged.length === 0) [verdict, exit] = ['TOO FEW', EXIT_REPORT_TOO_FEW];
  else {
    verdict = worst(judged.map((g) => g.state));
    exit =
      verdict === 'ACT' ? EXIT_REPORT_ACT : verdict === 'WATCH' ? EXIT_REPORT_FLAGS : EXIT_CLEAN;
  }
  return { verdict, exit, games };
}

export function formatText(j, { sinceMs, untilMs }) {
  const chi = (t) => new Date(t).toLocaleString('en-US', { timeZone: 'America/Chicago' });
  const pct = (n, of) => (of ? `${((100 * n) / of).toFixed(2)}%` : 'n/a');
  const lines = [
    `# Horse opponent memory by game since the boot: ${chi(sinceMs)} to ${chi(untilMs)} Chicago`,
    '',
    '| Game | Decisions | Hands held on an opponent (quartiles) | G1 empty read | G2 no view | G3 no count | G5 no platform record | G6 thin against the platform | G7 live seat missing from the count | Window pending | State |',
    '|---|---|---|---|---|---|---|---|---|---|---|',
  ];
  const n = (k, of) => `${k} of ${of}`;
  for (const g of j.games) {
    if (g.state === 'TOO FEW') {
      lines.push(`| ${g.name} | ${g.decisions} | | | | | | | | | TOO FEW |`);
      continue;
    }
    const st = (id) => g.checks.find((k) => k.id === id).state;
    if (g.tooFew) {
      // under --min decisions, and a zero-tolerance defect all the same: only G3 and G7 are judged
      lines.push(
        `| ${g.name} | ${g.decisions} | | | | ${n(g.noCount, g.decisions)} ${st('G3')} | | | ${n(g.seatGap, g.withPlatform)} ${st('G7')} | | ${g.state} (too few for the other checks) |`
      );
      continue;
    }
    lines.push(
      `| ${g.name} | ${g.decisions} | ${g.heldP25} / ${g.heldP50} / ${g.heldP75} | ${pct(g.emptyRead, g.withOpponent)} ${st('G1')} | ${pct(g.noView, g.decisions)} ${st('G2')} | ${n(g.noCount, g.decisions)} ${st('G3')} | ${pct(g.noPlatform, g.withOpponent)} ${st('G5')} | ${st('G6') === 'KNOWN GAP' ? 'not measurable' : pct(g.thinReads, g.reads)} ${st('G6')} | ${st('G7') === 'KNOWN GAP' ? 'not measurable' : n(g.seatGap, g.withPlatform)} ${st('G7')} | ${pct(g.pending, g.decisions)} | ${g.state}${st('G4') === 'ACT' ? ' (G4: nothing held)' : ''} |`
    );
  }
  lines.push('', `VERDICT=${j.verdict}`);
  return lines.join('\n');
}

export function parseArgs(argv) {
  const o = {
    since: null,
    until: null,
    min: 500,
    maxThin: null,
    json: false,
    sql: false,
    fromJson: null,
    supabaseWorkdir: null,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const v = () => {
      const x = argv[++i];
      if (x === undefined) throw new Error(`${a} needs a value`);
      return x;
    };
    const instant = () => {
      const x = v();
      if (!ISO.test(x) || Number.isNaN(Date.parse(x)))
        throw new Error(`${a} must be an ISO instant with a zone, e.g. 2026-12-23T22:00:30Z`);
      return Date.parse(x);
    };
    if (a === '--since') o.since = instant();
    else if (a === '--until') o.until = instant();
    else if (a === '--min') {
      o.min = Number(v());
      if (!Number.isInteger(o.min) || o.min < 1)
        throw new Error('--min must be a positive integer');
    } else if (a === '--max-thin') {
      o.maxThin = Number(v());
      if (!(o.maxThin >= 0 && o.maxThin <= 1))
        throw new Error('--max-thin must be a share, 0 to 1');
    } else if (a === '--json') o.json = true;
    else if (a === '--sql') o.sql = true;
    else if (a === '--from-json') o.fromJson = v();
    else if (a === '--supabase-workdir') o.supabaseWorkdir = v();
    else if (a === '--help' || a === '-h') o.help = true;
    else throw new Error(`unknown argument ${a}`);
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
    let rows;
    if (o.fromJson) rows = JSON.parse(readFileSync(resolve(o.fromJson), 'utf8'));
    else {
      const query = deps.query ?? (await import('./horse-exploit-report.mjs')).queryReadOnly;
      const raw = query(sql, { supabaseWorkdir: o.supabaseWorkdir });
      const row = Array.isArray(raw) ? raw[0] : raw;
      rows = typeof row?.by_game === 'string' ? JSON.parse(row.by_game) : row?.by_game;
      if (!Array.isArray(rows)) throw new Error('unexpected query output');
    }
    const j = judge(rows, { min: o.min, maxThin: o.maxThin });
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
