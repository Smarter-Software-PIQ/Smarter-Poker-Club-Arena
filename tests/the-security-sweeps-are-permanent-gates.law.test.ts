/**
 * THE 2026-12-10 SECURITY SWEEPS ARE PERMANENT GATES.
 *
 * That night a secret sweep (gitleaks 8.30.1 over the tree and ~2,000
 * commits) and a database advisor triage were run by hand. This pins what
 * replaced them, so the next leak or open table is refused before merge:
 *
 *   1. The credential_gate job (required through TypeScript Check) runs
 *      scripts/ci/gitleaks-pr-scan.sh over every commit the change adds, with
 *      a pinned, checksum-verified gitleaks and .gitleaks.toml. The script
 *      proves at run time that it refuses a freshly generated key before it
 *      scans, so a broken binary or allowlist cannot report clean.
 *   2. Every migration from BINDS_FROM on passes
 *      scripts/ci/migration-security-lint.mjs: no SECURITY DEFINER routine
 *      without SET search_path, no table grant to anon/PUBLIC, no public table
 *      created without ENABLE ROW LEVEL SECURITY in the same file. A deliberate
 *      statement carries `-- security-ok: <why>` (or the older `-- public-ok:`).
 *      tests/a-definer-function-pins-its-search-path.law.test.ts keeps the
 *      stricter definer history checks; tests/anon-is-not-a-public-table-
 *      reader.guard.test.ts keeps the policy checks.
 *
 * The lint module is byte-identical in World Hub (CHECK 31b).
 * docs/changelog/2026-12-10-the-security-sweeps-are-permanent-gates.md
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { lintMigration } from '../scripts/ci/migration-security-lint.mjs';
import { migrationCorpus } from './helpers/migrationCorpus';

const ROOT = resolve(__dirname, '..');
/** First version after main's newest migration when this law landed. */
const BINDS_FROM = '20261211010000';

/**
 * Byte-exact recordings of direct applies: the file cannot gain a line production
 * never ran. Row security on these three was switched on three seconds later by
 * 20261227183617 (recorded in World Hub) and read on in production on 2026-12-28.
 * One rule of one file; every other finding in it still counts. Never for a new file.
 */
const RLS_CAME_WITH_THE_NEXT_INSTALL = new Set(
  ['signup_page_attributions', 'growth_referral_holds', 'growth_city_welcome'].map(
    (table) =>
      `20261227183614_growth_referral_attribution_and_city.sql table-without-rls public.${table}`
  )
);

const rules = (sql: string) => lintMigration(sql).map((f: { rule: string }) => f.rule);

describe('migration security lint', () => {
  it('refuses a SECURITY DEFINER routine without SET search_path', () => {
    expect(
      rules(
        'CREATE FUNCTION public.fn_x() RETURNS void LANGUAGE plpgsql SECURITY DEFINER AS $$ BEGIN END $$;'
      )
    ).toEqual(['definer-without-search-path']);
    expect(
      rules(
        "CREATE FUNCTION public.fn_x() RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$ BEGIN END $$;"
      )
    ).toEqual([]);
    expect(rules('ALTER FUNCTION public.fn_x() SECURITY DEFINER;')).toEqual([
      'definer-without-search-path',
    ]);
  });

  it('refuses a table grant to anon or PUBLIC, and nothing else', () => {
    expect(rules('GRANT SELECT ON public.club_members TO anon;')).toEqual(['anon-table-grant']);
    expect(rules('GRANT SELECT (user_id) ON TABLE public.table_seats TO PUBLIC;')).toEqual([
      'anon-table-grant',
    ]);
    expect(
      rules('ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT ON TABLES TO anon;')
    ).toEqual(['anon-table-grant']);
    expect(rules('GRANT EXECUTE ON FUNCTION public.fn_x() TO anon;')).toEqual([]);
    expect(rules('GRANT SELECT ON public.club_members TO authenticated;')).toEqual([]);
    expect(
      rules('GRANT SELECT ON public.blind_levels TO anon; -- security-ok: public blind structures')
    ).toEqual([]);
    expect(rules('GRANT SELECT ON public.club_members TO anon; -- security-ok:')).toEqual([
      'anon-table-grant',
    ]);
  });

  it('refuses a public table created without RLS in the same migration', () => {
    expect(rules('CREATE TABLE public.t (id int);')).toEqual(['table-without-rls']);
    expect(
      rules(
        'CREATE TABLE IF NOT EXISTS t (id int);\nALTER TABLE public.t ENABLE ROW LEVEL SECURITY;'
      )
    ).toEqual([]);
    expect(rules('CREATE TEMP TABLE t (id int);')).toEqual([]);
    expect(rules('CREATE TABLE smarter_private.t (id int);')).toEqual([]);
    expect(
      rules('DO $$ BEGIN IF true THEN CREATE TABLE public.u (id int); END IF; END $$;')
    ).toEqual(['table-without-rls']);
  });

  it(`holds for every migration from ${BINDS_FROM} on`, () => {
    const findings = migrationCorpus()
      .filter((m) => m.name >= BINDS_FROM)
      .flatMap((m) =>
        lintMigration(m.sql).map(
          (f: { rule: string; line: number; detail: string }) =>
            `${m.name}:${f.line} ${f.rule} ${f.detail}`
        )
      )
      .filter(
        (finding) =>
          !RLS_CAME_WITH_THE_NEXT_INSTALL.has(
            finding.replace(/:\d+ /, ' ').split(' ').slice(0, 3).join(' ')
          )
      );
    expect(findings).toEqual([]);
  });
});

describe('pull request secret gate', () => {
  it('runs gitleaks in the credential_gate job that TypeScript Check requires', () => {
    const ci = readFileSync(join(ROOT, '.github/workflows/ci.yml'), 'utf8');
    const job = ci.slice(ci.indexOf('\n  credential_gate:'), ci.indexOf('\n  typecheck:'));
    expect(job).toContain('bash scripts/ci/gitleaks-pr-scan.sh "$CI_BASE_SHA" "$CI_HEAD_SHA"');
    expect(job).toContain('/scripts/ci/gitleaks-pr-scan.sh');
    expect(job).toContain('/.gitleaks.toml');
    expect(job).toContain('fetch-depth: 0');
  });

  it('pins and checksum-verifies its binary, proves it can fail, and never prints a value', () => {
    const script = readFileSync(join(ROOT, 'scripts/ci/gitleaks-pr-scan.sh'), 'utf8');
    expect(script).toMatch(/^GITLEAKS_VERSION="8\.\d+\.\d+"$/m);
    expect(script).toMatch(/^GITLEAKS_SHA256="[0-9a-f]{64}"$/m);
    expect(script).toContain('sha256sum -c --status');
    expect(script).toContain('SELF-TEST FAILED');
    expect(script).toContain('--redact');
  });

  it('keeps the full default rule set; allowances narrow, never disable', () => {
    const config = readFileSync(join(ROOT, '.gitleaks.toml'), 'utf8');
    expect(config).toMatch(/\[extend\]\s*\nuseDefault = true/);
    expect(config).not.toMatch(/disabledRules|^\s*\[\[rules\]\]/m);
  });
});
