/**
 * ===========================================================================
 *  LAW: A BROWSER ROLE NEVER HOLDS EXECUTE ON AN OWNER-RIGHTS TRIGGER
 *       FUNCTION (2026-12-14)
 * ===========================================================================
 *
 * WHAT HAPPENED. Supabase's security advisor on production (2026-12-14) still
 * listed twenty SECURITY DEFINER functions in public that return `trigger`
 * and were granted to `authenticated` by name. The 2026-12-10 review
 * (docs/audits/2026-12-10-security-definer-inventory.md) kept them as hygiene
 * only: PostgreSQL refuses to run a trigger function outside a trigger, so the
 * grant was never usable. It was also never needed, because a trigger fires
 * without checking EXECUTE on its function. Twenty warnings for nothing.
 *
 * THE FIX, which this pins: 20261214214228 revokes EXECUTE from PUBLIC, anon
 * and authenticated on exactly those twenty signatures, keeps service_role as
 * it was, and refuses to commit if a browser role can still execute one or a
 * listed signature stopped returning `trigger`. Proved on a real PostgreSQL 16
 * by tests/sql/browser-roles-lose-definer-triggers/run.sh, including that a
 * signed-in insert still fires the closed AFTER trigger and a closed BEFORE
 * trigger still refuses what it guards.
 *
 * WHY IT KEEPS HAPPENING, AND THE RULE. Supabase's default privileges grant
 * EXECUTE on every new function in public to anon and authenticated. So any
 * migration that creates an owner-rights trigger function in public must
 * close it in the same file:
 *   REVOKE EXECUTE ON FUNCTION public.<name>() FROM PUBLIC, anon, authenticated;
 * (service_role keeps its own grant). That costs one line and the trigger
 * keeps working. A later migration that grants one back fails here too.
 */
import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const ROOT = process.cwd();
const DIR = resolve(ROOT, 'supabase/migrations');
const FILE = '20261214214228_browser_roles_lose_definer_trigger_functions.sql';
const PROOF = resolve(ROOT, 'tests/sql/browser-roles-lose-definer-triggers/run.sh');

const read = (f: string) => readFileSync(resolve(DIR, f), 'utf8');
/** Line comments out: the rules live in statements. */
const code = (sql: string) => sql.replace(/--[^\n]*/g, (m) => ' '.repeat(m.length));
const squash = (s: string) => s.replace(/\s+/g, ' ');

const ALL = readdirSync(DIR)
  .filter((f) => /^\d{14}_.*\.sql$/.test(f))
  .sort();
const laterThan = (f: string) => ALL.filter((x) => x > f);

const raw = read(FILE);
const SIGS = [...raw.matchAll(/^ {4}'(public\.[a-z0-9_]+\(\))',?$/gm)].map((m) => m[1]);
const NAMES = SIGS.map((s) => s.slice('public.'.length, s.indexOf('(')));

/**
 * Every owner-rights trigger function a file creates in public: the name of
 * each `CREATE [OR REPLACE] FUNCTION` whose header says RETURNS trigger and
 * whose header or trailing clauses say SECURITY DEFINER.
 */
export function definerTriggersCreatedIn(sqlText: string): string[] {
  const sql = code(sqlText);
  const out: string[] = [];
  const head =
    /CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+(?:"?([a-z0-9_]+)"?\.)?"?([a-z0-9_]+)"?\s*\(/gi;
  for (const m of sql.matchAll(head)) {
    const schema = (m[1] ?? 'public').toLowerCase();
    if (schema !== 'public') continue;
    const from = m.index! + m[0].length;
    const open = /\$([a-z0-9_]*)\$/i.exec(sql.slice(from));
    if (!open) continue;
    const bodyStart = from + open.index;
    const header = sql.slice(m.index!, bodyStart);
    const tag = open[0];
    const bodyEnd = sql.indexOf(tag, bodyStart + tag.length);
    if (bodyEnd < 0) continue;
    const stmtEnd = sql.indexOf(';', bodyEnd + tag.length);
    const tail = sql.slice(bodyEnd + tag.length, stmtEnd < 0 ? undefined : stmtEnd);
    if (!/\bRETURNS\s+trigger\b/i.test(header)) continue;
    if (!/\bSECURITY\s+DEFINER\b/i.test(header + ' ' + tail)) continue;
    out.push(m[2].toLowerCase());
  }
  return [...new Set(out)];
}

/** True when the file revokes EXECUTE on `name` from authenticated (and so from the browser). */
export function closesForBrowser(sqlText: string, name: string): boolean {
  const sql = squash(code(sqlText));
  const re = new RegExp(
    `REVOKE\\s+(?:EXECUTE|ALL(?:\\s+PRIVILEGES)?)\\s+ON\\s+(?:FUNCTION|ROUTINE)\\s+[^;]*\\b${name}\\s*\\([^;]*\\bFROM\\b[^;]*\\bauthenticated\\b[^;]*;`,
    'i'
  );
  return re.test(sql);
}

describe('a browser role never holds EXECUTE on an owner-rights trigger function', () => {
  const M = squash(code(raw));

  it('lists exactly 20 sorted, distinct, no-argument public signatures', () => {
    expect(SIGS).toHaveLength(20);
    expect(new Set(SIGS).size).toBe(20);
    expect([...SIGS].sort()).toEqual(SIGS);
  });

  it('is one ordinary short transaction that changes privileges only', () => {
    expect(M.match(/\bBEGIN;/g)).toHaveLength(1);
    expect(M.match(/\bCOMMIT;/g)).toHaveLength(1);
    expect(M).toContain("SET LOCAL lock_timeout = '2s';");
    expect(M).toContain("SET LOCAL statement_timeout = '5s';");
    expect(raw).not.toMatch(/^-- @install-window:/m);
    expect(M).not.toMatch(/\bCREATE\s+(OR\s+REPLACE\s+)?FUNCTION\b/i);
    expect(M).not.toMatch(/\bGRANT EXECUTE ON FUNCTION %s TO (anon|authenticated|PUBLIC)/i);
  });

  it('revokes from every browser role, refuses a leftover grant or a non-trigger, keeps service_role', () => {
    expect(M).toContain('to_regprocedure(v_sig)');
    expect(M).toContain(
      "EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC, anon, authenticated', v_fn);"
    );
    expect(M).toContain("v_service := has_function_privilege('service_role', v_fn, 'EXECUTE');");
    expect(M).toContain("EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', v_fn);");
    expect(M).toMatch(/RAISE EXCEPTION 'DEFINER_TRIGGER_STILL_BROWSER_EXECUTABLE: %'/);
    expect(M).toMatch(/RAISE EXCEPTION 'DEFINER_TRIGGER_SERVICE_ROLE_CHANGED: %'/);
    expect(M).toMatch(/RAISE EXCEPTION 'DEFINER_TRIGGER_LIST_DRIFT: % no longer returns trigger'/);
    expect(M).toContain("<> 'trigger'::regtype");
  });

  it('the rule reader finds a definer trigger function and its revoke', () => {
    const sample = `
      CREATE OR REPLACE FUNCTION public.trg_sample() RETURNS trigger
        LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $f$ BEGIN RETURN NEW; END $f$;
      CREATE FUNCTION trg_tail() RETURNS TRIGGER AS $$ BEGIN RETURN NEW; END $$ LANGUAGE plpgsql SECURITY DEFINER;
      CREATE FUNCTION public.trg_invoker() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NEW; END $$;
      CREATE FUNCTION smarter_private.trg_private() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER AS $$ BEGIN RETURN NEW; END $$;
      CREATE FUNCTION public.fn_reader() RETURNS integer LANGUAGE sql SECURITY DEFINER AS $$ SELECT 1 $$;
      REVOKE EXECUTE ON FUNCTION public.trg_sample() FROM PUBLIC, anon, authenticated;`;
    expect(definerTriggersCreatedIn(sample).sort()).toEqual(['trg_sample', 'trg_tail']);
    expect(closesForBrowser(sample, 'trg_sample')).toBe(true);
    expect(closesForBrowser(sample, 'trg_tail')).toBe(false);
  });

  it('every later migration that creates an owner-rights trigger function in public closes it in the same file', () => {
    const offenders: string[] = [];
    for (const f of laterThan(FILE)) {
      const sql = read(f);
      for (const name of definerTriggersCreatedIn(sql)) {
        if (!closesForBrowser(sql, name)) {
          offenders.push(
            `${f}: creates SECURITY DEFINER trigger function public.${name} without ` +
              `"REVOKE EXECUTE ON FUNCTION public.${name}() FROM PUBLIC, anon, authenticated;" in the same file`
          );
        }
      }
    }
    expect(offenders).toEqual([]);
  });

  it('no later migration grants one of the twenty back to a browser role', () => {
    const offenders: string[] = [];
    const listed = new Set(NAMES);
    for (const f of laterThan(FILE)) {
      const sql = squash(code(read(f)));
      if (
        /GRANT\s+(?:EXECUTE|ALL)[^;]*\bON\s+ALL\s+FUNCTIONS\s+IN\s+SCHEMA\s+public\b[^;]*\bTO\b[^;]*\b(anon|authenticated|PUBLIC)\b/i.test(
          sql
        )
      ) {
        offenders.push(`${f}: grants every public function to a browser role`);
      }
      for (const m of sql.matchAll(
        /GRANT\s+(?:EXECUTE|ALL(?:\s+PRIVILEGES)?)\s+ON\s+(?:FUNCTION|ROUTINE)\s+([^;]*?)\s+TO\s+([^;]*);/gi
      )) {
        if (!/\b(anon|authenticated|PUBLIC)\b/i.test(m[2])) continue;
        for (const fn of m[1].matchAll(/(?:public\.)?"?([a-z0-9_]+)"?\s*\(/gi)) {
          if (listed.has(fn[1].toLowerCase()))
            offenders.push(`${f}: grants ${fn[1]} to ${m[2].trim()}`);
        }
      }
    }
    expect(offenders).toEqual([]);
  });

  it('the native proof exists, installs this file and fires a closed trigger as a signed-in caller', () => {
    const run = readFileSync(PROOF, 'utf8');
    expect(run).toContain(FILE);
    expect(run).toContain('browser roles closed on 2 definer trigger functions, 18 not present');
    expect(run).toContain('SET ROLE authenticated; INSERT INTO public.follows');
  });
});
