/**
 * AN INTERACTIVE DOOR OR COMMANDER RPC IS NOT AN UNRUN CHECK (2026-12-12)
 *
 * Root cause (drift 5725b8a4-1376-4f5c-8f1b-692c28bf294d, 2026-12-12 06:18Z):
 *   On 2026-12-11, Club Commander installed `commander_floor_sandbox_audit(p_venue)`
 *   (20261211203500) and Club Arena installed operator UI doors
 *   `fn_ca_integrity_review_queue` and `fn_ca_integrity_escalate_pair`
 *   (20261211150730 + 20261211232145, both gated on fn_caller_session_is_live()).
 *   None of the three is a Club Arena fleet-wide sweep check, yet
 *   `fn_ca_orphaned_checks()` flagged all three because:
 *     1. `commander_` (Club Commander) was missing alongside `trivia_` / `pnm_`.
 *     2. Interactive RPC doors gated on `fn_caller_session_is_live()` raise
 *        SESSION_REVOKED (28000) under pg_cron and can never run as sweeps.
 *     3. No build-time CI law checked newly added migration functions against
 *        `fn_ca_orphaned_checks()` before merge.
 *
 * This law enforces:
 *   1. The newest `fn_ca_orphaned_checks()` carries both structural exclusions
 *      while keeping every older rule verbatim and staying service_role only.
 *   2. Explicit audit-trail exemptions exist for all three functions.
 *   3. Every function defined in `supabase/migrations/` from 20261211000000
 *      onward that matches `fn_ca_orphaned_checks()` must be scheduled in
 *      cron.schedule, called by another SQL function (or conservation sweep),
 *      or exempted in `ca_check_sweep_exemptions` - failing CI before merge
 *      if a new check is left unscheduled and unexempted.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const DIR = join(__dirname, '..', 'supabase', 'migrations');
const files = readdirSync(DIR)
  .filter((f) => /^\d{14}_.+\.sql$/.test(f))
  .sort();
const ROOT = files.find((f) =>
  f.endsWith('_interactive_doors_and_commander_rpcs_are_not_unrun_checks.sql')
);

const DETECTOR = /CREATE\s+OR\s+REPLACE\s+FUNCTION\s+public\.fn_ca_orphaned_checks\(\)/;
const COMMANDER_PREFIX_RULE = "AND p.proname !~ '^commander_'";
const LIVE_SESSION_PRIV_RULE = "has_function_privilege('authenticated', p.oid, 'EXECUTE')";
const LIVE_SESSION_CALL_RULE = "p.prosrc ~ 'fn_caller_session_is_live\\s*\\('";

const RECENT_FROM = '20261211000000';
const CALLER_WINDOW_FROM = '20261201000000';

function newestDefining(needle: RegExp): string {
  let found = '';
  for (const f of files) {
    if (f < RECENT_FROM) continue;
    const sql = readFileSync(join(DIR, f), 'utf8');
    if (needle.test(sql)) found = sql;
  }
  return found;
}

interface ParsedFn {
  name: string;
  args: string;
  ret: string;
  body: string;
  file: string;
}

function extractPublicFunctions(sql: string, file: string): ParsedFn[] {
  const out: ParsedFn[] = [];
  const headerRe = /CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+(?:public\.)?([a-z0-9_]+)\s*\(/gi;
  const asRe = /\bAS\s+(\$[A-Za-z0-9_]*\$)/gi;
  let m: RegExpExecArray | null;
  while ((m = headerRe.exec(sql)) !== null) {
    const name = m[1].toLowerCase();
    let i = headerRe.lastIndex;
    let depth = 1;
    while (i < sql.length && depth > 0) {
      if (sql[i] === '(') depth++;
      else if (sql[i] === ')') depth--;
      i++;
    }
    const args = sql.slice(headerRe.lastIndex, i - 1);
    asRe.lastIndex = i;
    const am = asRe.exec(sql);
    const nextSemi = sql.indexOf(';', i);
    if (!am || (nextSemi >= 0 && nextSemi < am.index)) {
      headerRe.lastIndex = i;
      continue;
    }
    const ret = sql.slice(i, am.index);
    const tag = am[1];
    const bodyStart = am.index + am[0].length;
    const bodyEnd = sql.indexOf(tag, bodyStart);
    if (bodyEnd < 0) {
      headerRe.lastIndex = i;
      continue;
    }
    out.push({ name, args, ret, body: sql.slice(bodyStart, bodyEnd), file });
    headerRe.lastIndex = bodyEnd + tag.length;
  }
  return out;
}

function matchesOrphanCandidate(
  fn: Pick<ParsedFn, 'name' | 'args' | 'ret' | 'body'> & { authenticatedExecutable?: boolean }
): boolean {
  if (/\bRETURNS\s+trigger\b/i.test(fn.ret)) return false;
  if (!/(conservation|_check$|_audit$|_watch$|integrity)/.test(fn.name)) return false;
  if (fn.name.includes('selftest')) return false;
  if (/^(trivia_|pnm_)/.test(fn.name)) return false;
  if (/^commander_/.test(fn.name)) return false;
  if (!fn.name.startsWith('fn_') && /_v[0-9]+$/.test(fn.name)) return false;
  if (
    /\b(p_actor|p_op_id|p_operation|p_user|p_case_id|p_request_id|p_value|p_session_id)/.test(
      fn.args
    )
  )
    return false;
  if (fn.authenticatedExecutable && /fn_caller_session_is_live\s*\(/.test(fn.body)) return false;
  return true;
}

describe('an interactive door or commander RPC is not an unrun check (2026-12-12)', () => {
  it('ships as a pre-image pinned, post-image declared migration', () => {
    expect(ROOT).toBeDefined();
    const sql = readFileSync(join(DIR, ROOT as string), 'utf8');
    expect(sql).toContain(
      '-- @replaces-md5: public.fn_ca_orphaned_checks()=b1b9c861edafb4fcede097c9f00738e7'
    );
    expect(sql).toContain(
      "md5(pg_get_functiondef('public.fn_ca_orphaned_checks()'::regprocedure)) = '017f27b1667e17a378553ff7cc7b5b98'"
    );
    expect(sql).toContain(
      'REVOKE ALL ON FUNCTION public.fn_ca_orphaned_checks() FROM PUBLIC, anon, authenticated;'
    );
    expect(sql).toContain(
      'GRANT EXECUTE ON FUNCTION public.fn_ca_orphaned_checks() TO service_role;'
    );
  });

  it('the newest detector definition carries commander_ and live-session exclusions while preserving every older rule', () => {
    const sql = newestDefining(DETECTOR);
    expect(sql).toContain(COMMANDER_PREFIX_RULE);
    expect(sql).toContain(LIVE_SESSION_PRIV_RULE);
    expect(sql).toContain(LIVE_SESSION_CALL_RULE);
    expect(sql).toContain("p.proname ~ '(conservation|_check$|_audit$|_watch$|integrity)'");
    expect(sql).toContain("p.proname !~ '^(trivia_|pnm_)'");
    expect(sql).toContain("AND (p.proname LIKE 'fn\\_%' OR p.proname !~ '_v[0-9]+$')");
    expect(sql).toContain('p_session_id');
    expect(sql).toContain('fn_ca_conservation_sweep');
    expect(sql).toContain('public.ca_check_sweep_exemptions');
  });

  it('registers explicit exemptions for all three functions that opened drift 5725b8a4', () => {
    expect(ROOT).toBeDefined();
    const sql = readFileSync(join(DIR, ROOT as string), 'utf8');
    for (const fn of [
      'commander_floor_sandbox_audit',
      'fn_ca_integrity_review_queue',
      'fn_ca_integrity_escalate_pair',
    ]) {
      expect(sql).toContain(`'${fn}'`);
    }
    expect(sql).toContain('ON CONFLICT (proname) DO NOTHING');
  });

  it('excludes commander RPCs and live-session doors while keeping real unscheduled Club Arena checks monitored', () => {
    expect(
      matchesOrphanCandidate({
        name: 'commander_floor_sandbox_audit',
        args: 'p_venue integer',
        ret: 'RETURNS jsonb',
        body: 'SELECT 1;',
      })
    ).toBe(false);
    expect(
      matchesOrphanCandidate({
        name: 'commander_future_reconciliation_check',
        args: 'p_venue_id integer',
        ret: 'RETURNS jsonb',
        body: 'SELECT 1;',
      })
    ).toBe(false);
    expect(
      matchesOrphanCandidate({
        name: 'fn_ca_integrity_review_queue',
        args: 'p_club_id uuid, p_kind text',
        ret: 'RETURNS jsonb',
        body: 'IF NOT public.fn_caller_session_is_live() THEN RAISE EXCEPTION ...; END IF;',
        authenticatedExecutable: true,
      })
    ).toBe(false);
    // A service_role-only posture audit that inspects fn_caller_session_is_live MUST stay monitored!
    expect(
      matchesOrphanCandidate({
        name: 'fn_ca_session_gate_posture_audit',
        args: '',
        ret: 'RETURNS integer',
        body: "SELECT count(*) FROM pg_proc WHERE prosrc LIKE '%fn_caller_session_is_live%';",
        authenticatedExecutable: false,
      })
    ).toBe(true);
    // Real Club Arena unscheduled checks MUST stay candidates!
    expect(
      matchesOrphanCandidate({
        name: 'fn_ca_unscheduled_conservation_check',
        args: '',
        ret: 'RETURNS integer',
        body: 'SELECT 0;',
      })
    ).toBe(true);
    expect(
      matchesOrphanCandidate({
        name: 'fn_ca_new_integrity_watch',
        args: 'p_hours integer DEFAULT 24',
        ret: 'RETURNS integer',
        body: 'SELECT 0;',
      })
    ).toBe(true);
  });

  it('BUILD-TIME GUARD: no migration from 20261211 onward introduces an unscheduled, uncalled, unexempted check', () => {
    const exempt = new Set<string>();
    const cronSql: string[] = [];
    const latest = new Map<string, ParsedFn>();
    const dropped = new Set<string>();

    // Fast path: scan recent migrations (>= 20261201, ~314 files) first.
    for (const f of files) {
      if (f < CALLER_WINDOW_FROM) continue;
      const sql = readFileSync(join(DIR, f), 'utf8');
      if (sql.includes('ca_check_sweep_exemptions')) {
        const idx = sql.indexOf('ca_check_sweep_exemptions');
        for (const m of sql.slice(idx).matchAll(/\(\s*'([a-z0-9_]+)'\s*,/gi)) {
          exempt.add(m[1].toLowerCase());
        }
      }
      if (sql.includes('cron.schedule')) {
        cronSql.push(sql);
      }
      for (const m of sql.matchAll(/DROP\s+FUNCTION\s+(?:IF\s+EXISTS\s+)?public\.([a-z0-9_]+)/gi)) {
        dropped.add(m[1].toLowerCase());
      }
      for (const fn of extractPublicFunctions(sql, f)) {
        dropped.delete(fn.name);
        latest.set(fn.name, fn);
      }
    }

    const cronBlob = cronSql.join('\n');
    const allFns = [...latest.values()];
    const suspect: ParsedFn[] = [];

    for (const fn of allFns) {
      if (fn.file < RECENT_FROM) continue;
      if (dropped.has(fn.name)) continue;
      if (!matchesOrphanCandidate(fn)) continue;
      if (exempt.has(fn.name)) continue;
      if (cronBlob.includes(fn.name)) continue;
      if (allFns.some((other) => other.name !== fn.name && other.body.includes(fn.name))) continue;
      suspect.push(fn);
    }

    // Only if a recent function was not scheduled/called/exempted in recent
    // migrations, check earlier migrations (20260901..20261201) for a prior
    // cron schedule, caller, or exemption before flagging it.
    const unscheduled: string[] = [];
    if (suspect.length > 0) {
      const earlierCovered = new Set<string>();
      for (const f of files) {
        if (f < '20260901000000' || f >= CALLER_WINDOW_FROM) continue;
        const sql = readFileSync(join(DIR, f), 'utf8');
        for (const fn of suspect) {
          if (earlierCovered.has(fn.name)) continue;
          if (!sql.includes(fn.name)) continue;
          if (
            sql.includes('cron.schedule') ||
            sql.includes('ca_check_sweep_exemptions') ||
            sql.includes('fn_ca_conservation_sweep') ||
            /CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+public\./i.test(sql)
          ) {
            earlierCovered.add(fn.name);
          }
        }
      }
      for (const fn of suspect) {
        if (!earlierCovered.has(fn.name)) {
          unscheduled.push(`${fn.file}: public.${fn.name}(${fn.args.trim()})`);
        }
      }
    }

    expect(
      unscheduled,
      `Unscheduled/unexempted check functions would trip fn_ca_orphaned_checks_watch at 06:18 UTC. Schedule them, wire them into fn_ca_conservation_sweep, or exempt them with a reason in ca_check_sweep_exemptions:\n${unscheduled.join('\n')}`
    ).toEqual([]);
  });
});
