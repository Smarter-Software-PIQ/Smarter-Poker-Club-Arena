#!/usr/bin/env node
/**
 * THE LIVE READ-BACK OF A DECISION-RECORD FIELD (read-only; PLO lead-24 worker harden24, 2026-12-20).
 *
 * #13692 (or, cs, gs, sk, w) and #13676 (hi) passed review, their laws and the flag-off check, shipped on December 19
 * 1:01 AM, and stored nothing for two days: the row step dropped every new field just before the write (0 of 101,348
 * records). Every check ran on the entry in memory; nobody read the table on the live build. This script is that
 * read: for every field the record declares (HORSE_DECISION_RECORD_FIELD_PRESENCE in
 * server/src/engine/HorseDecisionRecord.ts, read from the source, so a new field is read without editing this file)
 * it counts the stored decisions that carry it since a boot instant, and fails when a field declared "always" is
 * stored on 0 of them. RULE (docs/horse-root-causes.d/a-record-field-pr-stored-nothing-for-two-days.md): a PR that
 * adds or changes a record field is not done until this passes on the first release that carries it.
 *
 * Usage: node scripts/ops/horse-decision-record-readback.mjs --since <boot ISO> [--until ISO] [--min 200] [--json]
 *          [--sql] [--from-json file] [--supabase-workdir dir] [--expect-tc]
 *   --since: the boot instant of the release that carries the change (a hand dealt before it is not read).
 * Exit (scripts/ops/ops-report-exit-codes.mjs): 0 PASS (every "always" field stored on at least 99% of decisions);
 * 10 an "always" field stored on fewer than 99% (WATCH); 11 FAIL: an "always" field stored on 0 decisions, or the
 * vague share above VAGUE_MAX_RATE; 14 fewer
 * than --min decisions since the boot (run again later); 64 bad arguments; 70 a failed read.
 * HANDS WITHOUT A RECORD (inputs24, 2026-12-21): the same read counts the hands dealt in the window that have no
 * record row, and of those the hands where a Horse seat took an action of its own (any action of a Horse seat that is
 * not forced and not a return: a Horse decision). A hand with no Horse decision needs no record (a walk: the person
 * folds the small blind heads-up; blinds put both all-in); "hands with a Horse decision and no record" is a record
 * defect and makes the verdict WATCH (exit 10) at least, with the count named. On Dec 21 8:13-9:13 AM Chicago it was 14
 * hands without a record, 0 with a Horse decision (all 14 heads-up walks).
 * THE BRANCH THAT DECIDED (branchrec24, 2026-12-22): the same read counts the decisions whose record does not say which
 * branch decided them (VAGUE_SQL: a bare policy node that runs many rules, or the route names no rule, only "reference" or the preflop range play, and there is no
 * branch code `b`, or a later step with no name changed that branch's action, `ba`; a wager or call
 * that became all-in by the size of the stack is the same action). Before the field it was most of a
 * week's play. Above VAGUE_MAX_RATE the verdict is FAIL (exit 11): a release dropped the codes or added exits without one.
 * THE TOURNAMENT CONTEXT (tc40, 2026-12-25): `tc` applies to tournament decisions only, so its share of ALL decisions
 * says little. The same read counts, on tournament hands alone, the decisions that carry `tc`, how they carry the
 * block (`k` stored, `r` a reference to the hand's first decision that read it, `x` left out so every record fits) and
 * the ones whose record says it is not exact (a cap or an unstorable value: `sx`, `px`, `lx`, `mq`, `hx`). It is
 * reported on every run and JUDGED only with --expect-tc (pass it on a release that carries the field): `tc` on 0
 * tournament decisions is FAIL (exit 11), on fewer than 99% WATCH (exit 10), and blocks left out or inexact records
 * on more than 1% WATCH. Fewer than --min tournament decisions: not judged yet, said so.
 * Security: one bounded read-only SELECT (the exploit report's read-only session: read-only transaction, statement
 * timeout); it returns counts only, never a record, a hand id or a player.
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  EXIT_FAILED,
  EXIT_REPORT_ACT,
  EXIT_REPORT_FLAGS,
  EXIT_REPORT_TOO_FEW,
  EXIT_CLEAN,
  EXIT_USAGE,
} from './ops-report-exit-codes.mjs';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const RECORD_SOURCE = 'server/src/engine/HorseDecisionRecord.ts';
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/;
const MAX_HOURS = 48;
export const WATCH_RATE = 0.99;
/** The largest share of tournament decisions whose context block may be left out or not exact (--expect-tc). */
export const TC_LOSS_MAX_RATE = 0.01;
/** The largest share of decisions whose record may leave the deciding branch unnamed. */
export const VAGUE_MAX_RATE = 0.02;
/** One stored decision `x` that does not say what decided it. */
export const VAGUE_SQL =
  "(x->>'r' IN ('unrecorded', 'no_worker_record', 'node:wager_rules', 'node:variant_policy', 'node:joint_policy') OR ((x->>'r' = 'reference' OR x->>'r' LIKE 't6:%' OR x->>'r' LIKE 'pf_%') AND (NOT x ? 'b' OR (x ? 'ba' AND NOT (x->>'a' = 'all_in' AND x->>'ba' IN ('call', 'bet', 'raise'))))))";

/** The declared fields and their class, read from the record source: [{ field, presence }]. Throws if absent. */
export function declaredFields(sourceText) {
  const m =
    /export const HORSE_DECISION_RECORD_FIELD_PRESENCE[\s\S]*?Object\.freeze\(\{([\s\S]*?)\}\)/.exec(
      sourceText
    );
  if (!m) throw new Error(`${RECORD_SOURCE}: HORSE_DECISION_RECORD_FIELD_PRESENCE not found`);
  const out = [];
  for (const line of m[1].split('\n')) {
    const f = /^\s*([a-z]{1,4}):\s*'(always|when_it_applies)',?\s*$/.exec(line);
    if (f) out.push({ field: f[1], presence: f[2] });
    else if (line.trim() !== '')
      throw new Error(`${RECORD_SOURCE}: unreadable presence line "${line.trim()}"`);
  }
  if (out.length === 0) throw new Error(`${RECORD_SOURCE}: no declared field`);
  return out;
}

export function buildSql(fields, sinceMs, untilMs) {
  for (const { field } of fields)
    if (!/^[a-z]{1,4}$/.test(field)) throw new Error(`bad field ${field}`);
  const s = new Date(sinceMs).toISOString();
  const u = new Date(untilMs).toISOString();
  const per = fields
    .map(({ field }) => `'${field}', count(*) FILTER (WHERE x ? 'o' AND x ? '${field}')`)
    .join(', ');
  return `WITH r AS (SELECT decisions, tournament FROM public.ca_horse_decision_records WHERE played_at >= '${s}'::timestamptz AND played_at < '${u}'::timestamptz), e AS (SELECT x FROM r, jsonb_array_elements(r.decisions) x) SELECT json_build_object('hands', (SELECT count(*) FROM r), 'decisions', (SELECT count(*) FROM e WHERE x ? 'o'), 'cut', (SELECT coalesce(sum((x->>'cut')::bigint), 0) FROM e WHERE x ? 'cut'), 'vague', (SELECT count(*) FROM e WHERE x ? 'o' AND ${VAGUE_SQL}), 'fields', (SELECT json_build_object(${per}) FROM e), 'tournament_context', (SELECT json_build_object('decisions', count(*), 'tc', count(*) FILTER (WHERE x ? 'tc'), 'block', count(*) FILTER (WHERE x->'tc' ? 'k'), 'ref', count(*) FILTER (WHERE x->'tc' ? 'r'), 'left_out', count(*) FILTER (WHERE x->'tc' ? 'x'), 'inexact', count(*) FILTER (WHERE x->'tc'->'k' ?| array['sx', 'px', 'lx'] OR x->'tc'->'h' ?| array['mq', 'hx'])) FROM r, jsonb_array_elements(r.decisions) x WHERE r.tournament AND x ? 'o'), 'unrecorded', (SELECT json_build_object('hands', count(*), 'with_horse_decision', count(*) FILTER (WHERE hd)) FROM (SELECT EXISTS (SELECT 1 FROM jsonb_array_elements(h.actions) a JOIN jsonb_array_elements(h.players) pl ON (pl->>'seat') = (a->>'seat') JOIN public.profiles p ON p.id::text = (pl->>'userId') WHERE p.is_horse AND coalesce(a->>'origin', '') <> 'forced' AND coalesce(a->>'action', '') <> 'return') hd FROM public.hand_history h WHERE h.created_at >= '${s}'::timestamptz AND h.created_at < '${u}'::timestamptz AND NOT EXISTS (SELECT 1 FROM public.ca_horse_decision_records r WHERE r.hand_id = h.id)) q)) AS readback`;
}

/** The verdict from the counts: { verdict, exit, rows, decisions, hands, cut }. */
export function judge(fields, counts, { min = 200, expectTc = false } = {}) {
  const decisions = Number(counts?.decisions ?? 0);
  const rows = fields.map(({ field, presence }) => {
    const n = Number(counts?.fields?.[field] ?? 0);
    return { field, presence, n, rate: decisions ? n / decisions : 0 };
  });
  const always = rows.filter((r) => r.presence === 'always');
  // absent from a read made before the branch codes: not judged, reported as not read
  const vague =
    counts?.vague === undefined
      ? null
      : { n: Number(counts.vague), rate: decisions ? Number(counts.vague) / decisions : 0 };
  let verdict = 'PASS';
  let exit = EXIT_CLEAN;
  if (decisions < min) [verdict, exit] = ['TOO FEW', EXIT_REPORT_TOO_FEW];
  else if (always.some((r) => r.n === 0)) [verdict, exit] = ['FAIL', EXIT_REPORT_ACT];
  else if (vague !== null && vague.rate > VAGUE_MAX_RATE)
    [verdict, exit] = ['FAIL', EXIT_REPORT_ACT];
  else if (always.some((r) => r.rate < WATCH_RATE)) [verdict, exit] = ['WATCH', EXIT_REPORT_FLAGS];
  // a hand where a Horse decided and no record was stored (absent from an older read: not judged, reported as unknown)
  const unrecorded = counts?.unrecorded
    ? {
        hands: Number(counts.unrecorded.hands ?? 0),
        withHorseDecision: Number(counts.unrecorded.with_horse_decision ?? 0),
      }
    : null;
  if (unrecorded && unrecorded.withHorseDecision > 0 && exit === EXIT_CLEAN)
    [verdict, exit] = ['WATCH', EXIT_REPORT_FLAGS];
  // the tournament context, on tournament decisions alone (absent from a read made before the field: not read)
  const t = counts?.tournament_context;
  const tc = t
    ? {
        decisions: Number(t.decisions ?? 0),
        stored: Number(t.tc ?? 0),
        block: Number(t.block ?? 0),
        ref: Number(t.ref ?? 0),
        leftOut: Number(t.left_out ?? 0),
        inexact: Number(t.inexact ?? 0),
        judged: false,
        says: 'reported, not judged (pass --expect-tc on a release that carries the field)',
      }
    : null;
  if (tc && expectTc) {
    if (tc.decisions < min) tc.says = `not judged yet: fewer than ${min} tournament decisions`;
    else {
      tc.judged = true;
      const rate = tc.stored / tc.decisions;
      const loss = (tc.leftOut + tc.inexact) / tc.decisions;
      if (tc.stored === 0) {
        tc.says = 'FAIL: tc stored on 0 tournament decisions';
        if (exit !== EXIT_REPORT_TOO_FEW) [verdict, exit] = ['FAIL', EXIT_REPORT_ACT];
      } else if (rate < WATCH_RATE || loss > TC_LOSS_MAX_RATE) {
        tc.says = `WATCH: tc on ${(100 * rate).toFixed(1)}% of tournament decisions, block left out or not exact on ${(100 * loss).toFixed(2)}%`;
        if (exit === EXIT_CLEAN) [verdict, exit] = ['WATCH', EXIT_REPORT_FLAGS];
      } else tc.says = 'PASS';
    }
  }
  return {
    tc,
    vague,
    unrecorded,
    verdict,
    exit,
    rows,
    decisions,
    hands: Number(counts?.hands ?? 0),
    cut: Number(counts?.cut ?? 0),
  };
}

export function formatText(j, { sinceMs, untilMs }) {
  const chi = (t) => new Date(t).toLocaleString('en-US', { timeZone: 'America/Chicago' });
  const lines = [
    `# Decision-record read-back: ${chi(sinceMs)} to ${chi(untilMs)} Chicago`,
    '',
    `${j.hands} hands, ${j.decisions} decisions stored${j.cut ? `, ${j.cut} decisions cut (row size)` : ''}.`,
    j.unrecorded
      ? `Hands dealt without a record: ${j.unrecorded.hands}; hands with a Horse decision and no record: ${j.unrecorded.withHorseDecision}${j.unrecorded.withHorseDecision > 0 ? ' (RECORD DEFECT)' : ''}.`
      : 'Hands with a Horse decision and no record: not read.',
    j.vague
      ? `Decisions whose record does not name the deciding branch: ${j.vague.n} (${(100 * j.vague.rate).toFixed(2)}%, limit ${(100 * VAGUE_MAX_RATE).toFixed(0)}%).`
      : 'Decisions whose record does not name the deciding branch: not read.',
    j.tc
      ? `Tournament context (tc), tournament decisions only: ${j.tc.stored} of ${j.tc.decisions} carry it (block stored ${j.tc.block}, reference ${j.tc.ref}, block left out ${j.tc.leftOut}; not exact ${j.tc.inexact}): ${j.tc.says}.`
      : 'Tournament context (tc): not read.',
    '',
    '| Field | Declared | Stored on | Rate |',
    '|---|---|---|---|',
    ...j.rows.map((r) => `| ${r.field} | ${r.presence} | ${r.n} | ${(100 * r.rate).toFixed(1)}% |`),
    '',
    `VERDICT=${j.verdict}${
      j.verdict === 'FAIL'
        ? ` (${[
            ...j.rows
              .filter((r) => r.presence === 'always' && r.n === 0)
              .map((r) => `${r.field} stored on 0 decisions`),
            ...(j.vague && j.vague.rate > VAGUE_MAX_RATE ? ['deciding branch not named'] : []),
            ...(j.tc?.judged && j.tc.stored === 0 ? ['tc stored on 0 tournament decisions'] : []),
          ].join(', ')})`
        : ''
    }`,
  ];
  return lines.join('\n');
}

export function parseArgs(argv) {
  const o = {
    since: null,
    until: null,
    min: 200,
    json: false,
    sql: false,
    fromJson: null,
    supabaseWorkdir: null,
    expectTc: false,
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
    else if (a === '--sql') o.sql = true;
    else if (a === '--expect-tc') o.expectTc = true;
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
    const fields = declaredFields(
      deps.recordSource ?? readFileSync(resolve(REPO_ROOT, RECORD_SOURCE), 'utf8')
    );
    const sql = buildSql(fields, o.since, untilMs);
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
      counts = typeof row?.readback === 'string' ? JSON.parse(row.readback) : row?.readback;
      if (!counts) throw new Error('unexpected query output');
    }
    const j = judge(fields, counts, { min: o.min, expectTc: o.expectTc });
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
