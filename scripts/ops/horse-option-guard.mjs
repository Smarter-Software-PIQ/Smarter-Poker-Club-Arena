#!/usr/bin/env node
/**
 * Option guard CLI (read-only). For every Horse option switched ON in the last 14 days and still on:
 * the decisions it changed against people (its own live receipts joined to ca_hand_facts), their value
 * from the changed decision on, with and without the top person, and a verdict OK / WATCH /
 * ROLLBACK-FLAG by the lane rule (2 SE below zero over >= 30 changed decisions). Options that are not
 * OK, or whose changes this layer cannot value, are named for the replay layer
 * (scripts/ops/horse-option-guard-replay.sh); --replay <guard.json> adds its results. It never changes
 * a switch. Method: horse-option-guard-lib.mjs and docs/ops/horse-exploit-alarm-and-option-guard.md.
 *
 * Usage: node scripts/ops/horse-option-guard.mjs [--until ISO] [--days 14] [--json] [--sql]
 *          [--near-only] [--from-json file] [--replay guard.json ...] [--supabase-workdir dir]
 * Exit 0 no option WATCH or ROLLBACK-FLAG, 1 one is, 64 bad arguments, 70 a failed read.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { queryReadOnly } from './horse-exploit-report.mjs';
import {
  GUARD_DAYS,
  buildGuardSql,
  formatGuardText,
  guardReport,
} from './horse-option-guard-lib.mjs';

const EXIT_USAGE = 64;
const EXIT_FAILED = 70;
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/;
export const hashKey = (id) => createHash('md5').update(String(id)).digest('hex').slice(0, 10);

export function parseArgs(argv) {
  const o = {
    until: null,
    days: GUARD_DAYS,
    json: false,
    sql: false,
    nearOnly: false,
    fromJson: null,
    replay: [],
    supabaseWorkdir: null,
  };
  const args = Array.isArray(argv) ? argv : [];
  const need = (i, n) => {
    if (args[i] === undefined) throw new Error(`${n} requires a value`);
    return args[i];
  };
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--json') o.json = true;
    else if (a === '--sql') o.sql = true;
    else if (a === '--near-only') o.nearOnly = true;
    else if (a === '--until') {
      const v = need(++i, a);
      if (!ISO.test(v)) throw new Error('--until needs an ISO instant with a zone');
      o.until = Date.parse(v);
    } else if (a === '--days') {
      const v = need(++i, a);
      if (!/^\d+$/.test(v) || +v < 1 || +v > 31) throw new Error('--days takes 1..31');
      o.days = +v;
    } else if (a === '--from-json') o.fromJson = need(++i, a);
    else if (a === '--replay') o.replay.push(need(++i, a));
    else if (a === '--supabase-workdir') o.supabaseWorkdir = need(++i, a);
    else if (a === '-h' || a === '--help') o.help = true;
    else throw new Error(`Unknown argument: ${a}`);
  }
  return o;
}

export function runCli(argv, deps = {}) {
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
    stdout(readFileSync(new URL(import.meta.url), 'utf8').split('*/')[0]);
    return 0;
  }
  try {
    const untilMs = o.until ?? (deps.now ? deps.now() : Date.now());
    const sql = buildGuardSql({ untilMs, days: o.days });
    if (o.sql) {
      stdout(sql);
      return 0;
    }
    let raw = o.fromJson
      ? JSON.parse(readFileSync(o.fromJson, 'utf8'))
      : (deps.query ?? queryReadOnly)(sql, { supabaseWorkdir: o.supabaseWorkdir });
    if (Array.isArray(raw)) raw = raw[0];
    if (raw && raw.guard) raw = typeof raw.guard === 'string' ? JSON.parse(raw.guard) : raw.guard;
    if (!raw || !Array.isArray(raw.options) || !Array.isArray(raw.hands))
      throw new Error('unexpected query output');
    const rows = guardReport(raw.hands, raw.options, hashKey);
    const replays = o.replay.map((f) => JSON.parse(readFileSync(f, 'utf8')));
    if (o.nearOnly) {
      for (const r of rows)
        if (r.nearFlag) stdout(`${r.option} ${new Date(r.onSince).toISOString()}`);
      return 0;
    }
    if (o.json)
      stdout(
        JSON.stringify(
          { untilMs, days: o.days, rows, replays: replays.map(({ decisions, ...r }) => r) },
          null,
          2
        )
      );
    else stdout(formatGuardText(rows, { untilMs, days: o.days, replays }));
    return rows.some((r) => r.verdict === 'WATCH' || r.verdict === 'ROLLBACK-FLAG') ? 1 : 0;
  } catch (e) {
    stderr(`Failed: ${e instanceof Error ? e.message : String(e)}`);
    return EXIT_FAILED;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  process.exitCode = runCli(process.argv.slice(2));
}
