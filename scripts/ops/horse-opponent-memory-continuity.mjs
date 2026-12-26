#!/usr/bin/env node
/**
 * THE LIVE READ OF A HORSE'S OPPONENT MEMORY (read-only; PLO lead-24 worker membug25, 2026-12-22).
 *
 * A Horse decides on the hands of each opponent its own observer view holds, and the decision record stores that
 * count per opponent seat (`or`) and which view the decision read (`om`: view serial, disposition, dealt count, own
 * history window). Dec 20-22 the stored count fell inside one engine boot on 45% of decisions and nothing read it: a
 * view keyed by the exact dealt count starts again whenever a seat sits out, and the second look stored the
 * worker's process mind (up to 231,000 hands of a Horse) in place of the Horse's view
 * (docs/horse-root-causes.d/a-horses-opponent-count-falls-inside-a-boot.md). This script is the read. Since one boot:
 *   C1 IMPLAUSIBLE  a stored count above what the Horse's seating explains: the own history window (64 hands) plus
 *                   the hands the Horse and that opponent were both dealt, same game, format and dealt count, since
 *                   the boot, plus 2. One such read means a decision record carried a memory that is not the
 *                   Horse's own view (a shared or process store). Any -> ACT.
 *                   A decision that read the one memory (`om.d` = one, option horseHoldsOneMemoryOfAnOpponent) holds
 *                   every hand of 24 h and more, so its bound is ONE_MEMORY_MAX_PLAUSIBLE_HANDS.
 *   C2 FALL IN VIEW the count of one opponent fell between two decisions that read the SAME view (same worker and
 *                   view serial). A view only learns; an emptied view gets a new serial. ZERO TOLERANCE (owner
 *                   order 2026-12-22): any -> ACT. A fall between two hands that overlap in time (a
 *                   Lightning pool: the order of the two reads is not known) is counted apart: IN_FLIGHT below.
 *   C3 ONE VIEW     a Horse's decisions inside one hand read more than one view. ZERO TOLERANCE: any -> ACT.
 *   C4 EMPTY VIEWS  the share of decisions that ran on an empty view because a completion was learned after their
 *                   snapshot (`cu`), the hand or context was unknown (`uh`, `uc`) or the view was emptied over
 *                   capacity (`cr`). Over 2% -> WATCH.
 *   C5 FELL         a count below the same Horse's previous read of the same opponent in the same game, whatever the
 *                   view (the owner's rule: a Horse never decides on less than it held). Until the one-memory fix is
 *                   live this is the measured defect (11.7% of reads Dec 20-22) and reads WATCH; pass --zero-falls
 *                   once horseHoldsOneMemoryOfAnOpponent is on: ANY fall on one worker is ACT, and so is one of
 *                   more than CROSS_WORKER_LAG_HANDS between two workers (a hand that ended a moment ago may still
 *                   be on its way to the other worker).
 * A build without `om` (before this script's release) can be judged on C1 only: C2 to C4 say NOT READ (exit 12).
 *
 * Usage: node scripts/ops/horse-opponent-memory-continuity.mjs --since <boot ISO> [--until ISO] [--min 2000] [--json]
 *          [--sql] [--from-json file] [--supabase-workdir dir] [--zero-falls]
 *   --since: the engine's boot instant (views die with the process: a read across a boot proves nothing). The read
 *   covers at most 6 hours from it.
 * Exit (scripts/ops/ops-report-exit-codes.mjs): 0 PASS; 10 WATCH; 11 ACT; 12 `om` not stored yet (C1 judged alone
 * and clean); 14 fewer than --min reads since the boot; 64 bad arguments; 70 a failed read.
 * Security: one bounded read-only SELECT (the exploit report's read-only session: read-only transaction, statement
 * timeout); it returns counts only, never a record, a hand id or a player.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  EXIT_FAILED,
  EXIT_REPORT_ACT,
  EXIT_REPORT_FLAGS,
  EXIT_REPORT_INCOMPLETE,
  EXIT_REPORT_TOO_FEW,
  EXIT_CLEAN,
  EXIT_USAGE,
} from './ops-report-exit-codes.mjs';

const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/;
export const MAX_HOURS = 6;
/** The own public history window, hands (server/src/engine/horseDecision/ownPublicHistory.ts MAX_HANDS). */
export const OWN_HISTORY_WINDOW_HANDS = 64;
export const IMPLAUSIBLE_SLACK_HANDS = 2;
export const EMPTY_VIEW_WATCH_RATE = 0.02;
/** More hands with one opponent than a Horse can have been dealt in the store's window: not a one-memory count. */
export const ONE_MEMORY_MAX_PLAUSIBLE_HANDS = 5000;
/** Hands a mirrored completion may still be missing on another worker. */
export const CROSS_WORKER_LAG_HANDS = 3;

/**
 * TWO HANDS THAT OVERLAP IN TIME (2026-12-23, PLO lead-25 worker memory27). In a Lightning pool a player who folds is
 * dealt into his next hand while the hand he left is still being played, so two hands of one Horse and one opponent
 * overlap. The record stores no instant per decision: this read orders decisions by their hand's end, so between two
 * overlapping hands it cannot know which read came first, and a view learns a hand only when it completes while the
 * stored count includes the hand in progress once that opponent has acted in it. Dec 23, PLO4 cash, 4:00-5:00 PM
 * Central: 90 falls inside one view of 14,934 same-view reads, all 90 between two hands of one pool that overlapped in
 * time (87 by 1 to 3 hands and back at the next read; 3 larger, where the hand read "second" had started first and its
 * decision ran before the view's history window had loaded); Hold'em tournaments (one table per player) 0 of 6,787.
 * No memory was lost, and C2 read ACT on every cash boot
 * (docs/horse-root-causes.d/the-memory-read-called-two-overlapping-hands-a-lost-memory.md). A fall is IN FLIGHT when
 * the previous read's hand is another hand that had not ended when this read's hand started. It is counted apart and
 * reported with its largest size; every other fall inside one view stays ACT. The worker's own counter
 * (observer_memory_fell_in_view, opponentMemoryContinuity.ts) sees the real order of decisions and stays the check
 * for overlapping hands.
 */
const IN_FLIGHT = `(ph IS DISTINCT FROM hand_id AND pe IS NOT NULL AND started_at IS NOT NULL AND started_at < pe)`;

export function buildSql(sinceMs, untilMs) {
  const s = new Date(sinceMs).toISOString();
  const u = new Date(untilMs).toISOString();
  const bound = OWN_HISTORY_WINDOW_HANDS + IMPLAUSIBLE_SLACK_HANDS;
  const over = `(CASE WHEN rd.om->>'d' = 'one' THEN rd.n > ${ONE_MEMORY_MAX_PLAUSIBLE_HANDS} ELSE rd.n > ${bound} + coalesce(co.c, 0) END)`;
  // The hands are named by key: the read-only session turns nested loops off, and a plain join then walked the whole
  // hand_history primary key and timed out on any window (2026-12-23; twelve minutes now read in under a second).
  // The counts are unpacked in their own step (eo) BEFORE they are joined to the seats (2026-12-25, memfix34). The
  // planner cannot see how many hands the key list names (it assumes 10), so every step after it is planned for one
  // row; with the unpacking inside the join it rebuilt the hash of every seat of the boot once per decision (99,757
  // seats x 142,658 decisions on the boot of Dec 24 10 PM: over 100 s, exit 70 twice). Two plain joins on (hand, seat)
  // build each hash once: the same boot reads in 10 s.
  return `WITH r AS MATERIALIZED (SELECT d.hand_id, d.played_at, d.game_variant gv, d.tournament trn, d.decisions, h.players, h.started_at, h.ended_at FROM public.ca_horse_decision_records d JOIN (SELECT id, players, started_at, ended_at FROM public.hand_history WHERE id = ANY (ARRAY(SELECT d.hand_id FROM public.ca_horse_decision_records d WHERE d.played_at >= '${s}'::timestamptz AND d.played_at < '${u}'::timestamptz))) h ON h.id = d.hand_id WHERE d.played_at >= '${s}'::timestamptz AND d.played_at < '${u}'::timestamptz),
pl AS MATERIALIZED (SELECT r.hand_id, (p->>'seat')::int seat, p->>'userId' uid FROM r, jsonb_array_elements(r.players) p WHERE p->>'seat' ~ '^[0-9]+$'),
hd AS MATERIALIZED (SELECT hand_id, count(*)::int dealt FROM pl GROUP BY 1),
e AS MATERIALIZED (SELECT r.hand_id, r.played_at, r.started_at, r.ended_at, r.gv, r.trn, hd.dealt, (x->>'o')::int o, (x->>'s')::int s, coalesce((x->>'w')::int, -1) w, x->'om' om, x->'or' orr FROM r JOIN hd USING (hand_id), jsonb_array_elements(r.decisions) x WHERE x ? 'o' AND x ? 's' AND jsonb_typeof(x->'or') = 'array'),
eo AS MATERIALIZED (SELECT e.hand_id, e.played_at, e.started_at, e.ended_at, e.gv, e.trn, e.dealt, e.o, e.s, e.w, e.om, (q->>0)::int os, (q->>1)::bigint n FROM e, jsonb_array_elements(e.orr) q),
rd AS MATERIALIZED (SELECT eo.hand_id, eo.played_at, eo.started_at, eo.ended_at, eo.gv, eo.trn, eo.dealt, eo.o, eo.s, eo.w, eo.om, a.uid hid, b.uid oid, eo.n FROM eo JOIN pl a ON a.hand_id = eo.hand_id AND a.seat = eo.s JOIN pl b ON b.hand_id = eo.hand_id AND b.seat = eo.os),
pairs AS (SELECT DISTINCT hid, oid FROM rd),
co AS MATERIALIZED (SELECT a.uid hid, b.uid oid, r.gv, r.trn, hd.dealt, count(*)::int c FROM r JOIN hd USING (hand_id) JOIN pl a USING (hand_id) JOIN pl b ON b.hand_id = a.hand_id AND b.uid <> a.uid JOIN pairs k ON k.hid = a.uid AND k.oid = b.uid GROUP BY 1, 2, 3, 4, 5),
c1 AS (SELECT count(*) reads, count(*) FILTER (WHERE ${over}) implausible, count(DISTINCT (rd.hand_id, rd.o)) FILTER (WHERE ${over}) implausible_decisions, coalesce(max(rd.n), 0) max_count FROM rd LEFT JOIN co ON co.hid = rd.hid AND co.oid = rd.oid AND co.gv = rd.gv AND co.trn = rd.trn AND co.dealt = rd.dealt),
v AS (SELECT rd.*, (om->>'v')::bigint vs, lag(n) OVER wv pn, lag(ended_at) OVER wv pe, lag(hand_id) OVER wv ph FROM rd WHERE om ? 'v' AND (om->>'v')::bigint > 0 WINDOW wv AS (PARTITION BY w, (om->>'v'), hid, oid ORDER BY played_at, o)),
c2 AS (SELECT count(*) FILTER (WHERE pn IS NOT NULL) same_view_reads, count(*) FILTER (WHERE pn IS NOT NULL AND n < pn AND NOT ${IN_FLIGHT}) falls, count(*) FILTER (WHERE pn IS NOT NULL AND n * 2 < pn AND NOT ${IN_FLIGHT}) falls_under_half, count(*) FILTER (WHERE pn IS NOT NULL AND n < pn AND ${IN_FLIGHT}) falls_in_flight, coalesce(max(pn - n) FILTER (WHERE pn IS NOT NULL AND n < pn AND ${IN_FLIGHT}), 0) max_fall_in_flight FROM v),
hv AS (SELECT hand_id, s, count(DISTINCT om->>'v') nv FROM e WHERE om ? 'v' GROUP BY 1, 2),
c3 AS (SELECT count(*) horse_hands, count(*) FILTER (WHERE nv > 1) many_views FROM hv),
nx AS (SELECT rd.n, rd.dealt, rd.om, lag(n) OVER w1 pn, lag(dealt) OVER w1 pd, rd.w, lag(rd.w) OVER w1 pw, lag(om->>'v') OVER w1 pv FROM rd WINDOW w1 AS (PARTITION BY hid, oid, gv, trn ORDER BY played_at, o)),
c4 AS (SELECT count(*) FILTER (WHERE pn IS NOT NULL AND n < pn) falls_all, count(*) FILTER (WHERE pn IS NOT NULL AND n < pn AND (w = pw OR pn - n > ${CROSS_WORKER_LAG_HANDS})) falls_beyond_lag, count(*) FILTER (WHERE pn IS NOT NULL AND n < pn AND dealt <> pd) falls_at_dealt_change, count(*) FILTER (WHERE pn IS NOT NULL AND n < pn AND dealt <> pd AND (CASE WHEN dealt <= 2 THEN 0 WHEN dealt <= 5 THEN 1 ELSE 2 END) = (CASE WHEN pd <= 2 THEN 0 WHEN pd <= 5 THEN 1 ELSE 2 END)) falls_same_class, count(*) FILTER (WHERE pn IS NOT NULL AND n < pn AND om ? 'v' AND (om->>'v') IS DISTINCT FROM pv) falls_at_new_view FROM nx),
ds AS (SELECT coalesce(jsonb_object_agg(d, c), '{}'::jsonb) by_disposition FROM (SELECT coalesce(om->>'d', 'none') d, count(*) c FROM e GROUP BY 1) t)
SELECT jsonb_build_object('hands', (SELECT count(*) FROM r), 'decisions', (SELECT count(*) FROM e), 'with_om', (SELECT count(*) FROM e WHERE om ? 'v'), 'reads', c1.reads, 'implausible', c1.implausible, 'implausible_decisions', c1.implausible_decisions, 'max_count', c1.max_count, 'same_view_reads', c2.same_view_reads, 'falls_in_view', c2.falls, 'falls_in_view_under_half', c2.falls_under_half, 'falls_in_view_in_flight', c2.falls_in_flight, 'max_fall_in_flight', c2.max_fall_in_flight, 'horse_hands', c3.horse_hands, 'many_views', c3.many_views, 'falls_all', c4.falls_all, 'falls_beyond_lag', c4.falls_beyond_lag, 'falls_at_dealt_change', c4.falls_at_dealt_change, 'falls_same_class', c4.falls_same_class, 'falls_at_new_view', c4.falls_at_new_view, 'by_disposition', ds.by_disposition) AS continuity FROM c1, c2, c3, c4, ds`;
}

const num = (x) => (Number.isFinite(Number(x)) ? Number(x) : 0);

/** The verdict from the counts. */
export function judge(counts, { min = 2000, zeroFalls = false } = {}) {
  const c = {
    hands: num(counts?.hands),
    decisions: num(counts?.decisions),
    withOm: num(counts?.with_om),
    reads: num(counts?.reads),
    implausible: num(counts?.implausible),
    implausibleDecisions: num(counts?.implausible_decisions),
    maxCount: num(counts?.max_count),
    sameViewReads: num(counts?.same_view_reads),
    fallsInView: num(counts?.falls_in_view),
    fallsInViewUnderHalf: num(counts?.falls_in_view_under_half),
    fallsInViewInFlight: num(counts?.falls_in_view_in_flight),
    maxFallInFlight: num(counts?.max_fall_in_flight),
    horseHands: num(counts?.horse_hands),
    manyViews: num(counts?.many_views),
    fallsAll: num(counts?.falls_all),
    fallsBeyondLag: num(counts?.falls_beyond_lag ?? counts?.falls_all),
    fallsAtDealtChange: num(counts?.falls_at_dealt_change),
    fallsSameClass: num(counts?.falls_same_class),
    fallsAtNewView: num(counts?.falls_at_new_view),
    byDisposition:
      counts?.by_disposition && typeof counts.by_disposition === 'object'
        ? counts.by_disposition
        : {},
  };
  const empty = ['cu', 'uh', 'uc', 'cr'].reduce((n, k) => n + num(c.byDisposition[k]), 0);
  const emptyRate = c.withOm ? empty / c.withOm : 0;
  const omRead = c.decisions > 0 && c.withOm >= 0.5 * c.decisions;
  const checks = [
    {
      id: 'C1',
      name: 'a count above what the seating explains',
      n: c.implausible,
      of: c.reads,
      state: c.implausible > 0 ? 'ACT' : 'PASS',
    },
    {
      id: 'C2',
      name: 'a count that fell inside one view',
      n: c.fallsInView,
      of: c.sameViewReads,
      state: !omRead ? 'NOT READ' : c.fallsInView > 0 ? 'ACT' : 'PASS',
    },
    {
      id: 'C3',
      name: 'a Horse that read more than one view in one hand',
      n: c.manyViews,
      of: c.horseHands,
      state: !omRead ? 'NOT READ' : c.manyViews > 0 ? 'ACT' : 'PASS',
    },
    {
      id: 'C4',
      name: 'decisions on an empty view (cutoff, unknown hand or context, capacity)',
      n: empty,
      of: c.withOm,
      state: !omRead ? 'NOT READ' : emptyRate > EMPTY_VIEW_WATCH_RATE ? 'WATCH' : 'PASS',
    },
    {
      id: 'C5',
      name: 'a count that fell below the same Horse`s previous read of that opponent (any view)',
      n: zeroFalls ? c.fallsBeyondLag : c.fallsAll,
      of: c.reads,
      state: zeroFalls
        ? c.fallsBeyondLag > 0
          ? 'ACT'
          : 'PASS'
        : c.fallsAll > 0
          ? 'WATCH'
          : 'PASS',
    },
  ];
  let verdict = 'PASS';
  let exit = EXIT_CLEAN;
  if (c.reads < min) [verdict, exit] = ['TOO FEW', EXIT_REPORT_TOO_FEW];
  else if (checks.some((k) => k.state === 'ACT')) [verdict, exit] = ['ACT', EXIT_REPORT_ACT];
  else if (checks.some((k) => k.state === 'WATCH')) [verdict, exit] = ['WATCH', EXIT_REPORT_FLAGS];
  else if (!omRead) [verdict, exit] = ['VIEW NOT STORED', EXIT_REPORT_INCOMPLETE];
  return { verdict, exit, checks, ...c, emptyRate };
}

export function formatText(j, { sinceMs, untilMs }) {
  const chi = (t) => new Date(t).toLocaleString('en-US', { timeZone: 'America/Chicago' });
  const pct = (n, of) => (of ? `${((100 * n) / of).toFixed(2)}%` : 'n/a');
  return [
    `# Horse opponent memory, continuity since the boot: ${chi(sinceMs)} to ${chi(untilMs)} Chicago`,
    '',
    `${j.hands} hands, ${j.decisions} decisions, ${j.reads} opponent counts read; the view is stored on ${j.withOm} decisions. Largest stored count: ${j.maxCount}.`,
    '',
    '| Check | What | Count | Of | Share | State |',
    '|---|---|---|---|---|---|',
    ...j.checks.map(
      (k) => `| ${k.id} | ${k.name} | ${k.n} | ${k.of} | ${pct(k.n, k.of)} | ${k.state} |`
    ),
    '',
    `Counts that fell between two reads of one opponent by one Horse in one game: ${j.fallsAll} (${pct(j.fallsAll, j.reads)} of reads); at a change of dealt count ${j.fallsAtDealtChange} (inside one table-size class ${j.fallsSameClass}); with a new view ${j.fallsAtNewView}.`,
    `Falls inside one view between two hands that overlapped in time (a Lightning pool: the order of the two reads is not known; counted apart from C2): ${j.fallsInViewInFlight}, the largest by ${j.maxFallInFlight} hands.`,
    `Decisions by view disposition: ${
      Object.entries(j.byDisposition)
        .sort((a, b) => num(b[1]) - num(a[1]))
        .map(([k, n]) => `${k} ${n}`)
        .join(', ') || 'none'
    }.`,
    j.implausible > 0
      ? `C1: ${j.implausible} counts on ${j.implausibleDecisions} decisions are above the Horse's own window plus its hands with that opponent since the boot: those records did not carry the Horse's own view.`
      : '',
    '',
    `VERDICT=${j.verdict}`,
  ]
    .filter((l) => l !== '')
    .join('\n');
}

export function parseArgs(argv) {
  const o = {
    since: null,
    until: null,
    min: 2000,
    json: false,
    sql: false,
    fromJson: null,
    supabaseWorkdir: null,
    zeroFalls: false,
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
    } else if (a === '--min') {
      const t = v();
      if (!/^\d+$/.test(t)) throw new Error('--min takes a whole number');
      o.min = Number(t);
    } else if (a === '--json') o.json = true;
    else if (a === '--zero-falls') o.zeroFalls = true;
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
    let counts;
    if (o.fromJson) counts = JSON.parse(readFileSync(o.fromJson, 'utf8'));
    else {
      const query = deps.query ?? (await import('./horse-exploit-report.mjs')).queryReadOnly;
      const raw = query(sql, { supabaseWorkdir: o.supabaseWorkdir });
      const row = Array.isArray(raw) ? raw[0] : raw;
      counts = typeof row?.continuity === 'string' ? JSON.parse(row.continuity) : row?.continuity;
      if (!counts) throw new Error('unexpected query output');
    }
    const j = judge(counts, { min: o.min, zeroFalls: o.zeroFalls });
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
