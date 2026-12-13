/**
 * LAW (2026-12-12): a migration that grants a parameterless unscoped
 * SECURITY DEFINER function to browser roles (`anon` / `authenticated` /
 * default `PUBLIC`) must record a matching row in
 * `public.ca_browser_definer_allowlist` in the same migration (or revoke
 * browser EXECUTE).
 *
 * WHY THIS EXISTS:
 *   PR #13188 (migration 20261211141935) created parameterless SECURITY
 *   DEFINER `public.fn_ca_emergency_money_freeze_active()` and granted
 *   EXECUTE to `anon, authenticated, service_role` while updating only the
 *   repo-side JSON allowlists, forgetting the database table
 *   `public.ca_browser_definer_allowlist`. That turned `.github/workflows/telemetry-exposure.yml`
 *   red on every scheduled run until a follow-up migration inserted the row.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = resolve(__dirname, '..');
const MIGRATIONS_DIR = join(ROOT, 'supabase/migrations');

/** Enforce on every migration from 2026-12-12 forward (historical files are closed). */
const ENFORCE_FROM_VERSION = '20261212000000';

/**
 * Strip SQL line (`--`) and nested block comments while preserving single-quoted
 * and dollar-quoted string literals so regex scans never match prose comments.
 */
function stripSqlComments(sql: string): string {
  const s = String(sql);
  let out = '';
  let i = 0;
  let blockDepth = 0;
  while (i < s.length) {
    if (blockDepth > 0) {
      if (s[i] === '/' && s[i + 1] === '*') {
        blockDepth += 1;
        out += '  ';
        i += 2;
      } else if (s[i] === '*' && s[i + 1] === '/') {
        blockDepth -= 1;
        out += '  ';
        i += 2;
      } else {
        out += s[i] === '\n' ? '\n' : ' ';
        i += 1;
      }
      continue;
    }
    if (s[i] === "'") {
      out += s[i++];
      while (i < s.length) {
        out += s[i];
        if (s[i] === "'" && s[i + 1] === "'") {
          out += s[i + 1];
          i += 2;
          continue;
        }
        if (s[i++] === "'") break;
      }
      continue;
    }
    if (s[i] === '$') {
      const m = /^\$([A-Za-z_][A-Za-z0-9_]*)?\$/.exec(s.slice(i));
      if (m) {
        const tag = m[0];
        const end = s.indexOf(tag, i + tag.length);
        if (end !== -1) {
          out += s.slice(i, end + tag.length);
          i = end + tag.length;
          continue;
        }
      }
    }
    if (s[i] === '-' && s[i + 1] === '-') {
      while (i < s.length && s[i] !== '\n') {
        out += ' ';
        i += 1;
      }
      continue;
    }
    if (s[i] === '/' && s[i + 1] === '*') {
      blockDepth = 1;
      out += '  ';
      i += 2;
      continue;
    }
    out += s[i++];
  }
  return out;
}

export type BrowserDefinerFinding = {
  fnName: string;
  reason: string;
};

const CALLER_CHECK_RE =
  /\b(?:auth\.(?:uid|role|jwt)\s*\(|current_setting\s*\(\s*'request\.jwt|fn_caller_is_engine\s*\(|fn_caller_session_is_live\s*\(|fn_is_platform_admin\s*\()/i;

/**
 * Inspect a migration's SQL for parameterless unscoped `SECURITY DEFINER`
 * functions in `public` that remain browser-executable (`anon`, `authenticated`,
 * or default `PUBLIC`) without an `INSERT INTO public.ca_browser_definer_allowlist`
 * entry in the same migration.
 */
export function findUnallowlistedBrowserDefinerGrants(sql: string): BrowserDefinerFinding[] {
  const clean = stripSqlComments(sql);
  const findings: BrowserDefinerFinding[] = [];

  // Match CREATE [OR REPLACE] FUNCTION public.<name>() ... AS <tag>...<tag> ... ;
  const fnRe =
    /\bCREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+(?:public\.)?([a-z_][a-z0-9_]*)\s*\(\s*\)\s+RETURNS\s+([\s\S]*?)\bAS\s+(\$[A-Za-z0-9_]*\$)([\s\S]*?)\3([\s\S]*?);/gi;

  const allowlistedNames = new Set<string>();
  const allowInsertRe = /\bINSERT\s+INTO\s+(?:public\.)?ca_browser_definer_allowlist\b[\s\S]*?;/gi;
  for (const ins of clean.matchAll(allowInsertRe)) {
    for (const lit of ins[0].matchAll(/'([a-z_][a-z0-9_]*)'/gi)) {
      allowlistedNames.add(lit[1].toLowerCase());
    }
  }

  for (const m of clean.matchAll(fnRe)) {
    const fnName = m[1].toLowerCase();
    const header = m[2];
    const body = m[4];
    const trailer = m[5];

    if (/^\s*trigger\b/i.test(header)) continue;
    const attrs = `${header} ${trailer}`;
    if (!/\bSECURITY\s+DEFINER\b/i.test(attrs)) continue;
    if (CALLER_CHECK_RE.test(body)) continue;

    // Check grants and revokes for this exact parameterless signature.
    const esc = fnName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const grantBrowserRe = new RegExp(
      `\\bGRANT\\s+(?:ALL(?:\\s+PRIVILEGES)?|EXECUTE)\\s+ON\\s+FUNCTION\\s+(?:public\\.)?${esc}\\s*\\(\\s*\\)\\s+TO\\s+[^;]*\\b(?:anon|authenticated|public)\\b`,
      'i'
    );
    const revokePublicRe = new RegExp(
      `\\bREVOKE\\s+(?:ALL(?:\\s+PRIVILEGES)?|EXECUTE)\\s+ON\\s+FUNCTION\\s+(?:public\\.)?${esc}\\s*\\(\\s*\\)\\s+FROM\\s+[^;]*\\bpublic\\b`,
      'i'
    );
    const revokeAnonRe = new RegExp(
      `\\bREVOKE\\s+(?:ALL(?:\\s+PRIVILEGES)?|EXECUTE)\\s+ON\\s+FUNCTION\\s+(?:public\\.)?${esc}\\s*\\(\\s*\\)\\s+FROM\\s+[^;]*\\banon\\b`,
      'i'
    );
    const revokeAuthRe = new RegExp(
      `\\bREVOKE\\s+(?:ALL(?:\\s+PRIVILEGES)?|EXECUTE)\\s+ON\\s+FUNCTION\\s+(?:public\\.)?${esc}\\s*\\(\\s*\\)\\s+FROM\\s+[^;]*\\bauthenticated\\b`,
      'i'
    );

    const grantsBrowser = grantBrowserRe.test(clean);
    const revokesAllBrowser =
      revokePublicRe.test(clean) && revokeAnonRe.test(clean) && revokeAuthRe.test(clean);

    // Postgres grants EXECUTE to PUBLIC by default on every new function.
    const browserReachable = grantsBrowser || !revokesAllBrowser;
    if (!browserReachable) continue;

    if (!allowlistedNames.has(fnName)) {
      findings.push({
        fnName,
        reason: grantsBrowser
          ? `grants EXECUTE on parameterless SECURITY DEFINER public.${fnName}() to anon/authenticated without inserting '${fnName}' into public.ca_browser_definer_allowlist`
          : `creates parameterless SECURITY DEFINER public.${fnName}() without revoking EXECUTE from PUBLIC, anon, authenticated or inserting '${fnName}' into public.ca_browser_definer_allowlist`,
      });
    }
  }

  return findings;
}

describe('LAW: a browser-executable parameterless SECURITY DEFINER grant updates ca_browser_definer_allowlist', () => {
  it('detects PR #13188 shape (parameterless SECURITY DEFINER granted to anon/authenticated without allowlist row)', () => {
    const offendingSql = `
      CREATE OR REPLACE FUNCTION public.fn_example_flag()
      RETURNS boolean
      LANGUAGE sql
      STABLE
      SECURITY DEFINER
      SET search_path TO ''
      AS $fn$
        SELECT true;
      $fn$;
      REVOKE ALL ON FUNCTION public.fn_example_flag() FROM PUBLIC, anon;
      GRANT EXECUTE ON FUNCTION public.fn_example_flag() TO anon, authenticated, service_role;
    `;
    const hits = findUnallowlistedBrowserDefinerGrants(offendingSql);
    expect(hits).toHaveLength(1);
    expect(hits[0].fnName).toBe('fn_example_flag');
  });

  it('detects parameterless SECURITY DEFINER that relies on default PUBLIC grant without revoking', () => {
    const defaultPublicSql = `
      CREATE OR REPLACE FUNCTION public.fn_forgotten_revoke()
      RETURNS integer
      LANGUAGE sql
      SECURITY DEFINER
      SET search_path TO ''
      AS $$ SELECT 1; $$;
    `;
    const hits = findUnallowlistedBrowserDefinerGrants(defaultPublicSql);
    expect(hits).toHaveLength(1);
    expect(hits[0].fnName).toBe('fn_forgotten_revoke');
  });

  it('passes when the migration inserts the function into public.ca_browser_definer_allowlist, revokes browser roles, is a trigger, or checks caller identity', () => {
    const allowlistedSql = `
      CREATE OR REPLACE FUNCTION public.fn_ok_allowlisted()
      RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO ''
      AS $$ SELECT true; $$;
      GRANT EXECUTE ON FUNCTION public.fn_ok_allowlisted() TO anon, authenticated, service_role;
      INSERT INTO public.ca_browser_definer_allowlist (proname, reason)
      VALUES ('fn_ok_allowlisted', 'Intentional public boolean helper called by SECURITY INVOKER guard.')
      ON CONFLICT (proname) DO NOTHING;
    `;
    expect(findUnallowlistedBrowserDefinerGrants(allowlistedSql)).toEqual([]);

    const revokedSql = `
      CREATE OR REPLACE FUNCTION public.fn_ok_revoked()
      RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO ''
      AS $$ SELECT true; $$;
      REVOKE ALL ON FUNCTION public.fn_ok_revoked() FROM PUBLIC, anon, authenticated;
      GRANT EXECUTE ON FUNCTION public.fn_ok_revoked() TO service_role;
    `;
    expect(findUnallowlistedBrowserDefinerGrants(revokedSql)).toEqual([]);

    const triggerAndScopedSql = `
      CREATE OR REPLACE FUNCTION public.trg_ok()
      RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO ''
      AS $$ BEGIN RETURN NEW; END; $$;

      CREATE OR REPLACE FUNCTION public.fn_ok_scoped()
      RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO ''
      AS $$ SELECT auth.uid(); $$;
    `;
    expect(findUnallowlistedBrowserDefinerGrants(triggerAndScopedSql)).toEqual([]);
  });

  it('the fn_ca_emergency_money_freeze_active allowlist migration exists and probes its O(1) pg_proc + allowlist predicate without a full-catalog scan', () => {
    const files = existsSync(MIGRATIONS_DIR)
      ? readdirSync(MIGRATIONS_DIR).filter((f) =>
          f.includes('allowlist_fn_ca_emergency_money_freeze_active')
        )
      : [];
    expect(files.length).toBeGreaterThanOrEqual(1);
    const sql = readFileSync(join(MIGRATIONS_DIR, files[0]), 'utf8');
    expect(sql).toContain('INSERT INTO public.ca_browser_definer_allowlist');
    expect(sql).toContain("'fn_ca_emergency_money_freeze_active'");
    expect(sql).toContain('DO $probe$');
    expect(sql).toContain("p.pronamespace = 'public'::regnamespace");
    expect(sql).toContain("p.proname = 'fn_ca_emergency_money_freeze_active'");
    expect(sql).not.toMatch(/\bFROM\s+(?:public\.)?fn_ca_browser_reachable_telemetry\s*\(/i);
  });

  it('every migration from 2026-12-12 onward satisfies the browser definer allowlist law', () => {
    if (!existsSync(MIGRATIONS_DIR)) return;
    const files = readdirSync(MIGRATIONS_DIR)
      .filter((f) => /^\d{14}_.+\.sql$/.test(f) && f.slice(0, 14) >= ENFORCE_FROM_VERSION)
      .sort();
    const failures: string[] = [];
    for (const file of files) {
      const sql = readFileSync(join(MIGRATIONS_DIR, file), 'utf8');
      for (const hit of findUnallowlistedBrowserDefinerGrants(sql)) {
        failures.push(`${file}: ${hit.reason}`);
      }
    }
    expect(failures, failures.join('\n')).toEqual([]);
  });
});
