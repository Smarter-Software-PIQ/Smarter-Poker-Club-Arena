/**
 * ===========================================================================
 *  LAW: THE BROWSER ROLES STAY OFF THE 214 OWNER-RIGHTS FUNCTIONS NOTHING IN
 *       A BROWSER CALLS (2026-12-10)
 * ===========================================================================
 *
 * WHAT HAPPENED. The 2026-12-10 security swarm (lane W1-A) reviewed every
 * SECURITY DEFINER function in public that the Data API lets `anon` (34) or
 * `authenticated` (1,175) execute. 214 of them have no reader that runs as a
 * browser role: no quoted name or /rpc/ path in Club Arena, World Hub or
 * Commander source (runtime-built names included), no RLS / realtime /
 * storage policy, SECURITY INVOKER function, view, default or CHECK that calls
 * them, and they are not trigger functions. Ten of the 214 had no caller check
 * at all (for example fn_ca_club_user_reporting_scope answered any user's role
 * in any club, and ca_touch_member_fee_rollup let any signed-in account start
 * the member-fee rollup refresh). An owner-rights function a browser can call
 * but never needs is attack surface and nothing else.
 *
 * THE FIX, which this pins: 20261211013933 revokes EXECUTE from PUBLIC, anon
 * and authenticated on exactly those 214 signatures, refuses to commit if a
 * browser role can still execute one, and keeps service_role's privilege
 * exactly as it was. The per-function evidence is
 * docs/audits/2026-12-10-security-definer-inventory.md.
 *
 * HOW IT IS PINNED. The migration's list, its shape and its assertions must
 * stay; the inventory's REVOKE rows must name the same functions; NO LATER
 * migration may grant one of them back to anon, authenticated or PUBLIC; and
 * no Club Arena browser source may start calling one (a client that needs one
 * must reopen it deliberately, in a migration and in this list). Behaviour is
 * proved on a real PostgreSQL 16 by
 * tests/sql/security-definer-review-2026-12-10/run.sh.
 */
import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';

const ROOT = process.cwd();
const DIR = resolve(ROOT, 'supabase/migrations');
const FILE = '20261211013933_browser_roles_lose_unreferenced_security_definer_functions.sql';
const INVENTORY = resolve(ROOT, 'docs/audits/2026-12-10-security-definer-inventory.md');
const PROOF = resolve(ROOT, 'tests/sql/security-definer-review-2026-12-10/run.sh');

const read = (f: string) => readFileSync(resolve(DIR, f), 'utf8');
/** Line comments out: the rules live in statements. */
const code = (sql: string) => sql.replace(/--[^\n]*/g, (m) => ' '.repeat(m.length));
const squash = (s: string) => s.replace(/\s+/g, ' ');

const ALL = readdirSync(DIR)
  .filter((f) => /^\d{14}_.*\.sql$/.test(f))
  .sort();
const laterThan = (f: string) => ALL.filter((x) => x > f);

const raw = read(FILE);
const SIGS = [...raw.matchAll(/^ {4}'(public\.[a-z0-9_]+\([^']*\))',?$/gm)].map((m) => m[1]);
const nameOf = (sig: string) => sig.slice('public.'.length, sig.indexOf('('));
const NAMES = [...new Set(SIGS.map(nameOf))].sort();

function walk(dir: string, out: string[] = []): string[] {
  for (const e of readdirSync(dir)) {
    const p = join(dir, e);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.(ts|tsx|js|jsx|mjs)$/.test(e) && !/\.(test|spec)\./.test(e)) out.push(p);
  }
  return out;
}

describe('the browser roles stay off the unreferenced SECURITY DEFINER functions of 2026-12-10', () => {
  const M = squash(code(raw));

  it('lists exactly 214 sorted, distinct, schema-qualified signatures', () => {
    expect(SIGS).toHaveLength(214);
    expect(new Set(SIGS).size).toBe(214);
    expect([...SIGS].sort()).toEqual(SIGS);
    for (const s of SIGS) expect(s, s).toMatch(/^public\.[a-z0-9_]+\((?:[a-z0-9_ [\],]*)\)$/);
  });

  it('is one ordinary short transaction', () => {
    expect(M.match(/\bBEGIN;/g)).toHaveLength(1);
    expect(M.match(/\bCOMMIT;/g)).toHaveLength(1);
    expect(M).toContain("SET LOCAL lock_timeout = '2s';");
    expect(M).toContain("SET LOCAL statement_timeout = '5s';");
    expect(raw).not.toMatch(/^-- @install-window:/m);
    expect(M).not.toMatch(/\bGRANT EXECUTE ON FUNCTION %s TO (anon|authenticated|PUBLIC)/i);
  });

  it('revokes from every browser role, refuses a leftover grant and keeps service_role as it was', () => {
    expect(M).toContain("to_regprocedure(v_sig)");
    expect(M).toContain(
      "EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC, anon, authenticated', v_fn);"
    );
    expect(M).toContain("v_service := has_function_privilege('service_role', v_fn, 'EXECUTE');");
    expect(M).toContain("EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', v_fn);");
    expect(M).toMatch(/RAISE EXCEPTION 'SECDEF_STILL_BROWSER_EXECUTABLE: %'/);
    expect(M).toMatch(/RAISE EXCEPTION 'SECDEF_SERVICE_ROLE_CHANGED: %'/);
  });

  it('the inventory records the same functions as revoked', () => {
    const doc = readFileSync(INVENTORY, 'utf8');
    const revoked = [...doc.matchAll(/^\| `([a-z0-9_]+)\([^`]*\)` \|[^\n]*\| REVOKE anon\+authenticated \|/gm)]
      .map((m) => m[1]);
    expect(revoked).toHaveLength(214);
    expect([...new Set(revoked)].sort()).toEqual(NAMES);
  });

  it('no later migration grants one of them back to a browser role', () => {
    const offenders: string[] = [];
    const listed = new Set(NAMES);
    for (const f of laterThan(FILE)) {
      const sql = squash(code(read(f)));
      if (/GRANT\s+(?:EXECUTE|ALL)[^;]*\bON\s+ALL\s+FUNCTIONS\s+IN\s+SCHEMA\s+public\b[^;]*\bTO\b[^;]*\b(anon|authenticated|PUBLIC)\b/i.test(sql)) {
        offenders.push(`${f}: grants every public function to a browser role`);
      }
      for (const m of sql.matchAll(
        /GRANT\s+(?:EXECUTE|ALL(?:\s+PRIVILEGES)?)\s+ON\s+(?:FUNCTION|ROUTINE)\s+([^;]*?)\s+TO\s+([^;]*);/gi
      )) {
        if (!/\b(anon|authenticated|PUBLIC)\b/i.test(m[2])) continue;
        for (const fn of m[1].matchAll(/(?:public\.)?"?([a-z0-9_]+)"?\s*\(/gi)) {
          if (listed.has(fn[1].toLowerCase())) offenders.push(`${f}: grants ${fn[1]} to ${m[2].trim()}`);
        }
      }
    }
    expect(offenders).toEqual([]);
  });

  it('no Club Arena browser source calls one of them', () => {
    const listed = new Set(NAMES);
    const offenders: string[] = [];
    for (const p of walk(resolve(ROOT, 'src'))) {
      const s = readFileSync(p, 'utf8');
      for (const m of s.matchAll(/['"`]([a-z][a-z0-9_]{3,})['"`]|\/rpc\/([a-z][a-z0-9_]+)/g)) {
        const n = m[1] ?? m[2];
        if (listed.has(n)) offenders.push(`${p.slice(ROOT.length + 1)}: ${n}`);
      }
    }
    // A client that needs one of these reopens it on purpose: a migration that
    // grants it, and the name removed from 20261211013933's list here.
    expect(offenders).toEqual([]);
  });

  it('the native proof exists and installs this file', () => {
    const run = readFileSync(PROOF, 'utf8');
    expect(run).toContain(FILE);
    expect(run).toContain('browser roles closed on 4 definers, 210 not present');
  });
});
