/**
 * Option guard v2, reads (READ-ONLY). Fetches what the v2 valuation needs, every query a SELECT through
 * horse-exploit-report.mjs queryReadOnly (read-only session): the receipt hands, the decision pointers when their
 * table exists, the people hands of the pricing window (one UTC day per query, complete days cached), from which the
 * opponents' shown cells (showdown cards only) and per-player response counts are built with the same walk. It also loads a replay layer's output directory
 * (horse-option-guard-replay.sh) as v2 hands, so the replay's changed decisions are valued by the same code.
 * The bundle holds user ids and cards shown at showdown: keep it in a local evidence folder, never in the repository.
 */
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  realpathSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { queryReadOnly } from './horse-exploit-report.mjs';
import {
  buildHistoryDaySql,
  buildReceiptHandsSql,
  forwardSources,
  pointerTableSql,
} from './horse-option-guard-v2-lib.mjs';
import { CALIBRATION_VERSION } from './horse-calibration-lib.mjs';
import { buildCells, frequencyRowsOfHands, walkHand } from './horse-option-guard-price-lib.mjs';

/** Sum two lists of response-count rows. */
export function mergeFrequencyRows(a, b) {
  const m = new Map();
  for (const r of a.concat(b)) {
    const k = r.slice(0, 6).join('\u0000');
    const had = m.get(k);
    if (had) had[6] += r[6];
    else m.set(k, r.slice());
  }
  return [...m.values()];
}

const DAY = 86_400_000;
const first = (raw, key) => {
  let r = Array.isArray(raw) ? raw[0] : raw;
  if (r && r[key] !== undefined) r = r[key];
  return typeof r === 'string' ? JSON.parse(r) : r;
};
export const utcDays = (sinceMs, untilMs) => {
  const out = [];
  for (
    let t = Date.parse(`${new Date(sinceMs).toISOString().slice(0, 10)}T00:00:00Z`);
    t < untilMs;
    t += DAY
  )
    out.push(new Date(t).toISOString().slice(0, 10));
  return out;
};

/** The hands of one history day that hold a shown hand, each with its time (a day cached before the SQL gave it: the day's start). */
const shownOfDay = (rows, day) =>
  rows
    .filter((h) => h.shown && Object.keys(h.shown).length)
    .map((h) => (h.ca ? h : { ...h, ca: `${day}T00:00:00Z` }));

/**
 * { options, hands, shown, freq, freqDays, hasPointers } (freqDays: the response counts of each history day, so a decision can be priced with earlier days only) for receipt hands in [sinceMs, untilMs) and pricing history from
 * historySinceMs. options: 'recent' (switched ON in recentDays and still on) or 'all' (every option ON now).
 */
export function fetchBundle({
  sinceMs,
  untilMs,
  historySinceMs,
  options,
  recentDays,
  cache = null,
  query = queryReadOnly,
  supabaseWorkdir = null,
  log = () => {},
}) {
  const q = (sql) => query(sql, { supabaseWorkdir });
  const hasPointers = !!first(q(pointerTableSql()), 'has_pointers');
  log(`pointer table ${hasPointers ? 'present' : 'absent (receipts located by legality)'}`);
  const g = first(
    q(buildReceiptHandsSql({ sinceMs, untilMs, options, recentDays, withPointers: hasPointers })),
    'guard'
  );
  log(`options ${g.options.length}, receipt hands ${g.hands.length}`);
  const shown = [];
  const freqHands = [];
  const freqDays = [];
  const today = new Date(untilMs).toISOString().slice(0, 10);
  if (cache) mkdirSync(cache, { recursive: true });
  let freq = [];
  for (const d of utcDays(historySinceMs, untilMs)) {
    const f = cache ? join(cache, `history-${d}.json`) : null;
    let rows;
    if (f && d < today && existsSync(f)) rows = JSON.parse(readFileSync(f, 'utf8'));
    else {
      rows = first(q(buildHistoryDaySql(d)), 'history') ?? [];
      if (f && d < today) writeFileSync(f, JSON.stringify(rows));
    }
    shown.push(...shownOfDay(rows, d));
    const counts = frequencyRowsOfHands(rows);
    freqDays.push([d, counts]);
    freq = mergeFrequencyRows(freq, counts);
    freqHands.push(rows.length);
  }
  log(
    `history hands ${freqHands.reduce((s, x) => s + x, 0)}, showdown hands ${shown.length}, response-count rows ${freq.length}`
  );
  return { options: g.options, hands: g.hands, shown, freq, freqDays, hasPointers };
}

/**
 * Each JSON line of a file, one at a time. The file is never turned into one string: a whole-game replay writes
 * several hundred MB (700 MB for one option on Dec 11), past the engine's longest string (0x1fffffe8 characters).
 * A plain file is read in 64 MB chunks; a .gz file is unzipped to one Buffer (it holds the small export only).
 */
export function forEachJsonl(f, fn, chunkBytes = 64 << 20) {
  const CHUNK = chunkBytes;
  let carry = Buffer.alloc(0);
  const eat = (buf, last) => {
    let s = 0;
    for (let i = buf.indexOf(10, s); i !== -1; i = buf.indexOf(10, s)) {
      const l = buf.toString('utf8', s, i);
      if (l.trim()) fn(JSON.parse(l));
      s = i + 1;
    }
    if (last) {
      const l = buf.toString('utf8', s);
      if (l.trim()) fn(JSON.parse(l));
      return Buffer.alloc(0);
    }
    return buf.subarray(s);
  };
  if (f.endsWith('.gz')) {
    eat(gunzipSync(readFileSync(f)), true);
    return;
  }
  const fd = openSync(f, 'r');
  try {
    const chunk = Buffer.alloc(CHUNK);
    for (;;) {
      const n = readSync(fd, chunk, 0, CHUNK, null);
      if (n <= 0) break;
      carry = eat(Buffer.concat([carry, chunk.subarray(0, n)]), false);
    }
    eat(carry, true);
  } finally {
    closeSync(fd);
  }
}
const readJsonl = (f) => {
  const out = [];
  forEachJsonl(f, (r) => out.push(r));
  return out;
};

/** The valuation hands of a replay directory, read once per file (the weekly report's options share one file). */
const _full = new Map();
function fullHands(file) {
  const key = realpathSync(file);
  if (!_full.has(key)) _full.set(key, new Map(readJsonl(key).map((h) => [h.id, h])));
  return _full.get(key);
}

/** Median of a list of numbers (null when empty). */
const median = (xs) => {
  const a = xs.filter((x) => Number.isFinite(x)).sort((x, y) => x - y);
  return a.length
    ? a.length % 2
      ? a[(a.length - 1) / 2]
      : (a[a.length / 2 - 1] + a[a.length / 2]) / 2
    : null;
};
const WAGER = new Set(['raise', 'jam']);
/** A size change is a difference of more than this share of the pot (the replay's own rule, MemoryOnRealNodeReplay). */
export const SIZE_CHANGE_POT_SHARE = 0.005;
/** A live wager is taken to be an arm's wager when it is within this share of the pot of that arm's size. */
export const SIZE_MATCH_POT_SHARE = 0.02;

/**
 * One replay line's two arms as a changed decision, or null when the arms agree.
 * The replay's kinds are fold / check / call / raise / jam (a bet is a raise; an all-in that cannot raise is a call) and
 * a wager's size is its street total in big blinds. -> { off, on (kinds), offBb, onBb (median wager over the seeds that
 * chose the arm's majority kind), size (true when only the size differs) }
 */
export function armChange(line, base = 'off', arm = 'on') {
  const a = line.arms?.[base];
  const b = line.arms?.[arm];
  if (!a || !b) return null;
  const maj = (v) =>
    Object.entries(v.kinds ?? {}).sort((x, y) => y[1] - x[1] || x[0].localeCompare(y[0]))[0]?.[0] ??
    null;
  const off = maj(a);
  const on = maj(b);
  if (!off || !on) return null;
  const bbOf = (v, k) =>
    WAGER.has(k) ? median((v.seeds ?? []).filter((x) => x.k === k).map((x) => x.bb)) : null;
  const offBb = bbOf(a, off);
  const onBb = bbOf(b, on);
  if (off !== on) return { off, on, offBb, onBb, size: false };
  const pot = Number(line.potBb) > 0 ? Number(line.potBb) : null;
  if (
    WAGER.has(off) &&
    offBb !== null &&
    onBb !== null &&
    pot !== null &&
    Math.abs(offBb - onBb) > SIZE_CHANGE_POT_SHARE * pot
  )
    return { off, on, offBb, onBb, size: true };
  return null;
}

/**
 * A replay layer's output (dir with replay/out/people-onoff.jsonl, replay/ext/people.jsonl.gz, full/f-all.jsonl.gz)
 * as v2 hands: one synthetic receipt per changed decision, `<option>:<other arm>><live arm>`, pointing at the
 * decision (the live hand played the live arm; the other arm is estimated, at the size the replay decided when it is a
 * wager). A change of size only (both arms wager) is a changed decision too. Decisions where the live hand took
 * neither arm (the live engine was a different build, or its random draw fell elsewhere) are counted as `neither`.
 * sinceMs / untilMs keep only hands in [since, until).
 */
export function replayHands(
  dir,
  option,
  { sinceMs = -Infinity, untilMs = Infinity, onoff = 'replay/out/people-onoff.jsonl' } = {}
) {
  const full = fullHands(join(dir, 'full/f-all.jsonl.gz'));
  const hands = [];
  let nodes = 0;
  let neither = 0;
  let changed = 0;
  // one line at a time: a whole-game replay file is larger than one string can hold
  forEachJsonl(join(dir, onoff), (r) => {
    if (!r.arms) return;
    const h = full.get(r.hand);
    if (!h) return;
    const t = Date.parse(h.ca);
    if (!(t >= sinceMs && t < untilMs)) return;
    nodes++;
    // a run whose option pre-empts ON options carries `fallback` = production without the option (dead24,
    // 2026-12-21): the change the option makes live is on against fallback, never against `off` (neither)
    const ch = armChange(r, r.arms.fallback ? 'fallback' : 'off');
    if (!ch) return;
    changed++;
    const bb = Number(h.bb);
    const acts = (h.act ?? []).map((a) => a.slice(0, 5));
    const e = walkHand(acts).find((x) => x.i === Number(r.ord) - 1);
    if (!e || !(bb > 0)) {
      neither++;
      return;
    }
    const rec = r.recorded === 'allin' || r.recorded === 'all_in' ? 'jam' : r.recorded;
    const pot = Number(r.potBb) > 0 ? Number(r.potBb) : 0;
    let live = null;
    if (!ch.size) live = rec === ch.on ? 'on' : rec === ch.off ? 'off' : null;
    else if (rec === ch.on) {
      // both arms wager: the live arm is the one whose size the live wager matches
      const recBb = (e.top - e.toCall + e.added) / bb;
      const dOn = Math.abs(recBb - ch.onBb);
      const dOff = Math.abs(recBb - ch.offBb);
      const tol = SIZE_MATCH_POT_SHARE * pot + 0.01;
      live = dOn <= dOff && dOn <= tol ? 'on' : dOff < dOn && dOff <= tol ? 'off' : null;
    }
    if (!live) {
      neither++;
      return;
    }
    // the guard's words: a wager with nothing to call is a bet; a jam is all_in
    const word = (k) => (k === 'jam' ? 'all_in' : k === 'raise' && e.toCall <= 1e-9 ? 'bet' : k);
    const [fromK, fromBb, toK] =
      live === 'on' ? [ch.off, ch.offBb, ch.on] : [ch.on, ch.onBb, ch.off];
    const receipt = `${option}:${word(fromK)}>${word(toK)}`;
    hands.push({
      id: h.id,
      at: h.ca,
      gv: h.gv,
      bb,
      cc: h.cc,
      receipt,
      decisions: 1,
      sign: live === 'on' ? 1 : -1,
      sizeOnly: ch.size,
      players: (h.pl ?? []).map((p) => ({ s: p.s, u: p.u, h: !!p.h })),
      acts,
      horseCards: Object.fromEntries(
        (h.pl ?? []).filter((p) => p.h && p.cards).map((p) => [p.u, p.cards])
      ),
      facts: h.facts ?? [],
      pointers: [
        {
          receipt,
          ord: Number(r.ord) - 1,
          street: r.street,
          seat: r.seat,
          off: word(fromK),
          offTo: fromBb === null ? null : fromBb * bb,
        },
      ],
    });
  });
  return { hands, nodes, neither, changed };
}

/**
 * The replay path's output for a list of options (horse-live-options-replay.sh --out <root>):
 * { option: { status ({ actedSource, actedNodes, replayed, why }) | null, hands, nodes, changed, neither } }.
 * status null: the option was not in the run. sinceOf(option) bounds the hands (an option is judged from its switch ON).
 */
export function readReplayRoot(
  root,
  optionNames,
  { sinceOf = () => -Infinity, untilMs = Infinity } = {}
) {
  const out = {};
  for (const opt of optionNames) {
    const d = join(root, `opt-${opt}`);
    const sf = join(d, 'status.json');
    if (!existsSync(sf)) {
      out[opt] = { status: null };
      continue;
    }
    const status = JSON.parse(readFileSync(sf, 'utf8'));
    out[opt] = status.replayed
      ? { status, ...replayHands(d, opt, { sinceMs: sinceOf(opt), untilMs }) }
      : { status };
  }
  return out;
}

/** The first line of a replay output (its {"meta": ...} line), read without loading the file. */
function metaOf(file) {
  try {
    const fd = openSync(file, 'r');
    const buf = Buffer.alloc(65536);
    const n = readSync(fd, buf, 0, buf.length, 0);
    closeSync(fd);
    return JSON.parse(buf.toString('utf8', 0, n).split('\n')[0]).meta ?? null;
  } catch {
    return null;
  }
}
/**
 * Which opponent memory the replays of a root decided from, off their own header lines (meta.memoryArm,
 * server/src/benchmark/ReplayMemoryArm.ts; replayaudit24, 2026-12-21). Until that date every replay gave every Horse one
 * pooled memory and no output said so; an output that does not name its arm is 'unrecorded', never assumed live-like.
 */
export function memoryArmOf(metas) {
  const arms = [...new Set(metas.map((m) => m?.memoryArm ?? 'unrecorded'))];
  const memoryArm = arms.length === 1 ? arms[0] : 'mixed';
  const memoryText =
    memoryArm === 'per-horse'
      ? "opponent memory per-horse (each decision reads the deciding Horse's own view, as live)"
      : `opponent memory ${memoryArm.toUpperCase()} (${arms.join(', ')}): NOT the memory a live Horse holds, so read no option that reads its opponents from these numbers`;
  return { memoryArm, memoryText };
}

/**
 * Which bet-read record the replays of a root read, in words for the page. A live engine worker holds only the 72
 * hours before its last boot; a replay run with --betread-boots restarts the record at every boot (meta.betReadBoots),
 * one without it reads every hand since the history began. Every replay of the root must agree, or it says so.
 */
export function replayRecordOf(root, optionNames = []) {
  const files = [join(root, 'base/replay/out/base.jsonl')].concat(
    optionNames
      .map((o) => join(root, `opt-${o}`, 'replay/out/people-onoff.jsonl'))
      .filter((f) => existsSync(f))
  );
  const metas = files.map((f) => metaOf(f));
  const boots = metas.map((m) => m?.betReadBoots ?? null);
  if (!boots.length || boots[0] === undefined)
    return { kind: 'unknown', memoryArm: 'unrecorded', text: 'unknown (no replay output found)' };
  const { memoryArm, memoryText } = memoryArmOf(metas);
  const withBoots = boots.filter((b) => Number(b) > 0).length;
  if (withBoots === boots.length)
    return {
      kind: 'boots',
      boots: boots[0],
      memoryArm,
      text: `${memoryText}; the live record: restarted at each of ${boots[0]} engine boots from the 72 hours before it (${boots.length} replay outputs, all the same)`,
    };
  if (withBoots === 0)
    return {
      kind: 'long',
      memoryArm,
      text: `${memoryText}; the LONG record, never restarted (${boots.length} replay outputs): a live Horse holds only the 72 hours before its engine's last boot, so replayed decisions can differ from live ones; read these replay numbers as such`,
    };
  return {
    kind: 'mixed',
    memoryArm,
    text: `${memoryText}; MIXED: ${withBoots} of ${boots.length} replay outputs restarted the record at the engine boots, the others did not; do not read the replay numbers as one result`,
  };
}

/**
 * The estimator's calibration for a run (calibrationTable in the v2 lib) from a full-hands file: the replay root's
 * base/full/f-all.jsonl.gz unless a file is named. No file: an empty table, so every estimated line is uncalibrated
 * and only changes whose arms need no estimate (a fold against the realised live arm) are judged. A .json file is a
 * page's own --json output: its calibration is read as it was computed.
 */
export function calibrationOf({ file = null, replayRoot = null, ctx, calibrate }) {
  const f = file ?? (replayRoot ? join(replayRoot, 'base/full/f-all.jsonl.gz') : null);
  if (!f || !existsSync(f)) return { table: new Map(), file: null };
  // a page's own --json output carries its calibration: the text page of the same run reads it instead of recomputing
  if (f.endsWith('.json')) {
    const c = JSON.parse(readFileSync(f, 'utf8')).calibration;
    if (!c || !c.lines) throw new Error(`${f} holds no calibration`);
    // a page written before the calibration could fail (docs/ops/horse-option-guard-v2.md) says nothing
    if (c.version !== CALIBRATION_VERSION)
      throw new Error(
        `${f} holds a calibration of version ${c.version ?? 'none'}, not ${CALIBRATION_VERSION}: make the page again`
      );
    if (c.continuation) ctx.continuation = c.continuation;
    return { table: new Map(Object.entries(c.lines)), file: c.file, hands: c.hands };
  }
  const hands = [];
  forEachJsonl(f, (h) => hands.push(h));
  return { table: calibrate(hands, ctx), file: f, hands: hands.length };
}

/**
 * The pricing sources by day (forwardSources), from the cached history days (history-YYYY-MM-DD.json in `dir`, as
 * fetchBundle caches them). A decision is priced with the shown ranges and response rates of EARLIER UTC days only, so
 * nothing it is judged on was measured on its own or a later day. -> { forward, days }
 */
export function forwardContext(dir, { untilMs = Infinity } = {}) {
  const shown = [];
  const freqDays = [];
  for (const f of readdirSync(dir).sort()) {
    const m = /^history-(\d{4}-\d{2}-\d{2})\.json$/.exec(f);
    if (!m || Date.parse(`${m[1]}T00:00:00Z`) >= untilMs) continue;
    const rows = JSON.parse(readFileSync(join(dir, f), 'utf8'));
    shown.push(...shownOfDay(rows, m[1]));
    freqDays.push([m[1], frequencyRowsOfHands(rows)]);
  }
  return { forward: forwardSources(buildCells(shown), freqDays), days: freqDays.length };
}
