#!/usr/bin/env node
// scripts/ops/horse-trial-exposed-hands.mjs
// THE EXPOSED-HANDS LIST OF THE OPTION TRIALS, AND THE FILTER A GRADE JOB RUNS OVER ITS OWN PULL (2026-12-26, PLO
// lead-27 worker trialsafe31; pure part and the why: horse-trial-exposed-hands-lib.mjs). It never opens a database:
// the three SELECTs it prints are run through the lane's read-only door and their output is handed back as files.
//
//   node horse-trial-exposed-hands.mjs sql --from <ISO UTC> --to <ISO UTC> --which trials|trips|hands
//       prints ONE SELECT (one JSON array). Run `hands` in spans of at most a day.
//   node horse-trial-exposed-hands.mjs build --scope reach|whole-arm --trials <file> --hands <file>[,<file>...]
//       [--trips <file>] --out <exposed.json> [--built-at <ISO UTC>]
//       writes the list. --scope is named, never defaulted (the library says which job may take `reach`). The same hand
//       in two files is read once. Exit 3 and NO file when a receipt contradicts the recomputed arm or a hand of the
//       trial's game and time has no table id or hand number.
//   node horse-trial-exposed-hands.mjs filter --exposed <exposed.json> [--key <path>] [--in-place | --out-dir <dir>] <file>...
//       drops every exposed hand from each file (a JSON array, {"hands": [...]} or JSON lines; .gz kept .gz) and prints
//       the counts. Default is a dry run (counts only). A record with no readable hand id stops the run (exit 4).
//   node horse-trial-exposed-hands.mjs check --exposed <exposed.json> [--key <path>] <file>...
//       exit 0 when no file holds an exposed hand, 5 when one does (a job's own last check before it reads a verdict).
// Exit 64 usage, 2 an input cannot be read.
import { gunzipSync, gzipSync } from 'node:zlib';
import { mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  EXPOSED_SCOPES,
  exposedHands,
  exposedSql,
  filterRecords,
  readExposed,
} from './horse-trial-exposed-hands-lib.mjs';

/** a file this tool holds whole; a larger job file is filtered by the replay itself (--trial-hands) */
const WHOLE_FILE_MAX = 400 * 1024 * 1024;

function usage(msg) {
  if (msg) console.error(`horse-trial-exposed-hands: ${msg}`);
  console.error(
    'usage: horse-trial-exposed-hands.mjs sql|build|filter|check ... (see the file header)'
  );
  return 64;
}

function parseArgs(argv, valued, flags) {
  const opts = {};
  const rest = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) rest.push(a);
    else if (flags.includes(a.slice(2))) opts[a.slice(2)] = true;
    else if (valued.includes(a.slice(2))) {
      if (i + 1 >= argv.length) throw new Error(`${a} needs a value`);
      opts[a.slice(2)] = argv[++i];
    } else throw new Error(`unknown argument ${a}`);
  }
  return { opts, rest };
}

const readText = (file) => {
  if (statSync(file).size > WHOLE_FILE_MAX)
    throw new Error(
      `${file} is over ${WHOLE_FILE_MAX} bytes: filter a job of that size in the replay (--trial-hands)`
    );
  const raw = readFileSync(file);
  return (file.endsWith('.gz') ? gunzipSync(raw) : raw).toString('utf8');
};
const readJson = (file) => JSON.parse(readText(file));

/**
 * One job file as records, and how to write the kept ones back in the same shape. In a JSON-lines file a line that is
 * not an object (psql prints `SET` before the rows of a script that sets a timeout) is no hand: it is kept as it is.
 */
export function recordsOf(file) {
  const text = readText(file);
  const lines = /\.(jsonl|ndjson)(\.gz)?$/.test(file);
  if (lines) {
    const entries = text
      .split('\n')
      .filter((l) => l.trim())
      .map((raw) => ({ raw, rec: raw.trimStart().startsWith('{') ? JSON.parse(raw) : null }));
    return {
      records: entries.filter((e) => e.rec !== null).map((e) => e.rec),
      write: (kept) => {
        const keep = new Set(kept);
        const out = entries.filter((e) => e.rec === null || keep.has(e.rec)).map((e) => e.raw);
        return out.join('\n') + (out.length ? '\n' : '');
      },
    };
  }
  // an empty pull (a queue with nothing in it) holds no hand: it is left as it is
  if (!text.trim()) return { records: [], write: () => text };
  const v = JSON.parse(text);
  if (Array.isArray(v)) return { records: v, write: (kept) => JSON.stringify(kept) };
  if (v && typeof v === 'object' && Array.isArray(v.hands))
    return { records: v.hands, write: (kept) => JSON.stringify({ ...v, hands: kept }) };
  throw new Error(`${file}: neither a JSON array, {"hands": [...]} nor JSON lines`);
}

export function main(argv) {
  const [cmd, ...tail] = argv;
  try {
    if (cmd === 'sql') {
      const { opts } = parseArgs(tail, ['from', 'to', 'which'], []);
      if (!opts.from || !opts.to || !['trials', 'trips', 'hands'].includes(opts.which))
        return usage('sql needs --from, --to and --which trials|trips|hands');
      console.log(exposedSql(opts.from, opts.to)[opts.which]);
      return 0;
    }
    if (cmd === 'build') {
      const { opts } = parseArgs(
        tail,
        ['trials', 'hands', 'trips', 'out', 'built-at', 'scope'],
        []
      );
      if (!opts.trials || !opts.hands || !opts.out || !opts.scope)
        return usage('build needs --scope reach|whole-arm, --trials, --hands and --out');
      if (!EXPOSED_SCOPES.includes(opts.scope))
        return usage(`--scope is ${EXPOSED_SCOPES.join(' or ')}, not ${opts.scope}`);
      const builtAt = opts['built-at'] ? Date.parse(opts['built-at']) : Date.now();
      if (!Number.isFinite(builtAt)) return usage('--built-at is not an instant');
      const hands = opts.hands.split(',').flatMap((f) => readJson(f));
      const r = exposedHands(
        readJson(opts.trials),
        hands,
        opts.trips ? readJson(opts.trips) : [],
        builtAt,
        opts.scope
      );
      console.log(
        `scope ${opts.scope}; trials ${r.exposed.trials.length}; hands read ${r.counts.hands} (${r.counts.duplicates} given twice, read once); in a trial's scope ${r.counts.inScope}; exposed ${r.counts.exposed} ${JSON.stringify(r.counts.byState)}`
      );
      if (r.contradictions.length || r.unkeyed.length) {
        if (r.contradictions.length)
          console.error(
            `REFUSED: ${r.contradictions.length} receipt(s) disagree with the recomputed arm (first: ${JSON.stringify(r.contradictions[0])}). No list written.`
          );
        if (r.unkeyed.length)
          console.error(
            `REFUSED: ${r.unkeyed.length} hand(s) of the trial's game and time have no table id or hand number, so their arm cannot be computed (first: ${JSON.stringify(r.unkeyed[0])}). No list written.`
          );
        return 3;
      }
      writeFileSync(`${opts.out}.tmp`, JSON.stringify(r.exposed));
      renameSync(`${opts.out}.tmp`, opts.out);
      console.log(`written ${opts.out}`);
      return 0;
    }
    if (cmd === 'filter' || cmd === 'check') {
      const { opts, rest } = parseArgs(
        tail,
        ['exposed', 'key', 'out-dir'],
        cmd === 'filter' ? ['in-place'] : []
      );
      if (!opts.exposed || rest.length === 0)
        return usage(`${cmd} needs --exposed and at least one file`);
      if (opts['in-place'] && opts['out-dir'])
        return usage('--in-place and --out-dir are one or the other');
      const exposed = readExposed(readJson(opts.exposed));
      let total = 0;
      let dropped = 0;
      for (const file of rest) {
        const { records, write } = recordsOf(file);
        let r;
        try {
          r = filterRecords(records, exposed, opts.key);
        } catch (e) {
          console.error(`${file}: ${e.message}`);
          return 4;
        }
        total += records.length;
        dropped += r.dropped;
        console.log(`${file}: ${records.length} hands, ${r.dropped} exposed`);
        if (cmd === 'filter' && (opts['in-place'] || opts['out-dir'])) {
          const text = write(r.kept);
          const to = opts['out-dir'] ? join(opts['out-dir'], basename(file)) : file;
          if (opts['out-dir']) mkdirSync(opts['out-dir'], { recursive: true });
          writeFileSync(`${to}.tmp`, to.endsWith('.gz') ? gzipSync(text) : text);
          renameSync(`${to}.tmp`, to);
        }
      }
      const wrote = cmd === 'filter' && (opts['in-place'] || opts['out-dir']);
      console.log(
        `${cmd === 'check' ? 'CHECK' : wrote ? 'FILTERED' : 'DRY RUN'}: ${total} hands in ${rest.length} file(s), ${dropped} exposed to a trial${wrote ? ' and dropped' : ''}`
      );
      return cmd === 'check' && dropped > 0 ? 5 : 0;
    }
    return usage(cmd ? `unknown command ${cmd}` : undefined);
  } catch (e) {
    console.error(`horse-trial-exposed-hands: ${e.message}`);
    return /needs a value|unknown argument/.test(e.message) ? 64 : 2;
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href)
  process.exit(main(process.argv.slice(2)));
