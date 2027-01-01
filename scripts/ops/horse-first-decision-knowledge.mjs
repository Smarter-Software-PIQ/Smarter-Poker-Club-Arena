#!/usr/bin/env node
/**
 * WHAT A HORSE KNEW AT ITS FIRST DECISION AGAINST A PLAYER (read-only; shared memory swarm, worker shm-verify,
 * 2026-12-27).
 *
 * The owner's complaint: "YOU KEEP SAYING ITS FIXED BUT IT NEVER IS". On Dec 27, 12:30 AM to 4:00 PM Central, a Horse
 * made its first decision against an opponent in a session 82,218 times; the platform held 20 or more hands of that
 * opponent at 81,819 of them; the deciding Horse held 0 hands at 55.0%, fewer than 5 at 95.9%, and the platform's
 * record never (0 of 81,819). Nothing read that number, so every memory fix was called done on its own test
 * (docs/horse-root-causes.d/nothing-measured-what-a-horse-knew-at-its-first-decision.md). This script is the read.
 *
 * Every stored decision record carries, per live opponent seat:
 *   or  the hands the deciding Horse's own view held (HorseDecisionRecord, 2026-12-18)
 *   kh  the hands the platform's lifetime public profile held, warm in the engine (2026-12-22)
 *   rk  the hands of the shared record the decision WORKER received: [seat, exact, other contexts, other games]
 *       (-1 = listed cold); absent until the shared record is carried.
 * A FIRST DECISION is the first stored decision of one Horse against one opponent in one session (one tournament, or
 * one cash table). Every opponent seat counts the same: nothing here asks who is a person. Per game and format:
 *   known     first decisions where the platform held KNOWN_HANDS (20) or more
 *   blind     of those, the held count was 0                         bar: at most BLIND_MAX_SHARE (0.5%)
 *   whole     of those, held >= 95% of the hands FILED for him (below), or within LAG_HANDS (3) of them
 *                                                                    bar: at least WHOLE_MIN_SHARE (99%)
 *   falls     a held count below the same Horse's previous read of the same opponent in the session: bar 0
 *   worst     the largest platform counts met with nothing held (counts only)
 * The held count is `rk` (exact + other contexts) where the window stores it, else `or` (said in the report).
 *   filed     kf (2026-12-28): of `kh`, the hands filed by situation when the decision was made, the most a worker can be
 *             handed. Many lifetime hands can never be filed (no recorded speed before November 2026; hands with no
 *             person are deleted after 7 days). ALWAYS printed beside "whole" as a share of his lifetime hands: "whole"
 *             does not mean everything he ever played. A row without kf is judged against `kh` and counted.
 * The same two bars are judged for every decision worker (record field w) with JUDGED_MIN known first decisions.
 * A class is judged with JUDGED_MIN (200) known first decisions; smaller ones are pooled.
 *
 * Usage: node scripts/ops/horse-first-decision-knowledge.mjs --since <ISO> --until <ISO> [--held rk|or] [--json]
 *          [--sql] [--from-json file] [--supabase-workdir dir] [--min 2000] [--settle-minutes 30]
 *   The window is read in slices of SLICE_HOURS (2) hours, at most MAX_HOURS (30). Sessions first seen in the first
 *   --settle-minutes of the window are dropped (their first decision may be before it).
 * Exit (scripts/ops/ops-report-exit-codes.mjs): 0 every bar met; 11 ACT a bar failed; 14 fewer than --min known first
 * decisions; 64 bad arguments; 70 a failed read.
 * Security: bounded read-only SELECTs (read-only transaction, statement timeout). No hand id, seat, card or player id
 * leaves the database: each row is keyed by a hash of (Horse, opponent, session) salted per run, with counts.
 */
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  EXIT_CLEAN,
  EXIT_FAILED,
  EXIT_REPORT_ACT,
  EXIT_REPORT_TOO_FEW,
  EXIT_USAGE,
} from './ops-report-exit-codes.mjs';

const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/;
export const MAX_HOURS = 30;
export const SLICE_HOURS = 2;
export const KNOWN_HANDS = 20;
export const LAG_HANDS = 3;
export const WHOLE_FRACTION = 0.95;
export const BLIND_MAX_SHARE = 0.005;
export const WHOLE_MIN_SHARE = 0.99;
export const JUDGED_MIN = 200;
export const WORST_KEPT = 10;

/** One slice: one row per (Horse, opponent, session) seen in it. Columns are positional (ROW_FIELDS). */
export const ROW_FIELDS = [
  'key', 'game', 'tournament', 'dealt', 'format', 'firstAtMs', 'worker',
  'orFirst', 'khFirst', 'rkFirst', 'reads', 'orLast', 'rkLast', 'orFalls', 'rkFalls', 'orMaxFall', 'rkMaxFall',
  'kfFirst', 'lightning',
]; // prettier-ignore
/** The columns every saved slice has (kfFirst and lightning are newer optional trailing columns). */
const ROW_FIELDS_MIN = ROW_FIELDS.length - 2;

export function buildSliceSql(sinceMs, untilMs, salt) {
  if (!/^[0-9a-f]{8,64}$/.test(String(salt))) throw new Error('salt must be hex');
  const s = new Date(sinceMs).toISOString();
  const u = new Date(untilMs).toISOString();
  const seatOf = (col) =>
    `(SELECT k FROM jsonb_array_elements(CASE WHEN jsonb_typeof(${col}) = 'array' THEN ${col} ELSE '[]'::jsonb END) k WHERE (k->>0)::int = eo.os LIMIT 1)`;
  // The hands are named by key (the continuity read's lesson of 2026-12-23: a plain join walked the whole primary key).
  // Lightning pools share one host table_id (`sess`) across concurrent virtual tables that settle out of start-time
  // order, so falls are partitioned by hand_id for Lightning while staying strict cross-hand `sess` for ring & MTT.
  return `WITH r AS MATERIALIZED (SELECT d.hand_id, d.played_at, d.game_variant gv, d.tournament trn, d.decisions, h.players, coalesce(h.tournament_id, h.table_id) sess, (NOT d.tournament AND EXISTS (SELECT 1 FROM public.lightning_hand lh WHERE lh.hand_history_id = h.id)) ltn FROM public.ca_horse_decision_records d JOIN (SELECT id, players, tournament_id, table_id FROM public.hand_history WHERE id = ANY (ARRAY(SELECT d.hand_id FROM public.ca_horse_decision_records d WHERE d.played_at >= '${s}'::timestamptz AND d.played_at < '${u}'::timestamptz))) h ON h.id = d.hand_id WHERE d.played_at >= '${s}'::timestamptz AND d.played_at < '${u}'::timestamptz),
pl AS MATERIALIZED (SELECT r.hand_id, (p->>'seat')::int seat, p->>'userId' uid FROM r, jsonb_array_elements(r.players) p WHERE p->>'seat' ~ '^[0-9]+$'),
hd AS MATERIALIZED (SELECT hand_id, count(*)::int dealt FROM pl GROUP BY 1),
e AS MATERIALIZED (SELECT r.hand_id, r.played_at, r.gv, r.trn, r.sess, r.ltn, hd.dealt, (x->>'o')::int o, (x->>'s')::int s, coalesce((x->>'w')::int, -1) w, coalesce(x->'tc'->>'f', '') fmt, x->'or' orr, x->'kh' kh, x->'kf' kf, x->'rk' rk FROM r JOIN hd USING (hand_id), jsonb_array_elements(r.decisions) x WHERE x ? 'o' AND x ? 's' AND jsonb_typeof(x->'or') = 'array'),
eo AS MATERIALIZED (SELECT e.*, (q->>0)::int os, (q->>1)::bigint n FROM e, jsonb_array_elements(e.orr) q),
rd AS MATERIALIZED (SELECT eo.hand_id, eo.played_at, eo.gv, eo.trn, eo.sess, eo.ltn, eo.dealt, eo.o, eo.w, eo.fmt, a.uid hid, b.uid oid, eo.n, (${seatOf('eo.kh')}->>1)::bigint khn, (${seatOf('eo.kf')}->>1)::bigint kfn, (SELECT greatest((k->>1)::bigint, 0) + greatest(coalesce((k->>2)::bigint, 0), 0) FROM jsonb_array_elements(CASE WHEN jsonb_typeof(eo.rk) = 'array' THEN eo.rk ELSE '[]'::jsonb END) k WHERE (k->>0)::int = eo.os LIMIT 1) rkn FROM eo JOIN pl a ON a.hand_id = eo.hand_id AND a.seat = eo.s JOIN pl b ON b.hand_id = eo.hand_id AND b.seat = eo.os),
x AS (SELECT rd.*, row_number() OVER w1 rn, lag(n) OVER w2 pn, lag(rkn) OVER w2 prk FROM rd WINDOW w1 AS (PARTITION BY hid, oid, sess, ltn ORDER BY played_at, o), w2 AS (PARTITION BY hid, oid, sess, CASE WHEN ltn THEN hand_id ELSE NULL END ORDER BY played_at, o)),
g AS (SELECT substr(md5('${salt}' || hid || '|' || oid || '|' || sess::text || CASE WHEN ltn THEN '|ltn' ELSE '' END), 1, 20) k, min(gv) gv, bool_or(trn) trn, min(dealt) FILTER (WHERE rn = 1) dealt, min(fmt) FILTER (WHERE rn = 1) fmt, (extract(epoch FROM min(played_at)) * 1000)::bigint at, min(w) FILTER (WHERE rn = 1) w, min(n) FILTER (WHERE rn = 1) n1, min(khn) FILTER (WHERE rn = 1) kh1, min(kfn) FILTER (WHERE rn = 1) kf1, min(rkn) FILTER (WHERE rn = 1) rk1, count(*) reads, (array_agg(n ORDER BY rn DESC))[1] nl, (array_agg(rkn ORDER BY rn DESC))[1] rkl, count(*) FILTER (WHERE n < pn) nf, count(*) FILTER (WHERE rkn < prk) rkf, coalesce(max(pn - n) FILTER (WHERE n < pn), 0) nmf, coalesce(max(prk - rkn) FILTER (WHERE rkn < prk), 0) rkmf, ltn FROM x GROUP BY hid, oid, sess, ltn)
SELECT coalesce(jsonb_agg(jsonb_build_array(k, gv, trn, dealt, fmt, at, w, n1, kh1, rk1, reads, nl, rkl, nf, rkf, nmf, rkmf, kf1, ltn)), '[]'::jsonb) AS first_decisions FROM g`;
}

const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
const orNull = (v) =>
  v === null || v === undefined || !Number.isFinite(Number(v)) ? null : Number(v);

/** Rows of several slices (time order) merged to one row per key: the first sight is the earliest. */
export function mergeSlices(slices) {
  const by = new Map();
  for (const rows of slices) {
    for (const raw of Array.isArray(rows) ? rows : []) {
      if (!Array.isArray(raw) || raw.length < ROW_FIELDS_MIN) continue;
      const r = {
        key: String(raw[0]),
        game: String(raw[1] ?? ''),
        tournament: raw[2] === true,
        dealt: num(raw[3]),
        format: String(raw[4] ?? ''),
        firstAtMs: num(raw[5]),
        worker: num(raw[6]),
        orFirst: num(raw[7]),
        khFirst: orNull(raw[8]),
        rkFirst: orNull(raw[9]),
        reads: num(raw[10]),
        orLast: num(raw[11]),
        rkLast: orNull(raw[12]),
        orFalls: num(raw[13]),
        rkFalls: num(raw[14]),
        orMaxFall: num(raw[15]),
        rkMaxFall: num(raw[16]),
        kfFirst: orNull(raw[17]),
        lightning: raw[18] === true,
      };
      const o = by.get(r.key);
      if (!o) {
        by.set(r.key, r);
        continue;
      }
      const [a, b] = o.firstAtMs <= r.firstAtMs ? [o, r] : [r, o];
      const isLightning = a.lightning || b.lightning;
      a.lightning = isLightning;
      // the read that opens the later slice against the read that closed the earlier one (strict for ring & MTT;
      // Lightning pools settle concurrent virtual tables out of start-time order so cross-slice deltas are not falls)
      if (!isLightning) {
        if (b.orFirst < a.orLast) {
          a.orFalls += 1;
          a.orMaxFall = Math.max(a.orMaxFall, a.orLast - b.orFirst);
        }
        if (a.rkLast !== null && b.rkFirst !== null && b.rkFirst < a.rkLast) {
          a.rkFalls += 1;
          a.rkMaxFall = Math.max(a.rkMaxFall, a.rkLast - b.rkFirst);
        }
      }
      a.reads += b.reads;
      a.orLast = b.orLast;
      a.rkLast = b.rkLast;
      a.orFalls += b.orFalls;
      a.rkFalls += b.rkFalls;
      a.orMaxFall = Math.max(a.orMaxFall, b.orMaxFall);
      a.rkMaxFall = Math.max(a.rkMaxFall, b.rkMaxFall);
      by.set(a.key, a);
    }
  }
  return [...by.values()];
}

export function classOf(r) {
  if (r.tournament) return `${r.game} tournament ${r.format || 'unnamed'}`;
  if (r.lightning) return `lightning-${r.game} cash`;
  return `${r.game} cash ${r.dealt === 2 ? 'heads-up' : 'ring'}`;
}

const WORKER_PREFIX = 'decision worker ';
const isWhole = (held, filed) => held >= WHOLE_FRACTION * filed || held >= filed - LAG_HANDS;

/** The table and the verdict. `held`: 'rk', 'or' or 'auto' (rk where any row stores it). */
export function judge(rows, { held = 'auto', min = 2000, dropBeforeMs = 0 } = {}) {
  const kept = rows.filter((r) => r.firstAtMs >= dropBeforeMs);
  const rkStored = kept.some((r) => r.rkFirst !== null);
  // a window that stores kf at all: a known player without one has nothing filed (0), never "not recorded"
  const kfStored = kept.some((r) => r.kfFirst !== null);
  const filedOf = (r) => r.kfFirst ?? (kfStored ? 0 : null);
  const field = held === 'auto' ? (rkStored ? 'rk' : 'or') : held;
  const heldOf = (r) => (field === 'rk' ? (r.rkFirst ?? 0) : r.orFirst);
  const cells = new Map();
  const cell = (name) => {
    if (!cells.has(name))
      cells.set(name, { name, first: 0, platformRecorded: 0, known: 0, blind: 0, under5: 0, whole: 0, newPlayers: 0, newWhole: 0, sessionsWithFall: 0, falls: 0, maxFall: 0, noFiled: 0, filedHands: 0, lifetimeHands: 0 }); // prettier-ignore
    return cells.get(name);
  };
  const worst = [];
  for (const r of kept) {
    const h = heldOf(r);
    const falls = field === 'rk' ? r.rkFalls : r.orFalls;
    const maxFall = field === 'rk' ? r.rkMaxFall : r.orMaxFall;
    const worker = `${WORKER_PREFIX}${r.worker < 0 ? 'not recorded' : r.worker}`;
    for (const c of [cell('ALL'), cell(classOf(r)), cell(worker)]) {
      c.first += 1;
      if (r.khFirst !== null) c.platformRecorded += 1;
      if (r.khFirst !== null && r.khFirst >= KNOWN_HANDS) {
        c.known += 1;
        if (h === 0) c.blind += 1;
        if (h < 5) c.under5 += 1;
        if (h > 0 && isWhole(h, filedOf(r) ?? r.khFirst)) c.whole += 1;
        if (filedOf(r) === null) c.noFiled += 1;
        else {
          c.filedHands += Math.min(filedOf(r), r.khFirst);
          c.lifetimeHands += r.khFirst;
        }
      } else if (r.khFirst !== null && r.khFirst >= 1) {
        c.newPlayers += 1;
        if (h >= r.khFirst - 1) c.newWhole += 1;
      }
      if (falls > 0) c.sessionsWithFall += 1;
      c.falls += falls;
      c.maxFall = Math.max(c.maxFall, maxFall);
    }
    if (r.khFirst !== null && r.khFirst >= KNOWN_HANDS && h === 0)
      worst.push({ platform: r.khFirst, held: h, class: classOf(r) });
  }
  worst.sort((a, b) => b.platform - a.platform);
  const all = cell('ALL');
  const workers = [...cells.values()]
    .filter((c) => c.name.startsWith(WORKER_PREFIX))
    .sort((a, b) => (a.name < b.name ? -1 : 1));
  const classes = [...cells.values()]
    .filter((c) => c.name !== 'ALL' && !c.name.startsWith(WORKER_PREFIX))
    .sort((a, b) => (a.name < b.name ? -1 : 1));
  const small = { name: 'small classes pooled', first: 0, platformRecorded: 0, known: 0, blind: 0, under5: 0, whole: 0, newPlayers: 0, newWhole: 0, sessionsWithFall: 0, falls: 0, maxFall: 0, noFiled: 0, filedHands: 0, lifetimeHands: 0 }; // prettier-ignore
  const judged = [];
  for (const c of classes) {
    if (c.known >= JUDGED_MIN) judged.push(c);
    else
      for (const k of Object.keys(small))
        if (k !== 'name') small[k] = k === 'maxFall' ? Math.max(small[k], c[k]) : small[k] + c[k];
  }
  if (small.known >= JUDGED_MIN) judged.push(small);
  const state = (c) => {
    const blindShare = c.known ? c.blind / c.known : 0;
    const wholeShare = c.known ? c.whole / c.known : 0;
    return {
      blindShare,
      wholeShare,
      blindOk: blindShare <= BLIND_MAX_SHARE,
      wholeOk: wholeShare >= WHOLE_MIN_SHARE,
    };
  };
  const tooFew = all.known < min;
  const failing = [all, ...judged, ...workers.filter((c) => c.known >= JUDGED_MIN)].filter((c) => {
    const s = state(c);
    return !s.blindOk || !s.wholeOk;
  });
  const fallsFail = all.falls > 0;
  const verdict = tooFew ? 'TOO FEW' : failing.length > 0 || fallsFail ? 'ACT' : 'PASS';
  return {
    heldField: field,
    sharedRecordStored: rkStored,
    all: { ...all, ...state(all) },
    classes: classes.map((c) => ({ ...c, ...state(c), judged: c.known >= JUDGED_MIN })),
    workers: workers.map((c) => ({ ...c, ...state(c), judged: c.known >= JUDGED_MIN })),
    smallPooled: { ...small, ...state(small), judged: small.known >= JUDGED_MIN },
    failing: failing.map((c) => c.name),
    fallsFail,
    worst: worst.slice(0, WORST_KEPT),
    verdict,
    exit: tooFew ? EXIT_REPORT_TOO_FEW : verdict === 'ACT' ? EXIT_REPORT_ACT : EXIT_CLEAN,
  };
}

const pct = (x) => `${(100 * x).toFixed(1)}%`;
const filedShare = (c) =>
  c.lifetimeHands > 0 ? pct(c.filedHands / c.lifetimeHands) : 'not recorded';

export function formatText(j, { sinceMs, untilMs }) {
  const lines = [
    `WHAT A HORSE KNEW AT ITS FIRST DECISION AGAINST A PLAYER  ${new Date(sinceMs).toISOString()} to ${new Date(untilMs).toISOString()}`,
    j.heldField === 'rk'
      ? 'Held count: the shared record the decision worker received (record field rk).'
      : j.sharedRecordStored
        ? "Held count: the Horse's own view (record field or), as asked."
        : "Held count: the Horse's own view (record field or). THE SHARED RECORD IS NOT CARRIED TO ANY DECISION IN THIS WINDOW (no rk stored).",
    `VERDICT ${j.verdict}: of ${j.all.known} first decisions against a player the platform held ${KNOWN_HANDS}+ hands of, the Horse held nothing at ${j.all.blind} (${pct(j.all.blindShare)}; bar ${pct(BLIND_MAX_SHARE)} at most) and the whole record at ${j.all.whole} (${pct(j.all.wholeShare)}; bar ${pct(WHOLE_MIN_SHARE)} at least). A count fell inside a session ${j.all.falls} times (bar 0; largest ${j.all.maxFall} hands).`,
    '',
    '"Whole" is measured against the hands FILED BY SITUATION for that player at that moment, not against everything he ever played.',
    `Filed hands as a share of his lifetime hands: ${filedShare(j.all)}. First decisions whose record holds no filed count (judged against lifetime hands): ${j.all.noFiled}.`,
    '',
    'game / format                          first   known   blind    under 5  whole  filed/lifetime    new  new whole  falls  judged',
  ];
  const row = (c) =>
    `${c.name.padEnd(36).slice(0, 36)} ${String(c.first).padStart(7)} ${String(c.known).padStart(7)} ${pct(c.blindShare).padStart(7)} ${pct(c.known ? c.under5 / c.known : 0).padStart(9)} ${pct(c.wholeShare).padStart(7)} ${filedShare(c).padStart(15)} ${String(c.newPlayers).padStart(6)} ${String(c.newWhole).padStart(9)} ${String(c.falls).padStart(7)}  ${c.judged === false ? 'no (under ' + JUDGED_MIN + ')' : !c.blindOk || !c.wholeOk || c.falls > 0 ? 'FAIL' : 'pass'}`;
  lines.push(row({ ...j.all, judged: true }));
  for (const c of j.classes) lines.push(row(c));
  if (j.smallPooled.first > 0) lines.push(row(j.smallPooled));
  lines.push('', 'By decision worker (the same bars):');
  for (const c of j.workers) lines.push(row(c));
  if (j.worst.length > 0) {
    lines.push('', 'Worst (platform hands, held, class):');
    for (const w of j.worst) lines.push(`  ${w.platform}  ${w.held}  ${w.class}`);
  }
  return lines.join('\n');
}

export function parseArgs(argv) {
  const o = { since: null, until: null, held: 'auto', min: 2000, settleMinutes: 30, json: false, sql: false, fromJson: null, supabaseWorkdir: null }; // prettier-ignore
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
    } else if (a === '--min' || a === '--settle-minutes') {
      const t = v();
      if (!/^\d+$/.test(t)) throw new Error(`${a} takes a whole number`);
      o[a === '--min' ? 'min' : 'settleMinutes'] = Number(t);
    } else if (a === '--held') {
      const t = v();
      if (t !== 'rk' && t !== 'or') throw new Error('--held takes rk or or');
      o.held = t;
    } else if (a === '--json') o.json = true;
    else if (a === '--sql') o.sql = true;
    else if (a === '--from-json') o.fromJson = v();
    else if (a === '--supabase-workdir') o.supabaseWorkdir = v();
    else if (a === '-h' || a === '--help') o.help = true;
    else throw new Error(`Unknown argument: ${a}`);
  }
  if (!o.help && !o.fromJson && (o.since === null || o.until === null))
    throw new Error('--since and --until are required');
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
    let slices;
    let sinceMs = o.since ?? 0;
    let untilMs = o.until ?? 0;
    if (o.fromJson) {
      const f = JSON.parse(readFileSync(o.fromJson, 'utf8'));
      slices = f.slices;
      sinceMs = o.since ?? num(f.sinceMs);
      untilMs = o.until ?? num(f.untilMs);
      if (!Array.isArray(slices))
        throw new Error('--from-json needs { sinceMs, untilMs, slices: [[row...]...] }');
    } else {
      if (untilMs <= sinceMs) throw new Error('--until must be after --since');
      if (untilMs - sinceMs > MAX_HOURS * 3_600_000)
        throw new Error(`the window is at most ${MAX_HOURS} hours`);
      const salt = deps.salt ?? randomBytes(8).toString('hex');
      const step = SLICE_HOURS * 3_600_000;
      if (o.sql) {
        stdout(buildSliceSql(sinceMs, Math.min(untilMs, sinceMs + step), salt));
        return EXIT_CLEAN;
      }
      const query = deps.query ?? (await import('./horse-exploit-report.mjs')).queryReadOnly;
      slices = [];
      for (let t = sinceMs; t < untilMs; t += step) {
        const raw = query(buildSliceSql(t, Math.min(untilMs, t + step), salt), {
          supabaseWorkdir: o.supabaseWorkdir,
        });
        const row = Array.isArray(raw) ? raw[0] : raw;
        const rows =
          typeof row?.first_decisions === 'string'
            ? JSON.parse(row.first_decisions)
            : row?.first_decisions;
        if (!Array.isArray(rows)) throw new Error('unexpected query output');
        slices.push(rows);
      }
    }
    const j = judge(mergeSlices(slices), {
      held: o.held,
      min: o.min,
      dropBeforeMs: sinceMs + o.settleMinutes * 60_000,
    });
    stdout(
      o.json
        ? JSON.stringify({ sinceMs, untilMs, ...j }, null, 2)
        : formatText(j, { sinceMs, untilMs })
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
