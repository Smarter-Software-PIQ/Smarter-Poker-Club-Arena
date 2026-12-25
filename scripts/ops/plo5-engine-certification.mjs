#!/usr/bin/env node
/**
 * Five-card Omaha (PLO5) engine certification on a fresh sample collected after an engine cutover.
 * Read-only: the same queries, read-only session and statement timeout as scripts/ops/horse-exploit-report.mjs.
 * Method and verdicts: scripts/ops/plo5-engine-certification-lib.mjs and docs/ops/plo5-engine-certification.md.
 *
 *   node scripts/ops/plo5-engine-certification.mjs --since <cutover ISO> [--until <ISO>] [--min-decisions 50]
 *        [--json] [--sql] [--from-json <saved exploit report or raw document>] [--supabase-workdir <dir>]
 *
 * Exit 0 CERTIFIED, 1 NOT CERTIFIED, 2 INCONCLUSIVE (too few decisions; never a guess), 64 usage, 70 failed read.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { queryReadOnly, readAll } from './horse-exploit-report.mjs';
import {
  EXIT_FAILED,
  EXIT_USAGE,
  buildCellsSql,
  buildPlanSql,
  parseInstant,
} from './horse-exploit-report-lib.mjs';
import {
  VERDICT_EXIT,
  certificationPlan,
  certifyRaw,
  checkMinDecisions,
  formatCertification,
} from './plo5-engine-certification-lib.mjs';

export const USAGE = `Usage: node scripts/ops/plo5-engine-certification.mjs --since <cutover ISO> [options]

Certify the five-card Omaha (PLO5) Horses on decisions recorded AFTER an engine cutover only.

  --since <ISO>            The cutover instant the fresh window starts at (required), e.g. 2026-12-18T07:00:00Z
  --until <ISO>            End of the window (default now)
  --min-decisions <n>      Decisions each decisive cell needs (default 50; may be raised, never lowered)
  --json                   Print the verdict as JSON
  --sql                    Print the read-only SQL and exit
  --from-json <file>       Grade a saved exploit report (--json) or raw query document instead of querying
  --supabase-workdir <dir> Override the linked Supabase workdir

Exit 0 CERTIFIED, 1 NOT CERTIFIED, 2 INCONCLUSIVE, ${EXIT_USAGE} usage, ${EXIT_FAILED} failed read.
`;

export function parseArgs(argv) {
  const o = {
    since: null,
    until: null,
    min: null,
    json: false,
    sql: false,
    fromJson: null,
    workdir: null,
  };
  const args = Array.isArray(argv) ? argv : [];
  const need = (i, n) => {
    if (args[i] === undefined) throw new Error(`${n} requires a value`);
    return args[i];
  };
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--since') o.since = parseInstant(a, need(++i, a));
    else if (a === '--until') o.until = parseInstant(a, need(++i, a));
    else if (a === '--min-decisions') o.min = need(++i, a);
    else if (a === '--json') o.json = true;
    else if (a === '--sql') o.sql = true;
    else if (a === '--from-json') o.fromJson = need(++i, a);
    else if (a === '--supabase-workdir') o.workdir = need(++i, a);
    else if (a === '-h' || a === '--help') o.help = true;
    else throw new Error(`Unknown argument: ${a}`);
  }
  return o;
}

export function runCli(argv, deps = {}) {
  const stdout = deps.stdout ?? ((s) => process.stdout.write(`${s}\n`));
  const stderr = deps.stderr ?? ((s) => process.stderr.write(`${s}\n`));
  const nowMs = deps.now ? deps.now() : Date.now();
  let o;
  let plan;
  let minDecisions;
  try {
    o = parseArgs(argv);
    if (o.help) {
      stdout(USAGE);
      return 0;
    }
    plan = certificationPlan({ sinceMs: o.since, untilMs: o.until }, nowMs);
    minDecisions = checkMinDecisions(o.min);
  } catch (err) {
    stderr(`Error: ${err instanceof Error ? err.message : String(err)}\n\n${USAGE}`);
    return EXIT_USAGE;
  }
  try {
    if (o.sql) {
      stdout(`${buildPlanSql(plan)}\n`);
      for (const part of plan.parts) stdout(`${buildCellsSql(plan, part, 1)}\n`);
      return 0;
    }
    const raw = o.fromJson
      ? JSON.parse(readFileSync(o.fromJson, 'utf8'))
      : readAll(plan, {
          query: (sql) => (deps.query ?? queryReadOnly)(sql, { supabaseWorkdir: o.workdir }),
          log: deps.log ?? ((s) => stderr(s)),
        });
    const result = certifyRaw(raw, plan, { minDecisions, windowOpen: o.until === null });
    stdout(o.json ? JSON.stringify(result, null, 2) : formatCertification(result));
    return VERDICT_EXIT[result.verdict];
  } catch (err) {
    stderr(`Failed: ${err instanceof Error ? err.message : String(err)}`);
    return EXIT_FAILED;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  process.exitCode = runCli(process.argv.slice(2));
}
