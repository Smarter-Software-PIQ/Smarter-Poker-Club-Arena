#!/usr/bin/env node
/**
 * A FIXTURE NEVER PAIRS A RELATIVE TIME WITH A CALENDAR BUCKET OF ANOTHER
 * CLOCK READING (2027-01-01).
 *
 * tests/fixtures/rabbit-hunt-enhancements/assertions.sql counted a player's
 * monthly allowance in the UTC month of now() and recorded the charge at
 * `now() - interval '1 hour'`. The correction it exercises releases the month
 * the charge was made in. For 23 hours a day the two are the same month. In
 * the first hour of a UTC month the charge was in last month, the release
 * answered "no_monthly_usage_to_release", and "Accounting transactions shard
 * 2/10" was red on every pull request until 01:00 UTC (first seen 2027-01-01
 * 00:00 UTC, 6:00 PM Chicago on December 31).
 *
 * Why no check saw it: the boundary comes once a month. A day boundary is
 * crossed every evening on a busy pipeline and is found within a day. A week,
 * month, quarter or year boundary is not, so a fixture can be wrong for weeks
 * and green on every run that judged it.
 *
 * The shape, in a fixture or a database test:
 *   a calendar bucket of the clock   to_char(now(), 'YYYY-MM'), date_trunc('month'|'week'|..., now()),
 *                                    extract(week|month|... from now())
 *   beside a relative time           now() - interval '1 hour'
 * The bucket moves at a boundary; the relative time crosses it earlier or
 * later. Two fixes are recognised:
 *   - clamp the relative time to the bucket: greatest(now() - interval
 *     '1 hour', date_trunc('month', ...)), and read the clock once (one
 *     transaction) where two statements must agree;
 *   - or the two are unrelated in that file, which a person has read and
 *     written down in scripts/ci/fixture-calendar-pairs.json with the reason.
 * A pair that is neither fails tests/a-fixture-reads-one-clock-for-a-calendar-bucket.law.test.ts.
 *
 * Day buckets (CURRENT_DATE, now()::date, date_trunc('day', ...)) are listed
 * by `--days` and are not part of the law: 60-odd files hold one beside a
 * relative time, nearly all unrelated, and a day boundary is met every evening.
 *
 *   node scripts/ci/fixture-calendar-pairs.mjs           the pairs the law judges
 *   node scripts/ci/fixture-calendar-pairs.mjs --days    the day-bucket pairs, for reading
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/** Where fixtures and database tests live. */
export const SCOPE = ['tests', 'scripts/ci', 'supabase/tests'];
const SQL_BEARING = /\.(?:sql|py|sh|mjs|cjs|js|ts|tsx)$/;
const SKIPPED_DIRS = new Set(['node_modules', '_archive', 'dist', 'build']);
/** This guard's own files spell the shape out in words and examples. */
export const OWN_FILES = new Set([
  'scripts/ci/fixture-calendar-pairs.mjs',
  'tests/a-fixture-reads-one-clock-for-a-calendar-bucket.law.test.ts',
]);

const CLOCK = String.raw`(?:now\(\)|current_timestamp|clock_timestamp\(\)|statement_timestamp\(\)|transaction_timestamp\(\))`;
const FORMAT_UNIT = {
  'YYYY-MM': 'month',
  YYYYMM: 'month',
  'IYYY-IW': 'week',
  'IYYY"W"IW': 'week',
  YYYY: 'year',
  IYYY: 'year',
  'YYYY-MM-DD': 'day',
  YYYYMMDD: 'day',
  'YYYY-Q': 'quarter',
};
const EXTRACT_UNIT = {
  month: 'month',
  year: 'year',
  isoyear: 'year',
  quarter: 'quarter',
  week: 'week',
  dow: 'week',
  isodow: 'week',
  day: 'day',
  doy: 'day',
};
const BUCKET = new RegExp(
  [
    String.raw`to_char\(\s*\(?\s*${CLOCK}[^;]{0,80}?,\s*'(?<format>[A-Za-z"-]+)'\s*\)`,
    String.raw`date_trunc\(\s*'(?<trunc>\w+)'\s*,\s*\(?\s*${CLOCK}`,
    String.raw`(?:extract|date_part)\(\s*'?(?<part>\w+)'?\s*(?:from|,)\s*\(?\s*${CLOCK}`,
    String.raw`\b(?<today>current_date)\b`,
    String.raw`${CLOCK}\s*(?:at\s+time\s+zone\s+'[^']+'\s*)?\)?(?<cast>::date)\b`,
  ].join('|'),
  'gi'
);
const RELATIVE = new RegExp(
  String.raw`${CLOCK}\s*(?<sign>[-+])\s*(?:interval\s*'(?<a>[^']+)'|'(?<b>[^']+)'::interval|(?<c>make_interval)\b)`,
  'gi'
);
/** The buckets whose boundary comes rarely enough to hide a wrong fixture. */
export const RARE = new Set(['week', 'month', 'quarter', 'year']);

const blank = (text) => text.replace(/[^\n]/g, ' ');

/**
 * The text a fixture itself runs. Bodies of CREATE FUNCTION / PROCEDURE are
 * copies of product code and column defaults are schema: both are blanked,
 * line for line. DO blocks stay: they are the fixture.
 */
export function fixtureText(source) {
  return source
    .replace(
      /create\s+(?:or\s+replace\s+)?(?:function|procedure)\b[\s\S]*?\bas\s+(\$[A-Za-z_0-9]*\$)[\s\S]*?\1/gi,
      (whole) => blank(whole)
    )
    .replace(/\bdefault\s+\(?\s*(?:current_date|now\(\)|current_timestamp)[^,\n]*/gi, (whole) =>
      blank(whole)
    );
}

/** The spans of greatest(...) and least(...) calls that hold a date_trunc: a time clamped to a bucket. */
function clampSpans(text) {
  const spans = [];
  const call = /\b(?:greatest|least)\s*\(/gi;
  for (let m = call.exec(text); m; m = call.exec(text)) {
    let depth = 1;
    let i = call.lastIndex;
    for (; i < text.length && depth > 0; i += 1) {
      if (text[i] === '(') depth += 1;
      else if (text[i] === ')') depth -= 1;
    }
    if (depth === 0 && /date_trunc\s*\(/i.test(text.slice(m.index, i))) spans.push([m.index, i]);
  }
  return spans;
}

const bucketUnit = (groups) => {
  if (groups.format)
    return FORMAT_UNIT[groups.format.toUpperCase()] ?? FORMAT_UNIT[groups.format] ?? null;
  if (groups.trunc) return groups.trunc.toLowerCase();
  if (groups.part) return EXTRACT_UNIT[groups.part.toLowerCase()] ?? null;
  return 'day';
};

/**
 * What one file holds: the calendar buckets of the clock (by unit) and the
 * relative times that are not clamped to a bucket ("-1 hour", "+3 days").
 */
export function calendarPairs(source) {
  const text = fixtureText(source);
  const buckets = new Set();
  for (const m of text.matchAll(BUCKET)) {
    const unit = bucketUnit(m.groups);
    if (unit && (RARE.has(unit) || unit === 'day')) buckets.add(unit);
  }
  const clamps = clampSpans(text);
  const relative = new Set();
  for (const m of text.matchAll(RELATIVE)) {
    if (clamps.some(([from, to]) => m.index >= from && m.index < to)) continue;
    const amount = (m.groups.a ?? m.groups.b ?? 'make_interval')
      .trim()
      .replace(/\s+/g, ' ')
      .toLowerCase();
    relative.add(`${m.groups.sign}${amount}`);
  }
  return { buckets: [...buckets].sort(), relative: [...relative].sort() };
}

function walk(root, dir) {
  let entries;
  try {
    entries = readdirSync(join(root, dir), { withFileTypes: true });
  } catch {
    return [];
  }
  return entries.flatMap((entry) => {
    const path = `${dir}/${entry.name}`;
    if (entry.isDirectory()) return SKIPPED_DIRS.has(entry.name) ? [] : walk(root, path);
    return SQL_BEARING.test(entry.name) && !OWN_FILES.has(path) ? [path] : [];
  });
}

/**
 * Every file in scope that holds a bucket beside an unclamped relative time:
 * { path: { buckets, relative } }. `rare` keeps the files with a week, month,
 * quarter or year bucket (what the law judges); otherwise the day-only ones.
 */
export function scanTree(
  root,
  { rare = true, read = (path) => readFileSync(join(root, path), 'utf8') } = {}
) {
  const found = {};
  for (const dir of SCOPE) {
    for (const path of walk(root, dir)) {
      const source = read(path);
      if (!/now\(\)|current_date|current_timestamp|_timestamp\(\)/i.test(source)) continue;
      const pair = calendarPairs(source);
      if (!pair.buckets.length || !pair.relative.length) continue;
      const isRare = pair.buckets.some((unit) => RARE.has(unit));
      if (isRare !== rare) continue;
      found[path] = rare
        ? { buckets: pair.buckets.filter((unit) => RARE.has(unit)), relative: pair.relative }
        : pair;
    }
  }
  return Object.fromEntries(Object.entries(found).sort(([a], [b]) => (a < b ? -1 : 1)));
}

/**
 * The tree against the register, as text; empty when they agree.
 *   found     scanTree(root)
 *   register  { reviewed: { path: { buckets, relative: [...] | "any", why } } }
 */
export function judge(found, register) {
  const problems = [];
  const reviewed = register?.reviewed ?? {};
  const same = (a, b) =>
    JSON.stringify([...(a ?? [])].sort()) === JSON.stringify([...(b ?? [])].sort());
  for (const [path, pair] of Object.entries(found)) {
    const entry = reviewed[path];
    if (!entry) {
      problems.push(
        `${path}: a ${pair.buckets.join('/')} bucket of the clock beside a relative time (${pair.relative.join(', ')}). ` +
          'If the two must agree, clamp the relative time to the bucket with greatest(..., date_trunc(...)) and read the clock once (one transaction). ' +
          'If they are unrelated, say why in scripts/ci/fixture-calendar-pairs.json.'
      );
      continue;
    }
    // "any": the file's bucket is read only to step around its own boundary, so no relative time in it can be wrong by it.
    const any = entry.relative === 'any';
    const listed = any ? pair.relative : (entry.relative ?? []);
    const added = pair.relative.filter((r) => !listed.includes(r));
    if (added.length) {
      problems.push(
        `${path}: a new relative time (${added.join(', ')}) beside its ${pair.buckets.join('/')} bucket of the clock. ` +
          "Clamp it to the bucket if the two must agree; otherwise add it to the file's entry in scripts/ci/fixture-calendar-pairs.json with the reason."
      );
    }
    const newUnits = pair.buckets.filter((u) => !(entry.buckets ?? []).includes(u));
    if (newUnits.length)
      problems.push(
        `${path}: a new ${newUnits.join('/')} bucket of the clock beside its relative times; read the file again and update its entry.`
      );
    if (
      !added.length &&
      !newUnits.length &&
      !(same(pair.relative, listed) && same(pair.buckets, entry.buckets))
    ) {
      problems.push(
        `${path}: its entry in scripts/ci/fixture-calendar-pairs.json lists more than the file holds; bring the entry down to what is there.`
      );
    }
    if (typeof entry.why !== 'string' || entry.why.trim().length < 40)
      problems.push(`${path}: its entry gives no reason a person can check.`);
  }
  for (const path of Object.keys(reviewed)) {
    if (!found[path])
      problems.push(
        `${path}: listed in scripts/ci/fixture-calendar-pairs.json but holds no such pair any more; remove the entry.`
      );
  }
  return problems;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = process.cwd();
  const days = process.argv.includes('--days');
  const found = scanTree(root, { rare: !days });
  if (days) {
    for (const [path, pair] of Object.entries(found))
      console.log(`${path}\t${pair.relative.join(', ')}`);
    console.log(
      `${Object.keys(found).length} files hold a day bucket of the clock beside a relative time (not judged).`
    );
  } else {
    const register = JSON.parse(
      readFileSync(join(root, 'scripts/ci/fixture-calendar-pairs.json'), 'utf8')
    );
    const problems = judge(found, register);
    for (const problem of problems) console.error(`::error::${problem}`);
    console.log(
      `${Object.keys(found).length} files hold a week, month, quarter or year bucket of the clock beside a relative time; ${problems.length} not accounted for.`
    );
    process.exitCode = problems.length ? 1 : 0;
  }
}
