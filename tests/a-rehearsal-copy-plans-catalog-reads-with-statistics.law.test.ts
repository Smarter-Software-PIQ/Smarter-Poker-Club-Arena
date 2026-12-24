import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * A rehearsal copy plans catalog reads with statistics, as production does.
 *
 * 2026-12-23: the registration door (20261217173915) reads the settlement lane
 * doctrine, a walk over every function body in pg_proc. On the freshly
 * restored copy, whose pg_proc held some 12,000 functions and no statistics,
 * that read took 22 s and the door was refused for a statement timeout; with
 * pg_proc analyzed it took 0.66 s, and production (autoanalyzed) answers in
 * 1.2 s. The copy now analyzes its system catalogs right after the restore and
 * refuses to hand over a copy whose core catalogs are still unanalyzed.
 *
 * Registry: docs/laws.d/tests-a-rehearsal-copy-plans-catalog-reads-with-statistics.md
 */
const restore = readFileSync(resolve(__dirname, '..', 'scripts/ci/restore-schema-for-rehearsal.sh'), 'utf8');

describe('a rehearsal copy plans catalog reads with statistics', () => {
  it('analyzes every pg_catalog table after the restore and the owners', () => {
    const at = restore.indexOf("EXECUTE format('ANALYZE %s', r.t)");
    expect(at).toBeGreaterThan(0);
    expect(restore).toMatch(/c\.relnamespace = 'pg_catalog'::regnamespace AND c\.relkind = 'r'/);
    expect(at).toBeGreaterThan(restore.indexOf('owners.sql'));
    expect(at).toBeGreaterThan(restore.indexOf('pg_restore -U supabase_admin'));
  });

  it('refuses a copy whose core catalogs are still unanalyzed', () => {
    expect(restore).toMatch(/relname in \('pg_proc','pg_class','pg_attribute','pg_namespace','pg_depend'\) and last_analyze is null/);
    expect(restore).toMatch(/\[ "\$unanalyzed" = 0 \] \|\| \{[^}]*exit 1; \}/);
    expect(restore).toMatch(/could not be analyzed[^\n]*\n\s*exit 1/);
  });
});
